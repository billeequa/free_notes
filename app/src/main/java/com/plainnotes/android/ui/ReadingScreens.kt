package com.plainnotes.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalContext
import com.plainnotes.android.data.*
import com.plainnotes.android.model.EditableNote
import kotlinx.coroutines.launch
import java.time.LocalDate

@Composable
fun rememberReadingOptions(): Pair<ReadingOptions, (ReadingOptions)->Unit> {
    val context=LocalContext.current
    val prefs=remember { context.getSharedPreferences("reading_display", android.content.Context.MODE_PRIVATE) }
    var options by remember { mutableStateOf(ReadingOptions(prefs.getBoolean("books",true), prefs.getBoolean("movies",false),
        prefs.getBoolean("reader",true), prefs.getBoolean("inlineBooks",false), prefs.getBoolean("inlineMovies",false), prefs.getBoolean("recentCompleted",true))) }
    return options to { next ->
        options=next
        prefs.edit().putBoolean("books",next.books).putBoolean("movies",next.movies).putBoolean("reader",next.reader)
            .putBoolean("inlineBooks",next.inlineBooks).putBoolean("inlineMovies",next.inlineMovies).putBoolean("recentCompleted",next.recentCompleted).apply()
    }
}

@Composable
fun ReadingSettings(options: ReadingOptions, update: (ReadingOptions)->Unit) {
    listOf(
        Triple("Show 10 most recent completed items",options.recentCompleted,options.copy(recentCompleted=!options.recentCompleted)),
        Triple("To-do reading summary",options.books,options.copy(books=!options.books)),
        Triple("To-do movie summary",options.movies,options.copy(movies=!options.movies)),
        Triple("E-reader reading summary",options.reader,options.copy(reader=!options.reader)),
        Triple("Show books in Tasks",options.inlineBooks,options.copy(inlineBooks=!options.inlineBooks)),
        Triple("Show movies in Tasks",options.inlineMovies,options.copy(inlineMovies=!options.inlineMovies)),
    ).forEach { (label,checked,next) ->
        Row(Modifier.fillMaxWidth(), verticalAlignment=Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f)); Switch(checked,{update(next)})
        }
    }
}

@Composable
fun readingEntries(state: PlainNotesUiState, model: PlainNotesViewModel): List<ReadingEntry> {
    val documents=state.notes.filter { it.title.startsWith(BOOK_PREFIX) }
    return key(model) {
        val entries by produceState(emptyList<ReadingEntry>(), documents, state.readingRefresh) {
            value=documents.mapNotNull { d ->
                try { model.loadReadingNote(d.id)?.let { ReadingEntry(it,ReadingRecord.decode(it.body)) } }
                catch(e:kotlinx.coroutines.CancellationException) { throw e }
                catch(e:Exception) { null }
            }
        }
        entries
    }
}

