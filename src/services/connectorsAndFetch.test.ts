import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzePlaylistHttpStreams, classifyIptvFetchError } from './iptvFetcher';
import {
  classifyEdgeHealthResponse,
  deriveSupabaseOAuthUrls,
  extractSupabaseProjectRef,
} from './edgeHealthService';
import { selectBestPlexConnections } from './plexAuthService';
import { classifyStremioResources, mapStremioLibraryItems } from './stremioAuthService';
import {
  parseStremioStreamMetadata,
  rankSourcesQualityFirst,
  splitPlayableAndP2pSources,
} from '../utils/qualityRanker';
import { buildCredentialFreeBackup } from './cloudSyncService';
import type { LiveChannel, MediaItem, PersistedState, StreamSource } from '../types/media';

describe('iptvFetcher diagnostics & http stream analysis', () => {
  it('classifies http:// on HTTPS page as mixed_content with local upload fallback', () => {
    const diag = classifyIptvFetchError({
      url: 'http://iptv.provider.example/get.php?type=m3u_plus',
      usedProxy: false,
      isHttpsPage: true,
      hasSupabaseSession: false,
      supabaseConfigured: false,
    });
    assert.equal(diag.cause, 'mixed_content');
    assert.equal(diag.suggestLocalFileUpload, true);
    assert.match(diag.title, /Mixed Content/i);
  });

  it('classifies HTTP 403 via proxy as cloud_ip_blocked with domestic IP / file fallback advice', () => {
    const diag = classifyIptvFetchError({
      url: 'http://provider.example/list.m3u',
      status: 403,
      code: 'CLOUD_IP_BLOCKED',
      usedProxy: true,
      isHttpsPage: true,
      hasSupabaseSession: true,
      supabaseConfigured: true,
    });
    assert.equal(diag.cause, 'cloud_ip_blocked');
    assert.equal(diag.httpStatus, 403);
    assert.equal(diag.suggestLocalFileUpload, true);
    assert.match(diag.detail, /IPs de servidores en la nube/i);
  });

  it('classifies 401, 404, timeout, SSRF_BLOCKED, SIZE_EXCEEDED, and CORS clearly without generic Failed to fetch', () => {
    const auth = classifyIptvFetchError({
      url: 'https://provider.example/list.m3u',
      status: 401,
      usedProxy: false,
      isHttpsPage: true,
      hasSupabaseSession: true,
      supabaseConfigured: true,
    });
    assert.equal(auth.cause, 'auth_invalid');

    const notFound = classifyIptvFetchError({
      url: 'https://provider.example/missing.m3u',
      status: 404,
      usedProxy: true,
      isHttpsPage: true,
      hasSupabaseSession: true,
      supabaseConfigured: true,
    });
    assert.equal(notFound.cause, 'not_found');

    const timeout = classifyIptvFetchError({
      url: 'https://provider.example/slow.m3u',
      status: 504,
      code: 'TIMEOUT',
      usedProxy: true,
      isHttpsPage: true,
      hasSupabaseSession: true,
      supabaseConfigured: true,
    });
    assert.equal(timeout.cause, 'timeout');

    const ssrf = classifyIptvFetchError({
      url: 'http://192.168.1.10/list.m3u',
      code: 'SSRF_BLOCKED',
      usedProxy: true,
      isHttpsPage: true,
      hasSupabaseSession: true,
      supabaseConfigured: true,
    });
    assert.equal(ssrf.cause, 'ssrf_blocked');

    const big = classifyIptvFetchError({
      url: 'https://provider.example/huge.m3u',
      status: 413,
      code: 'SIZE_EXCEEDED',
      usedProxy: true,
      isHttpsPage: true,
      hasSupabaseSession: true,
      supabaseConfigured: true,
    });
    assert.equal(big.cause, 'size_exceeded');

    const cors = classifyIptvFetchError({
      url: 'https://provider.example/list.m3u',
      rawError: 'TypeError: Failed to fetch',
      usedProxy: false,
      isHttpsPage: true,
      hasSupabaseSession: false,
      supabaseConfigured: false,
    });
    assert.equal(cors.cause, 'cors_blocked');
    assert.ok(!/failed to fetch/i.test(cors.detail));
  });

  it('counts unencrypted http:// streams across live channels and VOD items', () => {
    const channels: LiveChannel[] = [
      {
        id: 'ch1',
        sourceId: 'src1',
        playlistName: 'Mi Lista',
        number: 1,
        name: 'La 1',
        group: 'España',
        logoColor: '#2563eb',
        isKidsFriendly: true,
        streamUrl: 'http://stream.example/la1.m3u8',
        format: 'hls',
        quality: '1080p',
      },
      {
        id: 'ch2',
        sourceId: 'src1',
        playlistName: 'Mi Lista',
        number: 2,
        name: 'La 2',
        group: 'España',
        logoColor: '#10b981',
        isKidsFriendly: true,
        streamUrl: 'https://stream.example/la2.m3u8',
        format: 'hls',
        quality: '1080p',
      },
    ];
    const media: MediaItem[] = [
      {
        id: 'vod1',
        kind: 'movie',
        title: 'Película HTTP',
        year: 2024,
        durationMinutes: 100,
        rating: 7.5,
        popularity: 50,
        genres: ['Acción'],
        synopsis: '',
        cast: [],
        ageRating: '+12',
        isKidsFriendly: false,
        ambientColor: '#111111',
        artworkPalette: { from: '#111', via: '#222', to: '#333', accent: '#444', motif: 'cinema' },
        addedAt: Date.now(),
        sources: [
          {
            id: 's1',
            sourceId: 'src1',
            sourceType: 'iptv',
            serverName: 'IPTV',
            url: 'http://vod.example/movie.mp4',
            format: 'mp4',
            quality: '1080p',
          },
        ],
      },
    ];

    const summary = analyzePlaylistHttpStreams(channels, media);
    assert.deepEqual(summary, {
      httpChannelCount: 1,
      httpVodCount: 1,
      totalHttpCount: 2,
    });
  });
});

