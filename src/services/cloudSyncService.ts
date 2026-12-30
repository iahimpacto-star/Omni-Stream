import type {
  AppSettings,
  ChannelCustomization,
  FavoriteChannelList,
  GroupCustomization,
  MediaItem,
  PersistedState,
  PlexAccountState,
  SourceConfig,
  StremioAccountState,
  UserProfile,
  WatchProgress,
} from '../types/media';
import {
  decryptWithSyncKey,
  encryptWithSyncKey,
  getOrCreateDeviceId,
  loadNonExtractableKeyRecord,
  type EncryptedEnvelope,
} from './cryptoService';
import { getSupabaseClient } from './supabaseClient';

const MAX_CIPHERTEXT_BYTES = 2_000_000; // Safety headroom under 2 MB DB CHECK constraint

/**
 * Compact E2EE cloud payload.
 * Intentionally excludes heavy M3U channel lists, bulky IPTV VOD catalogs, and raw XMLTV EPG
 * (those stay strictly in local IndexedDB).
 */
export interface SyncedVaultPayload {
  schemaVersion: 1;
  syncedAt: number;
  settings: AppSettings;
  activeProfileId: string;
  profiles: UserProfile[];
  sources: SourceConfig[];
  /** Only lightweight Catálogo Propio entries (not IPTV VOD or Plex mirror lists) */
  ownCatalogMedia: MediaItem[];
  channelOrder: string[];
  groupOrder: string[];
  channelCustomizations: Record<string, ChannelCustomization>;
  groupCustomizations: Record<string, GroupCustomization>;
  favoriteChannelLists: FavoriteChannelList[];
  lastChannelId?: string;
  previousChannelId?: string;
  /** Connected Plex account tokens (encrypted inside AES-GCM-256 vault; NEVER passwords) */
  plexAccount?: PlexAccountState;
  /** Connected Stremio account authKey (encrypted inside AES-GCM-256 vault; NEVER passwords) */
  stremioAccount?: StremioAccountState;
}

export interface RemoteVaultRow {
  version: number;
  salt: string;
  iv: string;
  ciphertext: string;
  device_id: string;
  updated_at: string;
}

export type CloudPullResult =
  | { status: 'not_configured' }
  | { status: 'empty' }
  | { status: 'needs_passphrase'; remoteSalt: string; updatedAt: string }
  | { status: 'decrypted'; payload: SyncedVaultPayload; updatedAt: string; remoteSalt: string }
  | { status: 'error'; error: string };

/**
 * Builds the compact sync payload from current app state without uploading raw M3U/EPG caches.
 */
export function extractSyncableVault(state: PersistedState): SyncedVaultPayload {
  const ownCatalogMedia = (state.customMedia || [])
    .filter((item) => item.sources.some((s) => s.sourceType === 'catalog'))
    .slice(0, 300);

  return {
    schemaVersion: 1,
    syncedAt: Date.now(),
    settings: state.settings,
    activeProfileId: state.activeProfileId,
    profiles: state.profiles,
    sources: state.sources,
    ownCatalogMedia,
    channelOrder: state.channelOrder,
    groupOrder: state.groupOrder,
    channelCustomizations: state.channelCustomizations,
    groupCustomizations: state.groupCustomizations,
    favoriteChannelLists: state.favoriteChannelLists,
    lastChannelId: state.lastChannelId,
    previousChannelId: state.previousChannelId,
    plexAccount: state.plexAccount,
    stremioAccount: state.stremioAccount,
  };
}

/**
 * Smart conflict resolution for "Continuar viendo" progress maps:
 * Keeps the most advanced position on the same item/episode, or the most recent update
 * when the user moved to a newer episode.
 */
export function mergeContinueWatchingProgress(
  localProgress: Record<string, WatchProgress>,
  remoteProgress: Record<string, WatchProgress>
): Record<string, WatchProgress> {
  const merged: Record<string, WatchProgress> = { ...remoteProgress };

  for (const [mediaId, localEntry] of Object.entries(localProgress || {})) {
    const remoteEntry = merged[mediaId];
    if (!remoteEntry) {
      merged[mediaId] = localEntry;
      continue;
    }

    // If both entries refer to the same episode (or movie), keep the furthest playback point
    // (or completed status), falling back to latest timestamp.
    const sameEpisode = (localEntry.episodeId || '') === (remoteEntry.episodeId || '');
    if (sameEpisode) {
      if (localEntry.completed && !remoteEntry.completed) {
        merged[mediaId] = localEntry;
      } else if (remoteEntry.completed && !localEntry.completed) {
        merged[mediaId] = remoteEntry;
      } else if (localEntry.currentTimeSec > remoteEntry.currentTimeSec + 5) {
        merged[mediaId] = localEntry;
      } else if (remoteEntry.currentTimeSec > localEntry.currentTimeSec + 5) {
        merged[mediaId] = remoteEntry;
      } else {
        merged[mediaId] = localEntry.updatedAt >= remoteEntry.updatedAt ? localEntry : remoteEntry;
      }
    } else {
      // Different episodes: keep whichever was watched more recently
      merged[mediaId] = localEntry.updatedAt >= remoteEntry.updatedAt ? localEntry : remoteEntry;
    }
  }

  return merged;
}

