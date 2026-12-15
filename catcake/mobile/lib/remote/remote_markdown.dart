import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

String formatThinkingDurationLabel(int ms) {
  final clamped = ms < 0 ? 0 : ms;
  if (clamped < 1000) return '${clamped}ms';
  final sec = clamped / 1000.0;
  if (sec < 60) return '${sec.toStringAsFixed(1)}s';
  final mins = (sec / 60).floor();
  final remSec = (sec % 60).round();
  return '$mins分$remSec秒';
}

class RemoteThinkingCard extends StatefulWidget {
  final String thinkingText;
  final int durationMs;
  final bool isLive;
  final bool initiallyExpanded;

  const RemoteThinkingCard({
    super.key,
    required this.thinkingText,
    this.durationMs = 0,
    this.isLive = false,
    this.initiallyExpanded = false,
  });

  @override
  State<RemoteThinkingCard> createState() => _RemoteThinkingCardState();
}

class _RemoteThinkingCardState extends State<RemoteThinkingCard>
    with SingleTickerProviderStateMixin {
  late bool _expanded;
  late int _displayMs;
  Timer? _clockTimer;

  @override
  void initState() {
    super.initState();
    _expanded = widget.initiallyExpanded;
    _displayMs = widget.durationMs;
    _syncClock();
  }

  @override
  void didUpdateWidget(covariant RemoteThinkingCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.durationMs != oldWidget.durationMs || widget.isLive != oldWidget.isLive) {
      _displayMs = widget.durationMs;
      _syncClock();
    }
  }

  void _syncClock() {
    _clockTimer?.cancel();
    _clockTimer = null;
    if (widget.isLive) {
      _clockTimer = Timer.periodic(const Duration(milliseconds: 250), (_) {
        if (!mounted) return;
        setState(() {
          _displayMs += 250;
        });
      });
    }
  }

  @override
  void dispose() {
    _clockTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final durText = _displayMs > 0 ? ' · ${formatThinkingDurationLabel(_displayMs)}' : '';
    final headerText = widget.isLive
        ? '正在深度思考$durText'
        : '已深度思考$durText';

    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerLow,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(
          color: widget.isLive
              ? scheme.primary.withValues(alpha: 0.45)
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
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
              child: Row(
                children: [
                  if (widget.isLive)
                    const SizedBox(
                      width: 13,
                      height: 13,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  else
                    Icon(
                      Icons.psychology_outlined,
                      size: 16,
                      color: scheme.primary,
                    ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      headerText,
                      style: theme.textTheme.labelMedium?.copyWith(
                        color: widget.isLive ? scheme.primary : scheme.onSurfaceVariant,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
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
            duration: const Duration(milliseconds: 180),
            curve: Curves.easeOutCubic,
            child: _expanded
                ? Padding(
                    padding: const EdgeInsets.fromLTRB(10, 0, 10, 10),
                    child: SelectableText(
                      widget.thinkingText.trim().isEmpty
                          ? '正在整理思路…'
                          : widget.thinkingText.trim(),
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: scheme.onSurfaceVariant,
                        height: 1.45,
                      ),
                    ),
                  )
                : const SizedBox.shrink(),
          ),
        ],
      ),
    );
  }
}

sealed class _MdBlock {
  const _MdBlock();
}

class _ThinkMdBlock extends _MdBlock {
  final String text;
  final bool closed;
  const _ThinkMdBlock(this.text, {required this.closed});
}

class _HeadingMdBlock extends _MdBlock {
  final int level;
  final String text;
  const _HeadingMdBlock(this.level, this.text);
}

class _CodeFenceMdBlock extends _MdBlock {
  final String lang;
  final String code;
  const _CodeFenceMdBlock(this.lang, this.code);
}

class _MathMdBlock extends _MdBlock {
  final String tex;
  const _MathMdBlock(this.tex);
}

class _TableMdBlock extends _MdBlock {
  final List<String> headers;
  final List<TextAlign> alignments;
  final List<List<String>> rows;
  const _TableMdBlock(this.headers, this.alignments, this.rows);
}

class _CalloutMdBlock extends _MdBlock {
  final String kind;
  final List<_MdBlock> children;
  const _CalloutMdBlock(this.kind, this.children);
}

class _BlockquoteMdBlock extends _MdBlock {
  final List<_MdBlock> children;
  const _BlockquoteMdBlock(this.children);
}

