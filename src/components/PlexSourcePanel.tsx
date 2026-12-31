import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Tv,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import { usePlatform } from '../context/PlatformContext';
import {
  createPlexPin,
  discoverPlexServers,
  fetchPlexHomeUsers,
  fetchPlexUserAccount,
  openPlexAuthWindow,
  pollPlexPin,
  scanPlexServerLibrary,
  signInPlexWithPassword,
  switchPlexHomeUser,
  type PlexPinSession,
} from '../services/plexAuthService';
import type { PlexAccountState, PlexHomeUserSummary, SourceConfig } from '../types/media';

interface PlexSourcePanelProps {
  onFeedback: (type: 'ok' | 'error', text: string) => void;
  onSyncManualSource: (source: SourceConfig) => Promise<void>;
  syncingManualId: string | null;
}

export const PlexSourcePanel: React.FC<PlexSourcePanelProps> = ({
  onFeedback,
  onSyncManualSource,
  syncingManualId,
}) => {
  const {
    state,
    plexAuditRows,
    upsertSource,
    deleteSource,
    toggleSourceEnabled,
    togglePlexSectionSelection,
    applyPlexSyncResults,
    disconnectPlexAccount,
  } = useMediaStore();
  const { isTv } = usePlatform();

  const plexAccount = state.plexAccount;
  const autoServers = state.sources.filter((s) => s.type === 'plex' && s.id.startsWith('plex-srv-'));
  const manualServers = state.sources.filter((s) => s.type === 'plex' && !s.id.startsWith('plex-srv-'));

  // Auth mode tab: official OAuth/PIN (primary) vs optional user/pass
  const [authTab, setAuthTab] = useState<'oauth' | 'password'>('oauth');
  const [pinSession, setPinSession] = useState<PlexPinSession | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinStatusText, setPinStatusText] = useState<string>('');
  const [syncStage, setSyncStage] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Optional password form (never persisted; wiped immediately after request)
  const [plexLoginInput, setPlexLoginInput] = useState('');
  const [plexPassInput, setPlexPassInput] = useState('');
  const [passBusy, setPassBusy] = useState(false);

  // Plex Home profile switcher
  const [homePickerOpen, setHomePickerOpen] = useState(false);
  const [homeUsers, setHomeUsers] = useState<PlexHomeUserSummary[]>(plexAccount?.homeUsers || []);
  const [selectedHomeUser, setSelectedHomeUser] = useState<PlexHomeUserSummary | null>(null);
  const [homePinInput, setHomePinInput] = useState('');
  const [switchingProfile, setSwitchingProfile] = useState(false);

  // Collapsible advanced manual URL + token
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualName, setManualName] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [manualToken, setManualToken] = useState('');

  const pollTimerRef = useRef<number | null>(null);
  const pollStartedAtRef = useRef<number>(0);

  const stopPinPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopPinPolling();
    };
  }, []);

  /**
   * Full 1-step Plex account sync:
   * fetches account profile + Plex Home users + discovers all owned & shared servers + scans movie/show libraries.
   */
  const runFullPlexDiscovery = async (
    authToken: string,
    overrideProfile?: { uuid?: string; title?: string }
  ) => {
    setSyncBusy(true);
    setLocalError(null);
    setSyncStage('Leyendo tu cuenta de Plex y perfiles de Plex Home...');

    try {
      const [userInfo, discoveredHomeUsers, discoveryRes] = await Promise.all([
        fetchPlexUserAccount(authToken),
        fetchPlexHomeUsers(authToken),
        discoverPlexServers(authToken),
      ]);

      if (!discoveryRes.ok) {
        setLocalError(discoveryRes.error || 'No se pudieron consultar tus servidores Plex.');
        onFeedback('error', discoveryRes.error || 'No se pudieron consultar tus servidores Plex.');
        return;
      }

      setHomeUsers(discoveredHomeUsers);

      const scopeUsername = userInfo?.username || plexAccount?.username || 'Cuenta Plex';
      const activeHomeUuid = overrideProfile?.uuid || plexAccount?.activeHomeUserUuid || userInfo?.uuid || 'primary';
      const accountScope = `${scopeUsername.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')}::${String(activeHomeUuid).trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')}`;

      const scannedConfigs: SourceConfig[] = [];
      const allMedia = [];
      const syncResults = [];
      let totalMovies = 0;
      let totalSeries = 0;
      let onlineCount = 0;

      for (let i = 0; i < discoveryRes.servers.length; i++) {
        const srv = discoveryRes.servers[i];
        const existingSrv = state.sources.find((s) => s.id === `plex-srv-${srv.machineIdentifier}`);
        setSyncStage(`Escaneando servidor ${i + 1}/${discoveryRes.servers.length}: ${srv.name}...`);
        const scan = await scanPlexServerLibrary(srv, (msg) => setSyncStage(msg), {
          accountScope,
          existingLibraryPrefs: existingSrv?.plexLibraries,
        });
        scannedConfigs.push(scan.sourceConfig);
        if (scan.syncResult) {
          syncResults.push(scan.syncResult);
        }
        if (scan.online) {
          onlineCount++;
          totalMovies += scan.movieCount;
          totalSeries += scan.seriesCount;
          allMedia.push(...scan.media);
        }
      }

      const accountState: PlexAccountState = {
        authToken,
        userId: userInfo?.id,
        userUuid: userInfo?.uuid,
        username: scopeUsername,
        email: userInfo?.email || plexAccount?.email || '',
        thumb: userInfo?.thumb || plexAccount?.thumb,
        activeHomeUserUuid: activeHomeUuid,
        activeHomeUserTitle:
          overrideProfile?.title || plexAccount?.activeHomeUserTitle || userInfo?.title || userInfo?.username,
        homeUsers: discoveredHomeUsers,
        accountScope,
        connectedAt: plexAccount?.connectedAt || Date.now(),
        lastSyncedAt: Date.now(),
      };

      applyPlexSyncResults(accountState, scannedConfigs, allMedia, syncResults);

      if (discoveryRes.servers.length === 0) {
        onFeedback(
          'ok',
          `Cuenta Plex "${accountState.username}" conectada. No se detectaron servidores Plex asociados todavía.`
        );
      } else {
        onFeedback(
          'ok',
          `Plex sincronizado: ${onlineCount}/${discoveryRes.servers.length} servidor(es) online · ${totalMovies} películas y ${totalSeries} series listas en tu catálogo.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error sincronizando tu cuenta de Plex.';
      setLocalError(msg);
      onFeedback('error', msg);
    } finally {
      setSyncBusy(false);
      setSyncStage(null);
    }
  };

  const handleStartOfficialOAuth = async () => {
    stopPinPolling();
    setLocalError(null);
    setPinBusy(true);
    setPinStatusText('Generando código oficial en plex.tv...');

    const res = await createPlexPin(true);
    setPinBusy(false);

    if (!res.ok) {
      setLocalError(res.error);
      setPinStatusText('');
      return;
    }

    const pin = res.pin;
    setPinSession(pin);
    pollStartedAtRef.current = Date.now();
    setPinStatusText(
      isTv
        ? `Abre ${pin.linkUrl} en tu móvil o PC e introduce el código ${pin.code}.`
        : 'Esperando autorización en la ventana de Plex...'
    );

    if (!isTv) {
      void openPlexAuthWindow(pin.authUrl);
    }

    // Poll every 2 seconds for up to 5 minutes
    pollTimerRef.current = window.setInterval(() => {
      if (Date.now() - pollStartedAtRef.current > 5 * 60 * 1000) {
        stopPinPolling();
        setPinSession(null);
        setPinStatusText('');
        setLocalError('El código de autorización de Plex caducó tras 5 minutos. Pulsa de nuevo para generar otro.');
        return;
      }

      void pollPlexPin(pin).then(async (pollRes) => {
        if (pollRes.status === 'authorized' && pollRes.authToken) {
          stopPinPolling();
          setPinSession(null);
          setPinStatusText('');
          await runFullPlexDiscovery(pollRes.authToken);
        } else if (pollRes.status === 'expired') {
          stopPinPolling();
          setPinSession(null);
          setPinStatusText('');
          setLocalError('El código de Plex ha caducado. Genera uno nuevo para continuar.');
        }
      });
    }, 2000);
  };

  const handleCancelPin = () => {
    stopPinPolling();
    setPinSession(null);
    setPinStatusText('');
  };

  const handlePasswordSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const loginVal = plexLoginInput.trim();
    const passVal = plexPassInput;
    // Immediately clear password state in React memory
    setPlexPassInput('');

    if (!loginVal || !passVal) {
      setLocalError('Introduce tu correo/usuario y contraseña de Plex.');
      return;
    }

    setPassBusy(true);
    const res = await signInPlexWithPassword(loginVal, passVal);
    setPassBusy(false);

    if (!res.ok) {
      setLocalError(res.error);
      if (res.requiresOAuthPin) {
        setAuthTab('oauth');
      }
      return;
    }

    setPlexLoginInput('');
    await runFullPlexDiscovery(res.authToken);
  };

  const handleSwitchHomeProfile = async (user: PlexHomeUserSummary, pin?: string) => {
    if (!plexAccount?.authToken) return;
    setSwitchingProfile(true);
    setLocalError(null);

    const res = await switchPlexHomeUser(plexAccount.authToken, user.uuid, pin);
    setSwitchingProfile(false);

    if (!res.ok) {
      setLocalError(res.error);
      return;
    }

    setSelectedHomeUser(null);
    setHomePinInput('');
    setHomePickerOpen(false);
    await runFullPlexDiscovery(res.authToken, { uuid: user.uuid, title: res.title });
  };

  const handleDisconnectPlex = () => {
    stopPinPolling();
    setPinSession(null);
    setHomePickerOpen(false);
    disconnectPlexAccount();
    onFeedback('ok', 'Cuenta de Plex y sus servidores sincronizados desconectados de forma segura.');
  };

  const handleAddManualPlex = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualName.trim() || !manualUrl.trim() || !manualToken.trim()) {
      onFeedback('error', 'Completa nombre, URL del servidor y X-Plex-Token.');
      return;
    }
    const newSource: SourceConfig = {
      id: `plex-manual-${Date.now()}`,
      type: 'plex',
      name: manualName.trim(),
      enabled: true,
      createdAt: Date.now(),
      serverUrl: manualUrl.trim(),
      plexToken: manualToken.trim(),
      status: 'ok',
      statusMessage: 'Conectando...',
    };
    upsertSource(newSource);
    setManualName('');
    setManualUrl('');
    setManualToken('');
    await onSyncManualSource(newSource);
  };

  return (
    <div className="space-y-6" data-testid="plex-source-panel">
      {/* CONNECTED PLEX ACCOUNT DASHBOARD */}
      {plexAccount ? (
        <div className="p-5 rounded-xl bg-[#121620] border border-emerald-400/25 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              {plexAccount.thumb ? (
                <img
                  src={plexAccount.thumb}
                  alt={plexAccount.username}
                  className="w-11 h-11 rounded-full object-cover border border-amber-400/40 shrink-0"
                />
              ) : (
                <div className="w-11 h-11 rounded-full bg-amber-400/20 border border-amber-400/40 text-amber-300 font-display font-bold flex items-center justify-center shrink-0">
                  {plexAccount.username[0]?.toUpperCase() || 'P'}
                </div>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-display text-sm font-bold text-white truncate">
                    {plexAccount.username}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-semibold text-emerald-300">
                    <CheckCircle2 className="w-3 h-3" />
                    <span>Conectado</span>
                  </span>
                  {plexAccount.activeHomeUserTitle &&
                    plexAccount.activeHomeUserTitle !== plexAccount.username && (
                      <span className="text-[11px] text-amber-200 font-medium">
                        Perfil: {plexAccount.activeHomeUserTitle}
                      </span>
                    )}
                </div>
                <div className="text-xs text-slate-400 truncate mt-0.5">
                  {plexAccount.email || 'Sesión autorizada mediante token cifrado'}
                  {plexAccount.lastSyncedAt
                    ? ` · Última sincronización: ${new Date(plexAccount.lastSyncedAt).toLocaleTimeString('es-ES', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : ''}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {homeUsers.length > 1 && (
                <button
                  type="button"
                  onClick={() => setHomePickerOpen((v) => !v)}
                  disabled={syncBusy}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Cambiar perfil</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void runFullPlexDiscovery(plexAccount.authToken)}
                disabled={syncBusy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-[#090B10] text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncBusy ? 'animate-spin' : ''}`} />
                <span>Resincronizar ahora</span>
              </button>
              <button
                type="button"
                onClick={handleDisconnectPlex}
                disabled={syncBusy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-xs font-medium text-rose-200 cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Desconectar</span>
              </button>
            </div>
          </div>

          {/* Plex Home Profile Switcher */}
          {homePickerOpen && homeUsers.length > 0 && (
            <div className="p-4 rounded-xl bg-[#090B10] border border-white/10 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white">Selecciona un perfil de Plex Home</span>
                <button
                  type="button"
                  onClick={() => {
                    setHomePickerOpen(false);
                    setSelectedHomeUser(null);
                  }}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {homeUsers.map((u) => {
                  const isActive = u.uuid === plexAccount.activeHomeUserUuid;
                  return (
                    <button
                      key={u.uuid || u.id}
                      type="button"
                      disabled={switchingProfile}
                      onClick={() => {
                        if (u.protected) {
                          setSelectedHomeUser(u);
                          setHomePinInput('');
                        } else {
                          void handleSwitchHomeProfile(u);
                        }
                      }}
                      className={`flex items-center gap-2.5 p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-amber-400/15 border-amber-400/40 text-white'
                          : 'bg-[#121620] border-white/10 text-slate-300 hover:border-white/25'
                      }`}
                    >
                      {u.thumb ? (
                        <img src={u.thumb} alt={u.title} className="w-7 h-7 rounded-full object-cover shrink-0" />
                      ) : (
                        <span className="w-7 h-7 rounded-full bg-white/10 flex items-center justify-center text-xs font-bold shrink-0">
                          {u.title[0]?.toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold truncate">{u.title}</div>
                        <div className="text-[10px] text-slate-400">
                          {u.protected ? 'Protegido con PIN' : u.admin ? 'Administrador' : 'Miembro'}
                        </div>
                      </div>
                      {u.protected && <Lock className="w-3.5 h-3.5 text-amber-300 shrink-0" />}
                    </button>
                  );
                })}
              </div>

              {selectedHomeUser && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSwitchHomeProfile(selectedHomeUser, homePinInput);
                  }}
                  className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10"
                >
                  <span className="text-xs text-slate-300">
                    PIN de <strong>{selectedHomeUser.title}</strong>:
                  </span>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={homePinInput}
                    onChange={(e) => setHomePinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="••••"
                    className="w-24 bg-[#121620] border border-white/15 rounded-lg px-3 py-1.5 text-xs font-mono tracking-widest text-white text-center"
                  />
                  <button
                    type="submit"
                    disabled={homePinInput.length < 4 || switchingProfile}
                    className="px-3.5 py-1.5 rounded-lg bg-amber-400 text-[#090B10] text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    {switchingProfile ? 'Cambiando...' : 'Entrar al perfil'}
                  </button>
                </form>
              )}
            </div>
          )}

          {syncStage && (
            <div className="p-3 rounded-lg bg-sky-500/10 border border-sky-400/25 flex items-center gap-2.5 text-xs text-sky-200">
              <Loader2 className="w-4 h-4 animate-spin shrink-0 text-sky-300" />
              <span>{syncStage}</span>
            </div>
          )}

          {localError && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-400/30 flex items-start gap-2 text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
              <span>{localError}</span>
            </div>
          )}

          {/* Discovered Plex Servers List */}
          <div className="space-y-2 pt-1">
            <div className="text-xs font-semibold text-slate-300 flex items-center justify-between">
              <span>Servidores Plex descubiertos automáticamente ({autoServers.length})</span>
            </div>

            {autoServers.length === 0 ? (
              <div className="p-3.5 rounded-xl bg-[#090B10]/70 border border-white/[0.06] text-xs text-slate-400">
                No hay servidores propios ni compartidos en esta cuenta de Plex. Pulsa «Resincronizar ahora» tras activar tu servidor.
              </div>
            ) : (
              <div className="space-y-3">
                {autoServers.map((srv) => {
                  const srvAuditRows = plexAuditRows.filter((r) => r.serverId === srv.id);
                  const srvLibs = srv.plexLibraries || [];
                  return (
                    <div
                      key={srv.id}
                      className="rounded-xl bg-[#090B10]/85 border border-[#303846] p-3.5 space-y-3"
                    >
                      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            {srv.plexOnline ? (
                              <Wifi className="w-3.5 h-3.5 text-[#65D6A3] shrink-0" />
                            ) : (
                              <WifiOff className="w-3.5 h-3.5 text-[#FFD080] shrink-0" />
                            )}
                            <span className="font-display text-sm font-semibold text-[#F7F9FC] truncate">
                              {srv.name}
                            </span>
                            <span
                              className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                                srv.plexOnline
                                  ? 'bg-[#65D6A3]/15 text-[#65D6A3]'
                                  : 'bg-[#FFD080]/15 text-[#FFD080]'
                              }`}
                            >
                              {srv.plexOnline ? 'Conectado' : 'Sin conexión'}
                            </span>
                            <span className="text-[11px] text-[#BCC5D2] bg-[#202632] px-2 py-0.5 rounded">
                              {srv.plexOwned ? 'Propio' : 'Compartido'}
                            </span>
                            {srv.plexConnectionKind && (
                              <span className="text-[11px] text-[#8CCAFF] bg-[#8CCAFF]/10 px-2 py-0.5 rounded">
                                {srv.plexConnectionKind === 'http_local'
                                  ? 'Red local'
                                  : srv.plexConnectionKind === 'https_relay'
                                  ? 'Remota (Relay)'
                                  : 'Remota directa'}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#BCC5D2] mt-1">
                            {srv.plexOnline
                              ? `${srv.plexMovieCount ?? 0} películas · ${srv.plexSeriesCount ?? 0} series`
                              : srv.statusMessage || 'Sin conexión ahora mismo (se conserva la caché local)'}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {plexAccount?.authToken && (
                            <button
                              type="button"
                              disabled={syncBusy}
                              onClick={() => void runFullPlexDiscovery(plexAccount.authToken)}
                              className="px-3 py-1.5 rounded-lg bg-[#202632] hover:bg-[#303846] text-xs font-medium text-[#F7F9FC] cursor-pointer disabled:opacity-50"
                            >
                              Revisar biblioteca
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => toggleSourceEnabled(srv.id)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                              srv.enabled
                                ? 'bg-[#F7F9FC] text-[#10141C] hover:bg-[#F7F9FC]/90'
                                : 'bg-[#202632] text-[#BCC5D2] hover:bg-[#303846]'
                            }`}
                          >
                            {srv.enabled ? 'Activo' : 'Oculto'}
                          </button>
                        </div>
                      </div>

                      {/* Per-library selection & diagnostic counts (Recibidos / Guardados / Visibles / Pendientes) */}
                      {(srvLibs.length > 0 || srvAuditRows.length > 0) && (
                        <div className="space-y-2 pt-2 border-t border-[#303846]">
                          <div className="text-[11px] font-semibold text-[#BCC5D2]">
                            Bibliotecas detectadas (unidades separadas por tipo)
                          </div>
                          <div className="space-y-1.5">
                            {(srvLibs.length > 0
                              ? srvLibs.map((lib) => ({
                                  lib,
                                  audit: srvAuditRows.find((r) => r.sectionKey === lib.sectionKey),
                                }))
                              : srvAuditRows.map((audit) => ({
                                  lib: {
                                    sectionKey: audit.sectionKey,
                                    title: audit.sectionTitle,
                                    type:
                                      audit.unit === 'series'
                                        ? ('show' as const)
                                        : audit.unit === 'vídeos personales'
                                        ? ('home_video' as const)
                                        : ('movie' as const),
                                    selected: audit.selected,
                                    lastStatus: audit.status,
                                  },
                                  audit,
                                }))
                            ).map(({ lib, audit }) => {
                              const unsupported = lib.type === 'artist' || lib.type === 'photo' || lib.type === 'other';
                              const status = audit?.status || lib.lastStatus || (lib.selected ? 'ok' : 'unselected');
                              const statusLabel: Record<string, string> = {
                                ok: 'Completa',
                                no_permissions: 'Sin permisos',
                                unselected: 'No seleccionada',
                                unsupported: 'No soportada',
                                empty: 'Vacía',
                                offline: 'Sin conexión',
                                incomplete: 'Incompleta',
                              };
                              const unitLabel =
                                audit?.unit ||
                                (lib.type === 'show'
                                  ? 'series'
                                  : lib.type === 'home_video'
                                  ? 'vídeos personales'
                                  : unsupported
                                  ? 'no soportado'
                                  : 'películas');
                              return (
                                <div
                                  key={lib.sectionKey}
                                  className="rounded-lg bg-[#141821] border border-[#303846]/70 px-3 py-2.5 flex flex-col gap-1.5"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <label className="inline-flex items-center gap-2 text-xs text-[#F7F9FC] font-medium cursor-pointer">
                                      <input
                                        type="checkbox"
                                        disabled={unsupported}
                                        checked={lib.selected && !unsupported}
                                        onChange={() => togglePlexSectionSelection(srv.id, lib.sectionKey)}
                                        className="w-4 h-4 accent-[#8CCAFF] cursor-pointer disabled:opacity-40"
                                      />
                                      <span>{lib.title}</span>
                                      <span className="text-[11px] text-[#BCC5D2]">({unitLabel})</span>
                                    </label>
                                    <span
                                      className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                                        status === 'ok'
                                          ? 'bg-[#65D6A3]/15 text-[#65D6A3]'
                                          : status === 'incomplete' || status === 'offline'
                                          ? 'bg-[#FFD080]/15 text-[#FFD080]'
                                          : status === 'no_permissions'
                                          ? 'bg-[#FF9292]/15 text-[#FF9292]'
                                          : 'bg-[#202632] text-[#BCC5D2]'
                                      }`}
                                    >
                                      {statusLabel[status] || status}
                                    </span>
                                  </div>

                                  {audit && !unsupported && (
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-[#BCC5D2] pt-1">
                                      <div>
                                        Recibidos:{' '}
                                        <strong className="text-[#F7F9FC] font-mono">
                                          {audit.receivedRaw}
                                          {audit.reportedTotal !== undefined ? `/${audit.reportedTotal}` : ''}
                                        </strong>
                                      </div>
                                      <div>
                                        Guardados:{' '}
                                        <strong className="text-[#F7F9FC] font-mono">{audit.savedCount}</strong>
                                      </div>
                                      <div>
                                        Visibles:{' '}
                                        <strong className="text-[#8CCAFF] font-mono">
                                          {audit.visibleUnfilteredCount}
                                        </strong>
                                      </div>
                                      <div>
                                        Pendientes:{' '}
                                        <strong
                                          className={`font-mono ${
                                            audit.pendingCount > 0 ? 'text-[#FFD080]' : 'text-[#65D6A3]'
                                          }`}
                                        >
                                          {audit.pendingCount}
                                        </strong>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* DISCONNECTED: 1-CLICK OFFICIAL PLEX OAUTH / PIN + OPTIONAL PASSWORD TAB */
        <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
                <Server className="w-4 h-4 text-amber-400" />
                <span>Conecta tu cuenta de Plex en un paso</span>
              </h3>
              <p className="text-xs text-slate-400 mt-1 max-w-xl">
                Sin copiar URLs ni buscar tokens manualmente: detecta automáticamente todos tus servidores propios y compartidos, perfiles de Plex Home y bibliotecas de cine y series.
              </p>
            </div>

            <div className="flex items-center gap-1 bg-[#090B10] p-1 rounded-lg border border-white/10">
              <button
                type="button"
                onClick={() => {
                  setAuthTab('oauth');
                  setLocalError(null);
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  authTab === 'oauth' ? 'bg-amber-400 text-[#090B10] font-semibold' : 'text-slate-300 hover:text-white'
                }`}
              >
                Cuenta oficial (Recomendado)
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthTab('password');
                  setLocalError(null);
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  authTab === 'password' ? 'bg-white text-[#090B10] font-semibold' : 'text-slate-300 hover:text-white'
                }`}
              >
                Usuario y contraseña
              </button>
            </div>
          </div>

          {authTab === 'oauth' ? (
            <div className="space-y-4">
              {!pinSession ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-[#090B10]/80 border border-amber-400/20">
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-white">
                      Compatible con Google, Apple, Facebook, correo y 2FA
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Usa el sistema oficial Plex OAuth/PIN v2 sin compartir nunca tu contraseña con OmniStream.
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="plex-oauth-connect-btn"
                    disabled={pinBusy || syncBusy}
                    onClick={() => void handleStartOfficialOAuth()}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#090B10] text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {pinBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ExternalLink className="w-4 h-4" />}
                    <span>Conectar con tu cuenta de Plex</span>
                  </button>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[#090B10] border border-amber-400/35 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                      <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                      <span>{pinStatusText || 'Esperando autorización en Plex...'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleCancelPin}
                      className="px-3 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-xs text-slate-200 cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-white/10">
                    <div className="flex items-center gap-3">
                      <Tv className="w-5 h-5 text-amber-400 shrink-0" />
                      <div>
                        <div className="text-[11px] text-slate-400">
                          Código de vinculación en <strong className="text-white">plex.tv/link</strong>
                        </div>
                        <div className="font-mono text-2xl font-extrabold tracking-[0.22em] text-white">
                          {pinSession.code}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void openPlexAuthWindow(pinSession.authUrl)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Abrir ventana de Plex</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handlePasswordSignIn} className="space-y-3 p-4 rounded-xl bg-[#090B10]/80 border border-white/10">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  autoComplete="username"
                  value={plexLoginInput}
                  onChange={(e) => setPlexLoginInput(e.target.value)}
                  placeholder="Correo o usuario de Plex"
                  aria-label="Correo o usuario de Plex"
                  className="bg-[#121620] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                />
                <input
                  type="password"
                  autoComplete="current-password"
                  value={plexPassInput}
                  onChange={(e) => setPlexPassInput(e.target.value)}
                  placeholder="Contraseña de Plex (no se guarda)"
                  aria-label="Contraseña de Plex"
                  className="bg-[#121620] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Tu contraseña se descarta al instante; solo se guarda el token de sesión cifrado.</span>
                </span>
                <button
                  type="submit"
                  disabled={passBusy || syncBusy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
                >
                  {passBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                  <span>Entrar con usuario y contraseña de Plex</span>
                </button>
              </div>
            </form>
          )}

          {syncStage && (
            <div className="p-3 rounded-lg bg-sky-500/10 border border-sky-400/25 flex items-center gap-2.5 text-xs text-sky-200">
              <Loader2 className="w-4 h-4 animate-spin shrink-0 text-sky-300" />
              <span>{syncStage}</span>
            </div>
          )}

          {localError && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-400/30 flex items-start gap-2 text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
              <span>{localError}</span>
            </div>
          )}
        </div>
      )}

      {/* COLLAPSIBLE ADVANCED MANUAL SERVER URL + TOKEN FALLBACK */}
      <div className="rounded-xl bg-[#121620] border border-white/[0.08] overflow-hidden">
        <button
          type="button"
          aria-expanded={showManualForm}
          onClick={() => setShowManualForm((v) => !v)}
          className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
        >
          <div>
            <div className="text-xs font-semibold text-slate-200">
              Avanzado: añadir servidor Plex manualmente (URL y X-Plex-Token)
            </div>
            <div className="text-[11px] text-slate-400">
              Útil únicamente si gestionas un servidor Plex en red privada sin cuenta plex.tv
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${showManualForm ? 'rotate-180' : ''}`}
          />
        </button>

        {showManualForm && (
          <form
            onSubmit={handleAddManualPlex}
            className="px-5 pb-5 pt-3 border-t border-white/[0.08] bg-[#0D111A] space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                placeholder="Nombre (ej. Plex Casa)"
                aria-label="Nombre del servidor Plex manual"
                className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
              <input
                type="url"
                value={manualUrl}
                onChange={(e) => setManualUrl(e.target.value)}
                placeholder="https://mi-plex:32400"
                aria-label="URL del servidor Plex manual"
                className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
              <input
                type="password"
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
                placeholder="X-Plex-Token"
                aria-label="X-Plex-Token manual"
                className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Añadir servidor manual</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Manual Plex Servers (if any exist) */}
      {manualServers.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-semibold text-slate-400">Servidores Plex añadidos manualmente</h4>
          {manualServers.map((src) => (
            <div
              key={src.id}
              className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 p-3.5 rounded-xl bg-[#121620] border border-white/[0.08]"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-display text-sm font-semibold text-white truncate">{src.name}</span>
                  <span className={`text-[11px] font-medium ${src.enabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                    {src.enabled ? 'Activo' : 'Desactivado'}
                  </span>
                </div>
                <div className="text-xs text-slate-400 truncate mt-0.5">{src.statusMessage || src.serverUrl}</div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void onSyncManualSource(src)}
                  disabled={syncingManualId === src.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-xs text-slate-200 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingManualId === src.id ? 'animate-spin' : ''}`} />
                  <span>Sincronizar</span>
                </button>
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
                  aria-label={`Eliminar servidor ${src.name}`}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
