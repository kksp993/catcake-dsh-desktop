import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';

import 'remote_models.dart';

abstract class RemoteTransport {
  Future<RemoteCredentials> pair({
    required String baseUrl,
    required String code,
    required String deviceName,
  });

  Future<RemoteSnapshot> fetchState(RemoteCredentials creds);

  Stream<RemoteSseEvent> openEvents(RemoteCredentials creds);

  Future<List<RemoteConversationSummary>> fetchConversations(RemoteCredentials creds);

  Future<RemoteSnapshot> createNewConversation({
    required RemoteCredentials creds,
    required String operationId,
  });

  Future<RemoteSnapshot> selectConversation({
    required RemoteCredentials creds,
    required String archiveKey,
    required String operationId,
  });

  Future<String?> sendMessage({
    required RemoteCredentials creds,
    String? archiveKey,
    required String operationId,
    required String prompt,
    List<RemoteQuoteItem> quotes = const [],
    List<String> references = const [],
  });

  Future<RemoteDeleteInspectInfo> inspectConversationDelete({
    required RemoteCredentials creds,
    required String archiveKey,
  });

  Future<RemoteSnapshot?> deleteConversation({
    required RemoteCredentials creds,
    required String archiveKey,
    required bool deleteWorkspace,
    required String operationId,
  });

  Future<RemoteSnapshot?> setMemoryMode({
    required RemoteCredentials creds,
    required String archiveKey,
    required String mode,
    required String operationId,
  });

  Future<RemoteSnapshot?> updateModelConfig({
    required RemoteCredentials creds,
    required String operationId,
    String? providerId,
    String? modelId,
    String? reasoningEffort,
    int? contextWindow,
  });

  Future<List<int>> fetchWorkspaceMediaBytes({
    required RemoteCredentials creds,
    required String archiveKey,
    required String relativePath,
  });

  Future<File> downloadWorkspaceMediaToFile({
    required RemoteCredentials creds,
    required String archiveKey,
    required String relativePath,
    required File destinationFile,
  });

  Future<void> openMediaOnDesktop({
    required RemoteCredentials creds,
    required String archiveKey,
    required String relativePath,
    required String operationId,
  });

  Future<void> submitAnswers({
    required RemoteCredentials creds,
    String? archiveKey,
    required String runId,
    required String requestId,
    required String operationId,
    required List<RemoteAnswerItem> answers,
    required bool skipped,
  });

  Future<void> cancelRun({
    required RemoteCredentials creds,
    String? archiveKey,
    required String runId,
    required String operationId,
  });

  Future<RemoteAppUpdateInfo> fetchAppUpdate(RemoteCredentials creds);

  Future<File> downloadAppUpdateApk({
    required RemoteCredentials creds,
    required File destinationFile,
    required String expectedSha256,
    void Function(int receivedBytes, int totalBytes)? onProgress,
  });
}

class HttpRemoteTransport implements RemoteTransport {
  final HttpClient _client;
  final bool allowLoopbackHttp;

  HttpRemoteTransport({
    HttpClient? client,
    this.allowLoopbackHttp = false,
  }) : _client = client ?? HttpClient() {
    // Strictly validate TLS certificates; never set badCertificateCallback.
    _client.connectionTimeout = const Duration(seconds: 12);
    _client.idleTimeout = const Duration(seconds: 30);
  }

  Uri _buildUri(String baseUrl, String path) {
    final cleanBase = baseUrl.replaceFirst(RegExp(r'/+$'), '');
    final uri = Uri.parse('$cleanBase$path');
    final isLoopback = uri.host == '127.0.0.1' || uri.host == 'localhost';
    final allowedScheme = uri.scheme == 'https' ||
        (allowLoopbackHttp && isLoopback && uri.scheme == 'http');
    if (!allowedScheme || !uri.hasAuthority || uri.host.isEmpty) {
      throw const RemoteApiException(
        statusCode: 0,
        code: 'INVALID_URL',
        message: '仅允许连接有效的 Tailscale HTTPS 主机地址。',
      );
    }
    return uri;
  }

