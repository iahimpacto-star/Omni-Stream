import React, { useEffect, useMemo, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Database,
  Download,
  Filter,
  Globe,
  Layers,
  PlayCircle,
  Radio,
  RefreshCw,
  Scale,
  Server,
  Settings,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  Tv,
  UserPlus,
  Wrench,
  X,
} from 'lucide-react';
import { DEFAULT_HOME_ROW_ORDER, useMediaStore } from '../context/MediaStore';
import {
  clearDiscoverCache,
  clearTmdbCache,
  getTmdbCacheCount,
} from '../services/catalogDb';
import {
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
  BufferProfile,
  PreferredStreamFormat,
  SourceConfig,
  StartScreenOption,
} from '../types/media';
import {
  getSourceUnencryptedHttpWarning,
  validateCorsProxyUrl,
} from '../utils/urlPolicy';
import { AddIptvModal } from './AddIptvModal';
import { AndroidApkModal } from './AndroidApkModal';
import { ContentGroupFilterPanel, type FilterScope } from './ContentGroupFilterPanel';
import { IptvImportWizard, type PendingIptvImport } from './IptvImportWizard';
import { PlexSourcePanel } from './PlexSourcePanel';
import { SecurityDiagnosticsPanel } from './SecurityDiagnosticsPanel';
import { SetupWizardModal } from './SetupWizardModal';
import { StremioSourcePanel } from './StremioSourcePanel';

export type ModalTab =
  | 'general'
  | 'plex'
  | 'stremio'
  | 'iptv'
  | 'catalog'
  | 'playback'
  | 'system'
  | 'groups'
  | 'settings';

type NormalizedSettingsTab =
  | 'general'
  | 'plex'
  | 'stremio'
  | 'iptv'
  | 'catalog'
  | 'playback'
  | 'system';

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
  { code: 'US', label: 'Estados Unidos (US)' },
  { code: 'GB', label: 'Reino Unido (GB)' },
  { code: 'FR', label: 'Francia (FR)' },
  { code: 'PT', label: 'Portugal (PT)' },
];

const LANGUAGE_OPTIONS = [
  { code: 'es-ES', label: 'Castellano de España (es-ES)' },
  { code: 'es-MX', label: 'Español (Latinoamérica)' },
  { code: 'en-US', label: 'English (US)' },
];

const HOME_ROW_LABELS: Record<string, string> = {
  continue_watching: 'Continuar viendo',
  up_next: 'Próximos episodios',
  recent_channels: 'Canales vistos recientemente',
  favorite_channels: 'Canales favoritos',
  recent_movies: 'Películas añadidas recientemente',
  recent_series: 'Series añadidas recientemente',
  plex_new: 'Novedades en Plex',
  iptv_new: 'Novedades en IPTV',
  popular_movies: 'Películas populares',
  popular_series: 'Series populares',
  documentaries: 'Documentales',
  top_rated: 'Mejor valoradas',
  collections: 'Colecciones y sagas',
  because_you_watched: 'Porque has visto… (local)',
  mylist: 'Mi lista',
};

function normalizeModalTab(tab: ModalTab | undefined): NormalizedSettingsTab {
  if (!tab || tab === 'settings') return 'general';
  if (tab === 'groups') return 'catalog';
  return tab;
}

