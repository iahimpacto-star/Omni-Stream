import { useEffect, useMemo, useRef, useState } from 'react';
import { computeVirtualRange } from '../utils/mediaParsers';

interface ContainerVirtualizerOptions {
  itemCount: number;
  itemHeight: number;
  overscan?: number;
  defaultViewportHeight?: number;
}

/**
 * Virtualizes a scrollable container (e.g., EPG grid, Channel Manager, Live TV channel drawer)
 * so thousands of channels render smoothly with constant DOM size.
 */
export function useContainerVirtualizer({
  itemCount,
  itemHeight,
  overscan = 6,
  defaultViewportHeight = 480,
}: ContainerVirtualizerOptions) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(defaultViewportHeight);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const updateSize = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    updateSize();

    const onScroll = () => {
      setScrollTop(el.scrollTop);
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateSize);
      ro.observe(el);
    }

    return () => {
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, []);

  const range = useMemo(
    () => computeVirtualRange(itemCount, itemHeight, scrollTop, viewportHeight, overscan),
    [itemCount, itemHeight, scrollTop, viewportHeight, overscan]
  );

  return { scrollRef, ...range };
}

interface WindowGridVirtualizerOptions {
  rowCount: number;
  rowHeight: number;
  overscan?: number;
}

/**
 * Virtualizes rows relative to the main browser window scroll (used for Movies/Series grids & lists).
 */
export function useWindowRowVirtualizer({
  rowCount,
  rowHeight,
  overscan = 3,
}: WindowGridVirtualizerOptions) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollState, setScrollState] = useState({ scrollTop: 0, viewportHeight: 900 });

  useEffect(() => {
    let rafId: number | null = null;

    const measure = () => {
      rafId = null;
      const el = containerRef.current;
      const vh = window.innerHeight || 900;
      if (!el) {
        setScrollState({ scrollTop: 0, viewportHeight: vh });
        return;
      }
      const rect = el.getBoundingClientRect();
      const relativeScrollTop = Math.max(0, -rect.top);
      setScrollState((prev) =>
        Math.abs(prev.scrollTop - relativeScrollTop) > 12 || prev.viewportHeight !== vh
          ? { scrollTop: relativeScrollTop, viewportHeight: vh }
          : prev
      );
    };

    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(measure);
    };

    measure();
    window.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure, { passive: true });

    return () => {
      window.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const range = useMemo(
    () =>
      computeVirtualRange(
        rowCount,
        rowHeight,
        scrollState.scrollTop,
        scrollState.viewportHeight,
        overscan
      ),
    [rowCount, rowHeight, scrollState.scrollTop, scrollState.viewportHeight, overscan]
  );

  return { containerRef, ...range };
}