  Future<Map<String, dynamic>> _requestJson({
    required String method,
    required String baseUrl,
    required String path,
    String? bearerToken,
    Map<String, dynamic>? body,
    Duration timeout = const Duration(seconds: 15),
  }) async {
    final uri = _buildUri(baseUrl, path);
    final req = await _client.openUrl(method, uri).timeout(timeout);
    // Never forward Authorization headers to any redirect target.
    req.followRedirects = false;
    req.headers.set(HttpHeaders.acceptHeader, 'application/json');
    if (bearerToken != null && bearerToken.isNotEmpty) {
      req.headers.set(HttpHeaders.authorizationHeader, 'Bearer $bearerToken');
    }
    if (body != null) {
      final encoded = utf8.encode(jsonEncode(body));
      req.headers.set(HttpHeaders.contentTypeHeader, 'application/json; charset=utf-8');
      req.contentLength = encoded.length;
      req.add(encoded);
    }

    final res = await req.close().timeout(timeout);
    if (res.statusCode >= 300 && res.statusCode < 400) {
      await res.drain<void>();
      throw RemoteApiException(
        statusCode: res.statusCode,
        code: 'REDIRECT_BLOCKED',
        message: '拒绝跳转到未知主机（HTTP ${res.statusCode}）。',
      );
    }

    final text = await utf8.decodeStream(res).timeout(timeout);
    Map<String, dynamic> jsonMap = const {};
    if (text.trim().isNotEmpty) {
      final decoded = jsonDecode(text);
      if (decoded is Map<String, dynamic>) {
        jsonMap = decoded;
      }
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw RemoteApiException(
        statusCode: res.statusCode,
        code: (jsonMap['code'] as String?) ?? 'HTTP_${res.statusCode}',
        message: (jsonMap['error'] as String?) ?? '请求失败（HTTP ${res.statusCode}）',
      );
    }
    return jsonMap;
  }

  @override
  Future<RemoteCredentials> pair({
    required String baseUrl,
    required String code,
    required String deviceName,
  }) async {
    final data = await _requestJson(
      method: 'POST',
      baseUrl: baseUrl,
      path: '/pair',
      body: {
        'code': code.trim(),
        'deviceName': normalizeRemoteDeviceName(deviceName),
      },
      timeout: const Duration(seconds: 95),
    );
    return RemoteCredentials(
      baseUrl: baseUrl.replaceFirst(RegExp(r'/+$'), ''),
      token: (data['token'] as String? ?? '').trim(),
      deviceId: (data['deviceId'] as String? ?? '').trim(),
      archiveKey: (data['archiveKey'] as String? ?? '').trim(),
      deviceName: normalizeRemoteDeviceName(deviceName),
      accessScope: parseRemoteAccessScope(data['accessScope']),
    );
  }

  @override
  Future<RemoteSnapshot> fetchState(RemoteCredentials creds) async {
    final data = await _requestJson(
      method: 'GET',
      baseUrl: creds.baseUrl,
      path: '/state',
      bearerToken: creds.token,
    );
    return RemoteSnapshot.fromJson(data);
  }

