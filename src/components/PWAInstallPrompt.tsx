import React, { useEffect, useState } from 'react';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import {
  AndroidApkModal,
  checkServerBundledApk,
  getSavedAndroidApkUrl,
} from './AndroidApkModal';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroidWeb, setIsAndroidWeb] = useState(false);

  useEffect(() => {
    if (Capacitor.isNativePlatform()) {
      setIsInstalled(true);
      setIsAndroidWeb(false);
      return;
    }

    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));
    setIsAndroidWeb(/android/.test(ua));

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    isAndroidWeb,
    install,
  };
}

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, isAndroidWeb, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [showAndroidApk, setShowAndroidApk] = useState(false);
  const [directApkUrl, setDirectApkUrl] = useState<string | null>(() => getSavedAndroidApkUrl());

  useEffect(() => {
    if (!isAndroidWeb || directApkUrl) return;
    let active = true;
    void checkServerBundledApk().then((url) => {
      if (active && url) setDirectApkUrl(url);
    });
    return () => {
      active = false;
    };
  }, [isAndroidWeb, directApkUrl]);

  // Inside native Android Capacitor APK, never show install prompts
  if (Capacitor.isNativePlatform()) return null;

  // On Android browser or Android web PWA, prioritize the real Native Android APK installer
  // so users get direct http:// IPTV playback (TiviMate-style) instead of a Chrome web wrapper.
  if (isAndroidWeb) {
    if (directApkUrl) {
      return (
        <a
          href={directApkUrl}
          download="OmniStream-Universal-TV-Mobile.apk"
          data-testid="install-android-apk-btn"
          aria-label="Descargar e instalar APK nativo de Android"
          className={`inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-200 font-semibold transition-colors cursor-pointer ${
            compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-1.5 text-xs'
          }`}
        >
          <Download className="w-3.5 h-3.5" />
          <span>Instalar APK</span>
        </a>
      );
    }

    return (
      <>
        <button
          type="button"
          data-testid="install-android-apk-btn"
          onClick={() => setShowAndroidApk(true)}
          aria-label="Instalar APK nativo de Android"
          className={`inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-200 font-semibold transition-colors cursor-pointer ${
            compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-1.5 text-xs'
          }`}
        >
          <Smartphone className="w-3.5 h-3.5" />
          <span>APK Android</span>
        </button>

        {showAndroidApk && (
          <AndroidApkModal
            onClose={() => {
              setShowAndroidApk(false);
              setDirectApkUrl(getSavedAndroidApkUrl());
            }}
            canInstallPwa={isInstallable && !isInstalled}
            onInstallPwa={install}
          />
        )}
      </>
    );
  }

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label="Instalar aplicación OmniStream"
        className={`inline-flex items-center gap-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-sky-200 font-medium transition-colors cursor-pointer ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-xs'
        }`}
      >
        <Download className="w-3.5 h-3.5" />
        <span>Instalar App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-medium text-slate-200 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Instalar iOS</span>
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Instalar en iPhone o iPad"
            className="fixed inset-0 z-[100] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowIOSGuide(false);
            }}
          >
            <div className="w-full max-w-sm rounded-2xl bg-[#121620] border border-white/10 p-6 space-y-4 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-white">Instalar en iPhone / iPad</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Cerrar guía iOS"
                  className="w-7 h-7 rounded-full bg-white/[0.06] flex items-center justify-center text-slate-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="space-y-2 text-xs text-slate-300 leading-relaxed">
                <li>1. Pulsa el botón <strong>Compartir</strong> en la barra inferior de Safari.</li>
                <li>2. Desplázate y elige <strong>Añadir a pantalla de inicio</strong>.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full py-2.5 rounded-xl bg-white text-[#090B10] font-semibold text-xs cursor-pointer"
              >
                Entendido
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 sm:bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-500/95 px-3.5 py-2 text-xs font-semibold text-[#090B10] shadow-xl backdrop-blur-md"
    >
      <WifiOff className="w-3.5 h-3.5" />
      <span>Sin conexión — usando caché local</span>
    </div>
  );
};
