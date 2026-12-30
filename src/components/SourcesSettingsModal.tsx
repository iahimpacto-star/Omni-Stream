import React, { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  Database,
  Download,
  Filter,
  FolderOpen,
  Globe,
  HardDrive,
  Plus,
  Radio,
  RefreshCw,
  Server,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  Tv,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import {
  clearDiscoverCache,
  clearTmdbCache,
  getTmdbCacheCount,
} from '../services/catalogDb';
import {
  lookupTmdbMetadata,
  syncIptvSource,
  syncPlexSource,
  syncStremioSource,
} from '../services/sourceConnectors';
import {
  cleanTmdbKey,
  detectTmdbKeyType,
  testTmdbApiKey,
  type TmdbKeyTestResult,
} from '../services/tmdbService';
import type {
  MediaItem,
  PreferredStreamFormat,
  SourceConfig,
  VideoQuality,
} from '../types/media';
import {
  detectStreamFormat,
  parseCatalogImport,
  pickPaletteForTitle,
  reorderList,
} from '../utils/mediaParsers';
import { DEFAULT_SOURCE_PRIORITY } from '../utils/qualityRanker';
import {
  getSourceUnencryptedHttpWarning,
  validateCorsProxyUrl,
} from '../utils/urlPolicy';
import { AddIptvModal } from './AddIptvModal';
import { AndroidApkModal } from './AndroidApkModal';
import { ContentGroupFilterPanel, type FilterScope } from './ContentGroupFilterPanel';
import { IptvImportWizard, type PendingIptvImport } from './IptvImportWizard';
import { SOURCE_TYPE_META } from './MediaArtwork';
import { PlexSourcePanel } from './PlexSourcePanel';
import { SecurityDiagnosticsPanel } from './SecurityDiagnosticsPanel';
import { SetupWizardModal } from './SetupWizardModal';
import { StremioSourcePanel } from './StremioSourcePanel';

export type ModalTab = 'plex' | 'stremio' | 'iptv' | 'groups' | 'catalog' | 'settings';

interface SourcesSettingsModalProps {
  onClose: () => void;
  initialTab?: ModalTab;
  initialFilterScope?: FilterScope;
  focusTmdbInput?: boolean;
  onOpenTvLink?: () => void;
  onOpenLivePlaylist?: (sourceId: string, firstChannelId?: string) => void;
}

const REGION_OPTIONS = [
  { code: 'ES', label: 'España (ES)' },
  { code: 'MX', label: 'México (MX)' },
  { code: 'AR', label: 'Argentina (AR)' },
  { code: 'CO', label: 'Colombia (CO)' },
  { code: 'CL', label: 'Chile (CL)' },
  { code: 'PE', label: 'Perú (PE)' },
  { code: 'US', label: 'Estados Unidos (US)' },
  { code: 'GB', label: 'Reino Unido (GB)' },
  { code: 'FR', label: 'Francia (FR)' },
  { code: 'DE', label: 'Alemania (DE)' },
  { code: 'IT', label: 'Italia (IT)' },
  { code: 'PT', label: 'Portugal (PT)' },
];

const LANGUAGE_OPTIONS = [
  { code: 'es-ES', label: 'Español (España)' },
  { code: 'es-MX', label: 'Español (Latinoamérica)' },
  { code: 'en-US', label: 'English (US)' },
  { code: 'fr-FR', label: 'Français' },
  { code: 'pt-PT', label: 'Português' },
];

export const SourcesSettingsModal: React.FC<SourcesSettingsModalProps> = ({
  onClose,
  initialTab = 'plex',
  initialFilterScope = 'tv',
  focusTmdbInput = false,
  onOpenTvLink,
  onOpenLivePlaylist,
}) => {
  const {
    state,
    activeProfile,
    hasTmdbKey,
    discoverEngine,
    discoverLoading,
    refreshDiscoverCatalog,
    updateSettings,
    switchProfile,
    addProfile,
    upsertSource,
    deleteSource,
    toggleSourceEnabled,
    importSourceData,
    addCustomMediaItems,
  } = useMediaStore();

  const [tab, setTab] = useState<ModalTab>(initialTab);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [pendingIptv, setPendingIptv] = useState<PendingIptvImport | null>(null);
  const [setupWizardOpen, setSetupWizardOpen] = useState(false);
  const [androidApkOpen, setAndroidApkOpen] = useState(false);
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);
  const [tmdbCacheCount, setTmdbCacheCount] = useState<number>(0);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [tmdbTesting, setTmdbTesting] = useState(false);
  const [tmdbTestResult, setTmdbTestResult] = useState<TmdbKeyTestResult | null>(null);

  // Own Catalog form
  const [catTitle, setCatTitle] = useState('');
  const [catKind, setCatKind] = useState<'movie' | 'series'>('movie');
  const [catYear, setCatYear] = useState(String(new Date().getFullYear()));
  const [catGenre, setCatGenre] = useState('Drama');
  const [catQuality, setCatQuality] = useState<VideoQuality>('4K');
  const [catUrl, setCatUrl] = useState('');
  const [catPoster, setCatPoster] = useState('');
  const [catSynopsis, setCatSynopsis] = useState('');
  const [catBulkText, setCatBulkText] = useState('');
  const [tmdbLoading, setTmdbLoading] = useState(false);

  // Profile form
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileKids, setNewProfileKids] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingIptv) {
          setPendingIptv(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, pendingIptv]);

  useEffect(() => {
    if (tab === 'settings' && showAdvancedSettings) {
      getTmdbCacheCount().then(setTmdbCacheCount).catch(() => {});
    }
  }, [tab, showAdvancedSettings]);

  useEffect(() => {
    if (tab === 'settings' && focusTmdbInput) {
      const timer = window.setTimeout(() => {
        const input = document.getElementById('tmdb-main-key-input');
        if (input) {
          input.scrollIntoView({ behavior: 'smooth', block: 'center' });
          input.focus();
        }
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [tab, focusTmdbInput]);

  const handleTestTmdbKey = async () => {
    const cleaned = cleanTmdbKey(state.settings.tmdbApiKey);
    if (cleaned !== state.settings.tmdbApiKey) {
      updateSettings({ tmdbApiKey: cleaned });
    }
    setTmdbTesting(true);
    setTmdbTestResult(null);
    const res = await testTmdbApiKey(cleaned);
    setTmdbTestResult(res);
    setTmdbTesting(false);
    if (res.ok) {
      await refreshDiscoverCatalog(true);
    }
  };

  const showMsg = (type: 'ok' | 'error', text: string) => {
    setFeedback({ type, text });
  };

  const handleSyncSource = async (source: SourceConfig, openWizardIfChannels = false) => {
    setSyncingId(source.id);
    setFeedback(null);
    let res;
    if (source.type === 'plex') {
      res = await syncPlexSource(source, state.settings.corsProxyUrl);
    } else if (source.type === 'stremio') {
      res = await syncStremioSource(source, state.settings.corsProxyUrl);
    } else if (source.type === 'iptv') {
      res = await syncIptvSource(source, state.settings.corsProxyUrl);
    } else {
      setSyncingId(null);
      showMsg('ok', 'Fuente local actualizada.');
      return;
    }

    if (source.type === 'iptv' && openWizardIfChannels && res.channels.length > 0) {
      setSyncingId(null);
      setPendingIptv({
        source: {
          ...source,
          itemCount: res.channels.length + res.media.length,
          hasHttpStreams: Boolean(res.httpStreamWarning && res.httpStreamWarning.totalHttpCount > 0),
          status: res.ok ? 'ok' : 'warning',
          statusMessage: res.message,
        },
        channels: res.channels,
        media: res.media,
        epg: res.epg,
        statusMessage: res.message,
      });
      return;
    }

    importSourceData(source.id, {
      media: res.media.length ? res.media : undefined,
      channels: res.channels.length ? res.channels : undefined,
      epg: res.epg.length ? res.epg : undefined,
      supportsStream: res.supportsStream,
      hasHttpStreams: res.httpStreamWarning ? res.httpStreamWarning.totalHttpCount > 0 : undefined,
      status: res.ok ? 'ok' : 'warning',
      statusMessage: res.message,
    });
    showMsg(res.ok ? 'ok' : 'error', res.message);
    setSyncingId(null);
  };

  const handleConfirmIptvWizard = (visibleGroups: string[], hiddenGroups: string[]) => {
    if (!pendingIptv) return;
    const { source, channels, media, epg, statusMessage } = pendingIptv;
    upsertSource(source);
    importSourceData(source.id, {
      channels,
      media,
      epg: epg.length ? epg : undefined,
      visibleGroups,
      hiddenGroups,
      status: 'ok',
      statusMessage,
    });
    const visibleChannelCount = channels.filter((c) => visibleGroups.includes(c.group)).length;
    setPendingIptv(null);
    if (visibleChannelCount > 0 && onOpenLivePlaylist) {
      const firstVisible = channels.find((c) => visibleGroups.includes(c.group)) || channels[0];
      onOpenLivePlaylist(source.id, firstVisible?.id);
      return;
    }
    showMsg(
      'ok',
      `Lista "${source.name}" cargada en IndexedDB: ${visibleChannelCount} canales visibles (${visibleGroups.length} grupos activos, ${hiddenGroups.length} ocultos) y ${media.length} títulos VOD.`
    );
  };

  const moveSourcePriority = (index: number, delta: -1 | 1) => {
    const current = state.settings.sourcePriority || DEFAULT_SOURCE_PRIORITY;
    const target = index + delta;
    if (target < 0 || target >= current.length) return;
    const next = reorderList(current, index, target);
    updateSettings({ sourcePriority: next });
  };

  const handleTmdbLookup = async () => {
    if (!state.settings.tmdbApiKey.trim()) {
      showMsg('error', 'Introduce primero tu API Key de TMDB en la pestaña Ajustes o abajo.');
      return;
    }
    if (!catTitle.trim()) {
      showMsg('error', 'Escribe primero un título para buscar en TMDB.');
      return;
    }
    setTmdbLoading(true);
    const meta = await lookupTmdbMetadata(
      catTitle,
      catKind,
      state.settings.tmdbApiKey,
      state.settings.language || 'es-ES',
      state.settings.region || 'ES'
    );
    setTmdbLoading(false);
    if (!meta) {
      showMsg('error', 'No se encontraron coincidencias en TMDB o la API Key no es válida.');
      return;
    }
    if (meta.title) setCatTitle(meta.title);
    if (meta.year) setCatYear(String(meta.year));
    if (meta.synopsis) setCatSynopsis(meta.synopsis);
    if (meta.poster) setCatPoster(meta.poster);
    showMsg('ok', `Metadatos completados desde TMDB para "${meta.title}".`);
  };

  const handleAddDirectCatalogItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!catTitle.trim() || !catUrl.trim()) {
      showMsg('error', 'Introduce al menos el título y el enlace directo (MP4/MKV/M3U8/WebDAV).');
      return;
    }
    const palette = pickPaletteForTitle(catTitle);
    const item: MediaItem = {
      id: `custom-${Date.now()}`,
      kind: catKind,
      title: catTitle.trim(),
      year: parseInt(catYear, 10) || new Date().getFullYear(),
      durationMinutes: catKind === 'series' ? 48 : 115,
      rating: 8.2,
      popularity: 85,
      genres: catGenre
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean),
      synopsis: catSynopsis.trim() || 'Título añadido manualmente en Mi Catálogo.',
      cast: [],
      ageRating: '+12',
      isKidsFriendly: /infantil|familia|animaci/i.test(catGenre),
      poster: catPoster.trim() || undefined,
      backdrop: catPoster.trim() || undefined,
      ambientColor: palette.accent,
      artworkPalette: palette,
      addedAt: Date.now(),
      sources: [
        {
          id: `direct-src-${Date.now()}`,
          sourceId: 'direct-manual',
          sourceType: 'catalog',
          serverName: 'Mi Catálogo Directo',
          url: catUrl.trim(),
          format: detectStreamFormat(catUrl.trim()),
          quality: catQuality,
          language: 'ES',
        },
      ],
    };
    addCustomMediaItems([item]);
    setCatTitle('');
    setCatUrl('');
    setCatPoster('');
    setCatSynopsis('');
    showMsg('ok', `"${item.title}" añadido y fusionado en ${item.kind === 'movie' ? 'Películas' : 'Series'}.`);
  };

  const handleLocalFilesSelected = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const videoFiles = Array.from(files).filter((f) => /\.(mp4|webm|mkv|m3u8|mov)$/i.test(f.name) || f.type.startsWith('video/'));
    if (videoFiles.length === 0) {
      showMsg('error', 'No se detectaron archivos de vídeo compatibles (.mp4, .webm, .mkv, .m3u8).');
      return;
    }
    const items: MediaItem[] = videoFiles.map((file, idx) => {
      const cleanName = file.name.replace(/\.[^.]+$/, '').replace(/[._-]+/g, ' ').trim();
      const palette = pickPaletteForTitle(cleanName);
      const blobUrl = URL.createObjectURL(file);
      return {
        id: `local-${Date.now()}-${idx}`,
        kind: 'movie',
        title: cleanName,
        year: new Date().getFullYear(),
        durationMinutes: 100,
        rating: 8.0,
        popularity: 75,
        genres: ['Archivo Local'],
        synopsis: `Archivo reproducido localmente desde tu equipo (${(file.size / (1024 * 1024)).toFixed(1)} MB).`,
        cast: [],
        ageRating: 'TP',
        isKidsFriendly: true,
        ambientColor: palette.accent,
        artworkPalette: palette,
        addedAt: Date.now() - idx * 500,
        sources: [
          {
            id: `local-src-${Date.now()}-${idx}`,
            sourceId: 'direct-manual',
            sourceType: 'catalog',
            serverName: 'Archivo Local',
            url: blobUrl,
            format: file.name.toLowerCase().endsWith('.m3u8') ? 'hls' : 'mp4',
            quality: '1080p',
          },
        ],
      };
    });
    addCustomMediaItems(items);
    showMsg('ok', `${items.length} archivo(s) locales añadidos a tu biblioteca.`);
  };

  const handleBulkCatalogImport = (raw: string) => {
    try {
      const parsed = parseCatalogImport(raw, 'direct-manual', 'Importación Masiva');
      if (parsed.length === 0) {
        showMsg('error', 'No se encontraron filas válidas (se requiere título y URL).');
        return;
      }
      addCustomMediaItems(parsed);
      setCatBulkText('');
      showMsg('ok', `${parsed.length} título(s) importados correctamente en tu catálogo.`);
    } catch {
      showMsg('error', 'Formato JSON/CSV no válido.');
    }
  };

  const renderSourcesList = (type: SourceConfig['type']) => {
    const list = state.sources.filter((s) => s.type === type);
    if (list.length === 0) {
      return (
        <div className="p-4 rounded-xl bg-[#090B10]/50 border border-white/[0.06] text-xs text-slate-400">
          Aún no has añadido ninguna fuente de este tipo.
        </div>
      );
    }

    return (
      <div className="space-y-2.5">
        {list.map((src) => {
          const isHttp = getSourceUnencryptedHttpWarning(src);
          return (
          <div
            key={src.id}
            className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 p-3.5 rounded-xl bg-[#121620] border border-white/[0.08]"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display text-sm font-semibold text-white truncate">{src.name}</span>
                <span className={`text-[11px] font-medium ${src.enabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                  {src.enabled ? 'Activa' : 'Desactivada'}
                </span>
                {isHttp && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/30 text-[10px] font-semibold text-amber-200">
                    <AlertTriangle className="w-3 h-3" />
                    <span>HTTP sin cifrar</span>
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-400 truncate mt-0.5">
                {src.statusMessage || src.serverUrl || src.manifestUrl || src.m3uUrl || src.xtreamServer}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {type === 'iptv' && src.enabled && onOpenLivePlaylist && (
                <button
                  type="button"
                  onClick={() => onOpenLivePlaylist(src.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/30 text-xs font-semibold text-sky-200 cursor-pointer"
                >
                  <Tv className="w-3.5 h-3.5" />
                  <span>Ver canales</span>
                </button>
              )}
              {type !== 'catalog' && !src.id.startsWith('demo-') && (
                <button
                  type="button"
                  onClick={() => handleSyncSource(src)}
                  disabled={syncingId === src.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-xs text-slate-200 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingId === src.id ? 'animate-spin' : ''}`} />
                  <span>Sincronizar</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => toggleSourceEnabled(src.id)}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-xs text-slate-200 cursor-pointer"
              >
                {src.enabled ? 'Desactivar' : 'Activar'}
              </button>
              <button
                type="button"
                onClick={() => deleteSource(src.id)}
                aria-label={`Eliminar fuente ${src.name}`}
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
          );
        })}
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Gestor de Fuentes y Ajustes"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl bg-[#0E121B] border border-white/15 rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold text-white">Gestor de Fuentes y Ajustes</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Conecta servidores Plex, addons Stremio, listas IPTV/Xtream, tu catálogo propio y copias de seguridad
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar gestor de fuentes y ajustes"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 py-3 border-b border-white/[0.08] bg-[#121620]/60 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {[
            { id: 'plex', label: 'Plex', icon: Server },
            { id: 'stremio', label: 'Stremio', icon: Tv },
            { id: 'iptv', label: 'IPTV y EPG', icon: Radio },
            { id: 'groups', label: 'Países y Grupos', icon: Filter },
            { id: 'catalog', label: 'Catálogo Propio', icon: HardDrive },
            { id: 'settings', label: 'Ajustes y Perfiles', icon: Settings },
          ].map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setTab(t.id as ModalTab);
                  setFeedback(null);
                }}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'bg-white text-[#090B10]' : 'text-slate-300 hover:text-white hover:bg-white/[0.06]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            className={`mx-6 mt-4 px-4 py-2.5 rounded-xl text-xs flex items-center justify-between gap-2 border ${
              feedback.type === 'ok'
                ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200'
                : 'bg-amber-500/15 border-amber-400/30 text-amber-200'
            }`}
          >
            <span className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{feedback.text}</span>
            </span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-current opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* ===================== PLEX ===================== */}
          {tab === 'plex' && (
            <PlexSourcePanel
              onFeedback={showMsg}
              onSyncManualSource={(src) => handleSyncSource(src)}
              syncingManualId={syncingId}
            />
          )}

          {/* ===================== STREMIO ===================== */}
          {tab === 'stremio' && (
            <StremioSourcePanel
              onFeedback={showMsg}
              onSyncManualSource={(src) => handleSyncSource(src)}
              syncingManualId={syncingId}
            />
          )}

          {/* ===================== PAÍSES Y GRUPOS (TV / PELÍCULAS / SERIES) ===================== */}
          {tab === 'groups' && (
            <ContentGroupFilterPanel
              initialScope={initialFilterScope}
              onFeedback={showMsg}
            />
          )}

          {/* ===================== IPTV & EPG ===================== */}
          {tab === 'iptv' && (
            <div className="space-y-6">
              <AddIptvModal
                onFeedback={showMsg}
                onOpenWizard={(pending) => setPendingIptv(pending)}
                onImportComplete={(res) => {
                  if (res.channelsCount > 0 && onOpenLivePlaylist) {
                    onOpenLivePlaylist(res.sourceId, res.firstChannelId);
                  } else {
                    showMsg(
                      'ok',
                      `Lista "${res.sourceName}" importada: ${res.channelsCount} canales y ${res.vodCount} títulos VOD.`
                    );
                  }
                }}
              />

              <div>
                <h4 className="text-xs font-semibold text-slate-400 mb-2.5">Listas IPTV conectadas</h4>
                {renderSourcesList('iptv')}
              </div>
            </div>
          )}

          {/* ===================== CATÁLOGO PROPIO ===================== */}
          {tab === 'catalog' && (
            <div className="space-y-6">
              {/* Direct Link / WebDAV + TMDB Auto-Fill */}
              <form onSubmit={handleAddDirectCatalogItem} className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-display text-sm font-bold text-white">
                    Añadir enlace directo (MP4 / MKV / M3U8 / WebDAV)
                  </h3>
                  <button
                    type="button"
                    onClick={handleTmdbLookup}
                    disabled={tmdbLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-sky-200 text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>{tmdbLoading ? 'Buscando en TMDB...' : 'Autocompletar con TMDB'}</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <input
                    type="text"
                    value={catTitle}
                    onChange={(e) => setCatTitle(e.target.value)}
                    placeholder="Título de la película o serie"
                    aria-label="Título para Mi Catálogo"
                    className="sm:col-span-2 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />
                  <select
                    value={catKind}
                    onChange={(e) => setCatKind(e.target.value as 'movie' | 'series')}
                    aria-label="Tipo de contenido"
                    className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="movie">Película</option>
                    <option value="series">Serie</option>
                  </select>
                  <select
                    value={catQuality}
                    onChange={(e) => setCatQuality(e.target.value as VideoQuality)}
                    aria-label="Calidad del vídeo"
                    className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="4K HDR">4K HDR</option>
                    <option value="4K">4K</option>
                    <option value="1080p">1080p</option>
                    <option value="720p">720p</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="url"
                    value={catUrl}
                    onChange={(e) => setCatUrl(e.target.value)}
                    placeholder="URL vídeo (https://.../video.mp4 o .m3u8 o WebDAV)"
                    aria-label="URL del vídeo o WebDAV"
                    className="sm:col-span-2 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />
                  <input
                    type="text"
                    value={catYear}
                    onChange={(e) => setCatYear(e.target.value)}
                    placeholder="Año"
                    aria-label="Año de estreno"
                    className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={catGenre}
                    onChange={(e) => setCatGenre(e.target.value)}
                    placeholder="Géneros separados por coma (ej. Ciencia Ficción, Drama)"
                    aria-label="Géneros"
                    className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />
                  <input
                    type="url"
                    value={catPoster}
                    onChange={(e) => setCatPoster(e.target.value)}
                    placeholder="URL carátula/póster (opcional)"
                    aria-label="URL de carátula"
                    className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />
                </div>

                <textarea
                  rows={2}
                  value={catSynopsis}
                  onChange={(e) => setCatSynopsis(e.target.value)}
                  placeholder="Sinopsis breve (opcional)..."
                  className="w-full bg-[#090B10] border border-white/10 rounded-lg p-2.5 text-xs text-white placeholder:text-slate-500"
                />

                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Añadir al catálogo</span>
                  </button>
                </div>
              </form>

              {/* Local Files + Bulk JSON/CSV Import */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
                  <h4 className="font-display text-sm font-bold text-white flex items-center gap-2">
                    <FolderOpen className="w-4 h-4 text-sky-400" />
                    <span>Archivos y carpetas locales</span>
                  </h4>
                  <p className="text-xs text-slate-400">
                    Selecciona vídeos MP4/WebM/MKV directamente desde tu dispositivo para reproducirlos al instante sin subirlos a internet.
                  </p>
                  <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-xs font-semibold text-white cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Seleccionar archivos de vídeo</span>
                    <input
                      type="file"
                      multiple
                      accept="video/*,.mkv,.m3u8"
                      className="hidden"
                      onChange={(e) => handleLocalFilesSelected(e.target.files)}
                    />
                  </label>
                </div>

                <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
                  <h4 className="font-display text-sm font-bold text-white">Importación masiva JSON / CSV</h4>
                  <textarea
                    rows={3}
                    value={catBulkText}
                    onChange={(e) => setCatBulkText(e.target.value)}
                    placeholder={`CSV: title,kind,year,genre,quality,url\nO pega un array JSON [{"title":"...","url":"..."}]`}
                    className="w-full bg-[#090B10] border border-white/10 rounded-lg p-2.5 text-xs font-mono text-slate-200 placeholder:text-slate-500"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs text-sky-300 hover:text-white cursor-pointer">
                      Subir archivo .json/.csv
                      <input
                        type="file"
                        accept=".json,.csv,text/csv,application/json"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          const reader = new FileReader();
                          reader.onload = () => handleBulkCatalogImport(String(reader.result || ''));
                          reader.readAsText(f);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => handleBulkCatalogImport(catBulkText)}
                      className="px-3.5 py-1.5 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 cursor-pointer"
                    >
                      Importar texto
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ===================== AJUSTES Y PERFILES (DOS NIVELES) ===================== */}
          {tab === 'settings' && (
            <div className="space-y-6">
              {/* Tier 1: Daily Essential Settings */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <h3 className="font-display text-sm font-bold text-white">Configuración general</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="app-name-input" className="block text-xs text-slate-400 mb-1.5">
                      Nombre de la plataforma
                    </label>
                    <input
                      id="app-name-input"
                      type="text"
                      value={state.settings.appName}
                      onChange={(e) => updateSettings({ appName: e.target.value })}
                      className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                    />
                  </div>
                  <div className="flex items-end">
                    <label className="w-full flex items-center justify-between gap-3 p-2.5 rounded-lg bg-[#090B10] border border-white/10 cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-white">Canales demo de TV en Directo</div>
                        <div className="text-[11px] text-slate-400">
                          Desactívalo cuando solo quieras ver tus listas IPTV propias
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={state.settings.showDemoCatalog}
                        onChange={(e) => updateSettings({ showDemoCatalog: e.target.checked })}
                        className="w-4 h-4 accent-sky-400"
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* Direct Shortcut to Countries & Groups Filter (TV, Movies & Series) */}
              <div className="p-5 rounded-xl bg-[#0099FF]/[0.08] border border-[#0099FF]/30 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="w-10 h-10 rounded-xl bg-[#0099FF]/20 border border-[#0099FF]/40 flex items-center justify-center text-[#38BDF8] shrink-0">
                    <Filter className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-display text-sm font-bold text-white">
                      Filtrar países y grupos (TV, Películas y Series)
                    </h3>
                    <p className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                      Marca o desmarca todos los países y categorías de golpe para decidir exactamente qué contenido aparece en TV en Directo, Películas y Series.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('groups')}
                  className="min-h-[42px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0099FF] hover:bg-[#38BDF8] text-[#060910] text-xs font-bold transition-colors cursor-pointer shrink-0"
                >
                  <Filter className="w-4 h-4" />
                  <span>Abrir filtros de países y grupos</span>
                </button>
              </div>

              {/* Native Android / Google TV APK Installer Card (shown on Web/PWA) */}
              {!Capacitor.isNativePlatform() && (
                <div className="p-5 rounded-xl bg-emerald-500/[0.08] border border-emerald-400/25 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center text-emerald-300 shrink-0">
                      <Smartphone className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-display text-sm font-bold text-white">
                        App nativa Android y Google TV (.apk)
                      </h3>
                      <p className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                        Instala el APK nativo para pegar URLs IPTV <code className="text-emerald-200">http://</code> directamente igual que TiviMate, usando la IP de tu móvil con motor integrado sin bloqueos de nube ni navegador.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="settings-android-apk-btn"
                    onClick={() => setAndroidApkOpen(true)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-200 text-[#090B10] text-xs font-bold transition-colors cursor-pointer shrink-0"
                  >
                    <Download className="w-4 h-4" />
                    <span>Descargar / Configurar APK</span>
                  </button>
                </div>
              )}

              {/* Tier 1: Real Catalog Engine (Cinemeta + Optional TMDB) */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
                      <Globe className="w-4 h-4 text-sky-400" />
                      <span>Catálogo real en castellano y TMDB</span>
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5 max-w-2xl">
                      {discoverEngine === 'tmdb'
                        ? 'Motor principal TMDB activo (es-ES / ES): títulos, sinopsis, temporadas, episodios, carátulas en castellano, próximos estrenos y plataformas oficiales.'
                        : hasTmdbKey
                        ? 'Hay una clave TMDB guardada, pero el catálogo está en modo respaldo. Pulsa «Probar clave TMDB» para verificarla o revisa si es una API Key v3 / Token v4 válida.'
                        : 'Actualmente activo el catálogo de respaldo de Cinemeta (sin clave, solo en inglés). Añade tu API Key v3 o Token de lectura v4 gratuito de TMDB para tener todo 100% en castellano de España.'}
                    </p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-semibold border ${
                      discoverEngine === 'tmdb'
                        ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                        : 'bg-sky-500/15 border-sky-400/30 text-sky-200'
                    }`}
                  >
                    {discoverEngine === 'tmdb' ? 'TMDB activo (es-ES)' : 'Cinemeta (respaldo EN)'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label htmlFor="tmdb-main-key-input" className="block text-xs text-slate-400">
                        TMDB API Key (v3) o Token de lectura (v4)
                      </label>
                      {state.settings.tmdbApiKey && (
                        <span className="font-mono text-[10px] text-sky-300">
                          {detectTmdbKeyType(state.settings.tmdbApiKey) === 'v4_bearer'
                            ? 'Detectado: Token v4 (Bearer)'
                            : detectTmdbKeyType(state.settings.tmdbApiKey) === 'v3_api_key'
                            ? 'Detectado: API Key v3'
                            : 'Formato no reconocido'}
                        </span>
                      )}
                    </div>
                    <input
                      id="tmdb-main-key-input"
                      type="password"
                      value={state.settings.tmdbApiKey}
                      onChange={(e) => {
                        setTmdbTestResult(null);
                        updateSettings({ tmdbApiKey: e.target.value });
                      }}
                      placeholder="Pega tu API Key v3 (32 car.) o Token v4 (eyJ...)..."
                      className="w-full bg-[#090B10] border border-white/10 focus:border-sky-400/60 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                    />
                  </div>

                  <div>
                    <label htmlFor="region-select" className="block text-xs text-slate-400 mb-1.5">
                      País / Región
                    </label>
                    <select
                      id="region-select"
                      value={state.settings.region || 'ES'}
                      onChange={(e) => updateSettings({ region: e.target.value })}
                      className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      {REGION_OPTIONS.map((r) => (
                        <option key={r.code} value={r.code}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="language-select" className="block text-xs text-slate-400 mb-1.5">
                      Idioma de fichas
                    </label>
                    <select
                      id="language-select"
                      value={state.settings.language || 'es-ES'}
                      onChange={(e) => updateSettings({ language: e.target.value })}
                      className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      {LANGUAGE_OPTIONS.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {tmdbTestResult && (
                  <div
                    role="status"
                    data-testid="tmdb-test-result"
                    className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-start gap-2 ${
                      tmdbTestResult.ok
                        ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                        : 'bg-amber-500/15 border-amber-400/35 text-amber-200'
                    }`}
                  >
                    {tmdbTestResult.ok ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-300" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                    )}
                    <span>{tmdbTestResult.message}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-slate-500">
                    Caché versionada en IndexedDB (6h listados · 24h fichas y temporadas · 30m streams Stremio).
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="test-tmdb-key-btn"
                      disabled={tmdbTesting}
                      onClick={() => void handleTestTmdbKey()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/35 text-xs font-semibold text-sky-100 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className={`w-3.5 h-3.5 ${tmdbTesting ? 'animate-pulse' : ''}`} />
                      <span>{tmdbTesting ? 'Probando clave...' : 'Probar clave TMDB'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={discoverLoading}
                      onClick={async () => {
                        await refreshDiscoverCatalog(true);
                        showMsg('ok', 'Catálogo real actualizado en castellano desde el servidor.');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${discoverLoading ? 'animate-spin' : ''}`} />
                      <span>Actualizar catálogo ahora</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Tier 1: Quality-First Recommendation & Tie-Breaker Priority */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-sky-400" />
                      <span>Prioridad de desempate entre fuentes (Smart Play)</span>
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      OmniStream recomienda <strong className="text-slate-200">siempre la mayor calidad disponible</strong>{' '}
                      (4K DV/HDR10+ &gt; 4K &gt; 1080p HDR &gt; 1080p &gt; 720p &gt; SD &gt; CAM/TS). Cuando dos o más fuentes empatan exactamente en calidad, se desempata con este orden:
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1" data-testid="smart-play-priority-list">
                  {(state.settings.sourcePriority || DEFAULT_SOURCE_PRIORITY).map(
                    (srcType, idx, arr) => {
                      const meta = SOURCE_TYPE_META[srcType];
                      return (
                        <div
                          key={srcType}
                          className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[#090B10] border border-white/10"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-5 h-5 rounded-md bg-white/[0.08] font-mono text-[11px] font-bold text-slate-200 flex items-center justify-center shrink-0">
                              {idx + 1}
                            </span>
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: meta.color }}
                            />
                            <span className="text-xs font-semibold text-white truncate">{meta.label}</span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveSourcePriority(idx, -1)}
                              aria-label={`Subir prioridad de ${meta.label}`}
                              className="p-1 rounded-md bg-white/[0.06] hover:bg-white/[0.14] text-slate-300 hover:text-white disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === arr.length - 1}
                              onClick={() => moveSourcePriority(idx, 1)}
                              aria-label={`Bajar prioridad de ${meta.label}`}
                              className="p-1 rounded-md bg-white/[0.06] hover:bg-white/[0.14] text-slate-300 hover:text-white disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    }
                  )}
                </div>
              </div>

              {/* Profiles */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <h3 className="font-display text-sm font-bold text-white">Perfiles de usuario</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {state.profiles.map((p) => {
                    const active = p.id === activeProfile.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => switchProfile(p.id)}
                        className={`flex items-center gap-3 p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                          active
                            ? 'bg-sky-500/15 border-sky-400/40 text-white'
                            : 'bg-[#090B10] border-white/10 text-slate-300 hover:border-white/25'
                        }`}
                      >
                        <span
                          className="w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm text-[#090B10] shrink-0"
                          style={{ backgroundColor: p.avatarColor }}
                        >
                          {p.name[0]?.toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">{p.name}</div>
                          <div className="text-[11px] text-slate-400">
                            {p.isKids ? 'Filtro Infantil (TP / +7)' : 'Acceso completo'}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newProfileName.trim()) return;
                    addProfile(newProfileName, newProfileKids);
                    setNewProfileName('');
                    setNewProfileKids(false);
                    showMsg('ok', 'Nuevo perfil creado y activado.');
                  }}
                  className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-white/[0.06]"
                >
                  <input
                    type="text"
                    value={newProfileName}
                    onChange={(e) => setNewProfileName(e.target.value)}
                    placeholder="Nombre del nuevo perfil..."
                    aria-label="Nombre del nuevo perfil"
                    className="flex-1 min-w-[180px] bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />
                  <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newProfileKids}
                      onChange={(e) => setNewProfileKids(e.target.checked)}
                      className="accent-amber-400"
                    />
                    <span>Perfil Infantil</span>
                  </label>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Crear perfil</span>
                  </button>
                </form>
              </div>

              {/* Netflix / Disney+ Style Playback & Discovery Experience Preferences */}
              <div
                data-testid="playback-experience-settings"
                className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3.5"
              >
                <div>
                  <h3 className="font-display text-sm font-bold text-white">
                    Experiencia de reproducción (Netflix / Disney+)
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Controla la reproducción continua de series, el salto de intros y la visibilidad de títulos ya vistos.
                  </p>
                </div>

                <div className="space-y-2.5">
                  <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer hover:border-white/20 transition-colors">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Reproducir siguiente episodio automáticamente (cuenta atrás de 5 s)
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Al terminar un capítulo, lanza el siguiente a los 5 segundos incluso saltando de temporada.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={state.settings.autoPlayNextEpisode !== false}
                      onChange={(e) => updateSettings({ autoPlayNextEpisode: e.target.checked })}
                      className="mt-0.5 w-4 h-4 accent-sky-400 shrink-0 cursor-pointer"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer hover:border-white/20 transition-colors">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Saltar intros automáticamente
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Cuando el episodio incluya marca de introducción, avanza automáticamente al inicio del capítulo.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(state.settings.autoSkipIntro)}
                      onChange={(e) => updateSettings({ autoSkipIntro: e.target.checked })}
                      className="mt-0.5 w-4 h-4 accent-sky-400 shrink-0 cursor-pointer"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer hover:border-white/20 transition-colors">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Ocultar películas y series ya vistas en Inicio
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Mantiene las filas de descubrimiento frescas con títulos pendientes (se siguen viendo en Películas y Series con su insignia «Visto»).
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(state.settings.hideWatchedInHome)}
                      onChange={(e) => updateSettings({ hideWatchedInHome: e.target.checked })}
                      className="mt-0.5 w-4 h-4 accent-sky-400 shrink-0 cursor-pointer"
                    />
                  </label>
                </div>
              </div>

              {/* Account, E2EE Sync, Platform Mode, PIN Lock, Diagnostics & 2-Mode Secure Backups */}
              <SecurityDiagnosticsPanel
                onShowMessage={showMsg}
                onOpenTvLink={onOpenTvLink}
                onOpenSetupWizard={() => setSetupWizardOpen(true)}
              />

              {/* Tier 2: Advanced Technical Options (Collapsed by Default) */}
              <div className="rounded-xl bg-[#121620] border border-white/[0.08] overflow-hidden">
                <button
                  type="button"
                  aria-expanded={showAdvancedSettings}
                  data-testid="toggle-advanced-settings"
                  onClick={() => setShowAdvancedSettings((v) => !v)}
                  className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <SlidersHorizontal className="w-4 h-4 text-slate-300 shrink-0" />
                    <div>
                      <div className="font-display text-sm font-bold text-white">Opciones avanzadas</div>
                      <div className="text-[11px] text-slate-400">
                        Proxy CORS propio (HTTPS), desfase EPG por defecto, formato de stream preferido y caché TMDB en IndexedDB
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] text-slate-400">
                      {showAdvancedSettings ? 'Ocultar' : 'Mostrar'}
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 transition-transform ${
                        showAdvancedSettings ? 'rotate-180' : ''
                      }`}
                    />
                  </div>
                </button>

                {showAdvancedSettings && (
                  <div
                    data-testid="advanced-settings-panel"
                    className="px-5 pb-5 pt-3 border-t border-white/[0.08] space-y-4 bg-[#0D111A]"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="cors-proxy-input" className="block text-xs text-slate-400 mb-1.5">
                          Proxy CORS propio (solo HTTPS · nunca proxies públicos con credenciales)
                        </label>
                        <input
                          id="cors-proxy-input"
                          type="url"
                          value={state.settings.corsProxyUrl}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateSettings({ corsProxyUrl: val });
                            if (val.trim()) {
                              const check = validateCorsProxyUrl(val.trim(), { hasCredentials: true });
                              if (!check.allowed && check.reason) {
                                showMsg('error', check.reason);
                              }
                            }
                          }}
                          placeholder="https://mi-proxy.ejemplo.com/?url="
                          className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                        />
                      </div>

                      <div>
                        <label htmlFor="stream-format-select" className="block text-xs text-slate-400 mb-1.5">
                          Formato de stream preferido
                        </label>
                        <select
                          id="stream-format-select"
                          value={state.settings.preferredStreamFormat || 'auto'}
                          onChange={(e) =>
                            updateSettings({
                              preferredStreamFormat: e.target.value as PreferredStreamFormat,
                            })
                          }
                          className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                        >
                          <option value="auto">Automático (priorizar calidad y fuente)</option>
                          <option value="hls">HLS (.m3u8 adaptable)</option>
                          <option value="mp4">MP4 directo</option>
                        </select>
                      </div>

                      <div>
                        <label htmlFor="default-epg-offset" className="block text-xs text-slate-400 mb-1.5">
                          Desfase EPG por defecto (horas)
                        </label>
                        <input
                          id="default-epg-offset"
                          type="number"
                          min={-12}
                          max={12}
                          value={state.settings.defaultEpgOffsetHours || 0}
                          onChange={(e) => {
                            const val = Math.max(-12, Math.min(12, Number(e.target.value) || 0));
                            updateSettings({ defaultEpgOffsetHours: val });
                          }}
                          className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                        />
                      </div>

                      <div>
                        <label htmlFor="tmdb-key-input" className="block text-xs text-slate-400 mb-1.5">
                          API Key de TMDB (enriquecimiento bajo demanda)
                        </label>
                        <input
                          id="tmdb-key-input"
                          type="password"
                          value={state.settings.tmdbApiKey}
                          onChange={(e) => updateSettings({ tmdbApiKey: e.target.value })}
                          placeholder="Tu TMDB v3 API Key"
                          className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <Database className="w-4 h-4 text-sky-400 shrink-0" />
                        <span>
                          Almacenamiento IndexedDB activo · Caché TMDB:{' '}
                          <strong className="text-slate-200 font-mono">{tmdbCacheCount}</strong> fichas guardadas
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await clearTmdbCache();
                          await clearDiscoverCache();
                          setTmdbCacheCount(0);
                          showMsg('ok', 'Caché local de catálogo y metadatos limpiada.');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-xs text-slate-200 cursor-pointer"
                      >
                        Limpiar caché del catálogo
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Post-Import IPTV Wizard Overlay */}
      {pendingIptv && (
        <IptvImportWizard
          pending={pendingIptv}
          onConfirm={handleConfirmIptvWizard}
          onCancel={() => setPendingIptv(null)}
        />
      )}

      {/* Visual Supabase & Google OAuth Setup Wizard */}
      {setupWizardOpen && <SetupWizardModal onClose={() => setSetupWizardOpen(false)} />}

      {/* Native Android / Google TV APK Installer Modal */}
      {androidApkOpen && <AndroidApkModal onClose={() => setAndroidApkOpen(false)} />}
    </div>
  );
};
