package com.omnistream.app.domain.matching

import com.omnistream.app.domain.model.LiveChannel
import com.omnistream.app.domain.model.LiveChannelVersion
import com.omnistream.app.domain.model.ManualMatchOverride
import com.omnistream.app.domain.model.MediaEdition
import com.omnistream.app.domain.model.UnifiedMediaItem
import com.omnistream.app.domain.model.VideoResolution
import java.text.Normalizer
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

data class MatchResult(
    val matched: Boolean,
    val confidence: Double,
    val level: Int,
    val reason: String,
)

object MediaMatchingEngine {

    private val DIACRITICS_REGEX = Regex("\\p{InCombiningDiacriticalMarks}+")
    private val PROVIDER_PREFIX_REGEX = Regex(
        "^\\s*(?:\\[[^\\]]+]|\\([^)]+\\)|(?:ES|SPA|ESP|SP|EN|US|UK|LAT|4K|UHD|FHD|HD|HEVC|H265|H264|VOD|D\\+|NF|AMZN)\\s*[|:·\\-/]+\\s*)+",
        RegexOption.IGNORE_CASE,
    )
    private val NOISE_TOKENS_REGEX = Regex(
        "\\b(?:2160p|1080p|720p|480p|4k|uhd|fhd|hd|sd|hdr10\\+?|hdr|dv|dolby\\s*vision|web[.\\s-]?dl|webrip|bluray|bdrip|remux|x264|x265|h264|h265|hevc|10bit|atmos|ddp5\\.?1|aac|dual|multi|castellano|espanol|spanish|latino|vose|subtitulado)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val ADULT_REGEX = Regex("\\b(?:xxx|adult|adultos|\\+18|18\\+|porn|erotic|erotico|nsfw)\\b", RegexOption.IGNORE_CASE)
    private val QUALITY_SUFFIX_REGEX = Regex("(?:\\s*[|\\-·]*\\s*(?:4K|UHD|FHD|HD|SD|HEVC|H265|H264|50FPS|60FPS|RAW|BACKUP|VIP|LOW))+\\s*$", RegexOption.IGNORE_CASE)

    fun normalizeTitle(raw: String): String {
        var s = Normalizer.normalize(raw, Normalizer.Form.NFD).replace(DIACRITICS_REGEX, "")
        s = PROVIDER_PREFIX_REGEX.replace(s, " ")
        s = s.replace(Regex("\\(\\s*(?:19|20)\\d{2}\\s*\\)"), " ")
        s = NOISE_TOKENS_REGEX.replace(s, " ")
        s = s.lowercase()
            .replace(Regex("[^a-z0-9\\s]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
        return s
    }

    fun detectEdition(raw: String): MediaEdition {
        val text = raw.lowercase()
        return when {
            text.contains("director's cut") || text.contains("directors cut") || text.contains("montaje del director") -> MediaEdition.DIRECTORS_CUT
            text.contains("extended") || text.contains("extendida") -> MediaEdition.EXTENDED
            text.contains("remastered") || text.contains("remasterizada") -> MediaEdition.REMASTERED
            text.contains("unrated") || text.contains("sin censura") -> MediaEdition.UNRATED
            text.contains("imax") -> MediaEdition.IMAX
            text.contains("theatrical") || text.contains("cines") -> MediaEdition.THEATRICAL
            else -> MediaEdition.STANDARD
        }
    }

    fun isAdultCategory(category: String): Boolean = ADULT_REGEX.containsMatchIn(category)

    private fun extractRegionalVariant(raw: String): String? {
        val lower = raw.lowercase()
        return when {
            Regex("\\b(?:uk|u\\.k\\.|reino unido|british)\\b").containsMatchIn(lower) -> "UK"
            Regex("\\b(?:us|u\\.s\\.|usa|estados unidos)\\b").containsMatchIn(lower) -> "US"
            else -> null
        }
    }

    private fun extractSequelMarker(normalized: String): String? {
        val match = Regex("\\b(?:part|parte|vol|volumen)?\\s*(2|3|4|5|6|7|8|9|ii|iii|iv|v|vi|vii|viii|ix)$")
            .find(normalized)
        return when (match?.groupValues?.getOrNull(1)) {
            "2", "ii" -> "2"
            "3", "iii" -> "3"
            "4", "iv" -> "4"
            "5", "v" -> "5"
            else -> match?.groupValues?.getOrNull(1)
        }
    }

    fun levenshteinSimilarity(a: String, b: String): Double {
        if (a == b) return 1.0
        if (a.isEmpty() || b.isEmpty()) return 0.0
        val dp = IntArray(b.length + 1) { it }
        for (i in 1..a.length) {
            var prev = dp[0]
            dp[0] = i
            for (j in 1..b.length) {
                val temp = dp[j]
                val cost = if (a[i - 1] == b[j - 1]) 0 else 1
                dp[j] = min(min(dp[j] + 1, dp[j - 1] + 1), prev + cost)
                prev = temp
            }
        }
        return 1.0 - dp[b.length].toDouble() / max(a.length, b.length).toDouble()
    }

    fun evaluateMatch(
        a: UnifiedMediaItem,
        b: UnifiedMediaItem,
        overrides: List<ManualMatchOverride> = emptyList(),
    ): MatchResult {
        if (a.kind != b.kind) {
            return MatchResult(false, 0.0, 0, "Different media kind")
        }

        // Level 7: Manual override takes absolute precedence
        val overrideA = overrides.firstOrNull { it.providerItemId == a.canonicalKey }
        val overrideB = overrides.firstOrNull { it.providerItemId == b.canonicalKey }
        val effTmdbA = overrideA?.targetTmdbId ?: a.tmdbId
        val effTmdbB = overrideB?.targetTmdbId ?: b.tmdbId
        val effImdbA = overrideA?.targetImdbId ?: a.imdbId
        val effImdbB = overrideB?.targetImdbId ?: b.imdbId

        // Anti-false-positive guards: remakes (>1 year apart), regional variants (UK vs US), sequels (Gladiator vs Gladiator II)
        val regionA = extractRegionalVariant(a.title)
        val regionB = extractRegionalVariant(b.title)
        if (regionA != null && regionB != null && regionA != regionB) {
            return MatchResult(false, 0.0, 0, "Regional variant conflict ($regionA vs $regionB)")
        }

        if (a.year > 1900 && b.year > 1900 && abs(a.year - b.year) > 1) {
            // Even if an external ID was mistakenly assigned, >2y gap blocks remake collision
            if (abs(a.year - b.year) > 2) {
                return MatchResult(false, 0.0, 0, "Year contradiction (remake/sequel guard)")
            }
        }

        // Level 1: External IDs (TMDB / IMDb / TVDB)
        if (effTmdbA != null && effTmdbB != null) {
            return if (effTmdbA == effTmdbB) {
                MatchResult(true, 1.0, 1, "Exact TMDB ID match")
            } else {
                MatchResult(false, 0.0, 1, "Conflicting TMDB IDs")
            }
        }
        if (effImdbA != null && effImdbB != null) {
            return if (effImdbA.equals(effImdbB, ignoreCase = true)) {
                MatchResult(true, 1.0, 1, "Exact IMDb ID match")
            } else {
                MatchResult(false, 0.0, 1, "Conflicting IMDb IDs")
            }
        }

        val titlesA = (listOf(a.title, a.originalTitle) + a.alternativeTitles)
            .filterNotNull()
            .map { normalizeTitle(it) }
            .filter { it.isNotEmpty() }
            .distinct()
        val titlesB = (listOf(b.title, b.originalTitle) + b.alternativeTitles)
            .filterNotNull()
            .map { normalizeTitle(it) }
            .filter { it.isNotEmpty() }
            .distinct()

        // Sequel guard
        val seqA = extractSequelMarker(titlesA.firstOrNull().orEmpty())
        val seqB = extractSequelMarker(titlesB.firstOrNull().orEmpty())
        if (seqA != seqB) {
            return MatchResult(false, 0.0, 0, "Sequel mismatch ($seqA vs $seqB)")
        }

        // Level 2 & 3: Normalized exact or alternative title match + year compatibility
        val yearCompatible = a.year <= 1900 || b.year <= 1900 || abs(a.year - b.year) <= 1
        if (yearCompatible && titlesA.any { it in titlesB }) {
            return MatchResult(true, 0.94, 2, "Normalized/alternative title match")
        }

        // Level 4: Bounded fuzzy similarity (>= 0.88) only when years strictly match
        if (a.year > 1900 && b.year > 1900 && abs(a.year - b.year) <= 1) {
            var bestSim = 0.0
            for (ta in titlesA) {
                for (tb in titlesB) {
                    bestSim = max(bestSim, levenshteinSimilarity(ta, tb))
                }
            }
            if (bestSim >= 0.88) {
                return MatchResult(true, bestSim, 4, "Bounded fuzzy match ($bestSim)")
            }
        }

        return MatchResult(false, 0.0, 0, "No safe match")
    }

    /**
     * Groups technical quality variants of the same Live TV channel (e.g. "La 1 HD", "La 1 FHD", "La 1 4K" -> "La 1")
     * without merging distinct regional channels.
     */
    fun groupLiveChannelVersions(channels: List<LiveChannel>): List<LiveChannel> {
        val grouped = LinkedHashMap<String, LiveChannel>()
        for (ch in channels) {
            val cleanName = QUALITY_SUFFIX_REGEX.replace(ch.canonicalName, "").trim().ifEmpty { ch.canonicalName }
            val key = "${normalizeTitle(cleanName)}::${normalizeTitle(ch.group)}"
            val existing = grouped[key]
            if (existing == null) {
                grouped[key] = ch.copy(canonicalName = cleanName)
            } else {
                val mergedVersions = (existing.versions + ch.versions)
                    .distinctBy { it.streamUrl }
                    .sortedByDescending { it.resolution.rank }
                grouped[key] = existing.copy(
                    versions = mergedVersions,
                    logoUrl = existing.logoUrl ?: ch.logoUrl,
                    epgId = existing.epgId ?: ch.epgId,
                    isFavorite = existing.isFavorite || ch.isFavorite,
                )
            }
        }
        return grouped.values.toList()
    }
}
