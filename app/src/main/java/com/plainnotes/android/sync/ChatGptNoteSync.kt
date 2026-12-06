package com.plainnotes.android.sync

import com.plainnotes.android.data.Workspace
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeParseException

internal object ChatGptNoteSync {
    private const val cloudOrigin = "https://aqamrwetutembtrxrfso.supabase.co"
    private const val endpoint = "/functions/v1/chatgpt-todo/chatgpt/notes"

    fun update(api: SyncApi, store: SyncStore, cursor: Long, hasConflicts: Boolean, key: ByteArray): Boolean {
        if (api.workspace != Workspace.PERSONAL || api.url != cloudOrigin || hasConflicts) return false
        return try {
            val status = JSONObject(api.rpc("chatgpt_note_sync_status"))
            if (!status.optBoolean("enabled")) return false
            val highWater = status.getLong("highWater")
            if (cursor < highWater) return true
            if (cursor != highWater || store.meta("floor", "0").toLong() > cursor) return false
            val grant = status.getString("grant")
            val epoch = store.meta("epoch")
            if (status.optBoolean("pending")) {
                val job = request(api, "pending", JSONObject().put("grant", grant).put("edit", true)).optJSONObject("job")
                if (job != null && job.getString("grant") == grant && job.getString("epoch") == epoch &&
                    process(api, store, job, cursor, key)) return true
            }
            if (status.optLong("cursor", -1) == highWater) return false
            val notes = store.noteRecords().mapNotNull { record ->
                val note = record.base?.let(::JSONObject)
                if (note != null && isPersonalNote(note)) note to record else null
            }.sortedWith(compareByDescending<Pair<JSONObject, SyncStore.Record>> {
                it.first.getString("modified_at")
            }.thenBy { it.second.id })
            val projection = JSONArray(notes.map { (note, record) ->
                JSONObject().put("id", record.id).put("revision", record.revision).put("title", note.getString("title"))
            })
            request(api, "publish", JSONObject().put("grant", grant).put("epoch", epoch)
                .put("cursor", cursor).put("notes", projection))
            false
        } catch (_: IOException) {
            false
        } catch (_: JSONException) {
            false
        } catch (_: DateTimeParseException) {
            false
        }
    }

    private fun request(api: SyncApi, action: String, body: JSONObject) =
        JSONObject(api.request(endpoint, body.put("action", action)))

    private fun process(api: SyncApi, store: SyncStore, job: JSONObject, cursor: Long, key: ByteArray): Boolean {
        val target = job.getString("noteId")
        val kind = job.getString("kind")
        val revision = job.getLong("revision")
        val epoch = job.getString("epoch")
        val record = store.record(target)
        val stored = record?.takeIf { !it.baseDeleted && it.revision == revision }?.base?.let(::JSONObject)
        val note = stored?.takeIf(::isPersonalNote)
        if (kind == "read") {
            val response = JSONObject().put("id", job.getString("id")).put("epoch", epoch).put("cursor", cursor)
            if (note == null) response.put("valid", false)
            else response.put("revision", revision).put("title", note.getString("title")).put("body", note.getString("body"))
            return request(api, "read_ready", response).optString("status") in setOf("ready", "changed", "retry")
        }

        val payload = when (kind) {
            "create" -> if (record == null) SyncPayload.newPersonalNote(
                target, job.getString("title"), job.getString("body"), OffsetDateTime.parse(job.getString("requestedAt")),
            ) else null
            "append", "edit" -> {
                if (record?.local?.removePrefix("note:")?.let { it in SyncRuntime.editing } == true) return false
                note?.apply {
                    if (kind == "append") {
                        put("body", appendText(getString("body"), job.getString("body")))
                    } else {
                        if (job.has("title")) put("title", job.getString("title"))
                        if (job.has("body")) put("body", job.getString("body"))
                    }
                    put("modified_at", OffsetDateTime.now(ZoneOffset.UTC).withNano(0).toString())
                }
            }
            else -> return false
        }
        val envelope = payload?.let {
            val keyId = store.meta("key_id")
            val aad = SyncCrypto.aad(store.meta("deployment"), store.meta("owner"), keyId, target, revision + 1, false)
            SyncCrypto.seal(key, keyId, SyncPayload.canonical(it).toByteArray(Charsets.UTF_8), aad)
        }
        val result = JSONObject(api.rpc("chatgpt_apply_note_write", JSONObject()
            .put("p_job", job.getString("id")).put("p_epoch", epoch).put("p_cursor", cursor)
            .put("p_device", store.meta("device")).put("p_envelope", envelope ?: JSONObject.NULL)))
        return result.getString("status") in setOf("applied", "retry")
    }

    private fun isPersonalNote(note: JSONObject): Boolean =
        note.optString("kind") == "note" && note.optString("subtype") == "standard" && note.isNull("journal_date")

    private fun appendText(body: String, text: String): String {
        val separator = when {
            body.isEmpty() || text.startsWith("\n") || body.endsWith("\n\n") -> ""
            body.endsWith("\n") -> "\n"
            else -> "\n\n"
        }
        return body + separator + text
    }
}
