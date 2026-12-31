import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import zlib from 'node:zlib';
import type { HttpOptions, HttpResponse } from '@capacitor/core';
import express from 'express';
import {
  buildXtreamPlaylistVariants,
  createIptvProxyRouter,
  IPTV_ROTATION_USER_AGENTS,
  isBlockedHostname,
  isBlockedIpv4,
  isBlockedIpv6,
  rewriteHlsManifestForProxy,
  validateProxyTargetUrl,
} from '../../server/iptvProxy';
import {
  classifyIptvFetchError,
  isDomainParkingHtml,
  redactUrlCredentials,
} from './iptvFetcher';
import {
  cleanIptvUrl,
  executeNativeCapacitorGet,
  findHeaderCaseInsensitive,
  NATIVE_IPTV_USER_AGENTS,
  parseXtreamCredentialsFromM3uUrl,
  resolveRedirectUrl,
  validateM3uTextContent,
} from './iptvTransport';
import { base64ToBytes } from './cryptoService';
import { resolveAndroidApkDownloadUrl } from '../components/AndroidApkModal';
import { buildXtreamCategoryMap } from './sourceConnectors';
import { extractEpgUrlFromM3uHeader } from '../utils/mediaParsers';
import {
  deriveXtreamHlsFallback,
  getPlayableCandidates,
  isDirectMpegTsUrl,
  wrapStreamForAndroidRelay,
  wrapStreamForViteProxy,
} from '../utils/streamCandidates';

test('anti-SSRF blocks private IPv4, loopback, link-local, metadata, and private IPv6 addresses', async () => {
  for (const ip of [
    '127.0.0.1',
    '127.12.34.56',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.169.254',
    '0.0.0.0',
    '100.64.0.1',
  ]) {
    assert.equal(isBlockedIpv4(ip), true, `Expected IPv4 ${ip} to be blocked`);
  }

  assert.equal(isBlockedIpv4('8.8.8.8'), false);
  assert.equal(isBlockedIpv4('1.1.1.1'), false);

  for (const ip6 of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) {
    assert.equal(isBlockedIpv6(ip6), true, `Expected IPv6 ${ip6} to be blocked`);
  }

  assert.equal(isBlockedIpv6('2606:4700:4700::1111'), false);

  for (const host of ['localhost', 'sub.localhost', 'router.local', 'db.internal', 'metadata.google.internal']) {
    assert.equal(isBlockedHostname(host), true, `Expected hostname ${host} to be blocked`);
  }

  for (const badUrl of [
    'http://127.0.0.1:8080/lista.m3u',
    'http://localhost:3000/secret',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/playlist.m3u8',
    'http://192.168.1.1/status',
    'http://[::1]/playlist.m3u',
    'ftp://example.com/list.m3u',
    'file:///etc/passwd',
  ]) {
    const res = await validateProxyTargetUrl(badUrl);
    assert.equal(res.ok, false, `Expected ${badUrl} to be rejected`);
  }
});

