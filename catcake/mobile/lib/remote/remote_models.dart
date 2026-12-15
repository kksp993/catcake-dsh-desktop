import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

enum RemoteUiState {
  unpaired,
  awaitingConfirmation,
  connecting,
  synced,
  running,
  awaitingAnswer,
  disconnected,
  paused,
  revoked,
}

String normalizeRemoteDeviceName(String name) {
  final cleaned = name.replaceAll(RegExp(r'[\r\n\t]+'), ' ').trim();
  return cleaned.length > 64 ? cleaned.substring(0, 64) : cleaned;
}

String computeRemoteConfirmCode(String code, String deviceName) {
  final normalizedCode = code.trim();
  final normalizedName = normalizeRemoteDeviceName(deviceName);
  final digest = sha256.convert(
    utf8.encode('catcake-pair-v1:$normalizedCode:$normalizedName'),
  );
  final bytes = Uint8List.fromList(digest.bytes);
  final num = ByteData.sublistView(bytes).getUint32(0, Endian.big) % 1000000;
  return num.toString().padLeft(6, '0');
}

class PairingQrPayload {
  final int version;
  final String url;
  final String code;

  const PairingQrPayload({
    required this.version,
    required this.url,
    required this.code,
  });

  static PairingQrPayload parse(String raw, {bool allowLoopbackHttp = false}) {
    final trimmed = raw.trim();
    if (trimmed.isEmpty) {
      throw const FormatException('二维码内容为空');
    }
    final decoded = jsonDecode(trimmed);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException('无效的配对二维码格式');
    }
    final v = decoded['v'];
    if (v != 1) {
      throw FormatException('不支持的协议版本：$v');
    }
    final rawUrl = (decoded['url'] as String? ?? '').trim();
    final code = (decoded['code'] as String? ?? '').trim();
    if (rawUrl.isEmpty || code.isEmpty) {
      throw const FormatException('配对二维码缺少地址或配对码');
    }
    final uri = Uri.tryParse(rawUrl);
    if (uri == null || !uri.hasAuthority || uri.host.isEmpty) {
      throw const FormatException('配对二维码地址无效');
    }
    final isLoopback = uri.host == '127.0.0.1' || uri.host == 'localhost';
    final validScheme = uri.scheme == 'https' ||
        (allowLoopbackHttp && isLoopback && uri.scheme == 'http');
    if (!validScheme) {
      throw const FormatException('仅支持通过 Tailscale HTTPS 地址配对');
    }
    if (uri.hasQuery || uri.hasFragment || uri.userInfo.isNotEmpty) {
      throw const FormatException('配对地址不能包含查询参数或内嵌凭证');
    }
    final cleanUrl = rawUrl.replaceFirst(RegExp(r'/+$'), '');
    return PairingQrPayload(version: 1, url: cleanUrl, code: code);
  }
}

String normalizeRemoteBaseUrl(
  String rawInput, {
  bool allowLoopbackHttp = false,
  int defaultPort = 8443,
}) {
  var trimmed = rawInput.trim();
  if (trimmed.isEmpty) {
    throw const FormatException('请输入电脑地址（Tailscale 域名或 IP）');
  }
  if (!trimmed.contains('://')) {
    final lower = trimmed.toLowerCase();
    final isLoopback = lower.startsWith('127.0.0.1') || lower.startsWith('localhost');
    final scheme = (allowLoopbackHttp && isLoopback) ? 'http' : 'https';
    trimmed = '$scheme://$trimmed';
  }
  final parsed = Uri.tryParse(trimmed);
  if (parsed == null || !parsed.hasAuthority || parsed.host.isEmpty) {
    throw const FormatException('电脑地址格式无效');
  }
  final isLoopback = parsed.host == '127.0.0.1' || parsed.host == 'localhost';
  final validScheme = parsed.scheme == 'https' ||
      (allowLoopbackHttp && isLoopback && parsed.scheme == 'http');
  if (!validScheme) {
    throw const FormatException('仅支持 HTTPS 私网地址连接');
  }
  if (parsed.hasQuery || parsed.hasFragment || parsed.userInfo.isNotEmpty) {
    throw const FormatException('电脑地址不能包含查询参数或内嵌凭证');
  }
  final port = parsed.hasPort ? parsed.port : (parsed.scheme == 'https' ? defaultPort : parsed.port);
  var cleanPath = parsed.path.replaceFirst(RegExp(r'/+$'), '');
  if (cleanPath.isEmpty || cleanPath == '/') {
    cleanPath = '/v1';
  } else if (!cleanPath.endsWith('/v1')) {
    cleanPath = '$cleanPath/v1';
  }
  final normalized = Uri(
    scheme: parsed.scheme,
    host: parsed.host,
    port: port,
    path: cleanPath,
  ).toString().replaceFirst(RegExp(r'/+$'), '');
  return normalized;
}

