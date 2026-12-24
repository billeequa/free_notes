# JNotes hosted editor

**Status:** Hosted editing is deployed to production as of JNotes 1.14.0. Personal use must go through `https://j4notes.pages.dev/` and its JNotes MCP connector; no staging website or staging connector is required. The original public hosted-staging website is retired from personal use. The staging instructions below are retained only for isolated, disposable developer acceptance tests, not for accessing a real owner account. See [the ChatGPT integration guide](../docs/web-sync/chatgpt-todo.md) for current user-facing behavior.

The Personal website keeps its existing OAuth and MCP endpoint. The Supabase Edge Function checks OAuth and chat binding, seals search titles and task projections, and signs a bounded request to this Worker. The Worker holds the RSA private key and uses a restricted Postgres login through Hyperdrive. The only persistent copy of note plaintext is the owner's existing device copy. Supabase stores the ordinary vault ciphertext and a separate wrapper for each current enabled head.

A Worker runtime compromise can expose its software key. Treat the Cloudflare account, deploy role, GitHub workflow credentials, and the Edge signing key as separate trust boundaries. A stolen Worker key plus old wrappers from backups may expose retained revisions. Owner disable revokes live access and removes the current wrapper. Local notes and the vault password and recovery code remain usable if the Worker or its keys disappear.

## Disposable developer staging (historical setup)

- Prepare a disposable Supabase project with its own Personal Pages host, one test owner and generated documents. Never transfer a real owner's export to staging.
- Apply the existing migrations followed by the hosted migrations with the capability row disabled. Provision a restricted Postgres login with only `jnotes_hosted_editor` membership. The role can execute only the hosted decision and nonce RPCs and needs no application table privileges. Configure a short session/statement timeout and leave bind parameter logging off. Do not grant the login the `postgres` or `service_role` role.
- Create a Hyperdrive binding to the restricted login using the database provider's TLS endpoint. Disable Hyperdrive query caching. Use separate credentials and a separate binding for each environment. Verify anonymous, owner, role and cross-workspace denial before testing the runtime.
- Start with `wrangler.example.jsonc`. Copy it to `wrangler.local.jsonc`, set the Hyperdrive ID and an account-unique rate limiter namespace, and fill in the public environment variables. Keep CPU and rate limits. Configure Cloudflare so request/response bodies and authorization headers never reach logs.
- Run `node prepare-keys.mjs staging <Personal HTTPS origin> <Worker HTTPS origin> </tmp/new-directory>`. Before using the generated files, review their recipient fingerprint. Update the release-controlled `config/hosted-recipients.json` with that environment's public pin. Only the public pin and public recipient belong in a repo. Use a secure secret store for the private output and remove transient copies after provisioning.
- Install `worker-secrets.json` via Wrangler secret bulk and `edge.env` via the Supabase secrets CLI or dashboard. Deploy the Worker and Edge Function. In the staged Pages project set `JNOTES_PERSONAL_ORIGIN` and `JNOTES_EDGE_URL` for the proxy. Set `VITE_JNOTES_CHATGPT_ORIGIN` and `VITE_JNOTES_CHATGPT_SUPABASE` at web build time for that same staging pair. Preserve the Personal-only route checks and a separate staging OAuth connection.
- Set the public recipient fields in `jnotes_private.hosted_note_config` using the reviewed `recipient.json`, leaving `enabled=false` until the Worker, Edge and updated clients are available. Use separate account credentials, audiences, keys, bindings and data for staging and production.
- Enable only on the disposable owner and run the spec's actual ChatGPT and device tests. Verify logs, note history, readback while devices are offline, revocation and phone convergence. Test a competing unsynced draft and export/restore with the Worker unavailable.

No secret belongs in a command argument, GitHub, a staged Pages bundle, an APK, a database query result returned to ChatGPT, or a chat message. The sample configuration does not itself perform a production rollout; the actual production deployment is live. Record provider plan, costs and backups in the deployment record before running production. See [Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/) and [Hyperdrive / Supabase](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/supabase/).

## Update and rollback

Use the existing signed Android package, keeping its application ID and signing certificate. Before production, verify an in-place upgrade with a populated signed test install, a readable backup, unsynced local changes, and the existing recovery code. Ship both compatible clients before enrolling notes. Confirm a regular sync opens new canonical revisions and the old reader stops safely on unsupported writes instead of discarding a draft.

