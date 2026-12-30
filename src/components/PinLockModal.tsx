import React, { useEffect, useState } from 'react';
import { Delete, Lock, ShieldAlert, X } from 'lucide-react';
import { verifyStoredPin } from '../services/pinLockService';

interface PinLockModalProps {
  title?: string;
  subtitle?: string;
  onUnlocked: () => void;
  onClose: () => void;
}

export const PinLockModal: React.FC<PinLockModalProps> = ({
  title = 'Acceso protegido con PIN',
  subtitle = 'Introduce tu PIN de 4 dígitos para continuar.',
  onUnlocked,
  onClose,
}) => {
  const [digits, setDigits] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lockSec, setLockSec] = useState(0);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    if (lockSec <= 0) return;
    const id = window.setInterval(() => {
      setLockSec((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [lockSec]);

  const submitPin = async (pin: string) => {
    if (pin.length !== 4 || verifying) return;
    setVerifying(true);
    setError(null);
    const res = await verifyStoredPin(pin);
    setVerifying(false);
    if (res.ok) {
      onUnlocked();
    } else {
      setDigits('');
      setError(res.error || 'PIN incorrecto.');
      if (res.locked && res.remainingLockSec > 0) {
        setLockSec(res.remainingLockSec);
      }
    }
  };

  const appendDigit = (d: string) => {
    if (lockSec > 0 || verifying) return;
    setDigits((prev) => {
      if (prev.length >= 4) return prev;
      const next = prev + d;
      if (next.length === 4) {
        void submitPin(next);
      }
      return next;
    });
  };

  const removeDigit = () => {
    if (verifying) return;
    setDigits((prev) => prev.slice(0, -1));
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (/^[0-9]$/.test(e.key)) {
        appendDigit(e.key);
      } else if (e.key === 'Backspace') {
        removeDigit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockSec, verifying]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[95] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-sm rounded-2xl bg-[#121620] border border-white/10 shadow-2xl p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-400/25 flex items-center justify-center text-sky-300">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-white">{title}</h2>
              <p className="text-xs text-slate-400">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cancelar PIN"
            className="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-white/[0.12] flex items-center justify-center text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 4 PIN dots */}
        <div className="flex items-center justify-center gap-4 py-2">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className={`w-4 h-4 rounded-full border transition-all ${
                digits.length > idx
                  ? 'bg-sky-400 border-sky-300 scale-110'
                  : 'bg-[#090B10] border-white/20'
              }`}
            />
          ))}
        </div>

        {error && (
          <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{lockSec > 0 ? `Bloqueo temporal activo (${lockSec}s).` : error}</span>
          </div>
        )}

        {/* D-Pad & Touch friendly keypad */}
        <div className="grid grid-cols-3 gap-2.5">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((num) => (
            <button
              key={num}
              type="button"
              data-focusable="true"
              disabled={lockSec > 0 || verifying}
              onClick={() => appendDigit(num)}
              className="py-3.5 rounded-xl bg-[#090B10] hover:bg-white/[0.08] border border-white/[0.08] font-mono text-lg font-bold text-white disabled:opacity-40 cursor-pointer"
            >
              {num}
            </button>
          ))}
          <button
            type="button"
            data-focusable="true"
            onClick={onClose}
            className="py-3.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium text-slate-400 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            data-focusable="true"
            disabled={lockSec > 0 || verifying}
            onClick={() => appendDigit('0')}
            className="py-3.5 rounded-xl bg-[#090B10] hover:bg-white/[0.08] border border-white/[0.08] font-mono text-lg font-bold text-white disabled:opacity-40 cursor-pointer"
          >
            0
          </button>
          <button
            type="button"
            data-focusable="true"
            disabled={verifying || digits.length === 0}
            onClick={removeDigit}
            aria-label="Borrar dígito"
            className="py-3.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] flex items-center justify-center text-slate-300 disabled:opacity-40 cursor-pointer"
          >
            <Delete className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
};
