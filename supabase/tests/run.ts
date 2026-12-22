import { hostedAcceptance } from "./hosted.ts";
import { PGlite } from "../../web/node_modules/@electric-sql/pglite/dist/index.js";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import { createHandler, HttpError, issuer, resource, scope } from "../functions/chatgpt-todo/handler.ts";
import { appendNoteText } from "../../web/src/chatgptNotes.ts";
import { restoreSQL } from "../../server/restore-encrypted-export.mjs";
import { decodeRecord } from "../../protocol/direct.ts";
import { expand, jsonBytes, seal } from "../../protocol/crypto.ts";
import { newPayload, recordAAD } from "../../protocol/types.ts";
import { nextRepeatId } from "../../protocol/repeat.ts";
import { encodeDirectBytes, importDirectPrivateKey } from "../functions/chatgpt-todo/direct-crypto.ts";
const serverURL = process.env.JNOTES_TEST_POSTGRES_URL;
const pg = serverURL ? (await import("../../hosted-editor/node_modules/pg/lib/index.js")).default : null;
if (serverURL && !["127.0.0.1", "localhost"].includes(new URL(serverURL).hostname))
  throw Error("Use a disposable local PostgreSQL instance for this suite");
const pgClient = pg ? new pg.Client({ connectionString: serverURL }) : null;
if (pgClient) {
  await pgClient.connect();
  pg.types.setTypeParser(20, Number);
}
const db = pgClient ? {
  exec: (sql: string) => pgClient.query(sql),
  query: <T>(sql: string, args?: any[]) => pgClient.query(sql, args) as Promise<{ rows: T[] }>,
  close: () => pgClient.end(),
} : new PGlite();
await db.exec(`
 create role anon;create role authenticated;create role service_role;create schema auth;
 create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
 create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));
 create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
 create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
 grant usage on schema auth to anon,authenticated;
 grant execute on function auth.jwt(),auth.uid() to anon,authenticated;
 grant usage on schema public to anon,authenticated;
 alter default privileges in schema public grant all on tables to anon,authenticated;
`);
const migrations = new URL("../migrations/", import.meta.url);
for (const file of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort())
  await db.exec(readFileSync(new URL(file, migrations), "utf8"));
const owner = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222",
  session = "33333333-3333-4333-8333-333333333333",
  otherSession = "44444444-4444-4444-8444-444444444444",
  key = "55555555-5555-4555-8555-555555555555",
  id = "66666666-6666-4666-8666-666666666666",
  device = "77777777-7777-4777-8777-777777777777";
await db.exec(
  `insert into auth.users values('${owner}',now()),('${other}',now());insert into auth.sessions values('${session}','${owner}'),('${otherSession}','${other}');insert into jnotes_private.owner_account(owner_uid) values('${owner}');`,
);
async function as(role: string, user = "", sid = "") {
  await db.exec("reset role");
  await db.query(`select set_config('request.jwt.claims',$1,false)`, [
    JSON.stringify({ sub: user || null, session_id: sid || null }),
  ]);
  await db.exec(`set role ${role}`);
}
async function scalar(sql: string, args: any[] = []) {
  return (await db.query<{ v: any }>(sql, args)).rows[0]?.v;
}
async function denied(sql: string, args: any[] = []) {
  let threw = false;
  try {
    await db.query(sql, args);
  } catch {
    threw = true;
  }
  assert.ok(threw, `Must deny: ${sql}`);
}
const envelope = {
  protocol_version: 1,
  key_id: key,
  algorithm: "A256GCM",
  nonce: Buffer.alloc(12).toString("base64"),
  ciphertext_with_tag: Buffer.alloc(32, 1).toString("base64"),
};
await as("anon");
assert.equal(
  await scalar("select count(*)::int as v from public_bootstrap"),
  1,
);
for (const table of ["vaults", "records", "record_history", "client_devices"])
  await denied(`select * from ${table}`);
await denied(`select get_vault()`);
await denied(`select * from jnotes_private.owner_account`);
await denied(`delete from public_bootstrap`);
await as("authenticated", other, otherSession);
await denied("select get_vault()");
await as("authenticated", owner, session);
await scalar("select create_vault($1,$2,$2) as v", [key, envelope]);
const state = await scalar("select get_vault() as v");
const epoch = state.epoch;
assert.equal(state.vault.key_id, key);
await denied("select create_vault($1,$2,$2)", [key, envelope]);
for (const table of ["vaults", "records", "record_history", "client_devices"]) {
  await denied(`select * from ${table}`);
  await denied(`delete from ${table}`);
}
const op = "88888888-8888-4888-8888-888888888888";
async function commit(
  expected: number,
  operation = crypto.randomUUID(),
  e = envelope,
  deleted = false,
) {
  return scalar("select commit_operation($1,$2,$3,$4,$5,$6,$7,$8) as v", [
    epoch,
    0,
    operation,
    device,
    id,
    expected,
    e,
    deleted,
  ]);
}
const first = await commit(0, op);
assert.equal(first.status, "OK");
assert.equal(first.seq, 1);
assert.equal(first.revision, 1);
assert.deepEqual(await commit(0, op), first);
assert.equal((await commit(0)).status, "CONFLICT");
await denied("select commit_operation($1,0,$2,$3,$4,0,$5,false)", [
  epoch,
  op,
  device,
  id,
  { ...envelope, ciphertext_with_tag: Buffer.alloc(32, 2).toString("base64") },
]);
await denied("select commit_operation($1,0,$2,$3,$4,1,$5,false)", [
  epoch,
  crypto.randomUUID(),
  device,
  id,
  { ...envelope, algorithm: null },
]);
for (let rev = 1; rev < 25; rev++)
  assert.equal((await commit(rev)).revision, rev + 1);
