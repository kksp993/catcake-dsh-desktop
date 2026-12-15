import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';

import 'remote_client.dart';
import 'remote_models.dart';
import 'remote_storage.dart';
import 'remote_updater.dart';

class RemoteController extends ChangeNotifier {
  static const _uuid = Uuid();
  static const List<Duration> _reconnectSchedule = [
    Duration(seconds: 1),
    Duration(seconds: 2),
    Duration(seconds: 4),
    Duration(seconds: 8),
    Duration(seconds: 15),
  ];

  final RemoteTransport transport;
  final RemoteCredentialStore credentialStore;
  final RemoteApkInstaller apkInstaller;

  RemoteUiState _uiState = RemoteUiState.unpaired;
  RemoteCredentials? _credentials;
  RemoteAccessScope _accessScope = RemoteAccessScope.single;
  String _currentArchiveKey = '';
  String _currentTitle = '';
  final List<RemoteConversationSummary> _conversations = [];
  final List<RemoteMessage> _messages = [];
  final List<RemoteBackgroundRun> _backgroundRuns = [];
  final List<RemoteQuoteItem> _pendingQuotes = [];
  final List<RemoteConversationSummary> _pendingReferences = [];
  final Map<String, Uint8List> _mediaCache = {};
  bool _truncated = false;
  String _phase = 'idle';
  String? _runId;
  String _liveAnswer = '';
  String _liveThinking = '';
  String _memoryMode = 'write';
  RemoteTelemetry _telemetry = const RemoteTelemetry();
  RemoteModelConfig? _modelConfig;
  RemotePendingQuestion? _pendingQuestion;
  bool _desktopApprovalPending = false;
  int _lastRevision = 0;

  String _confirmCode = '';
  String _pendingDeviceName = '';
  String? _errorBanner;
  String? _infoBanner;
  String _pauseReason = '';
  String _revokeReason = '';

  bool _sendingMessage = false;
  bool _submittingAnswer = false;
  bool _cancelling = false;
  bool _switchingConversation = false;
  bool _updatingConfig = false;
  Future<void>? _checkUpdateFuture;
  bool _checkingUpdate = false;
  bool _updatingApp = false;
  double _updateProgress = 0.0;
  int _updateReceivedBytes = 0;
  int _updateTotalBytes = 0;
  InstalledAppInfo? _installedAppInfo;
  RemoteAppUpdateInfo? _remoteUpdateInfo;
  String? _downloadedApkPath;
  String _downloadedApkSha256 = '';
  bool _awaitingInstallPermission = false;
  bool _disposed = false;

  StreamSubscription<RemoteSseEvent>? _sseSub;
  Timer? _reconnectTimer;
  int _reconnectAttempt = 0;
  bool _resyncing = false;

  RemoteController({
    required this.transport,
    required this.credentialStore,
    RemoteApkInstaller? apkInstaller,
  }) : apkInstaller = apkInstaller ?? const MethodChannelRemoteApkInstaller();

  RemoteUiState get uiState => _uiState;
  RemoteCredentials? get credentials => _credentials;
  RemoteAccessScope get accessScope => _accessScope;
  bool get hasFullConversationAccess => _accessScope == RemoteAccessScope.all;
  String get currentArchiveKey =>
      _currentArchiveKey.isNotEmpty ? _currentArchiveKey : (_credentials?.archiveKey ?? '');
  String get currentTitle => _currentTitle;
  List<RemoteConversationSummary> get conversations => List.unmodifiable(_conversations);
  List<RemoteMessage> get messages => List.unmodifiable(_messages);
  List<RemoteBackgroundRun> get backgroundRuns => List.unmodifiable(_backgroundRuns);
  List<RemoteQuoteItem> get pendingQuotes => List.unmodifiable(_pendingQuotes);
  List<RemoteConversationSummary> get pendingReferences =>
      List.unmodifiable(_pendingReferences);
  bool get truncated => _truncated;
  String get phase => _phase;
  String? get runId => _runId;
  String get liveAnswer => _liveAnswer;
  String get liveThinking => _liveThinking;
  String get memoryMode => _memoryMode;
  RemoteTelemetry get telemetry => _telemetry;
  RemoteModelConfig? get modelConfig => _modelConfig;
  RemotePendingQuestion? get pendingQuestion => _pendingQuestion;
  bool get desktopApprovalPending => _desktopApprovalPending;
  int get lastRevision => _lastRevision;

  String get confirmCode => _confirmCode;
  String get pendingDeviceName => _pendingDeviceName;
  String? get errorBanner => _errorBanner;
  String? get infoBanner => _infoBanner;
  String get pauseReason => _pauseReason;
  String get revokeReason => _revokeReason;

  bool get isSendingMessage => _sendingMessage;
  bool get isSubmittingAnswer => _submittingAnswer;
  bool get isCancelling => _cancelling;
  bool get isSwitchingConversation => _switchingConversation;
  bool get isUpdatingConfig => _updatingConfig;
  bool get isCheckingUpdate => _checkingUpdate;
  bool get isUpdatingApp => _updatingApp;
  double get updateProgress => _updateProgress;
  int get updateReceivedBytes => _updateReceivedBytes;
  int get updateTotalBytes => _updateTotalBytes;
  InstalledAppInfo? get installedAppInfo => _installedAppInfo;
  RemoteAppUpdateInfo? get remoteUpdateInfo => _remoteUpdateInfo;
  bool get awaitingInstallPermission => _awaitingInstallPermission;
  bool get hasReadyDownloadedApk =>
      _downloadedApkPath != null &&
      _downloadedApkPath!.isNotEmpty &&
      File(_downloadedApkPath!).existsSync();
  bool get hasUpdateAvailable {
    final remote = _remoteUpdateInfo;
    if (remote == null || !remote.available) return false;
    final installed = _installedAppInfo;
    if (installed == null) return false;
    if (remote.sha256.isNotEmpty && installed.installedSha256.isNotEmpty) {
      return remote.sha256.toLowerCase() != installed.installedSha256.toLowerCase();
    }
    if (remote.versionCode > 0 && installed.versionCode > 0) {
      return remote.versionCode > installed.versionCode;
    }
    return false;
  }
  bool get hasActiveRun => _runId != null && _runId!.isNotEmpty &&
      const {'starting', 'thinking', 'tool', 'question', 'stopping', 'approval_required'}
          .contains(_phase);

