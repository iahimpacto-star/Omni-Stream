import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Compass,
  Film,
  Filter,
  Grid2x2,
  LayoutGrid,
  List,
  Maximize2,
  Music,
  Newspaper,
  Play,
  Plus,
  Radio,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Star,
  Trophy,
  Tv,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { usePlatform } from '../context/PlatformContext';
import { useContainerVirtualizer } from '../hooks/useVirtualizer';
import type { EpgProgram, LiveChannel } from '../types/media';
import {
  formatClockTime,
  getTvGroupCategoryKind,
  type ResolvedChannel,
  type TvGroupIconKind,
} from '../utils/mediaParsers';
import { ChannelManagerModal } from './ChannelManagerModal';
import { HlsVideo } from './HlsVideo';
import { ChannelLogo } from './MediaArtwork';
import {
  getChannelBrandFallback,
  resolveChannelLogoCandidates,
} from '../utils/channelLogoResolver';

interface LiveTvViewProps {
  onOpenFullscreen: (channel: LiveChannel) => void;
  initialMode?: 'epg' | 'multi2' | 'multi4';
  initialChannelId?: string;
  initialSourceId?: string;
  onOpenAddPlaylist?: () => void;
  onOpenGroupFilters?: () => void;
  onRequestPinUnlock?: (action: () => void, reason?: string) => void;
}

type ViewMode = 'movistar' | 'epg' | 'multi2' | 'multi4';

const PX_PER_MIN = 3.5;
const TOTAL_TIMELINE_HOURS = 8;
const TOTAL_TIMELINE_PX = TOTAL_TIMELINE_HOURS * 60 * PX_PER_MIN;
const GRID_PAGE_SIZE = 60;
const ROW_GROUPS_PAGE_SIZE = 12;
const MAX_CARDS_PER_ROW = 18;

const GROUP_ICON_STYLES: Record<
  TvGroupIconKind,
  {
    icon: React.ComponentType<{ className?: string }>;
    tintBg: string;
    tintText: string;
  }
> = {
  sports: { icon: Trophy, tintBg: 'bg-emerald-500/15', tintText: 'text-emerald-300' },
  movies: { icon: Film, tintBg: 'bg-amber-500/15', tintText: 'text-amber-300' },
  series: { icon: Clapperboard, tintBg: 'bg-violet-500/15', tintText: 'text-violet-300' },
  kids: { icon: Smile, tintBg: 'bg-pink-500/15', tintText: 'text-pink-300' },
  news: { icon: Newspaper, tintBg: 'bg-sky-500/15', tintText: 'text-sky-300' },
  docs: { icon: Compass, tintBg: 'bg-teal-500/15', tintText: 'text-teal-300' },
  music: { icon: Music, tintBg: 'bg-fuchsia-500/15', tintText: 'text-fuchsia-300' },
  tdt: { icon: Radio, tintBg: 'bg-cyan-500/15', tintText: 'text-cyan-300' },
  movistar: { icon: Sparkles, tintBg: 'bg-[#0099FF]/20', tintText: 'text-[#38BDF8]' },
  adult: { icon: ShieldAlert, tintBg: 'bg-rose-500/15', tintText: 'text-rose-300' },
  general: { icon: Tv, tintBg: 'bg-slate-500/15', tintText: 'text-slate-200' },
};

function getGroupVisual(groupName: string) {
  const kind = getTvGroupCategoryKind(groupName);
  return GROUP_ICON_STYLES[kind] || GROUP_ICON_STYLES.general;
}

function getChannelInitials(name: string): string {
  const cleaned = name
    .replace(/\[.*?\]|\(.*?\)/g, '')
    .replace(/\b(FHD|UHD|4K|HD|SD|HEVC|ES|ESPAÑA)\b/gi, '')
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return name.slice(0, 2).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase();
}

/**
 * Large, centered TiviMate / Movistar Plus+ style channel logo inside a 16:9 broadcast stage.
 * Automatically tries the playlist logo, then verified official channel logos (Cuatro, La 1,
 * Antena 3, Telecinco, laSexta, Movistar+, DAZN, etc.) with referrerPolicy="no-referrer",
 * and falls back cleanly to a recognizable branded broadcast emblem.
 */