assert.equal(
  (await commit(25, crypto.randomUUID(), envelope, true)).revision,
  26,
);
assert.equal((await commit(0)).status, "CONFLICT"); // old device cannot recreate tombstoned UUID
const page = await scalar("select get_changes($1,0,10) as v", [epoch]);
assert.equal(page.changes.length, 10);
assert.equal(page.next_cursor, 10);
assert.equal(page.changes[0].revision, 1);
assert.equal(page.changes[0].deleted, false); // immutable history, not latest record join
const next = await scalar("select get_changes($1,10,100) as v", [epoch]);
assert.equal(next.changes.at(-1).deleted, true);
assert.equal(next.next_cursor, 26);
const history = await scalar("select get_history($1) as v", [id]);
assert.equal(history.length, 26);
await denied("select get_changes($1,27,10)", [epoch]);
await denied("select get_changes($1,0,10)", [crypto.randomUUID()]);
const transition = crypto.randomUUID();
await db.query("select stage_password($1,$2)", [transition, envelope]);
let vault = await scalar("select get_vault() as v");
assert.deepEqual(vault.vault.recovery_envelope, envelope);
assert.equal(vault.vault.transition_id, transition);
await denied("select finish_password($1)", [crypto.randomUUID()]);
await db.query("select finish_password($1)", [transition]);
vault = await scalar("select get_vault() as v");
assert.equal(vault.vault.staged_envelope, null);
assert.deepEqual(vault.vault.recovery_envelope, envelope);
// A partial administrator restore must not look like a valid empty/current vault.
for (const corrupt of [
  "delete from record_history where seq=1",
  "delete from records",
]) {
  await db.exec("reset role;begin;" + corrupt);
  await as("authenticated", owner, session);
  await denied("select get_vault()");
  await db.exec("rollback");
  await as("authenticated", owner, session);
  assert.equal((await scalar("select get_vault() as v")).high_water, 26);
}
// Temporarily grant reads to exercise RLS itself, then restore the stricter grants.
await db.exec(
  "reset role;grant select on vaults,records,record_history,client_devices to authenticated",
);
await as("authenticated", owner, session);
assert.equal(await scalar("select count(*)::int as v from records"), 1);
await as("authenticated", other, otherSession);
for (const table of ["vaults", "records", "record_history", "client_devices"])
  assert.equal(await scalar(`select count(*)::int as v from ${table}`), 0);
await denied("select get_history($1)", [id]);
await denied("select rotate_recovery($1)", [envelope]);
await denied("select ack_cursor($1,$2,0)", [device, epoch]);
await db.exec(
  "reset role;revoke select on vaults,records,record_history,client_devices from authenticated",
);
// Work has an independent cursor and immutable history; exact UUID reuse cannot cross feeds.
await as("anon");
for (const table of ["work_records", "work_record_history", "work_client_devices"])
  await denied(`select * from ${table}`);
await denied("select work_get_vault()");
await as("authenticated", other, otherSession);
await denied("select work_get_vault()");
await as("authenticated", owner, session);
const workState = await scalar("select work_get_vault() as v");
assert.equal(workState.high_water, 0);
assert.notEqual(workState.epoch, epoch);
const workEnvelope = { ...envelope, ciphertext_with_tag: Buffer.alloc(32, 9).toString("base64") };
const workCommit = await scalar("select work_commit_operation($1,0,$2,$3,$4,0,$5,false) as v", [workState.epoch, op, device, id, workEnvelope]);
assert.equal(workCommit.seq, 1);
assert.equal(workCommit.revision, 1);
assert.equal((await scalar("select get_vault() as v")).high_water, 26);
assert.equal((await scalar("select work_get_changes($1,0,50) as v", [workState.epoch])).changes.length, 1);
assert.equal((await scalar("select work_get_history($1) as v", [id]))[0].envelope.ciphertext_with_tag, workEnvelope.ciphertext_with_tag);
assert.equal((await scalar("select get_history($1) as v", [id])).length, 26);
await denied("select work_get_changes($1,0,50)", [epoch]);
await denied("select get_changes($1,0,50)", [workState.epoch]);
for (const table of ["work_records", "work_record_history", "work_client_devices"])
  await denied(`select * from ${table}`);
await db.exec("reset role;grant select on work_records,work_record_history,work_client_devices to authenticated");
await as("authenticated", other, otherSession);
assert.equal(await scalar("select count(*)::int as v from work_records"), 0);
await denied("select work_get_history($1)", [id]);
await db.exec("reset role;revoke select on work_records,work_record_history,work_client_devices from authenticated");
console.log("PASS: isolated Work RPCs, grants/RLS, same-id records, history, replay IDs and independent epochs/cursors.");
// Deleting a Supabase session enforces global revocation even before JWT expiration.
await db.query("delete from auth.sessions where id=$1", [session]);
await as("authenticated", owner, session);
await denied("select get_vault()");
await db.exec("reset role");
// No exposed RPC retains PUBLIC EXECUTE, no security definer has an unpinned search path.
const functions = (
  await db.query<{ proname: string; proconfig: string[] }>(
    `select proname,proconfig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef`,
  )
).rows;
for (const f of functions)
  assert.ok(
    f.proconfig?.some((c) => c.startsWith("search_path=")),
    f.proname,
  );
// Synthetic encrypted-export restore drill, using the same schema and strict restore helper.
await db.query(`insert into auth.sessions values($1,$2)`, [session, owner]);
await as("authenticated", owner, session);
const snapshot = await scalar("select get_vault() as v");
const full = await scalar("select get_changes($1,0,100) as v", [epoch]);
await db.exec("reset role");
const bootstrap = await scalar(
  "select to_jsonb(t) as v from public_bootstrap t",
);
const archive = {
  format: "jnotes.encrypted-export.v1",
  bootstrap,
  owner_uid: owner,
  vault: snapshot.vault,
  epoch,
  high_water: snapshot.high_water,
  changes: full.changes,
};
const retained = JSON.stringify(full.changes.map((r: any) => r.envelope));
await db.exec(
  "delete from public.records;delete from public.record_history;delete from public.vaults;delete from public.client_devices;",
);
await db.exec(restoreSQL(archive));
assert.equal(await scalar("select count(*)::int as v from record_history"), 26);
assert.notEqual(
  await scalar("select epoch::text as v from jnotes_private.owner_account"),
  epoch,
);
assert.equal(
  await scalar(
    "select count(*)::int as v from auth.sessions where user_id=$1",
    [owner],
  ),
  0,
);
const restored = (
  await db.query<{ envelope: any }>(
    "select envelope from record_history order by seq",
  )
).rows.map((r) => r.envelope);
assert.equal(JSON.stringify(restored), retained);
assert.equal(
  await scalar("select deployment_id::text as v from public_bootstrap"),
  bootstrap.deployment_id,
);
// Work export restore retains every Personal ciphertext and its epoch.
const restoredPersonalEpoch = await scalar("select epoch::text as v from jnotes_private.owner_account");
const workArchive = { ...archive, workspace: "work", epoch: workState.epoch, high_water: 1,
  changes: [{ id, revision:1, seq:1, envelope:workEnvelope, deleted:false, op_id:op }] };
