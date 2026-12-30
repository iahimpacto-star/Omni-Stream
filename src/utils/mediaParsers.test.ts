import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeVirtualRange,
  detectIptvGroupsSummary,
  filterActiveEpgWindow,
  filterAndSortMedia,
  fuseMediaItems,
  normalizeIptvTitle,
  parseCatalogImport,
  parseM3UContent,
  parseM3UContentAsync,
  parseXmltvEpg,
  parseXmltvEpgAsync,
  rankSourcesByPriority,
  reorderList,
  resolveLiveChannels,
  validateBackupPayload,
} from './mediaParsers';
import type { EpgProgram, LiveChannel, MediaItem, StreamSource } from '../types/media';

test('parseM3UContent classifies live channels, VOD movies, and VOD series automatically', () => {
  const sampleM3U = `#EXTM3U
#EXTINF:-1 tvg-id="cine1" tvg-chno="12" tvg-logo="https://example.com/logo.png" group-title="Cine" catchup="default",Cine Estrenos HD
https://stream.example.com/live/cine1.m3u8
#EXTINF:-1 group-title="VOD Películas",Horizontes de Orión (2025) 4K
https://stream.example.com/movie/orion.mp4
#EXTINF:-1 group-title="VOD Series",Sombras de Kioto S01E01 - Lluvia Nocturna
https://stream.example.com/series/kioto-s01e01.m3u8
#EXTINF:-1 group-title="VOD Series",Sombras de Kioto S01E02 - El Archivo
https://stream.example.com/series/kioto-s01e02.m3u8`;

  const parsed = parseM3UContent(sampleM3U, 'src-iptv-1', 'Mi IPTV');
  assert.equal(parsed.channels.length, 1);
  assert.equal(parsed.channels[0].number, 12);
  assert.equal(parsed.channels[0].hasCatchup, true);
  assert.equal(parsed.movies.length, 1);
  assert.equal(parsed.movies[0].title, 'Horizontes de Orión');
  assert.equal(parsed.movies[0].year, 2025);
  assert.equal(parsed.movies[0].sources[0].quality, '4K');
  assert.equal(parsed.series.length, 1);
  assert.equal(parsed.series[0].episodes?.length, 2);
  assert.equal(parsed.series[0].episodes?.[1].episodeNumber, 2);
});

test('fuseMediaItems merges duplicate titles across Plex and IPTV into one card sorted by quality', () => {
  const basePalette = { from: '#111', via: '#222', to: '#000', accent: '#fff', motif: 'orbit' as const };
  const plexMovie: MediaItem = {
    id: 'plex-1',
    kind: 'movie',
    title: 'Horizontes de Orión',
    year: 2025,
    durationMinutes: 138,
    rating: 8.9,
    popularity: 95,
    genres: ['Ciencia Ficción'],
    synopsis: 'Sinopsis completa desde Plex.',
    cast: ['Elena Vargas'],
    ageRating: '+12',
    isKidsFriendly: false,
    ambientColor: '#f59e0b',
    artworkPalette: basePalette,
    addedAt: 2000,
    sources: [
      {
        id: 's1',
        sourceId: 'plex-home',
        sourceType: 'plex',
        serverName: 'Plex Salón',
        url: 'https://example.com/orion-4k.m3u8',
        format: 'hls',
        quality: '4K HDR',
      },
    ],
  };

  const iptvMovie: MediaItem = {
    ...plexMovie,
    id: 'iptv-1',
    title: 'Horizontes de Orion', // without accent
    genres: ['Aventura'],
    synopsis: 'Corta.',
    sources: [
      {
        id: 's2',
        sourceId: 'iptv-vod',
        sourceType: 'iptv',
        serverName: 'IPTV Premium',
        url: 'https://example.com/orion-1080.mp4',
        format: 'mp4',
        quality: '1080p',
      },
    ],
  };

  const fused = fuseMediaItems([iptvMovie, plexMovie]);
  assert.equal(fused.length, 1);
  assert.equal(fused[0].sources.length, 2);
  assert.equal(fused[0].sources[0].quality, '4K HDR');
  assert.equal(fused[0].genres.includes('Ciencia Ficción'), true);
  assert.equal(fused[0].genres.includes('Aventura'), true);
});

