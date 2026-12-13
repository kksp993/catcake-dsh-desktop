import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_chat_core/flutter_chat_core.dart';
import 'package:flutter_chat_ui/flutter_chat_ui.dart';

import 'remote_client.dart';
import 'remote_controller.dart';
import 'remote_models.dart';
import 'remote_qr_scanner_page.dart';
import 'remote_question_card.dart';
import 'remote_storage.dart';

class RemoteComputerTab extends StatefulWidget {
  final RemoteController? controller;
  final bool allowLoopbackHttp;

  const RemoteComputerTab({
    super.key,
    this.controller,
    this.allowLoopbackHttp = false,
  });

  @override
  State<RemoteComputerTab> createState() => _RemoteComputerTabState();
}

class _RemoteComputerTabState extends State<RemoteComputerTab>
    with WidgetsBindingObserver {
  static const _phoneAuthorId = 'catcake_phone_user';
  static const _desktopAuthorId = 'catcake_desktop_ai';

  late RemoteController _controller;
  late bool _ownsController;
  late final InMemoryChatController _chatController;
  final ScrollController _scrollController = ScrollController();
  final TextEditingController _inputController = TextEditingController();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _chatController = InMemoryChatController();
    if (widget.controller != null) {
      _controller = widget.controller!;
      _ownsController = false;
    } else {
      _controller = RemoteController(
        transport: HttpRemoteTransport(allowLoopbackHttp: widget.allowLoopbackHttp),
        credentialStore: SecureRemoteCredentialStore(),
      );
      _ownsController = true;
      unawaited(_controller.initialize());
    }
    _controller.addListener(_onControllerChanged);
    _syncChatController();
  }

  @override
  void didUpdateWidget(covariant RemoteComputerTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.controller != null && widget.controller != _controller) {
      _controller.removeListener(_onControllerChanged);
      if (_ownsController) {
        _controller.dispose();
      }
      _controller = widget.controller!;
      _ownsController = false;
      _controller.addListener(_onControllerChanged);
      _syncChatController();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_controller.handleAppResumed());
    }
  }

  void _onControllerChanged() {
    _syncChatController();
    if (mounted) setState(() {});
  }

  Message _toChatMessage(RemoteMessage m) {
    final createdAt = m.time > 0
        ? DateTime.fromMillisecondsSinceEpoch(m.time, isUtc: true)
        : DateTime.now().toUtc();
    if (m.role == 'user') {
      return TextMessage(
        id: m.id,
        authorId: _phoneAuthorId,
        createdAt: createdAt,
        text: m.text,
      );
    }
    if (m.role == 'assistant') {
      return TextMessage(
        id: m.id,
        authorId: _desktopAuthorId,
        createdAt: createdAt,
        text: m.text,
        metadata: m.isLiveDraft ? const {'liveDraft': true} : null,
      );
    }
    return CustomMessage(
      id: m.id,
      authorId: _desktopAuthorId,
      createdAt: createdAt,
      metadata: {
        'role': m.role,
        'text': m.text,
        'tool': m.tool,
        'status': m.status,
      },
    );
  }

  void _syncChatController() {
    final desired = _controller.displayMessages.map(_toChatMessage).toList();
    final current = List<Message>.from(_chatController.messages);

    // Flyer Chat's ChatMessageInternal only listens to update operations when
    // IDs already exist; setMessages removes+reinserts the same ValueKey and
    // can keep stale text state during rapid live-answer streaming.
    if (current.length == desired.length &&
        _sameIds(current, desired, current.length)) {
      for (var i = 0; i < current.length; i++) {
        if (current[i] != desired[i]) {
          unawaited(_chatController.updateMessage(current[i], desired[i]));
        }
      }
      return;
    }

    if (desired.length == current.length + 1 &&
        _sameIds(current, desired, current.length)) {
      for (var i = 0; i < current.length; i++) {
        if (current[i] != desired[i]) {
          unawaited(_chatController.updateMessage(current[i], desired[i]));
        }
      }
      unawaited(_chatController.insertMessage(desired.last, animated: false));
      return;
    }

    if (current.length == desired.length + 1 &&
        _sameIds(current, desired, desired.length)) {
      unawaited(_chatController.removeMessage(current.last, animated: false));
      for (var i = 0; i < desired.length; i++) {
        if (current[i] != desired[i]) {
          unawaited(_chatController.updateMessage(current[i], desired[i]));
        }
      }
      return;
    }

    if (current.isNotEmpty &&
        current.last.id == '__live_draft__' &&
        desired.length >= current.length - 1 &&
        _sameIds(current, desired, current.length - 1)) {
      unawaited(_chatController.removeMessage(current.last, animated: false));
      for (var i = 0; i < current.length - 1; i++) {
        if (current[i] != desired[i]) {
          unawaited(_chatController.updateMessage(current[i], desired[i]));
        }
      }
      for (var i = current.length - 1; i < desired.length; i++) {
        unawaited(_chatController.insertMessage(desired[i], animated: false));
      }
      return;
    }

    unawaited(_chatController.setMessages(desired, animated: false));
  }

  bool _sameIds(List<Message> a, List<Message> b, int count) {
    for (var i = 0; i < count; i++) {
      if (a[i].id != b[i].id) return false;
    }
    return true;
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _controller.removeListener(_onControllerChanged);
    if (_ownsController) {
      _controller.dispose();
    }
    _chatController.dispose();
    _scrollController.dispose();
    _inputController.dispose();
    super.dispose();
  }

  Future<void> _startPairingFlow() async {
    final payload = await Navigator.of(context).push<PairingQrPayload>(
      MaterialPageRoute(
        builder: (_) => RemoteQrScannerPage(
          allowLoopbackHttp: widget.allowLoopbackHttp,
        ),
      ),
    );
    if (payload == null || !mounted) return;
    await _controller.pairWithQr(
      payload,
      deviceName: '猫猫糕 Android',
    );
  }

  Future<void> _sendPrompt() async {
    final text = _inputController.text.trim();
    if (text.isEmpty) return;
    _inputController.clear();
    await _controller.sendMessage(text);
  }

  Future<void> _openConversationsSheet() async {
    if (!_controller.hasFullConversationAccess || !mounted) return;
    unawaited(_controller.refreshConversations());
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) {
        return AnimatedBuilder(
          animation: _controller,
          builder: (ctx, _) {
            final scheme = Theme.of(ctx).colorScheme;
            final list = _controller.conversations;
            return SafeArea(
              child: ConstrainedBox(
                constraints: BoxConstraints(
                  maxHeight: MediaQuery.of(ctx).size.height * 0.72,
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 4, 12, 8),
                      child: Row(
                        children: [
                          Text(
                            '全部电脑会话',
                            style: Theme.of(ctx).textTheme.titleMedium,
                          ),
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                            decoration: BoxDecoration(
                              color: scheme.primaryContainer,
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(
                              '完全访问',
                              style: Theme.of(ctx).textTheme.labelSmall?.copyWith(
                                color: scheme.onPrimaryContainer,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                          const Spacer(),
                          IconButton(
                            tooltip: '刷新列表',
                            onPressed: _controller.isSwitchingConversation
                                ? null
                                : () => _controller.refreshConversations(),
                            icon: const Icon(Icons.refresh),
                          ),
                          FilledButton.icon(
                            onPressed: _controller.isSwitchingConversation
                                ? null
                                : () async {
                                    Navigator.pop(ctx);
                                    await _controller.createNewConversation();
                                  },
                            icon: const Icon(Icons.add, size: 18),
                            label: const Text('新建对话'),
                          ),
                        ],
                      ),
                    ),
                    const Divider(height: 1),
                    if (list.isEmpty)
                      const Padding(
                        padding: EdgeInsets.all(24),
                        child: Text('暂无可选会话，点击右上角「新建对话」开始。'),
                      )
                    else
                      Flexible(
                        child: ListView.separated(
                          shrinkWrap: true,
                          itemCount: list.length,
                          separatorBuilder: (_, __) => const Divider(height: 1),
                          itemBuilder: (_, index) {
                            final item = list[index];
                            final isCurrent = item.id == _controller.currentArchiveKey;
                            final statusTags = <String>[
                              '${item.messageCount} 条消息',
                              if (item.running) '执行中',
                              if (item.waitingQuestion) '待回答',
                              if (isCurrent) '当前',
                            ];
                            return ListTile(
                              selected: isCurrent,
                              leading: Icon(
                                isCurrent ? Icons.chat_bubble : Icons.chat_bubble_outline,
                                color: isCurrent ? scheme.primary : scheme.onSurfaceVariant,
                              ),
                              title: Text(
                                item.title,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                              subtitle: Text(statusTags.join(' · ')),
                              onTap: _controller.isSwitchingConversation
                                  ? null
                                  : () async {
                                      Navigator.pop(ctx);
                                      await _controller.selectConversation(item.id);
                                    },
                            );
                          },
                        ),
                      ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  Future<void> _openAppUpdateSheet() async {
    if (_controller.credentials == null || !mounted) return;
    unawaited(_controller.checkAppUpdate(silent: true));
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) {
        return AnimatedBuilder(
          animation: _controller,
          builder: (ctx, _) {
            final theme = Theme.of(ctx);
            final scheme = theme.colorScheme;
            final remote = _controller.remoteUpdateInfo;
            final installed = _controller.installedAppInfo;
            final sizeMb = remote != null && remote.sizeBytes > 0
                ? (remote.sizeBytes / (1024 * 1024)).toStringAsFixed(1)
                : '--';
            final shortRemoteSha = remote != null && remote.sha256.length >= 8
                ? remote.sha256.substring(0, 8).toUpperCase()
                : '--';
            final shortInstalledSha =
                installed != null && installed.installedSha256.length >= 8
                    ? installed.installedSha256.substring(0, 8).toUpperCase()
                    : '--';
            final pct = (_controller.updateProgress * 100).round().clamp(0, 100);

            return SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Icon(Icons.system_update_alt, color: scheme.primary),
                        const SizedBox(width: 8),
                        Text(
                          '内网一键更新（Tailscale）',
                          style: theme.textTheme.titleMedium?.copyWith(
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const Spacer(),
                        IconButton(
                          tooltip: '刷新检测',
                          onPressed: _controller.isCheckingUpdate || _controller.isUpdatingApp
                              ? null
                              : () => _controller.checkAppUpdate(),
                          icon: _controller.isCheckingUpdate
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(strokeWidth: 2),
                                )
                              : const Icon(Icons.refresh),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: scheme.surfaceContainerHighest,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            installed != null && installed.versionName.isNotEmpty
                                ? '当前已安装：v${installed.versionName}+${installed.versionCode}（$shortInstalledSha）'
                                : '当前已安装：读取中…',
                            style: theme.textTheme.bodySmall,
                          ),
                          const SizedBox(height: 6),
                          if (remote == null)
                            Text(
                              _controller.isCheckingUpdate
                                  ? '正在向电脑查询最新构建产物…'
                                  : '尚未获取电脑端 APK 信息，点击右上角刷新检测。',
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: scheme.onSurfaceVariant,
                              ),
                            )
                          else if (!remote.available)
                            Text(
                              '电脑端未检测到可分发的 APK 构建产物（需先在电脑构建 app-release.apk 或 app-debug.apk）。',
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: scheme.error,
                              ),
                            )
                          else ...[
                            Text(
                              '电脑端可用：${remote.fileName} · v${remote.versionName}+${remote.versionCode} · $sizeMb MB（$shortRemoteSha）',
                              style: theme.textTheme.bodySmall?.copyWith(
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              _controller.hasUpdateAvailable
                                  ? '状态：发现新构建，建议点击下方「一键更新」传输并覆盖安装。'
                                  : '状态：当前与电脑端构建一致（如刚重构安装器可重新传输安装）。',
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: _controller.hasUpdateAvailable
                                    ? scheme.primary
                                    : scheme.onSurfaceVariant,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                    if (_controller.isUpdatingApp) ...[
                      const SizedBox(height: 12),
                      LinearProgressIndicator(
                        value: _controller.updateTotalBytes > 0
                            ? _controller.updateProgress
                            : null,
                      ),
                      const SizedBox(height: 6),
                      Text(
                        '正在通过 Tailscale HTTPS 传输并校验 SHA-256（$pct%）…',
                        style: theme.textTheme.labelSmall,
                      ),
                    ],
                    const SizedBox(height: 14),
                    FilledButton.icon(
                      onPressed: _controller.isUpdatingApp || (remote != null && !remote.available)
                          ? null
                          : () async {
                              if (_controller.awaitingInstallPermission &&
                                  _controller.hasReadyDownloadedApk) {
                                await _controller.installDownloadedApk();
                              } else {
                                await _controller.startOneClickUpdate(
                                  forceRedownload: !_controller.hasUpdateAvailable,
                                );
                              }
                            },
                      icon: const Icon(Icons.download_for_offline_outlined),
                      label: Text(
                        _controller.isUpdatingApp
                            ? '正在传输更新包…'
                            : (_controller.awaitingInstallPermission &&
                                    _controller.hasReadyDownloadedApk
                                ? '继续安装已校验更新包'
                                : (_controller.hasUpdateAvailable
                                    ? '一键更新（自动传输并重启）'
                                    : '重新传输并覆盖安装')),
                      ),
                    ),
                    if (_controller.hasReadyDownloadedApk && !_controller.isUpdatingApp) ...[
                      const SizedBox(height: 8),
                      OutlinedButton.icon(
                        onPressed: () =>
                            _controller.installDownloadedApk(preferSession: false),
                        icon: const Icon(Icons.open_in_new),
                        label: const Text('使用系统安装器打开（兼容模式）'),
                      ),
                    ],
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  Future<void> _confirmUnpair() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('断开并清除授权？'),
        content: const Text('将清除本机保存的桌面设备凭证并清空当前内存中的对话内容。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('断开'),
          ),
        ],
      ),
    );
    if (ok == true) {
      await _controller.unpair();
    }
  }

  ({String label, Color bg, Color fg, IconData icon}) _statusChipMeta(
    ColorScheme scheme,
  ) {
    switch (_controller.uiState) {
      case RemoteUiState.unpaired:
        return (
          label: '未配对',
          bg: scheme.surfaceContainerHighest,
          fg: scheme.onSurfaceVariant,
          icon: Icons.link_off,
        );
      case RemoteUiState.awaitingConfirmation:
        return (
          label: '等待电脑确认',
          bg: scheme.tertiaryContainer,
          fg: scheme.onTertiaryContainer,
          icon: Icons.verified_user_outlined,
        );
      case RemoteUiState.connecting:
        return (
          label: '正在连接',
          bg: scheme.secondaryContainer,
          fg: scheme.onSecondaryContainer,
          icon: Icons.sync,
        );
      case RemoteUiState.synced:
        return (
          label: '已同步',
          bg: scheme.primaryContainer,
          fg: scheme.onPrimaryContainer,
          icon: Icons.check_circle_outline,
        );
      case RemoteUiState.running:
        return (
          label: _controller.desktopApprovalPending ? '请在电脑确认' : '执行中',
          bg: _controller.desktopApprovalPending
              ? scheme.tertiaryContainer
              : scheme.primaryContainer,
          fg: _controller.desktopApprovalPending
              ? scheme.onTertiaryContainer
              : scheme.onPrimaryContainer,
          icon: _controller.desktopApprovalPending
              ? Icons.security_outlined
              : Icons.bolt,
        );
      case RemoteUiState.awaitingAnswer:
        return (
          label: '等待回答',
          bg: scheme.tertiaryContainer,
          fg: scheme.onTertiaryContainer,
          icon: Icons.help_outline,
        );
      case RemoteUiState.disconnected:
        return (
          label: '网络中断',
          bg: scheme.errorContainer,
          fg: scheme.onErrorContainer,
          icon: Icons.wifi_off,
        );
      case RemoteUiState.paused:
        return (
          label: '共享暂停',
          bg: scheme.tertiaryContainer,
          fg: scheme.onTertiaryContainer,
          icon: Icons.pause_circle_outline,
        );
      case RemoteUiState.revoked:
        return (
          label: '已撤销',
          bg: scheme.errorContainer,
          fg: scheme.onErrorContainer,
          icon: Icons.block,
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final chip = _statusChipMeta(scheme);
    final state = _controller.uiState;

    return Scaffold(
      appBar: AppBar(
        title: Row(
          children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(8),
              child: Image.asset(
                'assets/cakes/cake01.webp',
                width: 28,
                height: 28,
                errorBuilder: (ctx, err, stack) => const Icon(Icons.cruelty_free, size: 24),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: InkWell(
                borderRadius: BorderRadius.circular(8),
                onTap: _controller.hasFullConversationAccess &&
                        _controller.credentials != null &&
                        state != RemoteUiState.unpaired &&
                        state != RemoteUiState.revoked
                    ? _openConversationsSheet
                    : null,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text(
                      '电脑助手',
                      overflow: TextOverflow.ellipsis,
                    ),
                    if (_controller.credentials != null &&
                        state != RemoteUiState.unpaired &&
                        state != RemoteUiState.revoked &&
                        (_controller.currentTitle.isNotEmpty || _controller.hasFullConversationAccess))
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Flexible(
                            child: Text(
                              _controller.currentTitle.isNotEmpty
                                  ? _controller.currentTitle
                                  : '全部会话',
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: scheme.onSurfaceVariant,
                              ),
                            ),
                          ),
                          if (_controller.hasFullConversationAccess)
                            Icon(
                              Icons.arrow_drop_down,
                              size: 16,
                              color: scheme.onSurfaceVariant,
                            ),
                        ],
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
        actions: [
          Semantics(
            label: '连接状态：${chip.label}',
            child: Container(
              margin: const EdgeInsets.only(right: 8),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: chip.bg,
                borderRadius: BorderRadius.circular(999),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(chip.icon, size: 14, color: chip.fg),
                  const SizedBox(width: 4),
                  Text(
                    chip.label,
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: chip.fg,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (_controller.credentials != null &&
              state != RemoteUiState.unpaired &&
              state != RemoteUiState.revoked) ...[
            if (_controller.hasFullConversationAccess) ...[
              IconButton(
                tooltip: '全部会话',
                icon: const Icon(Icons.forum_outlined),
                onPressed: _controller.isSwitchingConversation ? null : _openConversationsSheet,
              ),
              IconButton(
                tooltip: '新建对话',
                icon: const Icon(Icons.add_comment_outlined),
                onPressed: _controller.isSwitchingConversation
                    ? null
                    : () => _controller.createNewConversation(),
              ),
            ],
            IconButton(
              tooltip: '一键更新',
              icon: Badge(
                isLabelVisible: _controller.hasUpdateAvailable,
                child: const Icon(Icons.system_update_alt),
              ),
              onPressed: _controller.isUpdatingApp ? null : _openAppUpdateSheet,
            ),
            IconButton(
              tooltip: '刷新同步',
              icon: const Icon(Icons.refresh),
              onPressed: () => _controller.resyncNow(),
            ),
            IconButton(
              tooltip: '断开连接',
              icon: const Icon(Icons.link_off),
              onPressed: _confirmUnpair,
            ),
          ],
        ],
      ),
      body: Column(
        children: [
          if (_controller.desktopApprovalPending)
            Semantics(
              label: '请在电脑确认敏感授权',
              child: MaterialBanner(
                backgroundColor: scheme.tertiaryContainer,
                leading: Icon(Icons.security, color: scheme.onTertiaryContainer),
                content: Text(
                  '桌面端正在请求人工审批敏感工具或本地执行，请在电脑确认（手机端不可绕过审批）。',
                  style: TextStyle(color: scheme.onTertiaryContainer),
                ),
                actions: const [SizedBox.shrink()],
              ),
            ),
          if (_controller.errorBanner != null)
            _BannerCard(
              color: scheme.errorContainer,
              textColor: scheme.onErrorContainer,
              icon: Icons.error_outline,
              text: _controller.errorBanner!,
            ),
          if (_controller.infoBanner != null)
            _BannerCard(
              color: scheme.secondaryContainer,
              textColor: scheme.onSecondaryContainer,
              icon: Icons.info_outline,
              text: _controller.infoBanner!,
            ),
          if (_controller.credentials != null &&
              state != RemoteUiState.unpaired &&
              state != RemoteUiState.revoked &&
              (_controller.hasUpdateAvailable ||
                  _controller.isUpdatingApp ||
                  _controller.awaitingInstallPermission))
            _AppUpdateBanner(
              remote: _controller.remoteUpdateInfo,
              isUpdating: _controller.isUpdatingApp,
              progress: _controller.updateProgress,
              totalBytes: _controller.updateTotalBytes,
              awaitingPermission: _controller.awaitingInstallPermission,
              onTrigger: () {
                if (_controller.awaitingInstallPermission &&
                    _controller.hasReadyDownloadedApk) {
                  unawaited(_controller.installDownloadedApk());
                } else {
                  unawaited(_controller.startOneClickUpdate());
                }
              },
              onOpenDetails: _openAppUpdateSheet,
            ),
          if (_controller.truncated &&
              (state == RemoteUiState.synced ||
                  state == RemoteUiState.running ||
                  state == RemoteUiState.awaitingAnswer))
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                '仅显示共享会话的最近消息（最多 50 条）',
                style: theme.textTheme.labelSmall?.copyWith(
                  color: scheme.onSurfaceVariant,
                ),
              ),
            ),
          Expanded(
            child: _buildBodyForState(context, theme, scheme, state),
          ),
          if (_controller.pendingQuestion != null &&
              state == RemoteUiState.awaitingAnswer)
            RemoteQuestionCard(
              pendingQuestion: _controller.pendingQuestion!,
              submitting: _controller.isSubmittingAnswer,
              onSubmit: (answers, skipped) =>
                  _controller.submitAnswers(answers, skipped: skipped),
            ),
          if (_shouldShowComposer(state)) _buildComposer(theme, scheme, state),
        ],
      ),
    );
  }

  bool _shouldShowComposer(RemoteUiState state) {
    return state == RemoteUiState.synced ||
        state == RemoteUiState.running ||
        state == RemoteUiState.awaitingAnswer ||
        state == RemoteUiState.disconnected;
  }

  Widget _buildBodyForState(
    BuildContext context,
    ThemeData theme,
    ColorScheme scheme,
    RemoteUiState state,
  ) {
    if (state == RemoteUiState.unpaired) {
      return _StateActionCard(
        icon: Icons.qr_code_scanner,
        title: '尚未连接到 Windows 猫猫糕',
        subtitle:
            '请在电脑端「设置 → 连接手机」开启共享单一会话，然后扫码完成配对。手机指令可间接调用电脑端工具，确认码一致后再在电脑授权。',
        primaryLabel: '扫码配对',
        onPrimary: _startPairingFlow,
      );
    }

    if (state == RemoteUiState.awaitingConfirmation) {
      return _StateActionCard(
        icon: Icons.verified_user_outlined,
        title: '等待电脑确认',
        subtitle:
            '请在 Windows 猫猫糕弹出的配对确认卡片中核对 6 位确认码一致后点击「确认授权」。\n设备名：${_controller.pendingDeviceName}',
        badgeText: _controller.confirmCode,
        secondaryLabel: '取消配对',
        onSecondary: _controller.unpair,
      );
    }

    if (state == RemoteUiState.connecting && _controller.messages.isEmpty) {
      return const Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            CircularProgressIndicator(),
            SizedBox(height: 12),
            Text('正在连接电脑会话…'),
          ],
        ),
      );
    }

    if (state == RemoteUiState.paused) {
      return _StateActionCard(
        icon: Icons.pause_circle_outline,
        title: '共享已暂停',
        subtitle:
            '电脑端已切换到其他对话，已暂停同步与续聊权限以保护未共享会话隐私。请回到电脑原会话并点击「恢复共享」后刷新。',
        primaryLabel: '检查恢复状态',
        onPrimary: () => _controller.resyncNow(),
        secondaryLabel: '重新扫码配对',
        onSecondary: () async {
          await _controller.unpair();
          if (mounted) await _startPairingFlow();
        },
      );
    }

    if (state == RemoteUiState.revoked) {
      return _StateActionCard(
        icon: Icons.block,
        title: '设备授权已撤销',
        subtitle:
            '电脑端已撤销本设备、关闭共享或删除共享会话，本机凭证与内存中的 AI 消息已立即清空。',
        primaryLabel: '重新扫码配对',
        onPrimary: () async {
          await _controller.unpair();
          if (mounted) await _startPairingFlow();
        },
      );
    }

    if (_controller.displayMessages.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(
            state == RemoteUiState.disconnected
                ? '网络中断，正在自动重连…'
                : '已连接电脑共享会话。在下方输入消息即可续聊，锁屏或退出本页不会取消电脑端任务。',
            textAlign: TextAlign.center,
            style: theme.textTheme.bodyMedium?.copyWith(
              color: scheme.onSurfaceVariant,
            ),
          ),
        ),
      );
    }

    return Chat(
      currentUserId: _phoneAuthorId,
      resolveUser: (id) async => User(
        id: id,
        name: id == _phoneAuthorId ? '手机' : '猫猫糕电脑',
      ),
      chatController: _chatController,
      backgroundColor: scheme.surface,
      theme: ChatTheme(
        colors: ChatColors(
          primary: scheme.primary,
          onPrimary: scheme.onPrimary,
          surface: scheme.surface,
          onSurface: scheme.onSurface,
          surfaceContainer: scheme.surfaceContainerHighest,
          surfaceContainerLow: scheme.surfaceContainerLow,
          surfaceContainerHigh: scheme.surfaceContainerHigh,
        ),
        typography: ChatTypography.standard(fontFamily: 'AppFont'),
        shape: const BorderRadius.all(Radius.circular(12)),
      ),
      builders: Builders(
        composerBuilder: (_) => const SizedBox.shrink(),
        chatAnimatedListBuilder: (ctx, itemBuilder) => ChatAnimatedList(
          itemBuilder: itemBuilder,
          scrollController: _scrollController,
          shouldScrollToEndWhenAtBottom: true,
          shouldScrollToEndWhenSendingMessage: true,
          bottomPadding: 12,
          handleSafeArea: false,
        ),
        customMessageBuilder: (ctx, message, index, {required isSentByMe, groupStatus}) {
          final meta = message.metadata ?? const <String, dynamic>{};
          final role = meta['role'] as String? ?? 'tool';
          if (role == 'tool') {
            final tool = meta['tool'] as String? ?? 'tool';
            final status = meta['status'] as String? ?? 'completed';
            final isRunning = status == 'running';
            return Container(
              margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: scheme.surfaceContainerHighest,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(
                  color: isRunning
                      ? scheme.primary.withValues(alpha: 0.6)
                      : scheme.outlineVariant,
                ),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    isRunning ? Icons.hourglass_top : Icons.build_circle_outlined,
                    size: 15,
                    color: isRunning ? scheme.primary : scheme.onSurfaceVariant,
                  ),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      '$tool · $status',
                      style: theme.textTheme.labelMedium?.copyWith(
                        color: scheme.onSurfaceVariant,
                      ),
                    ),
                  ),
                ],
              ),
            );
          }
          return Container(
            margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: scheme.errorContainer,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Text(
              meta['text'] as String? ?? '执行出错',
              style: TextStyle(color: scheme.onErrorContainer),
            ),
          );
        },
      ),
    );
  }

  Widget _buildComposer(ThemeData theme, ColorScheme scheme, RemoteUiState state) {
    final canSend = state == RemoteUiState.synced &&
        !_controller.hasActiveRun &&
        !_controller.isSendingMessage &&
        !_controller.isSwitchingConversation;
    return SafeArea(
      top: false,
      child: Container(
        padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
        decoration: BoxDecoration(
          color: scheme.surface,
          border: Border(top: BorderSide(color: scheme.outlineVariant)),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_controller.hasActiveRun)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Row(
                  children: [
                    const SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _controller.desktopApprovalPending
                            ? '请在电脑确认敏感工具授权…'
                            : '电脑端正在执行任务（阶段：${_controller.phase}）',
                        style: theme.textTheme.labelMedium,
                      ),
                    ),
                    Semantics(
                      button: true,
                      label: '停止任务',
                      child: FilledButton.tonalIcon(
                        onPressed: _controller.isCancelling
                            ? null
                            : () => _controller.cancelRun(),
                        icon: const Icon(Icons.stop_circle_outlined, size: 18),
                        label: Text(_controller.isCancelling ? '停止中…' : '停止任务'),
                      ),
                    ),
                  ],
                ),
              ),
            if (state == RemoteUiState.disconnected)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Row(
                  children: [
                    Icon(Icons.wifi_off, size: 16, color: scheme.error),
                    const SizedBox(width: 6),
                    const Expanded(
                      child: Text('网络已断开，正在重连（电脑端任务不会取消）'),
                    ),
                    TextButton(
                      onPressed: () => _controller.resyncNow(),
                      child: const Text('立即重连'),
                    ),
                  ],
                ),
              ),
            Row(
              children: [
                Expanded(
                  child: Semantics(
                    textField: true,
                    label: '电脑续聊输入框',
                    child: TextField(
                      controller: _inputController,
                      enabled: canSend,
                      minLines: 1,
                      maxLines: 4,
                      textInputAction: TextInputAction.send,
                      onSubmitted: canSend ? (_) => _sendPrompt() : null,
                      decoration: InputDecoration(
                        isDense: true,
                        hintText: canSend
                            ? '向电脑当前会话发消息…'
                            : (_controller.hasActiveRun
                                ? '电脑任务执行中…'
                                : '当前状态暂不可发送'),
                        border: const OutlineInputBorder(),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Semantics(
                  button: true,
                  label: '发送消息到电脑',
                  child: FilledButton(
                    onPressed: canSend ? _sendPrompt : null,
                    child: Text(_controller.isSendingMessage ? '发送中' : '发送'),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _AppUpdateBanner extends StatelessWidget {
  final RemoteAppUpdateInfo? remote;
  final bool isUpdating;
  final double progress;
  final int totalBytes;
  final bool awaitingPermission;
  final VoidCallback onTrigger;
  final VoidCallback onOpenDetails;

  const _AppUpdateBanner({
    required this.remote,
    required this.isUpdating,
    required this.progress,
    required this.totalBytes,
    required this.awaitingPermission,
    required this.onTrigger,
    required this.onOpenDetails,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final info = remote;
    final sizeMb = info != null && info.sizeBytes > 0
        ? '${(info.sizeBytes / (1024 * 1024)).toStringAsFixed(1)} MB'
        : '';
    final pct = (progress * 100).round().clamp(0, 100);
    final versionText = info != null && info.versionName.isNotEmpty
        ? 'v${info.versionName}+${info.versionCode}'
        : '';
    final title = isUpdating
        ? '正在下载内网更新包 ($pct%)…'
        : (awaitingPermission
            ? '更新包已就绪，授权后可继续安装'
            : '发现电脑端新安装包 ${[versionText, sizeMb].where((s) => s.isNotEmpty).join(' · ')}');

    return Material(
      color: scheme.primaryContainer,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(Icons.system_update_alt, size: 18, color: scheme.onPrimaryContainer),
                const SizedBox(width: 8),
                Expanded(
                  child: InkWell(
                    onTap: onOpenDetails,
                    child: Text(
                      title,
                      style: theme.textTheme.labelLarge?.copyWith(
                        color: scheme.onPrimaryContainer,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ),
                FilledButton(
                  onPressed: isUpdating ? null : onTrigger,
                  child: Text(
                    isUpdating
                        ? '传输中'
                        : (awaitingPermission ? '继续安装' : '一键更新'),
                  ),
                ),
              ],
            ),
            if (isUpdating) ...[
              const SizedBox(height: 6),
              LinearProgressIndicator(
                value: totalBytes > 0 ? progress : null,
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _BannerCard extends StatelessWidget {
  final Color color;
  final Color textColor;
  final IconData icon;
  final String text;

  const _BannerCard({
    required this.color,
    required this.textColor,
    required this.icon,
    required this.text,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      color: color,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      child: Row(
        children: [
          Icon(icon, size: 18, color: textColor),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: TextStyle(color: textColor, fontSize: 13),
            ),
          ),
        ],
      ),
    );
  }
}

class _StateActionCard extends StatelessWidget {
  final IconData icon;
  final String title;
  final String subtitle;
  final String? badgeText;
  final String? primaryLabel;
  final VoidCallback? onPrimary;
  final String? secondaryLabel;
  final VoidCallback? onSecondary;

  const _StateActionCard({
    required this.icon,
    required this.title,
    required this.subtitle,
    this.badgeText,
    this.primaryLabel,
    this.onPrimary,
    this.secondaryLabel,
    this.onSecondary,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 380),
          child: Card(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(icon, size: 44, color: scheme.primary),
                  const SizedBox(height: 12),
                  Text(
                    title,
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                    textAlign: TextAlign.center,
                  ),
                  if (badgeText != null && badgeText!.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 8,
                      ),
                      decoration: BoxDecoration(
                        color: scheme.primaryContainer,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Text(
                        badgeText!,
                        style: theme.textTheme.headlineSmall?.copyWith(
                          color: scheme.onPrimaryContainer,
                          fontWeight: FontWeight.w800,
                          letterSpacing: 4,
                        ),
                      ),
                    ),
                  ],
                  const SizedBox(height: 10),
                  Text(
                    subtitle,
                    style: theme.textTheme.bodyMedium?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 18),
                  if (primaryLabel != null && onPrimary != null)
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        onPressed: onPrimary,
                        child: Text(primaryLabel!),
                      ),
                    ),
                  if (secondaryLabel != null && onSecondary != null) ...[
                    const SizedBox(height: 8),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        onPressed: onSecondary,
                        child: Text(secondaryLabel!),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
