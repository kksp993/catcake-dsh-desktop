import 'dart:async';
import 'dart:io';

import 'package:cat_pet_mobile/pages/main_scaffold.dart';
import 'package:cat_pet_mobile/remote/remote_computer_tab.dart';
import 'package:cat_pet_mobile/remote/remote_controller.dart';
import 'package:cat_pet_mobile/remote/remote_models.dart';
import 'package:cat_pet_mobile/remote/remote_question_card.dart';
import 'package:cat_pet_mobile/remote/remote_storage.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'remote_controller_test.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({'renderMode': '2d'});
  });

  testWidgets('MainScaffold shows 电脑 tab on Android without Supabase login and hides it on non-Android', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: MainScaffold(
          showComputerTabOverride: true,
          petPageOverride: Center(child: Text('StubPet')),
        ),
      ),
    );
    expect(find.text('电脑'), findsOneWidget);
    expect(find.text('猫猫糕'), findsOneWidget);

    await tester.tap(find.text('电脑'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('电脑助手'), findsOneWidget);
    expect(find.text('未配对'), findsOneWidget);

    await tester.pumpWidget(
      const MaterialApp(
        home: MainScaffold(
          showComputerTabOverride: false,
          petPageOverride: Center(child: Text('StubPet')),
        ),
      ),
    );
    await tester.pump();
    expect(find.text('电脑'), findsNothing);
    expect(find.text('猫猫糕'), findsOneWidget);
  });

  testWidgets('RemoteComputerTab covers all 9 UI states, approval banner, and tool privacy', (tester) async {
    final transport = FakeRemoteTransport();
    final store = InMemoryRemoteCredentialStore();
    final ctrl = RemoteController(transport: transport, credentialStore: store);

    await tester.pumpWidget(
      MaterialApp(
        home: RemoteComputerTab(controller: ctrl),
      ),
    );

    // 1. unpaired
    await ctrl.initialize();
    await tester.pumpAndSettle();
    expect(find.text('未配对'), findsOneWidget);

    // 2. awaitingConfirmation
    final pairCompleter = Completer<RemoteCredentials>();
    final pairTransport = _BlockingPairTransport(pairCompleter.future);
    final pairCtrl = RemoteController(
      transport: pairTransport,
      credentialStore: InMemoryRemoteCredentialStore(),
    );
    await tester.pumpWidget(
      MaterialApp(home: RemoteComputerTab(key: const ValueKey('pair'), controller: pairCtrl)),
    );
    unawaited(pairCtrl.pairWithQr(
      const PairingQrPayload(
        version: 1,
        url: 'https://host.ts.net:8443/v1',
        code: 'abc-123456',
      ),
      deviceName: '猫猫糕 Android',
    ));
    await tester.pump();
    expect(find.text('等待电脑确认'), findsWidgets);
    expect(find.text('333548'), findsOneWidget);
    pairCompleter.completeError(
      const RemoteApiException(statusCode: 403, code: 'PAIR_REJECTED', message: 'rejected'),
    );
    await tester.pumpAndSettle();
    pairCtrl.dispose();

    // 3. connecting
    final connectCompleter = Completer<RemoteSnapshot>();
    final connTransport = _BlockingFetchTransport(connectCompleter.future);
    final connStore = InMemoryRemoteCredentialStore();
    await connStore.save(transport.pairResult);
    final connCtrl = RemoteController(transport: connTransport, credentialStore: connStore);
    await tester.pumpWidget(
      MaterialApp(home: RemoteComputerTab(key: const ValueKey('conn'), controller: connCtrl)),
    );
    unawaited(connCtrl.initialize());
    await tester.pump();
    await tester.pump();
    expect(find.text('正在连接'), findsOneWidget);
    connectCompleter.completeError(Exception('cancel'));
    await tester.pumpAndSettle();
    connCtrl.dispose();

    // 3..9 via FakeRemoteTransport
    await store.save(transport.pairResult);
    transport.onFetchState = (_) => const RemoteSnapshot(
          archiveKey: 'conversation-a',
          revision: 1,
          messages: [
            RemoteMessage(id: 'u1', role: 'user', text: '测试问题', time: 1),
            RemoteMessage(id: 't1', role: 'tool', tool: 'web_search', status: 'running', time: 2),
            RemoteMessage(id: 'a1', role: 'assistant', text: '历史回复', time: 3),
          ],
          phase: 'thinking',
          runId: 'run-9',
          desktopApprovalPending: true,
        );

    final ctrl2 = RemoteController(transport: transport, credentialStore: store);
    await tester.pumpWidget(
      MaterialApp(home: RemoteComputerTab(key: const ValueKey('run'), controller: ctrl2)),
    );
    await ctrl2.initialize();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('请在电脑确认'), findsOneWidget);
    expect(find.textContaining('web_search · running'), findsOneWidget);
    expect(find.text('停止任务'), findsOneWidget);

    // Stream sequence in UI: 甲 -> 甲乙 -> 空 -> 丙 -> final 丙
    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 2, 'archiveKey': 'conversation-a', 'runId': 'run-9', 'text': '甲'},
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('甲'), findsOneWidget);
    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 3, 'archiveKey': 'conversation-a', 'runId': 'run-9', 'text': '甲乙'},
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('甲乙'), findsOneWidget);
    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 4, 'archiveKey': 'conversation-a', 'runId': 'run-9', 'text': ''},
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('甲乙'), findsNothing);
    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 5, 'archiveKey': 'conversation-a', 'runId': 'run-9', 'text': '丙'},
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('丙'), findsOneWidget);
    transport.sseController.add(const RemoteSseEvent(
      event: 'message',
      data: {
        'revision': 6,
        'message': {'id': 'a2', 'role': 'assistant', 'text': '最终丙', 'time': 6},
      },
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('最终丙'), findsOneWidget);
    expect(find.text('丙'), findsNothing);

    // waiting answer
    transport.sseController.add(const RemoteSseEvent(
      event: 'question',
      data: {
        'revision': 7,
        'pendingQuestion': {
          'requestId': 'req-ui-1',
          'questions': [
            {
              'id': 'q1',
              'header': '确认',
              'question': '继续吗？',
              'multiSelect': false,
              'options': [{'label': '是'}, {'label': '否'}],
            },
          ],
        },
      },
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('等待回答'), findsOneWidget);
    expect(find.text('模型向你提问'), findsOneWidget);

    // paused
    transport.sseController.add(const RemoteSseEvent(
      event: 'paused',
      data: {'revision': 8, 'reason': 'switched_conversation'},
    ));
    await tester.pumpAndSettle();
    expect(find.text('共享暂停'), findsOneWidget);

    // disconnected
    transport.onFetchState = (_) => throw Exception('offline');
    await ctrl2.connect();
    await tester.pump();
    expect(find.text('网络中断'), findsOneWidget);

    // revoked
    transport.onFetchState = (_) => throw const RemoteApiException(
          statusCode: 401,
          code: 'TOKEN_REVOKED',
          message: 'revoked',
        );
    await ctrl2.resyncNow();
    await tester.pumpAndSettle();
    expect(find.text('已撤销'), findsOneWidget);

    ctrl.dispose();
    ctrl2.dispose();
  });

  testWidgets('RemoteComputerTab preserves scroll position when scrolled up reading history', (tester) async {
    final transport = FakeRemoteTransport();
    final store = InMemoryRemoteCredentialStore();
    await store.save(transport.pairResult);
    final manyMessages = List.generate(
      30,
      (i) => RemoteMessage(
        id: 'm-$i',
        role: i.isEven ? 'user' : 'assistant',
        text: '历史消息 #$i\n${'内容 ' * 8}',
        time: i + 1,
      ),
    );
    transport.onFetchState = (_) => RemoteSnapshot(
          archiveKey: 'conversation-a',
          revision: 1,
          messages: manyMessages,
          phase: 'thinking',
          runId: 'run-scroll',
        );

    final ctrl = RemoteController(transport: transport, credentialStore: store);
    await tester.pumpWidget(
      MaterialApp(home: RemoteComputerTab(key: const ValueKey('scroll'), controller: ctrl)),
    );
    await ctrl.initialize();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    final scrollable = tester.state<ScrollableState>(find.byType(Scrollable).first);
    scrollable.position.jumpTo(0);
    await tester.pump();
    final offsetBefore = scrollable.position.pixels;

    transport.sseController.add(const RemoteSseEvent(
      event: 'live',
      data: {'revision': 2, 'archiveKey': 'conversation-a', 'runId': 'run-scroll', 'text': '新流式回复'},
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    expect(scrollable.position.pixels, offsetBefore);
    ctrl.dispose();
  });

  testWidgets('RemoteQuestionCard supports single/multi/custom/skip', (tester) async {
    List<RemoteAnswerItem>? submitted;
    bool? skippedFlag;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: RemoteQuestionCard(
            pendingQuestion: const RemotePendingQuestion(
              requestId: 'rq-1',
              questions: [
                RemoteQuestion(
                  id: 'q1',
                  question: '单选',
                  multiSelect: false,
                  options: [RemoteQuestionOption(label: '甲'), RemoteQuestionOption(label: '乙')],
                ),
                RemoteQuestion(
                  id: 'q2',
                  question: '多选',
                  multiSelect: true,
                  options: [RemoteQuestionOption(label: 'X'), RemoteQuestionOption(label: 'Y')],
                ),
              ],
            ),
            submitting: false,
            onSubmit: (answers, skipped) async {
              submitted = answers;
              skippedFlag = skipped;
            },
          ),
        ),
      ),
    );

    await tester.tap(find.text('甲'));
    await tester.tap(find.text('X'));
    await tester.tap(find.text('Y'));
    await tester.tap(find.text('提交回答'));
    await tester.pump();

    expect(skippedFlag, false);
    expect(submitted![0].selected, ['甲']);
    expect(submitted![1].selected, ['X', 'Y']);

    await tester.tap(find.text('跳过'));
    await tester.pump();
    expect(skippedFlag, true);
    expect(submitted, isEmpty);
  });

  testWidgets('RemoteComputerTab exposes conversation switcher and new-chat in full access mode', (tester) async {
    final transport = FakeRemoteTransport();
    final store = InMemoryRemoteCredentialStore();
    await store.save(transport.pairResult.copyWith(accessScope: RemoteAccessScope.all));

    transport.onFetchState = (_) => const RemoteSnapshot(
          archiveKey: 'conv-a',
          accessScope: RemoteAccessScope.all,
          title: '工作会话 A',
          revision: 1,
          messages: [RemoteMessage(id: 'u1', role: 'user', text: 'A 的消息', time: 1)],
          phase: 'idle',
          conversations: [
            RemoteConversationSummary(id: 'conv-a', title: '工作会话 A', messageCount: 1, active: true),
            RemoteConversationSummary(id: 'conv-b', title: '历史会话 B', messageCount: 4),
          ],
        );
    transport.onFetchConversations = () async => const [
          RemoteConversationSummary(id: 'conv-a', title: '工作会话 A', messageCount: 1, active: true),
          RemoteConversationSummary(id: 'conv-b', title: '历史会话 B', messageCount: 4),
        ];
    transport.onSelectConversation = (key) async => RemoteSnapshot(
          archiveKey: key,
          accessScope: RemoteAccessScope.all,
          title: '历史会话 B',
          revision: 2,
          messages: const [RemoteMessage(id: 'u2', role: 'user', text: 'B 的消息', time: 2)],
          phase: 'idle',
          conversations: const [
            RemoteConversationSummary(id: 'conv-a', title: '工作会话 A', messageCount: 1),
            RemoteConversationSummary(id: 'conv-b', title: '历史会话 B', messageCount: 4, active: true),
          ],
        );

    final ctrl = RemoteController(transport: transport, credentialStore: store);
    await tester.pumpWidget(
      MaterialApp(home: RemoteComputerTab(key: const ValueKey('all-scope'), controller: ctrl)),
    );
    await ctrl.initialize();
    await tester.pumpAndSettle();

    expect(find.byTooltip('全部会话'), findsOneWidget);
    expect(find.byTooltip('新建对话'), findsOneWidget);
    expect(find.text('A 的消息'), findsOneWidget);

    await tester.tap(find.byTooltip('全部会话'));
    await tester.pumpAndSettle();
    expect(find.text('全部电脑会话'), findsOneWidget);
    expect(find.text('历史会话 B'), findsOneWidget);

    await tester.tap(find.text('历史会话 B'));
    await tester.pumpAndSettle();
    expect(find.text('B 的消息'), findsOneWidget);

    await tester.tap(find.byTooltip('新建对话'));
    await tester.pumpAndSettle();
    expect(transport.newConversationCount, 1);
    expect(ctrl.currentArchiveKey, 'conversation-new');

    ctrl.dispose();
  });

  testWidgets('RemoteComputerTab renders 一键更新 banner and triggers download+install from banner and sheet', (tester) async {
    final tempDir = Directory.systemTemp.createTempSync('catcake_ui_upd_');
    addTearDown(() {
      if (tempDir.existsSync()) tempDir.deleteSync(recursive: true);
    });

    final transport = FakeRemoteTransport();
    transport.onFetchAppUpdate = () async => const RemoteAppUpdateInfo(
          available: true,
          variant: 'release',
          fileName: 'app-release.apk',
          sizeBytes: 90648292,
          sha256: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
          updatedAt: 1700000000,
          versionName: '3.2.1',
          versionCode: 33,
        );
    final installer = FakeRemoteApkInstaller(
      installedInfo: InstalledAppInfo(
        versionName: '3.2.1',
        versionCode: 33,
        installedSha256: '11111111old',
        updateDir: tempDir.path,
      ),
    );

    final store = InMemoryRemoteCredentialStore();
    await store.save(transport.pairResult);

    final ctrl = RemoteController(
      transport: transport,
      credentialStore: store,
      apkInstaller: installer,
    );

    await tester.pumpWidget(
      MaterialApp(home: RemoteComputerTab(controller: ctrl)),
    );
    await ctrl.initialize();
    await tester.pumpAndSettle();

    expect(find.text('一键更新'), findsOneWidget);
    expect(find.textContaining('发现电脑端新安装包'), findsOneWidget);

    await tester.tap(find.text('一键更新'));
    await tester.pumpAndSettle();

    expect(transport.downloadAppUpdateCount, 1);
    expect(installer.installCalls, 1);
    expect(find.textContaining('自动重启应用'), findsOneWidget);

    // Open update bottom sheet and verify details
    await tester.tap(find.byTooltip('一键更新'));
    await tester.pumpAndSettle();
    expect(find.text('内网一键更新（Tailscale）'), findsOneWidget);
    expect(find.textContaining('app-release.apk'), findsOneWidget);
    expect(find.text('使用系统安装器打开（兼容模式）'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
    ctrl.dispose();
  });
}

class _BlockingPairTransport extends FakeRemoteTransport {
  final Future<RemoteCredentials> future;
  _BlockingPairTransport(this.future);

  @override
  Future<RemoteCredentials> pair({
    required String baseUrl,
    required String code,
    required String deviceName,
  }) =>
      future;
}

class _BlockingFetchTransport extends FakeRemoteTransport {
  final Future<RemoteSnapshot> future;
  _BlockingFetchTransport(this.future);

  @override
  Future<RemoteSnapshot> fetchState(RemoteCredentials creds) => future;
}