test('parseXmltvEpg parses programmes and applies timezone hour offset', () => {
  const xml = `<tv>
    <programme start="20261229100000 +0000" stop="20261229110000 +0000" channel="ch1">
      <title>Noticias Mañana</title>
      <desc>Resumen informativo.</desc>
      <category>Noticias</category>
    </programme>
  </tv>`;
  const base = parseXmltvEpg(xml, 0);
  const shifted = parseXmltvEpg(xml, 2);
  assert.equal(base.length, 1);
  assert.equal(base[0].title, 'Noticias Mañana');
  assert.equal(shifted[0].startTime - base[0].startTime, 2 * 3_600_000);
});

test('parseCatalogImport supports CSV and JSON formats', () => {
  const csv = `title,kind,year,genre,quality,url
El Faro,movie,2024,Drama,4K,https://example.com/faro.mp4`;
  const csvItems = parseCatalogImport(csv, 'cat-1', 'Catálogo Propio');
  assert.equal(csvItems.length, 1);
  assert.equal(csvItems[0].title, 'El Faro');
  assert.equal(csvItems[0].sources[0].quality, '4K');

  const json = JSON.stringify([{ title: 'Norte', kind: 'series', year: 2025, url: 'https://example.com/norte.m3u8' }]);
  const jsonItems = parseCatalogImport(json, 'cat-1', 'Catálogo Propio');
  assert.equal(jsonItems.length, 1);
  assert.equal(jsonItems[0].kind, 'series');
});

test('filterAndSortMedia enforces kids profile, source, status and sorting', () => {
  const palette = { from: '#111', via: '#222', to: '#000', accent: '#fff', motif: 'cinema' as const };
  const items: MediaItem[] = [
    {
      id: 'm1',
      kind: 'movie',
      title: 'Aventura Polar',
      year: 2024,
      durationMinutes: 95,
      rating: 8.2,
      popularity: 80,
      genres: ['Familia'],
      synopsis: 'Para todos',
      cast: [],
      ageRating: 'TP',
      isKidsFriendly: true,
      ambientColor: '#38bdf8',
      artworkPalette: palette,
      addedAt: 1000,
      sources: [{ id: 's1', sourceId: 'p1', sourceType: 'plex', serverName: 'Plex', url: 'https://x/1.mp4', format: 'mp4', quality: '4K' }],
    },
    {
      id: 'm2',
      kind: 'movie',
      title: 'Noir Nocturno',
      year: 2025,
      durationMinutes: 130,
      rating: 9.1,
      popularity: 92,
      genres: ['Thriller'],
      synopsis: 'Adultos',
      cast: [],
      ageRating: '+16',
      isKidsFriendly: false,
      ambientColor: '#f59e0b',
      artworkPalette: palette,
      addedAt: 2000,
      sources: [{ id: 's2', sourceId: 'st1', sourceType: 'stremio', serverName: 'Stremio', url: 'https://x/2.mp4', format: 'mp4', quality: '1080p' }],
    },
  ];

  const kidsOnly = filterAndSortMedia(
    items,
    {
      sourceType: 'all',
      genre: 'all',
      year: 'all',
      quality: 'all',
      status: 'all',
      collectionId: 'all',
      search: '',
      sortBy: 'rating_desc',
      isKidsProfile: true,
    },
    [],
    {}
  );
  assert.equal(kidsOnly.length, 1);
  assert.equal(kidsOnly[0].id, 'm1');
});

