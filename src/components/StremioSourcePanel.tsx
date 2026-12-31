import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Info,
  KeyRound,
  Library,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Tv,
} from 'lucide-react';
import { useMediaStore } from '../context/MediaStore';
import {
  fetchStremioAddonCollection,
  fetchStremioLibraryItems,
  loginStremioAccount,
  logoutStremioAccount,
} from '../services/stremioAuthService';
import {
  probeAllStremioAddons,
  type StremioAddonProbeResult,
} from '../services/diagnosticsService';
import type { SourceConfig, StremioAccountState } from '../types/media';
import { validateUrlForContext } from '../utils/urlPolicy';

interface StremioSourcePanelProps {
  onFeedback: (type: 'ok' | 'error', text: string) => void;
  onSyncManualSource: (source: SourceConfig) => Promise<void>;
  syncingManualId: string | null;
}

export const StremioSourcePanel: React.FC<StremioSourcePanelProps> = ({
  onFeedback,
  onSyncManualSource,
  syncingManualId,
}) => {
  const {
    state,
    upsertSource,
    deleteSource,
    toggleSourceEnabled,
    applyStremioSyncResults,
    disconnectStremioAccount,
  } = useMediaStore();

  const stremioAccount = state.stremioAccount;
  const accountAddons = state.sources.filter((s) => s.type === 'stremio' && s.fromStremioAccount);
  const manualAddons = state.sources.filter((s) => s.type === 'stremio' && !s.fromStremioAccount);

  // Email + password login (password immediately discarded in memory)
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [syncStage, setSyncStage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  // Collapsible authKey fallback
  const [showAuthKeyFallback, setShowAuthKeyFallback] = useState(false);
  const [manualAuthKeyInput, setManualAuthKeyInput] = useState('');

  // Collapsible manual manifest.json install
  const [showManualAddon, setShowManualAddon] = useState(false);
  const [manualAddonName, setManualAddonName] = useState('');
  const [manualAddonUrl, setManualAddonUrl] = useState('');

  // Bounded-concurrency addon health check (concurrency = 3, zero remote code execution)
  const [addonHealthMap, setAddonHealthMap] = useState<Record<string, StremioAddonProbeResult>>({});
  const [checkingAddons, setCheckingAddons] = useState(false);

  const allStremioAddons = [...accountAddons, ...manualAddons];
  const handleCheckAllAddons = async () => {
    if (allStremioAddons.length === 0) return;
    setCheckingAddons(true);
    try {
      const results = await probeAllStremioAddons(allStremioAddons, 3);
      const nextMap: Record<string, StremioAddonProbeResult> = {};
      for (const r of results) nextMap[r.sourceId] = r;
      setAddonHealthMap(nextMap);
      const okCount = results.filter((r) => r.status === 'Operativo').length;
      onFeedback('ok', `Comprobación completada: ${okCount}/${results.length} complementos operativos.`);
    } finally {
      setCheckingAddons(false);
    }
  };

  const syncWithAuthKey = async (
    authKey: string,
    email: string,
    fullname?: string,
    userId?: string
  ) => {
    setLoginBusy(true);
    setLocalError(null);

    try {
      setSyncStage('Descargando tu colección de addons de Stremio...');
      const addonsRes = await fetchStremioAddonCollection(authKey);
      if (!addonsRes.ok) {
        setLocalError(addonsRes.error || 'No se pudo obtener tu colección de addons de Stremio.');
        onFeedback('error', addonsRes.error || 'No se pudo sincronizar Stremio.');
        return;
      }

      setSyncStage('Sincronizando tu Biblioteca, Continuar viendo y Vistos de Stremio...');
      const libRes = await fetchStremioLibraryItems(authKey);

      const accountState: StremioAccountState = {
        authKey,
        email: email || stremioAccount?.email || 'Cuenta Stremio',
        fullname: fullname || stremioAccount?.fullname,
        userId: userId || stremioAccount?.userId,
        connectedAt: stremioAccount?.connectedAt || Date.now(),
        lastSyncedAt: Date.now(),
        syncedAddonCount: addonsRes.sourceConfigs.length,
        syncedLibraryCount: libRes.ok ? libRes.totalItems : stremioAccount?.syncedLibraryCount || 0,
      };

      applyStremioSyncResults(
        accountState,
        addonsRes.sourceConfigs,
        libRes.ok ? libRes.merged : undefined
      );

      onFeedback(
        'ok',
        `Stremio sincronizado: ${addonsRes.sourceConfigs.length} addon(s) instalados y ${
          libRes.ok ? libRes.totalItems : 0
        } títulos de tu biblioteca importados.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error sincronizando tu cuenta de Stremio.';
      setLocalError(msg);
      onFeedback('error', msg);
    } finally {
      setLoginBusy(false);
      setSyncStage(null);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const cleanEmail = emailInput.trim();
    const rawPass = passwordInput;
    // Immediately discard password from component memory
    setPasswordInput('');

    if (!cleanEmail || !rawPass) {
      setLocalError('Introduce tu correo y contraseña de Stremio.');
      return;
    }

    setLoginBusy(true);
    setSyncStage('Autenticando con api.strem.io...');
    const res = await loginStremioAccount(cleanEmail, rawPass);
    if (!res.ok) {
      setLoginBusy(false);
      setSyncStage(null);
      setLocalError(res.error);
      return;
    }

    setEmailInput('');
    await syncWithAuthKey(res.authKey, res.user.email, res.user.fullname, res.user.id);
  };

  const handleAuthKeySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = manualAuthKeyInput.trim();
    if (!key) {
      setLocalError('Pega un authKey válido de tu cuenta Stremio.');
      return;
    }
    setManualAuthKeyInput('');
    await syncWithAuthKey(key, 'Cuenta Stremio (authKey)');
  };

  const handleDisconnect = async () => {
    const key = stremioAccount?.authKey;
    disconnectStremioAccount();
    if (key) {
      void logoutStremioAccount(key);
    }
    onFeedback('ok', 'Cuenta de Stremio desconectada y sesión revocada de forma segura.');
  };

  const handleAddManualAddon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualAddonUrl.trim()) {
      onFeedback('error', 'Introduce la URL de manifest.json del addon de Stremio.');
      return;
    }
    const urlCheck = validateUrlForContext(manualAddonUrl.trim(), 'stremio');
    if (!urlCheck.allowed) {
      onFeedback('error', urlCheck.reason || 'Los addons de Stremio deben usar HTTPS.');
      return;
    }
    const newSource: SourceConfig = {
      id: `stremio-manual-${Date.now()}`,
      type: 'stremio',
      name: manualAddonName.trim() || 'Addon Stremio',
      enabled: true,
      createdAt: Date.now(),
      manifestUrl: manualAddonUrl.trim(),
      status: 'ok',
      statusMessage: 'Cargando manifest...',
    };
    upsertSource(newSource);
    setManualAddonName('');
    setManualAddonUrl('');
    await onSyncManualSource(newSource);
  };

  return (
    <div className="space-y-6" data-testid="stremio-source-panel">
      {/* CONNECTED STREMIO ACCOUNT DASHBOARD */}
      {stremioAccount ? (
        <div className="p-5 rounded-xl bg-[#121620] border border-violet-400/25 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-full bg-violet-500/20 border border-violet-400/40 text-violet-200 font-display font-bold flex items-center justify-center shrink-0">
                {(stremioAccount.fullname || stremioAccount.email || 'S')[0]?.toUpperCase()}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-display text-sm font-bold text-white truncate">
                    {stremioAccount.fullname || stremioAccount.email}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-semibold text-emerald-300">
                    <CheckCircle2 className="w-3 h-3" />
                    <span>Conectado</span>
                  </span>
                </div>
                <div className="text-xs text-slate-400 truncate mt-0.5 flex flex-wrap items-center gap-2">
                  <span>{stremioAccount.email}</span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1 text-violet-200">
                    <Library className="w-3 h-3" />
                    {stremioAccount.syncedLibraryCount || 0} títulos en biblioteca
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={loginBusy}
                onClick={() =>
                  void syncWithAuthKey(
                    stremioAccount.authKey,
                    stremioAccount.email,
                    stremioAccount.fullname,
                    stremioAccount.userId
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loginBusy ? 'animate-spin' : ''}`} />
                <span>Resincronizar ahora</span>
              </button>
              <button
                type="button"
                disabled={loginBusy}
                onClick={() => void handleDisconnect()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-xs font-medium text-rose-200 cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Desconectar</span>
              </button>
            </div>
          </div>

          {syncStage && (
            <div className="p-3 rounded-lg bg-violet-500/10 border border-violet-400/25 flex items-center gap-2.5 text-xs text-violet-200">
              <Loader2 className="w-4 h-4 animate-spin shrink-0 text-violet-300" />
              <span>{syncStage}</span>
            </div>
          )}

          {localError && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-400/30 flex items-start gap-2 text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
              <span>{localError}</span>
            </div>
          )}

          {/* Synced Addons with Individual Enable/Disable Switches + Health Probe */}
          <div className="space-y-2 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-300">
                Addons importados de tu cuenta Stremio ({accountAddons.length})
              </div>
              {allStremioAddons.length > 0 && (
                <button
                  type="button"
                  disabled={checkingAddons}
                  onClick={() => void handleCheckAllAddons()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-[11px] font-semibold text-sky-200 cursor-pointer disabled:opacity-50"
                >
                  {checkingAddons ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                  <span>Comprobar todos los complementos</span>
                </button>
              )}
            </div>

            {accountAddons.length === 0 ? (
              <div className="p-3.5 rounded-xl bg-[#090B10]/70 border border-white/[0.06] text-xs text-slate-400">
                No se detectaron addons en tu cuenta. Instala addons en Stremio y pulsa «Resincronizar ahora».
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {accountAddons.map((addon) => {
                  const resList = addon.stremioResources || (addon.supportsStream ? ['stream'] : ['catalog']);
                  const health = addonHealthMap[addon.id];
                  return (
                    <div
                      key={addon.id}
                      className="flex items-start justify-between gap-3 p-3 rounded-xl bg-[#090B10]/80 border border-white/[0.08]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-white truncate">{addon.name}</span>
                          {health?.version && (
                            <span className="text-[10px] font-mono text-slate-400">v{health.version}</span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          {resList.map((r) => (
                            <span
                              key={r}
                              className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                                r === 'stream'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : r === 'meta'
                                  ? 'bg-sky-500/15 text-sky-300'
                                  : 'bg-white/[0.08] text-slate-300'
                              }`}
                            >
                              {r === 'stream' ? 'Streams' : r === 'meta' ? 'Meta' : 'Catálogo'}
                            </span>
                          ))}
                          {health && (
                            <span
                              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                health.status === 'Operativo'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-amber-500/15 text-amber-200'
                              }`}
                            >
                              {health.status} · {health.latencyMs} ms
                            </span>
                          )}
                        </div>
                        {health?.lastError && (
                          <div className="text-[10px] text-amber-300/90 mt-1 line-clamp-2">
                            {health.lastError}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleSourceEnabled(addon.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer shrink-0 ${
                          addon.enabled
                            ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30'
                            : 'bg-white/[0.05] text-slate-400 border border-white/10'
                        }`}
                      >
                        {addon.enabled ? 'Activo' : 'Inactivo'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* DISCONNECTED: EMAIL + PASSWORD STREMIO LOGIN + HONEST GOOGLE NOTE + COLLAPSIBLE AUTHKEY */
        <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
          <div>
            <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Tv className="w-4 h-4 text-violet-400" />
              <span>Conectar cuenta de Stremio</span>
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Trae automáticamente todos tus addons instalados (catálogo, metadatos y streams) y sincroniza tu Biblioteca, Continuar viendo y Vistos.
            </p>
          </div>

          <form onSubmit={handleLoginSubmit} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="email"
                autoComplete="email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="Correo de tu cuenta Stremio"
                aria-label="Correo de Stremio"
                className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2.5 text-xs text-white placeholder:text-slate-500"
              />
              <input
                type="password"
                autoComplete="current-password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="Contraseña de Stremio (no se guarda)"
                aria-label="Contraseña de Stremio"
                className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2.5 text-xs text-white placeholder:text-slate-500"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Tu contraseña nunca se almacena; solo guardamos tu authKey dentro del estado cifrado.</span>
              </span>
              <button
                type="submit"
                data-testid="stremio-login-btn"
                disabled={loginBusy}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-violet-500 hover:bg-violet-400 text-white text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
              >
                {loginBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                <span>Conectar cuenta de Stremio</span>
              </button>
            </div>
          </form>

          {/* Honest, crystal-clear explanation about Google OAuth & Stremio */}
          <div className="p-3.5 rounded-xl bg-sky-500/10 border border-sky-400/20 flex items-start gap-2.5 text-xs text-slate-300">
            <Info className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong className="text-white">Nota sobre Google:</strong> el botón «Continuar con Google» de OmniStream es para tu cuenta de OmniStream. Stremio no dispone de OAuth público de Google para aplicaciones de terceros, por lo que la conexión oficial de Stremio utiliza tu correo y contraseña (o tu <code className="text-sky-300">authKey</code> si entraste en Stremio con Facebook/Apple).
            </p>
          </div>

          {syncStage && (
            <div className="p-3 rounded-lg bg-violet-500/10 border border-violet-400/25 flex items-center gap-2.5 text-xs text-violet-200">
              <Loader2 className="w-4 h-4 animate-spin shrink-0 text-violet-300" />
              <span>{syncStage}</span>
            </div>
          )}

          {localError && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-400/30 flex items-start gap-2 text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
              <span>{localError}</span>
            </div>
          )}

          {/* Collapsible authKey fallback */}
          <div className="border-t border-white/[0.08] pt-3">
            <button
              type="button"
              onClick={() => setShowAuthKeyFallback((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${showAuthKeyFallback ? 'rotate-180' : ''}`}
              />
              <span>¿Tu cuenta no usa contraseña o falla el login? Pega tu authKey</span>
            </button>

            {showAuthKeyFallback && (
              <form onSubmit={handleAuthKeySubmit} className="mt-3 flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  value={manualAuthKeyInput}
                  onChange={(e) => setManualAuthKeyInput(e.target.value)}
                  placeholder="Pega aquí tu authKey de Stremio Web..."
                  aria-label="authKey de Stremio"
                  className="flex-1 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  disabled={loginBusy}
                  className="px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  Sincronizar con authKey
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* COLLAPSIBLE MANUAL ADDON MANIFEST.JSON */}
      <div className="rounded-xl bg-[#121620] border border-white/[0.08] overflow-hidden">
        <button
          type="button"
          aria-expanded={showManualAddon}
          onClick={() => setShowManualAddon((v) => !v)}
          className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
        >
          <div>
            <div className="text-xs font-semibold text-slate-200">
              Instalar addon individual por URL (manifest.json)
            </div>
            <div className="text-[11px] text-slate-400">
              Añade addons HTTPS adicionales sin necesidad de vincular una cuenta de Stremio
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${showManualAddon ? 'rotate-180' : ''}`}
          />
        </button>

        {showManualAddon && (
          <form
            onSubmit={handleAddManualAddon}
            className="px-5 pb-5 pt-3 border-t border-white/[0.08] bg-[#0D111A] space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                value={manualAddonName}
                onChange={(e) => setManualAddonName(e.target.value)}
                placeholder="Nombre del addon (opcional)"
                aria-label="Nombre del addon Stremio"
                className="bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
              <input
                type="url"
                value={manualAddonUrl}
                onChange={(e) => setManualAddonUrl(e.target.value)}
                placeholder="https://.../manifest.json"
                aria-label="URL de manifest.json"
                className="sm:col-span-2 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Añadir Addon</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Manual Addons List */}
      {manualAddons.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-400">Addons añadidos manualmente</h4>
            {!stremioAccount && (
              <button
                type="button"
                disabled={checkingAddons}
                onClick={() => void handleCheckAllAddons()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-[11px] font-semibold text-sky-200 cursor-pointer disabled:opacity-50"
              >
                {checkingAddons ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                <span>Comprobar complementos</span>
              </button>
            )}
          </div>
          {manualAddons.map((src) => {
            const health = addonHealthMap[src.id];
            return (
              <div
                key={src.id}
                className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 p-3.5 rounded-xl bg-[#121620] border border-white/[0.08]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-display text-sm font-semibold text-white truncate">{src.name}</span>
                    <span className={`text-[11px] font-medium ${src.enabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                      {src.enabled ? 'Activo' : 'Desactivado'}
                    </span>
                    {health && (
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                          health.status === 'Operativo'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-amber-500/15 text-amber-200'
                        }`}
                      >
                        {health.status} · {health.latencyMs} ms
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400 truncate mt-0.5">
                    {health?.lastError || src.statusMessage || 'Complemento HTTPS configurado'}
                  </div>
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
                    aria-label={`Eliminar addon ${src.name}`}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
