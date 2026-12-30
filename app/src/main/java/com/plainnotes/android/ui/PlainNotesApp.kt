package com.plainnotes.android.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.OpenDocumentTree
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.background
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.ui.graphics.Color
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TopAppBarDefaults
import android.app.Application
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.plainnotes.android.data.AppSettingsRepository
import com.plainnotes.android.data.Workspace
import com.plainnotes.android.data.WorkspaceSettings
import androidx.compose.runtime.key
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.plainnotes.android.model.EditableNote
import com.plainnotes.android.model.NoteDocument
import com.plainnotes.android.model.NoteType
import com.plainnotes.android.model.NoteCategory
import com.plainnotes.android.data.TodoItem
import com.plainnotes.android.data.BOOK_PREFIX
import com.plainnotes.android.data.ReadingOptions
import java.time.ZoneId
import java.time.LocalDate
import java.time.LocalDateTime
import com.plainnotes.android.data.JournalEntries
import com.plainnotes.android.ui.components.NoteBodyEditor
import com.plainnotes.android.ui.components.NoteEditorFocusController
import com.plainnotes.android.ui.theme.PlainNotesTheme
import com.plainnotes.android.ui.theme.plainNotesTopAppBarColors
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.WindowInsets
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private enum class AppScreen {
    Notes,
    Todos,
    Settings,
    Trash,
}

@Composable
fun PlainNotesApp() {
    val application = LocalContext.current.applicationContext as Application
    val settings = remember { AppSettingsRepository(application) }
    val selection by remember { settings.workspaceSettings }.collectAsStateWithLifecycle(initialValue = null)
    val scope = rememberCoroutineScope()
    val stateHolder = rememberSaveableStateHolder()
    val configuration = selection ?: return
    stateHolder.SaveableStateProvider(configuration.active.name) {
        key(configuration.active) {
            // Each workspace owns a fixed repository and action queue, including during fast switches.
            val model: PlainNotesViewModel = viewModel(key = "notes-${configuration.active.name}",
                factory = remember(configuration.active) { viewModelFactory {
                    initializer { PlainNotesViewModel(application, configuration.active) }
                } })
            PlainNotesAppContent(model, configuration,
                onSwitchWorkspace = { scope.launch { settings.setWorkspace(
                    if (configuration.active == Workspace.WORK) Workspace.PERSONAL else Workspace.WORK) } },
                onWorkModeEnabled = { enabled -> scope.launch {
                    settings.setWorkModeEnabled(enabled)
                    if (enabled && com.plainnotes.android.sync.SyncRuntime.enabled(application))
                        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                            runCatching { com.plainnotes.android.sync.SyncRuntime.schedule(application) }
                        }
                } })
        }
    }
}

