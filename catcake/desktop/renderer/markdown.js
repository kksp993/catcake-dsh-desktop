(function initCatMarkdown(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.catMarkdown = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  'use strict';

  const CALLOUT_LABELS = {
    note: '备注',
    tip: '提示',
    important: '重要',
    warning: '注意',
    caution: '警告',
  };

  const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const THINK_OPEN_RE = /^ {0,3}<think>(.*)$/i;
  const THINK_CLOSE_TAG_RE = /<\/think>/i;
  const HR_RE = /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
  const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$/;
  const SETEXT_RE = /^ {0,3}(=+|-+)[ \t]*$/;
  const BLOCKQUOTE_RE = /^ {0,3}> ?(.*)$/;
  const UL_RE = /^([ \t]*)([-*+])(?:[ \t]+(.*)|[ \t]*)$/;
  const OL_RE = /^([ \t]*)(\d{1,9})([.)])(?:[ \t]+(.*)|[ \t]*)$/;
  const TASK_PREFIX_RE = /^\[([ xX])\](?:[ \t]+|$)/;
  const CALLOUT_PREFIX_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\n?|[ \t]+)?/i;
  const ESCAPABLE_RE = /^[\\`*_[\]()#+\-.!~|<>]/;
  const ASCII_ALNUM_RE = /[A-Za-z0-9]/;

  const KEYWORD_SET = new Set([
    'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
    'debugger', 'def', 'default', 'del', 'delete', 'do', 'elif', 'else', 'enum',
    'except', 'export', 'extends', 'false', 'finally', 'fn', 'for', 'from', 'func',
    'function', 'global', 'if', 'impl', 'import', 'in', 'instanceof', 'interface',
    'is', 'lambda', 'let', 'match', 'mut', 'new', 'none', 'None', 'null', 'or',
    'pass', 'pub', 'raise', 'return', 'self', 'static', 'struct', 'super', 'switch',
    'this', 'throw', 'true', 'True', 'False', 'try', 'type', 'typeof', 'use', 'var',
    'void', 'while', 'with', 'yield', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE',
    'DELETE', 'CREATE', 'TABLE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'GROUP',
    'BY', 'ORDER', 'LIMIT', 'AS', 'AND', 'OR', 'NOT', 'NULL', 'VALUES', 'SET',
  ]);

  function expandTabs(line) {
    return line.replace(/\t/g, '    ');
  }

  function leadingSpaces(line) {
    let count = 0;
    while (count < line.length && (line[count] === ' ' || line[count] === '\t')) {
      count += line[count] === '\t' ? 4 : 1;
    }
    return count;
  }

  function dedentLine(line, indent) {
    let remaining = indent;
    let index = 0;
    while (index < line.length && remaining > 0) {
      if (line[index] === ' ') {
        remaining -= 1;
        index += 1;
      } else if (line[index] === '\t') {
        remaining -= Math.min(remaining, 4);
        index += 1;
      } else {
        break;
      }
    }
    return line.slice(index);
  }

  function sanitizeHttpUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    let candidate = rawUrl.trim();
    if (candidate.startsWith('<') && candidate.endsWith('>') && candidate.length > 2) {
      candidate = candidate.slice(1, -1).trim();
    }
    if (!candidate || /[\u0000-\u0020\u007f]/.test(candidate)) return '';
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return parsed.toString();
    } catch {
      return '';
    }
  }

  function matchFenceOpen(line) {
    const match = FENCE_OPEN_RE.exec(line);
    if (!match) return null;
    const fence = match[1];
    const info = match[2].trim();
    if (fence[0] === '`' && info.includes('`')) return null;
    const lang = (info.split(/\s+/)[0] || '').toLowerCase();
    return { char: fence[0], length: fence.length, lang };
  }

  function isFenceClose(line, fence) {
    const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    return Boolean(match && match[1][0] === fence.char && match[1].length >= fence.length);
  }

  function splitTableRow(line) {
    let trimmed = line.trim();
    if (!trimmed.includes('|')) return null;
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

    const cells = [];
    let current = '';
    let index = 0;
    while (index < trimmed.length) {
      const ch = trimmed[index];
      if (ch === '\\' && index + 1 < trimmed.length) {
        if (trimmed[index + 1] === '|') {
          current += '|';
        } else {
          current += ch + trimmed[index + 1];
        }
        index += 2;
        continue;
      }
      if (ch === '`') {
        let ticks = 0;
        while (index + ticks < trimmed.length && trimmed[index + ticks] === '`') ticks += 1;
        const closeIndex = findClosingBackticks(trimmed, index + ticks, ticks);
        if (closeIndex !== -1) {
          current += trimmed.slice(index, closeIndex + ticks).replace(/\\\|/g, '|');
          index = closeIndex + ticks;
          continue;
        }
        current += trimmed.slice(index, index + ticks);
        index += ticks;
        continue;
      }
      if (ch === '|') {
        cells.push(current.trim());
        current = '';
        index += 1;
        continue;
      }
      current += ch;
      index += 1;
    }
    cells.push(current.trim());
    return cells;
  }

  function parseTableDelimiter(line, expectedColumns) {
    if (!line || !line.includes('-')) return null;
    const cells = splitTableRow(line);
    if (!cells || cells.length === 0) return null;
    if (expectedColumns > 0 && cells.length !== expectedColumns) return null;
    const alignments = [];
    for (const cell of cells) {
      if (!/^:?-{1,}:?$/.test(cell)) return null;
      const left = cell.startsWith(':');
      const right = cell.endsWith(':');
      if (left && right) alignments.push('center');
      else if (right) alignments.push('right');
      else alignments.push('left');
    }
    return alignments;
  }

  function matchListStart(line, allowNonOneOrdered = true) {
    const ulMatch = UL_RE.exec(line);
    if (ulMatch) {
      const indent = expandTabs(ulMatch[1]).length;
      if (indent > 3) return null;
      const markerWidth = ulMatch[2].length + 1;
      return {
        ordered: false,
        marker: ulMatch[2],
        start: 1,
        indent,
        contentIndent: indent + markerWidth,
        firstLine: ulMatch[3] || '',
      };
    }
    const olMatch = OL_RE.exec(line);
    if (olMatch) {
      const indent = expandTabs(olMatch[1]).length;
      if (indent > 3) return null;
      const start = Number(olMatch[2]);
      if (!allowNonOneOrdered && start !== 1) return null;
      const markerWidth = olMatch[2].length + 1 + 1;
      return {
        ordered: true,
        marker: olMatch[3],
        start,
        indent,
        contentIndent: indent + markerWidth,
        firstLine: olMatch[4] || '',
      };
    }
    return null;
  }

  function isMathFenceStart(lines, index) {
    const line = lines[index];
    if (!/^ {0,3}\$\$/.test(line)) return false;
    const trimmed = line.trim();
    if (trimmed === '$$') return true;
    return trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4;
  }

  function parseBlocks(lines) {
    const blocks = [];
    let index = 0;

    while (index < lines.length) {
      const line = lines[index];
      if (/^[ \t]*$/.test(line)) {
        index += 1;
        continue;
      }

      // 1. <think>...</think>
      const thinkMatch = THINK_OPEN_RE.exec(line);
      if (thinkMatch) {
        const innerLines = [];
        let firstRest = thinkMatch[1];
        let closed = false;
        const sameLineClose = THINK_CLOSE_TAG_RE.exec(firstRest);
        if (sameLineClose) {
          const beforeClose = firstRest.slice(0, sameLineClose.index).trim();
          const afterClose = firstRest.slice(sameLineClose.index + sameLineClose[0].length).trim();
          if (beforeClose) innerLines.push(beforeClose);
          closed = true;
          index += 1;
          blocks.push({ type: 'think', closed, children: parseBlocks(innerLines) });
          if (afterClose) {
            lines = [...lines.slice(0, index), afterClose, ...lines.slice(index)];
          }
          continue;
        }
        if (firstRest.trim()) innerLines.push(firstRest);
        index += 1;
        while (index < lines.length) {
          const current = lines[index];
          const closeMatch = THINK_CLOSE_TAG_RE.exec(current);
          if (closeMatch) {
            const beforeClose = current.slice(0, closeMatch.index);
            const afterClose = current.slice(closeMatch.index + closeMatch[0].length).trim();
            if (beforeClose.trim()) innerLines.push(beforeClose);
            closed = true;
            index += 1;
            if (afterClose) {
              lines = [...lines.slice(0, index), afterClose, ...lines.slice(index)];
            }
            break;
          }
          innerLines.push(current);
          index += 1;
        }
        blocks.push({ type: 'think', closed, children: parseBlocks(innerLines) });
        continue;
      }

      // 2. Fenced code block
      const fence = matchFenceOpen(line);
      if (fence) {
        const codeLines = [];
        index += 1;
        while (index < lines.length) {
          if (isFenceClose(lines[index], fence)) {
            index += 1;
            break;
          }
          codeLines.push(lines[index]);
          index += 1;
        }
        blocks.push({ type: 'code', lang: fence.lang, code: codeLines.join('\n') });
        continue;
      }

      // 3. Display Math ($$ ... $$)
      if (isMathFenceStart(lines, index)) {
        const trimmed = line.trim();
        if (trimmed.length > 4 && trimmed.startsWith('$$') && trimmed.endsWith('$$')) {
          blocks.push({ type: 'math', tex: trimmed.slice(2, -2).trim() });
          index += 1;
          continue;
        }
        const mathLines = [];
        const rest = trimmed.slice(2).trim();
        if (rest) mathLines.push(rest);
        index += 1;
        while (index < lines.length) {
          const currentTrimmed = lines[index].trim();
          if (currentTrimmed.endsWith('$$')) {
            const before = currentTrimmed.slice(0, -2).trim();
            if (before) mathLines.push(before);
            index += 1;
            break;
          }
          mathLines.push(lines[index]);
          index += 1;
        }
        blocks.push({ type: 'math', tex: mathLines.join('\n').trim() });
        continue;
      }

      // 4. ATX Heading
      const headingMatch = ATX_HEADING_RE.exec(line);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const rawText = headingMatch[2].replace(/[ \t]+#+[ \t]*$/, '').replace(/^#+[ \t]*$/, '').trim();
        blocks.push({ type: 'heading', level, inlines: parseInline(rawText) });
        index += 1;
        continue;
      }

      // 5. Horizontal Rule
      if (HR_RE.test(line)) {
        blocks.push({ type: 'hr' });
        index += 1;
        continue;
      }

      // 6. Blockquote / GFM Callout
      if (BLOCKQUOTE_RE.test(line)) {
        const quoteLines = [];
        while (index < lines.length) {
          const quoteMatch = BLOCKQUOTE_RE.exec(lines[index]);
          if (quoteMatch) {
            quoteLines.push(quoteMatch[1]);
            index += 1;
          } else if (/^[ \t]*$/.test(lines[index])) {
            break;
          } else if (
            matchFenceOpen(lines[index]) ||
            ATX_HEADING_RE.test(lines[index]) ||
            HR_RE.test(lines[index]) ||
            matchListStart(lines[index], false)
          ) {
            break;
          } else if (quoteLines.length > 0 && quoteLines[quoteLines.length - 1].trim() !== '') {
            quoteLines.push(lines[index]);
            index += 1;
          } else {
            break;
          }
        }
        let callout = '';
        let children = parseBlocks(quoteLines);
        if (children.length > 0 && children[0].type === 'paragraph') {
          const firstRaw = quoteLines[0] || '';
          const calloutMatch = CALLOUT_PREFIX_RE.exec(firstRaw.trim());
          if (calloutMatch) {
            callout = calloutMatch[1].toLowerCase();
            const updatedLines = [...quoteLines];
            updatedLines[0] = updatedLines[0].replace(CALLOUT_PREFIX_RE, '').trimStart();
            if (!updatedLines[0].trim()) updatedLines.shift();
            children = parseBlocks(updatedLines);
          }
        }
        blocks.push({ type: 'blockquote', callout, children });
        continue;
      }

      // 7. GFM Table
      if (index + 1 < lines.length && line.includes('|')) {
        const headerCells = splitTableRow(line);
        const alignments = headerCells ? parseTableDelimiter(lines[index + 1], headerCells.length) : null;
        if (headerCells && alignments) {
          const rows = [];
          index += 2;
          while (index < lines.length) {
            const rowLine = lines[index];
            if (/^[ \t]*$/.test(rowLine)) break;
            if (
              matchFenceOpen(rowLine) ||
              ATX_HEADING_RE.test(rowLine) ||
              HR_RE.test(rowLine) ||
              BLOCKQUOTE_RE.test(rowLine) ||
              !rowLine.includes('|')
            ) {
              break;
            }
            const parsedCells = splitTableRow(rowLine);
            if (!parsedCells) break;
            const normalized = [];
            for (let col = 0; col < alignments.length; col += 1) {
              normalized.push(parseInline(parsedCells[col] ?? ''));
            }
            rows.push(normalized);
            index += 1;
          }
          blocks.push({
            type: 'table',
            alignments,
            headers: headerCells.map((cell) => parseInline(cell)),
            rows,
          });
          continue;
        }
      }

      // 8. Lists (Ordered & Unordered, nested, task list)
      const listStart = matchListStart(line, true);
      if (listStart) {
        const listNode = {
          type: 'list',
          ordered: listStart.ordered,
          start: listStart.start,
          tight: true,
          items: [],
        };
        const markerType = listStart.ordered ? `ol:${listStart.marker}` : `ul:${listStart.marker}`;

        while (index < lines.length) {
          const itemMatch = matchListStart(lines[index], true);
          if (!itemMatch) break;
          const itemType = itemMatch.ordered ? `ol:${itemMatch.marker}` : `ul:${itemMatch.marker}`;
          if (itemType !== markerType || Math.abs(itemMatch.indent - listStart.indent) > 3) break;

          const itemLines = [itemMatch.firstLine];
          const contentIndent = itemMatch.contentIndent;
          index += 1;
          let sawBlankBetweenParagraphs = false;

          while (index < lines.length) {
            const nextLine = lines[index];
            if (/^[ \t]*$/.test(nextLine)) {
              let lookahead = index + 1;
              while (lookahead < lines.length && /^[ \t]*$/.test(lines[lookahead])) lookahead += 1;
              if (lookahead >= lines.length) {
                index = lookahead;
                break;
              }
              const afterBlank = lines[lookahead];
              const afterIndent = leadingSpaces(afterBlank);
              const nextItemCheck = matchListStart(afterBlank, true);
              if (afterIndent >= contentIndent) {
                sawBlankBetweenParagraphs = true;
                while (index < lookahead) {
                  itemLines.push('');
                  index += 1;
                }
                continue;
              }
              if (nextItemCheck && (nextItemCheck.ordered ? `ol:${nextItemCheck.marker}` : `ul:${nextItemCheck.marker}`) === markerType) {
                sawBlankBetweenParagraphs = true;
                index = lookahead;
              }
              break;
            }

            const nextIndent = leadingSpaces(nextLine);
            if (nextIndent >= contentIndent) {
              itemLines.push(dedentLine(nextLine, contentIndent));
              index += 1;
              continue;
            }
            if (nextIndent >= listStart.indent + 2 && matchListStart(nextLine, true)) {
              itemLines.push(dedentLine(nextLine, nextIndent));
              index += 1;
              continue;
            }
            // Same-level list item starts next item
            if (matchListStart(nextLine, true)) break;
            if (
              matchFenceOpen(nextLine) ||
              ATX_HEADING_RE.test(nextLine) ||
              HR_RE.test(nextLine) ||
              BLOCKQUOTE_RE.test(nextLine) ||
              THINK_OPEN_RE.test(nextLine)
            ) {
              break;
            }
            // Lazy continuation line of current list item paragraph
            if (itemLines.length > 0 && !/^[ \t]*$/.test(itemLines[itemLines.length - 1])) {
              itemLines.push(nextLine.trimStart());
              index += 1;
            } else {
              break;
            }
          }

          let task = null;
          if (itemLines.length > 0) {
            const taskMatch = TASK_PREFIX_RE.exec(itemLines[0]);
            if (taskMatch) {
              task = { checked: taskMatch[1].toLowerCase() === 'x' };
              itemLines[0] = itemLines[0].slice(taskMatch[0].length);
            }
          }
          const children = parseBlocks(itemLines);
          if (sawBlankBetweenParagraphs || children.filter((child) => child.type === 'paragraph').length > 1) {
            listNode.tight = false;
          }
          listNode.items.push({ type: 'list_item', task, children });
        }

        blocks.push(listNode);
        continue;
      }

      // 9. Paragraph or Setext Heading
      const paraLines = [line];
      index += 1;
      let setextLevel = 0;
      while (index < lines.length) {
        const current = lines[index];
        if (/^[ \t]*$/.test(current)) break;
        const setext = SETEXT_RE.exec(current);
        if (setext && !matchListStart(paraLines[0], false)) {
          setextLevel = setext[1][0] === '=' ? 1 : 2;
          index += 1;
          break;
        }
        if (
          matchFenceOpen(current) ||
          ATX_HEADING_RE.test(current) ||
          HR_RE.test(current) ||
          BLOCKQUOTE_RE.test(current) ||
          THINK_OPEN_RE.test(current) ||
          isMathFenceStart(lines, index) ||
          matchListStart(current, false)
        ) {
          break;
        }
        if (
          index + 1 < lines.length &&
          current.includes('|') &&
          (() => {
            const headerCandidate = splitTableRow(current);
            return Boolean(headerCandidate && parseTableDelimiter(lines[index + 1], headerCandidate.length));
          })()
        ) {
          break;
        }
        paraLines.push(current);
        index += 1;
      }

      const joined = paraLines.map((item) => item.replace(/ {2,}$/, '  ')).join('\n').trim();
      if (setextLevel) {
        blocks.push({ type: 'heading', level: setextLevel, inlines: parseInline(joined) });
      } else if (joined) {
        blocks.push({ type: 'paragraph', inlines: parseInline(joined) });
      }
    }

    return blocks;
  }

  function findClosingBackticks(text, fromIndex, tickCount) {
    let index = fromIndex;
    while (index < text.length) {
      if (text[index] === '`') {
        let len = 0;
        while (index + len < text.length && text[index + len] === '`') len += 1;
        if (len === tickCount) return index;
        index += len;
        continue;
      }
      index += 1;
    }
    return -1;
  }

  function findClosingBracket(text, openIndex) {
    let depth = 0;
    let index = openIndex;
    while (index < text.length) {
      const ch = text[index];
      if (ch === '\\' && index + 1 < text.length) {
        index += 2;
        continue;
      }
      if (ch === '`') {
        let ticks = 0;
        while (index + ticks < text.length && text[index + ticks] === '`') ticks += 1;
        const closeTicks = findClosingBackticks(text, index + ticks, ticks);
        index = closeTicks === -1 ? index + ticks : closeTicks + ticks;
        continue;
      }
      if (ch === '[') depth += 1;
      else if (ch === ']') {
        depth -= 1;
        if (depth === 0) return index;
      }
      index += 1;
    }
    return -1;
  }

  function parseLinkTarget(text, openParenIndex) {
    let index = openParenIndex + 1;
    while (index < text.length && (text[index] === ' ' || text[index] === '\t')) index += 1;
    if (index >= text.length) return null;

    let url = '';
    if (text[index] === '<') {
      const closeAngle = text.indexOf('>', index + 1);
      if (closeAngle === -1 || text.slice(index + 1, closeAngle).includes('\n')) return null;
      url = text.slice(index + 1, closeAngle);
      index = closeAngle + 1;
      while (index < text.length && text[index] !== ')') {
        if (text[index] === '\n') return null;
        index += 1;
      }
      if (text[index] !== ')') return null;
      return { rawUrl: url.trim(), closeIndex: index };
    }

    let parenDepth = 0;
    let hitTitle = false;
    while (index < text.length) {
      const ch = text[index];
      if (ch === '\n') return null;
      if (ch === '\\' && index + 1 < text.length) {
        if (!hitTitle) url += text[index + 1];
        index += 2;
        continue;
      }
      if (!hitTitle && (ch === ' ' || ch === '\t')) {
        let peek = index;
        while (peek < text.length && (text[peek] === ' ' || text[peek] === '\t')) peek += 1;
        if (text[peek] === ')') {
          return { rawUrl: url.trim(), closeIndex: peek };
        }
        if (text[peek] === '"' || text[peek] === "'" || text[peek] === '(') {
          hitTitle = true;
          index = peek;
          continue;
        }
        return null;
      }
      if (ch === '(') {
        parenDepth += 1;
        if (!hitTitle) url += ch;
      } else if (ch === ')') {
        if (parenDepth === 0) {
          return { rawUrl: url.trim(), closeIndex: index };
        }
        parenDepth -= 1;
        if (!hitTitle) url += ch;
      } else if (!hitTitle) {
        url += ch;
      }
      index += 1;
    }
    return null;
  }

  function trimAutolinkTrailing(url) {
    let result = url;
    const trailingPunctRe = /[.,;:!?'"。，、；：！？】》」』\]]$/;
    while (result.length > 0) {
      if (result.endsWith(')')) {
        const opens = (result.match(/\(/g) || []).length;
        const closes = (result.match(/\)/g) || []).length;
        if (closes > opens) {
          result = result.slice(0, -1);
          continue;
        }
        break;
      }
      if (trailingPunctRe.test(result)) {
        result = result.slice(0, -1);
        continue;
      }
      break;
    }
    return result;
  }

  function hasUnclosedSingle(slice, ch) {
    let count = 0;
    let index = 0;
    while (index < slice.length) {
      if (slice[index] === '\\' && index + 1 < slice.length) {
        index += 2;
        continue;
      }
      if (slice[index] === '`') {
        let ticks = 0;
        while (index + ticks < slice.length && slice[index + ticks] === '`') ticks += 1;
        const closeTicks = findClosingBackticks(slice, index + ticks, ticks);
        index = closeTicks === -1 ? index + ticks : closeTicks + ticks;
        continue;
      }
      if (slice[index] === ch) {
        let run = 0;
        while (index + run < slice.length && slice[index + run] === ch) run += 1;
        if (run === 1) count += 1;
        index += run;
        continue;
      }
      index += 1;
    }
    return count % 2 === 1;
  }

  function findClosingDelimiter(text, fromIndex, marker) {
    const isUnderscore = marker[0] === '_';
    const ch = marker[0];
    const len = marker.length;
    let index = fromIndex;
    while (index <= text.length - len) {
      const current = text[index];
      if (current === '\\' && index + 1 < text.length) {
        index += 2;
        continue;
      }
      if (current === '`') {
        let ticks = 0;
        while (index + ticks < text.length && text[index + ticks] === '`') ticks += 1;
        const closeTicks = findClosingBackticks(text, index + ticks, ticks);
        index = closeTicks === -1 ? index + ticks : closeTicks + ticks;
        continue;
      }
      if (current === ch) {
        let runLen = 0;
        while (index + runLen < text.length && text[index + runLen] === ch) runLen += 1;
        if (runLen >= len) {
          let closePos = index;
          if (len === 2 && runLen === 3 && hasUnclosedSingle(text.slice(fromIndex, index), ch)) {
            closePos = index + 1;
          }
          const prev = closePos > 0 ? text[closePos - 1] : '';
          const next = closePos + len < text.length ? text[closePos + len] : '';
          if (prev && !/\s/.test(prev)) {
            if (!isUnderscore || !next || !ASCII_ALNUM_RE.test(next)) {
              if (text.slice(fromIndex, closePos).trim() !== '') {
                return closePos;
              }
            }
          }
        }
        index += runLen;
        continue;
      }
      index += 1;
    }
    return -1;
  }

  function pushText(nodes, value) {
    if (!value) return;
    const last = nodes[nodes.length - 1];
    if (last && last.type === 'text') last.text += value;
    else nodes.push({ type: 'text', text: value });
  }

  function parseInline(text) {
    const nodes = [];
    let index = 0;

    while (index < text.length) {
      const ch = text[index];

      // Line break
      if (ch === '\n') {
        if (nodes.length > 0 && nodes[nodes.length - 1].type === 'text') {
          nodes[nodes.length - 1].text = nodes[nodes.length - 1].text.replace(/ +$/, '');
        }
        nodes.push({ type: 'br' });
        index += 1;
        continue;
      }

      // Backslash escape or hard line break
      if (ch === '\\' && index + 1 < text.length) {
        if (text[index + 1] === '\n') {
          nodes.push({ type: 'br' });
          index += 2;
          continue;
        }
        if (ESCAPABLE_RE.test(text[index + 1])) {
          pushText(nodes, text[index + 1]);
          index += 2;
          continue;
        }
      }

      // Inline code span
      if (ch === '`') {
        let ticks = 0;
        while (index + ticks < text.length && text[index + ticks] === '`') ticks += 1;
        const closeIndex = findClosingBackticks(text, index + ticks, ticks);
        if (closeIndex !== -1) {
          let codeText = text.slice(index + ticks, closeIndex).replace(/\n/g, ' ');
          if (
            codeText.length >= 2 &&
            codeText.startsWith(' ') &&
            codeText.endsWith(' ') &&
            !/^ +$/.test(codeText)
          ) {
            codeText = codeText.slice(1, -1);
          }
          nodes.push({ type: 'code', text: codeText });
          index = closeIndex + ticks;
          continue;
        }
        pushText(nodes, text.slice(index, index + ticks));
        index += ticks;
        continue;
      }

      // Markdown image ![alt](url) -> safe image-reference node (never auto-fetch remote images)
      if (ch === '!' && text[index + 1] === '[') {
        const closeBracket = findClosingBracket(text, index + 1);
        if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
          const target = parseLinkTarget(text, closeBracket + 1);
          if (target) {
            const alt = text.slice(index + 2, closeBracket).trim();
            const safeUrl = sanitizeHttpUrl(target.rawUrl);
            nodes.push({ type: 'image', alt: alt || target.rawUrl || '图片', url: safeUrl, rawUrl: target.rawUrl });
            index = target.closeIndex + 1;
            continue;
          }
        }
      }

      // Markdown link [label](url)
      if (ch === '[') {
        const closeBracket = findClosingBracket(text, index);
        if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
          const target = parseLinkTarget(text, closeBracket + 1);
          if (target) {
            const labelRaw = text.slice(index + 1, closeBracket);
            const safeUrl = sanitizeHttpUrl(target.rawUrl);
            if (safeUrl) {
              nodes.push({ type: 'link', url: safeUrl, children: parseInline(labelRaw) });
            } else {
              pushText(nodes, labelRaw);
            }
            index = target.closeIndex + 1;
            continue;
          }
        }
      }

      // Angle-bracket autolink <https://...>
      if (ch === '<') {
        const closeAngle = text.indexOf('>', index + 1);
        if (closeAngle !== -1 && !text.slice(index + 1, closeAngle).includes('\n')) {
          const candidate = text.slice(index + 1, closeAngle);
          const safeUrl = sanitizeHttpUrl(candidate);
          if (safeUrl && /^https?:\/\//i.test(candidate)) {
            nodes.push({ type: 'link', url: safeUrl, children: [{ type: 'text', text: candidate }] });
            index = closeAngle + 1;
            continue;
          }
        }
      }

      // Bare http(s):// autolink
      if (
        (ch === 'h' || ch === 'H') &&
        (index === 0 || !/[A-Za-z0-9_/-]/.test(text[index - 1]))
      ) {
        const urlMatch = /^https?:\/\/[^\s<>\u3000]+/i.exec(text.slice(index));
        if (urlMatch) {
          const cleanRaw = trimAutolinkTrailing(urlMatch[0]);
          const safeUrl = sanitizeHttpUrl(cleanRaw);
          if (safeUrl) {
            nodes.push({ type: 'link', url: safeUrl, children: [{ type: 'text', text: cleanRaw }] });
            index += cleanRaw.length;
            continue;
          }
        }
      }

      // Inline math $expr$ (skip currency like $100)
      if (
        ch === '$' &&
        text[index + 1] !== '$' &&
        index + 1 < text.length &&
        !/\s/.test(text[index + 1]) &&
        (index === 0 || !ASCII_ALNUM_RE.test(text[index - 1]))
      ) {
        let closeMath = -1;
        let scan = index + 1;
        while (scan < text.length && text[scan] !== '\n') {
          if (text[scan] === '\\' && scan + 1 < text.length) {
            scan += 2;
            continue;
          }
          if (text[scan] === '$') {
            if (!/\s/.test(text[scan - 1]) && (scan + 1 >= text.length || !/\d/.test(text[scan + 1]))) {
              closeMath = scan;
            }
            break;
          }
          scan += 1;
        }
        if (closeMath > index + 1) {
          const inner = text.slice(index + 1, closeMath);
          const numericCurrency = /^\s*\d[\d,]*(?:\.\d+)?\s*$/.test(inner);
          if (!numericCurrency) {
            nodes.push({ type: 'math_inline', tex: inner });
            index = closeMath + 1;
            continue;
          }
        }
      }

      // Strikethrough ~~text~~
      if (ch === '~' && text[index + 1] === '~' && index + 2 < text.length && !/\s/.test(text[index + 2])) {
        const closeStrike = findClosingDelimiter(text, index + 2, '~~');
        if (closeStrike !== -1) {
          nodes.push({ type: 'del', children: parseInline(text.slice(index + 2, closeStrike)) });
          index = closeStrike + 2;
          continue;
        }
      }

      // Strong + Emphasis ***, **, *, ___, __, _
      if (ch === '*' || ch === '_') {
        const isUnderscore = ch === '_';
        const prevChar = index > 0 ? text[index - 1] : '';
        let marker = ch;
        if (text[index + 1] === ch && text[index + 2] === ch) marker = ch.repeat(3);
        else if (text[index + 1] === ch) marker = ch.repeat(2);

        const nextIndex = index + marker.length;
        const canOpen =
          nextIndex < text.length &&
          !/\s/.test(text[nextIndex]) &&
          (!isUnderscore || !prevChar || !ASCII_ALNUM_RE.test(prevChar));

        if (canOpen) {
          const closeIndex = findClosingDelimiter(text, nextIndex, marker);
          if (closeIndex !== -1) {
            const innerNodes = parseInline(text.slice(nextIndex, closeIndex));
            if (marker.length === 3) {
              nodes.push({ type: 'strong', children: [{ type: 'em', children: innerNodes }] });
            } else if (marker.length === 2) {
              nodes.push({ type: 'strong', children: innerNodes });
            } else {
              nodes.push({ type: 'em', children: innerNodes });
            }
            index = closeIndex + marker.length;
            continue;
          }
        }
      }

      pushText(nodes, ch);
      index += 1;
    }

    return nodes;
  }

  function parseMarkdown(input) {
    const normalized = String(input ?? '').replace(/\r\n?/g, '\n');
    return parseBlocks(normalized.split('\n'));
  }

  const CODE_TOKEN_RE = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|--[ \t][^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\b0[xX][0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b/gy;
  const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'yaml', 'yml', 'toml', 'ps1', 'powershell', 'rb', 'ruby', 'pl', 'r', 'dockerfile', 'ini', 'conf', 'env']);

  function appendHighlightedLine(doc, line, parent, lang, isDiff) {
    if (isDiff) {
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) {
        const span = doc.createElement('span');
        span.className = 'tok-diff-meta';
        span.textContent = line;
        parent.append(span);
        return;
      }
      if (line.startsWith('+')) {
        const span = doc.createElement('span');
        span.className = 'tok-diff-add';
        span.textContent = line;
        parent.append(span);
        return;
      }
      if (line.startsWith('-')) {
        const span = doc.createElement('span');
        span.className = 'tok-diff-del';
        span.textContent = line;
        parent.append(span);
        return;
      }
    }

    const allowHashComment = HASH_COMMENT_LANGS.has(lang);
    let cursor = 0;
    while (cursor < line.length) {
      CODE_TOKEN_RE.lastIndex = cursor;
      const match = CODE_TOKEN_RE.exec(line);
      if (!match) {
        const nextIdx = line.slice(cursor + 1).search(/[/"'`#\-0-9A-Za-z_]/);
        const end = nextIdx === -1 ? line.length : cursor + 1 + nextIdx;
        parent.append(doc.createTextNode(line.slice(cursor, end)));
        cursor = end;
        continue;
      }

      const token = match[0];
      cursor = CODE_TOKEN_RE.lastIndex;
      let cls = '';
      if (token.startsWith('#')) {
        if (!allowHashComment) {
          parent.append(doc.createTextNode('#'));
          cursor = match.index + 1;
          continue;
        }
        cls = 'tok-cmt';
      } else if (token.startsWith('//') || token.startsWith('/*') || token.startsWith('--')) {
        cls = 'tok-cmt';
      } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
        const after = line.slice(cursor).trimStart();
        cls = after.startsWith(':') && token.startsWith('"') ? 'tok-prop' : 'tok-str';
      } else if (/^\d/.test(token)) {
        cls = 'tok-num';
      } else if (KEYWORD_SET.has(token)) {
        cls = 'tok-kw';
      } else if (line[cursor] === '(') {
        cls = 'tok-fn';
      }

      if (cls) {
        const span = doc.createElement('span');
        span.className = cls;
        span.textContent = token;
        parent.append(span);
      } else {
        parent.append(doc.createTextNode(token));
      }
    }
  }

  function renderHighlightedCode(doc, codeElement, codeText, lang) {
    const normalizedLang = (lang || '').toLowerCase();
    const isDiff = normalizedLang === 'diff' || normalizedLang === 'patch';
    if (!normalizedLang || normalizedLang === 'text' || normalizedLang === 'txt' || normalizedLang === 'plain') {
      codeElement.textContent = codeText;
      return;
    }
    const lines = codeText.split('\n');
    const fragment = doc.createDocumentFragment();
    lines.forEach((line, idx) => {
      appendHighlightedLine(doc, line, fragment, normalizedLang, isDiff);
      if (idx < lines.length - 1) fragment.append(doc.createTextNode('\n'));
    });
    codeElement.append(fragment);
  }

  function renderInlines(doc, inlines, parent, options) {
    for (const node of inlines) {
      if (node.type === 'text') {
        parent.append(doc.createTextNode(node.text));
      } else if (node.type === 'br') {
        parent.append(doc.createElement('br'));
      } else if (node.type === 'code') {
        const code = doc.createElement('code');
        code.className = 'md-inline-code';
        code.textContent = node.text;
        parent.append(code);
      } else if (node.type === 'math_inline') {
        const span = doc.createElement('code');
        span.className = 'md-math-inline';
        span.textContent = node.tex;
        parent.append(span);
      } else if (node.type === 'strong') {
        const el = doc.createElement('strong');
        renderInlines(doc, node.children, el, options);
        parent.append(el);
      } else if (node.type === 'em') {
        const el = doc.createElement('em');
        renderInlines(doc, node.children, el, options);
        parent.append(el);
      } else if (node.type === 'del') {
        const el = doc.createElement('del');
        renderInlines(doc, node.children, el, options);
        parent.append(el);
      } else if (node.type === 'link') {
        const link = doc.createElement('a');
        link.className = 'md-link';
        link.href = node.url;
        link.dataset.mdUrl = node.url;
        if (node.children.length === 1 && node.children[0].type === 'text' && node.children[0].text === node.url) {
          link.dataset.mdAutolink = '1';
        }
        link.title = `在浏览器打开: ${node.url}`;
        link.rel = 'noopener noreferrer';
        renderInlines(doc, node.children, link, options);
        link.addEventListener('click', (event) => {
          event.preventDefault();
          options.onOpenUrl?.(node.url);
        });
        parent.append(link);
      } else if (node.type === 'image') {
        if (node.url) {
          const link = doc.createElement('a');
          link.className = 'md-img-ref';
          link.href = node.url;
          link.dataset.mdAlt = node.alt || '';
          link.dataset.mdUrl = node.url;
          link.title = `外部图片（安全模式不自动加载）: ${node.url}`;
          link.textContent = `🖼 ${node.alt}`;
          link.addEventListener('click', (event) => {
            event.preventDefault();
            options.onOpenUrl?.(node.url);
          });
          parent.append(link);
        } else {
          const badge = doc.createElement('span');
          badge.className = 'md-img-ref';
          badge.dataset.mdAlt = node.alt || '';
          badge.dataset.mdUrl = node.rawUrl || '';
          badge.title = node.rawUrl || node.alt;
          badge.textContent = `🖼 ${node.alt}`;
          parent.append(badge);
        }
      }
    }
  }

  function formatThinkingDuration(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return '';
    if (value < 60000) {
      return `${(Math.max(100, value) / 1000).toFixed(1)} 秒`;
    }
    const mins = Math.floor(value / 60000);
    const secs = ((value % 60000) / 1000).toFixed(1);
    return `${mins} 分 ${secs} 秒`;
  }

  function buildThinkElement(doc, childrenBlocks, options = {}) {
    const {
      closed = true,
      durationMs = 0,
      open = !closed,
      label = closed ? '已深度思考' : '正在思考…',
      renderOptions = {},
    } = options;
    const details = doc.createElement('details');
    details.className = closed ? 'md-think' : 'md-think md-think-active';
    if (open) details.open = true;

    const summary = doc.createElement('summary');
    const left = doc.createElement('span');
    left.className = 'md-think-left';
    const icon = doc.createElement('span');
    icon.className = 'md-think-icon';
    icon.textContent = '💭';
    const title = doc.createElement('span');
    title.className = 'md-think-label';
    title.textContent = label;
    left.append(icon, title);

    const formatted = formatThinkingDuration(durationMs);
    if (formatted) {
      const dur = doc.createElement('span');
      dur.className = 'md-think-duration';
      dur.textContent = closed ? `用时 ${formatted}` : formatted;
      left.append(dur);
    }

    const toggle = doc.createElement('span');
    toggle.className = 'md-think-toggle';
    summary.append(left, toggle);

    const inner = doc.createElement('div');
    inner.className = 'md-think-body md-body';
    renderBlocks(doc, childrenBlocks, inner, renderOptions);
    details.append(summary, inner);
    return details;
  }

  function renderThinkingBlock(thinkingText, targetDocument = document, options = {}) {
    const blocks = parseMarkdown(thinkingText);
    return buildThinkElement(targetDocument, blocks, {
      closed: options.closed !== false,
      durationMs: options.durationMs || 0,
      open: Boolean(options.open),
      label: options.label || (options.closed === false ? '正在思考…' : '已深度思考'),
      renderOptions: {
        onOpenUrl: options.onOpenUrl,
        onCopyText: options.onCopyText,
      },
    });
  }

  function renderBlocks(doc, blocks, parent, options) {
    for (const block of blocks) {
      if (block.type === 'paragraph') {
        const p = doc.createElement('p');
        renderInlines(doc, block.inlines, p, options);
        parent.append(p);
      } else if (block.type === 'heading') {
        const h = doc.createElement(`h${Math.min(6, Math.max(1, block.level))}`);
        renderInlines(doc, block.inlines, h, options);
        parent.append(h);
      } else if (block.type === 'hr') {
        const hr = doc.createElement('hr');
        hr.className = 'md-hr';
        parent.append(hr);
      } else if (block.type === 'math') {
        const box = doc.createElement('pre');
        box.className = 'md-math-block';
        box.textContent = block.tex;
        parent.append(box);
      } else if (block.type === 'think') {
        parent.append(buildThinkElement(doc, block.children, {
          closed: block.closed,
          durationMs: options.thinkDurationMs || 0,
          open: !block.closed,
          label: block.closed ? '思考过程' : '正在思考…',
          renderOptions: options,
        }));
      } else if (block.type === 'code') {
        const card = doc.createElement('div');
        card.className = 'md-code-block';
        card.dataset.lang = block.lang || '';

        const header = doc.createElement('div');
        header.className = 'md-code-head';
        const langLabel = doc.createElement('span');
        langLabel.className = 'md-code-lang';
        langLabel.textContent = block.lang || 'text';

        const copyBtn = doc.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'md-copy-btn';
        copyBtn.textContent = '复制代码';
        copyBtn.addEventListener('click', async () => {
          try {
            if (options.onCopyText) {
              await options.onCopyText(block.code);
            } else if (doc.defaultView?.navigator?.clipboard?.writeText) {
              await doc.defaultView.navigator.clipboard.writeText(block.code);
            }
            copyBtn.textContent = '已复制 ✓';
            copyBtn.classList.add('copied');
            setTimeout(() => {
              copyBtn.textContent = '复制代码';
              copyBtn.classList.remove('copied');
            }, 1500);
          } catch {
            copyBtn.textContent = '复制失败';
            setTimeout(() => { copyBtn.textContent = '复制代码'; }, 1500);
          }
        });

        header.append(langLabel, copyBtn);

        const pre = doc.createElement('pre');
        const code = doc.createElement('code');
        renderHighlightedCode(doc, code, block.code, block.lang);
        pre.append(code);
        card.append(header, pre);
        parent.append(card);
      } else if (block.type === 'blockquote') {
        const quote = doc.createElement('blockquote');
        quote.className = block.callout ? `md-blockquote md-callout md-callout-${block.callout}` : 'md-blockquote';
        if (block.callout) {
          quote.dataset.callout = block.callout;
          const title = doc.createElement('div');
          title.className = 'md-callout-title';
          title.textContent = CALLOUT_LABELS[block.callout] || block.callout.toUpperCase();
          quote.append(title);
        }
        renderBlocks(doc, block.children, quote, options);
        parent.append(quote);
      } else if (block.type === 'table') {
        const wrap = doc.createElement('div');
        wrap.className = 'md-table-wrap';
        const table = doc.createElement('table');
        table.className = 'md-table';

        const thead = doc.createElement('thead');
        const headRow = doc.createElement('tr');
        block.headers.forEach((cellInlines, colIndex) => {
          const th = doc.createElement('th');
          const align = block.alignments[colIndex];
          if (align && align !== 'left') {
            th.style.textAlign = align;
            th.dataset.align = align;
          }
          renderInlines(doc, cellInlines, th, options);
          headRow.append(th);
        });
        thead.append(headRow);
        table.append(thead);

        if (block.rows.length > 0) {
          const tbody = doc.createElement('tbody');
          for (const rowCells of block.rows) {
            const tr = doc.createElement('tr');
            rowCells.forEach((cellInlines, colIndex) => {
              const td = doc.createElement('td');
              const align = block.alignments[colIndex];
              if (align && align !== 'left') td.style.textAlign = align;
              renderInlines(doc, cellInlines, td, options);
              tr.append(td);
            });
            tbody.append(tr);
          }
          table.append(tbody);
        }

        wrap.append(table);
        parent.append(wrap);
      } else if (block.type === 'list') {
        const listEl = doc.createElement(block.ordered ? 'ol' : 'ul');
        listEl.className = block.tight ? 'md-list md-list-tight' : 'md-list';
        if (block.ordered && block.start !== 1) listEl.start = block.start;

        for (const item of block.items) {
          const li = doc.createElement('li');
          if (item.task) {
            li.className = item.task.checked ? 'md-task-item checked' : 'md-task-item';
            const box = doc.createElement('span');
            box.className = 'md-task-box';
            box.setAttribute('aria-hidden', 'true');
            box.textContent = item.task.checked ? '✓' : '';
            li.append(box);
          }
          if (block.tight && item.children.length > 0 && item.children[0].type === 'paragraph' && item.children.every((c) => c.type === 'paragraph' || c.type === 'list')) {
            item.children.forEach((child, idx) => {
              if (child.type === 'paragraph') {
                if (idx === 0) {
                  renderInlines(doc, child.inlines, li, options);
                } else {
                  const p = doc.createElement('p');
                  renderInlines(doc, child.inlines, p, options);
                  li.append(p);
                }
              } else {
                renderBlocks(doc, [child], li, options);
              }
            });
          } else {
            renderBlocks(doc, item.children, li, options);
          }
          listEl.append(li);
        }
        parent.append(listEl);
      }
    }
  }

  function renderMarkdown(markdownText, targetDocument = document, options = {}) {
    const blocks = parseMarkdown(markdownText);
    const fragment = targetDocument.createDocumentFragment();
    renderBlocks(targetDocument, blocks, fragment, options);
    return fragment;
  }

  function renderPlainWithLinks(text, targetDocument = document, options = {}) {
    const fragment = targetDocument.createDocumentFragment();
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    lines.forEach((line, lineIdx) => {
      let cursor = 0;
      const re = /https?:\/\/[^\s<>\u3000]+/gi;
      let match;
      while ((match = re.exec(line)) !== null) {
        if (match.index > cursor) {
          fragment.append(targetDocument.createTextNode(line.slice(cursor, match.index)));
        }
        const cleanRaw = trimAutolinkTrailing(match[0]);
        const safeUrl = sanitizeHttpUrl(cleanRaw);
        if (safeUrl) {
          const link = targetDocument.createElement('a');
          link.className = 'md-link';
          link.href = safeUrl;
          link.title = `在浏览器打开: ${safeUrl}`;
          link.textContent = cleanRaw;
          link.addEventListener('click', (event) => {
            event.preventDefault();
            options.onOpenUrl?.(safeUrl);
          });
          fragment.append(link);
          cursor = match.index + cleanRaw.length;
        } else {
          fragment.append(targetDocument.createTextNode(match[0]));
          cursor = match.index + match[0].length;
        }
      }
      if (cursor < line.length) {
        fragment.append(targetDocument.createTextNode(line.slice(cursor)));
      }
      if (lineIdx < lines.length - 1) {
        fragment.append(targetDocument.createElement('br'));
      }
    });
    return fragment;
  }

  function formatInlineCode(text) {
    const raw = String(text ?? '');
    const runs = raw.match(/`+/g) || [];
    let maxRun = 0;
    for (const r of runs) if (r.length > maxRun) maxRun = r.length;
    const fence = '`'.repeat(maxRun + 1);
    const pad = raw.startsWith('`') || raw.endsWith('`') || (raw.startsWith(' ') && raw.endsWith(' ') && raw.trim().length > 0) ? ' ' : '';
    return `${fence}${pad}${raw}${pad}${fence}`;
  }

  function formatFencedCode(codeText, lang) {
    const raw = String(codeText ?? '').replace(/\n$/, '');
    const runs = raw.match(/`{3,}/g) || [];
    let maxRun = 2;
    for (const r of runs) if (r.length > maxRun) maxRun = r.length;
    const fence = '`'.repeat(maxRun + 1);
    return `${fence}${lang || ''}\n${raw}\n${fence}`;
  }

  function hasClass(el, cls) {
    return Boolean(el && el.classList && el.classList.contains(cls));
  }

  function isIgnoredChromeNode(node) {
    if (!node || node.nodeType !== 1) return false;
    return (
      hasClass(node, 'md-code-head') ||
      hasClass(node, 'md-copy-btn') ||
      hasClass(node, 'msg-copy-btn') ||
      hasClass(node, 'md-task-box') ||
      hasClass(node, 'md-callout-title') ||
      hasClass(node, 'message-head') ||
      hasClass(node, 'tool-dot')
    );
  }

  function serializeInlineChildren(parentNode) {
    let out = '';
    for (const child of Array.from(parentNode.childNodes || [])) {
      out += serializeInlineDomNode(child);
    }
    return out;
  }

  function serializeInlineDomNode(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1 || isIgnoredChromeNode(node)) return '';
    const tag = (node.tagName || '').toUpperCase();
    if (tag === 'BR') return '\n';
    if (tag === 'CODE') {
      if (hasClass(node, 'md-math-inline')) return `$${node.textContent || ''}$`;
      return formatInlineCode(node.textContent || '');
    }
    if (tag === 'STRONG' || tag === 'B') {
      const els = Array.from(node.childNodes || []).filter((n) => n.nodeType !== 3 || n.nodeValue !== '');
      if (els.length === 1 && els[0].nodeType === 1 && ['EM', 'I'].includes((els[0].tagName || '').toUpperCase())) {
        return `***${serializeInlineChildren(els[0])}***`;
      }
      return `**${serializeInlineChildren(node)}**`;
    }
    if (tag === 'EM' || tag === 'I') {
      return `*${serializeInlineChildren(node)}*`;
    }
    if (tag === 'DEL' || tag === 'S') {
      return `~~${serializeInlineChildren(node)}~~`;
    }
    if (hasClass(node, 'md-img-ref')) {
      const alt = node.dataset?.mdAlt ?? (node.textContent || '').replace(/^🖼\s*/, '');
      const url = node.dataset?.mdUrl || node.getAttribute?.('href') || '';
      return `![${alt}](${url})`;
    }
    if (tag === 'A') {
      const url = node.dataset?.mdUrl || node.getAttribute?.('href') || '';
      const inner = serializeInlineChildren(node);
      if (node.dataset?.mdAutolink === '1' || inner.trim() === url) return url || inner;
      return url ? `[${inner}](${url})` : inner;
    }
    return serializeInlineChildren(node);
  }

  function escapeTableCellPipes(cellText) {
    let result = '';
    let idx = 0;
    while (idx < cellText.length) {
      if (cellText[idx] === '`') {
        let ticks = 0;
        while (idx + ticks < cellText.length && cellText[idx + ticks] === '`') ticks += 1;
        const close = findClosingBackticks(cellText, idx + ticks, ticks);
        if (close !== -1) {
          result += cellText.slice(idx, close + ticks).replace(/\|/g, '\\|');
          idx = close + ticks;
          continue;
        }
      }
      result += cellText[idx] === '|' ? '\\|' : cellText[idx];
      idx += 1;
    }
    return result.replace(/\n+/g, ' ').trim();
  }

  function serializeTableElement(tableEl) {
    const headRow = tableEl.querySelector('thead tr');
    const bodyRows = Array.from(tableEl.querySelectorAll('tbody tr'));
    const lines = [];

    if (headRow) {
      const headCells = Array.from(headRow.children);
      lines.push(`| ${headCells.map((cell) => escapeTableCellPipes(serializeInlineChildren(cell))).join(' | ')} |`);
      const aligns = headCells.map((cell) => {
        const align = cell.dataset?.align || cell.style?.textAlign || 'left';
        if (align === 'center') return ':---:';
        if (align === 'right') return '---:';
        return '---';
      });
      lines.push(`| ${aligns.join(' | ')} |`);
    }

    for (const tr of bodyRows) {
      const cells = Array.from(tr.children);
      if (!cells.length) continue;
      lines.push(`| ${cells.map((cell) => escapeTableCellPipes(serializeInlineChildren(cell))).join(' | ')} |`);
    }
    return lines.join('\n');
  }

  function serializeListElement(listEl, depth = 0, startOverride = null) {
    const tag = (listEl.tagName || '').toUpperCase();
    const isOrdered = tag === 'OL';
    const baseStart = startOverride ?? (Number(listEl.getAttribute?.('start')) || Number(listEl.start) || 1);
    const indentUnit = isOrdered ? '   ' : '  ';
    const prefixIndent = indentUnit.repeat(depth);
    const items = Array.from(listEl.children || []).filter((el) => (el.tagName || '').toUpperCase() === 'LI');
    const outLines = [];

    items.forEach((li, index) => {
      const marker = isOrdered ? `${baseStart + index}. ` : '- ';
      const taskPrefix = hasClass(li, 'md-task-item')
        ? (hasClass(li, 'checked') ? '[x] ' : '[ ] ')
        : '';

      const subBlocks = [];
      let inlineBuffer = '';
      const flushInline = () => {
        const cleaned = inlineBuffer.trim();
        if (cleaned) subBlocks.push({ kind: 'text', value: cleaned });
        inlineBuffer = '';
      };

      for (const child of Array.from(li.childNodes || [])) {
        if (child.nodeType === 1) {
          const childTag = (child.tagName || '').toUpperCase();
          if (childTag === 'UL' || childTag === 'OL') {
            flushInline();
            subBlocks.push({ kind: 'list', value: serializeListElement(child, depth + 1) });
            continue;
          }
          if (childTag === 'P' || childTag === 'BLOCKQUOTE' || hasClass(child, 'md-code-block') || hasClass(child, 'md-table-wrap')) {
            flushInline();
            const blockMd = serializeBlockDomNode(child, depth + 1);
            if (blockMd) subBlocks.push({ kind: 'block', value: blockMd });
            continue;
          }
        }
        inlineBuffer += serializeInlineDomNode(child);
      }
      flushInline();

      if (subBlocks.length === 0) {
        outLines.push(`${prefixIndent}${marker}${taskPrefix}`.trimEnd());
        return;
      }

      const first = subBlocks[0];
      if (first.kind === 'text' || first.kind === 'block') {
        const firstLines = first.value.split('\n');
        outLines.push(`${prefixIndent}${marker}${taskPrefix}${firstLines[0]}`);
        const contIndent = `${prefixIndent}${' '.repeat(marker.length)}`;
        for (let i = 1; i < firstLines.length; i += 1) {
          outLines.push(firstLines[i] ? `${contIndent}${firstLines[i]}` : '');
        }
      } else {
        outLines.push(`${prefixIndent}${marker}${taskPrefix}`.trimEnd());
        outLines.push(first.value);
      }

      const contIndent = `${prefixIndent}${' '.repeat(marker.length)}`;
      for (let idx = 1; idx < subBlocks.length; idx += 1) {
        const sub = subBlocks[idx];
        if (sub.kind === 'list') {
          outLines.push(sub.value);
        } else {
          if (sub.kind === 'block') outLines.push('');
          for (const line of sub.value.split('\n')) {
            outLines.push(line ? `${contIndent}${line}` : '');
          }
        }
      }
    });

    return outLines.join('\n');
  }

  function serializeBlockDomNode(node, listDepth = 0, options = {}) {
    if (!node) return '';
    if (node.nodeType === 3) {
      const val = node.nodeValue || '';
      return val.trim() ? val : '';
    }
    if (node.nodeType !== 1 || isIgnoredChromeNode(node)) return '';
    const tag = (node.tagName || '').toUpperCase();

    if (/^H[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const text = serializeInlineChildren(node).trim();
      return text ? `${'#'.repeat(level)} ${text}` : '';
    }
    if (tag === 'P') {
      return serializeInlineChildren(node).trimEnd();
    }
    if (tag === 'HR') return '---';
    if (hasClass(node, 'md-math-block')) {
      return `$$\n${(node.textContent || '').trim()}\n$$`;
    }
    if (hasClass(node, 'md-code-block')) {
      const lang = node.dataset?.lang || '';
      const codeEl = node.querySelector('pre > code') || node.querySelector('pre');
      return formatFencedCode(codeEl?.textContent || '', lang);
    }
    if (tag === 'PRE') {
      return formatFencedCode(node.textContent || '', '');
    }
    if (hasClass(node, 'md-think')) {
      const body = node.querySelector('.md-think-body');
      const inner = body ? serializeContainerBlocks(body, options) : '';
      return inner ? `<think>\n${inner}\n</think>` : '';
    }
    if (tag === 'BLOCKQUOTE') {
      const callout = node.dataset?.callout;
      const bodyLines = [];
      if (callout) bodyLines.push(`> [!${callout.toUpperCase()}]`);
      const innerMd = serializeContainerBlocks(node, options);
      if (innerMd) {
        for (const line of innerMd.split('\n')) {
          bodyLines.push(line ? `> ${line}` : '>');
        }
      }
      return bodyLines.join('\n');
    }
    if (hasClass(node, 'md-table-wrap')) {
      const tbl = node.querySelector('table');
      return tbl ? serializeTableElement(tbl) : '';
    }
    if (tag === 'TABLE') {
      return serializeTableElement(node);
    }
    if (tag === 'UL' || tag === 'OL') {
      return serializeListElement(node, listDepth, options.olStartOverride ?? null);
    }
    if (hasClass(node, 'user-text')) {
      return serializeInlineChildren(node).trimEnd();
    }
    if (hasClass(node, 'md-body') || hasClass(node, 'md-think-body') || tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') {
      return serializeContainerBlocks(node, options);
    }
    return serializeInlineDomNode(node);
  }

  function serializeContainerBlocks(container, options = {}) {
    const parts = [];
    let inlineAcc = '';
    const flushInline = () => {
      const cleaned = inlineAcc.trim();
      if (cleaned) parts.push(cleaned);
      inlineAcc = '';
    };
    const children = Array.from(container.childNodes || []);
    children.forEach((child, idx) => {
      if (child.nodeType === 1 && !hasClass(child, 'md-link') && !hasClass(child, 'md-img-ref') &&
        !['STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'CODE', 'A', 'BR', 'SPAN'].includes((child.tagName || '').toUpperCase())) {
        flushInline();
        const itemOpts = idx === 0 ? options : {};
        const md = serializeBlockDomNode(child, 0, itemOpts);
        if (md) parts.push(md);
      } else {
        inlineAcc += serializeInlineDomNode(child);
      }
    });
    flushInline();
    return parts.join('\n\n').trim();
  }

  function findClosestElement(node, selector) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return el?.closest ? el.closest(selector) : null;
  }

  function serializeFragmentToMarkdown(fragment, options = {}) {
    if (!fragment) return '';
    return serializeContainerBlocks(fragment, options);
  }

  function serializeSelectionRange(range) {
    if (!range || range.collapsed) return '';
    const startMdBody = findClosestElement(range.startContainer, '.md-body');
    const endMdBody = findClosestElement(range.endContainer, '.md-body');
    const inChatStream = Boolean(findClosestElement(range.commonAncestorContainer, '#messages, #liveThinking'));
    if ((!startMdBody || !endMdBody) && !inChatStream) return '';

    // 1. Partial selection strictly inside one code block body -> keep raw runnable code.
    const startCode = findClosestElement(range.startContainer, '.md-code-block pre code');
    const endCode = findClosestElement(range.endContainer, '.md-code-block pre code');
    if (startCode && startCode === endCode) {
      return range.cloneContents().textContent || '';
    }

    // 2. Partial selection strictly inside a single table cell -> inline Markdown only.
    const startCell = findClosestElement(range.startContainer, 'td, th');
    const endCell = findClosestElement(range.endContainer, 'td, th');
    if (startCell && startCell === endCell) {
      return serializeInlineChildren(range.cloneContents()).trim();
    }

    const fragment = range.cloneContents();
    if (!startMdBody && !endMdBody) {
      const hasMarkdownNodes = Boolean(
        fragment.querySelector?.('.md-body, .md-think, .md-code-block, .md-table, .md-list, .md-blockquote, h1, h2, h3, h4, h5, h6, strong, em, del, code, a.md-link'),
      );
      if (!hasMarkdownNodes) return '';
    }

    const doc = fragment.ownerDocument;
    const directElements = Array.from(fragment.children || []);

    // Restore structural list/table/blockquote context when cloneContents() stops below commonAncestor.
    const commonList = findClosestElement(range.commonAncestorContainer, 'ul, ol');
    if (commonList && directElements.some((el) => el.tagName === 'LI')) {
      const listWrap = doc.createElement(commonList.tagName.toLowerCase());
      if (listWrap.tagName === 'OL') {
        const startLi = findClosestElement(range.startContainer, 'li');
        let startNum = Number(commonList.start) || 1;
        if (startLi && startLi.parentElement === commonList) {
          const siblings = Array.from(commonList.children).filter((el) => el.tagName === 'LI');
          const idx = siblings.indexOf(startLi);
          if (idx > 0) startNum += idx;
        }
        listWrap.start = startNum;
      }
      while (fragment.firstChild) listWrap.append(fragment.firstChild);
      fragment.append(listWrap);
    } else if (findClosestElement(range.commonAncestorContainer, 'table') &&
      directElements.some((el) => el.tagName === 'THEAD' || el.tagName === 'TBODY' || el.tagName === 'TR')) {
      const tableWrap = doc.createElement('table');
      if (directElements.some((el) => el.tagName === 'TR')) {
        const tbodyWrap = doc.createElement('tbody');
        while (fragment.firstChild) tbodyWrap.append(fragment.firstChild);
        tableWrap.append(tbodyWrap);
      } else {
        while (fragment.firstChild) tableWrap.append(fragment.firstChild);
      }
      fragment.append(tableWrap);
    } else {
      const commonQuote = findClosestElement(range.commonAncestorContainer, 'blockquote');
      const hasBlocks = directElements.some((el) => /^(P|UL|OL|H[1-6]|PRE|DIV|TABLE|BLOCKQUOTE)$/.test(el.tagName));
      if (commonQuote && hasBlocks && !directElements.some((el) => el.tagName === 'BLOCKQUOTE')) {
        const quoteWrap = doc.createElement('blockquote');
        if (commonQuote.dataset?.callout) quoteWrap.dataset.callout = commonQuote.dataset.callout;
        while (fragment.firstChild) quoteWrap.append(fragment.firstChild);
        fragment.append(quoteWrap);
      }
    }

    const startOl = findClosestElement(range.startContainer, 'ol');
    if (startOl && directElements[0]?.tagName === 'OL') {
      const startLi = findClosestElement(range.startContainer, 'li');
      if (startLi && startLi.parentElement === startOl) {
        const siblings = Array.from(startOl.children).filter((el) => el.tagName === 'LI');
        const idx = siblings.indexOf(startLi);
        if (idx > 0) directElements[0].start = (Number(startOl.start) || 1) + idx;
      }
    }

    return serializeFragmentToMarkdown(fragment);
  }

  function clipToolTarget(raw, maxChars = 32, maxWords = 18) {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const words = clean.split(' ');
    let out = words.length > maxWords ? words.slice(0, maxWords).join(' ') : clean;
    if (out.length > maxChars) {
      out = out.slice(0, maxChars).trimEnd();
    }
    return (out.length < clean.length) ? `${out}…` : out;
  }

  function formatToolUrlTarget(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || '').trim());
      if (!['http:', 'https:'].includes(parsed.protocol)) return '';
      const host = parsed.hostname.replace(/^www\./i, '');
      const pathname = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
      return clipToolTarget(`${host}${pathname}`);
    } catch {
      return '';
    }
  }

  function formatToolPathTarget(rawPath) {
    const clean = String(rawPath || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (clean.length <= 32) return clean;
    const parts = clean.split(/[\\/]+/).filter(Boolean);
    if (parts.length >= 2) {
      const tail = `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
      if (tail.length <= 30) return `…/${tail}`;
    }
    return clipToolTarget(parts[parts.length - 1] || clean);
  }

  function pickFirstArg(obj, keys, formatter = clipToolTarget) {
    if (!obj || typeof obj !== 'object') return '';
    for (const key of keys) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim()) return formatter(val);
      if (Array.isArray(val) && typeof val[0] === 'string' && val[0].trim()) return formatter(val[0]);
    }
    return '';
  }

  function formatToolCallSummary(toolName, rawInput = null) {
    const name = String(toolName || 'tool').trim();
    const lower = name.toLowerCase();
    if (lower === 'mcp__tulpa__query_qq') return { label: '查询 QQ 群消息 · Tulpa', target: '', known: true };
    const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput : {};
    const nestedArgs = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : input;

    if (lower === 'web_call') {
      const action = String(input.action || '').toLowerCase();
      const queryTarget = pickFirstArg(nestedArgs, ['query', 'q', 'queries', 'keyword']);
      const urlTarget = pickFirstArg(nestedArgs, ['url'], formatToolUrlTarget);
      if (action === 'sources.status') return { label: '检查搜索源', target: '', known: true };
      if (action.includes('fetch') || action === 'read' || action === 'open' || (!queryTarget && urlTarget)) {
        return { label: '读取网页', target: urlTarget || queryTarget, known: true };
      }
      if (action.includes('search') || queryTarget) {
        return { label: '联网搜索', target: queryTarget || urlTarget, known: true };
      }
      return { label: '联网检索', target: clipToolTarget(action), known: true };
    }

    if (['web_search', 'web_search_free', 'parallel_web_search', 'ask_search', 'mcp__ask_search__web_search'].includes(lower)) {
      return {
        label: '联网搜索',
        target: pickFirstArg(nestedArgs, ['query', 'q', 'queries', 'keyword']),
        known: true,
      };
    }
    if (lower === 'web_fetch' || lower === 'advance_fetch') {
      const label = lower === 'advance_fetch' ? '深度读取网页' : '读取网页';
      return { label, target: pickFirstArg(nestedArgs, ['url'], formatToolUrlTarget), known: true };
    }
    if (lower === 'skill' || lower === 'load_skill') {
      return { label: '加载技能', target: pickFirstArg(input, ['name', 'skill', 'skillName']), known: true };
    }
    if (['read_file', 'view_file'].includes(lower)) {
      return { label: '读取文件', target: pickFirstArg(input, ['relative_path', 'path', 'file_path', 'target_file'], formatToolPathTarget), known: true };
    }
    if (['write_file', 'edit_file', 'patch_file', 'replace_file'].includes(lower)) {
      return { label: '编辑文件', target: pickFirstArg(input, ['relative_path', 'path', 'file_path', 'target_file'], formatToolPathTarget), known: true };
    }
    if (['list_dir', 'find_files', 'glob'].includes(lower)) {
      return { label: '浏览目录', target: pickFirstArg(input, ['path', 'directory', 'pattern'], formatToolPathTarget), known: true };
    }
    if (['grep', 'search_files', 'rg'].includes(lower)) {
      return { label: '检索代码', target: pickFirstArg(input, ['query', 'pattern', 'regex']), known: true };
    }
    if (['powershell', 'pwsh', 'bash', 'run_command', 'shell'].includes(lower)) {
      const cmd = pickFirstArg(input, ['command', 'cmd', 'script'], (v) => clipToolTarget(String(v).split(/\r?\n/)[0]));
      return { label: '执行命令', target: cmd, known: true };
    }
    if (['subagent', 'invoke_subagent'].includes(lower)) {
      return { label: '调用子智能体', target: pickFirstArg(input, ['role', 'Role', 'task', 'prompt', 'description']), known: true };
    }
    if (lower === 'cua_run_code') {
      return { label: '电脑操作 (CUA)', target: '', known: true };
    }
    if (lower.startsWith('mcp__openskydive__openskydive_')) {
      const operation = lower.slice('mcp__openskydive__openskydive_'.length);
      const labels = { observe: '读取应用截图', act: '后台操作', stop: '停止采集' };
      if (Object.hasOwn(labels, operation)) return { label: 'Open Skydive', target: labels[operation], known: true };
    }
    if (lower === 'mcp__slipwing__workflow_guide' || lower === 'mcp__slipwing__workflow_run') {
      return { label: 'Slipwing', target: lower.endsWith('__workflow_guide') ? '读取指南' : '后台工作流', known: true };
    }
    if (lower === 'ask_user_question') {
      return { label: '向你提问', target: pickFirstArg(input, ['title', 'question']), known: true };
    }
    if (lower === 'todo' || lower === 'todo_write') {
      return { label: '更新任务', target: '', known: true };
    }

    if (lower.startsWith('mcp__')) {
      const parts = name.split('__').slice(1);
      const server = (parts[0] || '').toLowerCase();
      const fn = (parts[1] || '').toLowerCase();
      const serverLabels = {
        documents: '文档',
        media: '媒体',
        browser: '浏览器',
        academic_search: '学术文献',
        ask_search: '联网搜索',
        notion: 'Notion',
        linear: 'Linear',
        sentry: 'Sentry',
        feishu: '飞书',
      };
      if (server === 'h3' && fn === 'render_video') {
        return { label: '本地生成视频', target: 'MiniMax H3', known: true };
      }
      if (server === 'community') {
        if (fn === 'linuxdo_search') {
          return { label: '搜索 Linux.do 帖子', target: pickFirstArg(nestedArgs, ['query']), known: true };
        }
        if (fn === 'linuxdo_topic') {
          return { label: '读取 Linux.do 帖子', target: clipToolTarget(nestedArgs.topic_id), known: true };
        }
        if (fn === 'linuxdo_topics') {
          return { label: nestedArgs.board === 'hot' ? '查看 Linux.do 热门话题' : '查看 Linux.do 最新话题', target: '', known: true };
        }
      }
      if (server === 'documents') {
        const label = fn.includes('read') ? '解析文档' : '处理文档';
        return { label, target: pickFirstArg(input, ['relative_path', 'path', 'file_path'], formatToolPathTarget), known: true };
      }
      if (server === 'media') {
        let label = '媒体处理';
        if (fn.includes('bilibili')) label = '检索 B 站';
        else if (fn.includes('transcribe')) label = '转录音视频';
        else if (fn.includes('frame')) label = '抽取视频帧';
        return { label, target: pickFirstArg(input, ['query', 'keyword', 'video_id', 'bvid', 'path']), known: true };
      }
      if (server === 'browser') {
        const action = fn.replace(/^browser_/, '');
        if (action === 'wait_for') {
          const text = pickFirstArg(nestedArgs, ['textGone', 'text']);
          const label = text ? (nestedArgs.textGone ? '等待网页文字消失' : '等待网页文字') : '等待网页';
          const seconds = Number(nestedArgs.time);
          const target = text || (Number.isFinite(seconds) && seconds > 0 ? `${seconds} 秒` : '');
          return { label, target, known: true };
        }
        const actions = {
          navigate: '打开网页', navigate_back: '返回上一个网页', snapshot: '读取页面快照',
          click: '点击网页元素', hover: '悬停在网页元素', drag: '拖动网页元素',
          type: '在网页中输入', fill_form: '填写网页表单', select_option: '选择网页选项',
          press_key: '在网页中按键', find: '查找网页元素', take_screenshot: '截取网页画面',
          tabs: '管理浏览器标签页', close: '关闭浏览器', evaluate: '执行网页脚本',
          file_upload: '上传网页文件', handle_dialog: '处理网页对话框',
        };
        // Do not put typed text, form values, scripts or file paths in the timeline.
        const label = Object.hasOwn(actions, action) ? actions[action] : '操作浏览器';
        const target = action === 'navigate' ? pickFirstArg(nestedArgs, ['url'], formatToolUrlTarget)
          : pickFirstArg(nestedArgs, ['element']);
        return { label, target, known: true };
      }
      if (server === 'academic_search') {
        return { label: '检索学术文献', target: pickFirstArg(input, ['query', 'doi', 'title']), known: true };
      }
      const srvLabel = serverLabels[server] || parts[0] || 'MCP';
      return {
        label: `调用 ${srvLabel}`,
        target: pickFirstArg(input, ['query', 'title', 'name', 'url', 'id']),
        known: true,
      };
    }

    return { label: name, target: '', known: false };
  }

  function formatToolStepText({ tool = 'tool', label = '', target = '', status = 'completed', questionSummary = '' } = {}) {
    const info = label ? { label, target } : formatToolCallSummary(tool);
    const resolvedTarget = questionSummary || info.target || '';
    const suffix = resolvedTarget ? `：${resolvedTarget}` : '';
    const st = String(status || 'completed').toLowerCase();
    if (st === 'running') return `正在${info.label}${suffix}`;
    if (st === 'completed') return `已完成 ${info.label}${suffix}`;
    if (/error|fail|denied/.test(st)) return `失败 ${info.label}${suffix}`;
    return `${status} ${info.label}${suffix}`;
  }

  function normalizeToolSteps(toolMessages) {
    const steps = [];
    for (const msg of Array.isArray(toolMessages) ? toolMessages : []) {
      const rawText = String(msg?.text || '');
      if (typeof msg?.tool === 'string' && msg.tool) {
        const status = msg.status || 'completed';
        const info = msg.toolLabel
          ? { label: msg.toolLabel, target: msg.toolTarget || '' }
          : formatToolCallSummary(msg.tool);
        const displayText = (msg.toolLabel || /^正在|^已完成|^失败/.test(rawText))
          ? (rawText || formatToolStepText({ tool: msg.tool, label: info.label, target: info.target, status }))
          : formatToolStepText({ tool: msg.tool, label: info.label, target: info.target, status });
        steps.push({
          tool: msg.tool,
          label: info.label,
          target: info.target,
          status,
          durationMs: Number(msg.durationMs) || 0,
          text: rawText || `${msg.tool} (${status})`,
          displayText,
        });
        continue;
      }
      const runningMatch = /^Running:\s*(.+)$/i.exec(rawText);
      if (runningMatch) {
        const toolName = runningMatch[1].trim();
        const info = formatToolCallSummary(toolName);
        steps.push({
          tool: toolName,
          label: info.label,
          target: info.target,
          status: 'running',
          durationMs: 0,
          text: rawText,
          displayText: formatToolStepText({ tool: toolName, label: info.label, target: info.target, status: 'running' }),
        });
        continue;
      }
      const resultMatch = /^Tool result:\s*(.+)$/i.exec(rawText);
      if (resultMatch) {
        const status = resultMatch[1].trim();
        const pending = steps.find((item) => item.status === 'running');
        if (pending) {
          pending.status = status;
          pending.text = `${pending.tool} (${status})`;
          pending.displayText = formatToolStepText({ tool: pending.tool, label: pending.label, target: pending.target, status });
          continue;
        }
        steps.push({
          tool: 'tool',
          label: '工具',
          target: '',
          status,
          durationMs: 0,
          text: rawText,
          displayText: formatToolStepText({ label: '工具', status }),
        });
        continue;
      }
      if (rawText) {
        steps.push({
          tool: rawText,
          label: rawText,
          target: '',
          status: msg?.status || 'completed',
          durationMs: Number(msg?.durationMs) || 0,
          text: rawText,
          displayText: rawText,
        });
      }
    }
    return steps;
  }

  return {
    parseMarkdown,
    parseInline,
    sanitizeHttpUrl,
    formatThinkingDuration,
    formatToolCallSummary,
    formatToolStepText,
    normalizeToolSteps,
    renderMarkdown,
    renderThinkingBlock,
    renderPlainWithLinks,
    serializeFragmentToMarkdown,
    serializeSelectionRange,
  };
});
