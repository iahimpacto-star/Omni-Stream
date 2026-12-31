import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Radio,
  ShieldCheck,
  Smartphone,
  Tv,
  X,
} from 'lucide-react';

const SAVED_APK_SOURCE_KEY = 'omnistream_android_apk_source_v1';
export const DEFAULT_ANDROID_APK_REPO = 'iahimpacto-star/Omni-Stream';
export const DEFAULT_ANDROID_APK_URL =
  'https://github.com/iahimpacto-star/Omni-Stream/releases/download/latest-apk/OmniStream-Universal-TV-Mobile.apk';

/**
 * Normalizes either a direct `.apk` URL or a GitHub `owner/repo` slug (or repo URL)
 * into a direct 1-tap GitHub Releases `.apk` download URL.
 */
export function resolveAndroidApkDownloadUrl(input: string): string | null {
  const raw = (input || '').trim();
  if (!raw) return null;

  if (/^https:\/\/.+\.apk(\?.*)?$/i.test(raw)) {
    return raw;
  }

  const ghUrlMatch = raw.match(/^https?:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)(?:\/.*)?$/i);
  if (ghUrlMatch) {
    const owner = ghUrlMatch[1];
    const repo = ghUrlMatch[2].replace(/\.git$/i, '');
    return `https://github.com/${owner}/${repo}/releases/download/latest-apk/OmniStream-Universal-TV-Mobile.apk`;
  }

  const slugMatch = raw.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/);
  if (slugMatch) {
    return `https://github.com/${slugMatch[1]}/${slugMatch[2]}/releases/download/latest-apk/OmniStream-Universal-TV-Mobile.apk`;
  }

  return null;
}

export function getSavedAndroidApkUrl(): string {
  const envUrl =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_ANDROID_APK_URL
      ? String(import.meta.env.VITE_ANDROID_APK_URL).trim()
      : '';
  const fromEnv = resolveAndroidApkDownloadUrl(envUrl);
  if (fromEnv) return fromEnv;

  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(SAVED_APK_SOURCE_KEY) || '';
      const resolved = resolveAndroidApkDownloadUrl(saved);
      if (resolved) return resolved;
    } catch {
      // ignore storage errors
    }
  }
  return DEFAULT_ANDROID_APK_URL;
}

export async function checkServerBundledApk(): Promise<string | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return null;
  try {
    const res = await fetch('/api/android-apk/status', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { available?: boolean; downloadUrl?: string | null };
    return data.available && data.downloadUrl ? data.downloadUrl : null;
  } catch {
    return null;
  }
}

interface AndroidApkModalProps {
  onClose: () => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => Promise<boolean>;
}

