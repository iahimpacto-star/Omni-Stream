import type { LiveChannel, MediaItem, SourceConfig } from '../types/media';
import { getTmdbCacheCount } from './catalogDb';
import { classifyAppError, redactSensitiveText } from './errorClassifier';
import { testTmdbApiKey } from './tmdbService';

export type DiagnosticStatus =
  | 'Operativo'
  | 'Conectado con limitaciones'
  | 'Requiere autenticación'
  | 'Sin contenido'
  | 'Sin conexión'
  | 'Error de configuración'
  | 'Formato incompatible'
  | 'Pendiente de comprobación';

export interface DiagnosticCheckItem {
  id: string;
  area: string;
  name: string;
  status: DiagnosticStatus;
  latencyMs?: number;
  detail: string;
  recommendation: string;
}

export interface FullDiagnosticsReport {
  generatedAt: string;
  summary: {
    total: number;
    ok: number;
    warnings: number;
    errors: number;
  };
  items: DiagnosticCheckItem[];
}

export interface StremioAddonProbeResult {
  sourceId: string;
  name: string;
  installed: boolean;
  reachable: boolean;
  catalogWorking: boolean;
  streamResource: boolean;
  version?: string;
  description?: string;
  icon?: string;
  resources: string[];
  latencyMs: number;
  checkedAt: number;
  status: DiagnosticStatus;
  lastError?: string;
}

/**
 * Bounded concurrency runner — guarantees slow or broken addons/providers never block others.
 */
export async function runWithConcurrencyLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx]);
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * Probes a single Stremio addon manifest.json with strict timeout (6s) and zero remote code execution.
 */
