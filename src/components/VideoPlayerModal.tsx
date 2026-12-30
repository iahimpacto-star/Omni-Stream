import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FastForward,
  Grid2x2,
  Languages,
  Layers,
  ListVideo,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  ShieldAlert,
  SkipForward,
  Star,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { ScreenOrientation } from '@capacitor/screen-orientation';
import { useMediaStore } from '../context/MediaStore';
import { usePlatform } from '../context/PlatformContext';
import { useContainerVirtualizer } from '../hooks/useVirtualizer';
import type {
  AspectRatioMode,
  Episode,
  PlaybackSession,
  StreamSource,
} from '../types/media';
import { formatClockTime, formatVideoSeconds } from '../utils/mediaParsers';
import {
  isNativeUniversalPlayerAvailable,
  launchNativeUniversalPlayer,
} from '../services/nativePlayerBridge';
import { getNextEpisodeAcrossSeasons } from '../services/availabilityMatcher';
import { fetchSeriesSeasonEpisodes } from '../services/catalogService';
import { sanitizeExternalUrl } from '../utils/sanitizer';
import { isUnencryptedHttpUrl } from '../utils/urlPolicy';
import { HlsVideo, type MediaTrackOption, type StreamStats } from './HlsVideo';
import { ChannelLogo, MediaArtwork, SOURCE_TYPE_META } from './MediaArtwork';

interface VideoPlayerModalProps {
  session: PlaybackSession;
  onClose: () => void;
  onUpdateSession: (next: PlaybackSession) => void;
  onOpenMultiview: (channelId: string) => void;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

export const VideoPlayerModal: React.FC<VideoPlayerModalProps> = ({
  session,
  onClose,
  onUpdateSession,
  onOpenMultiview,
}) => {
  const {
    state,
    activeProfile,
    liveChannels,
    epgByChannel,
    previousChannel,
    getSmartOrderedSources,
    saveProgress,
    markItemWatched,
    registerCatalogItem,
    toggleFavoriteChannel,
    recordChannelWatch,
  } = useMediaStore();

  const { isMobile, isNativeCapacitor, registerBackHandler } = usePlatform();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const lastSavedSecRef = useRef<number>(0);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'right' } | null>(null);

