import assert from "node:assert/strict";
import { createHandler, issuer } from "../functions/chatgpt-todo/handler.ts";
import { createHostedEditor } from "../../hosted-editor/editor.ts";
import { encodeDirectBytes } from "../functions/chatgpt-todo/direct-crypto.ts";
import { importHostedRecipient, sealHosted } from "../functions/chatgpt-todo/hosted-crypto.ts";
import { decodeRecord } from "../../protocol/direct.ts";
import { jsonBytes, seal } from "../../protocol/crypto.ts";
import { newPayload, recordAAD } from "../../protocol/types.ts";

type Json = Record<string, unknown>;
type Dependencies = {
  select: (query: string, args?: any[]) => Promise<any>;
  as: (role: string, owner?: string, session?: string) => Promise<void>;
  denied: (query: string, args?: any[]) => Promise<void>;
  rpc: Parameters<typeof createHandler>[0];
  owner: string; session: string; ownerBearer: string; access: string; epoch: string; keyId: string; master: Uint8Array;
  deployment: string; writeKey: string; device: string; grant: string;
  race?: (args: [Json, Json]) => Promise<Json[]>;
};

export async function hostedAcceptance(deps: Dependencies) {
  const { select, as, denied, rpc, owner, session, ownerBearer, access, epoch, keyId, master, deployment, writeKey, device, grant } = deps;
  const version = "cloudflare/jnotes-hosted/test/versions/1";
  const signing = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]) as CryptoKeyPair;
  const wrapping = await crypto.subtle.generateKey({ name: "RSA-OAEP", hash: "SHA-256", modulusLength: 3072,
    publicExponent: Uint8Array.of(1, 0, 1) }, false, ["encrypt", "decrypt"]) as CryptoKeyPair;
  const spki = await crypto.subtle.exportKey("spki", wrapping.publicKey);
  const fingerprint = encodeDirectBytes(new Uint8Array(await crypto.subtle.digest("SHA-256", spki)));
  const pin = new Map([[version, fingerprint]]);
  const encoded = encodeDirectBytes(new Uint8Array(spki));
  const recipient = await importHostedRecipient(encoded, { keyVersion: version, fingerprint }, pin);
  const fingerprintKey = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const transport = { issuer, audience: "hosted-synthetic", keyId: "synthetic-signing" };
  let beforeUnwrap: (() => Promise<void>) | undefined;
  let injectFailure: (() => Promise<void>) | undefined;
  let sawWorkerContext: Json | undefined;
  let lastCommit: Json | undefined;
  const worker = createHostedEditor({
    transport: { ...transport, publicKey: signing.publicKey }, fingerprintKey, recipientPins: pin,
    async takeNonce(nonce, time) {
      await as("jnotes_hosted_editor");
      return select("select jnotes_private.hosted_note_take_nonce($1,$2) as v", [nonce, time.toISOString()]);
    },
    async sql(action, fields) {
      if (action === "commit") {
        lastCommit = fields;
        await injectFailure?.();
      }
      await as("jnotes_hosted_editor");
      const data = await select("select jnotes_private.hosted_note_worker($1,$2) as v", [action, fields]);
      if (action === "prepare") sawWorkerContext = data.context;
      return data;
    },
    async unwrap(keyVersion, bytes) {
      assert.equal(keyVersion, version);
      await beforeUnwrap?.();
      return new Uint8Array(await crypto.subtle.decrypt("RSA-OAEP", wrapping.privateKey, bytes));
    },
  });
  const handler = createHandler(rpc, "synthetic-service-key", { ...transport, signingKey: Promise.resolve(signing.privateKey),
    origin: "https://synthetic-editor.example.test", pins: pin, fetcher: worker });
  const post = (path: string, token: string, body: Json) => handler(new Request(issuer + path, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(body),
  }));
  const fromOwner = async (action: string, fields: Json) => {
    const response = await post("/chatgpt/notes", ownerBearer, { action, ...fields });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const tool = async (name: string, args: Json, chat = "hosted-chat-a") => {
    const response = await post("/mcp", access, { jsonrpc: "2.0", id: 7, method: "tools/call", params: {
      name, arguments: args, _meta: { "openai/session": chat },
    } });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).result;
  };
  const call = async (name: string, args: Json = {}, chat?: string) => (await tool(name, args, chat)).structuredContent;
  const approve = async (id: string, chat?: string) => {
    const approval = await tool("request_personal_note_access", { noteId: id }, chat);
    const { approvalId, status } = approval.structuredContent;
    assert.equal(status, "pending");
    assert(!approval.structuredContent.jnotesCardToken);
    const decision = await call("decide_jnotes_approval", { kind: "note", approvalId, decision: "allow",
      token: approval._meta.jnotesCardToken }, chat);
    assert.equal(decision.status, "approved");
    return approvalId as string;
  };
  const state = async () => {
    await as("authenticated", owner, session);
    return select("select get_vault() as v");
  };
  const legacySave = async (id: string, body: Json, base: number) => {
    const encrypted = await seal(master, keyId, jsonBytes(body), recordAAD(deployment, owner, keyId, id, base + 1, false));
    await as("authenticated", owner, session);
    return select("select commit_operation($1,0,$2,$3,$4,$5,$6,false) as v",
      [epoch, crypto.randomUUID(), device, id, base, encrypted]);
  };
  await as("postgres");
  await select("update jnotes_private.hosted_note_config set enabled=true,key_version=$1,fingerprint=$2,spki=$3 where singleton",
    [version, fingerprint, encoded]);
  await as("jnotes_hosted_editor");
  await denied("select * from public.records");
  await denied("select * from public.record_history");
  await denied("select * from jnotes_private.hosted_note_head");
  await denied("select public.hosted_note_capabilities()");
  await as("authenticated", owner, session);
  await denied("select jnotes_private.hosted_note_worker('prepare','{}')");
  await denied("select * from jnotes_private.note_title_entry");
  assert.equal((await select("select hosted_note_capabilities() as v")).futureNotes, false);

  const original = { ...newPayload("note", "Fixture gift list"), body: "Alice\r\nJoe\r\nSam 🧪\r\n",
    extra_metadata: { stable: true } };
  assert.equal((await legacySave(original.id, original, 0)).status, "OK");
  let cursor = (await state()).high_water;
  assert.equal((await fromOwner("publish", { grant, cursor, epoch, notes: [{ id: original.id, revision: 1, title: original.title }] })).status, "published");
  const taskProjection = [{ id: crypto.randomUUID(), revision: 1, title: "Recheck fixture", flags: [], repeating: false,
    createdAt: new Date().toISOString(), lastCompletedAt: null }];
  assert.equal((await post("/chatgpt/replace", ownerBearer, { grant, cursor, epoch, projectionVersion: 2,
    tasks: taskProjection })).status, 200);

  const pre = await tool("request_personal_note_access", { noteId: original.id });
  assert.equal(pre.structuredContent.accessMode, "device");
  const legacyId = pre.structuredContent.approvalId;
  await call("decide_jnotes_approval", { kind: "note", approvalId: legacyId, decision: "allow",
    token: pre._meta.jnotesCardToken });
  const waiting = await call("read_personal_note", { approvalId: legacyId, requestId: crypto.randomUUID() });
  assert.equal(waiting.status, "queued");

  const generation = crypto.randomUUID();
  const baseContext = { deployment, owner, epoch, keyId, id: original.id, deleted: false, generation };
  const second = await sealHosted(writeKey, { ...baseContext, revision: 2 }, original, recipient);
  const enroll = { noteId: original.id, title: original.title, mode: "enable", base: 1, device, floor: cursor, epoch,
    keyId, generation, op: crypto.randomUUID(), settingsVersion: 0, deleted: false, kind: "standard", ...second };
  const enrolled = await fromOwner("hosted_commit", enroll);
  assert.equal(enrolled.status, "OK", JSON.stringify(enrolled));
  assert.equal(enrolled.revision, 2);
  assert.equal((await fromOwner("hosted_commit", enroll)).revision, 2);
  assert.equal((await call("get_personal_note_access", { approvalId: legacyId })).status, "revoked");
  assert.equal((await call("get_personal_note_action", { actionId: waiting.id })).body, undefined);
  await assert.rejects(legacySave(original.id, original, 2), /HOSTED_CLIENT_UPDATE_REQUIRED/);
  assert.deepEqual((await call("list_personal_notes")).notes, [{ id: original.id, mode: "hosted", title: original.title }]);

  const a = await approve(original.id);
  const b = await approve(original.id, "hosted-chat-b");
  assert.notEqual(a, b);
  const read = (approvalId = a, extra: Json = {}, chat?: string) =>
    call("read_personal_note", { approvalId, requestId: crypto.randomUUID(), ...extra }, chat);
  const edit = (revision: number, changes: Json, requestId = crypto.randomUUID(), approvalId = a, chat?: string) =>
    call("edit_personal_note", { approvalId, revision, requestId, ...changes }, chat);
  assert.equal((await read(a, {}, "hosted-chat-b")).status, "approval_needed");
  assert.equal((await edit(2, { body: "Guessed revision" })).status, "approval_needed");
  const initial = await read();
  assert.equal(initial.status, "ready", JSON.stringify(initial));
  assert.equal(initial.body, original.body);
  assert.equal(initial.revision, 2);
  assert.equal(initial.complete, true);

  const insertion = Buffer.byteLength("Alice\r\nJoe\r\n");
  const first = { title: "Fixture gift list 2", replaceRange: { startByte: insertion, endByte: insertion, text: "Giles Corey\r\n" } };
  const requestId = crypto.randomUUID();
  assert.equal((await edit(2, first, requestId)).revision, 3);
  assert.equal((await call("list_personal_todos")).tasks[0].title, taskProjection[0].title);
  assert.equal((await call("list_personal_notes")).notes[0].title, first.title);
  assert.equal((await call("get_personal_note_action", { actionId: requestId, approvalId: a })).status, "applied");
  const old = await read();
  assert.equal(old.body, "Alice\r\nJoe\r\nGiles Corey\r\nSam 🧪\r\n");

  await as("postgres");
  const prior = await select("select to_jsonb(r) as v from public.records r where id=$1", [original.id]);
  await select(`create function public.test_hosted_fail() returns trigger language plpgsql as
    $$begin raise exception 'INTENTIONAL_FIXTURE_ROLLBACK'; end$$`);
  await select(`create trigger test_hosted_fail before insert on jnotes_private.hosted_note_receipt
    for each row execute function public.test_hosted_fail()`);
  const corrected = { body: "Alice\r\nJoe\r\nGiles Corey book\r\nSam 🧪\r\n" };
  const retryId = crypto.randomUUID();
  assert.equal((await edit(3, corrected, retryId)).status, "temporarily_unavailable");
  await as("postgres");
  assert.deepEqual(await select("select to_jsonb(r) as v from public.records r where id=$1", [original.id]), prior);
  assert.equal(await select("select revision::int as v from jnotes_private.hosted_note_head where note_id=$1", [original.id]), 3);
  await select("drop trigger test_hosted_fail on jnotes_private.hosted_note_receipt");
  await select("drop function public.test_hosted_fail()");
  assert.equal((await edit(3, corrected, retryId)).revision, 4);
  assert.equal((await edit(2, first, requestId)).revision, 3);
  assert.equal((await edit(2, { body: "Different edit" }, requestId)).status, "request_id_reused");
  assert.equal((await edit(3, { title: "Stale revision" })).status, "changed");
  assert.equal((await read(b, {}, "hosted-chat-b")).body, corrected.body);
  assert.equal(sawWorkerContext?.generation, generation);
  assert(lastCommit?.wrapper);

  // Both ordinary clients use the same encrypted change feed. It contains
  // no hosted wrapper and the original and replacement versions are recoverable.
  await as("authenticated", owner, session);
  const changes = await select("select get_changes($1,$2,20) as v", [epoch, cursor - 1]);
  const records = changes.changes.filter((change: Json) => change.id === original.id);
  assert.deepEqual(records.map((item: Json) => item.revision), [1, 2, 3, 4]);
  assert(!JSON.stringify(records).includes("wrappedKey"));
  for (const [index, record] of records.entries()) {
    const clear = await decodeRecord(master, { deployment, owner, keyId }, record);
    assert.equal(clear.created_at, original.created_at.replace(/\.\d+Z$/, "Z"));
    assert.equal(clear.order, original.order);
    assert.deepEqual((clear as any).extra_metadata, original.extra_metadata);
    if (index === 3) assert.equal(clear.body, corrected.body);
  }

  // Stale device projection cursor cannot hide a current hosted title.
  const journal = newPayload("journal");
  await legacySave(journal.id, journal, 0);
  assert.equal((await call("list_personal_notes")).notes[0].id, original.id);
  assert.equal((await read()).status, "ready");

  if (deps.race) {
    const changed = await edit(4, { title: "Race seed" });
    assert.equal(changed.revision, 5);
    assert(lastCommit);
    const priorCommit = lastCommit;
    await read();
    // Capture two different requests prepared against the same immutable revision.
    const captured: Json[] = [];
    injectFailure = async () => {
      captured.push(lastCommit!);
      throw Error("Capture prepared operations for concurrent PostgreSQL commit");
    };
    await edit(5, { title: "Race A" });
    await edit(5, { title: "Race B" });
    injectFailure = undefined;
    assert.notEqual(lastCommit, priorCommit);
    const race = await deps.race([captured[0], captured[1]]);
    assert.deepEqual(race.map((item) => item.status).sort(), ["applied", "changed"]);
    console.log("PASS: two independent PostgreSQL connections racing a hosted save commit exactly one revision.");
  }

  // Revoke during unwrap, before final read authorization.
  beforeUnwrap = async () => { beforeUnwrap = undefined; await fromOwner("revoke", { id: b }); };
  assert.equal((await read(b, {}, "hosted-chat-b")).status, "revoked");
  assert.ok((await read()).body);
  await as("authenticated", owner, session);
  const cap = await select("select hosted_note_capabilities($1) as v", [original.id]);
  assert.equal(cap.generation, generation);
  assert.equal((await select("select hosted_note_disable($1,$2) as v", [original.id, generation])).status, "private");
  assert.equal((await read()).status, "revoked");
  assert.equal((await call("list_personal_notes")).notes[0].mode, "device");

  await as("authenticated", owner, session);
  assert.equal((await select("select hosted_note_set_default($1,0,true) as v", [epoch])).status, "saved");
  const newId = crypto.randomUUID();
  const hostedNew = await call("create_personal_note", { requestId: newId, title: "New opt-in fixture", body: "Created with devices offline." });
  assert.equal(hostedNew.status, "applied", JSON.stringify(hostedNew));
  assert.equal((await call("create_personal_note", { requestId: newId, title: "New opt-in fixture", body: "Created with devices offline." })).noteId, hostedNew.noteId);
  assert((await call("list_personal_notes")).notes.some((note: any) => note.id === hostedNew.noteId && note.mode === "hosted"));
  await assert.rejects(legacySave(crypto.randomUUID(), newPayload("note"), 0), /HOSTED_CLIENT_UPDATE_REQUIRED/);
  const book = await call("create_personal_book",{requestId:crypto.randomUUID(),title:"Hosted reading fixture",
    fields:{author:"Author",status:"reading",page:"10",notes:"Preserve me"}});
  assert.equal(book.status,"applied",JSON.stringify(book));
  const bookApproval=await approve(book.noteId);
  const bookRead=await call("read_personal_note",{approvalId:bookApproval,requestId:crypto.randomUUID()});
  assert.equal(bookRead.status,"ready");
  const updateArgs={approvalId:bookApproval,revision:bookRead.revision,currentTitle:bookRead.title,currentBody:bookRead.body,
    requestId:crypto.randomUUID(),fields:{page:"22"}};
  const updateBook=await call("update_personal_book",updateArgs);
  assert.equal(updateBook.status,"applied",JSON.stringify(updateBook));
  assert.equal((await call("update_personal_book",updateArgs)).status,"applied");
  const currentBook=await call("read_personal_note",{approvalId:bookApproval,requestId:crypto.randomUUID()});
  assert.equal(JSON.parse(currentBook.body).page,"22");
  assert.equal(JSON.parse(currentBook.body).notes,"Preserve me");
  const finishBook=await call("finish_personal_book",{approvalId:bookApproval,revision:currentBook.revision,
    currentTitle:currentBook.title,currentBody:currentBook.body,requestId:crypto.randomUUID()});
  assert.equal(finishBook.status,"applied",JSON.stringify(finishBook));
  const finishedBook=await call("read_personal_note",{approvalId:bookApproval,requestId:crypto.randomUUID()});
  assert.equal(JSON.parse(finishedBook.body).status,"finished");
  assert.equal(JSON.parse(finishedBook.body).page,"22");
  assert.equal(JSON.parse(finishedBook.body).notes,"Preserve me");
  await as("authenticated", owner, session);
  await select("select hosted_note_disable_all()");
  assert.equal((await select("select hosted_note_capabilities() as v")).futureNotes, false);
  await as("postgres");
  assert.equal(await select("select count(*)::int as v from jnotes_private.hosted_note_head"), 0);
  assert.equal(await select("select count(*)::int as v from jnotes_private.chatgpt_note_job where state='ready'"), 0);
  console.log("PASS: signed hosted Worker, owner-only enrollment, offline two-edit readback, encrypted history, replay, revocation, legacy guard, and transactional rollback.");
}
