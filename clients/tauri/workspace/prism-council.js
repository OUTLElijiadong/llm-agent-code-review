((root) => {
  'use strict';

  const stage = document.getElementById('prism-admin-stage');
  if (!stage) return;

  let lastOverview = null;
  let lastOps = null;
  let lastExecOutput = '';
  let loading = false;

  function scopeNow() {
    return root.prismAccount?.scope?.() || '';
  }

  function invokeTauri(cmd, args) {
    return root.__TAURI__?.core?.invoke?.(cmd, args);
  }

  function writeTraySnapshot(overview) {
    try {
      const prev = JSON.parse(localStorage.getItem('prism.tray.snapshot') || '{}');
      const next = {
        ...prev,
        role: root.prismRoleRights?.role || overview?.me?.role_kind || prev.role || 'guest',
        displayName: overview?.me?.owner_name || prev.displayName || '',
        pendingApprovals: Array.isArray(overview?.pending_approvals) ? overview.pending_approvals.length : 0,
        autoApprovedCount: Array.isArray(overview?.recent_auto_approved) ? overview.recent_auto_approved.length : 0,
        onlineButlers: Array.isArray(overview?.participants) ? overview.participants.length : 0,
        recentMessages: (overview?.messages || []).slice(-4).map((m) => ({
          sender: m.sender_butler_name,
          content: m.content,
          kind: m.message_kind,
        })),
        updatedAt: Date.now(),
      };
      localStorage.setItem('prism.tray.snapshot', JSON.stringify(next));
    } catch { /* ignore */ }
  }

  function buildTopologySvg(participants) {
    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 600 220');
    svg.setAttribute('class', 'prism-council-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '小菱多管理员协同群拓扑图');

    const cx = 300;
    const cy = 110;
    const list = Array.isArray(participants) ? participants.slice(0, 10) : [];
    const count = Math.max(1, list.length);

    list.forEach((node, idx) => {
      const angle = ((idx / count) * Math.PI * 2) - Math.PI / 2;
      const rx = 210;
      const ry = 76;
      const nx = Math.round(cx + Math.cos(angle) * rx);
      const ny = Math.round(cy + Math.sin(angle) * ry);

      const path = document.createElementNS(svgNs, 'path');
      const ctrlX = Math.round((cx + nx) / 2);
      const ctrlY = Math.round((cy + ny) / 2 - 14);
      path.setAttribute('d', `M ${cx} ${cy} Q ${ctrlX} ${ctrlY} ${nx} ${ny}`);
      path.setAttribute('class', 'prism-council-arc');
      svg.append(path);

      const g = document.createElementNS(svgNs, 'g');
      const circle = document.createElementNS(svgNs, 'circle');
      circle.setAttribute('cx', String(nx));
      circle.setAttribute('cy', String(ny));
      circle.setAttribute('r', node.role_kind === 'super_admin' ? '18' : '14');
      circle.setAttribute('fill', node.role_kind === 'super_admin' ? '#2563eb' : node.role_kind === 'platform_admin' ? '#0ea5e9' : '#10b981');
      circle.setAttribute('stroke', '#ffffff');
      circle.setAttribute('stroke-width', '2');

      const txt = document.createElementNS(svgNs, 'text');
      txt.setAttribute('x', String(nx));
      txt.setAttribute('y', String(ny + 28));
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('font-size', '11');
      txt.setAttribute('fill', 'currentColor');
      txt.textContent = String(node.owner_name || node.butler_name || '').slice(0, 10);
      g.append(circle, txt);
      svg.append(g);
    });

    const hub = document.createElementNS(svgNs, 'circle');
    hub.setAttribute('cx', String(cx));
    hub.setAttribute('cy', String(cy));
    hub.setAttribute('r', '26');
    hub.setAttribute('fill', '#1d4ed8');
    hub.setAttribute('stroke', '#93c5fd');
    hub.setAttribute('stroke-width', '3');
    const hubText = document.createElementNS(svgNs, 'text');
    hubText.setAttribute('x', String(cx));
    hubText.setAttribute('y', String(cy + 4));
    hubText.setAttribute('text-anchor', 'middle');
    hubText.setAttribute('font-size', '11');
    hubText.setAttribute('font-weight', '700');
    hubText.setAttribute('fill', '#ffffff');
    hubText.textContent = '小菱中枢';
    svg.append(hub, hubText);
    return svg;
  }

  function render() {
    stage.replaceChildren();
    const overview = lastOverview;
    const isAdmin = document.body.classList.contains('prism-role-admin');
    stage.dataset.mode = isAdmin ? 'platform-admin' : 'enterprise-council';

    const header = document.createElement('div');
    header.className = 'prism-stage-header';
    const titleBox = document.createElement('div');
    const h2 = document.createElement('h2');
    h2.textContent = isAdmin ? '管理数据全景 · 小菱协同与动态运维指挥台' : '企业小菱协同群';
    const sub = document.createElement('p');
    sub.className = 'status';
    if (overview?.me) {
      sub.textContent = `${overview.me.butler_name} · ${overview.me.auto_approve_privilege ? '最高管理员（保护审批自动通过）' : '实时协同节点在线'}`;
    } else {
      sub.textContent = loading ? '正在同步小菱协同群数据…' : '连接主站协同频道以查看在线节点与审批流';
    }
    titleBox.append(h2, sub);

    const headBtns = document.createElement('div');
    headBtns.className = 'prism-ed-finding-actions';
    const nudgeBtn = document.createElement('button');
    nudgeBtn.type = 'button';
    nudgeBtn.className = 'primary';
    nudgeBtn.textContent = '一键催办待审';
    nudgeBtn.addEventListener('click', () => void doNudge());
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.textContent = '刷新全景';
    refreshBtn.addEventListener('click', () => void refresh());
    headBtns.append(nudgeBtn, refreshBtn);
    if (isAdmin) {
      const panoramaBtn = document.createElement('button');
      panoramaBtn.type = 'button';
      panoramaBtn.textContent = '详细指标大屏';
      panoramaBtn.addEventListener('click', () => root.prismDashboards?.openAdminCommandCenter?.(panoramaBtn));
      headBtns.append(panoramaBtn);
    }
    header.append(titleBox, headBtns);
    stage.append(header);

    if (!overview) {
      return;
    }

    // KPI Ribbon
    const kpiGrid = document.createElement('div');
    kpiGrid.className = 'prism-kpi-grid';
    const kpis = [
      { label: '在线协同小菱', value: String(overview.participants?.length || 0) },
      { label: '待处理审批单', value: String(overview.pending_approvals?.length || 0) },
      { label: '超管自动通过记录', value: String(overview.recent_auto_approved?.length || 0) },
      { label: '动态运维能力', value: overview.ops_summary?.available ? `${overview.ops_summary.capabilities?.length || 0} 项` : '企业隔离' },
    ];
    for (const k of kpis) {
      const card = document.createElement('div');
      card.className = 'prism-kpi-card';
      const lbl = document.createElement('span');
      lbl.className = 'prism-kpi-label';
      lbl.textContent = k.label;
      const val = document.createElement('strong');
      val.className = 'prism-kpi-value';
      val.textContent = k.value;
      card.append(lbl, val);
      kpiGrid.append(card);
    }
    stage.append(kpiGrid);

    // Council Split: Left = Topology + Pending Approvals, Right = Group Stream
    const split = document.createElement('div');
    split.className = 'prism-council-split';

    const leftCard = document.createElement('section');
    leftCard.className = 'prism-panel-card';
    const topoTitle = document.createElement('h3');
    topoTitle.textContent = '小菱协同拓扑（点击节点 @ 提醒）';
    const topoWrap = document.createElement('div');
    topoWrap.className = 'prism-council-topology-wrap';
    topoWrap.append(buildTopologySvg(overview.participants));

    const chips = document.createElement('div');
    chips.className = 'prism-roster-chips';
    const selectedMentions = new Set();
    for (const p of (overview.participants || [])) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'prism-roster-chip';
      if (p.role_kind === 'super_admin') chip.classList.add('is-super');
      chip.textContent = p.butler_name;
      chip.addEventListener('click', () => {
        selectedMentions.add(p.butler_key);
        const inp = stage.querySelector('#council-msg-input');
        if (inp) {
          inp.value = `${inp.value ? `${inp.value} ` : ''}@${p.owner_name} `.trimStart();
          inp.focus();
        }
      });
      chips.append(chip);
    }
    leftCard.append(topoTitle, topoWrap, chips);

    // Pending Approvals List inside Left Card
    const apprHead = document.createElement('h3');
    apprHead.textContent = `可见审批队列 (${overview.pending_approvals?.length || 0})`;
    leftCard.append(apprHead);
    if (!overview.pending_approvals?.length) {
      const none = document.createElement('p');
      none.className = 'status';
      none.textContent = '当前没有待批复事项；最高管理员发起或批复的事项将自动通过并同步群通知。';
      leftCard.append(none);
    } else {
      for (const item of overview.pending_approvals.slice(0, 12)) {
        const card = document.createElement('div');
        card.className = 'prism-council-msg';
        const top = document.createElement('div');
        top.className = 'prism-council-msg-head';
        const t = document.createElement('strong');
        t.textContent = `${item.title} (${item.risk_level})`;
        const b = document.createElement('span');
        b.className = 'prism-council-badge';
        b.textContent = item.requires_super_admin ? '需最高管理员' : '待批复';
        top.append(t, b);
        const resText = document.createElement('small');
        resText.textContent = `${item.action} · ${item.resource}`;
        card.append(top, resText);

        if (overview.me?.role_kind === 'super_admin' || (overview.me?.role_kind === 'platform_admin' && !item.requires_super_admin)) {
          const btns = document.createElement('div');
          btns.className = 'prism-ed-finding-actions';
          const okBtn = document.createElement('button');
          okBtn.type = 'button';
          okBtn.className = 'primary';
          okBtn.textContent = '批复通过';
          okBtn.addEventListener('click', () => void decideItem(item.id, true));
          const noBtn = document.createElement('button');
          noBtn.type = 'button';
          noBtn.textContent = '驳回';
          noBtn.addEventListener('click', () => void decideItem(item.id, false));
          btns.append(okBtn, noBtn);
          card.append(btns);
        }
        leftCard.append(card);
      }
    }

    // Auto-Approved Super Admin Feed
    if (overview.recent_auto_approved?.length) {
      const autoTitle = document.createElement('h3');
      autoTitle.textContent = '最高管理员自动通过审计';
      leftCard.append(autoTitle);
      for (const item of overview.recent_auto_approved.slice(0, 5)) {
        const card = document.createElement('div');
        card.className = 'prism-council-msg is-auto';
        const headRow = document.createElement('div');
        headRow.className = 'prism-council-msg-head';
        const t = document.createElement('strong');
        t.textContent = item.title;
        const badge = document.createElement('span');
        badge.className = 'prism-council-badge is-auto';
        badge.textContent = '超管自动通过';
        headRow.append(t, badge);
        card.append(headRow);
        leftCard.append(card);
      }
    }

    // Right Card: Live Chat Stream
    const rightCard = document.createElement('section');
    rightCard.className = 'prism-panel-card';
    const chatTitle = document.createElement('h3');
    chatTitle.textContent = '协同群实时沟通与提醒流';
    const feed = document.createElement('div');
    feed.className = 'prism-council-feed';
    for (const msg of (overview.messages || [])) {
      const box = document.createElement('div');
      box.className = 'prism-council-msg';
      if (msg.message_kind === 'approval_auto_approved') box.classList.add('is-auto');
      if (msg.message_kind === 'approval_nudge') box.classList.add('is-nudge');
      const mHead = document.createElement('div');
      mHead.className = 'prism-council-msg-head';
      const who = document.createElement('strong');
      who.textContent = msg.sender_butler_name;
      const badge = document.createElement('span');
      badge.className = 'prism-council-badge';
      badge.textContent = msg.message_kind;
      mHead.append(who, badge);
      const body = document.createElement('p');
      body.textContent = msg.content;
      box.append(mHead, body);
      feed.append(box);
    }

    const composer = document.createElement('form');
    composer.className = 'prism-council-composer';
    const msgInput = document.createElement('input');
    msgInput.id = 'council-msg-input';
    msgInput.type = 'text';
    msgInput.placeholder = '以我的小菱身份发送协同提醒或指令（支持 @成员）…';
    const sendBtn = document.createElement('button');
    sendBtn.type = 'submit';
    sendBtn.className = 'primary';
    sendBtn.textContent = '发送至协同群';
    composer.append(msgInput, sendBtn);
    composer.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = msgInput.value.trim();
      if (!text) return;
      sendBtn.disabled = true;
      try {
        await invokeTauri('workspace_butler_council', {
          scope: scopeNow(),
          action: 'send_message',
          payload: { content: text, mentions: [...selectedMentions] },
        });
        msgInput.value = '';
        selectedMentions.clear();
        await refresh();
      } catch (err) {
        root.prismUX?.toast?.(typeof err === 'string' ? err : '发送失败', 'warn');
      } finally {
        sendBtn.disabled = false;
      }
    });

    rightCard.append(chatTitle, feed, composer);
    split.append(leftCard, rightCard);
    stage.append(split);

    // Dynamic Server Ops Console (Admin / Super Admin only)
    const ops = lastOps || overview.ops_summary;
    if (ops?.available) {
      const opsCard = document.createElement('section');
      opsCard.className = 'prism-panel-card';
      const opsHead = document.createElement('div');
      opsHead.className = 'prism-council-msg-head';
      const opsTitle = document.createElement('h3');
      opsTitle.textContent = ops.can_execute_ops
        ? '动态服务器运维控制面（最高管理员可执行白名单动作并广播群回执）'
        : '动态服务器运维态势（只读观察 · 变更需超管执行）';
      const opsDiag = document.createElement('button');
      opsDiag.type = 'button';
      opsDiag.textContent = '让小菱诊断运维日志';
      opsDiag.addEventListener('click', () => {
        const panel = document.getElementById('assistant-chat-panel');
        if (panel?.hidden) document.getElementById('workspace-chat')?.click();
        const latest = (ops.recent_executions || []).slice(0, 4).map((e) => `${e.action}:${e.status}(${e.duration_ms || 0}ms)`).join('；');
        root.dispatchEvent(new CustomEvent('prism:open-report-question', {
          detail: { text: `请分析当前服务器动态运维状态与最近执行轨迹：${latest || '暂无执行记录'}` },
        }));
      });
      opsHead.append(opsTitle, opsDiag);

      const opsGrid = document.createElement('div');
      opsGrid.className = 'prism-ops-grid';
      for (const cap of (ops.capabilities || []).slice(0, 12)) {
        const item = document.createElement('div');
        item.className = 'prism-ops-item';
        const nm = document.createElement('strong');
        nm.textContent = cap.action;
        const meta = document.createElement('small');
        meta.textContent = `风险 ${cap.risk_level} · ${cap.read_only ? '只读检查' : '状态变更'}`;
        item.append(nm, meta);
        if (ops.can_execute_ops) {
          const runBtn = document.createElement('button');
          runBtn.type = 'button';
          runBtn.className = cap.read_only ? '' : 'primary';
          runBtn.textContent = cap.read_only ? '执行检查' : '执行变更';
          runBtn.addEventListener('click', () => void executeOps(cap.action, cap.read_only));
          item.append(runBtn);
        }
        opsGrid.append(item);
      }
      opsCard.append(opsHead, opsGrid);

      if (lastExecOutput) {
        const pre = document.createElement('pre');
        pre.className = 'prism-ops-output';
        pre.textContent = lastExecOutput;
        opsCard.append(pre);
      }
      stage.append(opsCard);
    }
  }

  async function doNudge() {
    const scope = scopeNow();
    if (!scope) return;
    try {
      await invokeTauri('workspace_butler_council', {
        scope,
        action: 'nudge_pending',
        payload: {},
      });
      root.prismUX?.hud?.('sparkles', '已在小菱协同群发出催办提醒');
      await refresh();
    } catch (err) {
      root.prismUX?.toast?.(typeof err === 'string' ? err : '催办失败', 'warn');
    }
  }

  async function decideItem(approvalId, approve) {
    const scope = scopeNow();
    if (!scope) return;
    try {
      await invokeTauri('workspace_butler_council', {
        scope,
        action: 'decide',
        payload: { approval_id: approvalId, approve, note: approve ? '协同群批复通过' : '协同群驳回' },
      });
      root.prismUX?.hud?.('check', approve ? '已批复通过' : '已驳回申请');
      await refresh();
    } catch (err) {
      root.prismUX?.toast?.(typeof err === 'string' ? err : '批复失败', 'warn');
    }
  }

  async function executeOps(action, readOnly) {
    const scope = scopeNow();
    if (!scope) return;
    if (!readOnly && invokeTauri) {
      const ok = await invokeTauri('workspace_confirm_dialog', {
        title: '确认执行动态运维指令',
        message: `即将在宿主机白名单执行运维动作 ${action}，执行回执会自动同步到小菱协同群。确认继续？`,
        okLabel: '执行',
        cancelLabel: '取消',
        destructive: true,
      });
      if (!ok) return;
    }
    try {
      const res = await invokeTauri('workspace_dynamic_ops', {
        scope,
        action: 'execute',
        payload: { action, params: {} },
      });
      lastExecOutput = JSON.stringify(res, null, 2);
      root.prismUX?.hud?.('terminal', `运维动作 ${action} 执行完成`);
      await refresh();
    } catch (err) {
      lastExecOutput = typeof err === 'string' ? err : '运维执行失败';
      root.prismUX?.toast?.(lastExecOutput, 'warn');
      render();
    }
  }

  async function refresh() {
    const scope = scopeNow();
    if (!scope || !invokeTauri) return null;
    loading = true;
    render();
    try {
      lastOverview = await invokeTauri('workspace_butler_council', {
        scope,
        action: 'overview',
        payload: { limit: 80 },
      });
      writeTraySnapshot(lastOverview);
      if (lastOverview?.ops_summary?.available) {
        lastOps = await invokeTauri('workspace_dynamic_ops', {
          scope,
          action: 'summary',
          payload: null,
        }).catch(() => lastOverview.ops_summary);
      }
      return lastOverview;
    } catch {
      return null;
    } finally {
      loading = false;
      render();
    }
  }

  function openStage() {
    root.prismPageHost?.closeAllPages?.();
    const empty = document.getElementById('workspace-empty');
    const roleHome = document.getElementById('role-home');
    const ws = document.getElementById('workspace');
    if (empty) empty.hidden = true;
    if (roleHome) roleHome.hidden = true;
    if (ws) ws.hidden = true;
    stage.hidden = false;
    void refresh();
  }

  function hideStage() {
    stage.hidden = true;
  }

  root.prismCouncil = Object.freeze({
    openStage,
    hideStage,
    refresh,
    getOverview: () => lastOverview,
  });
})(typeof window !== 'undefined' ? window : globalThis);
