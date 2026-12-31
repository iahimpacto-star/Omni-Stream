export type PlayerEngineHint = 'native' | 'hls' | 'mpegts' | 'transcode';

export type UniversalCodecMode = 'auto' | 'audio' | 'universal';

export interface AndroidRelayConfig {
  port?: number;
  token: string;
  baseUrl: string;
}

export interface PlayableCandidate {
  url: string;
  rawUrl: string;
  engineHint: PlayerEngineHint;
  isProxied: boolean;
  isAndroidRelay?: boolean;
  isXtreamHlsFallback?: boolean;
  transcodeMode?: 'audio' | 'full';
}

export interface PlayableCandidateOptions {
  isNative?: boolean;
  viteProxyActive?: boolean;
  androidRelay?: AndroidRelayConfig | null;
  formatHint?: 'hls' | 'mp4';
  codecMode?: UniversalCodecMode;
}

export function getAndroidRelayConfig(): AndroidRelayConfig | null {
  if (typeof window === 'undefined') return null;
  const raw = (window as unknown as { __OMNISTREAM_ANDROID_RELAY__?: unknown })
    .__OMNISTREAM_ANDROID_RELAY__;
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { port?: unknown; token?: unknown; baseUrl?: unknown };
  if (typeof obj.baseUrl === 'string' && typeof obj.token === 'string' && obj.baseUrl && obj.token) {
    return {
      port: typeof obj.port === 'number' ? obj.port : undefined,
      token: obj.token,
      baseUrl: obj.baseUrl.replace(/\/+$/, ''),
    };
  }
  return null;
}

export function wrapStreamForAndroidRelay(url: string, relay: AndroidRelayConfig): string {
  const base = relay.baseUrl.replace(/\/+$/, '');
  return `${base}/stream?token=${encodeURIComponent(relay.token)}&url=${encodeURIComponent(url.trim())}`;
}

export function isHttpStreamUrl(url: string): boolean {
  return /^http:\/\//i.test((url || '').trim());
}

export function isHttpsStreamUrl(url: string): boolean {
  return /^https:\/\//i.test((url || '').trim());
}

export function wrapStreamForViteProxy(url: string): string {
  return `/api/iptv/stream?url=${encodeURIComponent(url.trim())}`;
}

export function wrapStreamForTranscode(
  url: string,
  mode: 'audio' | 'full' = 'full',
  container: 'mp4' | 'ts' = 'mp4'
): string {
  return `/api/iptv/transcode?url=${encodeURIComponent(url.trim())}&mode=${mode}&container=${container}`;
}

export function isHlsManifestUrl(url: string): boolean {
  const clean = (url || '').trim().toLowerCase();
  const withoutQuery = clean.split('?')[0];
  if (withoutQuery.endsWith('.m3u8') || withoutQuery.endsWith('.m3u')) {
    return true;
  }
  return /[?&](?:output|type|format)=(?:m3u8|hls)\b/i.test(clean);
}

export function isDirectProgressiveVideoUrl(url: string): boolean {
  const withoutQuery = (url || '').trim().toLowerCase().split('?')[0];
  return /\.(mp4|m4v|webm|mov|ogv|ogg)$/.test(withoutQuery);
}

export function isExtensionlessXtreamLiveUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    const pathname = parsed.pathname.replace(/\/+$/, '');
    if (!pathname) return false;
    const lastSeg = pathname.split('/').pop() || '';
    if (lastSeg.includes('.')) return false;
    // Common Xtream patterns:
    //   http://host:port/user/pass/12345
    //   http://host:port/live/user/pass/12345
    //   http://host:port/play/live/token
    const segments = pathname.split('/').filter(Boolean);
    if (segments.length === 3 && /^\d+$/.test(segments[2])) {
      return true;
    }
    if (segments.length === 4 && segments[0].toLowerCase() === 'live' && /^\d+$/.test(segments[3])) {
      return true;
    }
    if (segments.length >= 2 && segments[0].toLowerCase() === 'live' && /^[a-z0-9_-]+$/i.test(lastSeg)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isDirectMpegTsUrl(url: string): boolean {
  const clean = (url || '').trim().toLowerCase();
  const withoutQuery = clean.split('?')[0];
  if (withoutQuery.endsWith('.ts') || withoutQuery.endsWith('.mpegts')) {
    return true;
  }
  if (/[?&](?:output|type|format)=(?:ts|mpegts)\b/i.test(clean)) {
    return true;
  }
  return isExtensionlessXtreamLiveUrl(url);
}

/**
 * Generates an HLS `.m3u8` fallback URL for Xtream `.ts` or extensionless numeric stream URLs.
 * Examples:
 *  - `http://host:8080/live/user/pass/12345.ts` -> `http://host:8080/live/user/pass/12345.m3u8`
 *  - `http://host:8080/user/pass/12345` -> `http://host:8080/user/pass/12345.m3u8`
 *  - `http://host:8080/get.php?username=u&password=p&output=ts` -> `...&output=m3u8`
 */
export function deriveXtreamHlsFallback(rawUrl: string): string | null {
  const clean = (rawUrl || '').trim();
  if (!clean || isHlsManifestUrl(clean) || isDirectProgressiveVideoUrl(clean)) {
    return null;
  }

  try {
    const parsed = new URL(clean);
    const pathname = parsed.pathname;

    // 1) `.ts` or `.mpegts` suffix -> swap to `.m3u8`
    if (/\.(?:ts|mpegts)$/i.test(pathname)) {
      parsed.pathname = pathname.replace(/\.(?:ts|mpegts)$/i, '.m3u8');
      return parsed.toString();
    }

    // 2) Query param `output=ts` / `output=mpegts` -> `output=m3u8`
    const outputParam = parsed.searchParams.get('output');
    if (outputParam && /^(?:ts|mpegts)$/i.test(outputParam)) {
      parsed.searchParams.set('output', 'm3u8');
      return parsed.toString();
    }

    // 3) Extensionless Xtream live URL (`/{user}/{pass}/{id}` or `/live/{user}/{pass}/{id}`)
    if (isExtensionlessXtreamLiveUrl(clean)) {
      parsed.pathname = `${pathname.replace(/\/+$/, '')}.m3u8`;
      return parsed.toString();
    }

    return null;
  } catch {
    return null;
  }
}

function pushUnique(list: PlayableCandidate[], candidate: PlayableCandidate): void {
  const key = `${candidate.engineHint}|${candidate.url}`;
  if (!list.some((item) => `${item.engineHint}|${item.url}` === key)) {
    list.push(candidate);
  }
}

/**
 * Builds an ordered fail-safe playback cascade for Android native APK and Web / AI Studio Preview.
 *
 * - Android native (`isNative: true`): direct from the device's own IP (never routed through cloud proxy).
 *   When the embedded 127.0.0.1 `LocalIptvRelay` is active, streams `.ts` (mpegts.js), `.m3u8` (hls.js),
 *   and `.mp4` through the local device loopback so raw MPEG-TS and non-CORS IPTV nodes play identically
 *   to TiviMate, with automatic fallback to `CapacitorHlsLoader` and direct `<video src>`.
 * - Web / Preview (`isNative: false`): wraps `http://` streams in `/api/iptv/stream?url=...` when the
 *   local server proxy is active, and adds a proxied CORS fallback for `https://` streams.
 */
export function getPlayableCandidates(
  rawUrl: string,
  opts: PlayableCandidateOptions = {}
): PlayableCandidate[] {
  const clean = (rawUrl || '').trim();
  if (!clean) return [];

  const isNative = Boolean(opts.isNative);
  const viteProxyActive = !isNative && Boolean(opts.viteProxyActive);
  const androidRelay =
    isNative && opts.androidRelay !== undefined
      ? opts.androidRelay
      : isNative
      ? getAndroidRelayConfig()
      : null;
  const isHttp = isHttpStreamUrl(clean);
  const isHttps = isHttpsStreamUrl(clean);
  const isHttpOrHttps = isHttp || isHttps;
  const isAlreadyProxyPath = clean.startsWith('/api/iptv/stream');

  const isTs = isDirectMpegTsUrl(clean);
  const isProgressive = !isTs && isDirectProgressiveVideoUrl(clean);
  const isHls = !isTs && !isProgressive && (isHlsManifestUrl(clean) || opts.formatHint === 'hls');
  const hlsFallback = isTs ? deriveXtreamHlsFallback(clean) : null;

  const candidates: PlayableCandidate[] = [];

  // =========================================================================
  // 1) ANDROID / GOOGLE TV NATIVE APK (DEVICE OWN IP — NEVER CLOUD PROXY)
  // =========================================================================
  if (isNative) {
    const canRelay = Boolean(androidRelay && isHttpOrHttps && !clean.startsWith('http://127.0.0.1'));

    if (isProgressive) {
      if (canRelay && androidRelay) {
        pushUnique(candidates, {
          url: wrapStreamForAndroidRelay(clean, androidRelay),
          rawUrl: clean,
          engineHint: 'native',
          isProxied: false,
          isAndroidRelay: true,
        });
      }
      pushUnique(candidates, {
        url: clean,
        rawUrl: clean,
        engineHint: 'native',
        isProxied: false,
      });
      return candidates;
    }

    if (isHls) {
      if (canRelay && androidRelay) {
        pushUnique(candidates, {
          url: wrapStreamForAndroidRelay(clean, androidRelay),
          rawUrl: clean,
          engineHint: 'hls',
          isProxied: false,
          isAndroidRelay: true,
        });
      }
      // Android WebView native <video src>, then CapacitorHlsLoader fallback
      pushUnique(candidates, {
        url: clean,
        rawUrl: clean,
        engineHint: 'native',
        isProxied: false,
      });
      pushUnique(candidates, {
        url: clean,
        rawUrl: clean,
        engineHint: 'hls',
        isProxied: false,
      });
      return candidates;
    }

    if (isTs) {
      // With embedded 127.0.0.1 LocalIptvRelay: play raw MPEG-TS directly via mpegts.js
      // (identical to TiviMate: phone's own IP + TiviMate UA + zero CORS block)
      if (canRelay && androidRelay) {
        pushUnique(candidates, {
          url: wrapStreamForAndroidRelay(clean, androidRelay),
          rawUrl: clean,
          engineHint: 'mpegts',
          isProxied: false,
          isAndroidRelay: true,
        });
        if (hlsFallback) {
          pushUnique(candidates, {
            url: wrapStreamForAndroidRelay(hlsFallback, androidRelay),
            rawUrl: hlsFallback,
            engineHint: 'hls',
            isProxied: false,
            isAndroidRelay: true,
            isXtreamHlsFallback: true,
          });
        }
      }
      if (hlsFallback) {
        pushUnique(candidates, {
          url: hlsFallback,
          rawUrl: hlsFallback,
          engineHint: 'native',
          isProxied: false,
          isXtreamHlsFallback: true,
        });
        pushUnique(candidates, {
          url: hlsFallback,
          rawUrl: hlsFallback,
          engineHint: 'hls',
          isProxied: false,
          isXtreamHlsFallback: true,
        });
      }
      pushUnique(candidates, {
        url: clean,
        rawUrl: clean,
        engineHint: 'mpegts',
        isProxied: false,
      });
      pushUnique(candidates, {
        url: clean,
        rawUrl: clean,
        engineHint: 'native',
        isProxied: false,
      });
      return candidates;
    }

    // Generic fallback for unknown extensions on Android
    if (canRelay && androidRelay) {
      pushUnique(candidates, {
        url: wrapStreamForAndroidRelay(clean, androidRelay),
        rawUrl: clean,
        engineHint: 'hls',
        isProxied: false,
        isAndroidRelay: true,
      });
      pushUnique(candidates, {
        url: wrapStreamForAndroidRelay(clean, androidRelay),
        rawUrl: clean,
        engineHint: 'native',
        isProxied: false,
        isAndroidRelay: true,
      });
    }
    pushUnique(candidates, {
      url: clean,
      rawUrl: clean,
      engineHint: 'hls',
      isProxied: false,
    });
    pushUnique(candidates, {
      url: clean,
      rawUrl: clean,
      engineHint: 'native',
      isProxied: false,
    });
    return candidates;
  }

  // =========================================================================
  // 2) WEB / GOOGLE AI STUDIO PREVIEW
  // =========================================================================
  const proxyHttp = viteProxyActive && isHttp && !isAlreadyProxyPath;
  const proxyHttpsFallback = viteProxyActive && isHttps && !isAlreadyProxyPath;
  const canServerTranscode = Boolean(viteProxyActive && (isHttp || isHttps) && !isAlreadyProxyPath);
  const codecMode: UniversalCodecMode = opts.codecMode || 'auto';

  const appendUniversalTranscodeFallbacks = () => {
    if (!canServerTranscode) return;
    pushUnique(candidates, {
      url: wrapStreamForTranscode(clean, 'audio', 'mp4'),
      rawUrl: clean,
      engineHint: 'transcode',
      isProxied: true,
      transcodeMode: 'audio',
    });
    pushUnique(candidates, {
      url: wrapStreamForTranscode(clean, 'full', 'mp4'),
      rawUrl: clean,
      engineHint: 'transcode',
      isProxied: true,
      transcodeMode: 'full',
    });
  };

  // Explicit user override for silent AC3/E-AC3/MP2/DTS audio or HEVC/MPEG-2 video
  if (canServerTranscode && codecMode === 'audio') {
    pushUnique(candidates, {
      url: wrapStreamForTranscode(clean, 'audio', 'mp4'),
      rawUrl: clean,
      engineHint: 'transcode',
      isProxied: true,
      transcodeMode: 'audio',
    });
    pushUnique(candidates, {
      url: wrapStreamForTranscode(clean, 'full', 'mp4'),
      rawUrl: clean,
      engineHint: 'transcode',
      isProxied: true,
      transcodeMode: 'full',
    });
    return candidates;
  }

  if (canServerTranscode && codecMode === 'universal') {
    pushUnique(candidates, {
      url: wrapStreamForTranscode(clean, 'full', 'mp4'),
      rawUrl: clean,
      engineHint: 'transcode',
      isProxied: true,
      transcodeMode: 'full',
    });
    pushUnique(candidates, {
      url: wrapStreamForTranscode(clean, 'audio', 'mp4'),
      rawUrl: clean,
      engineHint: 'transcode',
      isProxied: true,
      transcodeMode: 'audio',
    });
    return candidates;
  }

  if (isProgressive) {
    if (proxyHttp) {
      pushUnique(candidates, {
        url: wrapStreamForViteProxy(clean),
        rawUrl: clean,
        engineHint: 'native',
        isProxied: true,
      });
    } else {
      pushUnique(candidates, {
        url: clean,
        rawUrl: clean,
        engineHint: 'native',
        isProxied: isAlreadyProxyPath,
      });
      if (proxyHttpsFallback) {
        pushUnique(candidates, {
          url: wrapStreamForViteProxy(clean),
          rawUrl: clean,
          engineHint: 'native',
          isProxied: true,
        });
      }
    }
    appendUniversalTranscodeFallbacks();
    return candidates;
  }

  if (isTs) {
    const primaryTsUrl = proxyHttp ? wrapStreamForViteProxy(clean) : clean;
    pushUnique(candidates, {
      url: primaryTsUrl,
      rawUrl: clean,
      engineHint: 'mpegts',
      isProxied: proxyHttp || isAlreadyProxyPath,
    });

    if (proxyHttpsFallback) {
      pushUnique(candidates, {
        url: wrapStreamForViteProxy(clean),
        rawUrl: clean,
        engineHint: 'mpegts',
        isProxied: true,
      });
    }

    // Automatic fallback to Xtream `.m3u8` in `hls.js`
    if (hlsFallback) {
      const hlsFallbackIsHttp = isHttpStreamUrl(hlsFallback);
      if (viteProxyActive && hlsFallbackIsHttp) {
        pushUnique(candidates, {
          url: wrapStreamForViteProxy(hlsFallback),
          rawUrl: hlsFallback,
          engineHint: 'hls',
          isProxied: true,
          isXtreamHlsFallback: true,
        });
      } else {
        pushUnique(candidates, {
          url: hlsFallback,
          rawUrl: hlsFallback,
          engineHint: 'hls',
          isProxied: false,
          isXtreamHlsFallback: true,
        });
        if (viteProxyActive && isHttpsStreamUrl(hlsFallback)) {
          pushUnique(candidates, {
            url: wrapStreamForViteProxy(hlsFallback),
            rawUrl: hlsFallback,
            engineHint: 'hls',
            isProxied: true,
            isXtreamHlsFallback: true,
          });
        }
      }
    }

    // Universal FFmpeg codec fallback (AC3/EAC3/DTS/MP2/HEVC/MPEG-2) before final raw native attempt
    appendUniversalTranscodeFallbacks();

    // Final native attempt
    pushUnique(candidates, {
      url: primaryTsUrl,
      rawUrl: clean,
      engineHint: 'native',
      isProxied: proxyHttp || isAlreadyProxyPath,
    });
    return candidates;
  }

  if (isHls) {
    if (proxyHttp) {
      const proxied = wrapStreamForViteProxy(clean);
      pushUnique(candidates, {
        url: proxied,
        rawUrl: clean,
        engineHint: 'hls',
        isProxied: true,
      });
      pushUnique(candidates, {
        url: proxied,
        rawUrl: clean,
        engineHint: 'native',
        isProxied: true,
      });
    } else {
      pushUnique(candidates, {
        url: clean,
        rawUrl: clean,
        engineHint: 'hls',
        isProxied: isAlreadyProxyPath,
      });
      if (proxyHttpsFallback) {
        pushUnique(candidates, {
          url: wrapStreamForViteProxy(clean),
          rawUrl: clean,
          engineHint: 'hls',
          isProxied: true,
        });
      }
      pushUnique(candidates, {
        url: clean,
        rawUrl: clean,
        engineHint: 'native',
        isProxied: isAlreadyProxyPath,
      });
    }
    appendUniversalTranscodeFallbacks();
    return candidates;
  }

  // Generic / unknown format on Web
  const primaryUrl = proxyHttp ? wrapStreamForViteProxy(clean) : clean;
  pushUnique(candidates, {
    url: primaryUrl,
    rawUrl: clean,
    engineHint: 'native',
    isProxied: proxyHttp || isAlreadyProxyPath,
  });
  if (proxyHttpsFallback) {
    pushUnique(candidates, {
      url: wrapStreamForViteProxy(clean),
      rawUrl: clean,
      engineHint: 'native',
      isProxied: true,
    });
  }
  pushUnique(candidates, {
    url: primaryUrl,
    rawUrl: clean,
    engineHint: 'hls',
    isProxied: proxyHttp || isAlreadyProxyPath,
  });
  appendUniversalTranscodeFallbacks();
  return candidates;
}
