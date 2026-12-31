package com.omnistream.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.omnistream.app.domain.model.UnifiedMediaItem
import com.omnistream.app.domain.playback.PlaybackDecisionEngine
import com.omnistream.app.ui.theme.OmniBackground
import com.omnistream.app.ui.theme.OmniFocusRing
import com.omnistream.app.ui.theme.OmniSurfaceElevated
import com.omnistream.app.ui.theme.OmniTextMuted

/**
 * Original Compose implementation following NuvioTV Modern Layout specifications:
 * - Panoramic hero with dual horizontal/vertical #0D0D0D scrims, updating on focus WITHOUT auto-playing video.
 * - Clean 2:3 poster carousels (12dp radius, #242424 card fill, 2dp pure white focus border) without badge clutter.
 * - Single-click "Reproducir" guided by strict Plex -> IPTV -> Stremio Castilian engine.
 */
@Composable
fun HomeScreen(
    rows: List<Pair<String, List<UnifiedMediaItem>>>,
    isSyncing: Boolean,
    onPlayItem: (UnifiedMediaItem) -> Unit,
    onSelectItem: (UnifiedMediaItem) -> Unit,
) {
    val defaultHero = rows.firstOrNull()?.second?.firstOrNull()
    var focusedItem by remember(defaultHero?.canonicalKey) { mutableStateOf(defaultHero) }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(OmniBackground),
        contentPadding = PaddingValues(bottom = 40.dp),
    ) {
        item {
            focusedItem?.let { hero ->
                val decision = remember(hero) { PlaybackDecisionEngine.decidePlayback(hero.sources) }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(360.dp),
                ) {
                    AsyncImage(
                        model = hero.backdropUrl ?: hero.posterUrl,
                        contentDescription = hero.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                    // NuvioTV Modern vertical + left readability scrims in #0D0D0D
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    colors = listOf(Color.Transparent, OmniBackground.copy(alpha = 0.65f), OmniBackground),
                                )
                            ),
                    )
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.horizontalGradient(
                                    colors = listOf(OmniBackground.copy(alpha = 0.92f), OmniBackground.copy(alpha = 0.35f), Color.Transparent),
                                )
                            ),
                    )
                    Column(
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .padding(horizontal = 32.dp, vertical = 24.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (isSyncing) {
                            Text(
                                text = "Actualizando contenido…",
                                style = MaterialTheme.typography.labelSmall,
                                color = OmniTextMuted,
                            )
                        }
                        Text(
                            text = hero.title,
                            style = MaterialTheme.typography.headlineMedium,
                            fontWeight = FontWeight.Bold,
                            color = Color.White,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = "${hero.year} · ${decision.recommendationText}",
                            style = MaterialTheme.typography.bodySmall,
                            color = OmniTextMuted,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Button(
                                onClick = { onPlayItem(hero) },
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = Color.White,
                                    contentColor = OmniBackground,
                                ),
                                shape = RoundedCornerShape(999.dp),
                            ) {
                                Text("▶ Reproducir", fontWeight = FontWeight.Bold)
                            }
                            Button(
                                onClick = { onSelectItem(hero) },
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = OmniSurfaceElevated,
                                    contentColor = Color.White,
                                ),
                                shape = RoundedCornerShape(999.dp),
                            ) {
                                Text("Detalles y fuentes")
                            }
                        }
                    }
                }
            }
        }

        items(rows) { (rowTitle, items) ->
            if (items.isNotEmpty()) {
                Column(modifier = Modifier.padding(top = 24.dp)) {
                    Text(
                        text = rowTitle,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = Color.White,
                        modifier = Modifier.padding(horizontal = 32.dp, vertical = 10.dp),
                    )
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 32.dp),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        items(items, key = { it.canonicalKey }) { media ->
                            var isFocused by remember { mutableStateOf(false) }
                            Column(
                                modifier = Modifier
                                    .width(136.dp)
                                    .onFocusChanged {
                                        isFocused = it.isFocused
                                        if (it.isFocused) focusedItem = media
                                    }
                                    .clickable { onSelectItem(media) },
                            ) {
                                AsyncImage(
                                    model = media.posterUrl,
                                    contentDescription = media.title,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .aspectRatio(2f / 3f)
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(OmniSurfaceElevated)
                                        .border(
                                            width = if (isFocused) 2.dp else 1.dp,
                                            color = if (isFocused) OmniFocusRing else Color.White.copy(alpha = 0.08f),
                                            shape = RoundedCornerShape(12.dp),
                                        ),
                                )
                                Spacer(modifier = Modifier.height(6.dp))
                                Text(
                                    text = media.title,
                                    style = MaterialTheme.typography.bodySmall,
                                    fontWeight = FontWeight.Medium,
                                    color = Color.White,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
