package com.plainnotes.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.plainnotes.android.data.NotesRepository
import com.plainnotes.android.data.Workspace
import com.plainnotes.android.model.NoteCategory
import com.plainnotes.android.sync.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

@Composable
fun WebsiteSettings(workspace: Workspace = Workspace.PERSONAL) {
    val context = LocalContext.current
    val prefs = remember { SyncRuntime.prefs(context) }
    val uriHandler = LocalUriHandler.current
    var website by remember { mutableStateOf(SyncConnection.website(context)) }
    var error by remember { mutableStateOf<String?>(null) }
    DisposableEffect(prefs) {
        val listener = android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> website = SyncConnection.website(context) }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        onDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val address = website.trimEnd('/') + if (workspace == Workspace.WORK) "/work" else ""
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp), itemVerticalAlignment = Alignment.CenterVertically) {
    FilledTonalButton(onClick = {
        error = null
        try { uriHandler.openUri(address) }
        catch(_: IllegalArgumentException) { error = "No browser is available. Open the address above on another device." }
    }) { Text("Open website") }
    androidx.compose.foundation.text.selection.SelectionContainer {
        Text(address.removePrefix("https://"), style = MaterialTheme.typography.bodySmall)
    }
    }
    error?.let { Text(it,style=MaterialTheme.typography.bodySmall) }
}

