package com.plainnotes.android.sync

import com.plainnotes.android.sync.ConflictDiff.Kind
import org.junit.Assert.*
import org.junit.Test

class ConflictDiffTest {
    private fun assertLossless(phone: String, web: String, lines: List<ConflictDiff.Line>) {
        assertEquals(phone, lines.filter { it.kind != Kind.WEB }.joinToString("\n") { it.text })
        assertEquals(web, lines.filter { it.kind != Kind.PHONE }.joinToString("\n") { it.text })
    }

    @Test fun insertionAndReplacementBeyondOldPreviewLimit() {
        val base = (1..500).map { "Line $it" }
        val phone = base.toMutableList().apply { this[420] = "phone edit" }.joinToString("\n")
        val web = base.toMutableList().apply { add(460, "web edit") }.joinToString("\n")
        val lines = ConflictDiff.compare(phone, web)
        assertLossless(phone, web, lines)
        assertEquals(listOf("phone edit"), lines.filter { it.kind == Kind.PHONE }.map { it.text })
        assertEquals(listOf("Line 421", "web edit"), lines.filter { it.kind == Kind.WEB }.map { it.text })
        val compact = ConflictDiff.withContext(lines)
        assertTrue(compact.size < 30)
        assertTrue(compact.any { it?.text == "web edit" })
    }

    @Test fun repeatedLinesAndTrailingBlanks() {
        val phone = "a\n\na\nb\n"
        val web = "a\na\nc\n\n"
        assertLossless(phone,web,ConflictDiff.compare(phone,web))
        assertLossless("",web,ConflictDiff.compare("",web))
        assertLossless(phone,"",ConflictDiff.compare(phone,""))
        assertTrue(ConflictDiff.compare(phone,phone).all { it.kind == Kind.SAME })
    }

    @Test fun hugeUnrelatedNotesUseBoundedLosslessFallback() {
        val phone = (1..2000).joinToString("\n") { "phone $it" }
        val web = (1..2000).joinToString("\n") { "web $it" }
        val lines = ConflictDiff.compare(phone,web)
        assertLossless(phone,web,lines)
        assertEquals(4000, lines.size)
    }
}
