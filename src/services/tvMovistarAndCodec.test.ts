import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  detectGroupCountryTag,
  detectIptvGroupsSummary,
  getMediaItemIptvGroup,
  getTvGroupCategoryKind,
  summarizeMediaIptvGroups,
} from '../utils/mediaParsers';
import type { LiveChannel, MediaItem } from '../types/media';

test('detectGroupCountryTag accurately separates Spain (ES) from UK/foreign Movistar & international groups', () => {
  // Spain domestic bouquets
  assert.equal(detectGroupCountryTag('ES | MOVISTAR+'), 'ES');
  assert.equal(detectGroupCountryTag('Movistar Deportes'), 'ES');
  assert.equal(detectGroupCountryTag('TDT España'), 'ES');
  assert.equal(detectGroupCountryTag('LaLiga TV HD'), 'ES');

  // Foreign mirrors containing Movistar MUST NOT be tagged ES
  assert.equal(detectGroupCountryTag('Movistar UK'), 'UK');
  assert.equal(detectGroupCountryTag('Movistar en UK'), 'UK');
  assert.equal(detectGroupCountryTag('UK | Movistar Sports'), 'UK');
  assert.equal(detectGroupCountryTag('UK | SKY SPORTS FHD'), 'UK');

  // Other regions & Adult
  assert.equal(detectGroupCountryTag('FR | CANAL+ CINEMA'), 'FR');
  assert.equal(detectGroupCountryTag('DE | SKY BUNDESLIGA'), 'DE');
  assert.equal(detectGroupCountryTag('IT | DAZN SERIE A'), 'IT');
  assert.equal(detectGroupCountryTag('AR | BEIN SPORTS'), 'AR');
  assert.equal(detectGroupCountryTag('MX | DEPORTES'), 'LATAM');
  assert.equal(detectGroupCountryTag('XXX | ADULTOS +18'), 'ADULT');
});

test('detectIptvGroupsSummary classifies mixed international playlist for 1-click Solo España filtering', () => {
  const mkChannel = (id: string, name: string, group: string): LiveChannel => ({
    id,
    sourceId: 'src-1',
    playlistName: 'Lista IPTV',
    number: 1,
    name,
    group,
    logoColor: '#0099FF',
    streamUrl: `http://example.com/${id}.ts`,
    format: 'hls',
    quality: '1080p',
    isKidsFriendly: true,
  });

  const channels: LiveChannel[] = [
    mkChannel('1', 'La 1 HD', 'ES | TDT'),
    mkChannel('2', 'M+ LaLiga', 'ES | MOVISTAR+'),
    mkChannel('3', 'Sky Sports Main Event', 'UK | SKY SPORTS'),
    mkChannel('4', 'Movistar UK 1', 'MOVISTAR UK'),
    mkChannel('5', 'Canal+ Foot', 'FR | SPORT'),
  ];

  const summary = detectIptvGroupsSummary(channels);
  const esGroups = summary.filter((g) => g.regionTag === 'ES').map((g) => g.name);
  const ukGroups = summary.filter((g) => g.regionTag === 'UK').map((g) => g.name);

  assert.deepEqual(esGroups.sort(), ['ES | MOVISTAR+', 'ES | TDT']);
  assert.deepEqual(ukGroups.sort(), ['MOVISTAR UK', 'UK | SKY SPORTS']);
});