  const [osdVisible, setOsdVisible] = useState(true);
  const [isPlaying, setIsPlaying] = useState(true);
  const [doubleTapFeedback, setDoubleTapFeedback] = useState<'left' | 'right' | null>(null);
  const [externalNotice, setExternalNotice] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(0.9);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [aspectMode, setAspectMode] = useState<AspectRatioMode>('contain');
  const [discoveredAudioTracks, setDiscoveredAudioTracks] = useState<MediaTrackOption[]>([]);
  const [discoveredSubtitleTracks, setDiscoveredSubtitleTracks] = useState<MediaTrackOption[]>([]);
  const [selectedAudioTrackId, setSelectedAudioTrackId] = useState<number>(0);
  const [selectedSubtitleTrackId, setSelectedSubtitleTrackId] = useState<number>(-1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [activePopover, setActivePopover] = useState<'none' | 'source' | 'audio' | 'subs' | 'speed'>('none');
  const [channelDrawerOpen, setChannelDrawerOpen] = useState(false);
  const [showTechInfo, setShowTechInfo] = useState(false);
  const [failedSourceIds, setFailedSourceIds] = useState<string[]>([]);
  const [failoverNotice, setFailoverNotice] = useState<string | null>(null);
  const [upNextCountdown, setUpNextCountdown] = useState<number | null>(null);
  const [upNextCancelled, setUpNextCancelled] = useState(false);
  const [nextSeasonEpisodeFallback, setNextSeasonEpisodeFallback] = useState<Episode | null>(null);
  const autoSkippedIntroForRef = useRef<string | null>(null);
  const [stats, setStats] = useState<StreamStats>({
    width: 1920,
    height: 1080,
    bufferSeconds: 0,
    protocol: 'HLS (hls.js)',
    state: 'loading',
  });

  const isLive = session.mode === 'live' && Boolean(session.channel);

  const availableSources: StreamSource[] = useMemo(() => {
    if (isLive) return [];
    const raw = session.episode?.sources?.length
      ? session.episode.sources
      : session.mediaItem?.sources || [];
    return getSmartOrderedSources(raw);
  }, [isLive, session.episode, session.mediaItem, getSmartOrderedSources]);

  // Reset Smart Play failover & Up Next state whenever title/episode changes
  useEffect(() => {
    setFailedSourceIds([]);
    setFailoverNotice(null);
    setUpNextCountdown(null);
    setUpNextCancelled(false);
    setNextSeasonEpisodeFallback(null);
    autoSkippedIntroForRef.current = null;
  }, [session.mediaItem?.id, session.episode?.id]);

  const activeSource = session.streamSource || availableSources[0];
  const streamUrl = isLive ? session.channel!.streamUrl : activeSource?.url || '';
  const streamFormat = isLive ? session.channel!.format : activeSource?.format || 'hls';
  const streamIsHttp = isUnencryptedHttpUrl(streamUrl);
  const currentTitle = isLive
    ? session.channel?.name || 'Canal en directo'
    : session.mediaItem?.title || 'OmniStream';

  // Open current stream in external Android video player (VLC, MX Player, Nova Video Player)
  const handleOpenExternalPlayer = useCallback(() => {
    const safeUrl = sanitizeExternalUrl(streamUrl, { allowHttp: true });
    if (!safeUrl) {
      setExternalNotice('URL de stream no válida para reproductor externo.');
      return;
    }

    const isAndroidUa = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
    if (isNativeCapacitor || isAndroidUa) {
      try {
        const parsed = new URL(safeUrl);
        const scheme = parsed.protocol.replace(':', '');
        const hostAndPath = safeUrl.replace(/^https?:\/\//i, '');
        const encodedTitle = encodeURIComponent(currentTitle);
        const intentUrl = `intent://${hostAndPath}#Intent;action=android.intent.action.VIEW;scheme=${scheme};type=video/*;S.title=${encodedTitle};end`;
        const link = document.createElement('a');
        link.href = intentUrl;
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setExternalNotice('Abriendo selector externo (VLC, MX Player, Nova)...');
        return;
      } catch {
        // Fallback below
      }
    }

    // Desktop / Web fallback: copy URL so user can paste directly in VLC -> Abrir ubicación de red
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(safeUrl)
        .then(() => {
          setExternalNotice('Enlace copiado al portapapeles. Ábrelo en VLC / IINA (Ctrl+N).');
        })
        .catch(() => {
          setExternalNotice('Copia el enlace desde Información Técnica para abrirlo en VLC.');
        });
    } else {
      setExternalNotice('Usa la APK Android para lanzar VLC/MX/Nova directamente.');
    }
  }, [streamUrl, currentTitle, isNativeCapacitor]);

  const nativeUniversalAvailable = isNativeUniversalPlayerAvailable();

  const handleLaunchNativeUniversal = useCallback(() => {
    if (!nativeUniversalAvailable || !streamUrl) return;
    const primaryFavIds = new Set(state.favoriteChannelLists[0]?.channelIds || []);
    const liveIdx =
      isLive && session.channel ? liveChannels.findIndex((c) => c.id === session.channel!.id) : -1;
    const launched = launchNativeUniversalPlayer({
      url: streamUrl,
      title: currentTitle,
      subtitle: isLive
        ? session.channel?.group || ''
        : session.episode
          ? `T${session.episode.seasonNumber} E${session.episode.episodeNumber} · ${session.episode.title}`
          : activeSource?.quality || '',
      channelId: session.channel?.id,
      channelNumber: session.channel?.number,
      isLive,
      isFavorite: session.channel ? primaryFavIds.has(session.channel.id) : false,
      startTimeSec: isLive ? 0 : Math.floor(currentTime),
      currentIndex: liveIdx,
      channels: isLive
        ? liveChannels.slice(0, 600).map((ch) => ({
            id: ch.id,
            number: ch.effectiveNumber,
            name: ch.effectiveName,
            group: ch.effectiveGroup,
            url: ch.streamUrl,
            isFavorite: primaryFavIds.has(ch.id),
          }))
        : undefined,
    });
    if (launched) {
      setExternalNotice('Abriendo Reproductor Universal (todos los códecs)...');
    }
  }, [
    nativeUniversalAvailable,
    streamUrl,
    state.favoriteChannelLists,
    isLive,
    session.channel,
    session.episode,
    liveChannels,
    currentTitle,
    activeSource?.quality,
    currentTime,
  ]);

  useEffect(() => {
    if (!externalNotice) return;
    const t = window.setTimeout(() => setExternalNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [externalNotice]);

  // Keep screen awake during playback (native Android / Capacitor)
  useEffect(() => {
    if (!isNativeCapacitor) return;
    if (isPlaying) {
      KeepAwake.keepAwake().catch(() => undefined);
    } else {
      KeepAwake.allowSleep().catch(() => undefined);
    }
    return () => {
      KeepAwake.allowSleep().catch(() => undefined);
    };
  }, [isNativeCapacitor, isPlaying]);

  // Auto-lock landscape orientation on native mobile when opening player, unlock on exit
  useEffect(() => {
    if (!isNativeCapacitor || !isMobile) return;
    ScreenOrientation.lock({ orientation: 'landscape' }).catch(() => undefined);
    return () => {
      ScreenOrientation.unlock().catch(() => undefined);
    };
  }, [isNativeCapacitor, isMobile]);

  // Smart Play automatic failover to next available source on stream failure
  const handleStreamFatalError = useCallback(
    (reason?: string) => {
      if (isLive || !activeSource) {
        if (reason) setFailoverNotice(`${reason} Prueba «Abrir en reproductor externo».`);
        return;
      }
      const nextFailed = Array.from(new Set([...failedSourceIds, activeSource.id]));
      const fallback = availableSources.find((s) => !nextFailed.includes(s.id));
      if (fallback) {
        setFailedSourceIds(nextFailed);
        setFailoverNotice(
          `Fuente no disponible · Cambiando automáticamente a ${fallback.serverName} (${fallback.quality})`
        );
        onUpdateSession({ ...session, streamSource: fallback });
      } else if (reason) {
        setFailoverNotice(`${reason} Puedes abrirlo en VLC / MX Player / Nova.`);
      }
    },
    [isLive, activeSource, failedSourceIds, availableSources, onUpdateSession, session]
  );

  useEffect(() => {
    if (!failoverNotice) return;
    const t = window.setTimeout(() => setFailoverNotice(null), 4500);
    return () => window.clearTimeout(t);
  }, [failoverNotice]);

  // Resume position for VOD
  const initialStartSec = useMemo(() => {
    if (isLive || !session.mediaItem) return 0;
    const prog = activeProfile.progress[session.mediaItem.id];
    if (!prog || prog.completed) return 0;
    if (session.episode && prog.episodeId && prog.episodeId !== session.episode.id) return 0;
    return prog.currentTimeSec > 10 ? prog.currentTimeSec : 0;
  }, [isLive, session.mediaItem, session.episode, activeProfile.progress]);

  const allSeriesEpisodeIds = useMemo(
    () => (session.mediaItem?.episodes || []).map((e) => e.id),
    [session.mediaItem?.episodes]
  );

  // Next episode in strict (seasonNumber, episodeNumber) order — seamlessly crosses seasons (T1 E10 -> T2 E1)
  const loadedNextEpisode: Episode | undefined = useMemo(() => {
    if (isLive || !session.mediaItem?.episodes?.length || !session.episode) return undefined;
    return getNextEpisodeAcrossSeasons(session.mediaItem.episodes, session.episode);
  }, [isLive, session.mediaItem?.episodes, session.episode]);

  const nextEpisode: Episode | undefined = loadedNextEpisode || nextSeasonEpisodeFallback || undefined;

  // If playing the finale of a loaded season and the series has a higher TMDB season, preload next season E1
  useEffect(() => {
    if (isLive || loadedNextEpisode || !session.mediaItem || !session.episode) return;
    if (session.mediaItem.kind !== 'series' || !session.mediaItem.tmdbId) return;
    const higherSeason = (session.mediaItem.seasons || [])
      .map((s) => s.seasonNumber)
      .filter((n) => n > session.episode!.seasonNumber)
      .sort((a, b) => a - b)[0];
    if (!higherSeason) return;

    let active = true;
    void fetchSeriesSeasonEpisodes(
      session.mediaItem.tmdbId,
      higherSeason,
      session.mediaItem.id,
      {
        tmdbApiKey: state.settings.tmdbApiKey,
        region: state.settings.region,
        language: state.settings.language,
      },
      session.mediaItem.backdrop,
      session.mediaItem.durationMinutes || 45
    ).then((res) => {
      if (!active || !res || res.episodes.length === 0) return;
      const firstNext = [...res.episodes].sort((a, b) => a.episodeNumber - b.episodeNumber)[0];
      if (firstNext) {
        setNextSeasonEpisodeFallback(firstNext);
        const combined = [...(session.mediaItem!.episodes || []), ...res.episodes];
        registerCatalogItem({ ...session.mediaItem!, episodes: combined });
      }
    });
    return () => {
      active = false;
    };
  }, [
    isLive,
    loadedNextEpisode,
    session.mediaItem,
    session.episode,
    state.settings.tmdbApiKey,
    state.settings.region,
    state.settings.language,
    registerCatalogItem,
  ]);

  // Current EPG for live channel via O(1) map
  const currentEpg = useMemo(() => {
    if (!isLive || !session.channel) return undefined;
    const now = Date.now();
    const list =
      epgByChannel.get(session.channel.id) ||
      (session.channel.epgId ? epgByChannel.get(session.channel.epgId) : undefined) ||
      [];
    return list.find((p) => p.startTime <= now && p.endTime > now);
  }, [isLive, session.channel, epgByChannel]);

  // Virtualized Live TV slide-out channel drawer
  const {
    scrollRef: drawerScrollRef,
    startIndex: drawerStart,
    endIndex: drawerEnd,
    paddingTop: drawerPadTop,
    paddingBottom: drawerPadBottom,
  } = useContainerVirtualizer({
    itemCount: liveChannels.length,
    itemHeight: 62,
    overscan: 8,
    defaultViewportHeight: 640,
  });

  const windowedDrawerChannels = useMemo(
    () => liveChannels.slice(drawerStart, drawerEnd),
    [liveChannels, drawerStart, drawerEnd]
  );

  const primaryFavList = state.favoriteChannelLists[0];
  const isFavChannel = Boolean(
    isLive &&
      session.channel &&
      state.favoriteChannelLists.some((l) => l.channelIds.includes(session.channel!.id))
  );

  const revealOsd = useCallback(() => {
    setOsdVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (!channelDrawerOpen && activePopover === 'none') {
        setOsdVisible(false);
      }
    }, 3600);
  }, [channelDrawerOpen, activePopover]);

  useEffect(() => {
    revealOsd();
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [revealOsd]);

  const persistCurrentVodProgress = useCallback(
    (forceCompleted = false) => {
      if (isLive || !session.mediaItem) return;
      const v = videoRef.current;
      const cur = v ? v.currentTime : currentTime;
      const dur =
        v && Number.isFinite(v.duration) && v.duration > 0
          ? v.duration
          : (session.episode?.durationMinutes || session.mediaItem.durationMinutes) * 60;
      if (forceCompleted) {
        markItemWatched(session.mediaItem.id, session.episode?.id, allSeriesEpisodeIds);
      }
      if (cur > 3 || forceCompleted) {
        saveProgress(
          {
            mediaId: session.mediaItem.id,
            episodeId: session.episode?.id,
            sourceId: activeSource?.id || '',
            currentTimeSec: forceCompleted && dur > 0 ? Math.floor(dur) : Math.floor(cur),
            durationSec: Math.floor(dur),
            updatedAt: Date.now(),
            completed: forceCompleted || undefined,
          },
          allSeriesEpisodeIds
        );
      }
    },
    [
      isLive,
      session.mediaItem,
      session.episode,
      activeSource,
      currentTime,
      saveProgress,
      markItemWatched,
      allSeriesEpisodeIds,
    ]
  );

  const handleClose = useCallback(() => {
    persistCurrentVodProgress();
    onClose();
  }, [persistCurrentVodProgress, onClose]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
      persistCurrentVodProgress();
    }
    revealOsd();
  }, [persistCurrentVodProgress, revealOsd]);

