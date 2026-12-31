import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { isServerFfmpegAvailable } from '../../server/iptvProxy';
import { detectCodecSupport } from './codecSupport';
import { getPlayableCandidates, wrapStreamForTranscode } from '../utils/streamCandidates';

test('Universal codec candidates append FFmpeg transcode fallbacks automatically on Web', () => {
  const raw = 'http://iptv.example.com:8080/live/user/pass/12345.ts';
  const autoCandidates = getPlayableCandidates(raw, {
    isNative: false,
    viteProxyActive: true,
  });

  // Primary remains fast proxied MPEG-TS via mpegts.js
  assert.equal(autoCandidates[0].engineHint, 'mpegts');
  assert.equal(autoCandidates[0].isProxied, true);

  // Automatic universal codec fallbacks (audio AAC copy + full H.264+AAC) are included
  const audioFallback = autoCandidates.find((c) => c.engineHint === 'transcode' && c.transcodeMode === 'audio');
  const fullFallback = autoCandidates.find((c) => c.engineHint === 'transcode' && c.transcodeMode === 'full');
  assert.ok(audioFallback, 'Debe incluir fallback FFmpeg de audio AAC para canales AC3/EAC3/DTS/MP2');
  assert.ok(fullFallback, 'Debe incluir fallback FFmpeg completo H.264+AAC para HEVC/MPEG-2/MKV');
  assert.equal(audioFallback.url, wrapStreamForTranscode(raw, 'audio', 'mp4'));
  assert.equal(fullFallback.url, wrapStreamForTranscode(raw, 'full', 'mp4'));
});

test('Explicit codecMode audio/universal prioritizes server FFmpeg transcode first', () => {
  const raw = 'http://iptv.example.com:8080/live/user/pass/777.m3u8';
  const audioFirst = getPlayableCandidates(raw, {
    isNative: false,
    viteProxyActive: true,
    codecMode: 'audio',
  });
  assert.equal(audioFirst[0].engineHint, 'transcode');
  assert.equal(audioFirst[0].transcodeMode, 'audio');

  const universalFirst = getPlayableCandidates(raw, {
    isNative: false,
    viteProxyActive: true,
    codecMode: 'universal',
  });
  assert.equal(universalFirst[0].engineHint, 'transcode');
  assert.equal(universalFirst[0].transcodeMode, 'full');
});

test('Codec support report covers all key IPTV video/audio codecs when FFmpeg server engine is active', () => {
  const report = detectCodecSupport({ serverTranscodeAvailable: true });
  assert.equal(report.platform, 'web_universal_proxy');
  const expectedIds = ['h264', 'hevc', 'vp9', 'av1', 'mpeg2', 'aac', 'ac3', 'eac3', 'dts', 'mp2', 'mp3', 'opus', 'mpegts', 'hls', 'mkv'];
  for (const id of expectedIds) {
    const entry = report.codecs.find((c) => c.id === id);
    assert.ok(entry, `Debe incluir estado del códec ${id}`);
    assert.equal(entry.supported, true, `Códec ${id} debe estar soportado con Motor Universal activo`);
  }
});

test('Server IPTV proxy exposes FFmpeg universal transcode endpoint', () => {
  assert.equal(typeof isServerFfmpegAvailable(), 'boolean');
  const proxySrc = fs.readFileSync(path.resolve('server/iptvProxy.ts'), 'utf8');
  assert.match(proxySrc, /router\.get\('\/transcode'/);
  assert.match(proxySrc, /validateTarget\(rawUrl\)/);
  assert.match(proxySrc, /frag_keyframe\+empty_moov\+default_base_moof/);
});

test('TiviMate 2-level hierarchy (Grupos -> Canales) and in-app playback contracts across Web and Android', () => {
  const liveTv = fs.readFileSync(path.resolve('src/components/LiveTvView.tsx'), 'utf8');
  assert.match(liveTv, /tivimate-groups-column/);
  assert.match(liveTv, /tivimate-channels-column/);
  assert.match(liveTv, /tivimate-preview-column/);
  assert.match(liveTv, /InlineLiveVideoPlayer/);

  const playerModal = fs.readFileSync(path.resolve('src/components/VideoPlayerModal.tsx'), 'utf8');
  assert.match(playerModal, /player-tivimate-overlay/);
  assert.match(playerModal, /player-codec-btn/);
  assert.match(playerModal, /Grupos y canales/);

  const androidCfg = fs.readFileSync(path.resolve('scripts/configure-android.mjs'), 'utf8');
  assert.match(androidCfg, /--codec=all/);
  assert.match(androidCfg, /--avcodec-hw=any/);
  assert.match(androidCfg, /--aout=audiotrack/);
  assert.match(androidCfg, /--no-ts-trust-pcr/);
  assert.match(androidCfg, /showTiviMateGroupsDialog/);

  const kotlinPlayer = fs.readFileSync(
    path.resolve('android-native/app/src/main/java/com/omnistream/app/player/OmniPlayerController.kt'),
    'utf8'
  );
  assert.match(kotlinPlayer, /DefaultRenderersFactory/);
  assert.match(kotlinPlayer, /EXTENSION_RENDERER_MODE_PREFER/);
  assert.match(kotlinPlayer, /setEnableDecoderFallback\(true\)/);
});
