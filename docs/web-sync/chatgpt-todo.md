# Connect JNotes to ChatGPT

1. In ChatGPT on the web, add a private custom MCP server named **JNotes** with the URL `https://j4notes.pages.dev/mcp`. Choose **OAuth** and **Client ID Metadata**.
2. Open the JNotes connection in ChatGPT, sign in to JNotes with your usual account, and approve access.
3. In a conversation, select **@JNotes** to list Personal tasks. Existing connections can refresh the plugin to discover the new tools. The first request to create or complete a task prompts you to approve those permissions in JNotes.

The connector lists active Personal task titles, flags, creation times and repeat status. It includes the last completion time when a repeating task has a previous occurrence. Task descriptions, notes, journals, completed task details, and the Work workspace remain private to JNotes.

A create or complete request stays queued while the connection is authorized. If a task changes before a queued completion is applied, JNotes skips that request so you can confirm against the current task. An updated Android app with Web Sync enabled, or the unlocked Personal website, applies it during normal sync. Android schedules sync on launch, after local edits, on returning to the app if it last synced more than a minute ago, and periodically when Android allows background work. The action ID lets ChatGPT check whether JNotes has applied the request. To apply a queued action sooner, sync on Android or use **Refresh shared tasks** in Personal web Settings.

Authorization expires after 90 days. **JNotes Personal → Settings → ChatGPT access → Disconnect ChatGPT** revokes the grant and clears the shared snapshot and pending actions. Past conversations can still contain data returned earlier.

## Deployment

Apply the Supabase migrations in order, then deploy the `chatgpt-todo` Edge Function. Cloudflare Pages deploys the website and the proxy from the production branch. The Edge Function decrypts only the separate, authorized task projection and queued action content. The inbox is applied with the client-held vault key, and cloud sync commits a recurring completion and its successor together.

Verify OAuth discovery and the unauthenticated MCP challenge on the public Pages origin, then run the synthetic OAuth and queue flow in the SQL integration tests.

## Personal notes

Refresh the existing @JNotes connection in ChatGPT. On the Personal website, open **Settings → ChatGPT access → Enable note access**. This shares Personal note IDs and titles and allows new Personal notes. Work and journals stay private.

When ChatGPT requests an existing note, the JNotes card displays its title and the requested permission. **Read + write (append only)** allows reading the note and adding to the end. A single-use approval allows one read and, if approved, one append within five minutes. A one-hour session permits repeated operations on that note and can end early. An append uses the note revision last read under the same approval. Refresh the read after a concurrent edit.

For first-time in-chat approval, choose **Set up in-chat approval**, follow **Open JNotes pairing**, sign in, and enter the code from the card. Back in ChatGPT, choose **Check pairing**. Pairing is local to that ChatGPT browser or app. If the card is unavailable, use the approval link shown with the request. Personal **Settings → ChatGPT access** also shows pending requests, revocation controls, and access history.

The signed-in Personal website or Android 1.11.0 with Personal Web Sync processes queued note operations. If JNotes is waiting for a client, open the Android app or keep an unlocked Personal web session available. A ready read can be collected once for up to two minutes. The local JNotes client holds the vault key and saves new revisions. A separate encrypted relay carries the approved read response and queued action text. The relay discards payloads after retrieval, expiry, or revocation. Content already shared can remain in the conversation.

The same Cloudflare Pages origin and Supabase Edge Function serve the card and note tools. Apply the note migration before deploying the updated Edge Function. Production uses Supabase Cron to sweep expired relay data each minute.
