import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Cloud,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  PlayCircle,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  checkAllEdgeFunctionsHealth,
  checkEdgeFunctionHealth,
  deriveSupabaseOAuthUrls,
  testSupabaseAuthConnection,
  type EdgeFunctionHealthResult,
} from '../services/edgeHealthService';

interface SetupWizardModalProps {
  onClose: () => void;
  initialOpenCard?: 1 | 2 | 3;
}

const CopyValueRow: React.FC<{
  label: string;
  value: string;
  hint?: string;
  copiedKey: string | null;
  itemKey: string;
  onCopy: (key: string, value: string) => void;
}> = ({ label, value, hint, copiedKey, itemKey, onCopy }) => {
  const isCopied = copiedKey === itemKey;
  return (
    <div className="p-3 rounded-xl bg-[#090B10] border border-white/10 space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <span className="text-[11px] font-medium text-slate-300">{label}</span>
        {hint && <span className="text-[10px] text-slate-500 break-all">{hint}</span>}
      </div>
      <div className="flex items-center gap-2">
        <code className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#121620] border border-white/[0.07] text-xs font-mono text-sky-200 truncate select-all">
          {value}
        </code>
        <button
          type="button"
          onClick={() => onCopy(itemKey, value)}
          data-testid={`copy-${itemKey}`}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors shrink-0 cursor-pointer ${
            isCopied
              ? 'bg-emerald-500/20 border border-emerald-400/40 text-emerald-200'
              : 'bg-white text-[#090B10] hover:bg-slate-200'
          }`}
        >
          {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{isCopied ? 'Copiado' : 'Copiar'}</span>
        </button>
      </div>
    </div>
  );
};

export const SetupWizardModal: React.FC<SetupWizardModalProps> = ({
  onClose,
  initialOpenCard = 1,
}) => {
  const { configStatus, signInWithGoogle } = useAuth();

  const [openCards, setOpenCards] = useState<Record<1 | 2 | 3, boolean>>({
    1: initialOpenCard === 1,
    2: initialOpenCard === 2,
    3: initialOpenCard === 3,
  });
  const [manualProjectRef, setManualProjectRef] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Live check states
  const [checkingFunctions, setCheckingFunctions] = useState(false);
  const [functionResults, setFunctionResults] = useState<EdgeFunctionHealthResult[] | null>(null);
  const [supabaseTesting, setSupabaseTesting] = useState(false);
  const [supabaseTestRes, setSupabaseTestRes] = useState<{
    ok: boolean;
    message: string;
    googleProviderEnabled?: boolean;
  } | null>(null);
  const [m3uChecking, setM3uChecking] = useState(false);
  const [m3uResult, setM3uResult] = useState<EdgeFunctionHealthResult | null>(null);
  const [oauthTesting, setOauthTesting] = useState(false);
  const [oauthMsg, setOauthMsg] = useState<string | null>(null);

  const isInIframe = useMemo(() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://tu-omnistream.app';

  const derived = useMemo(
    () => deriveSupabaseOAuthUrls(configStatus.url, currentOrigin, manualProjectRef),
    [configStatus.url, currentOrigin, manualProjectRef]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleCard = (num: 1 | 2 | 3) => {
    setOpenCards((prev) => ({ ...prev, [num]: !prev[num] }));
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Fallback for restricted clipboard contexts
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        // ignore
      }
      document.body.removeChild(ta);
    }
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 1800);
  };

  const handleVerifyAllFunctions = async () => {
    setCheckingFunctions(true);
    const res = await checkAllEdgeFunctionsHealth();
    setFunctionResults(res);
    setCheckingFunctions(false);
  };

  const handleTestSupabase = async () => {
    setSupabaseTesting(true);
    const res = await testSupabaseAuthConnection();
    setSupabaseTestRes(res);
    setSupabaseTesting(false);
  };

  const handleCheckM3uProxy = async () => {
    setM3uChecking(true);
    const res = await checkEdgeFunctionHealth('m3u-proxy');
    setM3uResult(res);
    setM3uChecking(false);
  };

  const handleTestGoogleOAuth = async () => {
    setOauthMsg(null);
    if (!configStatus.configured) {
      setOauthMsg(
        'Primero añade VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en tus variables de entorno para probar Google OAuth.'
      );
      return;
    }
    if (isInIframe) {
      setOauthMsg(
        'Estás en una vista previa embebida (iframe): Google bloquea el login dentro de iframes. Usa el botón «Abrir en pestaña nueva» abajo para probar Google OAuth real.'
      );
      return;
    }
    setOauthTesting(true);
    const res = await signInWithGoogle();
    setOauthTesting(false);
    if (!res.ok) {
      setOauthMsg(res.error || 'No se pudo iniciar el flujo de Google OAuth.');
    }
  };

  const renderStatusPill = (status: EdgeFunctionHealthResult['status']) => {
    if (status === 'online') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/35 text-[11px] font-semibold text-emerald-300">
          <CheckCircle2 className="w-3 h-3" />
          <span>Online</span>
        </span>
      );
    }
    if (status === 'not_deployed') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/35 text-[11px] font-semibold text-amber-200">
          <AlertTriangle className="w-3 h-3" />
          <span>No desplegada</span>
        </span>
      );
    }
    if (status === 'not_configured') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-500/20 border border-white/10 text-[11px] font-semibold text-slate-300">
          <span>Sin configurar</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 border border-rose-400/35 text-[11px] font-semibold text-rose-200">
        <XCircle className="w-3 h-3" />
        <span>Error de red</span>
      </span>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Asistente de conexión Supabase y Google"
      data-testid="setup-wizard-modal"
      className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6 bg-black/85 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl bg-[#0E121B] border border-white/15 rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between gap-4 bg-[#121620]/80">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-sky-500/20 border border-sky-400/35 text-sky-300 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-lg font-bold text-white truncate">
                Asistente visual de Supabase y Google OAuth
              </h2>
              <p className="text-xs text-slate-400 truncate">
                Despliegue 100% en la nube sin consola local + copia en 1 clic de cada URL exacta
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar asistente"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">
          {/* Auto-detected Environment Banner */}
          <div className="p-4 rounded-xl bg-[#121620] border border-white/[0.08] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white flex items-center gap-2">
                <Globe className="w-4 h-4 text-sky-400" />
                <span>Entorno detectado automáticamente</span>
              </span>
              <span
                className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                  configStatus.configured
                    ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                    : 'bg-amber-500/15 border-amber-400/30 text-amber-200'
                }`}
              >
                {configStatus.configured ? 'Supabase conectado' : 'Variables VITE_SUPABASE_* pendientes'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
              <div className="p-2.5 rounded-lg bg-[#090B10] border border-white/[0.07]">
                <div className="text-slate-400">URL Web actual</div>
                <div className="font-mono text-slate-100 truncate mt-0.5">{derived.supabaseSiteUrl}</div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#090B10] border border-white/[0.07]">
                <div className="text-slate-400">Deep Link Android / APK</div>
                <div className="font-mono text-emerald-300 truncate mt-0.5">{derived.supabaseAndroidRedirectUrl}</div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#090B10] border border-white/[0.07]">
                <div className="text-slate-400">Callback Supabase</div>
                <div className="font-mono text-sky-300 truncate mt-0.5">{derived.googleAuthorizedRedirectUri}</div>
              </div>
            </div>

            {!configStatus.configured && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                <label htmlFor="wizard-project-ref" className="text-[11px] text-slate-400 shrink-0">
                  Opcional: pega tu <strong className="text-slate-200">Project Ref</strong> de Supabase para rellenar tus URLs exactas:
                </label>
                <input
                  id="wizard-project-ref"
                  type="text"
                  value={manualProjectRef}
                  onChange={(e) => setManualProjectRef(e.target.value)}
                  placeholder="ej. abcdefghijklmnop"
                  className="flex-1 bg-[#090B10] border border-white/10 focus:border-sky-400 rounded-lg px-3 py-1.5 text-xs font-mono text-white placeholder:text-slate-500"
                />
              </div>
            )}
          </div>

          {/* ================= CARD 1: CLOUD DEPLOY EDGE FUNCTIONS ================= */}
          <div className="rounded-xl bg-[#121620] border border-white/[0.08] overflow-hidden">
            <button
              type="button"
              aria-expanded={openCards[1]}
              data-testid="wizard-card-1-toggle"
              onClick={() => toggleCard(1)}
              className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-7 h-7 rounded-lg bg-sky-500/20 text-sky-300 font-mono text-xs font-bold flex items-center justify-center shrink-0">
                  1
                </span>
                <div className="min-w-0">
                  <div className="font-display text-sm font-bold text-white">
                    Desplegar funciones en la nube (sin consola local)
                  </div>
                  <div className="text-[11px] text-slate-400">
                    GitHub Actions despliega automáticamente m3u-proxy, external-auth-bridge y TV QR Pairing
                  </div>
                </div>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${openCards[1] ? 'rotate-180' : ''}`}
              />
            </button>

            {openCards[1] && (
              <div className="px-5 pb-5 pt-3 border-t border-white/[0.08] space-y-3 bg-[#0D111A]">
                <p className="text-xs text-slate-300 leading-relaxed">
                  En tu repositorio de GitHub ve a{' '}
                  <strong className="text-white">Settings → Secrets and variables → Actions</strong>, añade estos 2 secretos y pulsa{' '}
                  <strong className="text-white">Actions → Deploy Supabase Edge Functions &amp; Schema → Run workflow</strong>:
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <CopyValueRow
                    label="Secreto 1 — Token personal de Supabase"
                    hint="supabase.com/dashboard/account/tokens"
                    value="SUPABASE_ACCESS_TOKEN"
                    itemKey="secret-token"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                  />
                  <CopyValueRow
                    label="Secreto 2 — ID de referencia del proyecto"
                    hint={derived.projectRef ? `Actual: ${derived.projectRef}` : 'Project Settings → General'}
                    value="SUPABASE_PROJECT_REF"
                    itemKey="secret-ref"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                  />
                </div>

                <CopyValueRow
                  label="Opcional — Aplicar supabase/schema.sql automáticamente"
                  hint="Contraseña de base de datos"
                  value="SUPABASE_DB_PASSWORD"
                  itemKey="secret-db-pass"
                  copiedKey={copiedKey}
                  onCopy={handleCopy}
                />

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <span className="text-[11px] text-slate-400">
                    Comprueba en vivo si tus funciones ya responden en la nube:
                  </span>
                  <button
                    type="button"
                    data-testid="wizard-verify-functions-btn"
                    disabled={checkingFunctions}
                    onClick={() => void handleVerifyAllFunctions()}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-[#090B10] text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {checkingFunctions ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>Verificar funciones ahora</span>
                  </button>
                </div>

                {functionResults && (
                  <div className="space-y-2 pt-1" data-testid="wizard-functions-results">
                    {functionResults.map((fn) => (
                      <div
                        key={fn.name}
                        className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[#090B10] border border-white/[0.08]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <code className="text-xs font-mono font-semibold text-white">{fn.label}</code>
                            {fn.latencyMs ? (
                              <span className="text-[10px] font-mono text-slate-500">{fn.latencyMs} ms</span>
                            ) : null}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">{fn.detail}</div>
                        </div>
                        {renderStatusPill(fn.status)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ================= CARD 2: GOOGLE OAUTH SETUP ================= */}
          <div className="rounded-xl bg-[#121620] border border-white/[0.08] overflow-hidden">
            <button
              type="button"
              aria-expanded={openCards[2]}
              data-testid="wizard-card-2-toggle"
              onClick={() => toggleCard(2)}
              className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-300 font-mono text-xs font-bold flex items-center justify-center shrink-0">
                  2
                </span>
                <div className="min-w-0">
                  <div className="font-display text-sm font-bold text-white">
                    Activar botón «Continuar con Google» (Web + APK Android)
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Copia y pega estas URLs exactas en Google Cloud Console y Supabase Authentication
                  </div>
                </div>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${openCards[2] ? 'rotate-180' : ''}`}
              />
            </button>

            {openCards[2] && (
              <div className="px-5 pb-5 pt-3 border-t border-white/[0.08] space-y-3 bg-[#0D111A]">
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-white">
                    A) En Google Cloud Console → APIs &amp; Services → Credentials → OAuth 2.0 Client → Authorized redirect URIs:
                  </div>
                  <CopyValueRow
                    label="Authorized redirect URI (pegar en Google Cloud Console)"
                    value={derived.googleAuthorizedRedirectUri}
                    itemKey="google-callback"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                  />
                </div>

                <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                  <div className="text-xs font-semibold text-white">
                    B) En Supabase → Authentication → URL Configuration → Redirect URLs (añade estas 2 URLs):
                  </div>
                  <CopyValueRow
                    label="1. Redirect URL Web (navegador y PWA)"
                    hint="Site URL + wildcard"
                    value={derived.supabaseWebRedirectUrl}
                    itemKey="supabase-web-redirect"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                  />
                  <CopyValueRow
                    label="2. Redirect URL Android / Google TV APK"
                    hint="Deep link nativo Capacitor"
                    value={derived.supabaseAndroidRedirectUrl}
                    itemKey="supabase-apk-redirect"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                  />
                  <CopyValueRow
                    label="Site URL principal en Supabase"
                    value={derived.supabaseSiteUrl}
                    itemKey="supabase-site-url"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                  />
                </div>

                <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-400/20 text-[11px] text-slate-300 flex items-start gap-2">
                  <Smartphone className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
                  <span>
                    Activa también el proveedor Google en{' '}
                    <strong className="text-white">Supabase → Authentication → Providers → Google</strong> pegando el Client ID y Client Secret de Google Cloud Console.
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* ================= CARD 3: LIVE TESTS ================= */}
          <div className="rounded-xl bg-[#121620] border border-white/[0.08] overflow-hidden">
            <button
              type="button"
              aria-expanded={openCards[3]}
              data-testid="wizard-card-3-toggle"
              onClick={() => toggleCard(3)}
              className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-7 h-7 rounded-lg bg-violet-500/20 text-violet-300 font-mono text-xs font-bold flex items-center justify-center shrink-0">
                  3
                </span>
                <div className="min-w-0">
                  <div className="font-display text-sm font-bold text-white">Prueba en vivo</div>
                  <div className="text-[11px] text-slate-400">
                    Verifica conexión Supabase, flujo Google OAuth y estado del proxy seguro M3U
                  </div>
                </div>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${openCards[3] ? 'rotate-180' : ''}`}
              />
            </button>

            {openCards[3] && (
              <div className="px-5 pb-5 pt-3 border-t border-white/[0.08] space-y-3 bg-[#0D111A]">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    data-testid="wizard-test-supabase-btn"
                    disabled={supabaseTesting}
                    onClick={() => void handleTestSupabase()}
                    className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {supabaseTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5 text-sky-400" />}
                    <span>Probar conexión Supabase</span>
                  </button>

                  <button
                    type="button"
                    data-testid="wizard-test-google-btn"
                    disabled={oauthTesting}
                    onClick={() => void handleTestGoogleOAuth()}
                    className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-white text-[#090B10] hover:bg-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {oauthTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlayCircle className="w-3.5 h-3.5" />}
                    <span>Comprobar flujo Google OAuth</span>
                  </button>

                  <button
                    type="button"
                    data-testid="wizard-test-m3u-proxy-btn"
                    disabled={m3uChecking}
                    onClick={() => void handleCheckM3uProxy()}
                    className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {m3uChecking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />}
                    <span>Ver estado del proxy M3U</span>
                  </button>
                </div>

                {isInIframe && (
                  <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-400/25 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-200">
                    <span>
                      Vista previa embebida detectada: Google bloquea OAuth dentro de iframes.
                    </span>
                    <a
                      href={currentOrigin}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-[#090B10] font-semibold hover:bg-slate-200"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Abrir en pestaña nueva</span>
                    </a>
                  </div>
                )}

                {supabaseTestRes && (
                  <div
                    className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                      supabaseTestRes.ok
                        ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-200'
                        : 'bg-amber-500/10 border-amber-400/30 text-amber-200'
                    }`}
                  >
                    {supabaseTestRes.ok ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-300" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                    )}
                    <span>{supabaseTestRes.message}</span>
                  </div>
                )}

                {oauthMsg && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/30 text-xs text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                    <span>{oauthMsg}</span>
                  </div>
                )}

                {m3uResult && (
                  <div className="p-3 rounded-xl bg-[#090B10] border border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-semibold text-white">
                        Proxy M3U (<code className="font-mono text-sky-300">m3u-proxy</code>)
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{m3uResult.detail}</div>
                    </div>
                    {renderStatusPill(m3uResult.status)}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-white/10 bg-[#121620]/70 flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-400">
            Nunca pegues claves privadas (<code className="text-rose-300">service_role</code>) en el frontend.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold hover:bg-slate-200 cursor-pointer"
          >
            Entendido
          </button>
        </div>
      </div>
    </div>
  );
};