class DirectCredentialPayload {
  final String baseUrl;
  final String token;
  final String deviceId;
  final String deviceName;
  final String tailscaleIp;
  final String hostname;
  final RemoteAccessScope accessScope;

  const DirectCredentialPayload({
    required this.baseUrl,
    required this.token,
    this.deviceId = '',
    this.deviceName = 'Android 手机',
    this.tailscaleIp = '',
    this.hostname = '',
    this.accessScope = RemoteAccessScope.all,
  });

  static DirectCredentialPayload parse(
    String raw, {
    bool allowLoopbackHttp = false,
  }) {
    var trimmed = raw.trim();
    if (trimmed.isEmpty) {
      throw const FormatException('凭证内容为空');
    }
    String jsonText = trimmed;
    if (trimmed.startsWith('catcake-cred://')) {
      final encoded = trimmed.substring('catcake-cred://'.length).trim();
      final padded = encoded + List.filled((4 - encoded.length % 4) % 4, '=').join();
      try {
        jsonText = utf8.decode(base64Url.decode(padded));
      } catch (_) {
        throw const FormatException('直连凭证解码失败，请重新从电脑端复制');
      }
    }
    final decoded = jsonDecode(jsonText);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException('无效的电脑直连凭证格式');
    }
    final token = (decoded['token'] as String? ?? '').trim();
    if (token.isEmpty) {
      throw const FormatException('直连凭证缺少 Token');
    }
    final rawUrl = (decoded['baseUrl'] as String? ??
            decoded['url'] as String? ??
            decoded['host'] as String? ??
            decoded['ip'] as String? ??
            '')
        .trim();
    final normalizedUrl = normalizeRemoteBaseUrl(
      rawUrl,
      allowLoopbackHttp: allowLoopbackHttp,
    );
    final rawDeviceName = (decoded['deviceName'] as String? ?? '').trim();
    final rawDeviceId = (decoded['deviceId'] as String? ?? '').trim();
    return DirectCredentialPayload(
      baseUrl: normalizedUrl,
      token: token,
      deviceId: rawDeviceId.isNotEmpty ? rawDeviceId : 'direct-device',
      deviceName: normalizeRemoteDeviceName(
        rawDeviceName.isEmpty ? 'Android 手机' : rawDeviceName,
      ),
      tailscaleIp: (decoded['ip'] as String? ?? decoded['tailscaleIp'] as String? ?? '').trim(),
      hostname: (decoded['host'] as String? ?? decoded['hostname'] as String? ?? '').trim(),
      accessScope: decoded.containsKey('accessScope')
          ? parseRemoteAccessScope(decoded['accessScope'])
          : RemoteAccessScope.all,
    );
  }
}

enum RemoteAccessScope {
  single,
  all,
}

RemoteAccessScope parseRemoteAccessScope(Object? raw) {
  return raw == 'all' ? RemoteAccessScope.all : RemoteAccessScope.single;
}

class RemoteConversationSummary {
  final String id;
  final String title;
  final int messageCount;
  final int updatedAt;
  final bool active;
  final bool running;
  final bool waitingQuestion;

  const RemoteConversationSummary({
    required this.id,
    this.title = '新对话',
    this.messageCount = 0,
    this.updatedAt = 0,
    this.active = false,
    this.running = false,
    this.waitingQuestion = false,
  });

