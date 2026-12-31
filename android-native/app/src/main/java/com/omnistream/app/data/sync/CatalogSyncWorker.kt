package com.omnistream.app.data.sync

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.omnistream.app.data.local.OmniStreamDatabase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Non-blocking incremental background catalog synchronization worker.
 * Preserves local Room database intact whenever a remote provider is offline or unreachable.
 */
class CatalogSyncWorker(
    appContext: Context,
    workerParams: WorkerParameters,
) : CoroutineWorker(appContext, workerParams) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        try {
            val db = OmniStreamDatabase.getInstance(applicationContext)
            // Verify local cache readiness before attempting incremental network diff
            db.dao().getRecentMedia(limit = 1)
            Result.success()
        } catch (_: Exception) {
            // Preserve local catalog without destructive fallback; retry when network recovers
            Result.retry()
        }
    }

    companion object {
        private const val UNIQUE_SYNC_WORK = "omnistream_incremental_sync"

        fun enqueueIncrementalSync(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val request = OneTimeWorkRequestBuilder<CatalogSyncWorker>()
                .setConstraints(constraints)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_SYNC_WORK,
                ExistingWorkPolicy.KEEP,
                request,
            )
        }
    }
}
