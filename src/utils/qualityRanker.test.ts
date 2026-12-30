import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SOURCE_PRIORITY,
  detectDetailedQuality,
  formatSourceCornerBadge,
  getQualityScore,
  getReleaseState,
  parseStremioStreamMetadata,
  rankSourcesQualityFirst,
} from './qualityRanker';
import { matchLocalSourcesForItem, normalizeTitleForMatch } from '../services/availabilityMatcher';
import type { MediaItem, StreamSource } from '../types/media';

function makeSource(overrides: Partial<StreamSource>): StreamSource {
  return {
    id: overrides.id || 's1',
    sourceId: overrides.sourceId || 'src-1',
    sourceType: overrides.sourceType || 'plex',
    serverName: overrides.serverName || 'Servidor',
    url: overrides.url || 'https://example.com/video.mp4',
    format: overrides.format || 'mp4',
    quality: overrides.quality || '1080p',
    ...overrides,
  };
}

function makeMedia(overrides: Partial<MediaItem>): MediaItem {
  return {
    id: overrides.id || 'tt0000001',
    kind: overrides.kind || 'movie',
    title: overrides.title || 'Test Movie',
    year: overrides.year || 2025,
    durationMinutes: 120,
    rating: 8.0,
    popularity: 80,
    genres: ['Acción'],
    synopsis: 'Sinopsis',
    cast: [],
    ageRating: '+12',
    isKidsFriendly: false,
    ambientColor: '#38bdf8',
    artworkPalette: { from: '#111', via: '#111', to: '#000', accent: '#38bdf8', motif: 'cinema' },
    addedAt: Date.now(),
    sources: overrides.sources || [],
    ...overrides,
  };
}

test('getQualityScore follows the exact 8-tier numeric scoring scale', () => {
  assert.equal(getQualityScore('4K DV/HDR10+'), 100);
  assert.equal(getQualityScore('4K HDR'), 100);
  assert.equal(getQualityScore('4K'), 90);
  assert.equal(getQualityScore('1080p HDR'), 80);
  assert.equal(getQualityScore('1080p'), 70);
  assert.equal(getQualityScore('720p'), 50);
  assert.equal(getQualityScore('SD'), 30);
  assert.equal(getQualityScore('Desconocida'), 20);
  assert.equal(getQualityScore('CAM/TS'), 10);
});

test('rankSourcesQualityFirst ALWAYS places higher quality above preferred source type', () => {
  const sources: StreamSource[] = [
    makeSource({ id: 'plex-1080', sourceType: 'plex', quality: '1080p', url: 'https://a.test/1.mp4' }),
    makeSource({ id: 'iptv-4k', sourceType: 'iptv', quality: '4K', url: 'https://a.test/2.m3u8' }),
    makeSource({ id: 'stremio-dv', sourceType: 'stremio', quality: '4K DV/HDR10+', url: 'https://a.test/3.mp4' }),
    makeSource({ id: 'catalog-cam', sourceType: 'catalog', quality: 'CAM/TS', url: 'https://a.test/4.mp4' }),
  ];

  const ranked = rankSourcesQualityFirst(sources, DEFAULT_SOURCE_PRIORITY);
  assert.deepEqual(
    ranked.map((s) => s.id),
    ['stremio-dv', 'iptv-4k', 'plex-1080', 'catalog-cam']
  );
  assert.equal(ranked[3].isLowQuality, true);
});

test('rankSourcesQualityFirst breaks exact quality ties using configurable sourcePriority', () => {
  const tied: StreamSource[] = [
    makeSource({ id: 'cat', sourceType: 'catalog', quality: '4K', url: 'https://a.test/cat.mp4' }),
    makeSource({ id: 'iptv', sourceType: 'iptv', quality: '4K', url: 'https://a.test/iptv.m3u8' }),
    makeSource({ id: 'stremio', sourceType: 'stremio', quality: '4K', url: 'https://a.test/stremio.mp4' }),
    makeSource({ id: 'plex', sourceType: 'plex', quality: '4K', url: 'https://a.test/plex.mp4' }),
  ];

  // Default: Plex -> Stremio -> IPTV -> Catalog
  const defaultRanked = rankSourcesQualityFirst(tied, DEFAULT_SOURCE_PRIORITY);
  assert.deepEqual(
    defaultRanked.map((s) => s.id),
    ['plex', 'stremio', 'iptv', 'cat']
  );

  // Custom user priority: IPTV -> Catalog -> Plex -> Stremio
  const customRanked = rankSourcesQualityFirst(tied, ['iptv', 'catalog', 'plex', 'stremio']);
  assert.deepEqual(
    customRanked.map((s) => s.id),
    ['iptv', 'cat', 'plex', 'stremio']
  );
});