const ChannelStageLogo: React.FC<{ name: string; logo?: string; color: string }> = React.memo(
  ({ name, logo, color }) => {
    const candidates = useMemo(
      () => resolveChannelLogoCandidates(name, logo),
      [name, logo]
    );
    const [candidateIdx, setCandidateIdx] = useState(0);

    useEffect(() => {
      setCandidateIdx(0);
    }, [name, logo]);

    const activeUrl = candidates[candidateIdx];
    const brand = useMemo(() => getChannelBrandFallback(name), [name]);

    if (activeUrl) {
      return (
        <img
          src={activeUrl}
          alt={name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setCandidateIdx((idx) => idx + 1)}
          className="max-w-[66%] max-h-[58%] object-contain drop-shadow-[0_6px_18px_rgba(0,0,0,0.65)] transition-transform duration-300 group-hover:scale-105 select-none"
        />
      );
    }

    const bgAccent = brand?.bg || color;
    const ringAccent = brand?.accent || color;
    const label = brand?.label || getChannelInitials(name);

    return (
      <div
        className="min-w-[74px] max-w-[78%] h-16 sm:h-20 px-4 rounded-2xl flex items-center justify-center font-display font-extrabold text-lg sm:text-2xl tracking-tight text-white shadow-xl border select-none"
        style={{
          background: `linear-gradient(135deg, ${bgAccent}CC 0%, #0B1222 100%)`,
          borderColor: `${ringAccent}66`,
        }}
      >
        <span className="truncate">{label}</span>
      </div>
    );
  }
);

interface MovistarChannelCardProps {
  channel: ResolvedChannel;
  currentProgram?: EpgProgram;
  progressPct: number;
  isFavorite: boolean;
  isLastWatched: boolean;
  onPlay: (channel: ResolvedChannel) => void;
  onToggleFavorite: (channelId: string) => void;
  compact?: boolean;
}

const MovistarChannelCard: React.FC<MovistarChannelCardProps> = React.memo(
  ({
    channel,
    currentProgram,
    progressPct,
    isFavorite,
    isLastWatched,
    onPlay,
    onToggleFavorite,
    compact = false,
  }) => {
    return (
      <div
        role="button"
        tabIndex={0}
        data-focusable="true"
        onClick={() => onPlay(channel)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onPlay(channel);
          }
        }}
        className={`group flex flex-col rounded-2xl overflow-hidden bg-[#0C1322] border transition-all duration-200 cursor-pointer text-left focus:outline-none focus:ring-2 focus:ring-[#0099FF] ${
          isLastWatched
            ? 'border-[#0099FF]/70 shadow-lg shadow-[#0099FF]/10'
            : 'border-white/[0.08] hover:border-white/25 hover:bg-[#111B30]'
        } ${compact ? 'w-[220px] sm:w-[258px] shrink-0 snap-start' : 'w-full'}`}
      >
        {/* 16:9 Visual Broadcast Stage with Centered Channel Logo */}
        <div
          className="relative aspect-video w-full flex items-center justify-center overflow-hidden bg-[#080E1B]"
          style={{
            background: `radial-gradient(circle at 50% 42%, ${channel.logoColor}28 0%, #0A1222 58%, #060A13 100%)`,
          }}
        >
          <ChannelStageLogo
            name={channel.effectiveName}
            logo={channel.logo}
            color={channel.logoColor}
          />

          {/* Top-left crisp Dial number */}
          <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#060A13]/80 backdrop-blur-sm border border-white/10">
            <span className="font-mono text-[11px] font-bold text-[#38BDF8] tabular-nums">
              {String(channel.effectiveNumber).padStart(2, '0')}
            </span>
            {channel.quality && channel.quality !== 'Desconocida' && (
              <>
                <span className="text-slate-600 text-[10px]">·</span>
                <span className="font-mono text-[10px] font-semibold text-slate-300">
                  {channel.quality}
                </span>
              </>
            )}
          </div>

          {/* Top-right 1-tap Favorite Star (≥40px touch target) */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(channel.id);
            }}
            aria-label={
              isFavorite
                ? `Quitar ${channel.effectiveName} de favoritos`
                : `Guardar ${channel.effectiveName} en favoritos`
            }
            className={`absolute top-1.5 right-1.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
              isFavorite
                ? 'bg-amber-400/20 text-amber-300 hover:bg-amber-400/30'
                : 'bg-[#060A13]/55 text-slate-400 hover:text-amber-300 hover:bg-[#060A13]/85'
            }`}
          >
            <Star className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
          </button>

          {/* Subtle Hover Play Overlay */}
          <div className="absolute inset-0 bg-[#060A13]/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center pointer-events-none">
            <div className="w-12 h-12 rounded-full bg-[#0099FF] text-[#060A13] flex items-center justify-center shadow-2xl">
              <Play className="w-5 h-5 fill-current ml-0.5" />
            </div>
          </div>

          {/* Flush Movistar Plus+ Azure Live Progress Bar */}
          <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/15">
            <div
              className="h-full bg-[#0099FF]"
              style={{ width: `${currentProgram ? progressPct : isLastWatched ? 100 : 28}%` }}
            />
          </div>
        </div>

        {/* Clean 2-Line Broadcast Footer */}
        <div className="px-3.5 py-2.5 space-y-0.5">
          <div className="font-display text-sm font-bold text-white truncate">
            {currentProgram ? currentProgram.title : channel.effectiveName}
          </div>
          <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
            <span className="truncate">
              {currentProgram ? channel.effectiveName : channel.effectiveGroup}
            </span>
            {currentProgram ? (
              <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                {formatClockTime(currentProgram.startTime)}–{formatClockTime(currentProgram.endTime)}
              </span>
            ) : (
              <span className="text-[10px] font-bold tracking-wider uppercase text-[#38BDF8] shrink-0">
                DIRECTO
              </span>
            )}
          </div>
        </div>
      </div>
    );
  }
);

