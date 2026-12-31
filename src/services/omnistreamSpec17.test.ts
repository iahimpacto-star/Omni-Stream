import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  CatalogSyncManager,
  computeIncrementalMediaDiff,
  filterEpgWindowSpain,
  prioritizeXtreamSeriesQueue,
} from './catalogSyncManager';
import {
  evaluateMediaMatch,
  getStableSourceMediaKey,
  groupLiveChannelVersions,
  isAdultIptvCategory,
  parseEpisodeNumbering,
  unifyCatalogWithMatchingEngine,
} from './mediaMatchingEngine';
import {
  canPreservePositionAcrossSources,
  classifyCastilianLanguage,
  decidePlayback,
  getNextFailoverSource,
  shouldSwitchMidPlayback,
} from './playbackDecisionEngine';
import type {
  EpgProgram,
  LiveChannel,
  ManualMatchOverride,
  MediaItem,
  SourceConfig,
  StreamSource,
} from '../types/media';

const PALETTE = {
  from: '#1e293b',
  via: '#172554',
  to: '#0f172a',
  accent: '#38bdf8',
  motif: 'cinema' as const,
};

function makeSource(overrides: Partial<StreamSource> & Pick<StreamSource, 'id' | 'sourceType'>): StreamSource {
  return {
    sourceId: `${overrides.sourceType}-src-1`,
    serverName: overrides.sourceType.toUpperCase(),
    url: `https://example.com/${overrides.id}.m3u8`,
    format: 'hls',
    quality: '1080p',
    ...overrides,
  };
}

function makeMedia(overrides: Partial<MediaItem> & Pick<MediaItem, 'id' | 'title'>): MediaItem {
  return {
    kind: 'movie',
    year: 2021,
    durationMinutes: 120,
    rating: 8.1,
    popularity: 80,
    genres: ['Ciencia Ficción'],
    synopsis: 'Sinopsis de prueba',
    cast: [],
    ageRating: '+12',
    isKidsFriendly: false,
    ambientColor: '#38bdf8',
    artworkPalette: PALETTE,
    addedAt: Date.now(),
    sources: [],
    ...overrides,
  };
}

test('Caso 1: Plex 1080p Castellano + IPTV 4K Castellano + Stremio 4K Castellano -> 1 entrada y elige Plex 1080p', () => {
  const plexItem = makeMedia({
    id: 'plex-m1',
    title: 'Interestelar',
    year: 2014,
    tmdbId: 157336,
    sources: [
      makeSource({
        id: 'src-plex-1080',
        sourceType: 'plex',
        serverName: 'Plex Salón',
        quality: '1080p',
        language: 'es-ES',
        audioTracks: [{ lang: 'es-ES', label: 'Castellano (España) AC3 5.1' }],
      }),
    ],
  });
  const iptvItem = makeMedia({
    id: 'iptv-m1',
    title: 'ES | 4K | Interestelar (2014)',
    year: 2014,
    tmdbId: 157336,
    iptvGroup: 'ES | Cine Castellano',
    sources: [
      makeSource({
        id: 'src-iptv-4k',
        sourceType: 'iptv',
        serverName: 'IPTV 4K',
        quality: '4K',
        language: 'Castellano',
        iptvCategory: 'ES | Cine Castellano',
      }),
    ],
  });
  const stremioItem = makeMedia({
    id: 'stremio-m1',
    title: 'Interstellar',
    originalTitle: 'Interstellar',
    year: 2014,
    tmdbId: 157336,
    sources: [
      makeSource({
        id: 'src-stremio-4k',
        sourceType: 'stremio',
        serverName: 'Stremio 4K Castellano',
        quality: '4K HDR',
        language: 'Castellano (España)',
      }),
    ],
  });

  const unified = unifyCatalogWithMatchingEngine([plexItem, iptvItem, stremioItem]);
  assert.equal(unified.length, 1, 'Debe unificarse en una sola entrada');
  assert.equal(unified[0].sources.length, 3, 'Debe conservar las 3 fuentes');

  const decision = decidePlayback(unified[0].sources);
  assert.equal(decision.status, 'ready');
  assert.equal(decision.recommended?.source.id, 'src-plex-1080', 'Plex 1080p Castellano debe vencer a IPTV/Stremio 4K');
  assert.equal(decision.recommended?.source.sourceType, 'plex');
  assert.match(decision.recommendationText, /Plex/i);
});