/**
 * Merges decrypted remote vault state with local state, resolving Continue Watching
 * progress conflicts intelligently and preserving local IPTV/EPG IndexedDB caches.
 */
export function mergeRemoteVaultIntoLocal(
  localState: PersistedState,
  remote: SyncedVaultPayload
): PersistedState {
  const localProfileMap = new Map(localState.profiles.map((p) => [p.id, p]));

  const mergedProfiles: UserProfile[] = (remote.profiles || []).map((remoteProf) => {
    const localProf = localProfileMap.get(remoteProf.id);
    if (!localProf) return remoteProf;

    const mergedProgress = mergeContinueWatchingProgress(localProf.progress || {}, remoteProf.progress || {});
    const watchlistIds = Array.from(new Set([...(remoteProf.watchlistIds || []), ...(localProf.watchlistIds || [])]));
    const watchedMediaIds = Array.from(
      new Set([...(remoteProf.watchedMediaIds || []), ...(localProf.watchedMediaIds || [])])
    );
    const watchedEpisodeIds = Array.from(
      new Set([...(remoteProf.watchedEpisodeIds || []), ...(localProf.watchedEpisodeIds || [])])
    );

    // Merge history chronologically, deduplicating by mediaId+episodeId
    const historyMap = new Map<string, { mediaId: string; episodeId?: string; watchedAt: number }>();
    for (const h of [...(remoteProf.history || []), ...(localProf.history || [])]) {
      const key = `${h.mediaId}::${h.episodeId || ''}`;
      const prev = historyMap.get(key);
      if (!prev || h.watchedAt > prev.watchedAt) historyMap.set(key, h);
    }
    const history = Array.from(historyMap.values())
      .sort((a, b) => b.watchedAt - a.watchedAt)
      .slice(0, 60);

    return {
      ...remoteProf,
      watchlistIds,
      watchedMediaIds,
      watchedEpisodeIds,
      progress: mergedProgress,
      history,
    };
  });

  // Preserve any non-catalog local media (e.g. synced Plex/IPTV VOD in local IndexedDB)
  const localNonCatalogMedia = (localState.customMedia || []).filter(
    (m) => !m.sources.some((s) => s.sourceType === 'catalog')
  );
  const combinedCustomMedia = [...(remote.ownCatalogMedia || []), ...localNonCatalogMedia];

  return {
    ...localState,
    settings: { ...localState.settings, ...remote.settings },
    activeProfileId:
      mergedProfiles.some((p) => p.id === remote.activeProfileId)
        ? remote.activeProfileId
        : mergedProfiles[0]?.id || localState.activeProfileId,
    profiles: mergedProfiles.length > 0 ? mergedProfiles : localState.profiles,
    sources: Array.isArray(remote.sources) ? remote.sources : localState.sources,
    customMedia: combinedCustomMedia,
    channelOrder: Array.isArray(remote.channelOrder) ? remote.channelOrder : localState.channelOrder,
    groupOrder: Array.isArray(remote.groupOrder) ? remote.groupOrder : localState.groupOrder,
    channelCustomizations: remote.channelCustomizations || localState.channelCustomizations,
    groupCustomizations: remote.groupCustomizations || localState.groupCustomizations,
    favoriteChannelLists: Array.isArray(remote.favoriteChannelLists)
      ? remote.favoriteChannelLists
      : localState.favoriteChannelLists,
    lastChannelId: remote.lastChannelId || localState.lastChannelId,
    previousChannelId: remote.previousChannelId || localState.previousChannelId,
    plexAccount: remote.plexAccount ?? localState.plexAccount,
    stremioAccount: remote.stremioAccount ?? localState.stremioAccount,
  };
}

/**
 * Strips all credentials, API keys and tokens for "Backup sin credenciales (solo diseño y orden)".
 */