  List<RemoteMessage> get displayMessages {
    if (_liveAnswer.isEmpty) return List.unmodifiable(_messages);
    return List.unmodifiable([
      ..._messages,
      RemoteMessage(
        id: '__live_draft__',
        role: 'assistant',
        text: _liveAnswer,
        time: DateTime.now().millisecondsSinceEpoch,
        isLiveDraft: true,
      ),
    ]);
  }

  Future<void> initialize() async {
    final saved = await credentialStore.load();
    if (_disposed) return;
    if (saved == null) {
      _uiState = RemoteUiState.unpaired;
      notifyListeners();
      return;
    }
    _credentials = saved;
    await connect();
  }

  Future<void> pairWithQr(
    PairingQrPayload payload, {
    required String deviceName,
  }) async {
    final normalizedName = normalizeRemoteDeviceName(
      deviceName.trim().isEmpty ? 'CatCake Android' : deviceName,
    );
    _clearBanners();
    _confirmCode = computeRemoteConfirmCode(payload.code, normalizedName);
    _pendingDeviceName = normalizedName;
    _uiState = RemoteUiState.awaitingConfirmation;
    notifyListeners();

    try {
      final creds = await transport.pair(
        baseUrl: payload.url,
        code: payload.code,
        deviceName: normalizedName,
      );
      if (_disposed) return;
      _credentials = creds;
      _confirmCode = '';
      _pendingDeviceName = '';
      await credentialStore.save(creds);
      if (_disposed) return;
      await connect();
    } on RemoteApiException catch (e) {
      if (_disposed) return;
      _confirmCode = '';
      _pendingDeviceName = '';
      _uiState = RemoteUiState.unpaired;
      _errorBanner = e.message;
      notifyListeners();
    } catch (e) {
      if (_disposed) return;
      _confirmCode = '';
      _pendingDeviceName = '';
      _uiState = RemoteUiState.unpaired;
      _errorBanner = '配对连接失败：$e';
      notifyListeners();
    }
  }

  Future<bool> connectWithDirectCredential({
    required String addressOrUrl,
    required String token,
    String? deviceId,
    String deviceName = 'Android 手机',
    RemoteAccessScope defaultScope = RemoteAccessScope.all,
    bool allowLoopbackHttp = false,
  }) async {
    if (_disposed) return false;
    final cleanToken = token.trim();
    if (cleanToken.isEmpty) {
      _errorBanner = '请输入电脑端生成的凭证 Token（或直接粘贴 catcake-cred:// 凭证）。';
      notifyListeners();
      return false;
    }

    late final String baseUrl;
    try {
      baseUrl = normalizeRemoteBaseUrl(
        addressOrUrl,
        allowLoopbackHttp: allowLoopbackHttp,
      );
    } on FormatException catch (e) {
      _errorBanner = e.message;
      notifyListeners();
      return false;
    }

    _clearBanners();
    _uiState = RemoteUiState.connecting;
    notifyListeners();

    final provisionalCreds = RemoteCredentials(
      baseUrl: baseUrl,
      token: cleanToken,
      deviceId: (deviceId != null && deviceId.trim().isNotEmpty)
          ? deviceId.trim()
          : 'direct-${_uuid.v4()}',
      archiveKey: 'pending',
      deviceName: normalizeRemoteDeviceName(
        deviceName.trim().isEmpty ? 'Android 手机' : deviceName,
      ),
      accessScope: defaultScope,
    );

    try {
      final snapshot = await transport.fetchState(provisionalCreds);
      if (_disposed) return false;
      final effectiveCreds = provisionalCreds.copyWith(
        archiveKey: snapshot.archiveKey.isNotEmpty ? snapshot.archiveKey : 'default',
        accessScope: snapshot.accessScope,
      );
      _credentials = effectiveCreds;
      await credentialStore.save(effectiveCreds);
      if (_disposed) return false;
      _applySnapshot(snapshot);
      _reconnectAttempt = 0;
      _openSse(effectiveCreds);
      unawaited(checkAppUpdate(silent: true));
      return true;
    } on RemoteApiException catch (e) {
      if (_disposed) return false;
      _uiState = RemoteUiState.unpaired;
      _errorBanner = e.message;
      notifyListeners();
      return false;
    } on HandshakeException {
      if (_disposed) return false;
      _uiState = RemoteUiState.unpaired;
      final parsedHost = Uri.tryParse(baseUrl)?.host ?? '';
      final isRawIpv4 = RegExp(r'^\d{1,3}(?:\.\d{1,3}){3}$').hasMatch(parsedHost);
      _errorBanner = isRawIpv4
          ? 'Tailscale HTTPS 证书绑定到电脑的 *.ts.net 域名而非裸 IP，请直接粘贴「catcake-cred://」凭证或改填桌面端显示的 Tailscale 域名。'
          : 'TLS 证书校验失败，请核对电脑地址与本机 Tailscale 状态。';
      notifyListeners();
      return false;
    } catch (e) {
      if (_disposed) return false;
      _uiState = RemoteUiState.unpaired;
      _errorBanner = '无法连接电脑（$baseUrl）：$e';
      notifyListeners();
      return false;
    }
  }