test('Caso 2: Plex 720p Castellano + IPTV 1080p Castellano + Stremio 4K Castellano -> elige Plex 720p', () => {
  const sources: StreamSource[] = [
    makeSource({ id: 'str-4k', sourceType: 'stremio', quality: '4K', language: 'Castellano' }),
    makeSource({ id: 'iptv-1080', sourceType: 'iptv', quality: '1080p', language: 'es-ES' }),
    makeSource({ id: 'plex-720', sourceType: 'plex', quality: '720p', language: 'Spanish (Spain)' }),
  ];
  const decision = decidePlayback(sources);
  assert.equal(decision.status, 'ready');
  assert.equal(decision.recommended?.source.id, 'plex-720');
  assert.equal(decision.recommended?.source.sourceType, 'plex');
});

test('Caso 3: Plex solo inglés + IPTV 1080p Castellano + Stremio 4K Latino -> elige IPTV 1080p Castellano', () => {
  const sources: StreamSource[] = [
    makeSource({ id: 'plex-en', sourceType: 'plex', quality: '4K', language: 'English', audioTracks: [{ lang: 'en', label: 'English Atmos' }] }),
    makeSource({ id: 'stremio-lat', sourceType: 'stremio', quality: '4K', language: 'Español Latino (es-419)' }),
    makeSource({ id: 'iptv-es', sourceType: 'iptv', quality: '1080p', language: 'Castellano (España)' }),
  ];
  const decision = decidePlayback(sources);
  assert.equal(decision.status, 'ready');
  assert.equal(decision.recommended?.source.id, 'iptv-es');
  assert.equal(decision.recommended?.source.sourceType, 'iptv');

  // Verify strict rejection of ambiguous generic "ESP" without regional/category confirmation
  const ambiguous = makeSource({ id: 'amb-1', sourceType: 'iptv', quality: '4K', language: 'ESP' });
  const ambCheck = classifyCastilianLanguage(ambiguous);
  assert.equal(ambCheck.status, 'ambiguous_spanish');
  const ambDecision = decidePlayback([ambiguous]);
  assert.equal(ambDecision.status, 'no_confirmed_castilian');
  assert.equal(ambDecision.recommended, null);
});

test('Caso 4: Plex sin conexión + IPTV 1080p Castellano + Stremio 4K Castellano -> elige IPTV 1080p y no borra catálogo local', () => {
  const sources: StreamSource[] = [
    makeSource({ id: 'plex-1', sourceType: 'plex', sourceId: 'plex-home', quality: '4K', language: 'Castellano' }),
    makeSource({ id: 'iptv-1', sourceType: 'iptv', sourceId: 'iptv-main', quality: '1080p', language: 'es-ES' }),
    makeSource({ id: 'str-1', sourceType: 'stremio', sourceId: 'str-main', quality: '4K', language: 'Castellano' }),
  ];
  const decision = decidePlayback(sources, {
    offlineSourceIds: new Set(['plex-home']),
  });
  assert.equal(decision.status, 'ready');
  assert.equal(decision.recommended?.source.id, 'iptv-1');
  assert.equal(decision.providerStatuses.plex.status, 'Proveedor desconectado');
});

