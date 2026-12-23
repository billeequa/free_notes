# Connect JNotes to ChatGPT

In ChatGPT on the web, add the private custom MCP server **JNotes** at `https://j4notes.pages.dev/mcp`. Choose **OAuth** and **Client ID Metadata**. Sign in to JNotes and select **Connect to ChatGPT**. Check the box on that screen to share Personal note titles and allow note creation. Refresh an existing JNotes connection in ChatGPT to discover the updated tools. Manage the connection in Personal JNotes under **Settings → ChatGPT access**.

The connector shows active Personal task titles, flags, repeat status, and creation times. It includes the last completion time for a repeating task when available. Task descriptions, completed task details, journals, and the Work workspace stay private. Stop sharing from **Disconnect ChatGPT**.

## Personal notes

Ask ChatGPT to use a note. Click **Allow** in the JNotes card to give that conversation **Read + write** permission for the named note. The same conversation keeps that approval when you return to it. A new conversation asks separately. Agents can read, rename, append to, or rewrite the approved note, and note deletion stays in JNotes. Revoke a note or end access for its conversation in **Settings → ChatGPT access → Note access history**. Revocation stops queued operations before they apply. Content already returned may remain in the conversation.

JNotes verifies the note revision before a write. When you edit the note in JNotes during an agent edit, the agent can read the latest revision in the same chat before retrying. The client writes encrypted revisions with the vault key. An encrypted relay holds approved reads and queued edit text temporarily. JNotes erases that data after use, expiry, or revocation.

## Personal tasks

Task creation and completion use the connection's task write permission. To move tasks to Trash, review the exact items in the card and select **Move to Trash**. JNotes skips any item that changed since review. Moving a recurring task to Trash stops future occurrences until you restore it and preserves completed occurrences. Use **Restore from Trash** on the Personal website.

Android 1.13 registers a public encryption key during its first Personal sync after the update. After registration, ChatGPT can save new Personal notes, create and complete tasks, and apply approved Trash actions while all devices are offline. JNotes supplies the existing encrypted task content to the Android and web readers so that private descriptions are preserved, including on recurring successors. JNotes sync downloads the committed revisions during ordinary use. Update any other Android installations before registering this capability so they can read the new revisions.

Reading and editing an existing note still uses an unlocked Personal website or an Android app sync. Android schedules sync on launch, after local edits, on return to the app, and periodically as Android allows.

## Deployment

Apply the Supabase migrations in order, then deploy the `chatgpt-todo` Edge Function. Cloudflare Pages deploys the Personal website and MCP proxy from the production branch. Verify OAuth discovery and the unauthenticated MCP challenge on the public Pages origin. Run the PostgreSQL integration tests, then verify the approval card and return to the same conversation on each supported ChatGPT client.

### Reading and movie lists (1.15.1)

Movies remain prefixed Personal tasks. MCP exposes list, create, update title/description,
and mark watched; writes require the existing `tasks:write` scope. An update is a revision-bound
queued action applied by an updated JNotes web session or Android sync; old clients cannot claim it.
Creation and completion retain direct encrypted saves where enabled.

Books are ordinary structured notes. MCP lists book titles under note sharing, creates new
books with validated fields, and updates or finishes a book through the existing per-note
Read + edit approval and revision check. Provide the complete title and JSON body from an
approved read; the tool changes only explicit fields and maintains progress/finish timestamps.
Hosted books use existing hosted editing; private books retain device relay. No new access
to Work records, general note bodies, or deletion is granted.