test('rewriteHlsManifestForProxy rewrites relative segments, absolute URLs, and URI="..." attributes', () => {
  const base = 'http://cdn.provider.example:8080/live/ch1/index.m3u8?token=abc';
  const manifest = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-KEY:METHOD=AES-128,URI="keys/key1.bin",IV=0x0001',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="ES",URI="audio/es.m3u8"',
    '#EXTINF:6.0,',
    'seg_001.ts',
    '#EXTINF:6.0,',
    '/live/ch1/seg_002.ts?k=2',
    '#EXTINF:6.0,',
    'http://edge.provider.example/hls/seg_003.ts',
  ].join('\n');

  const rewritten = rewriteHlsManifestForProxy(manifest, base);

  assert.ok(
    rewritten.includes(
      `URI="/api/iptv/stream?url=${encodeURIComponent('http://cdn.provider.example:8080/live/ch1/keys/key1.bin')}"`
    )
  );
  assert.ok(
    rewritten.includes(
      `URI="/api/iptv/stream?url=${encodeURIComponent('http://cdn.provider.example:8080/live/ch1/init.mp4')}"`
    )
  );
  assert.ok(
    rewritten.includes(
      `URI="/api/iptv/stream?url=${encodeURIComponent('http://cdn.provider.example:8080/live/ch1/audio/es.m3u8')}"`
    )
  );
  assert.ok(
    rewritten.includes(
      `/api/iptv/stream?url=${encodeURIComponent('http://cdn.provider.example:8080/live/ch1/seg_001.ts')}`
    )
  );
  assert.ok(
    rewritten.includes(
      `/api/iptv/stream?url=${encodeURIComponent('http://cdn.provider.example:8080/live/ch1/seg_002.ts?k=2')}`
    )
  );
  assert.ok(
    rewritten.includes(
      `/api/iptv/stream?url=${encodeURIComponent('http://edge.provider.example/hls/seg_003.ts')}`
    )
  );
});

test('cleanIptvUrl, case-insensitive Location resolution, and M3U/HTML 120-char validation', () => {
  assert.equal(
    cleanIptvUrl('  http://tv.example.com:8080/get.php?user=a\n&pass=b \t '),
    'http://tv.example.com:8080/get.php?user=a&pass=b'
  );

  assert.equal(
    findHeaderCaseInsensitive({ LoCaTiOn: 'https://cdn.example/list.m3u' }, 'location'),
    'https://cdn.example/list.m3u'
  );
  assert.equal(
    resolveRedirectUrl({ LOCATION: '/v2/playlist.m3u?ok=1' }, 'http://iptv.example:8080/get.php'),
    'http://iptv.example:8080/v2/playlist.m3u?ok=1'
  );

  assert.equal(validateM3uTextContent('#EXTM3U\n#EXTINF:-1,La 1\nhttp://a.tv/1.m3u8').valid, true);
  assert.equal(validateM3uTextContent('#EXTINF:-1,Canal Sin Cabecera\nhttp://a.tv/1.ts').valid, true);

  const htmlRes = validateM3uTextContent('<!DOCTYPE html><html><head><title>Cloudflare 403</title></head><body>Blocked</body></html>');
  assert.equal(htmlRes.valid, false);
  assert.equal(htmlRes.isHtmlPage, true);
  assert.ok((htmlRes.preview || '').includes('<!DOCTYPE html>'));
  assert.ok((htmlRes.preview || '').length <= 120);

  const emptyRes = validateM3uTextContent('   ');
  assert.equal(emptyRes.valid, false);
});

test('executeNativeCapacitorGet handles manual http<->https redirects preserving User-Agent and disableRedirects:true', async () => {
  const calls: HttpOptions[] = [];
  const fakeHttpGet = async (opts: HttpOptions): Promise<HttpResponse> => {
    calls.push(opts);
    if (calls.length === 1) {
      return {
        status: 302,
        headers: { LoCaTiOn: 'https://secure.provider.example/step2' },
        url: opts.url,
        data: '',
      };
    }
    if (calls.length === 2) {
      return {
        status: 307,
        headers: { location: 'http://edge.provider.example:8080/final.m3u8' },
        url: opts.url,
        data: '',
      };
    }
    return {
      status: 200,
      headers: { 'content-type': 'application/x-mpegURL' },
      url: opts.url,
      data: '#EXTM3U\n#EXTINF:-1,La 1 HD\nhttp://edge.provider.example:8080/live/1.m3u8',
    };
  };

  const res = await executeNativeCapacitorGet(
    'http://start.provider.example/get.php?type=m3u_plus',
    { kind: 'm3u' },
    fakeHttpGet,
    'android'
  );

  assert.equal(res.ok, true);
  assert.equal(res.redirectCount, 2);
  assert.equal(res.finalUrl, 'http://edge.provider.example:8080/final.m3u8');
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.disableRedirects, true);
    assert.equal(call.responseType, 'text');
    assert.equal(call.connectTimeout, 25_000);
    assert.equal(call.readTimeout, 120_000);
    assert.equal(call.headers?.['User-Agent'], NATIVE_IPTV_USER_AGENTS[0]);
    assert.equal(call.headers?.Accept, '*/*');
  }
});