interface GroupRowSectionProps {
  title: string;
  count: number;
  channels: ResolvedChannel[];
  iconElement: React.ReactNode;
  iconBgClass: string;
  onSeeAll: () => void;
  getCurrentProgram: (ch: LiveChannel) => { current?: EpgProgram; pct: number };
  allFavoriteChannelIds: ReadonlySet<string>;
  lastChannelId?: string;
  onPlay: (ch: ResolvedChannel) => void;
  onToggleFavorite: (channelId: string) => void;
}

const MovistarGroupRow: React.FC<GroupRowSectionProps> = React.memo(
  ({
    title,
    count,
    channels,
    iconElement,
    iconBgClass,
    onSeeAll,
    getCurrentProgram,
    allFavoriteChannelIds,
    lastChannelId,
    onPlay,
    onToggleFavorite,
  }) => {
    const rowRef = useRef<HTMLDivElement | null>(null);

    const scrollRow = (delta: number) => {
      rowRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
    };

    return (
      <section className="space-y-3" aria-label={title}>
        {/* Group Header with Icon + Name + Count + Ver todos */}
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onSeeAll}
            className="flex items-center gap-3 min-w-0 group/hdr text-left cursor-pointer"
          >
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center border border-white/10 shrink-0 ${iconBgClass}`}
            >
              {iconElement}
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-extrabold text-white group-hover/hdr:text-[#38BDF8] transition-colors truncate">
                {title}
              </h2>
              <div className="text-xs text-slate-400 font-mono tabular-nums">
                {count.toLocaleString('es-ES')} {count === 1 ? 'canal' : 'canales'}
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => scrollRow(-560)}
              aria-label={`Desplazar ${title} a la izquierda`}
              className="hidden md:flex min-h-[36px] min-w-[36px] items-center justify-center rounded-xl bg-[#0C1322] border border-white/10 text-slate-400 hover:text-white cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollRow(560)}
              aria-label={`Desplazar ${title} a la derecha`}
              className="hidden md:flex min-h-[36px] min-w-[36px] items-center justify-center rounded-xl bg-[#0C1322] border border-white/10 text-slate-400 hover:text-white cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onSeeAll}
              className="min-h-[36px] inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/[0.05] hover:bg-[#0099FF]/20 border border-white/10 text-xs font-semibold text-slate-200 hover:text-white transition-colors cursor-pointer"
            >
              <span>Ver todos</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Horizontal Visual Row of 16:9 Broadcast Channel Cards */}
        <div
          ref={rowRef}
          className="flex items-stretch gap-3 sm:gap-3.5 overflow-x-auto no-scrollbar pb-1 snap-x snap-mandatory"
        >
          {channels.slice(0, MAX_CARDS_PER_ROW).map((ch) => {
            const { current, pct } = getCurrentProgram(ch);
            return (
              <MovistarChannelCard
                key={ch.id}
                channel={ch}
                currentProgram={current}
                progressPct={pct}
                isFavorite={allFavoriteChannelIds.has(ch.id)}
                isLastWatched={lastChannelId === ch.id}
                onPlay={onPlay}
                onToggleFavorite={onToggleFavorite}
                compact
              />
            );
          })}

          {count > MAX_CARDS_PER_ROW && (
            <button
              type="button"
              onClick={onSeeAll}
              className="w-[156px] shrink-0 snap-start rounded-2xl bg-[#0C1322] hover:bg-[#131F36] border border-white/10 hover:border-[#0099FF]/50 flex flex-col items-center justify-center gap-2 p-4 text-center transition-colors cursor-pointer"
            >
              <div className="w-11 h-11 rounded-full bg-[#0099FF]/15 text-[#38BDF8] flex items-center justify-center">
                <ChevronRight className="w-5 h-5" />
              </div>
              <span className="font-display text-xs font-bold text-white">
                Ver +{count - MAX_CARDS_PER_ROW}
              </span>
              <span className="text-[11px] text-slate-400">en {title}</span>
            </button>
          )}
        </div>
      </section>
    );
  }
);

export const LiveTvView: React.FC<LiveTvViewProps> = ({
  onOpenFullscreen,
  initialMode = 'epg',
  initialChannelId,
  initialSourceId,
  onOpenAddPlaylist,
  onOpenGroupFilters,
  onRequestPinUnlock,
}) => {
  const {
    state,
    liveChannels,
    allGroups,
    epgByChannel,
    recordChannelWatch,
    toggleFavoriteChannel,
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
  const [visibleRowGroupsCount, setVisibleRowGroupsCount] = useState(ROW_GROUPS_PAGE_SIZE);
  const [showManager, setShowManager] = useState(false);
  const [managerInitialTab, setManagerInitialTab] = useState<'groups' | 'channels' | 'favorites' | 'playlists'>('favorites');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [timelineScrollLeft, setTimelineScrollLeft] = useState(0);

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

  useEffect(() => {
    setVisibleGridCount(GRID_PAGE_SIZE);
    setVisibleRowGroupsCount(ROW_GROUPS_PAGE_SIZE);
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

  const channelsByGroupMap = useMemo(() => {
    const map = new Map<string, ResolvedChannel[]>();
    for (const ch of sourceScopedChannels) {
      const list = map.get(ch.effectiveGroup);
      if (list) list.push(ch);
      else map.set(ch.effectiveGroup, [ch]);
    }
    return map;
  }, [sourceScopedChannels]);

  const hiddenGroupsCount = useMemo(() => allGroups.filter((g) => g.hidden).length, [allGroups]);

  const visibleGroups = useMemo(() => {
    return allGroups
      .filter((g) => {
        if (g.hidden) return false;
        const countInSource = channelsByGroupMap.get(g.name)?.length || 0;
        if (countInSource === 0) return false;
        return true;
      })
      .map((g) => ({
        ...g,
        count: channelsByGroupMap.get(g.name)?.length || 0,
      }));
  }, [allGroups, channelsByGroupMap]);

  // Ensure selectedCategory stays valid if a group gets hidden from Settings
  useEffect(() => {
    if (
      selectedCategory !== 'ALL' &&
      !selectedCategory.startsWith('FAV:') &&
      !visibleGroups.some((g) => g.name === selectedCategory)
    ) {
      setSelectedCategory('ALL');
    }
  }, [selectedCategory, visibleGroups]);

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

  const allFavoriteChannels = useMemo(
    () => sourceScopedChannels.filter((c) => allFavoriteChannelIds.has(c.id)),
    [sourceScopedChannels, allFavoriteChannelIds]
  );

  const lastWatchedChannel = useMemo(() => {
    if (!state.lastChannelId) return undefined;
    return sourceScopedChannels.find((c) => c.id === state.lastChannelId);
  }, [sourceScopedChannels, state.lastChannelId]);

  const filteredChannels = useMemo(() => {
    let base = sourceScopedChannels;

    if (selectedCategory.startsWith('FAV:')) {
      const favId = selectedCategory.slice(4);
      const favList = state.favoriteChannelLists.find((f) => f.id === favId);
      const favSet = new Set(favList?.channelIds || []);
      base = base.filter((c) => favSet.has(c.id));
    } else if (selectedCategory !== 'ALL') {
      base = channelsByGroupMap.get(selectedCategory) || [];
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
  }, [
    sourceScopedChannels,
    selectedCategory,
    state.favoriteChannelLists,
    channelsByGroupMap,
    debouncedQuery,
    epgByChannel,
  ]);

  const getChannelPrograms = (ch: LiveChannel): EpgProgram[] =>
    epgByChannel.get(ch.epgId || '') || epgByChannel.get(ch.id) || [];

  const getCurrentProgramWithProgress = (ch: LiveChannel) => {
    const list = getChannelPrograms(ch);
    const current = list.find((p) => p.startTime <= nowMs && p.endTime > nowMs);
    if (!current) return { current: undefined, pct: 0 };
    const total = Math.max(1, current.endTime - current.startTime);
    const pct = Math.min(100, Math.max(4, Math.round(((nowMs - current.startTime) / total) * 100)));
    return { current, pct };
  };

  const handlePlayChannelDirect = (ch: ResolvedChannel) => {
    recordChannelWatch(ch.id);
    onOpenFullscreen(ch);
  };

  const handleToggleFav = (channelId: string) => {
    toggleFavoriteChannel(channelId, primaryFavList?.id);
  };

  const openManagerTab = (tab: 'groups' | 'channels' | 'favorites' | 'playlists') => {
    const launch = () => {
      setManagerInitialTab(tab);
      setShowManager(true);
    };
    if (onRequestPinUnlock) {
      onRequestPinUnlock(launch, 'Gestionar canales y favoritos');
    } else {
      launch();
    }
  };

  const handleOpenCountryFilter = () => {
    if (onOpenGroupFilters) {
      onOpenGroupFilters();
    } else {
      openManagerTab('groups');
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

  const showGroupedShowcase =
    viewMode === 'movistar' && selectedCategory === 'ALL' && !debouncedQuery && visibleGroups.length > 0;

  const selectedGroupHeaderVisual =
    selectedCategory !== 'ALL' && !selectedCategory.startsWith('FAV:')
      ? getGroupVisual(selectedCategory)
      : null;

  return (
    <div
      className={`min-h-screen bg-[#060A13] pb-24 sm:pb-16 ${isMobile ? 'pt-14' : 'pt-20'} ${
        isTv ? 'px-10' : 'px-3 sm:px-6 lg:px-10'
      }`}
    >
      <div className="max-w-[1600px] mx-auto space-y-6">
        {/* ================= MOVISTAR PLUS+ COMPACT HEADER & CONTROLS ================= */}
        <header className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            {/* Search Box */}
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar canal, dial o programa..."
                aria-label="Buscar canales de TV en directo"
                className="w-full min-h-[44px] bg-[#0C1322] border border-white/12 rounded-xl pl-10 pr-3.5 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#0099FF]"
              />
            </div>

            {/* Settings Country & Group Filter Shortcut */}
            <button
              type="button"
              data-testid="open-country-filter-btn"
              onClick={handleOpenCountryFilter}
              className={`min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border text-xs font-bold transition-colors cursor-pointer ${
                hiddenGroupsCount > 0
                  ? 'bg-[#0099FF]/15 border-[#0099FF]/45 text-sky-100 hover:bg-[#0099FF]/25'
                  : 'bg-[#0C1322] border-white/12 text-white hover:bg-white/10'
              }`}
            >
              <Filter className="w-4 h-4 text-[#0099FF]" />
              <span>Filtrar países y grupos</span>
              {hiddenGroupsCount > 0 && (
                <span className="font-mono text-[11px] text-[#38BDF8] tabular-nums">
                  · {hiddenGroupsCount} ocultos
                </span>
              )}
            </button>

            {/* Quick Resume Last Channel Strip (Compact, Non-Intrusive) */}
            {lastWatchedChannel && viewMode === 'movistar' && (
              <button
                type="button"
                onClick={() => handlePlayChannelDirect(lastWatchedChannel)}
                className="min-h-[44px] inline-flex items-center gap-2.5 pl-2.5 pr-3.5 py-1.5 rounded-xl bg-[#0C1322] hover:bg-[#131F36] border border-[#0099FF]/35 text-left transition-colors cursor-pointer max-w-xs"
              >
                <div className="w-7 h-7 rounded-lg bg-[#0099FF] text-[#060A13] flex items-center justify-center shrink-0">
                  <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#38BDF8]">
                    Último canal
                  </div>
                  <div className="text-xs font-bold text-white truncate">
                    {lastWatchedChannel.effectiveName}
                  </div>
                </div>
              </button>
            )}
          </div>

          {/* Right: Playlist Switcher + View Modes (Canales / Guía TV / 2× / 4×) */}
          <div className="flex flex-wrap items-center gap-2">
            {activeIptvPlaylists.length > 1 && (
              <select
                aria-label="Seleccionar lista IPTV"
                value={selectedSourceId}
                onChange={(e) => {
                  setSelectedSourceId(e.target.value);
                  setSelectedCategory('ALL');
                }}
                className="min-h-[44px] bg-[#0C1322] border border-white/12 rounded-xl px-3 py-2 text-xs font-semibold text-white"
              >
                <option value="ALL">Todas las listas ({liveChannels.length})</option>
                {activeIptvPlaylists.map((pl) => (
                  <option key={pl.id} value={pl.id}>
                    {pl.name} ({pl.count})
                  </option>
                ))}
              </select>
            )}

            <div className="flex items-center gap-1 bg-[#0C1322] p-1 rounded-xl border border-white/10">
              <button
                type="button"
                onClick={() => setViewMode('movistar')}
                className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  viewMode === 'movistar'
                    ? 'bg-[#0099FF] text-[#060A13]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Canales</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('epg')}
                className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  viewMode === 'epg'
                    ? 'bg-[#0099FF] text-[#060A13]'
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
                    ? 'bg-[#0099FF] text-[#060A13]'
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
                    ? 'bg-[#0099FF] text-[#060A13]'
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
        </header>

        {/* ================= MOVISTAR PLUS+ VISUAL GROUP ICON CARDS RAIL ================= */}
        {viewMode !== 'multi2' && viewMode !== 'multi4' && (
          <section aria-label="Grupos de TV con iconos" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-400">
                Categorías y favoritos · <span className="font-mono text-slate-300 tabular-nums">{visibleGroups.length}</span> grupos activos
              </div>
              <button
                type="button"
                onClick={() => openManagerTab('favorites')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Diales y listas fav.</span>
              </button>
            </div>

            <div className="relative flex items-center gap-2">
              <button
                type="button"
                onClick={() => scrollCategories(-400)}
                aria-label="Desplazar grupos a la izquierda"
                className="hidden md:flex min-h-[64px] min-w-[36px] items-center justify-center rounded-2xl bg-[#0C1322] border border-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div
                ref={categoryStripRef}
                className="flex-1 flex items-stretch gap-2.5 overflow-x-auto no-scrollbar py-0.5 snap-x"
              >
                {/* All Channels Tile */}
                <button
                  type="button"
                  onClick={() => setSelectedCategory('ALL')}
                  className={`min-h-[64px] min-w-[126px] px-3.5 py-2.5 rounded-2xl border flex items-center gap-3 text-left transition-all shrink-0 snap-start cursor-pointer ${
                    selectedCategory === 'ALL'
                      ? 'bg-[#0099FF] border-[#0099FF] text-[#060A13] shadow-lg shadow-[#0099FF]/20'
                      : 'bg-[#0C1322] border-white/[0.08] text-white hover:border-white/25 hover:bg-[#111B30]'
                  }`}
                >
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      selectedCategory === 'ALL'
                        ? 'bg-[#060A13]/15 text-[#060A13]'
                        : 'bg-[#0099FF]/15 text-[#38BDF8]'
                    }`}
                  >
                    <Tv className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-display text-xs font-extrabold truncate">Todos</div>
                    <div
                      className={`font-mono text-[11px] tabular-nums ${
                        selectedCategory === 'ALL' ? 'text-[#060A13]/75' : 'text-slate-400'
                      }`}
                    >
                      {sourceScopedChannels.length.toLocaleString('es-ES')}
                    </div>
                  </div>
                </button>

                {/* Favorite Lists Tiles */}
                {favListsWithCounts.map((fav) => {
                  const key = `FAV:${fav.id}`;
                  const active = selectedCategory === key;
                  return (
                    <button
                      key={fav.id}
                      type="button"
                      data-testid={`fav-tab-${fav.id}`}
                      onClick={() => setSelectedCategory(key)}
                      className={`min-h-[64px] min-w-[144px] max-w-[200px] px-3.5 py-2.5 rounded-2xl border flex items-center gap-3 text-left transition-all shrink-0 snap-start cursor-pointer ${
                        active
                          ? 'bg-amber-400 border-amber-400 text-[#060A13] shadow-lg shadow-amber-400/20'
                          : 'bg-[#0C1322] border-amber-400/25 text-white hover:border-amber-400/50 hover:bg-[#111B30]'
                      }`}
                    >
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          active
                            ? 'bg-[#060A13]/15 text-[#060A13]'
                            : 'bg-amber-400/15 text-amber-300'
                        }`}
                      >
                        <Star className="w-5 h-5 fill-current" />
                      </div>
                      <div className="min-w-0">
                        <div className="font-display text-xs font-extrabold truncate">{fav.name}</div>
                        <div
                          className={`font-mono text-[11px] tabular-nums ${
                            active ? 'text-[#060A13]/75' : 'text-amber-300/80'
                          }`}
                        >
                          {fav.activeCount} fav.
                        </div>
                      </div>
                    </button>
                  );
                })}

                {/* Visible TV Groups with Distinct Category Icons */}
                {visibleGroups.map((g) => {
                  const active = selectedCategory === g.name;
                  const vis = getGroupVisual(g.name);
                  const Icon = vis.icon;
                  return (
                    <button
                      key={g.key}
                      type="button"
                      onClick={() => setSelectedCategory(active ? 'ALL' : g.name)}
                      className={`min-h-[64px] min-w-[154px] max-w-[228px] px-3.5 py-2.5 rounded-2xl border flex items-center gap-3 text-left transition-all shrink-0 snap-start cursor-pointer ${
                        active
                          ? 'bg-white border-white text-[#060A13] shadow-lg'
                          : 'bg-[#0C1322] border-white/[0.08] text-white hover:border-[#0099FF]/45 hover:bg-[#111B30]'
                      }`}
                    >
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          active ? 'bg-[#060A13]/10 text-[#060A13]' : `${vis.tintBg} ${vis.tintText}`
                        }`}
                      >
                        <Icon className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="font-display text-xs font-bold truncate">{g.name}</div>
                        <div
                          className={`font-mono text-[11px] tabular-nums ${
                            active ? 'text-[#060A13]/70' : 'text-slate-400'
                          }`}
                        >
                          {g.count} {g.count === 1 ? 'canal' : 'canales'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => scrollCategories(400)}
                aria-label="Desplazar grupos a la derecha"
                className="hidden md:flex min-h-[64px] min-w-[36px] items-center justify-center rounded-2xl bg-[#0C1322] border border-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </section>
        )}

        {/* ================= VIEW 1A: MOVISTAR PLUS+ GROUPED VISUAL ROWS (DEFAULT ON "TODOS") ================= */}
        {showGroupedShowcase && (
          <div className="space-y-8" data-testid="movistar-grouped-rows">
            {/* Favorites Visual Row on Top whenever the user has saved favorite channels */}
            {allFavoriteChannels.length > 0 && primaryFavList && (
              <MovistarGroupRow
                title="Mis Favoritos"
                count={allFavoriteChannels.length}
                channels={allFavoriteChannels}
                iconElement={<Star className="w-5 h-5 fill-amber-300 text-amber-300" />}
                iconBgClass="bg-amber-400/15"
                onSeeAll={() => setSelectedCategory(`FAV:${primaryFavList.id}`)}
                getCurrentProgram={getCurrentProgramWithProgress}
                allFavoriteChannelIds={allFavoriteChannelIds}
                lastChannelId={state.lastChannelId}
                onPlay={handlePlayChannelDirect}
                onToggleFavorite={handleToggleFav}
              />
            )}

            {/* One Clean Visual Section per Active Group: Icon + Group Title + 16:9 Channel Cards */}
            {visibleGroups.slice(0, visibleRowGroupsCount).map((g) => {
              const groupChannels = channelsByGroupMap.get(g.name) || [];
              if (groupChannels.length === 0) return null;
              const vis = getGroupVisual(g.name);
              const Icon = vis.icon;

              return (
                <MovistarGroupRow
                  key={g.key}
                  title={g.name}
                  count={groupChannels.length}
                  channels={groupChannels}
                  iconElement={<Icon className={`w-5 h-5 ${vis.tintText}`} />}
                  iconBgClass={vis.tintBg}
                  onSeeAll={() => setSelectedCategory(g.name)}
                  getCurrentProgram={getCurrentProgramWithProgress}
                  allFavoriteChannelIds={allFavoriteChannelIds}
                  lastChannelId={state.lastChannelId}
                  onPlay={handlePlayChannelDirect}
                  onToggleFavorite={handleToggleFav}
                />
              );
            })}

            {visibleRowGroupsCount < visibleGroups.length && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleRowGroupsCount((n) => n + ROW_GROUPS_PAGE_SIZE)}
                  className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[#0C1322] hover:bg-[#131F36] border border-white/15 text-xs font-bold text-white transition-colors cursor-pointer"
                >
                  Mostrar más grupos ({visibleGroups.length - visibleRowGroupsCount} restantes)
                </button>
              </div>
            )}
          </div>
        )}

        {/* ================= VIEW 1B: SINGLE GROUP / FAVORITES / SEARCH 16:9 VISUAL GRID ================= */}
        {viewMode === 'movistar' && !showGroupedShowcase && (
          <section aria-label="Canales en directo" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {selectedCategory !== 'ALL' && (
                  <button
                    type="button"
                    onClick={() => setSelectedCategory('ALL')}
                    aria-label="Volver a todos los grupos"
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#0C1322] border border-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}

                {selectedCategory.startsWith('FAV:') ? (
                  <div className="w-10 h-10 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-300 shrink-0">
                    <Star className="w-5 h-5 fill-current" />
                  </div>
                ) : selectedGroupHeaderVisual ? (
                  <div
                    className={`w-10 h-10 rounded-xl border border-white/10 flex items-center justify-center shrink-0 ${selectedGroupHeaderVisual.tintBg} ${selectedGroupHeaderVisual.tintText}`}
                  >
                    <selectedGroupHeaderVisual.icon className="w-5 h-5" />
                  </div>
                ) : (
                  <div className="w-10 h-10 rounded-xl bg-[#0099FF]/15 border border-[#0099FF]/30 flex items-center justify-center text-[#38BDF8] shrink-0">
                    <Tv className="w-5 h-5" />
                  </div>
                )}

                <div className="min-w-0">
                  <h2 className="font-display text-lg font-extrabold text-white truncate">
                    {debouncedQuery
                      ? `Resultados para «${searchQuery.trim()}»`
                      : selectedCategory.startsWith('FAV:')
                        ? state.favoriteChannelLists.find((f) => `FAV:${f.id}` === selectedCategory)?.name || 'Favoritos'
                        : selectedCategory === 'ALL'
                          ? 'Todos los canales'
                          : selectedCategory}
                  </h2>
                  <div className="text-xs text-slate-400 font-mono tabular-nums">
                    {filteredChannels.length.toLocaleString('es-ES')} canales
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => openManagerTab('channels')}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0C1322] border border-white/10 text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Editar canales</span>
              </button>
            </div>

            {filteredChannels.length === 0 ? (
              <div className="rounded-2xl bg-[#0C1322] border border-white/[0.08] p-10 text-center space-y-3">
                <Tv className="w-9 h-9 text-slate-500 mx-auto" />
                <div className="font-display text-base font-bold text-white">
                  {selectedCategory.startsWith('FAV:')
                    ? 'Aún no tienes canales en esta lista de Favoritos'
                    : 'No hay canales visibles con los filtros actuales'}
                </div>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  {selectedCategory.startsWith('FAV:')
                    ? 'Pulsa la estrella ★ en cualquier canal para guardarlo aquí al instante.'
                    : 'Puedes activar países o grupos desde Ajustes → Países y Grupos, o limpiar la búsqueda.'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                  {(selectedCategory !== 'ALL' || searchQuery) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCategory('ALL');
                        setSearchQuery('');
                      }}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0099FF] text-[#060A13] text-xs font-bold cursor-pointer"
                    >
                      Ver todos los grupos
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleOpenCountryFilter}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold cursor-pointer"
                  >
                    Abrir filtros de países y grupos
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
                  {pagedGridChannels.map((ch) => {
                    const { current, pct } = getCurrentProgramWithProgress(ch);
                    return (
                      <MovistarChannelCard
                        key={ch.id}
                        channel={ch}
                        currentProgram={current}
                        progressPct={pct}
                        isFavorite={allFavoriteChannelIds.has(ch.id)}
                        isLastWatched={state.lastChannelId === ch.id}
                        onPlay={handlePlayChannelDirect}
                        onToggleFavorite={handleToggleFav}
                      />
                    );
                  })}
                </div>

                {visibleGridCount < filteredChannels.length && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      onClick={() => setVisibleGridCount((c) => c + GRID_PAGE_SIZE)}
                      className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[#0C1322] hover:bg-[#131F36] border border-white/15 text-xs font-bold text-white transition-colors cursor-pointer"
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
            className="rounded-2xl bg-[#0C1322] border border-white/[0.08] overflow-hidden"
          >
            {/* Timeline Header */}
            <div className="flex border-b border-white/[0.08] bg-[#080D18]">
              <div className="w-44 sm:w-64 shrink-0 px-4 py-3 text-xs font-semibold text-slate-400 border-r border-white/[0.08] flex items-center justify-between">
                <span>Canal</span>
                <span className="font-mono text-[11px] tabular-nums text-[#38BDF8]">
                  {filteredChannels.length}
                </span>
              </div>
              <div className="flex-1 overflow-hidden relative" style={{ height: 42 }}>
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
            <div ref={epgScrollRef} className="max-h-[580px] overflow-y-auto">
              {epgPadTop > 0 && <div style={{ height: `${epgPadTop}px` }} aria-hidden="true" />}
              <div className="divide-y divide-white/[0.06]">
                {windowedEpgChannels.map((ch) => {
                  const progs = getChannelPrograms(ch);
                  const isFav = allFavoriteChannelIds.has(ch.id);

                  return (
                    <div key={ch.id} className="flex h-[72px] hover:bg-white/[0.03] transition-colors">
                      {/* Channel Sticky Column */}
                      <div
                        onClick={() => handlePlayChannelDirect(ch)}
                        className="w-44 sm:w-64 shrink-0 px-3 flex items-center gap-2.5 border-r border-white/[0.08] cursor-pointer"
                      >
                        <span className="font-mono text-xs font-bold text-[#38BDF8] w-6 text-right tabular-nums shrink-0">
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
                            handleToggleFav(ch.id);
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
                        <div className="relative h-full" style={{ width: TOTAL_TIMELINE_PX }}>
                          {progs.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => handlePlayChannelDirect(ch)}
                              className="absolute inset-y-1.5 left-1.5 right-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] px-3 text-left flex items-center justify-between cursor-pointer"
                            >
                              <span className="text-xs font-medium text-slate-300 truncate">
                                Emisión en directo · {ch.effectiveName}
                              </span>
                              <span className="text-[11px] font-bold text-[#38BDF8]">Ver ahora</span>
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
                                  onClick={() => handlePlayChannelDirect(ch)}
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
                      <span className="font-mono text-xs font-bold text-[#38BDF8] tabular-nums">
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
                          handlePlayChannelDirect(ch);
                        }}
                        aria-label={`Abrir ${ch.effectiveName} en pantalla completa`}
                        className="p-1.5 rounded-lg bg-[#0099FF] text-[#060A13] cursor-pointer"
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
            <div className="w-full max-w-md bg-[#0C1322] border border-white/15 rounded-2xl p-4 max-h-[80vh] flex flex-col gap-3">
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
                    <span className="font-mono text-xs text-[#38BDF8] w-7 tabular-nums">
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

      {/* Advanced Dial / Channel / Favorite List Manager Modal */}
      {showManager && (
        <ChannelManagerModal
          initialTab={managerInitialTab}
          onClose={() => setShowManager(false)}
        />
      )}
    </div>
  );
};