  @override
  Stream<RemoteSseEvent> openEvents(RemoteCredentials creds) {
    final controller = StreamController<RemoteSseEvent>();
    HttpClientRequest? activeReq;
    var closed = false;

    Future<void> run() async {
      try {
        final uri = _buildUri(creds.baseUrl, '/events');
        final req = await _client.getUrl(uri).timeout(const Duration(seconds: 15));
        activeReq = req;
        req.followRedirects = false;
        req.headers.set(HttpHeaders.acceptHeader, 'text/event-stream');
        req.headers.set(HttpHeaders.authorizationHeader, 'Bearer ${creds.token}');

        final res = await req.close().timeout(const Duration(seconds: 15));
        if (res.statusCode >= 300 && res.statusCode < 400) {
          await res.drain<void>();
          throw RemoteApiException(
            statusCode: res.statusCode,
            code: 'REDIRECT_BLOCKED',
            message: 'SSE 连接拒绝重定向（HTTP ${res.statusCode}）。',
          );
        }
        if (res.statusCode != 200) {
          final bodyText = await utf8.decodeStream(res);
          var code = 'HTTP_${res.statusCode}';
          var msg = '实时连接失败（HTTP ${res.statusCode}）';
          try {
            final parsed = jsonDecode(bodyText);
            if (parsed is Map<String, dynamic>) {
              code = (parsed['code'] as String?) ?? code;
              msg = (parsed['error'] as String?) ?? msg;
            }
          } catch (_) {}
          throw RemoteApiException(statusCode: res.statusCode, code: code, message: msg);
        }

        String? currentEvent;
        final dataLines = <String>[];
        await for (final line in res.transform(utf8.decoder).transform(const LineSplitter())) {
          if (closed) break;
          if (line.isEmpty) {
            if (dataLines.isNotEmpty) {
              final rawData = dataLines.join('\n');
              dataLines.clear();
              final eventName = currentEvent ?? 'message';
              currentEvent = null;
              try {
                final decoded = jsonDecode(rawData);
                if (decoded is Map<String, dynamic>) {
                  controller.add(RemoteSseEvent(event: eventName, data: decoded));
                }
              } catch (_) {
                // Ignore malformed SSE JSON payload
              }
            } else {
              currentEvent = null;
            }
            continue;
          }
          if (line.startsWith(':')) {
            // Heartbeat comment
            continue;
          }
          if (line.startsWith('event:')) {
            currentEvent = line.substring(6).trim();
          } else if (line.startsWith('data:')) {
            var val = line.substring(5);
            if (val.startsWith(' ')) val = val.substring(1);
            dataLines.add(val);
          }
        }
        if (!closed && !controller.isClosed) {
          await controller.close();
        }
      } catch (err, st) {
        if (!closed && !controller.isClosed) {
          controller.addError(err, st);
          await controller.close();
        }
      }
    }

    controller.onCancel = () {
      closed = true;
      try {
        activeReq?.abort();
      } catch (_) {}
    };
    unawaited(run());
    return controller.stream;
  }

  @override
  Future<List<RemoteConversationSummary>> fetchConversations(RemoteCredentials creds) async {
    final data = await _requestJson(
      method: 'GET',
      baseUrl: creds.baseUrl,
      path: '/conversations',
      bearerToken: creds.token,
    );
    final raw = data['conversations'] as List? ?? const [];
    return raw
        .whereType<Map<String, dynamic>>()
        .map(RemoteConversationSummary.fromJson)
        .where((c) => c.id.isNotEmpty)
        .toList();
  }

  @override
  Future<RemoteSnapshot> createNewConversation({
    required RemoteCredentials creds,
    required String operationId,
  }) async {
    final data = await _requestJson(
      method: 'POST',
      baseUrl: creds.baseUrl,
      path: '/conversations/new',
      bearerToken: creds.token,
      body: {'operationId': operationId},
    );
    final snapJson = data['snapshot'];
    if (snapJson is Map<String, dynamic>) {
      return RemoteSnapshot.fromJson(snapJson);
    }
    return fetchState(creds);
  }

  @override
  Future<RemoteSnapshot> selectConversation({
    required RemoteCredentials creds,
    required String archiveKey,
    required String operationId,
  }) async {
    final data = await _requestJson(
      method: 'POST',
      baseUrl: creds.baseUrl,
      path: '/conversations/select',
      bearerToken: creds.token,
      body: {
        'archiveKey': archiveKey,
        'operationId': operationId,
      },
    );
    final snapJson = data['snapshot'];
    if (snapJson is Map<String, dynamic>) {
      return RemoteSnapshot.fromJson(snapJson);
    }
    return fetchState(creds);
  }

