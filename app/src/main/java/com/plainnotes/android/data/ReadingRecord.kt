package com.plainnotes.android.data

import org.json.JSONObject
import java.time.Instant
import com.plainnotes.android.model.EditableNote

const val BOOK_PREFIX = "[JNotes book] "
const val MOVIE_PREFIX = "🎬 "
val readingStatuses = listOf("reading", "queued", "paused", "finished")
val readingMedia = listOf("physical", "borrowed", "online", "epub", "audiobook")

data class ReadingRecord(
    val author: String = "", val medium: String = "physical", val volume: String = "",
    val status: String = "queued", val page: String = "", val total: String = "",
    val percent: String = "", val location: String = "", val notes: String = "",
    val lender: String = "", val due: String = "", val returned: Boolean = false,
    val pinned: Boolean = false, val progressAt: String = "", val finishedAt: String = "",
) {
    fun encode(): String = JSONObject().apply {
        put("version", 1); put("author", author); put("medium", medium); put("volume", volume)
        put("status", status); put("page", page); put("total", total); put("percent", percent)
        put("location", location); put("notes", notes); put("lender", lender); put("due", due)
        put("returned", returned); put("pinned", pinned); put("progress_at", progressAt); put("finished_at", finishedAt)
    }.toString(2)

    fun updatedFrom(old: ReadingRecord, now: String = Instant.now().toString()): ReadingRecord =
        copy(progressAt = if (listOf(page, total, percent, location) != listOf(old.page, old.total, old.percent, old.location)) now else old.progressAt,
            finishedAt = if (status == "finished") old.finishedAt.ifBlank { now } else "")

    fun progressLabel(): String = when {
        page.isNotBlank() -> "p. $page" + if (total.isNotBlank()) " / $total" else ""
        medium in listOf("physical", "borrowed") -> "Not started"
        percent.isNotBlank() -> "$percent%"
        location.isNotBlank() -> location
        else -> "Not started"
    }

    companion object {
        fun decode(body: String): ReadingRecord? = runCatching {
            val j = JSONObject(body)
            require(j.getInt("version") == 1)
            fun string(key: String): String = j.get(key) as String
            ReadingRecord(author = string("author"), medium = string("medium"), volume = string("volume"),
                status = string("status"), page = string("page"), total = string("total"), percent = string("percent"),
                location = string("location"), notes = string("notes"), lender = string("lender"), due = string("due"),
                returned = j.get("returned") as Boolean, pinned = j.get("pinned") as Boolean,
                progressAt = string("progress_at"), finishedAt = string("finished_at")).also {
                    require(it.medium in readingMedia && it.status in readingStatuses)
                }
        }.getOrNull()
    }
}

data class ReadingEntry(val note: EditableNote, val book: ReadingRecord?) {
    val title get() = note.title.removePrefix(BOOK_PREFIX)
}

fun readingOrder(entries: List<ReadingEntry>): List<ReadingEntry> =
    entries.filter { it.book?.status == "reading" }.sortedWith(
        compareByDescending<ReadingEntry> { it.book?.pinned == true }
            .thenByDescending { runCatching { Instant.parse(it.book?.progressAt.orEmpty()) }.getOrDefault(it.note.createdAt.toInstant()) }
            .thenBy { it.note.documentUri.toString() })

data class ReadingOptions(val books: Boolean = true, val movies: Boolean = false,
    val reader: Boolean = true, val inlineBooks: Boolean = false, val inlineMovies: Boolean = false, val recentCompleted: Boolean = true)