  factory RemoteConversationSummary.fromJson(Map<String, dynamic> json) {
    final title = (json['title'] as String? ?? '').trim();
    return RemoteConversationSummary(
      id: (json['id'] as String? ?? '').trim(),
      title: title.isEmpty ? '新对话' : title,
      messageCount: (json['messageCount'] as num?)?.toInt() ?? 0,
      updatedAt: (json['updatedAt'] as num?)?.toInt() ?? 0,
      active: json['active'] == true,
      running: json['running'] == true,
      waitingQuestion: json['waitingQuestion'] == true,
    );
  }
}

class RemoteCredentials {
  final String baseUrl;
  final String token;
  final String deviceId;
  final String archiveKey;
  final String deviceName;
  final RemoteAccessScope accessScope;

  const RemoteCredentials({
    required this.baseUrl,
    required this.token,
    required this.deviceId,
    required this.archiveKey,
    required this.deviceName,
    this.accessScope = RemoteAccessScope.single,
  });

  RemoteCredentials copyWith({
    String? archiveKey,
    RemoteAccessScope? accessScope,
  }) {
    return RemoteCredentials(
      baseUrl: baseUrl,
      token: token,
      deviceId: deviceId,
      archiveKey: archiveKey ?? this.archiveKey,
      deviceName: deviceName,
      accessScope: accessScope ?? this.accessScope,
    );
  }

  Map<String, dynamic> toJson() => {
        'baseUrl': baseUrl,
        'token': token,
        'deviceId': deviceId,
        'archiveKey': archiveKey,
        'deviceName': deviceName,
        'accessScope': accessScope == RemoteAccessScope.all ? 'all' : 'single',
      };

  factory RemoteCredentials.fromJson(Map<String, dynamic> json) {
    final baseUrl = (json['baseUrl'] as String? ?? '').trim();
    final token = (json['token'] as String? ?? '').trim();
    final deviceId = (json['deviceId'] as String? ?? '').trim();
    final archiveKey = (json['archiveKey'] as String? ?? '').trim();
    final deviceName = (json['deviceName'] as String? ?? '').trim();
    if (baseUrl.isEmpty || token.isEmpty || deviceId.isEmpty || archiveKey.isEmpty) {
      throw const FormatException('凭证信息不完整');
    }
    return RemoteCredentials(
      baseUrl: baseUrl.replaceFirst(RegExp(r'/+$'), ''),
      token: token,
      deviceId: deviceId,
      archiveKey: archiveKey,
      deviceName: deviceName.isEmpty ? 'Android 设备' : deviceName,
      accessScope: parseRemoteAccessScope(json['accessScope']),
    );
  }
}

class RemoteQuoteItem {
  final String text;
  final String role;
  final String messageId;

  const RemoteQuoteItem({
    required this.text,
    this.role = 'assistant',
    this.messageId = '',
  });

  factory RemoteQuoteItem.fromJson(Map<String, dynamic> json) {
    return RemoteQuoteItem(
      text: (json['text'] as String?) ?? '',
      role: (json['role'] as String? ?? 'assistant').trim(),
      messageId: (json['messageId'] as String? ?? '').trim(),
    );
  }

  Map<String, dynamic> toJson() => {
        'text': text,
        'role': role,
        if (messageId.isNotEmpty) 'messageId': messageId,
      };
}

class RemoteReferenceItem {
  final String id;
  final String title;
  final int messageCount;
  final String preview;

  const RemoteReferenceItem({
    required this.id,
    this.title = '历史对话',
    this.messageCount = 0,
    this.preview = '',
  });

  factory RemoteReferenceItem.fromJson(Map<String, dynamic> json) {
    final t = (json['title'] as String? ?? '').trim();
    return RemoteReferenceItem(
      id: (json['id'] as String? ?? '').trim(),
      title: t.isEmpty ? '历史对话' : t,
      messageCount: (json['messageCount'] as num?)?.toInt() ?? 0,
      preview: (json['preview'] as String?) ?? '',
    );
  }
}

class RemoteAttachmentItem {
  final String name;
  final String kind;
  final int size;
  final String relativePath;
  final String previewDataUrl;

