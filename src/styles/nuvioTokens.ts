/**
 * Exact NuvioTV (Modern Layout, AppTheme.WHITE, AppFont.INTER) and NuvioMobile
 * design tokens extracted from official specifications, plus Plex Live TV
 * accent tokens reserved strictly for the Live TV EPG section.
 *
 * Original TypeScript token definitions for OmniStream.
 */

export const NUVIO_TOKENS = {
  theme: 'WHITE',
  fontFamily: 'Inter',
  colors: {
    // NuvioTV & NuvioMobile White default dark obsidian palette
    background: '#0D0D0D',
    backgroundAmoled: '#000000',
    backgroundElevated: '#1A1A1A',
    backgroundCard: '#242424',
    surfacePanel: '#141414',
    surfaceModal: '#161616',
    focusBackground: '#303030',
    focusRing: '#FFFFFF',
    accentPrimary: '#FFFFFF',
    onAccentPrimary: '#0D0D0D',
    textPrimary: '#FFFFFF',
    textPrimaryMobile: '#F5F7F8',
    textSecondary: '#B3B3B3',
    textSecondaryMobile: '#969CA3',
    textTertiary: '#808080',
    ratingGold: '#FFD700',
    borderSubtle: 'rgba(255, 255, 255, 0.08)',
    borderDefault: 'rgba(255, 255, 255, 0.14)',
    borderFocused: '#FFFFFF',
    overlayScrim: 'rgba(0, 0, 0, 0.85)',
    playerOverlay: 'rgba(0, 0, 0, 0.80)',
    // Exception: Plex Live TV signature amber exclusively for TV en directo
    plexLiveAccent: '#E5A00D',
    plexLiveAccentBright: '#F59E0B',
  },
  radiiPx: {
    xs: 4,
    sm: 8,
    posterCard: 12,
    buttonTv: 12,
    backdropCard: 16,
    buttonMobile: 16,
    dialog: 20,
    sheetMobile: 24,
    sidebarFloating: 30,
    pill: 999,
  },
  spacingPx: {
    hairline: 1,
    focusBorderWidth: 2,
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
    xxl: 32,
    screenHorizontalTv: 48,
    railRowGap: 24,
    railItemGap: 12,
    railHeaderBottom: 14,
  },
  layoutPx: {
    tvHeroHeight: 540,
    tvHeroLogoMaxHeight: 100,
    tvSidebarCollapsedWidth: 68,
    tvSidebarExpandedWidth: 224,
    mobileFloatingNavMaxWidth: 400,
    mobileFloatingNavHeight: 64,
    posterAspectRatio: 2 / 3,
    landscapeCardAspectRatio: 16 / 9,
  },
  motion: {
    fastMs: 150,
    normalMs: 220,
    sheetEnterMs: 300,
    heroBackdropDebounceMs: 220,
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
} as const;
