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
                val action = JSONObject(api.request(function + "pending", JSONObject().put("grant", grant).put("taskEditVersion", 1)))
                    .optJSONObject("action")
                if (action != null && action.getString("grant") == grant && action.getString("epoch") == store.meta("epoch")) {
                    if (apply(api, store, action, cursor, key)) return true
                }
            }

            if (status.getLong("cursor") == highWater && status.optInt("projectionVersion") == 2) return false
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
            false
        } catch (_: IOException) {
            false
        } catch (_: JSONException) {
            false
        } catch (_: DateTimeParseException) {
            false
        }
    }

    private fun apply(api: SyncApi, store: SyncStore, action: JSONObject, cursor: Long, key: ByteArray): Boolean {
        val target = action.getString("target")
        val record = store.record(target)
        val synced = record?.takeUnless { it.baseDeleted }?.base?.let(::JSONObject)
        val at = OffsetDateTime.parse(action.getString("requestedAt")).truncatedTo(ChronoUnit.MILLIS)
        val changes = mutableListOf<Pair<TodoItem, Long>>()
        var edited: JSONObject? = null
        val skipped = when (action.getString("kind")) {
            "create" -> {
                if (record != null) true
                else {
                    changes += TodoItem(id = target, title = action.getString("title"), description = action.optString("description", ""), addedAt = at) to 0L
                    false
                }
            }
            "update" -> if (synced == null || synced.getString("kind") != "task" || !synced.isNull("completed_at")) true else {
                for (field in listOf("title", "description")) {
                    if (action.has(field)) synced.put(field, action.getString(field))
                }
                edited = synced
                false
            }
            "complete" -> if (record == null || synced == null || synced.getString("kind") != "task") true else {
                val original = SyncPayload.todo(synced)
                if (original.completedAt == null) {
                    val completed = RepeatingTodos.complete(listOf(original), target, at)
                    changes += completed.first() to record.revision
                    completed.getOrNull(1)?.let { next -> if (store.record(next.id) == null) changes += next to 0L }
                }
                false
            }
            else -> return false
        }
        val envelopes = JSONArray()
        val payloads = changes.map { (task, revision) -> SyncPayload.task(task) to revision }.toMutableList()
        edited?.let { payloads += it to requireNotNull(record).revision }
        for ((json, revision) in payloads) {
            val id = json.getString("id")
            val aad = SyncCrypto.aad(store.meta("deployment"), store.meta("owner"), store.meta("key_id"),
                id, revision + 1, false)
            val payload = SyncPayload.canonical(json).toByteArray(Charsets.UTF_8)
            val envelope = SyncCrypto.seal(key, store.meta("key_id"), payload, aad)
            envelopes.put(JSONObject().put("id", id).put("revision", revision).put("envelope", envelope))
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