  const RemoteAttachmentItem({
    required this.name,
    this.kind = 'file',
    this.size = 0,
    this.relativePath = '',
    this.previewDataUrl = '',
  });

  factory RemoteAttachmentItem.fromJson(Map<String, dynamic> json) {
    return RemoteAttachmentItem(
      name: (json['name'] as String? ?? '').trim(),
      kind: (json['kind'] as String? ?? 'file').trim(),
      size: (json['size'] as num?)?.toInt() ?? 0,
      relativePath: (json['relativePath'] as String? ?? '').trim(),
      previewDataUrl: (json['previewDataUrl'] as String?) ?? '',
    );
  }
}

class RemoteMediaItem {
  final String filename;
  final String relativePath;
  final String kind; // 'video' | 'image'
  final String mimeType;
  final int size;
  final int width;
  final int height;

  const RemoteMediaItem({
    required this.filename,
    required this.relativePath,
    required this.kind,
    this.mimeType = '',
    this.size = 0,
    this.width = 0,
    this.height = 0,
  });

  factory RemoteMediaItem.fromJson(Map<String, dynamic> json) {
    return RemoteMediaItem(
      filename: (json['filename'] as String? ?? '').trim(),
      relativePath: (json['relativePath'] as String? ?? '').trim(),
      kind: (json['kind'] as String? ?? 'image').trim(),
      mimeType: (json['mimeType'] as String? ?? '').trim(),
      size: (json['size'] as num?)?.toInt() ?? 0,
      width: (json['width'] as num?)?.toInt() ?? 0,
      height: (json['height'] as num?)?.toInt() ?? 0,
    );
  }
}

class RemoteTelemetry {
  final String engineState;
  final double tps;
  final double avgTps;
  final double prefillTps;
  final int? prefillPct;
  final int? loadPercent;
  final int contextTokens;
  final int contextWindow;
  final double compactionRatio;
  final int step;
  final int lastOutputTokens;
  final int totalOutputTokens;
  final int decodeMs;
  final int totalInferMs;
  final int thinkingMs;
  final String detail;

  const RemoteTelemetry({
    this.engineState = 'idle',
    this.tps = 0,
    this.avgTps = 0,
    this.prefillTps = 0,
    this.prefillPct,
    this.loadPercent,
    this.contextTokens = 0,
    this.contextWindow = 131072,
    this.compactionRatio = 0.8,
    this.step = 0,
    this.lastOutputTokens = 0,
    this.totalOutputTokens = 0,
    this.decodeMs = 0,
    this.totalInferMs = 0,
    this.thinkingMs = 0,
    this.detail = '',
  });

  factory RemoteTelemetry.fromJson(Map<String, dynamic> json) {
    return RemoteTelemetry(
      engineState: (json['engineState'] as String? ?? 'idle').trim(),
      tps: (json['tps'] as num?)?.toDouble() ?? 0,
      avgTps: (json['avgTps'] as num?)?.toDouble() ?? 0,
      prefillTps: (json['prefillTps'] as num?)?.toDouble() ?? 0,
      prefillPct: (json['prefillPct'] as num?)?.toInt(),
      loadPercent: (json['loadPercent'] as num?)?.toInt(),
      contextTokens: (json['contextTokens'] as num?)?.toInt() ?? 0,
      contextWindow: ((json['contextWindow'] as num?)?.toInt() ?? 131072).clamp(1, 10000000),
      compactionRatio: (json['compactionRatio'] as num?)?.toDouble() ?? 0.8,
      step: (json['step'] as num?)?.toInt() ?? 0,
      lastOutputTokens: (json['lastOutputTokens'] as num?)?.toInt() ?? 0,
      totalOutputTokens: (json['totalOutputTokens'] as num?)?.toInt() ?? 0,
      decodeMs: (json['decodeMs'] as num?)?.toInt() ?? 0,
      totalInferMs: (json['totalInferMs'] as num?)?.toInt() ?? 0,
      thinkingMs: (json['thinkingMs'] as num?)?.toInt() ?? 0,
      detail: (json['detail'] as String? ?? '').trim(),
    );
  }
}

class RemoteBackgroundRun {
  final String archiveKey;
  final String? runId;
  final String title;
  final String phase;
  final bool waitingQuestion;

