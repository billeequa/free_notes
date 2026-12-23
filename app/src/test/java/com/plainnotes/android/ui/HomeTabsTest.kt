package com.plainnotes.android.ui

import org.junit.Assert.*
import org.junit.Test

class HomeTabsTest {
    @Test fun workHasOnlyNotesAndTasksRegardlessOfReaderPreference() {
        assertEquals(listOf(HomePage.NOTES, HomePage.TODOS), homePages(true, true))
        assertEquals(homePages(true, true), homePages(false, true))
        assertTrue(homePages(true).contains(HomePage.JOURNAL))
        assertFalse(homePages(false).contains(HomePage.EBOOKS))
    }

    @Test fun swipeLeftFromTodosGoesToJournalInPersonalAndNotesInWork() {
        val personalWithReader = homePages(showReader = true, workMode = false)
        assertEquals(HomePage.JOURNAL, personalWithReader[previousHomePage(personalWithReader, HomePage.TODOS)])
        val personalWithoutReader = homePages(showReader = false, workMode = false)
        assertEquals(HomePage.JOURNAL, personalWithoutReader[previousHomePage(personalWithoutReader, HomePage.TODOS)])
        val work = homePages(showReader = true, workMode = true)
        assertEquals(HomePage.NOTES, work[previousHomePage(work, HomePage.TODOS)])
    }
}
