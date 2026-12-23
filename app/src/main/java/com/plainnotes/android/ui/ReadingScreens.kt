package com.plainnotes.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.plainnotes.android.data.*
import com.plainnotes.android.model.EditableNote
import kotlinx.coroutines.launch
import java.time.LocalDate

@Composable
fun rememberReadingOptions(): Pair<ReadingOptions, (ReadingOptions) -> Unit> {
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("reading_display", android.content.Context.MODE_PRIVATE) }
    var options by remember {
        mutableStateOf(
            ReadingOptions(
                prefs.getBoolean("books", true),
                prefs.getBoolean("movies", false),
                prefs.getBoolean("reader", true),
                prefs.getBoolean("inlineBooks", false),
                prefs.getBoolean("inlineMovies", false),
                prefs.getBoolean("recentCompleted", true),
            ),
        )
    }
    return options to { next ->
        options = next
        prefs.edit()
            .putBoolean("books", next.books)
            .putBoolean("movies", next.movies)
            .putBoolean("reader", next.reader)
            .putBoolean("inlineBooks", next.inlineBooks)
            .putBoolean("inlineMovies", next.inlineMovies)
            .putBoolean("recentCompleted", next.recentCompleted)
            .apply()
    }
}

@Composable
fun ReadingSettings(options: ReadingOptions, update: (ReadingOptions) -> Unit) {
    listOf(
        Triple("Show 10 most recent completed items", options.recentCompleted, options.copy(recentCompleted = !options.recentCompleted)),
        Triple("To-do reading summary", options.books, options.copy(books = !options.books)),
        Triple("To-do movie summary", options.movies, options.copy(movies = !options.movies)),
        Triple("E-reader reading summary", options.reader, options.copy(reader = !options.reader)),
        Triple("Show books in Tasks", options.inlineBooks, options.copy(inlineBooks = !options.inlineBooks)),
        Triple("Show movies in Tasks", options.inlineMovies, options.copy(inlineMovies = !options.inlineMovies)),
    ).forEach { (label, checked, next) ->
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f))
            Switch(checked, { update(next) })
        }
    }
}

@Composable
fun readingEntries(state: PlainNotesUiState, model: PlainNotesViewModel): List<ReadingEntry> {
    val documents = state.notes.filter { it.title.startsWith(BOOK_PREFIX) }
    return key(model) {
        val entries by produceState(emptyList<ReadingEntry>(), documents, state.readingRefresh) {
            value = documents.mapNotNull { d ->
                try { model.loadReadingNote(d.id)?.let { ReadingEntry(it, ReadingRecord.decode(it.body)) } }
                catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) { null }
            }
        }
        entries
    }
}

