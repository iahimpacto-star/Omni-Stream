import assert from 'node:assert/strict';
import test from 'node:test';
import type { Episode, MediaItem } from '../types/media';
import {
  cleanChannelNameForLogo,
  getChannelBrandFallback,
  resolveChannelLogoCandidates,
} from '../utils/channelLogoResolver';
import {
  extractPosterMatchKey,
  fuseMediaItemsFast,
  getNextEpisodeAcrossSeasons,
  mergeEpisodesAcrossSources,
} from './availabilityMatcher';

const BASE_PALETTE = {
  from: '#1e293b',
  via: '#0f172a',
  to: '#020617',
  accent: '#38bdf8',
  motif: 'cinema' as const,
};

function makeMedia(overrides: Partial<MediaItem>): MediaItem {
  return {
    id: overrides.id || `m-${Math.random().toString(36).slice(2)}`,
    kind: overrides.kind || 'movie',
    title: overrides.title || 'Untitled',
    year: overrides.year ?? 2020,
    durationMinutes: 120,
    rating: 7.5,
    popularity: 80,
    genres: ['Acción'],
    synopsis: 'Sinopsis de prueba.',
    cast: [],
    ageRating: '+12',
    isKidsFriendly: false,
    ambientColor: '#38bdf8',
    artworkPalette: BASE_PALETTE,
    addedAt: 1700000000000,
    sources: [],
    ...overrides,
  };
}

test('resolveChannelLogoCandidates resolves Cuatro, La 1, Antena 3, laSexta, Movistar+ & DAZN logos automatically', () => {
  assert.equal(cleanChannelNameForLogo('ES | CUATRO FHD'), 'cuatro');
  assert.equal(cleanChannelNameForLogo('[ES] La 1 UHD 4K HEVC'), 'la 1');
  assert.equal(cleanChannelNameForLogo('ESPAÑA: Antena 3 1080p VIP'), 'antena 3');

  const cuatroNoLogo = resolveChannelLogoCandidates('ES | CUATRO FHD');
  assert.ok(cuatroNoLogo.some((u) => u.includes('/spain/cuatro-es.png')));

  const cuatroWithLogo = resolveChannelLogoCandidates(
    'Cuatro HD',
    'https://provider.example/logos/cuatro.png'
  );
  assert.equal(cuatroWithLogo[0], 'https://provider.example/logos/cuatro.png');
  assert.ok(cuatroWithLogo[1]?.includes('/spain/cuatro-es.png'));

  const movistarLaLiga = resolveChannelLogoCandidates('ES: M+ LALIGA TV FHD');
  assert.ok(movistarLaLiga.some((u) => u.includes('movistar-laliga-es.png')));

  const daznF1 = resolveChannelLogoCandidates('DAZN F1 4K');
  assert.ok(daznF1.some((u) => u.includes('dazn-f1-es.png')));

  const brand = getChannelBrandFallback('ES | CUATRO FHD');
  assert.equal(brand?.label, 'cuatro');
  assert.equal(getChannelBrandFallback('Canal Desconocido XYZ 99'), null);
});

test('extractPosterMatchKey extracts TMDB and Metahub artwork fingerprints', () => {
  assert.equal(
    extractPosterMatchKey('https://image.tmdb.org/t/p/w500/wuMc08IPKEatf9rnMNXvIDxqP4W.jpg'),
    'tmdb:wumc08ipkeatf9rnmnxvidxqp4w.jpg'
  );
  assert.equal(
    extractPosterMatchKey('https://images.metahub.space/poster/medium/tt0241527/img'),
    'imdb:tt0241527'
  );
  assert.equal(extractPosterMatchKey('https://random.host/img.jpg'), null);
});

test('fuseMediaItemsFast unifies Plex, Stremio and IPTV VOD into one item ranked highest quality first', () => {
  const iptvCopy = makeMedia({
    id: 'xt-vod-101',
    title: 'ES | Harry Potter y la piedra filosofal (1080p)',
    year: new Date().getFullYear(), // IPTV default placeholder year
    poster: 'https://image.tmdb.org/t/p/w500/wuMc08IPKEatf9rnMNXvIDxqP4W.jpg',
    sources: [
      {
        id: 'src-iptv',
        sourceId: 'iptv-1',
        sourceType: 'iptv',
        serverName: 'Mi Lista IPTV',
        url: 'https://iptv.example/movie/101.mp4',
        format: 'mp4',
        quality: '1080p',
      },
    ],
  });

  const plexCopy = makeMedia({
    id: 'plex-99',
    imdbId: 'tt0241527',
    title: 'Harry Potter and the Philosopher Stone',
    year: 2001,
    poster: 'https://image.tmdb.org/t/p/original/wuMc08IPKEatf9rnMNXvIDxqP4W.jpg',
    sources: [
      {
        id: 'src-plex',
        sourceId: 'plex-srv-1',
        sourceType: 'plex',
        serverName: 'Plex Casa',
        url: 'https://plex.example/video/99.mp4',
        format: 'mp4',
        quality: '4K',
      },
    ],
  });

  const stremioCopy = makeMedia({
    id: 'tt0241527',
    imdbId: 'tt0241527',
    title: 'Harry Potter y la piedra filosofal',
    year: 2001,
    sources: [
      {
        id: 'src-stremio',
        sourceId: 'stremio-1',
        sourceType: 'stremio',
        serverName: 'Torrentio RD',
        url: 'https://rd.example/stream/hp-dv.mp4',
        format: 'mp4',
        quality: '4K DV/HDR10+',
      },
    ],
  });

  const unified = fuseMediaItemsFast([iptvCopy, plexCopy, stremioCopy]);
  assert.equal(unified.length, 1);
  assert.equal(unified[0].imdbId, 'tt0241527');
  assert.equal(unified[0].sources.length, 3);
  // Highest quality (4K DV/HDR10+) is strictly recommended first, followed by 4K HDR (Plex) and 1080p (IPTV)
  assert.equal(unified[0].sources[0].sourceType, 'stremio');
  assert.equal(unified[0].sources[0].quality, '4K DV/HDR10+');
  assert.equal(unified[0].sources[1].sourceType, 'plex');
  assert.equal(unified[0].sources[2].sourceType, 'iptv');
});

