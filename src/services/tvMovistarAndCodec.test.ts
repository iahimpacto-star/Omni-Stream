import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  detectGroupCountryTag,
  detectIptvGroupsSummary,
} from '../utils/mediaParsers';
import type { LiveChannel } from '../types/media';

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
