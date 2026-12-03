# Read JNotes tasks in ChatGPT

1. In **ChatGPT on the web → Plugins**, add a custom MCP server named **JNotes** with the URL `https://j4notes.pages.dev/mcp`. Select **OAuth** and **Client ID Metadata**. Install it privately in your personal workspace.
2. When ChatGPT asks you to connect, sign in to JNotes Personal with your usual JNotes account and choose **Approve read access**.
3. In a conversation, select **@JNotes** and ask it to list your active Personal tasks.

The connection shares the titles, flags, and repeat status of every current and future active Personal task in list order. ChatGPT can only read this list. Task descriptions, completed tasks, deleted tasks, notes, journals, and Work records are outside the grant. Authorization expires after 90 days. To revoke it immediately and clear the shared snapshot, open **JNotes Personal → Settings → ChatGPT access → Disconnect ChatGPT**. Past conversations can still contain task titles previously returned to ChatGPT.

JNotes refreshes the shared list when the updated Android app syncs or the Personal web app pulls changes. For an immediate refresh, use **Refresh shared tasks** in Personal Settings. If a newer cloud revision is pending, ChatGPT asks for sync before returning the list. Android-only changes reach ChatGPT once Web Sync uploads them.

## Deployment

Apply the `jnotes_chatgpt_todo` Supabase migration, then deploy the `chatgpt-todo` Edge Function. Existing Supabase runtime secrets supply its API credentials and the key derivation for encrypting the projection at rest. The Edge Function decrypts only this separate projection and never receives the notebook password or vault key. A service-role key rotation requires disconnecting and reconnecting to regenerate the projection with the new key.

Cloudflare Pages deploys the website and its MCP/OAuth routes from the production branch. The connector is bound to the managed JNotes Personal origin, the JNotes Supabase project, and ChatGPT's stable OAuth client and callback. Once deployed, check the OAuth discovery documents and confirm an unauthenticated MCP request receives a 401 with the protected-resource metadata URL. Run an end-to-end connection test using synthetic tasks before relying on the integration with live tasks.