  Future<bool> connectWithCredentialString(
    String raw, {
    bool allowLoopbackHttp = false,
  }) async {
    try {
      final parsed = DirectCredentialPayload.parse(
        raw,
        allowLoopbackHttp: allowLoopbackHttp,
      );
      return await connectWithDirectCredential(
        addressOrUrl: parsed.baseUrl,
        token: parsed.token,
        deviceId: parsed.deviceId,
        deviceName: parsed.deviceName,
        defaultScope: parsed.accessScope,
        allowLoopbackHttp: allowLoopbackHttp,
      );
    } on FormatException catch (e) {
      _errorBanner = e.message;
      notifyListeners();
      return false;
    }
  }

  Future<void> connect() async {
    final creds = _credentials;
    if (creds == null || _disposed) return;
    _closeStreamOnly();
    _reconnectTimer?.cancel();
    _uiState = RemoteUiState.connecting;
    _errorBanner = null;
    notifyListeners();

    try {
      final snapshot = await transport.fetchState(creds);
      if (_disposed) return;
      _applySnapshot(snapshot);
      _reconnectAttempt = 0;
      _openSse(creds);
      unawaited(checkAppUpdate(silent: true));
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: true);
      if (e.isPaused) {
        unawaited(checkAppUpdate(silent: true));
      }
    } catch (_) {
      if (_disposed) return;
      _uiState = RemoteUiState.disconnected;
      _errorBanner = '无法连接电脑端，请检查手机网络与 Tailscale。';
      notifyListeners();
      _scheduleReconnect();
    }
  }

  Future<void> resyncNow() async {
    final creds = _credentials;
    if (creds == null || _disposed || _resyncing) return;
    if (_uiState == RemoteUiState.unpaired || _uiState == RemoteUiState.revoked) {
      return;
    }
    _resyncing = true;
    try {
      final snapshot = await transport.fetchState(creds);
      if (_disposed) return;
      _applySnapshot(snapshot);
      _reconnectAttempt = 0;
      if (_sseSub == null) {
        _openSse(creds);
      }
      unawaited(checkAppUpdate(silent: true));
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: true);
      if (e.isPaused) {
        unawaited(checkAppUpdate(silent: true));
      }
    } catch (_) {
      if (_disposed) return;
      if (_uiState != RemoteUiState.paused && _uiState != RemoteUiState.revoked) {
        _uiState = RemoteUiState.disconnected;
        notifyListeners();
        _scheduleReconnect();
      }
    } finally {
      _resyncing = false;
    }
  }

  Future<void> handleAppResumed() async {
    if (_awaitingInstallPermission && hasReadyDownloadedApk) {
      try {
        if (await apkInstaller.canRequestPackageInstalls()) {
          _awaitingInstallPermission = false;
          await installDownloadedApk();
          return;
        }
      } catch (_) {}
    }
    if (_credentials != null &&
        _uiState != RemoteUiState.unpaired &&
        _uiState != RemoteUiState.revoked &&
        _uiState != RemoteUiState.awaitingConfirmation) {
      await resyncNow();
    }
  }

  void _openSse(RemoteCredentials creds) {
    _closeStreamOnly();
    _sseSub = transport.openEvents(creds).listen(
      _onSseEvent,
      onError: (Object err) async {
        if (_disposed) return;
        _sseSub = null;
        if (err is RemoteApiException) {
          await _handleApiError(err, scheduleReconnectOnNetwork: true);
        } else {
          if (_uiState != RemoteUiState.paused && _uiState != RemoteUiState.revoked) {
            _uiState = RemoteUiState.disconnected;
            notifyListeners();
            _scheduleReconnect();
          }
        }
      },
      onDone: () {
        if (_disposed) return;
        _sseSub = null;
        if (_uiState != RemoteUiState.paused &&
            _uiState != RemoteUiState.revoked &&
            _uiState != RemoteUiState.unpaired) {
          _uiState = RemoteUiState.disconnected;
          notifyListeners();
          _scheduleReconnect();
        }
      },
      cancelOnError: true,
    );
  }

  void _onSseEvent(RemoteSseEvent evt) {
    if (_disposed) return;
    final data = evt.data;
    final rev = (data['revision'] as num?)?.toInt();

    if (evt.event == 'snapshot') {
      _applySnapshot(RemoteSnapshot.fromJson(data));
      _reconnectAttempt = 0;
      return;
    }

    if (evt.event == 'telemetry') {
      final eventKey = (data['archiveKey'] as String? ?? '').trim();
      if (eventKey.isNotEmpty &&
          _currentArchiveKey.isNotEmpty &&
          eventKey != _currentArchiveKey) {
        return;
      }
      final rawTel = data['telemetry'];
      if (rawTel is Map<String, dynamic>) {
        _telemetry = RemoteTelemetry.fromJson(rawTel);
      }
      if (data['liveThinking'] is String) {
        _liveThinking = data['liveThinking'] as String;
      }
      if (data['phase'] is String) {
        _phase = (data['phase'] as String).trim();
      }
      if (data.containsKey('runId')) {
        final nextRunId = (data['runId'] as String?)?.trim();
        _runId = (nextRunId != null && nextRunId.isNotEmpty) ? nextRunId : null;
      }
      _recomputeUiState();
      notifyListeners();
      return;
    }

    if (evt.event == 'paused') {
      _pauseReason = (data['reason'] as String?) ?? 'switched_conversation';
      _uiState = RemoteUiState.paused;
      _closeStreamOnly();
      _reconnectTimer?.cancel();
      notifyListeners();
      return;
    }

    if (evt.event == 'revoked') {
      final reason = (data['reason'] as String?) ?? 'device_revoked';
      unawaited(_handleRevoked(reason));
      return;
    }

    if (rev != null) {
      if (rev <= _lastRevision) return;
      if (_lastRevision > 0 && rev > _lastRevision + 1) {
        // Missed sequence number: resynchronize full snapshot immediately.
        _lastRevision = rev;
        unawaited(resyncNow());
        return;
      }
      _lastRevision = rev;
    }

    if (evt.event == 'conversations') {
      final raw = data['conversations'] as List? ?? const [];
      _conversations
        ..clear()
        ..addAll(
          raw
              .whereType<Map<String, dynamic>>()
              .map(RemoteConversationSummary.fromJson)
              .where((c) => c.id.isNotEmpty),
        );
      notifyListeners();
      return;
    }

    final eventArchiveKey = (data['archiveKey'] as String? ?? '').trim();
    if (eventArchiveKey.isNotEmpty &&
        _currentArchiveKey.isNotEmpty &&
        eventArchiveKey != _currentArchiveKey) {
      unawaited(resyncNow());
      return;
    }

    if (evt.event == 'live') {
      _liveAnswer = (data['text'] as String?) ?? '';
      notifyListeners();
      return;
    }

    if (evt.event == 'message') {
      final rawMsg = data['message'];
      if (rawMsg is Map<String, dynamic>) {
        final msg = RemoteMessage.fromJson(rawMsg);
        if (msg.id.isNotEmpty) {
          final idx = _messages.indexWhere((m) => m.id == msg.id);
          if (idx >= 0) {
            _messages[idx] = msg;
          } else {
            _messages.add(msg);
          }
          if (msg.role == 'assistant') {
            _liveAnswer = '';
          }
        }
      }
      if (data['truncated'] == true) _truncated = true;
      notifyListeners();
      return;
    }

    if (evt.event == 'phase') {
      _phase = (data['phase'] as String? ?? _phase).trim();
      final nextRunId = (data['runId'] as String?)?.trim();
      _runId = (nextRunId != null && nextRunId.isNotEmpty) ? nextRunId : null;
      _desktopApprovalPending = data['desktopApprovalPending'] == true;
      if (_phase == 'completed' || _phase == 'cancelled' || _phase == 'error' || _phase == 'idle') {
        _liveAnswer = '';
        _liveThinking = '';
      }
      _recomputeUiState();
      notifyListeners();
      return;
    }

    if (evt.event == 'question') {
      final rawPending = data['pendingQuestion'];
      _pendingQuestion = rawPending is Map<String, dynamic>
          ? RemotePendingQuestion.fromJson(rawPending)
          : null;
      _recomputeUiState();
      notifyListeners();
    }
  }

  void _applySnapshot(RemoteSnapshot snapshot) {
    _lastRevision = snapshot.revision;
    _accessScope = snapshot.accessScope;
    if (snapshot.archiveKey.isNotEmpty) {
      _currentArchiveKey = snapshot.archiveKey;
    }
    _currentTitle = snapshot.title;
    _conversations.clear();
    _backgroundRuns.clear();
    if (snapshot.accessScope == RemoteAccessScope.all) {
      _conversations.addAll(snapshot.conversations);
      _backgroundRuns.addAll(snapshot.backgroundRuns);
    }
    if (snapshot.telemetry != null) {
      _telemetry = snapshot.telemetry!;
    }
    _memoryMode = snapshot.memoryMode;
    _liveThinking = snapshot.liveThinking;
    if (snapshot.modelConfig != null) {
      _modelConfig = snapshot.modelConfig;
    }
    if (_credentials != null &&
        ((snapshot.archiveKey.isNotEmpty && _credentials!.archiveKey != snapshot.archiveKey) ||
            _credentials!.accessScope != snapshot.accessScope)) {
      _credentials = _credentials!.copyWith(
        archiveKey: snapshot.archiveKey.isNotEmpty ? snapshot.archiveKey : null,
        accessScope: snapshot.accessScope,
      );
      unawaited(credentialStore.save(_credentials!));
    }
    _messages
      ..clear()
      ..addAll(snapshot.messages);
    _truncated = snapshot.truncated;
    _phase = snapshot.phase;
    _runId = snapshot.runId;
    _liveAnswer = snapshot.liveAnswer;
    _pendingQuestion = snapshot.pendingQuestion;
    _desktopApprovalPending = snapshot.desktopApprovalPending;
    _pauseReason = '';
    _errorBanner = null;
    _recomputeUiState();
    notifyListeners();
  }

  void _recomputeUiState() {
    if (_credentials == null) {
      _uiState = RemoteUiState.unpaired;
      return;
    }
    if (_pendingQuestion != null && _pendingQuestion!.questions.isNotEmpty) {
      _uiState = RemoteUiState.awaitingAnswer;
      return;
    }
    if (hasActiveRun) {
      _uiState = RemoteUiState.running;
      return;
    }
    _uiState = RemoteUiState.synced;
  }

  void addQuote(RemoteQuoteItem quote) {
    final text = quote.text.trim();
    if (text.isEmpty || _pendingQuotes.length >= 20) return;
    if (_pendingQuotes.any((q) => q.text == text)) return;
    _pendingQuotes.add(RemoteQuoteItem(
      text: text.length > 4000 ? text.substring(0, 4000) : text,
      role: quote.role,
      messageId: quote.messageId,
    ));
    notifyListeners();
  }

  void removeQuoteAt(int index) {
    if (index < 0 || index >= _pendingQuotes.length) return;
    _pendingQuotes.removeAt(index);
    notifyListeners();
  }

  void addReferenceConversation(RemoteConversationSummary conv) {
    if (conv.id.isEmpty || conv.id == currentArchiveKey) return;
    if (_pendingReferences.any((r) => r.id == conv.id)) return;
    _pendingReferences.add(conv);
    notifyListeners();
  }

  void removeReferenceId(String id) {
    _pendingReferences.removeWhere((r) => r.id == id);
    notifyListeners();
  }

  Future<void> sendMessage(String rawText) async {
    final creds = _credentials;
    final trimmed = rawText.trim();
    if (creds == null ||
        (trimmed.isEmpty && _pendingQuotes.isEmpty && _pendingReferences.isEmpty)) {
      return;
    }
    if (trimmed.length > 32000) {
      _errorBanner = '消息长度不能超过 32000 字符。';
      notifyListeners();
      return;
    }
    if (_sendingMessage) return;

    _sendingMessage = true;
    _errorBanner = null;
    _infoBanner = null;
    notifyListeners();

    final operationId = _uuid.v4();
    final quotesToSend = hasFullConversationAccess
        ? List<RemoteQuoteItem>.from(_pendingQuotes)
        : const <RemoteQuoteItem>[];
    final refsToSend = hasFullConversationAccess
        ? _pendingReferences.map((r) => r.id).toList()
        : const <String>[];
    try {
      final acceptedRunId = await transport.sendMessage(
        creds: creds,
        archiveKey: currentArchiveKey,
        operationId: operationId,
        prompt: trimmed,
        quotes: quotesToSend,
        references: refsToSend,
      );
      if (_disposed) return;
      _pendingQuotes.clear();
      _pendingReferences.clear();
      if (acceptedRunId != null && acceptedRunId.isNotEmpty) {
        _runId = acceptedRunId;
        if (_phase == 'idle' || _phase == 'completed' || _phase == 'cancelled' || _phase == 'error') {
          _phase = 'starting';
        }
        _recomputeUiState();
      }
      notifyListeners();
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: false);
    } on TimeoutException {
      _infoBanner = '发送超时，正在与电脑同步真实状态，未自动重复发送…';
      notifyListeners();
      await resyncNow();
    } on SocketException {
      _infoBanner = '网络中断，正在与电脑重新同步状态…';
      notifyListeners();
      await resyncNow();
    } on HttpException {
      _infoBanner = '连接中断，正在与电脑重新同步状态…';
      notifyListeners();
      await resyncNow();
    } catch (e) {
      if (_disposed) return;
      _errorBanner = '发送失败：$e';
      notifyListeners();
    } finally {
      if (!_disposed) {
        _sendingMessage = false;
        notifyListeners();
      }
    }
  }

  Future<void> submitAnswers(
    List<RemoteAnswerItem> answers, {
    required bool skipped,
  }) async {
    final creds = _credentials;
    final pending = _pendingQuestion;
    final activeRunId = _runId;
    if (creds == null || pending == null || activeRunId == null || _submittingAnswer) {
      return;
    }

    _submittingAnswer = true;
    _errorBanner = null;
    _infoBanner = null;
    notifyListeners();

    try {
      await transport.submitAnswers(
        creds: creds,
        archiveKey: currentArchiveKey,
        runId: activeRunId,
        requestId: pending.requestId,
        operationId: _uuid.v4(),
        answers: answers,
        skipped: skipped,
      );
      if (_disposed) return;
      _pendingQuestion = null;
      _phase = 'thinking';
      _recomputeUiState();
      notifyListeners();
    } on RemoteApiException catch (e) {
      if (e.isQuestionStale) {
        _infoBanner = '该提问已在电脑端处理或已过期，已刷新最新状态。';
        await resyncNow();
      } else {
        await _handleApiError(e, scheduleReconnectOnNetwork: false);
      }
    } catch (e) {
      if (_disposed) return;
      _errorBanner = '提交回答失败：$e';
      notifyListeners();
    } finally {
      if (!_disposed) {
        _submittingAnswer = false;
        notifyListeners();
      }
    }
  }

  Future<void> cancelRun({String? targetArchiveKey, String? targetRunId}) async {
    final creds = _credentials;
    final activeArchiveKey =
        (targetArchiveKey != null && targetArchiveKey.isNotEmpty)
            ? targetArchiveKey
            : currentArchiveKey;
    final activeRunId =
        (targetRunId != null && targetRunId.isNotEmpty) ? targetRunId : _runId;
    if (creds == null || activeRunId == null || activeRunId.isEmpty || _cancelling) {
      return;
    }

    _cancelling = true;
    _errorBanner = null;
    notifyListeners();

    try {
      await transport.cancelRun(
        creds: creds,
        archiveKey: activeArchiveKey,
        runId: activeRunId,
        operationId: _uuid.v4(),
      );
      if (_disposed) return;
      _infoBanner = '已请求停止任务（已完成的文件或网络操作不会回滚）。';
      notifyListeners();
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: false);
    } catch (e) {
      if (_disposed) return;
      _errorBanner = '停止请求失败：$e';
      notifyListeners();
    } finally {
      if (!_disposed) {
        _cancelling = false;
        notifyListeners();
      }
    }
  }

  Future<void> refreshConversations() async {
    final creds = _credentials;
    if (creds == null || !hasFullConversationAccess || _disposed) return;
    try {
      final list = await transport.fetchConversations(creds);
      if (_disposed) return;
      _conversations
        ..clear()
        ..addAll(list);
      notifyListeners();
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: false);
    } catch (_) {
      // Ignore transient refresh failure; user still sees last synced list.
    }
  }

  Future<void> createNewConversation() async {
    final creds = _credentials;
    if (creds == null || !hasFullConversationAccess || _switchingConversation || _disposed) {
      return;
    }
    _switchingConversation = true;
    _errorBanner = null;
    _infoBanner = null;
    notifyListeners();

    try {
      final snap = await transport.createNewConversation(
        creds: creds,
        operationId: _uuid.v4(),
      );
      if (_disposed) return;
      _applySnapshot(snap);
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: false);
    } catch (e) {
      if (_disposed) return;
      _errorBanner = '新建对话失败：$e';
      notifyListeners();
    } finally {
      if (!_disposed) {
        _switchingConversation = false;
        notifyListeners();
      }
    }
  }

  Future<void> selectConversation(String archiveKey) async {
    final creds = _credentials;
    final targetKey = archiveKey.trim();
    if (creds == null ||
        !hasFullConversationAccess ||
        targetKey.isEmpty ||
        _switchingConversation ||
        _disposed) {
      return;
    }
    if (targetKey == currentArchiveKey) return;

    _switchingConversation = true;
    _errorBanner = null;
    _infoBanner = null;
    notifyListeners();

    try {
      final snap = await transport.selectConversation(
        creds: creds,
        archiveKey: targetKey,
        operationId: _uuid.v4(),
      );
      if (_disposed) return;
      _pendingQuotes.clear();
      _pendingReferences.clear();
      _applySnapshot(snap);
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: false);
    } catch (e) {
      if (_disposed) return;
      _errorBanner = '切换对话失败：$e';
      notifyListeners();
    } finally {
      if (!_disposed) {
        _switchingConversation = false;
        notifyListeners();
      }
    }
  }

  Future<RemoteDeleteInspectInfo?> inspectConversationDelete(String archiveKey) async {
    final creds = _credentials;
    if (creds == null || !hasFullConversationAccess || _disposed) return null;
    try {
      return await transport.inspectConversationDelete(
        creds: creds,
        archiveKey: archiveKey,
      );
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: false);
      return null;
    } catch (e) {
      if (!_disposed) {
        _errorBanner = '读取删除信息失败：$e';
        notifyListeners();
      }
      return null;
    }
  }

  Future<bool> deleteConversation(
    String archiveKey, {
    required bool deleteWorkspace,
  }) async {
    final creds = _credentials;
    if (creds == null || !hasFullConversationAccess || _switchingConversation || _disposed) {
      return false;
    }
    _switchingConversation = true;
    _errorBanner = null;
    notifyListeners();
    try {
      final snap = await transport.deleteConversation(
        creds: creds,
        archiveKey: archiveKey,
        deleteWorkspace: deleteWorkspace,
        operationId: _uuid.v4(),
      );
      if (_disposed) return false;
      _pendingReferences.removeWhere((r) => r.id == archiveKey);
      if (snap != null) {
        _applySnapshot(snap);
      } else {
        await resyncNow();
      }
      return true;
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: false);
      return false;
    } catch (e) {
      if (!_disposed) {
        _errorBanner = '删除对话失败：$e';
        notifyListeners();
      }
      return false;
    } finally {
      if (!_disposed) {
        _switchingConversation = false;
        notifyListeners();
      }
    }
  }

  Future<void> setMemoryMode(String mode) async {
    final creds = _credentials;
    if (creds == null || _updatingConfig || _disposed) return;
    _updatingConfig = true;
    _errorBanner = null;
    notifyListeners();
    try {
      final snap = await transport.setMemoryMode(
        creds: creds,
        archiveKey: currentArchiveKey,
        mode: mode,
        operationId: _uuid.v4(),
      );
      if (_disposed) return;
      if (snap != null) _applySnapshot(snap);
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: false);
    } catch (e) {
      if (!_disposed) {
        _errorBanner = '切换记忆模式失败：$e';
        notifyListeners();
      }
    } finally {
      if (!_disposed) {
        _updatingConfig = false;
        notifyListeners();
      }
    }
  }

  Future<void> updateModelConfig({
    String? providerId,
    String? modelId,
    String? reasoningEffort,
    int? contextWindow,
  }) async {
    final creds = _credentials;
    if (creds == null || !hasFullConversationAccess || _updatingConfig || _disposed) return;
    _updatingConfig = true;
    _errorBanner = null;
    notifyListeners();
    try {
      final snap = await transport.updateModelConfig(
        creds: creds,
        operationId: _uuid.v4(),
        providerId: providerId,
        modelId: modelId,
        reasoningEffort: reasoningEffort,
        contextWindow: contextWindow,
      );
      if (_disposed) return;
      if (snap != null) _applySnapshot(snap);
    } on RemoteApiException catch (e) {
      await _handleApiError(e, scheduleReconnectOnNetwork: false);
    } catch (e) {
      if (!_disposed) {
        _errorBanner = '修改模型设置失败：$e';
        notifyListeners();
      }
    } finally {
      if (!_disposed) {
        _updatingConfig = false;
        notifyListeners();
      }
    }
  }

  Future<Uint8List?> fetchWorkspaceMediaBytes({
    required String archiveKey,
    required String relativePath,
  }) async {
    final creds = _credentials;
    if (creds == null || _disposed) return null;
    final key = '$archiveKey::$relativePath';
    final cached = _mediaCache[key];
    if (cached != null) return cached;
    try {
      final raw = await transport.fetchWorkspaceMediaBytes(
        creds: creds,
        archiveKey: archiveKey,
        relativePath: relativePath,
      );
      final bytes = Uint8List.fromList(raw);
      if (_mediaCache.length >= 16) {
        _mediaCache.remove(_mediaCache.keys.first);
      }
      _mediaCache[key] = bytes;
      return bytes;
    } catch (_) {
      return null;
    }
  }

  Future<File?> downloadWorkspaceMediaToTemp({
    required String archiveKey,
    required String relativePath,
    required String filename,
  }) async {
    final creds = _credentials;
    if (creds == null || _disposed) return null;
    try {
      final installed = _installedAppInfo ?? await apkInstaller.getInstalledAppInfo();
      final base = installed.updateDir.isNotEmpty
          ? installed.updateDir
          : Directory.systemTemp.path;
      final dest = File('$base${Platform.pathSeparator}media_$filename');
      return await transport.downloadWorkspaceMediaToFile(
        creds: creds,
        archiveKey: archiveKey,
        relativePath: relativePath,
        destinationFile: dest,
      );
    } catch (e) {
      if (!_disposed) {
        _errorBanner = '下载媒体文件失败：$e';
        notifyListeners();
      }
      return null;
    }
  }

  Future<void> openMediaOnDesktop({
    required String archiveKey,
    required String relativePath,
  }) async {
    final creds = _credentials;
    if (creds == null || _disposed) return;
    try {
      await transport.openMediaOnDesktop(
        creds: creds,
        archiveKey: archiveKey,
        relativePath: relativePath,
        operationId: _uuid.v4(),
      );
      if (!_disposed) {
        _infoBanner = '已在电脑端打开：$relativePath';
        notifyListeners();
      }
    } catch (e) {
      if (!_disposed) {
        _errorBanner = '在电脑端打开失败：$e';
        notifyListeners();
      }
    }
  }

  Future<void> checkAppUpdate({bool silent = false}) {
    final creds = _credentials;
    if (creds == null || _disposed) return Future.value();
    if (_checkUpdateFuture != null) return _checkUpdateFuture!;

    final future = _runCheckAppUpdate(creds, silent: silent);
    _checkUpdateFuture = future;
    future.whenComplete(() {
      if (identical(_checkUpdateFuture, future)) {
        _checkUpdateFuture = null;
      }
    });
    return future;
  }

  Future<void> _runCheckAppUpdate(
    RemoteCredentials creds, {
    required bool silent,
  }) async {
    _checkingUpdate = true;
    if (!silent) {
      _errorBanner = null;
      notifyListeners();
    }

    try {
      _installedAppInfo ??= await apkInstaller.getInstalledAppInfo();
      final remote = await transport.fetchAppUpdate(creds);
      if (_disposed) return;
      _remoteUpdateInfo = remote;
      notifyListeners();
    } on RemoteApiException catch (e) {
      if (e.isAuthInvalid) {
        await _handleApiError(e, scheduleReconnectOnNetwork: false);
      } else if (!silent && !_disposed) {
        _errorBanner = e.message;
        notifyListeners();
      }
    } catch (e) {
      if (!silent && !_disposed) {
        _errorBanner = '检查更新失败：$e';
        notifyListeners();
      }
    } finally {
      if (!_disposed) {
        _checkingUpdate = false;
        notifyListeners();
      }
    }
  }

  Future<void> startOneClickUpdate({
    bool preferSession = true,
    bool forceRedownload = false,
  }) async {
    final creds = _credentials;
    if (creds == null || _updatingApp || _disposed) return;

    _updatingApp = true;
    _errorBanner = null;
    _infoBanner = null;
    _updateProgress = 0.0;
    _updateReceivedBytes = 0;
    _updateTotalBytes = 0;
    notifyListeners();

    try {
      final installed = _installedAppInfo ?? await apkInstaller.getInstalledAppInfo();
      _installedAppInfo = installed;
      final info = await transport.fetchAppUpdate(creds);
      if (_disposed) return;
      _remoteUpdateInfo = info;

      if (!info.available) {
        _errorBanner = '电脑端尚未检测到可分发的 APK 安装包，请先完成构建。';
        return;
      }

      final baseDir = installed.updateDir.isNotEmpty
          ? installed.updateDir
          : Directory.systemTemp.path;
      final updateDir = Directory(baseDir);
      if (!updateDir.existsSync()) {
        updateDir.createSync(recursive: true);
      }

      final normalizedSha = info.sha256.trim().toLowerCase();
      final canReuseExisting = !forceRedownload &&
          _downloadedApkPath != null &&
          normalizedSha.isNotEmpty &&
          _downloadedApkSha256 == normalizedSha &&
          File(_downloadedApkPath!).existsSync();

      late final String apkPath;
      if (canReuseExisting) {
        apkPath = _downloadedApkPath!;
        _updateProgress = 1.0;
      } else {
        // Clean stale cached update artifacts before saving the new build.
        for (final entity in updateDir.listSync()) {
          if (entity is File &&
              (entity.path.endsWith('.apk') || entity.path.endsWith('.apk.part'))) {
            try {
              entity.deleteSync();
            } catch (_) {}
          }
        }
        final safeName = info.fileName.isNotEmpty ? info.fileName : 'catcake-update.apk';
        final targetFile = File('${updateDir.path}${Platform.pathSeparator}$safeName');
        _updateTotalBytes = info.sizeBytes;
        notifyListeners();

        final downloaded = await transport.downloadAppUpdateApk(
          creds: creds,
          destinationFile: targetFile,
          expectedSha256: normalizedSha,
          onProgress: (received, total) {
            if (_disposed) return;
            _updateReceivedBytes = received;
            final denom = total > 0 ? total : info.sizeBytes;
            _updateTotalBytes = denom;
            _updateProgress = denom > 0 ? (received / denom).clamp(0.0, 1.0) : 0.0;
            notifyListeners();
          },
        );
        if (_disposed) return;
        apkPath = downloaded.path;
        _downloadedApkPath = apkPath;
        _downloadedApkSha256 = normalizedSha;
        _updateProgress = 1.0;
      }

      await _invokeApkInstaller(apkPath, preferSession: preferSession);
    } on RemoteApiException catch (e) {
      if (e.isAuthInvalid) {
        await _handleApiError(e, scheduleReconnectOnNetwork: false);
      } else if (!_disposed) {
        _errorBanner = e.message;
      }
    } catch (e) {
      if (!_disposed) {
        _errorBanner = '一键更新失败：$e';
      }
    } finally {
      if (!_disposed) {
        _updatingApp = false;
        notifyListeners();
      }
    }
  }

  Future<void> installDownloadedApk({bool preferSession = true}) async {
    final path = _downloadedApkPath;
    if (path == null || path.isEmpty || !File(path).existsSync()) {
      _errorBanner = '本地缓存的安装包已清理，请重新下载更新。';
      notifyListeners();
      return;
    }
    try {
      await _invokeApkInstaller(path, preferSession: preferSession);
    } catch (e) {
      if (!_disposed) {
        _errorBanner = '拉起安装失败：$e';
      }
    }
    if (!_disposed) notifyListeners();
  }

  Future<void> _invokeApkInstaller(
    String apkPath, {
    required bool preferSession,
  }) async {
    final res = await apkInstaller.installApk(
      apkPath,
      preferSession: preferSession,
    );
    if (_disposed) return;
    if (res.isPermissionRequired) {
      _awaitingInstallPermission = true;
      _infoBanner = '请先允许猫猫糕「安装未知应用」，返回应用后将自动继续更新。';
    } else {
      _awaitingInstallPermission = false;
      _infoBanner = '安装包 SHA-256 校验通过，已拉起系统安装（更新完成后将自动重启应用）。';
    }
  }

  Future<void> unpair() async {
    _closeStreamOnly();
    _reconnectTimer?.cancel();
    _credentials = null;
    _wipeSensitiveMemory();
    _clearBanners();
    _uiState = RemoteUiState.unpaired;
    await credentialStore.clear();
    if (!_disposed) notifyListeners();
  }

  Future<void> _handleApiError(
    RemoteApiException e, {
    required bool scheduleReconnectOnNetwork,
  }) async {
    if (_disposed) return;
    if (e.isAuthInvalid) {
      await _handleRevoked(e.code);
      return;
    }
    if (e.isPaused) {
      _pauseReason = 'switched_conversation';
      _uiState = RemoteUiState.paused;
      _errorBanner = null;
      _closeStreamOnly();
      _reconnectTimer?.cancel();
      notifyListeners();
      return;
    }
    _errorBanner = e.message;
    if (e.statusCode == 503 || e.statusCode == 502 || e.statusCode == 504 || e.statusCode == 0) {
      _uiState = RemoteUiState.disconnected;
      if (scheduleReconnectOnNetwork) _scheduleReconnect();
    }
    notifyListeners();
  }

  Future<void> _handleRevoked(String reason) async {
    _closeStreamOnly();
    _reconnectTimer?.cancel();
    _credentials = null;
    _wipeSensitiveMemory();
    _revokeReason = reason;
    _uiState = RemoteUiState.revoked;
    _errorBanner = '桌面端已撤销设备授权或删除了共享会话，本地消息已清空。';
    await credentialStore.clear();
    if (!_disposed) notifyListeners();
  }

  void _wipeSensitiveMemory() {
    _messages.clear();
    _conversations.clear();
    _backgroundRuns.clear();
    _pendingQuotes.clear();
    _pendingReferences.clear();
    _mediaCache.clear();
    _accessScope = RemoteAccessScope.single;
    _currentArchiveKey = '';
    _currentTitle = '';
    _truncated = false;
    _liveAnswer = '';
    _liveThinking = '';
    _memoryMode = 'write';
    _telemetry = const RemoteTelemetry();
    _modelConfig = null;
    _pendingQuestion = null;
    _runId = null;
    _phase = 'idle';
    _desktopApprovalPending = false;
    _lastRevision = 0;
    _remoteUpdateInfo = null;
    _awaitingInstallPermission = false;
    _updatingApp = false;
    _updateProgress = 0.0;
    _updateReceivedBytes = 0;
    _updateTotalBytes = 0;
  }

  void _clearBanners() {
    _errorBanner = null;
    _infoBanner = null;
    _pauseReason = '';
    _revokeReason = '';
  }

  void _scheduleReconnect() {
    if (_disposed || _credentials == null) return;
    if (_uiState == RemoteUiState.paused ||
        _uiState == RemoteUiState.revoked ||
        _uiState == RemoteUiState.unpaired) {
      return;
    }
    _reconnectTimer?.cancel();
    final idx = _reconnectAttempt.clamp(0, _reconnectSchedule.length - 1);
    final delay = _reconnectSchedule[idx];
    _reconnectAttempt += 1;
    _reconnectTimer = Timer(delay, () {
      if (!_disposed) unawaited(resyncNow());
    });
  }

  /// Close SSE subscription ONLY — leaving the page must NOT cancel the desktop task.
  void _closeStreamOnly() {
    _sseSub?.cancel();
    _sseSub = null;
  }

  @override
  void dispose() {
    _disposed = true;
    _reconnectTimer?.cancel();
    _closeStreamOnly();
    super.dispose();
  }
}
