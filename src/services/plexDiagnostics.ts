/**
 * Plex Local Diagnostics, Set-Difference Auditor, "Localizar título",
 * and Strictly Anonymized Report Exporter.
 *
 * Security guarantee:
 * - Never includes X-Plex-Token, authToken, passwords, private URLs/IPs,
 *   email addresses, or personal watch history in any exported report.
 */

import type {
  MediaItem,
  PlexLibraryDiagnostic,
  PlexServerSyncReport,
} from '../types/media';
import { classifyCastilianLanguage, decidePlayback } from './playbackDecisionEngine';
import { redactSensitiveText } from './errorClassifier';

export interface PlexLibraryAuditRow {
  serverId: string;
  serverName: string;
  machineIdentifier: string;
  sectionKey: string;
  sectionTitle: string;
  unit: PlexLibraryDiagnostic['unit'];
  owned: boolean;
  serverReachable: boolean;
  selected: boolean;
  status: PlexLibraryDiagnostic['status'];
  reportedTotal?: number;
  receivedRaw: number;
  uniqueKeys: number;
  pageDuplicates: number;
  discardedCount: number;
  savedCount: number;
  linkedToCardsCount: number;
  visibleUnfilteredCount: number;
  hiddenByFilters: Record<string, number>;
  pendingCount: number;
  errorsCount: number;
  /** Set difference: keys received from Plex but missing from mappedKeys */
  lostAtMappingKeys: string[];
  /** Set difference: mappedKeys missing from savedKeys */
  lostAtStorageKeys: string[];
  /** Set difference: savedKeys missing from unified catalog cards */
  lostAtUnificationKeys: string[];
  /** Set difference: keys present in saved local DB that were NOT received in last complete sync */
  staleLocalKeys: string[];
}

export interface TitlePipelineTrace {
  query: string;
  matchedTitle?: string;
  compositeKey?: string;
  serverName?: string;
  sectionTitle?: string;
  stages: Array<{
    stage: 'plex_api' | 'mapping' | 'local_storage' | 'unification' | 'filters' | 'visible_catalog';
    label: string;
    present: boolean;
    detail: string;
  }>;
  lastPresentStage: string;
  diagnosis: string;
}

