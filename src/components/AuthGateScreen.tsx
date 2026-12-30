import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tv,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePlatform } from '../context/PlatformContext';
import {
  initTvPairingSession,
  pollTvPairingSession,
  type TvPairingSessionInit,
} from '../services/tvPairingService';
import { SetupWizardModal } from './SetupWizardModal';

type AuthFormMode = 'login' | 'register' | 'forgot';

function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

export const AuthGateScreen: React.FC = () => {
  const {
    configStatus,
    loading,
    enterLocalPreview,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset,
    signInWithGoogle,
    completeTvMagicLinkOtp,
  } = useAuth();
  const { isTv, isMobile, mode, setPlatformOverride } = usePlatform();

  // In Google TV mode, prioritize QR / 6-digit pairing by default
  const [viewMode, setViewMode] = useState<'qr' | 'email'>(() => (isTv ? 'qr' : 'email'));
  const [formMode, setFormMode] = useState<AuthFormMode>('login');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);

  const isInIframe = useMemo(() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  // TV QR Pairing state
  const [qrSession, setQrSession] = useState<TvPairingSessionInit | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrRemainingMs, setQrRemainingMs] = useState(0);
  const [qrCompleting, setQrCompleting] = useState(false);
  const pollingRef = useRef<number | null>(null);

  useEffect(() => {
    setViewMode(isTv ? 'qr' : 'email');
  }, [isTv]);

  const startQrSession = useCallback(async () => {
    if (!configStatus.configured) return;
    setQrLoading(true);
    setQrError(null);
    setQrSession(null);

    const res = await initTvPairingSession();
    setQrLoading(false);
    if (!res.ok || !res.session) {
      setQrError(res.error || 'No se pudo generar el código QR. Comprueba las Edge Functions en Supabase.');
      return;
    }
    setQrSession(res.session);
    setQrRemainingMs(Math.max(0, new Date(res.session.expiresAt).getTime() - Date.now()));
  }, [configStatus.configured]);

  // Auto-init QR session whenever entering QR view
  useEffect(() => {
    if (configStatus.configured && viewMode === 'qr' && !qrSession && !qrLoading && !qrError) {
      void startQrSession();
    }
  }, [configStatus.configured, viewMode, qrSession, qrLoading, qrError, startQrSession]);

  // Countdown tick (1s)
  useEffect(() => {
    if (!qrSession) return;
    const expiryMs = new Date(qrSession.expiresAt).getTime();
    const tick = () => {
      const diff = Math.max(0, expiryMs - Date.now());
      setQrRemainingMs(diff);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [qrSession]);

  // Poll tv-pair-poll every 3 seconds
  useEffect(() => {
    if (!qrSession || viewMode !== 'qr' || qrRemainingMs <= 0) return;

    let active = true;
    const runPoll = async () => {
      if (!active) return;
      const res = await pollTvPairingSession(qrSession);
      if (!active) return;

      if (res.status === 'approved' && res.tokenHash) {
        setQrCompleting(true);
        if (pollingRef.current) {
          window.clearInterval(pollingRef.current);
          pollingRef.current = null;
        }
        const authRes = await completeTvMagicLinkOtp(res.tokenHash);
        if (!active) return;
        if (!authRes.ok) {
          setQrCompleting(false);
          setQrError(authRes.error || 'Error validando la sesión en la TV.');
        }
      } else if (res.status === 'expired' || res.status === 'consumed') {
        setQrRemainingMs(0);
        if (pollingRef.current) {
          window.clearInterval(pollingRef.current);
          pollingRef.current = null;
        }
      }
    };

    pollingRef.current = window.setInterval(() => {
      void runPoll();
    }, 3000);

    return () => {
      active = false;
      if (pollingRef.current) {
        window.clearInterval(pollingRef.current);
        pollingRef.current = null;
      }
    };
  }, [qrSession, viewMode, qrRemainingMs, completeTvMagicLinkOtp]);

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);

    if (!email.trim()) {
      setError('Introduce tu correo electrónico.');
      return;
    }

    if (formMode === 'forgot') {
      setBusy(true);
      const res = await sendPasswordReset(email);
      setBusy(false);
      if (!res.ok) setError(res.error || 'No se pudo enviar el correo de recuperación.');
      else setInfoMessage(res.message || 'Revisa tu correo para restablecer la contraseña.');
      return;
    }

    if (password.length < 6) {
      setError('La contraseña debe tener al menos 6 caracteres.');
      return;
    }

    if (formMode === 'register') {
      if (password !== confirmPassword) {
        setError('Las contraseñas no coinciden.');
        return;
      }
      setBusy(true);
      const res = await signUpWithEmail(email, password);
      setBusy(false);
      if (!res.ok) setError(res.error || 'No se pudo crear la cuenta.');
      else setInfoMessage(res.message || 'Cuenta creada correctamente.');
      return;
    }

    setBusy(true);
    const res = await signInWithEmail(email, password);
    setBusy(false);
    if (!res.ok) setError(res.error || 'Credenciales incorrectas.');
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setInfoMessage(null);
    setBusy(true);
    const res = await signInWithGoogle();
    setBusy(false);
    if (!res.ok) {
      setError(res.error || 'No se pudo iniciar sesión con Google.');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#090B10] flex flex-col items-center justify-center p-6 text-slate-200">
        <div className="w-12 h-12 rounded-2xl bg-white text-[#090B10] flex items-center justify-center font-display font-extrabold text-xl mb-4 shadow-xl">
          O
        </div>
        <div className="flex items-center gap-2 text-sm text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
          <span>Verificando sesión segura...</span>
        </div>
      </div>
    );
  }

  // Guided Initial Setup Screen when VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are missing
  if (!configStatus.configured) {
    return (
      <div className="min-h-screen bg-[#090B10] text-slate-100 relative overflow-hidden flex items-center justify-center p-4 sm:p-8">
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0"
          style={{
            background:
              'radial-gradient(ellipse 75% 55% at 50% -5%, rgba(56,189,248,0.22) 0%, rgba(16,185,129,0.08) 45%, transparent 78%)',
          }}
        />
        <div className="relative z-10 w-full max-w-2xl rounded-2xl bg-[#121620]/90 backdrop-blur-xl border border-white/10 shadow-2xl p-6 sm:p-10 space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-white text-[#090B10] flex items-center justify-center font-display font-extrabold text-xl shadow-lg">
                O
              </div>
              <div>
                <h1 className="font-display text-2xl font-bold text-white tracking-tight">OmniStream</h1>
                <p className="text-xs text-slate-400">Configuración inicial de autenticación y nube cifrada</p>
              </div>
            </div>
            <span className="text-xs font-mono px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-400/30 text-amber-200">
              {mode.toUpperCase()}
            </span>
          </div>

          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-400/25 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm text-amber-100 leading-relaxed">
              <strong className="font-semibold block text-white mb-0.5">
                Variables de entorno de Supabase pendientes
              </strong>
              {configStatus.error} Configura tus variables públicas para activar el acceso obligatorio con cuenta, emparejamiento QR en Google TV y sincronización cifrada E2EE.
            </div>
          </div>

          <ol className="space-y-3 text-sm text-slate-300">
            <li className="p-3.5 rounded-xl bg-[#090B10]/80 border border-white/[0.07] flex items-start gap-3">
              <span className="w-6 h-6 rounded-lg bg-sky-500/20 text-sky-300 font-mono text-xs font-bold flex items-center justify-center shrink-0">
                1
              </span>
              <div>
                <div className="font-semibold text-white">Crea un proyecto gratuito en Supabase</div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Copia tu URL HTTPS y tu clave pública <code className="text-sky-300">anon</code> (nunca uses <code className="text-rose-300">service_role</code> en el cliente) en <code className="text-slate-200">.env</code> o GitHub Secrets como <code className="text-sky-300">VITE_SUPABASE_URL</code> y <code className="text-sky-300">VITE_SUPABASE_ANON_KEY</code>.
                </p>
              </div>
            </li>
            <li className="p-3.5 rounded-xl bg-[#090B10]/80 border border-white/[0.07] flex items-start gap-3">
              <span className="w-6 h-6 rounded-lg bg-sky-500/20 text-sky-300 font-mono text-xs font-bold flex items-center justify-center shrink-0">
                2
              </span>
              <div>
                <div className="font-semibold text-white">Ejecuta el esquema SQL y despliega las Edge Functions</div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Aplica <code className="text-slate-200">supabase/schema.sql</code> en el SQL Editor y despliega <code className="text-slate-200">tv-pair-init</code>, <code className="text-slate-200">tv-pair-poll</code>, <code className="text-slate-200">tv-pair-approve</code>, <code className="text-slate-200">m3u-proxy</code> y <code className="text-slate-200">external-auth-bridge</code>.
                </p>
              </div>
            </li>
            <li className="p-3.5 rounded-xl bg-[#090B10]/80 border border-white/[0.07] flex items-start gap-3">
              <span className="w-6 h-6 rounded-lg bg-sky-500/20 text-sky-300 font-mono text-xs font-bold flex items-center justify-center shrink-0">
                3
              </span>
              <div>
                <div className="font-semibold text-white">Activa Google OAuth (Web + Android APK)</div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Añade tu URL web y <code className="text-emerald-300">com.omnistream.app://auth/callback</code> en Redirect URLs de Supabase Authentication.
                </p>
              </div>
            </li>
          </ol>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.08]">
            <button
              type="button"
              data-focusable="true"
              onClick={() => setWizardOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/35 text-sky-200 font-semibold text-xs sm:text-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              <span>Abrir asistente visual (copiar URLs)</span>
            </button>
            <button
              type="button"
              data-focusable="true"
              onClick={enterLocalPreview}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white text-[#090B10] font-semibold text-sm hover:bg-slate-200 transition-colors cursor-pointer"
            >
              <span>Continuar en modo local (vista previa)</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
        {wizardOpen && <SetupWizardModal onClose={() => setWizardOpen(false)} />}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#090B10] text-slate-100 relative overflow-hidden flex items-center justify-center p-4 sm:p-8">
      {/* Cinematic OLED Ambient Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            'radial-gradient(ellipse 80% 55% at 50% -10%, rgba(56,189,248,0.24) 0%, rgba(99,102,241,0.10) 45%, transparent 78%)',
        }}
      />

      <div
        className={`relative z-10 w-full ${
          isTv ? 'max-w-4xl' : 'max-w-md'
        } rounded-2xl bg-[#121620]/90 backdrop-blur-xl border border-white/10 shadow-2xl overflow-hidden`}
      >
        {/* Header */}
        <div className="px-6 sm:px-8 pt-7 pb-5 border-b border-white/[0.07] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white text-[#090B10] flex items-center justify-center font-display font-extrabold text-lg shadow-md">
              O
            </div>
            <div>
              <h1 className="font-display text-xl sm:text-2xl font-bold text-white tracking-tight">
                OmniStream
              </h1>
              <p className="text-xs text-slate-400">
                {isTv ? 'Acceso optimizado para Google TV' : 'Centro multimedia cifrado y sincronizado'}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-focusable="true"
            onClick={() => setViewMode((v) => (v === 'qr' ? 'email' : 'qr'))}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-medium text-slate-200 cursor-pointer"
          >
            {viewMode === 'qr' ? (
              <>
                <Mail className="w-3.5 h-3.5" />
                <span>Usar correo</span>
              </>
            ) : (
              <>
                <QrCode className="w-3.5 h-3.5" />
                <span>Acceso TV QR</span>
              </>
            )}
          </button>
        </div>

        {/* BODY: TV QR PAIRING PRIMARY VIEW */}
        {viewMode === 'qr' ? (
          <div className={`p-6 sm:p-8 ${isTv ? 'grid grid-cols-1 md:grid-cols-2 gap-8 items-center' : 'space-y-6'}`}>
            <div className="space-y-4">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-sky-300">
                <Tv className="w-4 h-4" />
                <span>Emparejamiento seguro sin escribir contraseñas</span>
              </div>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight">
                Escanea el QR con tu móvil para iniciar sesión
              </h2>
              <ol className="space-y-2.5 text-sm text-slate-300">
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-white/10 text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <span>Escanea el código QR o abre OmniStream en tu móvil o PC.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-white/10 text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <span>Ve a Ajustes → «Vincular mi Google TV» e introduce el código de 6 dígitos.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-white/10 text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                    3
                  </span>
                  <span>Aprueba el acceso (y opcionalmente transfiere tu clave cifrada E2EE).</span>
                </li>
              </ol>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-focusable="true"
                  onClick={() => void startQrSession()}
                  disabled={qrLoading}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-sm font-medium text-white cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${qrLoading ? 'animate-spin' : ''}`} />
                  <span>Generar nuevo código</span>
                </button>

                <button
                  type="button"
                  data-focusable="true"
                  onClick={() => setViewMode('email')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-transparent hover:bg-white/[0.06] text-sm font-medium text-slate-400 hover:text-white cursor-pointer"
                >
                  <Mail className="w-4 h-4" />
                  <span>Iniciar con correo</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col items-center justify-center p-6 rounded-2xl bg-[#090B10] border border-white/10 space-y-4">
              {qrCompleting ? (
                <div className="py-12 text-center space-y-3">
                  <Loader2 className="w-10 h-10 animate-spin text-emerald-400 mx-auto" />
                  <p className="text-sm font-semibold text-white">Autorización recibida</p>
                  <p className="text-xs text-slate-400">Descifrando sesión segura e iniciando...</p>
                </div>
              ) : qrLoading ? (
                <div className="py-12 text-center space-y-3">
                  <Loader2 className="w-8 h-8 animate-spin text-sky-400 mx-auto" />
                  <p className="text-xs text-slate-400">Generando clave ECDH P-256 efímera...</p>
                </div>
              ) : qrError ? (
                <div className="py-8 text-center space-y-3">
                  <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
                  <p className="text-xs text-rose-200 max-w-xs">{qrError}</p>
                  <button
                    type="button"
                    data-focusable="true"
                    onClick={() => void startQrSession()}
                    className="px-4 py-2 rounded-lg bg-white text-[#090B10] text-xs font-semibold cursor-pointer"
                  >
                    Reintentar
                  </button>
                </div>
              ) : qrSession && qrRemainingMs > 0 ? (
                <>
                  <div className="p-3.5 rounded-2xl bg-white shadow-xl">
                    <QRCodeSVG value={qrSession.linkUrl} size={isTv ? 200 : 176} level="M" includeMargin={false} />
                  </div>
                  <div className="text-center space-y-1">
                    <div className="text-[11px] uppercase tracking-widest text-slate-400">
                      Código de vinculación
                    </div>
                    <div className="font-mono text-3xl sm:text-4xl font-extrabold tracking-[0.28em] text-white">
                      {qrSession.code}
                    </div>
                    <div className="text-xs font-mono text-sky-300">
                      Caduca en {formatCountdown(qrRemainingMs)}
                    </div>
                  </div>
                </>
              ) : (
                <div className="py-10 text-center space-y-3">
                  <p className="text-sm font-semibold text-white">El código ha caducado</p>
                  <button
                    type="button"
                    data-focusable="true"
                    onClick={() => void startQrSession()}
                    className="px-5 py-2.5 rounded-xl bg-white text-[#090B10] text-sm font-semibold cursor-pointer"
                  >
                    Generar nuevo código QR
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* BODY: EMAIL + PASSWORD + GOOGLE OAUTH */
          <div className="p-6 sm:p-8 space-y-5">
            {/* Tabs: Login / Register */}
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#090B10] border border-white/[0.07]">
              <button
                type="button"
                data-focusable="true"
                onClick={() => {
                  setFormMode('login');
                  setError(null);
                  setInfoMessage(null);
                }}
                className={`py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  formMode === 'login' ? 'bg-white text-[#090B10]' : 'text-slate-400 hover:text-white'
                }`}
              >
                Iniciar sesión
              </button>
              <button
                type="button"
                data-focusable="true"
                onClick={() => {
                  setFormMode('register');
                  setError(null);
                  setInfoMessage(null);
                }}
                className={`py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  formMode === 'register' ? 'bg-white text-[#090B10]' : 'text-slate-400 hover:text-white'
                }`}
              >
                Crear cuenta
              </button>
            </div>

            {/* Google OAuth */}
            {formMode !== 'forgot' && (
              <>
                <button
                  type="button"
                  data-focusable="true"
                  onClick={() => void handleGoogleSignIn()}
                  disabled={busy}
                  className="w-full flex items-center justify-center gap-3 py-3 rounded-xl bg-white hover:bg-slate-200 text-[#090B10] font-semibold text-sm transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.29A7.21 7.21 0 0 1 4.9 12c0-.8.14-1.57.38-2.29V6.61H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.39l4-3.1z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.76c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4 3.1C6.23 6.87 8.88 4.76 12 4.76z"
                    />
                  </svg>
                  <span>Continuar con Google</span>
                </button>

                {isInIframe && (
                  <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-400/25 space-y-2 text-xs text-slate-300">
                    <p className="leading-relaxed">
                      Google bloquea el inicio de sesión dentro de vistas previas embebidas (iframe). Puedes entrar aquí mismo con correo y contraseña, o abrir la app fuera del marco para usar Google:
                    </p>
                    <a
                      href={typeof window !== 'undefined' ? window.location.href : '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.1] hover:bg-white/[0.18] text-white font-semibold transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Abrir en pestaña nueva para entrar con Google</span>
                    </a>
                  </div>
                )}

                <div className="relative flex items-center justify-center">
                  <div className="border-t border-white/10 w-full" />
                  <span className="px-3 text-[11px] uppercase tracking-wider text-slate-500 bg-[#121620]">
                    o con correo
                  </span>
                  <div className="border-t border-white/10 w-full" />
                </div>
              </>
            )}

            <form onSubmit={handleEmailSubmit} className="space-y-3.5">
              <div>
                <label htmlFor="auth-email" className="block text-xs text-slate-400 mb-1.5">
                  Correo electrónico
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="auth-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="tu@correo.com"
                    className="w-full bg-[#090B10] border border-white/10 focus:border-sky-400 rounded-xl pl-10 pr-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none"
                  />
                </div>
              </div>

              {formMode !== 'forgot' && (
                <div>
                  <label htmlFor="auth-password" className="block text-xs text-slate-400 mb-1.5">
                    Contraseña
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-password"
                      type="password"
                      autoComplete={formMode === 'register' ? 'new-password' : 'current-password'}
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Mínimo 6 caracteres"
                      className="w-full bg-[#090B10] border border-white/10 focus:border-sky-400 rounded-xl pl-10 pr-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {formMode === 'register' && (
                <div>
                  <label htmlFor="auth-password-confirm" className="block text-xs text-slate-400 mb-1.5">
                    Confirmar contraseña
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-password-confirm"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={6}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repite tu contraseña"
                      className="w-full bg-[#090B10] border border-white/10 focus:border-sky-400 rounded-xl pl-10 pr-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {error && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-200">
                  {error}
                </div>
              )}

              {infoMessage && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-200 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{infoMessage}</span>
                </div>
              )}

              <button
                type="submit"
                data-focusable="true"
                disabled={busy}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-sky-500 hover:bg-sky-400 text-[#090B10] font-semibold text-sm transition-colors disabled:opacity-50 cursor-pointer"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {formMode === 'login'
                    ? 'Entrar a OmniStream'
                    : formMode === 'register'
                    ? 'Crear mi cuenta'
                    : 'Enviar enlace de recuperación'}
                </span>
              </button>
            </form>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
              {formMode === 'forgot' ? (
                <button
                  type="button"
                  onClick={() => {
                    setFormMode('login');
                    setError(null);
                  }}
                  className="text-sky-300 hover:text-white cursor-pointer"
                >
                  ← Volver a iniciar sesión
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setFormMode('forgot');
                    setError(null);
                    setInfoMessage(null);
                  }}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  ¿Olvidaste tu contraseña?
                </button>
              )}

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setWizardOpen(true)}
                  className="inline-flex items-center gap-1 text-sky-300 hover:text-white cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Asistente Google / Supabase</span>
                </button>

                {!isMobile && (
                  <button
                    type="button"
                    onClick={() => setPlatformOverride(isTv ? 'auto' : 'tv')}
                    className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-200 cursor-pointer"
                  >
                    {isTv ? <Smartphone className="w-3.5 h-3.5" /> : <Tv className="w-3.5 h-3.5" />}
                    <span>{isTv ? 'Modo normal' : 'Modo Google TV'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {wizardOpen && <SetupWizardModal onClose={() => setWizardOpen(false)} initialOpenCard={2} />}
    </div>
  );
};
