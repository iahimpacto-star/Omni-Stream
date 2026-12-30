import React, { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import { Capacitor } from '@capacitor/core';
import { ExternalLink } from 'lucide-react';
import { CapacitorHlsLoader } from '../services/capacitorHlsLoader';
import { checkViteDevProxyHealth, getCachedViteDevProxyHealth } from '../services/iptvTransport';
import type { AspectRatioMode } from '../types/media';
import {
  getAndroidRelayConfig,
  getPlayableCandidates,
  type PlayableCandidate,
} from '../utils/streamCandidates';

export interface StreamStats {
  width: number;
  height: number;
  bufferSeconds: number;
  protocol:
    | 'HLS (hls.js)'
    | 'HLS (Proxy)'
    | 'HLS (Android Directo)'
    | 'HLS (Capacitor)'
    | 'HLS (Nativo)'
    | 'MPEG-TS (mpegts.js)'
    | 'MPEG-TS (Android Directo)'
    | 'MPEG-TS (Proxy)'
    | 'MP4 / WebM';
  state: 'loading' | 'playing' | 'paused' | 'fallback';
}

export interface MediaTrackOption {
  id: number;
  label: string;
  lang?: string;
}

interface HlsVideoProps {
  src: string;
  format?: 'hls' | 'mp4';
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  autoPlay?: boolean;
  muted?: boolean;
  loop?: boolean;
  startTimeSec?: number;
  playbackRate?: number;
  aspectMode?: AspectRatioMode;
  selectedAudioTrackId?: number;
  selectedSubtitleTrackId?: number;
  poster?: string;
  className?: string;
  onTimeUpdate?: (currentSec: number, durationSec: number) => void;
  onStatsUpdate?: (stats: StreamStats) => void;
  onTracksUpdate?: (audioTracks: MediaTrackOption[], subtitleTracks: MediaTrackOption[]) => void;
  onEnded?: () => void;
  onFatalError?: (reason?: string) => void;
  onOpenExternalPlayer?: () => void;
  onLaunchNativePlayer?: () => void;
}

function isLikelyUnsupportedCodecUrl(url: string): boolean {
  const lower = (url || '').toLowerCase();
  return /\.(mkv|avi|flv|wmv)(\?|$)/i.test(lower) || /hevc|h265|x265|ac3|eac3|dts/i.test(lower);
}

function resolveProtocolLabel(candidate: PlayableCandidate, isNative: boolean): StreamStats['protocol'] {
  if (candidate.engineHint === 'mpegts') {
    if (candidate.isAndroidRelay) return 'MPEG-TS (Android Directo)';
    return candidate.isProxied ? 'MPEG-TS (Proxy)' : 'MPEG-TS (mpegts.js)';
  }
  if (candidate.engineHint === 'hls') {
    if (candidate.isAndroidRelay) return 'HLS (Android Directo)';
    if (isNative) return 'HLS (Capacitor)';
    return candidate.isProxied ? 'HLS (Proxy)' : 'HLS (hls.js)';
  }
  if (/\.m3u8(\?|$)/i.test(candidate.rawUrl)) {
    return 'HLS (Nativo)';
  }
  return 'MP4 / WebM';
}

export const HlsVideo: React.FC<HlsVideoProps> = ({
  src,
  format,
  videoRef: externalRef,
  autoPlay = true,
  muted = false,
  loop = false,
  startTimeSec = 0,
  playbackRate = 1,
  aspectMode = 'contain',
  selectedAudioTrackId,
  selectedSubtitleTrackId,
  poster,
  className = '',
  onTimeUpdate,
  onStatsUpdate,
  onTracksUpdate,
  onEnded,
  onFatalError,
  onOpenExternalPlayer,
  onLaunchNativePlayer,
}) => {
  const internalRef = useRef<HTMLVideoElement | null>(null);
  const hlsInstanceRef = useRef<Hls | null>(null);
  const mpegtsInstanceRef = useRef<mpegts.Player | null>(null);
  const onFatalErrorRef = useRef(onFatalError);
  const onStatsUpdateRef = useRef(onStatsUpdate);
  const onTimeUpdateRef = useRef(onTimeUpdate);
  const onTracksUpdateRef = useRef(onTracksUpdate);
  const autoPlayRef = useRef(autoPlay);
  const startTimeSecRef = useRef(startTimeSec);
  const playbackRateRef = useRef(playbackRate);

  onFatalErrorRef.current = onFatalError;
  onStatsUpdateRef.current = onStatsUpdate;
  onTimeUpdateRef.current = onTimeUpdate;
  onTracksUpdateRef.current = onTracksUpdate;
  autoPlayRef.current = autoPlay;
  startTimeSecRef.current = startTimeSec;
  playbackRateRef.current = playbackRate;

  const ref = externalRef || internalRef;
  const [fallbackMode, setFallbackMode] = useState(false);
  const [codecWarning, setCodecWarning] = useState(false);

  useEffect(() => {
    const video = ref.current;
    if (!video || !src) return;

    let cancelled = false;
    let fatalReported = false;
    let appliedStart = false;
    let activeProtocol: StreamStats['protocol'] = 'HLS (hls.js)';
    let candidateStallTimer: number | null = null;
    let networkRetryTimer: number | null = null;
    let activeCandidateIdx = 0;
    let candidates: PlayableCandidate[] = [];
    let lastErrorReason = '';
    let lastErrorIsCodec = false;

    const isNative = Capacitor.isNativePlatform();

    const clearTimers = () => {
      if (candidateStallTimer !== null) {
        window.clearTimeout(candidateStallTimer);
        candidateStallTimer = null;
      }
      if (networkRetryTimer !== null) {
        window.clearTimeout(networkRetryTimer);
        networkRetryTimer = null;
      }
    };

    const destroyEngines = () => {
      clearTimers();
      if (hlsInstanceRef.current) {
        try {
          hlsInstanceRef.current.stopLoad();
          hlsInstanceRef.current.detachMedia();
          hlsInstanceRef.current.destroy();
        } catch {
          // ignore cleanup error
        }
        hlsInstanceRef.current = null;
      }
      if (mpegtsInstanceRef.current) {
        try {
          mpegtsInstanceRef.current.pause();
          mpegtsInstanceRef.current.unload();
          mpegtsInstanceRef.current.detachMediaElement();
          mpegtsInstanceRef.current.destroy();
        } catch {
          // ignore cleanup error
        }
        mpegtsInstanceRef.current = null;
      }
    };

    const reportStats = (state: StreamStats['state']) => {
      if (!onStatsUpdateRef.current || !video || cancelled) return;
      let bufferSeconds = 0;
      try {
        if (video.buffered.length > 0) {
          bufferSeconds = Math.max(0, video.buffered.end(video.buffered.length - 1) - video.currentTime);
        }
      } catch {
        bufferSeconds = 0;
      }
      onStatsUpdateRef.current({
        width: video.videoWidth || 1920,
        height: video.videoHeight || 1080,
        bufferSeconds: Number(bufferSeconds.toFixed(1)),
        protocol: activeProtocol,
        state,
      });
    };

    const tryAutoPlay = () => {
      if (!autoPlayRef.current || cancelled) return;
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          if (cancelled) return;
          video.muted = true;
          video.play().catch(() => {
            // Leave ready for explicit user tap
          });
        });
      }
    };

    const triggerFinalFatal = (reason?: string, isCodecIssue = false) => {
      if (fatalReported || cancelled) return;
      fatalReported = true;
      destroyEngines();
      setFallbackMode(true);
      setCodecWarning(isCodecIssue || lastErrorIsCodec || isLikelyUnsupportedCodecUrl(src));
      reportStats('fallback');
      onFatalErrorRef.current?.(reason || lastErrorReason || undefined);
    };

    const advanceOrFail = (reason: string, isCodecIssue = false) => {
      if (cancelled || fatalReported) return;
      lastErrorReason = reason;
      if (isCodecIssue) lastErrorIsCodec = true;

      const nextIdx = activeCandidateIdx + 1;
      if (nextIdx < candidates.length) {
        activeCandidateIdx = nextIdx;
        startCandidate(candidates[nextIdx]);
      } else {
        triggerFinalFatal(reason, isCodecIssue);
      }
    };

    const startCandidate = (candidate: PlayableCandidate) => {
      if (cancelled || fatalReported) return;

      destroyEngines();
      activeProtocol = resolveProtocolLabel(candidate, isNative);
      reportStats('loading');

      // Reset <video> source cleanly between candidates
      try {
        video.pause();
      } catch {
        // ignore
      }
      video.removeAttribute('src');

      // Guard against silent stalls when a fallback candidate exists
      const hasMoreCandidates = activeCandidateIdx + 1 < candidates.length;
      if (hasMoreCandidates) {
        candidateStallTimer = window.setTimeout(() => {
          if (!cancelled && !fatalReported && video.readyState === 0) {
            advanceOrFail('Tiempo de espera agotado al conectar con el stream.', false);
          }
        }, candidate.engineHint === 'mpegts' ? 7_500 : 9_000);
      }

      // 1) MPEG-TS via mpegts.js (`isLive: true`, `enableStashBuffer: false`)
      if (candidate.engineHint === 'mpegts') {
        if (!mpegts.isSupported()) {
          advanceOrFail('El navegador no soporta MediaSource para MPEG-TS.', true);
          return;
        }
        try {
          const tsPlayer = mpegts.createPlayer(
            {
              type: 'mpegts',
              isLive: true,
              url: candidate.url,
            },
            {
              enableWorker: false,
              enableStashBuffer: false,
              liveBufferLatencyChasing: true,
              autoCleanupSourceBuffer: true,
            }
          );
          mpegtsInstanceRef.current = tsPlayer;
          tsPlayer.attachMediaElement(video);
          tsPlayer.load();
          tsPlayer.on(mpegts.Events.ERROR, (errType: string, errDetail: string) => {
            if (cancelled) return;
            const isCodec = /codec|media/i.test(`${errType} ${errDetail}`);
            advanceOrFail(`Error MPEG-TS: ${errDetail || errType}`, isCodec);
          });
          tryAutoPlay();
        } catch {
          advanceOrFail('No se pudo inicializar el reproductor MPEG-TS.', true);
        }
        return;
      }

      // 2) HLS via hls.js (with auto network/media recovery before advancing)
      if (candidate.engineHint === 'hls') {
        if (!Hls.isSupported()) {
          advanceOrFail('El navegador no soporta hls.js.', false);
          return;
        }

        let retriedNetwork = false;
        let retriedMedia = false;

        const useCapacitorLoader = isNative && !candidate.isAndroidRelay;
        const hls = new Hls({
          enableWorker: !useCapacitorLoader,
          lowLatencyMode: true,
          maxBufferLength: 20,
          backBufferLength: 15,
          ...(useCapacitorLoader ? { loader: CapacitorHlsLoader } : {}),
        });
        hlsInstanceRef.current = hls;
        hls.loadSource(candidate.url);
        hls.attachMedia(video);

        const emitHlsTracks = () => {
          if (cancelled || !onTracksUpdateRef.current) return;
          const aTracks: MediaTrackOption[] = (hls.audioTracks || []).map((t, idx) => ({
            id: typeof t.id === 'number' ? t.id : idx,
            label: t.name || t.lang || `Audio ${idx + 1}`,
            lang: t.lang,
          }));
          const sTracks: MediaTrackOption[] = (hls.subtitleTracks || []).map((t, idx) => ({
            id: typeof t.id === 'number' ? t.id : idx,
            label: t.name || t.lang || `Subtítulo ${idx + 1}`,
            lang: t.lang,
          }));
          onTracksUpdateRef.current(aTracks, sTracks);
        };

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (cancelled) return;
          clearTimers();
          emitHlsTracks();
          tryAutoPlay();
        });
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, emitHlsTracks);
        hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, emitHlsTracks);

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (cancelled || !data.fatal) return;

          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !retriedNetwork) {
            retriedNetwork = true;
            hls.startLoad();
            networkRetryTimer = window.setTimeout(() => {
              if (!cancelled && !fatalReported && video.readyState === 0) {
                advanceOrFail('Error de red al conectar con el stream HLS.', false);
              }
            }, 3_200);
            return;
          }

          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !retriedMedia) {
            retriedMedia = true;
            hls.recoverMediaError();
            return;
          }

          const isCodec = data.type === Hls.ErrorTypes.MEDIA_ERROR;
          advanceOrFail(
            isCodec
              ? 'Error de decodificación de códec (posible HEVC/AC3/EAC3).'
              : 'No se pudo reproducir el stream HLS.',
            isCodec
          );
        });
        return;
      }

      // 3) Native <video src> (Android WebView native HLS/MP4, Safari HLS, progressive MP4/WebM)
      video.src = candidate.url;
      video.load();
      tryAutoPlay();
    };

    const handleLoadedMetadata = () => {
      if (cancelled) return;
      clearTimers();
      const desiredStart = startTimeSecRef.current;
      if (
        !appliedStart &&
        desiredStart > 0 &&
        Number.isFinite(video.duration) &&
        desiredStart < video.duration - 5
      ) {
        video.currentTime = desiredStart;
        appliedStart = true;
      }
      video.playbackRate = playbackRateRef.current;
      reportStats(video.paused ? 'paused' : 'playing');
      tryAutoPlay();
    };

    const handlePlaying = () => {
      if (cancelled) return;
      clearTimers();
      reportStats('playing');
    };

    const handleVideoError = () => {
      if (cancelled) return;
      // Ignore native <video> error events while hls.js or mpegts.js owns MediaSource (they emit their own errors)
      if (hlsInstanceRef.current || mpegtsInstanceRef.current) {
        return;
      }
      const code = video.error?.code;
      const isCodec =
        code === MediaError.MEDIA_ERR_DECODE || code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED;
      advanceOrFail(
        isCodec
          ? 'Códec o contenedor no soportado por el navegador/WebView.'
          : 'No se pudo conectar con la señal de vídeo.',
        isCodec
      );
    };

    const handleTime = () => {
      if (cancelled) return;
      if (onTimeUpdateRef.current) {
        onTimeUpdateRef.current(
          video.currentTime || 0,
          Number.isFinite(video.duration) ? video.duration : 0
        );
      }
      reportStats(video.paused ? 'paused' : 'playing');
    };

    setFallbackMode(false);
    setCodecWarning(false);

    video.addEventListener('loadedmetadata', handleLoadedMetadata);
    video.addEventListener('playing', handlePlaying);
    video.addEventListener('error', handleVideoError);
    video.addEventListener('timeupdate', handleTime);

    const bootstrap = async () => {
      let viteProxyActive = false;
      if (!isNative) {
        const cached = getCachedViteDevProxyHealth();
        viteProxyActive = cached === true ? true : await checkViteDevProxyHealth(true);
      }
      if (cancelled) return;

      candidates = getPlayableCandidates(src, {
        isNative,
        viteProxyActive,
        androidRelay: isNative ? getAndroidRelayConfig() : null,
        formatHint: format,
      });

      if (candidates.length === 0) {
        triggerFinalFatal('Dirección de stream vacía o no válida.', false);
        return;
      }

      activeCandidateIdx = 0;
      startCandidate(candidates[0]);
    };

    void bootstrap();

    return () => {
      cancelled = true;
      video.removeEventListener('loadedmetadata', handleLoadedMetadata);
      video.removeEventListener('playing', handlePlaying);
      video.removeEventListener('error', handleVideoError);
      video.removeEventListener('timeupdate', handleTime);

      try {
        video.pause();
      } catch {
        // ignore
      }

      destroyEngines();
      video.removeAttribute('src');
      video.load();
    };
  }, [src, format, ref]);

  useEffect(() => {
    if (ref.current) {
      ref.current.muted = muted;
    }
  }, [muted, ref]);

  useEffect(() => {
    if (ref.current) {
      ref.current.playbackRate = playbackRate;
    }
  }, [playbackRate, ref]);

  useEffect(() => {
    const hls = hlsInstanceRef.current;
    if (hls && typeof selectedAudioTrackId === 'number' && selectedAudioTrackId >= 0) {
      try {
        hls.audioTrack = selectedAudioTrackId;
      } catch {
        // ignore unsupported track switch
      }
    }
  }, [selectedAudioTrackId]);

  useEffect(() => {
    const hls = hlsInstanceRef.current;
    if (hls && typeof selectedSubtitleTrackId === 'number') {
      try {
        hls.subtitleTrack = selectedSubtitleTrackId;
        hls.subtitleDisplay = selectedSubtitleTrackId >= 0;
      } catch {
        // ignore unsupported subtitle switch
      }
    }
  }, [selectedSubtitleTrackId]);

  const objectClass =
    aspectMode === 'cover'
      ? 'object-cover'
      : aspectMode === '16:9'
        ? 'object-fill aspect-video'
        : 'object-contain';

  return (
    <div className={`relative w-full h-full bg-black overflow-hidden flex items-center justify-center ${className}`}>
      {/* CRITICAL: Never add crossOrigin="anonymous" here — IPTV servers rarely send ACAO headers */}
      <video
        ref={ref}
        muted={muted}
        loop={loop}
        playsInline
        poster={poster}
        onEnded={onEnded}
        className={`w-full h-full ${objectClass}`}
      />
      {fallbackMode && (
        <div
          onClick={(e) => e.stopPropagation()}
          data-testid="video-fallback-overlay"
          className="absolute inset-0 bg-gradient-to-br from-[#0B1120] via-[#060910] to-[#0B1324] flex flex-col items-center justify-center text-center p-6 z-10"
        >
          <div className="text-xs font-mono text-[#0099FF] mb-1.5">
            {codecWarning ? 'Códec avanzado (HEVC / MKV / AC3 / EAC3 / DTS)' : 'Señal en reconexión'}
          </div>
          <div className="text-sm font-semibold text-white max-w-md">
            {codecWarning
              ? 'Este stream utiliza un códec de vídeo o audio que requiere el motor universal.'
              : 'No se pudo conectar directamente desde el visor rápido.'}
          </div>
          <p className="text-xs text-slate-400 mt-1.5 max-w-md">
            {onLaunchNativePlayer
              ? 'Ábrelo con el Reproductor Universal integrado (reproduce cualquier códec de audio y vídeo).'
              : 'Ábrelo en VLC, MX Player o Nova Video Player para reproducirlo sin pérdida de audio ni vídeo.'}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
            {onLaunchNativePlayer && (
              <button
                type="button"
                data-focusable="true"
                onClick={onLaunchNativePlayer}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0099FF] text-[#060910] hover:bg-[#38BDF8] text-xs font-bold transition-colors cursor-pointer"
              >
                <span>Abrir en Reproductor Universal</span>
              </button>
            )}
            {onOpenExternalPlayer && (
              <button
                type="button"
                data-focusable="true"
                data-testid="fallback-external-player-btn"
                onClick={onOpenExternalPlayer}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 text-white hover:bg-white/20 border border-white/15 text-xs font-semibold transition-colors cursor-pointer"
              >
                <ExternalLink className="w-4 h-4" />
                <span>Reproductor externo (VLC / MX)</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
