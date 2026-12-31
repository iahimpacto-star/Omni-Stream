import React, { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Download,
  ExternalLink,
  FileUp,
  Globe,
  Info,
  Loader2,
  Plus,
  Radio,
  ShieldCheck,
  Smartphone,
  Terminal,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import {
  analyzePlaylistHttpStreams,
  type IptvFetchDiagnostic,
} from '../services/iptvFetcher';
import {
  checkViteDevProxyHealth,
  cleanIptvUrl,
  testIptvConnection,
  type IptvConnectionTestResult,
} from '../services/iptvTransport';
import { syncIptvSource } from '../services/sourceConnectors';
import type { SourceConfig } from '../types/media';
import { extractEpgUrlFromM3uHeader, parseM3UContentAsync } from '../utils/mediaParsers';
import { isUnencryptedHttpUrl } from '../utils/urlPolicy';
import { AndroidApkModal } from './AndroidApkModal';
import type { PendingIptvImport } from './IptvImportWizard';

export interface HttpStreamImportBanner {
  playlistName: string;
  totalChannels: number;
  totalVod: number;
  httpChannelCount: number;
  httpVodCount: number;
}

export interface IptvImportCompleteResult {
  sourceId: string;
  sourceName: string;
  channelsCount: number;
  vodCount: number;
  firstChannelId?: string;
}

interface AddIptvModalProps {
  /** Render inside a modal backdrop if true; otherwise renders inline inside the IPTV tab */
  asDialog?: boolean;
  onClose?: () => void;
  onFeedback: (type: 'ok' | 'error', text: string) => void;
  onOpenWizard?: (pending: PendingIptvImport) => void;
  onImportComplete?: (result: IptvImportCompleteResult) => void;
  onHttpStreamsNotice?: (notice: HttpStreamImportBanner | null) => void;
}

export const AddIptvModal: React.FC<AddIptvModalProps> = ({
  asDialog = false,
  onClose,
  onFeedback,
  onImportComplete,
  onHttpStreamsNotice,
}) => {
  const { state, upsertSource, importSourceData } = useMediaStore();
  const isNative = Capacitor.isNativePlatform();
  const detectedPlatform = Capacitor.getPlatform() || (isNative ? 'android' : 'web');

  const [iptvMode, setIptvMode] = useState<'m3u_url' | 'm3u_file' | 'xtream'>('m3u_url');
  const [iptvName, setIptvName] = useState('');
  const [iptvM3uUrl, setIptvM3uUrl] = useState('');
  const [iptvM3uText, setIptvM3uText] = useState('');
  const [xtreamServer, setXtreamServer] = useState('');
  const [xtreamUser, setXtreamUser] = useState('');
  const [xtreamPass, setXtreamPass] = useState('');
  const [iptvEpgUrl, setIptvEpgUrl] = useState('');
  const [iptvEpgOffset, setIptvEpgOffset] = useState(state.settings.defaultEpgOffsetHours || 0);

  const [parseProgress, setParseProgress] = useState<{ stage: string; percent: number } | null>(null);
  const [diagnostic, setDiagnostic] = useState<IptvFetchDiagnostic | null>(null);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [localHttpNotice, setLocalHttpNotice] = useState<HttpStreamImportBanner | null>(null);
  const [viteProxyActive, setViteProxyActive] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionTestResult, setConnectionTestResult] = useState<IptvConnectionTestResult | null>(null);
  const [showAndroidApkModal, setShowAndroidApkModal] = useState(false);

  const pasteTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (isNative) return;
    let active = true;
    checkViteDevProxyHealth(true)
      .then((ok) => {
        if (active) setViteProxyActive(ok);
      })
      .catch(() => {
        if (active) setViteProxyActive(false);
      });
    return () => {
      active = false;
    };
  }, [isNative]);

  const notifyHttpStreamsIfWeb = (
    playlistName: string,
    channelsCount: number,
    vodCount: number,
    httpStats: { httpChannelCount: number; httpVodCount: number; totalHttpCount: number }
  ) => {
    if (!isNative && httpStats.totalHttpCount > 0) {
      const banner: HttpStreamImportBanner = {
        playlistName,
        totalChannels: channelsCount,
        totalVod: vodCount,
        httpChannelCount: httpStats.httpChannelCount,
        httpVodCount: httpStats.httpVodCount,
      };
      setLocalHttpNotice(banner);
      onHttpStreamsNotice?.(banner);
    } else {
      setLocalHttpNotice(null);
      onHttpStreamsNotice?.(null);
    }
  };

  /**
   * Parses local M3U text (from Drag & Drop, file picker, or pasted content) 100% locally in IndexedDB.
   */
  const processLocalM3uText = async (rawText: string, suggestedName?: string) => {
    const cleanText = rawText.trim();
    if (!cleanText) {
      onFeedback('error', 'El archivo o texto M3U está vacío.');
      return;
    }

    const name = iptvName.trim() || suggestedName || 'Lista IPTV Local';
    const sourceId = `iptv-${Date.now()}`;
    setDiagnostic(null);
    setShowTechDetails(false);
    setConnectionTestResult(null);
    setParseProgress({ stage: 'Analizando 0 canales, 0 películas, 0 series...', percent: 15 });

    try {
      const parsed = await parseM3UContentAsync(cleanText, sourceId, name, (pct, counts) => {
        const label = counts
          ? `Analizando ${counts.channels.toLocaleString('es-ES')} canales, ${counts.movies.toLocaleString('es-ES')} películas, ${counts.series.toLocaleString('es-ES')} series...`
          : 'Analizando canales...';
        setParseProgress({ stage: label, percent: Math.max(15, Math.min(88, pct)) });
      });

      const allVod = parsed.movies.concat(parsed.series);
      const totalVod = allVod.length;
      if (parsed.channels.length === 0 && totalVod === 0) {
        setParseProgress(null);
        onFeedback('error', 'No se detectaron entradas #EXTINF con URLs válidas en el archivo M3U.');
        return;
      }

      setParseProgress({ stage: 'Preparando canales y catálogo...', percent: 94 });
      await new Promise((r) => setTimeout(r, 16));

      const httpStats = analyzePlaylistHttpStreams(parsed.channels, allVod);
      notifyHttpStreamsIfWeb(name, parsed.channels.length, totalVod, httpStats);

      const headerEpgUrl = !iptvEpgUrl.trim() ? extractEpgUrlFromM3uHeader(cleanText) || undefined : undefined;
      const sourceConfig: SourceConfig = {
        id: sourceId,
        type: 'iptv',
        name,
        enabled: true,
        activeInGuide: true,
        createdAt: Date.now(),
        iptvMode: 'm3u_file',
        epgUrl: iptvEpgUrl.trim() || headerEpgUrl,
        epgOffsetHours: iptvEpgOffset,
        itemCount: parsed.channels.length + totalVod,
        hasHttpStreams: httpStats.totalHttpCount > 0,
        status: 'ok',
        statusMessage: `${parsed.channels.length} canales · ${parsed.movies.length} películas · ${parsed.series.length} series`,
      };

      setParseProgress(null);

      React.startTransition(() => {
        upsertSource(sourceConfig);
        importSourceData(sourceId, {
          channels: parsed.channels.length ? parsed.channels : undefined,
          media: allVod.length ? allVod : undefined,
          hiddenGroups: [],
          hasHttpStreams: httpStats.totalHttpCount > 0,
          status: 'ok',
          statusMessage: `${parsed.channels.length} canales · ${totalVod} VOD importados`,
        });
        setIptvName('');
        setIptvM3uText('');
        if (onImportComplete) {
          onImportComplete({
            sourceId,
            sourceName: name,
            channelsCount: parsed.channels.length,
            vodCount: totalVod,
            firstChannelId: parsed.channels[0]?.id,
          });
        } else {
          onFeedback(
            'ok',
            `Lista "${name}" cargada al completo: ${parsed.channels.length} canales y ${totalVod} títulos VOD.`
          );
        }
      });
    } catch {
      setParseProgress(null);
      onFeedback('error', 'No se pudo leer el archivo M3U. Comprueba que tenga formato #EXTM3U válido.');
    }
  };

  const handleFileUploadImmediate = (file?: File) => {
    if (!file) return;
    const baseName = file.name.replace(/\.[^.]+$/, '');
    if (!iptvName.trim()) setIptvName(baseName);
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      void processLocalM3uText(content, baseName);
    };
    reader.readAsText(file);
  };

  const handleDropFile = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) handleFileUploadImmediate(f);
  };

  const handleTestConnection = async () => {
    const cleaned = cleanIptvUrl(iptvM3uUrl);
    if (!cleaned) {
      onFeedback('error', 'Escribe primero una URL http:// o https:// para probar la conexión.');
      return;
    }
    setIptvM3uUrl(cleaned);
    setTestingConnection(true);
    setConnectionTestResult(null);
    setDiagnostic(null);
    setShowTechDetails(false);

    try {
      const result = await testIptvConnection(cleaned);
      setConnectionTestResult(result);
      if (!result.ok && result.diagnostic) {
        setDiagnostic(result.diagnostic);
      }
    } finally {
      setTestingConnection(false);
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setDiagnostic(null);
    setShowTechDetails(false);
    setConnectionTestResult(null);

    if (iptvMode === 'm3u_file') {
      if (!iptvM3uText.trim()) {
        onFeedback('error', 'Selecciona o arrastra un archivo .m3u/.m3u8, o pega el contenido #EXTM3U.');
        return;
      }
      await processLocalM3uText(iptvM3uText);
      return;
    }

    const cleanedM3uUrl = cleanIptvUrl(iptvM3uUrl);
    const cleanedXtreamServer = cleanIptvUrl(xtreamServer);

    if (iptvMode === 'm3u_url' && !cleanedM3uUrl) {
      onFeedback('error', 'Introduce la URL de tu lista M3U/M3U8.');
      return;
    }
    if (iptvMode === 'xtream' && (!cleanedXtreamServer || !xtreamUser.trim() || !xtreamPass.trim())) {
      onFeedback('error', 'Completa servidor, usuario y contraseña de Xtream Codes.');
      return;
    }

    if (iptvMode === 'm3u_url' && cleanedM3uUrl !== iptvM3uUrl) {
      setIptvM3uUrl(cleanedM3uUrl);
    }
    if (iptvMode === 'xtream' && cleanedXtreamServer !== xtreamServer) {
      setXtreamServer(cleanedXtreamServer);
    }

    const name = iptvName.trim() || 'Lista IPTV';
    const sourceId = `iptv-${Date.now()}`;
    const candidateSource: SourceConfig = {
      id: sourceId,
      type: 'iptv',
      name,
      enabled: true,
      activeInGuide: true,
      createdAt: Date.now(),
      iptvMode,
      m3uUrl: iptvMode === 'm3u_url' ? cleanedM3uUrl : undefined,
      xtreamServer: iptvMode === 'xtream' ? cleanedXtreamServer : undefined,
      xtreamUser: iptvMode === 'xtream' ? xtreamUser.trim() : undefined,
      xtreamPass: iptvMode === 'xtream' ? xtreamPass.trim() : undefined,
      epgUrl: cleanIptvUrl(iptvEpgUrl) || undefined,
      epgOffsetHours: iptvEpgOffset,
      status: 'ok',
      statusMessage: 'Descargando...',
    };

    setParseProgress({ stage: 'Descargando...', percent: 10 });
    try {
      const res = await syncIptvSource(candidateSource, state.settings.corsProxyUrl, (stage, percent) => {
        setParseProgress({ stage, percent });
      });

      if (!res.ok) {
        setParseProgress(null);
        const attemptedUrl = iptvMode === 'xtream' ? cleanedXtreamServer : cleanedM3uUrl;
        // Preserve the typed URL! Show automatic Diagnostic + Plan B Panel inside the same modal
        setDiagnostic(
          res.diagnostic || {
            cause: isNative ? 'native_error' : 'network_error',
            title: isNative
              ? 'Error de conexión nativa en Android (CapacitorHttp)'
              : 'No se pudo descargar la lista desde la URL',
            detail: res.message,
            suggestLocalFileUpload: true,
            usedProxy: Boolean(res.usedProxy),
            technical: {
              platform: detectedPlatform,
              isNativePlatform: isNative,
              transportUsed: isNative ? 'CapacitorHttp' : res.usedProxy ? 'Proxy' : 'Directo',
              initialUrl: attemptedUrl,
              finalUrl: attemptedUrl,
              httpStatus: 0,
              errorMessage: res.message,
            },
          }
        );
        onFeedback('error', res.diagnostic?.title || res.message);
        return;
      }

      setParseProgress({ stage: 'Preparando guía de TV y catálogo...', percent: 98 });
      await new Promise((r) => setTimeout(r, 16));

      if (res.httpStreamWarning) {
        notifyHttpStreamsIfWeb(name, res.channels.length, res.media.length, res.httpStreamWarning);
      }

      const readySource: SourceConfig = {
        ...candidateSource,
        ...(res.resolvedXtream
          ? {
              xtreamServer: candidateSource.xtreamServer || res.resolvedXtream.server,
              xtreamUser: candidateSource.xtreamUser || res.resolvedXtream.username,
              xtreamPass: candidateSource.xtreamPass || res.resolvedXtream.password,
            }
          : {}),
        epgUrl: candidateSource.epgUrl || res.discoveredEpgUrl,
        itemCount: res.channels.length + res.media.length,
        hasHttpStreams: Boolean(res.httpStreamWarning && res.httpStreamWarning.totalHttpCount > 0),
        status: 'ok',
        statusMessage: res.message,
      };

      setParseProgress(null);

      React.startTransition(() => {
        upsertSource(readySource);
        importSourceData(sourceId, {
          media: res.media.length ? res.media : undefined,
          channels: res.channels.length ? res.channels : undefined,
          epg: res.epg.length ? res.epg : undefined,
          hiddenGroups: [],
          hasHttpStreams: readySource.hasHttpStreams,
          status: 'ok',
          statusMessage: res.message,
        });
        setIptvName('');
        setIptvM3uUrl('');
        setXtreamServer('');
        setXtreamUser('');
        setXtreamPass('');
        if (onImportComplete) {
          onImportComplete({
            sourceId,
            sourceName: name,
            channelsCount: res.channels.length,
            vodCount: res.media.length,
            firstChannelId: res.channels[0]?.id,
          });
        } else {
          onFeedback('ok', res.message);
        }
      });
    } catch (err) {
      setParseProgress(null);
      onFeedback(
        'error',
        err instanceof Error
          ? `Error inesperado al importar IPTV: ${err.message}`
          : 'Error inesperado al importar la lista IPTV.'
      );
    }
  };

  const safeDirectDownloadHref = /^https?:\/\//i.test(cleanIptvUrl(iptvM3uUrl))
    ? cleanIptvUrl(iptvM3uUrl)
    : '';

  const techDetail = diagnostic?.technical || (diagnostic
    ? {
        platform: detectedPlatform,
        isNativePlatform: isNative,
        transportUsed: (isNative ? 'CapacitorHttp' : diagnostic.usedProxy ? 'Proxy' : 'Directo') as
          | 'CapacitorHttp'
          | 'Proxy'
          | 'Directo',
        initialUrl: iptvMode === 'xtream' ? cleanIptvUrl(xtreamServer) : cleanIptvUrl(iptvM3uUrl),
        finalUrl: iptvMode === 'xtream' ? cleanIptvUrl(xtreamServer) : cleanIptvUrl(iptvM3uUrl),
        httpStatus: diagnostic.httpStatus ?? 0,
        errorMessage: diagnostic.detail,
      }
    : null);

  const formContent = (
    <div className="space-y-4" data-testid="add-iptv-importer">
      <form
        onSubmit={handleSubmitForm}
        className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
              <Radio className="w-4 h-4 text-sky-400" />
              <span>Añadir lista IPTV (Directo + VOD)</span>
            </h3>

            {/* Always-visible discreet platform mode tag */}
            {isNative ? (
              <span
                data-testid="iptv-runtime-mode-badge"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-semibold text-emerald-300"
              >
                <ShieldCheck className="w-3 h-3" />
                <span>Android nativo (CapacitorHttp directo)</span>
              </span>
            ) : (
              <span
                data-testid="iptv-runtime-mode-badge"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[0.06] border border-white/15 text-[10px] font-semibold text-slate-300"
              >
                <Globe className="w-3 h-3 text-slate-400" />
                <span>Modo Web</span>
              </span>
            )}

            {!isNative && viteProxyActive && (
              <span
                data-testid="vite-proxy-active-badge"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-500/15 border border-sky-400/35 text-[10px] font-semibold text-sky-200"
              >
                <Wifi className="w-3 h-3" />
                <span>Proxy servidor HTTP/HTTPS activo</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 bg-[#090B10] p-1 rounded-lg border border-white/10">
            {[
              { id: 'm3u_url', label: 'URL M3U/M3U8' },
              { id: 'm3u_file', label: 'Archivo / Pegar M3U' },
              { id: 'xtream', label: 'Xtream Codes' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setIptvMode(m.id as typeof iptvMode);
                  setDiagnostic(null);
                  setShowTechDetails(false);
                  setConnectionTestResult(null);
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  iptvMode === m.id ? 'bg-white text-[#090B10]' : 'text-slate-300 hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input
            type="text"
            value={iptvName}
            onChange={(e) => setIptvName(e.target.value)}
            placeholder="Nombre de la lista (ej. IPTV Principal)"
            aria-label="Nombre de la lista IPTV"
            className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
          />

          {iptvMode === 'm3u_url' && (
            <div className="flex items-center gap-2">
              <input
                type="url"
                value={iptvM3uUrl}
                onChange={(e) => {
                  setIptvM3uUrl(e.target.value);
                  if (diagnostic) {
                    setDiagnostic(null);
                    setShowTechDetails(false);
                  }
                  if (connectionTestResult) setConnectionTestResult(null);
                }}
                placeholder="http:// o https://servidor.com/lista.m3u8"
                aria-label="URL de lista M3U"
                className="flex-1 min-w-0 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
              <button
                type="button"
                data-testid="iptv-test-connection-btn"
                disabled={testingConnection || Boolean(parseProgress) || !iptvM3uUrl.trim()}
                onClick={handleTestConnection}
                title="Verificar respuesta HTTP/HTTPS y contenido #EXTM3U antes de importar"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-xs font-semibold text-white disabled:opacity-45 cursor-pointer shrink-0"
              >
                {testingConnection ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-300" />
                ) : (
                  <Activity className="w-3.5 h-3.5 text-sky-300" />
                )}
                <span>Probar conexión</span>
              </button>
            </div>
          )}

          {iptvMode === 'm3u_file' && (
            <label className="flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-[#090B10] border border-dashed border-sky-400/40 hover:border-sky-400 text-xs text-sky-200 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Subir archivo .m3u local</span>
              <input
                type="file"
                accept=".m3u,.m3u8,text/plain"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileUploadImmediate(f);
                  e.target.value = '';
                }}
              />
            </label>
          )}
        </div>

        {/* Quick Connection Test Result (only show banner when OK or when Plan B panel is not already visible) */}
        {connectionTestResult && (connectionTestResult.ok || !diagnostic) && (
          <div
            data-testid="iptv-test-result"
            className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
              connectionTestResult.ok
                ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-200'
                : 'bg-rose-500/10 border-rose-400/35 text-rose-200'
            }`}
          >
            {connectionTestResult.ok ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span className="min-w-0 flex-1">{connectionTestResult.summary}</span>
          </div>
        )}

        {iptvMode === 'm3u_file' && (
          <div className="space-y-2.5">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDropFile}
              className={`p-4 rounded-xl border-2 border-dashed text-center transition-colors ${
                isDragging
                  ? 'border-sky-400 bg-sky-500/15'
                  : 'border-white/15 bg-[#090B10]/70 hover:border-white/30'
              }`}
            >
              <FileUp className="w-5 h-5 text-sky-300 mx-auto mb-1" />
              <div className="text-xs font-medium text-white">
                Arrastra y suelta tu archivo <code className="text-sky-300">.m3u</code> o <code className="text-sky-300">.m3u8</code> aquí
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Se procesa 100% en local en IndexedDB sin subirlo a ningún servidor
              </div>
            </div>

            <textarea
              ref={pasteTextareaRef}
              rows={4}
              value={iptvM3uText}
              onChange={(e) => setIptvM3uText(e.target.value)}
              placeholder="O pega aquí directamente el contenido #EXTM3U..."
              aria-label="Contenido #EXTM3U"
              className="w-full bg-[#090B10] border border-white/10 rounded-lg p-3 text-xs font-mono text-slate-200 placeholder:text-slate-500"
            />
          </div>
        )}

        {iptvMode === 'xtream' && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="url"
              value={xtreamServer}
              onChange={(e) => setXtreamServer(e.target.value)}
              placeholder="http://servidor:8080"
              aria-label="Servidor Xtream Codes"
              className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
            <input
              type="text"
              value={xtreamUser}
              onChange={(e) => setXtreamUser(e.target.value)}
              placeholder="Usuario"
              aria-label="Usuario Xtream Codes"
              className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
            <input
              type="password"
              value={xtreamPass}
              onChange={(e) => setXtreamPass(e.target.value)}
              placeholder="Contraseña"
              aria-label="Contraseña Xtream Codes"
              className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
          </div>
        )}

        {/* XMLTV EPG URL + Time Offset */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-white/[0.06]">
          <input
            type="url"
            value={iptvEpgUrl}
            onChange={(e) => setIptvEpgUrl(e.target.value)}
            placeholder="URL guía XMLTV EPG (opcional — se detecta automáticamente)"
            aria-label="URL de guía XMLTV"
            className="sm:col-span-3 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
          />
          <div className="flex items-center gap-2 bg-[#090B10] border border-white/10 rounded-lg px-3 py-1.5">
            <span className="text-[11px] text-slate-400 whitespace-nowrap">Desfase EPG:</span>
            <input
              type="number"
              min={-12}
              max={12}
              value={iptvEpgOffset}
              onChange={(e) => setIptvEpgOffset(Number(e.target.value) || 0)}
              aria-label="Desfase horario EPG en horas"
              className="w-12 bg-transparent text-xs font-mono text-white text-right"
            />
            <span className="text-[11px] text-slate-400">h</span>
          </div>
        </div>

        {/* Live Progress Stages */}
        {parseProgress && (
          <div className="space-y-1.5 pt-1" data-testid="iptv-progress-bar">
            <div className="flex items-center justify-between text-[11px] text-sky-300">
              <span>{parseProgress.stage}</span>
              <span className="font-mono">{parseProgress.percent}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-sky-400 transition-all duration-150"
                style={{ width: `${parseProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {/* Subtle Informational HTTP Transport Note (hidden when an error diagnostic is already shown) */}
        {!diagnostic &&
          ((iptvMode === 'm3u_url' && isUnencryptedHttpUrl(iptvM3uUrl.trim())) ||
            (iptvMode === 'xtream' && isUnencryptedHttpUrl(xtreamServer.trim()))) && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-sky-500/[0.07] border border-sky-400/20 text-[11px] text-slate-300">
              <Info className="w-3.5 h-3.5 text-sky-400 mt-0.5 shrink-0" />
              <span>
                <strong className="text-slate-100">URL http://:</strong>{' '}
                {isNative
                  ? 'Conexión directa con tu dispositivo Android / Google TV mediante CapacitorHttp.'
                  : viteProxyActive
                  ? 'En web se descargará y reproducirá usando el proxy del servidor (si tu proveedor bloquea IPs de nube, usa el archivo .m3u local).'
                  : 'Se intentará descargar mediante el proxy del servidor; si falla, puedes subir tu archivo .m3u local abajo.'}
              </span>
            </div>
          )}

        {/* Quick Upload Strip in Web mode (on Android APK, direct URL works natively without Plan B clutter) */}
        {!isNative && iptvMode !== 'm3u_file' && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#090B10]/80 border border-white/[0.06]">
            <span className="text-[11px] text-slate-400">
              ¿Ya tienes el archivo <code className="text-slate-200">.m3u</code> en tu dispositivo? Plan B instantáneo sin red:
            </span>
            <label
              data-testid="always-visible-upload-m3u"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/[0.08] hover:bg-white/[0.15] text-[11px] font-semibold text-white cursor-pointer shrink-0"
            >
              <Upload className="w-3 h-3" />
              <span>Subir archivo .m3u local</span>
              <input
                type="file"
                accept=".m3u,.m3u8,text/plain"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileUploadImmediate(f);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[11px] text-slate-400">
            Importa todos los canales, películas y series IPTV. La primera carga de listas grandes puede tardar 15–60 s.
          </p>
          <button
            type="submit"
            data-testid="iptv-submit-btn"
            disabled={Boolean(parseProgress) || testingConnection}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Importar lista IPTV</span>
          </button>
        </div>

        {/* ============================================================ */}
        {/* DIAGNOSTIC + TECHNICAL DETAILS + PLAN B PANEL                */}
        {/* ============================================================ */}
        {diagnostic && (
          <div
            data-testid="iptv-plan-b-panel"
            className="p-4 rounded-xl bg-amber-500/10 border border-amber-400/35 space-y-4"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-xs sm:text-sm font-bold text-white">{diagnostic.title}</div>
                <p className="text-xs text-amber-100/90 leading-relaxed break-words">{diagnostic.detail}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDiagnostic(null);
                  setShowTechDetails(false);
                }}
                aria-label="Ocultar aviso"
                className="text-amber-200/70 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Expandable Technical Diagnostic Box */}
            {techDetail && (
              <div className="rounded-lg bg-[#090B10]/90 border border-white/10 overflow-hidden">
                <button
                  type="button"
                  data-testid="iptv-tech-details-toggle"
                  onClick={() => setShowTechDetails((prev) => !prev)}
                  className="w-full px-3 py-2 flex items-center justify-between text-xs font-semibold text-sky-200 hover:bg-white/[0.04] transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-sky-400" />
                    <span>Ver detalle técnico</span>
                  </span>
                  {showTechDetails ? (
                    <ChevronUp className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  )}
                </button>

                {showTechDetails && (
                  <div
                    data-testid="iptv-tech-details-body"
                    className="px-3 pb-3 pt-1.5 border-t border-white/[0.08] font-mono text-[11px] text-slate-300 space-y-1.5"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <div>
                        <span className="text-slate-500">Plataforma: </span>
                        <span className="text-white">
                          {techDetail.platform} (isNativePlatform: {String(techDetail.isNativePlatform)})
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Transporte usado: </span>
                        <span className="text-sky-300">{techDetail.transportUsed}</span>
                      </div>
                      <div>
                        <span className="text-slate-500">Código HTTP: </span>
                        <span className="text-amber-300">
                          {techDetail.httpStatus > 0 ? techDetail.httpStatus : 'Sin código HTTP (0)'}
                        </span>
                      </div>
                      {typeof techDetail.redirectCount === 'number' && (
                        <div>
                          <span className="text-slate-500">Redirecciones: </span>
                          <span className="text-white">{techDetail.redirectCount}</span>
                        </div>
                      )}
                    </div>
                    <div className="break-all">
                      <span className="text-slate-500">URL final: </span>
                      <span className="text-slate-200">{techDetail.finalUrl || '—'}</span>
                    </div>
                    <div className="break-words">
                      <span className="text-slate-500">Error exacto: </span>
                      <span className="text-rose-300">{techDetail.errorMessage || '—'}</span>
                    </div>
                    {techDetail.responsePreview && (
                      <div className="break-all">
                        <span className="text-slate-500">Inicio respuesta (120 chars): </span>
                        <span className="text-amber-200">{techDetail.responsePreview}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="pt-2 border-t border-amber-400/20 space-y-3">
              <div className="text-xs font-semibold text-white">
                {diagnostic.cause === 'cloud_ip_blocked'
                  ? 'Cómo cargarla en 2 toques usando la IP de tu móvil (sin pasar por la nube):'
                  : 'Plan B inmediato (sin borrar tu URL):'}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {/* Option A: Open URL to download with own IP */}
                <div className="p-3 rounded-xl bg-[#090B10]/90 border border-white/10 flex flex-col justify-between gap-2.5">
                  <div>
                    <div className="text-[11px] font-bold text-sky-300">Paso 1 (Tu IP directa)</div>
                    <div className="text-xs font-semibold text-white mt-0.5">
                      Descargar .m3u con tu móvil
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Abre la URL directamente con la conexión de tu móvil/Wi-Fi para bajar el archivo <code className="text-slate-200">.m3u</code> sin bloqueo de nube.
                    </p>
                  </div>
                  {safeDirectDownloadHref ? (
                    <a
                      href={safeDirectDownloadHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="plan-b-download-own-ip"
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-[#090B10] text-xs font-bold transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>1. Descargar .m3u con tu móvil</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  ) : (
                    <span className="text-[11px] text-slate-500">Escribe primero una URL http:// o https:// arriba.</span>
                  )}
                </div>

                {/* Option B: Drag & Drop + File Picker */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDropFile}
                  className={`p-3 rounded-xl border-2 border-dashed flex flex-col justify-between gap-2.5 transition-colors ${
                    isDragging
                      ? 'border-emerald-400 bg-emerald-500/15'
                      : 'border-emerald-400/40 bg-[#090B10]/90'
                  }`}
                >
                  <div>
                    <div className="text-[11px] font-bold text-emerald-300">Paso 2 (Carga inmediata)</div>
                    <div className="text-xs font-semibold text-white mt-0.5">
                      Cargar el .m3u descargado
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Selecciona el archivo de tus Descargas: carga toda la lista en local y abre TV en Directo al instante.
                    </p>
                  </div>
                  <label
                    data-testid="plan-b-upload-m3u"
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white hover:bg-slate-200 text-[#090B10] text-xs font-bold transition-colors cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>2. Cargar archivo .m3u aquí</span>
                    <input
                      type="file"
                      accept=".m3u,.m3u8,text/plain"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleFileUploadImmediate(f);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                {/* Option C: Paste M3U Content */}
                <div className="p-3 rounded-xl bg-[#090B10]/90 border border-white/10 flex flex-col justify-between gap-2.5">
                  <div>
                    <div className="text-[11px] font-bold text-violet-300">Opción C (Texto)</div>
                    <div className="text-xs font-semibold text-white mt-0.5">
                      Pegar texto M3U
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Si copiaste el texto <code className="text-slate-200">#EXTM3U...</code> directamente desde el navegador, pégalo aquí.
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="plan-b-paste-m3u"
                    onClick={() => {
                      setIptvMode('m3u_file');
                      setDiagnostic(null);
                      setShowTechDetails(false);
                      window.setTimeout(() => pasteTextareaRef.current?.focus(), 60);
                    }}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white/[0.1] hover:bg-white/[0.18] text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    <span>Pegar texto M3U</span>
                  </button>
                </div>
              </div>

              {!isNative && diagnostic.cause === 'cloud_ip_blocked' && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-400/30 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <Smartphone className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white">
                        ¿Quieres pegar la URL <code className="text-emerald-200">http://</code> directa igual que TiviMate?
                      </div>
                      <p className="text-[11px] text-slate-300 mt-0.5">
                        Instala el APK nativo de Android: conecta directo con la IP de tu móvil y reproduce canales sin descargar archivos.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="plan-b-install-apk-btn"
                    onClick={() => setShowAndroidApkModal(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-[#090B10] text-xs font-bold transition-colors cursor-pointer shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Instalar APK Android</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </form>

      {/* Non-blocking Friendly Web Notice for http:// Video Streams */}
      {localHttpNotice && !isNative && (
        <div
          data-testid="iptv-http-web-notice"
          className="p-4 rounded-xl bg-sky-500/10 border border-sky-400/30 flex items-start gap-3 text-xs text-slate-200"
        >
          <div className="w-8 h-8 rounded-lg bg-sky-500/20 text-sky-300 flex items-center justify-center shrink-0">
            <Smartphone className="w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0 space-y-1">
            <div className="font-semibold text-white flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                «{localHttpNotice.playlistName}» importada ({localHttpNotice.totalChannels} canales y{' '}
                {localHttpNotice.totalVod} títulos VOD)
              </span>
            </div>
            <p className="text-slate-300 leading-relaxed">
              <Info className="w-3.5 h-3.5 inline mr-1 text-sky-300" />
              Detectamos {localHttpNotice.httpChannelCount} canal(es) y {localHttpNotice.httpVodCount} película(s)/serie(s) con enlaces{' '}
              <code className="text-amber-300">http://</code>.{' '}
              {viteProxyActive
                ? 'En modo web el reproductor usará automáticamente el proxy integrado del servidor para reproducirlos, y en el APK de Android / Google TV se conectarán directamente con tu IP.'
                : 'Para reproducir streams http:// sin bloqueo del navegador, te recomendamos abrir OmniStream desde el APK de Android / Google TV.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setLocalHttpNotice(null)}
            aria-label="Cerrar aviso"
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {showAndroidApkModal && (
        <AndroidApkModal onClose={() => setShowAndroidApkModal(false)} />
      )}
    </div>
  );

  if (!asDialog) return formContent;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Añadir lista IPTV"
      className="fixed inset-0 z-[65] flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose) onClose();
      }}
    >
      <div className="w-full max-w-3xl bg-[#0E121B] border border-white/15 rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between">
          <span className="font-display text-sm font-bold text-white">Añadir lista IPTV (M3U / Xtream)</span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="p-5 overflow-y-auto">{formContent}</div>
      </div>
    </div>
  );
};
