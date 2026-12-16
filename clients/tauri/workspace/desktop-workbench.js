(() => {
  'use strict';
  const preview = document.getElementById('preview');
  const gutter = document.getElementById('code-lines');
  const toggle = document.getElementById('tree-toggle');
  const tree = document.getElementById('project-rail');
  const narrow = window.matchMedia('(max-width: 620px)');
  const paper = document.getElementById('code-paper');
  const ink = document.getElementById('code-ink');
  let count = 0, lines = null;
  let findingsMap = new Map();
  let selAnchorLine = null;
  let selRange = null;
  let draggingLines = false;
  const tokens = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\/\/.*$|^\s*#.*$)|\b(import|export|from|const|let|return|if|else|function|class|interface|type|async|await|new|pub|fn|use|struct|enum|impl|def|match|for|while|in|try|catch|throw|as|extends|filter|true|false|null|None|undefined)\b|\b(\d+(?:\.\d+)?)\b/g;
  function highlight(text, host) {
    if (text.length > 8000) { host.append(document.createTextNode(text)); return; }
    let offset = 0;
    for (const match of text.matchAll(tokens)) {
      host.append(document.createTextNode(text.slice(offset,match.index)));
      const token = document.createElement('span');
      token.className = match[1] ? 'token-string' : match[2] ? 'token-comment' : match[3] ? 'token-keyword' : 'token-number';
      token.textContent = match[0]; host.append(token); offset = match.index + match[0].length;
    }
    host.append(document.createTextNode(text.slice(offset)));
  }
  const glyphs = {
    'choose':'folder', 'tree-toggle':'folder', 'workspace-source':'code', 'sections-open':'search',
    'desktop-home':'grid', 'workspace-options':'settings', 'workspace-account':'user',
    'workspace-activity':'tasks', 'local-review-history':'history', 'workspace-hosting':'cloud',
    'up':'back', 'edit':'code', 'file-actions':'file', 'library-close':'close', 'library-back':'back',
    'sections-close':'close', 'sections-back':'back', 'assistant-work-toggle':'folder',
    'close-assistant-chat':'close', 'assistant-history':'history', 'assistant-activity':'tasks',
  };
  const menuGlyphs = new Map([
    ['打开本地项目','folder'],['打开项目','folder'],['任务动态','tasks'],['本地记录','history'],
    ['云端报告','cloud'],['本机选项','settings'],['小菱','chat'],['个人资料','user'],
    ['我的 Token 用量','report'],['个人知识库','book'],['我的 Agent','sparkles'],['个性化画像','user'],
    ['共享 Agent 与 Skill','grid'],['我的企业','enterprise'],['我的钱包','wallet'],['账号设置','settings'],
    ['浏览全部分区','search'],['操作审计','history'],['管理总览','grid'],['财务查询','wallet'],['计费与退款','wallet'],
    ['云端项目','folder'],['云端审查任务','tasks'],['审查任务','tasks'],['审查报告','report'],['支持工单','tasks'],
    ['我的工单','tasks'],['我的反馈','chat'],['问题追踪','alert'],['开发者论坛','chat'],['账户模型配置','settings'],
    ['报告模板','report'],['我的共享发布','layers'],['打开云端源码','code'],['登录 Prism','user'],['注册账户','plus'],
    ['用户与权限中心','shield'],['角色权限与数据范围','key'],['治理与审批中心','tasks'],
    ['账号角色分配','key'],['赠送积分','plus'],['历史会员赠予','history'],['处理费率复核','wallet'],
    ['处理用户反馈','chat'],['内测码管理','key'],
  ]);
  function glyph(code) {
    const namespace = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(namespace,'svg');
    icon.classList.add('workbench-icon', 'prism-icon');
    icon.setAttribute('viewBox','0 0 24 24');
    icon.setAttribute('aria-hidden','true');
    icon.setAttribute('focusable','false');
    const use = document.createElementNS(namespace,'use');
    use.setAttribute('href','#prism-glyph-'+code);
    icon.append(use);
    return icon;
  }
  function decorate(button,code) {
    if (!button || button.querySelector(':scope > .workbench-icon')) return;
    button.prepend(glyph(code));
  }
  function paintEntries() {
    for (const marker of tree.querySelectorAll('.entry-icon[data-kind]')) {
      if (marker.firstElementChild) continue;
      marker.replaceChildren(glyph(marker.dataset.kind));
    }
  }
  function paintMenu() {
    for (const button of document.querySelectorAll('#desktop-library .library-grid button')) {
      const code=menuGlyphs.get(button.textContent.trim());
      if (code) decorate(button,code);
    }
  }
  Object.entries(glyphs).forEach(([id,code])=>decorate(document.getElementById(id),code));
  const filePicker=document.getElementById('choose');
  filePicker.title=filePicker.textContent;
  const entries=document.getElementById('entries');
  new MutationObserver(paintEntries).observe(entries,{childList:true});
  new MutationObserver(paintMenu).observe(document.getElementById('library-body'),{childList:true,subtree:true});
  paintEntries(); paintMenu();
  function setTree(open) {
    tree.classList.toggle('tree-open', open);
    toggle.setAttribute('aria-expanded', String(open));
  }
  const lineRefBar = document.createElement('div');
  lineRefBar.id = 'prism-line-ref-bar';
  lineRefBar.className = 'prism-line-ref-bar';
  lineRefBar.hidden = true;
  const lineRefCopy = document.createElement('button');
  lineRefCopy.type = 'button';
  lineRefCopy.className = 'primary';
  lineRefCopy.textContent = '复制引用';
  const lineRefAsk = document.createElement('button');
  lineRefAsk.type = 'button';
  lineRefAsk.textContent = '问小菱';
  const lineRefClear = document.createElement('button');
  lineRefClear.type = 'button';
  lineRefClear.setAttribute('aria-label', '取消行选择');
  lineRefClear.textContent = '✕';
  lineRefBar.append(lineRefCopy, lineRefAsk, lineRefClear);
  paper.append(lineRefBar);

  const findingPopover = document.createElement('div');
  findingPopover.id = 'prism-finding-popover';
  findingPopover.className = 'prism-finding-popover';
  findingPopover.hidden = true;
  paper.append(findingPopover);

  function hideFindingPopover() {
    findingPopover.hidden = true;
    findingPopover.replaceChildren();
  }

  function showFindingPopover(finding) {
    if (!finding || !findingPopover) return;
    hideFindingPopover();
    const head = document.createElement('div');
    head.className = 'prism-finding-popover-head';
    const badge = document.createElement('span');
    badge.className = 'prism-finding-popover-rule';
    badge.textContent = `L${finding.line} · ${finding.rule || '本地规则'}`;
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭发现详情');
    close.textContent = '✕';
    close.addEventListener('click', hideFindingPopover);
    head.append(badge, close);
    const msg = document.createElement('p');
    msg.className = 'prism-finding-popover-msg';
    msg.textContent = finding.message || '检测到潜在代码问题。';
    const actions = document.createElement('div');
    actions.className = 'prism-finding-popover-actions';
    const ask = document.createElement('button');
    ask.type = 'button';
    ask.className = 'primary';
    ask.textContent = '问小菱修复';
    ask.addEventListener('click', () => {
      const hostDlg = ask.closest('dialog[open]');
      if (hostDlg) hostDlg.close();
      const activePath = window.prismLocalWorkspace?.activeFilePath?.() || '';
      const panel = document.getElementById('assistant-chat-panel');
      if (panel?.hidden) document.getElementById('workspace-chat')?.click();
      const question = `请针对 ${activePath} 第 ${finding.line} 行的发现（规则：${finding.rule || '本地规则'}，提示：${finding.message}）给出修复建议和改动方案。`;
      window.dispatchEvent(new CustomEvent('prism:open-report-question', { detail: { text: question, replaceDraft: true } }));
      hideFindingPopover();
    });
    actions.append(ask);
    findingPopover.append(head, msg, actions);
    findingPopover.hidden = false;
  }
  window.addEventListener('prism:show-finding-popover', (e) => {
    if (e?.detail?.finding) showFindingPopover(e.detail.finding);
  });

  function hideLineRefBar() {
    selRange = null;
    lineRefBar.hidden = true;
    gutter.querySelectorAll('.is-line-selected').forEach((n) => n.classList.remove('is-line-selected'));
  }

  function applyLineSelection(a, b) {
    const lo = Math.max(1, Math.min(count || 1, Math.min(a, b)));
    const hi = Math.max(lo, Math.min(count || lo, Math.max(a, b)));
    selRange = { start: lo, end: hi };
    const result = window.prismLocalWorkspace?.selectLineRange?.(lo, hi);
    const activePath = window.prismLocalWorkspace?.activeFilePath?.() || '';
    const refLabel = hi > lo ? `${activePath}:L${lo}-L${hi}` : `${activePath}:L${lo}`;
    lineRefCopy.textContent = `复制 ${hi > lo ? `L${lo}-${hi}` : `L${lo}`}`;
    lineRefCopy.title = refLabel;
    lineRefBar.hidden = false;
    drawLines();
    return result;
  }

  lineRefCopy.addEventListener('click', () => {
    if (!selRange) return;
    void window.prismLocalWorkspace?.copyLineReference?.(selRange.start, selRange.end);
  });
  lineRefAsk.addEventListener('click', () => {
    if (!selRange) return;
    const activePath = window.prismLocalWorkspace?.activeFilePath?.() || '';
    const info = window.prismLocalWorkspace?.selectLineRange?.(selRange.start, selRange.end);
    const panel = document.getElementById('assistant-chat-panel');
    if (panel?.hidden) document.getElementById('workspace-chat')?.click();
    const snippet = (info?.snippet || '').slice(0, 1200);
    const question = `请分析 ${activePath} 第 L${selRange.start}-L${selRange.end} 行代码：\n\`\`\`\n${snippet}\n\`\`\``;
    window.dispatchEvent(new CustomEvent('prism:open-report-question', { detail: { text: question } }));
  });
  lineRefClear.addEventListener('click', hideLineRefBar);

  window.addEventListener('prism:file-findings-updated', (e) => {
    findingsMap = new Map();
    const list = Array.isArray(e?.detail?.items) ? e.detail.items : [];
    for (const item of list) {
      const ln = Number(item?.line);
      if (ln > 0 && !findingsMap.has(ln)) findingsMap.set(ln, item);
    }
    drawLines();
  });

  function drawLines() {
    if (preview.hidden || !preview.clientHeight) return;
    const line = parseFloat(getComputedStyle(preview).lineHeight) || 23;
    paper.style.setProperty('--prism-line-h', `${line}px`);
    const first = Math.floor(preview.scrollTop / line);
    const visible = Math.ceil(preview.clientHeight / line) + 2;
    const len = Math.min(visible, Math.max(0, count - first));
    const fragGutter = document.createDocumentFragment();
    for (let i = 0; i < len; i++) {
      const n = first + i + 1;
      const row = document.createElement('span');
      row.className = 'prism-line-num';
      row.dataset.line = String(n);
      if (selRange && n >= selRange.start && n <= selRange.end) row.classList.add('is-line-selected');
      const finding = findingsMap.get(n);
      if (finding) {
        const dot = document.createElement('button');
        dot.type = 'button';
        const sev = String(finding.severity || 'medium').toLowerCase();
        dot.className = `prism-gutter-dot is-${sev.includes('高') || sev.includes('危') || sev === 'high' || sev === 'severe' ? 'high' : 'medium'}`;
        dot.title = `L${n} · ${finding.message || '审查发现'}（点击查看详情）`;
        dot.setAttribute('aria-label', `第 ${n} 行审查发现`);
        dot.addEventListener('pointerdown', (e) => e.stopPropagation());
        dot.addEventListener('click', (e) => {
          e.stopPropagation();
          showFindingPopover(finding);
        });
        row.append(dot);
      }
      row.append(document.createTextNode(String(n)));
      fragGutter.append(row);
    }
    gutter.replaceChildren(fragGutter);
    const shiftY = -(preview.scrollTop % line);
    gutter.style.transform = 'translateY(' + shiftY + 'px)';
    if (lines) {
      const frag = document.createDocumentFragment();
      for (const text of lines.slice(first,first+visible)) { highlight(text,frag); frag.append(document.createTextNode('\n')); }
      ink.replaceChildren(frag);
      ink.style.paddingLeft = getComputedStyle(preview).paddingLeft;
      ink.style.transform = 'translate(' + -preview.scrollLeft + 'px,' + shiftY + 'px)';
    }
  }

  gutter.addEventListener('pointerdown', (e) => {
    const row = e.target?.closest?.('.prism-line-num');
    if (!row) return;
    const n = Number(row.dataset.line);
    if (!n) return;
    e.preventDefault();
    draggingLines = true;
    const anchor = e.shiftKey && selAnchorLine ? selAnchorLine : n;
    selAnchorLine = anchor;
    applyLineSelection(anchor, n);
  });
  window.addEventListener('pointermove', (e) => {
    if (!draggingLines) return;
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.prism-line-num');
    const n = Number(target?.dataset?.line);
    if (n && selAnchorLine) applyLineSelection(selAnchorLine, n);
  });
  window.addEventListener('pointerup', () => {
    draggingLines = false;
  });
  function paint(event) {
    hideLineRefBar();
    hideFindingPopover();
    selAnchorLine = null;
    const filename = document.getElementById('file').textContent;
    const colored = /\.(?:[cm]?[jt]sx?|jsx|rs|py|java|kt|swift|css|json|yml|yaml|toml)$/i.test(filename);
    lines = colored ? preview.value.split('\n') : null;
    paper.classList.toggle('with-ink', colored);
    ink.replaceChildren();
    count = event?.detail?.lines ?? (preview.value ? preview.value.split(/\r\n|\r|\n/).length : 0);
    document.getElementById('code-paper').style.setProperty('--digits', String(Math.max(2,String(count).length)));
    drawLines();
  }
  function entryTitle() {
    const heading = document.getElementById('file');
    const full = heading.textContent;
    const slash = full.lastIndexOf('/');
    if (slash < 0 || heading.children.length) return;
    const path = document.createElement('span');
    path.className = 'workbench-file-path';
    path.textContent = full.slice(0,slash+1);
    const file = document.createElement('span');
    file.textContent = full.slice(slash+1);
    heading.replaceChildren(path,file);
  }
  new MutationObserver(entryTitle).observe(document.getElementById('file'),{childList:true});
  preview.addEventListener('prism:source-painted',paint);
  preview.addEventListener('scroll',drawLines,{passive:true});
  let drawLinesRaf = 0;
  new ResizeObserver(() => {
    if (drawLinesRaf) cancelAnimationFrame(drawLinesRaf);
    drawLinesRaf = requestAnimationFrame(() => {
      drawLinesRaf = 0;
      drawLines();
    });
  }).observe(preview);
  toggle.addEventListener('click', () => { setTree(!tree.classList.contains('tree-open')); });
  document.getElementById('workspace').addEventListener('click', () => { if(narrow.matches) setTree(false); });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.target.closest?.('dialog, [role="dialog"]')) return;
    if (event.key === 'Escape' && narrow.matches && tree.classList.contains('tree-open')) {
      setTree(false);
      toggle.focus();
    }
  });
  narrow.addEventListener('change', () => setTree(false));
  const workspace = document.getElementById('workspace');
  const fileHeading = document.getElementById('file');
  fileHeading.tabIndex = -1;
  function focusBelongsToRequest(opener) {
    if (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]')) return false;
    const focused = document.activeElement;
    return focused === opener || focused === document.body;
  }
  function showOpenedFile() {
    setTree(false);
    fileHeading.focus({ preventScroll: true });
  }
  workspace.addEventListener('prism:file-opened', event => {
    if (narrow.matches && focusBelongsToRequest(event.detail)) showOpenedFile();
  });
  workspace.addEventListener('prism:project-opened', event => {
    if (!focusBelongsToRequest(event.detail)) {
      event.preventDefault();
      return;
    }
    if (!narrow.matches) return;
    if (preview.hidden) {
      setTree(true);
    } else {
      event.preventDefault();
      showOpenedFile();
    }
  });
  const startupPicker = document.getElementById('startup-open-project');
  new MutationObserver(() => {
    if (!workspace.hidden && !startupPicker.hidden && preview.hidden && narrow.matches) setTree(true);
  }).observe(workspace,{attributes:true,attributeFilter:['hidden']});

  // Temporary line flash highlight overlay inside #code-paper
  const lineFlash = document.createElement('div');
  lineFlash.className = 'prism-line-flash';
  lineFlash.hidden = true;
  paper.append(lineFlash);
  let flashTimer = 0;
  window.addEventListener('prism:highlight-line', (event) => {
    const lineNum = Number(event?.detail?.line);
    const endNum = Math.max(lineNum, Number(event?.detail?.endLine) || lineNum);
    if (!Number.isFinite(lineNum) || lineNum < 1 || preview.hidden) return;
    const lineHeight = parseFloat(getComputedStyle(preview).lineHeight) || 23;
    const padTop = parseFloat(getComputedStyle(preview).paddingTop) || 19;
    const top = Math.max(0, padTop + (lineNum - 1) * lineHeight - preview.scrollTop);
    lineFlash.style.top = `${top}px`;
    lineFlash.style.height = `${lineHeight * (endNum - lineNum + 1)}px`;
    lineFlash.hidden = false;
    lineFlash.classList.remove('is-active');
    void lineFlash.offsetWidth;
    lineFlash.classList.add('is-active');
    window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => {
      lineFlash.hidden = true;
      lineFlash.classList.remove('is-active');
    }, 1800);
  });

  // Draggable project rail split sash
  const sash = document.getElementById('rail-resizer');
  const workbenchGrid = document.querySelector('.workbench-grid');
  const RAIL_WIDTH_KEY = 'prism.desktop.railWidth';
  function applySavedRailWidth() {
    if (!workbenchGrid) return;
    try {
      const saved = Number(localStorage.getItem(RAIL_WIDTH_KEY));
      if (saved >= 180 && saved <= 420) workbenchGrid.style.setProperty('--rail-width', `${saved}px`);
    } catch { /* ignore */ }
  }
  applySavedRailWidth();
  if (sash && workbenchGrid) {
    let dragging = false;
    sash.addEventListener('pointerdown', (e) => {
      dragging = true;
      sash.setPointerCapture?.(e.pointerId);
      document.body.classList.add('prism-resizing');
    });
    sash.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const railRect = tree.getBoundingClientRect();
      const next = Math.min(420, Math.max(180, Math.round(e.clientX - railRect.left)));
      workbenchGrid.style.setProperty('--rail-width', `${next}px`);
    });
    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove('prism-resizing');
      const cur = parseInt(getComputedStyle(workbenchGrid).getPropertyValue('--rail-width'), 10);
      if (cur >= 180 && cur <= 420) {
        try { localStorage.setItem(RAIL_WIDTH_KEY, String(cur)); } catch { /* ignore */ }
      }
    };
    sash.addEventListener('pointerup', finishDrag);
    sash.addEventListener('pointercancel', finishDrag);
  }

  if (!preview.hidden) paint();
})();