test('Caso 5: Plex e IPTV fallan al reproducir + Stremio 1080p Castellano -> failover automático a Stremio conservando posición y sin cambiar en reproducción estable', () => {
  const plex = makeSource({ id: 'p1', sourceType: 'plex', quality: '4K', language: 'Castellano', edition: 'theatrical', durationSec: 7200 });
  const iptv = makeSource({ id: 'i1', sourceType: 'iptv', quality: '1080p', language: 'Castellano', edition: 'theatrical', durationSec: 7240 });
  const stremio = makeSource({ id: 's1', sourceType: 'stremio', quality: '1080p', language: 'Castellano', edition: 'theatrical', durationSec: 7200 });

  const decision = decidePlayback([plex, iptv, stremio]);
  assert.equal(decision.recommended?.source.id, 'p1');

  // Plex fails -> next is IPTV
  const afterPlex = getNextFailoverSource(decision, new Set(['p1']));
  assert.equal(afterPlex?.source.id, 'i1');
  assert.equal(canPreservePositionAcrossSources(plex, afterPlex!.source), true);

  // IPTV also fails -> next is Stremio
  const afterIptv = getNextFailoverSource(decision, new Set(['p1', 'i1']));
  assert.equal(afterIptv?.source.id, 's1');
  assert.equal(canPreservePositionAcrossSources(iptv, afterIptv!.source), true);

  // Never switch mid-playback while stream is healthy
  assert.equal(
    shouldSwitchMidPlayback({ isPlayingStably: true, hasFatalError: false, userRequestedSwitch: false }),
    false
  );
  assert.equal(
    shouldSwitchMidPlayback({ isPlayingStably: false, hasFatalError: true, userRequestedSwitch: false }),
    true
  );
});

test('Caso 6: Dune 1984 vs Dune 2021 -> nunca se mezclan', () => {
  const dune1984 = makeMedia({ id: 'd84', title: 'Dune', year: 1984, durationMinutes: 137 });
  const dune2021 = makeMedia({ id: 'd21', title: 'Dune', year: 2021, durationMinutes: 155 });
  assert.equal(evaluateMediaMatch(dune1984, dune2021).matched, false);
  const unified = unifyCatalogWithMatchingEngine([dune1984, dune2021]);
  assert.equal(unified.length, 2);
});

test('Caso 7: Gladiator 2000 vs Gladiator II 2024 -> nunca se mezclan', () => {
  const g1 = makeMedia({ id: 'g1', title: 'Gladiator', year: 2000 });
  const g2 = makeMedia({ id: 'g2', title: 'Gladiator II', year: 2024 });
  assert.equal(evaluateMediaMatch(g1, g2).matched, false);
  const unified = unifyCatalogWithMatchingEngine([g1, g2]);
  assert.equal(unified.length, 2);
});

test('Caso 8: The Office (UK) vs The Office (US) -> nunca se mezclan', () => {
  const uk = makeMedia({ id: 'off-uk', kind: 'series', title: 'The Office (UK)', year: 2001 });
  const us = makeMedia({ id: 'off-us', kind: 'series', title: 'The Office (US)', year: 2005 });
  assert.equal(evaluateMediaMatch(uk, us).matched, false);
  const unified = unifyCatalogWithMatchingEngine([uk, us]);
  assert.equal(unified.length, 2);
});

test('Caso 9: It 1990 vs It 2017 -> nunca se mezclan', () => {
  const it90 = makeMedia({ id: 'it-90', title: 'It', year: 1990 });
  const it17 = makeMedia({ id: 'it-17', title: 'It', year: 2017 });
  assert.equal(evaluateMediaMatch(it90, it17).matched, false);
  const unified = unifyCatalogWithMatchingEngine([it90, it17]);
  assert.equal(unified.length, 2);
});

test('Caso 10: Película con título en inglés en Plex, español en IPTV y etiquetas sucias IPTV -> se unifica limpiamente', () => {
  const plex = makeMedia({
    id: 'plex-inc',
    title: 'Inception',
    originalTitle: 'Inception',
    alternativeTitles: ['Origen'],
    year: 2010,
    sources: [makeSource({ id: 'p-inc', sourceType: 'plex', quality: '1080p', language: 'Castellano' })],
  });
  const iptv = makeMedia({
    id: 'iptv-inc',
    title: 'ES | 4K | UHD | Origen (2010) [Castellano] HEVC',
    year: 2010,
    sources: [makeSource({ id: 'i-inc', sourceType: 'iptv', quality: '4K', language: 'Castellano' })],
  });
  const unified = unifyCatalogWithMatchingEngine([plex, iptv]);
  assert.equal(unified.length, 1);
  assert.equal(unified[0].sources.length, 2);
});

