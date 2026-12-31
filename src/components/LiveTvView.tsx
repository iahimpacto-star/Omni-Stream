import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Film,
  History,
  Info,
  Link2,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tv,
  X,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { usePlatform } from '../context/PlatformContext';
import { formatDayMadrid, formatTimeMadrid } from '../services/catalogSyncManager';
import { findVodMatchForEpgProgram } from '../services/epgVodBridge';
import type { Episode, EpgProgram, LiveChannel, MediaItem, StreamSource } from '../types/media';
import type { ResolvedChannel } from '../utils/mediaParsers';
import { ChannelManagerModal } from './ChannelManagerModal';
import { ChannelLogo } from './MediaArtwork';

interface LiveTvViewProps {
  onOpenFullscreen: (channel: LiveChannel) => void;
  onSelectMedia?: (item: MediaItem) => void;
  onPlayMedia?: (item: MediaItem, source?: StreamSource, episode?: Episode) => void;
  initialMode?: 'epg' | 'now';
  initialChannelId?: string;
  initialSourceId?: string;
  onOpenAddPlaylist?: () => void;
  onOpenGroupFilters?: () => void;
  onRequestPinUnlock?: (action: () => void, reason?: string) => void;
}

type LiveViewTab = 'now' | 'guide';

const GUIDE_CHANNELS_PAGE = 40;
const SLOT_MINUTES = 30;
const SLOT_WIDTH_PX = 210;
const VISIBLE_SLOTS = 12; // 6 hours horizontal timeline per window

function getCurrentAndNext(
  epgList: EpgProgram[] | undefined,
  nowMs: number
): { current?: EpgProgram; next?: EpgProgram } {
  if (!epgList || epgList.length === 0) return {};
  let current: EpgProgram | undefined;
  let next: EpgProgram | undefined;
  for (let i = 0; i < epgList.length; i++) {
    const p = epgList[i];
    if (p.startTime <= nowMs && p.endTime > nowMs) {
      current = p;
      next = epgList[i + 1];
      break;
    }
    if (p.startTime > nowMs) {
      next = p;
      break;
    }
  }
  return { current, next };
}

function classifySpanishTvBucket(group: string, channelName: string): string {
  const s = `${group} ${channelName}`.toLowerCase();
  if (/deport|futbol|fútbol|dazn|laliga|champions|eurosport|golf|motor|f1|nba|tenis/i.test(s)) return 'Deportes';
  if (/cine|pel[ií]cula|estrenos|accion|acción|comedia|drama|terror|tcm|hollywood|sundance/i.test(s)) return 'Cine';
  if (/serie|axn|fox|warner|star|syfy|calle\s*13|comedy|cosmo/i.test(s)) return 'Series';
  if (/documental|nat\s*geo|national|discovery|historia|odisea|caza|viajar|ciencia/i.test(s)) return 'Documentales';
  if (/noticia|24h|news|cnn|bbc|euronews|bloomberg|info/i.test(s)) return 'Noticias';
  if (/infantil|kids|niñ|disney|clan|boing|nickelodeon|cartoon|baby/i.test(s)) return 'Infantil';
  if (/auton[oó]m|tv3|telemadrid|canal\s*sur|etb|tvg|apunt|arag[oó]n|tpa|ib3|canaria/i.test(s)) return 'Autonómicos';
  if (/la\s*1|la\s*2|antena\s*3|cuatro|telecinco|lasexta|generalista|tdt|nacional|es\s*\|/i.test(s)) return 'Generalistas';
  return group || 'Otros canales';
}