test('executeNativeCapacitorGet rotates User-Agent on 403 and NEVER reports Bloqueo CORS on native Android errors', async () => {
  const seenUas: string[] = [];
  const fakeRotateGet = async (opts: HttpOptions): Promise<HttpResponse> => {
    seenUas.push(opts.headers?.['User-Agent'] || '');
    if (seenUas.length === 1) {
      return { status: 403, headers: {}, url: opts.url, data: 'Forbidden UA' };
    }
    return {
      status: 200,
      headers: {},
      url: opts.url,
      data: '#EXTM3U\n#EXTINF:-1,Canal OK\nhttp://tv.example/ch.m3u8',
    };
  };

  const rotated = await executeNativeCapacitorGet(
    'http://tv.example/list.m3u',
    { kind: 'm3u' },
    fakeRotateGet,
    'android'
  );
  assert.equal(rotated.ok, true);
  assert.deepEqual(seenUas, ['VLC/3.0.20 LibVLC/3.0.20', 'IPTVSmartersPro']);

  // Native exception containing "network" MUST NOT be mislabeled as "Bloqueo CORS"
  const fakeNativeError = async (): Promise<HttpResponse> => {
    throw new Error('java.io.IOException: Network is unreachable (CLEARTEXT failed)');
  };
  const failed = await executeNativeCapacitorGet(
    'http://tv.example:8080/list.m3u',
    { kind: 'm3u' },
    fakeNativeError,
    'android'
  );
  assert.equal(failed.ok, false);
  assert.ok(failed.diagnostic);
  assert.notEqual(failed.diagnostic.cause, 'cors_blocked');
  assert.ok(!/Bloqueo CORS/i.test(failed.diagnostic.title));
  assert.ok(!/Bloqueo CORS/i.test(failed.diagnostic.detail));
  assert.equal(failed.diagnostic.technical?.transportUsed, 'CapacitorHttp');
  assert.equal(failed.diagnostic.technical?.isNativePlatform, true);
  assert.equal(failed.diagnostic.technical?.platform, 'android');
  assert.match(failed.diagnostic.technical?.errorMessage || '', /CLEARTEXT failed/);

  // HTML page returned with HTTP 200 includes first 120 chars preview
  const fakeHtml = async (opts: HttpOptions): Promise<HttpResponse> => ({
    status: 200,
    headers: { 'content-type': 'text/html' },
    url: opts.url,
    data: '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Cloudflare challenge</body></html>',
  });
  const htmlResult = await executeNativeCapacitorGet(
    'http://tv.example/expired.m3u',
    { kind: 'm3u' },
    fakeHtml,
    'android'
  );
  assert.equal(htmlResult.ok, false);
  assert.equal(htmlResult.diagnostic?.cause, 'html_response');
  assert.match(htmlResult.diagnostic?.detail || '', /Just a moment/);
  assert.match(htmlResult.diagnostic?.technical?.responsePreview || '', /<!DOCTYPE html>/);

  // Pure classifyIptvFetchError with isNativePlatform:true never returns cors_blocked
  const nativeDiag = classifyIptvFetchError({
    url: 'http://iptv.example/list.m3u',
    rawError: 'Network error: ECONNRESET',
    usedProxy: false,
    isHttpsPage: true,
    hasSupabaseSession: false,
    supabaseConfigured: false,
    isNativePlatform: true,
    platform: 'android',
  });
  assert.equal(nativeDiag.cause, 'native_error');
  assert.ok(!/CORS/i.test(nativeDiag.title));
  assert.ok(nativeDiag.detail.includes('ECONNRESET'));
});