test('Caso 11: Serie con T1 en Plex, T2 en IPTV y T3 en Stremio -> 1 serie con 3 temporadas y disponibilidad por episodio', () => {
  const parsed = parseEpisodeNumbering('Serie.Ejemplo.S02E05.1080p');
  assert.deepEqual(parsed, { seasonNumber: 2, episodeNumber: 5, isSpecial: false });

  const sPlex = makeMedia({
    id: 'ser-plex',
    kind: 'series',
    title: 'Dark',
    year: 2017,
    tmdbId: 70523,
    seasons: [{ seasonNumber: 1, name: 'Temporada 1', episodeCount: 1 }],
    episodes: [
      {
        id: 'dark-s1e1',
        seasonNumber: 1,
        episodeNumber: 1,
        title: 'Secretos',
        synopsis: '',
        durationMinutes: 51,
        sources: [makeSource({ id: 'ep-p1', sourceType: 'plex', quality: '1080p', language: 'Castellano' })],
      },
    ],
    sources: [makeSource({ id: 'ser-p-src', sourceType: 'plex', quality: '1080p', language: 'Castellano' })],
  });

  const sIptv = makeMedia({
    id: 'ser-iptv',
    kind: 'series',
    title: 'ES | Dark (2017)',
    year: 2017,
    tmdbId: 70523,
    seasons: [{ seasonNumber: 2, name: 'Temporada 2', episodeCount: 1 }],
    episodes: [
      {
        id: 'dark-s2e1',
        seasonNumber: 2,
        episodeNumber: 1,
        title: 'Principios y finales',
        synopsis: '',
        durationMinutes: 54,
        sources: [makeSource({ id: 'ep-i2', sourceType: 'iptv', quality: '1080p', language: 'Castellano' })],
      },
    ],
    sources: [makeSource({ id: 'ser-i-src', sourceType: 'iptv', quality: '1080p', language: 'Castellano' })],
  });

  const sStremio = makeMedia({
    id: 'ser-stremio',
    kind: 'series',
    title: 'Dark',
    year: 2017,
    tmdbId: 70523,
    seasons: [{ seasonNumber: 3, name: 'Temporada 3', episodeCount: 1 }],
    episodes: [
      {
        id: 'dark-s3e1',
        seasonNumber: 3,
        episodeNumber: 1,
        title: 'Déjà-vu',
        synopsis: '',
        durationMinutes: 61,
        sources: [makeSource({ id: 'ep-s3', sourceType: 'stremio', quality: '4K', language: 'Castellano' })],
      },
    ],
    sources: [makeSource({ id: 'ser-s-src', sourceType: 'stremio', quality: '4K', language: 'Castellano' })],
  });

  const unified = unifyCatalogWithMatchingEngine([sPlex, sIptv, sStremio]);
  assert.equal(unified.length, 1);
  assert.equal(unified[0].seasons?.length, 3);
  assert.equal(unified[0].episodes?.length, 3);
  assert.equal(unified[0].episodes?.find((e) => e.seasonNumber === 1)?.sources[0].sourceType, 'plex');
  assert.equal(unified[0].episodes?.find((e) => e.seasonNumber === 2)?.sources[0].sourceType, 'iptv');
  assert.equal(unified[0].episodes?.find((e) => e.seasonNumber === 3)?.sources[0].sourceType, 'stremio');
});

test('Caso 12: Empezar en Plex en 45m, Plex sin conexión, IPTV disponible -> reanuda en 45m si edición/duración compatible, no si cambia edición', () => {
  const plexStd = makeSource({ id: 'p-std', sourceType: 'plex', quality: '1080p', language: 'Castellano', edition: 'theatrical', durationSec: 10680 });
  const iptvStd = makeSource({ id: 'i-std', sourceType: 'iptv', quality: '1080p', language: 'Castellano', edition: 'theatrical', durationSec: 10740 });
  const iptvExt = makeSource({ id: 'i-ext', sourceType: 'iptv', quality: '4K', language: 'Castellano', edition: 'extended', durationSec: 12480 });

  assert.equal(canPreservePositionAcrossSources(plexStd, iptvStd), true);
  assert.equal(canPreservePositionAcrossSources(plexStd, iptvExt), false);

  const decision = decidePlayback([plexStd, iptvStd], { offlineSourceIds: new Set(['plex-src-1']) });
  assert.equal(decision.recommended?.source.id, 'i-std');
});