await db.exec("delete from public.work_records;delete from public.work_record_history;delete from public.work_client_devices");
await db.exec(restoreSQL(workArchive));
assert.equal(await scalar("select count(*)::int as v from work_record_history"), 1);
assert.equal(await scalar("select count(*)::int as v from record_history"), 26);
assert.equal(await scalar("select epoch::text as v from jnotes_private.owner_account"), restoredPersonalEpoch);
console.log("PASS: Work encrypted-export restore preserves the matching Personal vault, feed and epoch.");
console.log(
  "PASS: encrypted-export restore drill: exact ciphertext/history, preserved bootstrap, new epoch and invalidated sessions.",
);
console.log(
  "PASS: actual PostgreSQL engine — anonymous/other-owner grants and RLS, live-session revoke, vault CAS, staged recovery, 26 revisions, tombstones, replay idempotency, immutable cursor pages, rollback guards.",
);
await as("anon");
await denied("select chatgpt_todo_status()");
await denied("select chatgpt_todo_operation('read', '{}')");
await as("authenticated", other, otherSession);
await denied("select chatgpt_todo_status()");
await as("authenticated", owner, session);
await denied("select * from jnotes_private.chatgpt_todo");
await denied("select chatgpt_todo_operation('read', '{}')");
await db.exec("reset role");
await db.query("insert into auth.sessions values($1,$2)", [session, owner]);
await as("authenticated", owner, session);
assert.equal((await scalar("select chatgpt_todo_status() as v")).grant, null);
const sqlRpc: Parameters<typeof createHandler>[0] = async (name, params, authorization) => {
  if ((name === "chatgpt_hosted_owner" || name === "chatgpt_hosted_edge") && authorization === "Bearer synthetic-service-key") {
    await as("service_role");
    const sql = name === "chatgpt_hosted_owner" ? "select chatgpt_hosted_owner($1,$2) as v" : "select chatgpt_hosted_edge($1,$2) as v";
    try { return await scalar(sql, [params.p_action, params.p]); } catch (e) { if (process.env.JNOTES_TEST_DEBUG) console.error((e as Error).message); throw e; }
  }
  if (name === "chatgpt_todo_operation" && authorization === "Bearer synthetic-service-key") {
    await as("service_role");
    return await scalar("select chatgpt_todo_operation($1,$2) as v", [params.p_action, params.p]);
  }
  if (name === "chatgpt_note_operation" && authorization === "Bearer synthetic-service-key") {
    await as("service_role");
    return await scalar("select chatgpt_note_operation($1,$2) as v", [params.action, params.p]);
  }
  if (name === "chatgpt_trash_operation" && authorization === "Bearer synthetic-service-key") {
    await as("service_role");
    return await scalar("select chatgpt_trash_operation($1,$2) as v", [params.action, params.p]);
  }
  if (name === "chatgpt_direct_save" && authorization === "Bearer synthetic-service-key") {
    await as("service_role");
    return await scalar("select chatgpt_direct_save($1,$2) as v", [params.p_action, params.p]);
  }
  if (name !== "chatgpt_todo_status" || authorization !== "Bearer " + ownerBearer) throw new HttpError(401);
  await as("authenticated", owner, session);
  return await scalar("select chatgpt_todo_status() as v");
};
const handler = createHandler(sqlRpc, "synthetic-service-key");
const ownerBearer = "eyJ-fixture." + Buffer.from(JSON.stringify({ session_id: session })).toString("base64url") + ".signature-fixture";
const post = (path: string, token: string, body: object | URLSearchParams) =>
  handler(new Request(issuer + path, {
    method: "POST",
    headers: {
      "Content-Type": body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json",
      Authorization: "Bearer " + token,
    },
    body: body instanceof URLSearchParams ? body : JSON.stringify(body),
  }));
const rpcCall = (access: string, method: string, params?: object) =>
  post("/mcp", access, { jsonrpc: "2.0", id: 1, method, params });
const clientId = "https://chatgpt.com/oauth/client.json";
const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
const verifier = "a".repeat(43);
const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(verifier))).toString("base64url");
const oauth = { client_id: clientId, redirect_uri: redirect, resource, response_type: "code",
  code_challenge: challenge, code_challenge_method: "S256", scope, state: "synthetic-state" };
const projection = { epoch: restoredPersonalEpoch, cursor: 26, tasks: [{
  title: "Synthetic task", flags: ["important", "ignored"], repeating: true, description: "Never share this",
}] };
const unauth = await rpcCall("", "initialize");
assert.equal(unauth.status, 401);
assert.match(unauth.headers.get("www-authenticate") ?? "", /oauth-protected-resource/);
assert.equal((await post("/chatgpt/approve", "x".repeat(45), { ...projection, oauth })).status, 401);
assert.equal((await post("/chatgpt/approve", ownerBearer, {
  ...projection, oauth: { ...oauth, redirect_uri: "https://other.example/redirect" },
})).status, 400);
assert.equal((await post("/chatgpt/approve", ownerBearer, { ...projection, cursor: 25, oauth })).status, 409);
assert.equal((await post("/chatgpt/approve", ownerBearer, {
  ...projection, epoch: workState.epoch, oauth,
})).status, 409);
const approval = await post("/chatgpt/approve", ownerBearer, { ...projection, oauth });
assert.equal(approval.status, 200);
const callback = new URL((await approval.json()).redirect);
assert.equal(callback.origin + callback.pathname, redirect);
assert.equal(callback.searchParams.get("iss"), issuer);
assert.equal(callback.searchParams.get("state"), oauth.state);
const exchange = new URLSearchParams({
  grant_type: "authorization_code", code: callback.searchParams.get("code")!,
  code_verifier: verifier, client_id: clientId, redirect_uri: redirect, resource,
});
assert.equal((await post("/chatgpt/token", "", new URLSearchParams({ ...Object.fromEntries(exchange),
  code_verifier: "b".repeat(43) }))).status, 400);
assert.equal((await post("/chatgpt/token", "", new URLSearchParams({ ...Object.fromEntries(exchange),
  resource: "https://other.example/mcp" }))).status, 400);
