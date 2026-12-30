import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import {
  parseM3UContent,
  parseM3UContentAsync,
  resolveLiveChannels,
} from '../utils/mediaParsers';
import { MAX_M3U_BYTES, validateM3uPayloadSize } from '../utils/sanitizer';
import {
  buildXtreamCategoryMap,
  mapXtreamSeriesRows,
} from './sourceConnectors';
import type { LiveChannel } from '../types/media';

test('MAX_M3U_BYTES supports massive real-world IPTV playlists up to 200 MB', () => {
  assert.equal(MAX_M3U_BYTES, 200 * 1024 * 1024);
  const sample = '#EXTM3U\n#EXTINF:-1 group-title="ES",La 1\nhttp://example.com/live/1.ts\n';
  assert.equal(validateM3uPayloadSize(sample).ok, true);
});

test('parseM3UContent preserves commas inside titles and classifies Live, Movies, and Series accurately', () => {
  const m3u = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="la1.es" group-title="ESPAÑA | GENERAL",ES | La 1, Canal Oficial FHD',
    'http://iptv.example.com/live/u/p/101.ts',
    '#EXTINF:-1 tvg-logo="http://img.example.com/m1.jpg" group-title="VOD Peliculas 2025",El Bueno, el Feo y el Malo (1966) 4K',
    'http://iptv.example.com/movie/u/p/2001.mkv',
    '#EXTINF:-1 tvg-logo="http://img.example.com/s1.jpg" group-title="Series ES",La Casa de Papel S01E01 - Efectuar lo acordado',
    'http://iptv.example.com/series/u/p/3001.mp4',
    '#EXTINF:-1 tvg-logo="http://img.example.com/s1.jpg" group-title="Series ES",La Casa de Papel S01E02 - Imprudencias letales',
    'http://iptv.example.com/series/u/p/3002.mp4',
    '#EXTINF:-1 tvg-logo="http://img.example.com/s2.jpg" group-title="Anime",Attack on Titan 1x01',
    'http://iptv.example.com/series/u/p/4001.mkv',
  ].join('\n');

  const parsed = parseM3UContent(m3u, 'src-test', 'Mi Lista IPTV');
  assert.equal(parsed.channels.length, 1);
  assert.equal(parsed.channels[0].name, 'La 1, Canal Oficial');

  assert.equal(parsed.movies.length, 1);
  assert.equal(parsed.movies[0].title, 'El Bueno, el Feo y el Malo');
  assert.equal(parsed.movies[0].year, 1966);
  assert.equal(parsed.movies[0].catalogOrigin, 'user');
  assert.equal(parsed.movies[0].sources[0].sourceType, 'iptv');

  assert.equal(parsed.series.length, 2);
  const lcdp = parsed.series.find((s) => s.title.includes('Casa de Papel'));
  assert.ok(lcdp);
  assert.equal(lcdp.catalogOrigin, 'user');
  assert.equal(lcdp.episodes?.length, 2);
  assert.equal(lcdp.episodes?.[0].seasonNumber, 1);
  assert.equal(lcdp.episodes?.[0].episodeNumber, 1);
  assert.equal(lcdp.episodes?.[1].episodeNumber, 2);

  const aot = parsed.series.find((s) => s.title.includes('Attack on Titan'));
  assert.ok(aot);
  assert.equal(aot.episodes?.length, 1);
});

test('parseM3UContentAsync parses 5,000+ channels without dropping any entries', async () => {
  const lines: string[] = ['#EXTM3U'];
  for (let i = 1; i <= 5000; i++) {
    lines.push(`#EXTINF:-1 tvg-chno="${i}" group-title="Grupo ${i % 25}",Canal Test ${i}`);
    lines.push(`http://iptv.example.com/live/u/p/${i}.ts`);
  }
  const parsed = await parseM3UContentAsync(lines.join('\n'), 'src-big', 'Lista 5000');
  assert.equal(parsed.channels.length, 5000);
  assert.equal(parsed.channels[0].number, 1);
  assert.equal(parsed.channels[4999].number, 5000);
});