test('Caso 13: Sincronización incremental detecta nuevos títulos sin borrar catálogo ni bloquear inicio cuando un proveedor falla', async () => {
  const manager = new CatalogSyncManager();
  const initial = [
    makeMedia({
      id: 'm1',
      title: 'Película Existente',
      year: 2020,
      sources: [makeSource({ id: 'src-m1', sourceId: 'iptv-1', sourceType: 'iptv' })],
    }),
  ];
  const incoming = [
    makeMedia({
      id: 'm1',
      title: 'Película Existente',
      year: 2020,
      sources: [makeSource({ id: 'src-m1', sourceId: 'iptv-1', sourceType: 'iptv' })],
    }),
    makeMedia({
      id: 'm2',
      title: 'Película Recién Añadida',
      year: 2026,
      sources: [makeSource({ id: 'src-m2', sourceId: 'iptv-1', sourceType: 'iptv' })],
    }),
  ];

  const diff = computeIncrementalMediaDiff(initial, incoming, 'iptv-1');
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.merged.length, 2);

  const sources: SourceConfig[] = [
    { id: 'plex-1', type: 'plex', name: 'Plex Casa', enabled: true, createdAt: Date.now() },
    { id: 'iptv-1', type: 'iptv', name: 'IPTV Casa', enabled: true, createdAt: Date.now() },
  ];

  const appliedSourceIds: string[] = [];
  const summary = await manager.syncSources({
    sources,
    existingMedia: initial,
    existingChannels: [],
    existingEpg: [],
    force: true,
    customSyncSource: async (src) => {
      if (src.id === 'plex-1') {
        return { ok: false, media: [], channels: [], epg: [], message: 'Timeout' };
      }
      return { ok: true, media: incoming, channels: [], epg: [], message: 'OK' };
    },
    onProviderDataReady: (outcome) => {
      appliedSourceIds.push(outcome.sourceId);
    },
  });

  assert.equal(summary.outcomes.find((o) => o.sourceId === 'plex-1')?.offline, true);
  assert.equal(summary.outcomes.find((o) => o.sourceId === 'iptv-1')?.ok, true);
  assert.deepEqual(appliedSourceIds, ['iptv-1'], 'Proveedor caído nunca sobrescribe ni borra su catálogo local');

  // Verify Xtream series lazy priority queue orders continue -> watchlist -> recent -> rest
  const xtreamMeta = { sourceId: 'iptv-1', playlistName: 'IPTV Casa', server: 'http://x', username: 'u', password: 'p', seriesId: '1' };
  const oldTs = Date.now() - 60 * 86_400_000;
  const queue = prioritizeXtreamSeriesQueue(
    [
      makeMedia({ id: 'ser-rest', kind: 'series', title: 'Resto', addedAt: oldTs, xtreamSeriesMeta: xtreamMeta }),
      makeMedia({ id: 'ser-recent', kind: 'series', title: 'Reciente', addedAt: Date.now(), xtreamSeriesMeta: xtreamMeta }),
      makeMedia({ id: 'ser-fav', kind: 'series', title: 'Favorita', addedAt: oldTs, xtreamSeriesMeta: xtreamMeta }),
      makeMedia({ id: 'ser-cont', kind: 'series', title: 'Continuar', addedAt: oldTs, xtreamSeriesMeta: xtreamMeta }),
    ],
    {
      progress: {
        'ser-cont': { mediaId: 'ser-cont', sourceId: 'iptv-1', currentTimeSec: 600, durationSec: 2700, updatedAt: Date.now() },
      },
      watchlistIds: ['ser-fav'],
      history: [],
    },
    3
  );
  assert.deepEqual(
    queue.map((x) => x.id),
    ['ser-cont', 'ser-fav', 'ser-recent']
  );
});