const tokens = await (await post("/chatgpt/token", "", exchange)).json();
assert.equal(tokens.scope, scope);
assert.equal((await post("/chatgpt/token", "", exchange)).status, 400);
const listed = await (await rpcCall(tokens.access_token, "tools/list")).json();
assert.deepEqual(listed.result.tools.map((tool: { name: string }) => tool.name), [
  "list_personal_todos", "create_personal_todo", "complete_personal_todo",
  "list_personal_movies", "create_personal_movie", "update_personal_movie", "complete_personal_movie", "get_personal_todo_action",
  "request_personal_todo_trash", "get_personal_todo_trash",
  "list_personal_books", "create_personal_book", "update_personal_book", "finish_personal_book",
  "list_personal_notes", "create_personal_note", "request_personal_note_access", "get_personal_note_access",
  "read_personal_note", "append_personal_note", "edit_personal_note", "get_personal_note_action", "decide_jnotes_approval",
]);
const deniedWrite = (await (await rpcCall(tokens.access_token, "tools/call", {
  name: "create_personal_todo", arguments: { title: "Unapproved", requestId: crypto.randomUUID() },
})).json()).result;
assert.equal(deniedWrite.isError, true);
assert.match(deniedWrite._meta["mcp/www_authenticate"][0], /tasks:write/);
const params = { name: "list_personal_todos" };
const tasks = await (await rpcCall(tokens.access_token, "tools/call", params)).json();
assert.deepEqual(tasks.result.structuredContent.tasks, [
  { title: "Synthetic task", flags: ["important"], repeating: true },
]);
const refresh = new URLSearchParams({ client_id: clientId, grant_type: "refresh_token", refresh_token: tokens.refresh_token });
const rotated = await (await post("/chatgpt/token", "", refresh)).json();
assert.equal(rotated.scope, scope);
assert.equal((await post("/chatgpt/token", "", refresh)).status, 400);
assert.equal((await rpcCall(tokens.access_token, "tools/list")).status, 401);
await as("authenticated", owner, session);
const status = await scalar("select chatgpt_todo_status() as v");
await db.exec("reset role");
assert.equal((await scalar("select snapshot::text as v from jnotes_private.chatgpt_todo")).includes("Synthetic task"), false);
await as("authenticated", owner, session);
assert.equal((await scalar("select commit_operation($1,26,$2,$3,$4,26,$5,false) as v", [
  restoredPersonalEpoch, crypto.randomUUID(), device, id, envelope,
])).seq, 27);
const stale = await (await rpcCall(rotated.access_token, "tools/call", params)).json();
assert.equal(stale.result.isError, true);
assert.equal(stale.result.structuredContent.tasks, undefined);
assert.equal((await post("/chatgpt/replace", ownerBearer, { ...projection, grant: status.grant })).status, 409);
assert.equal((await post("/chatgpt/replace", ownerBearer, {
  ...projection, grant: status.grant, cursor: 27, tasks: [],
})).status, 200);
const fresh = await (await rpcCall(rotated.access_token, "tools/call", params)).json();
assert.deepEqual(fresh.result.structuredContent.tasks, []);
assert.equal((await post("/chatgpt/revoke", ownerBearer, {})).status, 200);
assert.equal((await rpcCall(rotated.access_token, "tools/call", params)).status, 401);
await db.exec("reset role");
assert.equal(await scalar("select count(*)::int as v from jnotes_private.chatgpt_todo"), 0);
console.log("PASS: ChatGPT consent, PKCE, audience, token rotation, scope, stale snapshots and revocation.");
const richApproval = await post("/chatgpt/approve", ownerBearer, {
  oauth: { ...oauth, scope: scope + " tasks:write" },
  projectionVersion: 2, epoch: restoredPersonalEpoch, cursor: 27,
  tasks: [{
    id, revision: 27, title: "Recurring example", flags: [], repeating: true,
    createdAt: "2026-11-25T10:00:00Z", lastCompletedAt: "2026-11-25T10:00:00Z",
  }],
});
assert.equal(richApproval.status, 200);
const richCallback = new URL((await richApproval.json()).redirect);
const writeExchange = new URLSearchParams(exchange);
writeExchange.set("code", richCallback.searchParams.get("code")!);
const writeToken = await (await post("/chatgpt/token", "", writeExchange)).json();
assert.equal(writeToken.scope, scope + " tasks:write");
const callAction = async (name: string, args: object) =>
  (await (await rpcCall(writeToken.access_token, "tools/call", { name, arguments: args })).json()).result.structuredContent;
const richList = await callAction("list_personal_todos", {});
assert.deepEqual(richList.tasks, [{
  id, title: "Recurring example", flags: [], repeating: true,
  createdAt: "2026-11-25T10:00:00.000Z", lastCompletedAt: "2026-11-25T10:00:00.000Z",
}]);
const createArgs = { requestId: crypto.randomUUID(), title: "A new task from ChatGPT" };
const create = await callAction("create_personal_todo", createArgs);
assert.equal(create.status, "queued");
assert.equal((await callAction("create_personal_todo", createArgs)).actionId, create.actionId);
const complete = await callAction("complete_personal_todo", { taskId: id });
assert.equal(complete.status, "queued");
assert.equal((await callAction("complete_personal_todo", { taskId: id })).actionId, complete.actionId);

await db.exec("reset role");
await db.query("update jnotes_private.chatgpt_task_action set requested_at=now()-interval '2 days' where id=$1", [create.actionId]);
await as("authenticated", owner, session);
const writeStatus = await scalar("select chatgpt_todo_status() as v");
assert.equal(writeStatus.hasPending, true);
const pending = await post("/chatgpt/pending", ownerBearer, { grant: writeStatus.grant });
assert.deepEqual(
  ((await pending.json()).action as { title: string }).title,
  createArgs.title,
);
await db.exec("reset role");
assert.ok(!(await scalar("select payload::text as v from jnotes_private.chatgpt_task_action where id=$1", [create.actionId]))
  .includes(createArgs.title));

const applyQueued = "select chatgpt_apply_task_action($1,$2,$3,$4,$5,$6,$7) as v";
const apply = (actionId: string, cursor: number, changes: unknown[]) =>
  scalar(applyQueued, [writeStatus.grant, actionId, restoredPersonalEpoch, cursor, device, JSON.stringify(changes), false]);
await as("authenticated", other, otherSession);
await denied(applyQueued, [writeStatus.grant, create.actionId, restoredPersonalEpoch, 27, device, "[]", false]);
await as("authenticated", owner, session);
const newRecord = { id: createArgs.requestId, revision: 0, envelope };
assert.equal((await apply(create.actionId, 26, [newRecord])).status, "retry");
assert.equal((await apply(create.actionId, 27, [newRecord])).status, "applied");
assert.equal((await apply(create.actionId, 27, [newRecord])).status, "applied");
assert.equal((await scalar("select get_vault() as v")).high_water, 28);
const parent = { id, revision: 27, envelope };
await denied(applyQueued, [writeStatus.grant, complete.actionId, restoredPersonalEpoch, 28, device,
  JSON.stringify([parent, newRecord]), false]);
