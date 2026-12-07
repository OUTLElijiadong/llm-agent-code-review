(() => {
  'use strict';

  const THEME_KEY = 'prism.ux.theme';
  function applyPopoutTheme() {
    let mode = 'system';
    try {
      mode = localStorage.getItem(THEME_KEY) || 'system';
    } catch { /* ignore */ }
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const isDark = mode === 'dark' || (mode === 'system' && prefersDark);
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  }
  applyPopoutTheme();
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', applyPopoutTheme);
  window.addEventListener('storage', (e) => {
    if (e.key === THEME_KEY) applyPopoutTheme();
  });

  const titleEl = document.getElementById('popout-title');
  const subtitleEl = document.getElementById('popout-subtitle');
  const kindEl = document.getElementById('popout-kind');
  const statusEl = document.getElementById('popout-status');
  const codeWrap = document.getElementById('popout-code-wrap');
  const linesEl = document.getElementById('popout-lines');
  const codeEl = document.getElementById('popout-code');
  const reportEl = document.getElementById('popout-report');
  const findInput = document.getElementById('popout-find');
  const findStatus = document.getElementById('popout-find-status');
  const copyBtn = document.getElementById('popout-copy');
  const closeBtn = document.getElementById('popout-close');

  let payload = null;
  let hits = [];
  let hitIdx = -1;

  function renderHighlightedText(host, text, query) {
    host.replaceChildren();
    if (!query) {
      host.textContent = text;
      hits = [];
      hitIdx = -1;
      findStatus.textContent = '';
      return;
    }
    const lowerText = text.toLowerCase();
    const lowerQ = query.toLowerCase();
    let offset = 0;
    hits = [];
    while (offset <= lowerText.length && hits.length < 300) {
      const pos = lowerText.indexOf(lowerQ, offset);
      if (pos === -1) break;
      if (pos > offset) host.append(document.createTextNode(text.slice(offset, pos)));
      const mark = document.createElement('mark');
      mark.className = 'prism-pop-hit';
      mark.textContent = text.slice(pos, pos + query.length);
      host.append(mark);
      hits.push(mark);
      offset = pos + Math.max(1, lowerQ.length);
    }
    if (offset < text.length) host.append(document.createTextNode(text.slice(offset)));
    hitIdx = hits.length ? 0 : -1;
    findStatus.textContent = hits.length ? `1 / ${hits.length}` : '0 / 0';
    hits[0]?.scrollIntoView({ block: 'center' });
  }

  function stepHit(delta) {
    if (!hits.length) return;
    hitIdx = (hitIdx + delta + hits.length) % hits.length;
    findStatus.textContent = `${hitIdx + 1} / ${hits.length}`;
    hits[hitIdx]?.scrollIntoView({ block: 'center' });
  }

  async function init() {
    try {
      payload = await window.__TAURI__?.core?.invoke?.('workspace_popout_payload');
      if (!payload) throw '未找到独立窗口内容';
      document.title = `${payload.title || '独立查看'} — Prism`;
      titleEl.textContent = payload.title || '独立查看';
      if (payload.subtitle) {
        subtitleEl.textContent = payload.subtitle;
        subtitleEl.hidden = false;
      }
      kindEl.textContent = payload.kind === 'code' ? '源码对照' : payload.kind === 'report' ? '报告对照' : '文档对照';
      statusEl.hidden = true;
      const content = String(payload.content || '');
      if (payload.kind === 'code') {
        const lineCount = content ? content.split(/\r\n|\r|\n/).length : 1;
        linesEl.textContent = Array.from({ length: lineCount }, (_, i) => String(i + 1)).join('\n');
        codeEl.textContent = content;
        codeWrap.hidden = false;
      } else {
        reportEl.textContent = content;
        reportEl.hidden = false;
      }
    } catch (err) {
      statusEl.textContent = typeof err === 'string' ? err : '无法加载独立窗口内容。';
    }
  }

  findInput.addEventListener('input', () => {
    if (!payload) return;
    const target = payload.kind === 'code' ? codeEl : reportEl;
    renderHighlightedText(target, String(payload.content || ''), findInput.value.trim());
  });
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      stepHit(e.shiftKey ? -1 : 1);
    }
  });

  copyBtn.addEventListener('click', async () => {
    if (!payload?.content) return;
    try {
      await navigator.clipboard.writeText(payload.content);
      copyBtn.textContent = '已复制';
      window.setTimeout(() => { copyBtn.textContent = '复制内容'; }, 1500);
    } catch { /* ignore */ }
  });

  closeBtn.addEventListener('click', () => window.close());
  document.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      findInput.focus();
      findInput.select();
    } else if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'w') || e.key === 'Escape') {
      e.preventDefault();
      window.close();
    }
  });

  void init();
})();
