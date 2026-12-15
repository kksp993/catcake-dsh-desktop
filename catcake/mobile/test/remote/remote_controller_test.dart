import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:cat_pet_mobile/remote/remote_client.dart';
import 'package:cat_pet_mobile/remote/remote_controller.dart';
import 'package:cat_pet_mobile/remote/remote_models.dart';
import 'package:cat_pet_mobile/remote/remote_storage.dart';
import 'package:cat_pet_mobile/remote/remote_updater.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';

class FakeRemoteTransport implements RemoteTransport {
  int fetchCount = 0;
  int sendCount = 0;
  int cancelCount = 0;
  int answerCount = 0;
  int fetchConversationsCount = 0;
  int newConversationCount = 0;
  int selectConversationCount = 0;
  int fetchAppUpdateCount = 0;
  int downloadAppUpdateCount = 0;
  List<RemoteAnswerItem>? lastSubmittedAnswers;
  bool? lastSkipped;
  String? lastPrompt;
  String? lastArchiveKey;

  RemoteCredentials pairResult = const RemoteCredentials(
    baseUrl: 'https://test-host.ts.net:8443/v1',
    token: 'tok-123',
    deviceId: 'dev-1',
    archiveKey: 'conversation-a',
    deviceName: 'Pixel',
  );

  RemoteSnapshot Function(int fetchNum)? onFetchState;
  Future<String?> Function(String opId, String prompt)? onSendMessage;
  Future<void> Function()? onSubmitAnswers;
  Future<List<RemoteConversationSummary>> Function()? onFetchConversations;
  Future<RemoteSnapshot> Function()? onCreateNewConversation;
  Future<RemoteSnapshot> Function(String archiveKey)? onSelectConversation;
  Future<RemoteAppUpdateInfo> Function()? onFetchAppUpdate;
  Future<File> Function(File destinationFile, String expectedSha256, void Function(int, int)? onProgress)?
      onDownloadAppUpdateApk;
  StreamController<RemoteSseEvent> sseController =
      StreamController<RemoteSseEvent>.broadcast();

  void resetSse() {
    sseController = StreamController<RemoteSseEvent>.broadcast();
  }

  @override
  Future<RemoteCredentials> pair({
    required String baseUrl,
    required String code,
    required String deviceName,
  }) async {
    return pairResult;
  }

  @override
  Future<RemoteSnapshot> fetchState(RemoteCredentials creds) async {
    fetchCount += 1;
    if (onFetchState != null) return onFetchState!(fetchCount);
    return const RemoteSnapshot(
      archiveKey: 'conversation-a',
      revision: 1,
      messages: [],
      phase: 'idle',
    );
  }

  @override
  Future<List<RemoteConversationSummary>> fetchConversations(RemoteCredentials creds) async {
    fetchConversationsCount += 1;
    if (onFetchConversations != null) return onFetchConversations!();
    return const [];
  }

  @override
  Future<RemoteSnapshot> createNewConversation({
    required RemoteCredentials creds,
    required String operationId,
  }) async {
    newConversationCount += 1;
    if (onCreateNewConversation != null) return onCreateNewConversation!();
    return const RemoteSnapshot(
      archiveKey: 'conversation-new',
      accessScope: RemoteAccessScope.all,
      title: '新对话',
      revision: 2,
      messages: [],
      phase: 'idle',
      conversations: [
        RemoteConversationSummary(id: 'conversation-new', title: '新对话', active: true),
      ],
    );
  }

  @override
  Future<RemoteSnapshot> selectConversation({
    required RemoteCredentials creds,
    required String archiveKey,
    required String operationId,
  }) async {
    selectConversationCount += 1;
    if (onSelectConversation != null) return onSelectConversation!(archiveKey);
    return RemoteSnapshot(
      archiveKey: archiveKey,
      accessScope: RemoteAccessScope.all,
      title: '切换后的会话',
      revision: 3,
      messages: const [],
      phase: 'idle',
    );
  }

  @override
  Stream<RemoteSseEvent> openEvents(RemoteCredentials creds) =>
      sseController.stream;

