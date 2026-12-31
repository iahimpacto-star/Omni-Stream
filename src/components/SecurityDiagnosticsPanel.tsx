import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Monitor,
  RefreshCw,
  Shield,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tv,
  Unlock,
  Upload,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useMediaStore } from '../context/MediaStore';
import { usePlatform } from '../context/PlatformContext';
import {
  decryptBackupWithPassword,
  encryptBackupWithPassword,
  isEncryptedBackupPayload,
} from '../services/cryptoService';
import {
  checkAllEdgeFunctionsHealth,
  type EdgeFunctionHealthResult,
} from '../services/edgeHealthService';
import {
  disablePinLock,
  enablePinLock,
  isPinEnabled,
  verifyStoredPin,
} from '../services/pinLockService';
import {
  formatSanitizedDiagnosticsLog,
  runFullConnectionDiagnostics,
  type FullDiagnosticsReport,
} from '../services/diagnosticsService';
import {
  buildAnonymizedPlexReport,
  type TitlePipelineTrace,
} from '../services/plexDiagnostics';
import type { PerformanceMode } from '../types/media';
import type { PlatformOverride } from '../utils/platformDetector';

interface SecurityDiagnosticsPanelProps {
  onShowMessage: (type: 'ok' | 'error', text: string) => void;
  onOpenTvLink?: () => void;
  onOpenSetupWizard?: () => void;
}

