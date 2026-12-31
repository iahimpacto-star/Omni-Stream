package com.omnistream.app.domain.model

enum class ProviderType(val priorityRank: Int, val displayName: String) {
    PLEX(1, "Plex"),
    IPTV(2, "IPTV"),
    STREMIO(3, "Stremio"),
}

enum class MediaKind { MOVIE, SERIES }

enum class MediaEdition {
    STANDARD,
    EXTENDED,
    DIRECTORS_CUT,
    THEATRICAL,
    REMASTERED,
    UNRATED,
    IMAX,
    SPECIAL,
}

enum class CastilianStatus {
    CONFIRMED_CASTILIAN,
    AMBIGUOUS_SPANISH,
    LATIN_SPANISH,
    OTHER_LANGUAGE,
    VOSE,
    UNKNOWN,
}

enum class VideoResolution(val rank: Int, val label: String) {
    UHD_4K(4, "4K"),
    FHD_1080P(3, "1080p"),
    HD_720P(2, "720p"),
    SD(1, "SD"),
}

data class MediaSource(
    val id: String,
    val providerId: String,
    val providerType: ProviderType,
    val serverName: String,
    val streamUrl: String,
    val resolution: VideoResolution,
    val isHdr: Boolean = false,
    val edition: MediaEdition = MediaEdition.STANDARD,
    val languageTag: String? = null,
    val audioTracks: List<String> = emptyList(),
    val categoryName: String? = null,
    val durationMinutes: Int? = null,
    val available: Boolean = true,
)

data class UnifiedMediaItem(
    val canonicalKey: String,
    val kind: MediaKind,
    val title: String,
    val originalTitle: String? = null,
    val alternativeTitles: List<String> = emptyList(),
    val year: Int,
    val durationMinutes: Int = 0,
    val tmdbId: Int? = null,
    val imdbId: String? = null,
    val tvdbId: Int? = null,
    val posterUrl: String? = null,
    val backdropUrl: String? = null,
    val synopsis: String = "",
    val sources: List<MediaSource> = emptyList(),
)

data class LiveChannelVersion(
    val id: String,
    val name: String,
    val streamUrl: String,
    val resolution: VideoResolution,
)

data class LiveChannel(
    val id: String,
    val canonicalName: String,
    val number: Int,
    val group: String,
    val logoUrl: String? = null,
    val epgId: String? = null,
    val isFavorite: Boolean = false,
    val isAdult: Boolean = false,
    val versions: List<LiveChannelVersion> = emptyList(),
)

data class EpgProgram(
    val id: String,
    val channelEpgId: String,
    val title: String,
    val description: String = "",
    val category: String = "",
    val startTimeMs: Long,
    val endTimeMs: Long,
)

data class ManualMatchOverride(
    val id: String,
    val providerItemId: String,
    val targetTmdbId: Int? = null,
    val targetImdbId: String? = null,
    val customPosterUrl: String? = null,
    val updatedAtMs: Long = System.currentTimeMillis(),
)

data class WatchProgress(
    val canonicalKey: String,
    val episodeKey: String? = null,
    val positionMs: Long,
    val durationMs: Long,
    val providerType: ProviderType,
    val edition: MediaEdition = MediaEdition.STANDARD,
    val completed: Boolean = false,
    val updatedAtMs: Long = System.currentTimeMillis(),
)
