import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildCatalogCacheKey, CATALOG_CACHE_VERSION } from './catalogDb.ts';
import {
  buildTmdbRequest,
  cleanTmdbKey,
  DEFAULT_LANGUAGE,
  DEFAULT_REGION,
  detectTmdbKeyType,
  formatDateEs,
  mergeLocalizedTmdbSeason,
  normalizeSpanishEpisodeName,
  normalizeSpanishSeasonName,
  resolveLocalizedMedia,
  selectSpanishArtwork,
  translateGenreToSpanish,
  translateStatusToSpanish,
  type TmdbRawResult,
} from './tmdbService.ts';

describe('TMDB key detection, cleaning, and strict es-ES/ES request builder', () => {
  it('cleans accidental spaces/newlines and optional Bearer prefix', () => {
    assert.equal(cleanTmdbKey('  abc1234567890abcdef1234567890abc \n'), 'abc1234567890abcdef1234567890abc');
    assert.equal(
      cleanTmdbKey('Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig '),
      'eyJhbGciOiJIUzI1NiJ9.payload.sig'
    );
  });

  it('auto-detects v3 API keys vs v4 JWT Read Access Tokens', () => {
    const v3Key = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const v4Token =
      'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJhMWIyYzNkNCIsInN1YiI6IjEyMzQ1NiIsInNjb3BlcyI6WyJhcGlfcmVhZCJdfQ.signature123456';

    assert.equal(detectTmdbKeyType(v3Key), 'v3_api_key');
    assert.equal(detectTmdbKeyType(v4Token), 'v4_bearer');
    assert.equal(detectTmdbKeyType('   '), 'invalid');
    assert.equal(detectTmdbKeyType('too-short'), 'invalid');
  });

  it('injects language=es-ES & region=ES by default and routes v3 via query vs v4 via Authorization Bearer', () => {
    const v3Req = buildTmdbRequest('/movie/popular', {}, 'a1b2c3d4e5f60718293a4b5c6d7e8f90');
    const v3Url = new URL(v3Req.url);
    assert.equal(v3Url.searchParams.get('api_key'), 'a1b2c3d4e5f60718293a4b5c6d7e8f90');
    assert.equal(v3Url.searchParams.get('language'), DEFAULT_LANGUAGE);
    assert.equal(v3Url.searchParams.get('region'), DEFAULT_REGION);
    assert.equal(v3Req.headers.Authorization, undefined);

    const v4Token =
      'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJhMWIyYzNkNCIsInN1YiI6IjEyMzQ1NiJ9.signature1234567890';
    const v4Req = buildTmdbRequest('/search/multi', { query: 'La jungla de cristal' }, v4Token);
    const v4Url = new URL(v4Req.url);
    assert.equal(v4Url.searchParams.get('api_key'), null);
    assert.equal(v4Url.searchParams.get('language'), 'es-ES');
    assert.equal(v4Url.searchParams.get('region'), 'ES');
    assert.equal(v4Req.headers.Authorization, `Bearer ${v4Token}`);
  });
});