  @override
  Future<String?> sendMessage({
    required RemoteCredentials creds,
    String? archiveKey,
    required String operationId,
    required String prompt,
    List<RemoteQuoteItem> quotes = const [],
    List<String> references = const [],
  }) async {
    final targetArchiveKey = (archiveKey != null && archiveKey.isNotEmpty)
        ? archiveKey
        : creds.archiveKey;
    final data = await _requestJson(
      method: 'POST',
      baseUrl: creds.baseUrl,
      path: '/messages',
      bearerToken: creds.token,
      body: {
        'archiveKey': targetArchiveKey,
        'operationId': operationId,
        'prompt': prompt,
        if (quotes.isNotEmpty) 'quotes': quotes.map((q) => q.toJson()).toList(),
        if (references.isNotEmpty) 'references': references,
      },
    );
    return (data['runId'] as String?)?.trim();
  }

  @override
  Future<RemoteDeleteInspectInfo> inspectConversationDelete({
    required RemoteCredentials creds,
    required String archiveKey,
  }) async {
    final qKey = Uri.encodeQueryComponent(archiveKey);
    final data = await _requestJson(
      method: 'GET',
      baseUrl: creds.baseUrl,
      path: '/conversations/delete-info?archiveKey=$qKey',
      bearerToken: creds.token,
    );
    return RemoteDeleteInspectInfo.fromJson(data);
  }

  @override
  Future<RemoteSnapshot?> deleteConversation({
    required RemoteCredentials creds,
    required String archiveKey,
    required bool deleteWorkspace,
    required String operationId,
  }) async {
    final data = await _requestJson(
      method: 'POST',
      baseUrl: creds.baseUrl,
      path: '/conversations/delete',
      bearerToken: creds.token,
      body: {
        'archiveKey': archiveKey,
        'deleteWorkspace': deleteWorkspace,
        'operationId': operationId,
      },
    );
    final snapJson = data['snapshot'];
    return snapJson is Map<String, dynamic>
        ? RemoteSnapshot.fromJson(snapJson)
        : null;
  }

  @override
  Future<RemoteSnapshot?> setMemoryMode({
    required RemoteCredentials creds,
    required String archiveKey,
    required String mode,
    required String operationId,
  }) async {
    final data = await _requestJson(
      method: 'POST',
      baseUrl: creds.baseUrl,
      path: '/memory-mode',
      bearerToken: creds.token,
      body: {
        'archiveKey': archiveKey,
        'mode': mode,
        'operationId': operationId,
      },
    );
    final snapJson = data['snapshot'];
    return snapJson is Map<String, dynamic>
        ? RemoteSnapshot.fromJson(snapJson)
        : null;
  }

  @override
  Future<RemoteSnapshot?> updateModelConfig({
    required RemoteCredentials creds,
    required String operationId,
    String? providerId,
    String? modelId,
    String? reasoningEffort,
    int? contextWindow,
  }) async {
    final data = await _requestJson(
      method: 'POST',
      baseUrl: creds.baseUrl,
      path: '/model-config',
      bearerToken: creds.token,
      body: {
        'operationId': operationId,
        if (providerId != null && providerId.isNotEmpty) 'providerId': providerId,
        if (modelId != null && modelId.isNotEmpty) 'modelId': modelId,
        if (reasoningEffort != null && reasoningEffort.isNotEmpty)
          'reasoningEffort': reasoningEffort,
        if (contextWindow != null && contextWindow > 0)
          'contextWindow': contextWindow,
      },
    );
    final snapJson = data['snapshot'];
    return snapJson is Map<String, dynamic>
        ? RemoteSnapshot.fromJson(snapJson)
        : null;
  }