  const RemoteBackgroundRun({
    required this.archiveKey,
    this.runId,
    this.title = '后台对话',
    this.phase = 'thinking',
    this.waitingQuestion = false,
  });

  factory RemoteBackgroundRun.fromJson(Map<String, dynamic> json) {
    final t = (json['title'] as String? ?? '').trim();
    return RemoteBackgroundRun(
      archiveKey: (json['archiveKey'] as String? ?? '').trim(),
      runId: (json['runId'] as String?)?.trim().isNotEmpty == true
          ? (json['runId'] as String).trim()
          : null,
      title: t.isEmpty ? '后台对话' : t,
      phase: (json['phase'] as String? ?? 'thinking').trim(),
      waitingQuestion: json['waitingQuestion'] == true,
    );
  }
}

class RemoteModelOption {
  final String providerId;
  final String modelId;
  final String displayName;
  final String providerName;
  final bool isLocal;
  final bool thinking;
  final int defaultContextWindow;
  final List<int> contextOptions;

  const RemoteModelOption({
    required this.providerId,
    required this.modelId,
    required this.displayName,
    this.providerName = '',
    this.isLocal = true,
    this.thinking = true,
    this.defaultContextWindow = 131072,
    this.contextOptions = const [16384, 32768, 65536, 98304, 131072, 262144],
  });

  factory RemoteModelOption.fromJson(Map<String, dynamic> json) {
    final rawOpts = json['contextOptions'] as List? ?? const [];
    final opts = rawOpts.whereType<num>().map((n) => n.toInt()).where((v) => v > 0).toList();
    return RemoteModelOption(
      providerId: (json['providerId'] as String? ?? '').trim(),
      modelId: (json['modelId'] as String? ?? '').trim(),
      displayName: (json['displayName'] as String? ?? '').trim(),
      providerName: (json['providerName'] as String? ?? '').trim(),
      isLocal: json['isLocal'] != false,
      thinking: json['thinking'] != false,
      defaultContextWindow: (json['defaultContextWindow'] as num?)?.toInt() ?? 131072,
      contextOptions: opts.isNotEmpty ? opts : const [16384, 32768, 65536, 98304, 131072, 262144],
    );
  }
}

class RemoteModelConfig {
  final String name;
  final String locality; // 'local' | 'remote'
  final String phase;
  final String providerId;
  final String modelId;
  final String reasoningEffort;
  final int contextWindow;
  final List<RemoteModelOption> availableModels;

  const RemoteModelConfig({
    this.name = 'qwen4-35B-A3B_basalt_mvfp4',
    this.locality = 'local',
    this.phase = 'ready',
    this.providerId = 'qwen4-local',
    this.modelId = 'qwen4-local',
    this.reasoningEffort = 'high',
    this.contextWindow = 131072,
    this.availableModels = const [],
  });

  factory RemoteModelConfig.fromJson(Map<String, dynamic> json) {
    final rawModels = json['availableModels'] as List? ?? const [];
    return RemoteModelConfig(
      name: (json['name'] as String? ?? 'qwen4-35B-A3B_basalt_mvfp4').trim(),
      locality: (json['locality'] as String? ?? 'local').trim(),
      phase: (json['phase'] as String? ?? 'ready').trim(),
      providerId: (json['providerId'] as String? ?? 'qwen4-local').trim(),
      modelId: (json['modelId'] as String? ?? 'qwen4-local').trim(),
      reasoningEffort: (json['reasoningEffort'] as String? ?? 'high').trim(),
      contextWindow: (json['contextWindow'] as num?)?.toInt() ?? 131072,
      availableModels: rawModels
          .whereType<Map<String, dynamic>>()
          .map(RemoteModelOption.fromJson)
          .where((m) => m.providerId.isNotEmpty && m.modelId.isNotEmpty)
          .toList(),
    );
  }
}

class RemoteDeleteInspectInfo {
  final String archiveKey;
  final String title;
  final int messageCount;
  final bool busyRunning;
  final bool folderIsolated;
  final bool folderExists;
  final int fileCount;
  final int totalBytes;

