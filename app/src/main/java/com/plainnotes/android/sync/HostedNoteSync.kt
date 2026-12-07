package com.plainnotes.android.sync

import android.content.Context
import com.plainnotes.android.data.NotesRepository
import com.plainnotes.android.data.Workspace
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.UUID

internal object HostedNoteSync {
    private const val endpoint = "/functions/v1/chatgpt-todo/chatgpt/notes"
    internal class UpdateRequired : IOException("Hosted editing needs an app update or a settings refresh. Phone files are safe.")

    data class Choice(val id: String, val title: String, val generation: String?)
    data class Settings(val available: Boolean, val future: Boolean, val entries: List<Choice>)
    data class BatchResult(val id: String, val message: String)

    private fun pins(c: Context): JSONObject =
        JSONObject(c.assets.open("hosted-recipients.json").bufferedReader().use { it.readText() })

    private fun JSONObject.textOrNull(key: String) = if (isNull(key)) null else getString(key)

    fun capabilities(api: SyncApi, id: String? = null): JSONObject? {
        if (api.workspace != Workspace.PERSONAL) return null
        return try {
            JSONObject(api.rpc("hosted_note_capabilities", JSONObject().apply { if (id != null) put("p_note", id) }))
        } catch (_: SyncApi.MissingRpc) { null }
    }

    private fun list(api: SyncApi): Map<String, String> = buildMap {
        var after: String? = null
        do {
            val args = JSONObject().apply { after?.let { put("p_after", it) } }
            val page = JSONArray(api.rpc("hosted_note_owner_list", args))
            for (i in 0 until page.length()) {
                val entry = page.getJSONObject(i)
                val id = entry.getString("id")
                after = id
                put(id, entry.getString("generation"))
            }
        } while (page.length() == 100)
    }

    private fun receipt(api: SyncApi, store: SyncStore, op: String, note: String, base: Long) =
        JSONObject(api.rpc("hosted_note_owner_receipt", JSONObject().put("p_epoch", store.meta("epoch"))
            .put("p_op", op).put("p_note", note).put("p_base", base)))

    private fun prepare(c: Context, store: SyncStore, key: ByteArray, state: JSONObject, payload: JSONObject, id: String,
        base: Long, op: String, deleted: Boolean, enroll: Boolean, standardCreate: Boolean): JSONObject {
        val owner = store.meta("owner")
        val keyId = store.meta("key_id")
        val epoch = store.meta("epoch")
        val deployment = store.meta("deployment")
        if (epoch != state.optString("epoch") || keyId != state.optString("keyId")) throw SyncApi.CloudChanged()
        val active = state.textOrNull("generation")
        val eligible = !deleted && HostedNoteCrypto.eligible(payload)
        val hosting = when {
            enroll -> "enable"
            active != null -> if (eligible) "edit" else "retire"
            base == 0L && eligible && standardCreate && state.optBoolean("futureNotes") -> "default"
            else -> "private"
        }
        val generation = if (hosting in setOf("enable", "default")) UUID.randomUUID().toString() else active
        val write = JSONObject().put("action", "hosted_commit").put("epoch", epoch).put("keyId", keyId)
            .put("noteId", id).put("op", op).put("device", store.meta("device")).put("base", base)
            .put("floor", store.meta("floor", "0").toLong()).put("deleted", deleted).put("mode", hosting)
            .put("generation", generation ?: JSONObject.NULL).put("settingsVersion", state.getLong("settingsVersion"))
            .put("kind", when {
                payload.getString("kind") == "task" -> "task"
                eligible && (base > 0L || standardCreate) -> "standard"
                else -> "other"
            })
        if (generation != null && hosting in setOf("enable", "edit", "default")) {
            val recipient = try { HostedNoteCrypto.recipient(state, pins(c)) }
                catch (_: IllegalArgumentException) { throw UpdateRequired() }
            val sealed = HostedNoteCrypto.seal(HostedNoteCrypto.Identity(deployment, owner, epoch, keyId, id,
                base + 1, generation), SyncCrypto.chatGptPublicKey(key), payload, recipient)
            write.put("envelope", sealed.envelope).put("wrapper", sealed.wrapper)
        } else {
            val plain = SyncPayload.canonical(payload).toByteArray(Charsets.UTF_8)
            try {
                write.put("envelope", SyncCrypto.seal(key, keyId, plain, SyncCrypto.aad(deployment, owner, keyId, id, base + 1, deleted)))
            } finally { plain.fill(0) }
        }
        return write
    }

