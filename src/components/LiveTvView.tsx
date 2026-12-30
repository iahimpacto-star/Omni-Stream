import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  EyeOff,
  Filter,
  Grid2x2,
  LayoutGrid,
  List,
  Maximize2,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Star,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { usePlatform } from '../context/PlatformContext';
import { useContainerVirtualizer } from '../hooks/useVirtualizer';
import type { EpgProgram, LiveChannel } from '../types/media';
import { formatClockTime, type ResolvedChannel } from '../utils/mediaParsers';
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

type ViewMode = 'movistar' | 'epg' | 'multi2' | 'multi4';

const PX_PER_MIN = 3.5;
const TOTAL_TIMELINE_HOURS = 8;
const TOTAL_TIMELINE_PX = TOTAL_TIMELINE_HOURS * 60 * PX_PER_MIN;
const GRID_PAGE_SIZE = 72;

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
    recordChannelWatch,
    toggleFavoriteChannel,
    createFavoriteList,
    updateChannelCustomization,
  } = useMediaStore();

  const { isTv, isMobile } = usePlatform();

  const [viewMode, setViewMode] = useState<ViewMode>(
    initialMode === 'multi2' || initialMode === 'multi4' ? initialMode : 'movistar'
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string>(initialSourceId || 'ALL');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [visibleGridCount, setVisibleGridCount] = useState(GRID_PAGE_SIZE);
  const [previewChannelId, setPreviewChannelId] = useState<string>(
    initialChannelId || state.lastChannelId || liveChannels[0]?.id || ''
  );
  const [previewMuted, setPreviewMuted] = useState(true);
  const [showManager, setShowManager] = useState(false);
  const [managerInitialTab, setManagerInitialTab] = useState<'groups' | 'channels' | 'favorites' | 'playlists'>('groups');
  const [favMenuChannelId, setFavMenuChannelId] = useState<string | null>(null);
  const [quickFavListName, setQuickFavListName] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [timelineScrollLeft, setTimelineScrollLeft] = useState(0);
  const [showPreviewBanner, setShowPreviewBanner] = useState(true);

  const [multiSlots, setMultiSlots] = useState<string[]>(() => {
    const ids = liveChannels.slice(0, 4).map((c) => c.id);
    if (initialChannelId) {
      return [initialChannelId, ...ids.filter((id) => id !== initialChannelId)].slice(0, 4);
    }
    return ids;
  });
  const [activeAudioSlot, setActiveAudioSlot] = useState(0);
  const [changingSlotIdx, setChangingSlotIdx] = useState<number | null>(null);

  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const categoryStripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialMode === 'multi2' || initialMode === 'multi4') {
      setViewMode(initialMode);
    }
  }, [initialMode]);

  useEffect(() => {
    if (initialChannelId) {
      setPreviewChannelId(initialChannelId);
      setMultiSlots((prev) => [initialChannelId, ...prev.filter((id) => id !== initialChannelId)].slice(0, 4));
    }
  }, [initialChannelId]);

  useEffect(() => {
    if (initialSourceId) {
      setSelectedSourceId(initialSourceId);
      setSelectedCategory('ALL');
    }
  }, [initialSourceId]);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchQuery.trim().toLowerCase()), 140);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  // Reset pagination whenever category/source/search changes
  useEffect(() => {
    setVisibleGridCount(GRID_PAGE_SIZE);
  }, [selectedCategory, selectedSourceId, debouncedQuery]);

  const activeIptvPlaylists = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ch of liveChannels) {
      counts.set(ch.sourceId, (counts.get(ch.sourceId) || 0) + 1);
    }
    return state.sources
      .filter((s) => s.type === 'iptv' && s.enabled && s.activeInGuide !== false && (counts.get(s.id) || 0) > 0)
      .map((s) => ({
        id: s.id,
        name: s.name,
        count: counts.get(s.id) || 0,
      }));
  }, [state.sources, liveChannels]);

  useEffect(() => {
    if (selectedSourceId !== 'ALL' && !activeIptvPlaylists.some((p) => p.id === selectedSourceId)) {
      setSelectedSourceId('ALL');
    }
  }, [selectedSourceId, activeIptvPlaylists]);

  const sourceScopedChannels = useMemo(() => {
    if (selectedSourceId === 'ALL') return liveChannels;
    return liveChannels.filter((c) => c.sourceId === selectedSourceId);
  }, [liveChannels, selectedSourceId]);

  const sourceGroupCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const ch of sourceScopedChannels) {
      map.set(ch.effectiveGroup, (map.get(ch.effectiveGroup) || 0) + 1);
    }
    return map;
  }, [sourceScopedChannels]);

  const hiddenGroupsCount = useMemo(() => allGroups.filter((g) => g.hidden).length, [allGroups]);

  const visibleGroups = useMemo(() => {
    return allGroups
      .filter((g) => {
        if (g.hidden) return false;
        const countInSource = sourceGroupCounts.get(g.name) || 0;
        if (selectedSourceId !== 'ALL' && countInSource === 0) return false;
        if (state.settings.hideEmptyGroups && countInSource === 0) return false;
        return true;
      })
      .map((g) => ({
        ...g,
        count: sourceGroupCounts.get(g.name) || 0,
      }));
  }, [allGroups, sourceGroupCounts, selectedSourceId, state.settings.hideEmptyGroups]);

  // Precompute favorite channel membership sets for O(1) lookups across thousands of channels
  const primaryFavList = state.favoriteChannelLists[0];
  const allFavoriteChannelIds = useMemo(() => {
    const s = new Set<string>();
    for (const fav of state.favoriteChannelLists) {
      for (const id of fav.channelIds) s.add(id);
    }
    return s;
  }, [state.favoriteChannelLists]);

  const activeChannelIdSet = useMemo(
    () => new Set(sourceScopedChannels.map((c) => c.id)),
    [sourceScopedChannels]
  );

  const favListsWithCounts = useMemo(
    () =>
      state.favoriteChannelLists.map((fav) => ({
        ...fav,
        activeCount: fav.channelIds.filter((id) => activeChannelIdSet.has(id)).length,
      })),
    [state.favoriteChannelLists, activeChannelIdSet]
  );

  const filteredChannels = useMemo(() => {
    let base = sourceScopedChannels;

    if (selectedCategory.startsWith('FAV:')) {
      const favId = selectedCategory.slice(4);
      const favList = state.favoriteChannelLists.find((f) => f.id === favId);
      const favSet = new Set(favList?.channelIds || []);
      base = base.filter((c) => favSet.has(c.id));
    } else if (selectedCategory !== 'ALL') {
      base = base.filter((c) => c.effectiveGroup === selectedCategory);
    }

    if (debouncedQuery) {
      base = base.filter((c) => {
        if (
          c.effectiveName.toLowerCase().includes(debouncedQuery) ||
          c.effectiveGroup.toLowerCase().includes(debouncedQuery) ||
          String(c.effectiveNumber).includes(debouncedQuery)
        ) {
          return true;
        }
        const progs = epgByChannel.get(c.epgId || '') || epgByChannel.get(c.id);
        return Boolean(progs?.some((p) => p.title.toLowerCase().includes(debouncedQuery)));
      });
    }

    return base;
  }, [sourceScopedChannels, selectedCategory, state.favoriteChannelLists, debouncedQuery, epgByChannel]);

  const previewChannel: ResolvedChannel | undefined = useMemo(() => {
    return (
      liveChannels.find((c) => c.id === previewChannelId) ||
      filteredChannels[0] ||
      liveChannels[0]
    );
  }, [liveChannels, previewChannelId, filteredChannels]);

  useEffect(() => {
    if (previewChannel && previewChannel.id !== previewChannelId) {
      setPreviewChannelId(previewChannel.id);
    }
  }, [previewChannel, previewChannelId]);

  const getChannelPrograms = (ch: LiveChannel): EpgProgram[] =>
    epgByChannel.get(ch.epgId || '') || epgByChannel.get(ch.id) || [];

  const getCurrentAndNext = (ch: LiveChannel) => {
    const list = getChannelPrograms(ch);
    const current = list.find((p) => p.startTime <= nowMs && p.endTime > nowMs);
    const next = list.find((p) => p.startTime >= (current?.endTime || nowMs));
    return { current, next };
  };

  const previewInfo = previewChannel ? getCurrentAndNext(previewChannel) : { current: undefined, next: undefined };

  const previewProgressPct = useMemo(() => {
    if (!previewInfo.current) return 0;
    const total = Math.max(1, previewInfo.current.endTime - previewInfo.current.startTime);
    return Math.min(100, Math.max(4, Math.round(((nowMs - previewInfo.current.startTime) / total) * 100)));
  }, [previewInfo.current, nowMs]);

  const handleSelectChannel = (ch: ResolvedChannel, openFullscreenDirect = false) => {
    setPreviewChannelId(ch.id);
    recordChannelWatch(ch.id);
    if (openFullscreenDirect) {
      onOpenFullscreen(ch);
    }
  };

  const handleZapPreview = (delta: number) => {
    const pool = filteredChannels.length > 0 ? filteredChannels : liveChannels;
    if (pool.length === 0) return;
    const idx = pool.findIndex((c) => c.id === previewChannel?.id);
    const next = pool[(idx + delta + pool.length) % pool.length];
    if (next) handleSelectChannel(next, false);
  };

  const openManagerTab = (tab: 'groups' | 'channels' | 'favorites' | 'playlists') => {
    const launch = () => {
      setManagerInitialTab(tab);
      setShowManager(true);
    };
    if (onRequestPinUnlock) {
      onRequestPinUnlock(launch, 'Filtrar países y canales');
    } else {
      launch();
    }
  };

  const scrollCategories = (delta: number) => {
    categoryStripRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  // EPG Timeline constants
  const timelineStartMs = useMemo(() => {
    const d = new Date(nowMs);
    d.setMinutes(d.getMinutes() >= 30 ? 30 : 0, 0, 0);
    return d.getTime() - 30 * 60_000;
  }, [nowMs]);

  const timeTicks = useMemo(() => {
    const ticks: number[] = [];
    for (let i = 0; i <= TOTAL_TIMELINE_HOURS * 2; i++) {
      ticks.push(timelineStartMs + i * 30 * 60_000);
    }
    return ticks;
  }, [timelineStartMs]);

  const nowOffsetPx = Math.max(0, ((nowMs - timelineStartMs) / 60_000) * PX_PER_MIN);

  const {
    scrollRef: epgScrollRef,
    startIndex: epgStart,
    endIndex: epgEnd,
    paddingTop: epgPadTop,
    paddingBottom: epgPadBottom,
  } = useContainerVirtualizer({
    itemCount: filteredChannels.length,
    itemHeight: 72,
    overscan: 6,
    defaultViewportHeight: 540,
  });

  const windowedEpgChannels = useMemo(
    () => filteredChannels.slice(epgStart, epgEnd),
    [filteredChannels, epgStart, epgEnd]
  );

  const pagedGridChannels = useMemo(
    () => filteredChannels.slice(0, visibleGridCount),
    [filteredChannels, visibleGridCount]
  );

  const activeMultiCount = viewMode === 'multi2' ? 2 : 4;
  const resolvedMultiChannels = useMemo(() => {
    const slots: ResolvedChannel[] = [];
    for (let i = 0; i < activeMultiCount; i++) {
      const found = liveChannels.find((c) => c.id === multiSlots[i]) || liveChannels[i];
      if (found) slots.push(found);
    }
    return slots;
  }, [activeMultiCount, multiSlots, liveChannels]);

  const isPreviewFav = previewChannel ? allFavoriteChannelIds.has(previewChannel.id) : false;

  return (
    <div
      className={`min-h-screen bg-[#060910] pb-24 sm:pb-16 ${isMobile ? 'pt-14' : 'pt-20'} ${
        isTv ? 'px-10' : 'px-3 sm:px-6 lg:px-10'
      }`}
    >
      <div className="max-w-[1600px] mx-auto space-y-5">
        {/* ================= MOVISTAR PLUS+ TOP LIVE HERO STAGE ================= */}
        {previewChannel && viewMode !== 'multi2' && viewMode !== 'multi4' && showPreviewBanner && (
          <section
            aria-label="Emisión en directo seleccionada"
            className="rounded-2xl overflow-hidden bg-[#0B111E] border border-white/[0.08] shadow-2xl"
          >
            <div className="grid grid-cols-1 lg:grid-cols-12">
              {/* Live 16:9 Broadcast Preview */}
              <div
                onClick={() => onOpenFullscreen(previewChannel)}
                className="lg:col-span-5 xl:col-span-5 relative aspect-video bg-black cursor-pointer group overflow-hidden"
              >
                <HlsVideo
                  src={previewChannel.streamUrl}
                  format={previewChannel.format}
                  autoPlay
                  muted={previewMuted}
                  loop
                  aspectMode="cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#060910]/90 via-transparent to-[#060910]/35 pointer-events-none" />

                {/* Top-left subtle live broadcast tag */}
                <div className="absolute top-3 left-3 flex items-center gap-2 text-[11px] font-bold tracking-wider uppercase text-white bg-[#060910]/75 backdrop-blur-md px-2.5 py-1 rounded-md border border-white/10">
                  <span className="text-[#0099FF]">EN DIRECTO</span>
                  <span className="text-slate-500">·</span>
                  <span className="font-mono tabular-nums text-slate-200">
                    {String(previewChannel.effectiveNumber).padStart(2, '0')}
                  </span>
                </div>

                {/* Top-right mute toggle */}
                <div className="absolute top-3 right-3 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPreviewMuted((m) => !m);
                    }}
                    aria-label={previewMuted ? 'Activar audio' : 'Silenciar vista previa'}
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#060910]/75 hover:bg-[#060910] text-white border border-white/15 backdrop-blur-md cursor-pointer"
                  >
                    {previewMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                </div>

                {/* Hover play indicator */}
                <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                  <div className="w-14 h-14 rounded-full bg-[#0099FF] text-[#060910] flex items-center justify-center shadow-2xl">
                    <Play className="w-6 h-6 fill-current ml-0.5" />
                  </div>
                </div>
              </div>

              {/* Right Movistar Plus+ Broadcast Metadata & Primary Actions */}
              <div className="lg:col-span-7 xl:col-span-7 p-4 sm:p-6 flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <ChannelLogo
                        name={previewChannel.effectiveName}
                        logo={previewChannel.logo}
                        color={previewChannel.logoColor}
                        size="lg"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs text-slate-400">
                          <span className="font-mono font-bold text-[#0099FF] tabular-nums">
                            DIAL {String(previewChannel.effectiveNumber).padStart(2, '0')}
                          </span>
                          <span>·</span>
                          <span className="truncate">{previewChannel.effectiveGroup}</span>
                          <span>·</span>
                          <span className="font-mono text-slate-300">{previewChannel.quality}</span>
                        </div>
                        <h1 className="font-display text-xl sm:text-2xl font-extrabold text-white tracking-tight truncate mt-0.5">
                          {previewChannel.effectiveName}
                        </h1>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowPreviewBanner(false)}
                      className="text-xs text-slate-400 hover:text-white px-2.5 py-1.5 rounded-lg hover:bg-white/[0.06] shrink-0 cursor-pointer"
                    >
                      Ocultar visor
                    </button>
                  </div>

                  {/* Current & Next Program + Movistar Azure Live Progress Bar */}
                  <div className="space-y-2 pt-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm sm:text-base font-semibold text-white">
                        {previewInfo.current?.title || 'Emisión en directo continua'}
                      </p>
                      {previewInfo.current && (
                        <span className="text-xs font-mono text-slate-400 tabular-nums">
                          {formatClockTime(previewInfo.current.startTime)} – {formatClockTime(previewInfo.current.endTime)}
                        </span>
                      )}
                    </div>

                    <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-[#0099FF] rounded-full transition-all duration-500"
                        style={{ width: `${previewInfo.current ? previewProgressPct : 100}%` }}
                      />
                    </div>

                    {previewInfo.next && (
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <Clock className="w-3.5 h-3.5 text-[#0099FF] shrink-0" />
                        <span className="truncate">
                          A continuación ({formatClockTime(previewInfo.next.startTime)}):{' '}
                          <span className="text-slate-200 font-medium">{previewInfo.next.title}</span>
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Action Strip */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    data-focusable="true"
                    onClick={() => onOpenFullscreen(previewChannel)}
                    className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0099FF] hover:bg-[#38BDF8] text-[#060910] text-sm font-bold transition-colors cursor-pointer"
                  >
                    <Maximize2 className="w-4 h-4" />
                    <span>Ver en directo</span>
                  </button>

                  {/* 1-tap Favorite Star + Multi-List Picker */}
                  <div className="relative flex items-center">
                    <button
                      type="button"
                      onClick={() => toggleFavoriteChannel(previewChannel.id, primaryFavList?.id)}
                      aria-label={isPreviewFav ? 'Quitar de favoritos' : 'Guardar en favoritos'}
                      className={`min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2 rounded-l-xl border text-xs font-semibold transition-colors cursor-pointer ${
                        isPreviewFav
                          ? 'bg-amber-500/20 border-amber-400/45 text-amber-200'
                          : 'bg-white/[0.06] border-white/10 text-slate-200 hover:bg-white/[0.12]'
                      }`}
                    >
                      <Star className={`w-4 h-4 ${isPreviewFav ? 'fill-current' : ''}`} />
                      <span>{isPreviewFav ? 'En Favoritos' : 'Favorito'}</span>
                    </button>
                    <button
                      type="button"
                      aria-label="Elegir lista de favoritos"
                      onClick={() =>
                        setFavMenuChannelId((prev) =>
                          prev === previewChannel.id ? null : previewChannel.id
                        )
                      }
                      className={`min-h-[44px] px-2.5 py-2 rounded-r-xl border-y border-r text-xs cursor-pointer ${
                        isPreviewFav
                          ? 'bg-amber-500/20 border-amber-400/45 text-amber-200 hover:bg-amber-500/30'
                          : 'bg-white/[0.06] border-white/10 text-slate-300 hover:bg-white/[0.12]'
                      }`}
                    >
                      <ChevronDown className="w-4 h-4" />
                    </button>

                    {favMenuChannelId === previewChannel.id && (
                      <div className="absolute left-0 top-12 z-40 w-64 rounded-2xl bg-[#0D1526] border border-white/15 shadow-2xl p-2.5 space-y-1.5">
                        <div className="px-2 py-1 text-[11px] font-semibold text-slate-400">
                          Guardar en listas de favoritos
                        </div>
                        {state.favoriteChannelLists.map((fav) => {
                          const checked = fav.channelIds.includes(previewChannel.id);
                          return (
                            <button
                              key={fav.id}
                              type="button"
                              onClick={() => toggleFavoriteChannel(previewChannel.id, fav.id)}
                              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs cursor-pointer ${
                                checked
                                  ? 'bg-amber-500/15 text-amber-200 font-semibold'
                                  : 'text-slate-200 hover:bg-white/10'
                              }`}
                            >
                              <span className="truncate">{fav.name}</span>
                              <Star className={`w-3.5 h-3.5 shrink-0 ${checked ? 'fill-current text-amber-400' : 'text-slate-500'}`} />
                            </button>
                          );
                        })}
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (!quickFavListName.trim()) return;
                            createFavoriteList(quickFavListName);
                            setQuickFavListName('');
                          }}
                          className="pt-1.5 border-t border-white/10 flex gap-1.5"
                        >
                          <input
                            type="text"
                            value={quickFavListName}
                            onChange={(e) => setQuickFavListName(e.target.value)}
                            placeholder="Nueva lista..."
                            className="flex-1 min-w-0 bg-[#060910] border border-white/15 rounded-lg px-2 py-1.5 text-xs text-white"
                          />
                          <button
                            type="submit"
                            className="px-2.5 py-1.5 rounded-lg bg-[#0099FF] text-[#060910] text-xs font-bold cursor-pointer"
                          >
                            +
                          </button>
                        </form>
                      </div>
                    )}
                  </div>

                  {/* Zapping CH- / CH+ / Último */}
                  <div className="flex items-center gap-1 bg-white/[0.04] border border-white/10 rounded-xl p-1">
                    <button
                      type="button"
                      onClick={() => handleZapPreview(-1)}
                      aria-label="Canal anterior"
                      className="min-h-[36px] px-2.5 py-1.5 rounded-lg hover:bg-white/10 text-slate-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ChevronDown className="w-4 h-4" />
                      <span>CH-</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleZapPreview(1)}
                      aria-label="Canal siguiente"
                      className="min-h-[36px] px-2.5 py-1.5 rounded-lg hover:bg-white/10 text-slate-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ChevronUp className="w-4 h-4" />
                      <span>CH+</span>
                    </button>
                    {previousChannel && (
                      <button
                        type="button"
                        onClick={() => handleSelectChannel(previousChannel)}
                        title={`Volver a ${previousChannel.effectiveName}`}
                        className="min-h-[36px] px-2.5 py-1.5 rounded-lg hover:bg-white/10 text-[#0099FF] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Último</span>
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => updateChannelCustomization(previewChannel.id, { hidden: true })}
                    title="Ocultar este canal del listado"
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-rose-500/20 text-slate-400 hover:text-rose-200 text-xs font-medium transition-colors cursor-pointer ml-auto"
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Ocultar canal</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* ================= TOOLBAR: SEARCH, COUNTRY/GROUP FILTER, VIEW MODES ================= */}
        <section className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          {/* Left: Search + Prominent TiviMate Country/Group Filter Trigger */}
          <div className="flex flex-wrap items-center gap-2 flex-1">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar canal, dial o programa..."
                aria-label="Buscar canales de TV en directo"
                className="w-full min-h-[44px] bg-[#0B111E] border border-white/12 rounded-xl pl-10 pr-3.5 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#0099FF]"
              />
            </div>

            <button
              type="button"
              data-testid="open-country-filter-btn"
              onClick={() => openManagerTab('groups')}
              className={`min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border text-xs font-bold transition-colors cursor-pointer ${
                hiddenGroupsCount > 0
                  ? 'bg-[#0099FF]/15 border-[#0099FF]/45 text-sky-100 hover:bg-[#0099FF]/25'
                  : 'bg-[#0B111E] border-white/12 text-white hover:bg-white/10'
              }`}
            >
              <Filter className="w-4 h-4 text-[#0099FF]" />
              <span>Filtrar países y grupos</span>
              {hiddenGroupsCount > 0 && (
                <span className="font-mono text-[11px] text-[#0099FF] tabular-nums">
                  · {hiddenGroupsCount} ocultos
                </span>
              )}
            </button>

            {!showPreviewBanner && previewChannel && viewMode !== 'multi2' && viewMode !== 'multi4' && (
              <button
                type="button"
                onClick={() => setShowPreviewBanner(true)}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0B111E] border border-white/12 text-xs font-semibold text-slate-200 hover:text-white cursor-pointer"
              >
                <Tv className="w-4 h-4 text-[#0099FF]" />
                <span>Mostrar visor</span>
              </button>
            )}
          </div>

          {/* Right: Playlist switcher + View Mode Switcher (Movistar+ / Guía EPG / Multipantalla) */}
          <div className="flex flex-wrap items-center gap-2">
            {activeIptvPlaylists.length > 1 && (
              <select
                aria-label="Seleccionar lista IPTV"
                value={selectedSourceId}
                onChange={(e) => {
                  setSelectedSourceId(e.target.value);
                  setSelectedCategory('ALL');
                }}
                className="min-h-[44px] bg-[#0B111E] border border-white/12 rounded-xl px-3 py-2 text-xs font-semibold text-white"
              >
                <option value="ALL">Todas las listas ({liveChannels.length})</option>
                {activeIptvPlaylists.map((pl) => (
                  <option key={pl.id} value={pl.id}>
                    {pl.name} ({pl.count})
                  </option>
                ))}
              </select>
            )}

            <div className="flex items-center gap-1 bg-[#0B111E] p-1 rounded-xl border border-white/10">
              <button
                type="button"
                onClick={() => setViewMode('movistar')}
                className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  viewMode === 'movistar'
                    ? 'bg-[#0099FF] text-[#060910]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>En Directo</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('epg')}
                className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  viewMode === 'epg'
                    ? 'bg-[#0099FF] text-[#060910]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span>Guía TV</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('multi2')}
                title="Multipantalla 2 canales"
                className={`min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  viewMode === 'multi2'
                    ? 'bg-[#0099FF] text-[#060910]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Grid2x2 className="w-3.5 h-3.5" />
                <span>2×</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('multi4')}
                title="Multipantalla 4 canales"
                className={`min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  viewMode === 'multi4'
                    ? 'bg-[#0099FF] text-[#060910]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <span>4×</span>
              </button>
            </div>

            {onOpenAddPlaylist && (
              <button
                type="button"
                onClick={onOpenAddPlaylist}
                aria-label="Añadir lista IPTV"
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/12 border border-white/10 text-xs font-semibold text-white cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span className="hidden sm:inline">Lista IPTV</span>
              </button>
            )}
          </div>
        </section>

        {/* ================= MOVISTAR PLUS+ HORIZONTAL FAVORITES & GROUPS RIBBON (MOBILE + DESKTOP) ================= */}
        {viewMode !== 'multi2' && viewMode !== 'multi4' && (
          <section aria-label="Favoritos y categorías de TV" className="relative flex items-center gap-2">
            <button
              type="button"
              onClick={() => scrollCategories(-320)}
              aria-label="Desplazar categorías a la izquierda"
              className="hidden md:flex min-h-[40px] min-w-[36px] items-center justify-center rounded-xl bg-[#0B111E] border border-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div
              ref={categoryStripRef}
              className="flex-1 flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5"
            >
              {/* All Channels */}
              <button
                type="button"
                onClick={() => setSelectedCategory('ALL')}
                className={`min-h-[42px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-colors shrink-0 cursor-pointer border ${
                  selectedCategory === 'ALL'
                    ? 'bg-[#0099FF] border-[#0099FF] text-[#060910]'
                    : 'bg-[#0B111E] border-white/10 text-slate-200 hover:border-white/25'
                }`}
              >
                Todos · <span className="font-mono tabular-nums">{sourceScopedChannels.length}</span>
              </button>

              {/* Favorites Lists (Always visible on both Mobile & Desktop!) */}
              {favListsWithCounts.map((fav) => {
                const key = `FAV:${fav.id}`;
                const active = selectedCategory === key;
                return (
                  <button
                    key={fav.id}
                    type="button"
                    data-testid={`fav-tab-${fav.id}`}
                    onClick={() => setSelectedCategory(key)}
                    className={`min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-colors shrink-0 cursor-pointer border ${
                      active
                        ? 'bg-amber-400 border-amber-400 text-[#060910]'
                        : 'bg-[#0B111E] border-amber-400/30 text-amber-200 hover:bg-amber-500/15'
                    }`}
                  >
                    <Star className={`w-3.5 h-3.5 ${active ? 'fill-current' : 'fill-amber-400 text-amber-400'}`} />
                    <span>{fav.name}</span>
                    <span className="font-mono tabular-nums opacity-80">{fav.activeCount}</span>
                  </button>
                );
              })}

              {/* Manage Favorites quick trigger */}
              <button
                type="button"
                onClick={() => openManagerTab('favorites')}
                title="Crear o gestionar listas de favoritos"
                className="min-h-[42px] inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#0B111E] border border-dashed border-white/20 text-xs font-medium text-slate-400 hover:text-white hover:border-white/35 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Lista fav.</span>
              </button>

              <div className="w-px h-6 bg-white/10 shrink-0 mx-0.5" aria-hidden="true" />

              {/* Visible Channel Groups */}
              {visibleGroups.map((g) => {
                const active = selectedCategory === g.name;
                return (
                  <button
                    key={g.key}
                    type="button"
                    onClick={() => setSelectedCategory(g.name)}
                    className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors shrink-0 cursor-pointer border ${
                      active
                        ? 'bg-white border-white text-[#060910]'
                        : 'bg-[#0B111E] border-white/[0.08] text-slate-300 hover:text-white hover:border-white/20'
                    }`}
                  >
                    <span>{g.name}</span>
                    <span className={`ml-1.5 font-mono text-[11px] tabular-nums ${active ? 'text-[#060910]/70' : 'text-slate-500'}`}>
                      {g.count}
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => scrollCategories(320)}
              aria-label="Desplazar categorías a la derecha"
              className="hidden md:flex min-h-[40px] min-w-[36px] items-center justify-center rounded-xl bg-[#0B111E] border border-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </section>
        )}

        {/* ================= VIEW 1: MOVISTAR PLUS+ VISUAL CHANNEL DIAL GRID (DEFAULT) ================= */}
        {viewMode === 'movistar' && (
          <section aria-label="Canales en directo estilo Movistar Plus+" className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span className="font-display text-base font-bold text-white">
                  {selectedCategory === 'ALL'
                    ? 'Ahora en directo'
                    : selectedCategory.startsWith('FAV:')
                      ? state.favoriteChannelLists.find((f) => `FAV:${f.id}` === selectedCategory)?.name || 'Favoritos'
                      : selectedCategory}
                </span>
                <span>·</span>
                <span className="font-mono tabular-nums">{filteredChannels.length} canales</span>
              </div>

              <button
                type="button"
                onClick={() => openManagerTab('channels')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Editar canales</span>
              </button>
            </div>

            {filteredChannels.length === 0 ? (
              <div className="rounded-2xl bg-[#0B111E] border border-white/[0.08] p-10 text-center space-y-3">
                <Tv className="w-9 h-9 text-slate-500 mx-auto" />
                <div className="font-display text-base font-bold text-white">
                  {selectedCategory.startsWith('FAV:')
                    ? 'Aún no tienes canales en esta lista de Favoritos'
                    : 'No hay canales con este filtro'}
                </div>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  {selectedCategory.startsWith('FAV:')
                    ? 'Pulsa el icono de estrella ★ en cualquier canal para guardarlo aquí al instante.'
                    : 'Prueba otra búsqueda, cambia de categoría o revisa los grupos ocultos en Filtrar países y grupos.'}
                </p>
                <div className="flex items-center justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCategory('ALL');
                      setSearchQuery('');
                    }}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0099FF] text-[#060910] text-xs font-bold cursor-pointer"
                  >
                    Ver todos los canales
                  </button>
                  {hiddenGroupsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => openManagerTab('groups')}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-white/10 text-white text-xs font-semibold cursor-pointer"
                    >
                      Revisar grupos ocultos ({hiddenGroupsCount})
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                  {pagedGridChannels.map((ch) => {
                    const isSelected = previewChannel?.id === ch.id;
                    const isFav = allFavoriteChannelIds.has(ch.id);
                    const { current } = getCurrentAndNext(ch);
                    const pct = current
                      ? Math.min(100, Math.max(4, Math.round(((nowMs - current.startTime) / Math.max(1, current.endTime - current.startTime)) * 100)))
                      : 0;

                    return (
                      <div
                        key={ch.id}
                        role="button"
                        tabIndex={0}
                        data-focusable="true"
                        onClick={() => handleSelectChannel(ch, isMobile)}
                        onDoubleClick={() => handleSelectChannel(ch, true)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectChannel(ch, true);
                          }
                        }}
                        className={`group relative rounded-2xl p-3.5 transition-all cursor-pointer border flex flex-col justify-between gap-3 ${
                          isSelected
                            ? 'bg-[#101C33] border-[#0099FF] shadow-lg shadow-[#0099FF]/15'
                            : 'bg-[#0B111E] border-white/[0.08] hover:border-white/25 hover:bg-[#0F172A]'
                        }`}
                      >
                        {/* Top Row: Dial + Channel Logo + Name + Favorite Star */}
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="flex flex-col items-center justify-center w-9 shrink-0">
                            <span
                              className={`font-mono text-sm font-bold tabular-nums ${
                                isSelected ? 'text-[#0099FF]' : 'text-slate-400'
                              }`}
                            >
                              {String(ch.effectiveNumber).padStart(2, '0')}
                            </span>
                          </div>

                          <ChannelLogo
                            name={ch.effectiveName}
                            logo={ch.logo}
                            color={ch.logoColor}
                            size="md"
                          />

                          <div className="flex-1 min-w-0">
                            <div className="font-display text-sm font-bold text-white truncate">
                              {ch.effectiveName}
                            </div>
                            <div className="text-[11px] text-slate-400 truncate mt-0.5">
                              {ch.effectiveGroup} · <span className="font-mono">{ch.quality}</span>
                            </div>
                          </div>

                          {/* 1-Tap Favorite Star (44x44 touch hitbox) */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFavoriteChannel(ch.id, primaryFavList?.id);
                            }}
                            aria-label={isFav ? `Quitar ${ch.effectiveName} de favoritos` : `Guardar ${ch.effectiveName} en favoritos`}
                            className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl transition-colors cursor-pointer shrink-0 ${
                              isFav
                                ? 'text-amber-400 bg-amber-500/15 hover:bg-amber-500/25'
                                : 'text-slate-500 hover:text-amber-300 hover:bg-white/[0.06]'
                            }`}
                          >
                            <Star className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                          </button>
                        </div>

                        {/* Middle/Bottom: Live Program + Movistar+ Azure Progress Bar + Quick Play */}
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-slate-200 font-medium truncate">
                              {current ? current.title : 'Emisión en directo'}
                            </span>
                            {current ? (
                              <span className="font-mono text-[10px] text-slate-400 tabular-nums shrink-0">
                                {formatClockTime(current.startTime)}–{formatClockTime(current.endTime)}
                              </span>
                            ) : (
                              <span className="text-[10px] font-bold text-[#0099FF] shrink-0">
                                DIRECTO
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2.5">
                            <div className="flex-1 h-1 rounded-full bg-white/10 overflow-hidden">
                              <div
                                className="h-full bg-[#0099FF] rounded-full"
                                style={{ width: `${current ? pct : isSelected ? 100 : 35}%` }}
                              />
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectChannel(ch, true);
                              }}
                              aria-label={`Ver ${ch.effectiveName} en pantalla completa`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0099FF]/15 hover:bg-[#0099FF] text-[#38BDF8] hover:text-[#060910] text-[11px] font-bold transition-colors cursor-pointer shrink-0"
                            >
                              <Play className="w-3 h-3 fill-current" />
                              <span>Ver</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {visibleGridCount < filteredChannels.length && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      onClick={() => setVisibleGridCount((c) => c + GRID_PAGE_SIZE)}
                      className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[#0B111E] hover:bg-[#131F36] border border-white/15 text-xs font-bold text-white transition-colors cursor-pointer"
                    >
                      Mostrar más canales ({filteredChannels.length - visibleGridCount} restantes)
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {/* ================= VIEW 2: GUÍA TV (MOVISTAR+ HORIZONTAL EPG TIMELINE) ================= */}
        {viewMode === 'epg' && (
          <section
            aria-label="Guía de programación EPG"
            className="rounded-2xl bg-[#0B111E] border border-white/[0.08] overflow-hidden"
          >
            {/* Timeline Header */}
            <div className="flex border-b border-white/[0.08] bg-[#080D18]">
              <div className="w-44 sm:w-64 shrink-0 px-4 py-3 text-xs font-semibold text-slate-400 border-r border-white/[0.08] flex items-center justify-between">
                <span>Canal</span>
                <span className="font-mono text-[11px] tabular-nums text-[#0099FF]">
                  {filteredChannels.length}
                </span>
              </div>
              <div
                className="flex-1 overflow-hidden relative"
                style={{ height: 42 }}
              >
                <div
                  className="relative h-full"
                  style={{
                    width: TOTAL_TIMELINE_PX,
                    transform: `translateX(-${timelineScrollLeft}px)`,
                  }}
                >
                  {timeTicks.map((t) => {
                    const leftPx = ((t - timelineStartMs) / 60_000) * PX_PER_MIN;
                    return (
                      <div
                        key={t}
                        className="absolute top-0 bottom-0 border-l border-white/[0.07] pl-2 flex items-center text-[11px] font-mono text-slate-400 tabular-nums"
                        style={{ left: leftPx }}
                      >
                        {formatClockTime(t)}
                      </div>
                    );
                  })}
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-[#0099FF]"
                    style={{ left: nowOffsetPx }}
                  />
                </div>
              </div>
            </div>

            {/* Virtualized EPG Rows */}
            <div
              ref={epgScrollRef}
              className="max-h-[560px] overflow-y-auto"
            >
              {epgPadTop > 0 && <div style={{ height: `${epgPadTop}px` }} aria-hidden="true" />}
              <div className="divide-y divide-white/[0.06]">
                {windowedEpgChannels.map((ch) => {
                  const progs = getChannelPrograms(ch);
                  const isSelected = previewChannel?.id === ch.id;
                  const isFav = allFavoriteChannelIds.has(ch.id);

                  return (
                    <div
                      key={ch.id}
                      className={`flex h-[72px] transition-colors ${
                        isSelected ? 'bg-[#101C33]' : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      {/* Channel Sticky Column */}
                      <div
                        onClick={() => handleSelectChannel(ch, isMobile)}
                        onDoubleClick={() => handleSelectChannel(ch, true)}
                        className="w-44 sm:w-64 shrink-0 px-3 flex items-center gap-2.5 border-r border-white/[0.08] cursor-pointer"
                      >
                        <span className="font-mono text-xs font-bold text-slate-400 w-6 text-right tabular-nums shrink-0">
                          {ch.effectiveNumber}
                        </span>
                        <ChannelLogo
                          name={ch.effectiveName}
                          logo={ch.logo}
                          color={ch.logoColor}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold text-white truncate">{ch.effectiveName}</div>
                          <div className="text-[10px] text-slate-400 truncate">{ch.effectiveGroup}</div>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFavoriteChannel(ch.id, primaryFavList?.id);
                          }}
                          aria-label={`Favorito ${ch.effectiveName}`}
                          className={`p-1.5 rounded-lg cursor-pointer shrink-0 ${
                            isFav ? 'text-amber-400' : 'text-slate-600 hover:text-amber-300'
                          }`}
                        >
                          <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
                        </button>
                      </div>

                      {/* Horizontal Program Cells */}
                      <div
                        ref={ch.id === windowedEpgChannels[0]?.id ? timelineScrollRef : undefined}
                        onScroll={(e) => setTimelineScrollLeft(e.currentTarget.scrollLeft)}
                        className="flex-1 overflow-x-auto no-scrollbar relative"
                      >
                        <div
                          className="relative h-full"
                          style={{ width: TOTAL_TIMELINE_PX }}
                        >
                          {progs.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => handleSelectChannel(ch, true)}
                              className="absolute inset-y-1.5 left-1.5 right-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] px-3 text-left flex items-center justify-between cursor-pointer"
                            >
                              <span className="text-xs font-medium text-slate-300 truncate">
                                Emisión en directo · {ch.effectiveName}
                              </span>
                              <span className="text-[11px] font-bold text-[#0099FF]">Ver ahora</span>
                            </button>
                          ) : (
                            progs.map((p) => {
                              const startMin = (p.startTime - timelineStartMs) / 60_000;
                              const durMin = Math.max(15, (p.endTime - p.startTime) / 60_000);
                              const leftPx = startMin * PX_PER_MIN;
                              const widthPx = durMin * PX_PER_MIN - 4;
                              if (leftPx + widthPx < 0 || leftPx > TOTAL_TIMELINE_PX) return null;
                              const isNow = p.startTime <= nowMs && p.endTime > nowMs;

                              return (
                                <button
                                  key={p.id}
                                  type="button"
                                  onClick={() => handleSelectChannel(ch, true)}
                                  style={{
                                    left: Math.max(2, leftPx),
                                    width: Math.max(72, widthPx),
                                  }}
                                  className={`absolute inset-y-1.5 rounded-xl px-3 py-1.5 text-left transition-colors overflow-hidden cursor-pointer border ${
                                    isNow
                                      ? 'bg-[#0099FF]/18 border-[#0099FF]/50 text-white'
                                      : 'bg-white/[0.04] border-white/[0.06] text-slate-300 hover:bg-white/[0.08]'
                                  }`}
                                >
                                  <div className="text-xs font-semibold truncate">{p.title}</div>
                                  <div className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">
                                    {formatClockTime(p.startTime)} – {formatClockTime(p.endTime)}
                                  </div>
                                </button>
                              );
                            })
                          )}
                          <div
                            className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[#0099FF]/80"
                            style={{ left: nowOffsetPx }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              {epgPadBottom > 0 && <div style={{ height: `${epgPadBottom}px` }} aria-hidden="true" />}
            </div>
          </section>
        )}

        {/* ================= VIEW 3: MULTIPANTALLA (2× / 4×) ================= */}
        {(viewMode === 'multi2' || viewMode === 'multi4') && (
          <section
            aria-label="Multipantalla en directo"
            className={`grid gap-3 ${
              viewMode === 'multi2' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1 md:grid-cols-2'
            }`}
          >
            {resolvedMultiChannels.map((ch, idx) => {
              const isAudioActive = activeAudioSlot === idx;
              return (
                <div
                  key={`${ch.id}-${idx}`}
                  onClick={() => setActiveAudioSlot(idx)}
                  className={`relative aspect-video rounded-2xl overflow-hidden bg-black border-2 transition-colors cursor-pointer ${
                    isAudioActive ? 'border-[#0099FF]' : 'border-white/10'
                  }`}
                >
                  <HlsVideo
                    src={ch.streamUrl}
                    format={ch.format}
                    autoPlay
                    muted={!isAudioActive}
                    loop
                    aspectMode="cover"
                  />
                  <div className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/90 via-black/45 to-transparent flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-xs font-bold text-[#0099FF] tabular-nums">
                        {String(ch.effectiveNumber).padStart(2, '0')}
                      </span>
                      <span className="text-xs font-bold text-white truncate">{ch.effectiveName}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setChangingSlotIdx(idx);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-[11px] font-semibold text-white cursor-pointer"
                      >
                        Cambiar
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenFullscreen(ch);
                        }}
                        aria-label={`Abrir ${ch.effectiveName} en pantalla completa`}
                        className="p-1.5 rounded-lg bg-[#0099FF] text-[#060910] cursor-pointer"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </section>
        )}

        {/* Slot Picker Modal for Multiview */}
        {changingSlotIdx !== null && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setChangingSlotIdx(null);
            }}
          >
            <div className="w-full max-w-md bg-[#0B111E] border border-white/15 rounded-2xl p-4 max-h-[80vh] flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-bold text-white">
                  Elegir canal para Pantalla {changingSlotIdx + 1}
                </h3>
                <button
                  type="button"
                  onClick={() => setChangingSlotIdx(null)}
                  className="text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  Cerrar
                </button>
              </div>
              <div className="overflow-y-auto space-y-1.5">
                {filteredChannels.slice(0, 120).map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      setMultiSlots((prev) => {
                        const next = [...prev];
                        next[changingSlotIdx] = ch.id;
                        return next;
                      });
                      setChangingSlotIdx(null);
                    }}
                    className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-white/[0.04] hover:bg-[#0099FF]/20 text-left cursor-pointer"
                  >
                    <span className="font-mono text-xs text-[#0099FF] w-7 tabular-nums">
                      {ch.effectiveNumber}
                    </span>
                    <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />
                    <span className="text-xs font-semibold text-white truncate">{ch.effectiveName}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* TiviMate-Style Country, Group, Channel & Favorites Manager Modal */}
      {showManager && (
        <ChannelManagerModal
          initialTab={managerInitialTab}
          onClose={() => setShowManager(false)}
        />
      )}
    </div>
  );
};