test('deriveXtreamHlsFallback converts .ts and extensionless Xtream URLs to .m3u8', () => {
  assert.equal(
    deriveXtreamHlsFallback('http://iptv.example.com:8080/live/user1/pass1/12345.ts'),
    'http://iptv.example.com:8080/live/user1/pass1/12345.m3u8'
  );
  assert.equal(
    deriveXtreamHlsFallback('http://iptv.example.com:8080/user1/pass1/12345'),
    'http://iptv.example.com:8080/user1/pass1/12345.m3u8'
  );
  assert.equal(
    deriveXtreamHlsFallback('http://iptv.example.com:8080/live/user1/pass1/98765?token=xyz'),
    'http://iptv.example.com:8080/live/user1/pass1/98765.m3u8?token=xyz'
  );
  assert.equal(
    deriveXtreamHlsFallback('http://iptv.example.com:8080/stream.m3u8'),
    null
  );
  assert.equal(
    deriveXtreamHlsFallback('http://iptv.example.com:8080/movie/u/p/55.mp4'),
    null
  );
  assert.equal(isDirectMpegTsUrl('http://iptv.example.com:8080/user1/pass1/12345'), true);
});

test('getPlayableCandidates uses direct native playback on Android and /api/iptv/stream on Web preview', () => {
  const androidHls = getPlayableCandidates('http://tv.example.com/live/ch1.m3u8', {
    isNative: true,
    viteProxyActive: true,
  });
  assert.equal(androidHls.length, 2);
  assert.equal(androidHls[0].engineHint, 'native');
  assert.equal(androidHls[0].url, 'http://tv.example.com/live/ch1.m3u8');
  assert.equal(androidHls[0].isProxied, false);
  assert.equal(androidHls[1].engineHint, 'hls');
  assert.equal(androidHls[1].isProxied, false);

  const androidXtream = getPlayableCandidates('http://tv.example.com:8080/user/pass/4455', {
    isNative: true,
  });
  assert.equal(androidXtream[0].engineHint, 'native');
  assert.equal(androidXtream[0].url, 'http://tv.example.com:8080/user/pass/4455.m3u8');
  assert.equal(androidXtream.some((c) => c.engineHint === 'mpegts' && c.url === 'http://tv.example.com:8080/user/pass/4455'), true);
  assert.equal(androidXtream.every((c) => !c.isProxied), true);

  const webXtream = getPlayableCandidates('http://tv.example.com:8080/live/u/p/7788.ts', {
    isNative: false,
    viteProxyActive: true,
  });
  assert.equal(webXtream[0].engineHint, 'mpegts');
  assert.equal(webXtream[0].url, wrapStreamForViteProxy('http://tv.example.com:8080/live/u/p/7788.ts'));
  assert.equal(webXtream[0].isProxied, true);
  assert.equal(webXtream[1].engineHint, 'hls');
  assert.equal(webXtream[1].url, wrapStreamForViteProxy('http://tv.example.com:8080/live/u/p/7788.m3u8'));
  assert.equal(webXtream[1].isXtreamHlsFallback, true);

  const webHttpsHls = getPlayableCandidates('https://cdn.example.com/live/ch.m3u8', {
    isNative: false,
    viteProxyActive: true,
  });
  assert.equal(webHttpsHls[0].engineHint, 'hls');
  assert.equal(webHttpsHls[0].url, 'https://cdn.example.com/live/ch.m3u8');
  assert.equal(webHttpsHls[0].isProxied, false);
  assert.equal(webHttpsHls[1].engineHint, 'hls');
  assert.equal(webHttpsHls[1].url, wrapStreamForViteProxy('https://cdn.example.com/live/ch.m3u8'));
  assert.equal(webHttpsHls[1].isProxied, true);
});