assert.equal((await scalar("select get_vault() as v")).high_water, 28, "a failed successor rolls back the parent completion");
const nextRecord = { id: crypto.randomUUID(), revision: 0, envelope };
assert.equal((await apply(complete.actionId, 28, [parent, nextRecord])).status, "applied");
assert.equal((await scalar("select get_vault() as v")).high_water, 30);
assert.equal((await callAction("get_personal_todo_action", { actionId: complete.actionId })).status, "applied");
await as("authenticated", owner, session);
const updateSnapshot = await post("/chatgpt/replace", ownerBearer, {
  projectionVersion: 2, grant: writeStatus.grant, epoch: restoredPersonalEpoch, cursor: 30,
  tasks: [{ id, revision: 28, title: "Reopened example", flags: [], repeating: false,
    createdAt: "2026-11-25T10:00:00Z", lastCompletedAt: null }],
});
assert.equal(updateSnapshot.status, 200);
const staleCompletion = await callAction("complete_personal_todo", { taskId: id });
await as("authenticated", owner, session);
assert.equal((await scalar("select commit_operation($1,30,$2,$3,$4,28,$5,false) as v", [
  restoredPersonalEpoch, crypto.randomUUID(), device, id, envelope,
])).seq, 31);
assert.equal((await apply(staleCompletion.actionId, 31, [{ id, revision: 29, envelope }])).status, "skipped");
assert.equal((await scalar("select get_vault() as v")).high_water, 31);
const dropped = await callAction("create_personal_todo", { ...createArgs, requestId: crypto.randomUUID() });
await post("/chatgpt/revoke", ownerBearer, {});
await as("authenticated", owner, session);
assert.equal((await apply(dropped.actionId, 31, [])).status, "revoked");
assert.equal((await scalar("select get_vault() as v")).high_water, 31);
console.log("PASS: Creation timestamps, historical repeat time, write scope, encrypted queue, idempotent creation, atomic recurring completion and revocation.");


await as("anon");
await denied("select chatgpt_note_sync_status()");
await denied("select chatgpt_note_operation('mcp_titles','{}')");
await as("authenticated", other, otherSession);
await denied("select chatgpt_note_sync_status()");
await denied("select chatgpt_apply_note_write($1,$2,31,$3,null)", [crypto.randomUUID(), restoredPersonalEpoch, device]);
await as("authenticated", owner, session);
await denied("select chatgpt_note_operation('owner_history','{}')");
for (const table of ["chatgpt_note_share", "chatgpt_note_pair", "chatgpt_note_approval", "chatgpt_note_job"])
  await denied("select * from jnotes_private." + table);
await denied("select * from jnotes_private.chatgpt_trash_request");
await denied("select chatgpt_trash_operation('decide','{}')");

const noteTitle = "Synthetic Personal note";
const noteOAuth = await post("/chatgpt/approve", ownerBearer, {
  ...projection, cursor: 31, tasks: [], oauth: { ...oauth, scope: scope + " tasks:write" },
  notes: [{ id, title: noteTitle, revision: 29, body: "Do not publish this" }],
});
assert.equal(noteOAuth.status, 200);
const notesExchange = new URLSearchParams(exchange);
notesExchange.set("code", new URL((await noteOAuth.json()).redirect).searchParams.get("code")!);
let noteTokens = await (await post("/chatgpt/token", "", notesExchange)).json();
const chat = "synthetic-chat-1";
const otherChat = "synthetic-chat-2";
const noteRpc = async (name: string, args: object = {}, conversation: string | null = chat) => {
  const response = await rpcCall(noteTokens.access_token, "tools/call", {
    name, arguments: args, ...(conversation ? { _meta: { "openai/session": conversation } } : {}),
  });
  assert.equal(response.status, 200);
  return response.json();
};
const noteCall = async (name: string, args: object = {}, conversation: string | null = chat) =>
  (await noteRpc(name, args, conversation)).result.structuredContent;
const noteOwner = async (action: string, args: object = {}) =>
  (await post("/chatgpt/notes", ownerBearer, { action, ...args })).json();
await as("authenticated", owner, session);
const noteGrant = (await scalar("select chatgpt_note_sync_status() as v")).grant;
const share = (action: string, cursor: number, revision: number) => noteOwner(action, {
  grant: noteGrant, cursor, epoch: restoredPersonalEpoch, notes: [{ id, title: noteTitle, revision }],
});
assert.deepEqual((await noteCall("list_personal_notes")).notes, [{ id, title: noteTitle }]);
assert.equal((await noteCall("request_personal_note_access", { noteId: id }, null)).status, "chat_required");
assert.equal((await noteCall("request_personal_note_access", { noteId: nextRecord.id })).status, "missing");
const resourceList = await (await rpcCall(noteTokens.access_token, "resources/list")).json();
const approvalCard = await (await rpcCall(noteTokens.access_token, "resources/read", { uri: resourceList.result.resources[0].uri })).json();
assert.match(approvalCard.result.contents[0].text, /Allow Read \+ edit/);
assert.doesNotMatch(approvalCard.result.contents[0].text, /localStorage|Allow for 1 hour/);
assert.deepEqual(listed.result.tools.find((tool: { name: string }) => tool.name === "decide_jnotes_approval")._meta.ui.visibility, ["app"]);
assert.ok(!listed.result.tools.some((tool: { name: string }) => /delete.*note|trash.*note/.test(tool.name)));

const newApproval = async (conversation = chat) =>
  (await noteRpc("request_personal_note_access", { noteId: id }, conversation)).result;
const ask = await newApproval();
const approvalId = ask.structuredContent.approvalId;
const cardToken = ask._meta.jnotesCardToken;
assert.equal(ask.structuredContent.status, "pending");
assert.equal((await newApproval()).structuredContent.approvalId, approvalId);
assert.ok(!JSON.stringify(ask.structuredContent).includes(cardToken));
assert.ok(!JSON.stringify(ask.content).includes(cardToken));
const decide = (approvalId: string, token: string, kind = "note", decision = "allow", conversation = chat) =>
  noteRpc("decide_jnotes_approval", { approvalId, token, kind, decision }, conversation);
const readNote = (approvalId: string, requestId = crypto.randomUUID(), conversation = chat) =>
  noteCall("read_personal_note", { approvalId, requestId }, conversation);
const appendNote = (approvalId: string, revision: number, text = "New paragraph", conversation = chat) =>
  noteCall("append_personal_note", { approvalId, requestId: crypto.randomUUID(), revision, text }, conversation);
const editNote = (approvalId: string, revision: number, changes: object, conversation = chat) =>
  noteCall("edit_personal_note", { approvalId, requestId: crypto.randomUUID(), revision, ...changes }, conversation);
const getNoteAction = (id: string, conversation = chat) =>
  noteCall("get_personal_note_action", { actionId: id }, conversation);
assert.equal((await readNote(approvalId)).status, "approval_needed");
assert.equal((await decide(approvalId, "A".repeat(43))).error.code, -32602);
assert.equal((await decide(approvalId, cardToken, "note", "allow", otherChat)).error.code, -32602);
assert.equal((await post("/chatgpt/notes", noteTokens.access_token, { action: "decide", id: approvalId, decision: "allow" })).status, 401);
assert.equal((await decide(approvalId, cardToken)).result.structuredContent.status, "approved");
assert.equal((await noteCall("get_personal_note_access", { approvalId })).expiresAt, "infinity");
assert.equal((await newApproval()).structuredContent.status, "approved");
assert.equal((await newApproval()).structuredContent.approvalId, approvalId);
assert.equal((await readNote(approvalId, crypto.randomUUID(), otherChat)).status, "approval_needed");
assert.equal((await editNote(approvalId, 29, { title: "Earlier than a read" })).status, "changed");

