import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { AndroidApkModal } from './components/AndroidApkModal';
import { DetailModal } from './components/DetailModal';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { HomeView } from './components/HomeView';
import { LandingPage } from './components/LandingPage';
import { LibraryView } from './components/LibraryView';
import { LiveTvView } from './components/LiveTvView';
import { MobileBottomNav } from './components/MobileBottomNav';
import { MyListView } from './components/MyListView';
import { OfflineIndicator } from './components/PWAInstallPrompt';
import { PinLockModal } from './components/PinLockModal';
import type { FilterScope } from './components/ContentGroupFilterPanel';
import { SourcesSettingsModal, type ModalTab } from './components/SourcesSettingsModal';
import { TopNav } from './components/TopNav';
import { TvLinkModal } from './components/TvLinkModal';
import { VideoPlayerModal } from './components/VideoPlayerModal';
import { AuthProvider, useAuth } from './context/AuthContext';
import { MediaStoreProvider, useMediaStore } from './context/MediaStore';
import { PlatformProvider, usePlatform } from './context/PlatformContext';
import { Bell, Play, Tv, X } from 'lucide-react';
import {
  isNativeUniversalPlayerAvailable,
  launchNativeUniversalPlayer,
  subscribeNativePlayerEvents,
} from './services/nativePlayerBridge';
import { getNextEpisodeAcrossSeasons } from './services/availabilityMatcher';
import { isPinEnabled } from './services/pinLockService';
import type { Episode, LiveChannel, MediaItem, NavTab, PlaybackSession, StreamSource, TvReminder } from './types/media';

function readInitialLinkCode(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('code');
    if (url.pathname.includes('/link') && code && code.trim().length >= 4) {
      return code.trim().toUpperCase();
    }
    return null;
  } catch {
    return null;
  }
}

function shouldOpenWebAppDirectly(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  if (typeof window === 'undefined') return true;
  try {
    const url = new URL(window.location.href);
    if (url.pathname.includes('/link') && url.searchParams.get('code')) return true;
    const appParam = url.searchParams.get('app');
    if (appParam === '1' || appParam === 'true') return true;
    return false;
  } catch {
    return false;
  }
}