class _ListItemData {
  final String text;
  final bool? checked;
  final List<_MdBlock> subBlocks;
  const _ListItemData({
    required this.text,
    this.checked,
    this.subBlocks = const [],
  });
}

class _ListMdBlock extends _MdBlock {
  final bool ordered;
  final int start;
  final List<_ListItemData> items;
  const _ListMdBlock({
    required this.ordered,
    required this.start,
    required this.items,
  });
}

class _HrMdBlock extends _MdBlock {
  const _HrMdBlock();
}

class _ParagraphMdBlock extends _MdBlock {
  final String text;
  const _ParagraphMdBlock(this.text);
}

class _ImageMdBlock extends _MdBlock {
  final String alt;
  final String path;
  const _ImageMdBlock(this.alt, this.path);
}

class RemoteMarkdownView extends StatelessWidget {
  final String markdown;
  final bool isLiveDraft;
  final int thinkDurationMs;
  final Color? textColor;
  final Widget Function(String path, String alt)? workspaceImageBuilder;

  const RemoteMarkdownView({
    super.key,
    required this.markdown,
    this.isLiveDraft = false,
    this.thinkDurationMs = 0,
    this.textColor,
    this.workspaceImageBuilder,
  });

  static final _fenceOpenRe = RegExp(r'^ {0,3}(`{3,}|~{3,})(.*)$');
  static final _thinkOpenRe = RegExp(r'^ {0,3}<think>(.*)$', caseSensitive: false);
  static final _thinkCloseRe = RegExp(r'</think>', caseSensitive: false);
  static final _hrRe = RegExp(r'^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$');
  static final _atxHeadingRe = RegExp(r'^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$');
  static final _ulRe = RegExp(r'^([ \t]*)([-*+])(?:[ \t]+(.*)|[ \t]*)$');
  static final _olRe = RegExp(r'^([ \t]*)(\d{1,9})([.)])(?:[ \t]+(.*)|[ \t]*)$');
  static final _blockquoteRe = RegExp(r'^ {0,3}> ?(.*)$');
  static final _taskRe = RegExp(r'^\[([ xX])\](?:[ \t]+|$)');
  static final _calloutRe = RegExp(
    r'^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\n?|[ \t]+)?',
    caseSensitive: false,
  );
  static final _standaloneImageRe = RegExp(r'^!\[([^\]]*)\]\(([^)\s]+)\)$');

