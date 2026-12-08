package com.plainnotes.android.sync

import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.interfaces.RSAPublicKey
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

internal object HostedNoteCrypto {
    private const val algorithm = "X25519-HKDF-SHA256-A256GCM"
    private val uuid = Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
    private val version = Regex("cloudflare/jnotes-hosted/[a-z0-9-]+/versions/[1-9][0-9]*")

    data class Identity(
        val deployment: String, val owner: String, val epoch: String, val keyId: String,
        val note: String, val revision: Long, val generation: String,
    )
    data class Recipient(val version: String, val key: RSAPublicKey)
    data class Sealed(val envelope: JSONObject, val wrapper: JSONObject)

    private fun hash(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)

    // The components are fixed ASCII, including slashes in the version. Some
    // org.json versions escape slashes, while protocol JSON keeps them literal.
    private fun json(vararg values: Any?) = JSONArray(values.toList())
        .toString().replace("\\/", "/").toByteArray(Charsets.UTF_8)

    fun context(identity: Identity, keyVersion: String, digest: String): ByteArray = with(identity) {
        require(listOf(deployment, owner, epoch, keyId, note, generation).all(uuid::matches))
        require(revision in 1..9007199254740991L && version.matches(keyVersion) && SyncCrypto.unb64(digest).size == 32)
        json("jnotes.hosted.head", 1, deployment, owner, "personal", epoch, keyId, note, revision, generation, keyVersion, digest)
    }

    fun recipient(status: JSONObject, pins: JSONObject): Recipient {
        val keyVersion = status.getString("keyVersion")
        val fingerprint = status.getString("fingerprint")
        val encoded = SyncCrypto.unb64(status.getString("spki"))
        require(version.matches(keyVersion) && fingerprint == pins.optString(keyVersion) &&
            fingerprint == SyncCrypto.b64(hash(encoded))) { "Hosted recipient is unavailable for this app release." }
        val key = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(encoded)) as RSAPublicKey
        require(key.modulus.bitLength() == 3072 && key.publicExponent == java.math.BigInteger.valueOf(65537))
        return Recipient(keyVersion, key)
    }

    fun seal(identity: Identity, vaultPublicKey: String, payload: JSONObject, recipient: Recipient): Sealed {
        require(payload.getString("id") == identity.note && eligible(payload) && validTitle(payload.getString("title")))
        val body = payload.getString("body")
        require(!body.contains('\u0000') && Charsets.UTF_8.newEncoder().canEncode(body))
        val ephemeral = X25519PrivateKeyParameters(SecureRandom())
        val sender = SyncCrypto.b64(ephemeral.generatePublicKey().encoded)
        val vault = SyncCrypto.unb64(vaultPublicKey)
        require(vault.size == 32)
        val shared = ByteArray(32)
        val key = try {
            ephemeral.generateSecret(X25519PublicKeyParameters(vault, 0), shared, 0)
            SyncCrypto.expand(shared, "chatgpt-write/envelope")
        } finally { shared.fill(0) }
        val clear = SyncPayload.canonical(payload).toByteArray(Charsets.UTF_8)
        try {
            val nonce = SyncCrypto.random(12)
            val gcm = Cipher.getInstance("AES/GCM/NoPadding")
            gcm.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
            gcm.updateAAD(json("jnotes.direct", 2, identity.deployment, identity.owner, identity.keyId,
                identity.note, identity.revision, false, null, null, null))
            val encrypted = SyncCrypto.b64(gcm.doFinal(clear))
            val nonce64 = SyncCrypto.b64(nonce)
            val digest = SyncCrypto.b64(hash(json(2, algorithm, identity.keyId, sender, nonce64, encrypted)))
            val wrappedPlain = ByteArray(68)
            "JNH1".toByteArray(Charsets.US_ASCII).copyInto(wrappedPlain)
            hash(context(identity, recipient.version, digest)).copyInto(wrappedPlain, 4)
            key.copyInto(wrappedPlain, 36)
            val wrapped = try {
                val rsa = Cipher.getInstance("RSA/ECB/OAEPPadding")
                rsa.init(Cipher.ENCRYPT_MODE, recipient.key,
                    OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT))
                rsa.doFinal(wrappedPlain).also { require(it.size == 384) }
            } finally { wrappedPlain.fill(0) }
            return Sealed(
                JSONObject().put("protocol_version", 2).put("algorithm", algorithm).put("key_id", identity.keyId)
                    .put("ephemeral_key", sender).put("nonce", nonce64).put("ciphertext_with_tag", encrypted),
                JSONObject().put("format", 1).put("keyVersion", recipient.version)
                    .put("envelopeDigest", digest).put("wrappedKey", SyncCrypto.b64(wrapped)),
            )
        } finally { key.fill(0); clear.fill(0) }
    }

    fun eligible(payload: JSONObject): Boolean = payload.optString("kind") == "note" &&
        payload.optString("subtype") == "standard" && payload.has("journal_date") && payload.isNull("journal_date") &&
        payload.has("double_x_date") && payload.isNull("double_x_date")

    fun validTitle(value: String) = value.codePointCount(0, value.length) <= 500 && value.none { it == '\u0000' || it == '\r' || it == '\n' } &&
        Charsets.UTF_8.newEncoder().canEncode(value)
}