export const AndroidApkModal: React.FC<AndroidApkModalProps> = ({
  onClose,
  canInstallPwa = false,
  onInstallPwa,
}) => {
  const [repoInput, setRepoInput] = useState<string>(() => {
    if (typeof window === 'undefined') return DEFAULT_ANDROID_APK_REPO;
    try {
      return window.localStorage.getItem(SAVED_APK_SOURCE_KEY) || DEFAULT_ANDROID_APK_REPO;
    } catch {
      return DEFAULT_ANDROID_APK_REPO;
    }
  });
  const [serverApkUrl, setServerApkUrl] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    let active = true;
    void checkServerBundledApk().then((url) => {
      if (active) setServerApkUrl(url);
    });
    return () => {
      active = false;
    };
  }, []);

  const envUrl =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_ANDROID_APK_URL
      ? resolveAndroidApkDownloadUrl(String(import.meta.env.VITE_ANDROID_APK_URL))
      : null;
  const resolvedUrl = serverApkUrl || resolveAndroidApkDownloadUrl(repoInput) || envUrl || DEFAULT_ANDROID_APK_URL;

  const handleSaveRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = repoInput.trim();
    const parsed = resolveAndroidApkDownloadUrl(trimmed);
    if (!parsed) return;
    try {
      window.localStorage.setItem(SAVED_APK_SOURCE_KEY, trimmed);
    } catch {
      // ignore storage errors
    }
    try {
      const res = await fetch('/api/android-apk/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: trimmed }),
      });
      if (res.ok) {
        const data = (await res.json()) as { downloadUrl?: string };
        if (data.downloadUrl) {
          setServerApkUrl(data.downloadUrl);
        }
      }
    } catch {
      // Local storage fallback still works if server endpoint is unavailable
    }
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2500);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Instalar APK nativo de Android"
      data-testid="android-apk-modal"
      className="fixed inset-0 z-[105] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-[#10141F] border border-white/15 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center text-emerald-300 shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-display text-base font-bold text-white truncate">
                Instalar APK nativo de Android
              </h3>
              <p className="text-[11px] text-slate-400">
                Móvil Android y Google TV · IPTV http:// directo tipo TiviMate
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar diálogo APK Android"
            className="w-8 h-8 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] flex items-center justify-center text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-400/25 space-y-1.5">
            <div className="font-semibold text-emerald-200 flex items-center gap-1.5">
              <Radio className="w-4 h-4 text-emerald-300 shrink-0" />
              <span>¿Por qué el APK nativo en vez de la app web (PWA)?</span>
            </div>
            <p className="text-slate-300 leading-relaxed">
              El APK nativo conecta tus enlaces <code className="text-emerald-200">http://</code> directamente desde la IP de tu móvil (con motor interno tipo TiviMate para listas M3U, Xtream, MPEG-TS y HLS), sin proxy en la nube ni bloqueos del navegador.
            </p>
          </div>

          {resolvedUrl ? (
            <div className="p-4 rounded-xl bg-[#090B10] border border-sky-400/30 space-y-3">
              <div className="flex items-center gap-2 text-emerald-300 font-semibold">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>APK universal listo para descargar e instalar</span>
              </div>
              <a
                href={resolvedUrl}
                download="OmniStream-Universal-TV-Mobile.apk"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="android-apk-direct-download"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-white hover:bg-slate-200 text-[#090B10] font-bold text-xs transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Descargar OmniStream-Universal-TV-Mobile.apk</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                En tu móvil Android: abre el archivo descargado y acepta <strong className="text-slate-200">Instalar apps desconocidas</strong> la primera vez.
              </p>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-[#090B10] border border-white/10 space-y-3">
              <div className="font-semibold text-white flex items-center gap-1.5">
                <Tv className="w-4 h-4 text-sky-400" />
                <span>Generar e instalar el APK en 3 pasos (gratis con GitHub):</span>
              </div>
              <ol className="space-y-2 text-slate-300 leading-relaxed">
                <li>
                  <strong className="text-white">1.</strong> Sube este proyecto a tu cuenta de <strong className="text-sky-300">GitHub</strong>.
                </li>
                <li>
                  <strong className="text-white">2.</strong> En ~3 minutos, GitHub Actions compilará automáticamente <code className="text-sky-200">OmniStream-Universal-TV-Mobile.apk</code> y lo publicará en <strong className="text-white">Releases</strong>.
                </li>
                <li>
                  <strong className="text-white">3.</strong> Abre esa Release desde tu móvil Android, descarga el <code className="text-sky-200">.apk</code> y pulsa <strong className="text-white">Instalar</strong>.
                </li>
              </ol>
            </div>
          )}

          {/* Optional repo / direct APK URL linker */}
          <form onSubmit={handleSaveRepo} className="space-y-2 pt-1">
            <label htmlFor="apk-repo-input" className="block text-[11px] text-slate-400">
              Enlaza tu repositorio GitHub (<code className="text-slate-300">usuario/repo</code>) o URL directa <code className="text-slate-300">.apk</code> para activar la descarga directa aquí:
            </label>
            <div className="flex items-center gap-2">
              <input
                id="apk-repo-input"
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="usuario/omnistream o https://.../app.apk"
                className="flex-1 min-w-0 bg-[#090B10] border border-white/15 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
              <button
                type="submit"
                disabled={!resolveAndroidApkDownloadUrl(repoInput)}
                className="px-3 py-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/35 text-sky-200 font-semibold text-xs disabled:opacity-40 cursor-pointer shrink-0"
              >
                Guardar
              </button>
            </div>
            {savedNotice && (
              <div className="text-[11px] text-emerald-300 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Enlace APK guardado en este dispositivo.</span>
              </div>
            )}
          </form>

          {canInstallPwa && onInstallPwa && (
            <div className="pt-2 border-t border-white/[0.08] flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>¿Solo quieres un acceso directo web (sin IPTV http:// directo)?</span>
              <button
                type="button"
                onClick={async () => {
                  const ok = await onInstallPwa();
                  if (ok) onClose();
                }}
                className="text-sky-300 hover:text-white underline cursor-pointer shrink-0"
              >
                Instalar acceso web (PWA)
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
