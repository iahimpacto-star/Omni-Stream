import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import {
  clearStoredE2eeKey,
  loadNonExtractableKeyRecord,
  setupMasterPassphraseKey,
} from '../services/cryptoService';
import { clearCatalogDb } from '../services/catalogDb';
import {
  CAPACITOR_OAUTH_REDIRECT,
  getSupabaseClient,
  getSupabaseConfigStatus,
  isSupabaseConfigured,
  type SupabaseConfigStatus,
} from '../services/supabaseClient';
import {
  fetchRemoteEncryptedRow,
  pullEncryptedCloudState,
  pushEncryptedCloudState,
  type SyncedVaultPayload,
} from '../services/cloudSyncService';
import type { PersistedState } from '../types/media';

export type E2eeStatus = 'unconfigured' | 'needs_passphrase' | 'unlocked';
export type CloudSyncStatus = 'idle' | 'syncing' | 'synced' | 'error';

interface AuthContextValue {
  configStatus: SupabaseConfigStatus;
  loading: boolean;
  session: Session | null;
  user: User | null;
  /** True automatically when Supabase env vars are not configured so the app opens immediately in local mode */
  localPreviewActive: boolean;
  enterLocalPreview: () => void;
  // Auth actions
  signInWithEmail: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  signUpWithEmail: (email: string, password: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
  sendPasswordReset: (email: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
  signInWithGoogle: () => Promise<{ ok: boolean; error?: string }>;
  completeTvMagicLinkOtp: (tokenHash: string) => Promise<{ ok: boolean; error?: string }>;
  signOutSecure: (onResetMemoryState?: () => void) => Promise<void>;
  // E2EE & Sync state
  e2eeStatus: E2eeStatus;
  e2eeSalt?: string;
  remoteSalt?: string;
  cloudSyncStatus: CloudSyncStatus;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  configureOrUnlockE2ee: (
    passphrase: string,
    localState?: PersistedState
  ) => Promise<{ ok: boolean; pulledPayload?: SyncedVaultPayload; error?: string }>;
  syncNow: (localState: PersistedState) => Promise<{ ok: boolean; pulledPayload?: SyncedVaultPayload; error?: string }>;
  pullCloudVault: () => Promise<{ ok: boolean; payload?: SyncedVaultPayload; needsPassphrase?: boolean; error?: string }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const configStatus = getSupabaseConfigStatus();
  const configured = configStatus.configured;

  const [loading, setLoading] = useState<boolean>(configured);
  const [session, setSession] = useState<Session | null>(null);
  const [localPreviewActive, setLocalPreviewActive] = useState<boolean>(() => !configured);

  const [e2eeStatus, setE2eeStatus] = useState<E2eeStatus>('unconfigured');
  const [e2eeSalt, setE2eeSalt] = useState<string | undefined>(undefined);
  const [remoteSalt, setRemoteSalt] = useState<string | undefined>(undefined);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<CloudSyncStatus>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);

  const initializedRef = useRef(false);

  const refreshE2eeStatusForUser = useCallback(async (userId: string) => {
    const localKey = await loadNonExtractableKeyRecord(userId);
    if (localKey?.key) {
      setE2eeStatus('unlocked');
      setE2eeSalt(localKey.salt);
    } else {
      try {
        const remote = await fetchRemoteEncryptedRow(userId);
        if (remote) {
          setE2eeStatus('needs_passphrase');
          setRemoteSalt(remote.salt);
          setLastSyncedAt(remote.updated_at);
        } else {
          setE2eeStatus('unconfigured');
          setRemoteSalt(undefined);
        }
      } catch {
        setE2eeStatus('unconfigured');
      }
    }
  }, []);

  // Initialize Supabase Auth persistent session & listener
  useEffect(() => {
    if (!configured || initializedRef.current) return;
    initializedRef.current = true;
    const supabase = getSupabaseClient();
    if (!supabase) {
      setLoading(false);
      return;
    }

    let mounted = true;

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!mounted) return;
        setSession(data.session ?? null);
        if (data.session?.user?.id) {
          void refreshE2eeStatusForUser(data.session.user.id);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!mounted) return;
        setLoading(false);
      });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      if (nextSession?.user?.id) {
        void refreshE2eeStatusForUser(nextSession.user.id);
      } else {
        setE2eeStatus('unconfigured');
        setE2eeSalt(undefined);
        setRemoteSalt(undefined);
        setLastSyncedAt(null);
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [configured, refreshE2eeStatusForUser]);