  const seekBy = useCallback(
    (deltaSec: number) => {
      const v = videoRef.current;
      if (!v || isLive) return;
      const target = Math.max(0, Math.min(v.duration || 0, (v.currentTime || 0) + deltaSec));
      v.currentTime = target;
      setCurrentTime(target);
      revealOsd();
    },
    [isLive, revealOsd]
  );

  const zapChannel = useCallback(
    (delta: -1 | 1) => {
      if (!isLive || !session.channel || liveChannels.length === 0) return;
      const idx = liveChannels.findIndex((c) => c.id === session.channel!.id);
      const nextIdx = (idx + delta + liveChannels.length) % liveChannels.length;
      const nextCh = liveChannels[nextIdx];
      recordChannelWatch(nextCh.id);
      onUpdateSession({ mode: 'live', channel: nextCh });
      revealOsd();
    },
    [isLive, session.channel, liveChannels, recordChannelWatch, onUpdateSession, revealOsd]
  );

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      containerRef.current?.requestFullscreen?.().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen?.().catch(() => {});
      setIsFullscreen(false);
    }
  }, []);

  const switchToLastChannel = useCallback(() => {
    if (!isLive || !previousChannel) return;
    recordChannelWatch(previousChannel.id);
    onUpdateSession({ mode: 'live', channel: previousChannel });
    revealOsd();
  }, [isLive, previousChannel, recordChannelWatch, onUpdateSession, revealOsd]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (channelDrawerOpen) {
          setChannelDrawerOpen(false);
        } else if (activePopover !== 'none') {
          setActivePopover('none');
        } else {
          handleClose();
        }
      } else if (e.key === ' ' || e.key === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft' && !isLive) {
        e.preventDefault();
        seekBy(-10);
      } else if (e.key === 'ArrowRight' && !isLive) {
        e.preventDefault();
        seekBy(10);
      } else if (e.key === 'ArrowUp' && isLive) {
        e.preventDefault();
        zapChannel(1);
      } else if (e.key === 'ArrowDown' && isLive) {
        e.preventDefault();
        zapChannel(-1);
      } else if ((e.key.toLowerCase() === 'l' || e.key === 'Backspace') && isLive && previousChannel) {
        e.preventDefault();
        switchToLastChannel();
      } else if (e.key.toLowerCase() === 'm') {
        setIsMuted((m) => !m);
      } else if (e.key.toLowerCase() === 'f') {
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    channelDrawerOpen,
    activePopover,
    handleClose,
    togglePlay,
    isLive,
    seekBy,
    zapChannel,
    previousChannel,
    switchToLastChannel,
    toggleFullscreen,
  ]);

  // Listen to TV Remote semantic media keys (MediaPlayPause, ChannelUp, ChannelDown)
  useEffect(() => {
    const onMediaKey = (e: Event) => {
      const key = (e as CustomEvent<{ key: string }>).detail?.key;
      if (key === 'MediaPlayPause') togglePlay();
      else if (key === 'ChannelUp' && isLive) zapChannel(1);
      else if (key === 'ChannelDown' && isLive) zapChannel(-1);
    };
    window.addEventListener('omnistream:media-key', onMediaKey);
    return () => window.removeEventListener('omnistream:media-key', onMediaKey);
  }, [togglePlay, isLive, zapChannel]);

  // Android hardware Back button handling (drawer -> popover -> close player)
  useEffect(() => {
    return registerBackHandler(() => {
      if (channelDrawerOpen) {
        setChannelDrawerOpen(false);
        return true;
      }
      if (activePopover !== 'none') {
        setActivePopover('none');
        return true;
      }
      handleClose();
      return true;
    });
  }, [registerBackHandler, channelDrawerOpen, activePopover, handleClose]);

  const handleVideoSurfaceClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // Mobile touch double-tap left/right for -10s / +10s seek
    if (isMobile && !isLive) {
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      const side: 'left' | 'right' = relX < 0.5 ? 'left' : 'right';
      const now = Date.now();
      if (lastTapRef.current && lastTapRef.current.side === side && now - lastTapRef.current.time < 320) {
        lastTapRef.current = null;
        seekBy(side === 'left' ? -10 : 10);
        setDoubleTapFeedback(side);
        window.setTimeout(() => setDoubleTapFeedback(null), 650);
        return;
      }
      lastTapRef.current = { time: now, side };
      revealOsd();
      return;
    }
    togglePlay();
  };

  const handleTimeUpdate = (cur: number, dur: number) => {
    setCurrentTime(cur);
    if (dur > 0) setDuration(dur);

    // Optional Netflix/Disney+ auto-skip intro
    if (
      !isLive &&
      state.settings.autoSkipIntro &&
      session.episode?.introEndSec &&
      cur >= (session.episode.introStartSec || 5) &&
      cur < session.episode.introEndSec - 2 &&
      autoSkippedIntroForRef.current !== session.episode.id
    ) {
      autoSkippedIntroForRef.current = session.episode.id;
      const v = videoRef.current;
      if (v) {
        v.currentTime = session.episode.introEndSec;
        setCurrentTime(session.episode.introEndSec);
        setExternalNotice('Intro saltada automáticamente');
      }
    }

    if (!isLive && session.mediaItem && Math.abs(cur - lastSavedSecRef.current) >= 8) {
      lastSavedSecRef.current = cur;
      saveProgress(
        {
          mediaId: session.mediaItem.id,
          episodeId: session.episode?.id,
          sourceId: activeSource?.id || '',
          currentTimeSec: Math.floor(cur),
          durationSec: Math.floor(dur || (session.episode?.durationMinutes || session.mediaItem.durationMinutes) * 60),
          updatedAt: Date.now(),
        },
        allSeriesEpisodeIds
      );
    }
  };

  const handleSkipIntro = () => {
    const v = videoRef.current;
    if (!v) return;
    const target = session.episode?.introEndSec || Math.min((v.duration || 300) - 5, (v.currentTime || 0) + 65);
    v.currentTime = target;
    setCurrentTime(target);
  };

  const handlePlayNextEpisode = useCallback(() => {
    if (!nextEpisode || !session.mediaItem) return;
    setUpNextCountdown(null);
    setUpNextCancelled(false);
    const mergedEpisodes = session.mediaItem.episodes?.some((e) => e.id === nextEpisode.id)
      ? session.mediaItem.episodes
      : [...(session.mediaItem.episodes || []), nextEpisode];
    const nextMediaItem = { ...session.mediaItem, episodes: mergedEpisodes };
    const rankedNext = getSmartOrderedSources(
      nextEpisode.sources?.length ? nextEpisode.sources : nextMediaItem.sources
    );
    onUpdateSession({
      mode: 'vod',
      mediaItem: nextMediaItem,
      episode: nextEpisode,
      streamSource: rankedNext[0] || nextEpisode.sources[0] || session.streamSource,
    });
  }, [nextEpisode, session.mediaItem, session.streamSource, getSmartOrderedSources, onUpdateSession]);

  // 5-second automatic countdown when an episode finishes (even across seasons!)
  useEffect(() => {
    if (upNextCountdown === null) return;
    if (upNextCountdown <= 0) {
      handlePlayNextEpisode();
      return;
    }
    const timer = window.setTimeout(() => {
      setUpNextCountdown((c) => (c !== null ? c - 1 : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [upNextCountdown, handlePlayNextEpisode]);

  const isCrossSeasonNext = Boolean(
    nextEpisode && session.episode && nextEpisode.seasonNumber > session.episode.seasonNumber
  );

  const cycleAspectRatio = () => {
    setAspectMode((prev) => (prev === 'contain' ? 'cover' : prev === 'cover' ? '16:9' : 'contain'));
  };

  const aspectLabel = aspectMode === 'contain' ? 'Ajustar' : aspectMode === 'cover' ? 'Rellenar' : '16:9';
  const remainingSec = Math.max(0, duration - currentTime);

  const audioTracks: MediaTrackOption[] = useMemo(() => {
    if (discoveredAudioTracks.length > 0) return discoveredAudioTracks;
    return (activeSource?.audioTracks || [{ lang: 'es', label: 'Audio principal' }]).map((t, idx) => ({
      id: idx,
      label: t.label,
      lang: t.lang,
    }));
  }, [discoveredAudioTracks, activeSource?.audioTracks]);

  const subtitleTracks: MediaTrackOption[] = useMemo(() => {
    const base: MediaTrackOption[] = [{ id: -1, label: 'Desactivados', lang: 'off' }];
    if (discoveredSubtitleTracks.length > 0) return [...base, ...discoveredSubtitleTracks];
    const fromSource = (activeSource?.subtitles || [])
      .filter((s) => s.lang !== 'off')
      .map((s, idx) => ({ id: idx, label: s.label, lang: s.lang }));
    return [...base, ...fromSource];
  }, [discoveredSubtitleTracks, activeSource?.subtitles]);

  const showSkipIntro =
    !isLive &&
    ((session.episode?.introEndSec && currentTime >= (session.episode.introStartSec || 5) && currentTime <= session.episode.introEndSec) ||
      (!session.episode && currentTime >= 5 && currentTime <= 75));

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="Reproductor multimedia"
      onMouseMove={revealOsd}
      onClick={() => {
        if (activePopover !== 'none') setActivePopover('none');
      }}
      className="fixed inset-0 z-50 bg-black flex flex-col select-none overflow-hidden"
    >
      {/* Core Real Video Element */}
      <div className="absolute inset-0" onClick={handleVideoSurfaceClick}>
        <HlsVideo
          src={streamUrl}
          format={streamFormat}
          videoRef={videoRef}
          autoPlay
          muted={isMuted}
          loop={isLive}
          startTimeSec={initialStartSec}
          playbackRate={playbackRate}
          aspectMode={aspectMode}
          selectedAudioTrackId={selectedAudioTrackId}
          selectedSubtitleTrackId={selectedSubtitleTrackId}
          poster={session.mediaItem?.backdrop || session.mediaItem?.poster}
          onTimeUpdate={handleTimeUpdate}
          onStatsUpdate={setStats}
          onTracksUpdate={(aTracks, sTracks) => {
            setDiscoveredAudioTracks(aTracks);
            setDiscoveredSubtitleTracks(sTracks);
          }}
          onFatalError={handleStreamFatalError}
          onOpenExternalPlayer={handleOpenExternalPlayer}
          onLaunchNativePlayer={nativeUniversalAvailable ? handleLaunchNativeUniversal : undefined}
          onEnded={() => {
            persistCurrentVodProgress(true);
            setIsPlaying(false);
            if (
              !isLive &&
              nextEpisode &&
              !upNextCancelled &&
              state.settings.autoPlayNextEpisode !== false
            ) {
              setOsdVisible(true);
              setUpNextCountdown(5);
            }
          }}
        />
      </div>

      {/* Mobile Double-Tap ±10s Visual Feedback */}
      {doubleTapFeedback && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-30 px-5 py-3 rounded-2xl bg-black/70 backdrop-blur-md border border-white/15 text-white font-display font-bold text-base flex items-center gap-2 ${
            doubleTapFeedback === 'left' ? 'left-8' : 'right-8'
          }`}
        >
          {doubleTapFeedback === 'left' ? (
            <>
              <RotateCcw className="w-5 h-5" />
              <span>-10s</span>
            </>
          ) : (
            <>
              <span>+10s</span>
              <RotateCw className="w-5 h-5" />
            </>
          )}
        </div>
      )}

      {/* Smart Play Automatic Failover / External Player Toast */}
      {(failoverNotice || externalNotice) && (
        <div className="pointer-events-none absolute top-20 right-6 z-30 max-w-sm rounded-xl bg-[#121620]/95 backdrop-blur-xl border border-sky-400/35 px-4 py-2.5 text-xs text-sky-100 shadow-2xl">
          {externalNotice || failoverNotice}
        </div>
      )}

      {/* Technical Stream Info Overlay (Live TV / VOD) */}
      {showTechInfo && (
        <div className="absolute top-20 left-6 z-30 w-72 rounded-xl bg-[#090B10]/90 backdrop-blur-xl border border-white/15 p-4 text-xs space-y-1.5">
          <div className="font-display font-semibold text-white flex items-center justify-between">
            <span>Información técnica del stream</span>
            <button
              type="button"
              onClick={() => setShowTechInfo(false)}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex justify-between text-slate-300">
            <span className="text-slate-400">Protocolo</span>
            <span className="font-mono">{stats.protocol}</span>
          </div>
          <div className="flex justify-between text-slate-300">
            <span className="text-slate-400">Resolución</span>
            <span className="font-mono tabular-nums">
              {stats.width}×{stats.height} ({isLive ? session.channel?.quality : activeSource?.quality})
            </span>
          </div>
          <div className="flex justify-between text-slate-300">
            <span className="text-slate-400">Búfer</span>
            <span className="font-mono tabular-nums">{stats.bufferSeconds} s</span>
          </div>
          <div className="flex justify-between text-slate-300">
            <span className="text-slate-400">Fuente</span>
            <span className="truncate max-w-[140px]">
              {isLive ? session.channel?.playlistName : activeSource?.serverName}
            </span>
          </div>
        </div>
      )}

      {/* Netflix / Disney+ 5-Second Autoplay Up Next Overlay Card (supports cross-season transitions) */}
      {!isLive && nextEpisode && upNextCountdown !== null && (
        <div
          onClick={(e) => e.stopPropagation()}
          data-testid="up-next-countdown-card"
          className="absolute bottom-28 right-6 z-40 w-[320px] sm:w-[370px] rounded-2xl bg-[#0D121D]/95 backdrop-blur-xl border border-white/20 shadow-2xl overflow-hidden"
        >
          <div className="relative h-28 bg-[#070A12]">
            <MediaArtwork
              src={nextEpisode.thumbnail || session.mediaItem?.backdrop || session.mediaItem?.poster}
              alt={nextEpisode.title}
              title={`T${nextEpisode.seasonNumber} E${nextEpisode.episodeNumber}`}
              palette={nextEpisode.artworkPalette || session.mediaItem!.artworkPalette}
              variant="backdrop"
              showTitleOnFallback={false}
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0D121D] via-[#0D121D]/45 to-transparent" />
            <div className="absolute top-3 left-3 flex items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-md bg-white text-[#090B10] font-mono text-[10px] font-extrabold uppercase tracking-wider">
                {isCrossSeasonNext
                  ? `Nueva Temporada · T${nextEpisode.seasonNumber} E${nextEpisode.episodeNumber}`
                  : `Siguiente · T${nextEpisode.seasonNumber} E${nextEpisode.episodeNumber}`}
              </span>
            </div>
            <div className="absolute bottom-2.5 left-3 right-3">
              <div className="font-display text-sm font-bold text-white truncate">
                {nextEpisode.title}
              </div>
              <div className="text-[11px] text-sky-300 font-mono tabular-nums mt-0.5">
                Empezando automáticamente en {upNextCountdown} s...
              </div>
            </div>
          </div>

          <div className="h-1 bg-white/15">
            <div
              className="h-full bg-sky-400 transition-all duration-1000 ease-linear"
              style={{ width: `${Math.max(0, Math.min(100, ((5 - upNextCountdown) / 5) * 100))}%` }}
            />
          </div>

          <div className="p-3 flex items-center gap-2">
            <button
              type="button"
              onClick={handlePlayNextEpisode}
              className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-200 text-[#090B10] text-xs font-bold transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Reproducir ahora</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setUpNextCountdown(null);
                setUpNextCancelled(true);
              }}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Floating Skip Intro / Next Episode Buttons (when countdown card is not visible) */}
      {!isLive && upNextCountdown === null && (showSkipIntro || nextEpisode) && (
        <div className="absolute bottom-28 right-6 z-30 flex items-center gap-2.5">
          {showSkipIntro && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleSkipIntro();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/15 hover:bg-white text-white hover:text-[#090B10] backdrop-blur-xl border border-white/20 text-xs font-semibold transition-colors cursor-pointer"
            >
              <FastForward className="w-3.5 h-3.5" />
              <span>Saltar intro</span>
            </button>
          )}
          {nextEpisode && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handlePlayNextEpisode();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white text-[#090B10] hover:bg-slate-200 text-xs font-semibold transition-colors cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5" />
              <span>
                {isCrossSeasonNext
                  ? `Temporada ${nextEpisode.seasonNumber} · E${nextEpisode.episodeNumber}`
                  : `Siguiente: T${nextEpisode.seasonNumber} E${nextEpisode.episodeNumber}`}
              </span>
            </button>
          )}
        </div>
      )}

      {/* ===================== TOP OSD BAR ===================== */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`relative z-20 flex items-start justify-between gap-4 px-6 py-5 bg-gradient-to-b from-black/85 via-black/45 to-transparent transition-opacity duration-300 ${
          osdVisible || channelDrawerOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <button
            type="button"
            onClick={handleClose}
            aria-label="Salir del reproductor"
            className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/15 flex items-center justify-center text-white transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          {isLive && session.channel ? (
            <div className="flex items-center gap-3 min-w-0">
              <ChannelLogo
                name={session.channel.name}
                logo={session.channel.logo}
                color={session.channel.logoColor}
                size="md"
              />
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-300">
                  <span className="font-semibold text-rose-400">EN DIRECTO</span>
                  <span>·</span>
                  <span className="font-mono">Canal {session.channel.number}</span>
                  <span>·</span>
                  <span className="font-mono text-sky-300">{session.channel.quality}</span>
                </div>
                <h2 className="font-display text-lg font-bold text-white truncate">
                  {session.channel.name}
                  {currentEpg ? ` — ${currentEpg.title}` : ''}
                </h2>
              </div>
            </div>
          ) : (
            <div className="min-w-0">
              <div className="text-xs text-slate-300 flex items-center gap-2">
                <span>{activeSource?.serverName}</span>
                <span>·</span>
                <span className="font-mono text-sky-300">{activeSource?.quality}</span>
              </div>
              <h2 className="font-display text-lg sm:text-xl font-bold text-white truncate">
                {session.mediaItem?.title}
                {session.episode
                  ? ` · T${session.episode.seasonNumber} E${session.episode.episodeNumber} — ${session.episode.title}`
                  : ''}
              </h2>
            </div>
          )}
        </div>

        {/* Top-right Quick Actions */}
        <div className="flex items-center gap-2 shrink-0">
          {streamIsHttp && (
            <span
              title="Este stream de vídeo se transmite sobre HTTP sin cifrar"
              className="hidden md:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/20 border border-amber-400/40 text-[11px] font-semibold text-amber-200"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>HTTP sin cifrar</span>
            </span>
          )}

          <button
            type="button"
            data-focusable="true"
            data-testid="player-external-btn"
            onClick={handleOpenExternalPlayer}
            title="Abrir en reproductor externo (VLC / MX)"
            aria-label="Abrir en reproductor externo (VLC / MX)"
            className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-medium text-white cursor-pointer"
          >
            <ExternalLink className="w-4 h-4 shrink-0" />
            <span className="hidden xl:inline">Abrir en reproductor externo (VLC / MX)</span>
            <span className="xl:hidden">VLC / MX</span>
          </button>

          {isLive && session.channel && (
            <>
              <button
                type="button"
                onClick={() => toggleFavoriteChannel(session.channel!.id, primaryFavList?.id)}
                aria-label="Añadir o quitar canal de favoritos"
                className={`p-2.5 rounded-xl border transition-colors cursor-pointer ${
                  isFavChannel
                    ? 'bg-amber-500/25 border-amber-400/50 text-amber-300'
                    : 'bg-white/10 border-white/15 text-white hover:bg-white/20'
                }`}
              >
                <Star className={`w-4 h-4 ${isFavChannel ? 'fill-current' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenMultiview(session.channel!.id);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-medium text-white cursor-pointer"
              >
                <Grid2x2 className="w-4 h-4" />
                <span className="hidden sm:inline">Multipantalla</span>
              </button>
              <button
                type="button"
                onClick={() => setChannelDrawerOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-medium text-white cursor-pointer"
              >
                <ListVideo className="w-4 h-4" />
                <span className="hidden sm:inline">Canales y EPG</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setShowTechInfo((v) => !v)}
            aria-label="Información técnica del stream"
            className={`p-2.5 rounded-xl border transition-colors cursor-pointer ${
              showTechInfo
                ? 'bg-sky-500/25 border-sky-400/50 text-sky-200'
                : 'bg-white/10 border-white/15 text-white hover:bg-white/20'
            }`}
          >
            <Activity className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Spacer */}
      <div className="flex-1" />

      {/* ===================== BOTTOM OSD CONTROLS ===================== */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`relative z-20 px-6 pb-6 pt-12 bg-gradient-to-t from-black/90 via-black/55 to-transparent transition-opacity duration-300 ${
          osdVisible || channelDrawerOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Scrub Bar (VOD) or EPG Progress (Live) */}
        {!isLive ? (
          <div className="mb-3.5">
            <input
              type="range"
              aria-label="Barra de progreso del vídeo"
              min={0}
              max={duration || 100}
              value={currentTime}
              onChange={(e) => {
                const val = Number(e.target.value);
                if (videoRef.current) videoRef.current.currentTime = val;
                setCurrentTime(val);
              }}
              className="w-full h-1.5 accent-sky-400 cursor-pointer"
            />
            <div className="flex items-center justify-between text-xs font-mono text-slate-300 mt-1 tabular-nums">
              <span>{formatVideoSeconds(currentTime)}</span>
              <span>-{formatVideoSeconds(remainingSec)}</span>
            </div>
          </div>
        ) : (
          currentEpg && (
            <div className="mb-3.5 flex items-center justify-between text-xs text-slate-300">
              <span>
                {currentEpg.title} · <span className="text-slate-400">{currentEpg.category}</span>
              </span>
              <span className="font-mono tabular-nums">
                {formatClockTime(currentEpg.startTime)} – {formatClockTime(currentEpg.endTime)}
              </span>
            </div>
          )
        )}

        {/* Controls Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Left: Play/Pause, Seek or Channel Zap, Volume */}
          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
              className="w-11 h-11 rounded-full bg-white text-[#090B10] hover:bg-slate-200 flex items-center justify-center transition-colors cursor-pointer"
            >
              {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
            </button>

            {isLive ? (
              <div className="flex items-center gap-1 bg-white/10 rounded-xl p-1 border border-white/10">
                <button
                  type="button"
                  onClick={() => zapChannel(-1)}
                  aria-label="Canal anterior"
                  className="px-2.5 py-1.5 rounded-lg hover:bg-white/15 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <ChevronDown className="w-4 h-4" />
                  <span>CH-</span>
                </button>
                <button
                  type="button"
                  onClick={() => zapChannel(1)}
                  aria-label="Canal siguiente"
                  className="px-2.5 py-1.5 rounded-lg hover:bg-white/15 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <ChevronUp className="w-4 h-4" />
                  <span>CH+</span>
                </button>
                <button
                  type="button"
                  onClick={switchToLastChannel}
                  disabled={!previousChannel}
                  title={
                    previousChannel
                      ? `Último canal: ${previousChannel.effectiveName} (L)`
                      : 'Último canal'
                  }
                  aria-label="Cambiar al último canal visto"
                  className="px-2.5 py-1.5 rounded-lg hover:bg-white/15 text-sky-200 text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Último</span>
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => seekBy(-10)}
                  aria-label="Retroceder 10 segundos"
                  className="p-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => seekBy(10)}
                  aria-label="Avanzar 10 segundos"
                  className="p-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
              </>
            )}

            <div className="flex items-center gap-2 ml-1">
              <button
                type="button"
                onClick={() => setIsMuted((m) => !m)}
                aria-label={isMuted ? 'Activar sonido' : 'Silenciar'}
                className="p-2 rounded-lg text-white hover:bg-white/15 cursor-pointer"
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                aria-label="Volumen"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setVolume(val);
                  setIsMuted(val === 0);
                  if (videoRef.current) videoRef.current.volume = val;
                }}
                className="w-20 accent-white cursor-pointer hidden sm:block"
              />
            </div>
          </div>

          {/* Right: Source Switcher, Audio, Subtitles, Speed, Aspect Ratio, Fullscreen */}
          <div className="flex items-center gap-2 flex-wrap relative">
            {/* On-the-fly Source Switcher (VOD) */}
            {!isLive && availableSources.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'source' ? 'none' : 'source'))}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-medium text-white cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>{activeSource?.quality || 'Fuente'}</span>
                </button>
                {activePopover === 'source' && (
                  <div className="absolute bottom-12 right-0 w-72 rounded-xl bg-[#121620]/95 backdrop-blur-xl border border-white/15 p-2 shadow-2xl">
                    <div className="px-2 py-1 text-[11px] font-semibold text-slate-400">
                      Cambiar fuente al vuelo
                    </div>
                    {availableSources.map((src) => (
                      <button
                        key={src.id}
                        type="button"
                        onClick={() => {
                          onUpdateSession({ ...session, streamSource: src });
                          setActivePopover('none');
                        }}
                        className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs text-left cursor-pointer ${
                          src.id === activeSource?.id
                            ? 'bg-sky-500/20 text-white'
                            : 'text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate">{src.serverName}</div>
                          <div className="text-[10px] text-slate-400">
                            {SOURCE_TYPE_META[src.sourceType].label} · {src.format.toUpperCase()}
                          </div>
                        </div>
                        <span className="font-mono text-sky-300 shrink-0">{src.quality}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Audio Track Selector (Live & VOD) */}
            {audioTracks.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'audio' ? 'none' : 'audio'))}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-medium text-white cursor-pointer"
                >
                  <Languages className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Audio</span>
                </button>
                {activePopover === 'audio' && (
                  <div className="absolute bottom-12 right-0 w-52 rounded-xl bg-[#121620]/95 backdrop-blur-xl border border-white/15 p-1.5 shadow-2xl">
                    <div className="px-2 py-1 text-[11px] font-semibold text-slate-400">Pista de audio</div>
                    {audioTracks.map((tr) => (
                      <button
                        key={tr.id}
                        type="button"
                        onClick={() => {
                          setSelectedAudioTrackId(tr.id);
                          setActivePopover('none');
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-lg text-xs cursor-pointer ${
                          selectedAudioTrackId === tr.id ? 'bg-white text-[#090B10] font-semibold' : 'text-slate-200 hover:bg-white/10'
                        }`}
                      >
                        {tr.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Subtitle Track Selector (Live & VOD) */}
            {subtitleTracks.length > 1 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'subs' ? 'none' : 'subs'))}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-medium text-white cursor-pointer"
                >
                  <Subtitles className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Subtítulos</span>
                </button>
                {activePopover === 'subs' && (
                  <div className="absolute bottom-12 right-0 w-48 rounded-xl bg-[#121620]/95 backdrop-blur-xl border border-white/15 p-1.5 shadow-2xl">
                    <div className="px-2 py-1 text-[11px] font-semibold text-slate-400">Subtítulos</div>
                    {subtitleTracks.map((sub) => (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => {
                          setSelectedSubtitleTrackId(sub.id);
                          setActivePopover('none');
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-lg text-xs cursor-pointer ${
                          selectedSubtitleTrackId === sub.id ? 'bg-white text-[#090B10] font-semibold' : 'text-slate-200 hover:bg-white/10'
                        }`}
                      >
                        {sub.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Playback Speed */}
            {!isLive && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'speed' ? 'none' : 'speed'))}
                  className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-mono text-white cursor-pointer"
                >
                  {playbackRate}x
                </button>
                {activePopover === 'speed' && (
                  <div className="absolute bottom-12 right-0 w-32 rounded-xl bg-[#121620]/95 backdrop-blur-xl border border-white/15 p-1.5 shadow-2xl">
                    {SPEED_OPTIONS.map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => {
                          setPlaybackRate(sp);
                          setActivePopover('none');
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-mono cursor-pointer ${
                          playbackRate === sp ? 'bg-white text-[#090B10] font-semibold' : 'text-slate-200 hover:bg-white/10'
                        }`}
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Aspect Ratio Toggle */}
            <button
              type="button"
              onClick={cycleAspectRatio}
              className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-medium text-white cursor-pointer"
              title="Cambiar relación de aspecto"
            >
              {aspectLabel}
            </button>

            {/* Fullscreen Toggle */}
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              className="p-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer"
            >
              {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>

      {/* ===================== LIVE TV SLIDE-OUT CHANNEL DRAWER ===================== */}
      {isLive && channelDrawerOpen && (
        <aside
          onClick={(e) => e.stopPropagation()}
          aria-label="Lista rápida de canales"
          className="absolute top-0 right-0 bottom-0 z-30 w-80 sm:w-96 bg-[#0E121B]/95 backdrop-blur-xl border-l border-white/15 flex flex-col shadow-2xl"
        >
          <div className="px-4 py-4 border-b border-white/10 flex items-center justify-between">
            <div>
              <h3 className="font-display text-base font-bold text-white">Canales en Directo</h3>
              <p className="text-[11px] text-slate-400">Cambia de canal sin salir del vídeo</p>
            </div>
            <button
              type="button"
              onClick={() => setChannelDrawerOpen(false)}
              aria-label="Cerrar panel de canales"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div ref={drawerScrollRef} className="flex-1 overflow-y-auto p-2.5">
            {drawerPadTop > 0 && <div style={{ height: `${drawerPadTop}px` }} aria-hidden="true" />}
            <div className="space-y-1.5">
              {windowedDrawerChannels.map((ch) => {
                const active = ch.id === session.channel?.id;
                const now = Date.now();
                const chProgs =
                  epgByChannel.get(ch.id) || (ch.epgId ? epgByChannel.get(ch.epgId) : undefined) || [];
                const prog = chProgs.find((p) => p.startTime <= now && p.endTime > now);
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      recordChannelWatch(ch.id);
                      onUpdateSession({ mode: 'live', channel: ch });
                    }}
                    className={`w-full flex items-center gap-3 p-2.5 rounded-xl text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-sky-500/20 border border-sky-400/40'
                        : 'hover:bg-white/[0.06] border border-transparent'
                    }`}
                  >
                    <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-white truncate">
                        <span className="font-mono text-slate-400 mr-1.5">{ch.effectiveNumber}</span>
                        {ch.effectiveName}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">
                        {prog ? prog.title : ch.effectiveGroup}
                      </div>
                    </div>
                    <span className="font-mono text-[10px] text-sky-300 shrink-0">{ch.quality}</span>
                  </button>
                );
              })}
            </div>
            {drawerPadBottom > 0 && <div style={{ height: `${drawerPadBottom}px` }} aria-hidden="true" />}
          </div>
        </aside>
      )}
    </div>
  );
};