@Composable
private fun PlainNotesAppContent(
    viewModel: PlainNotesViewModel,
    workspaceSettings: WorkspaceSettings,
    onSwitchWorkspace: () -> Unit,
    onWorkModeEnabled: (Boolean) -> Unit,
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val (readingOptions, updateReadingOptions) = rememberReadingOptions()
    val readingRecords = readingEntries(uiState,viewModel)
    var readerReadingOpen by remember { mutableStateOf(false) }
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val screenStateHolder = rememberSaveableStateHolder()
    var currentScreenName by rememberSaveable { mutableStateOf(AppScreen.Notes.name) }
    var editingNoteUri by rememberSaveable { mutableStateOf<String?>(null) }
    var editorStartsInEditMode by rememberSaveable { mutableStateOf(false) }
    val currentScreen = AppScreen.valueOf(currentScreenName)
    // Build the pager only after its tab configuration is known, preventing an Ebooks flash.
    if (!uiState.hasLoadedStorageConfig || !uiState.hasLoadedReaderConfig) {
        PlainNotesTheme(uiState.themeMode, uiState.fontScale) { CenterLoading(Modifier.fillMaxSize()) }
        return
    }
    var jumpToOpenRequest by remember { mutableIntStateOf(0) }
    var notesTopRequest by rememberSaveable { mutableIntStateOf(0) }
    var journalTopRequest by rememberSaveable { mutableIntStateOf(0) }
    var booksTopRequest by rememberSaveable { mutableIntStateOf(0) }
    val workMode = viewModel.workspace == Workspace.WORK
    val pages = remember(uiState.showReader, workMode) { homePages(uiState.showReader, workMode) }
    val lifecycleOwner = LocalLifecycleOwner.current
    androidx.compose.runtime.DisposableEffect(lifecycleOwner, viewModel) {
        var paused = false
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) paused = true
            if (event == Lifecycle.Event.ON_RESUME && paused) {
                paused = false
                viewModel.onResume()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(viewModel) { viewModel.onResume() }
    LaunchedEffect(currentScreenName) {
        if (currentScreenName == AppScreen.Trash.name) viewModel.loadTrash()
    }
    val notesPage = pages.indexOf(HomePage.NOTES)
    val journalPage = pages.indexOf(HomePage.JOURNAL)
    val todosPage = pages.indexOf(HomePage.TODOS)
    val pageCount by rememberUpdatedState(pages.size)
    // Deliberately start every new app composition on Notes; retain page state while navigating.
    val pagerState = remember { PagerState(currentPage = notesPage) { pageCount } }
    // Capture the requested date even if the chooser stays open across 06:00.
    var journalChoiceToday by rememberSaveable { mutableStateOf<String?>(null) }
    var journalChoiceDoubleX by rememberSaveable { mutableStateOf(false) }
    fun openJournalFor(date: LocalDate, doubleX: Boolean) {
        scope.launch {
            val note = if (doubleX) viewModel.openDoubleXNote(date) else viewModel.createJournalNote(date)
            if (note != null) {
                pagerState.scrollToPage(journalPage)
                editorStartsInEditMode = !doubleX
                editingNoteUri = note.documentUri.toString()
            }
        }
    }
    fun requestJournal(doubleX: Boolean = false) {
        val now = LocalDateTime.now()
        if (JournalEntries.previousDateOption(now) != null) {
            journalChoiceDoubleX = doubleX
            journalChoiceToday = now.toLocalDate().toString()
        } else openJournalFor(now.toLocalDate(), doubleX)
    }
    val folderPicker = rememberLauncherForActivityResult(OpenDocumentTree()) { uri ->
        uri?.let {
            screenStateHolder.removeState(AppScreen.Notes.name)
            screenStateHolder.removeState(AppScreen.Todos.name)
            viewModel.onFolderPicked(it)
        }
    }

    LaunchedEffect(uiState.statusMessage) {
        uiState.statusMessage?.let { message ->
            snackbarHostState.showSnackbar(message)
            viewModel.clearStatusMessage()
        }
    }

    PlainNotesTheme(
        themeMode = uiState.themeMode,
        fontScale = uiState.fontScale,
    ) {
        if (editingNoteUri == null) {
            when (currentScreen) {
                AppScreen.Settings -> BackHandler { currentScreenName = AppScreen.Notes.name }
                AppScreen.Trash -> BackHandler { currentScreenName = AppScreen.Settings.name }
                AppScreen.Todos -> BackHandler { currentScreenName = AppScreen.Notes.name }
                AppScreen.Notes -> if (pagerState.currentPage != notesPage) BackHandler { scope.launch { pagerState.animateScrollToPage(notesPage) } }
            }
        }

        var patchNotesVisible by remember { mutableStateOf(false) }
        PatchNotesPopup(onVisibleChanged = { patchNotesVisible = it })
        StartupUpdateCheck(enabled = uiState.isStorageConfigured && !patchNotesVisible)
        uiState.doubleXPromptDate?.let { date ->
            AlertDialog(onDismissRequest = viewModel::declineDoubleXPrompt,
                title = { Text("Double X Day?") },
                text = { Text("You've completed more than six things today. Mark today's journal as a Double X Day?") },
                confirmButton = { TextButton(onClick = {
                    viewModel.dismissDoubleXPrompt()
                    scope.launch {
                        val note = viewModel.openDoubleXNote(date)
                        if (note != null) {
                            pagerState.scrollToPage(journalPage)
                            editorStartsInEditMode = false; editingNoteUri = note.documentUri.toString()
                        }
                    }
                }) { Text("Yes") } },
                dismissButton = { TextButton(onClick = viewModel::declineDoubleXPrompt) { Text("No") } })
        }

        if (!uiState.hasLoadedStorageConfig) {
            CenterLoading(Modifier.fillMaxSize())
            return@PlainNotesTheme
        }

        if (!uiState.isStorageConfigured) {
            SetupScreen(
                onPickFolder = { folderPicker.launch(null) },
                modifier = Modifier.fillMaxSize(),
            )
            return@PlainNotesTheme
        }

        if (!workMode && editingNoteUri == null) journalChoiceToday?.let { value ->
            val today = LocalDate.parse(value)
            val yesterday = today.minusDays(1)
            val formatter = DateTimeFormatter.ofPattern("EEE, MMM d")
            fun choose(date: LocalDate) {
                journalChoiceToday = null
                openJournalFor(date, journalChoiceDoubleX)
            }
            AlertDialog(
                onDismissRequest = { journalChoiceToday = null },
                title = { Text("Journal date") },
                text = { Text("It's before 06:00. Mark this entry for yesterday (${yesterday.format(formatter)}) or today (${today.format(formatter)})?") },
                confirmButton = { TextButton(onClick = { choose(yesterday) }) { Text("Yesterday") } },
                dismissButton = { TextButton(onClick = { choose(today) }) { Text("Today") } },
            )
        }
        if (editingNoteUri != null) {
            NoteEditorRoute(
                noteUri = editingNoteUri.orEmpty(),
                startInEditMode = editorStartsInEditMode,
                fontScale = uiState.fontScale,
                onNoteUriChanged = { editingNoteUri = it },
                onBack = {
                    viewModel.closeEditor()
                    editingNoteUri = null
                    editorStartsInEditMode = false
                },
                viewModel = viewModel,
                snackbarHostState = snackbarHostState,
            )
            return@PlainNotesTheme
        }

        screenStateHolder.SaveableStateProvider(currentScreenName) {
            when (currentScreen) {
                AppScreen.Notes, AppScreen.Todos -> Column(Modifier.fillMaxSize()) {
                    HomeTabs(pagerState.currentPage, pages) { page ->
                        when (pages[page]) {
                            HomePage.NOTES -> notesTopRequest++
                            HomePage.JOURNAL -> journalTopRequest++
                            HomePage.EBOOKS -> booksTopRequest++
                            HomePage.TODOS -> if (pagerState.currentPage == todosPage) jumpToOpenRequest++
                        }
                        if (page != pagerState.currentPage) scope.launch { pagerState.animateScrollToPage(page) }
                    }
                    HorizontalPager(
                    state = pagerState,
                    key = { pages[it].name },
                    modifier = Modifier.weight(1f),
                    beyondViewportPageCount = 1,
                    // To Do owns task swipes and its right-swipe-to-Notes shortcut.
                    // Do not enable pager gestures there when changing tab order.
                    userScrollEnabled = pagerState.currentPage != todosPage,
                ) { page ->
                    if (page == notesPage || page == journalPage) NotesHomeScreen(
                    uiState = uiState,
                    isJournal = page == journalPage,
                    scrollToTopRequest = if (page == journalPage) journalTopRequest else notesTopRequest,
                    onMoveCategory = viewModel::moveNoteCategory,
                    snackbarHostState = snackbarHostState,
                    onOpenSettings = { currentScreenName = AppScreen.Settings.name },
                    workspaceSettings = workspaceSettings,
                    onSwitchWorkspace = onSwitchWorkspace,
                    onOpenDoubleX = { requestJournal(doubleX = true) },
                    onOpenTodos = { scope.launch { pagerState.animateScrollToPage(todosPage) } },
                    onOpenNote = {
                        editorStartsInEditMode = false
                        editingNoteUri = it.documentUri.toString()
                    },
                    onCreateNote = {
                        if (page == journalPage) requestJournal()
                        else scope.launch {
                            val created = viewModel.createNote()
                            editorStartsInEditMode = true
                            editingNoteUri = created?.documentUri?.toString()
                        }
                    },
                    onRenameNote = viewModel::renameNote,
                    onMoveToTrash = { viewModel.moveToTrash(it) },
                    noteSortMode = uiState.noteSortMode,
                    onSortSelected = viewModel::setNoteSortMode,
                )
    
                else if (page == todosPage) ReadingTodoScreen(
                    state = uiState,
                    viewModel = viewModel,
                    snackbar = snackbarHostState,
                    workspaceSettings = workspaceSettings,
                    onSwitchWorkspace = onSwitchWorkspace,
                    jumpToOpenRequest = jumpToOpenRequest,
                    onNotes = { scope.launch { pagerState.animateScrollToPage(previousHomePage(pages, HomePage.TODOS)) } },
                    options = readingOptions, entries = readingRecords,
                )
                else ReaderLibraryScreen(onSettings = { currentScreenName = AppScreen.Settings.name },
                    active = pagerState.currentPage == page, scrollToTopRequest = booksTopRequest,
                    readingSummary = if (readingOptions.reader) ({ ReadingSummary(readingRecords) { readerReadingOpen = true } }) else null)
                }
    
                }
                AppScreen.Settings -> SettingsScreen(
                    selectedFolderName = uiState.selectedFolderName,
                    themeMode = uiState.themeMode,
                    fontScale = uiState.fontScale,
                    doubleXEnabled = uiState.doubleXEnabled,
                    showReader = uiState.showReader,
                    workspaceSettings = workspaceSettings,
                    onWorkModeEnabled = onWorkModeEnabled,
                    onBack = { currentScreenName = AppScreen.Notes.name },
                    onPickFolder = { folderPicker.launch(null) },
                    onOpenTrash = { currentScreenName = AppScreen.Trash.name },
                    onClearTrash = viewModel::clearTrash,
                    clearingTrash = uiState.clearingTrash,
                    onThemeSelected = viewModel::setThemeMode,
                    onFontScaleSelected = viewModel::setFontScale,
                    onDoubleXEnabled = viewModel::setDoubleXEnabled,
                    onShowReader = viewModel::setShowReader,
                    readingOptions = readingOptions, onReadingOptions = updateReadingOptions,
                    snackbarHostState = snackbarHostState,
                    modifier = Modifier.fillMaxSize(),
                )
    
                AppScreen.Trash -> TrashScreen(
                    notes = uiState.trash,
                    isLoading = uiState.trashLoading,
                    clearingTrash = uiState.clearingTrash,
                    onClearTrash = viewModel::clearTrash,
                    onBack = { currentScreenName = AppScreen.Settings.name },
                    onRestore = { viewModel.restoreFromTrash(it.documentUri.toString()) },
                    onDeletePermanently = { viewModel.deletePermanently(it.documentUri.toString()) },
                    snackbarHostState = snackbarHostState,
                    modifier = Modifier.fillMaxSize(),
                )
            }
            if(readerReadingOpen)ReadingListDialog(readingRecords,viewModel){readerReadingOpen=false}
        }
    }
}

@Composable
private fun SetupScreen(
    onPickFolder: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = "Choose a notes folder",
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Spacer(modifier = Modifier.height(12.dp))
            Text(
                text = "Create or choose a Documents folder named PlainNotes, then the app will store note files there with Trash and Exports subfolders.",
                style = MaterialTheme.typography.bodyLarge,
            )
            Spacer(modifier = Modifier.height(24.dp))
            Button(onClick = onPickFolder) {
                Text("Pick notes folder")
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NotesHomeScreen(
    uiState: PlainNotesUiState,
    isJournal: Boolean,
    scrollToTopRequest: Int,
    onMoveCategory: (String, NoteCategory) -> Unit,
    snackbarHostState: SnackbarHostState,
    onOpenSettings: () -> Unit,
    workspaceSettings: WorkspaceSettings,
    onSwitchWorkspace: () -> Unit,
    onOpenDoubleX: () -> Unit,
    onOpenTodos: () -> Unit,
    onOpenNote: (NoteDocument) -> Unit,
    onCreateNote: () -> Unit,
    onRenameNote: (String, String) -> Unit,
    onMoveToTrash: (String) -> Unit,
    noteSortMode: NoteSortMode,
    onSortSelected: (NoteSortMode) -> Unit,
) {
    Scaffold(
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            NotesScreen(
            notes = if (isJournal) uiState.journals else uiState.notes.filterNot { it.title.startsWith(BOOK_PREFIX) },
            isJournal = isJournal,
            allowMoveCategory = workspaceSettings.active == Workspace.PERSONAL,
            scrollToTopRequest = scrollToTopRequest,
            onMoveCategory = onMoveCategory,
            isLoading = uiState.isLoading,
            onOpen = onOpenNote,
            onRenameNote = onRenameNote,
            onMoveToTrash = onMoveToTrash,
            noteSortMode = noteSortMode,
            onSortSelected = onSortSelected,
            modifier = Modifier.fillMaxSize(),
        )

            FloatingActionButton(
                onClick = onOpenSettings,
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .navigationBarsPadding()
                    .padding(start = 20.dp, bottom = 12.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Settings,
                    contentDescription = "Settings",
                )
            }

            if (!isJournal && workspaceSettings.enabled) WorkspaceSwitchButton(
                workspace = workspaceSettings.active,
                onClick = onSwitchWorkspace,
                modifier = Modifier.align(Alignment.BottomStart).navigationBarsPadding()
                    .padding(start = 88.dp, bottom = 12.dp),
            )

            if (isJournal && uiState.doubleXEnabled) FloatingActionButton(
                onClick = onOpenDoubleX,
                containerColor = MaterialTheme.colorScheme.secondary,
                contentColor = MaterialTheme.colorScheme.onSecondary,
                modifier = Modifier.align(Alignment.BottomStart).navigationBarsPadding().padding(start = 88.dp, bottom = 12.dp)
                    .semantics { contentDescription = "Open Double X Day journal" },
            ) {
                val stroke = MaterialTheme.colorScheme.onSecondary
                Canvas(Modifier.size(30.dp)) {
                    val left = size.width * 0.34f
                    val right = size.width * 0.66f
                    val top = size.height * 0.2f
                    val bottom = size.height * 0.8f
                    val overlap = size.width * 0.52f
                    val width = 2.5.dp.toPx()
                    drawLine(stroke, Offset(left - overlap / 2, top), Offset(left + overlap / 2, bottom), width, cap = StrokeCap.Round)
                    drawLine(stroke, Offset(left + overlap / 2, top), Offset(left - overlap / 2, bottom), width, cap = StrokeCap.Round)
                    drawLine(stroke, Offset(right - overlap / 2, top), Offset(right + overlap / 2, bottom), width, cap = StrokeCap.Round)
                    drawLine(stroke, Offset(right + overlap / 2, top), Offset(right - overlap / 2, bottom), width, cap = StrokeCap.Round)
                }
            }

            FloatingActionButton(
                onClick = onCreateNote,
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .navigationBarsPadding()
                    .padding(end = 20.dp, bottom = 12.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Add,
                    contentDescription = if (isJournal) "New journal entry" else "New note",
                )
            }
        }
    }
}

@Composable
private fun NotesScreen(
    notes: List<NoteDocument>,
    isJournal: Boolean,
    allowMoveCategory: Boolean,
    scrollToTopRequest: Int,
    onMoveCategory: (String, NoteCategory) -> Unit,
    isLoading: Boolean,
    onOpen: (NoteDocument) -> Unit,
    onRenameNote: (String, String) -> Unit,
    onMoveToTrash: (String) -> Unit,
    noteSortMode: NoteSortMode,
    onSortSelected: (NoteSortMode) -> Unit,
    modifier: Modifier = Modifier,
) {
    var selectedMenuNoteId by remember { mutableStateOf<String?>(null) }
    var renameTarget by remember { mutableStateOf<NoteDocument?>(null) }
    val listState = rememberLazyListState()
    var consumedTopRequest by rememberSaveable { mutableIntStateOf(0) }
    LaunchedEffect(scrollToTopRequest, isLoading, notes.isNotEmpty()) {
        if (scrollToTopRequest != consumedTopRequest && !isLoading && notes.isNotEmpty()) {
            listState.scrollToItem(0)
            consumedTopRequest = scrollToTopRequest
        }
    }

    if (isLoading) {
        CenterLoading(modifier)
        return
    }

    if (notes.isEmpty()) {
        EmptyState(
            title = if (isJournal) "No journal entries yet" else "No notes yet",
            body = if (isJournal) "Tap the plus button to start today's journal." else "Tap the plus button to create your first note.",
            modifier = modifier,
        )
        return
    }

    LazyColumn(
        state = listState,
        modifier = modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp,
            bottom = 96.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Sort by",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Normal,
                )
                SortModeBox(
                    sortMode = noteSortMode,
                    onSortSelected = onSortSelected,
                )
            }
        }
        items(notes, key = { it.id }) { note ->
            NoteListRow(
                note = note,
                allowMoveCategory = allowMoveCategory,
                isMenuExpanded = selectedMenuNoteId == note.id,
                onOpen = { onOpen(note) },
                onShowMenu = { selectedMenuNoteId = note.id },
                onDismissMenu = { selectedMenuNoteId = null },
                onMoveCategory = {
                    onMoveCategory(note.id, if (isJournal) NoteCategory.NOTES else NoteCategory.JOURNAL)
                    selectedMenuNoteId = null
                },
                onRename = {
                    renameTarget = note
                    selectedMenuNoteId = null
                },
                onMoveToTrash = {
                    onMoveToTrash(note.documentUri.toString())
                    selectedMenuNoteId = null
                },
            )
        }
    }

    if (renameTarget != null) {
        RenameDialog(
            initialTitle = renameTarget?.title.orEmpty(),
            onDismiss = { renameTarget = null },
            onConfirm = { newTitle ->
                onRenameNote(renameTarget!!.documentUri.toString(), newTitle)
                renameTarget = null
            },
        )
    }
}

