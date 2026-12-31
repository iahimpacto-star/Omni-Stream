package com.omnistream.app

import com.omnistream.app.domain.matching.MediaMatchingEngine
import com.omnistream.app.domain.model.CastilianStatus
import com.omnistream.app.domain.model.LiveChannel
import com.omnistream.app.domain.model.LiveChannelVersion
import com.omnistream.app.domain.model.MediaKind
import com.omnistream.app.domain.model.MediaSource
import com.omnistream.app.domain.model.ProviderType
import com.omnistream.app.domain.model.UnifiedMediaItem
import com.omnistream.app.domain.model.VideoResolution
import com.omnistream.app.domain.playback.DecisionStatus
import com.omnistream.app.domain.playback.PlaybackDecisionEngine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreEnginesTest {

    @Test
    fun plex1080pCastilianBeatsIptv4kAndStremio4kCastilian() {
        val sources = listOf(
            MediaSource("s-iptv", "iptv1", ProviderType.IPTV, "IPTV 4K", "http://iptv/4k.m3u8", VideoResolution.UHD_4K, languageTag = "Castellano"),
            MediaSource("s-stremio", "str1", ProviderType.STREMIO, "Stremio 4K", "https://str/4k.mkv", VideoResolution.UHD_4K, languageTag = "es-ES"),
            MediaSource("s-plex", "plex1", ProviderType.PLEX, "Plex Casa", "http://plex/1080.mp4", VideoResolution.FHD_1080P, languageTag = "Spanish (Spain)"),
        )
        val decision = PlaybackDecisionEngine.decidePlayback(sources)
        assertEquals(DecisionStatus.READY, decision.status)
        assertEquals("s-plex", decision.selected?.id)
    }

    @Test
    fun genericSpanishIsNotAutoConfirmedCastilian() {
        val ambiguous = MediaSource(
            id = "s-amb",
            providerId = "iptv1",
            providerType = ProviderType.IPTV,
            serverName = "IPTV",
            streamUrl = "http://iptv/m.mp4",
            resolution = VideoResolution.FHD_1080P,
            languageTag = "ESP",
        )
        assertEquals(CastilianStatus.AMBIGUOUS_SPANISH, PlaybackDecisionEngine.classifyCastilian(ambiguous))
        val decision = PlaybackDecisionEngine.decidePlayback(listOf(ambiguous))
        assertEquals(DecisionStatus.NO_CONFIRMED_CASTILIAN, decision.status)
    }

    @Test
    fun preventsRemakeSequelAndRegionalFalsePositives() {
        val dune1984 = UnifiedMediaItem("dune-1984", MediaKind.MOVIE, "Dune", year = 1984)
        val dune2021 = UnifiedMediaItem("dune-2021", MediaKind.MOVIE, "Dune", year = 2021)
        assertFalse(MediaMatchingEngine.evaluateMatch(dune1984, dune2021).matched)

        val glad1 = UnifiedMediaItem("glad-2000", MediaKind.MOVIE, "Gladiator", year = 2000)
        val glad2 = UnifiedMediaItem("glad-2024", MediaKind.MOVIE, "Gladiator II", year = 2024)
        assertFalse(MediaMatchingEngine.evaluateMatch(glad1, glad2).matched)

        val officeUk = UnifiedMediaItem("office-uk", MediaKind.SERIES, "The Office (UK)", year = 2001)
        val officeUs = UnifiedMediaItem("office-us", MediaKind.SERIES, "The Office (US)", year = 2005)
        assertFalse(MediaMatchingEngine.evaluateMatch(officeUk, officeUs).matched)
    }

    @Test
    fun groupsLiveChannelQualityVariantsWithoutMergingRegionalChannels() {
        val channels = listOf(
            LiveChannel("c1", "La 1 HD", 1, "España", versions = listOf(LiveChannelVersion("c1", "La 1 HD", "http://tv/1hd", VideoResolution.HD_720P))),
            LiveChannel("c2", "La 1 FHD", 1, "España", versions = listOf(LiveChannelVersion("c2", "La 1 FHD", "http://tv/1fhd", VideoResolution.FHD_1080P))),
            LiveChannel("c3", "La 1 4K", 1, "España", versions = listOf(LiveChannelVersion("c3", "La 1 4K", "http://tv/14k", VideoResolution.UHD_4K))),
            LiveChannel("c4", "Canal Sur Andalucía HD", 2, "Autonómicos", versions = listOf(LiveChannelVersion("c4", "Canal Sur", "http://tv/cs", VideoResolution.HD_720P))),
            LiveChannel("c5", "TV3 Cataluña HD", 3, "Autonómicos", versions = listOf(LiveChannelVersion("c5", "TV3", "http://tv/tv3", VideoResolution.HD_720P))),
        )
        val grouped = MediaMatchingEngine.groupLiveChannelVersions(channels)
        assertEquals(3, grouped.size)
        val la1 = grouped.first { it.canonicalName == "La 1" }
        assertEquals(3, la1.versions.size)
        assertEquals(VideoResolution.UHD_4K, la1.versions.first().resolution)
        assertTrue(grouped.any { it.canonicalName.contains("Canal Sur") })
        assertTrue(grouped.any { it.canonicalName.contains("TV3") })
    }
}
