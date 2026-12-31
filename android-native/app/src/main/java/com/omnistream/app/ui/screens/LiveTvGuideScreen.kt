package com.omnistream.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.omnistream.app.domain.model.EpgProgram
import com.omnistream.app.domain.model.LiveChannel
import com.omnistream.app.ui.theme.OmniBackground
import com.omnistream.app.ui.theme.OmniLiveAmber
import com.omnistream.app.ui.theme.OmniSurface
import com.omnistream.app.ui.theme.OmniTextMuted

/**
 * Plex Live TV inspired TV en directo screen ("Ahora" + "Guía TV"):
 * - Amber (#F59E0B) active focus styling.
 * - Top program detail banner updates on focus WITHOUT opening video streams.
 * - Only explicit click/OK launches playback in the single Media3 ExoPlayer instance.
 */
@Composable
fun LiveTvGuideScreen(
    channels: List<LiveChannel>,
    epgByChannelId: Map<String, List<EpgProgram>>,
    onPlayChannel: (LiveChannel) -> Unit,
) {
    var activeTab by remember { mutableStateOf("guide") } // "now" | "guide"
    var focusedChannel by remember(channels) { mutableStateOf(channels.firstOrNull()) }
    val nowMs = System.currentTimeMillis()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(OmniBackground)
            .padding(horizontal = 20.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Plex Live TV sub-navigation: Guía TV | Ahora
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            listOf("guide" to "Guía TV", "now" to "Ahora").forEach { (id, label) ->
                val selected = activeTab == id
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (selected) OmniLiveAmber else OmniSurface)
                        .clickable { activeTab = id }
                        .padding(horizontal = 18.dp, vertical = 8.dp),
                ) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Bold,
                        color = if (selected) OmniBackground else Color.White,
                    )
                }
            }
        }

        // Top focused program banner (NEVER opens stream on focus!)
        focusedChannel?.let { ch ->
            val currentProg = epgByChannelId[ch.epgId ?: ch.id]
                ?.firstOrNull { it.startTimeMs <= nowMs && it.endTimeMs > nowMs }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(OmniSurface)
                    .border(1.dp, OmniLiveAmber.copy(alpha = 0.35f), RoundedCornerShape(14.dp))
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = "${ch.number} · ${ch.canonicalName} (${ch.group})",
                    style = MaterialTheme.typography.labelMedium,
                    color = OmniLiveAmber,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = currentProg?.title ?: "Emisión en directo",
                    style = MaterialTheme.typography.titleMedium,
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!currentProg?.description.isNullOrBlank()) {
                    Text(
                        text = currentProg!!.description,
                        style = MaterialTheme.typography.bodySmall,
                        color = OmniTextMuted,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }

        // Virtualized Channel + EPG rows
        LazyColumn(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            items(channels, key = { it.id }) { channel ->
                var isFocused by remember { mutableStateOf(false) }
                val progs = epgByChannelId[channel.epgId ?: channel.id].orEmpty()
                val liveProg = progs.firstOrNull { it.startTimeMs <= nowMs && it.endTimeMs > nowMs }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(64.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(if (isFocused) OmniLiveAmber.copy(alpha = 0.16f) else OmniSurface)
                        .border(
                            width = if (isFocused) 2.dp else 1.dp,
                            color = if (isFocused) OmniLiveAmber else Color.White.copy(alpha = 0.06f),
                            shape = RoundedCornerShape(10.dp),
                        )
                        .onFocusChanged {
                            isFocused = it.isFocused
                            if (it.isFocused) focusedChannel = channel
                        }
                        .clickable { onPlayChannel(channel) }
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(
                        text = channel.number.toString(),
                        style = MaterialTheme.typography.labelMedium,
                        color = OmniLiveAmber,
                        modifier = Modifier.width(36.dp),
                    )
                    Text(
                        text = channel.canonicalName,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.width(150.dp),
                    )
                    Text(
                        text = liveProg?.title ?: "Sin información EPG",
                        style = MaterialTheme.typography.bodySmall,
                        color = if (liveProg != null) Color.White else OmniTextMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}