/** Dormant unless opened. KDF/network/preview never run during normal app startup. */
@Composable
fun WebSyncSettings(workspace: Workspace = Workspace.PERSONAL) {
    val context=LocalContext.current.applicationContext
    val scope=rememberCoroutineScope()
    val statusKey=if(workspace==Workspace.WORK)"work_status" else "status"
    val lastSyncKey=if(workspace==Workspace.WORK)"work_last_sync" else "last_sync"
    val uriHandler=LocalUriHandler.current
    val prefs=remember {SyncRuntime.prefs(context)}
    var expanded by remember {mutableStateOf(false)}
    var confirmDisable by remember {mutableStateOf(false)}
    var lastSync by remember {mutableLongStateOf(prefs.getLong(lastSyncKey,0))}
    var enabled by remember {mutableStateOf(SyncRuntime.enabled(context))}
    var status by remember {mutableStateOf(prefs.getString(statusKey,"Saved on phone — sync disabled")!!)}
    var useCustom by remember {mutableStateOf(SyncConnection.customWebsite(context)!=null)}
    var customWeb by remember {mutableStateOf(SyncConnection.customWebsite(context).orEmpty())}
    var email by remember {mutableStateOf(prefs.getString("email","")!!)}
    var password by remember {mutableStateOf("")}
    var setup by remember {mutableStateOf<SyncRuntime.Setup?>(null)}
    var preview by remember {mutableStateOf("")}
    var counts by remember {mutableStateOf(0)}
    var confirmation by remember {mutableStateOf("")}
    var approved by remember {mutableStateOf(false)}
    var busy by remember {mutableStateOf(false)}
    var error by remember {mutableStateOf<String?>(null)}
    var conflicts by remember {mutableStateOf<List<JSONObject>>(emptyList())}
    var repairText by remember {mutableStateOf("")}
    var comparison by remember {mutableStateOf<JSONObject?>(null)}
    DisposableEffect(prefs, workspace) {
        val listener = android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, _ ->
            status = prefs.getString(statusKey, "Saved on phone")!!
            enabled = SyncRuntime.enabled(context)
            lastSync = prefs.getLong(lastSyncKey, 0)
            email = prefs.getString("email", "")!!
        }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        onDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    DisposableEffect(Unit) { onDispose {setup?.key?.fill(0);setup?.recoveryCode=null} }
    LaunchedEffect(expanded,enabled,workspace) {
        if(expanded)while(true) {
            status=prefs.getString(statusKey,"Saved on phone")!!
            if(enabled){
                counts=withContext(Dispatchers.IO){SyncRuntime.store(context,workspace).count()}
                conflicts=withContext(Dispatchers.IO){SyncRuntime.store(context,workspace).conflicts()}
                val reviewed=comparison
                if(reviewed!=null && !busy) {
                    val latest=conflicts.find {it.getString("id")==reviewed.getString("id")}
                    if(latest==null) {comparison=null;error="This conflict is no longer pending."}
                    else if(!sameConflictVersion(reviewed,latest)) {
                        comparison=latest
                        error="Versions changed. Review the updated comparison before choosing."
                    }
                }
            }
            delay(1500)
        }
    }
    fun run(block:suspend()->Unit) {
        if (busy) return
        busy = true; error = null
        scope.launch { try { block() } catch(e:kotlinx.coroutines.CancellationException) { throw e }
            catch(e:Exception) { error=e.message ?: "Sync paused. Phone files are safe." }
            finally { busy=false } }
    }
    Column(verticalArrangement=Arrangement.spacedBy(8.dp)) {
        Text(if (enabled) status else "Sync is off · saved on phone", style=MaterialTheme.typography.bodyMedium)
        FlowRow(horizontalArrangement=Arrangement.spacedBy(8.dp), verticalArrangement=Arrangement.spacedBy(4.dp)) {
            if (enabled) Button(onClick={run{withContext(Dispatchers.IO){SyncRuntime.retry(context)}}}, enabled=!busy) {
                Text(if(status.startsWith("Syncing")) "Syncing…" else if(status.startsWith("Sync requested")) "Sync queued" else "Sync now")
            }
            FilledTonalButton(onClick={expanded=!expanded}, enabled=!busy) {
                Text(if (expanded) "Less" else if (enabled) "More" else "Set up sync")
            }
        }
        if(expanded) {
            if(enabled) {
                Text(email)
                Text("Pending: $counts · Last sync: "+lastSync.let {if(it==0L)"Never" else java.text.DateFormat.getDateTimeInstance().format(java.util.Date(it))})
                FlowRow(horizontalArrangement=Arrangement.spacedBy(8.dp), verticalArrangement=Arrangement.spacedBy(4.dp)) {
                    FilledTonalButton(enabled=!busy,onClick={run{val path=withContext(Dispatchers.IO){NotesRepository(context,workspace).backupForSync()};status="Verified local backup: $path"}}) { Text("Export backup") }
                    OutlinedButton(enabled=!busy,onClick={SyncRuntime.disable(context);enabled=false;setup=null}) { Text("Reconnect") }
                    OutlinedButton(enabled=!busy,onClick={confirmDisable=true}) { Text("Turn off sync") }
                }
                if (workspace == Workspace.PERSONAL) HostedNotesSettings()
                Text("Sync is encrypted. Phone files remain available without an account or server.", style=MaterialTheme.typography.bodySmall)
                if(status.contains("repair",ignoreCase=true)||status.contains("Cloud state changed",ignoreCase=true)) {
                    Text("Repair keeps phone files, backs up both local content and sync evidence, and retains differing cloud versions as conflicts. Type REPAIR to explicitly approve a new cloud baseline.",style=MaterialTheme.typography.bodySmall)
                    OutlinedTextField(repairText,{repairText=it},label={Text("Repair confirmation")},modifier=Modifier.fillMaxWidth())
                    Button(enabled=!busy&&repairText=="REPAIR",onClick={run{withContext(Dispatchers.IO){SyncRuntime.repair(context,workspace)};repairText=""}}){Text("Back up and repair cloud link")}
                }
                conflicts.forEach { conflict ->
                    OutlinedButton(enabled=!busy,onClick={error=null;comparison=conflict}){Text("Resolve: "+conflict.getJSONObject("local").optString("title","Untitled"))}
                }
            } else if(setup==null) {
                Text("Use the same email and password as the website.",style=MaterialTheme.typography.bodySmall)
                OutlinedTextField(email,{email=it},enabled=!busy,label={Text("Email")},modifier=Modifier.fillMaxWidth(),singleLine=true)
                OutlinedTextField(password,{password=it},enabled=!busy,label={Text("Password")},visualTransformation=PasswordVisualTransformation(),modifier=Modifier.fillMaxWidth(),singleLine=true)
                FilledTonalButton(enabled=!busy,onClick={useCustom=!useCustom}) {Text(if(useCustom) "Use JNotes connection" else "Custom connection")}
                if(useCustom) OutlinedTextField(customWeb,{customWeb=it},label={Text("Self-hosted website (HTTPS)")},modifier=Modifier.fillMaxWidth(),singleLine=true,enabled=!busy)
                Button(enabled=!busy&&email.isNotBlank()&&password.isNotEmpty()&&(!useCustom||customWeb.isNotBlank()),onClick={run{
                    val prepared=withContext(Dispatchers.IO){SyncRuntime.signIn(context,email,password,if(useCustom)customWeb else null)}
                    setup=prepared;password=""
                    preview=withContext(Dispatchers.IO){
                        val repo=NotesRepository(context);val docs=repo.listActiveNotes();val trash=repo.listTrashedNotes();val tasks=repo.loadTodos()
                        val bytes=docs.sumOf {n->repo.loadEditableNote(n.documentUri.toString())?.let{it.title.toByteArray().size+it.body.toByteArray().size}?.toLong() ?: 0L}
                        val work = if(com.plainnotes.android.data.AppSettingsRepository(context).workspaceSettings.first().enabled) {
                            val workRepo=NotesRepository(context,Workspace.WORK)
                            "\nWork: ${workRepo.loadTodos().size} tasks · ${workRepo.listActiveNotes().size} notes (separate encrypted feed)"
                        } else ""
                        "${tasks.size} tasks · ${docs.count{it.category==NoteCategory.NOTES}} notes · ${docs.count{it.category==NoteCategory.JOURNAL}} journal entries · ${trash.size} trashed documents\nApproximately ${bytes/1024} KiB of document text, plus tasks and metadata.\nCloud destination: $email\nExisting cloud revisions: ${prepared.vault.getLong("high_water")}$work"
                    }
                }}){Text("Sign in & preview")}
                Text("New account? Set your password on the website first.",style=MaterialTheme.typography.bodySmall)
                for((label,fragment) in listOf("Create account" to "setup","Forgot password" to "recover")) {
                    FilledTonalButton(enabled=!busy&&(!useCustom||customWeb.isNotBlank()),onClick={run{
                        val website=withContext(Dispatchers.IO){SyncRuntime.accountWebsite(context,if(useCustom)customWeb else null)}
                        uriHandler.openUri(website.trimEnd('/')+"/#"+fragment)
                    }}){Text(label)}
                }
            } else {
                val prepared=setup!!
                Text("Initial upload preview",style=MaterialTheme.typography.titleSmall)
                Text(preview)
                Text("All tasks, notes and journals will be encrypted before upload. A verified local backup is created first. Existing cloud records are preserved; simultaneous edits need a reviewed merge.",style=MaterialTheme.typography.bodySmall)
                prepared.recoveryCode?.let {code ->
                    Text("Save this recovery code now. It is displayed only during setup. If reconnecting, this code replaces the old code only after you confirm.")
                    SelectionContainer {Text(code,style=MaterialTheme.typography.bodyMedium)}
                    OutlinedTextField(confirmation,{confirmation=it.uppercase()},label={Text("Type the final 8 characters to confirm saved")},singleLine=true,modifier=Modifier.fillMaxWidth())
                }
                Row {
                    Checkbox(approved,{approved=it})
                    Text("I approve the complete encrypted upload/merge after the local backup.",modifier=Modifier.padding(top=12.dp))
                }
                Button(enabled=!busy&&approved&&(prepared.recoveryCode==null||confirmation==prepared.recoveryCode!!.takeLast(8)),onClick={run{
                    withContext(Dispatchers.IO){SyncRuntime.enable(context,prepared,email)}
                    setup=null;enabled=true;confirmation="";approved=false
                }}){Text("Back up phone and enable sync")}
                FilledTonalButton(onClick={prepared.key.fill(0);prepared.recoveryCode=null;setup=null;approved=false;confirmation=""},enabled=!busy){Text("Cancel setup")}
            }
        }
        if(busy)LinearProgressIndicator(modifier=Modifier.fillMaxWidth())
        if(comparison==null) error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }
    if (confirmDisable) AlertDialog(onDismissRequest={confirmDisable=false}, title={Text("Turn off sync?")},
        text={Text("This turns off sync for Personal and Work. Phone files and cloud copies are kept.")},
        confirmButton={Button(onClick={confirmDisable=false;SyncRuntime.disable(context);enabled=false;setup=null}){Text("Turn off")}},
        dismissButton={FilledTonalButton(onClick={confirmDisable=false}){Text("Cancel")}})
    comparison?.let { conflict ->
        SyncConflictDialog(conflict, busy, error,
            onDismiss={comparison=null;error=null},
            onResolve={choice -> run {
                withContext(Dispatchers.IO){SyncRuntime.resolve(context,conflict,choice,workspace)}
                comparison=null
                conflicts=withContext(Dispatchers.IO){SyncRuntime.store(context,workspace).conflicts()}
            }}
        )
    }
}