test('mapXtreamSeriesRows maps Xtream get_series catalog into Series MediaItems with lazy xtreamSeriesMeta', () => {
  const catMap = buildXtreamCategoryMap([
    { category_id: '42', category_name: 'SERIES ESPAÑA' },
    { category_id: '99', category_name: 'ANIME' },
  ]);

  const seriesItems = mapXtreamSeriesRows(
    [
      {
        series_id: 7788,
        name: 'ES | Breaking Bad (2008) 4K',
        cover: 'http://img.example.com/bb.jpg',
        plot: 'Un profesor de química se adentra en el mundo criminal.',
        cast: 'Bryan Cranston, Aaron Paul',
        genre: 'Drama, Crimen',
        releaseDate: '2008-01-20',
        rating_5based: 4.8,
        category_id: '42',
      },
      {
        series_id: 8899,
        name: 'One Piece',
        cover: 'https://img.example.com/op.jpg',
        category_id: '99',
        rating: '8.9',
      },
    ],
    catMap,
    { id: 'iptv-1', name: 'Servidor IPTV' },
    { server: 'http://panel.example.com:8080', username: 'u', password: 'p' }
  );

  assert.equal(seriesItems.length, 2);
  assert.equal(seriesItems[0].kind, 'series');
  assert.equal(seriesItems[0].title, 'Breaking Bad');
  assert.equal(seriesItems[0].year, 2008);
  assert.equal(seriesItems[0].rating, 9.6);
  assert.equal(seriesItems[0].catalogOrigin, 'user');
  assert.ok(seriesItems[0].genres.includes('SERIES ESPAÑA'));
  assert.equal(seriesItems[0].xtreamSeriesMeta?.seriesId, '7788');
  assert.equal(seriesItems[0].sources[0].sourceType, 'iptv');
  assert.equal(seriesItems[0].sources[0].url, 'xtream-series://7788');

  assert.equal(seriesItems[1].genres[0], 'ANIME');
  assert.equal(seriesItems[1].rating, 8.9);
});

test('resolveLiveChannels preserves natural order of 10,000+ channels even with empty channelOrder (no localStorage bloat)', () => {
  const channels: LiveChannel[] = Array.from({ length: 10_000 }, (_, i) => ({
    id: `ch-${i + 1}`,
    sourceId: 'src-1',
    playlistName: 'IPTV',
    number: i + 1,
    name: `Canal ${i + 1}`,
    group: `Grupo ${i % 50}`,
    logoColor: '#38bdf8',
    streamUrl: `http://iptv.example.com/live/u/p/${i + 1}.ts`,
    format: 'hls',
    quality: '1080p',
    isKidsFriendly: false,
  }));

  const resolved = resolveLiveChannels(channels, {
    channelOrder: [],
    channelCustomizations: {},
    groupCustomizations: {},
    sortMode: 'default',
    hideDuplicates: false,
  });

  assert.equal(resolved.length, 10_000);
  assert.equal(resolved[0].id, 'ch-1');
  assert.equal(resolved[9999].id, 'ch-10000');
});

test('configure-android.mjs writes LocalIptvRelay.java with /raw 120s gzip streaming endpoint', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnistream-android-test-'));
  try {
    const mainDir = path.join(tmpDir, 'android', 'app', 'src', 'main');
    fs.mkdirSync(mainDir, { recursive: true });
    fs.writeFileSync(
      path.join(mainDir, 'AndroidManifest.xml'),
      `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="OmniStream">
        <activity android:name=".MainActivity">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>`,
      'utf8'
    );

    const scriptPath = path.resolve('scripts/configure-android.mjs');
    execFileSync(process.execPath, [scriptPath], { cwd: tmpDir, stdio: 'pipe' });

    const relayPath = path.join(mainDir, 'java', 'com', 'omnistream', 'app', 'LocalIptvRelay.java');
    const relayJava = fs.readFileSync(relayPath, 'utf8');
    assert.ok(relayJava.includes('"/raw".equals(path)'), 'LocalIptvRelay must expose /raw endpoint');
    assert.ok(relayJava.includes('rawMode ? 120000 : 25000'), 'LocalIptvRelay /raw must use 120s readTimeout');
    assert.ok(relayJava.includes('rawMode ? "gzip, identity" : "identity"'), 'LocalIptvRelay /raw must request gzip');
    assert.ok(relayJava.includes('X-Final-Url'), 'LocalIptvRelay must expose X-Final-Url header');
    assert.ok(relayJava.includes('new GZIPInputStream(rawStream, 65536)'), 'LocalIptvRelay must decompress gzip');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