@Composable
fun ReadingSummary(entries: List<ReadingEntry>, onOpen: ()->Unit) {
    val books=readingOrder(entries)
    Card(Modifier.fillMaxWidth().padding(horizontal=12.dp, vertical=4.dp).clickable(onClick=onOpen)) {
        Column(Modifier.padding(12.dp), verticalArrangement=Arrangement.spacedBy(4.dp)) {
            Row { Text("Currently reading", Modifier.weight(1f), style=MaterialTheme.typography.titleSmall); Text("${books.size} ›") }
            books.take(3).forEach { entry ->
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Text((if(entry.book?.pinned==true) "📌 " else "")+entry.title, Modifier.weight(1f), maxLines=1, overflow=TextOverflow.Ellipsis)
                    Spacer(Modifier.width(8.dp)); Text(entry.book!!.progressLabel(), style=MaterialTheme.typography.bodySmall)
                }
            }
            if(books.isEmpty()) Text("No books currently reading",style=MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
fun BookList(entries: List<ReadingEntry>, model: PlainNotesViewModel, modifier: Modifier=Modifier, viewControls: (@Composable ()->Unit)?=null) {
    var editing by remember { mutableStateOf<ReadingEntry?>(null) }
    var creating by remember { mutableStateOf(false) }
    var finishedOpen by rememberSaveable { mutableStateOf(false) }
    val finished=entries.filter { it.book?.status=="finished" }.sortedByDescending { it.book?.finishedAt }
    Box(modifier.fillMaxWidth()) {
        LazyColumn(Modifier.fillMaxSize(), contentPadding=PaddingValues(start=12.dp,end=12.dp,top=12.dp,bottom=88.dp), verticalArrangement=Arrangement.spacedBy(8.dp)) {
            item { Card(Modifier.fillMaxWidth().clickable { finishedOpen=!finishedOpen }) {
                Text("✓ Finished (${finished.size}) " + if(finishedOpen) "▴" else "▾",Modifier.padding(12.dp))
            } }
            if(finishedOpen) items(finished, key={it.note.id()}) { ReadingCard(it){editing=it} }
            viewControls?.let { controls -> item(key="reading-view-controls") { controls() } }
            for(status in listOf("reading","paused","queued")) {
                val group=if(status=="reading") readingOrder(entries) else entries.filter { it.book?.status==status }
                if(group.isNotEmpty()) {
                    item { Text(if(status=="reading") "Currently reading" else status.replaceFirstChar { it.uppercase() },style=MaterialTheme.typography.titleSmall) }
                    items(group,key={it.note.id()}) { ReadingCard(it){editing=it} }
                }
            }
            if(entries.isEmpty()) item { Text("Tap + to add a book.",Modifier.padding(12.dp)) }
            items(entries.filter { it.book==null },key={it.note.id()}) { ReadingCard(it){editing=it} }
        }
        FloatingActionButton(onClick={creating=true}, containerColor=MaterialTheme.colorScheme.primary,
            contentColor=MaterialTheme.colorScheme.onPrimary,
            modifier=Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(16.dp).offset(y=4.dp)) {
            Icon(Icons.Rounded.Add,"Add book")
        }
    }
    if(creating || editing!=null) BookEditDialog(editing, model) { creating=false;editing=null }
}

private fun EditableNote.id()=documentUri.toString()

@Composable
private fun ReadingCard(entry: ReadingEntry, open:()->Unit) {
    val b=entry.book
    Card(Modifier.fillMaxWidth().clickable(onClick=open)) {
        Column(Modifier.padding(12.dp),verticalArrangement=Arrangement.spacedBy(2.dp)) {
            Text((if(b?.pinned==true) "📌 " else "")+entry.title,style=MaterialTheme.typography.titleMedium)
            if(b==null) Text("Invalid book data; original preserved")
            else {
                Text(listOf(b.author,b.medium,b.volume.takeIf{it.isNotBlank()}?.let{"Vol. $it"}.orEmpty()).filter{it.isNotBlank()}.joinToString(" · "))
                Text(b.progressLabel() + if(b.progressAt.isNotBlank()) " · Updated "+b.progressAt.take(10) else "",style=MaterialTheme.typography.bodySmall)
                if(b.medium=="borrowed") {
                    val overdue=!b.returned && b.due.isNotBlank() && b.due < LocalDate.now().toString()
                    Text(if(b.returned) "Returned" else "Borrowed from "+b.lender+(if(b.due.isNotBlank()) " · Due "+b.due else ""),
                        color=if(overdue) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
                }
            }
        }
    }
}

@Composable
private fun BookEditDialog(entry: ReadingEntry?, model: PlainNotesViewModel, close:()->Unit) {
    val original=entry?.book ?: ReadingRecord()
    var title by remember { mutableStateOf(entry?.title.orEmpty()) }
    var b by remember { mutableStateOf(original) }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var discard by remember { mutableStateOf(false) }
    var trash by remember { mutableStateOf(false) }
    val scope=rememberCoroutineScope()
    val uri=entry?.note?.documentUri?.toString()
    DisposableEffect(uri) {
        if(uri!=null) com.plainnotes.android.sync.SyncRuntime.editing.add(uri)
        onDispose { if(uri!=null)com.plainnotes.android.sync.SyncRuntime.editing.remove(uri) }
    }
    fun dismiss(){if(!saving){if(title!=entry?.title.orEmpty()||b!=original)discard=true else close()}}
    val valid=title.isNotBlank() && (b.due.isBlank() || runCatching{LocalDate.parse(b.due)}.isSuccess)
    AlertDialog(onDismissRequest={dismiss()},title={Text(if(entry==null) "Add book" else "Edit book")},text={
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(8.dp)){
            if(entry!=null && entry.book==null) Text("Invalid or unsupported book record. Original data has been preserved.")
            else {
                BookField("Title",title,{title=it},saving)
                BookField("Author",b.author,{b=b.copy(author=it)},saving)
                BookChoice("Status",b.status,readingStatuses,saving){b=b.copy(status=it)}
                BookChoice("Medium",b.medium,readingMedia,saving){b=b.copy(medium=it)}
                BookField("Volume",b.volume,{b=b.copy(volume=it)},saving)
                Row(verticalAlignment=Alignment.CenterVertically){Checkbox(b.pinned,{b=b.copy(pinned=it)},enabled=!saving);Text("Pin to reading summary")}
                BookField("Current page",b.page,{b=b.copy(page=it.filter(Char::isDigit))},saving)
                BookField("Total pages",b.total,{b=b.copy(total=it.filter(Char::isDigit))},saving)
                if(b.medium!="physical"&&b.medium!="borrowed"){
                    BookField("Percentage",b.percent,{v->b=b.copy(percent=v.filter(Char::isDigit).take(3).let{if(it.isBlank()) "" else (it.toIntOrNull()?:0).coerceIn(0,100).toString()})},saving)
                    BookField("Chapter / location",b.location,{b=b.copy(location=it)},saving)
                }
                if(b.medium=="borrowed"){
                    BookField("Borrowed from",b.lender,{b=b.copy(lender=it)},saving)
                    BookField("Return due date (YYYY-MM-DD)",b.due,{b=b.copy(due=it)},saving)
                    Row(verticalAlignment=Alignment.CenterVertically){Checkbox(b.returned,{b=b.copy(returned=it)},enabled=!saving);Text("Returned")}
                }
                if(b.progressAt.isNotBlank())Text("Last progress update: "+b.progressAt.take(10))
                if(b.finishedAt.isNotBlank())Text("Finished: "+b.finishedAt.take(10))
                OutlinedTextField(b.notes,{b=b.copy(notes=it)},label={Text("Notes")},enabled=!saving,modifier=Modifier.fillMaxWidth(),minLines=3)
            }
            if(failed)Text("Unable to save; your changes are still here.",color=MaterialTheme.colorScheme.error)
            if(entry!=null)TextButton(onClick={trash=true},enabled=!saving){Text("Move to Trash")}
        }
    },confirmButton={TextButton(enabled=valid&&!saving&&(entry==null||entry.book!=null),onClick={
        saving=true;scope.launch{
            try {
                val body=b.updatedFrom(original).encode()
                val name=BOOK_PREFIX+title.trim().replace(Regex("[\\r\\n]")," ")
                val result=if(entry==null)model.createNote(name,body) else model.saveNote(entry.note.copy(title=name,body=body))
                if(result!=null) { if(uri!=null)com.plainnotes.android.sync.SyncRuntime.editing.remove(result.documentUri.toString());close() } else failed=true
            }finally{saving=false}
        }
    }){Text(if(saving)"Saving…" else "Save")}},dismissButton={TextButton(onClick={dismiss()},enabled=!saving){Text("Cancel")}})
    if(discard)AlertDialog(onDismissRequest={discard=false},title={Text("Discard changes?")},confirmButton={TextButton({close()}){Text("Discard")}},dismissButton={TextButton({discard=false}){Text("Keep editing")}})
    if(trash)AlertDialog(onDismissRequest={trash=false},title={Text("Move book to Trash?")},confirmButton={TextButton({uri?.let{model.moveToTrash(it){close()}}}){Text("Move to Trash")}},dismissButton={TextButton({trash=false}){Text("Cancel")}})
}

@Composable
private fun BookField(label:String,value:String,change:(String)->Unit,saving:Boolean) {
    OutlinedTextField(value,change,label={Text(label)},singleLine=true,enabled=!saving,modifier=Modifier.fillMaxWidth())
}

@Composable
private fun BookChoice(label:String,value:String,options:List<String>,saving:Boolean,change:(String)->Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick={expanded=true},enabled=!saving,modifier=Modifier.fillMaxWidth()){Text("$label: "+if(value=="reading") "Currently reading" else value.replaceFirstChar{it.uppercase()})}
        DropdownMenu(expanded,{expanded=false}){options.forEach { option -> DropdownMenuItem(text={Text(if(option=="reading") "Currently reading" else option.replaceFirstChar{it.uppercase()})},onClick={change(option);expanded=false}) }}
    }
}

@Composable
fun ReadingTodoScreen(state:PlainNotesUiState,viewModel:PlainNotesViewModel,snackbar:SnackbarHostState,
    workspaceSettings:WorkspaceSettings,onSwitchWorkspace:()->Unit,jumpToOpenRequest:Int,onNotes:()->Unit,
    options:ReadingOptions,entries:List<ReadingEntry>) {
    var view by rememberSaveable { mutableStateOf("Tasks") }
    val holder=rememberSaveableStateHolder()
    val controls: @Composable () -> Unit = {
        Row(Modifier.fillMaxWidth().padding(vertical=4.dp),horizontalArrangement=Arrangement.spacedBy(8.dp)){
            listOf("Tasks","Books","Movies").forEach { name ->
                FilterChip(selected=view==name,onClick={view=name},label={Text(name)},shape=CircleShape)
            }
        }
        if(view=="Tasks"){
            if(options.books)ReadingSummary(entries){view="Books"}
            if(options.movies)TextButton(onClick={view="Movies"},modifier=Modifier.fillMaxWidth()){Text("🎬 Movies · ${state.todos.count{it.title.startsWith(MOVIE_PREFIX)&&it.completedAt==null}} unwatched ›")}
        }
    }
    Box(Modifier.fillMaxSize()) {
        holder.SaveableStateProvider(view) {
            if(view=="Books") BookList(entries,viewModel,Modifier.fillMaxSize(),controls)
            else TodoScreen(state,viewModel,snackbar,onNotes,workspaceSettings,onSwitchWorkspace,jumpToOpenRequest,
                movieMode=view=="Movies",includeMovies=options.inlineMovies,
                inlineBooks=if(view=="Tasks" && options.inlineBooks) entries.filter { it.book?.status != "finished" } else emptyList(),
                showRecentCompleted=options.recentCompleted,viewControls=controls)
        }
    }
}

@Composable
fun ReadingListDialog(entries:List<ReadingEntry>,model:PlainNotesViewModel,close:()->Unit){
    AlertDialog(onDismissRequest=close,title={Text("Reading list")},text={BookList(entries,model,Modifier.heightIn(max=480.dp).height(480.dp))},confirmButton={TextButton(close){Text("Close")}})
}


@Composable
fun InlineReadingCards(entries: List<ReadingEntry>, model: PlainNotesViewModel) {
    var editing by remember { mutableStateOf<ReadingEntry?>(null) }
    Column(Modifier.fillMaxWidth().padding(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Books", style = MaterialTheme.typography.titleSmall)
        val reading = readingOrder(entries)
        (reading + entries.filter { it.book?.status != "reading" }).forEach { entry ->
            key(entry.note.documentUri.toString()) { ReadingCard(entry) { editing = entry } }
        }
    }
    editing?.let { BookEditDialog(it, model) { editing = null } }
}