  List<_MdBlock> _parseBlocks(String source) {
    final normalized = source.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
    final lines = normalized.split('\n');
    final blocks = <_MdBlock>[];
    var i = 0;

    while (i < lines.length) {
      final line = lines[i];
      if (line.trim().isEmpty) {
        i += 1;
        continue;
      }

      // 1. <think>...</think>
      final thinkMatch = _thinkOpenRe.firstMatch(line);
      if (thinkMatch != null) {
        final buf = <String>[];
        final first = thinkMatch.group(1) ?? '';
        final closeInFirst = _thinkCloseRe.firstMatch(first);
        if (closeInFirst != null) {
          buf.add(first.substring(0, closeInFirst.start));
          blocks.add(_ThinkMdBlock(buf.join('\n').trim(), closed: true));
          final rest = first.substring(closeInFirst.end).trim();
          if (rest.isNotEmpty) {
            lines[i] = rest;
          } else {
            i += 1;
          }
          continue;
        }
        if (first.isNotEmpty) buf.add(first);
        i += 1;
        var closed = false;
        while (i < lines.length) {
          final cur = lines[i];
          final cm = _thinkCloseRe.firstMatch(cur);
          if (cm != null) {
            final before = cur.substring(0, cm.start);
            if (before.isNotEmpty) buf.add(before);
            closed = true;
            final after = cur.substring(cm.end).trim();
            if (after.isNotEmpty) {
              lines[i] = after;
            } else {
              i += 1;
            }
            break;
          }
          buf.add(cur);
          i += 1;
        }
        blocks.add(_ThinkMdBlock(buf.join('\n').trim(), closed: closed));
        continue;
      }

      // 2. Code fence
      final fenceMatch = _fenceOpenRe.firstMatch(line);
      if (fenceMatch != null) {
        final fence = fenceMatch.group(1)!;
        final fenceChar = fence[0];
        final fenceLen = fence.length;
        final info = (fenceMatch.group(2) ?? '').trim();
        final lang = info.split(RegExp(r'\s+')).first.toLowerCase();
        if (!(fenceChar == '`' && info.contains('`'))) {
          final codeLines = <String>[];
          i += 1;
          while (i < lines.length) {
            final cur = lines[i];
            final closeM = RegExp('^ {0,3}($fenceChar{$fenceLen,})[ \\t]*\$').firstMatch(cur);
            if (closeM != null) {
              i += 1;
              break;
            }
            codeLines.add(cur);
            i += 1;
          }
          blocks.add(_CodeFenceMdBlock(lang, codeLines.join('\n')));
          continue;
        }
      }

      // 3. Display Math $$...$$ or \[...\]
      final trimmed = line.trim();
      if (trimmed.startsWith(r'$$') || trimmed.startsWith(r'\[')) {
        final isBracket = trimmed.startsWith(r'\[');
        final openTok = isBracket ? r'\[' : r'$$';
        final closeTok = isBracket ? r'\]' : r'$$';
        if (trimmed.length > openTok.length + closeTok.length && trimmed.endsWith(closeTok)) {
          final inner = trimmed.substring(openTok.length, trimmed.length - closeTok.length).trim();
          blocks.add(_MathMdBlock(inner));
          i += 1;
          continue;
        }
        final mathLines = <String>[];
        final afterOpen = trimmed.substring(openTok.length).trim();
        if (afterOpen.isNotEmpty) mathLines.add(afterOpen);
        i += 1;
        while (i < lines.length) {
          final curTrim = lines[i].trim();
          if (curTrim.endsWith(closeTok)) {
            final before = curTrim.substring(0, curTrim.length - closeTok.length).trim();
            if (before.isNotEmpty) mathLines.add(before);
            i += 1;
            break;
          }
          mathLines.add(lines[i]);
          i += 1;
        }
        blocks.add(_MathMdBlock(mathLines.join('\n').trim()));
        continue;
      }

      // 4. Heading
      final headingMatch = _atxHeadingRe.firstMatch(line);
      if (headingMatch != null) {
        final level = headingMatch.group(1)!.length;
        final text = headingMatch.group(2)!.replaceFirst(RegExp(r'\s+#+\s*$'), '').trim();
        blocks.add(_HeadingMdBlock(level, text));
        i += 1;
        continue;
      }

      // 5. Horizontal rule
      if (_hrRe.hasMatch(line)) {
        blocks.add(const _HrMdBlock());
        i += 1;
        continue;
      }

      // 6. GFM Table
      if (line.contains('|') && i + 1 < lines.length) {
        final headerCells = _splitTableRow(line);
        final alignments = _parseTableDelimiter(lines[i + 1], headerCells?.length ?? 0);
        if (headerCells != null && alignments != null) {
          i += 2;
          final rows = <List<String>>[];
          while (i < lines.length) {
            final rowLine = lines[i];
            if (rowLine.trim().isEmpty || !rowLine.contains('|')) break;
            final cells = _splitTableRow(rowLine);
            if (cells == null) break;
            while (cells.length < headerCells.length) {
              cells.add('');
            }
            if (cells.length > headerCells.length) {
              cells.length = headerCells.length;
            }
            rows.add(cells);
            i += 1;
          }
          blocks.add(_TableMdBlock(headerCells, alignments, rows));
          continue;
        }
      }

      // 7. Blockquote / Callout
      if (_blockquoteRe.hasMatch(line)) {
        final quoteLines = <String>[];
        while (i < lines.length) {
          final bq = _blockquoteRe.firstMatch(lines[i]);
          if (bq == null) break;
          quoteLines.add(bq.group(1) ?? '');
          i += 1;
        }
        final joined = quoteLines.join('\n');
        final calloutMatch = _calloutRe.firstMatch(joined);
        if (calloutMatch != null) {
          final kind = calloutMatch.group(1)!.toLowerCase();
          final rest = joined.substring(calloutMatch.end);
          blocks.add(_CalloutMdBlock(kind, _parseBlocks(rest)));
        } else {
          blocks.add(_BlockquoteMdBlock(_parseBlocks(joined)));
        }
        continue;
      }

      // 8. Lists
      final ulM = _ulRe.firstMatch(line);
      final olM = ulM == null ? _olRe.firstMatch(line) : null;
      if (ulM != null || olM != null) {
        final ordered = olM != null;
        final baseIndent =
            olM != null ? _leadingSpaces(olM.group(1)!) : _leadingSpaces(ulM!.group(1)!);
        final start = olM != null ? (int.tryParse(olM.group(2)!) ?? 1) : 1;
        final items = <_ListItemData>[];
        while (i < lines.length) {
          final cur = lines[i];
          final mUl = !ordered ? _ulRe.firstMatch(cur) : null;
          final mOl = ordered ? _olRe.firstMatch(cur) : null;
          if (mUl == null && mOl == null) break;
          final indent = ordered ? _leadingSpaces(mOl!.group(1)!) : _leadingSpaces(mUl!.group(1)!);
          if (indent > baseIndent + 1) break;
          var itemText = (ordered ? mOl!.group(4) : mUl!.group(3)) ?? '';
          // Content column of this item: marker + one space ("- " = 2, "1. " = 3, "10. " = 4).
          final markerWidth = ordered ? mOl!.group(2)!.length + 2 : 2;
          final contentIndent = indent + markerWidth;
          bool? checked;
          final tm = _taskRe.firstMatch(itemText);
          if (tm != null) {
            checked = tm.group(1)!.toLowerCase() == 'x';
            itemText = itemText.substring(tm.end);
          }
          i += 1;
          final subLines = <String>[];
          while (i < lines.length) {
            final next = lines[i];
            if (next.trim().isEmpty) {
              // A blank line only continues this item when the following non-blank line is indented under it.
              var j = i + 1;
              while (j < lines.length && lines[j].trim().isEmpty) {
                j += 1;
              }
              if (j < lines.length && _leadingSpaces(lines[j]) >= indent + 2) {
                i = j;
                continue;
              }
              break;
            }
            final nextIndent = _leadingSpaces(next);
            if (nextIndent >= indent + 2) {
              subLines.add(_stripIndent(next, nextIndent < contentIndent ? nextIndent : contentIndent));
              i += 1;
            } else {
              break;
            }
          }
          items.add(_ListItemData(
            text: itemText,
            checked: checked,
            subBlocks: subLines.isNotEmpty ? _parseBlocks(subLines.join('\n')) : const [],
          ));
        }
        blocks.add(_ListMdBlock(ordered: ordered, start: start, items: items));
        continue;
      }

      // 9. Standalone image
      final imgMatch = _standaloneImageRe.firstMatch(trimmed);
      if (imgMatch != null) {
        blocks.add(_ImageMdBlock(imgMatch.group(1) ?? '', imgMatch.group(2) ?? ''));
        i += 1;
        continue;
      }

      // 10. Paragraph (collect consecutive non-block lines)
      final paraLines = <String>[line];
      i += 1;
      while (i < lines.length) {
        final next = lines[i];
        if (next.trim().isEmpty ||
            _fenceOpenRe.hasMatch(next) ||
            _thinkOpenRe.hasMatch(next) ||
            _atxHeadingRe.hasMatch(next) ||
            _hrRe.hasMatch(next) ||
            _blockquoteRe.hasMatch(next) ||
            _ulRe.hasMatch(next) ||
            _olRe.hasMatch(next) ||
            next.trim().startsWith(r'$$') ||
            next.trim().startsWith(r'\[') ||
            _standaloneImageRe.hasMatch(next.trim())) {
          break;
        }
        if (next.contains('|') &&
            i + 1 < lines.length &&
            _parseTableDelimiter(lines[i + 1], _splitTableRow(next)?.length ?? 0) != null) {
          break;
        }
        paraLines.add(next);
        i += 1;
      }
      blocks.add(_ParagraphMdBlock(paraLines.join('\n')));
    }

    return blocks;
  }

