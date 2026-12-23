package com.plainnotes.android.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.unit.em
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.VerticalAlignBottom
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Repeat
import com.plainnotes.android.data.RepeatingTodos
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import kotlin.math.abs
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.ui.unit.dp
import com.plainnotes.android.data.WorkspaceSettings
import com.plainnotes.android.data.TodoItem
import com.plainnotes.android.data.MOVIE_PREFIX
import com.plainnotes.android.data.TodoFlag
import com.plainnotes.android.data.flagMask
import com.plainnotes.android.data.flagSymbols
import com.plainnotes.android.data.isFlagged
import com.plainnotes.android.data.withFlag
import java.time.OffsetDateTime
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun TodoScreen(
    state: PlainNotesUiState,
    viewModel: PlainNotesViewModel,
    snackbar: SnackbarHostState,
    onNotes: () -> Unit,
    workspaceSettings: WorkspaceSettings,
    onSwitchWorkspace: () -> Unit,
    jumpToOpenRequest: Int = 0,
    movieMode: Boolean = false,
    includeMovies: Boolean = false,
    inlineBooks: List<com.plainnotes.android.data.ReadingEntry> = emptyList(),
    showRecentCompleted: Boolean = true,
    viewControls: (@Composable () -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    val allItems = remember(state.todos, movieMode, includeMovies) { state.todos.filter { if(movieMode) it.title.startsWith(MOVIE_PREFIX) else includeMovies || !it.title.startsWith(MOVIE_PREFIX) }.sortedBy { it.addedAt.toInstant() } }
    var filter by rememberSaveable { mutableStateOf("Normal") }
    val completed = remember(allItems) {
        allItems.filter { it.completedAt != null }.sortedBy { it.completedAt!!.toInstant() }
    }
    val taskIds = remember(allItems) { allItems.mapTo(hashSetOf()) { it.id } }
    val open = remember(allItems) { allItems.filter { it.completedAt == null } }
    val items = remember(allItems, completed, open, filter) {
        when (filter) {
            "Normal" -> open
            "All" -> completed + open
            "Open" -> open
            "Completed" -> allItems.filter { it.completedAt != null }
            "Flagged" -> allItems.filter { it.isFlagged }
            else -> allItems
        }
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    // Check only while visible; unchanged dates do not invalidate the cached folders.
    val archiveDate by produceState(LocalDate.now() to ZoneId.systemDefault(), lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                val zone = ZoneId.systemDefault()
                value = LocalDate.now(zone) to zone
                delay(60_000)
            }
        }
    }
    val archive = remember(completed, archiveDate) {
        todoArchive(completed, archiveDate.first, archiveDate.second)
    }
    var expandedFolders by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val rows = remember(items, archive, expandedFolders, filter, showRecentCompleted, viewControls != null) {
        if (filter == "Normal") groupedTodoRows(open, archive, expandedFolders, showRecentCompleted, viewControls != null)
        else if(viewControls != null) buildList {
            val boundary = if(filter=="All") items.indexOfFirst { it.completedAt==null }.let { if(it<0) items.size else it } else 0
            items.take(boundary).forEach { add(TodoListRow.Task(it)) }
            add(TodoListRow.ViewControls)
            items.drop(boundary).forEach { add(TodoListRow.Task(it)) }
        } else items.map { TodoListRow.Task(it) }
    }
    val activeScrollOffset = with(LocalDensity.current) { 16.dp.roundToPx() }
    val preferOpenTasks = !movieMode
    val defaultScrollIndex = if (filter == "All" || filter == "Normal" || rows.any { it is TodoListRow.ViewControls }) {
        todoOpenListIndex(rows, preferOpenTasks = preferOpenTasks)
    } else 0
    val listState = key(state.todosLoaded) {
        rememberLazyListState(
            initialFirstVisibleItemIndex = if (state.todosLoaded) defaultScrollIndex else 0,
            initialFirstVisibleItemScrollOffset = if (state.todosLoaded && defaultScrollIndex > 0) activeScrollOffset else 0,
        )
    }
    val openHeights = remember { mutableStateMapOf<String, Int>() }
    val openHeightPx by remember(open) {
        derivedStateOf { open.sumOf { openHeights[it.id] ?: 0 } }
    }
    var controlsHeightPx by remember { mutableIntStateOf(0) }
    var inlineBooksHeightPx by remember { mutableIntStateOf(0) }
    var revealedId by remember { mutableStateOf<String?>(null) }
    var checkboxConfirmId by remember { mutableStateOf<String?>(null) }
    var positioned by remember(state.todosLoaded) { mutableStateOf(state.todosLoaded) }
    var filterMenu by remember { mutableStateOf(false) }
    var menuId by remember { mutableStateOf<String?>(null) }
    var editingId by rememberSaveable { mutableStateOf<String?>(null) }
    var creating by rememberSaveable { mutableStateOf(false) }
    var newTaskId by rememberSaveable { mutableStateOf(java.util.UUID.randomUUID().toString()) }
    var deleteId by remember { mutableStateOf<String?>(null) }
    var scrollToTaskId by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { viewModel.loadTodos() }
    LaunchedEffect(open) { openHeights.keys.retainAll(open.map { it.id }.toSet()) }
    LaunchedEffect(state.todosLoaded, filter, rows, scrollToTaskId) {
        if (state.todosLoaded && scrollToTaskId != null) {
            val taskIndex = rows.indexOfFirst { it is TodoListRow.Task && it.item.id == scrollToTaskId }
            if (taskIndex >= 0) {
                listState.animateScrollToItem(if (taskIndex == 0) 0 else taskIndex + 1)
                scrollToTaskId = null
                positioned = true
            }
        } else if (state.todosLoaded && !positioned) {
            val hasControls = rows.any { it is TodoListRow.ViewControls }
            val index = if (filter == "All" || filter == "Normal" || hasControls) todoOpenListIndex(rows, preferOpenTasks = preferOpenTasks) else 0
            listState.scrollToItem(index, scrollOffset = if (index > 0 && (open.isNotEmpty() || hasControls)) activeScrollOffset else 0)
            positioned = true
        }
    }
    fun change(transform: (List<TodoItem>) -> List<TodoItem>) = viewModel.enqueueTodoChange(transform)
    fun complete(id: String) = change { todos ->
        RepeatingTodos.complete(todos, id)
    }
    fun jumpToLatest() {
        revealedId = null
        checkboxConfirmId = null
        if (filter != "Normal" && filter != "All") {
            positioned = false
            filter = "Normal"
        } else {
            val index = todoOpenListIndex(rows, preferOpenTasks = preferOpenTasks)
            scope.launch { listState.animateScrollToItem(index, scrollOffset = if (index > 0) activeScrollOffset else 0) }
        }
    }
    LaunchedEffect(jumpToOpenRequest, state.todosLoaded) {
        if (jumpToOpenRequest > 0 && state.todosLoaded) jumpToLatest()
    }
    Box(Modifier.fillMaxSize()) {
    Scaffold(
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        snackbarHost = { SnackbarHost(snackbar) },
        floatingActionButton = {
            if (state.todosLoaded) FloatingActionButton(
                onClick = { newTaskId = java.util.UUID.randomUUID().toString(); creating = true },
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier.navigationBarsPadding().offset(y = 4.dp),
            ) {
                Icon(Icons.Rounded.Add, if(movieMode) "Add movie" else "Add to-do")
            }
        },
    ) { padding ->
        when {
            state.todoError != null -> Column(Modifier.padding(padding).padding(24.dp)) {
                Text(state.todoError)
                TextButton(onClick = { viewModel.loadTodos(force = true) }) { Text("Retry") }
            }
            !state.todosLoaded -> Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
            else -> BoxWithConstraints(Modifier.fillMaxSize().padding(padding)) {
            val viewportHeight = maxHeight
            val knownOpenHeight = with(LocalDensity.current) { openHeightPx.toDp() }
            val knownControlsHeight = with(LocalDensity.current) { controlsHeightPx.toDp() }
            val knownInlineBooksHeight = with(LocalDensity.current) { if (inlineBooks.isNotEmpty()) inlineBooksHeightPx.toDp() else 0.dp }
            val folderContainer = completedFolderContainer(MaterialTheme.colorScheme.surface, MaterialTheme.colorScheme.primary)
            val completedText = MaterialTheme.colorScheme.onSurfaceVariant
            val latestOnNotes by rememberUpdatedState(onNotes)
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().pointerInput(movieMode) {
                    var distance = 0f
                    var startedWithReveal = false
                    detectHorizontalDragGestures(
                        onDragStart = {
                            distance = 0f
                            startedWithReveal = revealedId != null || checkboxConfirmId != null
                        },
                        onDragEnd = {
                            if (startedWithReveal) { revealedId = null; checkboxConfirmId = null }
                            else if (distance > 56.dp.toPx()) latestOnNotes()
                        },
                        onHorizontalDrag = { change, amount -> change.consume(); distance += amount },
                    )
                },
                // Folders extend 8 dp beyond task cards; inner and ordinary cards keep their 16-dp inset.
                contentPadding = PaddingValues(start = 8.dp, end = 8.dp, top = 16.dp,
                    bottom = 88.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()),
                verticalArrangement = Arrangement.Top,
            ) {
                item(key = "filter-header") {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp).padding(bottom = 20.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("View", style = MaterialTheme.typography.labelLarge)
                Box {
                    Card(shape = RoundedCornerShape(12.dp), modifier = Modifier.clickable { filterMenu = true }) {
                        Text(filter, style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
                    }
                    DropdownMenu(expanded = filterMenu, onDismissRequest = { filterMenu = false }) {
                        listOf("Normal", "All", "Open", "Completed", "Flagged").forEach { label ->
                            DropdownMenuItem(text = { Text(label) }, onClick = {
                                positioned = false
                                revealedId = null
                                checkboxConfirmId = null
                                menuId = null
                                filter = label
                                filterMenu = false
                            })
                        }
                        HorizontalDivider()
                        DropdownMenuItem(text = { Text("Jump to open items") }, onClick = {
                            filterMenu = false
                            jumpToLatest()
                        })
                    }
                }
            }
                }
                if (rows.isEmpty()) item(key = "empty") {
                    Text(if (allItems.isEmpty()) "Tap + to add your first to-do." else "No ${filter.lowercase()} tasks.", Modifier.padding(24.dp))
                }
                items(rows, key = { it.key }, contentType = { it::class }) { row ->
                    when (row) {
                        TodoListRow.ViewControls -> Column(
                            Modifier.fillMaxWidth().padding(horizontal = 8.dp).onSizeChanged { controlsHeightPx = it.height }
                        ) { viewControls?.invoke() }
                        is TodoListRow.Folder -> {
                            val folder = row.folder
                            val expanded = folder.id in expandedFolders
                            // No gap between an expanded header and its lazy child rows: one continuous container.
                            val shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp,
                                bottomStart = if (expanded) 0.dp else 16.dp,
                                bottomEnd = if (expanded) 0.dp else 16.dp)
                            Box(modifier = Modifier.fillMaxWidth().padding(bottom = if (expanded) 0.dp else 8.dp)
                                .clip(shape).background(folderContainer)
                                .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
                                .clickable(role = Role.Button) {
                                    expandedFolders = if (expanded) expandedFolders - folder.id else expandedFolders + folder.id
                                    menuId = null
                                }) {
                                Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    Text(folder.title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Text(folder.items.size.toString(), style = MaterialTheme.typography.labelLarge,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Icon(if (expanded) Icons.Rounded.ExpandMore else Icons.Rounded.ChevronRight, null)
                                }
                            }
                        }
                        is TodoListRow.Task -> {
                            val item = row.item
                            val done = item.completedAt != null
                            val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
                            val showsRepeat = item.repeatOnComplete || (done && RepeatingTodos.nextId(item.id) in taskIds)
                            val flagColors = todoFlagColors(item.flags, dark, showsRepeat)
                            val revealed = revealedId == item.id && !done
                            val checkboxPending = checkboxConfirmId == item.id && !done
                            val completionPending = revealed || checkboxPending
                            val revealWidth = with(LocalDensity.current) { 64.dp.toPx() }
                            var dragOffset by remember(row.key) { mutableStateOf<Float?>(null) }
                            var gestureStartedWithReveal by remember(row.key) { mutableStateOf(false) }
                            val settledOffset by animateFloatAsState(
                                targetValue = dragOffset ?: when {
                                    revealed -> -revealWidth
                                    checkboxPending -> revealWidth
                                    else -> 0f
                                },
                                animationSpec = tween(if (dragOffset != null) 0 else 160), label = "completion reveal",
                            )
                            val offset = dragOffset ?: settledOffset
                            val rowModifier = if (row.folderId != null) Modifier.fillMaxWidth()
                                .padding(bottom = if (row.lastInFolder) 8.dp else 0.dp)
                                .clip(RoundedCornerShape(bottomStart = if (row.lastInFolder) 16.dp else 0.dp,
                                    bottomEnd = if (row.lastInFolder) 16.dp else 0.dp))
                                .background(folderContainer)
                                .padding(start = 8.dp, end = 8.dp, top = 4.dp,
                                    bottom = if (row.lastInFolder) 12.dp else 4.dp)
                            else Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp,
                                top = if ((filter == "Normal" || filter == "All") && !done && item.id == open.firstOrNull()?.id &&
                                    (preferOpenTasks || (viewControls == null && completed.isNotEmpty()))) 8.dp else 0.dp,
                                bottom = 8.dp)
                            val cardContainer = flagColors?.container ?: MaterialTheme.colorScheme.surfaceContainerHighest
                            Box(rowModifier) {
                                Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                                    .onSizeChanged { if (!done) openHeights[item.id] = it.height }) {
                                    if (!done && offset < -1f) IconButton(
                                        onClick = { revealedId = null; complete(item.id) },
                                        enabled = revealed,
                                        modifier = Modifier.align(Alignment.CenterEnd).size(56.dp)
                                            .graphicsLayer { alpha = (-offset / revealWidth).coerceIn(0f, 1f) }
                                            .background(Color(0xFF208447), RoundedCornerShape(12.dp)),
                                    ) { Icon(Icons.Rounded.Check, "Confirm completion: ${item.title}", tint = Color.White) }
                                    if (!done && offset > 1f) IconButton(
                                        onClick = { checkboxConfirmId = null; complete(item.id) },
                                        enabled = checkboxPending,
                                        modifier = Modifier.align(Alignment.CenterStart).size(56.dp)
                                            .graphicsLayer { alpha = (offset / revealWidth).coerceIn(0f, 1f) }
                                            .background(Color(0xFF208447), RoundedCornerShape(12.dp)),
                                    ) { Icon(Icons.Rounded.Check, "Confirm completion: ${item.title}", tint = Color.White) }
                                    Card(Modifier.fillMaxWidth().graphicsLayer { translationX = offset }.todoGestures(
                                        gestureKey = row.key,
                                        onTap = {
                                            if (revealed) revealedId = null
                                            else if (checkboxPending) checkboxConfirmId = null
                                            else editingId = item.id
                                        },
                                        onMenu = { revealedId = null; checkboxConfirmId = null; menuId = row.key },
                                        onDragStart = {
                                            gestureStartedWithReveal = revealed || checkboxPending
                                            dragOffset = settledOffset
                                        },
                                        onDrag = { amount -> if (!done) {
                                            val min = if (gestureStartedWithReveal && checkboxPending) 0f else -revealWidth
                                            val max = if (gestureStartedWithReveal && checkboxPending) revealWidth else 0f
                                            dragOffset = ((dragOffset ?: settledOffset) + amount).coerceIn(min, max)
                                        } },
                                        onDragEnd = { distance ->
                                            if (gestureStartedWithReveal) {
                                                revealedId = null
                                                checkboxConfirmId = null
                                            } else if (distance >= revealWidth) { revealedId = null; latestOnNotes() }
                                            else if (!done && (dragOffset ?: 0f) <= -revealWidth / 2) revealedId = item.id
                                            else revealedId = null
                                            dragOffset = null
                                            gestureStartedWithReveal = false
                                        },
                                        onDragCancel = { dragOffset = null; gestureStartedWithReveal = false },
                                    ), colors = CardDefaults.cardColors(
                                        containerColor = if (done) completedTodoContainer(cardContainer,
                                            MaterialTheme.colorScheme.surfaceContainerHigh) else cardContainer,
                                        contentColor = flagColors?.content ?: MaterialTheme.colorScheme.onSurface,
                                    )) {
                                        Column(Modifier.padding(horizontal = 8.dp, vertical = 6.dp)) {
                                            val color = if (done) completedText
                                                else flagColors?.content ?: MaterialTheme.colorScheme.onSurface
                                            Row(verticalAlignment = Alignment.CenterVertically) {
                                                Checkbox(
                                                    checked = done || completionPending,
                                                    onCheckedChange = {
                                                        if (done) change { todos -> todos.map { if (it.id == item.id) it.copy(completedAt = null, repeatOnComplete = false) else it } }
                                                        else if (completionPending) { revealedId = null; checkboxConfirmId = null }
                                                        else { revealedId = null; checkboxConfirmId = item.id }
                                                    },
                                                    colors = CheckboxDefaults.colors(
                                                        checkedColor = if (completionPending || done)
                                                            MaterialTheme.colorScheme.primary.copy(alpha = 0.65f)
                                                        else MaterialTheme.colorScheme.primary,
                                                    ),
                                                    modifier = Modifier.semantics {
                                                        contentDescription = when {
                                                            done -> "Reopen: ${item.title}"
                                                            completionPending -> "Cancel completion: ${item.title}"
                                                            else -> "Show completion confirmation: ${item.title}"
                                                        }
                                                        stateDescription = when {
                                                            done -> "Completed"
                                                            completionPending -> "Awaiting confirmation"
                                                            else -> "Incomplete"
                                                        }
                                                    },
                                                )
                                                Text(
                                                    modifier = Modifier.weight(1f),
                                                    text = buildAnnotatedString {
                                                        val flags = item.flagSymbols
                                                        if (flags.isNotEmpty()) {
                                                            append(flags)
                                                            append(' ')
                                                        }
                                                        if (showsRepeat) {
                                                            appendInlineContent("repeat", if (done) "Was repeating" else "Repeating task")
                                                            append('\u00A0')
                                                        }
                                                        append(item.title)
                                                    },
                                                    inlineContent = mapOf("repeat" to InlineTextContent(
                                                        Placeholder(1.125.em, 1.125.em, PlaceholderVerticalAlign.TextCenter),
                                                    ) {
                                                        Icon(
                                                            Icons.Rounded.Repeat,
                                                            contentDescription = null,
                                                            modifier = Modifier.fillMaxSize()
                                                                .background(
                                                                    if (dark) Color(0xFF9DD8A7) else Color(0xFF76B987),
                                                                    RoundedCornerShape(4.dp),
                                                                )
                                                                .padding(2.dp),
                                                            tint = Color(0xFF173A23),
                                                        )
                                                    }),
                                                    style = MaterialTheme.typography.titleMedium, color = color,
                                                )

                                                IconButton(onClick = { menuId = row.key }) { Icon(Icons.Rounded.MoreVert, "Task actions") }
                                            }
                                            if (item.description.isNotBlank()) Text(item.description, color = color, style = MaterialTheme.typography.bodyMedium)
                                            Spacer(Modifier.height(6.dp))
                                            Text(item.completedAt?.let { "Completed: ${todoTimestamp(it)}" } ?: "Added: ${todoTimestamp(item.addedAt)}", style = MaterialTheme.typography.labelSmall, color = if (done) completedText else flagColors?.completedContent ?: MaterialTheme.colorScheme.onSurfaceVariant)
                                            DropdownMenu(expanded = menuId == row.key, onDismissRequest = { menuId = null }) {
                                                DropdownMenuItem(text = { Text("Edit") }, onClick = { menuId = null; editingId = item.id })
                                                TodoFlag.entries.forEach { flag ->
                                                    DropdownMenuItem(
                                                        text = { Text("Mark ${if (flag == TodoFlag.LONG_TERM) "as " else ""}${flag.label} ${flag.emoji}") },
                                                        trailingIcon = { if (flag in item.flags) Icon(Icons.Rounded.Check, "Selected") },
                                                        onClick = {
                                                            menuId = null
                                                            change { todos -> todos.map { if (it.id == item.id) it.withFlag(flag) else it } }
                                                        },
                                                    )
                                                }
                                                if (item.flagged) DropdownMenuItem(text = { Text("Remove legacy flag") }, onClick = {
                                                    menuId = null
                                                    change { todos -> todos.map { if (it.id == item.id) it.copy(flagged = false) else it } }
                                                })
                                                DropdownMenuItem(text = { Text(if (done) "Mark incomplete" else "Show completion check") }, onClick = {
                                                    menuId = null
                                                    if (done) change { todos -> todos.map { if (it.id == item.id) it.copy(completedAt = null, repeatOnComplete = false) else it } }
                                                    else revealedId = item.id
                                                })
                                                if (!done) DropdownMenuItem(
                                                    text = { Text(if (item.repeatOnComplete) "Stop repeating" else "Repeat after completion") },
                                                    leadingIcon = { Icon(Icons.Rounded.Repeat, null) },
                                                    onClick = {
                                                        menuId = null
                                                        change { todos -> todos.map { if (it.id == item.id && it.completedAt == null) it.copy(repeatOnComplete = !it.repeatOnComplete) else it } }
                                                    },
                                                )
                                                DropdownMenuItem(text = { Text("Delete") }, onClick = { menuId = null; deleteId = item.id })
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if (inlineBooks.isNotEmpty()) item(key = "inline-books") {
                    Box(Modifier.onSizeChanged { inlineBooksHeightPx = it.height }) {
                        InlineReadingCards(inlineBooks, viewModel)
                    }
                }
                if (filter == "All" || filter == "Normal") {
                    if (open.isEmpty() && rows.isNotEmpty()) item(key = "open-empty") {
                        Text(
                            if (movieMode) "No open movies. Scroll up for watched movies." else "No open tasks. Scroll up for completed tasks.",
                            Modifier.padding(16.dp),
                        )
                    }
                    if (open.isNotEmpty() || viewControls != null) item(key = "normal-space") {
                        val openSectionHeight = if (open.isNotEmpty()) knownOpenHeight + (open.size * 8).dp else 56.dp
                        val controlsInViewport = if (preferOpenTasks && open.isNotEmpty()) 0.dp else knownControlsHeight
                        Spacer(Modifier.height((viewportHeight - controlsInViewport - openSectionHeight - knownInlineBooksHeight - 88.dp)
                            .coerceAtLeast(0.dp)))
                    }
                } else if (viewControls != null) item(key = "filter-space") {
                    Spacer(Modifier.height((viewportHeight - knownControlsHeight - 88.dp).coerceAtLeast(0.dp)))
                }
            }
            }
        }
    }
    if (workspaceSettings.enabled) WorkspaceSwitchButton(
        workspace = workspaceSettings.active,
        onClick = onSwitchWorkspace,
        modifier = Modifier.align(Alignment.BottomStart).navigationBarsPadding()
            .padding(start = 20.dp, bottom = 12.dp),
    )
    }
    if (creating || editingId != null) {
        val original = allItems.find { it.id == editingId }
        TodoEditDialog(original, movieMode = movieMode, onDismiss = { creating = false; editingId = null }) { title, description, flags, repeat ->
            val item = TodoItem(id = newTaskId, title = title, description = description, flags = flags, repeatOnComplete = repeat)
            val saved = viewModel.changeTodos { todos ->
                if (original == null) {
                    if (todos.none { it.id == item.id }) todos + item else todos
                } else todos.map { if (it.id == original.id) it.copy(
                    title = title, description = description, flags = flags, repeatOnComplete = repeat,
                    flagged = it.flagged && flags.isEmpty(),
                ) else it }
            }
            if (saved) {
                creating = false
                editingId = null
                if (original == null) {
                    scrollToTaskId = item.id
                    filter = "Normal"
                }
            }
            saved
        }
    }
    if (deleteId != null) AlertDialog(
        onDismissRequest = { deleteId = null },
        title = { Text("Delete to-do?") },
        text = { Text("This permanently removes the item and its timestamps.") },
        confirmButton = { TextButton(onClick = {
            val id = deleteId
            deleteId = null
            change { it.filterNot { todo -> todo.id == id } }
        }) { Text("Delete") } },
        dismissButton = { TextButton(onClick = { deleteId = null }) { Text("Cancel") } },
    )
}

@Composable
private fun TodoEditDialog(
    original: TodoItem?,
    movieMode: Boolean = false,
    onDismiss: () -> Unit,
    onSave: suspend (String, String, Set<TodoFlag>, Boolean) -> Boolean,
) {
    var title by rememberSaveable(original?.id) { mutableStateOf(original?.title.orEmpty().removePrefix(MOVIE_PREFIX)) }
    var movie by rememberSaveable(original?.id) { mutableStateOf(original?.title?.startsWith(MOVIE_PREFIX) ?: movieMode) }
    var description by rememberSaveable(original?.id) { mutableStateOf(original?.description.orEmpty()) }
    var flagMask by rememberSaveable(original?.id) { mutableStateOf(original?.flags?.flagMask() ?: 0) }
    var repeat by rememberSaveable(original?.id) { mutableStateOf(original?.repeatOnComplete ?: false) }
    var detailsExpanded by rememberSaveable(original?.id) { mutableStateOf(!original?.description.isNullOrBlank()) }
    var discardConfirmation by rememberSaveable { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val titleFocus = remember { FocusRequester() }
    fun requestDismiss() {
        if (saving) return
        if ((if(movie) MOVIE_PREFIX+title else title) != original?.title.orEmpty() || description != original?.description.orEmpty() ||
            flagMask != (original?.flags?.flagMask() ?: 0) || repeat != (original?.repeatOnComplete ?: false)) discardConfirmation = true
        else onDismiss()
    }
    fun save() {
        if (saving || title.isBlank()) return
        saving = true
        scope.launch {
            try {
                error = !onSave((if(movie) MOVIE_PREFIX else "")+title.trim(), description, TodoFlag.entries.filter { flagMask and it.bit != 0 }.toSet(), repeat)
            } finally { saving = false }
        }
    }
    AlertDialog(
        onDismissRequest = ::requestDismiss,
        title = { Text(if (original == null) { if(movieMode) "Add movie" else "Add to-do" } else { if(movie) "Edit movie" else "Edit to-do" }) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                LaunchedEffect(Unit) {
                    withFrameNanos { }
                    titleFocus.requestFocus()
                }
                OutlinedTextField(title, { title = it }, label = { Text("Title") }, singleLine = true, enabled = !saving,
                    modifier = Modifier.focusRequester(titleFocus),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { save() }))
                TextButton(enabled = !saving, onClick = { detailsExpanded = !detailsExpanded }) {
                    Text(if (detailsExpanded) "Hide description" else "Add description")
                }
                if (detailsExpanded) Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp))
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh)) {
                    TextField(description, { description = it }, label = { Text("Description (optional)") },
                        minLines = 3, maxLines = 8, enabled = !saving,
                        modifier = Modifier.fillMaxWidth().padding(bottom = 2.dp),
                        colors = TextFieldDefaults.colors(
                            focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                            focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
                            disabledIndicatorColor = Color.Transparent))
                    // Draw the opaque boundary after the scrolling text; no outline can peek above it.
                    HorizontalDivider(Modifier.align(Alignment.BottomCenter), thickness = 2.dp, color = MaterialTheme.colorScheme.primary)
                }
                if (error) Text("Could not save. Your text is still here; try again.", color = MaterialTheme.colorScheme.error)
                Column {
                    Row(Modifier.fillMaxWidth().toggleable(movie, enabled = !saving, role = Role.Checkbox) { movie = it },
                        verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(movie, onCheckedChange = null, enabled = !saving)
                        Text("Movie 🎬", Modifier.padding(start = 12.dp, top = 12.dp, bottom = 12.dp))
                    }
                    TodoFlag.entries.forEach { flag ->
                        Row(
                            Modifier.fillMaxWidth().toggleable(value = flagMask and flag.bit != 0, enabled = !saving, role = Role.Checkbox) {
                                flagMask = flagMask xor flag.bit
                            },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(checked = flagMask and flag.bit != 0, onCheckedChange = null, enabled = !saving)
                            Text("Mark ${if (flag == TodoFlag.LONG_TERM) "as " else ""}${flag.label} ${flag.emoji}", Modifier.padding(start = 12.dp, top = 12.dp, bottom = 12.dp))
                        }
                    }
                    if (original?.completedAt == null) Row(
                        Modifier.fillMaxWidth().toggleable(repeat, enabled = !saving, role = Role.Checkbox) { repeat = it },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(repeat, onCheckedChange = null, enabled = !saving)
                        Text("Repeat after completion 🔁", Modifier.padding(start = 12.dp, top = 12.dp, bottom = 12.dp))
                    }
                }
            }
        },
        confirmButton = { TextButton(enabled = title.isNotBlank() && !saving, onClick = { save() }) {
            Text(if (saving) "Saving…" else "Save")
        } },
        dismissButton = { TextButton(enabled = !saving, onClick = ::requestDismiss) { Text("Cancel") } },
    )
    if (discardConfirmation) AlertDialog(
        onDismissRequest = { discardConfirmation = false },
        title = { Text("Discard changes?") },
        text = { Text("Your unsaved changes will be discarded.") },
        confirmButton = { TextButton(onClick = { discardConfirmation = false; onDismiss() }) { Text("Discard") } },
        dismissButton = { TextButton(onClick = { discardConfirmation = false }) { Text("Keep editing") } },
    )
}

private fun todoTimestamp(time: OffsetDateTime): String = time.atZoneSameInstant(ZoneId.systemDefault())
    .format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))



@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Modifier.todoGestures(
    gestureKey: Any,
    onTap: () -> Unit, onMenu: () -> Unit,
    onDragStart: () -> Unit, onDrag: (Float) -> Unit,
    onDragEnd: (Float) -> Unit, onDragCancel: () -> Unit,
): Modifier {
    val start by rememberUpdatedState(onDragStart)
    val drag by rememberUpdatedState(onDrag)
    val end by rememberUpdatedState(onDragEnd)
    val cancel by rememberUpdatedState(onDragCancel)
    return combinedClickable(onClick = onTap, onLongClick = onMenu)
        .pointerInput(gestureKey) {
            var distance = 0f
            detectHorizontalDragGestures(
                onDragStart = { distance = 0f; start() },
                onDragEnd = { end(distance) },
                onDragCancel = { cancel() },
                onHorizontalDrag = { change, amount ->
                    change.consume()
                    distance += amount
                    drag(amount)
                },
            )
        }
}

