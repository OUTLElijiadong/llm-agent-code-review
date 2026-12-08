(() => {
  'use strict';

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
  let curX = Math.max(80, window.innerWidth - 110);
  let curY = Math.max(80, window.innerHeight - 110);

  stopBtn.addEventListener('click', () => stop());
  banner.append(bannerLabel, stopBtn);

  function ensureMounted() {
    if (!svg.isConnected) document.body.append(svg);
    if (!banner.isConnected) document.body.append(banner);
    svg.setAttribute('viewBox', `0 0 ${Math.max(1, window.innerWidth)} ${Math.max(1, window.innerHeight)}`);
  }

  function stop() {
    aborted = true;
    running = false;
    svg.setAttribute('hidden', '');
    banner.hidden = true;
    halo.setAttribute('width', '0');
    halo.setAttribute('height', '0');
    ripple.setAttribute('r', '0');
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
    return /(删除|注销|清空|退出账户|退款通过|批准删除)/.test(txt);
  }

  function resolveCandidates() {
    const out = [];
    const seen = new Set();
    const selectors = [
      '#prism-nav-rail button:not(:disabled)',
      '.bar button:not(:disabled)',
      '#prism-page-stage > dialog.prism-page-surface button:not(:disabled)',
      '#role-home button:not(:disabled)',
      '#project-rail button:not(:disabled)',
    ];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el) || !isVisibleControl(el) || isSensitiveOrDestructive(el)) continue;
        seen.add(el);
        const label = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!label) continue;
        out.push({
          el,
          label,
          navKey: el.dataset?.navKey || '',
          id: el.id || '',
        });
      }
    }
    return out;
  }

  function findTarget(hint) {
    const query = String(hint || '').trim().toLowerCase();
    if (!query) return null;
    const list = resolveCandidates();
    return (
      list.find((c) => c.id && c.id.toLowerCase() === query) ||
      list.find((c) => c.navKey && c.navKey.toLowerCase() === query) ||
      list.find((c) => c.label.toLowerCase() === query) ||
      list.find((c) => c.label.toLowerCase().includes(query) || query.includes(c.label.toLowerCase())) ||
      null
    );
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
      return { ok: false, reason: `未在当前可交互界面找到「${targetOrHint}」` };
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

  async function executePlan(steps) {
    const results = [];
    const list = Array.isArray(steps) ? steps.slice(0, 6) : [];
    for (let i = 0; i < list.length; i++) {
      if (aborted) break;
      const step = list[i];
      const res = await moveToAndClick(step.target || step.label || step, {
        stepLabel: step.stepLabel || step.label,
        keepOpen: i < list.length - 1,
      });
      results.push(res);
      if (!res.ok) break;
      await new Promise((r) => setTimeout(r, getMode() === 'silent' ? 70 : 160));
    }
    stop();
    return results;
  }

  window.prismVirtualCursor = Object.freeze({
    observe: () => resolveCandidates().map(({ label, navKey, id }) => ({ label, navKey, id })),
    moveToAndClick,
    executePlan,
    stop,
    isRunning: () => running,
    getMode,
    setMode,
  });
})();
