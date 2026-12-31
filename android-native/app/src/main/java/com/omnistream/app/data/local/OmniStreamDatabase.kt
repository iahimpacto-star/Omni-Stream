package com.omnistream.app.data.local

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Fts4
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

@Entity(tableName = "media_items")
data class MediaEntity(
    @PrimaryKey val canonicalKey: String,
    val kind: String,
    val title: String,
    val normalizedTitle: String,
    val year: Int,
    val tmdbId: Int?,
    val imdbId: String?,
    val posterUrl: String?,
    val backdropUrl: String?,
    val synopsis: String,
    val updatedAtMs: Long,
)

@Fts4(contentEntity = MediaEntity::class)
@Entity(tableName = "media_items_fts")
data class MediaFtsEntity(
    val title: String,
    val normalizedTitle: String,
)

@Entity(tableName = "live_channels")
data class LiveChannelEntity(
    @PrimaryKey val id: String,
    val canonicalName: String,
    val number: Int,
    val groupName: String,
    val logoUrl: String?,
    val epgId: String?,
    val streamUrl: String,
    val resolutionLabel: String,
    val isFavorite: Boolean,
    val isAdult: Boolean,
)

@Entity(tableName = "epg_programs")
data class EpgProgramEntity(
    @PrimaryKey val id: String,
    val channelEpgId: String,
    val title: String,
    val description: String,
    val category: String,
    val startTimeMs: Long,
    val endTimeMs: Long,
)

@Entity(tableName = "watch_progress")
data class WatchProgressEntity(
    @PrimaryKey val canonicalKey: String,
    val episodeKey: String?,
    val positionMs: Long,
    val durationMs: Long,
    val providerType: String,
    val edition: String,
    val completed: Boolean,
    val updatedAtMs: Long,
)

@Dao
interface OmniStreamDao {
    @Query("SELECT * FROM media_items ORDER BY updatedAtMs DESC LIMIT :limit")
    suspend fun getRecentMedia(limit: Int = 200): List<MediaEntity>

    @Query(
        """
        SELECT media_items.* FROM media_items
        JOIN media_items_fts ON media_items.rowid = media_items_fts.docid
        WHERE media_items_fts MATCH :ftsQuery
        LIMIT :limit
        """
    )
    suspend fun searchMediaFts(ftsQuery: String, limit: Int = 60): List<MediaEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertMedia(items: List<MediaEntity>)

    @Query("SELECT * FROM live_channels WHERE (:hideAdult = 0 OR isAdult = 0) ORDER BY number ASC")
    suspend fun getLiveChannels(hideAdult: Boolean = true): List<LiveChannelEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertChannels(channels: List<LiveChannelEntity>)

    @Query("SELECT * FROM epg_programs WHERE endTimeMs >= :windowStartMs AND startTimeMs <= :windowEndMs ORDER BY startTimeMs ASC")
    suspend fun getEpgWindow(windowStartMs: Long, windowEndMs: Long): List<EpgProgramEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertEpg(programs: List<EpgProgramEntity>)

    @Query("SELECT * FROM watch_progress ORDER BY updatedAtMs DESC")
    suspend fun getAllProgress(): List<WatchProgressEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun saveProgress(progress: WatchProgressEntity)
}

@Database(
    entities = [
        MediaEntity::class,
        MediaFtsEntity::class,
        LiveChannelEntity::class,
        EpgProgramEntity::class,
        WatchProgressEntity::class,
    ],
    version = 1,
    exportSchema = false,
)
abstract class OmniStreamDatabase : RoomDatabase() {
    abstract fun dao(): OmniStreamDao

    companion object {
        @Volatile
        private var INSTANCE: OmniStreamDatabase? = null

        fun getInstance(context: Context): OmniStreamDatabase =
            INSTANCE ?: synchronized(this) {
                INSTANCE ?: Room.databaseBuilder(
                    context.applicationContext,
                    OmniStreamDatabase::class.java,
                    "omnistream_local.db",
                ).build().also { INSTANCE = it }
            }
    }
}

/**
 * Hardware-backed Android Keystore credential storage for Plex tokens and IPTV Xtream credentials.
 * Never writes secrets to plain logs or unencrypted files.
 */
class SecureCredentialStore(context: Context) {
    private val masterKey = MasterKey.Builder(context)
        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        .build()

    private val prefs = EncryptedSharedPreferences.create(
        context,
        "omnistream_secure_credentials",
        masterKey,
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )

    fun saveSecret(key: String, value: String) {
        prefs.edit().putString(key, value).apply()
    }

    fun getSecret(key: String): String? = prefs.getString(key, null)

    fun clearSecret(key: String) {
        prefs.edit().remove(key).apply()
    }
}
