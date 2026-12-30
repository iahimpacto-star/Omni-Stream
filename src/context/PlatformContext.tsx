import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import {
  detectPlatformMode,
  readNativeTvSignal,
  type PlatformMode,
  type PlatformOverride,
} from '../utils/platformDetector';

const PLATFORM_OVERRIDE_KEY = 'omnistream_platform_override_v1';

interface PlatformContextValue {
  mode: PlatformMode;
  detectedMode: PlatformMode;
  override: PlatformOverride;
  reason: string;
  isTv: boolean;
  isMobile: boolean;
  isDesktop: boolean;
  isNativeCapacitor: boolean;
  nativePlatformName: string;
  setPlatformOverride: (next: PlatformOverride) => void;
  backExitToastVisible: boolean;
  registerBackHandler: (handler: () => boolean) => () => void;
}

const PlatformContext = createContext<PlatformContextValue | null>(null);

function loadInitialOverride(): PlatformOverride {
  if (typeof window !== 'undefined') {
    try {
      const q = new URLSearchParams(window.location.search).get('mode');
      if (q === 'tv' || q === 'mobile' || q === 'desktop') return q;
    } catch {
      // ignore
    }
  }
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem(PLATFORM_OVERRIDE_KEY);
    if (saved === 'auto' || saved === 'tv' || saved === 'mobile' || saved === 'desktop') {
      return saved;
    }
  }
  return 'auto';
}

function getFocusableElements(scope: ParentNode): HTMLElement[] {
  const selector =
    '[data-focusable="true"], button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const nodes = Array.from(scope.querySelectorAll<HTMLElement>(selector));
  return nodes.filter((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  });
}

function findNextSpatialTarget(
  current: HTMLElement,
  candidates: HTMLElement[],
  direction: 'up' | 'down' | 'left' | 'right'
): HTMLElement | null {
  const cur = current.getBoundingClientRect();
  const curCx = cur.left + cur.width / 2;
  const curCy = cur.top + cur.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const el of candidates) {
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const dx = cx - curCx;
    const dy = cy - curCy;

    let primary = 0;
    let secondary = 0;

    if (direction === 'right') {
      if (dx <= 6) continue;
      primary = dx;
      secondary = Math.abs(dy);
    } else if (direction === 'left') {
      if (dx >= -6) continue;
      primary = Math.abs(dx);
      secondary = Math.abs(dy);
    } else if (direction === 'down') {
      if (dy <= 6) continue;
      primary = dy;
      secondary = Math.abs(dx);
    } else {
      if (dy >= -6) continue;
      primary = Math.abs(dy);
      secondary = Math.abs(dx);
    }

    // Weight perpendicular drift more heavily so rows/columns feel deterministic like Google TV
    const score = primary + secondary * 2.4;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best;
}