export const SourcesSettingsModal: React.FC<SourcesSettingsModalProps> = ({
  onClose,
  initialTab = 'general',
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
    isBackgroundSyncing,
    providerSyncState,
    refreshDiscoverCatalog,
    triggerIncrementalSync,
    updateSettings,
    updateHomeRowOrder,
    toggleHomeRowHidden,
    restoreDefaultHomeLayout,
    switchProfile,
    addProfile,
    upsertSource,
    deleteSource,
    toggleSourceEnabled,
    importSourceData,
    removeManualMatchOverride,
    toggleCastilianIptvCategory,
    rebuildUnifiedIndex,
  } = useMediaStore();

  const [tab, setTab] = useState<NormalizedSettingsTab>(() =>
    focusTmdbInput ? 'catalog' : normalizeModalTab(initialTab)
  );
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [pendingIptv, setPendingIptv] = useState<PendingIptvImport | null>(null);
  const [setupWizardOpen, setSetupWizardOpen] = useState(false);
  const [androidApkOpen, setAndroidApkOpen] = useState(false);
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);
  const [tmdbCacheCount, setTmdbCacheCount] = useState<number>(0);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [tmdbTesting, setTmdbTesting] = useState(false);
  const [tmdbTestResult, setTmdbTestResult] = useState<TmdbKeyTestResult | null>(null);

  // Profile creation
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileKids, setNewProfileKids] = useState(false);

  // New Castilian IPTV category manual input
  const [newCastilianCategory, setNewCastilianCategory] = useState('');

  // Discover existing IPTV VOD categories for quick Castilian confirmation chips
  const discoveredIptvVodCategories = useMemo(() => {
    const set = new Set<string>();
    for (const item of state.customMedia) {
      if (item.iptvGroup && item.sources.some((s) => s.sourceType === 'iptv')) {
        set.add(item.iptvGroup);
      }
    }
    for (const cat of state.settings.castilianIptvCategories || []) {
      set.add(cat);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [state.customMedia, state.settings.castilianIptvCategories]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingIptv) setPendingIptv(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, pendingIptv]);

  useEffect(() => {
    if (tab === 'system' && showAdvancedSettings) {
      getTmdbCacheCount().then(setTmdbCacheCount).catch(() => {});
    }
  }, [tab, showAdvancedSettings]);

  useEffect(() => {
    if (tab === 'catalog' && focusTmdbInput) {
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

  const showMsg = (type: 'ok' | 'error', text: string) => {
    setFeedback({ type, text });
  };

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
      `Lista "${source.name}" cargada en IndexedDB: ${visibleChannelCount} canales visibles (${visibleGroups.length} grupos activos) y ${media.length} títulos VOD.`
    );
  };

  const handleRunManualSync = async () => {
    showMsg('ok', 'Actualizando proveedores configurados en segundo plano…');
    await triggerIncrementalSync(true);
    showMsg('ok', 'Sincronización incremental completada.');
  };

  const renderSourcesList = (type: SourceConfig['type']) => {
    const list = state.sources.filter((s) => s.type === type);
    if (list.length === 0) {
      return (
        <div className="p-4 rounded-xl bg-[#090B10]/60 border border-white/[0.06] text-xs text-slate-400">
          Aún no has añadido ninguna fuente de este tipo.
        </div>
      );
    }

    return (
      <div className="space-y-2.5">
        {list.map((src) => {
          const isHttp = getSourceUnencryptedHttpWarning(src);
          const syncState = providerSyncState[src.id];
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
                  {syncState?.status === 'offline' && (
                    <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/30 text-[10px] font-semibold text-amber-200">
                      Sin conexión (catálogo local conservado)
                    </span>
                  )}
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
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/35 text-xs font-semibold text-amber-200 cursor-pointer"
                  >
                    <Tv className="w-3.5 h-3.5" />
                    <span>Ver TV</span>
                  </button>
                )}
                {!src.id.startsWith('demo-') && (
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

  const TABS: { id: NormalizedSettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'general', label: 'General', icon: Settings },
    { id: 'plex', label: 'Plex', icon: Server },
    { id: 'stremio', label: 'Stremio', icon: Tv },
    { id: 'iptv', label: 'IPTV', icon: Radio },
    { id: 'catalog', label: 'Catálogo', icon: Layers },
    { id: 'playback', label: 'Reproducción', icon: PlayCircle },
    { id: 'system', label: 'Sistema', icon: Shield },
  ];

  const manualOverrides = state.manualMatchOverrides || [];
  const confirmedCastilianCats = state.settings.castilianIptvCategories || [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Ajustes y Fuentes de OmniStream"
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-6 bg-black/85 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl bg-[#0D0D0D] border border-white/[0.12] rounded-[20px] shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] bg-[#141414] flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold text-white tracking-tight">Ajustes</h2>
            <p className="text-xs text-[#B3B3B3] mt-0.5">
              Plex, Stremio, IPTV, catálogo unificado en castellano de España y reproducción
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ajustes"
            className="w-9 h-9 rounded-full bg-[#242424] text-[#B3B3B3] hover:text-white hover:bg-[#303030] flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 7 Strict Settings Sections (Nuvio Monochrome Pill Rail) */}
        <div
          role="tablist"
          aria-label="Secciones de ajustes"
          className="px-6 py-3 border-b border-white/[0.08] bg-[#141414]/90 flex items-center gap-1.5 overflow-x-auto no-scrollbar"
        >
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => {
                  setTab(t.id);
                  setFeedback(null);
                }}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-[#0D0D0D]'
                    : 'text-[#B3B3B3] hover:text-white hover:bg-[#242424]'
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
        <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-[#0D0D0D]">
          {/* ===================== 1. GENERAL ===================== */}
          {tab === 'general' && (
            <div className="space-y-6">
              {/* Background Sync Control & Provider Status */}
              <div className="p-5 rounded-2xl bg-[#1A1A1A] border border-white/[0.08] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-bold text-white">
                      Sincronización automática e incremental
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Al abrir o volver a OmniStream se muestran tus datos locales al instante y se actualizan en segundo plano Plex, IPTV y Stremio sin borrar el catálogo si un proveedor está caído.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isBackgroundSyncing}
                    onClick={() => void handleRunManualSync()}
                    className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-slate-200 text-[#090B10] text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isBackgroundSyncing ? 'animate-spin' : ''}`} />
                    <span>{isBackgroundSyncing ? 'Actualizando contenido…' : 'Actualizar ahora'}</span>
                  </button>
                </div>

                {state.sources.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {state.sources
                      .filter((s) => s.type === 'plex' || s.type === 'iptv' || s.type === 'stremio')
                      .map((src) => {
                        const st = providerSyncState[src.id];
                        const statusLabel = !src.enabled
                          ? 'Desactivado'
                          : st?.status === 'syncing'
                          ? 'Actualizando…'
                          : st?.status === 'offline'
                          ? 'Sin conexión'
                          : st?.status === 'error'
                          ? 'Error'
                          : 'Disponible';
                        const statusColor = !src.enabled
                          ? 'text-slate-500'
                          : st?.status === 'offline' || st?.status === 'error'
                          ? 'text-amber-300'
                          : 'text-emerald-400';
                        return (
                          <div
                            key={src.id}
                            className="p-3 rounded-xl bg-[#090B10] border border-white/[0.08] flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate">{src.name}</div>
                              <div className="text-[10px] uppercase tracking-wider text-slate-500 mt-0.5">
                                {src.type}
                              </div>
                            </div>
                            <span className={`text-[11px] font-semibold shrink-0 ${statusColor}`}>
                              {statusLabel}
                            </span>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>

              {/* Identity, Region & Language */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <h3 className="font-display text-sm font-bold text-white">Idioma y región</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label htmlFor="app-name-input" className="block text-xs text-slate-400 mb-1.5">
                      Nombre de la app
                    </label>
                    <input
                      id="app-name-input"
                      type="text"
                      value={state.settings.appName}
                      onChange={(e) => updateSettings({ appName: e.target.value })}
                      className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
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
                      Idioma preferido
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
                <p className="text-[11px] text-slate-500">
                  Zona horaria activa para EPG y programación en directo: <strong className="text-slate-300">Europe/Madrid</strong>.
                </p>
              </div>

              {/* Start Screen & Customizable 15-Row Home Layout */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-bold text-white">
                      Pantalla inicial y filas de Inicio
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Elige en qué pantalla arranca OmniStream y ordena u oculta los carruseles de Inicio.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      restoreDefaultHomeLayout();
                      showMsg('ok', 'Diseño de Inicio restaurado al orden predeterminado.');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-xs font-medium text-slate-200 cursor-pointer"
                  >
                    Restaurar diseño por defecto
                  </button>
                </div>

                <div>
                  <label htmlFor="start-screen-select" className="block text-xs text-slate-400 mb-1.5">
                    Abrir aplicación en
                  </label>
                  <select
                    id="start-screen-select"
                    value={state.settings.startScreen || 'home'}
                    onChange={(e) =>
                      updateSettings({ startScreen: e.target.value as StartScreenOption })
                    }
                    className="w-full sm:w-80 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="home">Inicio (recomendado)</option>
                    <option value="movies">Películas</option>
                    <option value="series">Series</option>
                    <option value="live">TV en directo (Guía TV)</option>
                    <option value="last_tab">Última sección abierta</option>
                    <option value="last_channel">Último canal visto</option>
                  </select>
                </div>

                <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                  {(() => {
                    const configured = state.settings.homeRowOrder || DEFAULT_HOME_ROW_ORDER;
                    const fullOrder = [
                      ...configured,
                      ...DEFAULT_HOME_ROW_ORDER.filter((id) => !configured.includes(id)),
                    ];
                    const hiddenSet = new Set(state.settings.hiddenHomeRows || []);
                    const moveRow = (idx: number, delta: -1 | 1) => {
                      const nextIdx = idx + delta;
                      if (nextIdx < 0 || nextIdx >= fullOrder.length) return;
                      const copy = [...fullOrder];
                      const [item] = copy.splice(idx, 1);
                      copy.splice(nextIdx, 0, item);
                      updateHomeRowOrder(copy);
                    };
                    return fullOrder.map((rowId, idx) => {
                      const isHidden = hiddenSet.has(rowId);
                      return (
                        <div
                          key={rowId}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#090B10] border border-white/[0.07]"
                        >
                          <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer flex-1 min-w-0">
                            <input
                              type="checkbox"
                              checked={!isHidden}
                              onChange={() => toggleHomeRowHidden(rowId)}
                              className="w-3.5 h-3.5 accent-sky-400 cursor-pointer"
                            />
                            <span className={isHidden ? 'line-through text-slate-500 truncate' : 'truncate'}>
                              {HOME_ROW_LABELS[rowId] || rowId}
                            </span>
                          </label>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveRow(idx, -1)}
                              className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/15 text-[11px] text-slate-200 disabled:opacity-30 cursor-pointer"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              disabled={idx === fullOrder.length - 1}
                              onClick={() => moveRow(idx, 1)}
                              className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/15 text-[11px] text-slate-200 disabled:opacity-30 cursor-pointer"
                            >
                              ↓
                            </button>
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>

              {/* Profiles */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <h3 className="font-display text-sm font-bold text-white">Perfiles</h3>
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
                            {p.isKids ? 'Perfil Infantil (TP / +7)' : 'Acceso completo'}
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
                    <span>Infantil</span>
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

              {/* Native Android / Google TV APK Card */}
              {!Capacitor.isNativePlatform() && (
                <div className="p-5 rounded-xl bg-emerald-500/[0.08] border border-emerald-400/25 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center text-emerald-300 shrink-0">
                      <Smartphone className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-display text-sm font-bold text-white">
                        App Android móvil y Android TV / Google TV (.apk)
                      </h3>
                      <p className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                        Instala la APK para reproducir listas IPTV y Xtream con Media3 / ExoPlayer y conectividad directa sin restricciones del navegador.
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
                    <span>Configurar APK</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ===================== 2. PLEX ===================== */}
          {tab === 'plex' && (
            <PlexSourcePanel
              onFeedback={showMsg}
              onSyncManualSource={(src) => handleSyncSource(src)}
              syncingManualId={syncingId}
            />
          )}

          {/* ===================== 3. STREMIO ===================== */}
          {tab === 'stremio' && (
            <StremioSourcePanel
              onFeedback={showMsg}
              onSyncManualSource={(src) => handleSyncSource(src)}
              syncingManualId={syncingId}
            />
          )}

          {/* ===================== 4. IPTV ===================== */}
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

              {/* IPTV Behavior Toggles */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
                <h4 className="font-display text-sm font-bold text-white">Comportamiento de TV en directo e IPTV</h4>
                <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">Ocultar categorías para adultos por defecto</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Oculta automáticamente categorías XXX / +18 en TV en directo, Películas y Series.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={state.settings.hideAdultIptv !== false}
                    onChange={(e) => updateSettings({ hideAdultIptv: e.target.checked })}
                    className="mt-0.5 w-4 h-4 accent-amber-400 shrink-0 cursor-pointer"
                  />
                </label>

                <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">Agrupar versiones de un mismo canal</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Unifica variantes como «La 1 HD», «La 1 FHD» y «La 1 4K» en una sola entrada con selector rápido de calidad.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={state.settings.groupChannelVersions !== false}
                    onChange={(e) => updateSettings({ groupChannelVersions: e.target.checked })}
                    className="mt-0.5 w-4 h-4 accent-amber-400 shrink-0 cursor-pointer"
                  />
                </label>
              </div>

              {/* Confirmed Castilian IPTV Categories */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
                <div>
                  <h4 className="font-display text-sm font-bold text-white">
                    Categorías IPTV confirmadas en castellano (es-ES)
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Marca aquí las categorías VOD de tu IPTV que sabes con certeza que están dobladas al castellano de España (evita falsos positivos con latino).
                  </p>
                </div>

                {discoveredIptvVodCategories.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {discoveredIptvVodCategories.slice(0, 30).map((cat) => {
                      const active = confirmedCastilianCats.includes(cat);
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => toggleCastilianIptvCategory(cat)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                            active
                              ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                              : 'bg-[#090B10] border-white/10 text-slate-300 hover:border-white/25'
                          }`}
                        >
                          {active ? '✓ ' : '+ '}
                          {cat}
                        </button>
                      );
                    })}
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const cleaned = newCastilianCategory.trim();
                    if (!cleaned) return;
                    if (!confirmedCastilianCats.includes(cleaned)) {
                      toggleCastilianIptvCategory(cleaned);
                    }
                    setNewCastilianCategory('');
                    showMsg('ok', `Categoría «${cleaned}» marcada como castellano de España confirmado.`);
                  }}
                  className="flex items-center gap-2 pt-1"
                >
                  <input
                    type="text"
                    value={newCastilianCategory}
                    onChange={(e) => setNewCastilianCategory(e.target.value)}
                    placeholder="Añadir nombre exacto de categoría (ej. ES | Cine Castellano)..."
                    className="flex-1 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 cursor-pointer"
                  >
                    Confirmar
                  </button>
                </form>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-400 mb-2.5">Listas IPTV conectadas</h4>
                {renderSourcesList('iptv')}
              </div>
            </div>
          )}

          {/* ===================== 5. CATÁLOGO ===================== */}
          {tab === 'catalog' && (
            <div className="space-y-6">
              {/* Countries & Groups Filter (TV, Movies & Series) */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <div className="flex items-center gap-2">
                  <Filter className="w-4 h-4 text-sky-400" />
                  <h3 className="font-display text-sm font-bold text-white">
                    Países y grupos visibles (TV, Películas y Series)
                  </h3>
                </div>
                <ContentGroupFilterPanel initialScope={initialFilterScope} onFeedback={showMsg} />

                <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      Mostrar únicamente contenido disponible para reproducir
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Oculta en Inicio los títulos que aún no tengan fuente vinculada en Plex, IPTV o Stremio (nunca deja la pantalla vacía si aún no hay fuentes).
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(state.settings.onlyAvailableContent)}
                    onChange={(e) => updateSettings({ onlyAvailableContent: e.target.checked })}
                    className="mt-0.5 w-4 h-4 accent-sky-400 shrink-0 cursor-pointer"
                  />
                </label>
              </div>

              {/* TMDB Metadata Engine */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
                      <Globe className="w-4 h-4 text-sky-400" />
                      <span>Metadatos en castellano (TMDB)</span>
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5 max-w-2xl">
                      {discoverEngine === 'tmdb'
                        ? 'TMDB activo en es-ES / ES: títulos, sinopsis, temporadas, episodios y carátulas en castellano.'
                        : hasTmdbKey
                        ? 'Clave TMDB guardada; pulsa «Probar clave TMDB» para verificarla.'
                        : 'Añade tu API Key v3 o Token v4 gratuito de TMDB para enriquecer fichas y coincidencias en castellano.'}
                    </p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-semibold border ${
                      discoverEngine === 'tmdb'
                        ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                        : 'bg-sky-500/15 border-sky-400/30 text-sky-200'
                    }`}
                  >
                    {discoverEngine === 'tmdb' ? 'TMDB activo (es-ES)' : 'Respaldo Cinemeta'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label htmlFor="tmdb-main-key-input" className="block text-xs text-slate-400">
                        TMDB API Key (v3) o Token (v4)
                      </label>
                      {state.settings.tmdbApiKey && (
                        <span className="font-mono text-[10px] text-sky-300">
                          {detectTmdbKeyType(state.settings.tmdbApiKey) === 'v4_bearer'
                            ? 'Token v4'
                            : detectTmdbKeyType(state.settings.tmdbApiKey) === 'v3_api_key'
                            ? 'API Key v3'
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
                      placeholder="Pega tu API Key v3 o Token v4 de TMDB..."
                      className="w-full bg-[#090B10] border border-white/10 focus:border-sky-400/60 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                    />
                  </div>
                  <div className="flex items-end gap-2">
                    <button
                      type="button"
                      data-testid="test-tmdb-key-btn"
                      disabled={tmdbTesting}
                      onClick={() => void handleTestTmdbKey()}
                      className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/35 text-xs font-semibold text-sky-100 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{tmdbTesting ? 'Probando…' : 'Probar clave'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={discoverLoading}
                      onClick={async () => {
                        await refreshDiscoverCatalog(true);
                        showMsg('ok', 'Catálogo actualizado en castellano.');
                      }}
                      className="min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${discoverLoading ? 'animate-spin' : ''}`} />
                    </button>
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
                    <span>{tmdbTestResult.message}</span>
                  </div>
                )}
              </div>

              {/* Manual Match Overrides + Rebuild Unified Index */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
                      <Wrench className="w-4 h-4 text-amber-400" />
                      <span>Correcciones manuales e índice unificado</span>
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Las correcciones hechas con «Corregir identificación» prevalecen siempre en futuras sincronizaciones.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      rebuildUnifiedIndex();
                      showMsg('ok', 'Índice unificado reconstruido conservando historial, favoritos y correcciones.');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-xs font-semibold text-white cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Reconstruir índice sin borrar historial</span>
                  </button>
                </div>

                {manualOverrides.length === 0 ? (
                  <div className="p-3.5 rounded-xl bg-[#090B10]/60 border border-white/[0.06] text-xs text-slate-400">
                    No tienes correcciones manuales activas. Puedes corregir cualquier ficha desde su vista de detalle con «Corregir identificación».
                  </div>
                ) : (
                  <div className="space-y-2">
                    {manualOverrides.map((ov) => (
                      <div
                        key={ov.id}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#090B10] border border-white/[0.08]"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white truncate">
                            {ov.note || ov.targetCanonicalId || ov.sourceKey}
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            {ov.tmdbId ? `TMDB #${ov.tmdbId}` : ''}
                            {ov.tmdbId && ov.imdbId ? ' · ' : ''}
                            {ov.imdbId ? ov.imdbId : ''}
                            {ov.customPoster ? ' · Póster personalizado' : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            removeManualMatchOverride(ov.id);
                            showMsg('ok', 'Corrección manual eliminada.');
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 text-xs font-medium cursor-pointer shrink-0"
                        >
                          Deshacer
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ===================== 6. REPRODUCCIÓN ===================== */}
          {tab === 'playback' && (
            <div className="space-y-6">
              {/* Strict Provider Priority & Castilian Rule */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
                <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  <span>Jerarquía estricta de reproducción en castellano</span>
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Al pulsar <strong className="text-white">Reproducir</strong>, OmniStream selecciona automáticamente la mejor fuente con <strong className="text-emerald-300">castellano de España (es-ES) confirmado</strong> siguiendo siempre esta prioridad fija por encima de la resolución:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                  {[
                    { pos: '1', name: 'Plex', desc: 'Prioridad máxima (ej. Plex 1080p Castellano vence a IPTV/Stremio 4K)' },
                    { pos: '2', name: 'IPTV', desc: 'Segunda prioridad si Plex no está disponible o no tiene castellano' },
                    { pos: '3', name: 'Stremio', desc: 'Tercera prioridad y respaldo automático en caso de fallo' },
                  ].map((tier) => (
                    <div
                      key={tier.pos}
                      className="p-3.5 rounded-xl bg-[#090B10] border border-white/10 space-y-1"
                    >
                      <div className="flex items-center gap-2">
                        <span className="w-5 h-5 rounded-md bg-white text-[#090B10] font-mono text-xs font-extrabold flex items-center justify-center">
                          {tier.pos}
                        </span>
                        <span className="font-display text-sm font-bold text-white">{tier.name}</span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-snug">{tier.desc}</p>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-slate-400">
                  Nunca se selecciona automáticamente audio latino, inglés, VOSE ni idioma desconocido. Si una fuente falla al reproducir, el conmutador automático pasa a la siguiente fuente en castellano conservando tu posición.
                </p>
              </div>

              {/* Playback Behavior Toggles */}
              <div
                data-testid="playback-experience-settings"
                className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3"
              >
                <h3 className="font-display text-sm font-bold text-white">Comportamiento del reproductor</h3>

                <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">Subtítulos activados por defecto</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Desactivados por defecto cuando se reproduce en castellano. Puedes activarlos manualmente durante la reproducción.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(state.settings.subtitlesEnabledByDefault)}
                    onChange={(e) => updateSettings({ subtitlesEnabledByDefault: e.target.checked })}
                    className="mt-0.5 w-4 h-4 accent-sky-400 shrink-0 cursor-pointer"
                  />
                </label>

                <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      Reproducir siguiente episodio automáticamente (5 s)
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Al terminar un episodio inicia el siguiente a los 5 segundos incluso cambiando de temporada.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={state.settings.autoPlayNextEpisode !== false}
                    onChange={(e) => updateSettings({ autoPlayNextEpisode: e.target.checked })}
                    className="mt-0.5 w-4 h-4 accent-sky-400 shrink-0 cursor-pointer"
                  />
                </label>

                <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">Saltar intros automáticamente</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Avanza automáticamente cuando el episodio incluye marca de introducción.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(state.settings.autoSkipIntro)}
                    onChange={(e) => updateSettings({ autoSkipIntro: e.target.checked })}
                    className="mt-0.5 w-4 h-4 accent-sky-400 shrink-0 cursor-pointer"
                  />
                </label>

                <label className="flex items-start justify-between gap-4 p-3 rounded-xl bg-[#090B10] border border-white/[0.07] cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      Ocultar películas y series ya vistas en Inicio
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Mantiene Inicio centrado en contenido pendiente (siguen visibles en Películas y Series con marca de vista).
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(state.settings.hideWatchedInHome)}
                    onChange={(e) => updateSettings({ hideWatchedInHome: e.target.checked })}
                    className="mt-0.5 w-4 h-4 accent-sky-400 shrink-0 cursor-pointer"
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                  <div>
                    <label htmlFor="buffer-profile-select" className="block text-xs text-slate-400 mb-1.5">
                      Perfil de búfer / caché de reproducción
                    </label>
                    <select
                      id="buffer-profile-select"
                      value={state.settings.bufferProfile || 'auto'}
                      onChange={(e) =>
                        updateSettings({ bufferProfile: e.target.value as BufferProfile })
                      }
                      className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      <option value="auto">Automático (baja latencia en TV, estable en VOD)</option>
                      <option value="fast_start">Inicio rápido (zapping ultrarrápido)</option>
                      <option value="balanced">Equilibrado</option>
                      <option value="unstable">Conexiones inestables (búfer ampliado)</option>
                    </select>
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
                      <option value="auto">Automático (priorizar estabilidad y fuente)</option>
                      <option value="hls">HLS (.m3u8 adaptable)</option>
                      <option value="mp4">MP4 directo</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="seek-step-select" className="block text-xs text-slate-400 mb-1.5">
                      Salto rápido (adelantar / retroceder)
                    </label>
                    <select
                      id="seek-step-select"
                      value={state.settings.seekStepSeconds || 15}
                      onChange={(e) =>
                        updateSettings({ seekStepSeconds: Number(e.target.value) as 10 | 15 | 30 | 60 })
                      }
                      className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      <option value={10}>10 segundos</option>
                      <option value={15}>15 segundos (recomendado)</option>
                      <option value={30}>30 segundos</option>
                      <option value={60}>60 segundos</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="upnext-countdown-select" className="block text-xs text-slate-400 mb-1.5">
                      Cuenta atrás del siguiente episodio
                    </label>
                    <select
                      id="upnext-countdown-select"
                      value={state.settings.upNextCountdownSeconds || 10}
                      onChange={(e) =>
                        updateSettings({ upNextCountdownSeconds: Number(e.target.value) as 5 | 10 | 15 })
                      }
                      className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      <option value={5}>5 segundos</option>
                      <option value={10}>10 segundos</option>
                      <option value={15}>15 segundos</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="completion-threshold-select" className="block text-xs text-slate-400 mb-1.5">
                      Umbral para marcar como completado
                    </label>
                    <select
                      id="completion-threshold-select"
                      value={state.settings.completionThresholdPct || 90}
                      onChange={(e) =>
                        updateSettings({ completionThresholdPct: Number(e.target.value) as 90 | 92 | 95 })
                      }
                      className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      <option value={90}>90% del vídeo</option>
                      <option value={92}>92% del vídeo</option>
                      <option value={95}>95% del vídeo</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ===================== 7. SISTEMA ===================== */}
          {tab === 'system' && (
            <div className="space-y-6">
              <SecurityDiagnosticsPanel
                onShowMessage={showMsg}
                onOpenTvLink={onOpenTvLink}
                onOpenSetupWizard={() => setSetupWizardOpen(true)}
              />

              {/* Advanced Options */}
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
                      <div className="font-display text-sm font-bold text-white">Opciones técnicas avanzadas</div>
                      <div className="text-[11px] text-slate-400">
                        Proxy CORS propio (HTTPS), desfase EPG y gestión de caché local IndexedDB
                      </div>
                    </div>
                  </div>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 transition-transform ${
                      showAdvancedSettings ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {showAdvancedSettings && (
                  <div
                    data-testid="advanced-settings-panel"
                    className="px-5 pb-5 pt-3 border-t border-white/[0.08] space-y-4 bg-[#0D111A]"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="cors-proxy-input" className="block text-xs text-slate-400 mb-1.5">
                          Proxy CORS propio (solo HTTPS)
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
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <Database className="w-4 h-4 text-sky-400 shrink-0" />
                        <span>
                          IndexedDB activo · Caché TMDB:{' '}
                          <strong className="text-slate-200 font-mono">{tmdbCacheCount}</strong> fichas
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

              {/* Open Source & License Notice */}
              <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-2">
                <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
                  <Scale className="w-4 h-4 text-slate-300" />
                  <span>Licencias e independencia de implementación</span>
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  OmniStream utiliza una implementación 100% propia e independiente para todas sus interfaces, motores de unificación, EPG y reproducción. No se ha copiado código de NuvioTV ni de NuvioMobile (licencia GPL-3.0); su diseño visual actúa únicamente como referencia estética. Los componentes nativos Android emplean librerías estándar bajo licencia Apache-2.0 (Jetpack Compose, Compose for TV, AndroidX Media3 ExoPlayer, Room, OkHttp, Coil, WorkManager).
                </p>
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

      {/* Visual Setup Wizard */}
      {setupWizardOpen && <SetupWizardModal onClose={() => setSetupWizardOpen(false)} />}

      {/* Native Android / Google TV APK Installer Modal */}
      {androidApkOpen && <AndroidApkModal onClose={() => setAndroidApkOpen(false)} />}
    </div>
  );
};
