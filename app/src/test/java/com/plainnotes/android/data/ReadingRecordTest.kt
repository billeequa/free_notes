package com.plainnotes.android.data

import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ReadingRecordTest {
    @Test fun bookRoundTripAndProgress() {
        val b = ReadingRecord(author="Émilie", medium="borrowed", lender="Friend", due="2027-01-01", page="12", notes="line 1\nline 2")
        assertEquals(b, ReadingRecord.decode(b.encode()))
        assertEquals("p. 12", b.progressLabel())
        assertEquals("Not started", b.copy(page="",percent="90").progressLabel())
        assertNull(ReadingRecord.decode("{broken"))
        assertNull(ReadingRecord.decode(b.encode().replace("\"version\": 1", "\"version\": 2")))
    }
    @Test fun completionAndReturnAreIndependent() {
        val now = "2026-12-22T00:00:00Z"
        val b = ReadingRecord()
        val progress = b.copy(page="12").updatedFrom(b, now)
        assertEquals(now, progress.progressAt)
        val done = progress.copy(status="finished").updatedFrom(progress, now)
        assertEquals(now, done.finishedAt)
        assertFalse(done.returned)
        assertEquals(now, done.copy(returned=true).updatedFrom(done,"2027-01-01T00:00:00Z").finishedAt)
        assertEquals("",done.copy(status="reading").updatedFrom(done,now).finishedAt)
    }
}