describe('edgeHealthService & Supabase OAuth URL derivation', () => {
  it('extracts project ref and derives exact Google & Supabase OAuth URLs', () => {
    assert.equal(extractSupabaseProjectRef('https://abcdefgh1234.supabase.co'), 'abcdefgh1234');
    assert.equal(extractSupabaseProjectRef('https://custom.example.com'), null);

    const urls = deriveSupabaseOAuthUrls('https://myproj99.supabase.co/', 'https://omnistream.vercel.app/');
    assert.equal(urls.projectRef, 'myproj99');
    assert.equal(urls.googleAuthorizedRedirectUri, 'https://myproj99.supabase.co/auth/v1/callback');
    assert.equal(urls.supabaseSiteUrl, 'https://omnistream.vercel.app');
    assert.equal(urls.supabaseWebRedirectUrl, 'https://omnistream.vercel.app/**');
    assert.equal(urls.supabaseAndroidRedirectUrl, 'com.omnistream.app://auth/callback');

    const manualUrls = deriveSupabaseOAuthUrls('', 'http://localhost:3000', 'demo-ref');
    assert.equal(manualUrls.googleAuthorizedRedirectUri, 'https://demo-ref.supabase.co/auth/v1/callback');
  });

  it('classifies Edge Function gateway responses into traffic-light statuses', () => {
    assert.equal(classifyEdgeHealthResponse(200).status, 'online');
    assert.equal(classifyEdgeHealthResponse(401).status, 'online');
    assert.equal(classifyEdgeHealthResponse(400).status, 'online');
    assert.equal(classifyEdgeHealthResponse(404).status, 'not_deployed');
    assert.equal(classifyEdgeHealthResponse(500).status, 'network_error');
    assert.equal(classifyEdgeHealthResponse(0).status, 'network_error');
  });
});

