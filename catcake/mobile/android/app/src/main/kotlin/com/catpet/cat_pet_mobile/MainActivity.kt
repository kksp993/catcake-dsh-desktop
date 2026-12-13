package com.catpet.cat_pet_mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.FlutterShellArgs
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.concurrent.Executors

class MainActivity : FlutterActivity() {
    private val updaterExecutor = Executors.newSingleThreadExecutor()

    @Volatile
    private var cachedSourceKey: String = ""

    @Volatile
    private var cachedSourceSha256: String = ""

    override fun getFlutterShellArgs(): FlutterShellArgs {
        return super.getFlutterShellArgs().apply {
            // Force Impeller OpenGLES backend to avoid Vulkan driver/GPU virtualization crashes (e.g. HarmonyOS 卓易通 containers)
            add("--impeller-backend=opengles")
        }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // Flutter 侧换猫/改名/改台词后调 widget/refresh → 通知桌面小组件重读 SharedPreferences
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "catpet/widget")
            .setMethodCallHandler { call, result ->
                if (call.method == "refresh") {
                    val mgr = AppWidgetManager.getInstance(this)
                    val ids = mgr.getAppWidgetIds(ComponentName(this, CakeWidgetProvider::class.java))
                    if (ids.isNotEmpty()) {
                        sendBroadcast(
                            Intent(this, CakeWidgetProvider::class.java)
                                .setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
                                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
                        )
                    }
                    result.success(null)
                } else {
                    result.notImplemented()
                }
            }

        // Flutter 侧「一键更新」原生通道：获取已安装 APK 校验摘要、权限检查与安装重启
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "catpet/updater")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "getInstalledAppInfo" -> handleGetInstalledAppInfo(result)
                    "canRequestPackageInstalls" -> result.success(canInstallUnknownPackages())
                    "openInstallPermissionSettings" -> {
                        openUnknownInstallSettings()
                        result.success(true)
                    }
                    "installApk" -> {
                        val filePath = call.argument<String>("filePath") ?: ""
                        val preferSession = call.argument<Boolean>("preferSession") ?: true
                        handleInstallApk(filePath, preferSession, result)
                    }
                    else -> result.notImplemented()
                }
            }
    }

    override fun onDestroy() {
        updaterExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun canInstallUnknownPackages(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            packageManager.canRequestPackageInstalls()
        } else {
            true
        }
    }

    private fun openUnknownInstallSettings() {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:$packageName")
                )
            } else {
                Intent(Settings.ACTION_SECURITY_SETTINGS)
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
        } catch (_: Throwable) {
            try {
                startActivity(
                    Intent(Settings.ACTION_SECURITY_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            } catch (_: Throwable) {
                // Ignore if device restricts settings navigation
            }
        }
    }

    private fun handleGetInstalledAppInfo(result: MethodChannel.Result) {
        updaterExecutor.execute {
            try {
                val pkgInfo = packageManager.getPackageInfo(packageName, 0)
                val versionName = pkgInfo.versionName ?: ""
                val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    pkgInfo.longVersionCode
                } else {
                    @Suppress("DEPRECATION")
                    pkgInfo.versionCode.toLong()
                }
                val updateDir = File(cacheDir, "updates").apply { mkdirs() }
                val sourceApkPath = applicationInfo?.sourceDir ?: ""
                val installedSha256 = if (sourceApkPath.isNotEmpty()) {
                    computeCachedApkSha256(File(sourceApkPath))
                } else {
                    ""
                }
                runOnUiThread {
                    result.success(
                        mapOf(
                            "versionName" to versionName,
                            "versionCode" to versionCode,
                            "installedSha256" to installedSha256,
                            "updateDir" to updateDir.absolutePath
                        )
                    )
                }
            } catch (e: Throwable) {
                runOnUiThread {
                    result.error("APP_INFO_ERROR", e.message ?: "读取当前应用信息失败", null)
                }
            }
        }
    }

    private fun computeCachedApkSha256(file: File): String {
        if (!file.exists() || !file.isFile) return ""
        val key = "${file.absolutePath}:${file.length()}:${file.lastModified()}"
        if (cachedSourceKey == key && cachedSourceSha256.isNotEmpty()) {
            return cachedSourceSha256
        }
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        FileInputStream(file).use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        cachedSourceKey = key
        cachedSourceSha256 = hex
        return hex
    }

    private fun handleInstallApk(
        filePath: String,
        preferSession: Boolean,
        result: MethodChannel.Result
    ) {
        if (filePath.isBlank()) {
            result.error("INVALID_APK_PATH", "APK 文件路径为空", null)
            return
        }
        val apkFile = File(filePath)
        if (!apkFile.exists() || apkFile.length() <= 0L) {
            result.error("APK_NOT_FOUND", "待安装的 APK 文件不存在", null)
            return
        }

        if (!canInstallUnknownPackages()) {
            openUnknownInstallSettings()
            result.success(mapOf("status" to "permission_required"))
            return
        }

        updaterExecutor.execute {
            UpdateInstallReceiver.markPendingRelaunch(applicationContext, apkFile.absolutePath)

            if (preferSession) {
                try {
                    commitPackageInstallerSession(apkFile)
                    runOnUiThread {
                        result.success(mapOf("status" to "session_committed"))
                    }
                    return@execute
                } catch (_: Throwable) {
                    // Fallback to FileProvider ACTION_VIEW (for containers/OEMs blocking PackageInstaller sessions)
                }
            }

            val fallbackLaunched = UpdateInstallReceiver.launchViewFallback(applicationContext, apkFile)
            runOnUiThread {
                if (fallbackLaunched) {
                    result.success(mapOf("status" to "fallback_intent_launched"))
                } else {
                    UpdateInstallReceiver.clearPendingRelaunch(applicationContext, "fallback_launch_failed")
                    result.error("INSTALL_LAUNCH_FAILED", "无法拉起系统安装器", null)
                }
            }
        }
    }

    private fun commitPackageInstallerSession(apkFile: File) {
        val packageInstaller = packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setSize(apkFile.length())
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val sessionId = packageInstaller.createSession(params)
        packageInstaller.openSession(sessionId).use { session ->
            session.openWrite("catcake-update.apk", 0, apkFile.length()).use { out ->
                FileInputStream(apkFile).use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        out.write(buffer, 0, read)
                    }
                }
                session.fsync(out)
            }
            val callbackIntent = Intent(this, UpdateInstallReceiver::class.java).apply {
                action = UpdateInstallReceiver.ACTION_INSTALL_STATUS
                setPackage(packageName)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val pendingIntent = PendingIntent.getBroadcast(
                applicationContext,
                1001,
                callbackIntent,
                flags
            )
            session.commit(pendingIntent.intentSender)
        }
    }
}