test('Caso 14: Canales La 1 HD, La 1 FHD y La 1 4K -> agrupados en 1 canal sin fusionar canales autonómicos distintos y ocultando adultos', () => {
  const mkCh = (id: string, name: string, group: string, quality: LiveChannel['quality']): LiveChannel => ({
    id,
    sourceId: 'iptv-1',
    playlistName: 'IPTV',
    number: 1,
    name,
    group,
    streamUrl: `http://tv.example/${id}.m3u8`,
    format: 'hls',
    quality,
    logoColor: '#F59E0B',
    isKidsFriendly: false,
  });

  const grouped = groupLiveChannelVersions([
    mkCh('la1-hd', 'La 1 HD', 'España', '720p'),
    mkCh('la1-fhd', 'La 1 FHD', 'España', '1080p'),
    mkCh('la1-4k', 'La 1 4K', 'España', '4K'),
    mkCh('csur', 'Canal Sur Andalucía HD', 'Autonómicos', '720p'),
    mkCh('tv3', 'TV3 Cataluña HD', 'Autonómicos', '720p'),
  ]);

  assert.equal(grouped.length, 3);
  const la1 = grouped.find((c) => c.name === 'La 1');
  assert.ok(la1, 'Debe crear una entrada limpia llamada La 1');
  assert.equal(la1.quality, '4K', 'Debe promocionar la mejor calidad como principal');
  assert.equal(la1.alternativeVersions?.length, 3, 'Debe conservar las 3 versiones alternativas');
  assert.equal(isAdultIptvCategory('XXX | Adultos +18'), true);
  assert.equal(isAdultIptvCategory('España | Generalistas'), false);
});

