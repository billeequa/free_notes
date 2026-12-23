package com.plainnotes.android.ui

import com.plainnotes.android.data.TodoFlag
import com.plainnotes.android.data.TodoFileParser
import com.plainnotes.android.data.TodoItem
import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId

class TodoArchiveTest {
    private val zone = ZoneId.of("America/New_York")
    private val today = LocalDate.of(2026, 10, 9)
    private fun done(date: String) = TodoItem(title = date, description = "Keep details",
        addedAt = OffsetDateTime.parse("2023-01-01T12:00:00-05:00"),
        completedAt = OffsetDateTime.parse(date), flagged = true,
        flags = TodoFlag.entries.toSet())

    @Test fun pillsAreAtBoundaryAndRecentCardsCanBeHidden() {
        val history=done("2026-10-09T12:00:00-04:00")
        val active=TodoItem(title="Active")
        val archive=todoArchive(listOf(history),today,zone)
        val rows=groupedTodoRows(listOf(active),archive,emptyList(),includeControls=true)
        assertEquals(TodoListRow.Task(history),rows[rows.size-3])
        assertEquals(TodoListRow.ViewControls,rows[rows.size-2])
        assertEquals(TodoListRow.Task(active),rows.last())
        assertEquals(rows.size-1,todoOpenListIndex(rows))
        val hidden=groupedTodoRows(listOf(active),archive,emptyList(),showRecent=false,includeControls=true)
        assertEquals(0,hidden.filterIsInstance<TodoListRow.Task>().count{it.item==history})
        assertTrue(hidden.any{it is TodoListRow.Folder})
    }

    @Test fun pillsStayAtTopEvenWithoutCompletedHistory() {
        val active = TodoItem(title = "🎬 Movie")
        val emptyArchive = todoArchive(emptyList(), today, zone)
        val rows = groupedTodoRows(listOf(active), emptyArchive, emptyList(), includeControls = true)
        assertEquals(TodoListRow.ViewControls, rows.first())
        assertEquals(1, todoOpenListIndex(rows))
        assertEquals(2, todoOpenListIndex(rows, preferOpenTasks = true))
        val noOpenRows = groupedTodoRows(emptyList(), emptyArchive, emptyList(), includeControls = true)
        assertEquals(1, todoOpenListIndex(noOpenRows))
        assertEquals(1, todoOpenListIndex(noOpenRows, preferOpenTasks = true))
    }

    @Test fun yearsThenMonthsAreOldestFirstWithNoCurrentYearFolder() {
        val items = listOf(done("2026-10-09T12:00:00-04:00"), done("2025-07-01T12:00:00-04:00"),
            done("2026-09-01T12:00:00-04:00"), done("2024-07-01T12:00:00-04:00"),
            done("2026-01-01T12:00:00-05:00"))
        val archive = todoArchive(items, today, zone)
        assertEquals(listOf("year:2024", "year:2025", "month:2026-01", "month:2026-09", "month:2026-10"), archive.folders.map { it.id })
        assertTrue(archive.folders.all { it.title.startsWith("✅ ") })
        assertEquals("✅ October (this month)", archive.folders.last().title)
        assertEquals(items.toSet(), archive.folders.flatMap { it.items }.toSet())
    }

    @Test fun recentCardsFollowFoldersAndActiveTasksKeepTheirOrder() {
        val old = done("2025-10-01T12:00:00-04:00")
        val recent = done("2026-10-03T00:00:00-04:00")
        val older = done("2026-10-02T23:59:59-04:00")
        val current = done("2026-10-09T23:59:59-04:00")
        val open = listOf(TodoItem(title = "First"), TodoItem(title = "Second"))
        val original = listOf(old, current, older, recent) + open
        val serialized = TodoFileParser.serialize(original)
        val archive = todoArchive(original, today, zone)
        assertEquals(listOf(old, older, recent, current), archive.recent)
        val rows = groupedTodoRows(open, archive, emptyList())
        assertTrue(rows.take(2).all { it is TodoListRow.Folder })
        assertEquals(listOf(old, older, recent, current) + open, rows.filterIsInstance<TodoListRow.Task>().map { it.item })
        assertEquals(7, todoOpenListIndex(rows))
        assertSame(recent, archive.recent[2])
        assertSame(recent, archive.folders.last().items[1])
        assertEquals(serialized, TodoFileParser.serialize(original))
    }

    @Test fun monthBoundaryRetainsInlineWeekAcrossBothMonths() {
        val september = done("2026-09-29T12:00:00-04:00")
        val october = done("2026-10-01T12:00:00-04:00")
        val archive = todoArchive(listOf(october, september), LocalDate.of(2026, 10, 2), zone)
        assertEquals(listOf("month:2026-09", "month:2026-10"), archive.folders.map { it.id })
        assertEquals(listOf(september, october), archive.recent)
        assertEquals(listOf(september), archive.folders[0].items)
        assertEquals(listOf(october), archive.folders[1].items)
    }