const original = "Synthetic private note body\n";
const finishRead = (id: string, cursor: number, rev: number) => noteOwner("read_ready", {
  id, cursor, epoch: restoredPersonalEpoch, revision: rev, title: noteTitle, body: original,
});
const queuedRead = await readNote(approvalId);
assert.equal(queuedRead.status, "queued");
assert.equal((await readNote(approvalId, queuedRead.id)).id, queuedRead.id);
assert.equal((await finishRead(queuedRead.id, 31, 29)).status, "ready");
assert.equal((await getNoteAction(queuedRead.id, otherChat)).status, "missing");
await db.exec("reset role");
assert.equal((await scalar("select payload::text as v from jnotes_private.chatgpt_note_job where id=$1", [queuedRead.id])).includes(original.trim()), false);
assert.equal((await getNoteAction(queuedRead.id)).body, original);
assert.equal((await getNoteAction(queuedRead.id)).status, "already_read");
await db.exec("reset role");
assert.equal(await scalar("select payload as v from jnotes_private.chatgpt_note_job where id=$1", [queuedRead.id]), null);

const applyNote = (id: string, cursor: number, value: object | null = envelope) =>
  scalar("select chatgpt_apply_note_write($1,$2,$3,$4,$5) as v", [id, restoredPersonalEpoch, cursor, device, value]);
const firstEdit = await editNote(approvalId, 29, { title: "Renamed", body: "" });
assert.equal(firstEdit.status, "queued");
assert.equal((await noteOwner("pending", { grant: noteGrant })).job, null, "legacy sync cannot claim edits");
const pendingEdit = (await noteOwner("pending", { grant: noteGrant, edit: true })).job;
assert.equal(pendingEdit.title, "Renamed");
assert.equal(pendingEdit.body, "");
await as("authenticated", owner, session);
assert.equal((await applyNote(firstEdit.id, 30)).status, "retry");
assert.equal((await applyNote(firstEdit.id, 31)).status, "applied");
assert.equal((await applyNote(firstEdit.id, 31)).status, "applied");
assert.equal((await scalar("select get_vault() as v")).high_water, 32);
assert.equal((await editNote(approvalId, 29, { title: "Stale" })).status, "changed");

noteTokens = await (await post("/chatgpt/token", "", new URLSearchParams({
  client_id: clientId, grant_type: "refresh_token", refresh_token: noteTokens.refresh_token,
}))).json();
assert.equal((await newApproval()).structuredContent.approvalId, approvalId);
const secondRead = await readNote(approvalId);
assert.equal((await finishRead(secondRead.id, 32, 30)).status, "ready");
assert.equal((await getNoteAction(secondRead.id)).revision, 30);
const queuedAppend = await appendNote(approvalId, 30);
const pendingAppend = (await noteOwner("pending", { grant: noteGrant })).job;
assert.equal(pendingAppend.body, "New paragraph");
assert.equal(appendNoteText(original, pendingAppend.body), original + "\nNew paragraph");
assert.equal(appendNoteText("Keep this exactly  \n\n", "\n  new\n"), "Keep this exactly  \n\n\n  new\n");
assert.equal((await noteOwner("end_chat", { id: approvalId })).status, "revoked");
await as("authenticated", owner, session);
assert.equal((await applyNote(queuedAppend.id, 32)).status, "revoked");

const createNote = { requestId: crypto.randomUUID(), title: "New Personal note", body: "Private new note text" };
const queuedCreate = await noteCall("create_personal_note", createNote);
assert.equal(queuedCreate.status, "queued");
assert.deepEqual(await noteCall("create_personal_note", createNote), queuedCreate);
await as("authenticated", owner, session);
assert.equal((await applyNote(queuedCreate.id, 32)).status, "applied");
assert.equal((await scalar("select get_vault() as v")).high_water, 33);
assert.equal((await noteCall("list_personal_notes")).status, "sync_needed");
assert.equal((await share("publish", 33, 30)).status, "published");
const askOther = await newApproval(otherChat);
assert.notEqual(askOther.structuredContent.approvalId, approvalId);
const otherApproval = askOther.structuredContent.approvalId;
assert.equal((await decide(otherApproval, askOther._meta.jnotesCardToken, "note", "allow", otherChat)).result.structuredContent.status, "approved");
const expiredRead = await readNote(otherApproval, crypto.randomUUID(), otherChat);
assert.equal((await finishRead(expiredRead.id, 33, 30)).status, "ready");
await db.exec("reset role");
await db.query("update jnotes_private.chatgpt_note_job set expires_at=now()-interval '1 minute' where id=$1", [expiredRead.id]);
assert.equal((await getNoteAction(expiredRead.id, otherChat)).status, "expired");
await db.exec("reset role");
assert.equal(await scalar("select payload as v from jnotes_private.chatgpt_note_job where id=$1", [expiredRead.id]), null);

assert.equal((await noteOwner("disable")).status, "disabled");
assert.equal((await noteCall("create_personal_note", { title: "Unapproved", requestId: crypto.randomUUID() })).status, "disabled");
assert.equal((await noteCall("list_personal_notes")).status, "disabled");
assert.equal((await share("publish", 33, 30)).status, "changed");
assert.equal((await share("enable", 32, 30)).status, "changed");
assert.equal((await share("enable", 33, 30)).status, "published");
assert.ok((await noteOwner("history")).actions.some((action: any) => action.kind === "edit" && action.state === "applied"));
console.log("PASS: one-time account link, chat-scoped in-app approval, full edits, concurrent revisions, token refresh, revocation, and private reads.");

const task = (id: string, revision: number, repeating: boolean) => ({
  id, revision, title: "Duplicate task", flags: [], repeating,
  createdAt: "2026-11-25T10:00:00Z", lastCompletedAt: null,
});
assert.equal((await post("/chatgpt/replace", ownerBearer, {
  grant: noteGrant, epoch: restoredPersonalEpoch, cursor: 33, projectionVersion: 2,
  tasks: [task(id, 30, true), task(nextRecord.id, 1, false)],
})).status, 200);
const trashId = crypto.randomUUID();
const trash = (requestId: string, taskIds: string[]) => noteRpc("request_personal_todo_trash", { requestId, taskIds });
const trashedTask = await trash(trashId, [id]);
assert.deepEqual(trashedTask.result.structuredContent.tasks.map((row: any) => row.id), [id]);
const trashToken = trashedTask.result._meta.jnotesCardToken;
const taskPending = async (trash = true) =>
  (await (await post("/chatgpt/pending", ownerBearer, { grant: noteGrant, trash })).json()).action;