    private fun send(api: SyncApi, prepared: JSONObject, payload: JSONObject): JSONObject {
        val request = JSONObject(prepared.toString())
        if (!request.getBoolean("deleted") && HostedNoteCrypto.eligible(payload) && HostedNoteCrypto.validTitle(payload.getString("title")))
            request.put("title", payload.getString("title"))
        return JSONObject(api.request(endpoint, request))
    }

    /** Returns null when the existing v1 outbox path can safely handle this save. */
    fun write(c: Context, api: SyncApi, store: SyncStore, key: ByteArray, op: SyncStore.Operation,
        settings: JSONObject?, hostedNotes: Set<String>): JSONObject? {
        if (settings == null || (op.id !in hostedNotes && !settings.optBoolean("enabled") &&
            !settings.optBoolean("futureNotes") && store.meta("hosted-save:${op.op}").isEmpty())) return null
        val cache = "hosted-save:${op.op}"
        var prepared = store.meta(cache).takeIf { it.isNotEmpty() }?.let(::JSONObject)
        if (prepared == null && op.envelope != null) {
            val settled = receipt(api, store, op.op, op.id, op.expected)
            if (settled.getString("status") == "OK") return settled
            if (settled.getString("status") != "missing") throw SyncApi.CloudChanged()
        }
        val payload = JSONObject(op.content)
        repeat(2) {
            if (prepared == null) {
                val current = capabilities(api, op.id) ?: throw UpdateRequired()
                prepared = prepare(c, store, key, current, payload, op.id, op.expected, op.op, op.deleted,
                    enroll = false, standardCreate = store.meta("new-personal:${op.id}") == "yes")
                store.setMeta(cache, prepared.toString())
            }
            val result = send(api, prepared!!, payload)
            when (result.getString("status")) {
                "OK", "CONFLICT" -> return result
                "changed" -> {
                    val settled = receipt(api, store, op.op, op.id, op.expected)
                    if (settled.getString("status") == "OK") return settled
                    if (settled.getString("status") != "missing") throw SyncApi.CloudChanged()
                    store.clearMeta(cache)
                    prepared = null
                }
                "quota" -> throw IOException("Cloud storage is full. Phone files are safe.")
                else -> throw UpdateRequired()
            }
        }
        throw UpdateRequired()
    }

    fun hostedIds(api: SyncApi, settings: JSONObject?) = if (settings != null) list(api).keys else emptySet()

    private suspend fun <T> session(c: Context, run: suspend (SyncApi, SyncStore, ByteArray) -> T): T =
        SyncRuntime.workerMutex.withLock {
            require(SyncRuntime.enabled(c)) { "Enable Personal sync first." }
            val store = SyncRuntime.store(c)
            val secrets = SyncSecrets(c)
            val secret = secrets.read()
            val connection = SyncConnection.prepareSession(c, secret, store.meta("deployment"))
            val api = connection.api
            api.refresh()
            require(api.session!!.getJSONObject("user").getString("id") == store.meta("owner")) { "Cloud account differs." }
            secrets.save(secret.put("session", api.session).put("api_origin", api.url))
            val key = SyncCrypto.unb64(secret.getString("key"))
            try { run(api, store, key) } finally { key.fill(0) }
        }

    suspend fun settings(c: Context): Settings = session(c) { api, store, _ ->
        val state = capabilities(api) ?: return@session Settings(false, false, emptyList())
        val enabled = list(api)
        val sharing = JSONObject(api.rpc("chatgpt_note_sync_status")).optBoolean("enabled")
        val available = state.optBoolean("enabled") && sharing && runCatching { HostedNoteCrypto.recipient(state, pins(c)) }.isSuccess
        val notes = store.noteRecords().mapNotNull {
            val note = it.base?.let(::JSONObject) ?: return@mapNotNull null
            if (!HostedNoteCrypto.eligible(note)) null
            else Choice(it.id, note.getString("title"), enabled[it.id])
        }
        val known = notes.map { it.id }.toSet()
        Settings(available, state.optBoolean("futureNotes"), notes + enabled.filterKeys { it !in known }
            .map { Choice(it.key, "", it.value) })
    }

