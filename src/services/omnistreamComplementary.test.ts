import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { EpgProgram, LiveChannel, MediaItem, SourceConfig } from '../types/media';
import { classifyAppError, redactSensitiveText } from './errorClassifier';
import { buildLocalRecommendations } from './localRecommendations';
import { findVodMatchForEpgProgram } from './epgVodBridge';
import {
  formatSanitizedDiagnosticsLog,
  probeAllStremioAddons,
  runFullConnectionDiagnostics,
  runWithConcurrencyLimit,
} from './diagnosticsService';

function makeMedia(overrides: Partial<MediaItem> & { id: string; title: string }): MediaItem {
  return {
    kind: 'movie',
    year: 2020,
    durationMinutes: 120,
    rating: 7.8,
    popularity: 80,
    genres: ['Acción'],
    synopsis: 'Sinopsis de prueba en castellano.',
    cast: ['Actor Uno'],
    ageRating: '+12',
    isKidsFriendly: false,
    ambientColor: '#2563eb',
    artworkPalette: {
      from: '#1e293b',
      via: '#0f172a',
      to: '#07080b',
      accent: '#3b82f6',
      motif: 'cinema',
    },
    addedAt: Date.now() - 3600_000,
    sources: [],
    ...overrides,
  };
}

test('redactSensitiveText strips tokens, passwords, Bearer, JWTs, and URL credentials', () => {
  const dirty =
    'GET https://alice:SuperSecret99@iptv.example.com/get.php?username=alice&password=SuperSecret99&X-Plex-Token=PLEX_ABC_12345&authKey=KEY999 Authorization: Bearer sk_live_secret_token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123';
  const clean = redactSensitiveText(dirty);

  assert.doesNotMatch(clean, /SuperSecret99/);
  assert.doesNotMatch(clean, /PLEX_ABC_12345/);
  assert.doesNotMatch(clean, /KEY999/);
  assert.doesNotMatch(clean, /sk_live_secret_token/);
  assert.doesNotMatch(clean, /signature123/);
  assert.match(clean, /\[OCULTO\]/);
  assert.match(clean, /\[TOKEN_OCULTO\]/);
});

test('classifyAppError produces clear Castilian Spanish messages for all key error classes', () => {
  const plexAuth = classifyAppError('HTTP 401 Unauthorized X-Plex-Token=SECRET123', { provider: 'plex' });
  assert.equal(plexAuth.category, 'auth');
  assert.match(plexAuth.userMessage, /sesión de Plex/i);
  assert.doesNotMatch(plexAuth.userMessage, /SECRET123/);

  const iptvLimit = classifyAppError('429 max_connections exceeded', { provider: 'iptv' });
  assert.equal(iptvLimit.category, 'connection_limit');
  assert.match(iptvLimit.userMessage, /límite de conexiones/i);

  const codecErr = classifyAppError('MEDIA_ERR_DECODE HEVC not supported', {
    provider: 'player',
    hasAlternativeSource: true,
  });
  assert.equal(codecErr.category, 'codec');
  assert.equal(codecErr.recoverable, true);

  const expiredErr = classifyAppError('Account expired 458', { provider: 'iptv' });
  assert.equal(expiredErr.category, 'expired');

  const castilianErr = classifyAppError('NO_CONFIRMED_CASTILIAN_AUDIO', { provider: 'player' });
  assert.equal(castilianErr.category, 'metadata');
  assert.match(castilianErr.userMessage, /castellano confirmado/i);

  const netErr = classifyAppError('TypeError: Failed to fetch timeout', {
    provider: 'plex',
    hasAlternativeSource: true,
  });
  assert.equal(netErr.category, 'network');
  assert.match(netErr.userMessage, /Plex no responde/i);
});