assert.equal(await taskPending(), null, "a proposed move cannot queue without approval");
assert.equal((await decide(trashId, trashToken, "trash", "allow", otherChat)).error.code, -32602);
assert.equal((await trash(trashId, [nextRecord.id])).error.code, -32602);
assert.equal((await decide(trashId, trashToken, "trash")).result.structuredContent.status, "approved");
assert.equal((await decide(trashId, trashToken, "trash")).result.structuredContent.status, "approved");
assert.equal(await taskPending(false), null, "legacy sync cannot claim trash");
const pendingTrash = await taskPending();
assert.equal(pendingTrash.kind, "trash");
assert.equal(pendingTrash.target, id);
await as("authenticated", owner, session);
const applyTrash = (actionId: string, cursor: number, changes: unknown[]) =>
  scalar("select chatgpt_apply_task_action($1,$2,$3,$4,$5,$6,false) as v", [
    noteGrant, actionId, restoredPersonalEpoch, cursor, device, JSON.stringify(changes),
  ]);
await denied("select chatgpt_apply_task_action($1,$2,$3,33,$4,$5,false)", [
  noteGrant, pendingTrash.id, restoredPersonalEpoch, device, JSON.stringify([{ id: nextRecord.id, revision: 30, envelope }]),
]);
assert.equal((await applyTrash(pendingTrash.id, 33, [{ id, revision: 30, envelope }])).status, "applied");
assert.equal((await applyTrash(pendingTrash.id, 33, [{ id, revision: 30, envelope }])).status, "applied");
await db.exec("reset role");
assert.equal(await scalar("select deleted as v from public.records where id=$1", [id]), true);
assert.equal(await scalar("select deleted as v from public.records where id=$1", [nextRecord.id]), false);
assert.deepEqual((await noteCall("get_personal_todo_trash", { approvalId: trashId })).items, [{ taskId: id, status: "applied" }]);
assert.equal((await noteCall("get_personal_todo_trash", { approvalId: trashId }, otherChat)).status, "missing");
await as("authenticated", owner, session);
assert.equal((await scalar("select commit_operation($1,34,$2,$3,$4,31,$5,false) as v", [
  restoredPersonalEpoch, crypto.randomUUID(), device, id, envelope,
])).seq, 35);
await db.exec("reset role");
assert.equal(await scalar("select deleted as v from public.records where id=$1", [id]), false);

assert.equal((await post("/chatgpt/replace", ownerBearer, {
  grant: noteGrant, epoch: restoredPersonalEpoch, cursor: 35, projectionVersion: 2,
  tasks: [task(id, 32, true), task(nextRecord.id, 1, false)],
})).status, 200);
const secondTrashId = crypto.randomUUID();
const secondTrash = await trash(secondTrashId, [id, nextRecord.id]);
assert.equal((await decide(secondTrashId, secondTrash.result._meta.jnotesCardToken, "trash")).result.structuredContent.status, "approved");
await as("authenticated", owner, session);
assert.equal((await scalar("select commit_operation($1,35,$2,$3,$4,32,$5,false) as v", [
  restoredPersonalEpoch, crypto.randomUUID(), device, id, envelope,
])).seq, 36);
const statusBatch = (await noteCall("get_personal_todo_trash", { approvalId: secondTrashId })).items;
for (let count = 0; count < 2; count++) {
  const action = await taskPending();
  await as("authenticated", owner, session);
  const rev = action.target === id ? 32 : 1;
  const { high_water: cursor } = await scalar("select get_vault() as v");
  const result = await applyTrash(action.id, cursor, [{ id: action.target, revision: rev, envelope }]);
  assert.equal(result.status, action.target === id ? "skipped" : "applied");
}
assert.deepEqual(statusBatch.map((item: any) => item.taskId), [id, nextRecord.id]);
assert.deepEqual((await noteCall("get_personal_todo_trash", { approvalId: secondTrashId })).items, [
  { taskId: id, status: "skipped" }, { taskId: nextRecord.id, status: "applied" },
]);
assert.equal(await taskPending(), null);
console.log("PASS: one card decision for exact Trash targets, duplicate isolation, stale revisions, idempotency, and restore.");

// Test server commits in a connector session with no client applying its job queue.
const master = new Uint8Array(32).fill(9);
const seed = expand(master, "chatgpt-write/x25519");
const privateKey = await importDirectPrivateKey(seed);
seed.fill(0);
const point = new Uint8Array(32);
point[0] = 9;
const pointKey = await crypto.subtle.importKey("raw", point, "X25519", false, []);
const writeKey = encodeDirectBytes(new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: pointKey }, privateKey, 256)));
await as("authenticated", other, otherSession);
await denied("select chatgpt_enable_direct_saves($1,$2,$3)", [restoredPersonalEpoch, key, writeKey]);
await as("authenticated", owner, session);
await denied("select chatgpt_direct_save('prepare','{}')");
await scalar("select chatgpt_enable_direct_saves($1,$2,$3) as v", [restoredPersonalEpoch, key, writeKey]);
assert.equal((await scalar("select chatgpt_todo_status() as v")).directSaves, true);
const stableTask = { ...newPayload("task", "Encrypted recurring task"), description: "Private description with slash / and emoji 🧪", repeat_on_complete: true };
const identity = { deployment: bootstrap.deployment_id, owner, keyId: key };
const encryptedTask = await seal(master, key, jsonBytes(stableTask), recordAAD(identity.deployment, owner, key, stableTask.id, 1, false));
const taskSeed = await scalar("select commit_operation($1,0,$2,$3,$4,0,$5,false) as v", [
  restoredPersonalEpoch, crypto.randomUUID(), device, stableTask.id, encryptedTask,
]);
assert.equal(taskSeed.status, "OK");
assert.equal((await post("/chatgpt/replace", ownerBearer, {
  grant: noteGrant, epoch: restoredPersonalEpoch, cursor: taskSeed.seq, projectionVersion: 2,
  tasks: [{ ...task(stableTask.id, 1, true), title: stableTask.title, createdAt: stableTask.created_at }],
})).status, 200);
assert.equal((await noteOwner("publish", { grant: noteGrant, cursor: taskSeed.seq, epoch: restoredPersonalEpoch, notes: [] })).status, "published");

const directTaskRequest = { requestId: crypto.randomUUID(), title: "Server-saved task" };
const directTask = await noteCall("create_personal_todo", directTaskRequest);
assert.equal(directTask.status, "applied");
assert.equal((await noteCall("create_personal_todo", directTaskRequest)).actionId, directTask.actionId);
const directNoteRequest = { requestId: crypto.randomUUID(), title: "Server-saved note", body: "Body saved with owner-only encryption." };
const directNote = await noteCall("create_personal_note", directNoteRequest);
assert.equal(directNote.status, "applied");
assert.equal((await noteCall("create_personal_note", directNoteRequest)).noteId, directNote.noteId);
assert.deepEqual((await noteCall("list_personal_notes")).notes, [{ id: directNote.noteId, title: directNoteRequest.title }]);
assert.deepEqual((await noteCall("list_personal_todos")).tasks.map((item: any) => item.id), [stableTask.id, directTaskRequest.requestId]);