test('resolveLiveChannels applies ordering, renaming, hiding, deduplication and reorderList', () => {
  const chs: LiveChannel[] = [
    { id: 'c1', sourceId: 'd', playlistName: 'Demo', number: 1, name: 'Cine Plus', group: 'Cine', logoColor: '#f59e0b', streamUrl: 'https://a/1.m3u8', format: 'hls', quality: '4K', isKidsFriendly: false },
    { id: 'c2', sourceId: 'd', playlistName: 'Demo', number: 2, name: 'Deportes 1', group: 'Deportes', logoColor: '#10b981', streamUrl: 'https://a/2.m3u8', format: 'hls', quality: '1080p', isKidsFriendly: true },
    { id: 'c3', sourceId: 'd', playlistName: 'Demo', number: 3, name: 'Cine Plus', group: 'Cine', logoColor: '#f59e0b', streamUrl: 'https://a/3.m3u8', format: 'hls', quality: '720p', isKidsFriendly: false },
  ];

  const resolved = resolveLiveChannels(chs, {
    channelOrder: ['c2', 'c1', 'c3'],
    channelCustomizations: { c2: { customName: 'Deportes HD', customNumber: 10 } },
    groupCustomizations: {},
    sortMode: 'default',
    hideDuplicates: true,
  });

  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].id, 'c2');
  assert.equal(resolved[0].effectiveName, 'Deportes HD');
  assert.equal(resolved[0].effectiveNumber, 10);

  assert.deepEqual(reorderList(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
});

test('validateBackupPayload rejects malformed JSON and accepts valid state', () => {
  assert.equal(validateBackupPayload('{invalid').ok, false);
  assert.equal(validateBackupPayload('{"foo":1}').ok, false);
  const valid = validateBackupPayload(JSON.stringify({ settings: {}, profiles: [], sources: [] }));
  assert.equal(valid.ok, true);
});

test('normalizeIptvTitle strips technical prefixes and extracts quality, language, codec and year', () => {
  const ch = normalizeIptvTitle('ES | FHD Cine Clásico [HEVC]');
  assert.equal(ch.cleanTitle, 'Cine Clásico');
  assert.equal(ch.language, 'ES');
  assert.equal(ch.quality, '1080p');
  assert.equal(ch.codec, 'HEVC');

  const vod = normalizeIptvTitle('ES | |VOD| El Viaje Estelar (2025) 4K HDR [H.265]');
  assert.equal(vod.cleanTitle, 'El Viaje Estelar');
  assert.equal(vod.language, 'ES');
  assert.equal(vod.quality, '4K HDR');
  assert.equal(vod.codec, 'HEVC');
  assert.equal(vod.year, 2025);

  const uk = normalizeIptvTitle('[UK] Sports Arena 4K 50FPS');
  assert.equal(uk.cleanTitle, 'Sports Arena');
  assert.equal(uk.language, 'UK');
  assert.equal(uk.quality, '4K');
});

test('rankSourcesByPriority orders sources by Smart Play priority, preferred format, and quality', () => {
  const sources: StreamSource[] = [
    { id: '1', sourceId: 'iptv1', sourceType: 'iptv', serverName: 'IPTV', url: 'https://a/1.m3u8', format: 'hls', quality: '4K' },
    { id: '2', sourceId: 'plex1', sourceType: 'plex', serverName: 'Plex', url: 'https://a/2.mp4', format: 'mp4', quality: '1080p' },
    { id: '3', sourceId: 'st1', sourceType: 'stremio', serverName: 'Stremio', url: 'https://a/3.m3u8', format: 'hls', quality: '4K HDR' },
  ];

  const defaultRanked = rankSourcesByPriority(sources, ['plex', 'catalog', 'stremio', 'iptv'], 'auto');
  assert.equal(defaultRanked[0].sourceType, 'plex');
  assert.equal(defaultRanked[1].sourceType, 'stremio');
  assert.equal(defaultRanked[2].sourceType, 'iptv');

  const iptvFirst = rankSourcesByPriority(sources, ['iptv', 'stremio', 'plex', 'catalog'], 'auto');
  assert.equal(iptvFirst[0].sourceType, 'iptv');
});