  // Native Capacitor Android PKCE deep link listener (com.omnistream.app://auth/callback)
  useEffect(() => {
    if (!configured || !Capacitor.isNativePlatform()) return;
    const supabase = getSupabaseClient();
    if (!supabase) return;

    let removeListener: (() => Promise<void>) | null = null;

    CapacitorApp.addListener('appUrlOpen', async ({ url }) => {
      if (!url || !url.startsWith(CAPACITOR_OAUTH_REDIRECT)) return;
      try {
        const parsed = new URL(url);
        const code = parsed.searchParams.get('code');
        if (code) {
          await supabase.auth.exchangeCodeForSession(code);
        }
      } catch {
        // Ignore malformed callback URLs
      } finally {
        await Browser.close().catch(() => undefined);
      }
    })
      .then((handle) => {
        removeListener = () => handle.remove();
      })
      .catch(() => undefined);

    return () => {
      if (removeListener) void removeListener();
    };
  }, [configured]);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    const supabase = getSupabaseClient();
    if (!supabase) return { ok: false, error: 'Supabase no está configurado.' };
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }, []);

  const signUpWithEmail = useCallback(async (email: string, password: string) => {
    const supabase = getSupabaseClient();
    if (!supabase) return { ok: false, error: 'Supabase no está configurado.' };
    const redirectTo = Capacitor.isNativePlatform()
      ? CAPACITOR_OAUTH_REDIRECT
      : `${window.location.origin}/`;

    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: { emailRedirectTo: redirectTo },
    });
    if (error) return { ok: false, error: error.message };
    if (data.session) {
      return { ok: true, message: 'Cuenta creada y sesión iniciada.' };
    }
    return {
      ok: true,
      message: 'Cuenta creada. Revisa tu bandeja de entrada para confirmar tu correo electrónico.',
    };
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    const supabase = getSupabaseClient();
    if (!supabase) return { ok: false, error: 'Supabase no está configurado.' };
    const redirectTo = Capacitor.isNativePlatform()
      ? CAPACITOR_OAUTH_REDIRECT
      : `${window.location.origin}/`;

    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo });
    if (error) return { ok: false, error: error.message };
    return {
      ok: true,
      message: 'Hemos enviado un enlace seguro para restablecer tu contraseña.',
    };
  }, []);

  const signInWithGoogle = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase) return { ok: false, error: 'Supabase no está configurado.' };

    const isNative = Capacitor.isNativePlatform();
    const redirectTo = isNative ? CAPACITOR_OAUTH_REDIRECT : `${window.location.origin}/`;

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        skipBrowserRedirect: isNative,
        queryParams: {
          access_type: 'offline',
          prompt: 'select_account',
        },
      },
    });

    if (error) return { ok: false, error: error.message };

    if (isNative && data?.url) {
      await Browser.open({ url: data.url, presentationStyle: 'popover' });
    }
    return { ok: true };
  }, []);

  const completeTvMagicLinkOtp = useCallback(async (tokenHash: string) => {
    const supabase = getSupabaseClient();
    if (!supabase) return { ok: false, error: 'Supabase no está configurado.' };
    const { data, error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: 'magiclink',
    });
    if (error) return { ok: false, error: error.message };
    if (data.session) {
      setSession(data.session);
      await refreshE2eeStatusForUser(data.session.user.id);
    }
    return { ok: true };
  }, [refreshE2eeStatusForUser]);

  const signOutSecure = useCallback(async (onResetMemoryState?: () => void) => {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut().catch(() => undefined);
    }
    // Destroy non-extractable CryptoKey in memory and IndexedDB keystore
    await clearStoredE2eeKey();
    // Wipe local catalog caches & credentials stored in IndexedDB/localStorage
    await clearCatalogDb();
    try {
      localStorage.removeItem('omnistream_prefs_v3');
      localStorage.removeItem('omnistream_prefs_v2');
      localStorage.removeItem('omnistream_state_v1');
    } catch {
      // ignore
    }
    setSession(null);
    setLocalPreviewActive(!configured);
    setE2eeStatus('unconfigured');
    setE2eeSalt(undefined);
    setRemoteSalt(undefined);
    setLastSyncedAt(null);
    setLastSyncError(null);
    setCloudSyncStatus('idle');
    onResetMemoryState?.();
  }, [configured]);

  const configureOrUnlockE2ee = useCallback(
    async (passphrase: string, localState?: PersistedState) => {
      if (!session?.user?.id) {
        return { ok: false, error: 'Inicia sesión primero para activar el cifrado E2EE.' };
      }
      if (passphrase.trim().length < 8) {
        return { ok: false, error: 'Usa una frase maestra de al menos 8 caracteres.' };
      }

      setCloudSyncStatus('syncing');
      setLastSyncError(null);

      try {
        const remote = await fetchRemoteEncryptedRow(session.user.id);
        const record = await setupMasterPassphraseKey(passphrase, {
          existingSaltB64: remote?.salt,
          userId: session.user.id,
        });

        setE2eeSalt(record.salt);

        if (remote) {
          // Verify passphrase by decrypting remote vault
          const pulled = await pullEncryptedCloudState(session.user.id);
          if (pulled.status === 'decrypted') {
            setE2eeStatus('unlocked');
            setRemoteSalt(pulled.remoteSalt);
            setLastSyncedAt(pulled.updatedAt);
            setCloudSyncStatus('synced');
            return { ok: true, pulledPayload: pulled.payload };
          }
          // Wrong passphrase: remove invalid key from IndexedDB
          await clearStoredE2eeKey();
          setE2eeStatus('needs_passphrase');
          setCloudSyncStatus('error');
          const msg = 'Frase maestra incorrecta para descifrar tus datos en la nube.';
          setLastSyncError(msg);
          return { ok: false, error: msg };
        }

        // First-time setup: no remote state yet -> encrypt and push current local state
        setE2eeStatus('unlocked');
        if (localState) {
          const pushRes = await pushEncryptedCloudState(session.user.id, localState);
          if (pushRes.ok) {
            setLastSyncedAt(pushRes.updatedAt || new Date().toISOString());
            setCloudSyncStatus('synced');
          } else {
            setCloudSyncStatus('error');
            setLastSyncError(pushRes.error || 'Error subiendo estado cifrado.');
          }
        } else {
          setCloudSyncStatus('synced');
        }
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error configurando la clave E2EE.';
        setCloudSyncStatus('error');
        setLastSyncError(msg);
        return { ok: false, error: msg };
      }
    },
    [session]
  );

  const pullCloudVault = useCallback(async () => {
    if (!session?.user?.id || !isSupabaseConfigured()) {
      return { ok: false, error: 'Sin sesión de Supabase activa.' };
    }
    setCloudSyncStatus('syncing');
    setLastSyncError(null);
    const res = await pullEncryptedCloudState(session.user.id);
    if (res.status === 'decrypted') {
      setE2eeStatus('unlocked');
      setRemoteSalt(res.remoteSalt);
      setLastSyncedAt(res.updatedAt);
      setCloudSyncStatus('synced');
      return { ok: true, payload: res.payload };
    }
    if (res.status === 'needs_passphrase') {
      setE2eeStatus('needs_passphrase');
      setRemoteSalt(res.remoteSalt);
      setCloudSyncStatus('idle');
      return { ok: false, needsPassphrase: true };
    }
    if (res.status === 'empty') {
      setCloudSyncStatus('idle');
      return { ok: true };
    }
    if (res.status === 'error') {
      setCloudSyncStatus('error');
      setLastSyncError(res.error);
      return { ok: false, error: res.error };
    }
    setCloudSyncStatus('idle');
    return { ok: false };
  }, [session]);

  const syncNow = useCallback(
    async (localState: PersistedState) => {
      if (!session?.user?.id) {
        return { ok: false, error: 'Debes iniciar sesión para sincronizar.' };
      }
      setCloudSyncStatus('syncing');
      setLastSyncError(null);

      // Pull first so conflict resolution merges remote Continue Watching progress cleanly
      const pullRes = await pullEncryptedCloudState(session.user.id);
      if (pullRes.status === 'needs_passphrase') {
        setE2eeStatus('needs_passphrase');
        setRemoteSalt(pullRes.remoteSalt);
        setCloudSyncStatus('idle');
        return { ok: false, error: 'Desbloquea tu frase maestra E2EE para sincronizar.' };
      }

      const pushRes = await pushEncryptedCloudState(session.user.id, localState);
      if (!pushRes.ok) {
        setCloudSyncStatus('error');
        setLastSyncError(pushRes.error || 'Error subiendo estado cifrado.');
        return { ok: false, error: pushRes.error };
      }

      setLastSyncedAt(pushRes.updatedAt || new Date().toISOString());
      setCloudSyncStatus('synced');
      return {
        ok: true,
        pulledPayload: pullRes.status === 'decrypted' ? pullRes.payload : undefined,
      };
    },
    [session]
  );

  return (
    <AuthContext.Provider
      value={{
        configStatus,
        loading,
        session,
        user: session?.user ?? null,
        localPreviewActive,
        enterLocalPreview: () => {
          if (!configured) setLocalPreviewActive(true);
        },
        signInWithEmail,
        signUpWithEmail,
        sendPasswordReset,
        signInWithGoogle,
        completeTvMagicLinkOtp,
        signOutSecure,
        e2eeStatus,
        e2eeSalt,
        remoteSalt,
        cloudSyncStatus,
        lastSyncedAt,
        lastSyncError,
        configureOrUnlockE2ee,
        syncNow,
        pullCloudVault,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe utilizarse dentro de AuthProvider');
  return ctx;
}