    @Test fun yearBoundaryDuplicatesRecentIntoItsYearOrMonthAndKeepsFutureMetadata() {
        val previousYear = done("2025-12-31T23:00:00-05:00")
        val january = done("2026-01-01T01:00:00-05:00")
        val rollover = todoArchive(listOf(previousYear, january), LocalDate.of(2026, 1, 2), zone)
        assertEquals(listOf("year:2025", "month:2026-01"), rollover.folders.map { it.id })
        assertEquals(listOf(previousYear, january), rollover.recent)
        val future = done("2026-10-12T12:00:00-04:00")
        val archive = todoArchive(listOf(future), today, zone)
        assertEquals(listOf(future), archive.folders.single().items)
        assertEquals(listOf(future), archive.recent)
    }

    @Test fun completionDateUsesDeviceZoneRatherThanStoredOffsetOrCreationDate() {
        val item = done("2026-10-01T01:00:00Z")
        assertEquals("month:2026-09", todoArchive(listOf(item), today, zone).folders.single().id)
        assertEquals("month:2026-10", todoArchive(listOf(item), today, ZoneId.of("UTC")).folders.single().id)
    }

    @Test fun inlineHistoryIsTheLastTenCompletionsAcrossMonthsRegardlessOfInputOrder() {
        val history = (1..15).map { day -> done("2026-09-${day.toString().padStart(2, '0')}T12:00:00-04:00") }
        val archive = todoArchive(history.reversed(), today, zone)
        assertEquals(history.takeLast(10), archive.recent)
        assertEquals(history, archive.folders.single().items)
        assertEquals(history.takeLast(10), todoArchive(history, today.plusMonths(1), zone).recent)
        val reopened = history.last().copy(completedAt = null)
        val afterReopening = todoArchive(history.dropLast(1) + reopened, today, zone)
        assertEquals(history.dropLast(1).takeLast(10), afterReopening.recent)
    }

    @Test fun expandedContainersKeepDistinctKeysAndMarkOnlyTheirFinalChild() {
        val older = done("2026-10-07T12:00:00-04:00")
        val newer = done("2026-10-08T12:00:00-04:00")
        val archive = todoArchive(listOf(newer, older), today, zone)
        val rows = groupedTodoRows(emptyList(), archive, archive.folders.map { it.id })
        assertEquals(rows.size, rows.map { it.key }.distinct().size)
        assertEquals(4, rows.filterIsInstance<TodoListRow.Task>().size)
        val children = rows.filterIsInstance<TodoListRow.Task>().filter { it.folderId != null }
        assertEquals(listOf(older, newer), children.map { it.item })
        assertEquals(listOf(false, true), children.map { it.lastInFolder })
        assertTrue(rows.takeLast(2).filterIsInstance<TodoListRow.Task>().all { it.folderId == null && !it.lastInFolder })
        val edited = newer.copy(title = "Edited", flags = setOf(TodoFlag.IMPORTANT))
        val updated = todoArchive(listOf(edited), today, zone)
        assertEquals(edited, updated.recent.single())
        assertEquals(edited, updated.folders.single().items.single())
        val reopened = edited.copy(completedAt = null)
        val reopenedArchive = todoArchive(listOf(reopened), today, zone)
        assertTrue(reopenedArchive.folders.isEmpty())
        assertTrue(reopenedArchive.recent.isEmpty())
        assertEquals(listOf(TodoListRow.Task(reopened)), groupedTodoRows(listOf(reopened), reopenedArchive, emptyList()))
    }

    @Test fun initialPositionIncludesExpandedHistoryAndHandlesEmptyLists() {
        val open = TodoItem(title = "Active")
        val archive = todoArchive(listOf(done("2026-10-08T12:00:00-04:00")), today, zone)
        val closedRows = groupedTodoRows(listOf(open), archive, emptyList())
        val expandedRows = groupedTodoRows(listOf(open), archive, archive.folders.map { it.id })
        assertEquals(3, todoOpenListIndex(closedRows))
        assertEquals(4, todoOpenListIndex(expandedRows))
        val noOpenRows = groupedTodoRows(emptyList(), archive, emptyList())
        assertEquals(noOpenRows.size + 1, todoOpenListIndex(noOpenRows))
        assertEquals(0, todoOpenListIndex(emptyList()))
        assertEquals(0, todoOpenListIndex(listOf(TodoListRow.Task(open))))
    }

    @Test fun firstActiveTaskKeepsTheViewingHeaderVisibleWithShortLists() {
        val first = TodoItem(title = "Only task")
        val second = TodoItem(title = "Second task")
        val archive = todoArchive(listOf(first, second), today, zone)
        assertEquals(0, todoOpenListIndex(groupedTodoRows(listOf(first), archive, emptyList())))
        assertEquals(0, todoOpenListIndex(groupedTodoRows(listOf(first, second), archive, emptyList())))
    }

    @Test fun collapsedOldHistoryDoesNotEmitTaskRows() {
        val open = TodoItem(title = "Still active", flags = setOf(TodoFlag.LONG_TERM))
        val history = (1..1000).map { done("2025-01-01T12:00:00-05:00").copy(title = "Task $it") }
        val archive = todoArchive(history + open, today, zone)
        val rows = groupedTodoRows(listOf(open), archive, emptyList())
        assertEquals(12, rows.size)
        assertEquals(TodoListRow.Task(open), rows.last())
        assertEquals(1000, archive.folders.single().items.size)
    }
}
