package com.plainnotes.android.ui

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalContext
import com.plainnotes.android.BuildConfig
import com.plainnotes.android.update.AppUpdates
import com.plainnotes.android.update.parsePatchNotes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.io.File

@Composable
fun UpdateSettings() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var message by rememberSaveable { mutableStateOf<String?>(null) }
    var release by remember { mutableStateOf<AppUpdates.Release?>(null) }
    var apkPath by rememberSaveable { mutableStateOf<String?>(null) }
    fun perform(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        scope.launch {
            try { action() }
            catch (error: CancellationException) { throw error }
            catch (error: Exception) { message = error.message ?: "Update failed. Please try again." }
            finally { busy = false }
        }
    }
    fun install(file: File) {
        message = if (AppUpdates.install(context, file)) "Confirm the update in Android's installer."
            else "Allow updates from Jnotes, then return here and tap Install update."
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let { perform {
            val file = AppUpdates.importApk(context, it)
            apkPath = file.path
            install(file)
        } }
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    Surface(modifier = Modifier.weight(1f), shape = androidx.compose.foundation.shape.RoundedCornerShape(50), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
        Text("Current version: ${BuildConfig.VERSION_NAME}", Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            style = MaterialTheme.typography.bodyMedium)
    }
    FilledTonalButton(enabled = !busy, onClick = { perform {
        release = null
        val latest = AppUpdates.latest()
        if (latest != null && latest.versionCode > BuildConfig.VERSION_CODE) {
            release = latest
            message = "Available: ${latest.label}"
        } else message = "You're up to date."
    } }) {
        Box(contentAlignment = Alignment.Center) {
            Text("Check for updates", modifier = if (busy) Modifier.clearAndSetSemantics {} else Modifier,
                color = if (busy) Color.Transparent else Color.Unspecified)
            if (busy) Box(Modifier.matchParentSize(), contentAlignment = Alignment.Center) { Text("Working…") }
        }
    }
    }
    release?.let { available ->
        Button(enabled = !busy, onClick = { perform {
            val file = AppUpdates.download(context, available)
            apkPath = file.path
            install(file)
        } }) { Text("Download and install update") }
    }
    apkPath?.let { path ->
        if (File(path).exists()) FilledTonalButton(enabled = !busy, onClick = { perform { install(File(path)) } }) { Text("Install update") }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    OutlinedButton(enabled = !busy, onClick = { perform {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(AppUpdates.releasesUrl)))
    } }) { Text("GitHub releases") }
    OutlinedButton(enabled = !busy, onClick = { picker.launch(arrayOf("application/vnd.android.package-archive", "application/octet-stream")) }) { Text("Install APK") }
    }
    message?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
}

private object StartupUpdateState {
    var checked = false
    var dismissedVersion = 0L
    var available: AppUpdates.Release? = null
}

@Composable
fun StartupUpdateCheck(enabled: Boolean) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var available by remember { mutableStateOf(StartupUpdateState.available?.takeIf { it.versionCode > BuildConfig.VERSION_CODE && it.versionCode != StartupUpdateState.dismissedVersion }) }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<String?>(null) }
    var apkPath by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(enabled) {
        if (!enabled || StartupUpdateState.checked) return@LaunchedEffect
        StartupUpdateState.checked = true
        try {
            val latest = AppUpdates.latest()
            if (latest != null && latest.versionCode > BuildConfig.VERSION_CODE) {
                StartupUpdateState.available = latest
                if (StartupUpdateState.dismissedVersion != latest.versionCode) {
                    available = latest
                }
            }
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            // Startup check stays silent when offline or rate-limited.
        }
    }

    val release = available ?: return
    if (!enabled) return
    val notes = remember(release.notes) { parsePatchNotes(release.notes) }
    fun dismiss() {
        if (busy) return
        StartupUpdateState.dismissedVersion = release.versionCode
        available = null
    }
    AlertDialog(
        onDismissRequest = ::dismiss,
        title = { Text("Update available: ${release.label}") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("A newer version of JNotes is available (current: ${BuildConfig.VERSION_NAME}).", style = MaterialTheme.typography.bodyMedium)
                notes.forEach { line ->
                    Text("• $line", style = MaterialTheme.typography.bodyMedium)
                }
                status?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary) }
            }
        },
        confirmButton = {
            val downloaded = apkPath?.let { File(it) }?.takeIf { it.exists() }
            TextButton(enabled = !busy, onClick = {
                busy = true
                status = null
                scope.launch {
                    try {
                        val file = downloaded ?: AppUpdates.download(context, release).also { apkPath = it.path }
                        if (AppUpdates.install(context, file)) {
                            StartupUpdateState.dismissedVersion = release.versionCode
                            available = null
                        } else {
                            status = "Allow updates from Jnotes, then tap Install update."
                        }
                    } catch (error: CancellationException) {
                        throw error
                    } catch (error: Exception) {
                        status = error.message ?: "Update failed. Please try again."
                    } finally {
                        busy = false
                    }
                }
            }) {
                Text(when {
                    busy -> "Working…"
                    downloaded != null -> "Install update"
                    else -> "Download & install"
                })
            }
        },
        dismissButton = {
            TextButton(enabled = !busy, onClick = ::dismiss) { Text("Later") }
        },
    )
}
