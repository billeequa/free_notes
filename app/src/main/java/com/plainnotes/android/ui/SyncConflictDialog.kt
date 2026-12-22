package com.plainnotes.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.plainnotes.android.sync.ConflictDiff
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** Render real note/task fields, including metadata-only and deletion conflicts. */
internal fun conflictText(payload: JSONObject, deleted: Boolean): String = buildString {
    appendLine("Title: " + payload.optString("title"))
    appendLine("Status: " + if (deleted) "Deleted / in trash" else "Active")
    appendLine("Type: " + payload.optString("kind"))
    if (payload.optString("kind") == "task") {
        appendLine("Completed: " + if (payload.isNull("completed_at")) "No" else payload.optString("completed_at"))
        appendLine("Flagged: " + if (payload.optBoolean("flagged")) "Yes" else "No")
        appendLine("Flags: " + (payload.optJSONArray("flags")?.let { a ->
            (0 until a.length()).map { a.getString(it) }.sorted().joinToString(", ")
        }.orEmpty().ifEmpty { "None" }))
        appendLine("Repeating: " + if (payload.optBoolean("repeat_on_complete")) "Yes" else "No")
        appendLine("Created: " + payload.optString("created_at"))
        appendLine()
        append(payload.optString("description"))
    } else {
        if (payload.optString("subtype") != "standard") appendLine("Subtype: " + payload.optString("subtype"))
        if (!payload.isNull("journal_date")) appendLine("Journal date: " + payload.optString("journal_date"))
        if (!payload.isNull("double_x_date")) appendLine("Double X date: " + payload.optString("double_x_date"))
        appendLine()
        append(payload.optString("body"))
    }
}

@Composable
internal fun SyncConflictDialog(
    conflict: JSONObject,
    busy: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    onResolve: (String) -> Unit,
) {
    val phone = remember(conflict) { conflict.getJSONObject("local") }
    val web = remember(conflict) { conflict.getJSONObject("remote_content") }
    val diff by key(conflict) {
        produceState<List<ConflictDiff.Line>?>(null) {
            value = withContext(Dispatchers.Default) {
                ConflictDiff.compare(
                    conflictText(phone, conflict.getBoolean("local_deleted")),
                    conflictText(web, conflict.getJSONObject("remote").getBoolean("deleted")),
                )
            }
        }
    }
    var full by remember(conflict.getString("id")) { mutableStateOf(false) }
    val visible = remember(diff, full) {
        diff?.let { if (full) it else ConflictDiff.withContext(it) }.orEmpty()
    }
    val changed = diff?.any { it.kind != ConflictDiff.Kind.SAME } == true
    val state = rememberLazyListState()
    LaunchedEffect(full, diff) { if(diff!=null) state.scrollToItem(0) }
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.45f
    val phoneBg = if (dark) Color(0xFF542B30) else Color(0xFFFFE4E6)
    val phoneFg = if (dark) Color(0xFFFFD5D9) else Color(0xFF832631)
    val webBg = if (dark) Color(0xFF224A38) else Color(0xFFDCF5E4)
    val webFg = if (dark) Color(0xFFBDF5D1) else Color(0xFF185938)

    Dialog(
        onDismissRequest = { if (!busy) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnBackPress = !busy, dismissOnClickOutside = !busy),
    ) {
        Surface(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 12.dp)
                .fillMaxWidth().fillMaxHeight(0.97f),
            shape = MaterialTheme.shapes.extraLarge,
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 3.dp,
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Resolve sync conflict", style = MaterialTheme.typography.titleLarge)
                LazyColumn(
                    state = state,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(phone.optString("title", "Untitled"), style = MaterialTheme.typography.titleMedium, maxLines = 2)
                            Text("Both versions are preserved until you choose.", style = MaterialTheme.typography.bodySmall)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text("− Phone only", color = phoneFg, modifier = Modifier.background(phoneBg, MaterialTheme.shapes.small).padding(6.dp))
                                Text("+ Web only", color = webFg, modifier = Modifier.background(webBg, MaterialTheme.shapes.small).padding(6.dp))
                                FilterChip(selected = !full, onClick = { full = false }, label = { Text("Changes") })
                                FilterChip(selected = full, onClick = { full = true }, label = { Text("Full comparison") })
                            }
                            HorizontalDivider()
                        }
                    }
                    if (diff == null) item {
                        Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator()
                        }
                    } else {
                        if (!changed && !full) item {
                            Text("No visible text or status differences. The versions may differ in timestamps.", style = MaterialTheme.typography.bodyMedium)
                        }
                        if (changed || full) items(visible) { line ->
                            if (line == null) {
                                Text("… unchanged lines …", style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(vertical = 6.dp))
                            } else {
                                val bg = when (line.kind) {
                                    ConflictDiff.Kind.PHONE -> phoneBg
                                    ConflictDiff.Kind.WEB -> webBg
                                    else -> Color.Transparent
                                }
                                val fg = when (line.kind) {
                                    ConflictDiff.Kind.PHONE -> phoneFg
                                    ConflictDiff.Kind.WEB -> webFg
                                    else -> MaterialTheme.colorScheme.onSurface
                                }
                                val prefix = when (line.kind) {
                                    ConflictDiff.Kind.PHONE -> "−"
                                    ConflictDiff.Kind.WEB -> "+"
                                    else -> " "
                                }
                                Row(Modifier.fillMaxWidth().background(bg).padding(horizontal = 6.dp, vertical = 3.dp),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Text(prefix, color = fg, style = MaterialTheme.typography.bodyMedium)
                                    Text(line.text.ifEmpty { " " }, color = fg, modifier = Modifier.weight(1f),
                                        style = MaterialTheme.typography.bodyMedium)
                                }
                            }
                        }
                    }
                }
                HorizontalDivider()
                error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                // Resolution is separate from the scrollable content and never clipped by a long note.
                val ready = !busy && diff != null
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { onResolve("local") }, enabled = ready, modifier = Modifier.weight(1f)) { Text("Keep Phone") }
                    OutlinedButton(onClick = { onResolve("remote") }, enabled = ready, modifier = Modifier.weight(1f)) { Text("Keep Web") }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = onDismiss, enabled = !busy, modifier = Modifier.weight(1f)) { Text("Later") }
                    Button(onClick = { onResolve("both") }, enabled = ready, modifier = Modifier.weight(1f)) { Text("Save Both") }
                }
            }
        }
    }
}