describe('resolveLocalizedMedia Spanish cascade & originalTitle preservation', () => {
  it('uses primary es-ES metadata and preserves originalTitle internally for source matching', () => {
    const raw: TmdbRawResult = {
      id: 562,
      title: 'Jungla de cristal',
      original_title: 'Die Hard',
      overview: 'El agente John McClane llega a Los Ángeles para celebrar la Navidad.',
      status: 'Released',
      release_date: '1988-09-30',
      genre_ids: [28, 53],
      poster_path: '/default_es.jpg',
      backdrop_path: '/default_bg.jpg',
      vote_average: 7.8,
    };

    const item = resolveLocalizedMedia(raw, 'movie', 'ES');
    assert.ok(item);
    assert.equal(item.title, 'Jungla de cristal');
    assert.equal(item.originalTitle, 'Die Hard');
    assert.equal(item.statusLabel, 'Estrenada');
    assert.deepEqual(item.genres, ['Acción', 'Suspense']);
    assert.equal(item.synopsisMissingEs, undefined);
  });

  it('cascades through translations: es-ES -> es-MX -> English fallback with synopsisMissingEs=true', () => {
    const rawMxCascade: TmdbRawResult = {
      id: 101,
      title: '',
      original_title: 'Original Movie',
      overview: '',
      status: 'Returning Series',
      first_air_date: '2025-02-14',
      translations: {
        translations: [
          {
            iso_639_1: 'es',
            iso_3166_1: 'MX',
            data: {
              name: 'Serie en Español Latino',
              overview: 'Sinopsis rescatada desde es-MX.',
            },
          },
          {
            iso_639_1: 'en',
            iso_3166_1: 'US',
            data: {
              name: 'Original Movie',
              overview: 'English overview',
            },
          },
        ],
      },
    };

    const mxItem = resolveLocalizedMedia(rawMxCascade, 'series', 'ES');
    assert.ok(mxItem);
    assert.equal(mxItem.title, 'Serie en Español Latino');
    assert.equal(mxItem.synopsis, 'Sinopsis rescatada desde es-MX.');
    assert.equal(mxItem.synopsisMissingEs, undefined);
    assert.equal(mxItem.statusLabel, 'En emisión');

    const rawOnlyEn: TmdbRawResult = {
      id: 102,
      title: 'Indie Film',
      original_title: 'Indie Film',
      overview: '',
      translations: {
        translations: [
          {
            iso_639_1: 'en',
            iso_3166_1: 'US',
            data: { title: 'Indie Film', overview: 'English only synopsis.' },
          },
        ],
      },
    };

    const enFallbackItem = resolveLocalizedMedia(rawOnlyEn, 'movie', 'ES');
    assert.ok(enFallbackItem);
    assert.equal(enFallbackItem.synopsis, 'English only synopsis.');
    assert.equal(enFallbackItem.synopsisMissingEs, true);
  });
});

describe('selectSpanishArtwork priority rules', () => {
  it('picks Spanish poster ranked by vote/resolution over English/textless, and clean textless backdrop over English banner', () => {
    const artwork = selectSpanishArtwork(
      {
        posters: [
          { file_path: '/en_poster.jpg', iso_639_1: 'en', vote_average: 9.9, width: 2000, height: 3000 },
          { file_path: '/clean_poster.jpg', iso_639_1: null, vote_average: 8.5, width: 2000, height: 3000 },
          { file_path: '/es_low.jpg', iso_639_1: 'es', iso_3166_1: 'MX', vote_average: 5.0, width: 1000, height: 1500 },
          { file_path: '/es_spain_hd.jpg', iso_639_1: 'es', iso_3166_1: 'ES', vote_average: 8.2, width: 2000, height: 3000 },
        ],
        backdrops: [
          { file_path: '/en_text_banner.jpg', iso_639_1: 'en', vote_average: 9.8, width: 3840, height: 2160 },
          { file_path: '/es_banner.jpg', iso_639_1: 'es', vote_average: 7.0, width: 1920, height: 1080 },
          { file_path: '/clean_backdrop.jpg', iso_639_1: null, vote_average: 8.4, width: 3840, height: 2160 },
        ],
      },
      '/fallback_poster.jpg',
      '/fallback_backdrop.jpg'
    );

    assert.equal(artwork.poster, 'https://image.tmdb.org/t/p/w500/es_spain_hd.jpg');
    assert.equal(artwork.backdrop, 'https://image.tmdb.org/t/p/w1280/clean_backdrop.jpg');
  });

  it('falls back to textless poster when no Spanish poster exists', () => {
    const artwork = selectSpanishArtwork(
      {
        posters: [
          { file_path: '/en_only.jpg', iso_639_1: 'en', vote_average: 9.5, width: 2000, height: 3000 },
          { file_path: '/textless.jpg', iso_639_1: null, vote_average: 6.0, width: 1500, height: 2250 },
        ],
      },
      '/fallback.jpg',
      '/fallback_bg.jpg'
    );
    assert.equal(artwork.poster, 'https://image.tmdb.org/t/p/w500/textless.jpg');
  });
});

