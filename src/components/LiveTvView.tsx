import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  BellOff,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Film,
  Folder,
  History,
  Info,
  LayoutGrid,
  Link2,
  Maximize2,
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
import { InlineLiveVideoPlayer } from './InlineLiveVideoPlayer';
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

type LiveViewTab = 'tivimate' | 'guide' | 'now';

const CHANNELS_PAGE_SIZE = 60;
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

function getUpcomingPrograms(epgList: EpgProgram[] | undefined, nowMs: number, limit = 5): EpgProgram[] {
  if (!epgList || epgList.length === 0) return [];
  const upcoming: EpgProgram[] = [];
  for (let i = 0; i < epgList.length && upcoming.length < limit; i++) {
    if (epgList[i].startTime > nowMs) {
      upcoming.push(epgList[i]);
    }
  }
  return upcoming;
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
  initialMode = 'epg',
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
    recordChannelWatch,
    toggleFavoriteChannel,
    toggleWatchlist,
    setManualEpgBinding,
    addTvReminder,
    removeTvReminder,
    setPreferredChannelVersion,
  } = useMediaStore();
  const { isTv } = usePlatform();

  // Default to Plex Live TV horizontal EPG Guide with top program hero (preserving TiviMate 3-column menu under "Canales")
  const [activeView, setActiveView] = useState<LiveViewTab>(initialMode === 'now' ? 'now' : 'guide');
  const [selectedSourceId, setSelectedSourceId] = useState<string>(initialSourceId || 'ALL');
  const [selectedGroup, setSelectedGroup] = useState<string>('ALL');
  const [groupSearch, setGroupSearch] = useState('');
  const [channelSearch, setChannelSearch] = useState('');
  const [onlyWithEpg, setOnlyWithEpg] = useState(false);

  // Mobile drill-down step: Nivel 1 (Grupos) -> Nivel 2 (Canales del grupo)
  const [mobileStep, setMobileStep] = useState<'groups' | 'channels'>('groups');
  // Keyboard/D-pad active pane in desktop/TV TiviMate layout
  const [activePane, setActivePane] = useState<'groups' | 'channels'>('groups');

  // Strict separation: focusedChannelId updates EPG metadata ONLY (never opens stream).
  // playingChannelId opens the embedded in-app video player ONLY on explicit user click/Enter.
  const [focusedChannelId, setFocusedChannelId] = useState<string>(initialChannelId || '');
  const [playingChannelId, setPlayingChannelId] = useState<string | null>(null);
  const [focusedProgram, setFocusedProgram] = useState<EpgProgram | null>(null);

  const [visibleCount, setVisibleCount] = useState<number>(CHANNELS_PAGE_SIZE);
  const [guideVisibleCount, setGuideVisibleCount] = useState<number>(GUIDE_CHANNELS_PAGE);
  const [managerOpen, setManagerOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [epgModalChannel, setEpgModalChannel] = useState<ResolvedChannel | null>(null);
  const [epgSearchText, setEpgSearchText] = useState('');
  const [selectedVersionByChannel, setSelectedVersionByChannel] = useState<Record<string, string>>({});
  const [dialBuffer, setDialBuffer] = useState('');
  const [adultUnlocked, setAdultUnlocked] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [guideOffsetMinutes, setGuideOffsetMinutes] = useState(0);
  const [selectedDayOffset, setSelectedDayOffset] = useState(0);
  const [mobileGuideDetailOpen, setMobileGuideDetailOpen] = useState(false);

  const dialTimerRef = useRef<number | null>(null);
  const channelListRef = useRef<HTMLDivElement | null>(null);

  // Sync live clock every 30s (Madrid timezone)
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (initialMode === 'now') setActiveView('now');
    else setActiveView('guide');
  }, [initialMode]);

  useEffect(() => {
    if (initialSourceId) {
      setSelectedSourceId(initialSourceId);
      setSelectedGroup('ALL');
    }
  }, [initialSourceId]);

  useEffect(() => {
    if (initialChannelId) {
      setFocusedChannelId(initialChannelId);
    }
  }, [initialChannelId]);

  const iptvSources = useMemo(
    () => state.sources.filter((s) => s.type === 'iptv' && s.enabled),
    [state.sources]
  );

  const activeFavList = state.favoriteChannelLists[0];
  const favChannelSet = useMemo(
    () => new Set(activeFavList?.channelIds || []),
    [activeFavList]
  );

  const recentChannelIds = useMemo(() => {
    const ids: string[] = [];
    if (state.lastChannelId) ids.push(state.lastChannelId);
    if (state.previousChannelId && state.previousChannelId !== state.lastChannelId) {
      ids.push(state.previousChannelId);
    }
    return ids;
  }, [state.lastChannelId, state.previousChannelId]);

  const recentChannelSet = useMemo(() => new Set(recentChannelIds), [recentChannelIds]);

  const getEpgListForChannel = useCallback(
    (ch: ResolvedChannel): EpgProgram[] => {
      const manualKey = state.epgManualBindings?.[ch.id];
      if (manualKey) {
        const bound = epgByChannel.get(manualKey);
        if (bound?.length) return bound;
      }
      return (ch.epgId ? epgByChannel.get(ch.epgId) : undefined) || epgByChannel.get(ch.id) || [];
    },
    [epgByChannel, state.epgManualBindings]
  );

  // Filter channels by source and adult PIN protection
  const baseChannels = useMemo(() => {
    return liveChannels.filter((ch) => {
      if (selectedSourceId !== 'ALL' && ch.sourceId !== selectedSourceId) return false;
      if (ch.isAdult && !adultUnlocked) return false;
      return true;
    });
  }, [liveChannels, selectedSourceId, adultUnlocked]);

  // Build TiviMate Level-1 Group List with accurate counts
  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    let favCount = 0;
    let recentCount = 0;
    for (const ch of baseChannels) {
      const g = ch.effectiveGroup || 'General';
      counts.set(g, (counts.get(g) || 0) + 1);
      if (favChannelSet.has(ch.id)) favCount += 1;
      if (recentChannelSet.has(ch.id)) recentCount += 1;
    }
    return { counts, favCount, recentCount, total: baseChannels.length };
  }, [baseChannels, favChannelSet, recentChannelSet]);

  interface GroupRow {
    id: string;
    label: string;
    count: number;
    kind: 'system' | 'group';
  }

  const allGroupRows = useMemo<GroupRow[]>(() => {
    const sys: GroupRow[] = [
      { id: 'ALL', label: 'Todos los canales', count: groupCounts.total, kind: 'system' },
      { id: 'FAV', label: 'Favoritos', count: groupCounts.favCount, kind: 'system' },
      { id: 'RECENT', label: 'Recientes', count: groupCounts.recentCount, kind: 'system' },
    ];

    const availableGroupNames: string[] =
      allGroups.length > 0
        ? allGroups
            .filter((g) => !g.hidden)
            .map((g) => g.name)
            .filter((name) => (groupCounts.counts.get(name) || 0) > 0)
        : Array.from(groupCounts.counts.keys()).sort((a, b) => a.localeCompare(b, 'es'));

    const q = groupSearch.trim().toLowerCase();
    const groups: GroupRow[] = availableGroupNames
      .filter((g) => !q || g.toLowerCase().includes(q))
      .map((g) => ({
        id: g,
        label: g,
        count: groupCounts.counts.get(g) || 0,
        kind: 'group',
      }));

    if (q) {
      return [
        ...sys.filter((s) => s.label.toLowerCase().includes(q)),
        ...groups,
      ];
    }
    return [...sys, ...groups];
  }, [allGroups, groupCounts, groupSearch]);

  // Build TiviMate Level-2 Channel List for the currently selected group
  const filteredChannels = useMemo(() => {
    const q = channelSearch.trim().toLowerCase();
    let list = baseChannels;

    if (selectedGroup === 'FAV') {
      list = list.filter((ch) => favChannelSet.has(ch.id));
    } else if (selectedGroup === 'RECENT') {
      const orderMap = new Map<string, number>();
      recentChannelIds.forEach((id, idx) => orderMap.set(id, idx));
      list = list
        .filter((ch) => orderMap.has(ch.id))
        .sort((a, b) => (orderMap.get(a.id) ?? 9999) - (orderMap.get(b.id) ?? 9999));
    } else if (selectedGroup !== 'ALL') {
      list = list.filter((ch) => ch.effectiveGroup === selectedGroup);
    }

    if (onlyWithEpg) {
      list = list.filter((ch) => getEpgListForChannel(ch).length > 0);
    }

    if (q) {
      list = list.filter((ch) => {
        const { current } = getCurrentAndNext(getEpgListForChannel(ch), nowMs);
        return (
          ch.effectiveName.toLowerCase().includes(q) ||
          String(ch.effectiveNumber).includes(q) ||
          ch.effectiveGroup.toLowerCase().includes(q) ||
          (current?.title.toLowerCase().includes(q) ?? false)
        );
      });
    }

    return list;
  }, [
    baseChannels,
    selectedGroup,
    favChannelSet,
    recentChannelIds,
    onlyWithEpg,
    channelSearch,
    getEpgListForChannel,
    nowMs,
  ]);

  // Reset pagination whenever group or search changes
  useEffect(() => {
    setVisibleCount(CHANNELS_PAGE_SIZE);
    setGuideVisibleCount(GUIDE_CHANNELS_PAGE);
    if (channelListRef.current) {
      channelListRef.current.scrollTop = 0;
    }
  }, [selectedGroup, selectedSourceId, channelSearch, onlyWithEpg]);

  const visibleChannels = useMemo(
    () => filteredChannels.slice(0, visibleCount),
    [filteredChannels, visibleCount]
  );

  const guideChannels = useMemo(
    () => filteredChannels.slice(0, guideVisibleCount),
    [filteredChannels, guideVisibleCount]
  );

  const focusedChannel: ResolvedChannel | undefined = useMemo(() => {
    if (focusedChannelId) {
      const found =
        filteredChannels.find((c) => c.id === focusedChannelId) ||
        baseChannels.find((c) => c.id === focusedChannelId);
      if (found) return found;
    }
    return filteredChannels[0] || baseChannels[0];
  }, [focusedChannelId, filteredChannels, baseChannels]);

  const playingChannel: ResolvedChannel | undefined = useMemo(() => {
    if (!playingChannelId) return undefined;
    return baseChannels.find((c) => c.id === playingChannelId);
  }, [playingChannelId, baseChannels]);

  const inspectChannel = focusedChannel || playingChannel;

  const inspectEpgList = useMemo(
    () => (inspectChannel ? getEpgListForChannel(inspectChannel) : []),
    [inspectChannel, getEpgListForChannel]
  );

  const inspectEpg = useMemo(
    () => getCurrentAndNext(inspectEpgList, nowMs),
    [inspectEpgList, nowMs]
  );

  const upcomingForInspect = useMemo(
    () => getUpcomingPrograms(inspectEpgList, nowMs, 4),
    [inspectEpgList, nowMs]
  );

  const playingEpg = useMemo(
    () => (playingChannel ? getCurrentAndNext(getEpgListForChannel(playingChannel), nowMs) : {}),
    [playingChannel, getEpgListForChannel, nowMs]
  );

  const activeProgram = focusedProgram || inspectEpg.current;

  // Match active EPG program against unified VOD catalog (Plex / IPTV / Stremio)
  const vodBridgeMatch = useMemo(() => {
    if (!activeProgram) return null;
    return findVodMatchForEpgProgram(activeProgram, allMedia);
  }, [activeProgram, allMedia]);

  const resolveChannelVersion = useCallback(
    (ch: ResolvedChannel): LiveChannel => {
      const chosenId =
        selectedVersionByChannel[ch.id] || state.preferredChannelVersion?.[ch.id];
      const alt = chosenId ? ch.alternativeVersions?.find((v) => v.channelId === chosenId) : undefined;
      if (!alt) return ch;
      return {
        ...ch,
        streamUrl: alt.streamUrl,
        format: alt.format,
        quality: alt.quality,
        codec: alt.codec,
      };
    },
    [selectedVersionByChannel, state.preferredChannelVersion]
  );

  // Tune channel directly inside the embedded in-app player (1st click) or expand to fullscreen (2nd click)
  const handleChannelClick = useCallback(
    (ch: ResolvedChannel) => {
      setFocusedChannelId(ch.id);
      setFocusedProgram(null);
      if (playingChannelId === ch.id) {
        onOpenFullscreen(resolveChannelVersion(ch));
        return;
      }
      recordChannelWatch(ch.id);
      setPlayingChannelId(ch.id);
    },
    [playingChannelId, onOpenFullscreen, resolveChannelVersion, recordChannelWatch]
  );

  const handleTuneInline = useCallback(
    (ch: ResolvedChannel) => {
      setFocusedChannelId(ch.id);
      setFocusedProgram(null);
      recordChannelWatch(ch.id);
      setPlayingChannelId(ch.id);
    },
    [recordChannelWatch]
  );

  const handleSelectGroup = useCallback((groupId: string) => {
    setSelectedGroup(groupId);
    setMobileStep('channels');
    setActivePane('channels');
  }, []);

  // Keyboard & TV Remote D-Pad navigation + numeric dial jump (0-9)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (managerOpen || remindersOpen || epgModalChannel) return;

      // Numeric dial direct jump (0-9)
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        const nextBuf = (dialBuffer + e.key).slice(-4);
        setDialBuffer(nextBuf);
        if (dialTimerRef.current) window.clearTimeout(dialTimerRef.current);
        dialTimerRef.current = window.setTimeout(() => {
          const num = Number(nextBuf);
          const match = baseChannels.find((c) => c.effectiveNumber === num);
          if (match) {
            setSelectedGroup('ALL');
            setFocusedChannelId(match.id);
            recordChannelWatch(match.id);
            setPlayingChannelId(match.id);
          }
          setDialBuffer('');
        }, 950);
        return;
      }

      if (activeView !== 'tivimate') return;

      if (e.key === 'ArrowRight' && activePane === 'groups') {
        e.preventDefault();
        setActivePane('channels');
      } else if (e.key === 'ArrowLeft' && activePane === 'channels') {
        e.preventDefault();
        setActivePane('groups');
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        if (activePane === 'groups' && allGroupRows.length > 0) {
          e.preventDefault();
          const curIdx = Math.max(0, allGroupRows.findIndex((g) => g.id === selectedGroup));
          const nextIdx = (curIdx + delta + allGroupRows.length) % allGroupRows.length;
          setSelectedGroup(allGroupRows[nextIdx].id);
        } else if (activePane === 'channels' && visibleChannels.length > 0) {
          e.preventDefault();
          const curIdx = Math.max(0, visibleChannels.findIndex((c) => c.id === focusedChannel?.id));
          const nextIdx = Math.max(0, Math.min(visibleChannels.length - 1, curIdx + delta));
          setFocusedChannelId(visibleChannels[nextIdx].id);
          setFocusedProgram(null);
        }
      } else if (e.key === 'Enter') {
        if (activePane === 'groups') {
          e.preventDefault();
          setActivePane('channels');
          setMobileStep('channels');
        } else if (activePane === 'channels' && focusedChannel) {
          e.preventDefault();
          handleChannelClick(focusedChannel);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeView,
    activePane,
    allGroupRows,
    selectedGroup,
    visibleChannels,
    focusedChannel,
    baseChannels,
    dialBuffer,
    managerOpen,
    remindersOpen,
    epgModalChannel,
    handleChannelClick,
    recordChannelWatch,
  ]);

  // Day selector for EPG Guide (Today / Tomorrow / +2 days)
  const dayOptions = useMemo(() => {
    const base = new Date(nowMs);
    return [0, 1, 2].map((offset) => {
      const d = new Date(base.getTime() + offset * 86_400_000);
      return {
        offset,
        label: offset === 0 ? 'Hoy' : offset === 1 ? 'Mañana' : formatDayMadrid(d.getTime()),
      };
    });
  }, [nowMs]);

  const guideStartMs = useMemo(() => {
    const base = nowMs + selectedDayOffset * 86_400_000 + guideOffsetMinutes * 60_000;
    const slotMs = SLOT_MINUTES * 60_000;
    return Math.floor(base / slotMs) * slotMs;
  }, [nowMs, selectedDayOffset, guideOffsetMinutes]);

  const guideEndMs = guideStartMs + VISIBLE_SLOTS * SLOT_MINUTES * 60_000;
  const timeSlots = useMemo(
    () => Array.from({ length: VISIBLE_SLOTS }, (_, i) => guideStartMs + i * SLOT_MINUTES * 60_000),
    [guideStartMs]
  );
  const totalTimelineWidthPx = VISIBLE_SLOTS * SLOT_WIDTH_PX;
  const nowIndicatorLeftPx = useMemo(() => {
    if (nowMs < guideStartMs || nowMs > guideEndMs) return null;
    return ((nowMs - guideStartMs) / (guideEndMs - guideStartMs)) * totalTimelineWidthPx;
  }, [nowMs, guideStartMs, guideEndMs, totalTimelineWidthPx]);

  // "Ahora" horizontal sections
  const nowSections = useMemo(() => {
    const sections: Array<{ id: string; title: string; channels: ResolvedChannel[] }> = [];
    const favList = baseChannels.filter((c) => favChannelSet.has(c.id));
    if (favList.length > 0) sections.push({ id: 'favs', title: 'Favoritos', channels: favList.slice(0, 24) });
    const recentList = recentChannelIds
      .map((id) => baseChannels.find((c) => c.id === id))
      .filter((c): c is ResolvedChannel => Boolean(c));
    if (recentList.length > 0) {
      sections.push({ id: 'recent', title: 'Vistos recientemente', channels: recentList.slice(0, 20) });
    }
    const buckets = new Map<string, ResolvedChannel[]>();
    for (const ch of baseChannels) {
      const bucket = classifySpanishTvBucket(ch.effectiveGroup, ch.effectiveName);
      const list = buckets.get(bucket) || [];
      if (list.length < 24) {
        list.push(ch);
        buckets.set(bucket, list);
      }
    }
    const order = ['Generalistas', 'Deportes', 'Cine', 'Series', 'Documentales', 'Noticias', 'Infantil', 'Autonómicos'];
    for (const name of order) {
      const list = buckets.get(name);
      if (list && list.length > 0) {
        sections.push({ id: `bucket-${name}`, title: name, channels: list });
        buckets.delete(name);
      }
    }
    for (const [name, list] of buckets.entries()) {
      if (sections.length >= 12) break;
      sections.push({ id: `extra-${name}`, title: name, channels: list });
    }
    return sections;
  }, [baseChannels, favChannelSet, recentChannelIds]);

  const activeReminders = useMemo(
    () => (state.tvReminders || []).filter((r) => r.endTime > nowMs).sort((a, b) => a.startTime - b.startTime),
    [state.tvReminders, nowMs]
  );

  const hasReminderForProgram = useCallback(
    (programId: string) => activeReminders.some((r) => r.programId === programId),
    [activeReminders]
  );

  const toggleProgramReminder = useCallback(
    (ch: ResolvedChannel, prog: EpgProgram) => {
      const existing = activeReminders.find((r) => r.programId === prog.id);
      if (existing) {
        removeTvReminder(existing.id);
      } else {
        addTvReminder({
          channelId: ch.id,
          channelName: ch.effectiveName,
          programId: prog.id,
          programTitle: prog.title,
          startTime: prog.startTime,
          endTime: prog.endTime,
          leadMinutes: 5,
        });
      }
    },
    [activeReminders, addTvReminder, removeTvReminder]
  );

  const allEpgChannelKeys = useMemo(() => {
    const q = epgSearchText.trim().toLowerCase();
    return Array.from(epgByChannel.keys())
      .filter((k) => !q || k.toLowerCase().includes(q))
      .slice(0, 60);
  }, [epgByChannel, epgSearchText]);

  const hasHiddenAdultChannels = useMemo(
    () => liveChannels.some((c) => c.isAdult) && !adultUnlocked,
    [liveChannels, adultUnlocked]
  );

  const activeGroupLabel = useMemo(() => {
    const found = allGroupRows.find((g) => g.id === selectedGroup);
    return found ? found.label : selectedGroup;
  }, [allGroupRows, selectedGroup]);

  // Empty state when no IPTV playlist has been added yet
  if (liveChannels.length === 0) {
    return (
      <div
        data-plex-live="true"
        className="min-h-screen pt-20 md:pt-12 md:pl-[92px] pb-24 px-4 sm:px-6 bg-[#0D0D0D] flex flex-col items-center justify-center text-center"
      >
        <div className="w-16 h-16 rounded-2xl bg-[#1A1A1A] border border-white/[0.1] flex items-center justify-center mb-5">
          <Tv className="w-8 h-8 text-[#E5A00D]" />
        </div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
          TV en directo y Guía EPG
        </h1>
        <p className="text-sm text-[#B3B3B3] mt-2.5 max-w-md leading-relaxed">
          Añade tu lista M3U o cuenta Xtream Codes para disfrutar de la parrilla EPG en directo, grupos y canales con logos y reproducción dentro de la app con todos los códecs.
        </p>
        {onOpenAddPlaylist && (
          <button
            type="button"
            onClick={onOpenAddPlaylist}
            className="mt-6 inline-flex items-center gap-2 px-5 py-3 rounded-full bg-amber-400 hover:bg-amber-300 text-[#0D0D0D] text-sm font-bold transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Añadir lista IPTV (M3U / Xtream)</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-plex-live="true"
      className="min-h-screen pt-14 md:pt-0 md:pl-[92px] pb-24 lg:pb-8 bg-[#0D0D0D] text-white"
    >
      {/* Numeric Dial Overlay */}
      {dialBuffer && (
        <div className="fixed top-20 right-6 z-40 px-4 py-2 rounded-xl bg-[#161616]/95 border border-amber-400/70 shadow-2xl">
          <div className="text-[10px] font-mono uppercase tracking-wider text-amber-400">Dial directo</div>
          <div className="font-mono text-2xl font-bold text-white tabular-nums">{dialBuffer}</div>
        </div>
      )}

      {/* ===================== PLEX LIVE TV TOP NAVIGATION BAR ===================== */}
      <div className="border-b border-white/[0.08] bg-[#141414]/95 sticky top-14 md:top-0 z-20 backdrop-blur-md">
        <div className="max-w-[1640px] mx-auto px-3 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2.5">
          {/* Left: Plex Live TV View Switcher (Guía TV | Ahora | Canales TiviMate) */}
          <div className="flex items-center gap-2.5">
            <div className="hidden sm:flex items-center gap-2 pr-2 border-r border-white/[0.08]">
              <span className="w-2 h-2 rounded-full bg-[#E5A00D]" />
              <span className="text-sm font-bold tracking-tight text-white">TV en directo</span>
            </div>

            <div className="inline-flex items-center p-1 rounded-full bg-[#1E1E1E] border border-white/[0.08]">
              <button
                type="button"
                data-testid="livetv-tab-guide"
                onClick={() => setActiveView('guide')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                  activeView === 'guide'
                    ? 'bg-amber-400 text-[#0D0D0D]'
                    : 'text-[#B3B3B3] hover:text-white'
                }`}
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Guía TV</span>
              </button>
              <button
                type="button"
                data-testid="livetv-tab-now"
                onClick={() => setActiveView('now')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                  activeView === 'now'
                    ? 'bg-amber-400 text-[#0D0D0D]'
                    : 'text-[#B3B3B3] hover:text-white'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Ahora</span>
              </button>
              <button
                type="button"
                data-testid="livetv-tab-tivimate"
                onClick={() => setActiveView('tivimate')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                  activeView === 'tivimate'
                    ? 'bg-amber-400 text-[#0D0D0D]'
                    : 'text-[#B3B3B3] hover:text-white'
                }`}
              >
                <Tv className="w-3.5 h-3.5" />
                <span>Canales</span>
              </button>
            </div>

            {iptvSources.length > 1 && (
              <select
                aria-label="Lista IPTV activa"
                value={selectedSourceId}
                onChange={(e) => {
                  setSelectedSourceId(e.target.value);
                  setSelectedGroup('ALL');
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[#131824] border border-white/[0.08] text-xs text-slate-200 focus:outline-none focus:border-amber-400"
              >
                <option value="ALL">Todas las listas ({iptvSources.length})</option>
                {iptvSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Right: Quick Tools (Previous channel, Filter countries/groups, Reminders, Manager, Add IPTV) */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {previousChannel && (
              <button
                type="button"
                onClick={() => handleTuneInline(previousChannel)}
                title={`Volver a ${previousChannel.effectiveName}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 transition-colors cursor-pointer"
              >
                <History className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline max-w-[120px] truncate">{previousChannel.effectiveName}</span>
              </button>
            )}

            {onOpenGroupFilters && (
              <button
                type="button"
                onClick={onOpenGroupFilters}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Países y grupos</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setRemindersOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 transition-colors cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              {activeReminders.length > 0 && (
                <span className="font-mono text-[11px] text-amber-400 tabular-nums">{activeReminders.length}</span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setManagerOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 transition-colors cursor-pointer"
            >
              <Radio className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Gestionar</span>
            </button>

            {hasHiddenAdultChannels && onRequestPinUnlock && (
              <button
                type="button"
                onClick={() => onRequestPinUnlock(() => setAdultUnlocked(true), 'Desbloquear grupos +18')}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                +18
              </button>
            )}

            {onOpenAddPlaylist && (
              <button
                type="button"
                onClick={onOpenAddPlaylist}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/35 text-xs font-semibold text-amber-300 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Lista IPTV</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* =====================================================================
          VIEW 1 (DEFAULT): AUTÉNTICO MENÚ TIVIMATE (GRUPOS -> CANALES -> VÍDEO EN DIRECTO)
         ===================================================================== */}
      {activeView === 'tivimate' && (
        <div
          data-testid="tivimate-live-layout"
          className="max-w-[1600px] mx-auto px-3 sm:px-5 pt-3.5"
        >
          {/* Mobile Sticky Embedded Player when a channel is playing */}
          {playingChannel && (
            <div className="lg:hidden mb-3.5">
              <InlineLiveVideoPlayer
                channel={playingChannel}
                effectiveName={playingChannel.effectiveName}
                effectiveNumber={playingChannel.effectiveNumber}
                effectiveGroup={playingChannel.effectiveGroup}
                programTitle={playingEpg.current?.title}
                isFavorite={favChannelSet.has(playingChannel.id)}
                bufferProfile={state.settings.bufferProfile}
                selectedVersionId={
                  selectedVersionByChannel[playingChannel.id] ||
                  state.preferredChannelVersion?.[playingChannel.id]
                }
                onSelectVersion={(verId) => {
                  setSelectedVersionByChannel((prev) => ({ ...prev, [playingChannel.id]: verId }));
                  setPreferredChannelVersion(playingChannel.id, verId);
                }}
                onToggleFavorite={() => toggleFavoriteChannel(playingChannel.id, activeFavList?.id)}
                onExpandFullscreen={(ch) => onOpenFullscreen(ch)}
                onStop={() => setPlayingChannelId(null)}
              />
            </div>
          )}

          {/* 3-Column TiviMate Workspace on Desktop/TV · Smooth 2-Step Drill-Down on Mobile */}
          <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(340px,1fr)_420px] xl:grid-cols-[280px_minmax(380px,1fr)_470px] gap-3 items-start">
            {/* ==================== COLUMNA 1: NIVEL DE GRUPOS DE CANALES ==================== */}
            <section
              aria-label="Grupos de canales IPTV"
              data-testid="tivimate-groups-column"
              onClick={() => setActivePane('groups')}
              className={`${
                mobileStep === 'channels' ? 'hidden lg:flex' : 'flex'
              } flex-col rounded-xl bg-[#0D111A] border overflow-hidden lg:h-[calc(100vh-146px)] ${
                activePane === 'groups' ? 'border-amber-400/45' : 'border-white/[0.08]'
              }`}
            >
              <div className="p-3 border-b border-white/[0.08] space-y-2.5 bg-[#101521]">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Folder className="w-4 h-4 text-amber-400" />
                    <h2 className="font-display text-sm font-bold text-white">Grupos</h2>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                    {allGroupRows.length}
                  </span>
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={groupSearch}
                    onChange={(e) => setGroupSearch(e.target.value)}
                    placeholder="Buscar grupo..."
                    className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-[#080B10] border border-white/[0.08] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
                  />
                  {groupSearch && (
                    <button
                      type="button"
                      onClick={() => setGroupSearch('')}
                      aria-label="Limpiar búsqueda de grupos"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04] max-h-[65vh] lg:max-h-none">
                {allGroupRows.map((grp) => {
                  const active = selectedGroup === grp.id;
                  return (
                    <button
                      key={grp.id}
                      type="button"
                      data-focusable="true"
                      onClick={() => handleSelectGroup(grp.id)}
                      className={`w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                        active
                          ? 'bg-amber-400 text-[#08090C] font-bold'
                          : 'text-slate-200 hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {grp.id === 'FAV' ? (
                          <Star className={`w-3.5 h-3.5 shrink-0 ${active ? 'fill-current' : 'text-amber-400'}`} />
                        ) : grp.id === 'RECENT' ? (
                          <History className={`w-3.5 h-3.5 shrink-0 ${active ? '' : 'text-sky-400'}`} />
                        ) : (
                          <Tv className={`w-3.5 h-3.5 shrink-0 ${active ? '' : 'text-slate-500'}`} />
                        )}
                        <span className="text-xs truncate">{grp.label}</span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span
                          className={`font-mono text-[11px] tabular-nums ${
                            active ? 'text-[#08090C]/80' : 'text-slate-400'
                          }`}
                        >
                          {grp.count}
                        </span>
                        <ChevronRight
                          className={`w-3.5 h-3.5 ${active ? 'text-[#08090C]' : 'text-slate-600'}`}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* ==================== COLUMNA 2: CANALES DEL GRUPO SELECCIONADO ==================== */}
            <section
              aria-label="Lista de canales del grupo"
              data-testid="tivimate-channels-column"
              onClick={() => setActivePane('channels')}
              className={`${
                mobileStep === 'groups' ? 'hidden lg:flex' : 'flex'
              } flex-col rounded-xl bg-[#0D111A] border overflow-hidden lg:h-[calc(100vh-146px)] ${
                activePane === 'channels' ? 'border-amber-400/45' : 'border-white/[0.08]'
              }`}
            >
              {/* Group Header + Channel Search */}
              <div className="p-3 border-b border-white/[0.08] bg-[#101521] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setMobileStep('groups')}
                      className="lg:hidden inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/[0.08] text-xs font-semibold text-white cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Grupos</span>
                    </button>
                    <h2 className="font-display text-sm font-bold text-white truncate">
                      {activeGroupLabel}
                    </h2>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setOnlyWithEpg((v) => !v)}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                        onlyWithEpg
                          ? 'bg-amber-400/20 border-amber-400/50 text-amber-300'
                          : 'bg-white/[0.04] border-white/[0.08] text-slate-400 hover:text-white'
                      }`}
                    >
                      Con EPG
                    </button>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {filteredChannels.length}
                    </span>
                  </div>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={channelSearch}
                    onChange={(e) => setChannelSearch(e.target.value)}
                    placeholder="Buscar canal, dial o programa..."
                    className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-[#080B10] border border-white/[0.08] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
                  />
                  {channelSearch && (
                    <button
                      type="button"
                      onClick={() => setChannelSearch('')}
                      aria-label="Limpiar búsqueda de canales"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* TiviMate Channel Rows */}
              <div
                ref={channelListRef}
                className="flex-1 overflow-y-auto divide-y divide-white/[0.05] max-h-[68vh] lg:max-h-none"
              >
                {visibleChannels.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-400 space-y-2">
                    <p>No hay canales en este grupo con el filtro actual.</p>
                    {(channelSearch || onlyWithEpg || selectedGroup !== 'ALL') && (
                      <button
                        type="button"
                        onClick={() => {
                          setChannelSearch('');
                          setOnlyWithEpg(false);
                          setSelectedGroup('ALL');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/15 text-white font-semibold cursor-pointer"
                      >
                        Mostrar todos los canales
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    {visibleChannels.map((ch) => {
                      const isPlaying = playingChannelId === ch.id;
                      const isFocused = focusedChannel?.id === ch.id;
                      const isFav = favChannelSet.has(ch.id);
                      const { current } = getCurrentAndNext(getEpgListForChannel(ch), nowMs);
                      const pct = current
                        ? Math.min(
                            100,
                            Math.max(
                              2,
                              Math.round(
                                ((nowMs - current.startTime) /
                                  Math.max(1, current.endTime - current.startTime)) *
                                  100
                              )
                            )
                          )
                        : 0;

                      return (
                        <div
                          key={ch.id}
                          onMouseEnter={() => {
                            // Focus updates metadata ONLY; never starts stream on hover
                            setFocusedChannelId(ch.id);
                            setFocusedProgram(null);
                          }}
                          className={`group flex items-center gap-2.5 px-3 py-2.5 transition-colors ${
                            isPlaying
                              ? 'bg-amber-400/15'
                              : isFocused
                                ? 'bg-white/[0.06]'
                                : 'hover:bg-white/[0.04]'
                          }`}
                        >
                          <button
                            type="button"
                            data-focusable="true"
                            onFocus={() => {
                              setFocusedChannelId(ch.id);
                              setFocusedProgram(null);
                            }}
                            onClick={() => handleChannelClick(ch)}
                            className="flex-1 min-w-0 flex items-center gap-2.5 text-left cursor-pointer"
                          >
                            {/* Dial Number */}
                            <span
                              className={`w-8 shrink-0 font-mono text-xs tabular-nums text-right ${
                                isPlaying ? 'text-amber-300 font-bold' : 'text-slate-500'
                              }`}
                            >
                              {String(ch.effectiveNumber).padStart(2, '0')}
                            </span>

                            {/* Crisp Channel Icon */}
                            <ChannelLogo
                              name={ch.effectiveName}
                              logo={ch.logo}
                              color={ch.logoColor}
                              size="sm"
                            />

                            {/* Channel Name + Live Program + Thin Progress Bar */}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className={`text-xs sm:text-[13px] font-semibold truncate ${
                                    isPlaying ? 'text-amber-300' : 'text-white'
                                  }`}
                                >
                                  {ch.effectiveName}
                                </span>
                                <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                                  {isPlaying ? 'EN DIRECTO · ' : ''}
                                  {ch.quality}
                                  {ch.alternativeVersions && ch.alternativeVersions.length > 1
                                    ? ` · ${ch.alternativeVersions.length}v`
                                    : ''}
                                </span>
                              </div>

                              <div className="text-[11px] text-slate-400 truncate mt-0.5">
                                {current
                                  ? `${current.title} · ${formatTimeMadrid(current.startTime)}–${formatTimeMadrid(current.endTime)}`
                                  : ch.effectiveGroup}
                              </div>

                              {current && (
                                <div className="mt-1.5 h-[2px] w-full rounded-full bg-white/10 overflow-hidden">
                                  <div
                                    className="h-full bg-amber-400"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              )}
                            </div>
                          </button>

                          {/* Favorite Star Toggle */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFavoriteChannel(ch.id, activeFavList?.id);
                            }}
                            aria-label={isFav ? `Quitar ${ch.effectiveName} de favoritos` : `Añadir ${ch.effectiveName} a favoritos`}
                            className={`p-1.5 rounded-lg shrink-0 transition-colors cursor-pointer ${
                              isFav
                                ? 'text-amber-400 hover:bg-amber-400/15'
                                : 'text-slate-600 hover:text-slate-200 hover:bg-white/[0.06]'
                            }`}
                          >
                            <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
                          </button>
                        </div>
                      );
                    })}

                    {filteredChannels.length > visibleCount && (
                      <div className="p-3 text-center bg-[#0A0D14]">
                        <button
                          type="button"
                          onClick={() => setVisibleCount((n) => n + CHANNELS_PAGE_SIZE)}
                          className="px-4 py-2 rounded-lg bg-white/[0.07] hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                        >
                          Cargar más canales ({filteredChannels.length - visibleCount} restantes)
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>

            {/* ==================== COLUMNA 3: REPRODUCTOR EMBEBIDO + DETALLES EPG ==================== */}
            <aside
              aria-label="Reproductor integrado e información del canal"
              data-testid="tivimate-preview-column"
              className="hidden lg:flex flex-col gap-3 lg:h-[calc(100vh-146px)] overflow-y-auto pr-0.5"
            >
              {/* Top: Embedded In-App Live Player (or ready-to-play preview when no stream is active yet) */}
              {playingChannel ? (
                <InlineLiveVideoPlayer
                  channel={playingChannel}
                  effectiveName={playingChannel.effectiveName}
                  effectiveNumber={playingChannel.effectiveNumber}
                  effectiveGroup={playingChannel.effectiveGroup}
                  programTitle={playingEpg.current?.title}
                  isFavorite={favChannelSet.has(playingChannel.id)}
                  bufferProfile={state.settings.bufferProfile}
                  selectedVersionId={
                    selectedVersionByChannel[playingChannel.id] ||
                    state.preferredChannelVersion?.[playingChannel.id]
                  }
                  onSelectVersion={(verId) => {
                    setSelectedVersionByChannel((prev) => ({ ...prev, [playingChannel.id]: verId }));
                    setPreferredChannelVersion(playingChannel.id, verId);
                  }}
                  onToggleFavorite={() => toggleFavoriteChannel(playingChannel.id, activeFavList?.id)}
                  onExpandFullscreen={(ch) => onOpenFullscreen(ch)}
                  onStop={() => setPlayingChannelId(null)}
                />
              ) : (
                inspectChannel && (
                  <div className="rounded-xl overflow-hidden bg-[#0D111A] border border-white/[0.08]">
                    <div className="aspect-video bg-[#070A10] flex flex-col items-center justify-center p-6 text-center relative">
                      <ChannelLogo
                        name={inspectChannel.effectiveName}
                        logo={inspectChannel.logo}
                        color={inspectChannel.logoColor}
                        size="lg"
                      />
                      <div className="mt-3 font-display text-base font-bold text-white">
                        <span className="font-mono text-amber-400 mr-2 tabular-nums">
                          {String(inspectChannel.effectiveNumber).padStart(2, '0')}
                        </span>
                        {inspectChannel.effectiveName}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        {inspectChannel.effectiveGroup} · {inspectChannel.quality}
                      </div>
                      <div className="mt-4 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleTuneInline(inspectChannel)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-[#08090C] text-xs font-bold transition-colors cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Ver aquí</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenFullscreen(resolveChannelVersion(inspectChannel))}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.08] hover:bg-white/15 border border-white/10 text-xs font-semibold text-white transition-colors cursor-pointer"
                        >
                          <Maximize2 className="w-3.5 h-3.5" />
                          <span>Pantalla completa</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )
              )}

              {/* Bottom: Current Program Metadata + EPG-to-VOD Bridge + Upcoming Schedule */}
              {inspectChannel && (
                <div className="rounded-xl bg-[#0D111A] border border-white/[0.08] p-4 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] font-mono text-amber-400 uppercase tracking-wider">
                        {activeProgram
                          ? `${formatTimeMadrid(activeProgram.startTime)} – ${formatTimeMadrid(activeProgram.endTime)}`
                          : inspectChannel.effectiveGroup}
                      </div>
                      <h3 className="font-display text-base font-bold text-white mt-0.5 leading-snug">
                        {activeProgram ? activeProgram.title : inspectChannel.effectiveName}
                      </h3>
                      {activeProgram?.category && (
                        <div className="text-xs text-slate-400 mt-0.5">{activeProgram.category}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEpgModalChannel(inspectChannel);
                        setEpgSearchText(inspectChannel.effectiveName);
                      }}
                      title="Asociar guía EPG manualmente"
                      className="p-2 rounded-lg bg-white/[0.05] hover:bg-white/10 border border-white/[0.08] text-slate-300 hover:text-white shrink-0 cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {activeProgram?.description && (
                    <p className="text-xs text-slate-300 leading-relaxed line-clamp-3">
                      {activeProgram.description}
                    </p>
                  )}

                  {/* Quick Channel Actions when focused channel differs from currently playing */}
                  {playingChannelId && playingChannelId !== inspectChannel.id && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleTuneInline(inspectChannel)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-[#08090C] text-xs font-bold cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Cambiar a {inspectChannel.effectiveName}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenFullscreen(resolveChannelVersion(inspectChannel))}
                        className="px-3 py-2 rounded-lg bg-white/[0.07] hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                      >
                        Pantalla completa
                      </button>
                    </div>
                  )}

                  {/* EPG <-> VOD Bridge ("Ver desde el principio" in Plex / IPTV / Stremio) */}
                  {vodBridgeMatch && (onPlayMedia || onSelectMedia) && (
                    <div className="p-3 rounded-lg bg-[#131926] border border-sky-400/25 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold text-sky-300 flex items-center gap-1">
                          <Sparkles className="w-3 h-3" />
                          <span>Disponible bajo demanda</span>
                        </div>
                        <div className="text-xs font-bold text-white truncate mt-0.5">
                          {vodBridgeMatch.mediaItem.title}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {onPlayMedia && (
                          <button
                            type="button"
                            onClick={() => onPlayMedia(vodBridgeMatch.mediaItem)}
                            className="px-2.5 py-1.5 rounded-lg bg-sky-400 hover:bg-sky-300 text-[#08090C] text-[11px] font-bold cursor-pointer"
                          >
                            Desde el inicio
                          </button>
                        )}
                        {onSelectMedia && (
                          <button
                            type="button"
                            onClick={() => onSelectMedia(vodBridgeMatch.mediaItem)}
                            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                            aria-label="Ver ficha"
                          >
                            <Info className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleWatchlist(vodBridgeMatch.mediaItem.id)}
                          aria-label="Guardar en Mi lista"
                          className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                        >
                          {activeProfile.watchlistIds.includes(vodBridgeMatch.mediaItem.id) ? (
                            <Check className="w-3.5 h-3.5 text-amber-400" />
                          ) : (
                            <Plus className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Upcoming Schedule on this Channel */}
                  <div className="pt-2 border-t border-white/[0.08] space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                        A continuación
                      </span>
                      <Clock className="w-3.5 h-3.5 text-slate-500" />
                    </div>
                    {upcomingForInspect.length === 0 ? (
                      <div className="text-xs text-slate-500">
                        Sin programación futura cargada para este canal.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {upcomingForInspect.map((prog) => {
                          const reminded = hasReminderForProgram(prog.id);
                          return (
                            <div
                              key={prog.id}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-[#090C12] border border-white/[0.05]"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-slate-200 truncate">
                                  {prog.title}
                                </div>
                                <div className="font-mono text-[10px] text-slate-400 tabular-nums mt-0.5">
                                  {formatTimeMadrid(prog.startTime)} – {formatTimeMadrid(prog.endTime)}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => toggleProgramReminder(inspectChannel, prog)}
                                aria-label={reminded ? 'Quitar recordatorio' : 'Crear recordatorio'}
                                className={`p-1.5 rounded-md border shrink-0 cursor-pointer ${
                                  reminded
                                    ? 'bg-amber-400/20 border-amber-400/50 text-amber-300'
                                    : 'bg-white/[0.04] border-white/[0.08] text-slate-400 hover:text-white'
                                }`}
                              >
                                {reminded ? <BellOff className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </aside>
          </div>
        </div>
      )}

      {/* =====================================================================
          VIEW 1 (DEFAULT): PLEX LIVE TV — GUÍA TV (HERO SUPERIOR + PARRILLA EPG)
         ===================================================================== */}
      {activeView === 'guide' && (
        <div
          data-testid="plex-live-guide"
          className="max-w-[1640px] mx-auto px-3 sm:px-6 pt-4 space-y-4"
        >
          {/* Plex Live TV Top Selected-Program Hero Info Banner (compact collapsible on mobile, top 1/3 on TV) */}
          {inspectChannel && (
            <section
              aria-label="Programa seleccionado en Guía TV"
              className="rounded-[16px] bg-[#141821] md:bg-[#161616] border border-[#303846] md:border-white/[0.08] overflow-hidden"
            >
              <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-3 sm:gap-4 p-3.5 sm:p-5 items-center">
                <div className="space-y-2.5 sm:space-y-3 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <ChannelLogo
                        name={inspectChannel.effectiveName}
                        logo={inspectChannel.logo}
                        color={inspectChannel.logoColor}
                        size="md"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#FFBE45]/20 text-[#FFBE45] font-bold uppercase tracking-wider text-[10px]">
                            EN DIRECTO
                          </span>
                          <span className="font-mono text-[#FFBE45] font-semibold tabular-nums">
                            {String(inspectChannel.effectiveNumber).padStart(2, '0')}
                          </span>
                          <span className="font-semibold text-[#F7F9FC] truncate">
                            {inspectChannel.effectiveName}
                          </span>
                          <span className="hidden sm:inline text-[#808080]">·</span>
                          <span className="hidden sm:inline text-[#BCC5D2] truncate">{inspectChannel.effectiveGroup}</span>
                          <span className="hidden sm:inline text-[#808080]">·</span>
                          <span className="hidden sm:inline font-mono text-[11px] text-[#BCC5D2]">{inspectChannel.quality}</span>
                        </div>
                        <h2 className="font-display text-base sm:text-xl font-bold text-[#F7F9FC] mt-0.5 sm:mt-1 truncate">
                          {activeProgram ? activeProgram.title : `${inspectChannel.effectiveName} · Emisión en directo`}
                        </h2>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMobileGuideDetailOpen((v) => !v)}
                      className="lg:hidden min-h-[40px] px-3 rounded-[10px] bg-[#202632] border border-[#303846] text-xs font-semibold text-[#8CCAFF] shrink-0 cursor-pointer"
                    >
                      {mobileGuideDetailOpen ? 'Ocultar' : 'Detalle'}
                    </button>
                  </div>

                  {activeProgram && (
                    <div className={`${mobileGuideDetailOpen ? 'block' : 'hidden lg:block'} space-y-1.5`}>
                      <div className="flex items-center gap-2.5 text-xs font-mono text-[#BCC5D2] tabular-nums">
                        <span className="text-[#FFBE45]">
                          {formatTimeMadrid(activeProgram.startTime)} – {formatTimeMadrid(activeProgram.endTime)}
                        </span>
                        {activeProgram.category && (
                          <>
                            <span className="text-[#666666]">·</span>
                            <span className="font-sans text-[#BCC5D2]">{activeProgram.category}</span>
                          </>
                        )}
                      </div>
                      {activeProgram.startTime <= nowMs && activeProgram.endTime > nowMs && (
                        <div className="max-w-md h-1.5 rounded-full bg-white/[0.12] overflow-hidden">
                          <div
                            className="h-full bg-[#FFBE45] rounded-full"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.max(
                                  4,
                                  ((nowMs - activeProgram.startTime) /
                                    Math.max(1, activeProgram.endTime - activeProgram.startTime)) *
                                    100
                                )
                              )}%`,
                            }}
                          />
                        </div>
                      )}
                      {activeProgram.description && (
                        <p className="text-xs sm:text-sm text-[#BCC5D2] leading-relaxed line-clamp-2 max-w-3xl">
                          {activeProgram.description}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => handleTuneInline(inspectChannel)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-amber-400 hover:bg-amber-300 text-[#0D0D0D] text-xs font-bold transition-colors cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Ver en la guía</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenFullscreen(resolveChannelVersion(inspectChannel))}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#242424] hover:bg-[#303030] border border-white/[0.1] text-xs font-semibold text-white transition-colors cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      <span>Pantalla completa</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleFavoriteChannel(inspectChannel.id, activeFavList?.id)}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border text-xs font-semibold transition-colors cursor-pointer ${
                        favChannelSet.has(inspectChannel.id)
                          ? 'bg-amber-400/20 border-amber-400/50 text-amber-300'
                          : 'bg-[#242424] border-white/[0.08] text-[#B3B3B3] hover:text-white'
                      }`}
                    >
                      <Star className={`w-3.5 h-3.5 ${favChannelSet.has(inspectChannel.id) ? 'fill-current' : ''}`} />
                      <span>{favChannelSet.has(inspectChannel.id) ? 'Favorito' : 'Añadir a favoritos'}</span>
                    </button>
                    {activeProgram && activeProgram.startTime > nowMs && (
                      <button
                        type="button"
                        onClick={() => toggleProgramReminder(inspectChannel, activeProgram)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#242424] hover:bg-[#303030] border border-white/[0.08] text-xs font-semibold text-white transition-colors cursor-pointer"
                      >
                        {hasReminderForProgram(activeProgram.id) ? (
                          <BellOff className="w-3.5 h-3.5 text-amber-400" />
                        ) : (
                          <Bell className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {hasReminderForProgram(activeProgram.id) ? 'Quitar aviso' : 'Recordar'}
                        </span>
                      </button>
                    )}
                    {vodBridgeMatch && onPlayMedia && (
                      <button
                        type="button"
                        onClick={() => onPlayMedia(vodBridgeMatch.mediaItem)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white text-[#0D0D0D] hover:bg-neutral-200 text-xs font-bold transition-colors cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Ver desde el principio</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Right: Optional Inline Live Video Preview ONLY after explicit Play */}
                {playingChannel ? (
                  <div className="w-full">
                    <InlineLiveVideoPlayer
                      channel={playingChannel}
                      effectiveName={playingChannel.effectiveName}
                      effectiveNumber={playingChannel.effectiveNumber}
                      effectiveGroup={playingChannel.effectiveGroup}
                      programTitle={playingEpg.current?.title}
                      isFavorite={favChannelSet.has(playingChannel.id)}
                      bufferProfile={state.settings.bufferProfile}
                      selectedVersionId={
                        selectedVersionByChannel[playingChannel.id] ||
                        state.preferredChannelVersion?.[playingChannel.id]
                      }
                      onSelectVersion={(verId) => {
                        setSelectedVersionByChannel((prev) => ({ ...prev, [playingChannel.id]: verId }));
                        setPreferredChannelVersion(playingChannel.id, verId);
                      }}
                      onToggleFavorite={() => toggleFavoriteChannel(playingChannel.id, activeFavList?.id)}
                      onExpandFullscreen={(ch) => onOpenFullscreen(ch)}
                      onStop={() => setPlayingChannelId(null)}
                    />
                  </div>
                ) : (
                  <div className="hidden lg:flex flex-col justify-between p-4 rounded-xl bg-[#1E1E1E] border border-white/[0.06] h-full min-h-[140px]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#808080]">
                      A continuación en {inspectChannel.effectiveName}
                    </div>
                    {upcomingForInspect.length === 0 ? (
                      <p className="text-xs text-[#808080] my-2">
                        Sin programación futura cargada para este canal.
                      </p>
                    ) : (
                      <div className="space-y-1.5 my-2">
                        {upcomingForInspect.slice(0, 2).map((prog) => (
                          <div key={prog.id} className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-white truncate">{prog.title}</span>
                            <span className="font-mono text-[11px] text-[#B3B3B3] shrink-0 tabular-nums">
                              {formatTimeMadrid(prog.startTime)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="text-[11px] text-[#808080]">
                      Pulsa en cualquier programa de la parrilla para sintonizar.
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Plex Live TV Guide Toolbar (Days, Categories, Timeline Jump) */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 p-3 rounded-xl bg-[#161616] border border-white/[0.08]">
            <div className="flex items-center gap-1.5 flex-wrap">
              {dayOptions.map((d) => (
                <button
                  key={d.offset}
                  type="button"
                  onClick={() => {
                    setSelectedDayOffset(d.offset);
                    setGuideOffsetMinutes(0);
                  }}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                    selectedDayOffset === d.offset
                      ? 'bg-amber-400 text-[#0D0D0D]'
                      : 'bg-[#242424] text-[#B3B3B3] hover:text-white'
                  }`}
                >
                  {d.label}
                </button>
              ))}
              <select
                aria-label="Filtrar grupo en Guía TV"
                value={selectedGroup}
                onChange={(e) => setSelectedGroup(e.target.value)}
                className="px-3 py-1.5 rounded-full bg-[#242424] border border-white/[0.08] text-xs text-white focus:outline-none focus:border-amber-400"
              >
                {allGroupRows.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label} ({g.count})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setGuideOffsetMinutes((m) => m - 120)}
                aria-label="Retroceder 2 horas"
                className="p-2 rounded-full bg-[#242424] hover:bg-[#303030] text-white cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedDayOffset(0);
                  setGuideOffsetMinutes(0);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#202632] md:bg-[#242424] hover:bg-[#303030] border border-[#303846] md:border-transparent text-xs font-semibold text-[#F7F9FC] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#FFBE45]" />
                <span>Ir a ahora</span>
              </button>
              <button
                type="button"
                onClick={() => setGuideOffsetMinutes((m) => m + 120)}
                aria-label="Avanzar 2 horas"
                className="p-2 rounded-full bg-[#242424] hover:bg-[#303030] text-white cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Plex Live TV Horizontal EPG Grid */}
          <div className="rounded-2xl bg-[#141414] border border-white/[0.08] overflow-hidden">
            <div className="overflow-x-auto">
              <div style={{ minWidth: `${250 + totalTimelineWidthPx}px` }}>
                {/* Timeline Header */}
                <div className="flex border-b border-white/[0.08] bg-[#1A1A1A]">
                  <div className="w-[250px] shrink-0 px-3.5 py-3 text-xs font-semibold text-[#B3B3B3] border-r border-white/[0.08]">
                    Canales ({filteredChannels.length})
                  </div>
                  <div className="flex relative" style={{ width: `${totalTimelineWidthPx}px` }}>
                    {timeSlots.map((slotMs) => (
                      <div
                        key={slotMs}
                        style={{ width: `${SLOT_WIDTH_PX}px` }}
                        className="shrink-0 px-3 py-3 text-xs font-mono text-[#B3B3B3] border-r border-white/[0.05] tabular-nums"
                      >
                        {formatTimeMadrid(slotMs)}
                      </div>
                    ))}
                    {nowIndicatorLeftPx !== null && (
                      <div
                        aria-hidden="true"
                        style={{ left: `${nowIndicatorLeftPx}px` }}
                        className="pointer-events-none absolute top-1.5 -translate-x-1/2 px-1.5 py-0.5 rounded bg-[#FFBE45] text-[#090B10] font-mono text-[10px] font-bold tabular-nums z-30"
                      >
                        {formatTimeMadrid(nowMs)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Channel Rows */}
                <div className="divide-y divide-white/[0.05] relative">
                  {nowIndicatorLeftPx !== null && (
                    <div
                      aria-hidden="true"
                      style={{ left: `${250 + nowIndicatorLeftPx}px` }}
                      className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[#FFBE45] z-20"
                    />
                  )}

                  {guideChannels.map((ch) => {
                    const isFocusedCh = focusedChannel?.id === ch.id;
                    const chEpg = getEpgListForChannel(ch);
                    const visibleBlocks = chEpg.filter(
                      (p) => p.endTime > guideStartMs && p.startTime < guideEndMs
                    );

                    return (
                      <div key={ch.id} className="flex items-stretch hover:bg-white/[0.02]">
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
                          onClick={() => onOpenFullscreen(resolveChannelVersion(ch))}
                          className={`w-[250px] shrink-0 px-3.5 py-2.5 flex items-center gap-3 border-r border-white/[0.08] text-left cursor-pointer transition-colors ${
                            isFocusedCh ? 'bg-amber-400/12' : 'bg-[#141414]'
                          }`}
                        >
                          <ChannelLogo name={ch.effectiveName} logo={ch.logo} color={ch.logoColor} size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-white truncate">
                              <span className="font-mono text-[#808080] mr-1.5 tabular-nums">
                                {ch.effectiveNumber}
                              </span>
                              {ch.effectiveName}
                            </div>
                            <div className="text-[10px] text-[#808080] truncate">
                              {ch.quality} · {ch.effectiveGroup}
                            </div>
                          </div>
                          {favChannelSet.has(ch.id) && (
                            <Star className="w-3.5 h-3.5 text-amber-400 fill-current shrink-0" />
                          )}
                        </button>

                        <div className="relative h-[60px] shrink-0" style={{ width: `${totalTimelineWidthPx}px` }}>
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
                              onClick={() => onOpenFullscreen(resolveChannelVersion(ch))}
                              className="absolute inset-y-1 inset-x-1 rounded-lg px-3 flex items-center justify-between text-left border bg-[#1C1C1C] border-white/[0.06] text-[#B3B3B3] hover:border-amber-400/70 hover:text-white cursor-pointer"
                            >
                              <span className="text-xs truncate">{ch.effectiveName} · Emisión en directo</span>
                              <span className="text-[10px] font-mono text-[#808080]">Sin EPG</span>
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
                                  onClick={() => onOpenFullscreen(resolveChannelVersion(ch))}
                                  style={{ left: `${leftPx + 2}px`, width: `${widthPx}px` }}
                                  className={`absolute top-1 bottom-1 rounded-lg px-3 text-left border overflow-hidden transition-colors cursor-pointer flex flex-col justify-center ${
                                    isProgFocused
                                      ? 'bg-[#FFBE45] text-[#090B10] border-[#FFBE45] z-10'
                                      : isLiveNow
                                        ? 'bg-[#202632] md:bg-[#242424] border-[#FFBE45]/45 text-white hover:border-[#FFBE45]'
                                        : 'bg-[#141821] md:bg-[#1A1A1A] border-white/[0.06] text-[#BCC5D2] hover:border-[#FFBE45]/70 hover:text-white'
                                  }`}
                                >
                                  <div className="text-xs font-semibold truncate">{prog.title}</div>
                                  <div
                                    className={`text-[10px] font-mono tabular-nums truncate ${
                                      isProgFocused ? 'text-[#0D0D0D]/80' : 'text-[#808080]'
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

            {filteredChannels.length > guideVisibleCount && (
              <div className="p-3 border-t border-white/[0.07] text-center bg-[#141414]">
                <button
                  type="button"
                  onClick={() => setGuideVisibleCount((n) => n + GUIDE_CHANNELS_PAGE)}
                  className="px-4 py-2 rounded-full bg-[#242424] hover:bg-[#303030] text-xs font-semibold text-white cursor-pointer"
                >
                  Mostrar más canales ({filteredChannels.length - guideVisibleCount} restantes)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =====================================================================
          VIEW 3: AHORA (CARRUSELES POR TEMÁTICA EN DIRECTO)
         ===================================================================== */}
      {activeView === 'now' && (
        <div className="max-w-[1600px] mx-auto px-3 sm:px-5 pt-5 space-y-6">
          {nowSections.map((section) => (
            <section key={section.id}>
              <div className="flex items-baseline justify-between mb-3">
                <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight">
                  {section.title}
                </h2>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  {section.channels.length} canales
                </span>
              </div>

              <div className="flex gap-3 overflow-x-auto no-scrollbar pb-2">
                {section.channels.map((ch) => {
                  const { current, next } = getCurrentAndNext(getEpgListForChannel(ch), nowMs);
                  const pct = current
                    ? Math.min(
                        100,
                        Math.max(
                          2,
                          Math.round(
                            ((nowMs - current.startTime) /
                              Math.max(1, current.endTime - current.startTime)) *
                              100
                          )
                        )
                      )
                    : 0;
                  const remMin = current ? Math.max(0, Math.ceil((current.endTime - nowMs) / 60_000)) : 0;

                  return (
                    <button
                      key={`${section.id}-${ch.id}`}
                      type="button"
                      data-focusable="true"
                      onClick={() => onOpenFullscreen(resolveChannelVersion(ch))}
                      className={`group shrink-0 text-left rounded-xl bg-[#0F131D] border border-white/[0.08] hover:border-amber-400 focus-visible:border-amber-400 p-3.5 transition-all cursor-pointer ${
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

                      <div className="mt-2.5 h-[2px] rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-amber-400"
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

      {/* TV Reminders Modal */}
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
                <Bell className="w-4 h-4 text-amber-400" />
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
                  Pulsa el icono de campana en la programación futura de un canal para crear un recordatorio.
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
