import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildPlexAccountScope,
  buildPlexCompositeKey,
  fetchPlexSectionPaginated,
  reconcilePlexCatalogGeneration,
  syncPlexServerFull,
  type PlexJsonFetcher,
  type PlexRawMetadataEntry,
  type PlexServerDescriptor,
} from './plexCatalogEngine';
import {
  buildAnonymizedPlexReport,
  computePlexLibraryAudit,
  locateTitleAcrossPipeline,
} from './plexDiagnostics';
import { unifyCatalogWithMatchingEngine } from './mediaMatchingEngine';
import { decidePlayback } from './playbackDecisionEngine';
import { mergeEpisodesAcrossSources } from './availabilityMatcher';
import type { Episode, MediaItem, StreamSource, WatchProgress } from '../types/media';

function makeRawMovie(
  index: number,
  overrides: Partial<PlexRawMetadataEntry> = {}
): PlexRawMetadataEntry {
  return {
    ratingKey: String(1000 + index),
    key: `/library/metadata/${1000 + index}`,
    title: `Película Plex #${index}`,
    type: 'movie',
    year: 2020 + (index % 5),
    duration: 6_600_000,
    summary: `Sinopsis de Película Plex #${index}`,
    thumb: `/library/metadata/${1000 + index}/thumb/1`,
    addedAt: 1_700_000_000 + index,
    Guid: [{ id: `imdb://tt${String(1000000 + index)}` }],
    Media: [
      {
        id: 5000 + index,
        videoResolution: '1080',
        videoCodec: 'h264',
        Part: [
          {
            id: 6000 + index,
            key: `/library/parts/${6000 + index}/file.mkv`,
            size: 4_500_000_000,
            Stream: [
              { id: 1, streamType: 1, codec: 'h264' },
              {
                id: 2,
                streamType: 2,
                languageTag: 'es-ES',
                languageCode: 'spa',
                displayTitle: 'Castellano (AC3 5.1)',
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makeServer(overrides: Partial<PlexServerDescriptor> = {}): PlexServerDescriptor {
  return {
    accountScope: buildPlexAccountScope('carlos', 'primary'),
    sourceId: 'plex-srv-srvA',
    serverName: 'Plex Casa',
    machineIdentifier: 'srvA',
    serverUrl: 'https://plex-casa.example.invalid:32400',
    accessToken: 'SUPER_SECRET_PLEX_TOKEN_999',
    owned: true,
    connectionType: 'https_direct',
    ...overrides,
  };
}

describe('Pruebas de Aceptación Plex y Catálogo (1–6)', () => {
  it('1. Paginación íntegra: 253 películas (100/100/53), recorte a 40, sin totalSize, página repetida, fallo pág. 2 y registro inválido en mitad del lote', async () => {
    const server = makeServer();
    const section = { key: '1', title: 'Cine Completo', type: 'movie' };
    const all253 = Array.from({ length: 253 }, (_, i) => makeRawMovie(i + 1));

    // 1A: 253 movies across 100 / 100 / 53 pages
    const fetcher253: PlexJsonFetcher = async (url) => {
      const u = new URL(url);
      const start = Number(u.searchParams.get('X-Plex-Container-Start') || 0);
      const size = Number(u.searchParams.get('X-Plex-Container-Size') || 100);
      const slice = all253.slice(start, start + size);
      return {
        ok: true,
        status: 200,
        data: {
          MediaContainer: {
            offset: start,
            size: slice.length,
            totalSize: 253,
            Metadata: slice,
          },
        },
      };
    };

    const res253 = await fetchPlexSectionPaginated({ server, section, fetcher: fetcher253, pageSize: 100 });
    assert.equal(res253.complete, true);
    assert.equal(res253.items.length, 253);
    assert.equal(res253.diagnostic.pagesFetched, 3);
    const lastMovie = res253.items.find((m) => m.title === 'Película Plex #253');
    assert.ok(lastMovie, 'La película #253 debe existir por título');
    assert.equal(
      lastMovie?.plexCompositeKey,
      buildPlexCompositeKey(server.accountScope, server.machineIdentifier, '1253')
    );

    // 1B: Server caps response to 40 even when 100 requested
    const fetcherCapped40: PlexJsonFetcher = async (url) => {
      const u = new URL(url);
      const start = Number(u.searchParams.get('X-Plex-Container-Start') || 0);
      const slice = all253.slice(start, start + 40);
      return {
        ok: true,
        status: 200,
        data: { MediaContainer: { offset: start, size: slice.length, totalSize: 253, Metadata: slice } },
      };
    };
    const res40 = await fetchPlexSectionPaginated({ server, section, fetcher: fetcherCapped40, pageSize: 100 });
    assert.equal(res40.complete, true);
    assert.equal(res40.items.length, 253);
    assert.equal(res40.diagnostic.pagesFetched, 7); // 40*6 + 13 = 253

    // 1C: Server omits totalSize completely -> continues until proven empty page
    const fetcherNoTotal: PlexJsonFetcher = async (url) => {
      const u = new URL(url);
      const start = Number(u.searchParams.get('X-Plex-Container-Start') || 0);
      const size = Number(u.searchParams.get('X-Plex-Container-Size') || 100);
      const slice = all253.slice(start, start + size);
      return {
        ok: true,
        status: 200,
        data: { MediaContainer: { offset: start, size: slice.length, Metadata: slice } },
      };
    };
    const resNoTotal = await fetchPlexSectionPaginated({ server, section, fetcher: fetcherNoTotal, pageSize: 100 });
    assert.equal(resNoTotal.complete, true);
    assert.equal(resNoTotal.items.length, 253);

    // 1D: Repeated page detection (server ignores X-Plex-Container-Start)
    const fetcherRepeated: PlexJsonFetcher = async () => ({
      ok: true,
      status: 200,
      data: {
        MediaContainer: { offset: 0, size: 100, totalSize: 253, Metadata: all253.slice(0, 100) },
      },
    });
    const resRepeated = await fetchPlexSectionPaginated({ server, section, fetcher: fetcherRepeated, pageSize: 100 });
    assert.equal(resRepeated.complete, false);
    assert.equal(resRepeated.diagnostic.incomplete, true);
    assert.ok(resRepeated.diagnostic.pageDuplicates >= 100);
    assert.ok(resRepeated.diagnostic.pagesFetched <= 2, 'No debe entrar en bucle infinito');

    // 1E: Failure on page 2 preserves previous cached catalog & marks incomplete
    const fetcherFailPage2: PlexJsonFetcher = async (url) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/library/sections')) {
        return { ok: true, status: 200, data: { MediaContainer: { Directory: [section] } } };
      }
      const start = Number(u.searchParams.get('X-Plex-Container-Start') || 0);
      if (start === 0) {
        return {
          ok: true,
          status: 200,
          data: { MediaContainer: { offset: 0, size: 100, totalSize: 253, Metadata: all253.slice(0, 100) } },
        };
      }
      return { ok: false, status: 504, error: 'Gateway Timeout en página 2' };
    };
    const failSync = await syncPlexServerFull({ server, fetcher: fetcherFailPage2, pageSize: 100 });
    assert.equal(failSync.report.libraries[0].incomplete, true);
    const reconciledAfterFail = reconcilePlexCatalogGeneration(res253.items, failSync);
    assert.equal(reconciledAfterFail.length, 253, 'No debe vaciar la caché previa si falla la página 2');

    // 1F: Invalid record mid-batch (missing ratingKey) does not lose the next title
    const batchWithCorrupt: PlexRawMetadataEntry[] = [
      makeRawMovie(1),
      { title: 'Entrada Corrupta Sin Clave', type: 'movie' }, // missing ratingKey!
      makeRawMovie(2),
    ];
    const fetcherCorrupt: PlexJsonFetcher = async (url) => {
      const start = Number(new URL(url).searchParams.get('X-Plex-Container-Start') || 0);
      const slice = batchWithCorrupt.slice(start, start + 100);
      return {
        ok: true,
        status: 200,
        data: { MediaContainer: { offset: start, size: slice.length, totalSize: 3, Metadata: slice } },
      };
    };
    const resCorrupt = await fetchPlexSectionPaginated({ server, section, fetcher: fetcherCorrupt, pageSize: 100 });
    assert.equal(resCorrupt.complete, true);
    assert.equal(resCorrupt.items.length, 2);
    assert.equal(resCorrupt.diagnostic.discarded.length, 1);
    assert.ok(resCorrupt.items.some((m) => m.title === 'Película Plex #2'), 'No debe perder el título siguiente');
  });

  it('2. Dos servidores con ratingKey idéntica, biblioteca compartida, desmarcada, vacía, renombrada y dos usuarios (con persistencia)', async () => {
    const scopeUserA = buildPlexAccountScope('carlos', 'user-a');
    const scopeUserB = buildPlexAccountScope('carlos', 'user-b');

    const srv1 = makeServer({
      accountScope: scopeUserA,
      sourceId: 'plex-srv-own1',
      serverName: 'Propio NAS',
      machineIdentifier: 'own1',
      owned: true,
      libraryPrefs: [
        { sectionKey: '1', title: 'Cine Familiar', type: 'movie', selected: true },
        { sectionKey: '2', title: 'Excluida', type: 'movie', selected: false, explicitlyExcluded: true },
        { sectionKey: '3', title: 'Vacía', type: 'movie', selected: true },
      ],
    });
    const srv2Shared = makeServer({
      accountScope: scopeUserA,
      sourceId: 'plex-srv-shared2',
      serverName: 'Servidor Amigo',
      machineIdentifier: 'shared2',
      owned: false,
    });
    const srv1UserB = makeServer({
      accountScope: scopeUserB,
      sourceId: 'plex-srv-own1',
      serverName: 'Propio NAS',
      machineIdentifier: 'own1',
      owned: true,
    });

    const fetcherSrv1: PlexJsonFetcher = async (url) => {
      const p = new URL(url).pathname;
      if (p.endsWith('/library/sections')) {
        return {
          ok: true,
          status: 200,
          data: {
            MediaContainer: {
              Directory: [
                // Renamed library: key 1 was "Cine Familiar", now "Cine Clásico Renombrado"
                { key: '1', title: 'Cine Clásico Renombrado', type: 'movie' },
                { key: '2', title: 'Excluida', type: 'movie' },
                { key: '3', title: 'Vacía', type: 'movie' },
                { key: '4', title: 'Música', type: 'artist' },
              ],
            },
          },
        };
      }
      if (p.includes('/sections/1/all')) {
        return {
          ok: true,
          status: 200,
          data: {
            MediaContainer: {
              offset: 0,
              size: 1,
              totalSize: 1,
              Metadata: [makeRawMovie(1, { ratingKey: '777', title: 'Obra Servidor 1' })],
            },
          },
        };
      }
      if (p.includes('/sections/3/all')) {
        return { ok: true, status: 200, data: { MediaContainer: { offset: 0, size: 0, totalSize: 0, Metadata: [] } } };
      }
      return { ok: false, status: 403, error: 'Forbidden' };
    };

    const fetcherSrv2: PlexJsonFetcher = async (url) => {
      const p = new URL(url).pathname;
      if (p.endsWith('/library/sections')) {
        return {
          ok: true,
          status: 200,
          data: { MediaContainer: { Directory: [{ key: '10', title: 'Compartida Cine', type: 'movie' }] } },
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          MediaContainer: {
            offset: 0,
            size: 1,
            totalSize: 1,
            Metadata: [makeRawMovie(2, { ratingKey: '777', title: 'Obra Servidor 2 Compartido' })],
          },
        },
      };
    };

    const r1 = await syncPlexServerFull({ server: srv1, fetcher: fetcherSrv1 });
    const r2 = await syncPlexServerFull({ server: srv2Shared, fetcher: fetcherSrv2 });
    const rUserB = await syncPlexServerFull({ server: srv1UserB, fetcher: fetcherSrv1 });

    // Unchecked library stayed unselected; empty library marked 'empty'; music marked 'unsupported'; renamed library preserved key '1'
    assert.equal(r1.updatedLibraryPrefs.find((p) => p.sectionKey === '2')?.selected, false);
    assert.equal(r1.updatedLibraryPrefs.find((p) => p.sectionKey === '1')?.title, 'Cine Clásico Renombrado');
    assert.equal(r1.report.libraries.find((l) => l.sectionKey === '3')?.status, 'empty');
    assert.equal(r1.report.libraries.find((l) => l.sectionKey === '4')?.status, 'unsupported');

    let catalog: MediaItem[] = [];
    catalog = reconcilePlexCatalogGeneration(catalog, r1);
    catalog = reconcilePlexCatalogGeneration(catalog, r2);
    catalog = reconcilePlexCatalogGeneration(catalog, rUserB);

    // Persistence round-trip (close & reopen simulation)
    const persisted = JSON.parse(JSON.stringify(catalog)) as MediaItem[];

    const userAItems = persisted.filter((m) => m.plexAccountScope === scopeUserA);
    const userBItems = persisted.filter((m) => m.plexAccountScope === scopeUserB);
    assert.equal(userAItems.length, 2, 'ratingKey 777 en 2 servidores distintos no debe colisionar');
    assert.equal(userBItems.length, 1, 'Usuario B aislado en su propio ámbito');
    assert.notEqual(userAItems[0].plexCompositeKey, userAItems[1].plexCompositeKey);
    assert.notEqual(userAItems[0].plexCompositeKey, userBItems[0].plexCompositeKey);
  });

  it('3. Película sin GUID, sin portada, sin año e idioma genérico en Biblioteca completa; nunca auto-reproduce no confirmado; pista secundaria castellana sí valida', async () => {
    const server = makeServer();
    const section = { key: '1', title: 'Vídeos y Cine', type: 'movie' };

    const rawGeneric: PlexRawMetadataEntry = {
      ratingKey: '9001',
      title: 'Película Independiente Sin Metadatos',
      type: 'movie',
      // No Guid, no thumb, no year, generic "spa" audio
      Media: [
        {
          id: 1,
          videoResolution: '1080',
          Part: [
            {
              id: 1,
              key: '/library/parts/9001/file.mkv',
              Stream: [{ id: 2, streamType: 2, languageCode: 'spa', displayTitle: 'Spanish' }],
            },
          ],
        },
      ],
    };

    const rawSecondaryCastilian: PlexRawMetadataEntry = {
      ratingKey: '9002',
      title: 'Película Multiaudio Secundaria ES',
      type: 'movie',
      year: 2023,
      Media: [
        {
          id: 2,
          videoResolution: '1080',
          Part: [
            {
              id: 2,
              key: '/library/parts/9002/file.mkv',
              Stream: [
                { id: 10, streamType: 2, languageTag: 'en-US', displayTitle: 'English (DTS-HD MA)' },
                { id: 11, streamType: 2, languageTag: 'es-ES', displayTitle: 'Castellano (AC3 5.1)' },
              ],
            },
          ],
        },
      ],
    };

    const fetcher: PlexJsonFetcher = async () => ({
      ok: true,
      status: 200,
      data: { MediaContainer: { offset: 0, size: 2, totalSize: 2, Metadata: [rawGeneric, rawSecondaryCastilian] } },
    });

    const res = await fetchPlexSectionPaginated({ server, section, fetcher });
    assert.equal(res.items.length, 2, 'Ambas películas deben incorporarse a Biblioteca completa');

    const genericMovie = res.items.find((m) => m.plexRatingKey === '9001')!;
    assert.equal(genericMovie.imdbId, undefined);
    assert.equal(genericMovie.poster, undefined);
    assert.equal(genericMovie.year, 0);

    const genericDecision = decidePlayback(genericMovie.sources, { itemTitle: genericMovie.title });
    assert.equal(
      genericDecision.recommended,
      null,
      'Nunca debe iniciar automáticamente audio español genérico sin confirmar España'
    );
    assert.equal(genericDecision.providerStatuses.plex.status, 'Disponible en otro idioma');

    const secondaryMovie = res.items.find((m) => m.plexRatingKey === '9002')!;
    const secondaryDecision = decidePlayback(secondaryMovie.sources, { itemTitle: secondaryMovie.title });
    assert.ok(secondaryDecision.recommended, 'La pista castellana secundaria es-ES debe confirmar y ser reproducible');
    assert.equal(secondaryDecision.recommended?.source.sourceType, 'plex');
  });

  it('4. Dos remakes, versión extendida y obra en 3 servicios (Plex 720p gana a IPTV 4K)', () => {
    const baseItem = (partial: Partial<MediaItem>): MediaItem => ({
      id: partial.id || 'm-1',
      kind: 'movie',
      title: partial.title || 'Dune',
      year: partial.year ?? 2021,
      durationMinutes: 155,
      rating: 8.1,
      popularity: 90,
      genres: ['Ciencia ficción'],
      synopsis: '',
      cast: [],
      ageRating: '+12',
      isKidsFriendly: false,
      ambientColor: '#141821',
      artworkPalette: { from: '#141821', via: '#202632', to: '#090B10', accent: '#8CCAFF', motif: 'cinema' },
      addedAt: Date.now(),
      sources: [],
      ...partial,
    });

    const mkSrc = (partial: Partial<StreamSource>): StreamSource => ({
      id: partial.id || 's-1',
      sourceId: partial.sourceId || 'src-1',
      sourceType: partial.sourceType || 'plex',
      serverName: partial.serverName || 'Plex',
      url: partial.url || 'https://example.invalid/stream.mp4',
      format: 'mp4',
      quality: partial.quality || '1080p',
      language: 'Castellano (es-ES)',
      confirmedCastilianAudio: true,
      castilianStatus: 'confirmed_castilian',
      available: true,
      compatible: true,
      providerOnline: true,
      ...partial,
    });

    const dune1984 = baseItem({
      id: 'plex-dune-1984',
      imdbId: 'tt0087182',
      title: 'Dune',
      year: 1984,
      sources: [mkSrc({ id: 'src-d84', url: 'https://example.invalid/d84.mp4', quality: '1080p' })],
    });
    const dune2021Plex = baseItem({
      id: 'plex-dune-2021',
      imdbId: 'tt1160419',
      title: 'Dune',
      year: 2021,
      sources: [mkSrc({ id: 'src-d21-plex', sourceType: 'plex', quality: '720p', url: 'https://example.invalid/d21-plex.mp4' })],
    });
    const dune2021Iptv = baseItem({
      id: 'iptv-dune-2021',
      imdbId: 'tt1160419',
      title: 'Dune',
      year: 2021,
      sources: [mkSrc({ id: 'src-d21-iptv', sourceId: 'iptv-1', sourceType: 'iptv', serverName: 'IPTV', quality: '4K', url: 'https://example.invalid/d21-iptv.mp4' })],
    });
    const dune2021Stremio = baseItem({
      id: 'stremio-dune-2021',
      imdbId: 'tt1160419',
      title: 'Dune',
      year: 2021,
      sources: [mkSrc({ id: 'src-d21-str', sourceId: 'str-1', sourceType: 'stremio', serverName: 'Stremio', quality: '4K', url: 'https://example.invalid/d21-str.mp4' })],
    });
    const duneExtended = baseItem({
      id: 'plex-dune-2021-ext',
      imdbId: 'tt1160419',
      title: 'Dune',
      year: 2021,
      edition: 'extended',
      editionLabel: 'Edición Extendida',
      sources: [
        mkSrc({
          id: 'src-d21-ext',
          sourceType: 'plex',
          quality: '4K',
          edition: 'extended',
          editionLabel: 'Edición Extendida',
          url: 'https://example.invalid/d21-ext.mp4',
        }),
      ],
    });

    const unified = unifyCatalogWithMatchingEngine([
      dune1984,
      dune2021Plex,
      dune2021Iptv,
      dune2021Stremio,
      duneExtended,
    ]);

    assert.equal(unified.length, 2, 'Dune 1984 y Dune 2021 deben permanecer en 2 fichas separadas');
    const card2021 = unified.find((m) => m.year === 2021)!;
    assert.ok(card2021.sources.some((s) => s.sourceType === 'plex'));
    assert.ok(card2021.sources.some((s) => s.sourceType === 'iptv'));
    assert.ok(card2021.sources.some((s) => s.sourceType === 'stremio'));
    assert.ok(card2021.sources.some((s) => s.edition === 'extended'), 'La edición extendida debe conservarse');

    // Strict hierarchy on theatrical edition: Plex 720p beats IPTV 4K
    const theatricalSources = card2021.sources.filter((s) => s.edition !== 'extended');
    const decision = decidePlayback(theatricalSources, { itemTitle: card2021.title });
    assert.equal(decision.recommended?.source.sourceType, 'plex');
    assert.equal(decision.recommended?.source.quality, '720p', 'Plex 720p válido debe ganar a IPTV 4K');
  });

  it('5. Serie incompleta en Plex con episodios en IPTV y Stremio: decisión por episodio y reanudación en misma edición', () => {
    const mkEpSrc = (id: string, type: 'plex' | 'iptv' | 'stremio', quality: '4K' | '1080p' | '720p', edition: 'theatrical' | 'extended' = 'theatrical'): StreamSource => ({
      id,
      sourceId: `${type}-1`,
      sourceType: type,
      serverName: type.toUpperCase(),
      url: `https://example.invalid/${id}.mp4`,
      format: 'mp4',
      quality,
      language: 'Castellano (es-ES)',
      confirmedCastilianAudio: true,
      castilianStatus: 'confirmed_castilian',
      edition,
      available: true,
      compatible: true,
      providerOnline: true,
    });

    const plexEps: Episode[] = [
      { id: 'ep-1', seasonNumber: 1, episodeNumber: 1, title: 'Piloto', synopsis: '', durationMinutes: 50, edition: 'theatrical', sources: [mkEpSrc('p1', 'plex', '720p')] },
      { id: 'ep-2', seasonNumber: 1, episodeNumber: 2, title: 'Capítulo 2', synopsis: '', durationMinutes: 50, edition: 'theatrical', sources: [mkEpSrc('p2', 'plex', '1080p')] },
    ];
    const iptvEps: Episode[] = [
      { id: 'ip-2', seasonNumber: 1, episodeNumber: 2, title: 'Capítulo 2', synopsis: '', durationMinutes: 50, edition: 'theatrical', sources: [mkEpSrc('i2', 'iptv', '4K')] },
      { id: 'ip-3', seasonNumber: 1, episodeNumber: 3, title: 'Capítulo 3', synopsis: '', durationMinutes: 50, edition: 'theatrical', sources: [mkEpSrc('i3', 'iptv', '1080p')] },
    ];
    const stremioEps: Episode[] = [
      { id: 'st-4', seasonNumber: 1, episodeNumber: 4, title: 'Capítulo 4', synopsis: '', durationMinutes: 50, edition: 'theatrical', sources: [mkEpSrc('s4', 'stremio', '4K')] },
    ];

    const merged1 = mergeEpisodesAcrossSources(plexEps, iptvEps, ['plex', 'iptv', 'stremio']);
    const mergedAll = mergeEpisodesAcrossSources(merged1, stremioEps, ['plex', 'iptv', 'stremio']);
    assert.equal(mergedAll.length, 4);

    assert.equal(decidePlayback(mergedAll[0].sources, { itemTitle: 'Serie Unificada' }).recommended?.source.sourceType, 'plex');
    assert.equal(decidePlayback(mergedAll[1].sources, { itemTitle: 'Serie Unificada' }).recommended?.source.sourceType, 'plex');
    assert.equal(decidePlayback(mergedAll[2].sources, { itemTitle: 'Serie Unificada' }).recommended?.source.sourceType, 'iptv');
    assert.equal(decidePlayback(mergedAll[3].sources, { itemTitle: 'Serie Unificada' }).recommended?.source.sourceType, 'stremio');

    // Edition-safe resume check: resume only when target source edition matches saved progress edition
    const savedProgress: WatchProgress = {
      mediaId: 'series-1',
      episodeId: 'ep-2',
      seasonNumber: 1,
      episodeNumber: 2,
      sourceId: 'plex-1',
      edition: 'theatrical',
      currentTimeSec: 1240,
      durationSec: 3000,
      updatedAt: Date.now(),
    };
    const sameEditionSrc = mkEpSrc('i2-theatrical', 'iptv', '1080p', 'theatrical');
    const extendedEditionSrc = mkEpSrc('i2-extended', 'iptv', '4K', 'extended');
    const resumeSame = (!savedProgress.edition || !sameEditionSrc.edition || savedProgress.edition === sameEditionSrc.edition) ? savedProgress.currentTimeSec : 0;
    const resumeDifferent = (!savedProgress.edition || !extendedEditionSrc.edition || savedProgress.edition === extendedEditionSrc.edition) ? savedProgress.currentTimeSec : 0;
    assert.equal(resumeSame, 1240);
    assert.equal(resumeDifferent, 0);
  });

  it('6. Pérdida de red, reconexión, altas/bajas, sincronización interrumpida, revocación, reentrada y anonimización estricta', async () => {
    const server = makeServer();
    const iptvMovie: MediaItem = {
      id: 'iptv-keep-1',
      kind: 'movie',
      title: 'Película IPTV Preservada',
      year: 2022,
      durationMinutes: 100,
      rating: 7.5,
      popularity: 50,
      genres: ['Acción'],
      synopsis: '',
      cast: [],
      ageRating: '+12',
      isKidsFriendly: false,
      ambientColor: '#141821',
      artworkPalette: { from: '#141821', via: '#202632', to: '#090B10', accent: '#8CCAFF', motif: 'cinema' },
      addedAt: Date.now(),
      sources: [
        {
          id: 'iptv-src-1',
          sourceId: 'iptv-main',
          sourceType: 'iptv',
          serverName: 'IPTV',
          url: 'https://iptv.example.invalid/1.mp4',
          format: 'mp4',
          quality: '1080p',
        },
      ],
    };

    // Initial healthy sync with 2 Plex movies
    const fetcherV1: PlexJsonFetcher = async (url) => {
      if (new URL(url).pathname.endsWith('/library/sections')) {
        return { ok: true, status: 200, data: { MediaContainer: { Directory: [{ key: '1', title: 'Cine', type: 'movie' }] } } };
      }
      return {
        ok: true,
        status: 200,
        data: { MediaContainer: { offset: 0, size: 2, totalSize: 2, Metadata: [makeRawMovie(1), makeRawMovie(2)] } },
      };
    };
    const syncV1 = await syncPlexServerFull({ server, fetcher: fetcherV1 });
    let catalog = reconcilePlexCatalogGeneration([iptvMovie], syncV1);
    assert.equal(catalog.length, 3); // 1 IPTV + 2 Plex

    // Network loss -> MUST preserve IPTV + 2 Plex movies intact
    const fetcherOffline: PlexJsonFetcher = async () => ({ ok: false, status: 0, error: 'Network offline' });
    const syncOffline = await syncPlexServerFull({ server, fetcher: fetcherOffline });
    assert.equal(syncOffline.serverOffline, true);
    catalog = reconcilePlexCatalogGeneration(catalog, syncOffline);
    assert.equal(catalog.length, 3, 'Pérdida de red no debe borrar catálogo previo');

    // Interrupted sync via AbortSignal -> MUST preserve previous cache
    const ac = new AbortController();
    ac.abort();
    const syncAborted = await syncPlexServerFull({ server, fetcher: fetcherV1, signal: ac.signal });
    catalog = reconcilePlexCatalogGeneration(catalog, syncAborted);
    assert.equal(catalog.length, 3, 'Sincronización interrumpida no debe borrar catálogo previo');

    // Reconnect with 1 removal (#1 removed) and 1 addition (#3 added)
    const fetcherV2: PlexJsonFetcher = async (url) => {
      if (new URL(url).pathname.endsWith('/library/sections')) {
        return { ok: true, status: 200, data: { MediaContainer: { Directory: [{ key: '1', title: 'Cine', type: 'movie' }] } } };
      }
      return {
        ok: true,
        status: 200,
        data: { MediaContainer: { offset: 0, size: 2, totalSize: 2, Metadata: [makeRawMovie(2), makeRawMovie(3)] } },
      };
    };
    const syncV2 = await syncPlexServerFull({ server, fetcher: fetcherV2 });
    catalog = reconcilePlexCatalogGeneration(catalog, syncV2);
    assert.equal(catalog.length, 3);
    assert.ok(catalog.some((m) => m.id === 'iptv-keep-1'), 'Otros proveedores intactos');
    assert.ok(!catalog.some((m) => m.title === 'Película Plex #1'), 'Baja confirmada eliminada');
    assert.ok(catalog.some((m) => m.title === 'Película Plex #3'), 'Alta confirmada añadida');

    // Set-diff audit + Localizar título + Strict anonymization check
    const audit = computePlexLibraryAudit({
      reports: [syncV2.report],
      savedCustomMedia: catalog,
      unifiedAllMedia: catalog,
    });
    assert.equal(audit[0].lostAtMappingKeys.length, 0);
    assert.equal(audit[0].lostAtStorageKeys.length, 0);
    assert.equal(audit[0].lostAtUnificationKeys.length, 0);

    const located = locateTitleAcrossPipeline({
      query: 'Película Plex #3',
      reports: [syncV2.report],
      savedCustomMedia: catalog,
      unifiedAllMedia: catalog,
    });
    assert.equal(located.lastPresentStage, '6. Listado visible');

    const anonReport = buildAnonymizedPlexReport(audit);
    assert.ok(!anonReport.includes('SUPER_SECRET_PLEX_TOKEN_999'), 'Nunca debe filtrar tokens');
    assert.ok(!anonReport.includes('plex-casa.example.invalid'), 'Nunca debe filtrar URLs privadas');
    assert.ok(!anonReport.includes('Plex Casa'), 'Debe anonimizar el nombre del servidor');

    // Access revocation (401/403) -> hides revoked server items immediately while keeping IPTV intact
    const fetcherRevoked: PlexJsonFetcher = async () => ({ ok: false, status: 403, error: 'Forbidden' });
    const syncRevoked = await syncPlexServerFull({ server, fetcher: fetcherRevoked });
    assert.equal(syncRevoked.serverRevoked, true);
    catalog = reconcilePlexCatalogGeneration(catalog, syncRevoked);
    assert.equal(catalog.length, 1);
    assert.equal(catalog[0].id, 'iptv-keep-1');
  });

  it('7. Sin límite de páginas (>550 páginas), respaldo XML/objeto único, reintento sin includeGuids y preservación de metadatos Plex al unificar', async () => {
    const server = makeServer();
    const section = { key: '10', title: 'Catálogo Masivo', type: 'movie' as const };

    // 7A. 560 pages of 2 items = 1120 movies -> MUST NOT stop at old 500-page safety cap!
    const totalItems = 1120;
    const hugeFetcher: PlexJsonFetcher = async (url) => {
      const parsed = new URL(url);
      const start = Number(parsed.searchParams.get('X-Plex-Container-Start') || '0');
      const size = Number(parsed.searchParams.get('X-Plex-Container-Size') || '2');
      const slice: Record<string, unknown>[] = [];
      for (let i = start; i < Math.min(start + size, totalItems); i++) {
        slice.push(makeRawMovie(i + 1));
      }
      return {
        ok: true,
        status: 200,
        data: {
          MediaContainer: {
            offset: start,
            size: slice.length,
            totalSize: totalItems,
            Metadata: slice,
          },
        },
      };
    };

    const hugeResult = await fetchPlexSectionPaginated({
      server,
      section,
      fetcher: hugeFetcher,
      pageSize: 2,
    });
    assert.equal(hugeResult.diagnostic.status, 'ok');
    assert.equal(hugeResult.items.length, totalItems, 'No debe haber ningún límite artificial de páginas ni de elementos');
    assert.equal(hugeResult.items[totalItems - 1].title, `Película Plex #${totalItems}`);

    // 7B. XML MediaContainer response + single-object Metadata on last page + transient 504 retry dropping includeGuids=1
    let sawFallbackWithoutGuids = false;
    let page1Attempts = 0;
    const xmlAndRetryFetcher: PlexJsonFetcher = async (url) => {
      const parsed = new URL(url);
      const start = Number(parsed.searchParams.get('X-Plex-Container-Start') || '0');
      if (start === 0) {
        // Return XML MediaContainer string instead of JSON
        return {
          ok: true,
          status: 200,
          data: `<?xml version="1.0" encoding="UTF-8"?>
<MediaContainer size="2" totalSize="3" offset="0">
  <Video ratingKey="901" key="/library/metadata/901" type="movie" title="Película XML Uno" year="2023" duration="6000000">
    <Media id="m901" videoResolution="1080"><Part id="p901" key="/library/parts/901/file.mkv" container="mkv"><Stream streamType="2" languageCode="spa" displayTitle="Castellano (España)" /></Part></Media>
  </Video>
  <Video ratingKey="902" key="/library/metadata/902" type="movie" title="Película XML Dos" year="2024" duration="6200000">
    <Media id="m902" videoResolution="4k"><Part id="p902" key="/library/parts/902/file.mkv" container="mkv" /></Media>
  </Video>
</MediaContainer>`,
        };
      }
      page1Attempts++;
      if (page1Attempts === 1) {
        return { ok: false, status: 504, error: 'Gateway Timeout' };
      }
      if (!parsed.searchParams.has('includeGuids')) {
        sawFallbackWithoutGuids = true;
      }
      // Return Metadata as a SINGLE OBJECT (not array) as some Plex proxies serialize 1-item pages
      return {
        ok: true,
        status: 200,
        data: {
          MediaContainer: {
            offset: 2,
            size: 1,
            totalSize: 3,
            Metadata: makeRawMovie(903),
          },
        },
      };
    };

    const xmlRes = await fetchPlexSectionPaginated({
      server,
      section,
      fetcher: xmlAndRetryFetcher,
      pageSize: 2,
    });
    assert.equal(xmlRes.diagnostic.status, 'ok');
    assert.equal(xmlRes.items.length, 3, 'Debe recuperar los 2 ítems XML y el ítem único tras reintento');
    assert.equal(sawFallbackWithoutGuids, true, 'En timeout debe reintentar sin includeGuids=1');
    assert.equal(xmlRes.items[0].title, 'Película XML Uno');
    assert.equal(xmlRes.items[2].title, 'Película Plex #903');

    // 7C. Unifying IPTV + Plex series MUST preserve plexSeriesMeta & plexCompositeKey
    const iptvSeries: MediaItem = {
      id: 'iptv-show-1',
      kind: 'series',
      title: 'Severance',
      year: 2022,
      imdbId: 'tt11280740',
      durationMinutes: 50,
      rating: 8.7,
      popularity: 90,
      genres: ['Drama'],
      synopsis: 'Sinopsis IPTV',
      cast: [],
      ageRating: '+16',
      isKidsFriendly: false,
      ambientColor: '#141821',
      artworkPalette: { from: '#141821', via: '#202632', to: '#090B10', accent: '#8CCAFF', motif: 'cinema' },
      addedAt: Date.now(),
      sources: [
        {
          id: 'iptv-s1',
          sourceId: 'iptv-main',
          sourceType: 'iptv',
          serverName: 'IPTV',
          url: 'https://iptv.example.invalid/s1.m3u8',
          format: 'hls',
          quality: '1080p',
        },
      ],
    };
    const plexSeries: MediaItem = {
      ...iptvSeries,
      id: 'plex-show-1',
      plexCompositeKey: 'default::primary::machine-alpha::777',
      plexMachineId: 'machine-alpha',
      plexRatingKey: '777',
      plexSectionKey: '2',
      plexSectionTitle: 'Series',
      plexSeriesMeta: {
        serverUrl: 'https://plex.example.invalid',
        plexToken: 'TOKEN',
        sourceId: 'plex-main',
        ratingKey: '777',
        serverName: 'Plex Casa',
        machineId: 'machine-alpha',
      },
      sources: [
        {
          id: 'plex-s1',
          sourceId: 'plex-main',
          sourceType: 'plex',
          serverName: 'Plex Casa',
          url: 'https://plex.example.invalid/library/metadata/777',
          format: 'mp4',
          quality: '4K',
        },
      ],
    };
    const unifiedShows = unifyCatalogWithMatchingEngine([iptvSeries, plexSeries]);
    assert.equal(unifiedShows.length, 1);
    assert.equal(unifiedShows[0].plexSeriesMeta?.ratingKey, '777');
    assert.equal(unifiedShows[0].plexCompositeKey, 'default::primary::machine-alpha::777');
  });
});

