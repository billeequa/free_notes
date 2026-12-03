package com.plainnotes.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.plainnotes.android.sync.SyncHealth
import com.plainnotes.android.sync.SyncRuntime
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.plainnotes.android.ui.PlainNotesApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Keep content beneath the transparent gesture-navigation bar. Window
        // transparency alone is insufficient: NoteEditorScreen must also avoid
        // Scaffold's default bottom inset (see its edge-to-edge contract).
        enableEdgeToEdge()
        setContent {
            Surface(modifier = Modifier.fillMaxSize()) {
                PlainNotesApp()
                androidx.compose.runtime.LaunchedEffect(Unit) {
                    androidx.compose.runtime.withFrameNanos { }
                    var firstResume = true
                    lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                        withContext(Dispatchers.IO) {
                            if (SyncRuntime.enabled(applicationContext)) {
                                val lastSync = SyncRuntime.prefs(applicationContext).getLong("last_sync", 0)
                                if (firstResume || System.currentTimeMillis() - lastSync >= 60_000L) {
                                    try {
                                        SyncRuntime.schedule(applicationContext, periodic = true)
                                    } catch (error: java.io.IOException) {
                                        SyncHealth.pause(applicationContext)
                                    }
                                }
                            }
                            firstResume = false
                        }
                    }
                }
            }
        }
    }
}
