import React, { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, ShieldCheck, Tv, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { approveTvPairingCode, lookupTvPairingCode } from '../services/tvPairingService';

interface TvLinkModalProps {
  initialCode?: string;
  onClose: () => void;
}

export const TvLinkModal: React.FC<TvLinkModalProps> = ({ initialCode = '', onClose }) => {
  const { session, e2eeStatus, e2eeSalt, remoteSalt } = useAuth();
  const [code, setCode] = useState(initialCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6));
  const [step, setStep] = useState<'enter' | 'confirm' | 'done'>('enter');
  const [tvPublicKeyJwk, setTvPublicKeyJwk] = useState<JsonWebKey | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [shareSyncKey, setShareSyncKey] = useState<boolean>(e2eeStatus === 'unlocked');
  const [masterPassphrase, setMasterPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sharedSyncResult, setSharedSyncResult] = useState(false);

  const activeSalt = e2eeSalt || remoteSalt;

  const handleLookup = async (targetCode: string) => {
    const clean = targetCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length !== 6) {
      setError('Introduce el código de 6 caracteres que aparece en tu Google TV.');
      return;
    }
    if (!session?.access_token) {
      setError('Debes iniciar sesión primero en este dispositivo para vincular tu TV.');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await lookupTvPairingCode(clean, session.access_token);
    setBusy(false);
    if (!res.ok || !res.tvPublicKeyJwk) {
      setError(res.error || 'Código inválido o expirado.');
      return;
    }
    setCode(res.code || clean);
    setTvPublicKeyJwk(res.tvPublicKeyJwk);
    setExpiresAt(res.expiresAt || null);
    setStep('confirm');
  };

  useEffect(() => {
    const clean = initialCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length === 6 && session?.access_token) {
      void handleLookup(clean);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCode, session?.access_token]);

  const handleApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session?.access_token || !tvPublicKeyJwk) return;
    setBusy(true);
    setError(null);

    const res = await approveTvPairingCode({
      code,
      accessToken: session.access_token,
      tvPublicKeyJwk,
      shareSyncKey: Boolean(shareSyncKey && activeSalt),
      masterPassphrase: masterPassphrase.trim(),
      syncSaltB64: activeSalt,
    });

    setBusy(false);
    if (!res.ok) {
      setError(res.error || 'No se pudo autorizar la TV.');
      return;
    }
    setSharedSyncResult(Boolean(res.sharedSyncKey));
    setMasterPassphrase('');
    setStep('done');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vincular Google TV"
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl bg-[#121620] border border-white/10 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-400/25 flex items-center justify-center text-sky-300">
              <Tv className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-white">Vincular mi Google TV</h2>
              <p className="text-xs text-slate-400">Emparejamiento cifrado ECDH P-256</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar vinculación TV"
            className="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-white/[0.12] flex items-center justify-center text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {step === 'enter' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleLookup(code);
              }}
              className="space-y-4"
            >
              <p className="text-sm text-slate-300 leading-relaxed">
                Introduce el código de 6 dígitos que aparece en la pantalla de tu Google TV o Android TV para autorizar su acceso de forma independiente.
              </p>

              <div>
                <label htmlFor="tv-pair-code-input" className="block text-xs font-medium text-slate-400 mb-1.5">
                  Código de 6 dígitos
                </label>
                <input
                  id="tv-pair-code-input"
                  type="text"
                  inputMode="text"
                  autoComplete="off"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
                  placeholder="Ej. K7M4P9"
                  className="w-full text-center font-mono text-2xl tracking-[0.35em] font-bold uppercase bg-[#090B10] border border-white/15 focus:border-sky-400 rounded-xl py-3.5 text-white placeholder:text-slate-600 focus:outline-none"
                />
              </div>

              {error && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-200">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={busy || code.length !== 6}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-white text-[#090B10] font-semibold text-sm hover:bg-slate-200 disabled:opacity-50 transition-colors cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>Verificar código</span>
              </button>
            </form>
          )}

          {step === 'confirm' && (
            <form onSubmit={handleApprove} className="space-y-4">
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1">
                <div className="text-xs font-semibold text-emerald-300 uppercase tracking-wider">
                  Televisor listo para vincular
                </div>
                <div className="font-mono text-xl font-bold text-white tracking-[0.25em]">{code}</div>
                {expiresAt && (
                  <p className="text-xs text-slate-400">
                    La sesión caduca a las {new Date(expiresAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}.
                  </p>
                )}
              </div>

              {activeSalt && (
                <div className="p-4 rounded-xl bg-[#090B10] border border-white/10 space-y-3">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shareSyncKey}
                      onChange={(e) => setShareSyncKey(e.target.checked)}
                      className="mt-1 rounded border-white/20 bg-[#121620] text-sky-400"
                    />
                    <span className="text-xs text-slate-200 leading-relaxed">
                      <strong className="text-white block">
                        Compartir también mi clave de sincronización cifrada con esta TV
                      </strong>
                      Se cifra localmente con la clave pública ECDH efímera de la TV para que no tengas que escribir tu frase maestra con el mando.
                    </span>
                  </label>

                  {shareSyncKey && (
                    <div>
                      <label htmlFor="tv-share-passphrase" className="block text-xs text-slate-400 mb-1.5">
                        Confirma tu frase maestra E2EE (se cifra solo para esta TV)
                      </label>
                      <div className="relative">
                        <KeyRound className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          id="tv-share-passphrase"
                          type="password"
                          value={masterPassphrase}
                          onChange={(e) => setMasterPassphrase(e.target.value)}
                          placeholder="Tu frase maestra de sincronización"
                          required={shareSyncKey}
                          className="w-full bg-[#121620] border border-white/15 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {error && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-200">
                  {error}
                </div>
              )}

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setStep('enter');
                    setError(null);
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 cursor-pointer"
                >
                  Cambiar código
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-white text-[#090B10] font-semibold text-sm hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  <span>Autorizar TV</span>
                </button>
              </div>
            </form>
          )}

          {step === 'done' && (
            <div className="text-center py-4 space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 mx-auto">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <h3 className="font-display text-lg font-bold text-white">¡Google TV vinculada!</h3>
              <p className="text-sm text-slate-300 leading-relaxed">
                Tu televisor iniciará sesión automáticamente en los próximos 3 segundos
                {sharedSyncResult
                  ? ' con tu clave de sincronización cifrada ya importada.'
                  : '.'}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-2 px-6 py-2.5 rounded-xl bg-white text-[#090B10] font-semibold text-sm hover:bg-slate-200 cursor-pointer"
              >
                Listo
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
