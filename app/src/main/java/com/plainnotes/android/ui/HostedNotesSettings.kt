package com.plainnotes.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.plainnotes.android.sync.HostedNoteSync
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun HostedNotesSettings() {
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    var settings by remember { mutableStateOf<HostedNoteSync.Settings?>(null) }
    var selected by remember { mutableStateOf(setOf<String>()) }
    var results by remember { mutableStateOf(mapOf<String, String>()) }
    var showChoices by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }

    fun update(action: suspend () -> Unit = {}) {
        if (busy) return
        busy = true
        message = ""
        scope.launch {
            try {
                settings = withContext(Dispatchers.IO) {
                    action()
                    HostedNoteSync.settings(context)
                }
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { message = error.message ?: "Hosted editing is unavailable." }
            finally { busy = false }
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        FilledTonalButton(onClick = { update() }, enabled = !busy) { Text("Hosted note editing") }
        settings?.let { state ->
            val enabled = state.entries.filter { it.generation != null }
            val available = state.entries.filter { it.generation == null }
            Text("The hosted editor can decrypt enabled Personal notes. An approved chat can read and edit them while your devices are offline.",
                style = MaterialTheme.typography.bodySmall)
            if (!state.available && enabled.isEmpty()) Text("Hosted editing is unavailable. Enable Personal title sharing on the website when available.")
            if (state.available || state.future) Row {
                Checkbox(checked = state.future, enabled = !busy, onCheckedChange = { checked ->
                    update { HostedNoteSync.setDefault(context, checked) }
                })
                Text("Enable for future Personal notes on their first successful cloud save.")
            }
            enabled.forEach { choice ->
                Row {
                    Text(choice.title.ifBlank { "Note " + choice.id.take(8) })
                    FilledTonalButton(enabled = !busy, onClick = { update { HostedNoteSync.disable(context, choice) } }) { Text("Disable") }
                }
            }
            if (enabled.isNotEmpty() || state.future) FilledTonalButton(enabled = !busy,
                onClick = { update { HostedNoteSync.disable(context) } }) { Text("Disable all hosted editing") }
            if (state.available && available.isNotEmpty()) FilledTonalButton(enabled = !busy,
                onClick = { showChoices = !showChoices }) { Text(if (showChoices) "Hide list" else "Choose existing notes") }
            if (showChoices && state.available) {
                available.sortedBy { it.title.lowercase() }.forEach { choice ->
                    Row {
                        Checkbox(checked = choice.id in selected, enabled = !busy, onCheckedChange = { checked ->
                            selected = if (checked) selected + choice.id else selected - choice.id
                        })
                        Text(choice.title.ifBlank { "Untitled note" } + " · " + choice.id.take(8))
                    }
                }
                Button(enabled = !busy && selected.isNotEmpty(), onClick = {
                    val requested = selected.toList()
                    update {
                        val replies = HostedNoteSync.enroll(context, requested)
                        withContext(Dispatchers.Main) {
                            results = results + replies.associate { it.id to it.message }
                            selected = selected - replies.filter { it.message == "Enabled" || it.message == "Already enabled" }
                                .map { it.id }.toSet()
                        }
                    }
                }) { Text("Enable selected notes") }
            }
            results.forEach { (id, result) ->
                Text((state.entries.find { it.id == id }?.title?.ifBlank { null } ?: id.take(8)) + " · " + result)
            }
        }
        if (busy) Text("Checking hosted notes…")
        if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error)
    }
}
