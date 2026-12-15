import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'remote_models.dart';

abstract class RemoteCredentialStore {
  Future<RemoteCredentials?> load();
  Future<void> save(RemoteCredentials credentials);
  Future<void> clear();
}

/// Android Keystore-backed credential store. Never stores AI messages or chat history.
class SecureRemoteCredentialStore implements RemoteCredentialStore {
  static const _storageKey = 'catcake_remote_credentials_v1';

  final FlutterSecureStorage _storage;
  RemoteCredentials? _fallbackSessionValue;

  SecureRemoteCredentialStore({FlutterSecureStorage? storage})
      : _storage = storage ??
            const FlutterSecureStorage(
              aOptions: AndroidOptions(),
            );

  @override
  Future<RemoteCredentials?> load() async {
    String? raw;
    try {
      raw = await _storage.read(key: _storageKey);
    } catch (_) {
      try {
        await _storage.delete(key: _storageKey);
      } catch (_) {}
      return _fallbackSessionValue;
    }
    if (raw == null || raw.trim().isEmpty) return _fallbackSessionValue;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        final creds = RemoteCredentials.fromJson(decoded);
        _fallbackSessionValue = creds;
        return creds;
      }
      return _fallbackSessionValue;
    } catch (_) {
      return _fallbackSessionValue;
    }
  }

  @override
  Future<void> save(RemoteCredentials credentials) async {
    _fallbackSessionValue = credentials;
    try {
      await _storage.write(
        key: _storageKey,
        value: jsonEncode(credentials.toJson()),
      );
    } catch (_) {
      // Android Keystore unavailable in container: retain credentials in RAM only.
    }
  }

  @override
  Future<void> clear() async {
    _fallbackSessionValue = null;
    try {
      await _storage.delete(key: _storageKey);
    } catch (_) {}
  }
}

class InMemoryRemoteCredentialStore implements RemoteCredentialStore {
  RemoteCredentials? _value;

  @override
  Future<RemoteCredentials?> load() async => _value;

  @override
  Future<void> save(RemoteCredentials credentials) async {
    _value = credentials;
  }

  @override
  Future<void> clear() async {
    _value = null;
  }
}
