import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { AuthGateScreen } from './components/AuthGateScreen';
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
import { UpcomingView } from './components/UpcomingView';
import { VideoPlayerModal } from './components/VideoPlayerModal';
import { AuthProvider, useAuth } from './context/AuthContext';
import { MediaStoreProvider, useMediaStore } from './context/MediaStore';
import { PlatformProvider, usePlatform } from './context/PlatformContext';
import {
  isNativeUniversalPlayerAvailable,
  launchNativeUniversalPlayer,
  subscribeNativePlayerEvents,
} from './services/nativePlayerBridge';
import { isPinEnabled } from './services/pinLockService';
import type { Episode, LiveChannel, MediaItem, NavTab, PlaybackSession, StreamSource } from './types/media';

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
    activeProfile,
    liveChannels,
    epgByChannel,
    recordChannelWatch,
    toggleFavoriteChannel,
    saveProgress,
    getSmartOrderedSources,
    applyRemoteVault,
  } = useMediaStore();
  const activeNativeVodRef = useRef<{ mediaId: string; episodeId?: string; sourceId: string } | null>(null);

  const [showAppShell, setShowAppShell] = useState<boolean>(() => shouldOpenWebAppDirectly());
  const [activeTab, setActiveTab] = useState<NavTab>(() => (Capacitor.isNativePlatform() ? 'live' : 'home'));
  const [ambientColor, setAmbientColor] = useState<string>('#38bdf8');
  const [scrolled, setScrolled] = useState(false);

  const [detailItem, setDetailItem] = useState<MediaItem | null>(null);
  const [playbackSession, setPlaybackSession] = useState<PlaybackSession | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [sourcesInitialTab, setSourcesInitialTab] = useState<ModalTab>('plex');
  const [sourcesFilterScope, setSourcesFilterScope] = useState<FilterScope>('tv');
  const [sourcesFocusTmdb, setSourcesFocusTmdb] = useState(false);
  const [liveInitialMode, setLiveInitialMode] = useState<'epg' | 'multi2' | 'multi4'>('epg');
  const [liveInitialChannelId, setLiveInitialChannelId] = useState<string | undefined>(undefined);
  const [liveInitialSourceId, setLiveInitialSourceId] = useState<string | undefined>(undefined);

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
          saveProgress({
            mediaId: vod.mediaId,
            episodeId: vod.episodeId,
            sourceId: vod.sourceId,
            currentTimeSec,
            durationSec,
            updatedAt: Date.now(),
          });
        }
      },
      onClosed: ({ currentTimeSec, durationSec }) => {
        const vod = activeNativeVodRef.current;
        if (vod && durationSec && durationSec > 0 && currentTimeSec && currentTimeSec > 0) {
          saveProgress({
            mediaId: vod.mediaId,
            episodeId: vod.episodeId,
            sourceId: vod.sourceId,
            currentTimeSec,
            durationSec,
            updatedAt: Date.now(),
          });
        }
        activeNativeVodRef.current = null;
      },
    });
  }, [recordChannelWatch, toggleFavoriteChannel, saveProgress, state.favoriteChannelLists]);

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

  // On web browsers, present the clean explanatory landing page + Android APK download first.
  // Inside the native Android APK (Capacitor.isNativePlatform() === true), launch straight into the app!
  if (!showAppShell && !Capacitor.isNativePlatform()) {
    return <LandingPage onEnterWebPreview={() => setShowAppShell(true)} />;
  }

  // Loading splash while Supabase checks persisted session
  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#090B10] flex flex-col items-center justify-center gap-4 text-slate-300">
        <div className="w-12 h-12 rounded-2xl bg-white text-[#090B10] flex items-center justify-center font-display font-extrabold text-xl">
          O
        </div>
        <div className="text-sm font-medium text-slate-400">Verificando sesión segura...</div>
      </div>
    );
  }

  // Mandatory Auth Gate before loading content (except explicit local preview when Supabase env vars aren't configured yet)
  if (!user && !localPreviewActive) {
    return <AuthGateScreen />;
  }

  const handlePlayMedia = (item: MediaItem, source?: StreamSource, episode?: Episode) => {
    const targetEpisode = episode || (item.kind === 'series' ? item.episodes?.[0] : undefined);
    const ranked = getSmartOrderedSources(targetEpisode?.sources?.length ? targetEpisode.sources : item.sources);
    const candidateSource = source || ranked[0];
    if (!candidateSource || candidateSource.url.startsWith('xtream-series://')) {
      setDetailItem(item);
      return;
    }
    setDetailItem(null);

    if (isNativeUniversalPlayerAvailable()) {
      const existingProg = activeProfile.progress[item.id];
      const resumeSec =
        existingProg &&
        !existingProg.completed &&
        (!targetEpisode || !existingProg.episodeId || existingProg.episodeId === targetEpisode.id) &&
        existingProg.currentTimeSec > 10
          ? Math.floor(existingProg.currentTimeSec)
          : 0;
      activeNativeVodRef.current = {
        mediaId: item.id,
        episodeId: targetEpisode?.id,
        sourceId: candidateSource.sourceId,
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
    });
  };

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

  const handleOpenMultiviewFromPlayer = (channelId: string) => {
    setLiveInitialChannelId(channelId);
    setLiveInitialMode('multi4');
    setActiveTab('live');
  };

  const handleSelectTab = (tab: NavTab) => {
    setActiveTab(tab);
    if (tab === 'live') setLiveInitialMode('epg');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div
      className={`min-h-screen bg-[#090B10] text-slate-100 relative overflow-x-hidden ${
        isTv ? 'tv-overscan-root' : ''
      } ${isMobile ? 'mobile-safe-root' : ''}`}
    >
      {/* Dynamic Ambient Glow behind top viewport */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-[560px] z-0 transition-all duration-700"
        style={{
          background: `radial-gradient(ellipse 75% 55% at 50% -10%, ${ambientColor}33 0%, ${ambientColor}12 42%, transparent 78%)`,
        }}
      />

      <OfflineIndicator />

      <TopNav
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenSources={() => openSourcesModal('plex')}
        onOpenTvLink={user ? () => setTvLinkOpen(true) : undefined}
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
            onOpenUpcoming={() => {
              setActiveTab('upcoming');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenTmdbSettings={() => openSourcesModal('settings', true)}
            onAmbientChange={setAmbientColor}
          />
        )}

        {activeTab === 'movies' && (
          <LibraryView
            kind="movie"
            onSelectMedia={(item) => setDetailItem(item)}
            onPlayMedia={handlePlayMedia}
            onOpenUpcoming={() => {
              setActiveTab('upcoming');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenTmdbSettings={() => openSourcesModal('settings', true)}
            onOpenGroupFilters={() => openSourcesModal('groups', false, 'movies')}
            onAmbientChange={setAmbientColor}
          />
        )}

        {activeTab === 'series' && (
          <LibraryView
            kind="series"
            onSelectMedia={(item) => setDetailItem(item)}
            onPlayMedia={handlePlayMedia}
            onOpenUpcoming={() => {
              setActiveTab('upcoming');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenTmdbSettings={() => openSourcesModal('settings', true)}
            onOpenGroupFilters={() => openSourcesModal('groups', false, 'series')}
            onAmbientChange={setAmbientColor}
          />
        )}

        {activeTab === 'upcoming' && (
          <UpcomingView
            onSelectMedia={(item) => setDetailItem(item)}
            onOpenSettings={() => openSourcesModal('settings', true)}
            onAmbientChange={setAmbientColor}
          />
        )}

        {activeTab === 'live' && (
          <LiveTvView
            onOpenFullscreen={handlePlayChannel}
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

      {/* Tactile fixed bottom navigation strictly in Mobile mode */}
      {isMobile && (
        <MobileBottomNav
          activeTab={activeTab}
          onSelectTab={handleSelectTab}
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
          onOpenMultiview={handleOpenMultiviewFromPlayer}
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