- Review enabled notes and active chat grants in Personal Settings. Ending a note's chat grant only revokes that grant. Disabling a note or all hosting can be done with an authenticated owner session during a Worker outage. Disconnecting clears the live wrappers and disables the future-note setting.
- To stop hosted reads and writes during an incident, set `hosted_note_config.enabled=false`. In-flight Worker requests fail their final authority check. Leave additive migrations in place. Disable hosted access before retiring backend support, while retaining the committed vault ciphertext and history.
- For normal key rotation, release the next pin on both clients and make both public pins and both private versions available to the Worker. Select the next public record in the config. Run `rotate.mts` under a separate `jnotes_hosted_rotator` login with TLS, the independently verified next fingerprint, and the old private material in private files. Review changed results and repeat the scan until no live wrapper uses the prior version. Keep in-flight retries and backup retention in mind before retiring the old key. When a key is suspected compromised, disable hosting and write fresh revision keys from a trusted client under a new recipient.
- Use an admin-only scheduled call to `jnotes_private.hosted_note_maintain()` to sweep audit metadata older than 30 days and eligible closed grant receipts older than 14 days. Keep this job separate from connector and runtime credentials.
- Archive only the canonical encrypted export. Restore it into an empty development target and verify ordinary password and recovery-code reads while the Worker is inaccessible. A restored vault starts with a new authorization epoch.

## Verification

Run `npm --prefix web ci`, `npm --prefix hosted-editor ci`, `npm --prefix hosted-editor run check`, `npm --prefix hosted-editor test`, `npm --prefix web test`, `npm --prefix web run test:sql`, `node --test server/server.test.mjs`, and the Pages and Android builds. The SQL suite accepts `JNOTES_TEST_POSTGRES_URL` for a disposable localhost PostgreSQL server and then runs the two-connection contention tests against the real engine. The Worker example config can be dry-run bundled without account access. Deployed Cloudflare, Supabase, and physical device acceptance are separate release checks.

## Automatic Worker deploys from GitHub

Use a dedicated Cloudflare Pages build project connected to `billeequa/free_notes`.
Use `hosted-note-editing` as the staging production branch in Pages and disable
all preview branches before adding credentials. Cloudflare Pages builds on Git
push and Wrangler deploys the separate staging Worker. Use a separate Pages
build project and token on `main` for production after staging acceptance.
The existing website keeps its independent Pages project.

| Cloudflare Pages build setting | Value |
| --- | --- |
| Staging project | `jnotes-hosted-editor-build-staging` |
| Framework preset | None |
| Root directory | `hosted-editor` |
| Build command | `npm ci && npm run check && node configure-worker.mjs && ./node_modules/.bin/wrangler deploy --config wrangler.local.jsonc && mkdir -p .pages && printf 'Not found' > .pages/404.html` |
| Build output directory | `.pages` |
| Preview deployments | None |
| Build credential | Encrypted `CLOUDFLARE_API_TOKEN`, set only for the Pages production environment |

Create the account-owned token under the target Worker's **Settings → Builds →
API token for external CI/CD**. Confirm Editor access to just that Worker.
Cloudflare's native Workers Builds currently requires a user-owned token.
The dedicated Pages project publishes only a static 404 response and has
no Pages Functions. Protect the deployment branch and keep `hosted-editor`
free of Pages Functions so the build credential stays in Cloudflare's CI.

Set these **build variables** in the Pages production environment.
They contain deployment metadata only. The configuration helper validates
the target Worker, branch, and HTTPS origins before Wrangler can deploy.

| Variable | Value |
| --- | --- |
| `JNOTES_HOSTED_TARGET` | `staging` or `production`. |
| `JNOTES_HYPERDRIVE_ID` | ID of the dedicated, uncached TLS database binding. |
| `JNOTES_RATE_LIMIT_NAMESPACE` | Distinct positive numeric namespace for that environment. |
| `JNOTES_EDGE_ISSUER` | Personal Pages HTTPS origin for that environment. |
| `JNOTES_EDGE_KEY_ID` | `staging-1` or `production-1`, matching the deployed signing configuration. |
| `JNOTES_HOSTED_WORKER_ORIGIN` | HTTPS workers.dev origin of that environment's Worker. |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account owning that Worker. |
| `SKIP_DEPENDENCY_INSTALL` | `1` because the build command runs `npm ci`. |
| `WRANGLER_SEND_METRICS` | `false`. |

Keep the Cloudflare build token in Cloudflare's build settings, the Worker
runtime keys in Cloudflare Worker secrets, the Postgres password in
Hyperdrive, and the Edge signing key in Supabase Edge Function secrets.
GitHub holds the source, public recipient pins and these instructions.
Do not put credentials in GitHub files, environment secrets, workflow
variables, artifacts, or logs. Wrangler preserves dashboard-managed
variables and secrets on subsequent Git-triggered deployments.

Verify the first build and confirm an unsigned POST to `/v1/note/read`
receives HTTP 401. Enable the staging database capability only after all
runtime secrets and the database binding are in place. Run the staged
ChatGPT edit and Android in-place upgrade checks before enabling production.
