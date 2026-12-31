import type { MediaItem, UserProfile } from '../types/media';
import { decidePlayback, type PlaybackDecisionContext } from './playbackDecisionEngine';

export interface LocalRecommendationGroup {
  anchorTitle: string;
  anchorMediaId: string;
  items: MediaItem[];
}

/**
 * Purely local, deterministic recommendation engine ("Porque has visto...").
 * - Uses ONLY local watch history, completed movies, followed series, frequent genres,
 *   actors, directors, and available ratings.
 * - Prioritizes content available in confirmed Castilian Spanish.
 * - Never calls AI/LLM APIs and never transmits personal watch history externally.
 */
export function buildLocalRecommendations(
  catalog: MediaItem[],
  profile: Pick<UserProfile, 'watchedMediaIds' | 'watchedEpisodeIds' | 'progress' | 'history' | 'watchlistIds' | 'isKids'>,
  decisionContext?: PlaybackDecisionContext,
  maxItems = 18
): LocalRecommendationGroup | null {
  if (!catalog.length) return null;

  const byId = new Map<string, MediaItem>();
  for (const item of catalog) {
    byId.set(item.id, item);
  }

  const watchedSet = new Set(profile.watchedMediaIds || []);
  const watchedEpSet = new Set(profile.watchedEpisodeIds || []);

  // Gather seed items from recent history, completed movies, and followed series
  const seedItems: MediaItem[] = [];
  const seenSeedIds = new Set<string>();
  const addSeed = (id?: string) => {
    if (!id || seenSeedIds.has(id)) return;
    const item = byId.get(id);
    if (!item) return;
    seenSeedIds.add(id);
    seedItems.push(item);
  };

  for (const h of [...(profile.history || [])].sort((a, b) => b.watchedAt - a.watchedAt)) {
    addSeed(h.mediaId);
    if (seedItems.length >= 12) break;
  }
  for (const id of profile.watchedMediaIds || []) {
    addSeed(id);
    if (seedItems.length >= 16) break;
  }
  for (const prog of Object.values(profile.progress || {}).sort((a, b) => b.updatedAt - a.updatedAt)) {
    addSeed(prog.mediaId);
    if (seedItems.length >= 20) break;
  }

  if (seedItems.length === 0) return null;

  // Build local affinity weights: genres, actors, directors, kind
  const genreWeights = new Map<string, number>();
  const castWeights = new Map<string, number>();
  const directorWeights = new Map<string, number>();
  const anchor = seedItems[0];

  seedItems.forEach((seed, idx) => {
    const recencyWeight = Math.max(1, 5 - Math.floor(idx / 3));
    for (const g of seed.genres || []) {
      const key = g.trim().toLowerCase();
      if (key) genreWeights.set(key, (genreWeights.get(key) || 0) + recencyWeight * 2);
    }
    for (const actor of (seed.cast || []).slice(0, 6)) {
      const key = actor.trim().toLowerCase();
      if (key) castWeights.set(key, (castWeights.get(key) || 0) + recencyWeight * 2.5);
    }
    if (seed.director) {
      const key = seed.director.trim().toLowerCase();
      if (key) directorWeights.set(key, (directorWeights.get(key) || 0) + recencyWeight * 3);
    }
  });

  // Score candidate items excluding already-finished movies & seed items
  const scored: Array<{ item: MediaItem; score: number }> = [];

  for (const candidate of catalog) {
    if (profile.isKids && !candidate.isKidsFriendly) continue;
    if (seenSeedIds.has(candidate.id)) continue;
    // Never repeatedly recommend finished movies
    if (candidate.kind === 'movie' && watchedSet.has(candidate.id)) continue;
    // Exclude fully completed series
    if (
      candidate.kind === 'series' &&
      candidate.episodes?.length &&
      candidate.episodes.every((ep) => watchedEpSet.has(ep.id))
    ) {
      continue;
    }

    let score = 0;

    // Genre overlap
    for (const g of candidate.genres || []) {
      const w = genreWeights.get(g.trim().toLowerCase());
      if (w) score += w;
    }
    // Cast overlap
    for (const actor of (candidate.cast || []).slice(0, 6)) {
      const w = castWeights.get(actor.trim().toLowerCase());
      if (w) score += w;
    }
    // Director overlap
    if (candidate.director) {
      const w = directorWeights.get(candidate.director.trim().toLowerCase());
      if (w) score += w;
    }

    if (score <= 0) continue;

    // Bonus for anchor direct genre/kind similarity
    if (candidate.kind === anchor.kind) score += 1.5;

    // Rating & recent freshness bonus
    if (candidate.rating >= 7.0) score += (candidate.rating - 6.5) * 1.2;
    if (candidate.addedAt > Date.now() - 21 * 86_400_000) score += 2;

    // Strong priority for content playable in confirmed Castilian Spanish
    if (candidate.sources.length > 0) {
      const decision = decidePlayback(candidate.sources, decisionContext);
      if (decision.status === 'ready') {
        score += 25;
      } else {
        score += 2;
      }
    }

    scored.push({ item: candidate, score });
  }

  if (scored.length === 0) return null;

  scored.sort((a, b) => b.score - a.score || (b.item.rating || 0) - (a.item.rating || 0));

  // Deduplicate by ID/canonical key
  const out: MediaItem[] = [];
  const seenOut = new Set<string>();
  for (const entry of scored) {
    const k = entry.item.imdbId || (entry.item.tmdbId ? `tmdb:${entry.item.tmdbId}` : entry.item.id);
    if (seenOut.has(k)) continue;
    seenOut.add(k);
    out.push(entry.item);
    if (out.length >= maxItems) break;
  }

  if (out.length === 0) return null;

  return {
    anchorTitle: anchor.title,
    anchorMediaId: anchor.id,
    items: out,
  };
}