  @override
  Future<List<int>> fetchWorkspaceMediaBytes({
    required RemoteCredentials creds,
    required String archiveKey,
    required String relativePath,
  }) async {
    final qKey = Uri.encodeQueryComponent(archiveKey);
    final qPath = Uri.encodeQueryComponent(relativePath);
    final uri = _buildUri(creds.baseUrl, '/media?archiveKey=$qKey&path=$qPath');
    final req = await _client.getUrl(uri).timeout(const Duration(seconds: 20));
    req.followRedirects = false;
    req.headers.set(HttpHeaders.authorizationHeader, 'Bearer ${creds.token}');
    final res = await req.close().timeout(const Duration(seconds: 20));
    if (res.statusCode >= 300 && res.statusCode < 400) {
      await res.drain<void>();
      throw RemoteApiException(
        statusCode: res.statusCode,
        code: 'REDIRECT_BLOCKED',
        message: '拒绝跳转到未知主机（HTTP ${res.statusCode}）。',
      );
    }
    if (res.statusCode != 200) {
      await res.drain<void>();
      throw RemoteApiException(
        statusCode: res.statusCode,
        code: 'HTTP_${res.statusCode}',
        message: '获取媒体文件失败（HTTP ${res.statusCode}）',
      );
    }
    final bytes = <int>[];
    await for (final chunk in res) {
      bytes.addAll(chunk);
    }
    return bytes;
  }

  @override
  Future<File> downloadWorkspaceMediaToFile({
    required RemoteCredentials creds,
    required String archiveKey,
    required String relativePath,
    required File destinationFile,
  }) async {
    final qKey = Uri.encodeQueryComponent(archiveKey);
    final qPath = Uri.encodeQueryComponent(relativePath);
    final uri = _buildUri(creds.baseUrl, '/media?archiveKey=$qKey&path=$qPath');
    final req = await _client.getUrl(uri).timeout(const Duration(seconds: 30));
    req.followRedirects = false;
    req.headers.set(HttpHeaders.authorizationHeader, 'Bearer ${creds.token}');
    final res = await req.close().timeout(const Duration(seconds: 30));
    if (res.statusCode != 200) {
      await res.drain<void>();
      throw RemoteApiException(
        statusCode: res.statusCode,
        code: 'HTTP_${res.statusCode}',
        message: '下载媒体文件失败（HTTP ${res.statusCode}）',
      );
    }
    await destinationFile.parent.create(recursive: true);
    final sink = destinationFile.openWrite();
    try {
      await res.pipe(sink);
    } finally {
      await sink.close();
    }
    return destinationFile;
  }

  @override
  Future<void> openMediaOnDesktop({
    required RemoteCredentials creds,
    required String archiveKey,
    required String relativePath,
    required String operationId,
  }) async {
    await _requestJson(
      method: 'POST',
      baseUrl: creds.baseUrl,
      path: '/media/open-desktop',
      bearerToken: creds.token,
      body: {
        'archiveKey': archiveKey,
        'relativePath': relativePath,
        'operationId': operationId,
      },
    );
  }

  @override
  Future<void> submitAnswers({
    required RemoteCredentials creds,
    String? archiveKey,
    required String runId,
    required String requestId,
    required String operationId,
    required List<RemoteAnswerItem> answers,
    required bool skipped,
  }) async {
    final targetArchiveKey = (archiveKey != null && archiveKey.isNotEmpty)
        ? archiveKey
        : creds.archiveKey;
    await _requestJson(
      method: 'POST',
      baseUrl: creds.baseUrl,
      path: '/answers',
      bearerToken: creds.token,
      body: {
        'archiveKey': targetArchiveKey,
        'runId': runId,
        'requestId': requestId,
        'operationId': operationId,
        'answers': answers.map((a) => a.toJson()).toList(),
        'skipped': skipped,
      },
    );
  }

  @override
  Future<void> cancelRun({
    required RemoteCredentials creds,
    String? archiveKey,
    required String runId,
    required String operationId,
  }) async {
    final targetArchiveKey = (archiveKey != null && archiveKey.isNotEmpty)
        ? archiveKey
        : creds.archiveKey;
    await _requestJson(
      method: 'POST',
      baseUrl: creds.baseUrl,
      path: '/cancel',
      bearerToken: creds.token,
      body: {
        'archiveKey': targetArchiveKey,
        'runId': runId,
        'operationId': operationId,
      },
    );
  }

