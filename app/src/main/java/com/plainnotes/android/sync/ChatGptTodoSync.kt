package com.plainnotes.android.sync

import com.plainnotes.android.data.Workspace
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException

/** Publish only the synced base of an explicitly shared Personal To-Do list. */
internal object ChatGptTodoSync {
    private const val cloudOrigin = "https://aqamrwetutembtrxrfso.supabase.co"

    // A separate connection to ChatGPT never makes local/cloud sync fail.
    // Return true when a follow-up pull is needed for a complete new snapshot.
    fun update(api: SyncApi, store: SyncStore, cursor: Long, hasConflicts: Boolean): Boolean {
        if (api.workspace != Workspace.PERSONAL || api.url != cloudOrigin || hasConflicts) return false
        return try {
            val status = JSONObject(api.rpc("chatgpt_todo_status"))
            if (!status.getBoolean("linked")) return false
            val highWater = status.getLong("highWater")
            if (status.getLong("cursor") == highWater) return false
            if (cursor < highWater) return true
            if (cursor != highWater || store.meta("floor", "0").toLong() > cursor) return false

            val tasks = store.taskRecords().mapNotNull { record ->
                if (record.baseDeleted) return@mapNotNull null
                val task = record.base?.let(::JSONObject) ?: return@mapNotNull null
                task.takeIf { it.getString("kind") == "task" && it.isNull("completed_at") }
            }.sortedWith(compareBy({ it.getLong("order") }, { it.getString("id") }))
            val projection = JSONArray()
            tasks.forEach { task ->
                val flags = task.getJSONArray("flags")
                projection.put(JSONObject()
                    .put("title", task.getString("title"))
                    .put("flags", if (flags.length() == 0 && task.optBoolean("flagged")) JSONArray().put("legacy") else flags)
                    .put("repeating", task.optBoolean("repeat_on_complete")))
            }
            api.request("/functions/v1/chatgpt-todo/chatgpt/replace", JSONObject()
                .put("epoch", store.meta("epoch"))
                .put("cursor", cursor)
                .put("grant", status.getString("grant"))
                .put("tasks", projection))
            false
        } catch (_: IOException) {
            false
        } catch (_: org.json.JSONException) {
            false
        }
    }
}
