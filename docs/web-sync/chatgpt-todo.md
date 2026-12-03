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