test('buildLocalRecommendations scores deterministically, prioritizes Castilian, and excludes finished movies', () => {
  const seed = makeMedia({
    id: 'seed-1',
    title: 'Origen',
    genres: ['Ciencia ficción', 'Suspense'],
    director: 'Christopher Nolan',
    cast: ['Leonardo DiCaprio', 'Cillian Murphy'],
    sources: [
      {
        id: 's-seed',
        sourceType: 'plex',
        sourceId: 'plex-1',
        serverName: 'Mi Plex',
        format: 'mp4',
        quality: '1080p',
        codec: 'EAC3',
        url: 'https://plex.example.com/origen.mp4',
        audioTracks: [{ lang: 'es-ES', label: 'Castellano' }],
        confirmedCastilianAudio: true,
        castilianStatus: 'confirmed_castilian',
      },
    ],
  });

  const finishedSameDirector = makeMedia({
    id: 'finished-1',
    title: 'Tenet',
    genres: ['Ciencia ficción', 'Suspense'],
    director: 'Christopher Nolan',
    sources: seed.sources,
  });

  const candidateCastilian = makeMedia({
    id: 'cand-es',
    title: 'Interstellar',
    genres: ['Ciencia ficción', 'Drama'],
    director: 'Christopher Nolan',
    rating: 8.7,
    sources: [
      {
        id: 's-es',
        sourceType: 'plex',
        sourceId: 'plex-1',
        serverName: 'Mi Plex',
        format: 'mp4',
        quality: '4K',
        codec: 'EAC3',
        url: 'https://plex.example.com/interstellar.mp4',
        audioTracks: [{ lang: 'es-ES', label: 'Castellano' }],
        confirmedCastilianAudio: true,
        castilianStatus: 'confirmed_castilian',
      },
    ],
  });

  const candidateEnglishOnly = makeMedia({
    id: 'cand-en',
    title: 'Memento',
    genres: ['Ciencia ficción', 'Suspense'],
    director: 'Christopher Nolan',
    rating: 8.4,
    sources: [
      {
        id: 's-en',
        sourceType: 'stremio',
        sourceId: 'stremio-1',
        serverName: 'Addon',
        format: 'mp4',
        quality: '4K',
        codec: 'AAC',
        url: 'https://stremio.example.com/memento.mp4',
        audioTracks: [{ lang: 'en', label: 'English' }],
        confirmedCastilianAudio: false,
      },
    ],
  });

  const adultOnly = makeMedia({
    id: 'cand-adult',
    title: 'Adult Thriller',
    genres: ['Ciencia ficción', 'Suspense'],
    director: 'Christopher Nolan',
    isKidsFriendly: false,
    sources: candidateCastilian.sources,
  });

  const result = buildLocalRecommendations(
    [seed, finishedSameDirector, candidateEnglishOnly, candidateCastilian, adultOnly],
    {
      watchedMediaIds: ['seed-1', 'finished-1'],
      watchedEpisodeIds: [],
      progress: {},
      history: [{ mediaId: 'seed-1', watchedAt: Date.now() }],
      watchlistIds: [],
      isKids: false,
    }
  );

  assert.ok(result);
  assert.equal(result.anchorTitle, 'Origen');
  assert.ok(!result.items.some((m) => m.id === 'finished-1'), 'Finished movies must not be recommended again');
  assert.ok(!result.items.some((m) => m.id === 'seed-1'), 'Seed itself must not appear in recommendations');
  const idxEs = result.items.findIndex((m) => m.id === 'cand-es');
  const idxEn = result.items.findIndex((m) => m.id === 'cand-en');
  assert.ok(idxEs !== -1 && idxEn !== -1 && idxEs < idxEn, 'Confirmed Castilian match should rank ahead of English-only match');

  const kidsResult = buildLocalRecommendations([seed, candidateCastilian, adultOnly], {
    watchedMediaIds: ['seed-1'],
    watchedEpisodeIds: [],
    progress: {},
    history: [{ mediaId: 'seed-1', watchedAt: Date.now() }],
    watchlistIds: [],
    isKids: true,
  });
  assert.equal(kidsResult, null, 'Kids profile must not receive non-kids-friendly titles');
});