test('fuseMediaItemsFast stays O(N) and fuses Plex + IPTV even with 4,000+ VOD items', () => {
  const bulk: MediaItem[] = [];
  for (let i = 0; i < 4000; i++) {
    bulk.push(
      makeMedia({
        id: `xt-${i}`,
        title: `Película IPTV ${i}`,
        year: 2022,
        sources: [
          {
            id: `s-${i}`,
            sourceId: 'iptv-bulk',
            sourceType: 'iptv',
            serverName: 'IPTV',
            url: `https://iptv.example/m/${i}.mp4`,
            format: 'mp4',
            quality: '1080p',
          },
        ],
      })
    );
  }
  bulk.push(
    makeMedia({
      id: 'plex-match-42',
      title: 'Película IPTV 42',
      year: 2022,
      sources: [
        {
          id: 's-plex-42',
          sourceId: 'plex-1',
          sourceType: 'plex',
          serverName: 'Plex',
          url: 'https://plex.example/m/42.mp4',
          format: 'mp4',
          quality: '4K HDR',
        },
      ],
    })
  );

  const unified = fuseMediaItemsFast(bulk);
  assert.equal(unified.length, 4000);
  const item42 = unified.find((m) => m.title === 'Película IPTV 42');
  assert.ok(item42);
  assert.equal(item42.sources.length, 2);
  assert.equal(item42.sources[0].sourceType, 'plex');
  assert.equal(item42.sources[1].sourceType, 'iptv');
});

test('mergeEpisodesAcrossSources merges Plex & IPTV streams per SxxExx and getNextEpisodeAcrossSeasons bridges seasons', () => {
  const epT1E10Iptv: Episode = {
    id: 'ep-t1-10',
    seasonNumber: 1,
    episodeNumber: 10,
    title: 'Final de temporada 1',
    synopsis: '',
    durationMinutes: 50,
    sources: [
      {
        id: 'iptv-e10',
        sourceId: 'iptv-1',
        sourceType: 'iptv',
        serverName: 'IPTV',
        url: 'https://iptv.example/s1e10.mp4',
        format: 'mp4',
        quality: '1080p',
      },
    ],
  };

  const epT1E10Plex: Episode = {
    id: 'plex-ep-t1-10',
    seasonNumber: 1,
    episodeNumber: 10,
    title: 'Final de temporada 1',
    synopsis: 'Sinopsis completa en castellano',
    durationMinutes: 50,
    sources: [
      {
        id: 'plex-e10',
        sourceId: 'plex-1',
        sourceType: 'plex',
        serverName: 'Plex Casa',
        url: 'https://plex.example/s1e10.mp4',
        format: 'mp4',
        quality: '4K HDR',
      },
    ],
  };

  const epT2E1: Episode = {
    id: 'ep-t2-1',
    seasonNumber: 2,
    episodeNumber: 1,
    title: 'Estreno temporada 2',
    synopsis: '',
    durationMinutes: 52,
    sources: [
      {
        id: 'plex-s2e1',
        sourceId: 'plex-1',
        sourceType: 'plex',
        serverName: 'Plex Casa',
        url: 'https://plex.example/s2e1.mp4',
        format: 'mp4',
        quality: '4K HDR',
      },
    ],
  };

  // Pass intentionally out of order to verify chronological sorting across seasons
  const merged = mergeEpisodesAcrossSources([epT2E1, epT1E10Iptv], [epT1E10Plex]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].seasonNumber, 1);
  assert.equal(merged[0].episodeNumber, 10);
  assert.equal(merged[0].sources.length, 2);
  assert.equal(merged[0].sources[0].quality, '4K HDR'); // Ranked highest quality first
  assert.equal(merged[0].synopsis, 'Sinopsis completa en castellano');

  // Crossing from Season 1 finale -> Season 2 premiere
  const nextAfterS1E10 = getNextEpisodeAcrossSeasons(merged, merged[0]);
  assert.equal(nextAfterS1E10?.seasonNumber, 2);
  assert.equal(nextAfterS1E10?.episodeNumber, 1);

  // After Season 2 last episode -> undefined
  const nextAfterS2E1 = getNextEpisodeAcrossSeasons(merged, merged[1]);
  assert.equal(nextAfterS2E1, undefined);
});