  List<RemoteQuoteItem> lastQuotes = const [];
  List<String> lastReferences = const [];
  int inspectDeleteCount = 0;
  int deleteCount = 0;
  int setMemoryModeCount = 0;
  int updateModelConfigCount = 0;
  int fetchMediaCount = 0;
  int openMediaCount = 0;
  String? lastMemoryMode;
  String? lastProviderId;
  String? lastModelId;
  String? lastReasoningEffort;
  int? lastContextWindow;
  RemoteDeleteInspectInfo? inspectDeleteResult;
  RemoteSnapshot? snapshot;
  RemoteSnapshot? Function(String archiveKey, bool deleteWorkspace)? onDeleteConversation;
  RemoteSnapshot? Function(String archiveKey, String mode)? onSetMemoryMode;
  RemoteSnapshot? Function({
    String? providerId,
    String? modelId,
    String? reasoningEffort,
    int? contextWindow,
  })? onUpdateModelConfig;

  @override
  Future<String?> sendMessage({
    required RemoteCredentials creds,
    String? archiveKey,
    required String operationId,
    required String prompt,
    List<RemoteQuoteItem> quotes = const [],
    List<String> references = const [],
  }) async {
    sendCount += 1;
    lastPrompt = prompt;
    lastArchiveKey = archiveKey ?? creds.archiveKey;
    lastQuotes = List<RemoteQuoteItem>.from(quotes);
    lastReferences = List<String>.from(references);
    if (onSendMessage != null) return onSendMessage!(operationId, prompt);
    return 'run-1';
  }

  @override
  Future<RemoteDeleteInspectInfo> inspectConversationDelete({
    required RemoteCredentials creds,
    required String archiveKey,
  }) async {
    inspectDeleteCount += 1;
    return inspectDeleteResult ??
        RemoteDeleteInspectInfo(
          archiveKey: archiveKey,
          title: '待删对话',
          messageCount: 3,
          folderIsolated: true,
          folderExists: true,
          fileCount: 2,
          totalBytes: 2048,
        );
  }

  @override
  Future<RemoteSnapshot?> deleteConversation({
    required RemoteCredentials creds,
    required String archiveKey,
    required bool deleteWorkspace,
    required String operationId,
  }) async {
    deleteCount += 1;
    if (onDeleteConversation != null) {
      return onDeleteConversation!(archiveKey, deleteWorkspace);
    }
    return snapshot ?? const RemoteSnapshot(
      archiveKey: 'conv_A',
      revision: 1,
      messages: [],
      phase: 'idle',
    );
  }

  @override
  Future<RemoteSnapshot?> setMemoryMode({
    required RemoteCredentials creds,
    required String archiveKey,
    required String mode,
    required String operationId,
  }) async {
    setMemoryModeCount += 1;
    lastMemoryMode = mode;
    if (onSetMemoryMode != null) {
      return onSetMemoryMode!(archiveKey, mode);
    }
    return snapshot ?? const RemoteSnapshot(
      archiveKey: 'conv_A',
      revision: 1,
      messages: [],
      phase: 'idle',
    );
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
    updateModelConfigCount += 1;
    lastProviderId = providerId;
    lastModelId = modelId;
    lastReasoningEffort = reasoningEffort;
    lastContextWindow = contextWindow;
    if (onUpdateModelConfig != null) {
      return onUpdateModelConfig!(
        providerId: providerId,
        modelId: modelId,
        reasoningEffort: reasoningEffort,
        contextWindow: contextWindow,
      );
    }
    return snapshot ?? const RemoteSnapshot(
      archiveKey: 'conv_A',
      revision: 1,
      messages: [],
      phase: 'idle',
    );
  }

  @override
  Future<List<int>> fetchWorkspaceMediaBytes({
    required RemoteCredentials creds,
    required String archiveKey,
    required String relativePath,
  }) async {
    fetchMediaCount += 1;
    return const [137, 80, 78, 71];
  }

  @override
  Future<File> downloadWorkspaceMediaToFile({
    required RemoteCredentials creds,
    required String archiveKey,
    required String relativePath,
    required File destinationFile,
  }) async {
    fetchMediaCount += 1;
    destinationFile.parent.createSync(recursive: true);
    destinationFile.writeAsBytesSync(const [0, 0, 0, 24]);
    return destinationFile;
  }