test('findVodMatchForEpgProgram matches movies preserving Plex > IPTV > Stremio and blocks false positives', () => {
  const origen = makeMedia({
    id: 'mov-origen',
    title: 'Origen',
    originalTitle: 'Inception',
    year: 2010,
    sources: [
      {
        id: 'src-iptv',
        sourceType: 'iptv',
        sourceId: 'iptv-1',
        serverName: 'IPTV',
        format: 'hls',
        quality: '4K',
        codec: 'AAC',
        audioTracks: [{ lang: 'es-ES', label: 'Castellano' }],
        confirmedCastilianAudio: true,
        castilianStatus: 'confirmed_castilian',
        url: 'https://iptv.example.com/origen.m3u8',
      },
      {
        id: 'src-plex',
        sourceType: 'plex',
        sourceId: 'plex-1',
        serverName: 'Mi Plex',
        format: 'mp4',
        quality: '1080p',
        codec: 'EAC3',
        audioTracks: [{ lang: 'es-ES', label: 'Castellano' }],
        confirmedCastilianAudio: true,
        castilianStatus: 'confirmed_castilian',
        url: 'https://plex.example.com/origen.mp4',
      },
    ],
  });

  const dune1984 = makeMedia({ id: 'dune-1984', title: 'Dune', year: 1984, sources: origen.sources });
  const dune2021 = makeMedia({ id: 'dune-2021', title: 'Dune', year: 2021, sources: origen.sources });
  const catalog = [origen, dune1984, dune2021];

  const now = Date.now();
  const validProgram: EpgProgram = {
    id: 'epg-1',
    channelId: 'ch-1',
    title: 'El peliculón: Origen (2010)',
    description: 'Película de ciencia ficción dirigida por Christopher Nolan.',
    category: 'Cine',
    startTime: now - 15 * 60_000,
    endTime: now + 105 * 60_000,
  };

  const matched = findVodMatchForEpgProgram(validProgram, catalog);
  assert.ok(matched, 'Valid movie broadcast should match unified catalog');
  assert.equal(matched.mediaItem.id, 'mov-origen');
  assert.equal(matched.hasVodFromStart, true);
  assert.equal(matched.decision.recommended?.source.sourceType, 'plex', 'Must preserve Plex > IPTV > Stremio priority');

  const newsProgram: EpgProgram = {
    id: 'epg-news',
    channelId: 'ch-1',
    title: 'Telediario 2ª Edición',
    description: 'Noticias de actualidad y el tiempo.',
    category: 'Informativos',
    startTime: now,
    endTime: now + 3600_000,
  };
  assert.equal(findVodMatchForEpgProgram(newsProgram, catalog), null, 'News broadcasts must never match VOD');

  const ambiguousDune: EpgProgram = {
    id: 'epg-dune',
    channelId: 'ch-1',
    title: 'Cine: Dune',
    description: 'Clásico de ciencia ficción.',
    category: 'Cine',
    startTime: now,
    endTime: now + 7200_000,
  };
  assert.equal(
    findVodMatchForEpgProgram(ambiguousDune, catalog),
    null,
    'Ambiguous remake without year must not guess blindly'
  );
});