function normalizeQuery(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Computes true set differences (not just raw counts) for every server & library
 * across: Plex API received -> mapped -> saved local -> linked unified cards -> visible after filters.
 */
export function computePlexLibraryAudit(params: {
  reports: PlexServerSyncReport[];
  savedCustomMedia: MediaItem[];
  unifiedAllMedia: MediaItem[];
  activeFilters?: {
    hideWatched?: boolean;
    watchedIds?: Set<string>;
    onlyCastilianConfirmed?: boolean;
    onlyPlayable?: boolean;
  };
}): PlexLibraryAuditRow[] {
  const { reports, savedCustomMedia, unifiedAllMedia, activeFilters } = params;
  const rows: PlexLibraryAuditRow[] = [];

  for (const srv of reports) {
    for (const lib of srv.libraries) {
      const receivedSet = new Set(lib.receivedKeys || []);
      const mappedSet = new Set(lib.mappedKeys || []);

      // Actual items currently persisted locally for this account + machine + section
      const localItems = savedCustomMedia.filter((m) => {
        const matchesMachine =
          m.plexMachineId === lib.machineIdentifier ||
          m.sources.some((s) => s.plexMachineId === lib.machineIdentifier || s.sourceId === lib.serverId);
        if (!matchesMachine) return false;
        if (m.plexAccountScope && lib.accountScope && m.plexAccountScope !== lib.accountScope) return false;
        const sec = m.plexSectionKey || m.sources.find((s) => s.plexSectionKey)?.plexSectionKey;
        return sec === lib.sectionKey;
      });
      const savedSet = new Set(localItems.map((m) => m.plexCompositeKey || m.id));

      // Unified cards that carry at least one source from this server+section
      const linkedCards = unifiedAllMedia.filter((card) =>
        card.sources.some(
          (s) =>
            s.sourceType === 'plex' &&
            (s.plexMachineId === lib.machineIdentifier || s.sourceId === lib.serverId) &&
            (!s.plexSectionKey || s.plexSectionKey === lib.sectionKey) &&
            (!s.plexAccountScope || !lib.accountScope || s.plexAccountScope === lib.accountScope)
        )
      );
      const linkedKeySet = new Set<string>();
      for (const card of linkedCards) {
        for (const src of card.sources) {
          if (
            src.sourceType === 'plex' &&
            (src.plexMachineId === lib.machineIdentifier || src.sourceId === lib.serverId) &&
            (!src.plexSectionKey || src.plexSectionKey === lib.sectionKey)
          ) {
            if (src.plexAccountScope && src.plexMachineId && src.plexRatingKey) {
              linkedKeySet.add(`${src.plexAccountScope}::${src.plexMachineId}::${src.plexRatingKey}`);
            } else if (card.plexCompositeKey) {
              linkedKeySet.add(card.plexCompositeKey);
            }
          }
        }
      }

      // Compute exact hidden-by-filter breakdown without altering catalog
      const hiddenByFilters: Record<string, number> = {};
      if (activeFilters?.hideWatched && activeFilters.watchedIds) {
        const hiddenWatched = linkedCards.filter((c) => activeFilters.watchedIds!.has(c.id)).length;
        if (hiddenWatched > 0) hiddenByFilters['Ocultar vistos'] = hiddenWatched;
      }
      if (activeFilters?.onlyCastilianConfirmed) {
        const unconfirmed = linkedCards.filter((c) => {
          const plexSources = c.sources.filter((s) => s.sourceType === 'plex');
          return !plexSources.some((s) => classifyCastilianLanguage(s).isConfirmedCastilian);
        }).length;
        if (unconfirmed > 0) hiddenByFilters['Solo castellano confirmado'] = unconfirmed;
      }
      if (activeFilters?.onlyPlayable) {
        const unplayable = linkedCards.filter((c) => {
          const decision = decidePlayback(c.sources, { itemTitle: c.title, iptvGroup: c.iptvGroup });
          return !decision.recommended;
        }).length;
        if (unplayable > 0) hiddenByFilters['Solo reproducibles'] = unplayable;
      }

      const lostAtMappingKeys = [...receivedSet].filter((k) => !mappedSet.has(k));
      const lostAtStorageKeys = [...mappedSet].filter((k) => !savedSet.has(k));
      const lostAtUnificationKeys = [...savedSet].filter((k) => !linkedKeySet.has(k));
      const staleLocalKeys =
        !lib.incomplete && lib.status === 'ok'
          ? [...savedSet].filter((k) => !receivedSet.has(k))
          : [];

      const pendingLanguageOrTrack = localItems.filter((m) =>
        m.sources.some(
          (s) =>
            s.sourceType === 'plex' &&
            (s.tracksPendingHydration ||
              classifyCastilianLanguage(s).status === 'ambiguous_spanish' ||
              classifyCastilianLanguage(s).status === 'unknown')
        )
      ).length;

      rows.push({
        serverId: lib.serverId,
        serverName: lib.serverName,
        machineIdentifier: lib.machineIdentifier,
        sectionKey: lib.sectionKey,
        sectionTitle: lib.sectionTitle,
        unit: lib.unit,
        owned: lib.owned,
        serverReachable: lib.serverReachable,
        selected: lib.selected,
        status: lib.status,
        reportedTotal: lib.reportedTotal,
        receivedRaw: lib.receivedRaw,
        uniqueKeys: lib.uniqueKeysCount,
        pageDuplicates: lib.pageDuplicates,
        discardedCount: lib.discarded.length,
        savedCount: localItems.length,
        linkedToCardsCount: linkedCards.length,
        visibleUnfilteredCount: linkedCards.length,
        hiddenByFilters,
        pendingCount: Math.max(lib.pendingCount, pendingLanguageOrTrack),
        errorsCount: lib.errors.length,
        lostAtMappingKeys,
        lostAtStorageKeys,
        lostAtUnificationKeys,
        staleLocalKeys,
      });
    }
  }

  return rows;
}

/**
 * "Diagnóstico > Localizar título":
 * Searches a title locally across every stage of the Plex pipeline to reveal the
 * exact last stage where it appeared and why it might be hidden or pending.
 */
export function locateTitleAcrossPipeline(params: {
  query: string;
  reports: PlexServerSyncReport[];
  savedCustomMedia: MediaItem[];
  unifiedAllMedia: MediaItem[];
  activeFilters?: {
    hideWatched?: boolean;
    watchedIds?: Set<string>;
    onlyCastilianConfirmed?: boolean;
    onlyAvailable?: boolean;
  };
}): TitlePipelineTrace {
  const cleanQuery = params.query.trim();
  const normQ = normalizeQuery(cleanQuery);

  if (!normQ) {
    return {
      query: cleanQuery,
      stages: [],
      lastPresentStage: 'Ninguno',
      diagnosis: 'Introduce un título para rastrearlo localmente en el flujo de Plex.',
    };
  }

  // 1. Search raw received keys/titles from Plex diagnostics
  let apiMatch: { key: string; title: string; lib: PlexLibraryDiagnostic } | undefined;
  let discardedMatch: { title: string; reason: string; lib: PlexLibraryDiagnostic } | undefined;

  for (const srv of params.reports) {
    for (const lib of srv.libraries) {
      if (lib.receivedTitlesByKey) {
        for (const [k, t] of Object.entries(lib.receivedTitlesByKey)) {
          if (normalizeQuery(t).includes(normQ)) {
            apiMatch = { key: k, title: t, lib };
            break;
          }
        }
      }
      if (!discardedMatch) {
        const disc = lib.discarded.find(
          (d) => (d.title && normalizeQuery(d.title).includes(normQ)) || normalizeQuery(d.key).includes(normQ)
        );
        if (disc) discardedMatch = { title: disc.title || disc.key, reason: disc.reason, lib };
      }
      if (apiMatch) break;
    }
    if (apiMatch) break;
  }

  // 2. Search saved local storage
  const savedMatch = params.savedCustomMedia.find(
    (m) =>
      (apiMatch && m.plexCompositeKey === apiMatch.key) ||
      normalizeQuery(m.title).includes(normQ) ||
      (m.originalTitle && normalizeQuery(m.originalTitle).includes(normQ))
  );

  // 3. Search unified catalog cards
  const unifiedMatch = params.unifiedAllMedia.find(
    (m) =>
      (savedMatch &&
        (m.id === savedMatch.id ||
          (savedMatch.plexCompositeKey && m.plexCompositeKey === savedMatch.plexCompositeKey) ||
          m.sources.some((s) => savedMatch.plexRatingKey && s.plexRatingKey === savedMatch.plexRatingKey))) ||
      normalizeQuery(m.title).includes(normQ) ||
      (m.originalTitle && normalizeQuery(m.originalTitle).includes(normQ))
  );

  const inPlexApi = Boolean(apiMatch || savedMatch?.plexCompositeKey);
  const inMapping = Boolean(
    (apiMatch && apiMatch.lib.mappedKeys.includes(apiMatch.key)) || savedMatch
  );
  const inStorage = Boolean(savedMatch);
  const inUnification = Boolean(unifiedMatch);

  // Check active UI filters on unifiedMatch
  const blockingFilters: string[] = [];
  if (unifiedMatch && params.activeFilters) {
    if (params.activeFilters.hideWatched && params.activeFilters.watchedIds?.has(unifiedMatch.id)) {
      blockingFilters.push('Oculto por el filtro «Ocultar vistos en Inicio»');
    }
    if (params.activeFilters.onlyAvailable && unifiedMatch.sources.length === 0) {
      blockingFilters.push('Oculto por «Solo contenido disponible» (sin fuentes adjuntas)');
    }
    if (params.activeFilters.onlyCastilianConfirmed) {
      const hasCast = unifiedMatch.sources.some(
        (s) => classifyCastilianLanguage(s).isConfirmedCastilian
      );
      if (!hasCast) {
        blockingFilters.push(
          'Oculto en vista «Castellano confirmado» (pista pendiente de verificar o idioma no confirmado; visible en «Plex · Biblioteca completa → Todo el catálogo»)'
        );
      }
    }
  }

  const visibleAfterFilters = inUnification && blockingFilters.length === 0;

  const stages: TitlePipelineTrace['stages'] = [
    {
      stage: 'plex_api',
      label: '1. Recepción API Plex',
      present: inPlexApi,
      detail: apiMatch
        ? `Recibido en «${apiMatch.lib.sectionTitle}» (${apiMatch.lib.serverName}).`
        : discardedMatch
        ? `Recibido pero descartado: ${discardedMatch.reason}.`
        : savedMatch
        ? 'Presente en caché local de sincronización anterior.'
        : 'No aparece en el inventario recibido de las bibliotecas seleccionadas.',
    },
    {
      stage: 'mapping',
      label: '2. Conversor y metadatos',
      present: inMapping,
      detail: inMapping
        ? 'Convertido correctamente a ficha local con versiones Media/Part.'
        : discardedMatch
        ? `Descartado al convertir: ${discardedMatch.reason}.`
        : 'No llegó a la fase de conversión.',
    },
    {
      stage: 'local_storage',
      label: '3. Base de datos local',
      present: inStorage,
      detail: savedMatch
        ? `Guardado localmente (${savedMatch.sources.length} fuente(s), sección «${savedMatch.plexSectionTitle || 'Plex'}»).`
        : 'No guardado en la base local (comprueba si la biblioteca está desmarcada o incompleta).',
    },
    {
      stage: 'unification',
      label: '4. Unificación de catálogo',
      present: inUnification,
      detail: unifiedMatch
        ? `Vinculado a la ficha «${unifiedMatch.title}» (${unifiedMatch.sources.length} fuente(s) totales).`
        : 'No enlazado al catálogo unificado.',
    },
    {
      stage: 'filters',
      label: '5. Filtros de vista e idioma',
      present: visibleAfterFilters,
      detail:
        blockingFilters.length > 0
          ? blockingFilters.join(' · ')
          : inUnification
          ? 'Ningún filtro activo bloquea este título.'
          : 'Sin ficha unificada que evaluar.',
    },
    {
      stage: 'visible_catalog',
      label: '6. Listado visible',
      present: visibleAfterFilters,
      detail: visibleAfterFilters
        ? 'Visible en Biblioteca y buscador.'
        : 'No visible en la vista filtrada actual.',
    },
  ];

  const lastPresent = [...stages].reverse().find((s) => s.present);
  let diagnosis = 'El título está presente y visible en todo el recorrido.';
  if (!inPlexApi && !discardedMatch) {
    diagnosis =
      'No aparece en las bibliotecas Plex sincronizadas. Verifica que su biblioteca esté marcada en Ajustes → Plex y pulsa «Revisar biblioteca».';
  } else if (discardedMatch) {
    diagnosis = `Se recibió desde Plex pero quedó pendiente de reparar: ${discardedMatch.reason}.`;
  } else if (!inStorage) {
    diagnosis = 'Llegó de Plex pero no se consolidó en caché local (posible sincronización incompleta).';
  } else if (!inUnification) {
    diagnosis = 'Está guardado localmente pero no vinculado al catálogo unificado (reconstruye el índice en Ajustes → Catálogo).';
  } else if (blockingFilters.length > 0) {
    diagnosis = blockingFilters.join(' · ');
  }

  return {
    query: cleanQuery,
    matchedTitle: unifiedMatch?.title || savedMatch?.title || apiMatch?.title || discardedMatch?.title,
    compositeKey: savedMatch?.plexCompositeKey || apiMatch?.key,
    serverName: apiMatch?.lib.serverName,
    sectionTitle: savedMatch?.plexSectionTitle || apiMatch?.lib.sectionTitle || discardedMatch?.lib.sectionTitle,
    stages,
    lastPresentStage: lastPresent ? lastPresent.label : 'Ninguno',
    diagnosis,
  };
}

/**
 * Exports a strictly anonymized Plex diagnostic report.
 * NEVER includes X-Plex-Token, authToken, server URLs, IPs, emails, usernames, or watch history.
 */
export function buildAnonymizedPlexReport(auditRows: PlexLibraryAuditRow[]): string {
  const serverIndexMap = new Map<string, string>();
  const getAnonServer = (machineId: string): string => {
    if (!serverIndexMap.has(machineId)) {
      serverIndexMap.set(machineId, `Servidor-${serverIndexMap.size + 1}`);
    }
    return serverIndexMap.get(machineId)!;
  };

  const lines: string[] = [
    'OmniStream — Diagnóstico Local de Catálogo Plex (Anonimizado)',
    `Fecha: ${new Date().toISOString()}`,
    'Privacidad: sin tokens, sin URLs privadas, sin correos ni historial personal.',
    '----------------------------------------------------------------------',
  ];

  if (auditRows.length === 0) {
    lines.push('Sin bibliotecas Plex analizadas todavía.');
    return lines.join('\n');
  }

  for (let i = 0; i < auditRows.length; i++) {
    const r = auditRows[i];
    const srvAlias = getAnonServer(r.machineIdentifier || r.serverId);
    lines.push(
      `[${r.status.toUpperCase()}] ${srvAlias} · Biblioteca #${i + 1} (${r.unit}) · ${r.owned ? 'Propia' : 'Compartida'} · ${r.selected ? 'Seleccionada' : 'No seleccionada'}`
    );
    lines.push(
      `  Total Plex: ${r.reportedTotal ?? 'n/d'} | Recibidos: ${r.receivedRaw} | Claves únicas: ${r.uniqueKeys} | Duplicados pág.: ${r.pageDuplicates}`
    );
    lines.push(
      `  Guardados: ${r.savedCount} | Vinculados: ${r.linkedToCardsCount} | Visibles sin filtros: ${r.visibleUnfilteredCount} | Pendientes: ${r.pendingCount} | Errores: ${r.errorsCount}`
    );
    lines.push(
      `  Dif. conjuntos -> Perdidos mapeo: ${r.lostAtMappingKeys.length} | Perdidos BD: ${r.lostAtStorageKeys.length} | Perdidos unión: ${r.lostAtUnificationKeys.length} | Obsoletos locales: ${r.staleLocalKeys.length}`
    );
    const filterEntries = Object.entries(r.hiddenByFilters);
    if (filterEntries.length > 0) {
      lines.push(
        `  Ocultos por filtros: ${filterEntries.map(([k, v]) => `${k}=${v}`).join(', ')}`
      );
    }
  }

  return redactSensitiveText(lines.join('\n'));
}
