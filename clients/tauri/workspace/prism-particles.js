(() => {
  'use strict';

  const THEME_KEY = 'prism.ux.theme';
  const PARTICLE_KEY = 'prism.ux.particles';
  const SPACE_KEY = 'prism.ux.space';
  const DENSITY_KEY = 'prism:density';
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const sysDark = matchMedia('(prefers-color-scheme: dark)');

  function readStorage(key, fallback) {
    try {
      return localStorage.getItem(key) || fallback;
    } catch {
      return fallback;
    }
  }
  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  }

  function getDensity() {
    const raw = readStorage(DENSITY_KEY, 'standard');
    return ['compact', 'standard', 'comfortable'].includes(raw) ? raw : 'standard';
  }

  function applyTheme() {
    const pref = readStorage(THEME_KEY, 'system');
    const resolved = pref === 'system' ? (sysDark.matches ? 'dark' : 'light') : pref;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePref = pref;
    document.documentElement.dataset.particles = readStorage(PARTICLE_KEY, 'off');
    document.documentElement.dataset.density = getDensity();
  }
  applyTheme();
  sysDark.addEventListener('change', applyTheme);

  function createIcon(code, cls = 'prism-icon') {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    if (cls) svg.setAttribute('class', cls);
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#prism-glyph-' + code);
    svg.append(use);
    return svg;
  }

  // Toast feedback helper (supports optional undo action)
  const toastEl = document.createElement('div');
  toastEl.id = 'prism-toast';
  toastEl.setAttribute('aria-live', 'polite');
  document.body.append(toastEl);
  let toastTimer = 0;
  function hideToast() {
    toastEl.classList.remove('is-visible');
    toastEl.replaceChildren();
  }
  function toast(message, toneOrOpts = 'info') {
    if (!message) return;
    const opts = typeof toneOrOpts === 'string' ? { tone: toneOrOpts } : (toneOrOpts || {});
    const tone = opts.tone || 'info';
    const host = document.activeElement?.closest('dialog[open]') || document.body;
    if (toastEl.parentElement !== host) host.append(toastEl);
    toastEl.replaceChildren();
    const span = document.createElement('span');
    span.textContent = String(message);
    toastEl.append(span);
    if (typeof opts.onUndo === 'function') {
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'prism-toast-undo';
      undoBtn.textContent = opts.undoLabel || '撤销';
      undoBtn.addEventListener('click', () => {
        clearTimeout(toastTimer);
        hideToast();
        void opts.onUndo();
      });
      toastEl.append(undoBtn);
    }
    toastEl.dataset.tone = tone;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    const delay = Number(opts.durationMs) > 0 ? Number(opts.durationMs) : (typeof opts.onUndo === 'function' ? 5000 : 2800);
    toastTimer = window.setTimeout(hideToast, delay);
  }

  function copyButton(value, label = '复制') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'prism-copy-btn';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.append(createIcon('copy'));
    const txt = document.createElement('span');
    txt.textContent = label;
    btn.append(txt);
    let revertTimer = 0;
    btn.addEventListener('click', async (event) => {
      event.stopPropagation();
      const ok = window.prismDiff?.copyClipboard
        ? await window.prismDiff.copyClipboard(String(value ?? ''))
        : false;
      if (ok) {
        btn.replaceChildren(createIcon('check'), Object.assign(document.createElement('span'), { textContent: '已复制' }));
        btn.dataset.copied = '1';
        clearTimeout(revertTimer);
        revertTimer = window.setTimeout(() => {
          btn.removeAttribute('data-copied');
          btn.replaceChildren(createIcon('copy'), Object.assign(document.createElement('span'), { textContent: label }));
        }, 1600);
      }
    });
    return btn;
  }

  function emptyState({ icon = 'sparkles', title = '暂无内容', description = '', primaryLabel = '', onPrimary = null, secondaryLabel = '', onSecondary = null } = {}) {
    const box = document.createElement('section');
    box.className = 'prism-empty-state';
    const ico = createIcon(icon, 'prism-empty-state-icon');
    const heading = document.createElement('h4');
    heading.textContent = title;
    box.append(ico, heading);
    if (description) {
      const desc = document.createElement('p');
      desc.textContent = description;
      box.append(desc);
    }
    if ((primaryLabel && onPrimary) || (secondaryLabel && onSecondary)) {
      const actions = document.createElement('div');
      actions.className = 'prism-empty-state-actions';
      if (primaryLabel && onPrimary) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'primary';
        b.textContent = primaryLabel;
        b.addEventListener('click', onPrimary);
        actions.append(b);
      }
      if (secondaryLabel && onSecondary) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = secondaryLabel;
        b.addEventListener('click', onSecondary);
        actions.append(b);
      }
      box.append(actions);
    }
    return box;
  }

  function spaceKey() {
    const scope = window.prismAccount?.scope?.();
    return scope && window.prismRoleRights?.scope === scope && window.prismRoleRights.enterprise_member === true
      ? SPACE_KEY + '.' + scope : null;
  }
  function getSpace() {
    const key = spaceKey();
    return key && readStorage(key, 'personal') === 'enterprise' ? 'enterprise' : 'personal';
  }
  function themeLabel(mode) {
    return mode === 'dark' ? '深色' : mode === 'light' ? '浅色' : '跟随系统';
  }
  function cycleTheme() {
    const order = ['system', 'light', 'dark'];
    const cur = readStorage(THEME_KEY, 'system');
    const next = order[(order.indexOf(cur) + 1) % order.length];
    window.prismUX.setTheme(next);
    return next;
  }
  async function confirm({
    title = '请确认操作',
    message = '',
    okLabel = '确认',
    cancelLabel = '取消',
    destructive = false,
  } = {}) {
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke === 'function') {
      try {
        return Boolean(await invoke('workspace_confirm_dialog', {
          title: String(title),
          message: String(message),
          okLabel: String(okLabel),
          cancelLabel: String(cancelLabel),
          destructive: Boolean(destructive),
        }));
      } catch {
        /* fallback to native DOM modal if OS dialog is unavailable */
      }
    }
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog');
      dlg.className = 'app-sheet prism-confirm-dialog';
      dlg.setAttribute('data-prism-modal', 'true');
      dlg.setAttribute('aria-modal', 'true');
      const h = document.createElement('header');
      const h2 = document.createElement('h2');
      h2.textContent = String(title);
      h.append(h2);
      const p = document.createElement('p');
      p.textContent = String(message);
      p.style.whiteSpace = 'pre-wrap';
      const actions = document.createElement('div');
      actions.className = 'dialog-actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.textContent = String(cancelLabel);
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = destructive ? 'prism-btn-danger' : 'primary';
      okBtn.textContent = String(okLabel);
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (dlg.open) dlg.close();
        dlg.remove();
        resolve(val);
      };
      cancelBtn.addEventListener('click', () => done(false));
      okBtn.addEventListener('click', () => done(true));
      dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        done(false);
      });
      actions.append(cancelBtn, okBtn);
      dlg.append(h, p, actions);
      document.body.append(dlg);
      dlg.showModal();
      cancelBtn.focus();
    });
  }

  // Centered translucent 0.8s HUD for instant feedback (zoom, wrap, zen, cursor, copy)
  let hudEl = null;
  let hudTimer = 0;
  function hud(iconCode, label, durationMs = 800) {
    if (!label) return;
    if (!hudEl) {
      hudEl = document.createElement('div');
      hudEl.id = 'prism-hud';
      hudEl.className = 'prism-hud';
      hudEl.setAttribute('role', 'status');
      hudEl.setAttribute('aria-live', 'polite');
    }
    const host = document.activeElement?.closest('dialog[open]') || document.body;
    if (hudEl.parentElement !== host) host.append(hudEl);
    hudEl.replaceChildren();
    if (iconCode) hudEl.append(createIcon(iconCode, 'prism-hud-icon'));
    const span = document.createElement('span');
    span.textContent = String(label);
    hudEl.append(span);
    hudEl.classList.add('is-visible');
    clearTimeout(hudTimer);
    hudTimer = window.setTimeout(() => {
      hudEl?.classList.remove('is-visible');
    }, Math.max(450, Number(durationMs) || 800));
  }

  function errorCard({ title = '操作未完成', message = '', hint = '', actions = [] } = {}) {
    const card = document.createElement('div');
    card.className = 'prism-error-card';
    card.setAttribute('role', 'alert');
    const head = document.createElement('div');
    head.className = 'prism-error-card-head';
    head.append(createIcon('alert', 'prism-icon prism-error-card-icon'));
    const titleEl = document.createElement('strong');
    titleEl.textContent = String(title);
    head.append(titleEl);
    card.append(head);
    if (message) {
      const p = document.createElement('p');
      p.className = 'prism-error-card-msg';
      p.textContent = String(message);
      card.append(p);
    }
    if (hint) {
      const h = document.createElement('p');
      h.className = 'prism-error-card-hint';
      h.textContent = String(hint);
      card.append(h);
    }
    if (Array.isArray(actions) && actions.length) {
      const row = document.createElement('div');
      row.className = 'prism-error-card-actions';
      for (const act of actions) {
        if (!act?.label || typeof act.onClick !== 'function') continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        if (act.primary) btn.className = 'primary';
        btn.textContent = String(act.label);
        btn.addEventListener('click', () => void act.onClick(btn));
        row.append(btn);
      }
      if (row.children.length) card.append(row);
    }
    return card;
  }

  window.prismUX = Object.freeze({
    icon: createIcon,
    toast,
    hud,
    errorCard,
    confirm,
    copyButton,
    emptyState,
    getDensity,
    setDensity(tier) {
      if (!['compact', 'standard', 'comfortable'].includes(tier)) return;
      writeStorage(DENSITY_KEY, tier);
      applyTheme();
      window.dispatchEvent(new Event('prism:ux-prefs-changed'));
      const names = { compact: '紧凑', standard: '标准', comfortable: '宽松' };
      hud('layers', `信息密度 · ${names[tier] || tier}`);
    },
    getTheme: () => readStorage(THEME_KEY, 'system'),
    getThemeLabel: () => themeLabel(readStorage(THEME_KEY, 'system')),
    setTheme(mode) {
      if (!['system', 'light', 'dark'].includes(mode)) return;
      writeStorage(THEME_KEY, mode);
      applyTheme();
      window.dispatchEvent(new Event('prism:ux-prefs-changed'));
    },
    cycleTheme,
    getParticles: () => document.documentElement.dataset.particles,
    setParticles(mode) {
      if (!['vivid', 'subtle', 'off'].includes(mode)) return;
      writeStorage(PARTICLE_KEY, mode);
      applyTheme();
      window.dispatchEvent(new Event('prism:ux-prefs-changed'));
    },
    getSpace,
    setSpace(space) {
      const key = spaceKey();
      if (!key || !['personal', 'enterprise'].includes(space) || space === getSpace()) return;
      writeStorage(key, space);
      document.body.dataset.workspaceSpace = space;
      window.dispatchEvent(new CustomEvent('prism:space-changed', { detail: space }));
    },
  });
  function syncSpace() { document.body.dataset.workspaceSpace = getSpace(); }
  window.addEventListener('prism:role-rights', syncSpace);
  window.addEventListener('prism:account-changed', syncSpace);
  syncSpace();

  // Mount Theme & Particle Controls into #workspace-options-dialog without stealing initial focus
  function mountPreferences() {
    const dialog = document.getElementById('workspace-options-dialog');
    const host = dialog?.querySelector('.dialog-content');
    const footer = dialog?.querySelector('.dialog-actions');
    if (!host || !footer || dialog.querySelector('.prism-ux-prefs')) return;

    const section = document.createElement('section');
    section.className = 'prism-ux-prefs';
    section.setAttribute('aria-label', '外观与动效偏好');

    function segmented(title, options, currentFn, updateFn) {
      const row = document.createElement('div');
      row.className = 'prism-pref-row';
      const label = document.createElement('span');
      label.className = 'prism-pref-label';
      label.textContent = title;
      const group = document.createElement('div');
      group.className = 'prism-segmented';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', title);
      const buttons = [];
      const sync = () => {
        const active = currentFn();
        for (const [val, b] of buttons) b.setAttribute('aria-pressed', String(val === active));
      };
      for (const [val, caption] of options) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = caption;
        b.addEventListener('click', () => {
          updateFn(val);
          sync();
        });
        buttons.push([val, b]);
        group.append(b);
      }
      sync();
      window.addEventListener('prism:ux-prefs-changed', sync);
      row.append(label, group);
      return row;
    }

    section.append(
      segmented(
        '界面主题',
        [
          ['system', '跟随系统'],
          ['light', '浅色'],
          ['dark', '深色'],
        ],
        window.prismUX.getTheme,
        window.prismUX.setTheme,
      ),
      segmented(
        '棱镜粒子特效',
        [
          ['vivid', '灵动折射'],
          ['subtle', '静谧微光'],
          ['off', '关闭'],
        ],
        window.prismUX.getParticles,
        window.prismUX.setParticles,
      ),
      segmented(
        '界面信息密度',
        [
          ['compact', '紧凑'],
          ['standard', '标准'],
          ['comfortable', '宽松'],
        ],
        window.prismUX.getDensity,
        window.prismUX.setDensity,
      ),
    );
    host.insertBefore(section, footer);

    const exportBtn = document.getElementById('export-local-diagnostics');
    if (exportBtn && !exportBtn.dataset.diagBound) {
      exportBtn.dataset.diagBound = '1';
      exportBtn.addEventListener('click', async () => {
        const statusEl = document.getElementById('workspace-resume-status');
        const payload = {
          app_version: window.__PRISM_CLIENT_VERSION__ || document.getElementById('prism-client-version')?.textContent?.trim() || '0.27.89',
          exported_at: new Date().toISOString(),
          account_scope: window.prismAccount?.scope?.() || null,
          role: window.prismRoleRights?.role || 'guest',
          workspace_space: window.prismUX?.getSpace?.() || 'personal',
          theme: window.prismUX?.getTheme?.() || 'system',
          particles: window.prismUX?.getParticles?.() || 'off',
          cache_stats: window.prismCache?.stats?.() || null,
          autoloop_major_count: Number(document.getElementById('prism-super-alert-bell')?.querySelector('.prism-super-alert-count')?.textContent || 0),
          viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
        };
        const text = JSON.stringify(payload, null, 2);
        try {
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
        } catch {
          /* Clipboard may be restricted in headless mode. */
        }
        try {
          const blob = new Blob([text], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = 'prism-diagnostics.json';
          document.body.append(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
        } catch {
          /* Ignore download block in restricted environments. */
        }
        if (statusEl) statusEl.textContent = '已导出本地诊断信息（不含令牌或密钥）。';
        window.prismUX?.toast?.('已导出本地诊断信息');
      });
    }
  }
  mountPreferences();

  // Ambient Spectral Hero Particle Canvas inside #role-home
  const ROLE_SPECTRA = {
    user: [[99, 91, 255], [56, 189, 248], [167, 139, 250]],
    reviewer: [[16, 185, 129], [99, 91, 255], [56, 189, 248]],
    admin: [[79, 70, 229], [14, 165, 233], [168, 85, 247]],
    super_admin: [[124, 58, 237], [236, 72, 153], [245, 158, 11]],
    enterprise: [[14, 165, 233], [99, 91, 255], [45, 212, 191]],
  };

  function initHeroParticles() {
    const roleHome = document.getElementById('role-home');
    const roleHeader = roleHome?.querySelector('.role-header');
    if (!roleHome || !roleHeader || roleHeader.querySelector('.prism-hero-canvas')) return;
    roleHeader.classList.add('prism-hero-banner');
    const canvas = document.createElement('canvas');
    canvas.className = 'prism-hero-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    roleHeader.prepend(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motes = Array.from({ length: 42 }, (_, i) => ({
      u: (i * 0.61803398875) % 1,
      v: (i * 0.27182818 + (i % 5) * 0.16) % 1,
      r: i % 7 === 0 ? 2.8 : 1.1 + (i % 3) * 0.55,
      vx: (i % 2 === 0 ? 1 : -1) * (0.008 + (i % 5) * 0.003),
      vy: -0.009 - (i % 4) * 0.0035,
      phase: i * 1.9,
      idx: i,
    }));

    let raf = 0, w = 0, h = 0, t = 0, last = 0, focused = document.hasFocus();
    let px = 0.5, py = 0.5, hover = false, visible = false;

    function activePalette() {
      const role = roleHome.dataset.role || 'user';
      return ROLE_SPECTRA[role] || ROLE_SPECTRA.user;
    }

    function draw(now = 0) {
      raf = 0;
      const mode = window.prismUX.getParticles();
      const rect = roleHeader.getBoundingClientRect();
      const inView = visible || (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight);
      const canAnimate = inView && !roleHome.hidden && !document.hidden && focused && !quiet.matches && mode !== 'off';
      if (canAnimate && mode === 'subtle' && now - last < 32) {
        raf = requestAnimationFrame(draw);
        return;
      }
      const dt = canAnimate && last ? Math.min(50, now - last) / 1000 : 0;
      last = now;
      t += dt * (mode === 'subtle' ? 0.45 : 1);
      ctx.clearRect(0, 0, w, h);
      if (mode === 'off' || !w || !h) return;

      const palette = activePalette();
      const dark = document.documentElement.dataset.theme === 'dark';

      // Soft refractive aurora ribbon
      const grad = ctx.createLinearGradient(0, 0, w, h);
      const [c0, c1, c2] = palette;
      const baseAlpha = dark ? 0.17 : 0.12;
      grad.addColorStop(0, `rgba(${c0[0]},${c0[1]},${c0[2]},${baseAlpha})`);
      grad.addColorStop(0.55, `rgba(${c1[0]},${c1[1]},${c1[2]},${baseAlpha * 0.78})`);
      grad.addColorStop(1, `rgba(${c2[0]},${c2[1]},${c2[2]},${baseAlpha * 0.92})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      const limit = mode === 'subtle' ? 20 : motes.length;
      const coords = [];
      for (let i = 0; i < limit; i++) {
        const m = motes[i];
        const u = ((m.u + t * m.vx) % 1 + 1) % 1;
        const v = ((m.v + t * m.vy + Math.sin(t + m.phase) * 0.03) % 1 + 1) % 1;
        let x = u * w;
        let y = v * h;
        if (hover && mode === 'vivid') {
          const dx = px * w - x, dy = py * h - y;
          const dist = Math.hypot(dx, dy);
          if (dist < 120 && dist > 1) {
            x += (dx / dist) * (1 - dist / 120) * 10;
            y += (dy / dist) * (1 - dist / 120) * 10;
          }
        }
        const rgb = palette[i % palette.length];
        const alpha = (dark ? 0.36 : 0.32) + 0.25 * (0.5 + 0.5 * Math.sin(t * 1.8 + m.phase));
        coords.push({ x, y, r: m.r, rgb, alpha, halo: i % 7 === 0 });
      }

      if (mode === 'vivid') {
        ctx.lineWidth = 0.75;
        for (let i = 0; i < coords.length; i++) {
          const a = coords[i];
          for (let j = i + 1; j < Math.min(coords.length, i + 7); j++) {
            const b = coords[j];
            const d = Math.hypot(a.x - b.x, a.y - b.y);
            if (d < 78) {
              const la = (1 - d / 78) * (dark ? 0.2 : 0.15);
              ctx.strokeStyle = `rgba(${a.rgb[0]},${a.rgb[1]},${a.rgb[2]},${la.toFixed(3)})`;
              ctx.beginPath();
              ctx.moveTo(a.x, a.y);
              ctx.lineTo(b.x, b.y);
              ctx.stroke();
            }
          }
        }
      }

      for (const p of coords) {
        const [r, g, b] = p.rgb;
        if (p.halo) {
          const rg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4.5);
          rg.addColorStop(0, `rgba(${r},${g},${b},${p.alpha.toFixed(3)})`);
          rg.addColorStop(1, `rgba(${r},${g},${b},0)`);
          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * 4.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = `rgba(${r},${g},${b},${p.alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (canAnimate) raf = requestAnimationFrame(draw);
    }

    function resize() {
      cancelAnimationFrame(raf);
      last = 0;
      const rect = roleHeader.getBoundingClientRect();
      const nextW = Math.min(rect.width, 1600);
      const nextH = Math.min(rect.height, 420);
      if (w && h && Math.abs(nextW - w) < 2 && Math.abs(nextH - h) < 2 && canvas.width > 0) {
        draw();
        return;
      }
      w = nextW;
      h = nextH;
      if (!w || !h) return;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    }

    roleHeader.addEventListener('pointermove', e => {
      if (!focused || quiet.matches || window.prismUX.getParticles() !== 'vivid' || e.pointerType === 'touch' || !w || !h) return;
      const rect = roleHeader.getBoundingClientRect();
      px = (e.clientX - rect.left) / w;
      py = (e.clientY - rect.top) / h;
      hover = true;
      if (!raf) raf = requestAnimationFrame(draw);
    }, { passive: true });
    roleHeader.addEventListener('pointerleave', () => { hover = false; });

    new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; resize(); }).observe(roleHeader);
    let roleResizeRaf = 0;
    new ResizeObserver(() => {
      if (roleResizeRaf) cancelAnimationFrame(roleResizeRaf);
      roleResizeRaf = requestAnimationFrame(() => {
        roleResizeRaf = 0;
        resize();
      });
    }).observe(roleHeader);
    new MutationObserver(resize).observe(roleHome, { attributes: true, attributeFilter: ['hidden', 'data-role'] });
    new MutationObserver(resize).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    window.addEventListener('focus', () => { focused = true; resize(); });
    window.addEventListener('blur', () => { focused = false; cancelAnimationFrame(raf); raf = 0; });
    document.addEventListener('visibilitychange', resize);
    quiet.addEventListener('change', resize);
    window.addEventListener('prism:ux-prefs-changed', resize);
  }

  // Xiaoling Orbital Spectral Particle Ring
  function initXiaolingOrb() {
    const trigger = document.getElementById('workspace-chat');
    const panel = document.getElementById('assistant-chat-panel');
    if (!trigger || trigger.querySelector('.prism-orb-canvas')) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'prism-orb-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    trigger.prepend(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0, w = 0, h = 0, angle = 0, last = 0, focused = document.hasFocus();
    let visible = false;
    const ORBITERS = 12;

    function draw(now = 0) {
      raf = 0;
      const mode = window.prismUX.getParticles();
      const expanded = trigger.getAttribute('aria-expanded') === 'true';
      const busy = panel?.querySelector('[aria-busy="true"]') != null || !document.getElementById('assistant-chat-stop')?.hidden;
      const active = visible && !document.hidden && focused && !quiet.matches && mode !== 'off' && w > 0;
      if (active && mode === 'subtle' && now - last < 32) {
        raf = requestAnimationFrame(draw);
        return;
      }
      const dt = active && last ? Math.min(50, now - last) / 1000 : 0;
      last = now;
      angle += dt * (busy ? 2.8 : expanded ? 1.4 : 0.65);
      ctx.clearRect(0, 0, w, h);
      if (mode === 'off' || !w || !h) return;

      const cx = 22, cy = h / 2;
      const rx = 14.5, ry = 14.5;
      const count = mode === 'subtle' ? 6 : ORBITERS;
      for (let i = 0; i < count; i++) {
        const theta = angle + (i * Math.PI * 2) / count;
        const r = rx + Math.sin(angle * 1.6 + i) * 1.8;
        const x = cx + Math.cos(theta) * r;
        const y = cy + Math.sin(theta) * ry;
        const palette = i % 3 === 0 ? '99,91,255' : i % 3 === 1 ? '56,189,248' : '236,72,153';
        const alpha = (busy ? 0.72 : 0.42) * (0.45 + 0.55 * Math.sin(theta + angle));
        ctx.fillStyle = `rgba(${palette},${Math.max(0.12, alpha).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, i % 3 === 0 ? 1.7 : 1.15, 0, Math.PI * 2);
        ctx.fill();
      }
      if (active) raf = requestAnimationFrame(draw);
    }

    function resize() {
      cancelAnimationFrame(raf);
      last = 0;
      const rect = trigger.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      if (!w || !h) return;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    }

    new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; resize(); }).observe(trigger);
    let orbResizeRaf = 0;
    new ResizeObserver(() => {
      if (orbResizeRaf) cancelAnimationFrame(orbResizeRaf);
      orbResizeRaf = requestAnimationFrame(() => {
        orbResizeRaf = 0;
        resize();
      });
    }).observe(trigger);
    window.addEventListener('focus', () => { focused = true; resize(); });
    window.addEventListener('blur', () => { focused = false; cancelAnimationFrame(raf); raf = 0; });
    document.addEventListener('visibilitychange', resize);
    quiet.addEventListener('change', resize);
    window.addEventListener('prism:ux-prefs-changed', resize);
  }

  initHeroParticles();
  initXiaolingOrb();
})();