    suspend fun setDefault(c: Context, future: Boolean) = session(c) { api, store, key ->
        val state = capabilities(api) ?: throw UpdateRequired()
        if (future) {
            HostedNoteCrypto.recipient(state, pins(c))
            register(api, store, key)
        }
        val result = JSONObject(api.rpc("hosted_note_set_default", JSONObject().put("p_epoch", state.getString("epoch"))
            .put("p_version", state.getLong("settingsVersion")).put("p_value", future)))
        require(result.getString("status") == "saved") { "Hosted editing settings changed. Refresh and retry." }
    }

    suspend fun disable(c: Context, choice: Choice? = null) = session(c) { api, _, _ ->
        if (choice == null) api.rpc("hosted_note_disable_all")
        else {
            val result = JSONObject(api.rpc("hosted_note_disable", JSONObject().put("p_note", choice.id)
                .put("p_generation", choice.generation)))
            require(result.getString("status") == "private") { "The note changed. Refresh and retry." }
        }
    }

    private fun register(api: SyncApi, store: SyncStore, key: ByteArray) {
        api.rpc("chatgpt_enable_direct_saves", JSONObject().put("p_epoch", store.meta("epoch"))
            .put("p_key_id", store.meta("key_id")).put("p_public_key", SyncCrypto.chatGptPublicKey(key)))
    }

    suspend fun enroll(c: Context, ids: List<String>): List<BatchResult> = session(c) { api, store, key ->
        val repository = NotesRepository(c)
        repository.recoverSyncApplies(store)
        require(repository.reconcileForSync(store)) { "Finish local sync recovery before enabling notes." }
        register(api, store, key)
        val conflicts = store.conflicts().map { it.getString("id") }.toSet()
        ids.map { id ->
            val result = try {
                val note = store.record(id) ?: error("Sync the note first.")
                val cache = "hosted-enroll:$id"
                var pending = store.meta(cache).takeIf { it.isNotEmpty() }?.let(::JSONObject)
                val state = capabilities(api, id) ?: throw UpdateRequired()
                if (pending != null) {
                    val current = receipt(api, store, pending.getString("op"), id, pending.getLong("base"))
                    if (current.getString("status") == "OK") {
                        store.clearMeta(cache)
                        return@map BatchResult(id, "Enabled")
                    }
                    if (current.getString("status") != "missing" || pending.getLong("base") != note.revision ||
                        pending.getLong("settingsVersion") != state.getLong("settingsVersion")) {
                        store.clearMeta(cache)
                        pending = null
                    }
                }
                if (state.textOrNull("generation") != null) return@map BatchResult(id, "Already enabled")
                require(!note.deleted && note.base != null && note.base == note.content && store.operation(id) == null &&
                    id !in conflicts && note.local.removePrefix("note:") !in SyncRuntime.editing &&
                    state.optLong("revision") == note.revision) { "Finish editing and sync this note first." }
                val payload = JSONObject(note.content)
                require(HostedNoteCrypto.eligible(payload)) { "Only ordinary Personal notes can be enabled." }
                val prepared = pending ?: prepare(c, store, key, state, payload, id, note.revision, UUID.randomUUID().toString(),
                    deleted = false, enroll = true, standardCreate = false).also { store.setMeta(cache, it.toString()) }
                val saved = send(api, prepared, payload)
                when (saved.getString("status")) {
                    "OK" -> { store.clearMeta(cache); "Enabled" }
                    "CONFLICT", "changed" -> { store.clearMeta(cache); "Changed in cloud. Sync and review before trying again." }
                    "quota" -> "Cloud storage is full."
                    else -> "Could not enable the note. Retry to resume."
                }
            } catch (error: kotlinx.coroutines.CancellationException) { throw error }
            catch (error: Exception) { error.message ?: "Could not enable the note. Retry to resume." }
            BatchResult(id, result)
        }.also { SyncRuntime.schedule(c) }
    }
}
