package com.plainnotes.android.sync

/** A display-only, lossless line comparison. Bound the quadratic work for very large notes. */
internal object ConflictDiff {
    enum class Kind { SAME, PHONE, WEB }
    data class Line(val kind: Kind, val text: String)

    fun compare(phone: String, web: String): List<Line> {
        val a = phone.split('\n')
        val b = web.split('\n')
        var prefix = 0
        while (prefix < minOf(a.size, b.size) && a[prefix] == b[prefix]) prefix++
        var suffix = 0
        while (suffix < minOf(a.size, b.size) - prefix &&
            a[a.lastIndex - suffix] == b[b.lastIndex - suffix]) suffix++
        val n = a.size - prefix - suffix
        val m = b.size - prefix - suffix
        return buildList {
            for (i in 0 until prefix) add(Line(Kind.SAME, a[i]))
            if (n.toLong() * m > 1_000_000 || n == 0 || m == 0) {
                // Never truncate. The changed middle is shown in full when exact alignment is expensive.
                for (i in 0 until n) add(Line(Kind.PHONE, a[prefix + i]))
                for (j in 0 until m) add(Line(Kind.WEB, b[prefix + j]))
            } else {
                val width = m + 1
                val lcs = IntArray((n + 1) * width)
                for (i in n - 1 downTo 0) for (j in m - 1 downTo 0) {
                    lcs[i * width + j] = if (a[prefix + i] == b[prefix + j])
                        1 + lcs[(i + 1) * width + j + 1]
                    else maxOf(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
                }
                var i = 0
                var j = 0
                while (i < n || j < m) {
                    when {
                        i < n && j < m && a[prefix + i] == b[prefix + j] -> {
                            add(Line(Kind.SAME, a[prefix + i])); i++; j++
                        }
                        i < n && (j == m || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) -> {
                            add(Line(Kind.PHONE, a[prefix + i])); i++
                        }
                        else -> { add(Line(Kind.WEB, b[prefix + j])); j++ }
                    }
                }
            }
            for (i in a.size - suffix until a.size) add(Line(Kind.SAME, a[i]))
        }
    }

    /** Include nearby unchanged context; omit long runs of unchanged text. */
    fun withContext(lines: List<Line>, context: Int = 2): List<Line?> {
        require(context >= 0)
        val visible = BooleanArray(lines.size)
        for (i in lines.indices) if (lines[i].kind != Kind.SAME) {
            for (j in maxOf(0, i - context)..minOf(lines.lastIndex, i + context)) visible[j] = true
        }
        return buildList {
            for (i in lines.indices) {
                if (visible[i]) add(lines[i])
                else if (i == 0 || visible[i - 1]) add(null)
            }
        }
    }
}