test('server IPTV proxy starts with TiviMate UA, rotates past 502, decompresses gzip, and tries Xtream output=m3u8 fallback', async () => {
  assert.equal(IPTV_ROTATION_USER_AGENTS[0], 'TiviMate/4.7.0 (Linux; Android 13)');
  const variants = buildXtreamPlaylistVariants(
    'http://panel.example.com/get.php?username=u&password=p&type=m3u_plus&output=ts'
  );
  assert.equal(variants.length, 2);
  assert.match(variants[1], /output=m3u8/);

  const seenByPath: Record<string, string[]> = {
    rotate502: [],
    gzip: [],
    xtreamTs: [],
    xtreamHls: [],
  };

  // Start mock quirky IPTV upstream server
  const upstream = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const ua = String(req.headers['user-agent'] || '');

    if (reqUrl.pathname === '/rotate-502.m3u') {
      seenByPath.rotate502.push(ua);
      if (ua.includes('TiviMate')) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('Bad Gateway for TiviMate');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/x-mpegURL' });
      res.end('#EXTM3U\n#EXTINF:-1 group-title="Noticias",Canal Rotado HD\nhttp://127.0.0.1/live/1.m3u8\n');
      return;
    }

    if (reqUrl.pathname === '/gzipped.m3u') {
      seenByPath.gzip.push(ua);
      const gz = zlib.gzipSync(
        Buffer.from('#EXTM3U\n#EXTINF:-1 group-title="Cine",Canal Gzip 4K\nhttp://127.0.0.1/live/2.m3u8\n', 'utf8')
      );
      res.writeHead(200, {
        'Content-Type': 'application/x-mpegURL',
        'Content-Encoding': 'gzip',
      });
      res.end(gz);
      return;
    }

    if (reqUrl.pathname === '/get.php') {
      const output = reqUrl.searchParams.get('output');
      if (output === 'ts') {
        seenByPath.xtreamTs.push(ua);
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('TS playlist disabled');
        return;
      }
      seenByPath.xtreamHls.push(ua);
      res.writeHead(200, { 'Content-Type': 'application/x-mpegURL' });
      res.end('#EXTM3U\n#EXTINF:-1 group-title="Deportes",Canal Xtream HLS\nhttp://127.0.0.1/live/3.m3u8\n');
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
  const upstreamPort = (upstream.address() as { port: number }).port;

  // Start Express test server mounting createIptvProxyRouter with loopback allowed only for this unit test
  const app = express();
  app.use(
    '/api/iptv',
    createIptvProxyRouter({
      validateTargetFn: async (rawUrl: string) => ({
        ok: true,
        url: new URL(rawUrl),
        resolvedIp: '127.0.0.1',
        family: 4,
      }),
    })
  );
  const proxyServer = http.createServer(app);
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', () => resolve()));
  const proxyPort = (proxyServer.address() as { port: number }).port;

  try {
    // 1) HTTP 502 on TiviMate -> rotates to IPTVSmartersPro and succeeds
    const r1 = await fetch(`http://127.0.0.1:${proxyPort}/api/iptv/fetch-playlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${upstreamPort}/rotate-502.m3u` }),
    });
    assert.equal(r1.status, 200);
    const t1 = await r1.text();
    assert.match(t1, /Canal Rotado HD/);
    assert.equal(r1.headers.get('x-user-agent-used'), 'IPTVSmartersPro');
    assert.deepEqual(seenByPath.rotate502, [
      'TiviMate/4.7.0 (Linux; Android 13)',
      'IPTVSmartersPro',
    ]);

    // 2) Gzip-compressed M3U -> transparently decompressed to UTF-8
    const r2 = await fetch(`http://127.0.0.1:${proxyPort}/api/iptv/fetch-playlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${upstreamPort}/gzipped.m3u` }),
    });
    assert.equal(r2.status, 200);
    const t2 = await r2.text();
    assert.match(t2, /#EXTM3U/);
    assert.match(t2, /Canal Gzip 4K/);

    // 3) Xtream output=ts returns 502 -> automatically falls back to output=m3u8 and succeeds
    const r3 = await fetch(`http://127.0.0.1:${proxyPort}/api/iptv/fetch-playlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `http://127.0.0.1:${upstreamPort}/get.php?username=demo&password=demo&type=m3u_plus&output=ts`,
      }),
    });
    assert.equal(r3.status, 200);
    const t3 = await r3.text();
    assert.match(t3, /Canal Xtream HLS/);
    assert.ok(seenByPath.xtreamTs.length >= 1);
    assert.ok(seenByPath.xtreamHls.length >= 1);
  } finally {
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test('parseXtreamCredentialsFromM3uUrl extracts server/user/pass and proxy detects CLOUD_DATACENTER_BLOCKED when root is alive but playlist drops TCP', async () => {
  const creds = parseXtreamCredentialsFromM3uUrl(
    'http://panel.example.org:8080/get.php?username=alice&password=secret&type=m3u_plus&output=ts'
  );
  assert.deepEqual(creds, {
    server: 'http://panel.example.org:8080',
    username: 'alice',
    password: 'secret',
  });
  assert.equal(parseXtreamCredentialsFromM3uUrl('http://example.org/channels.m3u'), null);

  // Mock nginx `return 444` datacenter block: `/` returns 200 OK while `/get.php` drops socket!
  const upstream = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>Welcome to nginx!</body></html>');
      return;
    }
    // Simulate nginx `return 444;` (destroy socket immediately)
    req.socket.destroy();
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
  const upstreamPort = (upstream.address() as { port: number }).port;

  const app = express();
  app.use(
    '/api/iptv',
    createIptvProxyRouter({
      validateTargetFn: async (rawUrl: string) => ({
        ok: true,
        url: new URL(rawUrl),
        resolvedIp: '127.0.0.1',
        family: 4,
      }),
    })
  );
  const proxyServer = http.createServer(app);
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', () => resolve()));
  const proxyPort = (proxyServer.address() as { port: number }).port;

  try {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/api/iptv/fetch-playlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `http://127.0.0.1:${upstreamPort}/get.php?username=demo&password=demo&type=m3u_plus&output=ts`,
      }),
    });
    assert.equal(res.status, 502);
    const body = (await res.json()) as { code?: string; reason?: string };
    assert.equal(body.code, 'CLOUD_DATACENTER_BLOCKED');
    assert.match(body.reason || '', /anti-datacenter|servidores en la nube/i);

    const diag = classifyIptvFetchError({
      url: 'http://panel.example.org/get.php?username=a&password=b',
      status: 502,
      code: 'CLOUD_DATACENTER_BLOCKED',
      rawError: body.reason,
      usedProxy: true,
      isHttpsPage: true,
      hasSupabaseSession: false,
      supabaseConfigured: false,
    });
    assert.equal(diag.cause, 'cloud_ip_blocked');
    assert.match(diag.title, /panel\.example\.org/);
  } finally {
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test('Android native APK uses 127.0.0.1 loopback relay for raw .ts, .m3u8, and .mp4 streams without cloud proxy', () => {
  const relay = { port: 41234, token: 'abc123token', baseUrl: 'http://127.0.0.1:41234' };
  const tsUrl = 'http://provider.example:8080/live/alice/secret/4501.ts';
  const tsCandidates = getPlayableCandidates(tsUrl, { isNative: true, androidRelay: relay });

  assert.ok(tsCandidates.length >= 4);
  assert.equal(tsCandidates[0].engineHint, 'mpegts');
  assert.equal(tsCandidates[0].isAndroidRelay, true);
  assert.equal(tsCandidates[0].isProxied, false);
  assert.equal(tsCandidates[0].url, wrapStreamForAndroidRelay(tsUrl, relay));

  // Second candidate is Xtream .m3u8 HLS fallback via loopback relay
  assert.equal(tsCandidates[1].engineHint, 'hls');
  assert.equal(tsCandidates[1].isAndroidRelay, true);
  assert.equal(tsCandidates[1].isXtreamHlsFallback, true);
  assert.ok(tsCandidates[1].rawUrl.endsWith('/4501.m3u8'));

  // Never route native Android through cloud /api/iptv/stream
  assert.ok(tsCandidates.every((c) => !c.url.startsWith('/api/iptv/stream')));

  const hlsCandidates = getPlayableCandidates('http://provider.example/ch1.m3u8', {
    isNative: true,
    androidRelay: relay,
  });
  assert.equal(hlsCandidates[0].engineHint, 'hls');
  assert.equal(hlsCandidates[0].isAndroidRelay, true);

  const mp4Candidates = getPlayableCandidates('http://provider.example/movie.mp4', {
    isNative: true,
    androidRelay: relay,
  });
  assert.equal(mp4Candidates[0].engineHint, 'native');
  assert.equal(mp4Candidates[0].isAndroidRelay, true);
});

test('base64ToBytes decodes multi-line Android CapacitorHttp base64 and resolveAndroidApkDownloadUrl builds GitHub Releases URL', () => {
  const bytes = base64ToBytes('SGVs\r\nbG8g\nQW5kcm9pZA==\n');
  assert.equal(new TextDecoder().decode(bytes), 'Hello Android');

  assert.equal(
    resolveAndroidApkDownloadUrl('octocat/omnistream'),
    'https://github.com/octocat/omnistream/releases/download/latest-apk/OmniStream-Universal-TV-Mobile.apk'
  );
  assert.equal(
    resolveAndroidApkDownloadUrl('https://github.com/octocat/omnistream.git'),
    'https://github.com/octocat/omnistream/releases/download/latest-apk/OmniStream-Universal-TV-Mobile.apk'
  );
  assert.equal(
    resolveAndroidApkDownloadUrl('https://cdn.example.com/OmniStream.apk'),
    'https://cdn.example.com/OmniStream.apk'
  );
  assert.equal(resolveAndroidApkDownloadUrl('not valid'), null);
});

test('extractEpgUrlFromM3uHeader auto-discovers url-tvg and x-tvg-url like TiviMate', () => {
  assert.equal(
    extractEpgUrlFromM3uHeader(
      '#EXTM3U url-tvg="http://epg.example.org/xmltv.php?u=1&p=2,https://backup.example.org/epg.xml"\n#EXTINF:-1,La 1\nhttp://tv.example/1.ts'
    ),
    'http://epg.example.org/xmltv.php?u=1&p=2'
  );
  assert.equal(
    extractEpgUrlFromM3uHeader(
      "\uFEFF#EXTM3U x-tvg-url='https://guide.example.org/es.xml'\n#EXTINF:-1,Antena 3\nhttp://tv.example/2.ts"
    ),
    'https://guide.example.org/es.xml'
  );
  assert.equal(extractEpgUrlFromM3uHeader('#EXTM3U\n#EXTINF:-1,Canal\nhttp://tv.example/3.ts'), null);
});

test('buildXtreamCategoryMap resolves numeric Xtream category_id values to real category names', () => {
  const map = buildXtreamCategoryMap([
    { category_id: '14', category_name: 'ES | Deportes' },
    { category_id: 27, category_name: 'ES | Cine 4K' },
    { category_id: '', category_name: 'Ignored' },
    null,
  ]);
  assert.equal(map.get('14'), 'ES | Deportes');
  assert.equal(map.get('27'), 'ES | Cine 4K');
  assert.equal(map.size, 2);
});

test('executeNativeCapacitorGet rotates User-Agent on HTML decoy and falls back from output=ts to output=m3u8', async () => {
  // 1) Server returns HTML decoy on UA #1 (VLC), real M3U on UA #2 (IPTVSmartersPro)
  const uasSeen: string[] = [];
  const fakeDecoyByUa = async (opts: HttpOptions): Promise<HttpResponse> => {
    const ua = opts.headers?.['User-Agent'] || '';
    uasSeen.push(ua);
    if (uasSeen.length === 1) {
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        url: opts.url,
        data: '<html><body>Access check</body></html>',
      };
    }
    return {
      status: 200,
      headers: { 'content-type': 'audio/x-mpegurl' },
      url: opts.url,
      data: '#EXTM3U\n#EXTINF:-1,La 1 HD\nhttp://tv.example/live/1.m3u8',
    };
  };

  const uaRecovered = await executeNativeCapacitorGet(
    'http://panel.example/list.m3u',
    { kind: 'm3u' },
    fakeDecoyByUa,
    'android'
  );
  assert.equal(uaRecovered.ok, true);
  assert.deepEqual(uasSeen, ['VLC/3.0.20 LibVLC/3.0.20', 'IPTVSmartersPro']);

  // 2) Xtream get.php?...&output=ts returns HTML on all UAs, but output=m3u8 succeeds!
  const urlsSeen: string[] = [];
  const fakeOutputFallback = async (opts: HttpOptions): Promise<HttpResponse> => {
    urlsSeen.push(opts.url);
    if (opts.url.includes('output=m3u8')) {
      return {
        status: 200,
        headers: {},
        url: opts.url,
        data: '#EXTM3U\n#EXTINF:-1,Antena 3\nhttp://panel.example/live/u/p/2.m3u8',
      };
    }
    return {
      status: 200,
      headers: { 'content-type': 'text/html' },
      url: opts.url,
      data: '<html><body>Invalid output format</body></html>',
    };
  };

  const outputRecovered = await executeNativeCapacitorGet(
    'http://panel.example:8080/get.php?username=u1&password=p1&type=m3u_plus&output=ts',
    { kind: 'm3u' },
    fakeOutputFallback,
    'android'
  );
  assert.equal(outputRecovered.ok, true);
  assert.ok(urlsSeen.some((u) => u.includes('output=m3u8')));
});