test('scripts/configure-android.mjs idempotently injects LibVLC 3.6.5, NativePlayerActivity, and OmniNativePlayer JS bridge', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnistream-android-test-'));
  try {
    const appDir = path.join(tmpDir, 'android', 'app');
    const mainDir = path.join(appDir, 'src', 'main');
    const pkgDir = path.join(mainDir, 'java', 'com', 'omnistream', 'app');
    fs.mkdirSync(pkgDir, { recursive: true });

    fs.writeFileSync(
      path.join(appDir, 'build.gradle'),
      `apply plugin: 'com.android.application'\n\ndependencies {\n    implementation project(':capacitor-android')\n}\n`,
      'utf8'
    );

    fs.writeFileSync(
      path.join(mainDir, 'AndroidManifest.xml'),
      `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="OmniStream">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>`,
      'utf8'
    );

    const scriptPath = path.resolve(process.cwd(), 'scripts', 'configure-android.mjs');
    // Run twice to verify full idempotency
    execFileSync(process.execPath, [scriptPath], { cwd: tmpDir, stdio: 'pipe' });
    execFileSync(process.execPath, [scriptPath], { cwd: tmpDir, stdio: 'pipe' });

    const gradle = fs.readFileSync(path.join(appDir, 'build.gradle'), 'utf8');
    const libvlcMatches = gradle.match(/org\.videolan\.android:libvlc-all:3\.6\.5/g) || [];
    assert.equal(libvlcMatches.length, 1, 'LibVLC dependency must be injected exactly once');

    const manifest = fs.readFileSync(path.join(mainDir, 'AndroidManifest.xml'), 'utf8');
    assert.ok(manifest.includes('android:name=".NativePlayerActivity"'));
    assert.ok(manifest.includes('android:usesCleartextTraffic="true"'));

    const nativePlayer = fs.readFileSync(path.join(pkgDir, 'NativePlayerActivity.java'), 'utf8');
    assert.ok(nativePlayer.includes('import org.videolan.libvlc.LibVLC;'));
    assert.ok(nativePlayer.includes('import org.videolan.libvlc.util.VLCVideoLayout;'));
    assert.ok(nativePlayer.includes('media.setHWDecoderEnabled(true, false);'));
    assert.ok(nativePlayer.includes('mediaPlayer.getAudioTracks()'));
    assert.ok(nativePlayer.includes('mediaPlayer.getSpuTracks()'));
    assert.ok(!nativePlayer.includes('${'), 'Java source must not contain uninterpolated JS template literals');

    const mainActivity = fs.readFileSync(path.join(pkgDir, 'MainActivity.java'), 'utf8');
    assert.ok(mainActivity.includes('addJavascriptInterface(new NativePlayerJsBridge(), "OmniNativePlayer")'));
    assert.ok(mainActivity.includes('window.__OMNISTREAM_NATIVE_PLAYER__'));
    assert.ok(!mainActivity.includes('${'), 'MainActivity.java must not contain uninterpolated JS template literals');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getMediaItemIptvGroup & summarizeMediaIptvGroups support Movies & Series country filtering including legacy cached items', () => {
  const mkVod = (
    id: string,
    kind: 'movie' | 'series',
    sourceType: 'iptv' | 'plex',
    genres: string[],
    iptvGroup?: string
  ): MediaItem => ({
    id,
    kind,
    title: `Title ${id}`,
    year: 2025,
    durationMinutes: 90,
    rating: 7.5,
    popularity: 70,
    genres,
    iptvGroup,
    synopsis: '',
    cast: [],
    ageRating: '+12',
    isKidsFriendly: false,
    ambientColor: '#0099FF',
    artworkPalette: {
      from: '#000',
      via: '#111',
      to: '#222',
      accent: '#0099FF',
      motif: 'cinema',
    },
    addedAt: Date.now(),
    sources: [
      {
        id: `s-${id}`,
        sourceId: `src-${sourceType}`,
        sourceType,
        serverName: sourceType.toUpperCase(),
        url: `http://example.com/${id}.mp4`,
        format: 'mp4',
        quality: '1080p',
      },
    ],
  });

  const items: MediaItem[] = [
    mkVod('m1', 'movie', 'iptv', ['ES | ESTRENOS 2025'], 'ES | ESTRENOS 2025'),
    mkVod('m2', 'movie', 'iptv', ['UK | MOVIES 4K']), // legacy item without iptvGroup
    mkVod('m3', 'movie', 'plex', ['Acción']), // Plex item must NOT be filtered as IPTV group
    mkVod('s1', 'series', 'iptv', ['ES | SERIES NETFLIX'], 'ES | SERIES NETFLIX'),
    mkVod('s2', 'series', 'iptv', ['FR | SERIES']),
  ];

  assert.equal(getMediaItemIptvGroup(items[0]), 'ES | ESTRENOS 2025');
  assert.equal(getMediaItemIptvGroup(items[1]), 'UK | MOVIES 4K');
  assert.equal(getMediaItemIptvGroup(items[2]), undefined);

  const movieGroups = summarizeMediaIptvGroups(items, 'movie', new Set(['UK | MOVIES 4K']));
  assert.equal(movieGroups.length, 2);
  const esMovie = movieGroups.find((g) => g.key === 'ES | ESTRENOS 2025');
  const ukMovie = movieGroups.find((g) => g.key === 'UK | MOVIES 4K');
  assert.equal(esMovie?.regionTag, 'ES');
  assert.equal(esMovie?.hidden, false);
  assert.equal(ukMovie?.regionTag, 'UK');
  assert.equal(ukMovie?.hidden, true);

  const seriesGroups = summarizeMediaIptvGroups(items, 'series', new Set(['FR | SERIES']));
  assert.equal(seriesGroups.length, 2);
  assert.equal(seriesGroups.find((g) => g.key === 'ES | SERIES NETFLIX')?.regionTag, 'ES');
  assert.equal(seriesGroups.find((g) => g.key === 'FR | SERIES')?.hidden, true);
});

test('getTvGroupCategoryKind assigns distinct Movistar Plus+ icons to TV groups', () => {
  assert.equal(getTvGroupCategoryKind('ES | DEPORTES & LALIGA'), 'sports');
  assert.equal(getTvGroupCategoryKind('ES | CINE ESTRENOS'), 'movies');
  assert.equal(getTvGroupCategoryKind('ES | SERIES M+'), 'series');
  assert.equal(getTvGroupCategoryKind('ES | INFANTIL & DISNEY'), 'kids');
  assert.equal(getTvGroupCategoryKind('ES | NOTICIAS 24H'), 'news');
  assert.equal(getTvGroupCategoryKind('ES | DOCUMENTALES NATURA'), 'docs');
  assert.equal(getTvGroupCategoryKind('ES | MÚSICA Y RADIO'), 'music');
  assert.equal(getTvGroupCategoryKind('TDT ESPAÑA'), 'tdt');
  assert.equal(getTvGroupCategoryKind('MOVISTAR+'), 'movistar');
});

