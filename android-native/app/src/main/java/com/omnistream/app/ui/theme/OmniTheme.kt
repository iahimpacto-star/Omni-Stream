package com.omnistream.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// Nuvio cinematic dark palette + Plex Live TV Amber (#F59E0B) accent
val OmniBackground = Color(0xFF07080B)
val OmniSurface = Color(0xFF10131C)
val OmniSurfaceElevated = Color(0xFF171C28)
val OmniTextPrimary = Color(0xFFF8FAFC)
val OmniTextMuted = Color(0xFF94A3B8)
val OmniLiveAmber = Color(0xFFF59E0B)
val OmniSuccessEmerald = Color(0xFF34D399)

private val OmniDarkColorScheme = darkColorScheme(
    primary = Color.White,
    onPrimary = Color(0xFF07080B),
    secondary = OmniLiveAmber,
    onSecondary = Color(0xFF07080B),
    background = OmniBackground,
    onBackground = OmniTextPrimary,
    surface = OmniSurface,
    onSurface = OmniTextPrimary,
    surfaceVariant = OmniSurfaceElevated,
    onSurfaceVariant = OmniTextMuted,
)

@Composable
fun OmniStreamTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = OmniDarkColorScheme,
        content = content,
    )
}