  const RemoteDeleteInspectInfo({
    required this.archiveKey,
    this.title = '新对话',
    this.messageCount = 0,
    this.busyRunning = false,
    this.folderIsolated = false,
    this.folderExists = false,
    this.fileCount = 0,
    this.totalBytes = 0,
  });

  factory RemoteDeleteInspectInfo.fromJson(Map<String, dynamic> json) {
    final folder = json['folder'] as Map<String, dynamic>? ?? const {};
    final t = (json['title'] as String? ?? '').trim();
    return RemoteDeleteInspectInfo(
      archiveKey: (json['archiveKey'] as String? ?? '').trim(),
      title: t.isEmpty ? '新对话' : t,
      messageCount: (json['messageCount'] as num?)?.toInt() ?? 0,
      busyRunning: json['busyRunning'] == true,
      folderIsolated: folder['isolated'] == true,
      folderExists: folder['exists'] == true,
      fileCount: (folder['fileCount'] as num?)?.toInt() ?? 0,
      totalBytes: (folder['totalBytes'] as num?)?.toInt() ?? 0,
    );
  }
}

class RemoteMessage {
  final String id;
  final String role; // 'user' | 'assistant' | 'tool' | 'error'
  final String text;
  final String tool;
  final String status;
  final int durationMs;
  final int time;
  final bool isLiveDraft;
  final String thinking;
  final int thinkingMs;
  final List<RemoteQuoteItem> quotes;
  final List<RemoteReferenceItem> references;
  final List<RemoteAttachmentItem> attachments;
  final List<RemoteMediaItem> media;

  const RemoteMessage({
    required this.id,
    required this.role,
    this.text = '',
    this.tool = '',
    this.status = '',
    this.durationMs = 0,
    this.time = 0,
    this.isLiveDraft = false,
    this.thinking = '',
    this.thinkingMs = 0,
    this.quotes = const [],
    this.references = const [],
    this.attachments = const [],
    this.media = const [],
  });

  factory RemoteMessage.fromJson(Map<String, dynamic> json) {
    final rawQuotes = json['quotes'] as List? ?? const [];
    final rawRefs = json['references'] as List? ?? const [];
    final rawAtts = json['attachments'] as List? ?? const [];
    final rawMedia = json['media'] as List? ?? const [];
    return RemoteMessage(
      id: (json['id'] as String? ?? '').trim(),
      role: (json['role'] as String? ?? 'assistant').trim(),
      text: (json['text'] as String?) ?? '',
      tool: (json['tool'] as String?) ?? '',
      status: (json['status'] as String?) ?? '',
      durationMs: (json['durationMs'] as num?)?.toInt() ?? 0,
      time: (json['time'] as num?)?.toInt() ?? 0,
      thinking: (json['thinking'] as String?) ?? '',
      thinkingMs: (json['thinkingMs'] as num?)?.toInt() ?? 0,
      quotes: rawQuotes
          .whereType<Map<String, dynamic>>()
          .map(RemoteQuoteItem.fromJson)
          .where((q) => q.text.isNotEmpty)
          .toList(),
      references: rawRefs
          .whereType<Map<String, dynamic>>()
          .map(RemoteReferenceItem.fromJson)
          .toList(),
      attachments: rawAtts
          .whereType<Map<String, dynamic>>()
          .map(RemoteAttachmentItem.fromJson)
          .where((a) => a.name.isNotEmpty)
          .toList(),
      media: rawMedia
          .whereType<Map<String, dynamic>>()
          .map(RemoteMediaItem.fromJson)
          .where((m) => m.relativePath.isNotEmpty)
          .toList(),
    );
  }

  RemoteMessage copyWith({
    String? text,
    String? status,
    int? durationMs,
    int? time,
    bool? isLiveDraft,
    String? thinking,
    int? thinkingMs,
  }) {
    return RemoteMessage(
      id: id,
      role: role,
      text: text ?? this.text,
      tool: tool,
      status: status ?? this.status,
      durationMs: durationMs ?? this.durationMs,
      time: time ?? this.time,
      isLiveDraft: isLiveDraft ?? this.isLiveDraft,
      thinking: thinking ?? this.thinking,
      thinkingMs: thinkingMs ?? this.thinkingMs,
      quotes: quotes,
      references: references,
      attachments: attachments,
      media: media,
    );
  }
}