describe('plexAuthService connection prioritization', () => {
  const sampleConnections = [
    { protocol: 'http', address: '192.168.1.50', port: 32400, uri: 'http://192.168.1.50:32400', local: true, relay: false },
    { protocol: 'https', address: 'relay.plex.direct', port: 443, uri: 'https://relay.plex.direct', local: false, relay: true },
    { protocol: 'https', address: '192-168-1-50.abc.plex.direct', port: 32400, uri: 'https://192-168-1-50.abc.plex.direct:32400', local: true, relay: false },
    { protocol: 'https', address: '80-1-2-3.abc.plex.direct', port: 32400, uri: 'https://80-1-2-3.abc.plex.direct:32400', local: false, relay: false },
  ];

  it('orders direct remote HTTPS > direct local HTTPS > relay HTTPS > local HTTP on native APK', () => {
    const ordered = selectBestPlexConnections(sampleConnections, true);
    assert.equal(ordered.length, 4);
    assert.equal(ordered[0].uri, 'https://80-1-2-3.abc.plex.direct:32400');
    assert.equal(ordered[1].uri, 'https://192-168-1-50.abc.plex.direct:32400');
    assert.equal(ordered[2].kind, 'https_relay');
    assert.equal(ordered[3].kind, 'http_local');
  });

  it('filters out insecure local HTTP connections on HTTPS web origins', () => {
    const ordered = selectBestPlexConnections(sampleConnections, false);
    assert.equal(ordered.length, 3);
    assert.ok(ordered.every((c) => c.protocol === 'https'));
  });
});

describe('stremioAuthService addon classification & library mapping', () => {
  it('classifies both string and object manifest resources cleanly', () => {
    const resources = classifyStremioResources([
      'catalog',
      { name: 'stream' },
      { name: 'meta' },
      'subtitles',
    ]);
    assert.deepEqual(resources.sort(), ['catalog', 'meta', 'stream']);
  });

  it('maps Stremio libraryItem entries into watchlist, watched, and continue watching', () => {
    const mapped = mapStremioLibraryItems([
      {
        _id: 'tt15239678',
        name: 'Dune: Parte Dos',
        type: 'movie',
        year: 2024,
        poster: 'https://images.metahub.space/poster/medium/tt15239678/img',
        state: { timeOffset: 1_800_000, duration: 9_960_000, lastWatched: '2026-01-15T20:00:00.000Z' },
      },
      {
        _id: 'tt0903747',
        name: 'Breaking Bad',
        type: 'series',
        year: 2008,
        state: { flaggedWatched: 1, duration: 2_700_000 },
      },
      {
        _id: 'tt9999999',
        name: 'Eliminada',
        type: 'movie',
        removed: true,
      },
    ]);

    assert.deepEqual(mapped.watchlistIds, ['tt15239678', 'tt0903747']);
    assert.deepEqual(mapped.watchedMediaIds, ['tt0903747']);
    assert.ok(mapped.progress['tt15239678']);
    assert.equal(mapped.progress['tt15239678'].currentTimeSec, 1800);
    assert.equal(mapped.catalogStubs.length, 2);
  });
});