@Composable
fun ReadingSummary(entries: List<ReadingEntry>, modifier: Modifier = Modifier, onOpen: () -> Unit) {
    val books = readingOrder(entries)
    Card(
        modifier = modifier.fillMaxWidth().clickable(onClick = onOpen),
        shape = RoundedCornerShape(12.dp),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Currently reading",
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Medium,
                )
                Text("${books.size} ›", style = MaterialTheme.typography.titleMedium)
            }
            books.take(3).forEach { entry ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = buildAnnotatedString {
                            if (entry.book?.pinned == true) append("📌 ")
                            withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(entry.title) }
                        },
                        modifier = Modifier.weight(1f),
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        entry.book!!.progressLabel(),
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            if (books.isEmpty()) Text(
                "No books currently reading",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
fun BookList(
    entries: List<ReadingEntry>,
    model: PlainNotesViewModel,
    modifier: Modifier = Modifier,
    viewControls: (@Composable () -> Unit)? = null,
    onPreviousTab: (() -> Unit)? = null,
    jumpToOpenRequest: Int = 0,
) {
    var editing by remember { mutableStateOf<ReadingEntry?>(null) }
    var progressEditing by remember { mutableStateOf<ReadingEntry?>(null) }
    var creating by remember { mutableStateOf(false) }
    var finishedOpen by rememberSaveable { mutableStateOf(false) }
    val finished = remember(entries) { entries.filter { it.book?.status == "finished" }.sortedByDescending { it.book?.finishedAt } }
    val activeScrollOffset = with(LocalDensity.current) { 16.dp.roundToPx() }
    val controlsIndex = if (viewControls != null) (if (finishedOpen) 1 + finished.size else 1) else 0
    val listState = rememberLazyListState(
        initialFirstVisibleItemIndex = controlsIndex,
        initialFirstVisibleItemScrollOffset = if (viewControls != null) activeScrollOffset else 0,
    )
    val itemHeights = remember { mutableStateMapOf<String, Int>() }
    val activeHeightsPx by remember { derivedStateOf { itemHeights.values.sum() } }
    val latestOnPreviousTab by rememberUpdatedState(onPreviousTab)

    LaunchedEffect(jumpToOpenRequest) {
        if (jumpToOpenRequest > 0 && viewControls != null) {
            listState.animateScrollToItem(controlsIndex, scrollOffset = activeScrollOffset)
        }
    }

    BoxWithConstraints(modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background)) {
        val viewportHeight = maxHeight
        val knownActiveHeight = with(LocalDensity.current) { activeHeightsPx.toDp() }
        val swipeModifier = if (latestOnPreviousTab != null) {
            Modifier.pointerInput(Unit) {
                var distance = 0f
                detectHorizontalDragGestures(
                    onDragStart = { distance = 0f },
                    onDragEnd = { if (distance > 56.dp.toPx()) latestOnPreviousTab?.invoke() },
                    onHorizontalDrag = { change, amount -> change.consume(); distance += amount },
                )
            }
        } else Modifier
        val horizontalPadding = if (viewControls != null) 16.dp else 12.dp
        val topPadding = if (viewControls != null) 16.dp else 12.dp
        val bottomPadding = 88.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
        val sections = listOf("reading", "paused", "queued").mapNotNull { status ->
            val group = if (status == "reading") readingOrder(entries) else entries.filter { it.book?.status == status }
            if (group.isEmpty()) null else status to group
        }
        val invalidEntries = entries.filter { it.book == null }
        LaunchedEffect(entries) {
            val validKeys = buildSet {
                add("reading-view-controls")
                sections.forEach { (status, group) ->
                    add("header:$status")
                    group.forEach { add("book:${it.note.id()}") }
                }
                invalidEntries.forEach { add("invalid:${it.note.id()}") }
                if (entries.isEmpty()) add("empty")
            }
            itemHeights.keys.retainAll(validKeys)
        }

        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize().then(swipeModifier),
            contentPadding = PaddingValues(start = horizontalPadding, end = horizontalPadding, top = topPadding, bottom = bottomPadding),
            verticalArrangement = Arrangement.Top,
        ) {
            item(key = "finished-header") {
                Card(
                    Modifier.fillMaxWidth().padding(bottom = 8.dp).clickable { finishedOpen = !finishedOpen },
                    shape = RoundedCornerShape(12.dp),
                ) {
                    Text("✓ Finished (${finished.size}) " + if (finishedOpen) "▴" else "▾", Modifier.padding(12.dp))
                }
            }
            if (finishedOpen) {
                items(finished, key = { "finished:${it.note.id()}" }) { entry ->
                    ReadingCard(
                        entry = entry,
                        modifier = Modifier.padding(bottom = 8.dp),
                        onQuickProgress = { progressEditing = entry },
                        open = { editing = entry },
                    )
                }
            }
            viewControls?.let { controls ->
                item(key = "reading-view-controls") {
                    Column(Modifier.fillMaxWidth().onSizeChanged { itemHeights["reading-view-controls"] = it.height }) {
                        controls()
                    }
                }
            }
            sections.forEachIndexed { sectionIndex, (status, group) ->
                item(key = "header:$status") {
                    Text(
                        if (status == "reading") "Currently reading" else status.replaceFirstChar { it.uppercase() },
                        style = MaterialTheme.typography.titleSmall,
                        modifier = Modifier
                            .padding(top = if (sectionIndex == 0) 0.dp else 8.dp, bottom = 8.dp)
                            .onSizeChanged { itemHeights["header:$status"] = it.height },
                    )
                }
                items(group, key = { it.note.id() }) { entry ->
                    ReadingCard(
                        entry = entry,
                        modifier = Modifier
                            .padding(bottom = 8.dp)
                            .onSizeChanged { itemHeights["book:${entry.note.id()}"] = it.height },
                        onQuickProgress = { progressEditing = entry },
                        open = { editing = entry },
                    )
                }
            }
            if (entries.isEmpty()) {
                item(key = "empty") {
                    Text(
                        "Tap + to add a book.",
                        Modifier.padding(12.dp).onSizeChanged { itemHeights["empty"] = it.height },
                    )
                }
            }
            items(invalidEntries, key = { "invalid:${it.note.id()}" }) { entry ->
                ReadingCard(
                    entry = entry,
                    modifier = Modifier
                        .padding(bottom = 8.dp)
                        .onSizeChanged { itemHeights["invalid:${entry.note.id()}"] = it.height },
                    open = { editing = entry },
                )
            }
            if (viewControls != null) {
                item(key = "books-space") {
                    Spacer(Modifier.height((viewportHeight - knownActiveHeight - 88.dp).coerceAtLeast(0.dp)))
                }
            }
        }
        FloatingActionButton(
            onClick = { creating = true },
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary,
            modifier = Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(16.dp).offset(y = 4.dp),
        ) {
            Icon(Icons.Rounded.Add, "Add book")
        }
    }
    progressEditing?.let { entry ->
        BookProgressDialog(entry, model) { progressEditing = null }
    }
    if (creating || editing != null) BookEditDialog(editing, model) { creating = false; editing = null }
}

