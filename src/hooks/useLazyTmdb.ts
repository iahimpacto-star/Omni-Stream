import { useEffect, useRef } from 'react';
import { buildCatalogCacheKey, getTmdbCacheEntry, setTmdbCacheEntry } from '../services/catalogDb';
import { lookupTmdbMetadata } from '../services/sourceConnectors';
import { cleanTmdbKey, DEFAULT_LANGUAGE, DEFAULT_REGION } from '../services/tmdbService';
import type { MediaItem } from '../types/media';
import { normalizeMediaKey } from '../utils/mediaParsers';

const inFlightKeys = new Set<string>();
const resolvedKeys = new Set<string>();

/**
 * Strictly on-demand (lazy) TMDB metadata enrichment hook triggered only when a card
 * enters the browser viewport via IntersectionObserver. Results are persisted in IndexedDB
 * under versioned Spanish (`catalog_v2_es-ES:...`) keys so repeated visits/scrolls never re-fetch.
 */
export function useLazyTmdbEnrichment(
  item: MediaItem,
  tmdbApiKey: string,
  onEnriched: (mediaId: string, patch: Partial<MediaItem>) => void,
  language = DEFAULT_LANGUAGE,
  region = DEFAULT_REGION
) {
  const ref = useRef<HTMLButtonElement | HTMLDivElement | null>(null);
  const cleanedKey = cleanTmdbKey(tmdbApiKey);

  const needsEnrichment = Boolean(
    cleanedKey &&
      !item.isDemo &&
      !item.tmdbEnriched &&
      (!item.poster || item.synopsis.startsWith('Película VOD') || item.synopsis.startsWith('Serie importada'))
  );

  useEffect(() => {
    if (!needsEnrichment || !ref.current) return;

    const cacheKey = buildCatalogCacheKey(
      language,
      'lazy_tmdb',
      `${item.kind}::${normalizeMediaKey(item.title, item.year)}`
    );
    if (resolvedKeys.has(cacheKey) || inFlightKeys.has(cacheKey)) return;

    const el = ref.current;
    let cancelled = false;

    const runEnrichment = async () => {
      if (inFlightKeys.has(cacheKey) || resolvedKeys.has(cacheKey)) return;
      inFlightKeys.add(cacheKey);

      try {
        const cached = await getTmdbCacheEntry(cacheKey);
        if (cancelled) return;
        if (cached) {
          resolvedKeys.add(cacheKey);
          if (cached.found && cached.data) {
            onEnriched(item.id, { ...cached.data, tmdbEnriched: true });
          }
          return;
        }

        const fetched = await lookupTmdbMetadata(
          item.originalTitle || item.title,
          item.kind,
          cleanedKey,
          language,
          region
        );
        if (cancelled) return;

        await setTmdbCacheEntry({
          key: cacheKey,
          updatedAt: Date.now(),
          found: Boolean(fetched),
          data: fetched || undefined,
        });
        resolvedKeys.add(cacheKey);

        if (fetched) {
          onEnriched(item.id, {
            title: fetched.title || item.title,
            originalTitle: item.originalTitle || fetched.originalTitle,
            poster: fetched.poster || item.poster,
            backdrop: fetched.backdrop || item.backdrop,
            synopsis: fetched.synopsis || item.synopsis,
            rating: fetched.rating || item.rating,
            year: fetched.year || item.year,
            genres: fetched.genres?.length ? fetched.genres : item.genres,
            tmdbEnriched: true,
          });
        }
      } finally {
        inFlightKeys.delete(cacheKey);
      }
    };

    if (typeof IntersectionObserver === 'undefined') {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            observer.disconnect();
            void runEnrichment();
            break;
          }
        }
      },
      { rootMargin: '120px' }
    );

    observer.observe(el);

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [
    item.id,
    item.kind,
    item.title,
    item.originalTitle,
    item.year,
    item.poster,
    item.backdrop,
    item.synopsis,
    item.rating,
    item.genres,
    needsEnrichment,
    cleanedKey,
    language,
    region,
    onEnriched,
  ]);

  return ref;
}
