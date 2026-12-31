import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { NUVIO_TOKENS } from '../styles/nuvioTokens';

const ROOT = process.cwd();
const read = (relPath: string) => fs.readFileSync(path.join(ROOT, relPath), 'utf8');

test('NuvioTV Modern & NuvioMobile exact numeric design tokens are defined and matched', () => {
  assert.equal(NUVIO_TOKENS.colors.background, '#0D0D0D');
  assert.equal(NUVIO_TOKENS.colors.backgroundElevated, '#1A1A1A');
  assert.equal(NUVIO_TOKENS.colors.backgroundCard, '#242424');
  assert.equal(NUVIO_TOKENS.colors.surfacePanel, '#141414');
  assert.equal(NUVIO_TOKENS.colors.focusBackground, '#303030');
  assert.equal(NUVIO_TOKENS.colors.focusRing, '#FFFFFF');
  assert.equal(NUVIO_TOKENS.colors.textSecondary, '#B3B3B3');
  assert.equal(NUVIO_TOKENS.colors.ratingGold, '#FFD700');
  assert.equal(NUVIO_TOKENS.radiiPx.posterCard, 12);
  assert.equal(NUVIO_TOKENS.radiiPx.backdropCard, 16);
  assert.equal(NUVIO_TOKENS.radiiPx.dialog, 20);
  assert.equal(NUVIO_TOKENS.radiiPx.sidebarFloating, 30);
  assert.equal(NUVIO_TOKENS.motion.normalMs, 220);
  assert.equal(NUVIO_TOKENS.colors.plexLiveAccent, '#E5A00D');
});

test('Global HTML and CSS enforce Nuvio #0D0D0D canvas, Inter typography, white TV focus ring, and Plex Live TV amber scope', () => {
  const html = read('index.html');
  const css = read('src/index.css');

  assert.match(html, /theme-color" content="#0D0D0D"/);
  assert.match(html, /family=Inter:/);
  assert.match(html, /bg-\[#0D0D0D\]/);

  assert.match(css, /--nuvio-bg:\s*#0D0D0D/i);
  assert.match(css, /--nuvio-elevated:\s*#1A1A1A/i);
  assert.match(css, /--nuvio-card:\s*#242424/i);
  assert.match(css, /--nuvio-focus-ring:\s*#FFFFFF/i);
  assert.match(css, /\[data-plex-live="true"\]/);
  assert.match(css, /\.nuvio-shimmer/);
});

test('Navigation reproduces NuvioTV Modern floating left pill sidebar and NuvioMobile floating glass bottom bar with OmniStream branding', () => {
  const topNav = read('src/components/TopNav.tsx');
  const mobileNav = read('src/components/MobileBottomNav.tsx');

  // NuvioTV Modern floating left vertical pill sidebar
  assert.match(topNav, /rounded-\[30px\]/);
  assert.match(topNav, /w-\[64px\]|w-\[224px\]/);
  assert.match(topNav, /bg-white text-\[#0D0D0D\]/);
  assert.doesNotMatch(topNav, />\s*Nuvio\s*</i);

  // NuvioMobile floating glass capsule bottom bar
  assert.match(mobileNav, /rounded-full/);
  assert.match(mobileNav, /h-\[64px\]/);
  assert.match(mobileNav, /max-w-\[400px\]/);
  assert.doesNotMatch(mobileNav, />\s*Nuvio\s*</i);
});

test('Home Hero, Carousels, Detail, Library, MyList, Search, Settings and Player follow Nuvio Modern surfaces and focus contracts', () => {
  const hero = read('src/components/HeroBanner.tsx');
  const row = read('src/components/MediaRow.tsx');
  const detail = read('src/components/DetailModal.tsx');
  const library = read('src/components/LibraryView.tsx');
  const myList = read('src/components/MyListView.tsx');
  const search = read('src/components/GlobalSearchModal.tsx');
  const settings = read('src/components/SourcesSettingsModal.tsx');
  const player = read('src/components/VideoPlayerModal.tsx');

  assert.match(hero, /#0D0D0D/);
  assert.match(hero, /#FFD700/);
  assert.match(hero, /md:pl-\[104px\]/);

  assert.match(row, /rounded-\[12px\]/);
  assert.match(row, /bg-\[#242424\]/);
  assert.match(row, /rounded-\[16px\]/);

  assert.match(detail, /bg-\[#0D0D0D\]/);
  assert.match(detail, /rounded-\[20px\]|rounded-full/);
  assert.match(library, /bg-\[#0D0D0D\]/);
  assert.match(library, /md:pl-\[104px\]/);
  assert.match(myList, /bg-\[#0D0D0D\]/);
  assert.match(myList, /md:pl-\[104px\]/);
  assert.match(search, /rounded-\[20px\]/);
  assert.match(settings, /bg-\[#0D0D0D\]/);
  assert.match(settings, /rounded-\[20px\]/);
  assert.match(player, /accent-white/);
  assert.match(player, /rounded-\[18px\]/);
});

test('Live TV reproduces Plex Live TV horizontal EPG Guide with top hero and Plex Amber while retaining TiviMate 3-column menu and inline player', () => {
  const liveTv = read('src/components/LiveTvView.tsx');

  assert.match(liveTv, /data-plex-live="true"/);
  assert.match(liveTv, /data-testid="plex-live-guide"/);
  assert.match(liveTv, /useState<LiveViewTab>\(initialMode === 'now' \? 'now' : 'guide'\)/);
  assert.match(liveTv, /#E5A00D/);
  assert.match(liveTv, /amber-400/);
  assert.match(liveTv, /tivimate-groups-column/);
  assert.match(liveTv, /tivimate-channels-column/);
  assert.match(liveTv, /tivimate-preview-column/);
  assert.match(liveTv, /InlineLiveVideoPlayer/);
});

test('Native Android Compose theme and screens match NuvioTV AppTheme.WHITE and Plex Live TV tokens', () => {
  const theme = read('android-native/app/src/main/java/com/omnistream/app/ui/theme/OmniTheme.kt');
  const home = read('android-native/app/src/main/java/com/omnistream/app/ui/screens/HomeScreen.kt');
  const liveGuide = read('android-native/app/src/main/java/com/omnistream/app/ui/screens/LiveTvGuideScreen.kt');

  assert.match(theme, /0xFF0D0D0D/);
  assert.match(theme, /0xFF1A1A1A/);
  assert.match(theme, /0xFF242424/);
  assert.match(theme, /0xFFE5A00D/);
  assert.match(theme, /0xFFFFD700/);
  assert.match(home, /OmniFocusRing/);
  assert.match(liveGuide, /"guide" to "Guía TV"/);
});