const OmniStreamShell: React.FC = () => {
  const {
    loading: authLoading,
    user,
    localPreviewActive,
    e2eeStatus,
    pullCloudVault,
  } = useAuth();
  const { isTv, isMobile, registerBackHandler } = usePlatform();
  const {
    state,
    liveChannels,
    epgByChannel,
    recordChannelWatch,
    toggleFavoriteChannel,
    saveProgress,
    markItemWatched,
    decidePlaybackForMedia,
    getUnifiedProgress,
    applyRemoteVault,
    updateSettings,
    removeTvReminder,
  } = useMediaStore();
  const activeNativeVodRef = useRef<{
    mediaId: string;
    episodeId?: string;
    sourceId: string;
    item?: MediaItem;
    episode?: Episode;
  } | null>(null);
  const [nativeUpNext, setNativeUpNext] = useState<{
    item: MediaItem;
    nextEpisode: Episode;
    isNewSeason: boolean;
    secondsLeft: number;
  } | null>(null);

  const [showAppShell, setShowAppShell] = useState<boolean>(() => shouldOpenWebAppDirectly());
  const [apkDownloadModalOpen, setApkDownloadModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    const start = state.settings.startScreen || 'home';
    if (start === 'movies' || start === 'series' || start === 'live') return start;
    if (start === 'last_channel') return 'live';
    if (start === 'last_tab' && state.settings.lastActiveTab && state.settings.lastActiveTab !== 'upcoming') {
      return state.settings.lastActiveTab;
    }
    return 'home';
  });
  const [ambientColor, setAmbientColor] = useState<string>('#f59e0b');
  const [scrolled, setScrolled] = useState(false);
  const [triggeredReminder, setTriggeredReminder] = useState<TvReminder | null>(null);
  const notifiedReminderIdsRef = useRef<Set<string>>(new Set());

  const [detailItem, setDetailItem] = useState<MediaItem | null>(null);
  const [playbackSession, setPlaybackSession] = useState<PlaybackSession | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [sourcesInitialTab, setSourcesInitialTab] = useState<ModalTab>('plex');
  const [sourcesFilterScope, setSourcesFilterScope] = useState<FilterScope>('tv');
  const [sourcesFocusTmdb, setSourcesFocusTmdb] = useState(false);
  const [liveInitialMode, setLiveInitialMode] = useState<'epg' | 'now'>('epg');
  const [liveInitialChannelId, setLiveInitialChannelId] = useState<string | undefined>(undefined);
  const [liveInitialSourceId, setLiveInitialSourceId] = useState<string | undefined>(undefined);
  const [libraryPlexShortcut, setLibraryPlexShortcut] = useState<{
    enabled: boolean;
    sectionKey?: string;
  } | null>(null);

  // TV Pairing (/link?code=XXXXXX) & PIN gate
  const [pendingLinkCode, setPendingLinkCode] = useState<string | null>(() => readInitialLinkCode());
  const [tvLinkOpen, setTvLinkOpen] = useState(false);
  const [pinGate, setPinGate] = useState<{ reason: string; action: () => void } | null>(null);

  const cloudPulledForUserRef = useRef<string | null>(null);

  // Open TvLinkModal automatically when arriving via QR /link?code=XXXXXX after login
  useEffect(() => {
    if (user && pendingLinkCode) {
      setTvLinkOpen(true);
    }
  }, [user, pendingLinkCode]);

  // Auto-pull & merge E2EE cloud vault once authenticated with unlocked non-extractable key
  useEffect(() => {
    if (!user?.id || e2eeStatus !== 'unlocked') return;
    if (cloudPulledForUserRef.current === user.id) return;
    cloudPulledForUserRef.current = user.id;

    void pullCloudVault().then((res) => {
      if (res.ok && res.payload) {
        applyRemoteVault(res.payload);
      }
    });
  }, [user?.id, e2eeStatus, pullCloudVault, applyRemoteVault]);

  // Reset cloud pull guard when user signs out
  useEffect(() => {
    if (!user) {
      cloudPulledForUserRef.current = null;
    }
  }, [user]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Global keyboard shortcuts (Ctrl+K / Cmd+K search)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Sync events fired from Android Native Universal Codec Player (LibVLC) back to React state
  useEffect(() => {
    return subscribeNativePlayerEvents({
      onChannelChange: ({ channelId }) => {
        recordChannelWatch(channelId);
        setLiveInitialChannelId(channelId);
      },
      onFavoriteToggle: ({ channelId }) => {
        const primaryFavId = state.favoriteChannelLists[0]?.id;
        toggleFavoriteChannel(channelId, primaryFavId);
      },
      onProgress: ({ currentTimeSec, durationSec }) => {
        const vod = activeNativeVodRef.current;
        if (vod && durationSec > 0 && currentTimeSec > 0) {
          const allEpIds = vod.item?.episodes?.map((e) => e.id);
          saveProgress(
            {
              mediaId: vod.mediaId,
              episodeId: vod.episodeId,
              sourceId: vod.sourceId,
              currentTimeSec,
              durationSec,
              updatedAt: Date.now(),
            },
            allEpIds
          );
        }
      },
      onClosed: ({ currentTimeSec, durationSec }) => {
        const vod = activeNativeVodRef.current;
        if (vod) {
          const allEpIds = vod.item?.episodes?.map((e) => e.id);
          const finished =
            Boolean(durationSec && durationSec > 0 && currentTimeSec && currentTimeSec / durationSec >= 0.9);
          if (durationSec && durationSec > 0 && currentTimeSec && currentTimeSec > 0) {
            saveProgress(
              {
                mediaId: vod.mediaId,
                episodeId: vod.episodeId,
                sourceId: vod.sourceId,
                currentTimeSec,
                durationSec,
                updatedAt: Date.now(),
                completed: finished || undefined,
              },
              allEpIds
            );
          }
          if (finished) {
            markItemWatched(vod.mediaId, vod.episodeId, allEpIds);
            if (
              vod.item &&
              vod.episode &&
              state.settings.autoPlayNextEpisode !== false
            ) {
              const nextEp = getNextEpisodeAcrossSeasons(vod.item.episodes, vod.episode);
              if (nextEp) {
                setNativeUpNext({
                  item: vod.item,
                  nextEpisode: nextEp,
                  isNewSeason: nextEp.seasonNumber > vod.episode.seasonNumber,
                  secondsLeft: state.settings.upNextCountdownSeconds || 10,
                });
              }
            }
          }
        }
        activeNativeVodRef.current = null;
      },
    });
  }, [
    recordChannelWatch,
    toggleFavoriteChannel,
    saveProgress,
    markItemWatched,
    state.favoriteChannelLists,
    state.settings.autoPlayNextEpisode,
  ]);

  // Tiered Android hardware Back button handler (Player > Modals > Non-home tab > Double-press Exit)
  useEffect(() => {
    return registerBackHandler(() => {
      if (playbackSession) {
        setPlaybackSession(null);
        return true;
      }
      if (pinGate) {
        setPinGate(null);
        return true;
      }
      if (tvLinkOpen) {
        setTvLinkOpen(false);
        return true;
      }
      if (sourcesOpen) {
        setSourcesOpen(false);
        return true;
      }
      if (searchOpen) {
        setSearchOpen(false);
        return true;
      }
      if (detailItem) {
        setDetailItem(null);
        return true;
      }
      if (activeTab !== 'home') {
        setActiveTab('home');
        return true;
      }
      return false;
    });
  }, [registerBackHandler, playbackSession, pinGate, tvLinkOpen, sourcesOpen, searchOpen, detailItem, activeTab]);

  const requestPinProtectedAction = useCallback((action: () => void, reason = 'Acceso protegido por PIN') => {
    if (isPinEnabled()) {
      setPinGate({ reason, action });
    } else {
      action();
    }
  }, []);

  const openSourcesModal = useCallback(
    (tab: ModalTab = 'plex', focusTmdb = false, filterScope: FilterScope = 'tv') => {
      requestPinProtectedAction(() => {
        setSourcesInitialTab(tab);
        setSourcesFilterScope(filterScope);
        setSourcesFocusTmdb(focusTmdb);
        setSourcesOpen(true);
      }, 'Abrir Fuentes y Ajustes');
    },
    [requestPinProtectedAction]
  );

  const handlePlayMedia = useCallback(
    (item: MediaItem, source?: StreamSource, episode?: Episode) => {
      const targetEpisode = episode || (item.kind === 'series' ? item.episodes?.[0] : undefined);
      const pool = targetEpisode?.sources?.length ? targetEpisode.sources : item.sources;
      const decision = decidePlaybackForMedia(item, pool);
      const candidateSource = source || decision.recommended?.source;
      if (!candidateSource || candidateSource.url.startsWith('xtream-series://')) {
        setDetailItem(item);
        return;
      }
      setDetailItem(null);

      const existingProg = getUnifiedProgress(item);
      const resumeSec =
        existingProg &&
        !existingProg.completed &&
        (!targetEpisode || !existingProg.episodeId || existingProg.episodeId === targetEpisode.id) &&
        existingProg.currentTimeSec > 10
          ? Math.floor(existingProg.currentTimeSec)
          : 0;

      if (isNativeUniversalPlayerAvailable()) {
        activeNativeVodRef.current = {
          mediaId: item.id,
          episodeId: targetEpisode?.id,
          sourceId: candidateSource.sourceId,
          item,
          episode: targetEpisode,
        };
        const launched = launchNativeUniversalPlayer({
          url: candidateSource.url,
          title: item.title,
          subtitle: targetEpisode
            ? `T${targetEpisode.seasonNumber} E${targetEpisode.episodeNumber} · ${targetEpisode.title}`
            : `${candidateSource.serverName} · ${candidateSource.quality}`,
          isLive: false,
          startTimeSec: resumeSec,
        });
        if (launched) return;
      }

      setPlaybackSession({
        mode: 'vod',
        mediaItem: item,
        episode: targetEpisode,
        streamSource: candidateSource,
        startTimeSec: resumeSec,
        failoverCandidates: decision.failoverCandidates.map((c) => c.source),
      });
    },
    [decidePlaybackForMedia, getUnifiedProgress]
  );

  // 5-second automatic countdown after Native LibVLC finishes an episode (including across seasons)
  useEffect(() => {
    if (!nativeUpNext) return;
    if (nativeUpNext.secondsLeft <= 0) {
      const { item, nextEpisode } = nativeUpNext;
      setNativeUpNext(null);
      handlePlayMedia(item, nextEpisode.sources?.[0], nextEpisode);
      return;
    }
    const timer = window.setTimeout(() => {
      setNativeUpNext((prev) => (prev ? { ...prev, secondsLeft: prev.secondsLeft - 1 } : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [nativeUpNext, handlePlayMedia]);

  // Discreet non-intrusive TV reminder checker (never interrupts active movie/series playback)
  useEffect(() => {
    const checkReminders = () => {
      const reminders = state.tvReminders || [];
      if (reminders.length === 0) return;
      const now = Date.now();
      for (const rem of reminders) {
        if (rem.endTime < now - 60_000) {
          removeTvReminder(rem.id);
          continue;
        }
        const fireAt = rem.startTime - rem.leadMinutes * 60_000;
        if (now >= fireAt && now <= rem.endTime && !notifiedReminderIdsRef.current.has(rem.id)) {
          notifiedReminderIdsRef.current.add(rem.id);
          setTriggeredReminder(rem);
          break;
        }
      }
    };
    checkReminders();
    const timer = window.setInterval(checkReminders, 30_000);
    return () => window.clearInterval(timer);
  }, [state.tvReminders, removeTvReminder]);

  const enterWebApp = () => {
    setShowAppShell(true);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('app', '1');
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore history errors
    }
  };

  const openWebPortal = () => {
    setShowAppShell(false);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('app');
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore history errors
    }
  };

  if (!showAppShell && !Capacitor.isNativePlatform()) {
    return <LandingPage onEnterWebPreview={enterWebApp} />;
  }

  // Offline-first: never block normal app usage behind a cloud AuthGateScreen
  void authLoading;
  void localPreviewActive;

  const handlePlayChannel = (channel: LiveChannel) => {
    recordChannelWatch(channel.id);

    if (isNativeUniversalPlayerAvailable()) {
      const primaryFavIds = new Set(state.favoriteChannelLists[0]?.channelIds || []);
      const now = Date.now();
      const idx = liveChannels.findIndex((c) => c.id === channel.id);
      const windowStart = Math.max(0, idx - 250);
      const windowChannels = liveChannels.slice(windowStart, windowStart + 500);
      const localIdx = windowChannels.findIndex((c) => c.id === channel.id);

      const getNowTitle = (ch: LiveChannel): string => {
        const list = epgByChannel.get(ch.epgId || '') || epgByChannel.get(ch.id) || [];
        const current = list.find((p) => p.startTime <= now && p.endTime > now);
        return current ? current.title : ch.group;
      };

      const launched = launchNativeUniversalPlayer({
        url: channel.streamUrl,
        title: channel.name,
        subtitle: getNowTitle(channel),
        channelId: channel.id,
        channelNumber: channel.number,
        isLive: true,
        isFavorite: primaryFavIds.has(channel.id),
        currentIndex: localIdx >= 0 ? localIdx : 0,
        channels: windowChannels.map((ch) => ({
          id: ch.id,
          number: ch.effectiveNumber,
          name: ch.effectiveName,
          group: ch.effectiveGroup,
          url: ch.streamUrl,
          subtitle: getNowTitle(ch),
          isFavorite: primaryFavIds.has(ch.id),
        })),
      });
      if (launched) return;
    }

    setPlaybackSession({
      mode: 'live',
      channel,
    });
  };

  const handleSelectTab = (tab: NavTab) => {
    const normalized: NavTab = tab === 'upcoming' ? 'home' : tab;
    setActiveTab(normalized);
    if (normalized === 'live') setLiveInitialMode('epg');
    updateSettings({ lastActiveTab: normalized });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div
      className={`min-h-screen bg-[#090B10] md:bg-[#0D0D0D] text-[#F7F9FC] md:text-white relative overflow-x-hidden ${
        isTv ? 'tv-overscan-root' : ''
      } ${isMobile ? 'mobile-safe-root' : ''}`}
    >
      {/* Nuvio Subtle Dynamic Artwork Atmospheric Wash */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-[480px] z-0 transition-all duration-700"
        style={{
          background: `radial-gradient(ellipse 65% 46% at 50% -14%, ${ambientColor}18 0%, ${ambientColor}05 42%, transparent 76%)`,
        }}
      />

      <OfflineIndicator />

      <TopNav
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenSources={() => openSourcesModal('settings')}
        onOpenTvLink={user ? () => setTvLinkOpen(true) : undefined}
        onOpenDownloadApp={!Capacitor.isNativePlatform() ? () => setApkDownloadModalOpen(true) : undefined}
        onOpenWebPortal={!Capacitor.isNativePlatform() ? openWebPortal : undefined}
        onRequestPinUnlock={requestPinProtectedAction}
        scrolled={scrolled}
      />

      <main className="relative z-10">
        {activeTab === 'home' && (
          <HomeView
            onSelectMedia={(item) => setDetailItem(item)}
            onPlayMedia={handlePlayMedia}
            onPlayChannel={handlePlayChannel}
            onOpenLiveTv={() => {
              setLiveInitialMode('epg');
              setActiveTab('live');
            }}
            onSelectTab={handleSelectTab}
            onOpenPlexFullLibrary={(kind, sectionKey) => {
              setLibraryPlexShortcut({ enabled: true, sectionKey });
              handleSelectTab(kind === 'series' ? 'series' : 'movies');
            }}
            onOpenTmdbSettings={() => openSourcesModal('settings', true)}
            onAmbientChange={setAmbientColor}
          />
        )}

        {activeTab === 'movies' && (
          <LibraryView
            kind="movie"
            initialPlexFullLibrary={libraryPlexShortcut}
            onConsumeInitialPlexShortcut={() => setLibraryPlexShortcut(null)}
            onSelectMedia={(item) => setDetailItem(item)}
            onPlayMedia={handlePlayMedia}
            onOpenUpcoming={() => setActiveTab('home')}
            onOpenTmdbSettings={() => openSourcesModal('settings', true)}
            onOpenGroupFilters={() => openSourcesModal('groups', false, 'movies')}
            onAmbientChange={setAmbientColor}
          />
        )}

        {activeTab === 'series' && (
          <LibraryView
            kind="series"
            initialPlexFullLibrary={libraryPlexShortcut}
            onConsumeInitialPlexShortcut={() => setLibraryPlexShortcut(null)}
            onSelectMedia={(item) => setDetailItem(item)}
            onPlayMedia={handlePlayMedia}
            onOpenUpcoming={() => setActiveTab('home')}
            onOpenTmdbSettings={() => openSourcesModal('settings', true)}
            onOpenGroupFilters={() => openSourcesModal('groups', false, 'series')}
            onAmbientChange={setAmbientColor}
          />
        )}

        {activeTab === 'live' && (
          <LiveTvView
            onOpenFullscreen={handlePlayChannel}
            onSelectMedia={(item) => setDetailItem(item)}
            onPlayMedia={handlePlayMedia}
            initialMode={liveInitialMode}
            initialChannelId={liveInitialChannelId}
            initialSourceId={liveInitialSourceId}
            onOpenAddPlaylist={() => openSourcesModal('iptv')}
            onOpenGroupFilters={() => openSourcesModal('groups', false, 'tv')}
            onRequestPinUnlock={requestPinProtectedAction}
          />
        )}

        {activeTab === 'mylist' && (
          <MyListView
            onSelectMedia={(item) => setDetailItem(item)}
            onPlayMedia={handlePlayMedia}
          />
        )}
      </main>

      {/* Tactile fixed bottom navigation strictly in Mobile mode: Inicio · Buscar · TV · Mi lista · Ajustes */}
      {isMobile && (
        <MobileBottomNav
          activeTab={activeTab}
          onSelectTab={handleSelectTab}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenSettings={() => openSourcesModal('settings')}
        />
      )}

      {detailItem && (
        <DetailModal
          item={detailItem}
          onClose={() => setDetailItem(null)}
          onPlay={handlePlayMedia}
          onOpenSettings={() => openSourcesModal('settings', true)}
        />
      )}

      {playbackSession && (
        <VideoPlayerModal
          session={playbackSession}
          onClose={() => setPlaybackSession(null)}
          onUpdateSession={(next) => setPlaybackSession(next)}
        />
      )}

      {searchOpen && (
        <GlobalSearchModal
          onClose={() => setSearchOpen(false)}
          onSelectMedia={(item) => setDetailItem(item)}
          onSelectChannel={handlePlayChannel}
        />
      )}

      {sourcesOpen && (
        <SourcesSettingsModal
          initialTab={sourcesInitialTab}
          initialFilterScope={sourcesFilterScope}
          focusTmdbInput={sourcesFocusTmdb}
          onClose={() => {
            setSourcesOpen(false);
            setSourcesFocusTmdb(false);
          }}
          onOpenLivePlaylist={(sourceId, firstChannelId) => {
            setSourcesOpen(false);
            setSourcesFocusTmdb(false);
            setLiveInitialSourceId(sourceId);
            setLiveInitialChannelId(firstChannelId);
            setLiveInitialMode('epg');
            setActiveTab('live');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          onOpenTvLink={
            user
              ? () => {
                  setSourcesOpen(false);
                  setSourcesFocusTmdb(false);
                  setTvLinkOpen(true);
                }
              : undefined
          }
        />
      )}

      {tvLinkOpen && (
        <TvLinkModal
          initialCode={pendingLinkCode || ''}
          onClose={() => {
            setTvLinkOpen(false);
            if (pendingLinkCode) {
              setPendingLinkCode(null);
              try {
                window.history.replaceState({}, '', '/');
              } catch {
                // ignore
              }
            }
          }}
        />
      )}

      {nativeUpNext && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Siguiente episodio"
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-[20px] bg-[#161616] border border-white/[0.12] shadow-2xl overflow-hidden">
            <div className="p-6 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="px-2.5 py-0.5 rounded-full bg-white text-[#0D0D0D] text-[11px] font-bold uppercase tracking-wide">
                  {nativeUpNext.isNewSeason
                    ? `Nueva Temporada · T${nativeUpNext.nextEpisode.seasonNumber} E${nativeUpNext.nextEpisode.episodeNumber}`
                    : `Siguiente episodio · T${nativeUpNext.nextEpisode.seasonNumber} E${nativeUpNext.nextEpisode.episodeNumber}`}
                </span>
                <span className="font-mono text-xs text-white tabular-nums">
                  {nativeUpNext.secondsLeft} s
                </span>
              </div>
              <div>
                <h3 className="text-lg font-bold text-white tracking-tight">
                  {nativeUpNext.item.title}
                </h3>
                <p className="text-sm text-[#B3B3B3] mt-0.5">
                  {nativeUpNext.nextEpisode.title}
                </p>
              </div>
              <div className="h-1 rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full bg-white transition-all duration-1000 ease-linear"
                  style={{ width: `${Math.max(0, Math.min(100, ((5 - nativeUpNext.secondsLeft) / 5) * 100))}%` }}
                />
              </div>
              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    const { item, nextEpisode } = nativeUpNext;
                    setNativeUpNext(null);
                    handlePlayMedia(item, nextEpisode.sources?.[0], nextEpisode);
                  }}
                  className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-[12px] bg-white hover:bg-white/90 text-[#0D0D0D] text-sm font-semibold cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Reproducir ahora</span>
                </button>
                <button
                  type="button"
                  onClick={() => setNativeUpNext(null)}
                  className="min-h-[44px] px-4 py-2.5 rounded-[12px] bg-[#242424] hover:bg-[#303030] text-[#B3B3B3] hover:text-white text-sm font-medium cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {triggeredReminder && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 sm:bottom-6 right-4 sm:right-6 z-50 w-[min(92vw,360px)] rounded-[20px] bg-[#161616]/96 border border-[#E5A00D]/35 shadow-2xl backdrop-blur-xl p-4"
        >
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-full bg-[#E5A00D]/15 border border-[#E5A00D]/35 flex items-center justify-center text-[#F59E0B] shrink-0">
              <Bell className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#F59E0B]">
                Recordatorio TV · {triggeredReminder.channelName}
              </p>
              <p className="text-sm font-semibold text-white truncate mt-0.5">
                {triggeredReminder.programTitle}
              </p>
              <p className="text-[11px] text-[#B3B3B3] mt-0.5">
                {playbackSession?.mode === 'vod'
                  ? 'Aviso discreto — tu reproducción actual no se interrumpirá.'
                  : triggeredReminder.leadMinutes > 0
                    ? `Empieza en ${triggeredReminder.leadMinutes} min.`
                    : 'Comenzando ahora en directo.'}
              </p>
              <div className="flex items-center gap-2 mt-2.5">
                <button
                  type="button"
                  onClick={() => {
                    const ch = liveChannels.find((c) => c.id === triggeredReminder.channelId);
                    removeTvReminder(triggeredReminder.id);
                    setTriggeredReminder(null);
                    if (ch) handlePlayChannel(ch);
                    else handleSelectTab('live');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-white text-[#0D0D0D] hover:bg-white/90 text-xs font-semibold cursor-pointer"
                >
                  <Tv className="w-3.5 h-3.5" />
                  <span>Ir al canal</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    removeTvReminder(triggeredReminder.id);
                    setTriggeredReminder(null);
                  }}
                  className="px-2.5 py-1.5 rounded-[10px] bg-[#242424] hover:bg-[#303030] text-[#B3B3B3] hover:text-white text-xs font-medium cursor-pointer"
                >
                  Descartar
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setTriggeredReminder(null)}
              aria-label="Cerrar recordatorio"
              className="text-[#808080] hover:text-white p-1 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {apkDownloadModalOpen && (
        <AndroidApkModal onClose={() => setApkDownloadModalOpen(false)} />
      )}

      {pinGate && (
        <PinLockModal
          title={pinGate.reason}
          onClose={() => setPinGate(null)}
          onUnlocked={() => {
            const fn = pinGate.action;
            setPinGate(null);
            fn();
          }}
        />
      )}
    </div>
  );
};

export default function App() {
  return (
    <PlatformProvider>
      <AuthProvider>
        <MediaStoreProvider>
          <OmniStreamShell />
        </MediaStoreProvider>
      </AuthProvider>
    </PlatformProvider>
  );
}