test('detectDetailedQuality & parseStremioStreamMetadata extract DV/HDR10+, size, language, codec, and CAM warnings', () => {
  const dvStream = parseStremioStreamMetadata(
    {
      name: 'Torrentio\n4K DV',
      title: 'Dune.Part.Two.2024.2160p.WEB-DL.Dolby.Vision.HEVC.Castellano.18.4 GB',
      url: 'https://cdn.example.com/dune-4k.mp4',
    },
    'Torrentio RD',
    'src-stremio-1',
    0
  );

  assert.ok(dvStream);
  assert.equal(dvStream.quality, '4K DV/HDR10+');
  assert.equal(dvStream.qualityScore, 100);
  assert.equal(dvStream.isLowQuality, false);
  assert.equal(dvStream.codec, 'HEVC');
  assert.equal(dvStream.language, 'Castellano');
  assert.equal(dvStream.fileSize, '18.4 GB');

  const camStream = parseStremioStreamMetadata(
    {
      name: 'AddonCam',
      title: 'New.Movie.2026.1080p.HDTS.CAMRip.Latino.1.2 GB',
      url: 'https://cdn.example.com/cam.mp4',
    },
    'AddonCam',
    'src-stremio-2',
    1
  );

  assert.ok(camStream);
  assert.equal(camStream.quality, 'CAM/TS');
  assert.equal(camStream.qualityScore, 10);
  assert.equal(camStream.isLowQuality, true);
  assert.equal(camStream.language, 'Latino');

  assert.equal(detectDetailedQuality('Movie.1080p.HDR.x265').score, 80);
  assert.equal(detectDetailedQuality('No metadata at all').score, 20);
  assert.equal(formatSourceCornerBadge(dvStream), 'Stremio · 4K DV');
});

test('matchLocalSourcesForItem cross-matches Plex by IMDb ID, IPTV VOD with dirty prefixes (±1 year), and ranks by quality', () => {
  const realCatalogMovie = makeMedia({
    id: 'tt15239678',
    imdbId: 'tt15239678',
    kind: 'movie',
    title: 'Dune: Parte Dos',
    originalTitle: 'Dune: Part Two',
    year: 2024,
    sources: [],
  });

  const userLibrary: MediaItem[] = [
    // Plex item matched by IMDb ID (1080p)
    makeMedia({
      id: 'plex-1',
      imdbId: 'tt15239678',
      kind: 'movie',
      title: 'Dune Part 2',
      year: 2024,
      sources: [
        makeSource({
          id: 'src-plex',
          sourceId: 'plex-srv',
          sourceType: 'plex',
          serverName: 'Plex Salón',
          url: 'https://plex.local/dune-1080.mp4',
          quality: '1080p',
        }),
      ],
    }),
    // IPTV VOD item with dirty prefixes matched by normalized title + year ±1 (4K)
    makeMedia({
      id: 'iptv-1',
      kind: 'movie',
      title: 'Dune: Part Two',
      originalTitle: 'ES | 4K [HEVC] Dune: Part Two (2025)',
      year: 2025,
      sources: [
        makeSource({
          id: 'src-iptv',
          sourceId: 'iptv-srv',
          sourceType: 'iptv',
          serverName: 'IPTV Fibra',
          url: 'https://iptv.local/dune-4k.m3u8',
          format: 'hls',
          quality: '4K',
        }),
      ],
    }),
    // Series with same name must NOT match a movie
    makeMedia({
      id: 'iptv-series',
      kind: 'series',
      title: 'Dune: Part Two',
      year: 2024,
      sources: [
        makeSource({
          id: 'src-wrong-kind',
          sourceId: 'iptv-srv',
          sourceType: 'iptv',
          url: 'https://iptv.local/series.m3u8',
          quality: '4K DV/HDR10+',
        }),
      ],
    }),
  ];

  const matched = matchLocalSourcesForItem(realCatalogMovie, userLibrary, DEFAULT_SOURCE_PRIORITY);
  assert.equal(matched.length, 2);
  // IPTV 4K (90) must rank BEFORE Plex 1080p (70)
  assert.equal(matched[0].sourceType, 'iptv');
  assert.equal(matched[0].quality, '4K');
  assert.equal(matched[1].sourceType, 'plex');
  assert.equal(matched[1].quality, '1080p');

  assert.equal(normalizeTitleForMatch('ES | FHD [HEVC] El Padrino (1972)'), 'el padrino');
});

test('getReleaseState computes exact upcoming countdown pills and Spanish formatted dates', () => {
  const ref = Date.UTC(2026, 11, 29, 12, 0, 0); // 2026-12-29

  const tomorrow = getReleaseState('2026-12-30', ref);
  assert.equal(tomorrow.isUpcoming, true);
  assert.equal(tomorrow.daysUntil, 1);
  assert.equal(tomorrow.countdownPill, 'Mañana');
  assert.equal(tomorrow.countdownBanner, 'Estreno mañana');
  assert.equal(tomorrow.formattedDateEs, '30 de diciembre de 2026');

  const in4Days = getReleaseState('2027-01-02', ref);
  assert.equal(in4Days.isUpcoming, true);
  assert.equal(in4Days.daysUntil, 4);
  assert.equal(in4Days.countdownPill, 'En 4 días');
  assert.equal(in4Days.countdownBanner, 'Próximo estreno · Faltan 4 días');
  assert.equal(in4Days.formattedDateEs, '2 de enero de 2027');

  const in3Weeks = getReleaseState('2027-01-19', ref);
  assert.equal(in3Weeks.isUpcoming, true);
  assert.equal(in3Weeks.daysUntil, 21);
  assert.equal(in3Weeks.countdownPill, 'En 3 semanas');

  const released = getReleaseState('2026-12-20', ref);
  assert.equal(released.isUpcoming, false);
  assert.equal(released.daysUntil, -9);
});