private fun EditableNote.id() = documentUri.toString()

@Composable
private fun ReadingCard(
    entry: ReadingEntry,
    modifier: Modifier = Modifier,
    onQuickProgress: (() -> Unit)? = null,
    open: () -> Unit,
) {
    val b = entry.book
    val quickProgress = onQuickProgress != null && b != null
    Card(
        modifier = modifier.fillMaxWidth().clickable(onClick = if (quickProgress) onQuickProgress!! else open),
        shape = RoundedCornerShape(12.dp),
    ) {
        if (quickProgress) {
            Row(
                Modifier.fillMaxWidth().padding(start = 12.dp, top = 12.dp, bottom = 12.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ReadingCardBody(entry, Modifier.weight(1f))
                IconButton(onClick = open) {
                    Icon(Icons.Rounded.MoreVert, contentDescription = "Book settings")
                }
            }
        } else {
            ReadingCardBody(entry, Modifier.padding(12.dp))
        }
    }
}

@Composable
private fun ReadingCardBody(entry: ReadingEntry, modifier: Modifier = Modifier) {
    val b = entry.book
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text((if (b?.pinned == true) "📌 " else "") + entry.title, style = MaterialTheme.typography.titleMedium)
        if (b == null) Text("Invalid book data; original preserved")
        else {
            val subtitle = listOf(b.author, b.medium, b.volume.takeIf { it.isNotBlank() }?.let { "Vol. $it" }.orEmpty())
                .filter { it.isNotBlank() }.joinToString(" · ")
            if (subtitle.isNotBlank()) Text(subtitle)
            Text(
                b.progressLabel() + if (b.progressAt.isNotBlank()) " · Updated " + b.progressAt.take(10) else "",
                style = MaterialTheme.typography.bodySmall,
            )
            if (b.medium == "borrowed") {
                val overdue = !b.returned && b.due.isNotBlank() && b.due < LocalDate.now().toString()
                Text(
                    if (b.returned) "Returned" else "Borrowed from " + b.lender + (if (b.due.isNotBlank()) " · Due " + b.due else ""),
                    color = if (overdue) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

@Composable
private fun BookProgressDialog(entry: ReadingEntry, model: PlainNotesViewModel, close: () -> Unit) {
    val original = entry.book ?: return
    var b by remember(entry.note.id()) { mutableStateOf(original) }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val uri = entry.note.documentUri.toString()
    val pageFocus = remember { FocusRequester() }
    DisposableEffect(uri) {
        com.plainnotes.android.sync.SyncRuntime.editing.add(uri)
        onDispose { com.plainnotes.android.sync.SyncRuntime.editing.remove(uri) }
    }
    fun save() {
        if (saving) return
        saving = true
        scope.launch {
            try {
                val progressChanged = listOf(b.page, b.percent, b.location) != listOf(original.page, original.percent, original.location)
                val target = if (b.status != "finished" && progressChanged && (b.status == "queued" || b.status == "paused")) {
                    b.copy(status = "reading")
                } else b
                val body = target.updatedFrom(original).encode()
                val result = model.saveNote(entry.note.copy(body = body))
                if (result != null) {
                    com.plainnotes.android.sync.SyncRuntime.editing.remove(result.documentUri.toString())
                    close()
                } else failed = true
            } finally {
                saving = false
            }
        }
    }
    Dialog(
        onDismissRequest = { if (!saving) close() },
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(0.92f).widthIn(max = 520.dp),
            shape = AlertDialogDefaults.shape,
            color = AlertDialogDefaults.containerColor,
            tonalElevation = AlertDialogDefaults.TonalElevation,
        ) {
            Column(
                Modifier.padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = 12.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                LaunchedEffect(Unit) {
                    withFrameNanos { }
                    pageFocus.requestFocus()
                }
                Text(
                    text = buildAnnotatedString {
                        append("Update progress: ")
                        withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(entry.title) }
                    },
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                OutlinedTextField(
                    value = b.page,
                    onValueChange = { b = b.copy(page = it.filter(Char::isDigit)) },
                    label = { Text("Current page") },
                    singleLine = true,
                    enabled = !saving,
                    modifier = Modifier.fillMaxWidth().focusRequester(pageFocus),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { save() }),
                )
                if (b.medium != "physical" && b.medium != "borrowed") {
                    OutlinedTextField(
                        value = b.percent,
                        onValueChange = { v ->
                            b = b.copy(
                                percent = v.filter(Char::isDigit).take(3).let {
                                    if (it.isBlank()) "" else (it.toIntOrNull() ?: 0).coerceIn(0, 100).toString()
                                },
                            )
                        },
                        label = { Text("Percentage") },
                        singleLine = true,
                        enabled = !saving,
                        modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = { save() }),
                    )
                    BookField("Chapter / location", b.location, { b = b.copy(location = it) }, saving)
                }
                Row(
                    Modifier.fillMaxWidth().toggleable(b.status == "finished", enabled = !saving, role = Role.Checkbox) { checked ->
                        b = b.copy(status = if (checked) "finished" else "reading")
                    },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Checkbox(b.status == "finished", onCheckedChange = null, enabled = !saving)
                    Text("Mark as finished", Modifier.padding(start = 10.dp))
                }
                if (failed) Text("Unable to save; your changes are still here.", color = MaterialTheme.colorScheme.error)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(enabled = !saving, onClick = { close() }) { Text("Cancel") }
                    TextButton(enabled = !saving, onClick = { save() }) { Text(if (saving) "Saving…" else "Save") }
                }
            }
        }
    }
}

@Composable
private fun BookEditDialog(entry: ReadingEntry?, model: PlainNotesViewModel, close: () -> Unit) {
    val original = entry?.book ?: ReadingRecord()
    var title by remember { mutableStateOf(entry?.title.orEmpty()) }
    var b by remember { mutableStateOf(original) }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var discard by remember { mutableStateOf(false) }
    var trash by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val uri = entry?.note?.documentUri?.toString()
    DisposableEffect(uri) {
        if (uri != null) com.plainnotes.android.sync.SyncRuntime.editing.add(uri)
        onDispose { if (uri != null) com.plainnotes.android.sync.SyncRuntime.editing.remove(uri) }
    }
    fun dismiss() { if (!saving) { if (title != entry?.title.orEmpty() || b != original) discard = true else close() } }
    val valid = title.isNotBlank() && (b.due.isBlank() || runCatching { LocalDate.parse(b.due) }.isSuccess)
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    val surface = MaterialTheme.colorScheme.surface
    val primary = MaterialTheme.colorScheme.primary
    val secondary = MaterialTheme.colorScheme.secondary
    val statusContainer = lerp(surface, primary, if (dark) 0.30f else 0.18f)
    val mediumContainer = lerp(surface, secondary, if (dark) 0.34f else 0.22f)
    AlertDialog(
        onDismissRequest = { dismiss() },
        modifier = Modifier.fillMaxWidth(0.94f).widthIn(max = 600.dp),
        properties = DialogProperties(usePlatformDefaultWidth = false),
        title = { Text(if (entry == null) "Add book" else "Edit book") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (entry != null && entry.book == null) Text("Invalid or unsupported book record. Original data has been preserved.")
                else {
                    BookField("Title", title, { title = it }, saving)
                    BookField("Author", b.author, { b = b.copy(author = it) }, saving)
                    BookChoice(
                        label = "Status",
                        value = b.status,
                        options = readingStatuses,
                        saving = saving,
                        containerColor = statusContainer,
                        contentColor = MaterialTheme.colorScheme.onSurface,
                        borderColor = primary.copy(alpha = 0.45f),
                    ) { b = b.copy(status = it) }
                    BookChoice(
                        label = "Medium",
                        value = b.medium,
                        options = readingMedia,
                        saving = saving,
                        containerColor = mediumContainer,
                        contentColor = MaterialTheme.colorScheme.onSurface,
                        borderColor = secondary.copy(alpha = 0.45f),
                    ) { b = b.copy(medium = it) }
                    BookField("Volume", b.volume, { b = b.copy(volume = it) }, saving)
                    Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(b.pinned, { b = b.copy(pinned = it) }, enabled = !saving); Text("Pin to reading summary") }
                    BookField("Current page", b.page, { b = b.copy(page = it.filter(Char::isDigit)) }, saving)
                    BookField("Total pages", b.total, { b = b.copy(total = it.filter(Char::isDigit)) }, saving)
                    if (b.medium != "physical" && b.medium != "borrowed") {
                        BookField("Percentage", b.percent, { v -> b = b.copy(percent = v.filter(Char::isDigit).take(3).let { if (it.isBlank()) "" else (it.toIntOrNull() ?: 0).coerceIn(0, 100).toString() }) }, saving)
                        BookField("Chapter / location", b.location, { b = b.copy(location = it) }, saving)
                    }
                    if (b.medium == "borrowed") {
                        BookField("Borrowed from", b.lender, { b = b.copy(lender = it) }, saving)
                        BookField("Return due date (YYYY-MM-DD)", b.due, { b = b.copy(due = it) }, saving)
                        Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(b.returned, { b = b.copy(returned = it) }, enabled = !saving); Text("Returned") }
                    }
                    if (b.progressAt.isNotBlank()) Text("Last progress update: " + b.progressAt.take(10))
                    if (b.finishedAt.isNotBlank()) Text("Finished: " + b.finishedAt.take(10))
                    OutlinedTextField(b.notes, { b = b.copy(notes = it) }, label = { Text("Notes") }, enabled = !saving, modifier = Modifier.fillMaxWidth(), minLines = 3)
                }
                if (failed) Text("Unable to save; your changes are still here.", color = MaterialTheme.colorScheme.error)
                if (entry != null) TextButton(onClick = { trash = true }, enabled = !saving) { Text("Move to Trash") }
            }
        },
        confirmButton = {
            TextButton(
                enabled = valid && !saving && (entry == null || entry.book != null),
                onClick = {
                    saving = true
                    scope.launch {
                        try {
                            val body = b.updatedFrom(original).encode()
                            val name = BOOK_PREFIX + title.trim().replace(Regex("[\\r\\n]"), " ")
                            val result = if (entry == null) model.createNote(name, body) else model.saveNote(entry.note.copy(title = name, body = body))
                            if (result != null) {
                                if (uri != null) com.plainnotes.android.sync.SyncRuntime.editing.remove(result.documentUri.toString())
                                close()
                            } else failed = true
                        } finally {
                            saving = false
                        }
                    }
                },
            ) { Text(if (saving) "Saving…" else "Save") }
        },
        dismissButton = { TextButton(onClick = { dismiss() }, enabled = !saving) { Text("Cancel") } },
    )
    if (discard) AlertDialog(onDismissRequest = { discard = false }, title = { Text("Discard changes?") }, confirmButton = { TextButton({ close() }) { Text("Discard") } }, dismissButton = { TextButton({ discard = false }) { Text("Keep editing") } })
    if (trash) AlertDialog(onDismissRequest = { trash = false }, title = { Text("Move book to Trash?") }, confirmButton = { TextButton({ uri?.let { model.moveToTrash(it) { close() } } }) { Text("Move to Trash") } }, dismissButton = { TextButton({ trash = false }) { Text("Cancel") } })
}

