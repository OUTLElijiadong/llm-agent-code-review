(() => {
  'use strict';

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  };
  const btn = (label, cls, fn) => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };

  let rights = null;
  let activeScope = null;
  let pollTimer = 0;
  let polling = false;
  let latestInbox = null;
  let drawerOpen = false;
  let firstRunDelayDone = false;

  // Mount topbar bell button inside .bar .actions
  const actionsBar = document.querySelector('.bar .actions');
  const bellBtn = document.createElement('button');
  bellBtn.id = 'prism-super-alert-bell';
  bellBtn.type = 'button';
  bellBtn.className = 'prism-super-alert-bell';
  bellBtn.hidden = true;
  bellBtn.setAttribute('aria-haspopup', 'true');
  bellBtn.setAttribute('aria-expanded', 'false');
  const bellLabel = el('span', '', '重大待审');
  const bellCount = el('span', 'prism-super-alert-count', '0');
  bellCount.hidden = true;
  bellBtn.append(bellLabel, bellCount);
  if (actionsBar) {
    actionsBar.prepend(bellBtn);
  }

  // Floating popup stack at top-right for major super-admin events
  const stack = el('section', 'prism-major-alert-stack');
  stack.id = 'prism-major-alert-stack';
  stack.setAttribute('role', 'region');
  stack.setAttribute('aria-label', '最高管理员重大运维与审批提醒');
  stack.setAttribute('aria-live', 'polite');
  stack.hidden = true;
  document.body.append(stack);

  // Drawer showing all active major alerts & approvals
  const drawer = el('aside', 'prism-alert-drawer');
  drawer.id = 'prism-super-alert-drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-label', '重大事件与审批收件箱');
  drawer.hidden = true;
  document.body.append(drawer);

  const isSuper = (r) => Boolean(r && (r.super_admin === true || r.role === 'super_admin' || r.finance === true));
  const isAdmin = (r) => Boolean(r && (isSuper(r) || r.role === 'admin'));
  const approvalUi = (item) => window.PrismApprovalActions?.actionsFor(item, {
    role: isSuper(rights) ? 'super_admin' : (isAdmin(rights) ? 'admin' : 'user'),
  }) || {
    group: item?.approval_group || 'actionable',
    showApprove: isAdmin(rights),
    showReject: isAdmin(rights),
    note: item?.approval_group === 'needs_session' ? '请回原会话处理' : '',
    badge: '待审批',
  };
  const noteRole = () => (isSuper(rights) ? '最高管理员' : '管理员');
  const notifiedKeys = new Set();

  function poppedSetKey(scope) {
    return `prism:super-alert-popped:${scope || 'default'}`;
  }

  function loadPopped(scope) {
    try {
      const raw = localStorage.getItem(poppedSetKey(scope));
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  }

  function savePopped(scope, set) {
    try {
      localStorage.setItem(poppedSetKey(scope), JSON.stringify([...set].slice(-10000)));
    } catch {
      /* ignore */
    }
  }

  async function invokeRuntime(action, payload = {}) {
    if (!window.__TAURI__?.core?.invoke) return null;
    const scope = window.prismAccount?.scope?.();
    if (!scope) return null;
    return window.__TAURI__.core.invoke('workspace_agent_runtime', {
      scope,
      request: { action, ...payload },
    });
  }

  function openXiaolingWithIncident(promptText) {
    if (window.prismAssistantRich?.openOpsPrompt) {
      window.prismAssistantRich.openOpsPrompt(promptText);
      return;
    }
    const toggle = document.getElementById('workspace-chat');
    if (toggle) toggle.click();
  }

  function updateBell(count) {
    const shown = Math.max(0, Number(count) || 0);
    bellBtn.hidden = !isAdmin(rights);
    bellCount.textContent = String(shown);
    bellCount.hidden = shown <= 0;
    bellBtn.classList.toggle('has-pending', shown > 0);
    window.prismNativeStatus?.setPendingBadge?.(isAdmin(rights) ? shown : 0);
  }

  function normalizeInbox(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const alerts = Array.isArray(raw.unread_alerts) ? raw.unread_alerts : [];
    const approvals = Array.isArray(raw.pending_approvals) ? raw.pending_approvals : [];
    const total = typeof raw.major_count === 'number' ? raw.major_count : (alerts.length + approvals.length);
    return { alerts, approvals, total, autoloop: raw.autoloop || null };
  }

  function removePopCard(cardKey) {
    const node = stack.querySelector(`[data-pop-key="${CSS.escape(cardKey)}"]`);
    if (node) node.remove();
    stack.hidden = stack.childElementCount === 0;
  }

  function buildPopupCard(kind, item, poppedSet, scope) {
    const idStr = String(item.id || '');
    const key = `${kind}:${idStr}`;
    if (!idStr || poppedSet.has(key) || stack.querySelector(`[data-pop-key="${CSS.escape(key)}"]`)) {
      return null;
    }

    const card = el('article', 'prism-major-alert-card');
    card.dataset.popKey = key;

    const approval = kind === 'approval' ? approvalUi(item) : null;
    const badgeText = kind === 'approval' ? approval.badge : '高危安全/运维告警';
    const sev = String(item.severity || item.risk_level || 'critical').toLowerCase();
    const head = el('div', 'prism-major-alert-head');
    head.append(
      el('span', `prism-major-alert-badge is-${sev === 'critical' ? 'critical' : 'high'}`, badgeText),
      btn('×', 'prism-major-alert-close', () => {
        poppedSet.add(key);
        savePopped(scope, poppedSet);
        removePopCard(key);
      }),
    );

    const titleText = kind === 'approval'
      ? `审批单 #${idStr} · ${item.action || item.title || '高危运维操作'}`
      : (item.title || `重大告警 #${idStr}`);
    let summaryText = '';
    if (kind === 'approval') {
      summaryText = item.reason || item.resource || `管理小菱发起需${noteRole()}批准的重大操作，请在客户端或微信确认。`;
    } else if (item.detail_json) {
      try {
        const d = typeof item.detail_json === 'string' ? JSON.parse(item.detail_json) : item.detail_json;
        summaryText = d?.summary || d?.message || String(item.detail_json).slice(0, 180);
      } catch {
        summaryText = String(item.detail_json).slice(0, 180);
      }
    } else {
      summaryText = item.summary || item.category || 'AutoLoop 7×24 巡检检测到重大异常，请最高管理员确认处理。';
    }

    const actRow = el('div', 'prism-major-alert-actions');
    if (kind === 'approval') {
      const approveBtn = btn('批准执行', 'primary', async () => {
        approveBtn.disabled = true;
        try {
          await invokeRuntime('decide_approval', { item_id: idStr, approve: true, note: `${noteRole()}通过弹窗批准` });
          poppedSet.add(key);
          savePopped(scope, poppedSet);
          removePopCard(key);
          window.prismUX?.toast?.(`已批准审批单 #${idStr}`);
          void refresh(true);
        } catch (err) {
          approveBtn.disabled = false;
          window.prismUX?.toast?.(String(err?.message || err || '审批提交失败'));
        }
      });
      const rejectBtn = btn('驳回', 'prism-btn-danger', async () => {
        rejectBtn.disabled = true;
        try {
          await invokeRuntime('decide_approval', { item_id: idStr, approve: false, note: `${noteRole()}通过弹窗驳回` });
          poppedSet.add(key);
          savePopped(scope, poppedSet);
          removePopCard(key);
          window.prismUX?.toast?.(`已驳回审批单 #${idStr}`);
          void refresh(true);
        } catch (err) {
          rejectBtn.disabled = false;
          window.prismUX?.toast?.(String(err?.message || err || '驳回失败'));
        }
      });
      const askBtn = btn('交由管理小菱处理', '', () => {
        openXiaolingWithIncident(`请协助核查并跟进重大审批单 #${idStr}（${item.action || ''}）：${summaryText}`);
      });
      if (approval.showApprove) actRow.append(approveBtn);
      if (approval.showReject) actRow.append(rejectBtn);
      if (approval.note) actRow.append(el('span', 'prism-muted-note', approval.note));
      actRow.append(askBtn);
    } else {
      const readBtn = btn('标记已读', 'primary', async () => {
        readBtn.disabled = true;
        try {
          await invokeRuntime('mark_alert_read', { alert_id: idStr });
          poppedSet.add(key);
          savePopped(scope, poppedSet);
          removePopCard(key);
          void refresh(true);
        } catch (err) {
          readBtn.disabled = false;
          window.prismUX?.toast?.(String(err?.message || err || '标记已读失败'));
        }
      });
      const loopBtn = btn('进入 AutoLoop 控制台', '', () => {
        drawer.hidden = true;
        drawerOpen = false;
        bellBtn.setAttribute('aria-expanded', 'false');
        void window.prismDashboards?.openAdminCommandCenter?.(bellBtn, { focusAutoLoop: true });
      });
      const askBtn = btn('小菱研判', '', () => {
        openXiaolingWithIncident(`请立即研判并处置高危运维事件「${titleText}」：${summaryText}`);
      });
      actRow.append(readBtn, loopBtn, askBtn);
    }

    card.append(
      head,
      el('strong', 'prism-major-alert-title', titleText),
      el('p', 'prism-major-alert-summary', summaryText),
      actRow,
    );
    return card;
  }

  async function clearAllAlerts() {
    const scope = window.prismAccount?.scope?.();
    if (!scope) return;
    try {
      const result = await window.__TAURI__?.core?.invoke?.('workspace_admin_actions', {
        scope,
        request: { action: 'read_all_alerts', merge_duplicates: true },
      });
      window.prismUX?.toast?.(`已清理 ${result?.read ?? 0} 条未读，合并 ${result?.merged ?? 0} 条重复告警`);
      await refresh(true);
    } catch (err) {
      window.prismUX?.toast?.(String(err?.message || err || '清理未读告警失败'));
    }
  }

  function renderDrawer() {
    if (!drawerOpen) {
      drawer.hidden = true;
      return;
    }
    drawer.hidden = false;
    drawer.replaceChildren();

    const head = el('div', 'prism-alert-drawer-head');
    head.append(
      el('strong', '', '重大事件与审批中心（管理员）'),
      btn('7×24 AutoLoop', 'prism-mini-chip is-primary', () => {
        closeDrawer();
        void window.prismDashboards?.openAdminCommandCenter?.(bellBtn, { focusAutoLoop: true });
      }),
      btn('一键清红点', 'prism-mini-chip', () => void clearAllAlerts()),
      btn('刷新', 'prism-mini-chip', () => void refresh(true)),
      btn('关闭', 'prism-mini-chip', closeDrawer),
    );
    drawer.append(head);

    const data = latestInbox || { alerts: [], approvals: [], total: 0 };
    if (data.approvals.length) {
      const actionable = data.approvals.filter((item) => (item.approval_group || 'actionable') === 'actionable');
      const sessionBound = data.approvals.filter((item) => item.approval_group === 'needs_session');
      const protectedCount = data.approvals.filter((item) => item.approval_group === 'protected');
      head.append(btn(`一键通过可处理 ${actionable.length} 项`, 'prism-mini-chip is-primary', async () => {
        const ids = actionable.map((item) => String(item.id)).filter((id) => /^[1-9]\d*$/.test(id));
        if (!ids.length) {
          window.prismUX?.toast?.('当前没有可一键处理事项；其余需回原会话或由最高管理员处理');
          return;
        }
        try {
          let succeeded = [];
          const skipped = [];
          const failed = [];
          for (let start = 0; start < ids.length; start += 200) {
            const result = await invokeRuntime('bulk_decide_approvals', {
              item_ids: ids.slice(start, start + 200),
              approve: true,
              note: '管理员一键审批通过',
            });
            succeeded = succeeded.concat(result?.succeeded || []);
            skipped.push(...(result?.skipped || []));
            failed.push(...(result?.failed || []));
          }
          for (const id of succeeded) removePopCard(`approval:${id}`);
          const tail = sessionBound.length + protectedCount.length
            ? `；需回会话 ${sessionBound.length}、保护类 ${protectedCount.length}`
            : '';
          if (failed.length) {
            window.prismUX?.toast?.(
              `已通过 ${succeeded.length} 项，${failed.length} 项失败：${String(failed[0]?.reason || '请重试').slice(0, 80)}${tail}`,
            );
          } else {
            window.prismUX?.toast?.(`已通过 ${succeeded.length} 项${skipped.length ? `，跳过 ${skipped.length} 项` : ''}${tail}`);
          }
          await refresh(true);
        } catch (err) {
          window.prismUX?.toast?.(String(err?.message || err || '一键审批失败'));
        }
      }));
    }
    if (!data.alerts.length && !data.approvals.length) {
      drawer.append(el('p', 'prism-muted-note', '当前暂无待处理的重大审批或高危运维告警。常规巡检与攻防均由 Agent AutoLoop 7×24 自动静默闭环。'));
      return;
    }

    const list = el('div', 'prism-alert-drawer-list');
    for (const ap of data.approvals) {
      const row = el('div', 'prism-alert-drawer-item');
      const approval = approvalUi(ap);
      row.append(
        el('strong', '', `[待审批 #${ap.id}] ${ap.action || ''}`),
        el('small', 'prism-muted-note', ap.reason || ap.resource || ''),
      );
      const ops = el('div', 'prism-major-alert-actions');
      if (approval.showApprove) {
        ops.append(btn('批准执行', 'primary', async () => {
          row.style.opacity = '0.45';
          const prevTotal = Number(bellCount.textContent || 0);
          updateBell(Math.max(0, prevTotal - 1));
          try {
            await invokeRuntime('decide_approval', { item_id: String(ap.id), approve: true, note: `${noteRole()}审批通过` });
            removePopCard(`approval:${ap.id}`);
            row.remove();
            window.prismUX?.toast?.(`已批准审批单 #${ap.id}`);
            void refresh(true);
          } catch (err) {
            row.style.opacity = '';
            updateBell(prevTotal);
            window.prismUX?.toast?.(String(err?.message || err || '审批提交失败'));
          }
        }));
      }
      if (approval.showReject) {
        ops.append(btn('驳回', 'prism-btn-danger', async () => {
          row.style.opacity = '0.45';
          const prevTotal = Number(bellCount.textContent || 0);
          updateBell(Math.max(0, prevTotal - 1));
          try {
            await invokeRuntime('decide_approval', { item_id: String(ap.id), approve: false, note: `${noteRole()}驳回` });
            removePopCard(`approval:${ap.id}`);
            row.remove();
            window.prismUX?.toast?.(`已驳回审批单 #${ap.id}`);
            void refresh(true);
          } catch (err) {
            row.style.opacity = '';
            updateBell(prevTotal);
            window.prismUX?.toast?.(String(err?.message || err || '驳回失败'));
          }
        }));
      }
      if (approval.note) ops.append(el('span', 'prism-muted-note', approval.note));
      row.append(ops);
      list.append(row);
    }
    for (const al of data.alerts) {
      const row = el('div', 'prism-alert-drawer-item');
      row.append(
        el('strong', '', `[${String(al.severity || 'high').toUpperCase()}] ${al.title || ''}`),
        el('small', 'prism-muted-note', al.source || 'autoloop'),
      );
      const ops = el('div', 'prism-major-alert-actions');
      ops.append(btn('标记已读', '', async () => {
        row.style.opacity = '0.45';
        const prevTotal = Number(bellCount.textContent || 0);
        updateBell(Math.max(0, prevTotal - 1));
        try {
          await invokeRuntime('mark_alert_read', { alert_id: String(al.id) });
          removePopCard(`alert:${al.id}`);
          row.remove();
          void refresh(true);
        } catch (err) {
          row.style.opacity = '';
          updateBell(prevTotal);
          window.prismUX?.toast?.(String(err?.message || err || '标记已读失败'));
        }
      }));
      row.append(ops);
      list.append(row);
    }
    drawer.append(list);
  }

  function closeDrawer() {
    drawerOpen = false;
    bellBtn.setAttribute('aria-expanded', 'false');
    drawer.hidden = true;
  }

  bellBtn.addEventListener('click', () => {
    drawerOpen = !drawerOpen;
    bellBtn.setAttribute('aria-expanded', String(drawerOpen));
    renderDrawer();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && drawerOpen && !drawer.hidden) {
      ev.preventDefault();
      closeDrawer();
      bellBtn.focus({ preventScroll: true });
    }
  });

  const chatPanelEl = document.getElementById('assistant-chat-panel');
  if (chatPanelEl) {
    new MutationObserver(() => {
      if (!chatPanelEl.hidden && drawerOpen) closeDrawer();
    }).observe(chatPanelEl, { attributes: true, attributeFilter: ['hidden'] });
  }

  async function refresh(manual = false) {
    const scope = window.prismAccount?.scope?.();
    if (!scope || !isAdmin(rights) || polling) return;
    if (!firstRunDelayDone && !manual) firstRunDelayDone = true;
    polling = true;
    try {
      const raw = await invokeRuntime('super_admin_inbox');
      if (scope !== window.prismAccount?.scope?.() || !isAdmin(rights)) return;
      const inbox = normalizeInbox(raw);
      if (!inbox) {
        updateBell(0);
        return;
      }
      latestInbox = inbox;
      updateBell(inbox.total);

      const poppedSet = loadPopped(scope);
      const cards = [];
      // 人工审批只在抽屉里固定展示，不参与弹窗，避免刷屏。
      for (const al of inbox.alerts.slice(0, 3)) {
        const sev = String(al.severity || '').toLowerCase();
        if (sev === 'critical' || sev === 'high') {
          const c = buildPopupCard('alert', al, poppedSet, scope);
          if (c) cards.push(c);
        }
      }
      for (const card of cards.slice(0, 1)) {
        stack.append(card);
        poppedSet.add(card.dataset.popKey);
      }
      const unnotified = cards
        .map((c) => c.dataset.popKey)
        .filter((k) => k && !notifiedKeys.has(k));
      if (unnotified.length) {
        for (const k of unnotified) notifiedKeys.add(k);
        const nTitle = firstCard?.querySelector('.prism-major-alert-title')?.textContent || 'Prism 重大运维审批提醒';
        const nBody = firstCard?.querySelector('.prism-major-alert-summary')?.textContent || '管理小菱触发高危告警或等待最高管理员审批。';
        void invokeRuntime('notify_native', { title: nTitle, body: nBody }).catch(() => {});
        window.prismNativeStatus?.notify?.({ title: nTitle, body: nBody });
      }
      for (const ap of inbox.approvals) {
        const ak = `approval:${ap.id}`;
        if (ap.id && !notifiedKeys.has(ak)) {
          notifiedKeys.add(ak);
          if (firstRunDelayDone && inbox.approvals.length <= 5) {
            window.prismNativeStatus?.notify?.({
              title: `待审批 #${ap.id}`,
              body: ap.reason || ap.action || '收到新的重大运维审批请求。',
            });
          }
        }
      }
      if (cards.length) {
        savePopped(scope, poppedSet);
        stack.hidden = false;
      }
      if (drawerOpen) renderDrawer();
    } catch {
      /* Fail silently so offline mocks or transient network drops never disturb UI. */
    } finally {
      polling = false;
    }
  }

  function clearAll() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = 0;
    }
    notifiedKeys.clear();
    rights = null;
    activeScope = null;
    latestInbox = null;
    bellBtn.hidden = true;
    bellCount.hidden = true;
    window.prismNativeStatus?.setPendingBadge?.(0);
    closeDrawer();
    stack.replaceChildren();
    stack.hidden = true;
  }

  function applyRights(detail) {
    const currentScope = window.prismAccount?.scope?.() || null;
    if (!detail || !isAdmin(detail)) {
      clearAll();
      return;
    }
    const changed = activeScope !== currentScope;
    rights = detail;
    activeScope = currentScope;
    updateBell(latestInbox?.total || 0);
    if (changed) {
      stack.replaceChildren();
      stack.hidden = true;
      void refresh(true);
    }
    if (!pollTimer) {
      pollTimer = window.setInterval(() => void refresh(false), 30000);
    }
  }

  window.addEventListener('prism:role-rights', (e) => applyRights(e.detail || null));
  window.addEventListener('prism:account-changed', () => {
    const scope = window.prismAccount?.scope?.() || null;
    if (!scope || scope !== activeScope) clearAll();
  });

  if (window.prismRoleRights && window.prismRoleRights.scope === window.prismAccount?.scope?.()) {
    applyRights(window.prismRoleRights);
  }

  window.prismAdminAlerts = Object.freeze({
    refresh: () => void refresh(true),
    openDrawer: () => {
      drawerOpen = true;
      bellBtn.setAttribute('aria-expanded', 'true');
      renderDrawer();
    },
    closeDrawer,
  });
})();
