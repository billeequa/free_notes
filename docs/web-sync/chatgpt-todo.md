# Connect JNotes to ChatGPT

In ChatGPT on the web, add the private custom MCP server **JNotes** at `https://j4notes.pages.dev/mcp`. Choose **OAuth** and **Client ID Metadata**. Sign in to JNotes and select **Connect to ChatGPT**. Check the box on that screen to share Personal note titles and allow note creation. Refresh an existing JNotes connection in ChatGPT to discover the updated tools. Manage the connection in Personal JNotes under **Settings → ChatGPT access**.

The connector shows active Personal task titles, flags, repeat status, and creation times. It includes the last completion time for a repeating task when available. Task descriptions, completed task details, journals, and the Work workspace stay private. Stop sharing from **Disconnect ChatGPT**.

## Personal notes

Ask ChatGPT to use a note. Click **Allow** in the JNotes card to give that conversation **Read + write** permission for the named note. The same conversation keeps that approval when you return to it. A new conversation asks separately. Agents can read, rename, append to, or rewrite the approved note, and note deletion stays in JNotes. Revoke a note or end access for its conversation in **Settings → ChatGPT access → Note access history**. Revocation stops queued operations before they apply. Content already returned may remain in the conversation.

JNotes verifies the note revision before a write. When you edit the note in JNotes during an agent edit, the agent can read the latest revision in the same chat before retrying. The client writes encrypted revisions with the vault key. An encrypted relay holds approved reads and queued edit text temporarily. JNotes erases that data after use, expiry, or revocation.

## Personal tasks

Task creation and completion use the connection's task write permission. To move tasks to Trash, review the exact items in the card and select **Move to Trash**. JNotes skips any item that changed since review. Moving a recurring task to Trash stops future occurrences until you restore it and preserves completed occurrences. Use **Restore from Trash** on the Personal website.

An unlocked Personal website or Android 1.12.0 with Web Sync applies the new edit and Trash actions. Android schedules sync on launch, after local edits, on return to the app, and periodically as Android allows. Open the app or the unlocked website to apply a pending action sooner.

## Deployment

Apply the Supabase migrations in order, then deploy the `chatgpt-todo` Edge Function. Cloudflare Pages deploys the Personal website and MCP proxy from the production branch. Verify OAuth discovery and the unauthenticated MCP challenge on the public Pages origin. Run the PostgreSQL integration tests, then verify the approval card and return to the same conversation on each supported ChatGPT client.