class RemoteQuestionOption {
  final String label;
  final String description;

  const RemoteQuestionOption({
    required this.label,
    this.description = '',
  });

  factory RemoteQuestionOption.fromJson(Map<String, dynamic> json) {
    return RemoteQuestionOption(
      label: (json['label'] as String? ?? '').trim(),
      description: (json['description'] as String? ?? '').trim(),
    );
  }
}

class RemoteQuestion {
  final String id;
  final String header;
  final String question;
  final bool multiSelect;
  final List<RemoteQuestionOption> options;

  const RemoteQuestion({
    required this.id,
    this.header = '',
    required this.question,
    this.multiSelect = false,
    this.options = const [],
  });

  factory RemoteQuestion.fromJson(Map<String, dynamic> json) {
    final rawOptions = json['options'] as List? ?? const [];
    return RemoteQuestion(
      id: (json['id'] as String? ?? '').trim(),
      header: (json['header'] as String? ?? '').trim(),
      question: (json['question'] as String? ?? '').trim(),
      multiSelect: json['multiSelect'] == true || json['multi_select'] == true,
      options: rawOptions
          .whereType<Map<String, dynamic>>()
          .map(RemoteQuestionOption.fromJson)
          .where((o) => o.label.isNotEmpty)
          .toList(),
    );
  }
}

class RemotePendingQuestion {
  final String requestId;
  final int createdAt;
  final List<RemoteQuestion> questions;

  const RemotePendingQuestion({
    required this.requestId,
    this.createdAt = 0,
    this.questions = const [],
  });

  factory RemotePendingQuestion.fromJson(Map<String, dynamic> json) {
    final rawQuestions = json['questions'] as List? ?? const [];
    return RemotePendingQuestion(
      requestId: (json['requestId'] as String? ?? '').trim(),
      createdAt: (json['createdAt'] as num?)?.toInt() ?? 0,
      questions: rawQuestions
          .whereType<Map<String, dynamic>>()
          .map(RemoteQuestion.fromJson)
          .where((q) => q.id.isNotEmpty)
          .toList(),
    );
  }
}

class RemoteAnswerItem {
  final String id;
  final List<String> selected;
  final String? custom;

  const RemoteAnswerItem({
    required this.id,
    this.selected = const [],
    this.custom,
  });

  Map<String, dynamic> toJson() => {
        'id': id,
        'selected': selected,
        if (custom != null && custom!.trim().isNotEmpty) 'custom': custom!.trim(),
      };
}

class RemoteSnapshot {
  final String archiveKey;
  final RemoteAccessScope accessScope;
  final String title;
  final int revision;
  final List<RemoteMessage> messages;
  final bool truncated;
  final String phase;
  final String? runId;
  final String liveAnswer;
  final String liveThinking;
  final String memoryMode;
  final RemotePendingQuestion? pendingQuestion;
  final bool desktopApprovalPending;
  final List<RemoteConversationSummary> conversations;
  final RemoteTelemetry? telemetry;
  final List<RemoteBackgroundRun> backgroundRuns;
  final RemoteModelConfig? modelConfig;

  const RemoteSnapshot({
    required this.archiveKey,
    this.accessScope = RemoteAccessScope.single,
    this.title = '',
    required this.revision,
    required this.messages,
    this.truncated = false,
    required this.phase,
    this.runId,
    this.liveAnswer = '',
    this.liveThinking = '',
    this.memoryMode = 'write',
    this.pendingQuestion,
    this.desktopApprovalPending = false,
    this.conversations = const [],
    this.telemetry,
    this.backgroundRuns = const [],
    this.modelConfig,
  });

