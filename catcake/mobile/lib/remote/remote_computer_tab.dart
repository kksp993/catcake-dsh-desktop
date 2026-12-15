import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_chat_core/flutter_chat_core.dart';
import 'package:flutter_chat_ui/flutter_chat_ui.dart';

import 'remote_client.dart';
import 'remote_controller.dart';
import 'remote_markdown.dart';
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
  final TextEditingController _addressController = TextEditingController();
  final TextEditingController _tokenController = TextEditingController();
  bool _obscureToken = true;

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

  List<Message> _buildChatMessages(List<RemoteMessage> display) {
    final result = <Message>[];
    var i = 0;
    while (i < display.length) {
      final m = display[i];
      if (m.role == 'tool') {
        final group = <RemoteMessage>[m];
        while (i + 1 < display.length && display[i + 1].role == 'tool') {
          i += 1;
          group.add(display[i]);
        }
        final sig = group.map((g) => '${g.id}:${g.status}:${g.durationMs}').join(',');
        result.add(
          CustomMessage(
            id: 'toolgrp_${group.first.id}',
            authorId: _desktopAuthorId,
            createdAt: group.first.time > 0
                ? DateTime.fromMillisecondsSinceEpoch(group.first.time, isUtc: true)
                : DateTime.now().toUtc(),
            metadata: {
              'kind': 'tool_group',
              'sig': sig,
              'steps': group,
              'isActive': _controller.hasActiveRun &&
                  i == display.length - 1 &&
                  (_controller.phase == 'tool' ||
                      group.any((s) => s.status == 'running')),
            },
          ),
        );
        i += 1;
        continue;
      }

      final createdAt = m.time > 0
          ? DateTime.fromMillisecondsSinceEpoch(m.time, isUtc: true)
          : DateTime.now().toUtc();
      if (m.role == 'user' || m.role == 'assistant') {
        final sig =
            '${m.text.length}|${m.thinking.length}|${m.thinkingMs}|${m.quotes.length}|${m.references.length}|${m.attachments.length}|${m.media.length}|${m.isLiveDraft}';
        result.add(
          TextMessage(
            id: m.id,
            authorId: m.role == 'user' ? _phoneAuthorId : _desktopAuthorId,
            createdAt: createdAt,
            text: m.text,
            metadata: {
              'sig': sig,
              'remote': m,
              if (m.isLiveDraft) 'liveDraft': true,
            },
          ),
        );
      } else {
        result.add(
          CustomMessage(
            id: m.id,
            authorId: _desktopAuthorId,
            createdAt: createdAt,
            metadata: {
              'kind': 'error',
              'role': m.role,
              'text': m.text,
            },
          ),
        );
      }
      i += 1;
    }
    return result;
  }

  void _syncChatController() {
    final desired = _buildChatMessages(_controller.displayMessages);
    final current = List<Message>.from(_chatController.messages);

    // Flyer Chat's ChatMessageInternal only updates existing IDs via updateMessage;
    // setMessages destroys+reinserts the same ValueKey and can lose live state.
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
    _addressController.dispose();
    _tokenController.dispose();
    super.dispose();
  }

  Future<void> _pasteAndConnectCredential() async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    final raw = data?.text?.trim() ?? '';
    if (!mounted) return;
    if (raw.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('剪贴板为空，请先在电脑端「连接手机」点击「生成并复制凭证」。')),
      );
      return;
    }
    try {
      final parsed = DirectCredentialPayload.parse(
        raw,
        allowLoopbackHttp: widget.allowLoopbackHttp,
      );
      _addressController.text = parsed.baseUrl;
      _tokenController.text = parsed.token;
      await _controller.connectWithDirectCredential(
        addressOrUrl: parsed.baseUrl,
        token: parsed.token,
        deviceId: parsed.deviceId,
        deviceName: parsed.deviceName,
        defaultScope: parsed.accessScope,
        allowLoopbackHttp: widget.allowLoopbackHttp,
      );
    } on FormatException catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.message)),
      );
    }
  }

  Future<void> _submitManualCredential() async {
    FocusScope.of(context).unfocus();
    await _controller.connectWithDirectCredential(
      addressOrUrl: _addressController.text,
      token: _tokenController.text,
      allowLoopbackHttp: widget.allowLoopbackHttp,
    );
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
    if (text.isEmpty &&
        _controller.pendingQuotes.isEmpty &&
        _controller.pendingReferences.isEmpty) {
      return;
    }
    _inputController.clear();
    await _controller.sendMessage(text);
  }

  Future<void> _confirmAndDeleteConversation(
    RemoteConversationSummary item,
  ) async {
    final info = await _controller.inspectConversationDelete(item.id);
    if (!mounted || info == null) return;
    if (info.busyRunning) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('该对话正在后台执行任务，请先停止任务后再删除。')),
      );
      return;
    }

    var deleteWorkspace = info.folderIsolated;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) {
          final sizeMb = info.totalBytes > 0
              ? ' · ${(info.totalBytes / 1024).toStringAsFixed(1)} KB'
              : '';
          return AlertDialog(
            title: const Text('确认删除历史对话'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('确定删除「${info.title}」（共 ${info.messageCount} 条消息）？'),
                const SizedBox(height: 10),
                if (info.folderIsolated)
                  CheckboxListTile(
                    contentPadding: EdgeInsets.zero,
                    value: deleteWorkspace,
                    onChanged: (v) =>
                        setDialogState(() => deleteWorkspace = v ?? true),
                    title: const Text(
                      '同时永久删除该对话的隔离文件夹内容（不可恢复）',
                      style: TextStyle(fontSize: 13),
                    ),
                    subtitle: Text(
                      info.folderExists
                          ? '含 ${info.fileCount} 个文件$sizeMb'
                          : '尚未写入磁盘文件',
                      style: const TextStyle(fontSize: 12),
                    ),
                  )
                else
                  const Text(
                    '旧版共享工作区对话：将仅移除历史对话记录，保留根目录文件。',
                    style: TextStyle(fontSize: 12),
                  ),
              ],
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: const Text('取消'),
              ),
              FilledButton(
                style: FilledButton.styleFrom(
                  backgroundColor: Theme.of(ctx).colorScheme.error,
                  foregroundColor: Theme.of(ctx).colorScheme.onError,
                ),
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('确认删除'),
              ),
            ],
          );
        },
      ),
    );
    if (ok == true) {
      await _controller.deleteConversation(
        item.id,
        deleteWorkspace: deleteWorkspace,
      );
    }
  }

  Future<void> _openConversationsSheet() async {
    if (_controller.credentials == null || !mounted) return;
    if (_controller.hasFullConversationAccess) {
      unawaited(_controller.refreshConversations());
    }
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) {
        return AnimatedBuilder(
          animation: _controller,
          builder: (ctx, _) {
            final scheme = Theme.of(ctx).colorScheme;
            final full = _controller.hasFullConversationAccess;
            final list = _controller.conversations;
            return SafeArea(
              child: ConstrainedBox(
                constraints: BoxConstraints(
                  maxHeight: MediaQuery.of(ctx).size.height * 0.78,
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 4, 12, 8),
                      child: Row(
                        children: [
                          Text(
                            full ? '全部电脑会话' : '当前对话目录',
                            style: Theme.of(ctx).textTheme.titleMedium,
                          ),
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: full
                                  ? scheme.primaryContainer
                                  : scheme.surfaceContainerHighest,
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(
                              full ? '完全访问' : '单会话授权',
                              style: Theme.of(ctx).textTheme.labelSmall?.copyWith(
                                    color: full
                                        ? scheme.onPrimaryContainer
                                        : scheme.onSurfaceVariant,
                                    fontWeight: FontWeight.w700,
                                  ),
                            ),
                          ),
                          const Spacer(),
                          if (full) ...[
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
                        ],
                      ),
                    ),
                    const Divider(height: 1),
                    if (!full)
                      Padding(
                        padding: const EdgeInsets.all(20),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '当前仅共享单一会话：${_controller.currentTitle.isNotEmpty ? _controller.currentTitle : _controller.currentArchiveKey}',
                              style: Theme.of(ctx).textTheme.titleSmall,
                            ),
                            const SizedBox(height: 8),
                            Text(
                              '如需在手机端浏览历史对话目录、切换对话、新建或删除对话，请在电脑端「设置 → 连接手机…」将授权范围设为「全部会话（可切换与新建）」。',
                              style: Theme.of(ctx).textTheme.bodySmall?.copyWith(
                                    color: scheme.onSurfaceVariant,
                                  ),
                            ),
                          ],
                        ),
                      )
                    else if (list.isEmpty)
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
                                isCurrent
                                    ? Icons.chat_bubble
                                    : Icons.chat_bubble_outline,
                                color: isCurrent
                                    ? scheme.primary
                                    : scheme.onSurfaceVariant,
                              ),
                              title: Text(
                                item.title,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                              subtitle: Text(statusTags.join(' · ')),
                              trailing: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  if (!isCurrent && item.messageCount > 0)
                                    IconButton(
                                      tooltip: '引用此对话',
                                      icon: const Icon(Icons.push_pin_outlined, size: 19),
                                      onPressed: () {
                                        _controller.addReferenceConversation(item);
                                        Navigator.pop(ctx);
                                      },
                                    ),
                                  IconButton(
                                    tooltip: '删除对话',
                                    icon: Icon(
                                      Icons.delete_outline,
                                      size: 20,
                                      color: item.running
                                          ? scheme.outlineVariant
                                          : scheme.error,
                                    ),
                                    onPressed: item.running || _controller.isSwitchingConversation
                                        ? null
                                        : () async {
                                            Navigator.pop(ctx);
                                            await _confirmAndDeleteConversation(item);
                                          },
                                  ),
                                ],
                              ),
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

  Future<void> _openSettingsSheet() async {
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
            final modelCfg = _controller.modelConfig;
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

            RemoteModelOption? currentModelOpt;
            if (modelCfg != null && modelCfg.availableModels.isNotEmpty) {
              for (final opt in modelCfg.availableModels) {
                if (opt.providerId == modelCfg.providerId &&
                    opt.modelId == modelCfg.modelId) {
                  currentModelOpt = opt;
                  break;
                }
              }
              currentModelOpt ??= modelCfg.availableModels.first;
            }
            final ctxOptions = currentModelOpt?.contextOptions ??
                const [16384, 32768, 65536, 98304, 131072, 262144];

            return SafeArea(
              child: DraggableScrollableSheet(
                initialChildSize: 0.72,
                minChildSize: 0.45,
                maxChildSize: 0.92,
                expand: false,
                builder: (ctx, scrollCtrl) => ListView(
                  controller: scrollCtrl,
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
                  children: [
                    Row(
                      children: [
                        Icon(Icons.tune, color: scheme.primary),
                        const SizedBox(width: 8),
                        Text(
                          '电脑与模型设置',
                          style: theme.textTheme.titleMedium?.copyWith(
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const Spacer(),
                        IconButton(
                          tooltip: '刷新状态与检测更新',
                          onPressed: () {
                            unawaited(_controller.resyncNow());
                            unawaited(_controller.checkAppUpdate());
                          },
                          icon: const Icon(Icons.refresh),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),

                    // 1. 模型与推理设置（对齐桌面端）
                    if (modelCfg != null) ...[
                      Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: scheme.surfaceContainerLow,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(color: scheme.outlineVariant),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Row(
                              children: [
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                    vertical: 2,
                                  ),
                                  decoration: BoxDecoration(
                                    color: modelCfg.locality == 'local'
                                        ? const Color(0xFFD1FAE5)
                                        : scheme.secondaryContainer,
                                    borderRadius: BorderRadius.circular(999),
                                  ),
                                  child: Text(
                                    modelCfg.locality == 'local'
                                        ? '本地（local）· 数据不离电脑'
                                        : '远程 API · 电脑端流转',
                                    style: theme.textTheme.labelSmall?.copyWith(
                                      fontWeight: FontWeight.w700,
                                      color: modelCfg.locality == 'local'
                                          ? const Color(0xFF047857)
                                          : scheme.onSecondaryContainer,
                                    ),
                                  ),
                                ),
                                const Spacer(),
                                Text(
                                  modelCfg.phase,
                                  style: theme.textTheme.labelSmall?.copyWith(
                                    color: scheme.onSurfaceVariant,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 10),
                            if (modelCfg.availableModels.isNotEmpty) ...[
                              Text('当前模型', style: theme.textTheme.labelMedium),
                              const SizedBox(height: 4),
                              DropdownButtonFormField<String>(
                                value: '${currentModelOpt?.providerId}\n${currentModelOpt?.modelId}',
                                isExpanded: true,
                                decoration: const InputDecoration(
                                  isDense: true,
                                  border: OutlineInputBorder(),
                                ),
                                items: [
                                  for (final opt in modelCfg.availableModels)
                                    DropdownMenuItem(
                                      value: '${opt.providerId}\n${opt.modelId}',
                                      child: Text(
                                        '${opt.displayName} (${opt.isLocal ? '本地' : opt.providerName})',
                                        overflow: TextOverflow.ellipsis,
                                      ),
                                    ),
                                ],
                                onChanged: _controller.isUpdatingConfig
                                    ? null
                                    : (val) {
                                        if (val == null) return;
                                        final parts = val.split('\n');
                                        if (parts.length == 2) {
                                          unawaited(_controller.updateModelConfig(
                                            providerId: parts[0],
                                            modelId: parts[1],
                                          ));
                                        }
                                      },
                              ),
                              const SizedBox(height: 10),
                            ],
                            Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text('思考强度', style: theme.textTheme.labelMedium),
                                      const SizedBox(height: 4),
                                      DropdownButtonFormField<String>(
                                        value: const [
                                          'off',
                                          'minimal',
                                          'low',
                                          'medium',
                                          'high',
                                          'xhigh',
                                          'max',
                                        ].contains(modelCfg.reasoningEffort)
                                            ? modelCfg.reasoningEffort
                                            : 'high',
                                        isExpanded: true,
                                        decoration: const InputDecoration(
                                          isDense: true,
                                          border: OutlineInputBorder(),
                                        ),
                                        items: const [
                                          DropdownMenuItem(value: 'off', child: Text('关闭 · None')),
                                          DropdownMenuItem(value: 'minimal', child: Text('极简 · Minimal')),
                                          DropdownMenuItem(value: 'low', child: Text('轻量 · Low')),
                                          DropdownMenuItem(value: 'medium', child: Text('均衡 · Medium')),
                                          DropdownMenuItem(value: 'high', child: Text('深度 · High')),
                                          DropdownMenuItem(value: 'xhigh', child: Text('超深 · XHigh')),
                                          DropdownMenuItem(value: 'max', child: Text('极限 · Max')),
                                        ],
                                        onChanged: _controller.isUpdatingConfig ||
                                                (currentModelOpt?.thinking == false)
                                            ? null
                                            : (val) {
                                                if (val != null) {
                                                  unawaited(_controller.updateModelConfig(
                                                    reasoningEffort: val,
                                                  ));
                                                }
                                              },
                                      ),
                                    ],
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text('上下文长度', style: theme.textTheme.labelMedium),
                                      const SizedBox(height: 4),
                                      DropdownButtonFormField<int>(
                                        value: ctxOptions.contains(modelCfg.contextWindow)
                                            ? modelCfg.contextWindow
                                            : ctxOptions.last,
                                        isExpanded: true,
                                        decoration: const InputDecoration(
                                          isDense: true,
                                          border: OutlineInputBorder(),
                                        ),
                                        items: [
                                          for (final tokens in ctxOptions)
                                            DropdownMenuItem(
                                              value: tokens,
                                              child: Text(_formatTokensShort(tokens)),
                                            ),
                                        ],
                                        onChanged: _controller.isUpdatingConfig
                                            ? null
                                            : (val) {
                                                if (val != null) {
                                                  unawaited(_controller.updateModelConfig(
                                                    contextWindow: val,
                                                  ));
                                                }
                                              },
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 12),
                    ],

                    // 2. 会话记忆（读写 / 只读 / 禁用，与电脑端严格同步）
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: scheme.surfaceContainerLow,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: scheme.outlineVariant),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Text(
                            '会话记忆（当前会话）',
                            style: theme.textTheme.labelLarge?.copyWith(
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          const SizedBox(height: 8),
                          SegmentedButton<String>(
                            segments: const [
                              ButtonSegment(value: 'write', label: Text('读写')),
                              ButtonSegment(value: 'read', label: Text('只读')),
                              ButtonSegment(value: 'off', label: Text('禁用')),
                            ],
                            selected: {
                              const {'write', 'read', 'off'}.contains(_controller.memoryMode)
                                  ? _controller.memoryMode
                                  : 'write',
                            },
                            onSelectionChanged: _controller.isUpdatingConfig ||
                                    _controller.hasActiveRun
                                ? null
                                : (set) => unawaited(_controller.setMemoryMode(set.first)),
                          ),
                          const SizedBox(height: 6),
                          Text(
                            '读写：读取并可保存新记忆 · 只读：仅召回已有记忆 · 禁用：每轮独立回答（切换会重建模型上下文，记录保留）',
                            style: theme.textTheme.labelSmall?.copyWith(
                              color: scheme.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),

                    // 3. 内网一键更新（Tailscale）
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: scheme.surfaceContainerLow,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: scheme.outlineVariant),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Row(
                            children: [
                              Icon(Icons.system_update_alt, size: 18, color: scheme.primary),
                              const SizedBox(width: 8),
                              Text(
                                '内网一键更新（Tailscale）',
                                style: theme.textTheme.labelLarge?.copyWith(
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                              const Spacer(),
                              if (_controller.hasUpdateAvailable)
                                Badge(
                                  label: const Text('有新版'),
                                  backgroundColor: scheme.primary,
                                ),
                            ],
                          ),
                          const SizedBox(height: 8),
                          Text(
                            installed != null && installed.versionName.isNotEmpty
                                ? '当前已安装：v${installed.versionName}+${installed.versionCode}（$shortInstalledSha）'
                                : '当前已安装：读取中…',
                            style: theme.textTheme.bodySmall,
                          ),
                          const SizedBox(height: 4),
                          if (remote == null)
                            Text(
                              _controller.isCheckingUpdate
                                  ? '正在向电脑查询最新构建产物…'
                                  : '点击右上角刷新检测电脑端构建产物。',
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: scheme.onSurfaceVariant,
                              ),
                            )
                          else if (!remote.available)
                            Text(
                              '电脑端尚未检测到可分发的 APK 安装包（需先构建 app-release.apk）。',
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: scheme.error,
                              ),
                            )
                          else
                            Text(
                              '电脑端可用：${remote.fileName} · v${remote.versionName}+${remote.versionCode} · $sizeMb MB（$shortRemoteSha）',
                              style: theme.textTheme.bodySmall?.copyWith(
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          if (_controller.isUpdatingApp) ...[
                            const SizedBox(height: 10),
                            LinearProgressIndicator(
                              value: _controller.updateTotalBytes > 0
                                  ? _controller.updateProgress
                                  : null,
                            ),
                            const SizedBox(height: 4),
                            Text(
                              '正在通过 Tailscale HTTPS 传输并校验 SHA-256（$pct%）…',
                              style: theme.textTheme.labelSmall,
                            ),
                          ],
                          const SizedBox(height: 10),
                          FilledButton.icon(
                            onPressed: _controller.isUpdatingApp ||
                                    (remote != null && !remote.available)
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
                          if (_controller.hasReadyDownloadedApk &&
                              !_controller.isUpdatingApp) ...[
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
                    const SizedBox(height: 16),

                    // 4. 断开授权
                    OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: scheme.error,
                      ),
                      onPressed: () async {
                        Navigator.pop(ctx);
                        await _confirmUnpair();
                      },
                      icon: const Icon(Icons.link_off),
                      label: const Text('断开连接并清除设备授权'),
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
    final paired = _controller.credentials != null &&
        state != RemoteUiState.unpaired &&
        state != RemoteUiState.revoked;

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
                onTap: paired ? _openConversationsSheet : null,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text(
                      '电脑助手',
                      overflow: TextOverflow.ellipsis,
                    ),
                    if (paired)
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Flexible(
                            child: Text(
                              _controller.currentTitle.isNotEmpty
                                  ? _controller.currentTitle
                                  : (_controller.hasFullConversationAccess ? '全部会话' : '当前对话'),
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: scheme.onSurfaceVariant,
                              ),
                            ),
                          ),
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
              margin: const EdgeInsets.only(right: 4),
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(
                color: chip.bg,
                borderRadius: BorderRadius.circular(999),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(chip.icon, size: 13, color: chip.fg),
                  const SizedBox(width: 3),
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
          if (paired) ...[
            IconButton(
              tooltip: '全部会话',
              icon: const Icon(Icons.forum_outlined),
              onPressed: _controller.isSwitchingConversation
                  ? null
                  : _openConversationsSheet,
            ),
            if (_controller.hasFullConversationAccess)
              IconButton(
                tooltip: '新建对话',
                icon: const Icon(Icons.add_comment_outlined),
                onPressed: _controller.isSwitchingConversation
                    ? null
                    : () => _controller.createNewConversation(),
              ),
            IconButton(
              tooltip: '设置',
              icon: Badge(
                isLabelVisible: _controller.hasUpdateAvailable ||
                    _controller.isUpdatingApp ||
                    _controller.awaitingInstallPermission,
                child: const Icon(Icons.settings_outlined),
              ),
              onPressed: _openSettingsSheet,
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
          if (paired && _controller.backgroundRuns.isNotEmpty)
            _BackgroundRunBanner(
              runs: _controller.backgroundRuns,
              onSelect: (key) => _controller.selectConversation(key),
              onStop: (run) => _controller.cancelRun(
                targetArchiveKey: run.archiveKey,
                targetRunId: run.runId,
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

  Widget _buildUnpairedLoginCard(ThemeData theme, ColorScheme scheme) {
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Card(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Icon(Icons.vpn_key_outlined, size: 42, color: scheme.primary),
                  ),
                  const SizedBox(height: 10),
                  Text(
                    '尚未连接到 Windows 猫猫糕',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 6),
                  Text(
                    '支持通过 Tailscale 地址/IP 与长期凭证直连。认证后默认推送全部对话，电脑重启后无需重新扫码即可自动连回（随时可在电脑端手动撤销）。',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 16),
                  FilledButton.icon(
                    onPressed: _pasteAndConnectCredential,
                    icon: const Icon(Icons.content_paste_go),
                    label: const Text('一键粘贴电脑凭证'),
                  ),
                  const SizedBox(height: 14),
                  const Row(
                    children: [
                      Expanded(child: Divider()),
                      Padding(
                        padding: EdgeInsets.symmetric(horizontal: 10),
                        child: Text('或手动填写地址与凭证', style: TextStyle(fontSize: 12)),
                      ),
                      Expanded(child: Divider()),
                    ],
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    key: const ValueKey('remote_address_input'),
                    controller: _addressController,
                    keyboardType: TextInputType.url,
                    textInputAction: TextInputAction.next,
                    decoration: const InputDecoration(
                      labelText: '电脑地址（Tailscale 域名或 IP）',
                      hintText: '如 my-pc.tailxxxx.ts.net:8443 或 100.x.y.z',
                      border: OutlineInputBorder(),
                      isDense: true,
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    key: const ValueKey('remote_token_input'),
                    controller: _tokenController,
                    obscureText: _obscureToken,
                    textInputAction: TextInputAction.done,
                    onSubmitted: (_) => _submitManualCredential(),
                    decoration: InputDecoration(
                      labelText: '设备凭证 Token',
                      hintText: '粘贴电脑端生成的长期凭证 Token',
                      border: const OutlineInputBorder(),
                      isDense: true,
                      suffixIcon: IconButton(
                        tooltip: _obscureToken ? '显示 Token' : '隐藏 Token',
                        icon: Icon(
                          _obscureToken ? Icons.visibility_outlined : Icons.visibility_off_outlined,
                        ),
                        onPressed: () => setState(() => _obscureToken = !_obscureToken),
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  FilledButton.tonalIcon(
                    onPressed: _submitManualCredential,
                    icon: const Icon(Icons.link),
                    label: const Text('验证并连接（记住此电脑）'),
                  ),
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    onPressed: _startPairingFlow,
                    icon: const Icon(Icons.qr_code_scanner),
                    label: const Text('扫码配对（可选）'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildBodyForState(
    BuildContext context,
    ThemeData theme,
    ColorScheme scheme,
    RemoteUiState state,
  ) {
    if (state == RemoteUiState.unpaired) {
      return _buildUnpairedLoginCard(theme, scheme);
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
            '电脑端已撤销本设备或手动回收了凭证，本机凭证与内存中的 AI 消息已立即清空。',
        primaryLabel: '粘贴新凭证或重连',
        onPrimary: () async {
          await _controller.unpair();
        },
        secondaryLabel: '重新扫码配对',
        onSecondary: () async {
          await _controller.unpair();
          if (mounted) await _startPairingFlow();
        },
      );
    }

    if (_controller.displayMessages.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                state == RemoteUiState.disconnected
                    ? '电脑可能正在重启或网络切换中，已保留长期凭证并正在自动重连…'
                    : '已连接电脑共享会话。在下方输入消息即可续聊，锁屏或退出本页不会取消电脑端任务。',
                textAlign: TextAlign.center,
                style: theme.textTheme.bodyMedium?.copyWith(
                  color: scheme.onSurfaceVariant,
                ),
              ),
              if (state == RemoteUiState.disconnected) ...[
                const SizedBox(height: 12),
                OutlinedButton.icon(
                  onPressed: () => _controller.resyncNow(),
                  icon: const Icon(Icons.refresh),
                  label: const Text('立即重连'),
                ),
              ],
            ],
          ),
        ),
      );
    }

    return Chat(
      currentUserId: _phoneAuthorId,
      resolveUser: (id) async => User(
        id: id,
        name: id == _phoneAuthorId ? '你' : '猫猫糕 / DSH',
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
        textMessageBuilder: (ctx, message, index, {required isSentByMe, groupStatus}) {
          final remoteMsg = message.metadata?['remote'] as RemoteMessage?;
          return _RichMessageBubble(
            text: message.text,
            remote: remoteMsg,
            isSentByMe: isSentByMe,
            createdAt: message.createdAt,
            archiveKey: _controller.currentArchiveKey,
            hasFullAccess: _controller.hasFullConversationAccess,
            controller: _controller,
            onQuoteMessage: _controller.hasFullConversationAccess
                ? () => _controller.addQuote(
                      RemoteQuoteItem(
                        text: message.text,
                        role: isSentByMe ? 'user' : 'assistant',
                        messageId: message.id,
                      ),
                    )
                : null,
          );
        },
        customMessageBuilder: (ctx, message, index, {required isSentByMe, groupStatus}) {
          final meta = message.metadata ?? const <String, dynamic>{};
          final kind = meta['kind'] as String? ?? meta['role'] as String? ?? 'error';
          if (kind == 'tool_group') {
            final steps = (meta['steps'] as List? ?? const [])
                .whereType<RemoteMessage>()
                .toList();
            final isActive = meta['isActive'] == true;
            return _ToolTimelineCard(steps: steps, isActive: isActive);
          }
          return Container(
            margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: scheme.errorContainer,
              borderRadius: BorderRadius.circular(12),
            ),
            child: SelectableText(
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
    final showLiveThinking = _controller.hasActiveRun &&
        _controller.liveThinking.trim().isNotEmpty;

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
            if (showLiveThinking)
              RemoteThinkingCard(
                thinkingText: _controller.liveThinking,
                durationMs: _controller.telemetry.thinkingMs,
                isLive: true,
                initiallyExpanded: false,
              ),
            _TelemetryStrip(
              telemetry: _controller.telemetry,
              isLive: _controller.hasActiveRun,
              phase: _controller.phase,
              desktopApprovalPending: _controller.desktopApprovalPending,
            ),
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
            if (_controller.pendingReferences.isNotEmpty ||
                _controller.pendingQuotes.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    for (final ref in _controller.pendingReferences)
                      InputChip(
                        avatar: const Icon(Icons.push_pin_outlined, size: 15),
                        label: Text(
                          '引用对话：${ref.title}',
                          overflow: TextOverflow.ellipsis,
                        ),
                        onDeleted: canSend
                            ? () => _controller.removeReferenceId(ref.id)
                            : null,
                      ),
                    for (var i = 0; i < _controller.pendingQuotes.length; i++)
                      InputChip(
                        avatar: const Icon(Icons.format_quote, size: 15),
                        label: Text(
                          '引用 #${i + 1}：${_controller.pendingQuotes[i].text.replaceAll('\n', ' ')}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        onDeleted: canSend
                            ? () => _controller.removeQuoteAt(i)
                            : null,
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

String _formatTokensShort(int tokens) {
  if (tokens <= 0) return '0';
  if (tokens < 1000) return '$tokens';
  if (tokens < 1000000) {
    final k = tokens / 1000.0;
    return '${k >= 100 ? k.toStringAsFixed(0) : k.toStringAsFixed(1).replaceFirst(RegExp(r'\.0$'), '')}K';
  }
  return '${(tokens / 1000000.0).toStringAsFixed(2)}M';
}

class _TelemetryStrip extends StatelessWidget {
  final RemoteTelemetry telemetry;
  final bool isLive;
  final String phase;
  final bool desktopApprovalPending;

  const _TelemetryStrip({
    required this.telemetry,
    required this.isLive,
    required this.phase,
    required this.desktopApprovalPending,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final hasUsage = isLive ||
        telemetry.tps > 0 ||
        telemetry.avgTps > 0 ||
        telemetry.prefillTps > 0 ||
        telemetry.contextTokens > 0 ||
        telemetry.totalOutputTokens > 0;
    if (!hasUsage) return const SizedBox.shrink();

    final rateVal = telemetry.tps > 0 ? telemetry.tps : telemetry.avgTps;
    String rateText;
    if (isLive && telemetry.engineState == 'loading') {
      rateText = telemetry.loadPercent != null
          ? '加载权重 ${telemetry.loadPercent}%'
          : '加载权重…';
    } else if (isLive && telemetry.engineState == 'reading') {
      rateText = telemetry.prefillTps > 0
          ? '预填 ${telemetry.prefillTps.toStringAsFixed(1)} tok/s'
          : (telemetry.prefillPct != null
              ? '读取上下文 ${telemetry.prefillPct}%'
              : '读取上下文…');
    } else if (rateVal > 0) {
      rateText = '${rateVal >= 100 ? rateVal.toStringAsFixed(0) : rateVal.toStringAsFixed(1)} tok/s';
    } else {
      rateText = '-- tok/s';
    }

    final window = telemetry.contextWindow > 0 ? telemetry.contextWindow : 131072;
    final ratio = (telemetry.contextTokens / window).clamp(0.0, 1.0);
    final pct = (ratio * 100).round();
    final compactThreshold = telemetry.compactionRatio.clamp(0.4, 0.95);
    final barColor = ratio >= compactThreshold
        ? scheme.error
        : (ratio >= (compactThreshold - 0.15) ? Colors.amber.shade700 : scheme.primary);

    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(
              color: isLive ? scheme.primaryContainer : scheme.surfaceContainerHighest,
              borderRadius: BorderRadius.circular(999),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  isLive ? Icons.bolt : Icons.speed,
                  size: 13,
                  color: isLive ? scheme.primary : scheme.onSurfaceVariant,
                ),
                const SizedBox(width: 4),
                Text(
                  rateText,
                  style: theme.textTheme.labelSmall?.copyWith(
                    fontWeight: FontWeight.w700,
                    color: isLive ? scheme.onPrimaryContainer : scheme.onSurfaceVariant,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Text(
                      '上下文 ${_formatTokensShort(telemetry.contextTokens)} / ${_formatTokensShort(window)}',
                      style: theme.textTheme.labelSmall?.copyWith(
                        fontSize: 10,
                        color: scheme.onSurfaceVariant,
                      ),
                    ),
                    const Spacer(),
                    Text(
                      '$pct%',
                      style: theme.textTheme.labelSmall?.copyWith(
                        fontSize: 10,
                        fontWeight: FontWeight.w700,
                        color: barColor,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 2),
                ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: LinearProgressIndicator(
                    minHeight: 4,
                    value: ratio,
                    color: barColor,
                    backgroundColor: scheme.surfaceContainerHighest,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _BackgroundRunBanner extends StatelessWidget {
  final List<RemoteBackgroundRun> runs;
  final ValueChanged<String> onSelect;
  final ValueChanged<RemoteBackgroundRun> onStop;

  const _BackgroundRunBanner({
    required this.runs,
    required this.onSelect,
    required this.onStop,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final first = runs.firstWhere(
      (r) => r.waitingQuestion,
      orElse: () => runs.first,
    );
    return Container(
      width: double.infinity,
      color: scheme.secondaryContainer,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Row(
        children: [
          const SizedBox(
            width: 12,
            height: 12,
            child: CircularProgressIndicator(strokeWidth: 2),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              runs.length > 1
                  ? '后台 ${runs.length} 个对话执行中（${first.title} · ${first.phase}）'
                  : '后台执行中：「${first.title}」(${first.waitingQuestion ? '等待回答' : first.phase})',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: theme.textTheme.labelMedium?.copyWith(
                color: scheme.onSecondaryContainer,
              ),
            ),
          ),
          TextButton(
            onPressed: () => onSelect(first.archiveKey),
            child: const Text('切回'),
          ),
          if (first.runId != null)
            TextButton(
              onPressed: () => onStop(first),
              child: Text('停止', style: TextStyle(color: scheme.error)),
            ),
        ],
      ),
    );
  }
}

class _ToolTimelineCard extends StatefulWidget {
  final List<RemoteMessage> steps;
  final bool isActive;

  const _ToolTimelineCard({required this.steps, required this.isActive});

  @override
  State<_ToolTimelineCard> createState() => _ToolTimelineCardState();
}

class _ToolTimelineCardState extends State<_ToolTimelineCard> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final latest = widget.steps.isNotEmpty ? widget.steps.last : null;
    final latestSummary = latest != null
        ? '${latest.tool} · ${latest.status}${latest.durationMs > 0 ? ' · ${(latest.durationMs / 1000).toStringAsFixed(1)}s' : ''}'
        : '';

    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerLow,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(
          color: widget.isActive
              ? scheme.primary.withValues(alpha: 0.55)
              : scheme.outlineVariant,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            borderRadius: BorderRadius.circular(10),
            onTap: () => setState(() => _expanded = !_expanded),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
              child: Row(
                children: [
                  if (widget.isActive)
                    const SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  else
                    Icon(Icons.build_circle_outlined, size: 16, color: scheme.primary),
                  const SizedBox(width: 6),
                  Text(
                    '工具执行 · ${widget.steps.length} 次',
                    style: theme.textTheme.labelMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                      color: scheme.onSurface,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      latestSummary,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      textAlign: TextAlign.end,
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: scheme.onSurfaceVariant,
                      ),
                    ),
                  ),
                  const SizedBox(width: 4),
                  Icon(
                    _expanded ? Icons.expand_less : Icons.expand_more,
                    size: 18,
                    color: scheme.onSurfaceVariant,
                  ),
                ],
              ),
            ),
          ),
          AnimatedSize(
            duration: const Duration(milliseconds: 160),
            curve: Curves.easeOutCubic,
            child: _expanded
                ? Padding(
                    padding: const EdgeInsets.fromLTRB(10, 0, 10, 8),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        for (final step in widget.steps)
                          Padding(
                            padding: const EdgeInsets.only(top: 4),
                            child: Row(
                              children: [
                                Icon(
                                  step.status == 'running'
                                      ? Icons.hourglass_top
                                      : (RegExp(r'error|fail|denied', caseSensitive: false)
                                              .hasMatch(step.status)
                                          ? Icons.error_outline
                                          : Icons.check_circle_outline),
                                  size: 14,
                                  color: step.status == 'running'
                                      ? scheme.primary
                                      : scheme.onSurfaceVariant,
                                ),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    '${step.tool} · ${step.status}${step.durationMs > 0 ? ' (${step.durationMs}ms)' : ''}',
                                    style: theme.textTheme.bodySmall?.copyWith(
                                      color: scheme.onSurfaceVariant,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                      ],
                    ),
                  )
                : const SizedBox.shrink(),
          ),
        ],
      ),
    );
  }
}

class _RichMessageBubble extends StatefulWidget {
  final String text;
  final RemoteMessage? remote;
  final bool isSentByMe;
  final DateTime? createdAt;
  final String archiveKey;
  final bool hasFullAccess;
  final RemoteController controller;
  final VoidCallback? onQuoteMessage;

  const _RichMessageBubble({
    required this.text,
    required this.remote,
    required this.isSentByMe,
    required this.createdAt,
    required this.archiveKey,
    required this.hasFullAccess,
    required this.controller,
    this.onQuoteMessage,
  });

  @override
  State<_RichMessageBubble> createState() => _RichMessageBubbleState();
}

class _RichMessageBubbleState extends State<_RichMessageBubble> {
  bool _copied = false;

  Future<void> _copyAll() async {
    await Clipboard.setData(ClipboardData(text: widget.text));
    if (!mounted) return;
    setState(() => _copied = true);
    Future.delayed(const Duration(milliseconds: 1400), () {
      if (mounted) setState(() => _copied = false);
    });
  }

  String _formatTime(DateTime? dt) {
    if (dt == null) return '';
    final local = dt.toLocal();
    final h = local.hour.toString().padLeft(2, '0');
    final m = local.minute.toString().padLeft(2, '0');
    return '$h:$m';
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final remote = widget.remote;
    final isDraft = remote?.isLiveDraft == true;
    final bgColor = widget.isSentByMe
        ? scheme.primaryContainer
        : scheme.surfaceContainerLow;
    final fgColor = widget.isSentByMe
        ? scheme.onPrimaryContainer
        : scheme.onSurface;
    final timeLabel = _formatTime(widget.createdAt);

    return Align(
      alignment: widget.isSentByMe ? Alignment.centerRight : Alignment.centerLeft,
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxWidth: MediaQuery.of(context).size.width * 0.88,
        ),
        child: Container(
          margin: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 10),
          decoration: BoxDecoration(
            color: bgColor,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(
              color: widget.isSentByMe
                  ? scheme.primary.withValues(alpha: 0.28)
                  : scheme.outlineVariant,
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    widget.isSentByMe
                        ? '你'
                        : (isDraft ? '猫猫糕 / DSH · 正在回复' : '猫猫糕 / DSH'),
                    style: theme.textTheme.labelSmall?.copyWith(
                      fontWeight: FontWeight.w700,
                      color: fgColor.withValues(alpha: 0.85),
                    ),
                  ),
                  if (timeLabel.isNotEmpty) ...[
                    const SizedBox(width: 6),
                    Text(
                      timeLabel,
                      style: theme.textTheme.labelSmall?.copyWith(
                        fontSize: 10,
                        color: fgColor.withValues(alpha: 0.6),
                      ),
                    ),
                  ],
                  const Spacer(),
                  if (!isDraft && widget.text.trim().isNotEmpty) ...[
                    InkWell(
                      onTap: _copyAll,
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                        child: Text(
                          _copied ? '已复制 ✓' : '复制',
                          style: theme.textTheme.labelSmall?.copyWith(
                            fontSize: 10,
                            color: fgColor.withValues(alpha: 0.75),
                          ),
                        ),
                      ),
                    ),
                    if (widget.onQuoteMessage != null) ...[
                      const SizedBox(width: 6),
                      InkWell(
                        onTap: widget.onQuoteMessage,
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                          child: Text(
                            '引用',
                            style: theme.textTheme.labelSmall?.copyWith(
                              fontSize: 10,
                              color: scheme.primary,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ],
                ],
              ),
              const SizedBox(height: 6),
              if (remote != null && remote.quotes.isNotEmpty) ...[
                for (var idx = 0; idx < remote.quotes.length; idx++)
                  Container(
                    margin: const EdgeInsets.only(bottom: 6),
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(
                      color: scheme.surface.withValues(alpha: 0.72),
                      borderRadius: BorderRadius.circular(8),
                      border: Border(left: BorderSide(color: scheme.primary, width: 3)),
                    ),
                    child: Text(
                      '❝ 引用 #${idx + 1}：${remote.quotes[idx].text}',
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodySmall?.copyWith(color: fgColor),
                    ),
                  ),
              ],
              if (remote != null && remote.references.isNotEmpty) ...[
                for (final ref in remote.references)
                  Container(
                    margin: const EdgeInsets.only(bottom: 6),
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                    decoration: BoxDecoration(
                      color: scheme.surface.withValues(alpha: 0.72),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      '📌 引用历史对话：${ref.title} · ${ref.messageCount} 条问答',
                      style: theme.textTheme.labelSmall?.copyWith(color: fgColor),
                    ),
                  ),
              ],
              if (remote != null && remote.attachments.isNotEmpty) ...[
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final att in remote.attachments)
                      _AttachmentBadge(att: att),
                  ],
                ),
                const SizedBox(height: 6),
              ],
              if (!widget.isSentByMe &&
                  remote != null &&
                  remote.thinking.trim().isNotEmpty)
                RemoteThinkingCard(
                  thinkingText: remote.thinking,
                  durationMs: remote.thinkingMs,
                  isLive: false,
                  initiallyExpanded: false,
                ),
              if (widget.text.isNotEmpty)
                RemoteMarkdownView(
                  markdown: widget.text,
                  isLiveDraft: isDraft,
                  thinkDurationMs: remote?.thinkingMs ?? 0,
                  textColor: fgColor,
                  workspaceImageBuilder: widget.hasFullAccess
                      ? (path, alt) => _WorkspaceImageCard(
                            controller: widget.controller,
                            archiveKey: widget.archiveKey,
                            relativePath: path,
                            label: alt.isNotEmpty ? alt : path,
                          )
                      : null,
                ),
              if (remote != null && remote.media.isNotEmpty && widget.hasFullAccess) ...[
                const SizedBox(height: 8),
                for (final item in remote.media)
                  if (item.kind == 'image')
                    _WorkspaceImageCard(
                      controller: widget.controller,
                      archiveKey: widget.archiveKey,
                      relativePath: item.relativePath,
                      label: item.filename,
                    )
                  else
                    _WorkspaceVideoCard(
                      controller: widget.controller,
                      archiveKey: widget.archiveKey,
                      item: item,
                    ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _AttachmentBadge extends StatelessWidget {
  final RemoteAttachmentItem att;

  const _AttachmentBadge({required this.att});

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    Uint8List? thumbBytes;
    if (att.previewDataUrl.startsWith('data:image/') &&
        att.previewDataUrl.contains(',')) {
      try {
        thumbBytes = base64Decode(att.previewDataUrl.split(',').last);
      } catch (_) {}
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
      decoration: BoxDecoration(
        color: scheme.surface.withValues(alpha: 0.78),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: scheme.outlineVariant),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (thumbBytes != null)
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: Image.memory(
                thumbBytes,
                width: 28,
                height: 28,
                fit: BoxFit.cover,
              ),
            )
          else
            Icon(Icons.attach_file, size: 15, color: scheme.primary),
          const SizedBox(width: 6),
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 160),
            child: Text(
              att.name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.labelSmall,
            ),
          ),
        ],
      ),
    );
  }
}

class _WorkspaceImageCard extends StatefulWidget {
  final RemoteController controller;
  final String archiveKey;
  final String relativePath;
  final String label;

  const _WorkspaceImageCard({
    required this.controller,
    required this.archiveKey,
    required this.relativePath,
    required this.label,
  });

  @override
  State<_WorkspaceImageCard> createState() => _WorkspaceImageCardState();
}

class _WorkspaceImageCardState extends State<_WorkspaceImageCard> {
  late Future<Uint8List?> _future;

  @override
  void initState() {
    super.initState();
    _future = widget.controller.fetchWorkspaceMediaBytes(
      archiveKey: widget.archiveKey,
      relativePath: widget.relativePath,
    );
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return FutureBuilder<Uint8List?>(
      future: _future,
      builder: (ctx, snap) {
        if (snap.connectionState == ConnectionState.waiting) {
          return Container(
            height: 120,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: scheme.surfaceContainerHighest,
              borderRadius: BorderRadius.circular(10),
            ),
            child: const CircularProgressIndicator(strokeWidth: 2),
          );
        }
        final bytes = snap.data;
        if (bytes == null || bytes.isEmpty) {
          return Text(
            '[工作区图片：${widget.label}]',
            style: Theme.of(context).textTheme.labelSmall,
          );
        }
        return GestureDetector(
          onTap: () {
            showDialog<void>(
              context: context,
              builder: (_) => Dialog(
                child: InteractiveViewer(
                  child: Image.memory(bytes, fit: BoxFit.contain),
                ),
              ),
            );
          },
          child: ClipRRect(
            borderRadius: BorderRadius.circular(10),
            child: Image.memory(
              bytes,
              fit: BoxFit.cover,
              height: 180,
              width: double.infinity,
            ),
          ),
        );
      },
    );
  }
}

class _WorkspaceVideoCard extends StatefulWidget {
  final RemoteController controller;
  final String archiveKey;
  final RemoteMediaItem item;

  const _WorkspaceVideoCard({
    required this.controller,
    required this.archiveKey,
    required this.item,
  });

  @override
  State<_WorkspaceVideoCard> createState() => _WorkspaceVideoCardState();
}

class _WorkspaceVideoCardState extends State<_WorkspaceVideoCard> {
  bool _downloading = false;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final sizeMb = (widget.item.size / (1024 * 1024)).toStringAsFixed(1);
    return Container(
      margin: const EdgeInsets.only(top: 6),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: scheme.outlineVariant),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.movie_outlined, color: scheme.primary, size: 18),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  '${widget.item.filename} · $sizeMb MB',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.labelMedium?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _downloading
                      ? null
                      : () async {
                          setState(() => _downloading = true);
                          try {
                            final f = await widget.controller.downloadWorkspaceMediaToTemp(
                              archiveKey: widget.archiveKey,
                              relativePath: widget.item.relativePath,
                              filename: widget.item.filename,
                            );
                            if (f != null && context.mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(content: Text('已缓存视频到应用临时目录：${widget.item.filename}')),
                              );
                            }
                          } finally {
                            if (mounted) setState(() => _downloading = false);
                          }
                        },
                  icon: _downloading
                      ? const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.download_outlined, size: 16),
                  label: Text(_downloading ? '缓存中…' : '缓存到手机'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: FilledButton.tonalIcon(
                  onPressed: () => widget.controller.openMediaOnDesktop(
                    archiveKey: widget.archiveKey,
                    relativePath: widget.item.relativePath,
                  ),
                  icon: const Icon(Icons.desktop_windows_outlined, size: 16),
                  label: const Text('电脑打开'),
                ),
              ),
            ],
          ),
        ],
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