  int _leadingSpaces(String s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      final c = s[i];
      if (c == ' ') {
        n += 1;
      } else if (c == '\t') {
        n += 4;
      } else {
        break;
      }
    }
    return n;
  }

  /// Removes up to [columns] columns of leading whitespace (tabs count as 4), keeping deeper relative indentation.
  String _stripIndent(String s, int columns) {
    var removed = 0;
    var idx = 0;
    while (idx < s.length && removed < columns) {
      final c = s[idx];
      if (c == ' ') {
        removed += 1;
      } else if (c == '\t') {
        removed += 4;
      } else {
        break;
      }
      idx += 1;
    }
    return s.substring(idx);
  }

  List<String>? _splitTableRow(String line) {
    var trimmed = line.trim();
    if (!trimmed.contains('|')) return null;
    if (trimmed.startsWith('|')) trimmed = trimmed.substring(1);
    if (trimmed.endsWith('|') && !trimmed.endsWith(r'\|')) {
      trimmed = trimmed.substring(0, trimmed.length - 1);
    }
    return trimmed.split('|').map((c) => c.trim()).toList();
  }

  List<TextAlign>? _parseTableDelimiter(String line, int expectedCols) {
    if (!line.contains('-')) return null;
    final cells = _splitTableRow(line);
    if (cells == null || cells.isEmpty) return null;
    if (expectedCols > 0 && cells.length != expectedCols) return null;
    final out = <TextAlign>[];
    for (final cell in cells) {
      if (!RegExp(r'^:?-{1,}:?$').hasMatch(cell)) return null;
      final left = cell.startsWith(':');
      final right = cell.endsWith(':');
      if (left && right) {
        out.add(TextAlign.center);
      } else if (right) {
        out.add(TextAlign.right);
      } else {
        out.add(TextAlign.left);
      }
    }
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final blocks = _parseBlocks(markdown);
    if (blocks.isEmpty) {
      return SelectableText(
        markdown,
        style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: textColor),
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var idx = 0; idx < blocks.length; idx++) ...[
          _buildBlock(context, blocks[idx]),
          if (idx < blocks.length - 1) const SizedBox(height: 8),
        ],
      ],
    );
  }

  Widget _buildBlock(BuildContext context, _MdBlock block, {int listDepth = 0}) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final baseColor = textColor ?? scheme.onSurface;

    switch (block) {
      case _ThinkMdBlock():
        return RemoteThinkingCard(
          thinkingText: block.text,
          durationMs: thinkDurationMs,
          isLive: isLiveDraft && !block.closed,
          initiallyExpanded: isLiveDraft && !block.closed,
        );
      case _HeadingMdBlock():
        final sizes = <int, double>{1: 20, 2: 18, 3: 16, 4: 15, 5: 14, 6: 13};
        return SelectableText.rich(
          _buildInlineSpan(
            context,
            block.text,
            TextStyle(
              fontSize: sizes[block.level] ?? 15,
              fontWeight: FontWeight.w700,
              color: baseColor,
              height: 1.35,
            ),
          ),
        );
      case _CodeFenceMdBlock():
        return _CodeBlockCard(lang: block.lang, code: block.code);
      case _MathMdBlock():
        return Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: scheme.surfaceContainerLow,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: scheme.outlineVariant),
          ),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: SelectableText(
              _formatLatexPretty(block.tex),
              style: TextStyle(
                fontFamily: 'monospace',
                fontSize: 14,
                color: baseColor,
                height: 1.45,
              ),
            ),
          ),
        );
      case _TableMdBlock():
        return SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: Table(
              defaultColumnWidth: const IntrinsicColumnWidth(),
              border: TableBorder.all(color: scheme.outlineVariant, width: 1),
              children: [
                TableRow(
                  decoration: BoxDecoration(color: scheme.surfaceContainerHigh),
                  children: [
                    for (var c = 0; c < block.headers.length; c++)
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                        child: Text(
                          _formatLatexInlineText(block.headers[c]),
                          textAlign: block.alignments[c],
                          style: theme.textTheme.labelMedium?.copyWith(
                            fontWeight: FontWeight.w700,
                            color: baseColor,
                          ),
                        ),
                      ),
                  ],
                ),
                for (final row in block.rows)
                  TableRow(
                    children: [
                      for (var c = 0; c < row.length; c++)
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                          child: SelectableText.rich(
                            _buildInlineSpan(
                              context,
                              row[c],
                              theme.textTheme.bodySmall?.copyWith(color: baseColor) ??
                                  TextStyle(fontSize: 13, color: baseColor),
                            ),
                            textAlign: c < block.alignments.length
                                ? block.alignments[c]
                                : TextAlign.left,
                          ),
                        ),
                    ],
                  ),
              ],
            ),
          ),
        );
      case _CalloutMdBlock():
        final meta = _calloutMeta(block.kind, scheme);
        return Container(
          padding: const EdgeInsets.fromLTRB(12, 8, 10, 10),
          decoration: BoxDecoration(
            color: meta.bg,
            borderRadius: BorderRadius.circular(10),
            border: Border(left: BorderSide(color: meta.accent, width: 4)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Icon(meta.icon, size: 16, color: meta.accent),
                  const SizedBox(width: 6),
                  Text(
                    meta.label,
                    style: theme.textTheme.labelMedium?.copyWith(
                      color: meta.accent,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
              if (block.children.isNotEmpty) ...[
                const SizedBox(height: 4),
                for (final child in block.children) _buildBlock(context, child),
              ],
            ],
          ),
        );
      case _BlockquoteMdBlock():
        return Container(
          padding: const EdgeInsets.fromLTRB(10, 4, 4, 4),
          decoration: BoxDecoration(
            border: Border(
              left: BorderSide(color: scheme.primary.withValues(alpha: 0.5), width: 3),
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (final child in block.children) _buildBlock(context, child),
            ],
          ),
        );
      case _ListMdBlock():
        final bulletGlyph = listDepth == 0 ? '•' : (listDepth == 1 ? '◦' : '▪');
        var longestLabel = 2;
        if (block.ordered) {
          longestLabel = '${block.start + block.items.length - 1}.'.length;
        }
        final markerWidth = block.ordered
            ? (longestLabel * 8.5 + 8).clamp(24.0, 48.0).toDouble()
            : 20.0;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (var idx = 0; idx < block.items.length; idx++)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(
                      width: markerWidth,
                      child: block.items[idx].checked != null
                          ? Icon(
                              block.items[idx].checked!
                                  ? Icons.check_box
                                  : Icons.check_box_outline_blank,
                              size: 16,
                              color: block.items[idx].checked!
                                  ? scheme.primary
                                  : scheme.onSurfaceVariant,
                            )
                          : Text(
                              block.ordered ? '${block.start + idx}.' : bulletGlyph,
                              textAlign: block.ordered ? TextAlign.right : TextAlign.left,
                              style: TextStyle(
                                color: baseColor,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                    ),
                    SizedBox(width: block.ordered ? 6 : 4),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          SelectableText.rich(
                            _buildInlineSpan(
                              context,
                              block.items[idx].text,
                              theme.textTheme.bodyMedium?.copyWith(
                                    color: baseColor,
                                    height: 1.45,
                                  ) ??
                                  TextStyle(fontSize: 14, color: baseColor),
                            ),
                          ),
                          for (final sub in block.items[idx].subBlocks) ...[
                            const SizedBox(height: 4),
                            _buildBlock(context, sub, listDepth: listDepth + 1),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
              ),
          ],
        );
      case _HrMdBlock():
        return Divider(color: scheme.outlineVariant, height: 12);
      case _ImageMdBlock():
        if (workspaceImageBuilder != null) {
          return workspaceImageBuilder!(block.path, block.alt);
        }
        return Text(
          block.alt.isNotEmpty ? '[图片：${block.alt}]' : '[图片：${block.path}]',
          style: theme.textTheme.bodySmall?.copyWith(color: scheme.onSurfaceVariant),
        );
      case _ParagraphMdBlock():
        return SelectableText.rich(
          _buildInlineSpan(
            context,
            block.text,
            theme.textTheme.bodyMedium?.copyWith(
                  color: baseColor,
                  height: 1.5,
                ) ??
                TextStyle(fontSize: 14, color: baseColor, height: 1.5),
          ),
        );
    }
  }

  ({String label, IconData icon, Color accent, Color bg}) _calloutMeta(
    String kind,
    ColorScheme scheme,
  ) {
    switch (kind) {
      case 'tip':
        return (
          label: '提示',
          icon: Icons.lightbulb_outline,
          accent: Colors.teal.shade700,
          bg: Colors.teal.withValues(alpha: 0.08),
        );
      case 'important':
        return (
          label: '重要',
          icon: Icons.priority_high,
          accent: scheme.primary,
          bg: scheme.primary.withValues(alpha: 0.08),
        );
      case 'warning':
        return (
          label: '注意',
          icon: Icons.warning_amber_outlined,
          accent: Colors.amber.shade800,
          bg: Colors.amber.withValues(alpha: 0.1),
        );
      case 'caution':
        return (
          label: '警告',
          icon: Icons.report_outlined,
          accent: scheme.error,
          bg: scheme.error.withValues(alpha: 0.08),
        );
      default:
        return (
          label: '备注',
          icon: Icons.info_outline,
          accent: scheme.secondary,
          bg: scheme.surfaceContainerLow,
        );
    }
  }

  TextSpan _buildInlineSpan(BuildContext context, String text, TextStyle baseStyle) {
    final scheme = Theme.of(context).colorScheme;
    final tokenRe = RegExp(
      r'(`[^`]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\$[^$\n]+\$|\[([^\]]+)\]\((https?://[^\s)]+)\)|https?://[^\s<>\])]+|\*[^*\n]+\*)',
    );
    final spans = <InlineSpan>[];
    var cursor = 0;

    for (final m in tokenRe.allMatches(text)) {
      if (m.start > cursor) {
        spans.add(TextSpan(text: text.substring(cursor, m.start)));
      }
      final tok = m.group(0)!;
      if (tok.startsWith('`') && tok.endsWith('`') && tok.length >= 2) {
        spans.add(
          TextSpan(
            text: ' ${tok.substring(1, tok.length - 1)} ',
            style: baseStyle.copyWith(
              fontFamily: 'monospace',
              fontSize: (baseStyle.fontSize ?? 14) - 1,
              backgroundColor: scheme.surfaceContainerHigh,
            ),
          ),
        );
      } else if ((tok.startsWith('**') && tok.endsWith('**')) ||
          (tok.startsWith('__') && tok.endsWith('__'))) {
        spans.add(
          TextSpan(
            text: tok.substring(2, tok.length - 2),
            style: baseStyle.copyWith(fontWeight: FontWeight.w700),
          ),
        );
      } else if (tok.startsWith('~~') && tok.endsWith('~~')) {
        spans.add(
          TextSpan(
            text: tok.substring(2, tok.length - 2),
            style: baseStyle.copyWith(decoration: TextDecoration.lineThrough),
          ),
        );
      } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length >= 2) {
        spans.add(
          TextSpan(
            text: tok.substring(1, tok.length - 1),
            style: baseStyle.copyWith(fontStyle: FontStyle.italic),
          ),
        );
      } else if (tok.startsWith(r'$') && tok.endsWith(r'$') && tok.length >= 2) {
        spans.add(
          TextSpan(
            text: _formatLatexPretty(tok.substring(1, tok.length - 1)),
            style: baseStyle.copyWith(
              fontFamily: 'monospace',
              color: scheme.primary,
            ),
          ),
        );
      } else if (tok.startsWith('[')) {
        final label = m.group(2) ?? tok;
        final url = m.group(3) ?? '';
        spans.add(
          WidgetSpan(
            alignment: PlaceholderAlignment.baseline,
            baseline: TextBaseline.alphabetic,
            child: GestureDetector(
              onTap: () {
                final uri = Uri.tryParse(url);
                if (uri != null) {
                  launchUrl(uri, mode: LaunchMode.externalApplication);
                }
              },
              child: Text(
                label,
                style: baseStyle.copyWith(
                  color: scheme.primary,
                  decoration: TextDecoration.underline,
                ),
              ),
            ),
          ),
        );
      } else if (tok.startsWith('http://') || tok.startsWith('https://')) {
        spans.add(
          WidgetSpan(
            alignment: PlaceholderAlignment.baseline,
            baseline: TextBaseline.alphabetic,
            child: GestureDetector(
              onTap: () {
                final uri = Uri.tryParse(tok);
                if (uri != null) {
                  launchUrl(uri, mode: LaunchMode.externalApplication);
                }
              },
              child: Text(
                tok,
                style: baseStyle.copyWith(
                  color: scheme.primary,
                  decoration: TextDecoration.underline,
                ),
              ),
            ),
          ),
        );
      } else {
        spans.add(TextSpan(text: tok));
      }
      cursor = m.end;
    }

    if (cursor < text.length) {
      spans.add(TextSpan(text: text.substring(cursor)));
    }
    return TextSpan(style: baseStyle, children: spans);
  }
}