  @override
  Future<RemoteAppUpdateInfo> fetchAppUpdate(RemoteCredentials creds) async {
    final data = await _requestJson(
      method: 'GET',
      baseUrl: creds.baseUrl,
      path: '/app-update',
      bearerToken: creds.token,
    );
    return RemoteAppUpdateInfo.fromJson(data);
  }

  @override
  Future<File> downloadAppUpdateApk({
    required RemoteCredentials creds,
    required File destinationFile,
    required String expectedSha256,
    void Function(int receivedBytes, int totalBytes)? onProgress,
  }) async {
    final uri = _buildUri(creds.baseUrl, '/app-update/apk');
    final req = await _client.getUrl(uri).timeout(const Duration(seconds: 20));
    req.followRedirects = false;
    req.headers.set(HttpHeaders.acceptHeader, 'application/vnd.android.package-archive');
    req.headers.set(HttpHeaders.authorizationHeader, 'Bearer ${creds.token}');

    final res = await req.close().timeout(const Duration(seconds: 20));
    if (res.statusCode >= 300 && res.statusCode < 400) {
      await res.drain<void>();
      throw RemoteApiException(
        statusCode: res.statusCode,
        code: 'REDIRECT_BLOCKED',
        message: '拒绝跳转到未知主机（HTTP ${res.statusCode}）。',
      );
    }
    if (res.statusCode != 200) {
      final text = await utf8.decodeStream(res).timeout(const Duration(seconds: 15));
      var code = 'HTTP_${res.statusCode}';
      var msg = '下载安装包失败（HTTP ${res.statusCode}）';
      try {
        final decoded = jsonDecode(text);
        if (decoded is Map<String, dynamic>) {
          code = (decoded['code'] as String?) ?? code;
          msg = (decoded['error'] as String?) ?? msg;
        }
      } catch (_) {}
      throw RemoteApiException(statusCode: res.statusCode, code: code, message: msg);
    }

    await destinationFile.parent.create(recursive: true);
    final partFile = File('${destinationFile.path}.part');
    if (await partFile.exists()) {
      await partFile.delete();
    }

    final fileSink = partFile.openWrite();
    final digestCapture = _DigestCaptureSink();
    final hashSink = sha256.startChunkedConversion(digestCapture);
    final totalBytes = res.contentLength > 0 ? res.contentLength : 0;
    var receivedBytes = 0;

    try {
      await for (final chunk in res) {
        fileSink.add(chunk);
        hashSink.add(chunk);
        receivedBytes += chunk.length;
        onProgress?.call(receivedBytes, totalBytes);
      }
      await fileSink.flush();
      await fileSink.close();
      hashSink.close();
    } catch (e) {
      await fileSink.close();
      try {
        hashSink.close();
      } catch (_) {}
      if (await partFile.exists()) {
        await partFile.delete();
      }
      rethrow;
    }

    final actualSha = (digestCapture.value?.toString() ?? '').toLowerCase();
    final normalizedExpected = expectedSha256.trim().toLowerCase();
    if (normalizedExpected.isNotEmpty && actualSha != normalizedExpected) {
      if (await partFile.exists()) {
        await partFile.delete();
      }
      throw const RemoteApiException(
        statusCode: 422,
        code: 'APK_HASH_MISMATCH',
        message: '下载的安装包 SHA-256 校验不一致，已取消安装。',
      );
    }

    if (await destinationFile.exists()) {
      await destinationFile.delete();
    }
    await partFile.rename(destinationFile.path);
    return destinationFile;
  }

  void dispose() {
    _client.close(force: true);
  }
}

class _DigestCaptureSink implements Sink<Digest> {
  Digest? value;

  @override
  void add(Digest data) {
    value = data;
  }

  @override
  void close() {}
}