test('parseM3UContentAsync and parseXmltvEpgAsync process batches asynchronously with progress', async () => {
  const m3u = `#EXTM3U
#EXTINF:-1 tvg-id="es1" group-title="ES | Cine",ES | FHD Canal Cine [HEVC]
https://example.com/es1.m3u8
#EXTINF:-1 tvg-id="uk1" group-title="UK | Sports",UK | 4K Sports Live
https://example.com/uk1.m3u8
#EXTINF:-1 group-title="VOD Películas",ES | |VOD| Horizonte Azul (2025) 4K [HEVC]
https://example.com/movie/horizonte.mp4`;

  const progressSteps: number[] = [];
  const parsed = await parseM3UContentAsync(m3u, 'iptv-async', 'Mi Lista', (p) => progressSteps.push(p));
  assert.equal(parsed.channels.length, 2);
  assert.equal(parsed.channels[0].name, 'Canal Cine');
  assert.equal(parsed.channels[0].language, 'ES');
  assert.equal(parsed.channels[0].codec, 'HEVC');
  assert.equal(parsed.movies.length, 1);
  assert.equal(parsed.movies[0].title, 'Horizonte Azul');
  assert.equal(progressSteps[progressSteps.length - 1], 100);

  const xml = `<tv>
    <programme start="20261229120000 +0000" stop="20261229130000 +0000" channel="es1">
      <title>Cine de Tarde</title>
    </programme>
  </tv>`;
  const epg = await parseXmltvEpgAsync(xml, 1);
  assert.equal(epg.length, 1);
  assert.equal(epg[0].title, 'Cine de Tarde');
});

test('filterActiveEpgWindow restricts memory EPG to visible channels and next 12 hours', () => {
  const now = Date.UTC(2026, 11, 29, 12, 0, 0);
  const programs: EpgProgram[] = [
    { id: 'p-old', channelId: 'ch1', title: 'Antiguo', description: '', category: 'Cine', startTime: now - 4 * 3_600_000, endTime: now - 2 * 3_600_000 },
    { id: 'p-now', channelId: 'ch1', title: 'En emisión', description: '', category: 'Cine', startTime: now - 15 * 60_000, endTime: now + 45 * 60_000 },
    { id: 'p-soon', channelId: 'ch1', title: 'Dentro de 6h', description: '', category: 'Noticias', startTime: now + 6 * 3_600_000, endTime: now + 7 * 3_600_000 },
    { id: 'p-far', channelId: 'ch1', title: 'Dentro de 18h', description: '', category: 'Cine', startTime: now + 18 * 3_600_000, endTime: now + 19 * 3_600_000 },
    { id: 'p-hidden', channelId: 'ch-hidden', title: 'Canal oculto', description: '', category: 'Deportes', startTime: now, endTime: now + 3_600_000 },
  ];

  const active = filterActiveEpgWindow(programs, new Set(['ch1']), now, 12);
  assert.deepEqual(
    active.map((p) => p.id),
    ['p-now', 'p-soon']
  );
});

test('detectIptvGroupsSummary classifies groups and infers region from group or channel language', () => {
  const channels: LiveChannel[] = [
    { id: '1', sourceId: 's', playlistName: 'L', number: 1, name: 'La 1', group: 'ES | Generales', logoColor: '#fff', streamUrl: 'https://x/1.m3u8', format: 'hls', quality: '1080p', language: 'ES', isKidsFriendly: true },
    { id: '2', sourceId: 's', playlistName: 'L', number: 2, name: 'Antena', group: 'ES | Generales', logoColor: '#fff', streamUrl: 'https://x/2.m3u8', format: 'hls', quality: '1080p', language: 'ES', isKidsFriendly: true },
    { id: '3', sourceId: 's', playlistName: 'L', number: 3, name: 'Sports', group: 'Deportes Mundial', logoColor: '#fff', streamUrl: 'https://x/3.m3u8', format: 'hls', quality: '4K', language: 'UK', isKidsFriendly: true },
  ];
  const summary = detectIptvGroupsSummary(channels);
  assert.equal(summary.length, 2);
  assert.equal(summary[0].name, 'ES | Generales');
  assert.equal(summary[0].regionTag, 'ES');
  assert.equal(summary[0].channelCount, 2);
  assert.equal(summary[1].name, 'Deportes Mundial');
  assert.equal(summary[1].regionTag, 'EN / UK');
});

test('computeVirtualRange windows massive lists into minimal rendered slices', () => {
  const range = computeVirtualRange(50_000, 56, 56 * 1000, 560, 4);
  assert.equal(range.startIndex, 996);
  assert.equal(range.endIndex, 1014);
  assert.equal(range.endIndex - range.startIndex, 18);
  assert.equal(range.totalHeight, 50_000 * 56);
  assert.equal(range.paddingTop, 996 * 56);
});