describe('qualityRanker P2P torrent handling & splitPlayableAndP2pSources', () => {
  it('parses direct HTTP/HLS streams as playable and infoHash streams as P2P with magnet + stremio deep link', () => {
    const direct = parseStremioStreamMetadata(
      {
        name: 'Debrid 4K HDR',
        title: 'Movie.2160p.DV.HEVC.12.4GB.ESP',
        url: 'https://cdn.example/stream/video.m3u8',
      },
      'Torrentio RD',
      'stremio-1',
      0,
      { kind: 'movie', imdbId: 'tt15239678' }
    );
    assert.ok(direct);
    assert.equal(direct.isP2p, false);
    assert.equal(direct.format, 'hls');
    assert.equal(direct.quality, '4K DV/HDR10+');

    const validHash = '0123456789abcdef0123456789abcdef01234567';
    const p2p = parseStremioStreamMetadata(
      {
        name: 'Torrentio\n4K HDR',
        title: 'Dune.2160p.HDR10.Castellano.18.2GB',
        infoHash: validHash,
        fileIdx: 2,
        sources: ['tracker:udp://tracker.example:1337'],
      },
      'Torrentio',
      'stremio-2',
      1,
      { kind: 'movie', imdbId: 'tt15239678' }
    );
    assert.ok(p2p);
    assert.equal(p2p.isP2p, true);
    assert.equal(p2p.url, '');
    assert.equal(p2p.infoHash, validHash);
    assert.equal(p2p.stremioDeepLink, 'stremio://detail/movie/tt15239678');
    assert.match(p2p.magnetUrl || '', new RegExp(`magnet:\\?xt=urn:btih:${validHash}`));

    const invalid = parseStremioStreamMetadata(
      { name: 'Broken', infoHash: 'not-a-valid-hash' },
      'BrokenAddon',
      'stremio-3',
      2
    );
    assert.equal(invalid, null);

    // Direct 1080p stream must ALWAYS rank ahead of 4K P2P torrent stream for built-in playback
    const direct1080: StreamSource = {
      ...direct,
      id: 'direct-1080',
      quality: '1080p',
      qualityScore: 70,
      isP2p: false,
    };
    const ranked = rankSourcesQualityFirst([p2p, direct1080]);
    assert.equal(ranked[0].id, 'direct-1080');
    assert.equal(ranked[1].isP2p, true);

    const split = splitPlayableAndP2pSources(ranked);
    assert.equal(split.playable.length, 1);
    assert.equal(split.p2p.length, 1);
  });
});

describe('cloudSyncService credential-free backup security', () => {
  it('omits plexAccount, stremioAccount, plexToken, and tmdbApiKey from layout-only exports', () => {
    const fakeState: PersistedState = {
      version: 5,
      settings: {
        appName: 'OmniStream',
        tmdbApiKey: 'secret-tmdb-key',
        corsProxyUrl: 'https://proxy.example',
        region: 'ES',
        language: 'es-ES',
        showDemoCatalog: false,
        hideEmptyGroups: false,
        hideDuplicateChannels: false,
        channelSortMode: 'default',
        groupSortMode: 'default',
        sourcePriority: ['plex', 'stremio', 'iptv', 'catalog'],
        preferredStreamFormat: 'auto',
        defaultEpgOffsetHours: 0,
      },
      activeProfileId: 'p1',
      profiles: [],
      sources: [
        {
          id: 'plex-1',
          type: 'plex',
          name: 'Mi Plex',
          enabled: true,
          createdAt: 1000,
          serverUrl: 'https://secret.plex.direct:32400',
          plexToken: 'PLEX-SECRET-TOKEN',
        },
      ],
      customMedia: [],
      customChannels: [],
      customEpg: [],
      channelOrder: [],
      groupOrder: [],
      channelCustomizations: {},
      groupCustomizations: {},
      favoriteChannelLists: [],
      plexAccount: {
        authToken: 'PLEX-ACCOUNT-SECRET',
        username: 'user',
        email: 'user@example.com',
        clientIdentifier: 'cid-123',
        connectedAt: 1000,
      },
      stremioAccount: {
        authKey: 'STREMIO-AUTH-SECRET',
        email: 'user@example.com',
        connectedAt: 1000,
      },
    };

    const exported = buildCredentialFreeBackup(fakeState);
    const json = JSON.stringify(exported);
    assert.ok(!json.includes('PLEX-SECRET-TOKEN'));
    assert.ok(!json.includes('PLEX-ACCOUNT-SECRET'));
    assert.ok(!json.includes('STREMIO-AUTH-SECRET'));
    assert.ok(!json.includes('secret-tmdb-key'));
    assert.equal('plexAccount' in exported, false);
    assert.equal('stremioAccount' in exported, false);
  });
});