String _formatLatexInlineText(String raw) {
  return raw.replaceAllMapped(RegExp(r'\$([^$\n]+)\$'), (m) => _formatLatexPretty(m.group(1)!));
}

String _formatLatexPretty(String tex) {
  var s = tex.trim();
  s = s.replaceAllMapped(RegExp(r'\\frac\{([^{}]+)\}\{([^{}]+)\}'), (m) => '(${m.group(1)})/(${m.group(2)})');
  s = s.replaceAllMapped(RegExp(r'\\sqrt\{([^{}]+)\}'), (m) => '√(${m.group(1)})');
  const map = {
    r'\times': '×',
    r'\cdot': '·',
    r'\div': '÷',
    r'\pm': '±',
    r'\leq': '≤',
    r'\le': '≤',
    r'\geq': '≥',
    r'\ge': '≥',
    r'\neq': '≠',
    r'\approx': '≈',
    r'\infty': '∞',
    r'\sum': '∑',
    r'\prod': '∏',
    r'\int': '∫',
    r'\partial': '∂',
    r'\nabla': '∇',
    r'\alpha': 'α',
    r'\beta': 'β',
    r'\gamma': 'γ',
    r'\delta': 'δ',
    r'\epsilon': 'ε',
    r'\theta': 'θ',
    r'\lambda': 'λ',
    r'\mu': 'μ',
    r'\pi': 'π',
    r'\sigma': 'σ',
    r'\phi': 'φ',
    r'\omega': 'ω',
    r'\rightarrow': '→',
    r'\to': '→',
    r'\Rightarrow': '⇒',
    r'\leftarrow': '←',
    r'\in': '∈',
    r'\forall': '∀',
    r'\exists': '∃',
  };
  for (final e in map.entries) {
    s = s.replaceAll(e.key, e.value);
  }
  return s;
}