test('runWithConcurrencyLimit enforces max concurrency and probeAllStremioAddons isolates failures', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const items = [1, 2, 3, 4, 5, 6, 7];

  const out = await runWithConcurrencyLimit(items, 3, async (n) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 10));
    inFlight--;
    return n * 2;
  });

  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.ok(maxInFlight <= 3, `Expected max concurrency <= 3, got ${maxInFlight}`);

  const sources: SourceConfig[] = [
    {
      id: 'st-ok',
      name: 'Cinemeta',
      type: 'stremio',
      enabled: true,
      createdAt: 0,
      status: 'ok',
      manifestUrl: 'https://v3-cinemeta.strem.io/manifest.json',
    },
    {
      id: 'st-fail',
      name: 'Broken Addon',
      type: 'stremio',
      enabled: true,
      createdAt: 0,
      status: 'ok',
      manifestUrl: 'https://broken.example.com/manifest.json?token=SECRET_XYZ',
    },
    {
      id: 'st-missing',
      name: 'No URL',
      type: 'stremio',
      enabled: true,
      createdAt: 0,
      status: 'warning',
    },
  ];

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('cinemeta')) {
      return new Response(
        JSON.stringify({
          name: 'Cinemeta',
          version: '3.0.1',
          resources: ['catalog', 'meta', 'stream'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error('Failed to fetch https://broken.example.com/manifest.json?token=SECRET_XYZ');
  };

  const results = await probeAllStremioAddons(sources, 3, mockFetch);
  assert.equal(results.length, 3);
  assert.equal(results[0].status, 'Operativo');
  assert.equal(results[0].version, '3.0.1');
  assert.equal(results[0].streamResource, true);
  assert.equal(results[1].status, 'Sin conexión');
  assert.doesNotMatch(results[1].lastError || '', /SECRET_XYZ/);
  assert.equal(results[2].status, 'Error de configuración');
});

test('runFullConnectionDiagnostics never opens IPTV video streams and exports sanitized logs', async () => {
  const fetchedUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    fetchedUrls.push(url);
    return new Response(JSON.stringify({ name: 'Addon OK', resources: ['stream'] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const sources: SourceConfig[] = [
    {
      id: 'plex-1',
      name: 'Plex Casa',
      type: 'plex',
      enabled: true,
      createdAt: 0,
      status: 'ok',
      serverUrl: 'https://plex.example.local:32400',
      plexToken: 'PLEX_SUPER_SECRET_TOKEN',
      plexMovieCount: 10,
      plexSeriesCount: 2,
    },
    {
      id: 'iptv-1',
      name: 'IPTV España',
      type: 'iptv',
      enabled: true,
      createdAt: 0,
      status: 'ok',
      iptvMode: 'xtream',
      xtreamUser: 'miusuario',
      xtreamPass: 'MiPasswordIPTV99',
    },
    {
      id: 'st-1',
      name: 'Stremio OK',
      type: 'stremio',
      enabled: true,
      createdAt: 0,
      status: 'ok',
      manifestUrl: 'https://addon.example.com/manifest.json',
    },
  ];

  const channels: LiveChannel[] = [
    {
      id: 'ch-1',
      number: 1,
      name: 'La 1',
      playlistName: 'IPTV España',
      group: 'Generalistas',
      format: 'hls',
      quality: '1080p',
      logoColor: '#2563eb',
      isKidsFriendly: true,
      sourceId: 'iptv-1',
      streamUrl: 'http://iptv.example.com:8080/live/miusuario/MiPasswordIPTV99/101.ts',
    },
  ];

  const report = await runFullConnectionDiagnostics({
    sources,
    customMedia: [],
    customChannels: channels,
    epgCount: 42,
    tmdbApiKey: '',
    hasPlexAccount: true,
    fetchFn: mockFetch,
  });

  assert.ok(report.items.length >= 6);
  assert.ok(
    fetchedUrls.every((u) => !u.includes('/live/') && !u.includes('.ts') && !u.includes('.m3u8')),
    'Diagnostics must NEVER open IPTV live video streams'
  );

  const exportedLog = formatSanitizedDiagnosticsLog(report);
  assert.doesNotMatch(exportedLog, /PLEX_SUPER_SECRET_TOKEN/);
  assert.doesNotMatch(exportedLog, /MiPasswordIPTV99/);
  assert.match(exportedLog, /Informe de Diagnóstico/);
});

test('Codebase audit contracts: dead code removed, debounce, 15 Home rows, player diagnostics & Android hardening', () => {
  const root = process.cwd();

  // Dead code cleanup
  assert.equal(fs.existsSync(path.join(root, 'src/components/UpcomingView.tsx')), false);

  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  assert.doesNotMatch(appSrc, /import.*AuthGateScreen/);
  assert.match(appSrc, /startScreen/);
  assert.match(appSrc, /tvReminders/);

  // Hero 220ms focus debounce + performanceMode
  const heroSrc = fs.readFileSync(path.join(root, 'src/components/HeroBanner.tsx'), 'utf8');
  assert.match(heroSrc, /debouncedBackdropItem/);
  assert.match(heroSrc, /performanceMode/);

  // Home 15 customizable rows
  const storeSrc = fs.readFileSync(path.join(root, 'src/context/MediaStore.tsx'), 'utf8');
  const expectedRowKeys = [
    'continue_watching',
    'up_next',
    'recent_channels',
    'favorite_channels',
    'recent_movies',
    'recent_series',
    'plex_new',
    'iptv_new',
    'popular_movies',
    'popular_series',
    'documentaries',
    'top_rated',
    'collections',
    'because_you_watched',
    'mylist',
  ];
  for (const key of expectedRowKeys) {
    assert.ok(storeSrc.includes(`'${key}'`), `DEFAULT_HOME_ROW_ORDER should include ${key}`);
  }

  // Player diagnostics, sleep timer, subtitle styling, PiP
  const playerSrc = fs.readFileSync(path.join(root, 'src/components/VideoPlayerModal.tsx'), 'utf8');
  assert.match(playerSrc, /Información de reproducción/);
  assert.match(playerSrc, /Temporizador/);
  assert.match(playerSrc, /PictureInPicture|requestPictureInPicture/i);
  assert.match(playerSrc, /subtitleStyle/);

  // Android native hardening
  const proguardPath = path.join(root, 'android-native/app/proguard-rules.pro');
  assert.equal(fs.existsSync(proguardPath), true, 'proguard-rules.pro must exist for release builds');
  const proguardSrc = fs.readFileSync(proguardPath, 'utf8');
  assert.match(proguardSrc, /android\.util\.Log/);

  const netSecSrc = fs.readFileSync(
    path.join(root, 'android-native/app/src/main/res/xml/network_security_config.xml'),
    'utf8'
  );
  assert.match(netSecSrc, /cleartextTrafficPermitted="false"/);
  assert.match(netSecSrc, /plex\.tv/);
  assert.match(netSecSrc, /api\.themoviedb\.org/);

  const ktPlayerSrc = fs.readFileSync(
    path.join(root, 'android-native/app/src/main/java/com/omnistream/app/player/OmniPlayerController.kt'),
    'utf8'
  );
  assert.match(ktPlayerSrc, /enum class BufferProfile/);
  assert.match(ktPlayerSrc, /data class PlayerAnalyticsSnapshot/);
  assert.match(ktPlayerSrc, /DefaultLoadControl/);
});