test('domain-parking HTML (AboveDomains forsale.min.js) fails fast with clear diagnosis and redacts credentials', async () => {
  const parkedHtml =
    '<html> <head ><script async="" src="https://assets.abovedomains.com/javascript/forsale.min.js?d=best-supo.org"></script></head></html>';
  assert.equal(isDomainParkingHtml(parkedHtml), true);

  let callCount = 0;
  const fakeParked = async (opts: HttpOptions): Promise<HttpResponse> => {
    callCount++;
    return {
      status: 200,
      headers: { 'content-type': 'text/html' },
      url: opts.url,
      data: parkedHtml,
    };
  };

  const secretUrl =
    'http://best-supo.org/get.php?username=mySecretUser123&password=mySecretPass456&type=m3u_plus&output=ts';
  const result = await executeNativeCapacitorGet(secretUrl, { kind: 'm3u' }, fakeParked, 'android');

  assert.equal(result.ok, false);
  assert.equal(callCount, 1, 'Dominio aparcado debe fallar rápido sin reintentos inútiles');
  assert.equal(result.diagnostic?.cause, 'html_response');
  assert.match(result.diagnostic?.title || '', /caducado o aparcado en venta/i);
  assert.match(result.diagnostic?.detail || '', /puerto específico/i);

  // Credentials MUST NEVER appear in diagnostic technical URLs or detail
  const serialized = JSON.stringify(result.diagnostic);
  assert.ok(!serialized.includes('mySecretUser123'), 'El usuario nunca debe aparecer en el diagnóstico');
  assert.ok(!serialized.includes('mySecretPass456'), 'La contraseña nunca debe aparecer en el diagnóstico');
  assert.equal(
    redactUrlCredentials(secretUrl),
    'http://best-supo.org/get.php?username=***&password=***&type=m3u_plus&output=ts'
  );
});

