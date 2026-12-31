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

// Centralized Mobile Visual System (Referencias_Android.pdf)
val MobileBackground = Color(0xFF090B10)
val MobileSurface = Color(0xFF141821)
val MobilePanelElevated = Color(0xFF202632)
val MobileSeparator = Color(0xFF303846)
val MobileTextPrimary = Color(0xFFF7F9FC)
val MobileTextSecondary = Color(0xFFBCC5D2)
val MobilePrimaryCta = Color(0xFFF7F9FC)
val MobilePrimaryCtaInk = Color(0xFF10141C)
val MobileAccentBlue = Color(0xFF8CCAFF)
val MobileEpgAmber = Color(0xFFFFBE45)
val MobileSuccess = Color(0xFF65D6A3)
val MobileWarning = Color(0xFFFFD080)
val MobileError = Color(0xFFFF9292)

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

private val OmniMobileDarkColorScheme = darkColorScheme(
    primary = MobilePrimaryCta,
    onPrimary = MobilePrimaryCtaInk,
    secondary = MobileAccentBlue,
    onSecondary = MobilePrimaryCtaInk,
    tertiary = MobileEpgAmber,
    onTertiary = MobileBackground,
    background = MobileBackground,
    onBackground = MobileTextPrimary,
    surface = MobileSurface,
    onSurface = MobileTextPrimary,
    surfaceVariant = MobilePanelElevated,
    onSurfaceVariant = MobileTextSecondary,
    outline = MobileSeparator,
    error = MobileError,
    onError = MobileBackground,
)

@Composable
fun OmniStreamTheme(isMobile: Boolean = false, content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (isMobile) OmniMobileDarkColorScheme else OmniDarkColorScheme,
        content = content,
    )
}