export const LiveTvView: React.FC<LiveTvViewProps> = ({
  onOpenFullscreen,
  onSelectMedia,
  onPlayMedia,
  initialMode = 'guide',
  initialChannelId,
  initialSourceId,
  onOpenAddPlaylist,
  onOpenGroupFilters,
  onRequestPinUnlock,
}) => {
  const {
    state,
    activeProfile,
    allMedia,
    liveChannels,
    allGroups,
    epgByChannel,
    previousChannel,
    toggleFavoriteChannel,
    toggleWatchlist,
    setManualEpgBinding,
    addTvReminder,
    removeTvReminder,
    setPreferredChannelVersion,
  } = useMediaStore();
  const { isTv } = usePlatform();

  const [activeView, setActiveView] = useState<LiveViewTab>(initialMode === 'now' ? 'now' : 'guide');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [dayOffset, setDayOffset] = useState<0 | 1>(0);
  const [hourScrollOffset, setHourScrollOffset] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [visibleCount, setVisibleCount] = useState(GUIDE_CHANNELS_PAGE);
  const [managerOpen, setManagerOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [epgModalChannel, setEpgModalChannel] = useState<ResolvedChannel | null>(null);
  const [epgSearchText, setEpgSearchText] = useState('');
  const [dialBuffer, setDialBuffer] = useState('');

  // Focused channel & program for the Plex Live TV top hero — NEVER opens video connection!
  const [focusedChannelId, setFocusedChannelId] = useState<string | null>(initialChannelId || null);
  const [focusedProgram, setFocusedProgram] = useState<EpgProgram | null>(null);
  const [reminderLeadMin, setReminderLeadMin] = useState<0 | 5 | 10 | 15>(5);
  const [selectedVersionByChannel, setSelectedVersionByChannel] = useState<Record<string, string>>(
    () => state.preferredChannelVersion || {}
  );

  const dialTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const primaryFavList = state.favoriteChannelLists[0];
  const favIdSet = useMemo(() => new Set(primaryFavList?.channelIds || []), [primaryFavList]);

  // Filtered channels based on category, source, favorites & search
  const filteredChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return liveChannels.filter((ch) => {
      if (initialSourceId && ch.sourceId !== initialSourceId) return false;
      if (favoritesOnly && !favIdSet.has(ch.id)) return false;
      if (selectedCategory !== 'ALL') {
        const bucket = classifySpanishTvBucket(ch.effectiveGroup, ch.effectiveName);
        if (ch.effectiveGroup !== selectedCategory && bucket !== selectedCategory) return false;
      }
      if (q) {
        const hay = `${ch.effectiveNumber} ${ch.effectiveName} ${ch.effectiveGroup}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [liveChannels, initialSourceId, favoritesOnly, favIdSet, selectedCategory, searchQuery]);

  // Numeric dial jump (TiviMate / TV remote numeric keys 0-9)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (/^[0-9]$/.test(e.key)) {
        setDialBuffer((prev) => {
          const next = (prev + e.key).slice(0, 4);
          if (dialTimerRef.current) window.clearTimeout(dialTimerRef.current);
          dialTimerRef.current = window.setTimeout(() => {
            const num = parseInt(next, 10);
            const match = liveChannels.find((c) => c.effectiveNumber === num);
            if (match) {
              setFocusedChannelId(match.id);
              onOpenFullscreen(match);
            }
            setDialBuffer('');
          }, 950);
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [liveChannels, onOpenFullscreen]);

  const focusedChannel = useMemo(() => {
    if (focusedChannelId) {
      const found = filteredChannels.find((c) => c.id === focusedChannelId) || liveChannels.find((c) => c.id === focusedChannelId);
      if (found) return found;
    }
    return filteredChannels[0] || liveChannels[0];
  }, [focusedChannelId, filteredChannels, liveChannels]);

  const getEpgListForChannel = (ch: ResolvedChannel | undefined): EpgProgram[] => {
    if (!ch) return [];
    const manualBound = state.epgManualBindings?.[ch.id];
    if (manualBound && epgByChannel.has(manualBound)) return epgByChannel.get(manualBound)!;
    if (ch.epgId && epgByChannel.has(ch.epgId)) return epgByChannel.get(ch.epgId)!;
    return epgByChannel.get(ch.id) || [];
  };

  const focusedChannelEpg = useMemo(() => getEpgListForChannel(focusedChannel), [focusedChannel, epgByChannel, state.epgManualBindings]);
  const { current: focusedNowProgram, next: focusedNextProgram } = useMemo(
    () => getCurrentAndNext(focusedChannelEpg, nowMs),
    [focusedChannelEpg, nowMs]
  );

  const heroProgram = focusedProgram || focusedNowProgram;
  const heroProgressPct = useMemo(() => {
    if (!heroProgram) return 0;
    const total = heroProgram.endTime - heroProgram.startTime;
    if (total <= 0) return 0;
    return Math.min(100, Math.max(0, Math.round(((nowMs - heroProgram.startTime) / total) * 100)));
  }, [heroProgram, nowMs]);

  const heroRemainingMin = useMemo(() => {
    if (!heroProgram) return 0;
    return Math.max(0, Math.ceil((heroProgram.endTime - nowMs) / 60_000));
  }, [heroProgram, nowMs]);

  const heroDurationMin = useMemo(() => {
    if (!heroProgram) return 0;
    return Math.max(1, Math.round((heroProgram.endTime - heroProgram.startTime) / 60_000));
  }, [heroProgram]);

  // EPG ↔ VOD Bridge: safely detect if the live movie/series is also available in Plex/IPTV VOD/Stremio
  const epgVodMatch = useMemo(() => {
    if (!heroProgram) return null;
    return findVodMatchForEpgProgram(heroProgram, allMedia, {
      castilianIptvCategories: state.settings.castilianIptvCategories,
    });
  }, [heroProgram, allMedia, state.settings.castilianIptvCategories]);

  const activeReminders = state.tvReminders || [];
  const heroExistingReminder = useMemo(() => {
    if (!heroProgram || !focusedChannel) return undefined;
    return activeReminders.find(
      (r) => r.channelId === focusedChannel.id && r.programId === heroProgram.id
    );
  }, [activeReminders, heroProgram, focusedChannel]);

  // 30-minute aligned guide start timestamp
  const guideStartMs = useMemo(() => {
    const base = new Date(nowMs + dayOffset * 86_400_000);
    base.setSeconds(0, 0);
    const mins = base.getMinutes();
    base.setMinutes(mins < 30 ? 0 : 30);
    return base.getTime() + hourScrollOffset * 3_600_000;
  }, [nowMs, dayOffset, hourScrollOffset]);

  const timeSlots = useMemo(
    () => Array.from({ length: VISIBLE_SLOTS }, (_, i) => guideStartMs + i * SLOT_MINUTES * 60_000),
    [guideStartMs]
  );
  const totalTimelineWidthPx = VISIBLE_SLOTS * SLOT_WIDTH_PX;
  const guideEndMs = guideStartMs + VISIBLE_SLOTS * SLOT_MINUTES * 60_000;

  const nowIndicatorOffsetPx = useMemo(() => {
    if (nowMs < guideStartMs || nowMs > guideEndMs) return null;
    const ratio = (nowMs - guideStartMs) / (guideEndMs - guideStartMs);
    return Math.round(ratio * totalTimelineWidthPx);
  }, [nowMs, guideStartMs, guideEndMs, totalTimelineWidthPx]);

  // Categories for pills
  const categoryOptions = useMemo(() => {
    const standard = [
      'Generalistas',
      'Cine',
      'Series',
      'Deportes',
      'Documentales',
      'Noticias',
      'Infantil',
      'Autonómicos',
    ];
    const present = new Set<string>();
    for (const ch of liveChannels) {
      present.add(classifySpanishTvBucket(ch.effectiveGroup, ch.effectiveName));
    }
    const visibleStandard = standard.filter((s) => present.has(s));
    const userExtra = allGroups
      .filter((g) => !g.hidden && g.count > 0 && !visibleStandard.includes(g.name))
      .slice(0, 12)
      .map((g) => g.name);
    return [...visibleStandard, ...userExtra];
  }, [liveChannels, allGroups]);

  // Sections for the "Ahora" view (Plex Live TV inspired)
  const nowSections = useMemo(() => {
    const sections: Array<{ id: string; title: string; channels: ResolvedChannel[] }> = [];

    const favChannels = filteredChannels.filter((c) => favIdSet.has(c.id));
    if (favChannels.length > 0) {
      sections.push({ id: 'favs', title: 'Favoritos', channels: favChannels.slice(0, 20) });
    }

    const recentChannels = [...filteredChannels]
      .filter((c) => Boolean(state.channelCustomizations[c.id]?.lastWatchedAt))
      .sort(
        (a, b) =>
          (state.channelCustomizations[b.id]?.lastWatchedAt || 0) -
          (state.channelCustomizations[a.id]?.lastWatchedAt || 0)
      );
    if (recentChannels.length > 0) {
      sections.push({ id: 'recent', title: 'Últimos canales', channels: recentChannels.slice(0, 12) });
    }

    const bucketOrder = [
      'Generalistas',
      'Cine',
      'Series',
      'Deportes',
      'Documentales',
      'Noticias',
      'Infantil',
      'Autonómicos',
    ];
    const byBucket = new Map<string, ResolvedChannel[]>();
    for (const ch of filteredChannels) {
      const b = classifySpanishTvBucket(ch.effectiveGroup, ch.effectiveName);
      const list = byBucket.get(b);
      if (list) list.push(ch);
      else byBucket.set(b, [ch]);
    }

    for (const b of bucketOrder) {
      const list = byBucket.get(b);
      if (list && list.length > 0) {
        sections.push({ id: `bucket-${b}`, title: b, channels: list.slice(0, 18) });
        byBucket.delete(b);
      }
    }
    for (const [b, list] of byBucket.entries()) {
      if (list.length > 0 && sections.length < 14) {
        sections.push({ id: `extra-${b}`, title: b, channels: list.slice(0, 14) });
      }
    }
    return sections;
  }, [filteredChannels, favIdSet, state.channelCustomizations]);

  // All available EPG channel keys for manual EPG binding modal
  const allEpgChannelKeys = useMemo(() => {
    const keys = Array.from(epgByChannel.keys());
    const q = epgSearchText.trim().toLowerCase();
    return (q ? keys.filter((k) => k.toLowerCase().includes(q)) : keys).slice(0, 40);
  }, [epgByChannel, epgSearchText]);

  const playChannelWithSelectedVersion = (ch: ResolvedChannel) => {
    const preferredVerId = selectedVersionByChannel[ch.id];
    const version = ch.alternativeVersions?.find((v) => v.channelId === preferredVerId);
    if (version) {
      onOpenFullscreen({
        ...ch,
        streamUrl: version.streamUrl,
        format: version.format,
        quality: version.quality,
        codec: version.codec,
      });
    } else {
      onOpenFullscreen(ch);
    }
  };

  if (liveChannels.length === 0) {
    return (
      <div className="min-h-screen bg-[#08090C] pt-24 pb-24 px-4 sm:px-8 max-w-[1440px] mx-auto">
        <div className="rounded-2xl bg-[#111319] border border-white/[0.08] p-10 text-center max-w-xl mx-auto">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-400/30 text-amber-400 flex items-center justify-center mx-auto mb-4">
            <Radio className="w-7 h-7" />
          </div>
          <h1 className="font-display text-xl font-bold text-white mb-2">
            Sin canales de TV en directo todavía
          </h1>
          <p className="text-sm text-slate-400 mb-6">
            Añade tu lista M3U o cuenta Xtream Codes en Ajustes para ver tus canales con guía EPG estilo Plex Live TV.
          </p>
          {onOpenAddPlaylist && (
            <button
              type="button"
              onClick={onOpenAddPlaylist}
              className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#08090C] font-bold text-sm cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Añadir proveedor IPTV</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#08090C] text-slate-100 pt-16 sm:pt-[68px] pb-24">
      {/* Numeric dial overlay (TiviMate / TV remote) */}
      {dialBuffer && (
        <div className="fixed top-20 right-8 z-50 px-5 py-3 rounded-xl bg-[#141720]/95 border-2 border-amber-400 shadow-2xl">
          <div className="text-[10px] uppercase tracking-wider text-amber-300 font-semibold">Dial</div>
          <div className="font-mono text-3xl font-extrabold text-white tabular-nums">{dialBuffer}</div>
        </div>
      )}

      {/* Top Plex Live TV Header Bar */}
      <div className="sticky top-[56px] sm:top-[60px] z-30 bg-[#0B0D12]/95 backdrop-blur-xl border-b border-white/[0.08]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          {/* Left: View Switcher ("Ahora" vs "Guía TV") */}
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-xl bg-[#151821] p-1 border border-white/[0.08]">
              <button
                type="button"
                data-focusable="true"
                onClick={() => setActiveView('now')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  activeView === 'now'
                    ? 'bg-amber-400 text-[#08090C]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Ahora
              </button>
              <button
                type="button"
                data-focusable="true"
                onClick={() => setActiveView('guide')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  activeView === 'guide'
                    ? 'bg-amber-400 text-[#08090C]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Guía TV
              </button>
            </div>

            <span className="hidden md:inline-flex items-center gap-1.5 text-xs text-slate-300 font-mono tabular-nums ml-1">
              <Clock className="w-3.5 h-3.5 text-amber-400" />
              <span>{formatDayMadrid(nowMs)}</span>
              <span className="text-slate-500">·</span>
              <span className="text-white font-semibold">{formatTimeMadrid(nowMs)}</span>
            </span>
          </div>

          {/* Right: Favorites, Previous channel, Search, Filter & Channel Manager */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setVisibleCount(GUIDE_CHANNELS_PAGE);
                }}
                placeholder="Buscar canal..."
                className="w-36 sm:w-48 pl-8 pr-3 py-1.5 rounded-lg bg-[#151821] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/70"
              />
            </div>

            <button
              type="button"
              onClick={() => setFavoritesOnly((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                favoritesOnly
                  ? 'bg-amber-400/20 border-amber-400 text-amber-300'
                  : 'bg-[#151821] border-white/10 text-slate-300 hover:text-white'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${favoritesOnly ? 'fill-amber-400 text-amber-400' : ''}`} />
              <span>Favoritos</span>
            </button>

            {previousChannel && (
              <button
                type="button"
                onClick={() => playChannelWithSelectedVersion(previousChannel)}
                title={`Volver a ${previousChannel.effectiveName}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#151821] hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer"
              >
                <History className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline truncate max-w-[110px]">{previousChannel.effectiveName}</span>
              </button>
            )}

            {onOpenGroupFilters && (
              <button
                type="button"
                onClick={onOpenGroupFilters}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#151821] hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Categorías</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setRemindersOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                activeReminders.length > 0
                  ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
                  : 'bg-[#151821] border-white/10 text-slate-300 hover:text-white'
              }`}
            >
              <Bell className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Recordatorios</span>
              {activeReminders.length > 0 && (
                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-sky-400 text-[#08090C] font-bold">
                  {activeReminders.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                if (onRequestPinUnlock) {
                  onRequestPinUnlock(() => setManagerOpen(true), 'Gestionar canales');
                } else {
                  setManagerOpen(true);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#151821] hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer"
            >
              <Tv className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Gestionar</span>
            </button>
          </div>
        </div>

        {/* Category Filter Strip */}
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 pb-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => {
              setSelectedCategory('ALL');
              setVisibleCount(GUIDE_CHANNELS_PAGE);
            }}
            className={`px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              selectedCategory === 'ALL'
                ? 'bg-amber-400 text-[#08090C]'
                : 'bg-white/[0.05] text-slate-300 hover:bg-white/[0.1] hover:text-white'
            }`}
          >
            Todos ({liveChannels.length})
          </button>
          {categoryOptions.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => {
                setSelectedCategory(cat);
                setVisibleCount(GUIDE_CHANNELS_PAGE);
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                selectedCategory === cat
                  ? 'bg-amber-400 text-[#08090C] font-bold'
                  : 'bg-white/[0.05] text-slate-300 hover:bg-white/[0.1] hover:text-white'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* =====================================================================
          VIEW 1: GUÍA TV (Plex Live TV Design: Top Info Hero + 30-min EPG Grid)
         ===================================================================== */}
      {activeView === 'guide' && (
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-4 space-y-4">
          {/* Top Focused-Program Detail Hero — Updates strictly on focus/hover WITHOUT opening stream */}
          {focusedChannel && (
            <section
              aria-label="Detalle del programa seleccionado"
              className="rounded-2xl bg-gradient-to-r from-[#131620] via-[#10131B] to-[#0B0D12] border border-white/[0.09] p-4 sm:p-5 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-5"
            >
              <div className="flex items-start gap-4 min-w-0 flex-1">
                <div className="shrink-0">
                  <ChannelLogo
                    name={focusedChannel.effectiveName}
                    logo={focusedChannel.logo}
                    color={focusedChannel.logoColor}
                    size="lg"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 mb-1">
                    <span className="font-mono font-bold text-amber-400 tabular-nums">
                      #{focusedChannel.effectiveNumber}
                    </span>
                    <span className="font-semibold text-white">{focusedChannel.effectiveName}</span>
                    <span>·</span>
                    <span>{focusedChannel.effectiveGroup}</span>
                    <span>·</span>
                    <span className="font-mono text-slate-300">{focusedChannel.quality}</span>
                    {heroProgram && (
                      <>
                        <span>·</span>
                        <span className="font-mono text-amber-300 tabular-nums">
                          {formatTimeMadrid(heroProgram.startTime)}–{formatTimeMadrid(heroProgram.endTime)}
                        </span>
                        <span className="text-slate-400">
                          ({heroDurationMin} min · quedan {heroRemainingMin} min)
                        </span>
                      </>
                    )}
                  </div>

                  <h2 className="font-display text-lg sm:text-xl font-bold text-white truncate">
                    {heroProgram ? heroProgram.title : `${focusedChannel.effectiveName} · Emisión en directo`}
                  </h2>

                  {heroProgram?.episodeLabel && (
                    <div className="text-xs text-amber-300 font-medium mt-0.5">
                      {heroProgram.episodeLabel}
                    </div>
                  )}

                  <p className="text-xs sm:text-sm text-slate-300/90 line-clamp-2 mt-1 max-w-3xl">
                    {heroProgram?.description ||
                      (focusedNextProgram
                        ? `A continuación (${formatTimeMadrid(focusedNextProgram.startTime)}): ${focusedNextProgram.title}`
                        : 'Sin sinopsis EPG disponible para esta emisión.')}
                  </p>

                  {heroProgram && heroProgressPct > 0 && (
                    <div className="mt-2.5 max-w-md flex items-center gap-2">
                      <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div className="h-full bg-amber-400" style={{ width: `${heroProgressPct}%` }} />
                      </div>
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                        {heroProgressPct}%
                      </span>
                    </div>
                  )}

                  {/* EPG ↔ VOD Bridge: watch from the beginning in Plex/IPTV VOD/Stremio */}
                  {epgVodMatch && (
                    <div className="mt-3 p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-400/30 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-200">
                        <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
                        <span>Disponible a la carta · {epgVodMatch.decision.recommendationText}</span>
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5 ml-auto">
                        {onPlayMedia && epgVodMatch.decision.recommended && (
                          <button
                            type="button"
                            onClick={() =>
                              onPlayMedia(epgVodMatch.mediaItem, epgVodMatch.decision.recommended?.source)
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white text-[#08090C] hover:bg-slate-200 text-xs font-bold cursor-pointer"
                          >
                            <Play className="w-3 h-3 fill-current" />
                            <span>Ver desde el principio</span>
                          </button>
                        )}
                        {onSelectMedia && (
                          <button
                            type="button"
                            onClick={() => onSelectMedia(epgVodMatch.mediaItem)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-xs text-white font-medium cursor-pointer"
                          >
                            <Info className="w-3 h-3" />
                            <span>Ver ficha</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleWatchlist(epgVodMatch.mediaItem.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-xs text-slate-200 cursor-pointer"
                        >
                          {activeProfile.watchlistIds.includes(epgVodMatch.mediaItem.id) ? (
                            <Check className="w-3 h-3 text-emerald-300" />
                          ) : (
                            <Plus className="w-3 h-3" />
                          )}
                          <span>Mi lista</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Future program TV reminder control */}
                  {heroProgram && heroProgram.startTime > nowMs && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {heroExistingReminder ? (
                        <button
                          type="button"
                          onClick={() => removeTvReminder(heroExistingReminder.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-200 text-xs font-semibold hover:bg-rose-500/20 hover:border-rose-400/40 hover:text-rose-200 cursor-pointer"
                        >
                          <BellOff className="w-3.5 h-3.5" />
                          <span>
                            Recordatorio activo ({heroExistingReminder.leadMinutes === 0 ? 'al comenzar' : `${heroExistingReminder.leadMinutes} min antes`}) · Cancelar
                          </span>
                        </button>
                      ) : (
                        <>
                          <select
                            aria-label="Antelación del recordatorio"
                            value={reminderLeadMin}
                            onChange={(e) => setReminderLeadMin(Number(e.target.value) as 0 | 5 | 10 | 15)}
                            className="px-2.5 py-1 rounded-lg bg-black/40 border border-white/15 text-xs text-slate-200 cursor-pointer"
                          >
                            <option value={0} className="bg-[#12151E]">Al comenzar</option>
                            <option value={5} className="bg-[#12151E]">5 min antes</option>
                            <option value={10} className="bg-[#12151E]">10 min antes</option>
                            <option value={15} className="bg-[#12151E]">15 min antes</option>
                          </select>
                          <button
                            type="button"
                            onClick={() =>
                              addTvReminder({
                                channelId: focusedChannel.id,
                                channelName: focusedChannel.effectiveName,
                                programId: heroProgram.id,
                                programTitle: heroProgram.title,
                                startTime: heroProgram.startTime,
                                endTime: heroProgram.endTime,
                                leadMinutes: reminderLeadMin,
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 text-xs font-semibold cursor-pointer"
                          >
                            <Bell className="w-3.5 h-3.5" />
                            <span>Crear recordatorio</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Channel Actions + Grouped Versions Switcher (La 1 4K / FHD / HD) */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {focusedChannel.alternativeVersions && focusedChannel.alternativeVersions.length > 1 && (
                  <div className="inline-flex items-center gap-1 rounded-xl bg-black/40 border border-white/10 p-1">
                    {focusedChannel.alternativeVersions.map((ver, idx) => {
                      const activeVerId =
                        selectedVersionByChannel[focusedChannel.id] ||
                        focusedChannel.alternativeVersions![0].channelId;
                      const isSel = activeVerId === ver.channelId;
                      return (
                        <button
                          key={`${ver.channelId}-${idx}`}
                          type="button"
                          onClick={() => {
                            setSelectedVersionByChannel((prev) => ({
                              ...prev,
                              [focusedChannel.id]: ver.channelId,
                            }));
                            setPreferredChannelVersion(focusedChannel.id, ver.channelId);
                          }}
                          className={`px-2 py-1 rounded-lg font-mono text-[11px] font-bold transition-colors cursor-pointer ${
                            isSel
                              ? 'bg-amber-400 text-[#08090C]'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {ver.quality}
                        </button>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  data-focusable="true"
                  onClick={() => playChannelWithSelectedVersion(focusedChannel)}
                  className="min-h-[42px] inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#08090C] font-bold text-sm transition-colors cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Ver en directo</span>
                </button>

                <button
                  type="button"
                  onClick={() => toggleFavoriteChannel(focusedChannel.id, primaryFavList?.id)}
                  aria-label="Añadir o quitar de favoritos"
                  className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    favIdSet.has(focusedChannel.id)
                      ? 'bg-amber-400/20 border-amber-400 text-amber-300'
                      : 'bg-white/[0.06] border-white/10 text-slate-200 hover:bg-white/10'
                  }`}
                >
                  <Star className={`w-4 h-4 ${favIdSet.has(focusedChannel.id) ? 'fill-amber-400 text-amber-400' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setEpgSearchText(focusedChannel.effectiveName);
                    setEpgModalChannel(focusedChannel);
                  }}
                  title="Asociar guía EPG manualmente"
                  className="min-h-[42px] px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/10 border border-white/10 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">EPG</span>
                </button>
              </div>
            </section>
          )}

          {/* Timeline Controls Bar (Day selector + Back to Now + Time step) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDayOffset(0);
                  setHourScrollOffset(0);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                  dayOffset === 0
                    ? 'bg-amber-400 text-[#08090C]'
                    : 'bg-[#141720] text-slate-300 hover:text-white border border-white/10'
                }`}
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Hoy</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setDayOffset(1);
                  setHourScrollOffset(0);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  dayOffset === 1
                    ? 'bg-amber-400 text-[#08090C]'
                    : 'bg-[#141720] text-slate-300 hover:text-white border border-white/10'
                }`}
              >
                Mañana
              </button>
              {(dayOffset !== 0 || hourScrollOffset !== 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setDayOffset(0);
                    setHourScrollOffset(0);
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500/15 border border-amber-400/40 text-amber-300 hover:bg-amber-500/25 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Volver a ahora</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setHourScrollOffset((h) => h - 2)}
                aria-label="Retroceder 2 horas"
                className="p-1.5 rounded-lg bg-[#141720] hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="font-mono text-xs text-slate-300 px-2 tabular-nums">
                {formatTimeMadrid(guideStartMs)} – {formatTimeMadrid(guideEndMs)}
              </span>
              <button
                type="button"
                onClick={() => setHourScrollOffset((h) => h + 2)}
                aria-label="Avanzar 2 horas"
                className="p-1.5 rounded-lg bg-[#141720] hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Horizontal 30-Minute Plex Live TV EPG Grid */}
          <div className="rounded-2xl bg-[#0D1017] border border-white/[0.08] overflow-hidden">
            <div className="overflow-x-auto">
              <div style={{ minWidth: `${216 + totalTimelineWidthPx}px` }}>
                {/* Time Ruler Header */}
                <div className="flex border-b border-white/[0.08] bg-[#121620] sticky top-0 z-20">
                  <div className="w-[216px] shrink-0 sticky left-0 z-30 bg-[#121620] border-r border-white/[0.08] px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Canales ({filteredChannels.length})
                  </div>
                  <div className="relative flex" style={{ width: `${totalTimelineWidthPx}px` }}>
                    {timeSlots.map((slotMs) => (
                      <div
                        key={slotMs}
                        style={{ width: `${SLOT_WIDTH_PX}px` }}
                        className="shrink-0 px-3 py-2.5 border-r border-white/[0.05] font-mono text-xs font-semibold text-slate-300 tabular-nums"
                      >
                        {formatTimeMadrid(slotMs)}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Channel Rows */}
                <div className="relative divide-y divide-white/[0.05]">
                  {/* Vertical amber Now Line */}
                  {nowIndicatorOffsetPx !== null && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-amber-400 z-20"
                      style={{ left: `${216 + nowIndicatorOffsetPx}px` }}
                    />
                  )}

                  {filteredChannels.slice(0, visibleCount).map((ch) => {
                    const isFocusedCh = focusedChannel?.id === ch.id;
                    const chEpg = getEpgListForChannel(ch);
                    const visibleBlocks = chEpg.filter(
                      (p) => p.endTime > guideStartMs && p.startTime < guideEndMs
                    );

                    return (
                      <div
                        key={ch.id}
                        className={`flex transition-colors ${
                          isFocusedCh ? 'bg-amber-400/[0.06]' : 'hover:bg-white/[0.02]'
                        }`}
                      >
                        {/* Fixed Left Channel Cell */}
                        <button
                          type="button"
                          data-focusable="true"
                          onMouseEnter={() => {
                            setFocusedChannelId(ch.id);
                            setFocusedProgram(null);
                          }}
                          onFocus={() => {
                            setFocusedChannelId(ch.id);
                            setFocusedProgram(null);
                          }}
                          onClick={() => playChannelWithSelectedVersion(ch)}
                          className={`w-[216px] shrink-0 sticky left-0 z-10 flex items-center gap-2.5 px-3 py-2.5 text-left border-r border-white/[0.08] cursor-pointer transition-colors ${
                            isFocusedCh
                              ? 'bg-[#1A1C24] border-l-2 border-l-amber-400'
                              : 'bg-[#0D1017] hover:bg-[#141822]'
                          }`}
                        >
                          <span className="font-mono text-[11px] text-slate-400 w-7 text-right shrink-0 tabular-nums">
                            {ch.effectiveNumber}
                          </span>
                          <ChannelLogo
                            name={ch.effectiveName}
                            logo={ch.logo}
                            color={ch.logoColor}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-white truncate">
                              {ch.effectiveName}
                            </div>
                            <div className="text-[10px] text-slate-400 flex items-center gap-1.5">
                              <span>{ch.quality}</span>
                              {ch.alternativeVersions && ch.alternativeVersions.length > 1 && (
                                <span className="text-amber-300/90">
                                  · {ch.alternativeVersions.length} v.
                                </span>
                              )}
                            </div>
                          </div>
                        </button>

                        {/* Horizontal Timeline Track */}
                        <div
                          className="relative h-[58px] shrink-0"
                          style={{ width: `${totalTimelineWidthPx}px` }}
                        >
                          {visibleBlocks.length === 0 ? (
                            <button
                              type="button"
                              onMouseEnter={() => {
                                setFocusedChannelId(ch.id);
                                setFocusedProgram(null);
                              }}
                              onFocus={() => {
                                setFocusedChannelId(ch.id);
                                setFocusedProgram(null);
                              }}
                              onClick={() => playChannelWithSelectedVersion(ch)}
                              className={`absolute inset-y-1 inset-x-1 rounded-lg px-3 flex items-center justify-between text-left border transition-colors cursor-pointer ${
                                isFocusedCh
                                  ? 'bg-amber-400/15 border-amber-400 text-white'
                                  : 'bg-[#141822]/70 border-white/[0.06] text-slate-400 hover:border-amber-400/60 hover:text-white'
                              }`}
                            >
                              <span className="text-xs font-medium truncate">
                                {ch.effectiveName} · Emisión en directo
                              </span>
                              <span className="text-[10px] font-mono text-slate-500">Sin EPG</span>
                            </button>
                          ) : (
                            visibleBlocks.map((prog) => {
                              const clampedStart = Math.max(prog.startTime, guideStartMs);
                              const clampedEnd = Math.min(prog.endTime, guideEndMs);
                              const leftPx =
                                ((clampedStart - guideStartMs) / (guideEndMs - guideStartMs)) *
                                totalTimelineWidthPx;
                              const widthPx = Math.max(
                                44,
                                ((clampedEnd - clampedStart) / (guideEndMs - guideStartMs)) *
                                  totalTimelineWidthPx -
                                  4
                              );
                              const isLiveNow = prog.startTime <= nowMs && prog.endTime > nowMs;
                              const isProgFocused = focusedProgram?.id === prog.id && isFocusedCh;

                              return (
                                <button
                                  key={prog.id}
                                  type="button"
                                  data-focusable="true"
                                  onMouseEnter={() => {
                                    setFocusedChannelId(ch.id);
                                    setFocusedProgram(prog);
                                  }}
                                  onFocus={() => {
                                    setFocusedChannelId(ch.id);
                                    setFocusedProgram(prog);
                                  }}
                                  onClick={() => playChannelWithSelectedVersion(ch)}
                                  style={{ left: `${leftPx + 2}px`, width: `${widthPx}px` }}
                                  className={`absolute top-1 bottom-1 rounded-lg px-2.5 text-left border overflow-hidden transition-colors cursor-pointer flex flex-col justify-center ${
                                    isProgFocused
                                      ? 'bg-amber-400 text-[#08090C] border-amber-300 shadow-lg z-10'
                                      : isLiveNow
                                      ? 'bg-[#1B202D] border-amber-400/35 text-white hover:border-amber-400'
                                      : 'bg-[#131722] border-white/[0.07] text-slate-300 hover:border-amber-400/70 hover:text-white'
                                  }`}
                                >
                                  <div className="text-xs font-semibold truncate">{prog.title}</div>
                                  <div
                                    className={`text-[10px] font-mono tabular-nums truncate ${
                                      isProgFocused ? 'text-[#08090C]/80' : 'text-slate-400'
                                    }`}
                                  >
                                    {formatTimeMadrid(prog.startTime)}–{formatTimeMadrid(prog.endTime)}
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
              </div>
            </div>

            {filteredChannels.length > visibleCount && (
              <div className="p-3 border-t border-white/[0.07] text-center bg-[#0B0D12]">
                <button
                  type="button"
                  onClick={() => setVisibleCount((n) => n + GUIDE_CHANNELS_PAGE)}
                  className="px-4 py-2 rounded-xl bg-white/[0.07] hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                >
                  Mostrar más canales ({filteredChannels.length - visibleCount} restantes)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =====================================================================
          VIEW 2: AHORA (Plex Live TV "On Now" Horizontal Category Carousels)
         ===================================================================== */}
      {activeView === 'now' && (
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-5 space-y-6">
          {nowSections.map((section) => (
            <section key={section.id}>
              <div className="flex items-baseline justify-between mb-3">
                <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight">
                  {section.title}
                </h2>
                <span className="font-mono text-xs text-slate-400">{section.channels.length} canales</span>
              </div>

              <div className="flex gap-3.5 overflow-x-auto no-scrollbar pb-2">
                {section.channels.map((ch) => {
                  const { current, next } = getCurrentAndNext(getEpgListForChannel(ch), nowMs);
                  const pct = current
                    ? Math.min(
                        100,
                        Math.max(
                          2,
                          Math.round(((nowMs - current.startTime) / Math.max(1, current.endTime - current.startTime)) * 100)
                        )
                      )
                    : 0;
                  const remMin = current ? Math.max(0, Math.ceil((current.endTime - nowMs) / 60_000)) : 0;

                  return (
                    <button
                      key={`${section.id}-${ch.id}`}
                      type="button"
                      data-focusable="true"
                      onClick={() => playChannelWithSelectedVersion(ch)}
                      className={`group shrink-0 text-left rounded-xl bg-[#12151E] border border-white/[0.08] hover:border-amber-400 focus-visible:border-amber-400 p-3.5 transition-all cursor-pointer ${
                        isTv ? 'w-[320px]' : 'w-[270px] sm:w-[295px]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2.5 mb-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <ChannelLogo
                            name={ch.effectiveName}
                            logo={ch.logo}
                            color={ch.logoColor}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-white truncate group-hover:text-amber-300 transition-colors">
                              <span className="font-mono text-xs text-slate-400 mr-1.5 tabular-nums">
                                {ch.effectiveNumber}
                              </span>
                              {ch.effectiveName}
                            </div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {ch.quality}
                              {ch.alternativeVersions && ch.alternativeVersions.length > 1
                                ? ` · ${ch.alternativeVersions.length} versiones`
                                : ''}
                            </div>
                          </div>
                        </div>

                        <span className="w-8 h-8 rounded-full bg-white/[0.07] group-hover:bg-amber-400 text-white group-hover:text-[#08090C] flex items-center justify-center shrink-0 transition-colors">
                          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                        </span>
                      </div>

                      <div className="text-xs font-semibold text-slate-100 truncate">
                        {current ? current.title : 'Emisión en directo'}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">
                        {current
                          ? `${formatTimeMadrid(current.startTime)}–${formatTimeMadrid(current.endTime)} · quedan ${remMin} min`
                          : next
                          ? `Siguiente: ${next.title}`
                          : ch.effectiveGroup}
                      </div>

                      <div className="mt-2.5 h-1 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-amber-400 transition-all"
                          style={{ width: `${current ? pct : 100}%`, opacity: current ? 1 : 0.25 }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Manual EPG Binding Modal */}
      {epgModalChannel && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Asociar guía EPG manualmente"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEpgModalChannel(null);
          }}
        >
          <div className="w-full max-w-md rounded-2xl bg-[#12151E] border border-white/15 shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-white/[0.08] flex items-center justify-between">
              <div>
                <h3 className="font-display text-sm font-bold text-white">
                  Asociar EPG · {epgModalChannel.effectiveName}
                </h3>
                <p className="text-xs text-slate-400">
                  Asigna manualmente un identificador XMLTV a este canal
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEpgModalChannel(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <input
                type="text"
                value={epgSearchText}
                onChange={(e) => setEpgSearchText(e.target.value)}
                placeholder="Buscar ID de canal EPG..."
                className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-xs text-white focus:outline-none focus:border-amber-400"
              />
              <div className="max-h-56 overflow-y-auto space-y-1">
                {allEpgChannelKeys.length === 0 ? (
                  <div className="text-xs text-slate-400 py-4 text-center">
                    No hay canales EPG cargados que coincidan.
                  </div>
                ) : (
                  allEpgChannelKeys.map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setManualEpgBinding(epgModalChannel.id, key);
                        setEpgModalChannel(null);
                      }}
                      className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-left text-xs text-slate-200 hover:bg-amber-400/20 hover:text-white cursor-pointer"
                    >
                      <span className="font-mono truncate">{key}</span>
                      <Film className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    </button>
                  ))
                )}
              </div>
              {state.epgManualBindings?.[epgModalChannel.id] && (
                <button
                  type="button"
                  onClick={() => {
                    setManualEpgBinding(epgModalChannel.id, null);
                    setEpgModalChannel(null);
                  }}
                  className="w-full py-2 rounded-xl bg-white/[0.06] hover:bg-white/10 text-xs text-rose-300 font-semibold cursor-pointer"
                >
                  Restaurar EPG automática
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {remindersOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Recordatorios de TV"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRemindersOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-2xl bg-[#12151E] border border-white/15 shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-white/[0.08] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-sky-400" />
                <h3 className="font-display text-sm font-bold text-white">
                  Recordatorios programados ({activeReminders.length})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRemindersOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-2 max-h-80 overflow-y-auto">
              {activeReminders.length === 0 ? (
                <p className="text-xs text-slate-400 py-4 text-center">
                  Selecciona un programa futuro en la Guía TV para crear un recordatorio discreto.
                </p>
              ) : (
                activeReminders.map((rem) => (
                  <div
                    key={rem.id}
                    className="p-3 rounded-xl bg-black/35 border border-white/[0.08] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">{rem.programTitle}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {rem.channelName} · {formatTimeMadrid(rem.startTime)} ({rem.leadMinutes === 0 ? 'al comenzar' : `${rem.leadMinutes} min antes`})
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeTvReminder(rem.id)}
                      className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-rose-500/20 text-xs text-rose-200 shrink-0 cursor-pointer"
                    >
                      Quitar
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {managerOpen && <ChannelManagerModal onClose={() => setManagerOpen(false)} />}
    </div>
  );
};