  @override
  Future<void> openMediaOnDesktop({
    required RemoteCredentials creds,
    required String archiveKey,
    required String relativePath,
    required String operationId,
  }) async {
    openMediaCount += 1;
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
    answerCount += 1;
    lastArchiveKey = archiveKey ?? creds.archiveKey;
    lastSubmittedAnswers = answers;
    lastSkipped = skipped;
    if (onSubmitAnswers != null) await onSubmitAnswers!();
  }

  @override
  Future<void> cancelRun({
    required RemoteCredentials creds,
    String? archiveKey,
    required String runId,
    required String operationId,
  }) async {
    cancelCount += 1;
    lastArchiveKey = archiveKey ?? creds.archiveKey;
  }

  @override
  Future<RemoteAppUpdateInfo> fetchAppUpdate(RemoteCredentials creds) async {
    fetchAppUpdateCount += 1;
    if (onFetchAppUpdate != null) return onFetchAppUpdate!();
    return const RemoteAppUpdateInfo(available: false);
  }

  @override
  Future<File> downloadAppUpdateApk({
    required RemoteCredentials creds,
    required File destinationFile,
    required String expectedSha256,
    void Function(int receivedBytes, int totalBytes)? onProgress,
  }) async {
    downloadAppUpdateCount += 1;
    if (onDownloadAppUpdateApk != null) {
      return onDownloadAppUpdateApk!(destinationFile, expectedSha256, onProgress);
    }
    destinationFile.parent.createSync(recursive: true);
    destinationFile.writeAsBytesSync(const [1, 2, 3, 4]);
    onProgress?.call(4, 4);
    return destinationFile;
  }
}

class FakeRemoteApkInstaller implements RemoteApkInstaller {
  InstalledAppInfo installedInfo;
  bool canInstall;
  String installResultStatus;
  int installCalls = 0;
  String? lastInstalledPath;
  bool? lastPreferSession;

  FakeRemoteApkInstaller({
    required this.installedInfo,
    this.canInstall = true,
    this.installResultStatus = 'session_committed',
  });

  @override
  Future<InstalledAppInfo> getInstalledAppInfo() async => installedInfo;

  @override
  Future<bool> canRequestPackageInstalls() async => canInstall;

  @override
  Future<void> openInstallPermissionSettings() async {}

  @override
  Future<ApkInstallLaunchResult> installApk(
    String filePath, {
    bool preferSession = true,
  }) async {
    installCalls += 1;
    lastInstalledPath = filePath;
    lastPreferSession = preferSession;
    return ApkInstallLaunchResult(
      status: canInstall ? installResultStatus : 'permission_required',
    );
  }
}

