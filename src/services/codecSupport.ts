import { Capacitor } from '@capacitor/core';
import { isNativeUniversalPlayerAvailable } from './nativePlayerBridge';

export type CodecSupportLevel = 'native' | 'mse' | 'universal_server' | 'libvlc' | 'unsupported';

export interface CodecCapabilityEntry {
  id: string;
  label: string;
  category: 'video' | 'audio' | 'container';
  level: CodecSupportLevel;
  engineLabel: string;
  supported: boolean;
}

export interface CodecSupportReport {
  platform: 'android_libvlc' | 'web_universal_proxy' | 'web_browser';
  serverTranscodeAvailable: boolean;
  nativeUniversalAvailable: boolean;
  mseSupported: boolean;
  hlsJsSupported: boolean;
  mpegtsSupported: boolean;
  codecs: CodecCapabilityEntry[];
  summaryLabel: string;
}

function canPlayMime(video: HTMLVideoElement | null, mime: string): boolean {
  try {
    if (typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function') {
      if (MediaSource.isTypeSupported(mime)) return true;
    }
    if (video && typeof video.canPlayType === 'function') {
      const res = video.canPlayType(mime);
      return res === 'probably' || res === 'maybe';
    }
  } catch {
    // ignore browser capability check exceptions
  }
  return false;
}

/**
 * Inspects real runtime codec support across Web (MSE + native video + server FFmpeg transcode)
 * and Android APK (embedded LibVLC 3.6.5 universal decoder).
 * Safe to invoke in both Browser and Node.js test environments.
 */
export function detectCodecSupport(options: { serverTranscodeAvailable?: boolean } = {}): CodecSupportReport {
  const isNative = Capacitor.isNativePlatform();
  const nativeUniversalAvailable = isNativeUniversalPlayerAvailable();
  const serverTranscodeAvailable = Boolean(options.serverTranscodeAvailable);
  const mseSupported =
    typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function';
  const hlsJsSupported = mseSupported;
  const mpegtsSupported = mseSupported;

  const video = typeof document !== 'undefined' ? document.createElement('video') : null;

  const resolve = (
    browserNative: boolean,
    mseCapable = false
  ): { level: CodecSupportLevel; engineLabel: string; supported: boolean } => {
    if (nativeUniversalAvailable) {
      return { level: 'libvlc', engineLabel: 'LibVLC Universal (HW/SW)', supported: true };
    }
    if (browserNative) {
      return { level: 'native', engineLabel: 'Nativo del navegador', supported: true };
    }
    if (mseCapable) {
      return { level: 'mse', engineLabel: 'MSE (hls.js / mpegts.js)', supported: true };
    }
    if (serverTranscodeAvailable) {
      return { level: 'universal_server', engineLabel: 'Motor Universal FFmpeg', supported: true };
    }
    return { level: 'unsupported', engineLabel: 'Requiere APK o Motor Universal', supported: false };
  };

  const h264 = resolve(canPlayMime(video, 'video/mp4; codecs="avc1.640028"'), mseSupported);
  const hevc = resolve(
    canPlayMime(video, 'video/mp4; codecs="hvc1.1.6.L120.90"') ||
      canPlayMime(video, 'video/mp4; codecs="hev1.1.6.L120.90"')
  );
  const vp9 = resolve(canPlayMime(video, 'video/webm; codecs="vp09.00.10.08"'));
  const av1 = resolve(canPlayMime(video, 'video/mp4; codecs="av01.0.04M.08"'));
  const mpeg2 = resolve(false);

  const aac = resolve(canPlayMime(video, 'audio/mp4; codecs="mp4a.40.2"'), mseSupported);
  const mp3 = resolve(canPlayMime(video, 'audio/mpeg'));
  const opus = resolve(canPlayMime(video, 'audio/webm; codecs="opus"'));
  const ac3 = resolve(canPlayMime(video, 'audio/mp4; codecs="ac-3"'));
  const eac3 = resolve(canPlayMime(video, 'audio/mp4; codecs="ec-3"'));
  const dts = resolve(false);
  const mp2 = resolve(false);

  const hls = resolve(canPlayMime(video, 'application/vnd.apple.mpegurl'), hlsJsSupported);
  const mpegtsContainer = resolve(false, mpegtsSupported);
  const mkv = resolve(canPlayMime(video, 'video/x-matroska'));

  const codecs: CodecCapabilityEntry[] = [
    { id: 'h264', label: 'H.264 / AVC', category: 'video', ...h264 },
    { id: 'hevc', label: 'H.265 / HEVC (4K)', category: 'video', ...hevc },
    { id: 'vp9', label: 'VP9', category: 'video', ...vp9 },
    { id: 'av1', label: 'AV1', category: 'video', ...av1 },
    { id: 'mpeg2', label: 'MPEG-2 / DVB', category: 'video', ...mpeg2 },
    { id: 'aac', label: 'AAC Estéreo / 5.1', category: 'audio', ...aac },
    { id: 'ac3', label: 'Dolby Digital (AC3)', category: 'audio', ...ac3 },
    { id: 'eac3', label: 'Dolby Digital+ (E-AC3)', category: 'audio', ...eac3 },
    { id: 'dts', label: 'DTS / DTS-HD', category: 'audio', ...dts },
    { id: 'mp2', label: 'MPEG Audio (MP2)', category: 'audio', ...mp2 },
    { id: 'mp3', label: 'MP3', category: 'audio', ...mp3 },
    { id: 'opus', label: 'Opus', category: 'audio', ...opus },
    { id: 'mpegts', label: 'MPEG-TS Directo', category: 'container', ...mpegtsContainer },
    { id: 'hls', label: 'HLS (.m3u8)', category: 'container', ...hls },
    { id: 'mkv', label: 'Matroska (.mkv)', category: 'container', ...mkv },
  ];

  const platform: CodecSupportReport['platform'] =
    isNative && nativeUniversalAvailable
      ? 'android_libvlc'
      : serverTranscodeAvailable
        ? 'web_universal_proxy'
        : 'web_browser';

  const supportedCount = codecs.filter((c) => c.supported).length;
  const summaryLabel =
    platform === 'android_libvlc'
      ? `Motor LibVLC Universal activo (${supportedCount}/${codecs.length} códecs HW/SW)`
      : platform === 'web_universal_proxy'
        ? `Motor Universal FFmpeg + MSE activo (${supportedCount}/${codecs.length} códecs)`
        : `Reproductor Web MSE (${supportedCount}/${codecs.length} códecs nativos)`;

  return {
    platform,
    serverTranscodeAvailable,
    nativeUniversalAvailable,
    mseSupported,
    hlsJsSupported,
    mpegtsSupported,
    codecs,
    summaryLabel,
  };
}
