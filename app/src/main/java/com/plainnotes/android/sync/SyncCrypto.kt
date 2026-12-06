package com.plainnotes.android.sync

import org.bouncycastle.crypto.generators.Argon2BytesGenerator
import org.bouncycastle.crypto.params.Argon2Parameters
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.time.Instant
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Wire v1: see docs/web-sync/protocol.md and shared test vectors. Never logs secrets. */
object SyncCrypto {
    data class Credentials(val auth: String, val wrap: ByteArray)
    fun random(n: Int = 32) = ByteArray(n).also { SecureRandom().nextBytes(it) }
    fun b64(a: ByteArray): String = Base64.getEncoder().encodeToString(a)
    fun unb64(s: String): ByteArray = Base64.getDecoder().decode(s).also { require(b64(it) == s) }
    fun expand(material: ByteArray, label: String): ByteArray {
        fun hmac(key: ByteArray, message: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
            init(SecretKeySpec(key, "HmacSHA256")); doFinal(message)
        }
        val prk = hmac(ByteArray(32), material)
        return try { hmac(prk, "jnotes.v1/$label".toByteArray(Charsets.UTF_8) + byteArrayOf(1)) } finally { prk.fill(0) }
    }
    fun derive(password: String, bootstrap: JSONObject): Credentials {
        require(bootstrap.getInt("protocol_version") == 1 && bootstrap.getInt("memory_kib") == 65536 &&
            bootstrap.getInt("iterations") == 3 && bootstrap.getInt("parallelism") == 1) { "Unsupported cloud KDF configuration" }
        val salt = unb64(bootstrap.getString("kdf_salt")).also { require(it.size == 16) }
        val parameters = Argon2Parameters.Builder(Argon2Parameters.ARGON2_id).withVersion(Argon2Parameters.ARGON2_VERSION_13)
            .withMemoryAsKB(65536).withIterations(3).withParallelism(1).withSalt(salt).build()
        val intermediate = ByteArray(32)
        val bytes = password.toByteArray(Charsets.UTF_8)
        try {
            Argon2BytesGenerator().apply { init(parameters) }.generateBytes(bytes, intermediate)
            return Credentials(b64(expand(intermediate, "auth")), expand(intermediate, "wrap"))
        } finally { intermediate.fill(0); bytes.fill(0); parameters.clear() }
    }
    fun aad(deployment: String, owner: String, key: String, id: String, revision: Long, deleted: Boolean) =
        JSONArray(listOf("jnotes.record", 1, deployment, owner, key, id, revision, deleted)).toString()
    fun vaultAAD(deployment: String, owner: String, key: String, purpose: String) =
        JSONArray(listOf("jnotes.vault", 1, deployment, owner, key, purpose, 0, false)).toString()
    fun seal(key: ByteArray, keyId: String, plain: ByteArray, aad: String, nonce: ByteArray = random(12)): JSONObject {
        require(key.size == 32 && nonce.size == 12)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        return JSONObject().put("protocol_version", 1).put("key_id", keyId).put("algorithm", "A256GCM")
            .put("nonce", b64(nonce)).put("ciphertext_with_tag", b64(cipher.doFinal(plain)))
    }
    fun open(key: ByteArray, envelope: JSONObject, aad: String): ByteArray {
        require(envelope.getInt("protocol_version") == 1 && envelope.getString("algorithm") == "A256GCM")
        require(envelope.getString("key_id") == JSONArray(aad).getString(4))
        return openGcm(key, envelope, aad)
    }

    private fun openGcm(key: ByteArray, envelope: JSONObject, aad: String): ByteArray {
        val nonce = unb64(envelope.getString("nonce")).also { require(it.size == 12) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        return cipher.doFinal(unb64(envelope.getString("ciphertext_with_tag")))
    }

    private fun directKey(key: ByteArray): X25519PrivateKeyParameters {
        val seed = expand(key, "chatgpt-write/x25519")
        return try { X25519PrivateKeyParameters(seed, 0) } finally { seed.fill(0) }
    }

    internal fun chatGptPublicKey(key: ByteArray) = b64(directKey(key).generatePublicKey().encoded)

    internal fun openRecord(key: ByteArray, record: JSONObject, deployment: String, owner: String, keyId: String): JSONObject {
        val id = record.getString("id")
        val envelope = record.getJSONObject("envelope")
        fun openLegacy(r: JSONObject) = JSONObject(String(open(key, r.getJSONObject("envelope"),
            aad(deployment, owner, keyId, r.getString("id"), r.getLong("revision"), r.getBoolean("deleted"))), Charsets.UTF_8))
        if (envelope.getInt("protocol_version") == 1) return SyncPayload.validate(openLegacy(record), id)
        require(!deployment.endsWith("/work"))
        val privateKey = directKey(key)
        fun openDirect(r: JSONObject, source: JSONObject? = null): JSONObject {
            val e = r.getJSONObject("envelope")
            require(e.getInt("protocol_version") == 2 && e.getString("algorithm") == "X25519-HKDF-SHA256-A256GCM" &&
                e.getString("key_id") == keyId)
            val ephemeral = unb64(e.getString("ephemeral_key")).also { require(it.size == 32) }
            val shared = ByteArray(32)
            val aes = try {
                privateKey.generateSecret(X25519PublicKeyParameters(ephemeral, 0), shared, 0)
                expand(shared, "chatgpt-write/envelope")
            } finally { shared.fill(0) }
            val context = JSONArray(listOf("jnotes.direct", 2, deployment, owner, keyId, r.getString("id"),
                r.getLong("revision"), r.getBoolean("deleted"), source?.getString("id"), source?.getLong("revision"),
                source?.getBoolean("deleted"))).toString()
            return try { JSONObject(String(openGcm(aes, e, context), Charsets.UTF_8)) } finally { aes.fill(0) }
        }
        val source = envelope.optJSONObject("source")
        val body = openDirect(record, source)
        if (source == null) return SyncPayload.validate(body, id)
        val base = if (source.getJSONObject("envelope").getInt("protocol_version") == 1) openLegacy(source) else openDirect(source)
        val task = SyncPayload.validate(base, source.getString("id"))
        require(task.getString("kind") == "task" && !source.getBoolean("deleted") && (source.getString("id") == id || body.has("createdAt")))
        task.put("id", id).put("completed_at", if (body.has("completedAt")) body.getString("completedAt") else JSONObject.NULL)
        if (body.has("createdAt")) {
            val created = body.getString("createdAt")
            task.put("created_at", created).put("modified_at", created).put("order", Instant.parse(created).toEpochMilli())
        }
        if (body.has("completedAt")) task.put("modified_at", body.getString("completedAt"))
        return SyncPayload.validate(task, id)
    }
    fun recoveryCode(secret: ByteArray = random()): String {
        require(secret.size == 32)
        fun hex(a: ByteArray) = a.joinToString("") { "%02X".format(it.toInt() and 255) }
        val checked = hex(secret) + hex(MessageDigest.getInstance("SHA-256").digest(secret).copyOf(4))
        return "JN1-" + checked.chunked(8).joinToString("-")
    }
    fun recoveryKey(code: String): ByteArray {
        val text = code.trim().uppercase(java.util.Locale.ROOT).removePrefix("JN1-").replace("-", "")
        require(Regex("[0-9A-F]{72}").matches(text)) { "Invalid recovery code" }
        val secret = text.take(64).chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        require(recoveryCode(secret).removePrefix("JN1-").replace("-", "") == text) { "Recovery code checksum failed" }
        return try { expand(secret, "recovery") } finally { secret.fill(0) }
    }
}
