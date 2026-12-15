import 'package:flutter/material.dart';

import 'remote_models.dart';

class RemoteQuestionCard extends StatefulWidget {
  final RemotePendingQuestion pendingQuestion;
  final bool submitting;
  final Future<void> Function(List<RemoteAnswerItem> answers, bool skipped) onSubmit;

  const RemoteQuestionCard({
    super.key,
    required this.pendingQuestion,
    required this.submitting,
    required this.onSubmit,
  });

  @override
  State<RemoteQuestionCard> createState() => _RemoteQuestionCardState();
}

class _RemoteQuestionCardState extends State<RemoteQuestionCard> {
  final Map<String, Set<String>> _selectedById = {};
  final Map<String, TextEditingController> _customControllers = {};

  @override
  void initState() {
    super.initState();
    _syncControllers();
  }

  @override
  void didUpdateWidget(covariant RemoteQuestionCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.pendingQuestion.requestId != widget.pendingQuestion.requestId) {
      _selectedById.clear();
      for (final ctrl in _customControllers.values) {
        ctrl.dispose();
      }
      _customControllers.clear();
      _syncControllers();
    }
  }

  void _syncControllers() {
    for (final q in widget.pendingQuestion.questions) {
      _selectedById.putIfAbsent(q.id, () => <String>{});
      _customControllers.putIfAbsent(q.id, TextEditingController.new);
    }
  }

  @override
  void dispose() {
    for (final ctrl in _customControllers.values) {
      ctrl.dispose();
    }
    super.dispose();
  }

  void _toggleOption(RemoteQuestion q, String label) {
    setState(() {
      final current = _selectedById.putIfAbsent(q.id, () => <String>{});
      if (q.multiSelect) {
        if (current.contains(label)) {
          current.remove(label);
        } else {
          current.add(label);
        }
      } else {
        current
          ..clear()
          ..add(label);
        _customControllers[q.id]?.clear();
      }
    });
  }

  Future<void> _submit({required bool skipped}) async {
    final answers = skipped
        ? const <RemoteAnswerItem>[]
        : widget.pendingQuestion.questions.map((q) {
            final selected = (_selectedById[q.id] ?? const <String>{}).toList();
            final custom = _customControllers[q.id]?.text.trim();
            return RemoteAnswerItem(
              id: q.id,
              selected: selected,
              custom: (custom != null && custom.isNotEmpty) ? custom : null,
            );
          }).toList();
    await widget.onSubmit(answers, skipped);
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      label: '模型提问卡片',
      child: Card(
        margin: const EdgeInsets.fromLTRB(12, 8, 12, 4),
        color: scheme.tertiaryContainer.withValues(alpha: 0.45),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: scheme.tertiary.withValues(alpha: 0.55)),
        ),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Icon(Icons.help_outline, size: 18, color: scheme.tertiary),
                  const SizedBox(width: 6),
                  Text(
                    '模型向你提问',
                    style: Theme.of(context).textTheme.titleSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 240),
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final q in widget.pendingQuestion.questions) ...[
                        if (q.header.isNotEmpty)
                          Container(
                            margin: const EdgeInsets.only(bottom: 4),
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                            decoration: BoxDecoration(
                              color: scheme.primaryContainer,
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Text(
                              q.header,
                              style: Theme.of(context).textTheme.labelSmall,
                            ),
                          ),
                        Text(
                          q.question,
                          style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                                fontWeight: FontWeight.w600,
                              ),
                        ),
                        const SizedBox(height: 6),
                        if (q.options.isNotEmpty)
                          Wrap(
                            spacing: 6,
                            runSpacing: 6,
                            children: [
                              for (final opt in q.options)
                                Semantics(
                                  button: true,
                                  label: opt.label,
                                  child: FilterChip(
                                    selected: _selectedById[q.id]?.contains(opt.label) ?? false,
                                    label: Text(
                                      opt.description.isNotEmpty
                                          ? '${opt.label} (${opt.description})'
                                          : opt.label,
                                    ),
                                    onSelected: widget.submitting
                                        ? null
                                        : (_) => _toggleOption(q, opt.label),
                                  ),
                                ),
                            ],
                          ),
                        const SizedBox(height: 6),
                        TextField(
                          controller: _customControllers[q.id],
                          enabled: !widget.submitting,
                          decoration: InputDecoration(
                            isDense: true,
                            hintText: q.options.isEmpty ? '请输入你的回答…' : '或输入自定义回答…',
                            border: const OutlineInputBorder(),
                          ),
                          onChanged: (val) {
                            if (!q.multiSelect && val.trim().isNotEmpty) {
                              setState(() => _selectedById[q.id]?.clear());
                            }
                          },
                        ),
                        const SizedBox(height: 10),
                      ],
                    ],
                  ),
                ),
              ),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  Semantics(
                    button: true,
                    label: '跳过提问',
                    child: OutlinedButton(
                      onPressed: widget.submitting ? null : () => _submit(skipped: true),
                      child: const Text('跳过'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Semantics(
                    button: true,
                    label: '提交回答',
                    child: FilledButton(
                      onPressed: widget.submitting ? null : () => _submit(skipped: false),
                      child: Text(widget.submitting ? '提交中…' : '提交回答'),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
