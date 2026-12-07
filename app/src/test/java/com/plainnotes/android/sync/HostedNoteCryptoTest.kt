package com.plainnotes.android.sync

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.spec.MGF1ParameterSpec
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class HostedNoteCryptoTest {
    private val vector = JSONObject(javaClass.getResourceAsStream("/hosted-note-vector.json")!!
        .bufferedReader().use { it.readText() })
    private val context = vector.getJSONObject("context")
    private val recipient = vector.getJSONObject("recipient")
    private val identity = HostedNoteCrypto.Identity(context.getString("deployment"), context.getString("owner"),
        context.getString("epoch"), context.getString("keyId"), context.getString("id"),
        context.getLong("revision"), context.getString("generation"))
    private val vaultKey = SyncCrypto.unb64(vector.getString("vaultKey"))

    @Test fun opensTheWorkerFixtureThroughTheOrdinaryVaultReader() {
        val digest = vector.getString("envelopeDigest")
        val version = recipient.getString("keyVersion")
        assertEquals(vector.getString("contextJSON"),
            String(HostedNoteCrypto.context(identity, version, digest), Charsets.UTF_8))
        val pins = JSONObject().put(version, recipient.getString("fingerprint"))
        HostedNoteCrypto.recipient(recipient, pins)
        val clear = SyncCrypto.openRecord(vaultKey, vector.getJSONObject("record"), identity.deployment, identity.owner, identity.keyId)
        assertEquals(vector.getJSONObject("payload").getString("body"), clear.getString("body"))
        assertEquals(vector.getJSONObject("payload").getString("title"), clear.getString("title"))
    }

    @Test fun sealsFreshCanonicalHeadsAndWrapsWithExplicitSha256Mgf() {
        val rsa = KeyPairGenerator.getInstance("RSA").apply { initialize(3072) }.generateKeyPair()
        val version = recipient.getString("keyVersion")
        val spki = rsa.public.encoded
        val fingerprint = SyncCrypto.b64(MessageDigest.getInstance("SHA-256").digest(spki))
        val args = JSONObject().put("keyVersion", version).put("fingerprint", fingerprint).put("spki", SyncCrypto.b64(spki))
        val wrapping = HostedNoteCrypto.recipient(args, JSONObject().put(version, fingerprint))
        val payload = vector.getJSONObject("payload")
        val first = HostedNoteCrypto.seal(identity, SyncCrypto.chatGptPublicKey(vaultKey), payload, wrapping)
        val second = HostedNoteCrypto.seal(identity, SyncCrypto.chatGptPublicKey(vaultKey), payload, wrapping)
        assertNotEquals(first.envelope.getString("ephemeral_key"), second.envelope.getString("ephemeral_key"))
        assertNotEquals(first.envelope.getString("nonce"), second.envelope.getString("nonce"))
        val oaep = Cipher.getInstance("RSA/ECB/OAEPPadding")
        oaep.init(Cipher.DECRYPT_MODE, rsa.private,
            OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT))
        val protection = oaep.doFinal(SyncCrypto.unb64(first.wrapper.getString("wrappedKey")))
        assertEquals("JNH1", String(protection, 0, 4, Charsets.US_ASCII))
        assertEquals(68, protection.size)
        val binding = HostedNoteCrypto.context(identity, version, first.wrapper.getString("envelopeDigest"))
        assertArrayEquals(MessageDigest.getInstance("SHA-256").digest(binding), protection.copyOfRange(4, 36))
        val record = JSONObject(vector.getJSONObject("record").toString()).put("envelope", first.envelope)
        assertEquals(payload.getString("body"), SyncCrypto.openRecord(vaultKey, record, identity.deployment, identity.owner,
            identity.keyId).getString("body"))
    }
}