@Composable
private fun SortModeBox(
    sortMode: NoteSortMode,
    onSortSelected: (NoteSortMode) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }

    Box {
        Card(
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.clickable { expanded = true },
        ) {
            Text(
                text = when (sortMode) {
                    NoteSortMode.MODIFIED -> "Modified"
                    NoteSortMode.CREATED -> "Created"
                },
                style = MaterialTheme.typography.labelLarge,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            )
        }

        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
        ) {
            DropdownMenuItem(
                text = { Text("Modified") },
                onClick = {
                    expanded = false
                    onSortSelected(NoteSortMode.MODIFIED)
                },
            )
            DropdownMenuItem(
                text = { Text("Created") },
                onClick = {
                    expanded = false
                    onSortSelected(NoteSortMode.CREATED)
                },
            )
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun NoteListRow(
    note: NoteDocument,
    allowMoveCategory: Boolean,
    isMenuExpanded: Boolean,
    onOpen: () -> Unit,
    onShowMenu: () -> Unit,
    onDismissMenu: () -> Unit,
    onRename: () -> Unit,
    onMoveCategory: () -> Unit,
    onMoveToTrash: () -> Unit,
) {
    Card(
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .combinedClickable(
                    onClick = onOpen,
                    onLongClick = onShowMenu,
                )
                .padding(horizontal = 16.dp, vertical = 18.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = note.displayTitle,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.weight(1f),
                )
                Spacer(modifier = Modifier.size(12.dp))
                Text(
                    text = remember(note.createdAt, note.modifiedAt, LocalDate.now(), ZoneId.systemDefault()) {
                        if (note.createdAt.atZoneSameInstant(ZoneId.systemDefault()).toLocalDate() == LocalDate.now())
                            note.createdAt.atZoneSameInstant(ZoneId.systemDefault()).format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
                        else shortDate(note.modifiedAt)
                    },
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            DropdownMenu(
                expanded = isMenuExpanded,
                onDismissRequest = onDismissMenu,
            ) {
                if (note.noteType == NoteType.NORMAL) DropdownMenuItem(
                    text = { Text("Rename") }, onClick = onRename,
                )
                if (allowMoveCategory) DropdownMenuItem(
                    text = { Text(if (note.category == NoteCategory.JOURNAL) "Move to Notes" else "Move to Journal") },
                    onClick = onMoveCategory,
                )
                DropdownMenuItem(
                    text = { Text("Move to trash") },
                    onClick = onMoveToTrash,
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingsScreen(
    selectedFolderName: String?,
    themeMode: ThemeMode,
    fontScale: Float,
    doubleXEnabled: Boolean,
    showReader: Boolean,
    workspaceSettings: WorkspaceSettings,
    onWorkModeEnabled: (Boolean) -> Unit,
    onBack: () -> Unit,
    onPickFolder: () -> Unit,
    onOpenTrash: () -> Unit,
    onClearTrash: () -> Unit,
    clearingTrash: Boolean,
    onThemeSelected: (ThemeMode) -> Unit,
    onFontScaleSelected: (Float) -> Unit,
    onDoubleXEnabled: (Boolean) -> Unit,
    onShowReader: (Boolean) -> Unit,
    readingOptions: ReadingOptions,
    onReadingOptions: (ReadingOptions)->Unit,
    snackbarHostState: SnackbarHostState,
    modifier: Modifier = Modifier,
) {
    var foldersExpanded by rememberSaveable { mutableStateOf(false) }
    val fontSizes = listOf("Small" to 0.9f, "Small+" to 0.95f, "Medium−" to 0.975f,
        "Medium" to 1.0f, "Medium+" to 1.075f, "Large" to 1.15f, "XL" to 1.3f)
    Scaffold(
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            CenterAlignedTopAppBar(colors = plainNotesTopAppBarColors(), title = { Text("Settings") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back") } })
        },
    ) { innerPadding ->
        Column(modifier.padding(innerPadding).fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Spacer(Modifier.height(2.dp))
            SettingsSection("Appearance") {
                ThemeChoices(themeMode, onThemeSelected)
                FontSizeChoices("Font size", fontSizes, fontScale,
                    previewBaseSize = MaterialTheme.typography.bodyMedium.fontSize / fontScale,
                    onSelected = onFontScaleSelected)
            }
            SettingsSection("Reading & movies") { ReadingSettings(readingOptions,onReadingOptions) }
            SettingsSection("Updates") { UpdateSettings() }
            SettingsSection("Sync & website") {
                WebSyncSettings(workspaceSettings.active)
                WebsiteSettings(workspaceSettings.active)
            }
            SettingsSection("Workspace & journal") {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Work mode", Modifier.weight(1f))
                    androidx.compose.material3.Switch(workspaceSettings.enabled, onCheckedChange = onWorkModeEnabled)
                }
                if (workspaceSettings.active == Workspace.PERSONAL) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Double X Day", Modifier.weight(1f))
                    androidx.compose.material3.Switch(doubleXEnabled, onCheckedChange = onDoubleXEnabled)
                }
            }
            if (workspaceSettings.active == Workspace.PERSONAL) SettingsSection("E Reader") {
                ReaderFontSizeSetting()
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Show E Reader", Modifier.weight(1f))
                    androidx.compose.material3.Switch(showReader, onCheckedChange = onShowReader)
                }
            }
            SettingsSection("Storage") {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(selectedFolderName ?: "No folder selected", Modifier.weight(1f), maxLines = 2,
                        overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                    FilledTonalButton(onClick = onPickFolder) { Text("Change folder") }
                }
                Text("Notes and tasks save automatically to your selected folder.", style = MaterialTheme.typography.bodySmall)
                if (workspaceSettings.active == Workspace.PERSONAL) {
                    FilledTonalButton(onClick = { foldersExpanded = !foldersExpanded }) {
                        Text(if (foldersExpanded) "Hide books folders" else "Books folders")
                    }
                    if (foldersExpanded) BooksFoldersSettings()
                }
            }
            SettingsSection("Trash") {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilledTonalButton(onClick = onOpenTrash, modifier = Modifier.weight(1f)) { Text("Open trash") }
                    ClearTrashButton(onConfirm = onClearTrash, enabled = !clearingTrash, modifier = Modifier.weight(1f))
                }
            }
            Spacer(Modifier.height(12.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()))
        }
    }
}

// One explicit red keeps destructive pills consistent across all themes and both entry points.
private val TrashRed = Color(0xFFB3261E)

@Composable
private fun trashButtonColors() = ButtonDefaults.buttonColors(containerColor = TrashRed, contentColor = Color.White)

@Composable
private fun ClearTrashButton(onConfirm: () -> Unit, enabled: Boolean, modifier: Modifier = Modifier) {
    var confirm by rememberSaveable { mutableStateOf(false) }
    Button(onClick = { confirm = true }, enabled = enabled, modifier = modifier,
        shape = RoundedCornerShape(50), colors = trashButtonColors()) { Text("Clear trash") }
    if (confirm) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text("Clear trash?") },
        text = { Text("Permanently delete all notes in the current workspace’s trash? This cannot be undone.") },
        confirmButton = {
            Button(onClick = { confirm = false; onConfirm() }, enabled = enabled,
                shape = RoundedCornerShape(50), colors = trashButtonColors()) { Text("Clear trash") }
        },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel") } },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TrashScreen(
    notes: List<NoteDocument>,
    isLoading: Boolean,
    clearingTrash: Boolean,
    onClearTrash: () -> Unit,
    onBack: () -> Unit,
    onRestore: (NoteDocument) -> Unit,
    onDeletePermanently: (NoteDocument) -> Unit,
    snackbarHostState: SnackbarHostState,
    modifier: Modifier = Modifier,
) {
    var pendingPermanentDelete by remember { mutableStateOf<NoteDocument?>(null) }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            CenterAlignedTopAppBar(
                colors = plainNotesTopAppBarColors(),
                title = { Text("Trash") },
                actions = {
                    ClearTrashButton(onConfirm = onClearTrash,
                        enabled = !isLoading && !clearingTrash && notes.isNotEmpty(),
                        modifier = Modifier.padding(end = 12.dp))
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = "Back",
                        )
                    }
                },
            )
        },
    ) { innerPadding ->
        if (isLoading) {
            CenterLoading(modifier.padding(innerPadding))
            return@Scaffold
        }

        if (notes.isEmpty()) {
            EmptyState(
                title = "Trash is empty",
                body = "Deleted notes wait here until you restore or remove them permanently.",
                modifier = modifier.padding(innerPadding),
            )
            return@Scaffold
        }

        LazyColumn(
            modifier = modifier
                .padding(innerPadding)
                .fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            items(notes, key = { it.id }) { note ->
                Card(shape = RoundedCornerShape(18.dp)) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = note.displayTitle,
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Medium,
                            )
                            Text(
                                text = shortDate(note.modifiedAt),
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilledTonalButton(onClick = { onRestore(note) }, enabled = !clearingTrash,
                                modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 8.dp),
                                shape = RoundedCornerShape(50)) {
                                Text("Restore")
                            }
                            Button(onClick = { pendingPermanentDelete = note }, enabled = !clearingTrash,
                                modifier = Modifier.weight(1.5f), contentPadding = PaddingValues(horizontal = 8.dp),
                                shape = RoundedCornerShape(50), colors = trashButtonColors()) {
                                Text("Delete forever")
                            }
                        }
                    }
                }
            }
        }

        if (pendingPermanentDelete != null) {
            AlertDialog(
                onDismissRequest = { pendingPermanentDelete = null },
                title = { Text("Delete forever?") },
                text = {
                    Text("This will permanently remove \"${pendingPermanentDelete?.displayTitle}\" from Trash.")
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            onDeletePermanently(pendingPermanentDelete!!)
                            pendingPermanentDelete = null
                        },
                    ) {
                        Text("Delete")
                    }
                },
                dismissButton = {
                    TextButton(onClick = { pendingPermanentDelete = null }) {
                        Text("Cancel")
                    }
                },
            )
        }
    }
}