const directComplete = await noteCall("complete_personal_todo", { taskId: stableTask.id });
assert.equal(directComplete.status, "applied");
assert.equal((await noteCall("complete_personal_todo", { taskId: stableTask.id })).actionId, directComplete.actionId);
const firstSuccessor = nextRepeatId(stableTask.id);
const secondSuccessor = nextRepeatId(firstSuccessor);
assert.equal((await noteCall("complete_personal_todo", { taskId: firstSuccessor })).status, "applied");
const directTrashId = crypto.randomUUID();
const directTrash = await trash(directTrashId, [secondSuccessor, directTaskRequest.requestId]);
assert.equal(directTrash.result.structuredContent.status, "pending");
const directTrashDecision = await decide(directTrashId, directTrash.result._meta.jnotesCardToken, "trash");
assert.deepEqual(directTrashDecision.result.structuredContent.items.map((item: any) => item.status), ["applied", "applied"]);
assert.deepEqual((await noteCall("list_personal_todos")).tasks, []);
assert.equal((await noteCall("list_personal_notes")).notes[0].id, directNote.noteId);
await as("authenticated", owner, session);
const directPage = await scalar("select get_changes($1,$2,50) as v", [restoredPersonalEpoch, taskSeed.seq]);
assert.equal(directPage.changes.length, 8, "a retry does not allocate an extra revision");
for (const remote of directPage.changes) {
  assert.doesNotMatch(JSON.stringify(remote.envelope), /Server-saved|owner-only encryption|Private description/);
  const record = await decodeRecord(master, identity, remote);
  if (remote.id === directNote.noteId) assert.equal(record.body, directNoteRequest.body);
  else if (remote.id === directTaskRequest.requestId) assert.equal(record.title, directTaskRequest.title);
  else assert.equal(record.description, stableTask.description);
}
const finalTask = directPage.changes.find((remote: any) => remote.id === secondSuccessor && remote.deleted);
assert.equal(finalTask.envelope.source.id, stableTask.id, "successors keep a bounded copy of the original ciphertext");
assert.equal((await decodeRecord(master, identity, finalTask)).completed_at, null);
await assert.rejects(decodeRecord(master, identity, { ...finalTask, deleted: false }));
console.log("PASS: server saves, duplicate retries, recurring task continuations, immediate Trash, shared projections, and owner-only decryption.");
// Movies are ordinary encrypted tasks; renames keep IDs, flags, descriptions and creation time.
const movieRequest = {requestId:crypto.randomUUID(),title:"Fixture movie",description:"Original description"};
assert.equal((await noteCall("create_personal_movie",movieRequest)).status,"applied");
assert.equal((await noteCall("list_personal_movies")).tasks[0].title,movieRequest.title);
const movieEdit = await noteCall("update_personal_movie",{taskId:movieRequest.requestId,title:"Renamed movie"});
assert.equal(movieEdit.status,"queued");
assert.equal((await post("/chatgpt/pending",ownerBearer,{grant:noteGrant,trash:true}).then(r=>r.json())).action,null);
const movieAction=(await post("/chatgpt/pending",ownerBearer,{grant:noteGrant,trash:true,movieUpdate:true}).then(r=>r.json())).action;
assert.equal(movieAction.id,movieEdit.actionId);
assert.equal(movieAction.title,"🎬 Renamed movie");
await as("authenticated",owner,session);
let movieCursor=(await scalar("select get_vault() as v")).high_water;
const movieRemote=(await scalar("select get_changes($1,$2,1) as v",[restoredPersonalEpoch,movieCursor-1])).changes[0];
const moviePayload=await decodeRecord(master,identity,movieRemote);
assert.equal(moviePayload.description,movieRequest.description);
const renamedMovie={...moviePayload,title:movieAction.title};
const movieEnvelope=await seal(master,key,jsonBytes(renamedMovie),recordAAD(identity.deployment,owner,key,moviePayload.id,2,false));
assert.equal((await scalar(applyQueued,[noteGrant,movieAction.id,restoredPersonalEpoch,movieCursor,device,JSON.stringify([{id:moviePayload.id,revision:1,envelope:movieEnvelope}]),false])).status,"applied");
movieCursor=(await scalar("select get_vault() as v")).high_water;
assert.equal((await post("/chatgpt/replace",ownerBearer,{grant:noteGrant,epoch:restoredPersonalEpoch,cursor:movieCursor,projectionVersion:2,
  tasks:[{...task(moviePayload.id,2,false),title:renamedMovie.title,createdAt:moviePayload.created_at}]})).status,200);
assert.equal((await noteCall("complete_personal_movie",{taskId:moviePayload.id})).status,"applied");
assert.deepEqual((await noteCall("list_personal_movies")).tasks,[]);
const books = await noteCall("list_personal_books");
assert.ok(!books.books || books.books.every((book:any)=>!book.title.startsWith("[JNotes book] ")));
const bookRequest={requestId:crypto.randomUUID(),title:"Fixture book",fields:{author:"Author",status:"reading",page:"12"}};
const bookResult=await noteCall("create_personal_book",bookRequest);
assert.equal(bookResult.status,"applied");
await as("authenticated",owner,session);
const bookCursor=(await scalar("select get_vault() as v")).high_water;
const bookRemote=(await scalar("select get_changes($1,$2,1) as v",[restoredPersonalEpoch,bookCursor-1])).changes[0];
const bookPayload=await decodeRecord(master,identity,bookRemote);
assert.equal(bookPayload.title,"[JNotes book] Fixture book");
assert.equal(JSON.parse(bookPayload.body).page,"12");
console.log("PASS: movie creation, update compatibility, revisioned rename, watched and book creation.");
await hostedAcceptance({ select: scalar, as: (role, user, sid) => role === "postgres" ? db.exec("reset role").then(() => {}) : as(role, user, sid),
  denied, rpc: sqlRpc, owner, session, ownerBearer, access: noteTokens.access_token, epoch: restoredPersonalEpoch, keyId: key,
  master, deployment: bootstrap.deployment_id, writeKey, device, grant: noteGrant,
  ...(pg && { race: (args) => Promise.all(args.map(async (fields) => {
    const connection = new pg.Client({ connectionString: serverURL });
    await connection.connect();
    try {
      await connection.query("set role jnotes_hosted_editor");
      return (await connection.query("select jnotes_private.hosted_note_worker('commit',$1) as v", [fields])).rows[0].v;
    } finally { await connection.end(); }
  })) }),
});
await db.close();
