package com.catpet.cat_pet_mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.core.content.FileProvider
import java.io.File

class UpdateInstallReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_INSTALL_STATUS = "com.catpet.cat_pet_mobile.ACTION_INSTALL_STATUS"
        private const val PREFS_NAME = "catcake_updater"
        private const val KEY_PENDING_RELAUNCH_UNTIL = "pending_relaunch_until"
        private const val KEY_LAST_APK_PATH = "last_apk_path"
        private const val KEY_LAST_INSTALL_ERROR = "last_install_error"
        private const val PENDING_WINDOW_MS = 10L * 60L * 1000L

        fun markPendingRelaunch(context: Context, apkPath: String) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit()
                .putLong(KEY_PENDING_RELAUNCH_UNTIL, System.currentTimeMillis() + PENDING_WINDOW_MS)
                .putString(KEY_LAST_APK_PATH, apkPath)
                .putString(KEY_LAST_INSTALL_ERROR, "")
                .commit()
        }

        fun consumePendingRelaunch(context: Context): Boolean {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val until = prefs.getLong(KEY_PENDING_RELAUNCH_UNTIL, 0L)
            if (until <= 0L) return false
            prefs.edit().putLong(KEY_PENDING_RELAUNCH_UNTIL, 0L).commit()
            return until >= System.currentTimeMillis()
        }

        fun clearPendingRelaunch(context: Context, error: String? = null) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val editor = prefs.edit().putLong(KEY_PENDING_RELAUNCH_UNTIL, 0L)
            if (error != null) {
                editor.putString(KEY_LAST_INSTALL_ERROR, error)
            }
            editor.commit()
        }

        fun relaunchApp(context: Context) {
            val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP
                )
            }
            if (launchIntent != null) {
                try {
                    context.startActivity(launchIntent)
                } catch (_: Throwable) {
                    // Ignore background activity start restrictions on locked screens
                }
            }
        }

        fun launchViewFallback(context: Context, apkFile: File): Boolean {
            if (!apkFile.exists() || apkFile.length() <= 0L) return false
            return try {
                val uri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    apkFile
                )
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                context.startActivity(installIntent)
                true
            } catch (_: Throwable) {
                false
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_INSTALL_STATUS -> handleInstallStatus(context, intent)
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                if (consumePendingRelaunch(context)) {
                    relaunchApp(context)
                }
            }
        }
    }

    private fun handleInstallStatus(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                }
                if (confirmIntent != null) {
                    try {
                        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        context.startActivity(confirmIntent)
                        return
                    } catch (_: Throwable) {
                        // Fall through to FileProvider ACTION_VIEW fallback
                    }
                }
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val lastPath = prefs.getString(KEY_LAST_APK_PATH, "") ?: ""
                if (lastPath.isNotEmpty()) {
                    launchViewFallback(context, File(lastPath))
                }
            }

            PackageInstaller.STATUS_SUCCESS -> {
                consumePendingRelaunch(context)
                relaunchApp(context)
            }

            else -> {
                val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                    ?: "install_failed_$status"
                clearPendingRelaunch(context, message)
            }
        }
    }
}