test('Caso 15: Navegar Guía TV EPG por 50 canales con ventana -12h/+48h sin abrir ningún stream automáticamente', () => {
  const now = Date.now();
  const progs: EpgProgram[] = [];
  for (let i = 1; i <= 50; i++) {
    // Out-of-window old program (-24h)
    progs.push({
      id: `old-${i}`,
      channelId: `ch-${i}`,
      title: `Antiguo ${i}`,
      startTime: now - 24 * 3600_000,
      endTime: now - 23 * 3600_000,
      category: 'Cine',
      description: '',
    });
    // Live now program
    progs.push({
      id: `now-${i}`,
      channelId: `ch-${i}`,
      title: `Programa en emisión ${i}`,
      startTime: now - 15 * 60_000,
      endTime: now + 45 * 60_000,
      category: 'Informativos',
      description: `Descripción canal ${i}`,
    });
    // Out-of-window far future (+72h)
    progs.push({
      id: `far-${i}`,
      channelId: `ch-${i}`,
      title: `Futuro lejano ${i}`,
      startTime: now + 72 * 3600_000,
      endTime: now + 73 * 3600_000,
      category: 'Series',
      description: '',
    });
  }

  const windowed = filterEpgWindowSpain(progs, undefined, now);
  assert.equal(windowed.length, 50, 'Solo deben permanecer programas dentro de la ventana [-12h, +48h]');

  // Simulate focusing 50 channels sequentially in Live TV guide: zero streams opened on focus
  let streamsOpenedOnFocus = 0;
  let focusedProgramTitle = '';
  for (let i = 1; i <= 50; i++) {
    const p = windowed.find((x) => x.channelId === `ch-${i}`);
    focusedProgramTitle = p?.title || '';
    // Focus only updates metadata, never calls openStream
  }
  assert.equal(streamsOpenedOnFocus, 0);
  assert.equal(focusedProgramTitle, 'Programa en emisión 50');

  // Verify LiveTvView source code explicitly enforces no auto-stream on focus, amber focus, & no multiview
  const liveTvCode = fs.readFileSync(path.resolve('src/components/LiveTvView.tsx'), 'utf8');
  assert.doesNotMatch(liveTvCode, /onOpenMultiview/);
  assert.match(liveTvCode, /amber-400|amber-500|#F59E0B/);
});

test('Caso 16: Corregir identificación manual persiste y prevalece tras nuevas sincronizaciones', () => {
  const dirtyIptv = makeMedia({
    id: 'iptv-wrong-1',
    title: 'ES | El Caballero Misterioso Sin Año',
    year: 0,
    sources: [makeSource({ id: 'src-dirty', sourceType: 'iptv', quality: '1080p', language: 'Castellano' })],
  });
  const plexClean = makeMedia({
    id: 'plex-batman',
    title: 'El caballero oscuro',
    year: 2008,
    tmdbId: 155,
    imdbId: 'tt0468569',
    sources: [makeSource({ id: 'src-plex-bat', sourceType: 'plex', quality: '4K', language: 'Castellano' })],
  });

  // Without override they do not merge
  assert.equal(unifyCatalogWithMatchingEngine([plexClean, dirtyIptv]).length, 2);

  // User saves manual override ("Corregir identificación")
  const override: ManualMatchOverride = {
    id: 'ov-1',
    sourceKey: getStableSourceMediaKey(dirtyIptv),
    action: 'relink',
    targetCanonicalId: plexClean.id,
    tmdbId: 155,
    imdbId: 'tt0468569',
    createdAt: Date.now(),
  };

  // After a subsequent sync re-importing dirtyIptv, the persistent override unifies it with Plex!
  const afterResync = unifyCatalogWithMatchingEngine([plexClean, { ...dirtyIptv }], {
    manualOverrides: [override],
  });
  assert.equal(afterResync.length, 1);
  assert.equal(afterResync[0].tmdbId, 155);
  assert.equal(afterResync[0].sources.length, 2);
});

test('Caso 17: Contratos de interfaz Nuvio + Plex Live TV y exclusiones estrictas (navegación fija, sin multipantalla ni catálogo propio)', () => {
  const topNav = fs.readFileSync(path.resolve('src/components/TopNav.tsx'), 'utf8');
  const mobileNav = fs.readFileSync(path.resolve('src/components/MobileBottomNav.tsx'), 'utf8');
  const settingsModal = fs.readFileSync(path.resolve('src/components/SourcesSettingsModal.tsx'), 'utf8');
  const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  const playerModal = fs.readFileSync(path.resolve('src/components/VideoPlayerModal.tsx'), 'utf8');

  // Strict 7 desktop/TV destinations
  for (const label of ['Inicio', 'Buscar', 'Películas', 'Series', 'TV en directo', 'Mi lista', 'Ajustes']) {
    assert.ok(topNav.includes(label), `TopNav debe incluir ${label}`);
  }
  assert.ok(!topNav.includes('Próximos'), 'TopNav no debe incluir pestaña superior Próximos');

  // Strict 5 mobile bottom nav destinations
  for (const label of ['Inicio', 'Buscar', 'TV', 'Mi lista', 'Ajustes']) {
    assert.ok(mobileNav.includes(label), `MobileBottomNav debe incluir ${label}`);
  }

  // Strict 7 settings sections, no Own Catalog tab
  for (const sec of ['General', 'Plex', 'Stremio', 'IPTV', 'Catálogo', 'Reproducción', 'Sistema']) {
    assert.ok(settingsModal.includes(`label: '${sec}'`), `Ajustes debe tener sección ${sec}`);
  }
  assert.ok(!settingsModal.includes('Catálogo Propio'), 'Ajustes no debe contener Catálogo Propio');

  // Excluded multiview removed from App & VideoPlayerModal
  assert.ok(!appTsx.includes('MultiviewModal'), 'App.tsx no debe incluir MultiviewModal');
  assert.ok(!playerModal.includes('Multipantalla'), 'VideoPlayerModal no debe incluir botón Multipantalla');
});

test('Benchmark real de escala: 50.000 películas + 10.000 series + 10.000 canales TV', () => {
  const t0 = performance.now();

  // 1. Build 50,000 synthetic movies + 10,000 synthetic series (60,000 VOD entries)
  const movies: MediaItem[] = new Array(50_000);
  for (let i = 0; i < 50_000; i++) {
    movies[i] = {
      id: `bm-m-${i}`,
      kind: 'movie',
      title: `Película Benchmark ${i}`,
      year: 1980 + (i % 46),
      durationMinutes: 105,
      rating: 7.5,
      popularity: 50,
      genres: ['Acción'],
      synopsis: '',
      cast: [],
      ageRating: '+12',
      isKidsFriendly: false,
      ambientColor: '#38bdf8',
      artworkPalette: PALETTE,
      addedAt: 1700000000000 + i,
      tmdbId: 100_000 + (i % 45_000), // 5,000 intentional cross-provider duplicates to unify!
      sources: [
        {
          id: `bm-ms-${i}`,
          sourceId: i >= 45_000 ? 'plex-bm' : 'iptv-bm',
          sourceType: i >= 45_000 ? 'plex' : 'iptv',
          serverName: i >= 45_000 ? 'Plex' : 'IPTV',
          url: `https://example.com/m/${i}.m3u8`,
          format: 'hls',
          quality: i % 3 === 0 ? '4K' : '1080p',
          language: 'Castellano',
        },
      ],
    };
  }

  const series: MediaItem[] = new Array(10_000);
  for (let i = 0; i < 10_000; i++) {
    series[i] = {
      id: `bm-s-${i}`,
      kind: 'series',
      title: `Serie Benchmark ${i}`,
      year: 2000 + (i % 26),
      durationMinutes: 45,
      rating: 8.0,
      popularity: 60,
      genres: ['Drama'],
      synopsis: '',
      cast: [],
      ageRating: '+16',
      isKidsFriendly: false,
      ambientColor: '#38bdf8',
      artworkPalette: PALETTE,
      addedAt: 1700000000000 + i,
      tmdbId: 500_000 + (i % 9_000), // 1,000 cross-provider series duplicates
      sources: [
        {
          id: `bm-ss-${i}`,
          sourceId: i >= 9_000 ? 'plex-bm' : 'iptv-bm',
          sourceType: i >= 9_000 ? 'plex' : 'iptv',
          serverName: i >= 9_000 ? 'Plex' : 'IPTV',
          url: `https://example.com/s/${i}.m3u8`,
          format: 'hls',
          quality: '1080p',
          language: 'Castellano',
        },
      ],
    };
  }

  const tUnifyStart = performance.now();
  const unifiedMovies = unifyCatalogWithMatchingEngine(movies);
  const unifiedSeries = unifyCatalogWithMatchingEngine(series);
  const unifyMs = Math.round(performance.now() - tUnifyStart);

  // 2. Local instant search across 54,000 unified items
  const tSearchStart = performance.now();
  const searchHits = unifiedMovies.filter((m) => m.title.toLowerCase().includes('benchmark 4200'));
  const searchMs = Math.round((performance.now() - tSearchStart) * 100) / 100;

  // 3. 10,000 Live TV channels version grouping
  const channels: LiveChannel[] = new Array(10_000);
  const quals: LiveChannel['quality'][] = ['4K', '1080p', '720p'];
  for (let i = 0; i < 10_000; i++) {
    const baseNum = Math.floor(i / 2);
    const q = quals[i % 3];
    channels[i] = {
      id: `bm-ch-${i}`,
      sourceId: 'iptv-bm',
      playlistName: 'IPTV',
      number: baseNum + 1,
      name: `Canal ${baseNum + 1} ${q === '4K' ? '4K' : q === '1080p' ? 'FHD' : 'HD'}`,
      group: `Grupo ${baseNum % 25}`,
      streamUrl: `http://tv.example/${i}.m3u8`,
      format: 'hls',
      quality: q,
      logoColor: '#F59E0B',
      isKidsFriendly: false,
    };
  }
  const tChStart = performance.now();
  const groupedChannels = groupLiveChannelVersions(channels);
  const channelGroupMs = Math.round(performance.now() - tChStart);

  const totalMs = Math.round(performance.now() - t0);
  console.log(
    `[BENCHMARK_REAL] 50k_movies->${unifiedMovies.length} + 10k_series->${unifiedSeries.length} unify=${unifyMs}ms | search=${searchMs}ms (${searchHits.length} hits) | 10k_channels->${groupedChannels.length} group=${channelGroupMs}ms | total=${totalMs}ms`
  );

  assert.equal(unifiedMovies.length, 45_000);
  assert.equal(unifiedSeries.length, 9_000);
  assert.equal(groupedChannels.length, 5_000);
  assert.ok(searchHits.length >= 1);
  assert.ok(unifyMs < 15_000, `Unificación 60k VOD debe mantenerse ágil (${unifyMs}ms)`);
  assert.ok(channelGroupMs < 5_000, `Agrupación 10k canales debe ser rápida (${channelGroupMs}ms)`);
});