  factory RemoteSnapshot.fromJson(Map<String, dynamic> json) {
    final rawMsgs = json['messages'] as List? ?? const [];
    final rawConvs = json['conversations'] as List? ?? const [];
    final rawBg = json['backgroundRuns'] as List? ?? const [];
    final rawPending = json['pendingQuestion'];
    final rawTelemetry = json['telemetry'];
    final rawModel = json['modelConfig'];
    return RemoteSnapshot(
      archiveKey: (json['archiveKey'] as String? ?? '').trim(),
      accessScope: parseRemoteAccessScope(json['accessScope']),
      title: (json['title'] as String? ?? '').trim(),
      revision: (json['revision'] as num?)?.toInt() ?? 0,
      messages: rawMsgs
          .whereType<Map<String, dynamic>>()
          .map(RemoteMessage.fromJson)
          .where((m) => m.id.isNotEmpty)
          .toList(),
      truncated: json['truncated'] == true,
      phase: (json['phase'] as String? ?? 'idle').trim(),
      runId: (json['runId'] as String?)?.trim().isNotEmpty == true
          ? (json['runId'] as String).trim()
          : null,
      liveAnswer: (json['liveAnswer'] as String?) ?? '',
      liveThinking: (json['liveThinking'] as String?) ?? '',
      memoryMode: (json['memoryMode'] as String? ?? 'write').trim(),
      pendingQuestion: rawPending is Map<String, dynamic>
          ? RemotePendingQuestion.fromJson(rawPending)
          : null,
      desktopApprovalPending: json['desktopApprovalPending'] == true,
      conversations: rawConvs
          .whereType<Map<String, dynamic>>()
          .map(RemoteConversationSummary.fromJson)
          .where((c) => c.id.isNotEmpty)
          .toList(),
      telemetry: rawTelemetry is Map<String, dynamic>
          ? RemoteTelemetry.fromJson(rawTelemetry)
          : null,
      backgroundRuns: rawBg
          .whereType<Map<String, dynamic>>()
          .map(RemoteBackgroundRun.fromJson)
          .where((b) => b.archiveKey.isNotEmpty)
          .toList(),
      modelConfig: rawModel is Map<String, dynamic>
          ? RemoteModelConfig.fromJson(rawModel)
          : null,
    );
  }
}

class RemoteSseEvent {
  final String event;
  final Map<String, dynamic> data;

  const RemoteSseEvent({
    required this.event,
    required this.data,
  });
}

class RemoteApiException implements Exception {
  final int statusCode;
  final String code;
  final String message;

  const RemoteApiException({
    required this.statusCode,
    required this.code,
    required this.message,
  });

  bool get isAuthInvalid => statusCode == 401 || statusCode == 403;
  bool get isPaused => statusCode == 409 && code == 'SHARING_PAUSED';
  bool get isQuestionStale => statusCode == 409 && code == 'QUESTION_STALE';

  @override
  String toString() => message;
}

class RemoteAppUpdateInfo {
  final bool available;
  final String variant;
  final String fileName;
  final int sizeBytes;
  final String sha256;
  final int updatedAt;
  final String versionName;
  final int versionCode;

  const RemoteAppUpdateInfo({
    required this.available,
    this.variant = '',
    this.fileName = '',
    this.sizeBytes = 0,
    this.sha256 = '',
    this.updatedAt = 0,
    this.versionName = '',
    this.versionCode = 0,
  });

  factory RemoteAppUpdateInfo.fromJson(Map<String, dynamic> json) {
    return RemoteAppUpdateInfo(
      available: json['available'] == true,
      variant: (json['variant'] as String? ?? '').trim(),
      fileName: (json['fileName'] as String? ?? '').trim(),
      sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      sha256: (json['sha256'] as String? ?? '').trim().toLowerCase(),
      updatedAt: (json['updatedAt'] as num?)?.toInt() ?? 0,
      versionName: (json['versionName'] as String? ?? '').trim(),
      versionCode: (json['versionCode'] as num?)?.toInt() ?? 0,
    );
  }
}

class InstalledAppInfo {
  final String versionName;
  final int versionCode;
  final String installedSha256;
  final String updateDir;

  const InstalledAppInfo({
    this.versionName = '',
    this.versionCode = 0,
    this.installedSha256 = '',
    this.updateDir = '',
  });
}

class ApkInstallLaunchResult {
  final String status;

  const ApkInstallLaunchResult({required this.status});

  bool get isPermissionRequired => status == 'permission_required';
}