describe('Seasons & Episodes localization (es-ES -> selective es-MX backfill)', () => {
  it('backfills missing/generic es-ES episode fields from es-MX without overwriting valid es-ES data', () => {
    const primaryEs = {
      name: 'Season 2',
      episodes: [
        {
          episode_number: 1,
          name: 'El regreso',
          overview: 'Sinopsis oficial en castellano de España.',
          runtime: 52,
          still_path: '/still1.jpg',
        },
        {
          episode_number: 2,
          name: 'Episode 2',
          overview: '',
          runtime: 48,
          still_path: null,
        },
        {
          episode_number: 3,
          name: 'Episode 3',
          overview: '',
          runtime: 50,
          still_path: null,
        },
      ],
    };

    const fallbackMx = {
      name: 'Temporada 2: El Despertar',
      episodes: [
        {
          episode_number: 1,
          name: 'El retorno MX',
          overview: 'Texto MX que NO debe sobrescribir es-ES.',
        },
        {
          episode_number: 2,
          name: 'Sombras del pasado',
          overview: 'Sinopsis completada desde es-MX.',
          still_path: '/still2_mx.jpg',
        },
        {
          episode_number: 3,
          name: 'Episode 3',
          overview: '',
        },
      ],
    };

    const merged = mergeLocalizedTmdbSeason(primaryEs, fallbackMx, 'tt1234567', 2, 'https://img/clean_bg.jpg', 45);
    assert.equal(merged.seasonName, 'Temporada 2: El Despertar');
    assert.equal(merged.episodes.length, 3);

    // Ep 1 keeps es-ES intact
    assert.equal(merged.episodes[0].title, 'El regreso');
    assert.equal(merged.episodes[0].synopsis, 'Sinopsis oficial en castellano de España.');
    assert.equal(merged.episodes[0].thumbnail, 'https://image.tmdb.org/t/p/w500/still1.jpg');

    // Ep 2 backfilled from es-MX
    assert.equal(merged.episodes[1].title, 'Sombras del pasado');
    assert.equal(merged.episodes[1].synopsis, 'Sinopsis completada desde es-MX.');
    assert.equal(merged.episodes[1].thumbnail, 'https://image.tmdb.org/t/p/w500/still2_mx.jpg');

    // Ep 3 normalizes "Episode 3" -> "Episodio 3" and falls back thumbnail to clean series backdrop
    assert.equal(merged.episodes[2].title, 'Episodio 3');
    assert.equal(merged.episodes[2].synopsisMissingEs, true);
    assert.equal(merged.episodes[2].thumbnail, 'https://img/clean_bg.jpg');
  });

  it('normalizes English season/episode names, statuses, genres, Spanish dates, and versioned cache keys', () => {
    assert.equal(normalizeSpanishSeasonName('Season 4', 4), 'Temporada 4');
    assert.equal(normalizeSpanishEpisodeName('Episode 7: Finale', 7), 'Episodio 7: Finale');
    assert.equal(translateStatusToSpanish('Ended'), 'Finalizada');
    assert.equal(translateStatusToSpanish('Planned'), 'Próximamente');
    assert.equal(translateGenreToSpanish('Science Fiction'), 'Ciencia Ficción');
    assert.equal(formatDateEs('2026-05-15'), '15 de mayo de 2026');
    assert.equal(
      buildCatalogCacheKey('es-ES', 'discover_bundle', 'tmdb:ES'),
      `${CATALOG_CACHE_VERSION}_es-ES:discover_bundle:tmdb:ES`
    );
  });
});