@Composable
private fun BookField(label: String, value: String, change: (String) -> Unit, saving: Boolean) {
    OutlinedTextField(value, change, label = { Text(label) }, singleLine = true, enabled = !saving, modifier = Modifier.fillMaxWidth())
}

@Composable
private fun BookChoice(
    label: String,
    value: String,
    options: List<String>,
    saving: Boolean,
    containerColor: Color,
    contentColor: Color,
    borderColor: Color,
    change: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        Button(
            onClick = { expanded = true },
            enabled = !saving,
            shape = CircleShape,
            border = BorderStroke(1.dp, borderColor),
            colors = ButtonDefaults.buttonColors(
                containerColor = containerColor,
                contentColor = contentColor,
            ),
            elevation = ButtonDefaults.buttonElevation(defaultElevation = 0.dp, pressedElevation = 0.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text("$label: " + if (value == "reading") "Currently reading" else value.replaceFirstChar { it.uppercase() })
        }
        DropdownMenu(expanded, { expanded = false }) {
            options.forEach { option ->
                DropdownMenuItem(
                    text = { Text(if (option == "reading") "Currently reading" else option.replaceFirstChar { it.uppercase() }) },
                    onClick = { change(option); expanded = false },
                )
            }
        }
    }
}

@Composable
fun ReadingTodoScreen(
    state: PlainNotesUiState,
    viewModel: PlainNotesViewModel,
    snackbar: SnackbarHostState,
    workspaceSettings: WorkspaceSettings,
    onSwitchWorkspace: () -> Unit,
    jumpToOpenRequest: Int,
    onNotes: () -> Unit,
    options: ReadingOptions,
    entries: List<ReadingEntry>,
) {
    var view by rememberSaveable { mutableStateOf("Tasks") }
    val pills: @Composable () -> Unit = {
        Row(
            Modifier.fillMaxWidth().padding(vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            listOf("Tasks", "Books", "Movies").forEach { name ->
                FilterChip(
                    selected = view == name,
                    onClick = { view = name },
                    label = {
                        Text(
                            name,
                            modifier = Modifier.fillMaxWidth(),
                            textAlign = TextAlign.Center,
                            maxLines = 1,
                        )
                    },
                    shape = CircleShape,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
    val taskControls: @Composable () -> Unit = {
        pills()
        if (options.books) ReadingSummary(entries, Modifier.padding(bottom = if (options.movies) 8.dp else 0.dp)) { view = "Books" }
        if (options.movies) TextButton(
            onClick = { view = "Movies" },
            modifier = Modifier.fillMaxWidth(),
        ) { Text("🎬 Movies · ${state.todos.count { it.title.startsWith(MOVIE_PREFIX) && it.completedAt == null }} unwatched ›") }
    }
    Box(Modifier.fillMaxSize()) {
        // Keying without SaveableStateHolder resets scroll position whenever leaving a sub-tab.
        key(view) {
            when (view) {
                "Books" -> BookList(
                    entries = entries,
                    model = viewModel,
                    modifier = Modifier.fillMaxSize(),
                    viewControls = pills,
                    onPreviousTab = onNotes,
                    jumpToOpenRequest = jumpToOpenRequest,
                )
                "Movies" -> TodoScreen(
                    state = state,
                    viewModel = viewModel,
                    snackbar = snackbar,
                    onNotes = onNotes,
                    workspaceSettings = workspaceSettings,
                    onSwitchWorkspace = onSwitchWorkspace,
                    jumpToOpenRequest = jumpToOpenRequest,
                    movieMode = true,
                    includeMovies = options.inlineMovies,
                    inlineBooks = emptyList(),
                    showRecentCompleted = options.recentCompleted,
                    viewControls = pills,
                )
                else -> TodoScreen(
                    state = state,
                    viewModel = viewModel,
                    snackbar = snackbar,
                    onNotes = onNotes,
                    workspaceSettings = workspaceSettings,
                    onSwitchWorkspace = onSwitchWorkspace,
                    jumpToOpenRequest = jumpToOpenRequest,
                    movieMode = false,
                    includeMovies = options.inlineMovies,
                    inlineBooks = if (options.inlineBooks) entries.filter { it.book?.status != "finished" } else emptyList(),
                    showRecentCompleted = options.recentCompleted,
                    viewControls = taskControls,
                )
            }
        }
    }
}

@Composable
fun ReadingListDialog(entries: List<ReadingEntry>, model: PlainNotesViewModel, close: () -> Unit) {
    AlertDialog(onDismissRequest = close, title = { Text("Reading list") }, text = { BookList(entries, model, Modifier.heightIn(max = 480.dp).height(480.dp)) }, confirmButton = { TextButton(close) { Text("Close") } })
}

@Composable
fun InlineReadingCards(entries: List<ReadingEntry>, model: PlainNotesViewModel) {
    var editing by remember { mutableStateOf<ReadingEntry?>(null) }
    var progressEditing by remember { mutableStateOf<ReadingEntry?>(null) }
    Column(Modifier.fillMaxWidth().padding(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Books", style = MaterialTheme.typography.titleSmall)
        val reading = readingOrder(entries)
        (reading + entries.filter { it.book?.status != "reading" }).forEach { entry ->
            key(entry.note.documentUri.toString()) {
                ReadingCard(
                    entry = entry,
                    onQuickProgress = if (entry.book != null) ({ progressEditing = entry }) else null,
                    open = { editing = entry },
                )
            }
        }
    }
    progressEditing?.let { BookProgressDialog(it, model) { progressEditing = null } }
    editing?.let { BookEditDialog(it, model) { editing = null } }
}