export function buildCredentialFreeBackup(state: PersistedState): Record<string, unknown> {
  const sanitizedSources = (state.sources || []).map((s) => ({
    id: s.id,
    type: s.type,
    name: s.name,
    enabled: s.enabled,
    createdAt: s.createdAt,
    iptvMode: s.iptvMode,
    epgOffsetHours: s.epgOffsetHours,
    activeInGuide: s.activeInGuide,
    catalogMode: s.catalogMode,
    // Credentials explicitly omitted: serverUrl, plexToken, manifestUrl, m3uUrl, xtreamServer, xtreamUser, xtreamPass, epgUrl, webdavUrl
  }));

  return {
    format: 'omnistream-layout-only-backup',
    version: state.version,
    exportedAt: new Date().toISOString(),
    credentialsStripped: true,
    settings: {
      ...state.settings,
      tmdbApiKey: '',
      corsProxyUrl: '',
    },
    activeProfileId: state.activeProfileId,
    profiles: state.profiles,
    sources: sanitizedSources,
    customMedia: [],
    customChannels: [],
    customEpg: [],
    channelOrder: state.channelOrder,
    groupOrder: state.groupOrder,
    channelCustomizations: state.channelCustomizations,
    groupCustomizations: state.groupCustomizations,
    favoriteChannelLists: state.favoriteChannelLists,
    lastChannelId: state.lastChannelId,
    previousChannelId: state.previousChannelId,
    // Explicitly omit plexAccount and stremioAccount tokens in layout-only backups
  };
}

export async function fetchRemoteEncryptedRow(userId: string): Promise<RemoteVaultRow | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const { data, error } = await supabase
    .from('user_encrypted_state')
    .select('version, salt, iv, ciphertext, device_id, updated_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'No se pudo consultar el estado cifrado en Supabase.');
  }
  return (data as RemoteVaultRow | null) || null;
}

export async function pullEncryptedCloudState(userId: string): Promise<CloudPullResult> {
  const supabase = getSupabaseClient();
  if (!supabase) return { status: 'not_configured' };

  try {
    const row = await fetchRemoteEncryptedRow(userId);
    if (!row) return { status: 'empty' };

    const keyRecord = await loadNonExtractableKeyRecord(userId);
    if (!keyRecord?.key) {
      return {
        status: 'needs_passphrase',
        remoteSalt: row.salt,
        updatedAt: row.updated_at,
      };
    }

    const envelope: EncryptedEnvelope = {
      version: 1,
      salt: row.salt,
      iv: row.iv,
      ciphertext: row.ciphertext,
      updated_at: row.updated_at,
      device_id: row.device_id,
    };

    try {
      const decrypted = await decryptWithSyncKey<SyncedVaultPayload>(envelope, keyRecord.key);
      return {
        status: 'decrypted',
        payload: decrypted,
        updatedAt: row.updated_at,
        remoteSalt: row.salt,
      };
    } catch {
      // Stored key could not decrypt (e.g. passphrase was rotated on another device)
      return {
        status: 'needs_passphrase',
        remoteSalt: row.salt,
        updatedAt: row.updated_at,
      };
    }
  } catch (err) {
    return {
      status: 'error',
      error: err instanceof Error ? err.message : 'Error descargando estado cifrado.',
    };
  }
}

export async function pushEncryptedCloudState(
  userId: string,
  localState: PersistedState
): Promise<{ ok: boolean; updatedAt?: string; error?: string }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { ok: false, error: 'Supabase no está configurado.' };

  const keyRecord = await loadNonExtractableKeyRecord(userId);
  if (!keyRecord?.key) {
    return { ok: false, error: 'Configura tu frase maestra E2EE antes de sincronizar.' };
  }

  try {
    const vaultPayload = extractSyncableVault(localState);
    const deviceId = getOrCreateDeviceId();
    const envelope = await encryptWithSyncKey(vaultPayload, keyRecord.key, keyRecord.salt, deviceId);

    const byteLength = new TextEncoder().encode(envelope.ciphertext).byteLength;
    if (byteLength > MAX_CIPHERTEXT_BYTES) {
      return {
        ok: false,
        error: `El estado cifrado (${(byteLength / (1024 * 1024)).toFixed(2)} MB) supera el límite de 2 MB.`,
      };
    }

    const { error } = await supabase.from('user_encrypted_state').upsert(
      {
        user_id: userId,
        version: envelope.version,
        salt: envelope.salt,
        iv: envelope.iv,
        ciphertext: envelope.ciphertext,
        device_id: envelope.device_id,
        updated_at: envelope.updated_at,
      },
      { onConflict: 'user_id' }
    );

    if (error) {
      return { ok: false, error: error.message || 'Error guardando estado cifrado en la nube.' };
    }

    return { ok: true, updatedAt: envelope.updated_at };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Error cifrando y subiendo estado.',
    };
  }
}