@Composable
private fun RenameDialog(
    initialTitle: String,
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    var title by remember(initialTitle) { mutableStateOf(initialTitle) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Rename note") },
        text = {
            TextField(
                value = title,
                onValueChange = { title = it },
                singleLine = true,
            )
        },
        confirmButton = {
            TextButton(onClick = { onConfirm(title) }) {
                Text("Rename")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel")
            }
        },
    )
}

@Composable
private fun NoteEditorRoute(
    noteUri: String,
    startInEditMode: Boolean,
    fontScale: Float,
    onNoteUriChanged: (String) -> Unit,
    onBack: () -> Unit,
    viewModel: PlainNotesViewModel,
    snackbarHostState: SnackbarHostState,
) {
    var session by remember { mutableStateOf<NoteEditorSession?>(null) }
    var isLoading by remember { mutableStateOf(true) }

    LaunchedEffect(noteUri) {
        // Updating the saved route URI must not replace a live native editor.
        val current = session
        if (current != null && (current.initialNote.documentUri.toString() == noteUri ||
                current.savedNote.documentUri.toString() == noteUri)) return@LaunchedEffect
        isLoading = true
        session = viewModel.openEditor(noteUri)
        isLoading = false
    }

    Scaffold(
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { innerPadding ->
        when {
            isLoading -> CenterLoading(Modifier.padding(innerPadding))
            session == null -> {
                BackHandler(onBack = onBack)
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding)
                        .padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Text(
                        text = "Note unavailable",
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = "This note could not be opened. It may have been deleted or moved.",
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    Spacer(modifier = Modifier.height(20.dp))
                    Button(onClick = onBack) {
                        Text("Back to notes")
                    }
                }
            }

            else -> NoteEditorScreen(
                session = session!!,
                startInEditMode = startInEditMode,
                fontScale = fontScale,
                onBack = onBack,
                onMoveToTrash = { uri -> viewModel.moveToTrash(uri, onBack) },
                onSave = { updated ->
                    viewModel.saveNote(updated)?.also { saved ->
                        onNoteUriChanged(saved.documentUri.toString())
                    }
                },
                modifier = Modifier,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun NoteEditorScreen(
    session: NoteEditorSession,
    startInEditMode: Boolean,
    fontScale: Float,
    onBack: () -> Unit,
    onMoveToTrash: (String) -> Unit,
    onSave: suspend (EditableNote) -> EditableNote?,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val note = session.initialNote
    var title by session.title
    var body by session.body
    val lastSavedTitle = session.savedNote.title
    val lastSavedBody = session.savedNote.body
    val lastSavedAt = session.savedNote.modifiedAt
    val createdAt = session.savedNote.createdAt
    val isSaving = session.isSaving
    var renameDialogOpen by remember(note.documentUri.toString()) { mutableStateOf(false) }
    var pendingUrl by remember(note.documentUri.toString()) { mutableStateOf<String?>(null) }
    var confirmTrashDialogOpen by remember(note.documentUri.toString()) { mutableStateOf(false) }
    var shouldFocusBodyEditor by remember(note.documentUri.toString()) { mutableStateOf(startInEditMode) }
    val initialSelection = remember(note.documentUri.toString()) {
        if (startInEditMode) note.body.length else null
    }
    var noteScrollY by rememberSaveable(note.documentUri.toString()) { mutableStateOf(0) }
    var showNoteInfo by remember { mutableStateOf(false) }
    val editorFocus = remember(note.documentUri.toString()) { NoteEditorFocusController() }
    var isBodyEditing by remember(note.documentUri.toString()) { mutableStateOf(false) }
    val imeVisible = WindowInsets.isImeVisible
    var imeWasVisible by remember(note.documentUri.toString()) { mutableStateOf(false) }

    suspend fun saveIfNeeded(): Boolean = session.save(onSave)

    fun readNote() {
        shouldFocusBodyEditor = false
        editorFocus.stopEditing()
        keyboardController?.hide()
        focusManager.clearFocus(force = true)
        isBodyEditing = false
        // Leaving editing does not depend on provider latency or save success.
        // A failed save keeps the draft and visible Retry status in this note.
        scope.launch { saveIfNeeded() }
    }

    // Android 13+ may consume Back in the IME before BackHandler or
    // onKeyPreIme sees it. Observe the visible -> hidden transition too.
    LaunchedEffect(imeVisible) {
        if (imeWasVisible && !imeVisible && isBodyEditing) readNote()
        imeWasVisible = imeVisible
    }

    LaunchedEffect(title, body) {
        if (title == lastSavedTitle && body == lastSavedBody) {
            return@LaunchedEffect
        }
        delay(1500)
        saveIfNeeded()
    }

    BackHandler {
        if (isBodyEditing) {
            readNote()
        } else scope.launch {
            if (saveIfNeeded()) {
                keyboardController?.hide()
                focusManager.clearFocus()
                onBack()
            }
        }
    }

    androidx.compose.runtime.DisposableEffect(lifecycleOwner, note.documentUri.toString()) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) {
                lifecycleOwner.lifecycleScope.launch { saveIfNeeded() }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    Scaffold(
        // Editor edge-to-edge contract: BOTH this Scaffold and NoteEditorRoute
        // must reserve zero system-bar insets. The default bottom inset ends the
        // native editor above the gesture bar, leaving a blank ribbon even when
        // the Android bar itself is transparent. TopAppBar handles the status
        // bar; the content below consumes toolbar padding and handles only IME.
        // Never add navigationBarsPadding/safeDrawingPadding to this viewport.
        // Final-line clearance is scrollable tail space INSIDE NoteBodyEditor,
        // not Scaffold/system-bar padding or an opaque overlay.
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            CenterAlignedTopAppBar(
                colors = plainNotesTopAppBarColors(),
                expandedHeight = 48.dp,
                title = {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(title.ifBlank { "Untitled" }, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.clickable { renameDialogOpen = true })
                        if (isSaving || session.isDirty) Text(
                            text = when {
                                isSaving -> "Saving…"
                                session.saveFailed && session.isDirty -> "Not saved — Retry"
                                session.isDirty -> "Unsaved changes"
                                else -> "Saved"
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = if (session.saveFailed && session.isDirty) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.clickable(enabled = session.isDirty && !isSaving) {
                                scope.launch { saveIfNeeded() }
                            },
                        )
                    }
                },
                navigationIcon = {
                    IconButton(
                        onClick = {
                            scope.launch {
                                if (saveIfNeeded()) onBack()
                            }
                        },
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = "Back",
                        )
                    }
                },
                actions = {
                    IconButton(onClick = { showNoteInfo = true }) {
                        Icon(Icons.Rounded.Info, "Note information")
                    }
                    IconButton(
                        onClick = {
                            confirmTrashDialogOpen = true
                        },
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Delete,
                            contentDescription = "Move to trash",
                        )
                    }
                },
            )
        },
    ) { innerPadding ->
        Column(
            modifier = modifier
                .fillMaxSize()
                .padding(innerPadding)
                .consumeWindowInsets(innerPadding)
                .imePadding()
                .background(MaterialTheme.colorScheme.background),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Every category uses one native editor. Double X headings/tasks
            // are persisted body text, never a separate read-only header or
            // independently scrolling region that shrinks the writing area.
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .background(MaterialTheme.colorScheme.background)
                    .padding(horizontal = 18.dp)
                    // Never derive viewport size from the native scroll offset.
                    // A conditional gap made scroll -> resize -> caret scroll
                    // oscillate when the body only overflows with the IME open.
                    .padding(top = 12.dp),
            ) {
                NoteBodyEditor(
                    value = body,
                    onValueChange = { body = it },
                    onUrlTapped = { pendingUrl = it },
                    shouldRequestFocus = shouldFocusBodyEditor,
                    onFocusHandled = { shouldFocusBodyEditor = false },
                    requestedSelection = initialSelection,
                    initialScrollY = noteScrollY,
                    onScrollChanged = { noteScrollY = it },
                    fontScale = fontScale,
                    focusController = editorFocus,
                    onEditingChanged = { isBodyEditing = it },
                    onBackToReading = { readNote() },
                    modifier = Modifier.fillMaxSize(),
                )

            }
        }
    }

    if (showNoteInfo) AlertDialog(
        onDismissRequest = { showNoteInfo = false },
        title = { Text("Note information") },
        text = { Text("Created ${shortDateTime(createdAt)}\nLast saved ${shortDateTime(lastSavedAt)}") },
        confirmButton = { TextButton(onClick = { showNoteInfo = false }) { Text("Close") } },
    )

    if (renameDialogOpen) {
        RenameDialog(
            initialTitle = title,
            onDismiss = { renameDialogOpen = false },
            onConfirm = { newTitle ->
                title = newTitle.trim()
                renameDialogOpen = false
            },
        )
    }

    if (pendingUrl != null) {
        AlertDialog(
            onDismissRequest = { pendingUrl = null },
            title = { Text("Open link?") },
            text = { Text(pendingUrl!!) },
            confirmButton = {
                TextButton(
                    onClick = {
                        val url = pendingUrl!!
                        pendingUrl = null
                        try {
                            val intent = android.content.Intent(
                                android.content.Intent.ACTION_VIEW,
                                android.net.Uri.parse(url),
                            )
                            context.startActivity(
                                intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK),
                            )
                        } catch (_: Exception) {
                        }
                    },
                ) {
                    Text("Open")
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingUrl = null }) {
                    Text("Cancel")
                }
            },
        )
    }

    if (confirmTrashDialogOpen) {
        AlertDialog(
            onDismissRequest = { confirmTrashDialogOpen = false },
            title = { Text("Move note to trash?") },
            text = { Text("You can restore it later from Trash.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmTrashDialogOpen = false
                        scope.launch {
                            if (saveIfNeeded()) onMoveToTrash(session.savedNote.documentUri.toString())
                        }
                    },
                ) {
                    Text("Trash")
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmTrashDialogOpen = false }) {
                    Text("Cancel")
                }
            },
        )
    }
}

