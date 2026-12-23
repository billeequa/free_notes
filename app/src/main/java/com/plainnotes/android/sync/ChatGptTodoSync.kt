package com.plainnotes.android.sync

import com.plainnotes.android.data.RepeatingTodos
import com.plainnotes.android.data.TodoItem
import com.plainnotes.android.data.Workspace
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.time.OffsetDateTime
import java.time.format.DateTimeParseException
import java.time.temporal.ChronoUnit

/** Access to the integration is separate from the client-held vault key. */
internal object ChatGptTodoSync {
    private const val cloudOrigin = "https://aqamrwetutembtrxrfso.supabase.co"
    private const val function = "/functions/v1/chatgpt-todo/chatgpt/"

    // Return true when another pull is needed after a queued action or competing write.
    fun update(api: SyncApi, store: SyncStore, cursor: Long, hasConflicts: Boolean, key: ByteArray): Boolean {
        if (api.workspace != Workspace.PERSONAL || api.url != cloudOrigin || hasConflicts) return false
        return try {
            val status = JSONObject(api.rpc("chatgpt_todo_status"))
            if (!status.getBoolean("linked")) return false
            val highWater = status.getLong("highWater")
            val grant = status.getString("grant")
            if (cursor < highWater) return true
            if (cursor != highWater || store.meta("floor", "0").toLong() > cursor) return false

            if (status.optBoolean("canWrite") && status.optBoolean("hasPending")) {
                val action = JSONObject(api.request(function + "pending", JSONObject().put("grant", grant).put("trash", true).put("movieUpdate", true)))
                    .optJSONObject("action")
                if (action != null && action.getString("grant") == grant && action.getString("epoch") == store.meta("epoch")) {
                    if (apply(api, store, action, cursor, key)) return true
                }
            }

            val registerDirectKey = status.has("directSaves") && !status.getBoolean("directSaves")
            if (status.getLong("cursor") == highWater && status.optInt("projectionVersion") == 2) {
                if (registerDirectKey) enableDirectSaves(api, store, key)
                return false
            }
            val records = store.taskRecords().mapNotNull { record ->
                record.base?.let { record to JSONObject(it) }
            }
            val pastCompletions = records.mapNotNull { (record, task) ->
                if (task.isNull("completed_at")) null else RepeatingTodos.nextId(record.id) to task.getString("completed_at")
            }.toMap()
            val projection = JSONArray()
            records.filter { (record, task) -> !record.baseDeleted && task.isNull("completed_at") }
                .sortedWith(compareBy({ it.second.getLong("order") }, { it.first.id }))
                .forEach { (record, task) ->
                    val flags = task.getJSONArray("flags")
                    val repeating = task.optBoolean("repeat_on_complete")
                    val createdAt = task.getString("created_at")
                    val lastCompletedAt = if (repeating) {
                        pastCompletions[record.id] ?: createdAt.takeIf { record.id.getOrNull(14) == '8' }
                    } else null
                    projection.put(JSONObject()
                        .put("id", record.id)
                        .put("revision", record.revision)
                        .put("title", task.getString("title"))
                        .put("flags", if (flags.length() == 0 && task.optBoolean("flagged")) JSONArray().put("legacy") else flags)
                        .put("repeating", repeating)
                        .put("createdAt", createdAt)
                        .put("lastCompletedAt", lastCompletedAt ?: JSONObject.NULL))
                }
            api.request(function + "replace", JSONObject()
                .put("epoch", store.meta("epoch"))
                .put("cursor", cursor)
                .put("grant", grant)
                .put("projectionVersion", 2)
                .put("tasks", projection))
            if (registerDirectKey) enableDirectSaves(api, store, key)
            false
        } catch (_: IOException) {
            false
        } catch (_: JSONException) {
            false
        } catch (_: DateTimeParseException) {
            false
        }
    }

    private fun enableDirectSaves(api: SyncApi, store: SyncStore, key: ByteArray) {
        api.rpc("chatgpt_enable_direct_saves", JSONObject()
            .put("p_epoch", store.meta("epoch"))
            .put("p_key_id", store.meta("key_id"))
            .put("p_public_key", SyncCrypto.chatGptPublicKey(key)))
    }

    private fun apply(api: SyncApi, store: SyncStore, action: JSONObject, cursor: Long, key: ByteArray): Boolean {
        val target = action.getString("target")
        val record = store.record(target)
        val synced = record?.takeUnless { it.baseDeleted }?.base?.let(::JSONObject)
        val at = OffsetDateTime.parse(action.getString("requestedAt")).truncatedTo(ChronoUnit.MILLIS)
        val kind = action.getString("kind")
        val trash = kind == "trash"
        val changes = mutableListOf<Pair<JSONObject, Long>>()
        val skipped = when (kind) {
            "create" -> {
                if (record != null) true
                else {
                    val newTask = TodoItem(id = target, title = action.getString("title"), description = action.optString("description", ""), addedAt = at)
                    changes += SyncPayload.task(newTask) to 0L
                    false
                }
            }
            "complete" -> if (record == null || synced == null || synced.getString("kind") != "task") true else {
                val original = SyncPayload.todo(synced)
                if (original.completedAt == null) {
                    val completed = RepeatingTodos.complete(listOf(original), target, at)
                    changes += SyncPayload.task(completed.first()) to record.revision
                    completed.getOrNull(1)?.let { next ->
                        if (store.record(next.id) == null) changes += SyncPayload.task(next) to 0L
                    }
                }
                false
            }
            "movie_update" -> if(record==null || synced==null || synced.getString("kind")!="task" ||
                !synced.isNull("completed_at") || !synced.getString("title").startsWith("🎬 ") ||
                (action.has("title") && !action.getString("title").startsWith("🎬 "))) true else {
                val original=SyncPayload.todo(synced)
                changes += SyncPayload.task(original.copy(title=action.optString("title",original.title),
                    description=action.optString("description",original.description))) to record.revision
                false
            }
            "trash" -> if (record == null || synced == null || synced.getString("kind") != "task" ||
                !synced.isNull("completed_at")) true else {
                changes += synced to record.revision
                false
            }
            else -> return false
        }
        val envelopes = JSONArray()
        for ((task, revision) in changes) {
            val taskId = task.getString("id")
            val aad = SyncCrypto.aad(store.meta("deployment"), store.meta("owner"), store.meta("key_id"),
                taskId, revision + 1, trash)
            val payload = SyncPayload.canonical(task).toByteArray(Charsets.UTF_8)
            val envelope = SyncCrypto.seal(key, store.meta("key_id"), payload, aad)
            envelopes.put(JSONObject().put("id", taskId).put("revision", revision).put("envelope", envelope))
        }
        val result = JSONObject(api.rpc("chatgpt_apply_task_action", JSONObject()
            .put("p_grant", action.getString("grant"))
            .put("p_action", action.getString("id"))
            .put("p_epoch", action.getString("epoch"))
            .put("p_cursor", cursor)
            .put("p_device", store.meta("device"))
            .put("p_changes", envelopes)
            .put("p_skipped", skipped)))
        return when (result.getString("status")) {
            "retry", "applied", "skipped" -> true
            else -> false
        }
    }
}