void main() {
  test('PairingQrPayload enforces HTTPS and rejects embedded query tokens', () {
    final ok = PairingQrPayload.parse(
      '{"v":1,"url":"https://my-pc.tail123.ts.net:8443/v1","code":"c-1"}',
    );
    expect(ok.version, 1);
    expect(ok.url, 'https://my-pc.tail123.ts.net:8443/v1');
    expect(ok.code, 'c-1');

    expect(
      () => PairingQrPayload.parse(
        '{"v":1,"url":"http://192.168.1.10:8443/v1","code":"c-1"}',
      ),
      throwsFormatException,
    );
    expect(
      () => PairingQrPayload.parse(
        '{"v":1,"url":"https://my-pc.ts.net:8443/v1?token=leak","code":"c-1"}',
      ),
      throwsFormatException,
    );
    expect(
      () => PairingQrPayload.parse(
        '{"v":2,"url":"https://my-pc.ts.net:8443/v1","code":"c-1"}',
      ),
      throwsFormatException,
    );
  });

  test('computeRemoteConfirmCode matches desktop SHA-256 vector', () {
    expect(
      computeRemoteConfirmCode('abc-123456', '猫猫糕 Android'),
      '333548',
    );
  });

  test('A04: streaming live sequence 甲 -> 甲乙 -> 空 -> 丙 -> final 丙 merges cleanly and ignores stale revisions', () async {
    final transport = FakeRemoteTransport();
    final store = InMemoryRemoteCredentialStore();
    await store.save(transport.pairResult);
    transport.onFetchState = (_) => const RemoteSnapshot(
          archiveKey: 'conversation-a',
          revision: 1,
          messages: [
            RemoteMessage(id: 'u1', role: 'user', text: 'hello', time: 1),
          ],
          phase: 'thinking',
          runId: 'run-1',
        );

    final ctrl = RemoteController(transport: transport, credentialStore: store);
    await ctrl.initialize();
    expect(ctrl.uiState, RemoteUiState.running);

    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 2, 'archiveKey': 'conversation-a', 'runId': 'run-1', 'text': '甲'},
    ));
    await Future<void>.delayed(Duration.zero);
    expect(ctrl.liveAnswer, '甲');
    expect(ctrl.displayMessages.last.text, '甲');
    expect(ctrl.displayMessages.last.isLiveDraft, true);

    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 3, 'archiveKey': 'conversation-a', 'runId': 'run-1', 'text': '甲乙'},
    ));
    // Stale revision 2 must be ignored!
    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 2, 'archiveKey': 'conversation-a', 'runId': 'run-1', 'text': '旧甲'},
    ));
    await Future<void>.delayed(Duration.zero);
    expect(ctrl.liveAnswer, '甲乙');

    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 4, 'archiveKey': 'conversation-a', 'runId': 'run-1', 'text': ''},
    ));
    await Future<void>.delayed(Duration.zero);
    expect(ctrl.liveAnswer, '');
    expect(ctrl.displayMessages.length, 1);

    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 5, 'archiveKey': 'conversation-a', 'runId': 'run-1', 'text': '丙'},
    ));
    await Future<void>.delayed(Duration.zero);
    expect(ctrl.liveAnswer, '丙');

    transport.sseController.add(const RemoteSseEvent(
      event: 'message',
      data: {
        'revision': 6,
        'archiveKey': 'conversation-a',
        'message': {'id': 'a1', 'role': 'assistant', 'text': '丙', 'time': 2},
      },
    ));
    transport.sseController.add(const RemoteSseEvent(
      event: 'phase',
      data: {'revision': 7, 'archiveKey': 'conversation-a', 'phase': 'completed', 'runId': null},
    ));
    await Future<void>.delayed(Duration.zero);

    expect(ctrl.liveAnswer, '');
    expect(ctrl.uiState, RemoteUiState.synced);
    expect(ctrl.messages.map((m) => m.text).toList(), ['hello', '丙']);

    // Revision gap (7 -> 10) triggers full resync
    transport.sseController.add(const RemoteSseEvent(
      event: 'phase',
      data: {'revision': 10, 'archiveKey': 'conversation-a', 'phase': 'idle'},
    ));
    await Future<void>.delayed(const Duration(milliseconds: 10));
    expect(transport.fetchCount, greaterThanOrEqualTo(2));

    ctrl.dispose();
  });

  test('A06: timeout on send triggers resync without duplicate resend; dispose never cancels desktop task', () async {
    final transport = FakeRemoteTransport();
    final store = InMemoryRemoteCredentialStore();
    await store.save(transport.pairResult);
    transport.onSendMessage = (_, __) async => throw TimeoutException('slow');

    final ctrl = RemoteController(transport: transport, credentialStore: store);
    await ctrl.initialize();
    final initialFetch = transport.fetchCount;

    await ctrl.sendMessage('测试续聊');
    expect(transport.sendCount, 1);
    expect(transport.fetchCount, initialFetch + 1);
    expect(ctrl.infoBanner, contains('未自动重复发送'));

    ctrl.dispose();
    expect(transport.cancelCount, 0);
  });

  test('A05/A09: stale question 409 refreshes state; paused & revoked wipe sensitive memory and credentials', () async {
    final transport = FakeRemoteTransport();
    final store = InMemoryRemoteCredentialStore();
    await store.save(transport.pairResult);
    transport.onFetchState = (_) => const RemoteSnapshot(
          archiveKey: 'conversation-a',
          revision: 1,
          messages: [RemoteMessage(id: 'u1', role: 'user', text: 'secret', time: 1)],
          phase: 'question',
          runId: 'run-1',
          pendingQuestion: RemotePendingQuestion(
            requestId: 'req-1',
            questions: [
              RemoteQuestion(
                id: 'q1',
                question: '选择',
                options: [RemoteQuestionOption(label: 'A')],
              ),
            ],
          ),
        );
    transport.onSubmitAnswers = () async => throw const RemoteApiException(
          statusCode: 409,
          code: 'QUESTION_STALE',
          message: 'stale',
        );

    final ctrl = RemoteController(transport: transport, credentialStore: store);
    await ctrl.initialize();
    expect(ctrl.uiState, RemoteUiState.awaitingAnswer);

    await ctrl.submitAnswers(
      const [RemoteAnswerItem(id: 'q1', selected: ['A'])],
      skipped: false,
    );
    expect(transport.fetchCount, 2);

    transport.sseController.add(const RemoteSseEvent(
      event: 'paused',
      data: {'revision': 2, 'reason': 'switched_conversation'},
    ));
    await Future<void>.delayed(Duration.zero);
    expect(ctrl.uiState, RemoteUiState.paused);

    // Revoked wipes both credentials and in-memory messages
    transport.onFetchState = (_) => throw const RemoteApiException(
          statusCode: 401,
          code: 'TOKEN_REVOKED',
          message: 'revoked',
        );
    await ctrl.resyncNow();
    expect(ctrl.uiState, RemoteUiState.revoked);
    expect(ctrl.messages, isEmpty);
    expect(await store.load(), isNull);
    expect(() => ctrl.dispose(), returnsNormally);
    expect(transport.cancelCount, 0);
  });

  test('HttpRemoteTransport blocks HTTP redirects without forwarding Bearer token', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((req) async {
      req.response.statusCode = 302;
      req.response.headers.set('location', 'https://evil.example.com/steal');
      await req.response.close();
    });

    final transport = HttpRemoteTransport(allowLoopbackHttp: true);
    addTearDown(transport.dispose);
    final creds = RemoteCredentials(
      baseUrl: 'http://127.0.0.1:${server.port}/v1',
      token: 'secret-token',
      deviceId: 'd1',
      archiveKey: 'conversation-a',
      deviceName: 'Pixel',
    );

    expect(
      () => transport.fetchState(creds),
      throwsA(
        isA<RemoteApiException>()
            .having((e) => e.code, 'code', 'REDIRECT_BLOCKED'),
      ),
    );
  });

  test('Full access mode supports listing, switching conversations, creating new conversation, and scoped send', () async {
    final transport = FakeRemoteTransport();
    final store = InMemoryRemoteCredentialStore();
    await store.save(
      transport.pairResult.copyWith(accessScope: RemoteAccessScope.all),
    );

    transport.onFetchState = (_) => const RemoteSnapshot(
          archiveKey: 'conv-a',
          accessScope: RemoteAccessScope.all,
          title: '会话 A 标题',
          revision: 1,
          messages: [RemoteMessage(id: 'm1', role: 'user', text: 'hello A', time: 1)],
          phase: 'idle',
          conversations: [
            RemoteConversationSummary(id: 'conv-a', title: '会话 A 标题', messageCount: 1, active: true),
            RemoteConversationSummary(id: 'conv-b', title: '会话 B 标题', messageCount: 3),
          ],
        );

    transport.onSelectConversation = (key) async => RemoteSnapshot(
          archiveKey: key,
          accessScope: RemoteAccessScope.all,
          title: '会话 B 标题',
          revision: 5,
          messages: const [RemoteMessage(id: 'm2', role: 'user', text: 'hello B', time: 2)],
          phase: 'idle',
          conversations: const [
            RemoteConversationSummary(id: 'conv-a', title: '会话 A 标题', messageCount: 1),
            RemoteConversationSummary(id: 'conv-b', title: '会话 B 标题', messageCount: 3, active: true),
          ],
        );

    final ctrl = RemoteController(transport: transport, credentialStore: store);
    await ctrl.initialize();

    expect(ctrl.hasFullConversationAccess, true);
    expect(ctrl.currentArchiveKey, 'conv-a');
    expect(ctrl.conversations.length, 2);

    await ctrl.selectConversation('conv-b');
    expect(ctrl.currentArchiveKey, 'conv-b');
    expect(ctrl.messages.single.text, 'hello B');

    await ctrl.sendMessage('继续 B');
    expect(transport.lastArchiveKey, 'conv-b');

    await ctrl.createNewConversation();
    expect(transport.newConversationCount, 1);
    expect(ctrl.currentArchiveKey, 'conversation-new');
    expect(ctrl.currentTitle, '新对话');

    ctrl.dispose();
  });

  test('One-click APK update detects same-version rebuild via SHA-256, verifies stream download, handles permission resume, and rejects tampered hash', () async {
    final tempDir = await Directory.systemTemp.createTemp('catcake_updater_test_');
    addTearDown(() async {
      if (await tempDir.exists()) await tempDir.delete(recursive: true);
    });

    final apkBytes = 'FAKE_MULTI_ABI_APK_PAYLOAD_FOR_HASH_CHECK'.codeUnits;
    final apkSha = sha256.convert(apkBytes).toString();

    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    var serveCorrupted = false;
    server.listen((req) async {
      if (req.uri.path == '/v1/app-update') {
        req.response.headers.contentType = ContentType.json;
        req.response.write(
          '{"available":true,"variant":"release","fileName":"app-release.apk","sizeBytes":${apkBytes.length},"sha256":"$apkSha","updatedAt":1700000000,"versionName":"3.2.1","versionCode":33}',
        );
        await req.response.close();
      } else if (req.uri.path == '/v1/app-update/apk') {
        req.response.headers.set('content-type', 'application/vnd.android.package-archive');
        final payload = serveCorrupted ? 'TAMPERED_BYTES'.codeUnits : apkBytes;
        req.response.contentLength = payload.length;
        req.response.add(payload);
        await req.response.close();
      } else {
        req.response.statusCode = 404;
        await req.response.close();
      }
    });

    final httpTransport = HttpRemoteTransport(allowLoopbackHttp: true);
    addTearDown(httpTransport.dispose);
    final creds = RemoteCredentials(
      baseUrl: 'http://127.0.0.1:${server.port}/v1',
      token: 'tok-upd',
      deviceId: 'd-upd',
      archiveKey: 'conv-a',
      deviceName: 'Phone',
    );

    // 1) Corrupted download rejected by HttpRemoteTransport SHA-256 check
    serveCorrupted = true;
    await expectLater(
      () => httpTransport.downloadAppUpdateApk(
        creds: creds,
        destinationFile: File('${tempDir.path}/bad.apk'),
        expectedSha256: apkSha,
      ),
      throwsA(
        isA<RemoteApiException>().having((e) => e.code, 'code', 'APK_HASH_MISMATCH'),
      ),
    );
    expect(File('${tempDir.path}/bad.apk').existsSync(), false);

    // 2) Valid download + controller update flow with permission pause & auto-resume
    serveCorrupted = false;
    final store = InMemoryRemoteCredentialStore();
    await store.save(creds);

    final transport = FakeRemoteTransport();
    transport.onFetchAppUpdate = () => httpTransport.fetchAppUpdate(creds);
    transport.onDownloadAppUpdateApk = (dest, expected, onProg) =>
        httpTransport.downloadAppUpdateApk(
          creds: creds,
          destinationFile: dest,
          expectedSha256: expected,
          onProgress: onProg,
        );

    final installer = FakeRemoteApkInstaller(
      installedInfo: InstalledAppInfo(
        versionName: '3.2.1',
        versionCode: 33,
        installedSha256: '00000000oldsha',
        updateDir: tempDir.path,
      ),
      canInstall: false,
    );

    final ctrl = RemoteController(
      transport: transport,
      credentialStore: store,
      apkInstaller: installer,
    );
    await ctrl.initialize();
    await ctrl.checkAppUpdate();
    expect(ctrl.hasUpdateAvailable, true);

    // First click triggers download + asks for install permission
    await ctrl.startOneClickUpdate();
    expect(installer.installCalls, 1);
    expect(ctrl.awaitingInstallPermission, true);
    expect(ctrl.hasReadyDownloadedApk, true);
    expect(File(installer.lastInstalledPath!).readAsBytesSync(), apkBytes);

    // Returning from Settings with permission granted automatically resumes install without re-downloading!
    installer.canInstall = true;
    await ctrl.handleAppResumed();
    expect(installer.installCalls, 2);
    expect(transport.downloadAppUpdateCount, 1);
    expect(ctrl.awaitingInstallPermission, false);

    ctrl.dispose();
  });

  test('telemetry 0.5s SSE heartbeat, quotes/refs, memory mode, model config, and deleteConversation', () async {
    final transport = FakeRemoteTransport();
    final store = InMemoryRemoteCredentialStore();
    const creds = RemoteCredentials(
      baseUrl: 'https://pc.tail.ts.net:8443/v1',
      token: 'tok-all',
      deviceId: 'dev-all',
      archiveKey: 'conv_A',
      deviceName: 'Pixel',
      accessScope: RemoteAccessScope.all,
    );
    await store.save(creds);

    transport.onFetchState = (_) => const RemoteSnapshot(
      archiveKey: 'conv_A',
      accessScope: RemoteAccessScope.all,
      title: '会话 A',
      revision: 10,
      messages: [],
      phase: 'running',
      runId: 'run-a',
      memoryMode: 'write',
      modelConfig: RemoteModelConfig(
        name: 'qwen4-35B-A3B_basalt_mvfp4',
        locality: 'local',
        phase: 'ready',
        providerId: 'qwen4-local',
        modelId: 'qwen4-local',
        reasoningEffort: 'high',
        contextWindow: 131072,
        availableModels: [
          RemoteModelOption(
            providerId: 'qwen4-local',
            modelId: 'qwen4-local',
            displayName: 'qwen4-35B-A3B_basalt_mvfp4',
          ),
        ],
      ),
      conversations: [
        RemoteConversationSummary(id: 'conv_A', title: '会话 A', updatedAt: 200),
        RemoteConversationSummary(id: 'conv_B', title: '会话 B', updatedAt: 100),
      ],
    );

    final ctrl = RemoteController(transport: transport, credentialStore: store);
    await ctrl.initialize();
    await Future<void>.delayed(Duration.zero);

    expect(ctrl.hasFullConversationAccess, true);
    expect(ctrl.memoryMode, 'write');
    expect(ctrl.modelConfig?.reasoningEffort, 'high');

    // Simulate 0.5s telemetry SSE heartbeat (does not disrupt revision monotonic sequence)
    transport.sseController.add(
      const RemoteSseEvent(
        event: 'telemetry',
        data: {
          'archiveKey': 'conv_A',
          'phase': 'streaming',
          'runId': 'run-a',
          'liveThinking': '正在推导第 2 步',
          'telemetry': {
            'engineState': 'generating',
            'tps': 42.6,
            'avgTps': 39.4,
            'contextTokens': 16384,
            'contextWindow': 131072,
            'step': 2,
          },
        },
      ),
    );
    await Future<void>.delayed(Duration.zero);

    expect(ctrl.telemetry.tps, closeTo(42.6, 0.01));
    expect(ctrl.telemetry.contextTokens, 16384);
    expect(ctrl.telemetry.engineState, 'generating');
    expect(ctrl.liveThinking, '正在推导第 2 步');
    expect(ctrl.lastRevision, 10);

    // Quotes & conversation references submitted and cleared cleanly
    ctrl.addQuote(const RemoteQuoteItem(text: '引用一段正文', role: 'assistant', messageId: 'm1'));
    ctrl.addReferenceConversation(
      const RemoteConversationSummary(id: 'conv_B', title: '会话 B', updatedAt: 100),
    );
    expect(ctrl.pendingQuotes.length, 1);
    expect(ctrl.pendingReferences.length, 1);
    await ctrl.sendMessage('结合以上引用继续分析');
    expect(transport.lastQuotes.length, 1);
    expect(transport.lastQuotes.first.text, '引用一段正文');
    expect(transport.lastReferences, ['conv_B']);
    expect(ctrl.pendingQuotes, isEmpty);
    expect(ctrl.pendingReferences, isEmpty);

    // Memory mode & model config updates apply returned snapshot
    transport.onSetMemoryMode = (archiveKey, mode) => RemoteSnapshot(
          archiveKey: archiveKey,
          accessScope: RemoteAccessScope.all,
          title: '会话 A',
          revision: 11,
          messages: const [],
          phase: 'idle',
          memoryMode: mode,
        );
    await ctrl.setMemoryMode('read');
    expect(transport.lastMemoryMode, 'read');
    expect(ctrl.memoryMode, 'read');

    transport.onUpdateModelConfig = ({providerId, modelId, reasoningEffort, contextWindow}) =>
        RemoteSnapshot(
          archiveKey: 'conv_A',
          accessScope: RemoteAccessScope.all,
          title: '会话 A',
          revision: 12,
          messages: const [],
          phase: 'idle',
          modelConfig: RemoteModelConfig(
            providerId: providerId ?? 'qwen4-local',
            modelId: modelId ?? 'qwen4-local',
            reasoningEffort: reasoningEffort ?? 'medium',
            contextWindow: contextWindow ?? 65536,
          ),
        );
    await ctrl.updateModelConfig(reasoningEffort: 'medium', contextWindow: 65536);
    expect(transport.lastReasoningEffort, 'medium');
    expect(transport.lastContextWindow, 65536);
    expect(ctrl.modelConfig?.contextWindow, 65536);

    // Delete conversation updates state
    transport.onDeleteConversation = (archiveKey, deleteWorkspace) => const RemoteSnapshot(
          archiveKey: 'conv_B',
          accessScope: RemoteAccessScope.all,
          title: '会话 B',
          revision: 13,
          messages: [],
          phase: 'idle',
        );
    final deleted = await ctrl.deleteConversation('conv_A', deleteWorkspace: true);
    expect(deleted, true);
    expect(transport.deleteCount, 1);
    expect(ctrl.currentArchiveKey, 'conv_B');

    ctrl.dispose();
  });

  test('Direct IP/URL + credential login, catcake-cred parsing, and auto-reconnect on 503 restart', () async {
    expect(
      normalizeRemoteBaseUrl('my-pc.tailxxxx.ts.net'),
      'https://my-pc.tailxxxx.ts.net:8443/v1',
    );
    expect(
      normalizeRemoteBaseUrl('100.64.1.22:8443'),
      'https://100.64.1.22:8443/v1',
    );

    final bundleJson = jsonEncode({
      'v': 1,
      'url': 'https://my-pc.tailxxxx.ts.net:8443/v1',
      'ip': '100.64.1.22',
      'deviceId': 'dev-direct-1',
      'deviceName': 'OnePlus',
      'token': 'tok-direct-secret',
      'accessScope': 'all',
    });
    final credUri = 'catcake-cred://${base64Url.encode(utf8.encode(bundleJson)).replaceAll('=', '')}';
    final parsed = DirectCredentialPayload.parse(credUri);
    expect(parsed.baseUrl, 'https://my-pc.tailxxxx.ts.net:8443/v1');
    expect(parsed.token, 'tok-direct-secret');
    expect(parsed.tailscaleIp, '100.64.1.22');
    expect(parsed.accessScope, RemoteAccessScope.all);

    final transport = FakeRemoteTransport();
    final store = InMemoryRemoteCredentialStore();
    transport.onFetchState = (fetchNum) {
      if (fetchNum == 2) {
        throw const RemoteApiException(
          statusCode: 503,
          code: 'HOST_UNAVAILABLE',
          message: 'restarting',
        );
      }
      return const RemoteSnapshot(
        archiveKey: 'conv_restarted',
        accessScope: RemoteAccessScope.all,
        title: '重启后对话',
        revision: 2,
        messages: [],
        phase: 'idle',
        conversations: [
          RemoteConversationSummary(id: 'conv_restarted', title: '重启后对话', updatedAt: 200),
          RemoteConversationSummary(id: 'conv_old', title: '历史话题', updatedAt: 100),
        ],
      );
    };

    final ctrl = RemoteController(transport: transport, credentialStore: store);
    final ok = await ctrl.connectWithCredentialString(credUri);
    expect(ok, true);
    expect(ctrl.uiState, RemoteUiState.synced);
    expect(ctrl.currentArchiveKey, 'conv_restarted');
    expect(ctrl.conversations.length, 2);

    // Saved in store so subsequent restarts skip QR
    final saved = await store.load();
    expect(saved?.token, 'tok-direct-secret');

    // Simulate desktop mid-restart 503: keeps credentials & transitions to disconnected (NOT revoked!)
    await ctrl.resyncNow();
    expect(ctrl.uiState, RemoteUiState.disconnected);
    expect(await store.load(), isNotNull);

    // Desktop comes back online -> resync recovers cleanly with same credential
    await ctrl.resyncNow();
    expect(ctrl.uiState, RemoteUiState.synced);
    expect(ctrl.currentTitle, '重启后对话');

    ctrl.dispose();
  });
}