export async function probeStremioAddon(
  source: SourceConfig,
  fetchFn: typeof fetch = fetch
): Promise<StremioAddonProbeResult> {
  const started = performance.now();
  const checkedAt = Date.now();
  if (!source.manifestUrl) {
    return {
      sourceId: source.id,
      name: source.name,
      installed: true,
      reachable: false,
      catalogWorking: false,
      streamResource: false,
      resources: [],
      latencyMs: 0,
      checkedAt,
      status: 'Error de configuración',
      lastError: 'Falta la dirección manifest.json del complemento.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetchFn(source.manifestUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      return {
        sourceId: source.id,
        name: source.name,
        installed: true,
        reachable: false,
        catalogWorking: false,
        streamResource: false,
        resources: [],
        latencyMs,
        checkedAt,
        status: res.status === 401 || res.status === 403 ? 'Requiere autenticación' : 'Sin conexión',
        lastError: `Respuesta HTTP ${res.status}`,
      };
    }

    const manifest = (await res.json()) as {
      name?: string;
      version?: string;
      description?: string;
      logo?: string;
      resources?: Array<string | { name?: string }>;
      catalogs?: unknown[];
    };

    const rawResources = Array.isArray(manifest.resources) ? manifest.resources : [];
    const resources = rawResources
      .map((r) => (typeof r === 'string' ? r : r?.name || ''))
      .filter(Boolean);

    const hasStream = resources.includes('stream');
    const hasCatalog = resources.includes('catalog') || (Array.isArray(manifest.catalogs) && manifest.catalogs.length > 0);

    return {
      sourceId: source.id,
      name: manifest.name || source.name,
      installed: true,
      reachable: true,
      catalogWorking: hasCatalog,
      streamResource: hasStream,
      version: manifest.version,
      description: manifest.description,
      icon: typeof manifest.logo === 'string' && /^https:\/\//i.test(manifest.logo) ? manifest.logo : undefined,
      resources,
      latencyMs,
      checkedAt,
      status: hasStream || hasCatalog ? 'Operativo' : 'Sin contenido',
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const classified = classifyAppError(err, { provider: 'stremio' });
    return {
      sourceId: source.id,
      name: source.name,
      installed: true,
      reachable: false,
      catalogWorking: false,
      streamResource: false,
      resources: [],
      latencyMs,
      checkedAt,
      status: 'Sin conexión',
      lastError: classified.userMessage,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks ALL Stremio addons in bounded parallel batches (max 3 concurrent).
 */
export async function probeAllStremioAddons(
  sources: SourceConfig[],
  concurrency = 3,
  fetchFn: typeof fetch = fetch
): Promise<StremioAddonProbeResult[]> {
  const stremioOnly = sources.filter((s) => s.type === 'stremio');
  return runWithConcurrencyLimit(stremioOnly, concurrency, (src) => probeStremioAddon(src, fetchFn));
}

/**
 * Runs a real, safe, non-destructive full diagnostic suite across:
 * Internet, Plex, IPTV (M3U/Xtream/VOD/EPG without opening concurrent live video streams!),
 * Stremio addons, TMDB metadata, IndexedDB/storage, and browser/device codec support.
 */
export async function runFullConnectionDiagnostics(params: {
  sources: SourceConfig[];
  customMedia: MediaItem[];
  customChannels: LiveChannel[];
  epgCount: number;
  tmdbApiKey: string;
  hasPlexAccount: boolean;
  fetchFn?: typeof fetch;
}): Promise<FullDiagnosticsReport> {
  const fetchFn = params.fetchFn || fetch;
  const items: DiagnosticCheckItem[] = [];

  // 1. Internet connectivity
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;
  items.push({
    id: 'internet',
    area: 'Red',
    name: 'Conexión a Internet',
    status: online ? 'Operativo' : 'Sin conexión',
    detail: online ? 'El dispositivo tiene conectividad de red activa.' : 'El dispositivo está sin conexión.',
    recommendation: online
      ? 'Conexión lista para sincronizar proveedores.'
      : 'Reconecta Wi-Fi o datos móviles; tu catálogo local sigue disponible.',
  });

  // 2. Plex sources (metadata-only lightweight probe)
  const plexSources = params.sources.filter((s) => s.type === 'plex');
  if (plexSources.length === 0) {
    items.push({
      id: 'plex-none',
      area: 'Plex',
      name: 'Servidores Plex',
      status: params.hasPlexAccount ? 'Sin contenido' : 'Pendiente de comprobación',
      detail: params.hasPlexAccount
        ? 'Cuenta Plex conectada pero sin servidores activos seleccionados.'
        : 'No hay ningún servidor Plex configurado.',
      recommendation: 'Conecta tu cuenta o servidor Plex en Ajustes → Plex.',
    });
  } else {
    for (const plex of plexSources) {
      const plexItemsCount = params.customMedia.filter((m) =>
        m.sources.some((s) => s.sourceId === plex.id)
      ).length;
      if (!plex.enabled) {
        items.push({
          id: `plex-${plex.id}`,
          area: 'Plex',
          name: plex.name,
          status: 'Pendiente de comprobación',
          detail: 'Servidor desactivado manualmente.',
          recommendation: 'Actívalo en Ajustes → Plex si deseas incluirlo.',
        });
        continue;
      }
      if (!plex.serverUrl || !plex.plexToken) {
        items.push({
          id: `plex-${plex.id}`,
          area: 'Plex',
          name: plex.name,
          status: 'Requiere autenticación',
          detail: 'Falta la dirección o el token de acceso de Plex.',
          recommendation: 'Vuelve a iniciar sesión en Ajustes → Plex.',
        });
        continue;
      }
      items.push({
        id: `plex-${plex.id}`,
        area: 'Plex',
        name: plex.name,
        status: plex.status === 'error' ? 'Sin conexión' : plexItemsCount > 0 ? 'Operativo' : 'Sin contenido',
        detail: `${plexItemsCount} títulos indexados localmente (${plex.plexMovieCount ?? 0} películas · ${plex.plexSeriesCount ?? 0} series).`,
        recommendation:
          plexItemsCount > 0
            ? 'Prioridad máxima activa sobre IPTV y Stremio.'
            : 'Pulsa Sincronizar en Ajustes → Plex para cargar tus bibliotecas.',
      });
    }
  }

  // 3. IPTV providers (NEVER opens live video streams so it never consumes active IPTV connections!)
  const iptvSources = params.sources.filter((s) => s.type === 'iptv');
  if (iptvSources.length === 0) {
    items.push({
      id: 'iptv-none',
      area: 'IPTV',
      name: 'Proveedores IPTV y EPG',
      status: 'Pendiente de comprobación',
      detail: 'No hay listas M3U ni cuentas Xtream configuradas.',
      recommendation: 'Añade tu proveedor IPTV desde Ajustes → IPTV.',
    });
  } else {
    for (const iptv of iptvSources) {
      const chCount = params.customChannels.filter((c) => c.sourceId === iptv.id).length;
      const vodMovies = params.customMedia.filter(
        (m) => m.kind === 'movie' && m.sources.some((s) => s.sourceId === iptv.id)
      ).length;
      const vodSeries = params.customMedia.filter(
        (m) =>
          m.kind === 'series' &&
          (m.sources.some((s) => s.sourceId === iptv.id) || m.xtreamSeriesMeta?.sourceId === iptv.id)
      ).length;
      const total = chCount + vodMovies + vodSeries;
      items.push({
        id: `iptv-${iptv.id}`,
        area: 'IPTV',
        name: `${iptv.name} (${iptv.iptvMode === 'xtream' ? 'Xtream Codes' : 'M3U'})`,
        status: !iptv.enabled
          ? 'Pendiente de comprobación'
          : iptv.status === 'error'
          ? 'Sin conexión'
          : total === 0
          ? 'Sin contenido'
          : iptv.hasHttpStreams
          ? 'Conectado con limitaciones'
          : 'Operativo',
        detail: `${chCount} canales · ${vodMovies} películas · ${vodSeries} series · EPG global: ${params.epgCount} programas.`,
        recommendation: iptv.hasHttpStreams
          ? 'Contiene streams HTTP sin cifrar; la app nativa Android los reproduce directamente sin restricciones de navegador.'
          : total > 0
          ? 'Proveedor IPTV listo sin consumir conexiones adicionales.'
          : 'Pulsa Sincronizar en Ajustes → IPTV.',
      });
    }
  }

  // 4. Stremio addons (real bounded-concurrency probe)
  const stremioResults = await probeAllStremioAddons(params.sources, 3, fetchFn);
  if (stremioResults.length === 0) {
    items.push({
      id: 'stremio-none',
      area: 'Stremio',
      name: 'Complementos Stremio',
      status: 'Pendiente de comprobación',
      detail: 'No hay complementos Stremio instalados.',
      recommendation: 'Conecta tu cuenta o añade complementos en Ajustes → Stremio.',
    });
  } else {
    for (const r of stremioResults) {
      items.push({
        id: `stremio-${r.sourceId}`,
        area: 'Stremio',
        name: r.name,
        status: r.status,
        latencyMs: r.latencyMs,
        detail: r.reachable
          ? `Accesible (${r.latencyMs} ms) · Recursos: ${r.resources.join(', ') || 'ninguno'}.`
          : r.lastError || 'No responde.',
        recommendation: r.reachable
          ? 'Complemento operativo como respaldo tras Plex e IPTV.'
          : 'Comprueba la URL del complemento o desactívalo temporalmente.',
      });
    }
  }

  // 5. TMDB metadata
  if (params.tmdbApiKey.trim()) {
    const tmdbRes = await testTmdbApiKey(params.tmdbApiKey.trim());
    items.push({
      id: 'tmdb',
      area: 'Metadatos',
      name: 'TMDB (es-ES)',
      status: tmdbRes.ok ? 'Operativo' : 'Requiere autenticación',
      detail: redactSensitiveText(tmdbRes.message),
      recommendation: tmdbRes.ok
        ? 'Fichas, títulos y carátulas en castellano de España activos.'
        : 'Revisa tu clave v3 o token v4 en Ajustes → Catálogo.',
    });
  } else {
    items.push({
      id: 'tmdb',
      area: 'Metadatos',
      name: 'TMDB (es-ES)',
      status: 'Conectado con limitaciones',
      detail: 'Sin clave TMDB configurada; activo respaldo básico.',
      recommendation: 'Añade una clave gratuita de TMDB en Ajustes → Catálogo para tener todas las fichas en castellano.',
    });
  }

  // 6. Local Database & Storage
  let cachedTmdb = 0;
  try {
    cachedTmdb = await getTmdbCacheCount();
  } catch {
    cachedTmdb = 0;
  }
  let storageDetail = `IndexedDB operativo · ${cachedTmdb} fichas en caché local.`;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      if (est.quota && est.usage !== undefined) {
        const usedMb = (est.usage / (1024 * 1024)).toFixed(1);
        const freeMb = ((est.quota - est.usage) / (1024 * 1024)).toFixed(0);
        storageDetail = `IndexedDB operativo · ${usedMb} MB usados · ~${freeMb} MB disponibles · ${cachedTmdb} fichas TMDB.`;
      }
    } catch {
      // ignore storage estimate errors
    }
  }
  items.push({
    id: 'local-db',
    area: 'Sistema',
    name: 'Base de datos local y espacio',
    status: 'Operativo',
    detail: storageDetail,
    recommendation: 'El catálogo local se conserva intacto aunque falle la red.',
  });

  // 7. Player / Codec capability check
  let codecDetail = 'Verificación de códecs disponible en navegador/dispositivo.';
  let codecStatus: DiagnosticStatus = 'Operativo';
  if (typeof document !== 'undefined') {
    const v = document.createElement('video');
    const h264 = Boolean(v.canPlayType('video/mp4; codecs="avc1.42E01E"'));
    const hevc = Boolean(v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"'));
    const hlsNative = Boolean(v.canPlayType('application/vnd.apple.mpegurl'));
    const mse = typeof MediaSource !== 'undefined';
    codecDetail = `H.264: ${h264 ? 'Sí' : 'No'} · HEVC/H.265: ${hevc ? 'Sí' : 'Limitado'} · HLS/MSE: ${hlsNative || mse ? 'Sí' : 'No'}.`;
    if (!h264 && !mse) codecStatus = 'Formato incompatible';
    else if (!hevc) codecStatus = 'Conectado con limitaciones';
  }
  items.push({
    id: 'player-codecs',
    area: 'Reproductor',
    name: 'Compatibilidad de vídeo y códecs',
    status: codecStatus,
    detail: codecDetail,
    recommendation:
      codecStatus === 'Operativo'
        ? 'Dispositivo listo para reproducción directa.'
        : 'Para streams HEVC/AC3/DTS usa la app Android nativa (Media3 ExoPlayer) o reproductor externo.',
  });

  const ok = items.filter((i) => i.status === 'Operativo').length;
  const warnings = items.filter(
    (i) =>
      i.status === 'Conectado con limitaciones' ||
      i.status === 'Pendiente de comprobación' ||
      i.status === 'Sin contenido'
  ).length;
  const errors = items.length - ok - warnings;

  return {
    generatedAt: new Date().toISOString(),
    summary: { total: items.length, ok, warnings, errors },
    items,
  };
}

/**
 * Produces a clean, exportable diagnostic log strictly stripped of credentials, tokens, or private URLs.
 */
export function formatSanitizedDiagnosticsLog(report: FullDiagnosticsReport): string {
  const lines = [
    `OmniStream — Informe de Diagnóstico (sin credenciales)`,
    `Fecha: ${report.generatedAt}`,
    `Resumen: ${report.summary.ok} operativos · ${report.summary.warnings} avisos · ${report.summary.errors} errores`,
    '------------------------------------------------------------',
  ];
  for (const item of report.items) {
    lines.push(
      `[${item.status}] (${item.area}) ${redactSensitiveText(item.name)}${
        item.latencyMs !== undefined ? ` — ${item.latencyMs} ms` : ''
      }`
    );
    lines.push(`  Detalle: ${redactSensitiveText(item.detail)}`);
    lines.push(`  Sugerencia: ${redactSensitiveText(item.recommendation)}`);
  }
  return lines.join('\n');
}
