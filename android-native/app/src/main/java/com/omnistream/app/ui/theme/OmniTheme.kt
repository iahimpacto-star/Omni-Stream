package com.omnistream.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// Exact NuvioTV Modern AppTheme.WHITE palette + Plex Live TV Amber (#E5A00D) exception
val OmniBackground = Color(0xFF0D0D0D)
val OmniSurfacePanel = Color(0xFF141414)
val OmniSurface = Color(0xFF1A1A1A)
val OmniSurfaceElevated = Color(0xFF242424)
val OmniFocusBackground = Color(0xFF303030)
val OmniFocusRing = Color(0xFFFFFFFF)
val OmniTextPrimary = Color(0xFFFFFFFF)
val OmniTextMuted = Color(0xFFB3B3B3)
val OmniTextTertiary = Color(0xFF808080)
val OmniRatingGold = Color(0xFFFFD700)
val OmniLiveAmber = Color(0xFFE5A00D)
val OmniSuccessEmerald = Color(0xFF34D399)

private val OmniDarkColorScheme = darkColorScheme(
    primary = Color.White,
    onPrimary = OmniBackground,
    secondary = OmniLiveAmber,
    onSecondary = OmniBackground,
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
