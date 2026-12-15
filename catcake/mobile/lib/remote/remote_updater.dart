import 'dart:io';

import 'package:flutter/services.dart';

import 'remote_models.dart';

abstract class RemoteApkInstaller {
  Future<InstalledAppInfo> getInstalledAppInfo();

  Future<bool> canRequestPackageInstalls();

  Future<void> openInstallPermissionSettings();

  Future<ApkInstallLaunchResult> installApk(
    String filePath, {
    bool preferSession = true,
  });
}

class MethodChannelRemoteApkInstaller implements RemoteApkInstaller {
  static const MethodChannel _channel = MethodChannel('catpet/updater');

  const MethodChannelRemoteApkInstaller();

  @override
  Future<InstalledAppInfo> getInstalledAppInfo() async {
    try {
      final raw = await _channel.invokeMapMethod<Object?, Object?>(
        'getInstalledAppInfo',
      );
      if (raw == null) {
        return InstalledAppInfo(updateDir: Directory.systemTemp.path);
      }
      final updateDir = (raw['updateDir'] as String? ?? '').trim();
      return InstalledAppInfo(
        versionName: (raw['versionName'] as String? ?? '').trim(),
        versionCode: (raw['versionCode'] as num?)?.toInt() ?? 0,
        installedSha256:
            (raw['installedSha256'] as String? ?? '').trim().toLowerCase(),
        updateDir: updateDir.isNotEmpty ? updateDir : Directory.systemTemp.path,
      );
    } on MissingPluginException {
      return InstalledAppInfo(updateDir: Directory.systemTemp.path);
    }
  }

  @override
  Future<bool> canRequestPackageInstalls() async {
    try {
      final allowed = await _channel.invokeMethod<bool>(
        'canRequestPackageInstalls',
      );
      return allowed ?? false;
    } on MissingPluginException {
      return true;
    }
  }

  @override
  Future<void> openInstallPermissionSettings() async {
    try {
      await _channel.invokeMethod<void>('openInstallPermissionSettings');
    } on MissingPluginException {
      // No-op outside Android runtime
    }
  }

  @override
  Future<ApkInstallLaunchResult> installApk(
    String filePath, {
    bool preferSession = true,
  }) async {
    final raw = await _channel.invokeMapMethod<Object?, Object?>(
      'installApk',
      {
        'filePath': filePath,
        'preferSession': preferSession,
      },
    );
    final status = (raw?['status'] as String? ?? 'session_committed').trim();
    return ApkInstallLaunchResult(status: status);
  }
}
