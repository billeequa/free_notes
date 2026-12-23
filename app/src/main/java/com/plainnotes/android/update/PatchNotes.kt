package com.plainnotes.android.update

/** Parse the latest release section from Markdown release notes into clean display lines. */
fun parsePatchNotes(markdown: String): List<String> {
    val lines = markdown.replace("\r\n", "\n").lines()
    val items = mutableListOf<String>()
    var seenHeading = false
    for (raw in lines) {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) continue
        if (trimmed.startsWith("#")) {
            if (seenHeading && items.isNotEmpty()) break
            seenHeading = true
            continue
        }
        if (trimmed.startsWith("SHA-256:", ignoreCase = true) || trimmed.startsWith("Validation:", ignoreCase = true)) {
            continue
        }
        val cleaned = when {
            trimmed.startsWith("- ") -> trimmed.removePrefix("- ").trim()
            trimmed.startsWith("* ") -> trimmed.removePrefix("* ").trim()
            else -> trimmed
        }
        if (cleaned.isNotEmpty()) items.add(cleaned)
    }
    return items
}
