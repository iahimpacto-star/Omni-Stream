import { CapacitorHttp } from '@capacitor/core';
import type {
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
} from 'hls.js';
import { base64ToBytes } from './cryptoService';
import { NATIVE_IPTV_USER_AGENTS, resolveRedirectUrl } from './iptvTransport';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECT_HOPS = 5;

const HLS_USER_AGENTS = [
  'TiviMate/4.7.0 (Linux; Android 13)',
  ...NATIVE_IPTV_USER_AGENTS.filter((ua) => ua !== 'TiviMate/4.7.0 (Linux; Android 13)'),
];
const UA_RETRY_STATUSES = new Set([401, 403, 406, 429, 502, 503]);

/**
 * Custom hls.js Loader for native Android / Google TV Capacitor APK.
 * Downloads .m3u8 manifests and media segments (.ts / .m4s) via CapacitorHttp.get()
 * with `disableRedirects: true`, User-Agent rotation, and manual http <-> https redirect
 * following so IPTV servers without Access-Control-Allow-Origin headers or with
 * cross-protocol redirects play cleanly inside Android WebView.
 */
export class CapacitorHlsLoader implements Loader<LoaderContext> {
  public context: LoaderContext | null = null;
  public stats: LoaderStats;
  private aborted = false;

  constructor(_config: HlsConfig) {
    this.stats = this.createEmptyStats();
  }

  private createEmptyStats(): LoaderStats {
    return {
      aborted: false,
      loaded: 0,
      retry: 0,
      total: 0,
      chunkCount: 0,
      bwEstimate: 0,
      loading: { start: 0, first: 0, end: 0 },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, first: 0, end: 0 },
    };
  }

  public destroy(): void {
    this.abort();
    this.context = null;
  }

  public abort(): void {
    this.aborted = true;
    this.stats.aborted = true;
  }

  public getResponseHeader(_name: string): string | null {
    return null;
  }

  public load(
    context: LoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<LoaderContext>
  ): void {
    this.context = context;
    this.aborted = false;
    this.stats = this.createEmptyStats();
    const startMs = performance.now();
    this.stats.loading.start = startMs;

    const rangeHeader =
      typeof context.rangeStart === 'number' &&
      typeof context.rangeEnd === 'number' &&
      context.rangeEnd > context.rangeStart
        ? `bytes=${context.rangeStart}-${context.rangeEnd - 1}`
        : null;

    const wantArrayBuffer = context.responseType === 'arraybuffer';
    const timeout = config?.loadPolicy?.maxLoadTimeMs || 15_000;

    const runWithRedirects = async () => {
      let lastStatus = 0;

      for (let uaIdx = 0; uaIdx < HLS_USER_AGENTS.length; uaIdx++) {
        if (this.aborted) return;

        const headers: Record<string, string> = {
          'User-Agent': HLS_USER_AGENTS[uaIdx],
          Accept: '*/*',
        };
        if (rangeHeader) {
          headers.Range = rangeHeader;
        }

        let currentUrl = context.url;
        let shouldTryNextUa = false;

        for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
          if (this.aborted) return;

          const res = await CapacitorHttp.get({
            url: currentUrl,
            headers,
            disableRedirects: true,
            connectTimeout: timeout,
            readTimeout: timeout,
            responseType: wantArrayBuffer ? 'arraybuffer' : 'text',
          });

          if (this.aborted) return;

          if (REDIRECT_STATUSES.has(res.status)) {
            const nextUrl = resolveRedirectUrl(res.headers, currentUrl);
            if (!nextUrl || hop === MAX_REDIRECT_HOPS) {
              callbacks.onError(
                { code: res.status, text: `Redirección HLS inválida (HTTP ${res.status})` },
                context,
                null,
                this.stats
              );
              return;
            }
            currentUrl = nextUrl;
            continue;
          }

          lastStatus = res.status;

          if (res.status < 200 || res.status >= 300) {
            if (UA_RETRY_STATUSES.has(res.status) && uaIdx < HLS_USER_AGENTS.length - 1) {
              shouldTryNextUa = true;
              break;
            }
            callbacks.onError(
              { code: res.status, text: `HTTP ${res.status}` },
              context,
              null,
              this.stats
            );
            return;
          }

          const now = performance.now();
          this.stats.loading.first = now;
          this.stats.loading.end = now;

          let payload: string | ArrayBuffer;
          let byteLength = 0;

          if (wantArrayBuffer) {
            if (res.data instanceof ArrayBuffer) {
              payload = res.data;
              byteLength = res.data.byteLength;
            } else if (typeof res.data === 'string') {
              const bytes = base64ToBytes(res.data);
              payload = bytes.buffer.slice(
                bytes.byteOffset,
                bytes.byteOffset + bytes.byteLength
              ) as ArrayBuffer;
              byteLength = bytes.byteLength;
            } else {
              payload = new ArrayBuffer(0);
              byteLength = 0;
            }
          } else {
            payload = typeof res.data === 'string' ? res.data : String(res.data ?? '');
            byteLength = payload.length;
          }

          this.stats.loaded = byteLength;
          this.stats.total = byteLength;

          callbacks.onSuccess(
            {
              url: res.url || currentUrl,
              data: payload,
            },
            this.stats,
            context,
            null
          );
          return;
        }

        if (!shouldTryNextUa) {
          break;
        }
      }

      callbacks.onError(
        { code: lastStatus, text: `HTTP ${lastStatus || 0}` },
        context,
        null,
        this.stats
      );
    };

    runWithRedirects().catch((err) => {
      if (this.aborted) return;
      callbacks.onError(
        {
          code: 0,
          text: err instanceof Error ? err.message : 'Error descargando segmento IPTV en CapacitorHttp',
        },
        context,
        null,
        this.stats
      );
    });
  }
}
