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

class RemoteMessage {
  final String id;
  final String role; // 'user' | 'assistant' | 'tool' | 'error'
  final String text;
  final String tool;
  final String status;
  final int time;
  final bool isLiveDraft;

  const RemoteMessage({
    required this.id,
    required this.role,
    this.text = '',
    this.tool = '',
    this.status = '',
    this.time = 0,
    this.isLiveDraft = false,
  });

  factory RemoteMessage.fromJson(Map<String, dynamic> json) {
    return RemoteMessage(
      id: (json['id'] as String? ?? '').trim(),
      role: (json['role'] as String? ?? 'assistant').trim(),
      text: (json['text'] as String?) ?? '',
      tool: (json['tool'] as String?) ?? '',
      status: (json['status'] as String?) ?? '',
      time: (json['time'] as num?)?.toInt() ?? 0,
    );
  }

  RemoteMessage copyWith({
    String? text,
    String? status,
    int? time,
    bool? isLiveDraft,
  }) {
    return RemoteMessage(
      id: id,
      role: role,
      text: text ?? this.text,
      tool: tool,
      status: status ?? this.status,
      time: time ?? this.time,
      isLiveDraft: isLiveDraft ?? this.isLiveDraft,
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
  final RemotePendingQuestion? pendingQuestion;
  final bool desktopApprovalPending;
  final List<RemoteConversationSummary> conversations;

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
    this.pendingQuestion,
    this.desktopApprovalPending = false,
    this.conversations = const [],
  });

  factory RemoteSnapshot.fromJson(Map<String, dynamic> json) {
    final rawMsgs = json['messages'] as List? ?? const [];
    final rawConvs = json['conversations'] as List? ?? const [];
    final rawPending = json['pendingQuestion'];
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
      pendingQuestion: rawPending is Map<String, dynamic>
          ? RemotePendingQuestion.fromJson(rawPending)
          : null,
      desktopApprovalPending: json['desktopApprovalPending'] == true,
      conversations: rawConvs
          .whereType<Map<String, dynamic>>()
          .map(RemoteConversationSummary.fromJson)
          .where((c) => c.id.isNotEmpty)
          .toList(),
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
