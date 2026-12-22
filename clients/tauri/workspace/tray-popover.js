(() => {
  'use strict';

  const accountEl = document.getElementById('tray-account');
  const rolePill = document.getElementById('tray-role-pill');
  const pendingEl = document.getElementById('tray-pending');
  const butlersEl = document.getElementById('tray-butlers');
  const autoEl = document.getElementById('tray-auto');
  const reviewBtn = document.getElementById('tray-review-btn');
  const recentBox = document.getElementById('tray-recent-box');
  const recentList = document.getElementById('tray-list');

  function runAction(action) {
    if (!action || !window.__TAURI__?.core?.invoke) return;
    void window.__TAURI__.core.invoke('workspace_tray_action', { action });
  }

  function renderSnapshot() {
    let snap = {};
    try {
      snap = JSON.parse(localStorage.getItem('prism.tray.snapshot') || '{}');
    } catch {
      snap = {};
    }
    const role = String(snap.role || 'guest');
    const isAdmin = role === 'admin' || role === 'super_admin';
    if (accountEl) {
      const ver = String(snap.clientVersion || '0.27.89').trim();
      accountEl.textContent = snap.displayName ? `${snap.displayName} · v${ver}` : `Prism 桌面工作台 v${ver}`;
    }
    if (rolePill) {
      rolePill.textContent = role === 'super_admin' ? '超管' : role === 'admin' ? '管理员' : role === 'reviewer' ? '审查员' : role === 'user' ? '成员' : '未登录';
    }
    if (pendingEl) pendingEl.textContent = String(snap.pendingApprovals ?? 0);
    if (butlersEl) butlersEl.textContent = String(snap.onlineButlers ?? 0);
    if (autoEl) autoEl.textContent = String(snap.autoApprovedCount ?? 0);
    if (reviewBtn) reviewBtn.hidden = isAdmin;

    if (recentList && recentBox) {
      recentList.replaceChildren();
      const rows = isAdmin
        ? (snap.recentMessages || []).map((m) => ({ label: `${m.sender}: ${String(m.content || '').slice(0, 26)}`, action: 'open_council' }))
        : (snap.recentWorkspaces || []).map((w) => ({ label: `项目 · ${w.label}`, action: `open_recent:${w.id}` }));
      recentBox.hidden = !rows.length;
      for (const r of rows.slice(0, 4)) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = r.label;
        btn.addEventListener('click', () => runAction(r.action));
        li.append(btn);
        recentList.append(li);
      }
    }
  }

  document.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', () => runAction(btn.dataset.action));
  });

  window.addEventListener('focus', renderSnapshot);
  window.addEventListener('storage', renderSnapshot);
  renderSnapshot();
})();
