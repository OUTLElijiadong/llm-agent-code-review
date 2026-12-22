((root) => {
  'use strict';

  const stage = document.getElementById('prism-admin-stage');
  if (!stage) return;

  const DRAFT_KEY = 'prism.native.councilDraft';
  const KIND_LABELS = {
    chat: '协同对话',
    approval_remind: '审批催办',
    approval_created: '新待审',
    approval_decided: '已批复',
    auto_approved: '超管自动通过',
    ops_notice: '运维回执',
  };
  const RISK_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

  let lastOverview = null;
  let lastOps = null;
  let lastExecOutput = '';
  let lastError = '';
  let loading = false;
  let lastSyncText = '';
  let autoSync = true;
  let decidingId = null;
  let executingAction = '';
  let paramCap = null;
  let paramMode = 'execute';
  let paramValues = {};
  let paramReason = '';
  let asyncPollTimer = 0;
  let lastHeartbeatAt = 0;

  // Persistent UI states preserved across re-renders & refreshes
  const selectedMentions = new Set();
  let kindFilter = 'all';
  let channelFilter = 'all';
  let targetEnterpriseId = null;
  let searchTerm = '';
  let opsCategory = 'all';
  let opsSearch = '';
  let deferredRefresh = false;
  let isNearBottom = true;
  let unreadCount = 0;
  let bgUnreadCount = 0;
  let prevLatestMsgId = 0;
  let pollTimer = 0;
  let sseConnected = false;
  let streamActive = false;
  let streamForbidden = false;
  let streamRetryTimer = 0;
  let streamRetryDelayMs = 2000;
  let sseDebounceTimer = 0;

  function syncNavUnreadBadge() {
    for (const btn of document.querySelectorAll('button[data-nav-key="butler-council"]')) {
      let badge = btn.querySelector('.prism-nav-unread-badge');
      if (bgUnreadCount > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'prism-nav-unread-badge';
          btn.append(badge);
        }
        badge.textContent = bgUnreadCount > 99 ? '99+' : String(bgUnreadCount);
      } else if (badge) {
        badge.remove();
      }
    }
  }

  function scopeNow() {
    return root.prismAccount?.scope?.() || '';
  }

  function invokeTauri(cmd, args) {
    return root.__TAURI__?.core?.invoke?.(cmd, args);
  }

  function readDraft() {
    try { return root.sessionStorage?.getItem(DRAFT_KEY) || ''; } catch { return ''; }
  }

  function writeDraft(val) {
    try {
      if (val) root.sessionStorage?.setItem(DRAFT_KEY, val);
      else root.sessionStorage?.removeItem(DRAFT_KEY);
    } catch { /* ignore */ }
  }

  function formatClock(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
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
    svg.setAttribute('viewBox', '0 0 540 200');
    svg.setAttribute('class', 'prism-council-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '小菱多管理员协同群拓扑图');

    const cx = 270;
    const cy = 98;
    const list = Array.isArray(participants) ? participants.slice(0, 10) : [];
    const count = Math.max(1, list.length);

    list.forEach((node, idx) => {
      const angle = ((idx / count) * Math.PI * 2) - Math.PI / 2;
      const rx = 185;
      const ry = 64;
      const nx = Math.round(cx + Math.cos(angle) * rx);
      const ny = Math.round(cy + Math.sin(angle) * ry);

      const path = document.createElementNS(svgNs, 'path');
      const ctrlX = Math.round((cx + nx) / 2);
      const ctrlY = Math.round((cy + ny) / 2 - 12);
      path.setAttribute('d', `M ${cx} ${cy} Q ${ctrlX} ${ctrlY} ${nx} ${ny}`);
      path.setAttribute('class', 'prism-council-arc');
      svg.append(path);

      const g = document.createElementNS(svgNs, 'g');
      const circle = document.createElementNS(svgNs, 'circle');
      circle.setAttribute('cx', String(nx));
      circle.setAttribute('cy', String(ny));
      circle.setAttribute('r', node.role_kind === 'super_admin' ? '18' : '15');
      circle.setAttribute('fill', node.role_kind === 'super_admin' ? '#2563eb' : node.role_kind === 'platform_admin' ? '#0ea5e9' : '#10b981');
      circle.setAttribute('stroke', '#ffffff');
      circle.setAttribute('stroke-width', '2');

      const txt = document.createElementNS(svgNs, 'text');
      txt.setAttribute('x', String(nx));
      txt.setAttribute('y', String(ny + 30));
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('font-size', '13');
      txt.setAttribute('font-weight', '600');
      txt.setAttribute('fill', 'currentColor');
      txt.textContent = String(node.owner_name || node.butler_name || '').slice(0, 10);
      g.append(circle, txt);
      svg.append(g);
    });

    const hub = document.createElementNS(svgNs, 'circle');
    hub.setAttribute('cx', String(cx));
    hub.setAttribute('cy', String(cy));
    hub.setAttribute('r', '28');
    hub.setAttribute('fill', '#1d4ed8');
    hub.setAttribute('stroke', '#93c5fd');
    hub.setAttribute('stroke-width', '3');
    const hubText = document.createElementNS(svgNs, 'text');
    hubText.setAttribute('x', String(cx));
    hubText.setAttribute('y', String(cy + 4.5));
    hubText.setAttribute('text-anchor', 'middle');
    hubText.setAttribute('font-size', '12.5');
    hubText.setAttribute('font-weight', '700');
    hubText.setAttribute('fill', '#ffffff');
    hubText.textContent = '小菱中枢';
    svg.append(hub, hubText);
    return svg;
  }

  function render() {
    const prevDraft = stage.querySelector('#council-msg-input')?.value;
    if (typeof prevDraft === 'string') writeDraft(prevDraft);

    stage.replaceChildren();
    const overview = lastOverview;
    const isAdmin = document.body.classList.contains('prism-role-admin');
    stage.dataset.mode = isAdmin ? 'platform-admin' : 'enterprise-council';

    const header = document.createElement('div');
    header.className = 'prism-stage-header';
    const titleBox = document.createElement('div');
    const h2Wrap = document.createElement('div');
    h2Wrap.style.display = 'flex';
    h2Wrap.style.alignItems = 'center';
    h2Wrap.style.gap = '8px';
    h2Wrap.style.flexWrap = 'wrap';
    const h2 = document.createElement('h2');
    h2.textContent = isAdmin ? '管理数据全景 · 小菱协同与动态运维指挥台' : '企业小菱协同群';
    const livePill = document.createElement('span');
    livePill.className = `prism-council-live-pill${sseConnected ? ' is-live' : ''}`;
    livePill.textContent = sseConnected ? '● 实时 SSE' : '○ 轮询同步';
    h2Wrap.append(h2, livePill);
    const sub = document.createElement('p');
    sub.className = 'status';
    if (overview?.me) {
      sub.textContent = `${overview.me.butler_name} · ${overview.me.auto_approve_privilege ? '最高管理员（受保护审批自动通过）' : '实时协同节点在线'}${lastSyncText ? ` · 上次同步 ${lastSyncText}` : ''}`;
    } else {
      sub.textContent = loading ? '正在同步小菱协同群数据…' : '连接主站协同频道以查看在线节点与审批流';
    }
    titleBox.append(h2Wrap, sub);

    const headBtns = document.createElement('div');
    headBtns.className = 'prism-ed-finding-actions';

    const wakeButlerBtn = document.createElement('button');
    wakeButlerBtn.type = 'button';
    wakeButlerBtn.textContent = isAdmin ? '唤醒小菱运维管家 (⌘J)' : '唤醒我的小菱 (⌘J)';
    wakeButlerBtn.addEventListener('click', () => {
      const panel = document.getElementById('assistant-chat-panel');
      if (panel?.hidden) document.getElementById('workspace-chat')?.click();
      else document.getElementById('assistant-chat-input')?.focus();
    });

    const syncToggle = document.createElement('button');
    syncToggle.type = 'button';
    syncToggle.textContent = autoSync ? '自动同步：开' : '自动同步：关';
    syncToggle.addEventListener('click', () => {
      autoSync = !autoSync;
      render();
    });

    const pendingCount = Array.isArray(overview?.pending_approvals) ? overview.pending_approvals.length : 0;
    const nudgeBtn = document.createElement('button');
    nudgeBtn.type = 'button';
    if (overview && pendingCount === 0) {
      nudgeBtn.textContent = '当前无待审';
      nudgeBtn.disabled = true;
    } else {
      nudgeBtn.className = 'primary';
      nudgeBtn.textContent = pendingCount > 0 ? `一键催办待审 (${pendingCount})` : '一键催办待审';
      nudgeBtn.disabled = !overview;
    }
    nudgeBtn.addEventListener('click', () => void doNudge());

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.textContent = loading ? '同步中…' : '刷新全景';
    refreshBtn.disabled = loading;
    refreshBtn.addEventListener('click', () => void refresh(false));

    headBtns.append(wakeButlerBtn, syncToggle, nudgeBtn, refreshBtn);
    if (isAdmin) {
      const panoramaBtn = document.createElement('button');
      panoramaBtn.type = 'button';
      panoramaBtn.textContent = '详细指标大屏';
      panoramaBtn.addEventListener('click', () => root.prismDashboards?.openAdminCommandCenter?.(panoramaBtn));
      headBtns.append(panoramaBtn);
    }
    header.append(titleBox, headBtns);
    stage.append(header);

    if (lastError && !overview) {
      const errCard = document.createElement('section');
      errCard.className = 'prism-panel-card';
      const p = document.createElement('p');
      p.className = 'error';
      p.textContent = lastError;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'primary';
      retry.textContent = '重新加载协同群';
      retry.addEventListener('click', () => void refresh(false));
      errCard.append(p, retry);
      stage.append(errCard);
      return;
    }

    if (!overview) return;

    const pendingList = Array.isArray(overview?.pending_approvals) ? overview.pending_approvals : [];
    const pendingSorted = [...pendingList].sort((a, b) => {
      const ra = RISK_ORDER[String(a.risk_level || '').toLowerCase()] ?? 9;
      const rb = RISK_ORDER[String(b.risk_level || '').toLowerCase()] ?? 9;
      return ra - rb;
    });

    const onlineCount = (overview.participants || []).filter((p) => p.online).length;
    const kpiGrid = document.createElement('div');
    kpiGrid.className = 'prism-kpi-grid';
    const kpis = [
      { label: '在线协同小菱', value: `${onlineCount} / ${overview.participants?.length || 0}` },
      { label: '待处理审批单', value: String(pendingSorted.length) },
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

    const split = document.createElement('div');
    split.className = 'prism-council-split';

    const leftCard = document.createElement('section');
    leftCard.className = 'prism-panel-card';
    const topoTitle = document.createElement('h3');
    topoTitle.textContent = '小菱协同拓扑（点击节点 @ / 取消 @）';
    const topoWrap = document.createElement('div');
    topoWrap.className = 'prism-council-topology-wrap';
    topoWrap.append(buildTopologySvg(overview.participants));

    const chips = document.createElement('div');
    chips.className = 'prism-roster-chips';
    for (const p of (overview.participants || [])) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'prism-roster-chip';
      if (p.role_kind === 'super_admin') chip.classList.add('is-super');
      const isSelected = selectedMentions.has(p.butler_key);
      chip.setAttribute('aria-pressed', String(isSelected));
      const dot = document.createElement('span');
      dot.className = `prism-online-dot${p.online ? ' is-online' : ''}`;
      const labelSpan = document.createElement('span');
      labelSpan.textContent = isSelected ? `✓ ${p.butler_name}` : p.butler_name;
      chip.append(dot, labelSpan);
      chip.addEventListener('click', () => {
        const inp = stage.querySelector('#council-msg-input');
        const mentionName = p.butler_name || p.owner_name;
        const tag = `@${mentionName}`;
        if (selectedMentions.has(p.butler_key)) {
          selectedMentions.delete(p.butler_key);
          if (inp) {
            inp.value = inp.value.replace(tag, '').replace(/\s{2,}/g, ' ').trimStart();
            writeDraft(inp.value);
          }
        } else {
          selectedMentions.add(p.butler_key);
          if (inp && !inp.value.includes(tag)) {
            inp.value = `${inp.value ? `${inp.value} ` : ''}${tag} `.trimStart();
            writeDraft(inp.value);
          }
        }
        render();
        stage.querySelector('#council-msg-input')?.focus();
      });
      chips.append(chip);
    }
    leftCard.append(topoTitle, topoWrap, chips);

    const apprHead = document.createElement('h3');
    apprHead.textContent = `可见审批队列 (${pendingSorted.length})`;
    leftCard.append(apprHead);
    if (!pendingSorted.length) {
      const none = document.createElement('p');
      none.className = 'status';
      none.textContent = '当前没有待批复事项；最高管理员发起或批复的事项将自动通过并同步群通知。';
      leftCard.append(none);
    } else {
      for (const item of pendingSorted.slice(0, 12)) {
        const card = document.createElement('div');
        card.className = `prism-council-msg risk-${String(item.risk_level || 'medium').toLowerCase()}`;
        const top = document.createElement('div');
        top.className = 'prism-council-msg-head';
        const t = document.createElement('strong');
        const riskLbl = item.risk_level || item.risk || 'medium';
        t.textContent = `${item.title || '待批复事项'} (${riskLbl})`;
        const b = document.createElement('span');
        b.className = 'prism-council-badge';
        b.textContent = item.requires_super_admin ? '需最高管理员' : '待批复';
        top.append(t, b);
        const resText = document.createElement('small');
        resText.textContent = [item.action || item.requester || '', item.resource || item.status || ''].filter(Boolean).join(' · ') || '待处理';
        card.append(top, resText);

        const canDecide = typeof item.can_decide === 'boolean'
          ? item.can_decide
          : (overview.me?.role_kind === 'super_admin' || (overview.me?.role_kind === 'platform_admin' && !item.requires_super_admin));
        if (canDecide) {
          const btns = document.createElement('div');
          btns.className = 'prism-ed-finding-actions';
          const busy = decidingId === item.id;
          const okBtn = document.createElement('button');
          okBtn.type = 'button';
          okBtn.className = 'primary';
          okBtn.textContent = busy ? '处理中…' : '批复通过';
          okBtn.disabled = decidingId !== null;
          okBtn.addEventListener('click', () => void decideItem(item, true));
          const noBtn = document.createElement('button');
          noBtn.type = 'button';
          noBtn.textContent = '驳回';
          noBtn.disabled = decidingId !== null;
          noBtn.addEventListener('click', () => void decideItem(item, false));
          btns.append(okBtn, noBtn);
          card.append(btns);
        } else if (String(item.approval_domain || '').startsWith('enterprise_')) {
          const btns = document.createElement('div');
          btns.className = 'prism-ed-finding-actions';
          const openEnt = document.createElement('button');
          openEnt.type = 'button';
          openEnt.textContent = '前往企业空间处理';
          openEnt.addEventListener('click', () => {
            root.prismDashboards?.openRolePage?.(item.route || '/enterprise', openEnt);
          });
          btns.append(openEnt);
          card.append(btns);
        }
        leftCard.append(card);
      }
    }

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

    const rightCard = document.createElement('section');
    rightCard.className = 'prism-panel-card';
    const chatHead = document.createElement('div');
    chatHead.className = 'prism-council-msg-head';
    const chatTitle = document.createElement('h3');
    chatTitle.textContent = '协同群实时沟通与提醒流';

    const isPendingTicketMessage = (msg) => {
      const opsPending = Boolean(msg?.meta?.ops_request && msg.meta.ops_request.status === 'pending' && msg.meta.ops_request.action);
      const escPending = msg?.meta?.type === 'permission_escalation' && String(msg.meta?.status || 'pending') === 'pending';
      return opsPending || escPending;
    };
    const filterButtons = new Map();
    function syncFilterLabels() {
      const pendingTicketCount = (overview.messages || []).filter(isPendingTicketMessage).length;
      const ticketBtn = filterButtons.get('pending_tickets');
      if (ticketBtn) {
        ticketBtn.textContent = pendingTicketCount ? `待处理工单 (${pendingTicketCount})` : '待处理工单';
      }
      for (const [k, btn] of filterButtons.entries()) {
        btn.setAttribute('aria-pressed', String(kindFilter === k));
      }
    }

    const filterRow = document.createElement('div');
    filterRow.className = 'prism-council-filters';
    const pendingTicketCount = (overview.messages || []).filter(isPendingTicketMessage).length;
    const FILTER_SPECS = [
      ['all', '全部'],
      ['pending_tickets', pendingTicketCount ? `待处理工单 (${pendingTicketCount})` : '待处理工单'],
      ['approvals', '审批'],
      ...(overview.ops_summary?.available ? [['ops', '运维']] : []),
      ['chat', '对话'],
    ];
    for (const [k, label] of FILTER_SPECS) {
      const fb = document.createElement('button');
      fb.type = 'button';
      fb.className = 'prism-omnibar-mode-btn';
      fb.setAttribute('aria-pressed', String(kindFilter === k));
      fb.textContent = label;
      fb.addEventListener('click', () => {
        kindFilter = k;
        syncFilterLabels();
        paintFeed();
      });
      filterButtons.set(k, fb);
      filterRow.append(fb);
    }
    chatHead.append(chatTitle, filterRow);

    let channelBar = null;
    if (Array.isArray(overview.channels) && overview.channels.length > 1) {
      channelBar = document.createElement('div');
      channelBar.className = 'prism-council-channel-bar';
      for (const ch of overview.channels) {
        const cb = document.createElement('button');
        cb.type = 'button';
        cb.className = 'prism-omnibar-mode-btn';
        cb.setAttribute('aria-pressed', String(channelFilter === ch.key));
        cb.textContent = ch.label;
        cb.addEventListener('click', () => {
          if (channelFilter === ch.key) return;
          channelFilter = ch.key;
          prevLatestMsgId = 0;
          unreadCount = 0;
          void refresh(false);
        });
        channelBar.append(cb);
      }
    }

    const feedWrap = document.createElement('div');
    feedWrap.className = 'prism-council-feed-wrap';
    const feed = document.createElement('div');
    feed.className = 'prism-council-feed';

    function paintFeed() {
      syncFilterLabels();
      feed.replaceChildren();
      const visibleMessages = (overview.messages || []).filter((msg) => {
        if (kindFilter === 'pending_tickets' && !isPendingTicketMessage(msg)) return false;
        if (kindFilter === 'approvals' && !['approval_remind', 'approval_created', 'approval_decided', 'auto_approved'].includes(msg.message_kind)) return false;
        if (kindFilter === 'ops' && msg.message_kind !== 'ops_notice') return false;
        if (kindFilter === 'chat' && msg.message_kind !== 'chat') return false;
        if (!searchTerm.trim()) return true;
        const q = searchTerm.trim().toLowerCase();
        return String(msg.content || '').toLowerCase().includes(q) || String(msg.sender_butler_name || '').toLowerCase().includes(q);
      });

      if (!visibleMessages.length) {
        const emptyMsg = document.createElement('p');
        emptyMsg.className = 'status';
        emptyMsg.textContent = '暂无匹配的协同群消息。';
        feed.append(emptyMsg);
      }

      for (const msg of visibleMessages) {
        const box = document.createElement('div');
        box.className = 'prism-council-msg';
        if (msg.message_kind === 'auto_approved') box.classList.add('is-auto');
        if (msg.message_kind === 'approval_remind') box.classList.add('is-nudge');
        const mHead = document.createElement('div');
        mHead.className = 'prism-council-msg-head';
        const who = document.createElement('button');
        who.type = 'button';
        who.className = 'prism-council-sender-btn';
        who.title = '点击 @ 该协同成员';
        who.textContent = `${msg.sender_butler_name || msg.sender || '协同小菱'} ${formatClock(msg.create_time || msg.created_at)}`;
        who.addEventListener('click', () => {
          const participants = overview.participants || [];
          const match = participants.find(
            (p) => p.butler_key === msg.sender_butler_key || p.butler_name === msg.sender_butler_name,
          );
          const inp = document.getElementById('council-msg-input');
          const butlerName = (match && (match.butler_name || match.owner_name)) || msg.sender_butler_name;
          const key = match ? match.butler_key : '';
          if (key) selectedMentions.add(key);
          const cur = String(inp?.value ?? readDraft());
          const tag = `@${butlerName}`;
          const nextVal = cur.includes(tag)
            ? cur
            : `${cur}${cur && !cur.endsWith(' ') ? ' ' : ''}${tag} `;
          writeDraft(nextVal);
          if (inp) {
            inp.value = nextVal;
            inp.focus();
          }
        });
        const badgeGroup = document.createElement('div');
        badgeGroup.className = 'prism-council-badge-group';
        if (msg.channel_label) {
          const chBadge = document.createElement('span');
          chBadge.className = 'prism-council-badge is-channel';
          chBadge.textContent = msg.channel_label;
          badgeGroup.append(chBadge);
        }
        const badge = document.createElement('span');
        badge.className = 'prism-council-badge';
        if (msg.message_kind === 'auto_approved') badge.classList.add('is-auto');
        badge.textContent = KIND_LABELS[msg.message_kind] || msg.message_kind;
        badgeGroup.append(badge);
        mHead.append(who, badgeGroup);
        const body = document.createElement('p');
        body.textContent = msg.content;
        box.append(mHead, body);
        const opsReq = msg.meta?.ops_request;
        if (overview.ops_summary?.can_execute_ops && opsReq && opsReq.status === 'pending' && opsReq.action) {
          const reqRow = document.createElement('div');
          reqRow.className = 'prism-ed-finding-actions';
          const approveOps = document.createElement('button');
          approveOps.type = 'button';
          approveOps.className = 'primary';
          approveOps.textContent = executingAction === opsReq.action ? '执行中…' : '批准并执行此运维工单';
          approveOps.disabled = Boolean(executingAction);
          approveOps.addEventListener('click', () => {
            void executeOps(opsReq.action, false, opsReq.params || {}, {
              riskLevel: opsReq.risk_level || 'high',
              requestMessageId: msg.id,
            });
          });
          reqRow.append(approveOps);
          box.append(reqRow);
        }
        if (msg.meta?.type === 'permission_escalation') {
          const escStatus = String(msg.meta?.status || 'pending');
          const perm = String(msg.meta?.permission || '');
          const canResolve = escStatus === 'pending' && (
            perm.startsWith('server_ops')
              ? overview.me?.role_kind === 'super_admin'
              : ['super_admin', 'platform_admin', 'enterprise_admin'].includes(overview.me?.role_kind)
          );
          const escRow = document.createElement('div');
          escRow.className = 'prism-ed-finding-actions';
          if (canResolve) {
            const noteInput = document.createElement('input');
            noteInput.type = 'text';
            noteInput.className = 'prism-council-note-input';
            noteInput.maxLength = 240;
            noteInput.placeholder = '填写说明/替代指引（可选）';
            noteInput.disabled = decidingId === msg.id;
            noteInput.addEventListener('blur', () => {
              if (deferredRefresh) {
                deferredRefresh = false;
                void refresh(true);
              }
            });
            const okBtn = document.createElement('button');
            okBtn.type = 'button';
            okBtn.className = 'primary';
            okBtn.textContent = decidingId === msg.id ? '处理中…' : '标记已协助处理';
            okBtn.disabled = decidingId === msg.id;
            okBtn.addEventListener('click', () => void resolveEscalation(msg.id, 'resolved', noteInput.value.trim()));
            const rejBtn = document.createElement('button');
            rejBtn.type = 'button';
            rejBtn.textContent = '暂不放行';
            rejBtn.disabled = decidingId === msg.id;
            rejBtn.addEventListener('click', () => void resolveEscalation(msg.id, 'rejected', noteInput.value.trim()));
            escRow.append(noteInput, okBtn, rejBtn);
          } else if (escStatus !== 'pending') {
            const tag = document.createElement('span');
            tag.className = `prism-council-badge${escStatus === 'resolved' ? ' is-auto' : ''}`;
            const resolver = msg.meta?.resolved_by_name ? ` · ${msg.meta.resolved_by_name}` : '';
            tag.textContent = `${escStatus === 'resolved' ? '已协助处理' : '暂不放行'}${resolver}`;
            escRow.append(tag);
          }
          if (escRow.childElementCount > 0) box.append(escRow);
        }
        feed.append(box);
      }

      feedWrap.querySelector('.prism-council-jump-new')?.remove();
      if (unreadCount > 0) {
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'prism-council-jump-new';
        jumpBtn.textContent = `↓ ${unreadCount} 条新动态`;
        jumpBtn.addEventListener('click', () => {
          unreadCount = 0;
          feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' });
          jumpBtn.remove();
        });
        feedWrap.append(jumpBtn);
      }
      if (isNearBottom) {
        feed.scrollTop = feed.scrollHeight;
      }
    }

    feedWrap._paintFeed = paintFeed;

    const searchInp = document.createElement('input');
    searchInp.type = 'search';
    searchInp.className = 'prism-council-filter-input';
    searchInp.placeholder = '筛选消息或小菱发言者…';
    searchInp.value = searchTerm;
    searchInp.addEventListener('input', () => {
      searchTerm = searchInp.value;
      paintFeed();
    });

    feed.addEventListener('scroll', () => {
      isNearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 80;
      if (isNearBottom && unreadCount > 0) {
        unreadCount = 0;
        feedWrap.querySelector('.prism-council-jump-new')?.remove();
      }
    });
    feedWrap.append(feed);
    paintFeed();

    const composer = document.createElement('form');
    composer.className = 'prism-council-composer';
    const msgInput = document.createElement('input');
    msgInput.id = 'council-msg-input';
    msgInput.type = 'text';
    msgInput.maxLength = 2000;
    msgInput.value = readDraft();
    msgInput.placeholder = '以我的小菱身份发送协同指令（⌘/Ctrl+Enter 发送）…';
    msgInput.addEventListener('input', () => writeDraft(msgInput.value));
    msgInput.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        composer.requestSubmit?.();
      }
    });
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
          payload: {
            content: text,
            mentions: [...selectedMentions],
            ...(targetEnterpriseId ? { enterprise_id: targetEnterpriseId } : {}),
          },
        });
        msgInput.value = '';
        writeDraft('');
        selectedMentions.clear();
        isNearBottom = true;
        await refresh(true);
      } catch (err) {
        root.prismUX?.toast?.(typeof err === 'string' ? err : '发送失败', 'warn');
      } finally {
        sendBtn.disabled = false;
      }
    });

    if (channelBar) rightCard.append(chatHead, channelBar, searchInp, feedWrap, composer);
    else rightCard.append(chatHead, searchInp, feedWrap, composer);
    split.append(leftCard, rightCard);
    stage.append(split);

    if (isNearBottom) {
      feed.scrollTop = feed.scrollHeight;
    }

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

      const opsTools = document.createElement('div');
      opsTools.className = 'prism-council-filters';
      const OPS_CATS = [
        ['all', '全部'],
        ['health', '健康巡检'],
        ['audit', '日志审计'],
        ['maintenance', '配置维护'],
        ['recovery', '备份恢复'],
      ];
      for (const [ck, clabel] of OPS_CATS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'prism-omnibar-mode-btn';
        b.setAttribute('aria-pressed', String(opsCategory === ck));
        b.textContent = clabel;
        b.addEventListener('click', () => {
          opsCategory = ck;
          render();
        });
        opsTools.append(b);
      }

      const opsSearchInput = document.createElement('input');
      opsSearchInput.type = 'search';
      opsSearchInput.className = 'prism-ops-search';
      opsSearchInput.placeholder = '筛选运维动作、名称或说明…';
      opsSearchInput.value = opsSearch;
      opsTools.append(opsSearchInput);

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
      opsTools.append(opsDiag);
      opsHead.append(opsTitle, opsTools);
      opsCard.append(opsHead);

      if (Array.isArray(ops.health_snapshot) && ops.health_snapshot.length) {
        const hStrip = document.createElement('div');
        hStrip.className = 'prism-ops-health-strip';
        for (const hs of ops.health_snapshot) {
          const hChip = document.createElement('div');
          hChip.className = 'prism-ops-health-chip';
          const hDot = document.createElement('span');
          hDot.className = `prism-online-dot${hs.status === 'success' ? ' is-online' : ''}`;
          const hName = document.createElement('strong');
          hName.textContent = hs.label || hs.action;
          const hMeta = document.createElement('small');
          hMeta.textContent = `${hs.status}${hs.duration_ms != null ? ` · ${hs.duration_ms}ms` : ''}`;
          hChip.append(hDot, hName, hMeta);
          hStrip.append(hChip);
        }
        opsCard.append(hStrip);
      }

      if (paramCap) {
        const formBox = document.createElement('form');
        formBox.className = 'prism-ops-param-form';
        const fTitle = document.createElement('strong');
        fTitle.textContent = `${paramMode === 'request' ? '向超管申请运维' : '配置参数并执行'}：${paramCap.label || paramCap.action}`;
        formBox.append(fTitle);
        const schemaProps = paramCap.param_schema?.properties || {};
        const reqSet = new Set(paramCap.required_params || paramCap.param_schema?.required || []);
        for (const k of (paramCap.param_keys || [])) {
          const prop = schemaProps[k] || {};
          const isReq = reqSet.has(k);
          const lbl = document.createElement('label');
          lbl.textContent = `${k}${isReq ? ' *（必填）' : '（可选）'}`;
          let fieldEl;
          if (Array.isArray(prop.enum) && prop.enum.length) {
            fieldEl = document.createElement('select');
            fieldEl.className = 'prism-ops-param-input';
            const blank = document.createElement('option');
            blank.value = '';
            blank.textContent = isReq ? `请选择 ${k}` : `不指定（默认）`;
            fieldEl.append(blank);
            for (const optVal of prop.enum) {
              const opt = document.createElement('option');
              opt.value = String(optVal);
              opt.textContent = String(optVal);
              fieldEl.append(opt);
            }
            fieldEl.value = String(paramValues[k] ?? '');
            fieldEl.addEventListener('change', () => { paramValues[k] = fieldEl.value; });
          } else {
            fieldEl = document.createElement('input');
            fieldEl.type = prop.type === 'integer' ? 'number' : 'text';
            if (prop.type === 'integer') {
              fieldEl.step = '1';
              if (prop.minimum !== undefined) fieldEl.min = String(prop.minimum);
              if (prop.maximum !== undefined) fieldEl.max = String(prop.maximum);
            } else if (prop.maxLength !== undefined) {
              fieldEl.maxLength = Number(prop.maxLength);
            }
            fieldEl.className = 'prism-ops-param-input';
            fieldEl.placeholder = paramCap.param_hints?.[k] || `请输入 ${k}`;
            fieldEl.value = String(paramValues[k] ?? '');
            fieldEl.addEventListener('input', () => { paramValues[k] = fieldEl.value; });
          }
          formBox.append(lbl, fieldEl);
        }
        if (paramMode === 'request') {
          const rLbl = document.createElement('label');
          rLbl.textContent = '申请原因 / 工单说明（可选）';
          const rInp = document.createElement('input');
          rInp.type = 'text';
          rInp.maxLength = 400;
          rInp.className = 'prism-ops-param-input';
          rInp.placeholder = '例如：发现响应变慢，申请最高管理员协助排查或重启';
          rInp.value = paramReason;
          rInp.addEventListener('input', () => { paramReason = rInp.value; });
          formBox.append(rLbl, rInp);
        }
        const fActions = document.createElement('div');
        fActions.className = 'prism-ed-finding-actions';
        const runP = document.createElement('button');
        runP.type = 'submit';
        runP.className = 'primary';
        runP.textContent = executingAction ? '提交中…' : (paramMode === 'request' ? '提交运维申请' : '确认执行');
        runP.disabled = Boolean(executingAction);
        const cancelP = document.createElement('button');
        cancelP.type = 'button';
        cancelP.textContent = '取消';
        cancelP.addEventListener('click', () => {
          paramCap = null;
          render();
        });
        fActions.append(runP, cancelP);
        formBox.append(fActions);
        formBox.addEventListener('submit', (e) => {
          e.preventDefault();
          const cap = paramCap;
          const capProps = cap.param_schema?.properties || {};
          const capReq = new Set(cap.required_params || cap.param_schema?.required || []);
          const missing = (cap.param_keys || []).filter((key) => capReq.has(key) && !String(paramValues[key] ?? '').trim());
          if (missing.length) {
            root.prismUX?.toast?.(`请填写必填参数：${missing.join('、')}`, 'warn');
            return;
          }
          const cleaned = {};
          for (const [k, raw] of Object.entries(paramValues)) {
            const s = String(raw ?? '').trim();
            if (!s) continue;
            if (capProps[k]?.type === 'integer') {
              if (!/^[+-]?\d+$/.test(s)) {
                root.prismUX?.toast?.(`参数 ${k} 必须是整数`, 'warn');
                return;
              }
              cleaned[k] = Number.parseInt(s, 10);
            } else {
              cleaned[k] = s;
            }
          }
          if (paramMode === 'request') {
            void requestOps(cap.action, cleaned, paramReason);
          } else {
            void executeOps(cap.action, cap.read_only, cleaned, { riskLevel: cap.risk_level });
          }
        });
        opsCard.append(formBox);
      }

      const opsGrid = document.createElement('div');
      opsGrid.className = 'prism-ops-grid';
      function renderOpsGrid() {
        opsGrid.replaceChildren();
        const kw = opsSearch.trim().toLowerCase();
        const capList = (ops.capabilities || []).filter((c) => {
          if (opsCategory !== 'all' && c.category !== opsCategory) return false;
          if (!kw) return true;
          return `${c.label || ''} ${c.action || ''} ${c.description || ''}`.toLowerCase().includes(kw);
        });
        if (!capList.length) {
          const empty = document.createElement('p');
          empty.className = 'status';
          empty.textContent = '未找到匹配的运维能力。';
          opsGrid.append(empty);
          return;
        }
        for (const cap of capList.slice(0, 24)) {
          const item = document.createElement('div');
          item.className = 'prism-ops-item';
          const nm = document.createElement('strong');
          nm.textContent = cap.label || cap.action;
          const meta = document.createElement('small');
          meta.textContent = `${cap.description || cap.action} · 风险 ${cap.risk_level}${cap.async_execution ? ' · 异步' : ''}`;
          item.append(nm, meta);
          if (ops.can_execute_ops) {
            const hasParams = Array.isArray(cap.param_keys) && cap.param_keys.length > 0;
            const runBtn = document.createElement('button');
            runBtn.type = 'button';
            runBtn.className = cap.read_only ? '' : 'primary';
            runBtn.disabled = Boolean(executingAction);
            runBtn.textContent = executingAction === cap.action
              ? '执行中…'
              : (hasParams ? '配置参数执行' : (cap.read_only ? '执行检查' : '执行变更'));
            runBtn.addEventListener('click', () => {
              if (hasParams) {
                paramCap = cap;
                paramMode = 'execute';
                paramValues = {};
                render();
              } else {
                void executeOps(cap.action, cap.read_only, {}, { riskLevel: cap.risk_level });
              }
            });
            item.append(runBtn);
          } else if (ops.can_request_ops) {
            const reqBtn = document.createElement('button');
            reqBtn.type = 'button';
            reqBtn.disabled = Boolean(executingAction);
            reqBtn.textContent = '向超管申请执行';
            reqBtn.addEventListener('click', () => {
              paramCap = cap;
              paramMode = 'request';
              paramValues = {};
              paramReason = '';
              render();
            });
            item.append(reqBtn);
          }
          opsGrid.append(item);
        }
      }
      renderOpsGrid();
      opsSearchInput.addEventListener('input', () => {
        opsSearch = opsSearchInput.value;
        renderOpsGrid();
      });
      opsCard.append(opsGrid);

      if (lastExecOutput) {
        const outBar = document.createElement('div');
        outBar.className = 'prism-council-msg-head';
        const outLbl = document.createElement('strong');
        outLbl.textContent = '最近运维回执';
        const copyOut = document.createElement('button');
        copyOut.type = 'button';
        copyOut.textContent = '复制回执';
        copyOut.addEventListener('click', () => {
          void navigator.clipboard?.writeText?.(lastExecOutput);
          root.prismUX?.hud?.('copy', '已复制运维回执输出');
        });
        outBar.append(outLbl, copyOut);
        const pre = document.createElement('pre');
        pre.className = 'prism-ops-output';
        pre.textContent = lastExecOutput;
        opsCard.append(outBar, pre);
      }
      stage.append(opsCard);
    }
  }

  async function doNudge() {
    const scope = scopeNow();
    if (!scope) return;
    try {
      const res = await invokeTauri('workspace_butler_council', {
        scope,
        action: 'nudge_pending',
        payload: {},
      });
      const count = res?.pending_count ?? 0;
      root.prismUX?.hud?.('sparkles', count > 0 ? `已提醒 ${count} 项待审批` : '审批队列已清空');
      isNearBottom = true;
      await refresh(true);
    } catch (err) {
      root.prismUX?.toast?.(typeof err === 'string' ? err : '催办失败', 'warn');
    }
  }

  async function decideItem(item, approve) {
    const approvalId = typeof item === 'object' && item !== null ? item.id : item;
    const scope = scopeNow();
    if (!scope || decidingId !== null) return;
    decidingId = approvalId;
    render();
    try {
      await invokeTauri('workspace_butler_council', {
        scope,
        action: 'decide',
        payload: {
          approval_id: approvalId,
          approve,
          note: approve ? '协同群批复通过' : '协同群驳回',
          ...(item?.approval_domain ? { approval_domain: item.approval_domain } : {}),
          ...(item?.enterprise_id ? { enterprise_id: item.enterprise_id } : {}),
        },
      });
      root.prismUX?.hud?.('check', approve ? '已批复通过并记录审计' : '已驳回申请');
      await refresh(true);
    } catch (err) {
      root.prismUX?.toast?.(typeof err === 'string' ? err : '批复失败', 'warn');
    } finally {
      decidingId = null;
      render();
    }
  }

  async function resolveEscalation(messageId, resolution, note = '') {
    const scope = scopeNow();
    if (!scope || !invokeTauri) return;
    decidingId = messageId;
    render();
    try {
      await invokeTauri('workspace_butler_council', {
        scope,
        action: 'resolve_escalation',
        payload: { message_id: messageId, resolution, note: String(note || '').trim() },
      });
      root.prismUX?.hud?.('check', resolution === 'resolved' ? '已标记为已协助处理' : '已标记为暂不放行');
      await refresh(true);
    } catch (err) {
      root.prismUX?.toast?.(typeof err === 'string' ? err : '工单处置失败', 'warn');
    } finally {
      decidingId = null;
      render();
    }
  }

  function startAsyncStatusPoll(requestId, action) {
    if (asyncPollTimer) root.clearInterval(asyncPollTimer);
    let attempts = 0;
    asyncPollTimer = root.setInterval(async () => {
      attempts += 1;
      if (attempts > 45) {
        root.clearInterval(asyncPollTimer);
        asyncPollTimer = 0;
        return;
      }
      const scope = scopeNow();
      if (!scope || !invokeTauri) return;
      try {
        const detail = await invokeTauri('workspace_dynamic_ops', {
          scope,
          action: 'execution_status',
          payload: { request_id: requestId },
        });
        lastExecOutput = JSON.stringify(detail, null, 2);
        render();
        if (detail?.status && detail.status !== 'running') {
          root.clearInterval(asyncPollTimer);
          asyncPollTimer = 0;
          root.prismUX?.hud?.('terminal', `异步运维 ${action} 已完成（${detail.status}）`);
          await refresh(true);
        }
      } catch {
        // still queued/running
      }
    }, 4000);
  }

  async function requestOps(action, params = {}, reason = '') {
    const scope = scopeNow();
    if (!scope || !invokeTauri) return;
    executingAction = action;
    render();
    try {
      await invokeTauri('workspace_dynamic_ops', {
        scope,
        action: 'request',
        payload: { action, params, reason: String(reason || '').trim() },
      });
      paramCap = null;
      root.prismUX?.hud?.('sparkles', `已向最高管理员提交 ${action} 申请`);
      await refresh(true);
    } catch (err) {
      root.prismUX?.toast?.(typeof err === 'string' ? err : '运维申请提交失败', 'warn');
    } finally {
      executingAction = '';
      render();
    }
  }

  async function executeOps(action, readOnly, params = {}, opts = {}) {
    const scope = scopeNow();
    if (!scope) return;
    const isCritical = opts?.riskLevel === 'critical';
    if ((!readOnly || isCritical) && invokeTauri) {
      const ok = await invokeTauri('workspace_confirm_dialog', {
        title: isCritical ? '极高风险不可逆运维二次确认' : '确认执行动态运维指令',
        message: isCritical
          ? `动作「${action}」属于高危不可逆操作！执行结果会自动同步至协同群审计。确认立即执行？`
          : `即将在宿主机白名单执行运维动作 ${action}，执行回执会自动同步到小菱协同群。确认继续？`,
        okLabel: isCritical ? '确认高危执行' : '执行',
        cancelLabel: '取消',
        destructive: true,
      });
      if (!ok) return;
    }
    executingAction = action;
    render();
    try {
      const res = await invokeTauri('workspace_dynamic_ops', {
        scope,
        action: 'execute',
        payload: {
          action,
          params,
          ...(opts?.requestMessageId ? { request_message_id: opts.requestMessageId } : {}),
        },
      });
      lastExecOutput = JSON.stringify(res, null, 2);
      paramCap = null;
      if (res?.async_mode && res?.request_id) {
        root.prismUX?.hud?.('terminal', `异步运维 ${action} 已受理`);
        startAsyncStatusPoll(res.request_id, action);
      } else {
        root.prismUX?.hud?.('terminal', `运维动作 ${action} 执行完成`);
      }
      await refresh(true);
    } catch (err) {
      lastExecOutput = typeof err === 'string' ? err : '运维执行失败';
      root.prismUX?.toast?.(lastExecOutput, 'warn');
      render();
    } finally {
      executingAction = '';
      render();
    }
  }

  async function refresh(silent = false) {
    const scope = scopeNow();
    if (!scope || !invokeTauri) return null;
    if (!silent) {
      loading = true;
      lastError = '';
      render();
    }
    try {
      const data = await invokeTauri('workspace_butler_council', {
        scope,
        action: 'overview',
        payload: {
          limit: 100,
          ...(channelFilter !== 'all' ? { channel: channelFilter } : {}),
        },
      });
      if (channelFilter.startsWith('enterprise:')) {
        const eid = Number(channelFilter.split(':')[1]);
        targetEnterpriseId = Number.isInteger(eid) && eid > 0 ? eid : null;
      } else if (channelFilter === 'platform') {
        targetEnterpriseId = null;
      } else {
        targetEnterpriseId = data?.me?.enterprises?.[0]?.id ?? null;
      }
      const newestId = data?.latest_message_id ?? (data?.messages?.length ? data.messages[data.messages.length - 1].id : 0);
      if (prevLatestMsgId > 0 && newestId > prevLatestMsgId && !isNearBottom) {
        unreadCount += (data.messages || []).filter((m) => m.id > prevLatestMsgId).length;
      }
      prevLatestMsgId = Math.max(prevLatestMsgId, newestId);
      lastOverview = data;
      lastSyncText = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      writeTraySnapshot(lastOverview);
      if (lastOverview?.ops_summary?.available) {
        lastOps = await invokeTauri('workspace_dynamic_ops', {
          scope,
          action: 'summary',
          payload: null,
        }).catch(() => lastOverview.ops_summary);
      }
      return lastOverview;
    } catch (err) {
      if (!silent) {
        lastError = typeof err === 'string' ? err : '无法连接主站协同群，请检查网络后重试。';
      }
      return null;
    } finally {
      loading = false;
      render();
    }
  }

  function stopStream() {
    streamActive = false;
    sseConnected = false;
    if (streamRetryTimer) {
      root.clearTimeout(streamRetryTimer);
      streamRetryTimer = 0;
    }
    if (sseDebounceTimer) {
      root.clearTimeout(sseDebounceTimer);
      sseDebounceTimer = 0;
    }
    const sc = scopeNow();
    if (sc) {
      void invokeTauri?.('workspace_butler_council', {
        scope: sc,
        action: 'stream_stop',
        payload: null,
      })?.catch?.(() => {});
    }
  }

  function startStream() {
    const ChannelCtor = root.__TAURI__?.core?.Channel;
    const sc = scopeNow();
    if (!ChannelCtor || !sc || streamActive || streamForbidden) return;
    streamActive = true;
    const ch = new ChannelCtor();
    ch.onmessage = (msg) => {
      if (!streamActive) return;
      const ev = String(msg?.event || '');
      const data = msg?.data || {};
      if (ev === 'ready') {
        sseConnected = true;
        streamRetryDelayMs = 2000;
        if (!stage.hidden) render();
        return;
      }
      if (ev === 'council.update') {
        sseConnected = true;
        streamRetryDelayMs = 2000;
        const incomingMsg = data?.message && typeof data.message === 'object' ? data.message : null;
        const kind = String(data?.message_kind || incomingMsg?.message_kind || '');
        const entId = incomingMsg?.enterprise_id ?? data?.enterprise_id ?? null;
        const matchesChannel = channelFilter === 'all'
          || (channelFilter === 'platform' && entId === null)
          || (channelFilter.startsWith('enterprise:') && Number(channelFilter.split(':')[1]) === Number(entId));

        if (!stage.hidden && lastOverview && incomingMsg && matchesChannel) {
          const msgs = Array.isArray(lastOverview.messages) ? lastOverview.messages : (lastOverview.messages = []);
          const existingIdx = msgs.findIndex((m) => Number(m.id) === Number(incomingMsg.id));
          if (existingIdx >= 0) {
            msgs[existingIdx] = incomingMsg;
          } else {
            msgs.push(incomingMsg);
            if (msgs.length > 160) msgs.shift();
            if (!isNearBottom) unreadCount += 1;
          }
          prevLatestMsgId = Math.max(prevLatestMsgId, Number(incomingMsg.id) || 0);
          const feedWrapEl = stage.querySelector('.prism-council-feed-wrap');
          const activeTag = document.activeElement?.tagName;
          const typingInsideStage = stage.contains(document.activeElement)
            && (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT');
          const needsOverviewReload = kind !== 'chat';
          if (feedWrapEl && typeof feedWrapEl._paintFeed === 'function') {
            if (!typingInsideStage || !needsOverviewReload) {
              feedWrapEl._paintFeed();
            }
          }
          if (!needsOverviewReload) return;
          if (typingInsideStage) {
            deferredRefresh = true;
            return;
          }
        }
        if (!stage.hidden) {
          const activeTag = document.activeElement?.tagName;
          const typingInsideForm = stage.contains(document.activeElement)
            && (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT')
            && document.activeElement?.id !== 'council-msg-input';
          if (typingInsideForm) {
            deferredRefresh = true;
            return;
          }
          if (sseDebounceTimer) root.clearTimeout(sseDebounceTimer);
          sseDebounceTimer = root.setTimeout(() => void refresh(true), 220);
        } else {
          bgUnreadCount += 1;
          syncNavUnreadBadge();
          if (kind === 'approval_created' || kind === 'approval_remind') {
            root.prismUX?.hud?.('sparkles', '小菱协同群有新的待批或协作转交');
          }
          if (!incomingMsg) {
            if (sseDebounceTimer) root.clearTimeout(sseDebounceTimer);
            sseDebounceTimer = root.setTimeout(() => void refresh(true), 450);
          }
        }
      }
    };

    void invokeTauri('workspace_butler_council', {
      scope: sc,
      action: 'stream',
      payload: null,
      onEvent: ch,
    })
      .catch((err) => {
        const msg = String(err || '');
        if (/(403|401|权限|未授权)/.test(msg)) streamForbidden = true;
      })
      .finally(() => {
        streamActive = false;
        sseConnected = false;
        if (!stage.hidden) render();
        if (!streamForbidden && scopeNow()) {
          const delay = streamRetryDelayMs;
          streamRetryDelayMs = Math.min(15000, Math.round(streamRetryDelayMs * 1.8));
          streamRetryTimer = root.setTimeout(() => {
            if (!streamForbidden && scopeNow()) startStream();
          }, delay);
        }
      });
  }

  function startPolling() {
    if (!pollTimer) {
      pollTimer = root.setInterval(() => {
        if (autoSync && !stage.hidden && document.visibilityState === 'visible' && scopeNow() && !sseConnected) {
          void refresh(true);
        }
        const now = Date.now();
        if (!sseConnected && !stage.hidden && document.visibilityState === 'visible' && scopeNow() && now - lastHeartbeatAt >= 45000) {
          lastHeartbeatAt = now;
          void invokeTauri?.('workspace_butler_council', {
            scope: scopeNow(),
            action: 'heartbeat',
            payload: null,
          })?.catch?.(() => {});
        }
      }, 15000);
    }
    startStream();
  }

  function stopPolling() {
    if (pollTimer) {
      root.clearInterval(pollTimer);
      pollTimer = 0;
    }
    if (asyncPollTimer) {
      root.clearInterval(asyncPollTimer);
      asyncPollTimer = 0;
    }
  }

  let openingStage = false;
  function openStage() {
    if (openingStage) return;
    openingStage = true;
    try {
      // closeAllPages() always emits prism:page-changed, whose listener re-opens the stage.
      if (document.body.classList.contains('prism-page-active')) {
        root.prismPageHost?.closeAllPages?.();
      }
      openStageNow();
    } finally {
      openingStage = false;
    }
  }

  function openStageNow() {
    const empty = document.getElementById('workspace-empty');
    const roleHome = document.getElementById('role-home');
    const ws = document.getElementById('workspace');
    if (empty) empty.hidden = true;
    if (roleHome) roleHome.hidden = true;
    if (ws) ws.hidden = true;
    stage.hidden = false;
    bgUnreadCount = 0;
    syncNavUnreadBadge();
    startPolling();
    void refresh(false);
  }

  function hideStage() {
    stage.hidden = true;
    stopPolling();
  }

  root.addEventListener('prism:network-reconnected', () => {
    if (scopeNow()) startStream();
    if (!stage.hidden && scopeNow()) void refresh(true);
  });

  function handleCouncilRights(rights) {
    streamForbidden = false;
    const isPlatformAdmin = Boolean(rights && (rights.overview === true || rights.role === 'admin' || rights.role === 'super_admin'));
    const isEligible = Boolean(isPlatformAdmin || rights?.enterprise_member === true);
    if (isEligible && scopeNow()) {
      startStream();
      root.setTimeout(syncNavUnreadBadge, 0);
      if (isPlatformAdmin && !document.body.classList.contains('prism-page-active')) {
        const ws = document.getElementById('workspace');
        if ((!ws || ws.hidden) && stage.hidden) {
          openStage();
        }
      }
    } else {
      bgUnreadCount = 0;
      syncNavUnreadBadge();
      stopStream();
      if (!stage.hidden) hideStage();
    }
  }

  root.addEventListener('prism:role-rights', (e) => {
    if (e.detail && e.detail.scope !== scopeNow()) return;
    handleCouncilRights(e.detail);
  });

  root.addEventListener('prism:account-changed', () => {
    streamForbidden = false;
    if (!scopeNow()) {
      bgUnreadCount = 0;
      syncNavUnreadBadge();
      stopStream();
    }
  });

  if (root.prismRoleRights && root.prismRoleRights.scope === scopeNow()) {
    handleCouncilRights(root.prismRoleRights);
  }

  root.prismCouncil = Object.freeze({
    openStage,
    hideStage,
    refresh,
    getOverview: () => lastOverview,
  });
})(typeof window !== 'undefined' ? window : globalThis);
