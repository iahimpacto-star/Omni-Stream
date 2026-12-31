package com.omnistream.app.domain.playback

import com.omnistream.app.domain.model.CastilianStatus
import com.omnistream.app.domain.model.MediaSource
import com.omnistream.app.domain.model.ProviderType
import kotlin.math.abs

data class EvaluatedSource(
    val source: MediaSource,
    val castilianStatus: CastilianStatus,
    val eligibleForAutoPlay: Boolean,
)

enum class DecisionStatus {
    READY,
    NO_CONFIRMED_CASTILIAN,
    UNAVAILABLE,
}

data class PlaybackDecision(
    val status: DecisionStatus,
    val selected: MediaSource?,
    val failoverOrder: List<MediaSource>,
    val recommendationText: String,
    val warningMessage: String? = null,
)

object PlaybackDecisionEngine {

    private val CASTILIAN_REGEX = Regex(
        "\\b(?:es-es|castellano|castilian|spain|espana|españa|spanish\\s*\\(spain\\)|español\\s*\\(españa\\)|doblado\\s*castellano)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val LATIN_REGEX = Regex(
        "\\b(?:es-la|es-419|es-mx|latino|latam|latin|mexico|méxico|argentina|colombia|spanish\\s*\\(latin\\))\\b",
        RegexOption.IGNORE_CASE,
    )
    private val VOSE_REGEX = Regex("\\b(?:vose|sub\\s*esp|subtitulado|subtitled|vo\\+sub)\\b", RegexOption.IGNORE_CASE)
    private val AMBIGUOUS_SPANISH_REGEX = Regex("\\b(?:es|esp|spa|spanish|espanol|español)\\b", RegexOption.IGNORE_CASE)
    private val OTHER_LANG_REGEX = Regex("\\b(?:en|eng|english|fr|fre|french|de|ger|german|it|ita|pt|por|ja|jpn)\\b", RegexOption.IGNORE_CASE)

    fun classifyCastilian(
        source: MediaSource,
        confirmedCastilianCategories: Set<String> = emptySet(),
    ): CastilianStatus {
        val combined = buildString {
            append(source.languageTag.orEmpty()).append(' ')
            append(source.audioTracks.joinToString(" ")).append(' ')
            append(source.serverName).append(' ')
            append(source.categoryName.orEmpty())
        }

        if (VOSE_REGEX.containsMatchIn(combined)) return CastilianStatus.VOSE
        if (LATIN_REGEX.containsMatchIn(combined)) return CastilianStatus.LATIN_SPANISH
        if (CASTILIAN_REGEX.containsMatchIn(combined)) return CastilianStatus.CONFIRMED_CASTILIAN

        // User-confirmed Castilian IPTV category
        if (source.providerType == ProviderType.IPTV && source.categoryName != null) {
            if (confirmedCastilianCategories.any { it.equals(source.categoryName, ignoreCase = true) }) {
                return CastilianStatus.CONFIRMED_CASTILIAN
            }
        }

        if (AMBIGUOUS_SPANISH_REGEX.containsMatchIn(combined)) return CastilianStatus.AMBIGUOUS_SPANISH
        if (OTHER_LANG_REGEX.containsMatchIn(combined)) return CastilianStatus.OTHER_LANGUAGE
        return CastilianStatus.UNKNOWN
    }

    /**
     * Strict provider priority strictly ABOVE resolution:
     * 1. PLEX -> 2. IPTV -> 3. STREMIO.
     * Resolution/HDR only breaks ties within the SAME provider.
     */
    fun decidePlayback(
        sources: List<MediaSource>,
        confirmedCastilianCategories: Set<String> = emptySet(),
        offlineProviders: Set<ProviderType> = emptySet(),
    ): PlaybackDecision {
        val activeSources = sources.filter { it.available && it.providerType !in offlineProviders }
        if (activeSources.isEmpty()) {
            return PlaybackDecision(
                status = DecisionStatus.UNAVAILABLE,
                selected = null,
                failoverOrder = emptyList(),
                recommendationText = "No disponible actualmente",
                warningMessage = "Ninguna fuente está disponible en este momento.",
            )
        }

        val evaluated = activeSources.map { src ->
            val status = classifyCastilian(src, confirmedCastilianCategories)
            EvaluatedSource(
                source = src,
                castilianStatus = status,
                eligibleForAutoPlay = status == CastilianStatus.CONFIRMED_CASTILIAN,
            )
        }

        val rankedConfirmed = evaluated
            .filter { it.eligibleForAutoPlay }
            .sortedWith(
                compareBy<EvaluatedSource> { it.source.providerType.priorityRank }
                    .thenByDescending { it.source.resolution.rank }
                    .thenByDescending { if (it.source.isHdr) 1 else 0 }
            )
            .map { it.source }

        val winner = rankedConfirmed.firstOrNull()
            ?: return PlaybackDecision(
                status = DecisionStatus.NO_CONFIRMED_CASTILIAN,
                selected = null,
                failoverOrder = emptyList(),
                recommendationText = "Sin castellano confirmado",
                warningMessage = "No disponible en castellano confirmado. Puedes elegir otra fuente manualmente en «Ver fuentes».",
            )

        return PlaybackDecision(
            status = DecisionStatus.READY,
            selected = winner,
            failoverOrder = rankedConfirmed,
            recommendationText = "Recomendada: ${winner.providerType.displayName} · ${winner.resolution.label} · Castellano",
        )
    }

    fun canPreservePosition(from: MediaSource, to: MediaSource): Boolean {
        if (from.edition != to.edition) return false
        val d1 = from.durationMinutes
        val d2 = to.durationMinutes
        if (d1 != null && d2 != null && d1 > 0 && d2 > 0) {
            return abs(d1 - d2) <= 3
        }
        return true
    }

    fun nextFailoverSource(failoverOrder: List<MediaSource>, failedIds: Set<String>): MediaSource? =
        failoverOrder.firstOrNull { it.id !in failedIds }
}