export const PlatformProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [override, setOverrideState] = useState<PlatformOverride>(loadInitialOverride);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));
  const [backExitToastVisible, setBackExitToastVisible] = useState(false);

  const isNativeCapacitor = Capacitor.isNativePlatform();
  const nativePlatformName = Capacitor.getPlatform();

  // Stack of back-button interceptors (modals, video player, non-home tabs)
  const backHandlersRef = useRef<Array<() => boolean>>([]);
  const lastBackPressRef = useRef<number>(0);
  // Row focus memory for TV D-Pad navigation
  const rowFocusMemoryRef = useRef<Map<string, HTMLElement>>(new Map());

  const setPlatformOverride = useCallback((next: PlatformOverride) => {
    setOverrideState(next);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PLATFORM_OVERRIDE_KEY, next);
    }
  }, []);

  const registerBackHandler = useCallback((handler: () => boolean) => {
    backHandlersRef.current.push(handler);
    return () => {
      backHandlersRef.current = backHandlersRef.current.filter((h) => h !== handler);
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const detection = useMemo(() => {
    const hasCoarsePointer =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: coarse)').matches
        : false;
    const maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;
    const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';

    return detectPlatformMode({
      isNativeCapacitor,
      nativeIsTvSignal: readNativeTvSignal(),
      userAgent,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      hasCoarsePointer,
      maxTouchPoints,
      override,
    });
  }, [isNativeCapacitor, viewport.width, viewport.height, override]);

  // Apply data-platform attribute on <html> so CSS applies TV overscan safe-area and 10-foot sizing cleanly
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.platform = detection.mode;
    document.documentElement.dataset.runtime = isNativeCapacitor ? 'capacitor' : 'web';
  }, [detection.mode, isNativeCapacitor]);

  // Deterministic Spatial D-Pad Navigation Engine (Active in Google TV mode)
  useEffect(() => {
    if (detection.mode !== 'tv') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      const active = document.activeElement as HTMLElement | null;
      const isTextInput =
        active &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable) &&
        (active as HTMLInputElement).type !== 'checkbox' &&
        (active as HTMLInputElement).type !== 'button' &&
        (active as HTMLInputElement).type !== 'submit';

      // Media remote keys dispatch custom semantic events consumed by the player/Live TV
      if (key === 'MediaPlayPause' || key === 'MediaPlay' || key === 'MediaPause') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('omnistream:media-key', { detail: { key: 'MediaPlayPause' } }));
        return;
      }
      if (key === 'ChannelUp' || key === 'PageUp') {
        window.dispatchEvent(new CustomEvent('omnistream:media-key', { detail: { key: 'ChannelUp' } }));
        return;
      }
      if (key === 'ChannelDown' || key === 'PageDown') {
        window.dispatchEvent(new CustomEvent('omnistream:media-key', { detail: { key: 'ChannelDown' } }));
        return;
      }

      if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') {
        return;
      }

      // Allow horizontal caret movement inside text inputs
      if (isTextInput && (key === 'ArrowLeft' || key === 'ArrowRight')) {
        return;
      }

      const direction =
        key === 'ArrowUp'
          ? 'up'
          : key === 'ArrowDown'
          ? 'down'
          : key === 'ArrowLeft'
          ? 'left'
          : 'right';

      // Confine spatial navigation to topmost open dialog if present
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
      const scope: ParentNode = dialogs.length > 0 ? dialogs[dialogs.length - 1] : document;
      const candidates = getFocusableElements(scope);
      if (candidates.length === 0) return;

      e.preventDefault();

      if (!active || !candidates.includes(active)) {
        candidates[0].focus();
        candidates[0].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        return;
      }

      // Remember current focused element per row/section
      const currentRow = active.closest<HTMLElement>('[data-focus-row]')?.dataset.focusRow;
      if (currentRow) {
        rowFocusMemoryRef.current.set(currentRow, active);
      }

      let target = findNextSpatialTarget(active, candidates, direction);

      // If jumping vertically into a different row that has remembered focus, restore it
      if (target && (direction === 'up' || direction === 'down')) {
        const targetRow = target.closest<HTMLElement>('[data-focus-row]')?.dataset.focusRow;
        if (targetRow && targetRow !== currentRow) {
          const remembered = rowFocusMemoryRef.current.get(targetRow);
          if (remembered && candidates.includes(remembered)) {
            target = remembered;
          }
        }
      }

      if (target) {
        target.focus();
        target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [detection.mode]);

  // Android Hardware Back Button via @capacitor/app (tiered close + double-press to exit)
  useEffect(() => {
    if (!isNativeCapacitor) return;

    let removeListener: (() => Promise<void>) | null = null;
    let toastTimer: number | null = null;

    CapacitorApp.addListener('backButton', () => {
      // Run registered handlers from newest (topmost modal/player) to oldest
      for (let i = backHandlersRef.current.length - 1; i >= 0; i--) {
        const handled = backHandlersRef.current[i]();
        if (handled) return;
      }

      const now = Date.now();
      if (now - lastBackPressRef.current < 2200) {
        CapacitorApp.exitApp().catch(() => undefined);
      } else {
        lastBackPressRef.current = now;
        setBackExitToastVisible(true);
        if (toastTimer !== null) window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(() => setBackExitToastVisible(false), 2200);
      }
    })
      .then((handle) => {
        removeListener = () => handle.remove();
      })
      .catch(() => undefined);

    return () => {
      if (toastTimer !== null) window.clearTimeout(toastTimer);
      if (removeListener) void removeListener();
    };
  }, [isNativeCapacitor]);

  return (
    <PlatformContext.Provider
      value={{
        mode: detection.mode,
        detectedMode: detection.detectedMode,
        override: detection.override,
        reason: detection.reason,
        isTv: detection.mode === 'tv',
        isMobile: detection.mode === 'mobile',
        isDesktop: detection.mode === 'desktop',
        isNativeCapacitor,
        nativePlatformName,
        setPlatformOverride,
        backExitToastVisible,
        registerBackHandler,
      }}
    >
      {children}
      {backExitToastVisible && (
        <div
          role="status"
          className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[120] px-5 py-2.5 rounded-xl bg-[#121620]/95 border border-white/15 text-sm font-medium text-white shadow-2xl backdrop-blur-xl"
        >
          Pulsa Atrás de nuevo para salir de OmniStream
        </div>
      )}
    </PlatformContext.Provider>
  );
};

export function usePlatform() {
  const ctx = useContext(PlatformContext);
  if (!ctx) throw new Error('usePlatform debe utilizarse dentro de PlatformProvider');
  return ctx;
}
