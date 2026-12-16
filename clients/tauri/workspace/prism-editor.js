((root) => {
  'use strict';

  const KEYWORDS = new Set([
    'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'return', 'if', 'else',
    'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw',
    'async', 'await', 'class', 'extends', 'implements', 'interface', 'type', 'enum', 'struct',
    'impl', 'pub', 'fn', 'mod', 'use', 'match', 'def', 'elif', 'pass', 'with', 'as', 'lambda',
    'yield', 'raise', 'in', 'is', 'not', 'and', 'or', 'new', 'true', 'false', 'null', 'None',
    'undefined', 'self', 'Self', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE', 'JOIN',
  ]);
  const TYPES = new Set([
    'String', 'Result', 'Option', 'Vec', 'HashMap', 'Promise', 'Array', 'Number', 'Boolean',
    'Object', 'dict', 'list', 'tuple', 'str', 'int', 'float', 'bool', 'Webview', 'State',
  ]);

  function tokenizeCodeRegex(line, lang) {
    if (typeof line !== 'string' || !line.length) return [];
    const text = line.length > 6000 ? line.slice(0, 6000) : line;
    const isPy = lang === 'python' || lang === 'py' || lang === 'sh' || lang === 'yaml';
    const regex = isPy
      ? /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(#.*$)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)(?=\s*\()|\b([A-Za-z_][A-Za-z0-9_]*)\b/g
      : /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\/\/.*$|\/\*.*?\*\/)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_$][A-Za-z0-9_$]*)(?=\s*\()|\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g;

    const tokens = [];
    let cursor = 0;
    for (const match of text.matchAll(regex)) {
      if (match.index > cursor) {
        tokens.push({ kind: 'plain', text: text.slice(cursor, match.index) });
      }
      if (match[1]) {
        tokens.push({ kind: 'str', text: match[0] });
      } else if (match[2]) {
        tokens.push({ kind: 'cmt', text: match[0] });
      } else if (match[3]) {
        tokens.push({ kind: 'num', text: match[0] });
      } else if (match[4]) {
        tokens.push({ kind: KEYWORDS.has(match[4]) ? 'kw' : 'fn', text: match[0] });
      } else if (match[5]) {
        const word = match[5];
        const kind = KEYWORDS.has(word) ? 'kw' : (TYPES.has(word) ? 'type' : 'plain');
        tokens.push({ kind, text: word });
      }
      cursor = match.index + match[0].length;
    }
    if (cursor < text.length) {
      tokens.push({ kind: 'plain', text: text.slice(cursor) });
    }
    return tokens;
  }

  function highlightLine(line, lang = '') {
    return tokenizeCodeRegex(String(line ?? ''), String(lang || '').toLowerCase());
  }

  function detectLang(relative) {
    const ext = String(relative || '').split('.').pop().toLowerCase();
    if (ext === 'py') return 'python';
    if (ext === 'rs') return 'rust';
    if (ext === 'ts' || ext === 'tsx' || ext === 'vue') return 'ts';
    if (ext === 'js' || ext === 'jsx' || ext === 'cjs' || ext === 'mjs') return 'js';
    if (ext === 'sh' || ext === 'zsh' || ext === 'yml' || ext === 'yaml') return 'sh';
    return ext;
  }

  function computeDiffHunks(oldText, newText) {
    const a = String(oldText ?? '').split(/\r?\n/);
    const b = String(newText ?? '').split(/\r?\n/);
    const ops = [];
    if (a.length * b.length <= 240000) {
      const m = a.length;
      const n = b.length;
      const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
          else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (a[i] === b[j]) {
          ops.push({ type: 'eq', oldIndex: i, newIndex: j, line: a[i] });
          i++;
          j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          ops.push({ type: 'del', oldIndex: i, line: a[i] });
          i++;
        } else {
          ops.push({ type: 'add', newIndex: j, line: b[j] });
          j++;
        }
      }
      while (i < m) ops.push({ type: 'del', oldIndex: i, line: a[i++] });
      while (j < n) ops.push({ type: 'add', newIndex: j, line: b[j++] });
    } else {
      let start = 0;
      while (start < a.length && start < b.length && a[start] === b[start]) {
        ops.push({ type: 'eq', oldIndex: start, newIndex: start, line: a[start] });
        start++;
      }
      let endA = a.length - 1;
      let endB = b.length - 1;
      const tail = [];
      while (endA >= start && endB >= start && a[endA] === b[endB]) {
        tail.push({ type: 'eq', oldIndex: endA, newIndex: endB, line: a[endA] });
        endA--;
        endB--;
      }
      for (let i = start; i <= endA; i++) ops.push({ type: 'del', oldIndex: i, line: a[i] });
      for (let j = start; j <= endB; j++) ops.push({ type: 'add', newIndex: j, line: b[j] });
      for (let t = tail.length - 1; t >= 0; t--) ops.push(tail[t]);
    }

    const hunks = [];
    let idx = 0;
    while (idx < ops.length) {
      if (ops[idx].type === 'eq') {
        idx++;
        continue;
      }
      const ctxStart = Math.max(0, idx - 2);
      let end = idx;
      while (end < ops.length) {
        if (ops[end].type !== 'eq') {
          end++;
          continue;
        }
        let lookahead = end;
        while (lookahead < ops.length && lookahead < end + 3 && ops[lookahead].type === 'eq') lookahead++;
        if (lookahead < ops.length && ops[lookahead].type !== 'eq') {
          end = lookahead;
        } else {
          break;
        }
      }
      const ctxEnd = Math.min(ops.length, end + 2);
      const slice = ops.slice(ctxStart, ctxEnd);
      const oldLines = slice.filter((o) => o.type !== 'add');
      const newLines = slice.filter((o) => o.type !== 'del');
      const oldStart = (oldLines[0]?.oldIndex ?? 0) + 1;
      const newStart = (newLines[0]?.newIndex ?? 0) + 1;
      hunks.push({
        id: `hunk-${hunks.length + 1}`,
        oldStart,
        oldCount: oldLines.length,
        newStart,
        newCount: newLines.length,
        lines: slice.map((o) => ({
          type: o.type,
          text: o.line,
          oldIndex: o.oldIndex,
          newIndex: o.newIndex,
        })),
      });
      idx = ctxEnd;
    }
    return hunks;
  }

  function applyHunkDecisions(oldText, hunks, decisions = {}) {
    const baseLines = String(oldText ?? '').split(/\r?\n/);
    if (!Array.isArray(hunks) || !hunks.length) return String(oldText ?? '');
    const sorted = [...hunks].sort((x, y) => x.oldStart - y.oldStart);
    const out = [];
    let cursor = 0;
    for (const hunk of sorted) {
      const accepted = decisions[hunk.id] !== false && decisions[hunk.id] !== 'reject';
      const hunkStart0 = Math.max(0, hunk.oldStart - 1);
      while (cursor < hunkStart0 && cursor < baseLines.length) {
        out.push(baseLines[cursor++]);
      }
      if (accepted) {
        for (const item of hunk.lines) {
          if (item.type === 'eq' || item.type === 'add') out.push(item.text);
        }
      } else {
        for (const item of hunk.lines) {
          if (item.type === 'eq' || item.type === 'del') out.push(item.text);
        }
      }
      cursor = Math.min(baseLines.length, hunkStart0 + hunk.oldCount);
    }
    while (cursor < baseLines.length) {
      out.push(baseLines[cursor++]);
    }
    return out.join('\n');
  }

  function extractReplacementBlock(text) {
    const raw = String(text || '');
    const m = raw.match(/```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)```/);
    return m ? m[1] : raw;
  }

  function mergeLineRangeReplacement(fullText, startLine, endLine, replacementBlock) {
    const lines = String(fullText ?? '').split(/\r?\n/);
    const total = lines.length;
    const s = Math.max(1, Math.min(total + 1, Number(startLine) || 1));
    const e = Math.max(s - 1, Math.min(total, Number(endLine) || s));
    const repLines = String(replacementBlock ?? '').replace(/\n$/, '').split(/\r?\n/);
    const out = [
      ...lines.slice(0, s - 1),
      ...repLines,
      ...lines.slice(e),
    ];
    return out.join('\n');
  }

  function clipUtf8Prompt(text, maxBytes = 3400) {
    const raw = String(text ?? '');
    if (typeof TextEncoder === 'undefined') return raw.slice(0, maxBytes);
    const enc = new TextEncoder();
    if (enc.encode(raw).byteLength <= maxBytes) return raw;
    let lo = 0;
    let hi = raw.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (enc.encode(raw.slice(0, mid)).byteLength <= maxBytes) lo = mid;
      else hi = mid - 1;
    }
    return raw.slice(0, lo);
  }

  function sanitizeBatchRelPath(raw) {
    let clean = String(raw || '').trim().replace(/^["'`(<[\s]+|["'`>)\]:：\s]+$/g, '');
    if (!clean || clean.length > 240) return '';
    if (clean.startsWith('/') || clean.startsWith('~') || clean.includes('\\') || clean.includes('..')) return '';
    if (!/^[a-zA-Z0-9_.\-/]+$/.test(clean)) return '';
    const hasDir = clean.includes('/');
    const hasExt = /\.(py|ts|tsx|vue|js|cjs|mjs|rs|css|html|json|toml|md|go|java|sql|ya?ml|sh)$/i.test(clean);
    if (!hasDir && !hasExt) return '';
    return clean;
  }

  function extractPathFromContextLine(line) {
    let s = String(line || '').trim();
    if (!s) return '';
    s = s.replace(/^#{1,6}\s*/, '').replace(/^[-*+]\s+/, '').replace(/^(?:文件|路径|修改|更新|File|Path)\s*[:：]\s*/i, '').trim();
    const backtickMatch = s.match(/`([^`]+)`/);
    if (backtickMatch) {
      const candidate = sanitizeBatchRelPath(backtickMatch[1]);
      if (candidate) return candidate;
    }
    const boldMatch = s.match(/\*\*([^*]+)\*\*/);
    if (boldMatch) {
      const candidate = sanitizeBatchRelPath(boldMatch[1]);
      if (candidate) return candidate;
    }
    const tokens = s.split(/\s+/);
    if (tokens.length === 1) return sanitizeBatchRelPath(tokens[0]);
    return '';
  }

  function computeNextFindingLine(findings, currentLine, direction = 1) {
    const lineSet = new Set();
    for (const item of Array.isArray(findings) ? findings : []) {
      const n = Number(item?.line ?? item);
      if (Number.isInteger(n) && n > 0) lineSet.add(n);
    }
    const sorted = Array.from(lineSet).sort((a, b) => a - b);
    if (!sorted.length) return { line: 0, index: -1, total: 0 };
    const cur = Number(currentLine) || 0;
    if (direction >= 0) {
      let idx = sorted.findIndex((ln) => ln > cur);
      if (idx < 0) idx = 0;
      return { line: sorted[idx], index: idx, total: sorted.length };
    }
    let idx = -1;
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (sorted[i] < cur) {
        idx = i;
        break;
      }
    }
    if (idx < 0) idx = sorted.length - 1;
    return { line: sorted[idx], index: idx, total: sorted.length };
  }

  function splitHighlightMatches(text, query) {
    const raw = String(text ?? '');
    const q = String(query ?? '');
    if (!q || !raw) return raw ? [{ text: raw, hit: false }] : [];
    const lowerRaw = raw.toLowerCase();
    const lowerQ = q.toLowerCase();
    const qLen = lowerQ.length;
    if (!qLen) return [{ text: raw, hit: false }];
    const out = [];
    let cursor = 0;
    while (cursor < raw.length) {
      const pos = lowerRaw.indexOf(lowerQ, cursor);
      if (pos < 0) {
        out.push({ text: raw.slice(cursor), hit: false });
        break;
      }
      if (pos > cursor) {
        out.push({ text: raw.slice(cursor, pos), hit: false });
      }
      out.push({ text: raw.slice(pos, pos + qLen), hit: true });
      cursor = pos + qLen;
    }
    return out;
  }

  function parseMultiFilePatchBlocks(markdown) {
    const text = String(markdown || '');
    const lines = text.split(/\r?\n/);
    const ordered = [];
    const byPath = new Map();
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const openMatch = line.match(/^\s*```([^\r\n]*)$/);
      if (!openMatch) {
        i += 1;
        continue;
      }
      const info = String(openMatch[1] || '').trim();
      let path = '';
      if (info) {
        const colonIdx = info.indexOf(':');
        if (colonIdx > 0) {
          path = sanitizeBatchRelPath(info.slice(colonIdx + 1));
        }
        if (!path) {
          const parts = info.split(/\s+/);
          for (let p = parts.length - 1; p >= 0; p -= 1) {
            const candidate = sanitizeBatchRelPath(parts[p]);
            if (candidate) {
              path = candidate;
              break;
            }
          }
        }
      }
      if (!path) {
        for (let back = i - 1; back >= Math.max(0, i - 3); back -= 1) {
          const prev = lines[back].trim();
          if (!prev) continue;
          path = extractPathFromContextLine(prev);
          break;
        }
      }
      const bodyLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        bodyLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      if (path) {
        const content = bodyLines.join('\n') + (bodyLines.length ? '\n' : '');
        if (!byPath.has(path) && ordered.length < 12) ordered.push(path);
        if (byPath.has(path) || ordered.includes(path)) {
          byPath.set(path, { path, content });
        }
      }
    }
    return ordered.map((p) => byPath.get(p)).filter(Boolean);
  }

  const exportedApi = {
    highlightLine,
    computeDiffHunks,
    applyHunkDecisions,
    extractReplacementBlock,
    mergeLineRangeReplacement,
    parseMultiFilePatchBlocks,
    computeNextFindingLine,
    splitHighlightMatches,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportedApi;
  }
  if (typeof document === 'undefined') return;

  const paper = document.getElementById('code-paper');
  const preview = document.getElementById('preview');
  const headerActions = document.querySelector('#workspace .source-header .actions');
  if (!paper || !preview) return;

  const selectionBar = document.createElement('div');
  selectionBar.id = 'prism-ed-selection-bar';
  selectionBar.className = 'prism-ed-selection-bar';
  selectionBar.hidden = true;

  const host = document.createElement('div');
  host.id = 'prism-editor-host';
  host.className = 'prism-ed-root';
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', '代码高亮与行内审查视图');

  const inlineButlerWrap = document.createElement('div');
  inlineButlerWrap.id = 'prism-inline-butler';
  inlineButlerWrap.className = 'prism-inline-butler';
  inlineButlerWrap.hidden = true;

  const checkpointMenu = document.createElement('div');
  checkpointMenu.id = 'prism-checkpoint-menu';
  checkpointMenu.className = 'prism-checkpoint-menu';
  checkpointMenu.hidden = true;

  paper.classList.add('is-v2-engine', 'is-view-mode', 'is-empty-file');
  paper.insertAdjacentElement('beforebegin', inlineButlerWrap);
  paper.insertAdjacentElement('beforebegin', checkpointMenu);
  paper.insertAdjacentElement('beforebegin', selectionBar);
  paper.append(host);

  const emptyGuide = document.createElement('div');
  emptyGuide.id = 'prism-editor-empty-guide';
  emptyGuide.className = 'prism-editor-empty-guide';
  emptyGuide.innerHTML = '<strong>工作区已就绪</strong><span>从左侧文件树点选源码，或按 <kbd>⌘P</kbd> 快速打开文件 · <kbd>⇧⌘F</kbd> 全局检索 · <kbd>⌘K</kbd> 唤起全能指挥栏</span>';
  paper.insertAdjacentElement('afterend', emptyGuide);

  let currentText = '';
  let currentPath = '';
  let renderedPath = '';
  let renderLimit = 1200;
  let currentFindings = [];
  let expandedFindingLines = new Set();
  let editMode = false;
  let saving = false;
  let activeLineNumber = 0;
  let selAnchorLine = null;
  let selRange = null;
  let activeInlineRequest = null;
  let lastMultiFilePatches = [];
  let findQuery = '';
  let findActiveLine = 0;
  let jumpSeq = 0;

  const toolbar = document.createElement('div');
  toolbar.className = 'prism-editor-toolbar-extras';
  const btnInlineAsk = document.createElement('button');
  btnInlineAsk.type = 'button';
  btnInlineAsk.textContent = '⌘I 改写';
  btnInlineAsk.title = '行内唤醒小菱并对比 Hunk Diff (⌘I)';

  const btnEditMode = document.createElement('button');
  btnEditMode.type = 'button';
  btnEditMode.textContent = '⌘E 编辑';
  btnEditMode.title = '切换就地编辑模式 (⌘E)';

  const btnPreviewEditDiff = document.createElement('button');
  btnPreviewEditDiff.type = 'button';
  btnPreviewEditDiff.textContent = '预览 Diff';
  btnPreviewEditDiff.hidden = true;

  const btnSaveEdit = document.createElement('button');
  btnSaveEdit.type = 'button';
  btnSaveEdit.className = 'primary';
  btnSaveEdit.textContent = '⌘S 保存';
  btnSaveEdit.hidden = true;

  const btnDiscardEdit = document.createElement('button');
  btnDiscardEdit.type = 'button';
  btnDiscardEdit.textContent = '放弃修改';
  btnDiscardEdit.hidden = true;

  const btnCheckpoints = document.createElement('button');
  btnCheckpoints.type = 'button';
  btnCheckpoints.textContent = '时间机';
  btnCheckpoints.title = '查看或恢复本地检查点快照';

  const findingNavGroup = document.createElement('span');
  findingNavGroup.className = 'prism-ed-finding-nav';
  findingNavGroup.hidden = true;
  const btnPrevFinding = document.createElement('button');
  btnPrevFinding.type = 'button';
  btnPrevFinding.textContent = '↑ 上一条';
  btnPrevFinding.title = '跳转到上一条隐患 (⌥[)';
  const findingCounter = document.createElement('span');
  findingCounter.className = 'prism-ed-finding-counter';
  const btnNextFinding = document.createElement('button');
  btnNextFinding.type = 'button';
  btnNextFinding.textContent = '↓ 下一条';
  btnNextFinding.title = '跳转到下一条隐患 (⌥])';
  findingNavGroup.append(btnPrevFinding, findingCounter, btnNextFinding);

  toolbar.append(findingNavGroup, btnInlineAsk, btnEditMode, btnPreviewEditDiff, btnSaveEdit, btnDiscardEdit, btnCheckpoints);
  if (headerActions) {
    headerActions.prepend(toolbar);
  }

  function invokeTauri(cmd, args) {
    return root.__TAURI__?.core?.invoke?.(cmd, args);
  }

  function activeBufferText() {
    return typeof preview.value === 'string' ? preview.value : currentText;
  }

  function isDirty() {
    if (!currentPath) return false;
    return (typeof preview.value === 'string' && preview.value !== currentText)
      || Boolean(root.prismLocalWorkspace?.hasUnsavedDraft?.(currentPath));
  }

  function syncToolbarVisibility() {
    const activePath = root.prismLocalWorkspace?.activeFilePath?.() || '';
    const hasFile = Boolean(activePath) && preview.hidden === false;
    toolbar.hidden = !hasFile;
    emptyGuide.hidden = hasFile;
    paper.classList.toggle('is-empty-file', !hasFile);
    const uniqueLines = Array.from(
      new Set(
        (currentFindings || [])
          .map((item) => Number(item?.line))
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ).sort((a, b) => a - b);
    findingNavGroup.hidden = !hasFile || editMode || uniqueLines.length === 0;
    if (uniqueLines.length > 0) {
      const idx = uniqueLines.indexOf(activeLineNumber);
      findingCounter.textContent = idx >= 0 ? `隐患 ${idx + 1}/${uniqueLines.length}` : `${uniqueLines.length} 处隐患`;
    }
    const dirty = hasFile && isDirty();
    const editable = root.prismLocalWorkspace?.isActiveEditable?.() !== false;
    btnEditMode.hidden = !editable && !editMode;
    btnInlineAsk.hidden = !editable;
    btnSaveEdit.hidden = !hasFile || (!editMode && !dirty);
    btnSaveEdit.disabled = saving || !dirty;
    btnSaveEdit.textContent = saving ? '保存中…' : (dirty ? '⌘S 保存改动 ●' : '已无改动');
    btnPreviewEditDiff.hidden = !hasFile || !dirty;
    btnDiscardEdit.hidden = !hasFile || !dirty;
    btnEditMode.textContent = editMode ? '退出编辑' : (dirty ? '⌘E 继续编辑' : '⌘E 编辑');
  }

  function setEditMode(next) {
    if (next && root.prismLocalWorkspace?.isActiveEditable?.() === false) {
      root.prismUX?.toast?.('该文件为只读（二进制或不支持编辑的类型）');
      return;
    }
    if (!next && currentPath && typeof preview.value === 'string') {
      root.prismLocalWorkspace?.setFileDraft?.(currentPath, preview.value, currentText);
    }
    editMode = Boolean(next) && Boolean(currentPath);
    paper.classList.toggle('is-edit-mode', editMode);
    paper.classList.toggle('is-view-mode', !editMode);
    preview.readOnly = !editMode;
    syncToolbarVisibility();
    if (editMode) {
      preview.focus();
    } else {
      renderRows();
    }
  }

  async function saveCheckpointSnapshot(note) {
    if (!currentPath) return null;
    try {
      return await invokeTauri('workspace_checkpoint_save', {
        relative: currentPath,
        content: preview.value,
        note: note || '手动快照',
      });
    } catch {
      return null;
    }
  }

  async function saveInPlaceEdits() {
    if (!currentPath || saving) return;
    const expected = currentText;
    const replacement = preview.value;
    if (replacement === expected) {
      if (editMode) setEditMode(false);
      return;
    }
    saving = true;
    syncToolbarVisibility();
    try {
      await saveCheckpointSnapshot('修改前自动备份');
      await invokeTauri('workspace_apply_edit', {
        relative: currentPath,
        expected,
        replacement,
      });
      await saveCheckpointSnapshot('⌘S 保存修改');
      currentText = replacement;
      root.prismLocalWorkspace?.markFileSaved?.(currentPath, replacement);
      if (editMode) setEditMode(false);
      preview.dispatchEvent(new CustomEvent('prism:source-painted', { detail: { lines: replacement.split(/\r?\n/).length } }));
      root.prismUX?.hud?.('check', '已保存修改并生成检查点');
    } catch (err) {
      root.prismUX?.toast?.(typeof err === 'string' ? err : '保存失败，请检查文件是否已变更', 'warn');
    } finally {
      saving = false;
      syncToolbarVisibility();
    }
  }

  function getSelectedSnippet() {
    if (!selRange) return '';
    const lines = activeBufferText().split(/\r?\n/);
    return lines.slice(Math.max(0, selRange.start - 1), selRange.end).join('\n');
  }

  function renderSelectionBar() {
    selectionBar.replaceChildren();
    selectionBar.hidden = !selRange || !currentPath || editMode;
    if (selectionBar.hidden) return;
    const label = document.createElement('strong');
    label.textContent = selRange.end > selRange.start
      ? `已选 ${currentPath} · L${selRange.start}-L${selRange.end}`
      : `已定位 ${currentPath} · L${selRange.start}`;
    const btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.textContent = '复制引用';
    btnCopy.addEventListener('click', () => {
      if (root.prismLocalWorkspace?.copyLineReference) {
        void root.prismLocalWorkspace.copyLineReference(selRange.start, selRange.end);
      } else {
        const ref = `${currentPath}:L${selRange.start}${selRange.end > selRange.start ? `-L${selRange.end}` : ''}`;
        void navigator.clipboard?.writeText?.(ref);
        root.prismUX?.hud?.('copy', `已复制 ${ref}`);
      }
    });
    const btnAsk = document.createElement('button');
    btnAsk.type = 'button';
    btnAsk.className = 'primary';
    btnAsk.textContent = '问小菱';
    btnAsk.addEventListener('click', () => {
      const panel = document.getElementById('assistant-chat-panel');
      if (panel?.hidden) document.getElementById('workspace-chat')?.click();
      const snippet = getSelectedSnippet().slice(0, 1400);
      const q = `请分析 ${currentPath} 第 L${selRange.start}-L${selRange.end} 行代码并给出改进建议：\n\`\`\`\n${snippet}\n\`\`\``;
      root.dispatchEvent(new CustomEvent('prism:open-report-question', { detail: { text: q } }));
    });
    const btnRewrite = document.createElement('button');
    btnRewrite.type = 'button';
    btnRewrite.textContent = '⌘I 局部改写';
    btnRewrite.addEventListener('click', () => {
      openInlineButler(`请优化 ${currentPath} 第 L${selRange.start}-L${selRange.end} 行逻辑`, getSelectedSnippet());
    });
    const btnClear = document.createElement('button');
    btnClear.type = 'button';
    btnClear.textContent = '✕';
    btnClear.setAttribute('aria-label', '取消行选择');
    btnClear.addEventListener('click', () => {
      selAnchorLine = null;
      selRange = null;
      syncSelectionDom();
    });
    selectionBar.append(label, btnCopy, btnAsk, btnRewrite, btnClear);
  }

  function syncSelectionDom() {
    renderSelectionBar();
    syncToolbarVisibility();
    host.querySelectorAll('.prism-ed-row').forEach((rowEl) => {
      const ln = Number(rowEl.dataset.line);
      rowEl.classList.toggle('is-active-line', ln === activeLineNumber);
      rowEl.classList.toggle('is-in-range', Boolean(selRange && ln >= selRange.start && ln <= selRange.end));
    });
  }

  function paintCodeLine(codeEl, lineText, lang, query, isCurrentFindLine) {
    codeEl.replaceChildren();
    const tokens = highlightLine(lineText, lang);
    if (!tokens.length) {
      codeEl.textContent = ' ';
      return;
    }
    const q = String(query || '');
    for (const tok of tokens) {
      if (!q) {
        if (tok.kind === 'plain') {
          codeEl.append(document.createTextNode(tok.text));
        } else {
          const span = document.createElement('span');
          span.className = `tok-${tok.kind}`;
          span.textContent = tok.text;
          codeEl.append(span);
        }
        continue;
      }
      const parent = tok.kind === 'plain' ? codeEl : (() => {
        const span = document.createElement('span');
        span.className = `tok-${tok.kind}`;
        codeEl.append(span);
        return span;
      })();
      for (const seg of splitHighlightMatches(tok.text, q)) {
        if (seg.hit) {
          const mark = document.createElement('mark');
          mark.className = `prism-ed-find-hit${isCurrentFindLine ? ' is-current' : ''}`;
          mark.textContent = seg.text;
          parent.append(mark);
        } else {
          parent.append(document.createTextNode(seg.text));
        }
      }
    }
  }

  function setFindHighlight(query, targetLine = 0) {
    const nextQ = String(query || '');
    const nextLine = Number(targetLine) || 0;
    const prevQ = findQuery;
    findQuery = nextQ;
    findActiveLine = nextLine;
    if (editMode) return;
    const buf = activeBufferText();
    const lines = buf ? buf.split(/\r\n|\r|\n/) : [];
    if (nextLine > renderLimit && lines.length >= nextLine) {
      renderLimit = Math.min(lines.length, Math.max(renderLimit, nextLine + 200));
      renderRows();
    } else if (prevQ !== nextQ || nextQ) {
      const lang = detectLang(currentPath);
      const qLower = nextQ.toLowerCase();
      host.querySelectorAll('.prism-ed-row').forEach((rowEl) => {
        const ln = Number(rowEl.dataset.line);
        const lineText = lines[ln - 1] ?? '';
        const hasExistingMark = Boolean(rowEl.querySelector('.prism-ed-find-hit'));
        const matchesLine = Boolean(qLower && lineText.toLowerCase().includes(qLower));
        if (hasExistingMark || matchesLine) {
          const codeEl = rowEl.querySelector('.prism-ed-code');
          if (codeEl) paintCodeLine(codeEl, lineText, lang, nextQ, ln === nextLine);
        }
      });
    }
    if (nextLine > 0) scrollToLineRow(nextLine);
  }

  function toggleFindingCardDom(rowEl, finding, lineNum) {
    const existing = rowEl.querySelector('.prism-ed-finding-card');
    if (expandedFindingLines.has(lineNum)) {
      expandedFindingLines.delete(lineNum);
      if (existing) existing.remove();
    } else {
      expandedFindingLines.add(lineNum);
      if (!existing && finding) rowEl.append(renderFindingCard(finding, lineNum, rowEl));
    }
  }

  function renderFindingCard(finding, lineNum, rowEl = null) {
    const card = document.createElement('div');
    card.className = 'prism-ed-finding-card';
    const head = document.createElement('div');
    head.className = 'prism-ed-finding-head';
    const title = document.createElement('strong');
    title.textContent = `L${lineNum} · ${finding.rule || '本地规则'} (${finding.severity || 'medium'})`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '收起';
    closeBtn.addEventListener('click', () => {
      expandedFindingLines.delete(lineNum);
      if (rowEl && card.parentElement === rowEl) card.remove();
      else renderRows();
    });
    head.append(title, closeBtn);

    const msg = document.createElement('p');
    msg.textContent = finding.message || '检测到潜在代码隐患。';

    const actions = document.createElement('div');
    actions.className = 'prism-ed-finding-actions';
    const fixBtn = document.createElement('button');
    fixBtn.type = 'button';
    fixBtn.className = 'primary';
    fixBtn.textContent = '问小菱修复';
    fixBtn.addEventListener('click', () => {
      const hostDlg = fixBtn.closest('dialog[open]');
      if (hostDlg) hostDlg.close();
      const panel = document.getElementById('assistant-chat-panel');
      if (panel?.hidden) document.getElementById('workspace-chat')?.click();
      const q = `请针对 ${currentPath} 第 ${lineNum} 行（规则 ${finding.rule || '本地规则'}：${finding.message}）给出修复后的完整代码块，方便我直接在工作台对比 Hunk Diff。`;
      root.dispatchEvent(new CustomEvent('prism:open-report-question', { detail: { text: q, replaceDraft: true } }));
    });
    const inlineDiffBtn = document.createElement('button');
    inlineDiffBtn.type = 'button';
    inlineDiffBtn.textContent = '⌘I 对比应用';
    inlineDiffBtn.addEventListener('click', () => {
      const hostDlg = inlineDiffBtn.closest('dialog[open]');
      if (hostDlg) hostDlg.close();
      activeLineNumber = lineNum;
      openInlineButler(`修复第 ${lineNum} 行：${finding.message || finding.rule || '代码隐患'}`);
    });
    actions.append(fixBtn, inlineDiffBtn);
    card.append(head, msg, actions);
    return card;
  }

  function renderRows() {
    if (editMode) return;
    currentPath = root.prismLocalWorkspace?.activeFilePath?.() || document.getElementById('file')?.textContent || '';
    const fileChanged = currentPath !== renderedPath;
    if (fileChanged) {
      renderedPath = currentPath;
      renderLimit = 1200;
    }
    const paintedText = typeof preview.value === 'string' ? preview.value : '';
    const baseFromWs = root.prismLocalWorkspace?.activeFileBase?.();
    currentText = (currentPath && typeof baseFromWs === 'string') ? baseFromWs : paintedText;
    const lines = paintedText ? paintedText.split(/\r\n|\r|\n/) : [];
    paper.style.setProperty('--digits', String(Math.max(4, String(lines.length).length)));
    syncToolbarVisibility();
    renderSelectionBar();
    host.replaceChildren();
    const findingsByLine = new Map();
    for (const item of currentFindings) {
      const ln = Number(item?.line);
      if (ln > 0 && !findingsByLine.has(ln)) findingsByLine.set(ln, item);
    }
    const lang = detectLang(currentPath);
    const frag = document.createDocumentFragment();
    const limit = Math.min(lines.length, renderLimit);
    for (let i = 0; i < limit; i++) {
      const lineNum = i + 1;
      const row = document.createElement('div');
      row.className = 'prism-ed-row';
      row.dataset.line = String(lineNum);
      if (lineNum === activeLineNumber) row.classList.add('is-active-line');
      if (selRange && lineNum >= selRange.start && lineNum <= selRange.end) {
        row.classList.add('is-in-range');
      }
      const finding = findingsByLine.get(lineNum);
      if (finding) row.classList.add('is-has-finding');

      const gutter = document.createElement('div');
      gutter.className = 'prism-ed-gutter';
      gutter.title = '单击定位，Shift+单击选中多行区间';
      if (finding) {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'prism-ed-finding-btn';
        dot.setAttribute('aria-label', `展开第 ${lineNum} 行规则发现`);
        const sev = String(finding.severity || '').toLowerCase();
        if (sev.includes('high') || sev.includes('crit') || sev.includes('高') || sev.includes('危')) {
          dot.classList.add('is-high');
        }
        dot.title = finding.message || '展开问题卡片';
        dot.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleFindingCardDom(row, finding, lineNum);
        });
        gutter.append(dot);
      }
      const numSpan = document.createElement('span');
      numSpan.textContent = String(lineNum);
      gutter.append(numSpan);
      gutter.addEventListener('click', (e) => {
        activeLineNumber = lineNum;
        if (e.shiftKey && selAnchorLine !== null) {
          selRange = {
            start: Math.min(selAnchorLine, lineNum),
            end: Math.max(selAnchorLine, lineNum),
          };
        } else {
          selAnchorLine = lineNum;
          selRange = { start: lineNum, end: lineNum };
        }
        syncSelectionDom();
      });

      const codeEl = document.createElement('pre');
      codeEl.className = 'prism-ed-code';
      paintCodeLine(codeEl, lines[i], lang, findQuery, lineNum === findActiveLine);
      row.append(gutter, codeEl);
      if (finding && expandedFindingLines.has(lineNum)) {
        row.append(renderFindingCard(finding, lineNum, row));
      }
      frag.append(row);
    }
    if (lines.length > limit) {
      const bar = document.createElement('div');
      bar.className = 'prism-ed-more-bar';
      const info = document.createElement('span');
      info.textContent = `…… 文件共 ${lines.length} 行，已渲染前 ${limit} 行`;
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.textContent = `再展开 ${Math.min(1200, lines.length - limit)} 行`;
      moreBtn.addEventListener('click', () => {
        renderLimit = Math.min(lines.length, renderLimit + 1200);
        renderRows();
      });
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.textContent = `展开全部（${lines.length} 行）`;
      allBtn.addEventListener('click', () => {
        renderLimit = lines.length;
        renderRows();
      });
      bar.append(info, moreBtn, allBtn);
      frag.append(bar);
    }
    host.append(frag);
    if (fileChanged) {
      const seqAtRender = ++jumpSeq;
      paper.scrollTop = 0;
      paper.scrollLeft = 0;
      preview.scrollTop = 0;
      preview.scrollLeft = 0;
      requestAnimationFrame(() => {
        if (jumpSeq !== seqAtRender || editMode) return;
        paper.scrollTop = 0;
        paper.scrollLeft = 0;
        preview.scrollTop = 0;
        preview.scrollLeft = 0;
      });
    }
  }

  function scrollToLineRow(lineNum) {
    jumpSeq += 1;
    const ln = Math.max(1, Number(lineNum) || 1);
    activeLineNumber = ln;
    if (editMode) return;
    const totalLines = activeBufferText() ? activeBufferText().split(/\r\n|\r|\n/).length : 0;
    if (ln > renderLimit && totalLines >= ln) {
      renderLimit = Math.min(totalLines, Math.max(renderLimit, ln + 200));
      renderRows();
    }
    let target = host.querySelector(`.prism-ed-row[data-line="${ln}"]`);
    if (!target) {
      renderRows();
      target = host.querySelector(`.prism-ed-row[data-line="${ln}"]`);
    } else {
      host.querySelectorAll('.prism-ed-row.is-active-line').forEach((n) => n.classList.remove('is-active-line'));
      target.classList.add('is-active-line');
    }
    if (target) {
      target.classList.remove('is-jump-flash');
      void target.offsetWidth;
      target.classList.add('is-jump-flash');
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  function renderInlineDiffHunks(oldText, newText) {
    const hunks = computeDiffHunks(oldText, newText);
    const decisions = {};
    hunks.forEach((h) => { decisions[h.id] = true; });
    const viewer = document.createElement('div');
    viewer.className = 'prism-hunk-viewer';
    if (!hunks.length) {
      const empty = document.createElement('p');
      empty.className = 'status';
      empty.textContent = '提案内容与当前文件完全一致，没有需要应用的差异 Hunk。';
      viewer.append(empty);
      return viewer;
    }
    for (const h of hunks) {
      const box = document.createElement('div');
      box.className = 'prism-hunk';
      const head = document.createElement('div');
      head.className = 'prism-hunk-head';
      const info = document.createElement('span');
      info.textContent = `@@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@`;
      const btns = document.createElement('div');
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'primary';
      toggle.textContent = '✓ 已接受';
      toggle.addEventListener('click', () => {
        decisions[h.id] = !decisions[h.id];
        toggle.classList.toggle('primary', decisions[h.id]);
        toggle.textContent = decisions[h.id] ? '✓ 已接受' : '已忽略';
      });
      btns.append(toggle);
      head.append(info, btns);

      const linesBox = document.createElement('div');
      linesBox.className = 'prism-hunk-lines';
      for (const ln of h.lines) {
        const div = document.createElement('div');
        div.className = 'prism-hunk-line';
        if (ln.type === 'add') div.classList.add('is-add');
        else if (ln.type === 'del') div.classList.add('is-del');
        const prefix = ln.type === 'add' ? '+ ' : ln.type === 'del' ? '- ' : '  ';
        div.textContent = prefix + ln.text;
        linesBox.append(div);
      }
      box.append(head, linesBox);
      viewer.append(box);
    }

    const applyBar = document.createElement('div');
    applyBar.className = 'prism-inline-butler-row';
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'primary';
    applyBtn.textContent = '应用已选 Hunk 并存快照';
    applyBtn.addEventListener('click', async () => {
      applyBtn.disabled = true;
      const nextText = applyHunkDecisions(oldText, hunks, decisions);
      try {
        await saveCheckpointSnapshot('⌘I 应用前自动备份');
        await invokeTauri('workspace_apply_edit', {
          relative: currentPath,
          expected: oldText,
          replacement: nextText,
        });
        await saveCheckpointSnapshot('⌘I 应用 Hunk Diff');
        currentText = nextText;
        preview.value = nextText;
        root.prismLocalWorkspace?.markFileSaved?.(currentPath, nextText);
        inlineButlerWrap.hidden = true;
        if (editMode) setEditMode(false);
        preview.dispatchEvent(new CustomEvent('prism:source-painted', { detail: { lines: nextText.split(/\r?\n/).length } }));
        root.prismUX?.hud?.('check', '已应用 Hunk 差异并保存检查点');
      } catch (err) {
        root.prismUX?.toast?.(typeof err === 'string' ? err : '应用补丁失败，请检查文件是否已在外部改动', 'warn');
      } finally {
        applyBtn.disabled = false;
      }
    });
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = '关闭对比';
    cancelBtn.addEventListener('click', () => { inlineButlerWrap.hidden = true; });
    applyBar.append(applyBtn, cancelBtn);
    viewer.append(applyBar);
    return viewer;
  }

  function openInlineButler(prefill = '', seedProposal = '', options = {}) {
    if (!currentPath) {
      root.prismUX?.toast?.('请先在左侧选择或打开一个本地源码文件');
      return;
    }
    const resolvedPrefill = prefill
      || (selRange ? `请优化 ${currentPath} 第 L${selRange.start}-L${selRange.end} 行逻辑` : '');
    const focusRange = selRange || (activeLineNumber > 0 ? { start: activeLineNumber, end: activeLineNumber } : null);
    inlineButlerWrap.hidden = false;
    inlineButlerWrap.replaceChildren();

    const row = document.createElement('div');
    row.className = 'prism-inline-butler-row prism-inline-butler-compact';
    if (focusRange) {
      const scopeChip = document.createElement('span');
      scopeChip.className = 'prism-inline-scope-chip';
      scopeChip.textContent = focusRange.end > focusRange.start
        ? `L${focusRange.start}-L${focusRange.end}`
        : `L${focusRange.start}`;
      row.append(scopeChip);
    }
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'prism-inline-butler-input';
    input.placeholder = `描述对 ${currentPath}${focusRange ? ` (L${focusRange.start})` : ''} 的改写目标，回车直连小菱生成…`;
    input.value = resolvedPrefill;

    const askBtn = document.createElement('button');
    askBtn.type = 'button';
    askBtn.className = 'primary';
    askBtn.textContent = '问小菱生成';

    const manualBox = document.createElement('div');
    manualBox.className = 'prism-inline-butler-manual';
    const hasSeed = Boolean(seedProposal) || Boolean(options.waitingExternal);
    manualBox.hidden = !hasSeed;

    const toggleManualBtn = document.createElement('button');
    toggleManualBtn.type = 'button';
    toggleManualBtn.textContent = hasSeed ? '收起代码框' : '手动 Diff';
    toggleManualBtn.title = '展开或收起手动代码对比与剪贴板 Diff 面板';
    toggleManualBtn.addEventListener('click', () => {
      manualBox.hidden = !manualBox.hidden;
      toggleManualBtn.textContent = manualBox.hidden ? '手动 Diff' : '收起代码框';
      if (!manualBox.hidden) proposalArea.focus({ preventScroll: true });
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '收起';
    closeBtn.addEventListener('click', () => {
      activeInlineRequest = null;
      inlineButlerWrap.hidden = true;
    });
    row.append(input, askBtn, toggleManualBtn, closeBtn);

    const proposalArea = document.createElement('textarea');
    proposalArea.className = 'prism-inline-butler-textarea';
    proposalArea.rows = 4;
    proposalArea.spellcheck = false;
    proposalArea.placeholder = '在此粘贴小菱回复的代码或修改后的全文文本，即刻切分可逐块 Accept/Reject 的 Hunk Diff…';
    proposalArea.value = seedProposal || '';

    const diffRow = document.createElement('div');
    diffRow.className = 'prism-inline-butler-row';
    const pasteBtn = document.createElement('button');
    pasteBtn.type = 'button';
    pasteBtn.textContent = '读取剪贴板对比';
    const buildDiffBtn = document.createElement('button');
    buildDiffBtn.type = 'button';
    buildDiffBtn.textContent = '生成 Hunk Diff';
    const statusLine = document.createElement('span');
    statusLine.className = 'status';
    if (options.waitingExternal) {
      activeInlineRequest = {
        id: options.requestId || `inline-${Date.now()}`,
        path: currentPath,
        scopeStart: options.scopeStart || 1,
        scopeEnd: options.scopeEnd || 0,
        scoped: Boolean(options.scoped),
      };
      statusLine.textContent = '正在等待小菱流式返回补丁，完成后将自动渲染 Hunk Diff…';
    }
    diffRow.append(pasteBtn, buildDiffBtn, statusLine);
    manualBox.append(proposalArea, diffRow);

    function paintHunkDiff(rawProposed) {
      manualBox.hidden = false;
      toggleManualBtn.textContent = '收起代码框';
      const extracted = extractReplacementBlock(rawProposed);
      const proposed = activeInlineRequest?.scoped
        ? mergeLineRangeReplacement(currentText, activeInlineRequest.scopeStart, activeInlineRequest.scopeEnd, extracted)
        : extracted;
      proposalArea.value = proposed;
      statusLine.textContent = '请逐块勾选需要接受或忽略的差异 Hunk：';
      const oldViewer = inlineButlerWrap.querySelector('.prism-hunk-viewer');
      if (oldViewer) oldViewer.remove();
      inlineButlerWrap.append(renderInlineDiffHunks(currentText, proposed));
      askBtn.disabled = false;
      askBtn.textContent = '问小菱生成';
    }

    inlineButlerWrap._paintHunkDiff = paintHunkDiff;

    askBtn.addEventListener('click', () => {
      const panel = document.getElementById('assistant-chat-panel');
      if (panel?.hidden) document.getElementById('workspace-chat')?.click();
      const buf = activeBufferText();
      const lines = buf ? buf.split(/\r\n|\r|\n/) : [];
      const range = selRange || (activeLineNumber > 0 ? { start: Math.max(1, activeLineNumber - 30), end: Math.min(lines.length, activeLineNumber + 30) } : null);
      const isScoped = Boolean(range && lines.length > 90);
      const scopeStart = isScoped ? Math.max(1, range.start - 10) : 1;
      const scopeEnd = isScoped ? Math.min(lines.length, range.end + 10) : lines.length;
      const snippet = lines.slice(scopeStart - 1, scopeEnd).join('\n');
      const reqId = `inline-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
      activeInlineRequest = {
        id: reqId,
        path: currentPath,
        scopeStart,
        scopeEnd,
        scoped: isScoped,
      };
      const goal = input.value.trim() || '重构并修复潜在隐患';
      const rangeDesc = isScoped ? `第 L${scopeStart}-L${scopeEnd} 行片段` : `完整文件（共 ${lines.length} 行）`;
      const header = `请直接改写本地文件 \`${currentPath}\` 的${rangeDesc}，目标：${goal}。\n请只返回修改后的该${isScoped ? '片段' : '文件'}完整代码（用 \`\`\` 代码块包裹），系统将自动渲染 Hunk Diff：\n\n\`\`\`\n`;
      const footer = '\n```';
      const allowedCodeBytes = Math.max(400, 3400 - new TextEncoder().encode(header + footer).byteLength);
      const clippedCode = clipUtf8Prompt(snippet, allowedCodeBytes);
      const promptText = header + clippedCode + footer;

      askBtn.disabled = true;
      askBtn.textContent = '小菱生成中…';
      manualBox.hidden = false;
      toggleManualBtn.textContent = '收起代码框';
      statusLine.textContent = '已直连小菱生成补丁中，回复完成后将自动渲染逐块 Hunk Diff…';
      root.dispatchEvent(new CustomEvent('prism:open-report-question', {
        detail: {
          text: promptText,
          autoSubmit: true,
          replaceDraft: true,
          inlineRequestId: reqId,
        },
      }));
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        askBtn.click();
      }
    });

    buildDiffBtn.addEventListener('click', () => {
      if (!proposalArea.value.trim()) {
        statusLine.textContent = '请先输入或粘贴修改后的代码内容';
        return;
      }
      activeInlineRequest = null;
      paintHunkDiff(proposalArea.value);
    });

    pasteBtn.addEventListener('click', async () => {
      try {
        const clip = await navigator.clipboard?.readText?.();
        if (!clip) {
          statusLine.textContent = '剪贴板为空';
          return;
        }
        activeInlineRequest = null;
        proposalArea.value = clip;
        paintHunkDiff(clip);
      } catch {
        statusLine.textContent = '无法读取系统剪贴板，请直接按 ⌘V 粘贴到下方文本框';
        proposalArea.focus({ preventScroll: true });
      }
    });

    inlineButlerWrap.append(row, manualBox);
    if (seedProposal && seedProposal !== currentText) {
      paintHunkDiff(seedProposal);
    } else {
      input.focus({ preventScroll: true });
    }
    if (focusRange?.start && !editMode) {
      requestAnimationFrame(() => {
        const span = (focusRange.end || focusRange.start) - focusRange.start;
        const midLine = focusRange.start + Math.floor(span / 2);
        const sample = host.querySelector(`.prism-ed-row[data-line="${focusRange.start}"]`);
        const rowH = sample?.getBoundingClientRect?.().height || 21;
        const fits = (span + 1) * rowH + 24 <= paper.clientHeight;
        const anchorLine = fits ? midLine : focusRange.start;
        const anchorRow = host.querySelector(`.prism-ed-row[data-line="${anchorLine}"]`);
        anchorRow?.scrollIntoView?.({ block: fits ? 'center' : 'start', behavior: 'auto' });
      });
    }
    if (seedProposal) {
      root.prismUX?.hud?.('code', '已在顶部展开 Hunk Diff 预览');
    }
  }

  async function openBatchDiffReview(items) {
    const patches = Array.isArray(items) ? items.slice(0, 12) : [];
    if (!patches.length) {
      root.prismUX?.toast?.('未识别到带相对路径的多文件代码补丁块', 'warn');
      return;
    }
    inlineButlerWrap.hidden = false;
    inlineButlerWrap.replaceChildren();

    const header = document.createElement('div');
    header.className = 'prism-inline-butler-row';
    const title = document.createElement('strong');
    title.textContent = `多文件批量差异审阅（共 ${patches.length} 个文件）`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '收起批量审阅';
    closeBtn.addEventListener('click', () => { inlineButlerWrap.hidden = true; });
    header.append(title, closeBtn);
    const loadingHint = document.createElement('p');
    loadingHint.className = 'status';
    loadingHint.textContent = '正在读取工作区源文件并生成多文件 Hunk Diff…';
    inlineButlerWrap.append(header, loadingHint);

    const fileEntries = [];
    for (const item of patches) {
      try {
        const oldText = String(await invokeTauri('workspace_read', { relative: item.path }));
        const hunks = computeDiffHunks(oldText, item.content);
        const decisions = {};
        hunks.forEach((h) => { decisions[h.id] = true; });
        let adds = 0;
        let dels = 0;
        for (const h of hunks) {
          for (const ln of h.lines) {
            if (ln.type === 'add') adds += 1;
            else if (ln.type === 'del') dels += 1;
          }
        }
        fileEntries.push({
          path: item.path,
          oldText,
          newText: item.content,
          hunks,
          decisions,
          adds,
          dels,
          enabled: hunks.length > 0,
          error: '',
        });
      } catch (err) {
        fileEntries.push({
          path: item.path,
          oldText: '',
          newText: item.content,
          hunks: [],
          decisions: {},
          adds: 0,
          dels: 0,
          enabled: false,
          error: typeof err === 'string' ? err : '文件不存在或暂不可读（仅支持修改已有源码文件）',
        });
      }
    }
    loadingHint.remove();

    const cardsWrap = document.createElement('div');
    cardsWrap.className = 'prism-batch-review-list';
    for (const entry of fileEntries) {
      const card = document.createElement('div');
      card.className = 'prism-batch-file-card';
      const head = document.createElement('div');
      head.className = 'prism-batch-file-head';
      const label = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = entry.enabled;
      cb.disabled = Boolean(entry.error) || !entry.hunks.length;
      cb.addEventListener('change', () => { entry.enabled = cb.checked; });
      const pathCode = document.createElement('code');
      pathCode.textContent = entry.path;
      label.append(cb, pathCode);

      const stats = document.createElement('span');
      stats.className = 'prism-batch-stats';
      if (entry.error) {
        stats.textContent = entry.error;
      } else if (!entry.hunks.length) {
        stats.textContent = '无差异';
      } else {
        stats.textContent = `+${entry.adds} / -${entry.dels} · ${entry.hunks.length} 处 Hunk`;
      }
      head.append(label, stats);
      card.append(head);

      if (!entry.error && entry.hunks.length) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = '展开逐块 Diff 审阅';
        details.append(summary);
        for (const h of entry.hunks) {
          const hBox = document.createElement('div');
          hBox.className = 'prism-hunk';
          const hHead = document.createElement('div');
          hHead.className = 'prism-hunk-head';
          const info = document.createElement('span');
          info.textContent = `@@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@`;
          const toggle = document.createElement('button');
          toggle.type = 'button';
          toggle.className = 'primary';
          toggle.textContent = '✓ 已接受';
          toggle.addEventListener('click', () => {
            entry.decisions[h.id] = !entry.decisions[h.id];
            toggle.classList.toggle('primary', entry.decisions[h.id]);
            toggle.textContent = entry.decisions[h.id] ? '✓ 已接受' : '已忽略';
          });
          hHead.append(info, toggle);
          const linesBox = document.createElement('div');
          linesBox.className = 'prism-hunk-lines';
          for (const ln of h.lines) {
            const div = document.createElement('div');
            div.className = 'prism-hunk-line';
            if (ln.type === 'add') div.classList.add('is-add');
            else if (ln.type === 'del') div.classList.add('is-del');
            div.textContent = (ln.type === 'add' ? '+ ' : ln.type === 'del' ? '- ' : '  ') + ln.text;
            linesBox.append(div);
          }
          hBox.append(hHead, linesBox);
          details.append(hBox);
        }
        card.append(details);
      }
      cardsWrap.append(card);
    }

    const actionRow = document.createElement('div');
    actionRow.className = 'prism-inline-butler-row';
    const applyAllBtn = document.createElement('button');
    applyAllBtn.type = 'button';
    applyAllBtn.className = 'primary';
    applyAllBtn.textContent = '批量应用已选补丁（失败自动回滚）';
    const statusText = document.createElement('span');
    statusText.className = 'status';
    let undoAllBtn = null;

    applyAllBtn.addEventListener('click', async () => {
      const targets = fileEntries.filter((e) => e.enabled && !e.error && e.hunks.length);
      if (!targets.length) {
        statusText.textContent = '请至少勾选 1 个包含有效差异的文件';
        return;
      }
      applyAllBtn.disabled = true;
      const receipts = [];
      try {
        for (const item of targets) {
          const nextText = applyHunkDecisions(item.oldText, item.hunks, item.decisions);
          if (nextText === item.oldText) continue;
          const receipt = await invokeTauri('workspace_apply_edit', {
            relative: item.path,
            expected: item.oldText,
            replacement: nextText,
          });
          receipts.push({
            relative: item.path,
            editId: receipt?.editId || receipt?.edit_id,
            nextText,
          });
        }
        if (!receipts.length) {
          statusText.textContent = '所选文件所有 Hunk 均被忽略，未修改磁盘文件';
          applyAllBtn.disabled = false;
          return;
        }
        const activeHit = receipts.find((r) => r.relative === currentPath);
        if (activeHit) {
          currentText = activeHit.nextText;
          preview.value = activeHit.nextText;
          if (editMode) setEditMode(false);
          preview.dispatchEvent(new CustomEvent('prism:source-painted', { detail: { lines: currentText.split(/\r?\n/).length } }));
        }
        statusText.textContent = `已原子应用 ${receipts.length} 个文件补丁`;
        root.prismUX?.hud?.('check', `已批量应用 ${receipts.length} 个文件补丁`);
        if (undoAllBtn) undoAllBtn.remove();
        undoAllBtn = document.createElement('button');
        undoAllBtn.type = 'button';
        undoAllBtn.textContent = `一键撤销本批改动 (${receipts.length})`;
        undoAllBtn.addEventListener('click', async () => {
          undoAllBtn.disabled = true;
          try {
            for (let idx = receipts.length - 1; idx >= 0; idx -= 1) {
              const r = receipts[idx];
              if (r.editId) await invokeTauri('workspace_undo_edit', { relative: r.relative, editId: r.editId });
            }
            if (currentPath && receipts.some((r) => r.relative === currentPath)) {
              const restored = await invokeTauri('workspace_read', { relative: currentPath });
              currentText = String(restored || '');
              preview.value = currentText;
              preview.dispatchEvent(new CustomEvent('prism:source-painted', { detail: { lines: currentText.split(/\r?\n/).length } }));
            }
            statusText.textContent = '已整批撤销刚才的多文件改动';
            root.prismUX?.hud?.('back', '已撤销本批多文件改动');
            undoAllBtn.remove();
          } catch (undoErr) {
            root.prismUX?.toast?.(typeof undoErr === 'string' ? undoErr : '批量撤销部分失败，请检查文件状态', 'warn');
            undoAllBtn.disabled = false;
          }
        });
        actionRow.append(undoAllBtn);
        let verifyBtn = actionRow.querySelector('.prism-batch-verify-btn');
        if (!verifyBtn) {
          verifyBtn = document.createElement('button');
          verifyBtn.type = 'button';
          verifyBtn.className = 'prism-batch-verify-btn';
          verifyBtn.textContent = '▶ 运行 /verify 验证改动';
          verifyBtn.addEventListener('click', () => {
            const panel = document.getElementById('assistant-chat-panel');
            if (panel?.hidden) document.getElementById('workspace-chat')?.click();
            root.dispatchEvent(new CustomEvent('prism:open-report-question', {
              detail: { text: '/verify', autoSubmit: true, replaceDraft: true },
            }));
          });
          actionRow.append(verifyBtn);
        }
      } catch (err) {
        for (let idx = receipts.length - 1; idx >= 0; idx -= 1) {
          const r = receipts[idx];
          if (r.editId) {
            try { await invokeTauri('workspace_undo_edit', { relative: r.relative, editId: r.editId }); } catch { /* best-effort rollback */ }
          }
        }
        const msg = typeof err === 'string' ? err : '部分文件写入失败，已自动回滚本批前面所有更改';
        statusText.textContent = msg;
        root.prismUX?.toast?.(msg, 'warn');
      } finally {
        applyAllBtn.disabled = false;
      }
    });
    actionRow.append(applyAllBtn, statusText);
    inlineButlerWrap.append(cardsWrap, actionRow);
  }

  function openLastBatchDiffReview() {
    if (!lastMultiFilePatches.length) return false;
    void openBatchDiffReview(lastMultiFilePatches);
    return true;
  }

  async function toggleCheckpointsPopover() {
    if (!checkpointMenu.hidden) {
      checkpointMenu.hidden = true;
      return;
    }
    if (!currentPath) return;
    checkpointMenu.hidden = false;
    checkpointMenu.replaceChildren();
    const head = document.createElement('div');
    head.className = 'prism-inline-butler-row';
    const title = document.createElement('strong');
    title.textContent = `检查点时间机 · ${currentPath}`;
    const snapBtn = document.createElement('button');
    snapBtn.type = 'button';
    snapBtn.className = 'primary';
    snapBtn.textContent = '+ 立即保存快照';
    snapBtn.addEventListener('click', async () => {
      snapBtn.disabled = true;
      await saveCheckpointSnapshot('手动时间点');
      checkpointMenu.hidden = true;
      await toggleCheckpointsPopover();
    });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '关闭';
    closeBtn.addEventListener('click', () => { checkpointMenu.hidden = true; });
    head.append(title, snapBtn, closeBtn);
    checkpointMenu.append(head);

    try {
      const data = await invokeTauri('workspace_checkpoint_list', { relative: currentPath });
      const items = Array.isArray(data?.items) ? data.items : [];
      if (!items.length) {
        const empty = document.createElement('p');
        empty.className = 'status';
        empty.textContent = '当前文件暂无检查点，点击“+ 立即保存快照”或在 ⌘S / ⌘I 保存时自动创建。';
        checkpointMenu.append(empty);
        return;
      }
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'prism-checkpoint-item';
        const ts = item.created_at ? new Date(item.created_at * 1000).toLocaleString('zh-CN') : '';
        const meta = document.createElement('span');
        meta.textContent = `${item.note || '代码快照'} · ${ts} · ${item.bytes} B`;
        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.textContent = '恢复此版本';
        restoreBtn.addEventListener('click', async () => {
          restoreBtn.disabled = true;
          restoreBtn.textContent = '恢复中…';
          try {
            const res = await invokeTauri('workspace_checkpoint_restore', { checkpointId: item.id });
            if (typeof res?.content === 'string') {
              currentText = res.content;
              preview.value = res.content;
              checkpointMenu.hidden = true;
              if (editMode) setEditMode(false);
              preview.dispatchEvent(new CustomEvent('prism:source-painted', { detail: { lines: res.content.split(/\r?\n/).length } }));
              root.prismUX?.hud?.('check', '已恢复至历史检查点');
            }
          } catch (err) {
            root.prismUX?.toast?.(typeof err === 'string' ? err : '恢复失败', 'warn');
            restoreBtn.disabled = false;
            restoreBtn.textContent = '恢复此版本';
          }
        });
        row.append(meta, restoreBtn);
        checkpointMenu.append(row);
      }
    } catch (err) {
      const p = document.createElement('p');
      p.className = 'status';
      p.textContent = typeof err === 'string' ? err : '无法读取检查点历史';
      checkpointMenu.append(p);
    }
  }

  function navigateFinding(direction) {
    const res = computeNextFindingLine(currentFindings, activeLineNumber, direction);
    if (!res.line) return;
    expandedFindingLines.clear();
    expandedFindingLines.add(res.line);
    host.querySelectorAll('.prism-ed-finding-card').forEach((card) => card.remove());
    activeLineNumber = res.line;
    const rowEl = host.querySelector(`.prism-ed-row[data-line="${res.line}"]`);
    const finding = currentFindings.find((item) => Number(item?.line) === res.line);
    if (rowEl && finding) {
      rowEl.append(renderFindingCard(finding, res.line, rowEl));
      syncSelectionDom();
    } else {
      renderRows();
    }
    scrollToLineRow(res.line);
    syncToolbarVisibility();
  }

  btnPrevFinding.addEventListener('click', () => navigateFinding(-1));
  btnNextFinding.addEventListener('click', () => navigateFinding(1));

  btnInlineAsk.addEventListener('click', () => openInlineButler());
  btnEditMode.addEventListener('click', () => setEditMode(!editMode));
  btnSaveEdit.addEventListener('click', () => void saveInPlaceEdits());
  btnDiscardEdit.addEventListener('click', () => {
    activeInlineRequest = null;
    inlineButlerWrap.hidden = true;
    preview.value = currentText;
    if (currentPath) root.prismLocalWorkspace?.clearFileDraft?.(currentPath);
    if (editMode) setEditMode(false);
    else {
      renderRows();
      syncToolbarVisibility();
    }
    root.prismUX?.hud?.('back', '已放弃未保存改动');
  });
  btnPreviewEditDiff.addEventListener('click', () => {
    openInlineButler('预览本地编辑差异', preview.value);
  });
  btnCheckpoints.addEventListener('click', () => void toggleCheckpointsPopover());
  preview.addEventListener('input', () => {
    if (editMode) {
      if (currentPath) root.prismLocalWorkspace?.setFileDraft?.(currentPath, preview.value, currentText);
      syncToolbarVisibility();
    }
  });
  preview.addEventListener('keydown', (e) => {
    if (!editMode || e.isComposing || e.key !== 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const val = preview.value;
    const start = preview.selectionStart ?? 0;
    const end = preview.selectionEnd ?? start;
    if (start === end && !e.shiftKey) {
      preview.value = val.slice(0, start) + '  ' + val.slice(end);
      preview.setSelectionRange(start + 2, start + 2);
      syncToolbarVisibility();
      return;
    }
    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const lineEndIdx = val.indexOf('\n', end);
    const blockEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
    const lines = val.slice(lineStart, blockEnd).split('\n');
    let nextLines;
    let deltaStart = 0;
    let deltaTotal = 0;
    if (e.shiftKey) {
      nextLines = lines.map((ln, idx) => {
        const trimmed = ln.startsWith('  ') ? ln.slice(2) : (ln.startsWith('\t') ? ln.slice(1) : ln);
        const removed = ln.length - trimmed.length;
        if (idx === 0) deltaStart = -removed;
        deltaTotal -= removed;
        return trimmed;
      });
    } else {
      nextLines = lines.map((ln, idx) => {
        if (idx === 0) deltaStart = 2;
        deltaTotal += 2;
        return `  ${ln}`;
      });
    }
    preview.value = val.slice(0, lineStart) + nextLines.join('\n') + val.slice(blockEnd);
    preview.setSelectionRange(Math.max(lineStart, start + deltaStart), Math.max(lineStart, end + deltaTotal));
    if (currentPath) root.prismLocalWorkspace?.setFileDraft?.(currentPath, preview.value, currentText);
    syncToolbarVisibility();
  });

  preview.addEventListener('prism:source-painted', () => {
    if (editMode) {
      editMode = false;
      paper.classList.remove('is-edit-mode');
      paper.classList.add('is-view-mode');
      preview.readOnly = true;
    }
    inlineButlerWrap.hidden = true;
    checkpointMenu.hidden = true;
    selAnchorLine = null;
    selRange = null;
    renderRows();
  });

  root.addEventListener('prism:file-findings-updated', (e) => {
    currentFindings = Array.isArray(e?.detail?.items) ? e.detail.items : [];
    expandedFindingLines.clear();
    const sortedLines = Array.from(new Set(
      currentFindings.map((item) => Number(item?.line)).filter((n) => Number.isInteger(n) && n > 0),
    )).sort((a, b) => a - b);
    if (sortedLines.length) {
      expandedFindingLines.add(sortedLines[0]);
      activeLineNumber = sortedLines[0];
    } else {
      activeLineNumber = 0;
    }
    renderRows();
  });

  root.addEventListener('prism:assistant-turn-completed', (e) => {
    const detail = e?.detail || {};
    const answer = String(detail.answer || '');
    const batchBlocks = parseMultiFilePatchBlocks(answer);
    if (batchBlocks.length >= 2) {
      lastMultiFilePatches = batchBlocks;
      root.dispatchEvent(new CustomEvent('prism:multi-file-patches-ready', {
        detail: { count: batchBlocks.length, files: batchBlocks.map((b) => b.path) },
      }));
    }
    if (!activeInlineRequest || inlineButlerWrap.hidden || activeInlineRequest.path !== currentPath) return;
    const idMatches = detail.inlineRequestId && detail.inlineRequestId === activeInlineRequest.id;
    const hasFence = /```[\s\S]*?```/.test(answer);
    if (!idMatches && !hasFence) return;
    if (typeof inlineButlerWrap._paintHunkDiff === 'function') {
      inlineButlerWrap._paintHunkDiff(answer);
      activeInlineRequest = null;
      root.prismUX?.hud?.('sparkles', '小菱补丁已就绪，请逐块勾选 Hunk');
    }
  });

  root.addEventListener('prism:highlight-line', (e) => {
    if (e?.detail?.line) scrollToLineRow(e.detail.line);
  });

  document.addEventListener('keydown', (e) => {
    if (e.isComposing || document.body.classList.contains('prism-role-admin')) return;
    if (e.key === 'Escape') {
      if (!inlineButlerWrap.hidden) { inlineButlerWrap.hidden = true; e.preventDefault(); return; }
      if (!checkpointMenu.hidden) { checkpointMenu.hidden = true; e.preventDefault(); return; }
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (e.altKey && !mod) {
      const el = document.activeElement;
      const inEditable = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (!inEditable && currentFindings.length && !editMode) {
        if (e.key === ']' || e.code === 'BracketRight') {
          e.preventDefault();
          navigateFinding(1);
          return;
        }
        if (e.key === '[' || e.code === 'BracketLeft') {
          e.preventDefault();
          navigateFinding(-1);
          return;
        }
      }
    }
    if (!mod || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 'i') {
      e.preventDefault();
      openInlineButler();
    } else if (key === 'e') {
      e.preventDefault();
      setEditMode(!editMode);
    } else if (key === 's' && (editMode || isDirty())) {
      e.preventDefault();
      void saveInPlaceEdits();
    }
  });

  root.prismEditor = Object.freeze({
    ...exportedApi,
    openInlineButler,
    openBatchDiffReview,
    openLastBatchDiffReview,
    setEditMode,
    setFindHighlight,
    renderRows,
    scrollToLineRow,
    isDirty,
  });
})(typeof window !== 'undefined' ? window : globalThis);
