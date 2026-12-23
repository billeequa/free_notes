package com.plainnotes.android.update

import com.plainnotes.android.BuildConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PatchNotesTest {
    @Test fun parsesLatestSectionOnlyAndStripsBulletsAndFooterMetadata() {
        val sample = """
            ## JNotes 1.15.2

            - First change
            * Second change
            Plain line
            Validation: passed
            SHA-256: abc123

            ## JNotes 1.15.1

            - Older change
        """.trimIndent()
        assertEquals(listOf("First change", "Second change", "Plain line"), parsePatchNotes(sample))
    }

    @Test fun buildConfigEmbedsCurrentReleaseNotes() {
        val notes = parsePatchNotes(BuildConfig.RELEASE_NOTES)
        assertTrue("Expected bundled release notes from releases/NOTES.md", notes.isNotEmpty())
    }
}
