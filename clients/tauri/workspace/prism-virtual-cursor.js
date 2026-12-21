((root) => {
  'use strict';

  function resolveAliasTarget(raw, aliases = []) {
    const clean = String(raw || '').replace(/[。！!？?]+$/, '').trim();
    if (!clean) return '';
    const lower = clean.toLowerCase();
    // 长别名优先，避免「报告模板」被短词「报告」抢先截走。
    const ordered = [...(aliases || [])].sort((a, b) => String(b?.[0] || '').length - String(a?.[0] || '').length);
    for (const entry of ordered) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      if (lower.includes(String(entry[0] || '').toLowerCase())) {
        return String(entry[1] || clean);
      }
    }
    return clean;
  }

  function parseNaturalUiPlan(text, aliases = []) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return [];
    const lead = trimmed.match(/^(?:(?:小菱|你|请|麻烦|可以|能否|能不能|可不可以|麻烦你|请你|我想|我要|想要|想|帮我|帮忙|替我|给我|你来|请帮我)\s*[，,：:]?\s*)*(?:用鼠标)?\s*/);
    const body = trimmed.slice(lead ? lead[0].length : 0).trim();
    const hasUiLead = /^(?:打开|切到|切换到|点开|点击|带我去|跳转|进入|查看|看看|看一下|去|搜索|查找|筛选|滚动|滚到|滑到|滑一下|滚一下|往下滚|往上滚|向下滚|向上滚|在.+?(?:输入|搜索|填入))/.test(body);
    if (!hasUiLead) return [];

    if (trimmed.length <= 40 && /(?:滚动|滚到|滑到|滑一下|滚一下|往下滚|往上滚|向下滚|向上滚)/.test(trimmed)
        && !/(?:点击|打开|输入|删除|关闭|填入|选择)/.test(trimmed)) {
      const dir = /(?:顶部|顶端|最上|上面|往上|向上|上滚)/.test(trimmed) ? 'top'
        : /(?:底部|底端|最下|下面|往下|向下|下滚)/.test(trimmed) ? 'bottom'
          : /上/.test(trimmed) ? 'up' : 'down';
      return [{ action: 'scroll', direction: dir, stepLabel: { top: '滚动到顶部', bottom: '滚动到底部', up: '向上滚动一屏', down: '向下滚动一屏' }[dir] }];
    }

    const chunks = body
      .split(/\s*(?:然后|接着|之后|并且|再|，|,|、|；|;|\s+和\s*(?=(?:打开|切到|切换到|点开|点击|带我去|跳转|进入|查看|看看|去|搜索|查找)))\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

    const steps = [];
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const fillMatch = chunk.match(/^(?:在\s*(.+?)\s*(?:里|中)?\s*)?(搜索|查找|输入|填入|筛选)(?:一下)?\s*[「"'`]?(.+?)[」"'`]?$/);
      if (fillMatch) {
        const target = fillMatch[1] ? resolveAliasTarget(fillMatch[1], aliases) : '搜索';
        const verb = fillMatch[2] || '';
        const val = String(fillMatch[3] || '').replace(/[。！!？?]+$/, '').trim();
        if (val) {
          steps.push({
            action: 'fill', target, value: val,
            // 「搜索/查找/筛选」是查询意图，填完值后还要提交所属表单；「输入/填入」只是赋值。
            submit: /^(搜索|查找|筛选)$/.test(verb),
            stepLabel: `填入「${val}」`,
          });
          continue;
        }
      }
      const clickMatch = chunk.match(/^(?:打开|切到|切换到|点开|点击|带我去|跳转|进入|查看|看看|看一下|去|点)(?:一下|到)?\s*(.+)$/);
      if (clickMatch) {
        const target = resolveAliasTarget(clickMatch[1], aliases);
        if (target) {
          const readable = String(target).split('|')[0].trim() || target;
          steps.push({ action: 'click', target, stepLabel: readable });
        }
        continue;
      }
      // 「打开 A、B」/「打开 A 和 B」拆分后，后续 chunk 常只剩裸目标名（B）。
      if (i > 0) {
        const target = resolveAliasTarget(chunk, aliases);
        if (target) steps.push({ action: 'click', target, stepLabel: String(target).split('|')[0].trim() || target });
      }
    }
    return steps.slice(0, 6);
  }

  if (typeof document === 'undefined' || typeof window === 'undefined') {
    const nodeApi = Object.freeze({ parseNaturalUiPlan, resolveAliasTarget });
    if (typeof module !== 'undefined' && module.exports) module.exports = nodeApi;
    return;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    return node;
  }

  const svg = svgEl('svg', {
    id: 'prism-virtual-cursor-overlay',
    class: 'prism-virtual-cursor-overlay',
    'aria-hidden': 'true',
  });
  svg.setAttribute('hidden', '');

  const halo = svgEl('rect', { class: 'prism-vc-halo', x: -100, y: -100, width: 0, height: 0, rx: 10 });
  const ripple = svgEl('circle', { class: 'prism-vc-ripple', cx: -100, cy: -100, r: 0 });
  const pointer = svgEl('g', { class: 'prism-vc-pointer', transform: 'translate(-100, -100)' });
  const cursorPath = svgEl('path', {
    d: 'M2 2 L2 21 L7.6 16.2 L11.4 23 L14.1 21.6 L10.4 14.9 L17.5 14.3 Z',
    class: 'prism-vc-arrow',
  });
  const cursorBadge = svgEl('rect', { x: 18, y: 12, width: 64, height: 22, rx: 11, class: 'prism-vc-badge' });
  const cursorText = svgEl('text', { x: 50, y: 26.5, 'text-anchor': 'middle', class: 'prism-vc-badge-text' });
  cursorText.textContent = '小菱';
  pointer.append(cursorPath, cursorBadge, cursorText);
  svg.append(halo, ripple, pointer);

  const banner = document.createElement('div');
  banner.id = 'prism-cursor-banner';
  banner.className = 'prism-cursor-banner';
  banner.hidden = true;
  const bannerLabel = document.createElement('span');
  bannerLabel.textContent = '小菱正在操作界面…';
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.textContent = '停止接管';

  const MODE_KEY = 'prism:butler:cursorMode';
  function getMode() {
    try {
      return localStorage.getItem(MODE_KEY) === 'guided' ? 'guided' : 'silent';
    } catch {
      return 'silent';
    }
  }
  function setMode(mode) {
    const next = mode === 'guided' ? 'guided' : 'silent';
    try { localStorage.setItem(MODE_KEY, next); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('prism:butler-cursor-mode', { detail: next }));
    window.prismUX?.hud?.('sparkles', next === 'guided' ? '小菱视觉接管 · 演示模式' : '小菱视觉接管 · 静默快执');
    return next;
  }

  let aborted = false;
  let running = false;
  let pendingPlan = null;
  let lastUndo = null;
  let curX = Math.max(80, window.innerWidth - 110);
  let curY = Math.max(80, window.innerHeight - 110);

  stopBtn.addEventListener('click', () => stop());
  banner.append(bannerLabel, stopBtn);

  function ensureMounted() {
    if (!svg.isConnected) document.body.append(svg);
    if (!banner.isConnected) document.body.append(banner);
    svg.setAttribute('viewBox', `0 0 ${Math.max(1, window.innerWidth)} ${Math.max(1, window.innerHeight)}`);
  }

  // 顶部导航高 38–66px；横幅固定居中在 top:14 会盖住页签，改为贴到顶栏下方。
  function placeBanner() {
    const bar = document.querySelector('header.bar, .bar');
    const bottom = bar ? bar.getBoundingClientRect().bottom : 0;
    banner.style.top = `${Math.max(8, Math.round(bottom + 10))}px`;
  }

  function cleanupOverlay() {
    running = false;
    svg.setAttribute('hidden', '');
    banner.hidden = true;
    halo.setAttribute('width', '0');
    halo.setAttribute('height', '0');
    ripple.setAttribute('r', '0');
  }

  function stop() {
    aborted = true;
    cleanupOverlay();
  }

  function findScrollTarget() {
    const all = [document.scrollingElement, document.documentElement, document.body, ...document.querySelectorAll('*')];
    let best = null;
    let bestGap = 24;
    for (const el of all) {
      if (!(el instanceof HTMLElement) && el !== document.scrollingElement) continue;
      const gap = Number(el.scrollHeight || 0) - Number(el.clientHeight || 0);
      if (gap > bestGap && Number(el.clientHeight || 0) > 120) { best = el; bestGap = gap; }
    }
    return best;
  }

  async function scrollPage(direction = 'down') {
    const target = findScrollTarget();
    if (!target) return { ok: false, reason: '当前页面没有可滚动的内容' };
    const size = Math.max(240, Math.round(Number(target.clientHeight || 480) * 0.85));
    const opts = { behavior: 'smooth' };
    if (direction === 'top') target.scrollTo({ top: 0, ...opts });
    else if (direction === 'bottom') target.scrollTo({ top: target.scrollHeight, ...opts });
    else if (direction === 'up') target.scrollTo({ top: Math.max(0, Number(target.scrollTop || 0) - size), ...opts });
    else target.scrollTo({ top: Number(target.scrollTop || 0) + size, ...opts });
    await new Promise((r) => setTimeout(r, 420));
    const labels = { top: '滚动到顶部', bottom: '滚动到底部', up: '向上滚动一屏', down: '向下滚动一屏' };
    return { ok: true, action: 'scroll', label: labels[direction] || '滚动页面' };
  }

  function isVisibleControl(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el.hidden || el.closest('[hidden]') || el.matches(':disabled,[aria-disabled="true"]')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4 && r.bottom > 0 && r.right > 0;
  }

  function isSensitiveOrDestructive(el) {
    if (!(el instanceof HTMLElement)) return true;
    if (el instanceof HTMLInputElement && el.type === 'password') return true;
    const txt = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`.trim();
    return /(回滚|恢复|重启|停止服务|清理磁盘|注销|退出账户|删除|清空|退款通过|批准删除|批准生效|批准发布|批准上架|驳回|通过审批)/.test(txt);
  }

  function resolveCandidates() {
    const out = [];
    const seen = new Set();
    const selectors = [
      '#prism-nav-rail button:not(:disabled)',
      '.bar button:not(:disabled)',
      '#prism-page-stage > dialog.prism-page-surface button:not(:disabled)',
      '#prism-admin-stage button:not(:disabled)',
      '#role-home button:not(:disabled)',
      '#project-rail button:not(:disabled)',
      // 0.27.53: 原生客户端任意可见可交互内容都能被小菱点：弹窗/对话框/正文/折叠项/链接
      'dialog[open] button:not(:disabled)',
      '[role="dialog"] button:not(:disabled)',
      'main button:not(:disabled)',
      'button:not(:disabled)',
      'summary',
      '[role="button"]:not([aria-disabled="true"])',
      'a[href]',
    ];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el) || !isVisibleControl(el) || isSensitiveOrDestructive(el)) continue;
        seen.add(el);
        const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const title = (el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
        const label = aria || text || title;
        if (!label) continue;
        out.push({
          el,
          label,
          text,
          title,
          navKey: el.dataset?.navKey || '',
          id: el.id || '',
        });
      }
    }
    return out;
  }

  function normTarget(value) {
    return String(value || '')
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[「」『』"“”'‘’《》()（）\[\]【】]/g, '')
      .toLowerCase()
      .replace(/(?:这个|那个)?(?:按钮|选项|链接|入口|页签|标签|菜单项|菜单|项)$/u, '');
  }

  function findTarget(hint) {
    const rawParts = String(hint || '').split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!rawParts.length) return null;
    const list = resolveCandidates();
    for (const query of rawParts) {
      const hit = (
        list.find((c) => c.id && c.id.toLowerCase() === query) ||
        list.find((c) => c.navKey && c.navKey.toLowerCase() === query) ||
        list.find((c) => c.label.toLowerCase() === query || (c.text && c.text.toLowerCase() === query)) ||
        list.find((c) =>
          c.label.toLowerCase().includes(query) ||
          query.includes(c.label.toLowerCase()) ||
          (c.text && (c.text.toLowerCase().includes(query) || query.includes(c.text.toLowerCase()))) ||
          (c.title && c.title.toLowerCase().includes(query))
        )
      );
      if (hit) return hit;
    }
    // 归一化兜底：去掉空白/引号/「按钮 选项 入口」等尾巴再比一次
    for (const raw of rawParts) {
      const nq = normTarget(raw);
      if (!nq) continue;
      const hit = list.find((c) => normTarget(c.label) === nq)
        || list.find((c) => { const nl = normTarget(c.label); return Boolean(nl) && (nl.includes(nq) || nq.includes(nl)); })
        || list.find((c) => { const nt = normTarget(c.text); return Boolean(nt) && nt.includes(nq); });
      if (hit) return hit;
    }
    return null;
  }

  function animateGlide(targetX, targetY, durationMs) {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const ms = reduced ? 30 : Math.max(120, durationMs);
    const sx = curX;
    const sy = curY;
    return new Promise((resolve) => {
      const start = performance.now();
      function frame(now) {
        if (aborted) {
          resolve(false);
          return;
        }
        const p = Math.min(1, (now - start) / ms);
        const ease = 1 - Math.pow(1 - p, 3);
        curX = sx + (targetX - sx) * ease;
        curY = sy + (targetY - sy) * ease;
        pointer.setAttribute('transform', `translate(${curX.toFixed(1)}, ${curY.toFixed(1)})`);
        if (p < 1) requestAnimationFrame(frame);
        else resolve(true);
      }
      requestAnimationFrame(frame);
    });
  }

  async function animateRipple(cx, cy) {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    ripple.setAttribute('cx', cx.toFixed(1));
    ripple.setAttribute('cy', cy.toFixed(1));
    await new Promise((resolve) => {
      const start = performance.now();
      function frame(now) {
        if (aborted) {
          resolve();
          return;
        }
        const p = Math.min(1, (now - start) / 260);
        ripple.setAttribute('r', (6 + p * 22).toFixed(1));
        ripple.setAttribute('opacity', (1 - p).toFixed(2));
        if (p < 1) requestAnimationFrame(frame);
        else {
          ripple.setAttribute('r', '0');
          resolve();
        }
      }
      requestAnimationFrame(frame);
    });
  }

  async function moveToAndClick(targetOrHint, opts = {}) {
    const candidate = targetOrHint instanceof HTMLElement
      ? { el: targetOrHint, label: (targetOrHint.getAttribute('aria-label') || targetOrHint.textContent || '控件').trim() }
      : findTarget(targetOrHint);

    if (!candidate || !isVisibleControl(candidate.el)) {
      // If sidebar drawer is collapsed on narrow viewport, expand it first then retry
      const toggle = document.getElementById('prism-sidebar-toggle') || document.getElementById('prism-nav-toggle');
      if (toggle && isVisibleControl(toggle) && toggle.getAttribute('aria-expanded') === 'false') {
        await moveToAndClick(toggle, { stepLabel: '展开导航侧栏' });
        const retried = typeof targetOrHint === 'string' ? findTarget(targetOrHint) : null;
        if (retried) return moveToAndClick(retried.el, opts);
      }
      const displayTarget = (opts.stepLabel && !String(opts.stepLabel).includes('|'))
        ? opts.stepLabel
        : (String(targetOrHint || '').split('|')[0].trim() || String(targetOrHint || ''));
      return { ok: false, reason: `未在当前可交互界面找到「${displayTarget}」` };
    }
    if (isSensitiveOrDestructive(candidate.el)) {
      return { ok: false, reason: `涉及敏感或破坏性操作「${candidate.label}」，已交由用户确认` };
    }

    const mode = opts.mode || getMode();
    if (mode === 'silent') {
      aborted = false;
      running = true;
      candidate.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      candidate.el.classList.add('prism-vc-target-flash');
      window.prismUX?.hud?.('sparkles', `小菱已执行「${opts.stepLabel || candidate.label}」`);
      candidate.el.click();
      window.setTimeout(() => {
        candidate.el.classList.remove('prism-vc-target-flash');
        if (!opts.keepOpen) running = false;
      }, 420);
      return { ok: true, label: candidate.label, navKey: candidate.navKey || '', mode: 'silent' };
    }

    ensureMounted();
    aborted = false;
    running = true;
    bannerLabel.textContent = `小菱正在点击「${opts.stepLabel || candidate.label}」…`;
    placeBanner();
    banner.hidden = false;
    svg.removeAttribute('hidden');

    candidate.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const rect = candidate.el.getBoundingClientRect();
    const tx = rect.left + Math.min(rect.width * 0.5, Math.max(16, rect.width - 12));
    const ty = rect.top + rect.height * 0.5;

    halo.setAttribute('x', (rect.left - 4).toFixed(1));
    halo.setAttribute('y', (rect.top - 4).toFixed(1));
    halo.setAttribute('width', (rect.width + 8).toFixed(1));
    halo.setAttribute('height', (rect.height + 8).toFixed(1));

    const glided = await animateGlide(tx, ty, 320);
    if (!glided || aborted) return { ok: false, reason: '已由用户停止操作' };

    candidate.el.classList.add('prism-vc-target-flash');
    await animateRipple(tx, ty);
    if (aborted) {
      candidate.el.classList.remove('prism-vc-target-flash');
      return { ok: false, reason: '已由用户停止操作' };
    }

    candidate.el.click();
    window.setTimeout(() => candidate.el.classList.remove('prism-vc-target-flash'), 700);

    if (!opts.keepOpen) {
      window.setTimeout(() => {
        if (!aborted) {
          running = false;
          svg.setAttribute('hidden', '');
          banner.hidden = true;
          halo.setAttribute('width', '0');
          halo.setAttribute('height', '0');
        }
      }, 260);
    }

    return { ok: true, label: candidate.label, navKey: candidate.navKey || '' };
  }

  function resolveInputCandidates() {
    const out = [];
    const seen = new Set();
    const selectors = [
      '#prism-nav-rail input:not(:disabled), #prism-nav-rail select:not(:disabled)',
      '#prism-page-stage input:not(:disabled), #prism-page-stage select:not(:disabled), #prism-page-stage textarea:not(:disabled)',
      '#prism-admin-stage input:not(:disabled), #prism-admin-stage select:not(:disabled), #prism-admin-stage textarea:not(:disabled)',
      '#role-home input:not(:disabled), #role-home select:not(:disabled)',
      '.bar input:not(:disabled), .bar select:not(:disabled)',
      // 0.27.53: 任意弹窗/对话框/正文里的输入框
      'dialog[open] input:not(:disabled), dialog[open] select:not(:disabled), dialog[open] textarea:not(:disabled)',
      'input:not(:disabled), select:not(:disabled), textarea:not(:disabled)',
    ];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el) || !isVisibleControl(el) || isSensitiveOrDestructive(el)) continue;
        if (el instanceof HTMLInputElement && ['hidden', 'file', 'checkbox', 'radio'].includes(el.type)) continue;
        seen.add(el);
        const wrappedLabel = (el.closest('label')?.textContent || (el.labels && el.labels[0] ? el.labels[0].textContent : '') || '')
          .replace(/\s+/g, ' ').trim();
        const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || wrappedLabel || el.name || el.id || '').replace(/\s+/g, ' ').trim();
        out.push({ el, label, id: el.id || '' });
      }
    }
    return out;
  }

  function findInputTarget(hint) {
    const query = String(hint || '').trim().toLowerCase();
    const list = resolveInputCandidates();
    if (!query) return list[0] || null;
    const isSearchQuery = /^(搜索|检索|查找|筛选)$/.test(query);
    return (
      list.find((c) => c.id && c.id.toLowerCase() === query) ||
      list.find((c) => c.label && c.label.toLowerCase() === query) ||
      list.find((c) => c.label && (c.label.toLowerCase().includes(query) || query.includes(c.label.toLowerCase()))) ||
      (isSearchQuery && list.find((c) => c.el instanceof HTMLInputElement && (c.el.type === 'search' || /(搜索|检索|查找|筛选)/.test(c.label)))) ||
      (isSearchQuery ? list[0] : null) ||
      null
    );
  }

  async function focusAndAnimateTarget(el, stepLabel, opts = {}) {
    const mode = opts.mode || getMode();
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (mode === 'silent') {
      aborted = false;
      running = true;
      el.classList.add('prism-vc-target-flash');
      window.prismUX?.hud?.('sparkles', `小菱已执行「${stepLabel}」`);
      window.setTimeout(() => {
        el.classList.remove('prism-vc-target-flash');
        if (!opts.keepOpen) running = false;
      }, 420);
      return true;
    }
    ensureMounted();
    aborted = false;
    running = true;
    bannerLabel.textContent = `小菱正在执行「${stepLabel}」…`;
    placeBanner();
    banner.hidden = false;
    svg.removeAttribute('hidden');
    const rect = el.getBoundingClientRect();
    const tx = rect.left + Math.min(rect.width * 0.5, Math.max(16, rect.width - 12));
    const ty = rect.top + rect.height * 0.5;
    halo.setAttribute('x', (rect.left - 4).toFixed(1));
    halo.setAttribute('y', (rect.top - 4).toFixed(1));
    halo.setAttribute('width', (rect.width + 8).toFixed(1));
    halo.setAttribute('height', (rect.height + 8).toFixed(1));
    const glided = await animateGlide(tx, ty, 280);
    if (!glided || aborted) return false;
    el.classList.add('prism-vc-target-flash');
    await animateRipple(tx, ty);
    window.setTimeout(() => el.classList.remove('prism-vc-target-flash'), 650);
    return !aborted;
  }

  async function fillField(targetOrHint, value, opts = {}) {
    const candidate = targetOrHint instanceof HTMLElement
      ? { el: targetOrHint, label: targetOrHint.getAttribute('aria-label') || '输入框' }
      : findInputTarget(targetOrHint);
    if (!candidate || !isVisibleControl(candidate.el)) {
      return { ok: false, reason: `未在当前界面找到可填写的「${targetOrHint || '输入框'}」` };
    }
    if (isSensitiveOrDestructive(candidate.el)) {
      return { ok: false, reason: '涉及敏感输入控件，已交由用户本人输入' };
    }
    const label = opts.stepLabel || `填入 ${candidate.label || '表单字段'}`;
    const ok = await focusAndAnimateTarget(candidate.el, label, opts);
    if (!ok) return { ok: false, reason: '已由用户停止操作' };
    const previousValue = candidate.el.value;
    candidate.el.focus();
    candidate.el.value = String(value ?? '');
    candidate.el.dispatchEvent(new Event('input', { bubbles: true }));
    candidate.el.dispatchEvent(new Event('change', { bubbles: true }));
    lastUndo = { kind: 'fill', el: candidate.el, label: candidate.label || '输入框', previous: previousValue };
    // 搜索/查找/筛选：只赋值不会触发列表过滤（库表只监听 submit），填完再提交所属表单。
    if (opts.submit) {
      const form = candidate.el.form || candidate.el.closest('form');
      if (form) {
        if (typeof form.requestSubmit === 'function') form.requestSubmit();
        else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      } else {
        candidate.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
      }
    }
    return { ok: true, action: 'fill', label: candidate.label || '输入框', value: String(value ?? '') };
  }

  async function selectOption(targetOrHint, valueOrLabel, opts = {}) {
    const candidate = targetOrHint instanceof HTMLElement
      ? { el: targetOrHint, label: targetOrHint.getAttribute('aria-label') || '选择器' }
      : findInputTarget(targetOrHint);
    if (!candidate || !(candidate.el instanceof HTMLSelectElement) || !isVisibleControl(candidate.el)) {
      return { ok: false, reason: `未在当前界面找到下拉选择框「${targetOrHint || '选择器'}」` };
    }
    const wanted = String(valueOrLabel ?? '').trim().toLowerCase();
    const opt = Array.from(candidate.el.options).find(
      (o) => o.value.toLowerCase() === wanted || o.text.trim().toLowerCase().includes(wanted),
    );
    if (!opt) {
      return { ok: false, reason: `选项中未找到「${valueOrLabel}」` };
    }
    const ok = await focusAndAnimateTarget(candidate.el, opts.stepLabel || `选择「${opt.text}」`, opts);
    if (!ok) return { ok: false, reason: '已由用户停止操作' };
    const previousValue = candidate.el.value;
    candidate.el.focus();
    candidate.el.value = opt.value;
    candidate.el.dispatchEvent(new Event('change', { bubbles: true }));
    lastUndo = { kind: 'select', el: candidate.el, label: candidate.label || '选择器', previous: previousValue };
    return { ok: true, action: 'select', label: candidate.label || '选择器', value: opt.text };
  }

  function undoLast() {
    const undo = lastUndo;
    if (!undo) return { ok: false, reason: '没有可撤销的上一步（只支持撤销刚才填入或选择的值）。' };
    lastUndo = null;
    const el = undo.el;
    if (!el || !el.isConnected) return { ok: false, reason: '上一步的输入框已不在当前界面，无法撤销。' };
    try {
      el.focus();
      el.value = undo.previous;
      if (undo.kind === 'select') {
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return { ok: true, label: undo.label, previous: undo.previous };
    } catch (error) {
      return { ok: false, reason: '撤销失败：' + String(error?.message || error) };
    }
  }

  async function waitForTarget(hint, tries = 25) {
    for (let i = 0; i < tries; i++) {
      if (findTarget(hint)) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  }

  async function waitForInputTarget(hint, tries = 25) {
    for (let i = 0; i < tries; i++) {
      if (findInputTarget(hint)) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  }

  async function executePlan(steps, opts = {}) {
    const autonomy = root.prismButler?.getPrefs?.()?.autonomy_level || 'L1';
    if (autonomy === 'L0' && !opts.confirmed) {
      return [{ ok: false, reason: '当前小菱自主档位为 L0（仅分析建议），请切至 L1/L2 后再允许界面代操作' }];
    }
    aborted = false;
    const results = [];
    const list = Array.isArray(steps) ? steps.slice(0, 6) : [];
    const MAX_ATTEMPTS = 3;
    let failedAt = -1;
    for (let i = 0; i < list.length; i++) {
      if (aborted) break;
      const step = typeof list[i] === 'string' ? { action: 'click', target: list[i] } : (list[i] || {});
      const act = String(step.action || 'click').toLowerCase();
      const stepOpts = { stepLabel: step.stepLabel || step.label, keepOpen: i < list.length - 1 };
      let res = null;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (attempt > 1) {
          // 上一步的页面/弹窗可能晚一点才渲染：等待后重找目标再试
          await new Promise((r) => setTimeout(r, 300 + attempt * 450));
          if (act === 'fill' || act === 'select') await waitForInputTarget(step.target || step.label, 10);
          else if (act !== 'scroll' && act !== 'wait') await waitForTarget(step.target || step.label, 10);
        }
        if (act === 'scroll') {
          res = await scrollPage(String(step.direction || 'down'));
        } else if (act === 'fill') {
          if (typeof (step.target || step.label) === 'string') await waitForInputTarget(step.target || step.label);
          res = await fillField(step.target || step.label, step.value ?? step.text ?? '', { ...stepOpts, submit: Boolean(step.submit) });
        } else if (act === 'select') {
          if (typeof (step.target || step.label) === 'string') await waitForInputTarget(step.target || step.label);
          res = await selectOption(step.target || step.label, step.value ?? step.label ?? '', stepOpts);
        } else if (act === 'wait') {
          const ms = Math.min(1200, Math.max(80, Number(step.ms) || 180));
          await new Promise((r) => setTimeout(r, ms));
          res = { ok: true, action: 'wait', label: `等待 ${ms}ms` };
        } else {
          // 后续步骤：目标可能还在渲染，最多等 5s（重试的等待在上面统一做）
          if (typeof (step.target || step.label) === 'string' && i > 0) {
            await waitForTarget(step.target || step.label);
          }
          res = await moveToAndClick(step.target || step.label || step, stepOpts);
        }
        if (res?.ok) break;
        if (aborted) break;
      }
      results.push(res || { ok: false, reason: '未执行' });
      if (!res?.ok) { failedAt = i; break; }
      await new Promise((r) => setTimeout(r, list.length > 1 ? (getMode() === 'silent' ? 280 : 360) : (getMode() === 'silent' ? 75 : 170)));
    }
    cleanupOverlay();
    pendingPlan = failedAt >= 0 ? list.slice(failedAt) : null;
    return results;
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && running) {
      stop();
      window.prismUX?.hud?.('back', '已按 Esc 停止小菱界面接管');
    }
  });

  const api = Object.freeze({
    observe: () => resolveCandidates().map(({ label, navKey, id }) => ({ label, navKey, id })),
    observeInputs: () => resolveInputCandidates().map(({ label, id }) => ({ label, id })),
    moveToAndClick,
    scrollPage,
    fillField,
    selectOption,
    executePlan,
    undoLast,
    hasPendingPlan: () => Array.isArray(pendingPlan) && pendingPlan.length > 0,
    getPendingPlan: () => (Array.isArray(pendingPlan) ? pendingPlan.slice() : []),
    retryPendingPlan: () => executePlan(pendingPlan || []),
    parseNaturalUiPlan,
    stop,
    isRunning: () => running,
    getMode,
    setMode,
  });

  window.prismVirtualCursor = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