class _CodeBlockCard extends StatefulWidget {
  final String lang;
  final String code;

  const _CodeBlockCard({required this.lang, required this.code});

  @override
  State<_CodeBlockCard> createState() => _CodeBlockCardState();
}

class _CodeBlockCardState extends State<_CodeBlockCard> {
  bool _copied = false;

  Future<void> _copyCode() async {
    await Clipboard.setData(ClipboardData(text: widget.code));
    if (!mounted) return;
    setState(() => _copied = true);
    Future.delayed(const Duration(milliseconds: 1400), () {
      if (mounted) setState(() => _copied = false);
    });
  }

  TextSpan _highlightCode(String code, TextStyle base) {
    final re = RegExp(
      r'(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'
      r"'(?:\\.|[^'\\])*'|"
      r'\b(?:const|let|var|final|async|await|return|if|else|for|while|switch|case|break|continue|class|struct|enum|fn|func|def|import|from|export|extends|implements|try|catch|throw|new|null|true|false|None|True|False|SELECT|FROM|WHERE)\b|\b\d+(?:\.\d+)?\b)',
    );
    final spans = <InlineSpan>[];
    var cursor = 0;
    for (final m in re.allMatches(code)) {
      if (m.start > cursor) {
        spans.add(TextSpan(text: code.substring(cursor, m.start)));
      }
      final tok = m.group(0)!;
      Color color = const Color(0xFFDCE4F2);
      if (tok.startsWith('//') || tok.startsWith('#') || tok.startsWith('/*')) {
        color = const Color(0xFF7D8B9F);
      } else if (tok.startsWith('"') || tok.startsWith("'")) {
        color = const Color(0xFF9EDB8C);
      } else if (RegExp(r'^\d').hasMatch(tok)) {
        color = const Color(0xFFF3B773);
      } else {
        color = const Color(0xFF8AB8FF);
      }
      spans.add(TextSpan(text: tok, style: base.copyWith(color: color)));
      cursor = m.end;
    }
    if (cursor < code.length) {
      spans.add(TextSpan(text: code.substring(cursor)));
    }
    return TextSpan(style: base, children: spans);
  }

  @override
  Widget build(BuildContext context) {
    final displayLang = widget.lang.isEmpty ? 'code' : widget.lang;
    return Container(
      decoration: BoxDecoration(
        color: const Color(0xFF1E222A),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: const Color(0xFF313846)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: const BoxDecoration(
              color: Color(0xFF282D38),
              borderRadius: BorderRadius.vertical(top: Radius.circular(9)),
            ),
            child: Row(
              children: [
                Text(
                  displayLang,
                  style: const TextStyle(
                    fontFamily: 'monospace',
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                    color: Color(0xFFA7B4C9),
                  ),
                ),
                const Spacer(),
                InkWell(
                  onTap: _copyCode,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    child: Text(
                      _copied ? '已复制 ✓' : '复制',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        color: _copied ? const Color(0xFF8BE28B) : const Color(0xFFD6DFEE),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.all(10),
            child: SelectableText.rich(
              _highlightCode(
                widget.code,
                const TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 12.5,
                  height: 1.45,
                  color: Color(0xFFE6ECF5),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