@Composable
private fun CenterLoading(modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        CircularProgressIndicator(modifier = Modifier.size(42.dp))
    }
}

@Composable
private fun EmptyState(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(modifier = Modifier.height(10.dp))
        Text(
            text = body,
            style = MaterialTheme.typography.bodyLarge,
        )
    }
}

private fun shortDate(value: OffsetDateTime): String {
    return value.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
}

private fun shortDateTime(value: OffsetDateTime): String {
    return value.format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT))
}




@Composable
private fun PatchNotesPopup(onVisibleChanged: (Boolean) -> Unit = {}) {
    val context = LocalContext.current
    val preferences = remember { context.getSharedPreferences("release-notes", android.content.Context.MODE_PRIVATE) }
    val version = com.plainnotes.android.BuildConfig.VERSION_CODE
    val notes = remember { com.plainnotes.android.update.parsePatchNotes(com.plainnotes.android.BuildConfig.RELEASE_NOTES) }
    var visible by remember { mutableStateOf(preferences.getInt("seen-version", 0) < version && notes.isNotEmpty()) }
    LaunchedEffect(visible) { onVisibleChanged(visible) }
    fun dismiss() {
        preferences.edit().putInt("seen-version", version).apply()
        visible = false
    }
    if (visible) AlertDialog(
        onDismissRequest = { dismiss() },
        title = { Text("What's new in ${com.plainnotes.android.BuildConfig.VERSION_NAME}") },
        text = { Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            notes.forEach { item -> Text("• $item") }
        } },
        confirmButton = { TextButton(onClick = { dismiss() }) { Text("Got it") } },
    )
}

