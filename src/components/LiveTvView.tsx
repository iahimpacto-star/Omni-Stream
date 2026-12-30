import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Columns2,
  ExternalLink,
  Grid2x2,
  History,
  List,
  Maximize2,
  Play,
  Plus,
  Radio,
  Search,
  SlidersHorizontal,
  Star,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { useContainerVirtualizer } from '../hooks/useVirtualizer';
import type { LiveChannel } from '../types/media';
import { formatClockTime, type ResolvedChannel } from '../utils/mediaParsers';
import { sanitizeExternalUrl } from '../utils/sanitizer';
import { isUnencryptedHttpUrl } from '../utils/urlPolicy';
import { ChannelManagerModal } from './ChannelManagerModal';
import { HlsVideo } from './HlsVideo';
import { ChannelLogo } from './MediaArtwork';

interface LiveTvViewProps {
  onOpenFullscreen: (channel: LiveChannel) => void;
  initialMode?: 'epg' | 'multi2' | 'multi4';
  initialChannelId?: string;
  initialSourceId?: string;
  onOpenAddPlaylist?: () => void;
  onRequestPinUnlock?: (action: () => void, reason?: string) => void;
}

const HOUR_WIDTH_PX = 240; // 4px per minute
const EPG_ROW_HEIGHT = 56;
const LIST_ROW_HEIGHT = 64;