export const SecurityDiagnosticsPanel: React.FC<SecurityDiagnosticsPanelProps> = ({
  onShowMessage,
  onOpenTvLink,
  onOpenSetupWizard,
}) => {
  const {
    state,
    discoverEngine,
    plexAuditRows,
    locateTitleInPlex,
    clearImageCacheOnly,
    updateSettings,
    exportConfigJson,
    exportSafeLayoutJson,
    importConfigJson,
    applyRemoteVault,
    resetAllData,
  } = useMediaStore();

  const {
    configStatus,
    user,
    localPreviewActive,
    e2eeStatus,
    cloudSyncStatus,
    lastSyncedAt,
    lastSyncError,
    configureOrUnlockE2ee,
    syncNow,
    signOutSecure,
  } = useAuth();

  const {
    mode,
    detectedMode,
    override,
    reason,
    isNativeCapacitor,
    nativePlatformName,
    setPlatformOverride,
  } = usePlatform();

  // E2EE passphrase state
  const [passphrase, setPassphrase] = useState('');
  const [passphraseConfirm, setPassphraseConfirm] = useState('');
  const [e2eeBusy, setE2eeBusy] = useState(false);

  // PIN lock state
  const [pinActive, setPinActive] = useState<boolean>(() => isPinEnabled());
  const [pinInput, setPinInput] = useState('');
  const [pinCurrent, setPinCurrent] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  // Encrypted backup export/import state
  const [backupPass, setBackupPass] = useState('');
  const [pendingEncryptedImport, setPendingEncryptedImport] = useState<string | null>(null);
  const [importPass, setImportPass] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);

  // Live Edge Functions health traffic light + Full Connections Diagnostics
  const [edgeHealth, setEdgeHealth] = useState<EdgeFunctionHealthResult[] | null>(null);
  const [edgeChecking, setEdgeChecking] = useState(false);
  const [fullDiagReport, setFullDiagReport] = useState<FullDiagnosticsReport | null>(null);
  const [fullDiagBusy, setFullDiagBusy] = useState(false);
  const [locateQuery, setLocateQuery] = useState('');
  const [locateResult, setLocateResult] = useState<TitlePipelineTrace | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  const handleCheckEdgeFunctions = async () => {
    setEdgeChecking(true);
    const res = await checkAllEdgeFunctionsHealth();
    setEdgeHealth(res);
    setEdgeChecking(false);
  };

  const handleRunFullDiagnostics = async () => {
    setFullDiagBusy(true);
    try {
      const report = await runFullConnectionDiagnostics({
        sources: state.sources,
        customMedia: state.customMedia,
        customChannels: state.customChannels,
        epgCount: state.customEpg.length,
        tmdbApiKey: state.settings.tmdbApiKey,
        hasPlexAccount: Boolean(state.plexAccount?.authToken),
      });
      setFullDiagReport(report);
      onShowMessage(
        'ok',
        `Comprobación completada: ${report.summary.ok} operativos · ${report.summary.warnings} avisos · ${report.summary.errors} errores.`
      );
    } finally {
      setFullDiagBusy(false);
    }
  };

  const handleExportSanitizedLog = () => {
    if (!fullDiagReport) return;
    const text = formatSanitizedDiagnosticsLog(fullDiagReport);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `omnistream-diagnostico-sanitizado-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    onShowMessage('ok', 'Registro de diagnóstico sanitizado (sin tokens ni contraseñas) exportado.');
  };

  const handleConfigureE2ee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (passphrase.trim().length < 8) {
      onShowMessage('error', 'La frase maestra debe tener al menos 8 caracteres.');
      return;
    }
    if (e2eeStatus === 'unconfigured' && passphrase !== passphraseConfirm) {
      onShowMessage('error', 'Las frases maestras no coinciden.');
      return;
    }
    setE2eeBusy(true);
    const res = await configureOrUnlockE2ee(passphrase, state);
    setE2eeBusy(false);
    if (!res.ok) {
      onShowMessage('error', res.error || 'No se pudo configurar/desbloquear E2EE.');
      return;
    }
    if (res.pulledPayload) {
      applyRemoteVault(res.pulledPayload);
    }
    setPassphrase('');
    setPassphraseConfirm('');
    onShowMessage(
      'ok',
      res.pulledPayload
        ? 'Bóveda E2EE desbloqueada y sincronizada con tus dispositivos.'
        : 'Cifrado E2EE (AES-GCM-256) activado y guardado en la nube.'
    );
  };

  const handleManualSync = async () => {
    setE2eeBusy(true);
    const res = await syncNow(state);
    setE2eeBusy(false);
    if (!res.ok) {
      onShowMessage('error', res.error || 'Error sincronizando datos cifrados.');
      return;
    }
    if (res.pulledPayload) {
      applyRemoteVault(res.pulledPayload);
    }
    onShowMessage('ok', 'Sincronización cifrada completada correctamente.');
  };

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}$/.test(pinInput)) {
      onShowMessage('error', 'El PIN debe constar exactamente de 4 dígitos numéricos.');
      return;
    }
    setPinBusy(true);
    try {
      await enablePinLock(pinInput);
      setPinActive(true);
      setPinInput('');
      onShowMessage('ok', 'PIN de 4 dígitos activado para Ajustes, Fuentes, Gestor de Canales y salida de Perfil Infantil.');
    } catch (err) {
      onShowMessage('error', err instanceof Error ? err.message : 'Error guardando el PIN.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleDisablePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}$/.test(pinCurrent)) {
      onShowMessage('error', 'Introduce tu PIN actual de 4 dígitos para desactivarlo.');
      return;
    }
    setPinBusy(true);
    const res = await verifyStoredPin(pinCurrent);
    setPinBusy(false);
    if (!res.ok) {
      onShowMessage('error', res.error || 'PIN incorrecto.');
      return;
    }
    disablePinLock();
    setPinActive(false);
    setPinCurrent('');
    onShowMessage('ok', 'Bloqueo por PIN desactivado.');
  };

  const downloadBlob = (content: string, filename: string) => {
    const blob = new Blob([content], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportEncryptedBackup = async () => {
    if (backupPass.trim().length < 6) {
      onShowMessage('error', 'Introduce una contraseña de al menos 6 caracteres para cifrar el backup.');
      return;
    }
    setBackupBusy(true);
    try {
      const encrypted = await encryptBackupWithPassword(JSON.parse(exportConfigJson()), backupPass);
      const slug = (state.settings.appName || 'omnistream').toLowerCase().replace(/\s+/g, '-');
      downloadBlob(JSON.stringify(encrypted, null, 2), `${slug}-backup-cifrado.omnistream.json`);
      setBackupPass('');
      onShowMessage('ok', 'Copia cifrada (AES-GCM-256) descargada. Guarda la contraseña para restaurarla.');
    } catch (err) {
      onShowMessage('error', err instanceof Error ? err.message : 'Error cifrando la copia.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleExportLayoutOnlyBackup = () => {
    const slug = (state.settings.appName || 'omnistream').toLowerCase().replace(/\s+/g, '-');
    downloadBlob(exportSafeLayoutJson(), `${slug}-solo-diseno-sin-credenciales.json`);
    onShowMessage('ok', 'Backup sin credenciales (solo orden de canales, grupos, perfiles y diseño) descargado.');
  };

  const handleImportFile = (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      try {
        const parsed = JSON.parse(raw);
        if (isEncryptedBackupPayload(parsed)) {
          setPendingEncryptedImport(raw);
          setImportPass('');
          onShowMessage('ok', 'Backup cifrado detectado. Introduce su contraseña para descifrar y restaurar.');
          return;
        }
      } catch {
        // Fall through to standard validator error
      }
      const res = importConfigJson(raw);
      if (res.ok) {
        onShowMessage('ok', 'Configuración restaurada correctamente desde el archivo JSON.');
      } else {
        onShowMessage('error', res.error || 'Archivo JSON inválido.');
      }
    };
    reader.readAsText(file);
  };

  const handleConfirmEncryptedImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingEncryptedImport || !importPass) return;
    setBackupBusy(true);
    try {
      const parsed = JSON.parse(pendingEncryptedImport);
      const decrypted = await decryptBackupWithPassword<Record<string, unknown>>(parsed, importPass);
      const res = importConfigJson(JSON.stringify(decrypted));
      if (!res.ok) {
        onShowMessage('error', res.error || 'El contenido descifrado no tiene un formato válido.');
      } else {
        setPendingEncryptedImport(null);
        setImportPass('');
        onShowMessage('ok', 'Backup cifrado descifrado y restaurado con éxito.');
      }
    } catch (err) {
      onShowMessage('error', err instanceof Error ? err.message : 'Contraseña incorrecta para este backup.');
    } finally {
      setBackupBusy(false);
    }
  };

  const modeLabels: Record<PlatformOverride, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
    auto: { label: `Automático (${detectedMode.toUpperCase()})`, icon: Activity },
    tv: { label: 'Google TV (10-foot)', icon: Tv },
    mobile: { label: 'Móvil táctil', icon: Smartphone },
    desktop: { label: 'Escritorio', icon: Monitor },
  };

  return (
    <div className="space-y-6" data-testid="security-diagnostics-panel">
      {/* 1. Account & Cloud E2EE Sync */}
      <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
              <Cloud className="w-4 h-4 text-sky-400" />
              <span>Cuenta y Sincronización Cifrada (E2EE)</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Tus credenciales (Plex, Xtream, TMDB), perfiles, orden de canales y Continuar Viendo se cifran localmente con AES-GCM-256 antes de subir a Supabase.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenSetupWizard && (
              <button
                type="button"
                data-testid="open-setup-wizard-btn"
                onClick={onOpenSetupWizard}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/15 text-xs font-semibold text-white cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                <span>Asistente de conexión Supabase y Google</span>
              </button>
            )}
            {user && onOpenTvLink && (
              <button
                type="button"
                onClick={onOpenTvLink}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-xs font-semibold text-sky-200 cursor-pointer"
              >
                <Tv className="w-3.5 h-3.5" />
                <span>Vincular mi Google TV</span>
              </button>
            )}
            {user && (
              <button
                type="button"
                onClick={() => void signOutSecure(() => resetAllData())}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-xs font-semibold text-rose-200 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Cerrar sesión segura</span>
              </button>
            )}
          </div>
        </div>

        {user ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#090B10] border border-white/10 text-xs">
              <span className="text-slate-300">
                Sesión activa: <strong className="text-white">{user.email}</strong>
              </span>
              <span
                className={`font-mono text-[11px] font-semibold ${
                  e2eeStatus === 'unlocked'
                    ? 'text-emerald-300'
                    : e2eeStatus === 'needs_passphrase'
                    ? 'text-amber-300'
                    : 'text-sky-300'
                }`}
              >
                {e2eeStatus === 'unlocked'
                  ? 'E2EE Desbloqueado (Clave no extraíble en IndexedDB)'
                  : e2eeStatus === 'needs_passphrase'
                  ? 'Bóveda remota detectada · Introduce tu frase maestra'
                  : 'E2EE pendiente de activar'}
              </span>
            </div>

            {e2eeStatus !== 'unlocked' ? (
              <form onSubmit={handleConfigureE2ee} className="space-y-3 p-3.5 rounded-xl bg-[#090B10] border border-white/10">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="password"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder={
                      e2eeStatus === 'needs_passphrase'
                        ? 'Tu frase maestra para descifrar la nube...'
                        : 'Crea tu frase maestra (mín. 8 caracteres)...'
                    }
                    className="bg-[#121620] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />
                  {e2eeStatus === 'unconfigured' && (
                    <input
                      type="password"
                      value={passphraseConfirm}
                      onChange={(e) => setPassphraseConfirm(e.target.value)}
                      placeholder="Confirmar frase maestra..."
                      className="bg-[#121620] border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                    />
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500">
                    PBKDF2 (310.000 iteraciones) + AES-GCM-256 · Nunca se envía tu frase al servidor.
                  </span>
                  <button
                    type="submit"
                    disabled={e2eeBusy}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>
                      {e2eeBusy
                        ? 'Derivando clave...'
                        : e2eeStatus === 'needs_passphrase'
                        ? 'Desbloquear y sincronizar'
                        : 'Activar E2EE y subir estado'}
                    </span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-slate-400">
                  {lastSyncedAt
                    ? `Última sincronización: ${new Date(lastSyncedAt).toLocaleString('es-ES')}`
                    : 'Listo para sincronizar con tus dispositivos.'}
                  {lastSyncError && <span className="text-rose-300 ml-2">· {lastSyncError}</span>}
                </span>
                <button
                  type="button"
                  disabled={e2eeBusy || cloudSyncStatus === 'syncing'}
                  onClick={() => void handleManualSync()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${cloudSyncStatus === 'syncing' ? 'animate-spin' : ''}`} />
                  <span>Sincronizar ahora</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="px-3.5 py-3 rounded-xl bg-[#090B10] border border-white/10 text-xs text-slate-400">
            {localPreviewActive
              ? 'Modo local activo: tus perfiles, listas y ajustes se guardan automáticamente en este dispositivo. La nube cifrada E2EE y el emparejamiento QR con Google TV son opcionales y se activan automáticamente al añadir VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY.'
              : 'Inicia sesión con tu cuenta de OmniStream para activar la sincronización cifrada.'}
          </div>
        )}
      </div>

      {/* 2. Platform Mode Override (Auto / Google TV / Mobile / Desktop) */}
      <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-bold text-white">Modo de interfaz y dispositivo</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Detectado automáticamente: <strong className="text-slate-200 uppercase">{detectedMode}</strong> ({reason})
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-testid="platform-override-selector">
          {(['auto', 'tv', 'mobile', 'desktop'] as PlatformOverride[]).map((opt) => {
            const cfg = modeLabels[opt];
            const Icon = cfg.icon;
            const active = override === opt;
            return (
              <button
                key={opt}
                type="button"
                onClick={() => {
                  setPlatformOverride(opt);
                  onShowMessage('ok', `Modo de interfaz actualizado a: ${cfg.label}.`);
                }}
                className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-500/20 border-sky-400/50 text-white'
                    : 'bg-[#090B10] border-white/10 text-slate-300 hover:border-white/25'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{cfg.label}</span>
              </button>
            );
          })}
        </div>

        {/* Performance Mode & Mobile Data Saver */}
        <div className="pt-3 border-t border-white/[0.06] grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label htmlFor="performance-mode-select" className="block text-xs text-slate-400 mb-1.5">
              Modo rendimiento (equipos modestos / TV)
            </label>
            <select
              id="performance-mode-select"
              value={state.settings.performanceMode || 'auto'}
              onChange={(e) => updateSettings({ performanceMode: e.target.value as PerformanceMode })}
              className="w-full bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs text-white"
            >
              <option value="auto">Automático</option>
              <option value="normal">Normal (animaciones completas)</option>
              <option value="performance">Rendimiento (reduce animaciones y efectos)</option>
            </select>
          </div>
          <label className="flex items-start justify-between gap-3 p-3 rounded-xl bg-[#090B10] border border-white/[0.08] cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-white">Ahorro de datos móviles</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Prioriza menor consumo de datos y descargas ligeras en red móvil.
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(state.settings.mobileDataSaver)}
              onChange={(e) => updateSettings({ mobileDataSaver: e.target.checked })}
              className="mt-0.5 w-4 h-4 accent-sky-400 shrink-0 cursor-pointer"
            />
          </label>
        </div>
      </div>

      {/* 3. Parental & Settings 4-Digit PIN Lock */}
      <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
              {pinActive ? <Lock className="w-4 h-4 text-emerald-400" /> : <Unlock className="w-4 h-4 text-slate-400" />}
              <span>Control parental y PIN de Ajustes (4 dígitos)</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Protege Ajustes, Fuentes, Gestor de Canales y salida del Perfil Infantil con hash PBKDF2 con sal y bloqueo progresivo tras 5 fallos.
            </p>
          </div>
          <span
            data-testid="pin-status-badge"
            className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-semibold border ${
              pinActive
                ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                : 'bg-white/[0.05] border-white/10 text-slate-400'
            }`}
          >
            {pinActive ? 'PIN Activo' : 'Desactivado'}
          </span>
        </div>

        {!pinActive ? (
          <form onSubmit={handleSavePin} className="flex flex-wrap items-center gap-2.5 pt-1">
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="Nuevo PIN (4 dígitos)"
              aria-label="Nuevo PIN de 4 dígitos"
              className="w-56 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono tracking-widest placeholder:font-sans placeholder:tracking-normal text-white placeholder:text-slate-500"
            />
            <button
              type="submit"
              disabled={pinBusy || pinInput.length !== 4}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Activar PIN</span>
            </button>
          </form>
        ) : (
          <form onSubmit={handleDisablePin} className="flex flex-wrap items-center gap-2.5 pt-1">
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={pinCurrent}
              onChange={(e) => setPinCurrent(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="PIN actual (4 dígitos)"
              aria-label="PIN actual para desactivar"
              className="w-56 bg-[#090B10] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono tracking-widest placeholder:font-sans placeholder:tracking-normal text-white placeholder:text-slate-500"
            />
            <button
              type="submit"
              disabled={pinBusy || pinCurrent.length !== 4}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 text-rose-200 text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5" />
              <span>Desactivar PIN</span>
            </button>
          </form>
        )}
      </div>

      {/* 4. Real-Time Diagnostics & Security Panel */}
      <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4" data-testid="diagnostics-grid">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Diagnóstico real de conexiones y Seguridad</span>
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="diag-check-all-connections-btn"
              disabled={fullDiagBusy}
              onClick={() => void handleRunFullDiagnostics()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-xs font-semibold text-emerald-200 cursor-pointer disabled:opacity-50"
            >
              {fullDiagBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
              <span>Comprobar todas las conexiones</span>
            </button>
            {fullDiagReport && (
              <button
                type="button"
                onClick={handleExportSanitizedLog}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-xs font-semibold text-white cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Exportar log sin credenciales</span>
              </button>
            )}
            <button
              type="button"
              data-testid="diag-check-edge-btn"
              disabled={edgeChecking}
              onClick={() => void handleCheckEdgeFunctions()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-xs font-semibold text-sky-200 cursor-pointer disabled:opacity-50"
            >
              {edgeChecking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>Verificar Edge Functions</span>
            </button>
          </div>
        </div>

        {/* Full Real Connections Diagnostics Results */}
        {fullDiagReport && (
          <div className="space-y-2.5 pt-2 border-t border-white/[0.07]" data-testid="full-diagnostics-results">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-emerald-200">
                {fullDiagReport.summary.ok} operativos · {fullDiagReport.summary.warnings} avisos ·{' '}
                {fullDiagReport.summary.errors} errores
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                {new Date(fullDiagReport.generatedAt).toLocaleTimeString('es-ES')}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {fullDiagReport.items.map((chk) => {
                const isOk = chk.status === 'Operativo';
                const isWarn =
                  chk.status === 'Conectado con limitaciones' ||
                  chk.status === 'Sin contenido' ||
                  chk.status === 'Requiere autenticación' ||
                  chk.status === 'Pendiente de comprobación';
                return (
                  <div
                    key={chk.id}
                    className="p-3 rounded-xl bg-[#090B10] border border-white/[0.08] space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white truncate">{chk.name}</span>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded shrink-0 ${
                          isOk
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : isWarn
                            ? 'bg-amber-500/15 text-amber-200'
                            : 'bg-rose-500/15 text-rose-200'
                        }`}
                      >
                        {chk.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-300 leading-snug">{chk.detail}</div>
                    {chk.recommendation && (
                      <div className="text-[10px] text-sky-300">{chk.recommendation}</div>
                    )}
                    {chk.latencyMs !== undefined && (
                      <div className="text-[10px] font-mono text-slate-500">Latencia: {chk.latencyMs} ms</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          <div className="p-3 rounded-xl bg-[#090B10] border border-white/[0.08]">
            <div className="text-[11px] text-slate-400">Modo detectado</div>
            <div className="text-xs font-semibold text-white mt-0.5 uppercase">
              {mode} {override !== 'auto' ? '(manual)' : '(auto)'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#090B10] border border-white/[0.08]">
            <div className="text-[11px] text-slate-400">Estado Supabase</div>
            <div className="text-xs font-semibold text-white mt-0.5">
              {user
                ? 'Sesión verificada (HTTPS)'
                : configStatus.configured
                ? 'Configurado (sin sesión)'
                : 'Modo local (sin env vars)'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#090B10] border border-white/[0.08]">
            <div className="text-[11px] text-slate-400">Estado E2EE</div>
            <div className="text-xs font-semibold text-white mt-0.5">
              {e2eeStatus === 'unlocked'
                ? 'AES-GCM-256 Activo'
                : e2eeStatus === 'needs_passphrase'
                ? 'Bloqueado (requiere frase)'
                : 'Sin activar'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#090B10] border border-white/[0.08]">
            <div className="text-[11px] text-slate-400">Entorno de ejecución</div>
            <div className="text-xs font-semibold text-white mt-0.5">
              {isNativeCapacitor
                ? `APK Nativo (${nativePlatformName} · CapacitorHttp)`
                : 'Navegador Web / PWA'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#090B10] border border-white/[0.08]">
            <div className="text-[11px] text-slate-400">Motor de catálogo</div>
            <div className="text-xs font-semibold text-white mt-0.5">
              {discoverEngine === 'tmdb' ? 'TMDB (enriquecido HTTPS)' : 'Cinemeta (público HTTPS)'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#090B10] border border-white/[0.08]">
            <div className="text-[11px] text-slate-400">Última sincronización</div>
            <div className="text-xs font-semibold text-white mt-0.5 font-mono">
              {lastSyncedAt ? new Date(lastSyncedAt).toLocaleTimeString('es-ES') : 'Sin sincronizar'}
            </div>
          </div>
        </div>

        {/* Edge Functions Traffic-Light Monitor */}
        <div className="pt-2 border-t border-white/[0.07] space-y-2" data-testid="edge-health-traffic-light">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-200">
              Semáforo de Supabase Edge Functions (m3u-proxy · external-auth-bridge · tv-pair-init)
            </span>
            {!edgeHealth && (
              <span className="text-[11px] text-slate-500">Pulsa «Verificar Edge Functions» para comprobar</span>
            )}
          </div>

          {edgeHealth && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {edgeHealth.map((fn) => {
                const isOnline = fn.status === 'online';
                const isNotDeployed = fn.status === 'not_deployed';
                const isNotConfigured = fn.status === 'not_configured';
                return (
                  <div
                    key={fn.name}
                    className="p-3 rounded-xl bg-[#090B10] border border-white/[0.08] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <code className="text-xs font-mono font-semibold text-white">{fn.label}</code>
                      {isOnline ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                          <CheckCircle2 className="w-3 h-3" />
                          Online
                        </span>
                      ) : isNotDeployed ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200">
                          <AlertTriangle className="w-3 h-3" />
                          No desplegada
                        </span>
                      ) : isNotConfigured ? (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white/10 text-slate-300">
                          Sin configurar
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-200">
                          <XCircle className="w-3 h-3" />
                          Error de red
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 leading-snug">{fn.detail}</div>
                    {fn.latencyMs ? (
                      <div className="text-[10px] font-mono text-slate-500">Latencia: {fn.latencyMs} ms</div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 5. Two-Mode Secure Backup Export & Import */}
      <div className="p-5 rounded-xl bg-[#121620] border border-white/[0.08] space-y-4">
        <div>
          <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
            <Shield className="w-4 h-4 text-sky-400" />
            <span>Copias de seguridad seguras (2 modos)</span>
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Nunca exportes tokens o contraseñas en texto plano: elige un backup cifrado con contraseña (AES-GCM-256) o un backup sin credenciales solo con diseño, perfiles y orden de canales.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Mode A: Password-encrypted backup */}
          <div className="p-3.5 rounded-xl bg-[#090B10] border border-white/10 space-y-2.5">
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>1. Backup cifrado con contraseña (Recomendado)</span>
            </div>
            <p className="text-[11px] text-slate-400">
              Incluye fuentes, tokens y ajustes protegidos con AES-GCM-256 + PBKDF2.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="password"
                value={backupPass}
                onChange={(e) => setBackupPass(e.target.value)}
                placeholder="Contraseña de cifrado (mín. 6)..."
                aria-label="Contraseña para backup cifrado"
                className="flex-1 bg-[#121620] border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white placeholder:text-slate-500"
              />
              <button
                type="button"
                disabled={backupBusy || backupPass.trim().length < 6}
                onClick={() => void handleExportEncryptedBackup()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Exportar</span>
              </button>
            </div>
          </div>

          {/* Mode B: Credential-free layout-only backup */}
          <div className="p-3.5 rounded-xl bg-[#090B10] border border-white/10 flex flex-col justify-between space-y-2.5">
            <div>
              <div className="text-xs font-semibold text-white">
                2. Backup sin credenciales (solo diseño y orden)
              </div>
              <p className="text-[11px] text-slate-400 mt-1">
                Elimina automáticamente tokens de Plex, usuarios/contraseñas Xtream, API Key TMDB y URLs privadas.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportLayoutOnlyBackup}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-xs font-semibold text-white cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar solo diseño y orden</span>
            </button>
          </div>
        </div>

        {/* Diagnóstico > Localizar título + Informe Plex anonimizado */}
        <div
          data-testid="plex-title-locator-panel"
          className="p-4 rounded-xl bg-[#090B10] border border-[#303846] space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-[#F7F9FC]">
                Diagnóstico &gt; Localizar título (local)
              </div>
              <p className="text-[11px] text-[#BCC5D2] mt-0.5">
                Comprueba exactamente hasta qué paso llegó una película o serie de Plex (API, conversor, caché, unificación y filtros).
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                const text = buildAnonymizedPlexReport(plexAuditRows);
                const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `omnistream-plex-diagnostico-anonimizado-${new Date().toISOString().slice(0, 10)}.txt`;
                a.click();
                URL.revokeObjectURL(url);
                onShowMessage(
                  'ok',
                  'Informe Plex anonimizado exportado (sin tokens, URLs privadas ni historial).'
                );
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#202632] hover:bg-[#303846] text-xs font-medium text-[#F7F9FC] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar diagnóstico Plex anonimizado</span>
            </button>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setLocateResult(locateTitleInPlex(locateQuery));
            }}
            className="flex flex-wrap sm:flex-nowrap items-center gap-2"
          >
            <input
              type="text"
              data-testid="locate-title-input"
              value={locateQuery}
              onChange={(e) => setLocateQuery(e.target.value)}
              placeholder="Escribe el título que ves en Plex (ej. Blade Runner 2049)..."
              className="flex-1 min-w-[200px] bg-[#141821] border border-[#303846] focus:border-[#8CCAFF] rounded-lg px-3 py-2 text-xs text-[#F7F9FC] placeholder:text-[#BCC5D2]/60"
            />
            <button
              type="submit"
              data-testid="locate-title-btn"
              className="px-4 py-2 rounded-lg bg-[#F7F9FC] text-[#10141C] text-xs font-semibold hover:bg-[#F7F9FC]/90 cursor-pointer shrink-0"
            >
              Localizar título
            </button>
          </form>

          {locateResult && (
            <div className="rounded-lg bg-[#141821] border border-[#303846] p-3 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#F7F9FC]">
                  {locateResult.matchedTitle || locateResult.query}
                </span>
                <span className="text-[11px] font-mono text-[#8CCAFF]">
                  Último paso presente: {locateResult.lastPresentStage}
                </span>
              </div>
              <p className="text-[11px] text-[#FFD080]">{locateResult.diagnosis}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                {locateResult.stages.map((st) => (
                  <div
                    key={st.stage}
                    className="flex items-start gap-2 rounded-md bg-[#090B10] px-2.5 py-1.5 border border-[#303846]/60"
                  >
                    {st.present ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#65D6A3] shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-[#FF9292] shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-[#F7F9FC]">{st.label}</div>
                      <div className="text-[11px] text-[#BCC5D2]">{st.detail}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Restore / Import + Separate Limpiar imágenes vs Borrar datos */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-xs font-semibold text-white transition-colors cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>Importar backup (cifrado o JSON)</span>
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => handleImportFile(e.target.files?.[0])}
              />
            </label>

            <button
              type="button"
              data-testid="clear-images-cache-btn"
              onClick={async () => {
                await clearImageCacheOnly();
                onShowMessage(
                  'ok',
                  'Caché de imágenes y carátulas limpiada. Tus fuentes, favoritos y progreso siguen intactos.'
                );
              }}
              className="px-3.5 py-2 rounded-xl bg-[#202632] hover:bg-[#303846] text-xs font-semibold text-[#F7F9FC] transition-colors cursor-pointer"
            >
              Limpiar imágenes
            </button>
          </div>

          {!confirmResetOpen ? (
            <button
              type="button"
              onClick={() => setConfirmResetOpen(true)}
              className="px-3 py-2 rounded-xl text-xs font-semibold text-[#FF9292] hover:bg-[#FF9292]/10 transition-colors cursor-pointer"
            >
              Borrar datos
            </button>
          ) : (
            <div className="flex items-center gap-2 bg-[#FF9292]/10 border border-[#FF9292]/30 rounded-xl px-3 py-1.5">
              <span className="text-[11px] text-[#FF9292]">¿Confirmar borrado total?</span>
              <button
                type="button"
                onClick={() => {
                  resetAllData();
                  setConfirmResetOpen(false);
                  onShowMessage('ok', 'Datos locales restablecidos a los valores iniciales.');
                }}
                className="px-2.5 py-1 rounded-lg bg-[#FF9292] text-[#10141C] text-[11px] font-bold cursor-pointer"
              >
                Sí, borrar
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetOpen(false)}
                className="px-2 py-1 text-[11px] text-[#BCC5D2] hover:text-white cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          )}
        </div>

        {pendingEncryptedImport && (
          <form
            onSubmit={handleConfirmEncryptedImport}
            className="p-3.5 rounded-xl bg-sky-500/10 border border-sky-400/30 flex flex-wrap items-center gap-2.5"
          >
            <input
              type="password"
              value={importPass}
              onChange={(e) => setImportPass(e.target.value)}
              placeholder="Contraseña del backup cifrado..."
              className="flex-1 min-w-[200px] bg-[#090B10] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
            />
            <button
              type="submit"
              disabled={backupBusy || !importPass}
              className="px-3.5 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
            >
              Descifrar y restaurar
            </button>
            <button
              type="button"
              onClick={() => setPendingEncryptedImport(null)}
              className="px-3 py-2 rounded-lg text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              Cancelar
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
