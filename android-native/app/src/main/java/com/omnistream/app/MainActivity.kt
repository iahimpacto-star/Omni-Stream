package com.omnistream.app

import android.app.UiModeManager
import android.content.res.Configuration
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.omnistream.app.data.sync.CatalogSyncWorker
import com.omnistream.app.ui.screens.HomeScreen
import com.omnistream.app.ui.screens.LiveTvGuideScreen
import com.omnistream.app.ui.theme.OmniBackground
import com.omnistream.app.ui.theme.OmniLiveAmber
import com.omnistream.app.ui.theme.OmniStreamTheme
import com.omnistream.app.ui.theme.OmniSurface
import com.omnistream.app.ui.theme.OmniTextMuted

enum class OmniDestination(val label: String, val mobileLabel: String, val showOnMobileBar: Boolean) {
    HOME("Inicio", "Inicio", true),
    SEARCH("Buscar", "Buscar", true),
    MOVIES("Películas", "Películas", false),
    SERIES("Series", "Series", false),
    LIVE_TV("TV en directo", "TV", true),
    MY_LIST("Mi lista", "Mi lista", true),
    SETTINGS("Ajustes", "Ajustes", true),
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Non-blocking background sync on startup
        CatalogSyncWorker.enqueueIncrementalSync(this)

        val uiModeManager = getSystemService(UI_MODE_SERVICE) as? UiModeManager
        val isTv = uiModeManager?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION

        setContent {
            OmniStreamTheme {
                OmniAppShell(isTv = isTv)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // Incremental background sync on resume without blocking UI
        CatalogSyncWorker.enqueueIncrementalSync(this)
    }
}

@Composable
private fun OmniAppShell(isTv: Boolean) {
    var activeDestination by remember { mutableStateOf(OmniDestination.HOME) }

    if (isTv) {
        // Android TV / Google TV: 7 fixed navigation destinations in clean left rail
        Row(
            modifier = Modifier
                .fillMaxSize()
                .background(OmniBackground),
        ) {
            Column(
                modifier = Modifier
                    .width(210.dp)
                    .fillMaxHeight()
                    .background(OmniSurface)
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "OmniStream",
                    color = Color.White,
                    fontWeight = FontWeight.ExtraBold,
                    modifier = Modifier.padding(bottom = 12.dp),
                )
                OmniDestination.entries.forEach { dest ->
                    val selected = dest == activeDestination
                    val accent = if (dest == OmniDestination.LIVE_TV) OmniLiveAmber else Color.White
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (selected) accent else Color.Transparent)
                            .clickable { activeDestination = dest }
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                    ) {
                        Text(
                            text = dest.label,
                            color = if (selected) OmniBackground else OmniTextMuted,
                            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                        )
                    }
                }
            }
            Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                DestinationContent(activeDestination)
            }
        }
    } else {
        // Mobile: 5 fixed bottom tabs (Inicio, Buscar, TV, Mi lista, Ajustes)
        val mobileTabs = OmniDestination.entries.filter { it.showOnMobileBar }
        Scaffold(
            containerColor = OmniBackground,
            bottomBar = {
                NavigationBar(containerColor = OmniSurface) {
                    mobileTabs.forEach { dest ->
                        NavigationBarItem(
                            selected = activeDestination == dest,
                            onClick = { activeDestination = dest },
                            icon = {},
                            label = { Text(dest.mobileLabel) },
                        )
                    }
                }
            },
        ) { innerPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                DestinationContent(activeDestination)
            }
        }
    }
}

@Composable
private fun DestinationContent(destination: OmniDestination) {
    when (destination) {
        OmniDestination.HOME -> HomeScreen(
            rows = emptyList(),
            isSyncing = false,
            onPlayItem = {},
            onSelectItem = {},
        )
        OmniDestination.LIVE_TV -> LiveTvGuideScreen(
            channels = emptyList(),
            epgByChannelId = emptyMap(),
            onPlayChannel = {},
        )
        else -> Box(
            modifier = Modifier
                .fillMaxSize()
                .background(OmniBackground),
            contentAlignment = Alignment.Center,
        ) {
            Text(text = destination.label, color = OmniTextMuted)
        }
    }
}