export const LiveTvView: React.FC<LiveTvViewProps> = ({
  onOpenFullscreen,
  initialMode = 'epg',
  initialChannelId,
  initialSourceId,
  onOpenAddPlaylist,
  onRequestPinUnlock,
}) => {
  const {
    state,
    liveChannels,
    allGroups,
    epgByChannel,
    previousChannel,
    toggleFavoriteChannel,
    recordChannelWatch,
  } = useMediaStore();

  const [viewMode, setViewMode] = useState<'epg' | 'multi2' | 'multi4'>(initialMode);
  const [epgDisplayMode, setEpgDisplayMode] = useState<'list' | 'grid'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 1024 ? 'list' : 'grid'
  );
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 1024
  );
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string>(initialSourceId || 'ALL');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedChannelId, setSelectedChannelId] = useState<string>(
    initialChannelId || state.lastChannelId || liveChannels[0]?.id || ''
  );
  const [pipMuted, setPipMuted] = useState(true);
  const [managerOpen, setManagerOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Multiview state (4 slots)
  const [multiSlots, setMultiSlots] = useState<string[]>(() =>
    liveChannels.slice(0, 4).map((c) => c.id)
  );
  const [activeAudioSlot, setActiveAudioSlot] = useState<number>(0);

  // Update clock every 30s so progress bars & timeline line stay live
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (initialMode) setViewMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (initialChannelId) setSelectedChannelId(initialChannelId);
  }, [initialChannelId]);

  useEffect(() => {
    if (initialSourceId) {
      setSelectedPlaylistId(initialSourceId);
      setSelectedCategory('ALL');
    }
  }, [initialSourceId]);

  // Active IPTV playlists with live channel counts (TiviMate Playlists section)
  const iptvPlaylists = useMemo(() => {
    const countsBySource = new Map<string, number>();
    for (const ch of liveChannels) {
      countsBySource.set(ch.sourceId, (countsBySource.get(ch.sourceId) || 0) + 1);
    }
    return state.sources
      .filter((s) => s.type === 'iptv' && s.enabled && s.activeInGuide !== false)
      .map((s) => ({
        id: s.id,
        name: s.name,
        count: countsBySource.get(s.id) || 0,
        isDemo: s.id.startsWith('demo-'),
      }))
      .filter((p) => p.count > 0 || p.id === selectedPlaylistId);
  }, [state.sources, liveChannels, selectedPlaylistId]);

  // Reset selectedPlaylistId if that playlist was deleted or disabled
  useEffect(() => {
    if (selectedPlaylistId !== 'ALL' && !iptvPlaylists.some((p) => p.id === selectedPlaylistId)) {
      setSelectedPlaylistId('ALL');
    }
  }, [iptvPlaylists, selectedPlaylistId]);

  // Channels scoped to the currently selected IPTV playlist
  const playlistChannels = useMemo(() => {
    if (selectedPlaylistId === 'ALL') return liveChannels;
    return liveChannels.filter((ch) => ch.sourceId === selectedPlaylistId);
  }, [liveChannels, selectedPlaylistId]);

  // Keep multiview slots valid if channel list changes
  useEffect(() => {
    if (liveChannels.length === 0) return;
    setMultiSlots((prev) => {
      const next = [...prev];
      while (next.length < 4) {
        next.push(liveChannels[next.length % liveChannels.length].id);
      }
      return next.map((id, i) =>
        liveChannels.some((c) => c.id === id) ? id : liveChannels[i % liveChannels.length].id
      );
    });
    const pool = playlistChannels.length > 0 ? playlistChannels : liveChannels;
    if (!pool.some((c) => c.id === selectedChannelId)) {
      setSelectedChannelId(pool[0].id);
    }
  }, [liveChannels, playlistChannels, selectedChannelId]);

  const hiddenGroupKeys = useMemo(() => {
    const set = new Set<string>();
    for (const g of allGroups) {
      if (g.hidden) set.add(g.name.toLowerCase());
    }
    return set;
  }, [allGroups]);

  const visibleGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ch of playlistChannels) {
      const grp = ch.effectiveGroup || 'General';
      counts.set(grp, (counts.get(grp) || 0) + 1);
    }
    return Array.from(counts.entries())
      .filter(([name, count]) => !hiddenGroupKeys.has(name.toLowerCase()) && (!state.settings.hideEmptyGroups || count > 0))
      .map(([name, count]) => ({
        key: name.toLowerCase(),
        name,
        count,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }, [playlistChannels, hiddenGroupKeys, state.settings.hideEmptyGroups]);

  const primaryFavList = state.favoriteChannelLists[0];
  const allFavoriteChannelIds = useMemo(() => {
    const set = new Set<string>();
    for (const l of state.favoriteChannelLists) {
      for (const id of l.channelIds) set.add(id);
    }
    return set;
  }, [state.favoriteChannelLists]);

  const getChannelPrograms = useCallback(
    (ch: ResolvedChannel) => {
      const byId = epgByChannel.get(ch.id);
      if (byId && byId.length > 0) return byId;
      if (ch.epgId) {
        const byEpg = epgByChannel.get(ch.epgId);
        if (byEpg && byEpg.length > 0) return byEpg;
      }
      return [];
    },
    [epgByChannel]
  );

  const filteredChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return playlistChannels.filter((ch) => {
      if (selectedCategory.startsWith('FAV:')) {
        const listId = selectedCategory.slice(4);
        const fav = state.favoriteChannelLists.find((l) => l.id === listId);
        if (!fav || !fav.channelIds.includes(ch.id)) return false;
      } else if (selectedCategory !== 'ALL') {
        if (ch.effectiveGroup !== selectedCategory) return false;
      }

      if (q) {
        const chProgs = getChannelPrograms(ch);
        const matchProg = chProgs.some((p) => p.title.toLowerCase().includes(q));
        const matchCh = `${ch.effectiveName} ${ch.effectiveNumber} ${ch.effectiveGroup} ${ch.language || ''}`
          .toLowerCase()
          .includes(q);
        return matchCh || matchProg;
      }
      return true;
    });
  }, [playlistChannels, selectedCategory, searchQuery, state.favoriteChannelLists, getChannelPrograms]);

  const activeRowHeight = epgDisplayMode === 'list' ? LIST_ROW_HEIGHT : EPG_ROW_HEIGHT;

  // Virtualized rows (windowing) for instant performance with thousands of channels
  const {
    scrollRef: epgScrollRef,
    startIndex: epgStartIndex,
    endIndex: epgEndIndex,
    paddingTop: epgPaddingTop,
    paddingBottom: epgPaddingBottom,
  } = useContainerVirtualizer({
    itemCount: filteredChannels.length,
    itemHeight: activeRowHeight,
    overscan: 6,
    defaultViewportHeight: 420,
  });

  const visibleEpgChannels = useMemo(
    () => filteredChannels.slice(epgStartIndex, epgEndIndex),
    [filteredChannels, epgStartIndex, epgEndIndex]
  );

  const activeChannel: ResolvedChannel | undefined =
    filteredChannels.find((c) => c.id === selectedChannelId) ||
    playlistChannels.find((c) => c.id === selectedChannelId) ||
    filteredChannels[0];

  const activePlaylistName = useMemo(() => {
    if (selectedPlaylistId === 'ALL') return 'Todas las listas';
    return iptvPlaylists.find((p) => p.id === selectedPlaylistId)?.name || 'Lista IPTV';
  }, [selectedPlaylistId, iptvPlaylists]);

  const handleSelectPlaylist = useCallback(
    (playlistId: string) => {
      setSelectedPlaylistId(playlistId);
      setSelectedCategory('ALL');
      const nextPool =
        playlistId === 'ALL'
          ? liveChannels
          : liveChannels.filter((ch) => ch.sourceId === playlistId);
      if (nextPool[0]) {
        setSelectedChannelId(nextPool[0].id);
      }
    },
    [liveChannels]
  );

  // EPG time window: 1 hour before current hour to +12 hours
  const timelineStart = useMemo(() => {
    const d = new Date(nowMs);
    d.setMinutes(0, 0, 0);
    return d.getTime() - 60 * 60_000;
  }, [nowMs]);

  const timelineHours = 12;
  const timelineEnd = timelineStart + timelineHours * 3_600_000;
  const totalTimelineWidth = timelineHours * HOUR_WIDTH_PX;
  const nowOffsetPx = Math.max(
    0,
    Math.min(totalTimelineWidth, ((nowMs - timelineStart) / 3_600_000) * HOUR_WIDTH_PX)
  );

  const timeSlots = useMemo(() => {
    const slots: number[] = [];
    for (let t = timelineStart; t < timelineEnd; t += 30 * 60_000) {
      slots.push(t);
    }
    return slots;
  }, [timelineStart, timelineEnd]);

  const activePrograms = activeChannel ? getChannelPrograms(activeChannel) : [];
  const currentProgram = activePrograms.find((p) => p.startTime <= nowMs && p.endTime > nowMs) || activePrograms[0];
  const nextPrograms = activePrograms.filter((p) => p.startTime >= (currentProgram?.endTime || nowMs)).slice(0, 2);

  const currentProgressPct = currentProgram
    ? Math.min(
        100,
        Math.max(0, Math.round(((nowMs - currentProgram.startTime) / (currentProgram.endTime - currentProgram.startTime)) * 100))
      )
    : 0;

  const handleSelectChannel = useCallback(
    (ch: ResolvedChannel) => {
      setSelectedChannelId(ch.id);
      recordChannelWatch(ch.id);
    },
    [recordChannelWatch]
  );

  const handleSwitchToLastChannel = useCallback(() => {
    if (!previousChannel) return;
    handleSelectChannel(previousChannel);
  }, [previousChannel, handleSelectChannel]);

  const handleOpenExternalChannel = useCallback((ch: ResolvedChannel) => {
    const safeUrl = sanitizeExternalUrl(ch.streamUrl, { allowHttp: true });
    if (!safeUrl) return;
    const isAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
    if (isAndroid) {
      try {
        const parsed = new URL(safeUrl);
        const scheme = parsed.protocol.replace(':', '');
        const hostAndPath = safeUrl.replace(/^https?:\/\//i, '');
        const encodedTitle = encodeURIComponent(ch.effectiveName);
        const intentUrl = `intent://${hostAndPath}#Intent;action=android.intent.action.VIEW;scheme=${scheme};type=video/*;S.title=${encodedTitle};end`;
        const link = document.createElement('a');
        link.href = intentUrl;
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        return;
      } catch {
        // Fallback below
      }
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(safeUrl).catch(() => {});
    }
  }, []);

  // Keyboard shortcut 'L' or 'Backspace' (outside inputs) for instant Last Channel recall
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (managerOpen) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.key.toLowerCase() === 'l' || e.key === 'Backspace') && previousChannel) {
        e.preventDefault();
        handleSwitchToLastChannel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [managerOpen, previousChannel, handleSwitchToLastChannel]);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-20 pb-20 min-h-screen flex flex-col gap-4">
      {/* Compact TiviMate Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#121620] border border-white/[0.08] rounded-xl px-3.5 py-2.5">
        <div className="flex items-center gap-2.5">
          {viewMode === 'epg' && (
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label={sidebarOpen ? 'Ocultar grupos' : 'Mostrar grupos'}
              className="hidden lg:inline-flex p-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 transition-colors cursor-pointer"
            >
              {sidebarOpen ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            </button>
          )}
          <div>
            <h1 className="font-display text-base sm:text-lg font-bold text-white leading-tight">
              TV en Directo
            </h1>
            <p className="text-[11px] text-slate-400 font-mono tabular-nums truncate max-w-[260px] sm:max-w-none">
              {activePlaylistName} · {filteredChannels.length} canales · {formatClockTime(nowMs)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Quick Search */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar canal o programa..."
              aria-label="Buscar canal o programa en la guía EPG"
              className="w-40 sm:w-52 pl-8 pr-3 py-1.5 rounded-lg bg-[#090B10] border border-white/10 text-xs text-white placeholder:text-slate-500"
            />
          </div>

          {/* Mode Switch: Lista / Guía EPG / Multiview */}
          <div className="flex items-center gap-1 bg-[#090B10] p-1 rounded-lg border border-white/10">
            <button
              type="button"
              data-testid="live-mode-list-btn"
              onClick={() => {
                setViewMode('epg');
                setEpgDisplayMode('list');
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'epg' && epgDisplayMode === 'list'
                  ? 'bg-white text-[#090B10]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>Lista</span>
            </button>
            <button
              type="button"
              data-testid="live-mode-epg-btn"
              onClick={() => {
                setViewMode('epg');
                setEpgDisplayMode('grid');
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'epg' && epgDisplayMode === 'grid'
                  ? 'bg-white text-[#090B10]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Tv className="w-3.5 h-3.5" />
              <span>Guía EPG</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('multi2')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'multi2' ? 'bg-white text-[#090B10]' : 'text-slate-300 hover:text-white'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">2 Pantallas</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('multi4')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'multi4' ? 'bg-white text-[#090B10]' : 'text-slate-300 hover:text-white'
              }`}
            >
              <Grid2x2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">4 Pantallas</span>
            </button>
          </div>

          {/* Last Channel Recall Button (Atajo L) */}
          <button
            type="button"
            onClick={handleSwitchToLastChannel}
            disabled={!previousChannel}
            title={
              previousChannel
                ? `Volver a ${previousChannel.effectiveNumber} · ${previousChannel.effectiveName} (Tecla L)`
                : 'Cambia de canal para alternar entre los dos últimos'
            }
            aria-label={
              previousChannel
                ? `Último canal: ${previousChannel.effectiveName}`
                : 'Último canal'
            }
            className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/10 text-slate-100 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ArrowLeftRight className="w-3.5 h-3.5 text-sky-300" />
            <span className="hidden sm:inline">Último</span>
            <kbd className="hidden xl:inline font-mono text-[10px] px-1 py-0.5 rounded bg-black/40 text-slate-400">
              L
            </kbd>
          </button>

          {onOpenAddPlaylist && (
            <button
              type="button"
              data-testid="live-add-playlist-btn"
              onClick={onOpenAddPlaylist}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white text-[#090B10] hover:bg-slate-200 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Añadir lista</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (onRequestPinUnlock) {
                onRequestPinUnlock(() => setManagerOpen(true), 'Abrir Gestor de Canales y Grupos');
              } else {
                setManagerOpen(true);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-sky-200 text-xs font-semibold transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Gestionar grupos</span>
          </button>
        </div>
      </div>

      {/* ===================== MULTIVIEW MODE ===================== */}
      {viewMode !== 'epg' ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-400 px-1">
            <span>
              Haz clic en cualquier pantalla para activar su audio. Cambia cada canal de forma independiente.
            </span>
            <span className="font-mono text-sky-300">
              Audio activo: Pantalla {activeAudioSlot + 1}
            </span>
          </div>

          <div
            className={`grid gap-3 ${
              viewMode === 'multi2' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1 md:grid-cols-2'
            }`}
          >
            {multiSlots.slice(0, viewMode === 'multi2' ? 2 : 4).map((slotChId, slotIdx) => {
              const ch = liveChannels.find((c) => c.id === slotChId) || liveChannels[0];
              if (!ch) return null;
              const isAudioActive = activeAudioSlot === slotIdx;

              return (
                <div
                  key={`slot-${slotIdx}`}
                  className={`rounded-xl overflow-hidden bg-[#121620] border transition-colors ${
                    isAudioActive ? 'border-sky-400 ring-1 ring-sky-400/40' : 'border-white/10'
                  }`}
                >
                  <div
                    className="relative aspect-video bg-black cursor-pointer"
                    onClick={() => setActiveAudioSlot(slotIdx)}
                  >
                    <HlsVideo
                      src={ch.streamUrl}
                      format={ch.format}
                      autoPlay
                      muted={!isAudioActive}
                      loop
                    />
                    <div className="absolute top-2.5 left-2.5 flex items-center gap-2 bg-black/70 backdrop-blur-md px-2.5 py-1 rounded-lg border border-white/10">
                      <span className="font-mono text-[11px] text-slate-300">{ch.effectiveNumber}</span>
                      <span className="text-xs font-semibold text-white">{ch.effectiveName}</span>
                    </div>
                    <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveAudioSlot(slotIdx);
                        }}
                        aria-label={`Activar audio de pantalla ${slotIdx + 1}`}
                        className={`px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer ${
                          isAudioActive
                            ? 'bg-sky-500 text-[#090B10]'
                            : 'bg-black/70 text-slate-300 hover:bg-black'
                        }`}
                      >
                        {isAudioActive ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                        <span>{isAudioActive ? 'Audio' : 'Silencio'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenFullscreen(ch);
                        }}
                        aria-label={`Expandir ${ch.effectiveName} a pantalla completa`}
                        className="p-1.5 rounded-lg bg-black/70 hover:bg-white text-white hover:text-[#090B10] transition-colors cursor-pointer"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="px-3 py-2 flex items-center justify-between gap-2 bg-[#121620]">
                    <span className="text-[11px] text-slate-400">Pantalla {slotIdx + 1}</span>
                    <select
                      aria-label={`Elegir canal para pantalla ${slotIdx + 1}`}
                      value={ch.id}
                      onChange={(e) => {
                        const val = e.target.value;
                        setMultiSlots((prev) => prev.map((id, i) => (i === slotIdx ? val : id)));
                      }}
                      className="bg-[#090B10] border border-white/10 rounded-lg px-2.5 py-1 text-xs text-slate-200 max-w-[220px]"
                    >
                      {liveChannels.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.effectiveNumber} · {opt.effectiveName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* ===================== TIVIMATE SPLIT-SCREEN VIEW ===================== */
        <div className="flex flex-col lg:flex-row gap-4 flex-1 min-h-0">
          {/* Mobile Compact Playlist + Category Selector Bar (always handy on phones) */}
          <div className="lg:hidden flex flex-col gap-2 bg-[#121620] border border-white/[0.08] rounded-xl p-2.5">
            {iptvPlaylists.length > 0 && (
              <div className="flex items-center gap-2">
                <Radio className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <select
                  aria-label="Seleccionar lista IPTV"
                  value={selectedPlaylistId}
                  onChange={(e) => handleSelectPlaylist(e.target.value)}
                  className="flex-1 min-w-0 bg-[#090B10] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white"
                >
                  <option value="ALL">Todas las listas ({liveChannels.length})</option>
                  {iptvPlaylists.map((pl) => (
                    <option key={pl.id} value={pl.id}>
                      {pl.name} ({pl.count})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              <button
                type="button"
                onClick={() => setSelectedCategory('ALL')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedCategory === 'ALL'
                    ? 'bg-white text-[#090B10]'
                    : 'bg-[#090B10] text-slate-300 border border-white/10'
                }`}
              >
                Todos ({playlistChannels.length})
              </button>
              {visibleGroups.map((group) => (
                <button
                  key={group.key}
                  type="button"
                  onClick={() => setSelectedCategory(group.name)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedCategory === group.name
                      ? 'bg-white text-[#090B10]'
                      : 'bg-[#090B10] text-slate-300 border border-white/10'
                  }`}
                >
                  {group.name} ({group.count})
                </button>
              ))}
            </div>
          </div>

          {/* Collapsible Left Playlists & Groups Sidebar (Desktop) */}
          {sidebarOpen && (
            <aside
              aria-label="Listas IPTV y grupos de canales"
              className="hidden lg:flex w-full lg:w-60 shrink-0 bg-[#121620] border border-white/[0.08] rounded-xl p-2.5 flex-col gap-1 lg:max-h-[760px] overflow-y-auto"
            >
              {/* Listas IPTV (TiviMate style) */}
              <div className="px-2.5 py-1 flex items-center justify-between text-[11px] font-semibold text-slate-400">
                <span>Listas IPTV</span>
                {onOpenAddPlaylist && (
                  <button
                    type="button"
                    onClick={onOpenAddPlaylist}
                    className="text-sky-400 hover:text-sky-200 cursor-pointer"
                  >
                    + Añadir
                  </button>
                )}
              </div>
              <button
                type="button"
                data-testid="playlist-filter-ALL"
                onClick={() => handleSelectPlaylist('ALL')}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  selectedPlaylistId === 'ALL'
                    ? 'bg-sky-500/20 text-white border border-sky-400/35'
                    : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <Radio className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span className="truncate">Todas las listas</span>
                </span>
                <span className="font-mono text-[11px] tabular-nums opacity-75">{liveChannels.length}</span>
              </button>
              {iptvPlaylists.map((pl) => {
                const active = selectedPlaylistId === pl.id;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    data-testid={`playlist-filter-${pl.id}`}
                    onClick={() => handleSelectPlaylist(pl.id)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-sky-500/20 text-white border border-sky-400/35'
                        : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="truncate">{pl.name}</span>
                    <span className="font-mono text-[11px] tabular-nums opacity-75">{pl.count}</span>
                  </button>
                );
              })}

              <div className="my-1.5 border-t border-white/[0.08]" />
              <div className="px-2.5 py-1 text-[11px] font-semibold text-slate-400">Favoritos</div>
              {state.favoriteChannelLists.map((fav) => {
                const key = `FAV:${fav.id}`;
                const active = selectedCategory === key;
                const count = fav.channelIds.filter((id) => playlistChannels.some((c) => c.id === id)).length;
                return (
                  <button
                    key={fav.id}
                    type="button"
                    onClick={() => setSelectedCategory(key)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      active ? 'bg-white text-[#090B10]' : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Star className={`w-3.5 h-3.5 shrink-0 ${active ? 'fill-current' : 'text-amber-400'}`} />
                      <span className="truncate">{fav.name}</span>
                    </span>
                    <span className={`font-mono text-[11px] tabular-nums ${active ? 'text-[#090B10]/70' : 'text-slate-500'}`}>
                      {count}
                    </span>
                  </button>
                );
              })}

              <div className="my-1.5 border-t border-white/[0.08]" />
              <div className="px-2.5 py-1 text-[11px] font-semibold text-slate-400">Categorías</div>

              <button
                type="button"
                onClick={() => setSelectedCategory('ALL')}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  selectedCategory === 'ALL'
                    ? 'bg-white text-[#090B10]'
                    : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <span>Todos los canales</span>
                <span className="font-mono text-[11px] tabular-nums opacity-75">{playlistChannels.length}</span>
              </button>

              {visibleGroups.map((group) => {
                const active = selectedCategory === group.name;
                return (
                  <button
                    key={group.key}
                    type="button"
                    onClick={() => setSelectedCategory(group.name)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      active ? 'bg-white text-[#090B10]' : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="truncate">{group.name}</span>
                    <span className="font-mono text-[11px] tabular-nums opacity-75">{group.count}</span>
                  </button>
                );
              })}
            </aside>
          )}

          {/* Main Split Column: Top PiP + Program Info, Bottom EPG Timeline Grid */}
          <div className="flex-1 min-w-0 flex flex-col gap-4">
            {/* Top Panel: PiP Live Preview + Live Program Details */}
            {activeChannel ? (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 bg-[#121620] border border-white/[0.08] rounded-xl p-4">
                {/* PiP Live Preview */}
                <div className="xl:col-span-5 relative aspect-video rounded-lg overflow-hidden bg-black border border-white/10 group">
                  <HlsVideo
                    src={activeChannel.streamUrl}
                    format={activeChannel.format}
                    autoPlay
                    muted={pipMuted}
                    loop
                    onOpenExternalPlayer={() => handleOpenExternalChannel(activeChannel)}
                  />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/35" />
                  <div className="absolute top-2.5 left-2.5 flex items-center gap-2 bg-black/80 backdrop-blur-md px-2.5 py-1 rounded-md border border-white/15 shadow-lg">
                    <span className="text-[11px] font-semibold text-rose-400">EN DIRECTO</span>
                    <span className="text-slate-500">·</span>
                    <span className="font-mono text-[11px] text-white">{activeChannel.quality}</span>
                  </div>
                  <div className="absolute bottom-2.5 right-2.5 flex items-center gap-1.5">
                    {isUnencryptedHttpUrl(activeChannel.streamUrl) && (
                      <button
                        type="button"
                        onClick={() => handleOpenExternalChannel(activeChannel)}
                        title="Abrir canal directamente en VLC / MX Player con tu IP"
                        aria-label={`Abrir ${activeChannel.effectiveName} en reproductor externo`}
                        className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-black/80 hover:bg-black text-sky-200 border border-white/15 text-[11px] font-semibold shadow-lg cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">VLC / MX</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setPipMuted((m) => !m)}
                      aria-label={pipMuted ? 'Activar sonido del reproductor PiP' : 'Silenciar reproductor PiP'}
                      className="p-2 rounded-lg bg-black/80 hover:bg-black text-white border border-white/15 shadow-lg cursor-pointer"
                    >
                      {pipMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenFullscreen(activeChannel)}
                      aria-label={`Ver ${activeChannel.effectiveName} en pantalla completa`}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 shadow-lg ring-1 ring-black/25 transition-colors cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      <span>Pantalla completa</span>
                    </button>
                  </div>
                </div>

                {/* Live Program Metadata & Up Next */}
                <div className="xl:col-span-7 flex flex-col justify-between gap-3">
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <ChannelLogo
                          name={activeChannel.effectiveName}
                          logo={activeChannel.logo}
                          color={activeChannel.logoColor}
                          size="md"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-xs text-slate-400">
                            <span className="font-mono text-sky-300 tabular-nums">
                              Canal {activeChannel.effectiveNumber}
                            </span>
                            <span>·</span>
                            <span>{activeChannel.effectiveGroup}</span>
                            {activeChannel.hasCatchup && (
                              <>
                                <span>·</span>
                                <span className="inline-flex items-center gap-1 text-emerald-300">
                                  <History className="w-3 h-3" />
                                  Catch-up
                                </span>
                              </>
                            )}
                          </div>
                          <h2 className="font-display text-lg sm:text-xl font-bold text-white truncate">
                            {activeChannel.effectiveName}
                          </h2>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleFavoriteChannel(activeChannel.id, primaryFavList?.id)}
                        aria-label={
                          allFavoriteChannelIds.has(activeChannel.id)
                            ? `Quitar ${activeChannel.effectiveName} de favoritos`
                            : `Añadir ${activeChannel.effectiveName} a favoritos`
                        }
                        className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                          allFavoriteChannelIds.has(activeChannel.id)
                            ? 'bg-amber-500/20 border-amber-400/40 text-amber-300'
                            : 'bg-white/[0.05] border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        <Star
                          className={`w-4 h-4 ${allFavoriteChannelIds.has(activeChannel.id) ? 'fill-current' : ''}`}
                        />
                      </button>
                    </div>

                    {currentProgram ? (
                      <div className="mt-3.5">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <h3 className="font-display text-base font-semibold text-white">
                            {currentProgram.title}
                          </h3>
                          <span className="font-mono text-xs text-slate-300 tabular-nums">
                            {formatClockTime(currentProgram.startTime)} – {formatClockTime(currentProgram.endTime)}
                          </span>
                        </div>
                        <p className="text-xs sm:text-sm text-slate-300 mt-1 line-clamp-2">
                          {currentProgram.description}
                        </p>
                        <div className="mt-2.5 flex items-center gap-3">
                          <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                            <div
                              className="h-full bg-sky-400 transition-all"
                              style={{ width: `${currentProgressPct}%` }}
                            />
                          </div>
                          <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {currentProgressPct}%
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-sm text-slate-400 mt-3">
                        Emisión en directo sin información EPG detallada para esta franja.
                      </p>
                    )}
                  </div>

                  {/* A continuación */}
                  {nextPrograms.length > 0 && (
                    <div className="pt-3 border-t border-white/[0.08]">
                      <div className="text-[11px] font-semibold text-slate-400 mb-1.5">A continuación</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {nextPrograms.map((np) => (
                          <div
                            key={np.id}
                            className="px-3 py-2 rounded-lg bg-[#090B10]/70 border border-white/[0.06]"
                          >
                            <div className="font-mono text-[11px] text-sky-300 tabular-nums">
                              {formatClockTime(np.startTime)} – {formatClockTime(np.endTime)}
                            </div>
                            <div className="text-xs font-medium text-slate-200 truncate mt-0.5">{np.title}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-[#121620] border border-white/[0.08] p-10 text-center">
                <p className="text-sm text-slate-300">
                  No hay canales visibles en esta categoría. Cambia el filtro o abre "Gestionar canales y grupos".
                </p>
              </div>
            )}

            {/* Bottom Panel: TiviMate Channel List OR Virtualized EPG Timeline Grid */}
            {epgDisplayMode === 'list' ? (
              <div className="bg-[#121620] border border-white/[0.08] rounded-xl overflow-hidden flex-1 min-h-[360px] flex flex-col">
                <div className="px-3.5 py-2.5 bg-[#0E121B] border-b border-white/10 flex items-center justify-between text-xs text-slate-300">
                  <span className="font-semibold">
                    Canales — {selectedCategory === 'ALL' ? activePlaylistName : selectedCategory}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                    {filteredChannels.length} canales
                  </span>
                </div>
                <div
                  ref={epgScrollRef}
                  data-testid="tivimate-channel-list"
                  className="overflow-y-auto max-h-[500px]"
                >
                  {epgPaddingTop > 0 && <div style={{ height: `${epgPaddingTop}px` }} aria-hidden="true" />}
                  <div className="divide-y divide-white/[0.06]">
                    {visibleEpgChannels.map((ch) => {
                      const isSelected = ch.id === activeChannel?.id;
                      const isFav = allFavoriteChannelIds.has(ch.id);
                      const progs = getChannelPrograms(ch);
                      const nowProg = progs.find((p) => p.startTime <= nowMs && p.endTime > nowMs) || progs[0];

                      return (
                        <div
                          key={ch.id}
                          style={{ height: `${LIST_ROW_HEIGHT}px` }}
                          className={`px-3 py-2 flex items-center justify-between gap-2.5 transition-colors ${
                            isSelected ? 'bg-sky-500/[0.14]' : 'hover:bg-white/[0.04]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (isSelected) {
                                onOpenFullscreen(ch);
                              } else {
                                handleSelectChannel(ch);
                              }
                            }}
                            onDoubleClick={() => onOpenFullscreen(ch)}
                            className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <span className="font-mono text-xs text-slate-400 w-7 text-right shrink-0 tabular-nums">
                              {ch.effectiveNumber}
                            </span>
                            <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="text-xs sm:text-sm font-semibold text-white truncate">
                                  {ch.effectiveName}
                                </span>
                                {isSelected && (
                                  <span className="text-[10px] font-bold text-sky-300 uppercase tracking-wider shrink-0">
                                    Viendo
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 text-[11px] text-slate-400 truncate mt-0.5">
                                <span className="truncate text-slate-300">
                                  {nowProg ? nowProg.title : ch.effectiveGroup}
                                </span>
                                <span className="shrink-0 text-slate-600">·</span>
                                <span className="font-mono shrink-0">{ch.quality}</span>
                                {isUnencryptedHttpUrl(ch.streamUrl) && (
                                  <span className="font-mono text-amber-300 shrink-0">· HTTP</span>
                                )}
                              </div>
                            </div>
                          </button>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => toggleFavoriteChannel(ch.id, primaryFavList?.id)}
                              aria-label={`Favorito ${ch.effectiveName}`}
                              className={`p-2 rounded-lg transition-colors cursor-pointer ${
                                isFav ? 'text-amber-400' : 'text-slate-500 hover:text-slate-200'
                              }`}
                            >
                              <Star className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                handleSelectChannel(ch);
                                onOpenFullscreen(ch);
                              }}
                              aria-label={`Reproducir ${ch.effectiveName} en pantalla completa`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white text-slate-100 hover:text-[#090B10] text-xs font-semibold transition-colors cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5 fill-current" />
                              <span className="hidden sm:inline">Ver</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {epgPaddingBottom > 0 && <div style={{ height: `${epgPaddingBottom}px` }} aria-hidden="true" />}
                </div>
              </div>
            ) : (
              <div className="bg-[#121620] border border-white/[0.08] rounded-xl overflow-hidden flex-1 min-h-[380px] flex flex-col">
                <div
                  ref={epgScrollRef}
                  data-testid="virtualized-epg-scroll"
                  className="overflow-x-auto overflow-y-auto max-h-[460px]"
                >
                  <div style={{ minWidth: `${240 + totalTimelineWidth}px` }}>
                    {/* Sticky Time Header */}
                    <div className="sticky top-0 z-20 flex bg-[#0E121B] border-b border-white/10">
                      <div className="sticky left-0 z-30 w-[240px] shrink-0 px-3.5 py-2.5 bg-[#0E121B] border-r border-white/10 text-xs font-semibold text-slate-300 flex items-center justify-between">
                        <span>Canal</span>
                        <span className="font-mono text-[11px] text-slate-500">Próximas 12h</span>
                      </div>
                      <div className="relative flex" style={{ width: `${totalTimelineWidth}px` }}>
                        {timeSlots.map((slot) => (
                          <div
                            key={slot}
                            style={{ width: `${HOUR_WIDTH_PX / 2}px` }}
                            className="shrink-0 px-2.5 py-2.5 border-r border-white/[0.05] font-mono text-[11px] text-slate-400 tabular-nums"
                          >
                            {formatClockTime(slot)}
                          </div>
                        ))}
                        {/* Current time marker pill in header */}
                        <div
                          className="absolute top-0 bottom-0 w-0.5 bg-rose-500 z-20 pointer-events-none"
                          style={{ left: `${nowOffsetPx}px` }}
                        />
                      </div>
                    </div>

                    {/* Virtualized Channel Rows */}
                    <div>
                      {epgPaddingTop > 0 && <div style={{ height: `${epgPaddingTop}px` }} aria-hidden="true" />}
                      <div className="divide-y divide-white/[0.06]">
                        {visibleEpgChannels.map((ch) => {
                          const isSelected = ch.id === activeChannel?.id;
                          const isFav = allFavoriteChannelIds.has(ch.id);
                          const progs = getChannelPrograms(ch).filter(
                            (p) => p.endTime > timelineStart && p.startTime < timelineEnd
                          );

                          return (
                            <div
                              key={ch.id}
                              style={{ height: `${EPG_ROW_HEIGHT}px` }}
                              className={`flex transition-colors ${
                                isSelected ? 'bg-sky-500/[0.09]' : 'hover:bg-white/[0.03]'
                              }`}
                            >
                              {/* Sticky Channel Info Cell */}
                              <div
                                className={`sticky left-0 z-10 w-[240px] shrink-0 px-3 py-2 border-r border-white/10 flex items-center gap-2.5 ${
                                  isSelected ? 'bg-[#172133]' : 'bg-[#121620]'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleSelectChannel(ch)}
                                  onDoubleClick={() => onOpenFullscreen(ch)}
                                  className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                                >
                                  <span className="font-mono text-xs text-slate-400 w-6 text-right shrink-0 tabular-nums">
                                    {ch.effectiveNumber}
                                  </span>
                                  <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />
                                  <div className="min-w-0 flex-1">
                                    <div className="text-xs font-semibold text-white truncate">{ch.effectiveName}</div>
                                    <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                                      <span className="font-mono">{ch.quality}</span>
                                      {ch.language && <span className="font-mono text-slate-300">· {ch.language}</span>}
                                      {ch.codec && <span className="font-mono text-sky-300">· {ch.codec}</span>}
                                      {ch.hasCatchup && <span className="text-emerald-400">· Catch-up</span>}
                                      {isUnencryptedHttpUrl(ch.streamUrl) && (
                                        <span className="text-amber-300 font-mono">· HTTP</span>
                                      )}
                                    </div>
                                  </div>
                                </button>
                              <button
                                type="button"
                                onClick={() => toggleFavoriteChannel(ch.id, primaryFavList?.id)}
                                aria-label={`Favorito ${ch.effectiveName}`}
                                className={`p-1 rounded transition-colors cursor-pointer ${
                                  isFav ? 'text-amber-400' : 'text-slate-600 hover:text-slate-300'
                                }`}
                              >
                                <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
                              </button>
                            </div>

                            {/* Program Timeline Track */}
                            <div
                              className="relative h-14 shrink-0"
                              style={{ width: `${totalTimelineWidth}px` }}
                            >
                              {/* Current time vertical line */}
                              <div
                                className="absolute top-0 bottom-0 w-0.5 bg-rose-500/80 z-10 pointer-events-none"
                                style={{ left: `${nowOffsetPx}px` }}
                              />

                              {progs.length === 0 ? (
                                <button
                                  type="button"
                                  onClick={() => handleSelectChannel(ch)}
                                  className="w-full h-full px-3 text-left text-xs text-slate-500 hover:text-slate-300 cursor-pointer"
                                >
                                  Emisión continua · {ch.effectiveName}
                                </button>
                              ) : (
                                progs.map((p) => {
                                  const clampedStart = Math.max(timelineStart, p.startTime);
                                  const clampedEnd = Math.min(timelineEnd, p.endTime);
                                  const leftPx = ((clampedStart - timelineStart) / 3_600_000) * HOUR_WIDTH_PX;
                                  const widthPx = Math.max(
                                    48,
                                    ((clampedEnd - clampedStart) / 3_600_000) * HOUR_WIDTH_PX - 2
                                  );
                                  const isLiveNow = p.startTime <= nowMs && p.endTime > nowMs;

                                  return (
                                    <button
                                      key={p.id}
                                      type="button"
                                      onClick={() => handleSelectChannel(ch)}
                                      onDoubleClick={() => onOpenFullscreen(ch)}
                                      style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                                      className={`absolute top-1.5 bottom-1.5 px-2.5 rounded-lg border text-left overflow-hidden transition-colors cursor-pointer ${
                                        isLiveNow
                                          ? isSelected
                                            ? 'bg-sky-500/25 border-sky-400/60 text-white'
                                            : 'bg-white/[0.08] border-white/15 text-white hover:bg-white/[0.13]'
                                          : 'bg-[#090B10]/60 border-white/[0.06] text-slate-300 hover:bg-white/[0.06]'
                                      }`}
                                    >
                                      <div className="text-xs font-medium truncate leading-tight mt-0.5">
                                        {p.title}
                                      </div>
                                      <div className="font-mono text-[10px] text-slate-400 truncate tabular-nums">
                                        {formatClockTime(p.startTime)}–{formatClockTime(p.endTime)} · {p.category}
                                      </div>
                                    </button>
                                  );
                                })
                              )}
                            </div>
                            </div>
                          );
                        })}
                      </div>
                      {epgPaddingBottom > 0 && <div style={{ height: `${epgPaddingBottom}px` }} aria-hidden="true" />}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {managerOpen && <ChannelManagerModal onClose={() => setManagerOpen(false)} />}
    </div>
  );
};
