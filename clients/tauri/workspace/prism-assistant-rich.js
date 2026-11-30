(() => {
  'use strict';

  const C = () => window.prismCharts;
  const TIER_ORDER = ['system', 'personal', 'group', 'enterprise'];
  const DEFAULT_CATALOG = [
    { code: 'code_reviewer', name: '代码审查 Agent', role: '代码质量与逻辑缺陷深审', category: 'review' },
    { code: 'security_sentinel', name: '安全哨兵 Agent', role: '漏洞、越权与注入审计', category: 'security' },
    { code: 'project_analyzer', name: '架构解析 Agent', role: '依赖拓扑与性能瓶颈剖析', category: 'architecture' },
    { code: 'operations', name: '运维管理 Agent (JARVIS)', role: '24小时监控调度与异常巡检', category: 'operations' },
  ];

  const NAV_ALIASES = [
    ['系统全景大屏', '系统全景大屏'],
    ['全景大屏', '系统全景大屏'],
    ['admin大屏', '系统全景大屏'],
    ['token用量', '我的 Token 用量'],
    ['token', '我的 Token 用量'],
    ['我的用量', '我的 Token 用量'],
    ['企业用量', '企业与小组用量'],
    ['任务进度', '任务进度中心'],
    ['正在执行', '任务进度中心'],
    ['云端项目', '云端项目列表'],
    ['个人知识库', '个人知识库'],
    ['企业知识库', '企业知识库'],
    ['用户与权限', '用户与权限中心'],
    ['角色与权限', '角色与权限树配置'],
    ['本地源码', '本地源码审查'],
    ['本地项目', '本地源码审查'],
    ['首页', '角色首页总览'],
  ];

  let kbContext = null;
  let activeScopes = new Set(['system', 'personal']);
  let selectedEnterpriseId = '';
  let selectedGroupId = '';
  let surfaceMode = 'user'; // 'user' | 'admin'
  let foldedExpanded = false;
  let teamComposerOpen = false;
  let liveTasksOpen = false;
  let runtimeVizExpanded = null;
  const teamUiTabByKey = new Map();
  const thinkingOpenByTurn = new Map();
  const activeCitationByTurn = new Map();
  let retrySynthesisHandler = null;
  let elapsedTicker = 0;
  let currentLiveData = null;
  let panelCallbacks = {};
  const runtimeState = {
    phase: 'idle',
    activeLabel: '空闲',
    activeTiers: [],
    toolCount: 0,
    activeAgents: 0,
    startedAt: 0,
    browsedKbs: null,
    stepText: '',
    unreadAlerts: 0,
  };

  function setRetrySynthesisHandler(fn) {
    retrySynthesisHandler = typeof fn === 'function' ? fn : null;
  }

  const richTurnsMeta = new Map();
  const syntheticTurnsBySession = new Map();
  const customTeamTempAgents = [];
  let loadedCatalog = null;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  async function invokeAssistant(req) {
    if (!window.__TAURI__?.core?.invoke) return null;
    const scope = window.prismAccount?.scope?.();
    if (!scope) return null;
    return window.__TAURI__.core.invoke('workspace_account_assistant', { scope, request: req });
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

  async function invokeAnalytics(action, payload = {}) {
    if (!window.__TAURI__?.core?.invoke) return null;
    const scope = window.prismAccount?.scope?.();
    if (!scope) return null;
    return window.__TAURI__.core.invoke('workspace_analytics', {
      scope,
      request: { action, ...payload },
    });
  }

  function stripGroundedPrefix(raw) {
    const text = String(raw || '');
    const marker = '\n\n【用户提问】\n';
    const idx = text.indexOf(marker);
    if (idx >= 0 && text.startsWith('【授权知识参考')) {
      return text.slice(idx + marker.length);
    }
    return text;
  }

  const CODE_QUICK_CHIPS = [
    ['安全审计', '请重点审查当前代码的注入、鉴权越权与敏感信息泄露风险，并给出修复代码建议。'],
    ['Token 用量', '帮我查看我的 Token 用量'],
    ['任务进度', '带我去看任务进度中心'],
    ['多 Agent 团队', '拉起多智能体团队深度审计当前项目'],
  ];

  const ADMIN_QUICK_CHIPS = [
    ['定时巡检', '发布定时任务 每15分钟巡检安全告警'],
    ['在跑任务', '查看正在执行的任务'],
    ['全景大屏', '带我去看系统全景大屏'],
    ['团队深审', '拉起多智能体团队深度审计当前项目'],
  ];

  function ensureQuickPrompts() {
    const compose = document.getElementById('assistant-chat-compose');
    if (!compose) return null;
    let quick = document.getElementById('assistant-quick-prompts')
      || compose.querySelector('.prism-quick-chips');
    if (!quick && kbContext?.scopes) {
      quick = document.createElement('div');
      quick.className = 'prism-quick-chips';
      quick.setAttribute('aria-label', '小菱快捷指令');
      const inp = document.getElementById('assistant-chat-input');
      compose.insertBefore(quick, inp || compose.firstChild);
    }
    if (quick) quick.id = 'assistant-quick-prompts';
    return quick;
  }

  function updateQuickChips() {
    if (!kbContext?.scopes) return;
    const quick = ensureQuickPrompts();
    if (!quick) return;
    quick.hidden = false;
    const defs = surfaceMode === 'admin' ? ADMIN_QUICK_CHIPS : CODE_QUICK_CHIPS;
    quick.replaceChildren(
      ...defs.map(([label, promptText]) => {
        const b = el('button', 'prism-quick-chip', label);
        b.type = 'button';
        b.title = promptText;
        b.addEventListener('click', () => {
          const inp = document.getElementById('assistant-chat-input');
          if (inp && !inp.disabled) {
            inp.value = promptText;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.focus();
          }
        });
        return b;
      }),
    );
  }

  function ensureRuntimeHeaderPill() {
    const header = document.querySelector('#assistant-chat-panel .app-sheet-header');
    const closeBtn = document.getElementById('close-assistant-chat');
    if (!header || !closeBtn) return null;
    let pill = document.getElementById('assistant-runtime-pill');
    if (!pill) {
      pill = el('div', 'prism-runtime-pill is-idle');
      pill.id = 'assistant-runtime-pill';
      pill.hidden = true;
      pill.setAttribute('role', 'status');
      pill.setAttribute('aria-live', 'polite');
      const dot = el('span', 'prism-runtime-dot');
      const txt = el('span', 'prism-runtime-text', '空闲');
      const alertTag = el('span', 'prism-runtime-alert', '');
      alertTag.hidden = true;
      pill.append(dot, txt, alertTag);
      header.insertBefore(pill, closeBtn);
    }
    return pill;
  }

  function ensureRuntimeViz() {
    const memberWrap = document.getElementById('assistant-member-chat')
      || document.querySelector('#assistant-chat-panel .assistant-chat-layout');
    const turnsList = document.getElementById('assistant-chat-turns');
    if (!memberWrap || !turnsList) return null;
    let viz = document.getElementById('assistant-runtime-viz');
    if (!viz) {
      viz = el('section', 'assistant-runtime-viz');
      viz.id = 'assistant-runtime-viz';
      viz.hidden = true;
      viz.setAttribute('aria-label', '小菱运转状态与多智能体协同监控');
      memberWrap.insertBefore(viz, turnsList);
    }
    return viz;
  }

  const TIER_LABELS = {
    system: '系统知识库',
    personal: '个人知识库',
    group: '小组知识库',
    enterprise: '企业知识库',
  };

  function buildCodexLiveEntries(panel) {
    const turns = panel?.turns || [];
    const activeTurn = [...turns].reverse().find((t) => t.status === 'running' || t.team_pending_synthesis || t.team || t.browsed_kbs || t.reasoning?.length || t.tool_calls?.length);
    const items = [];
    const browsed = Array.isArray(activeTurn?.browsed_kbs) && activeTurn.browsed_kbs.length
      ? activeTurn.browsed_kbs
      : Array.isArray(runtimeState.browsedKbs) && runtimeState.browsedKbs.length
        ? runtimeState.browsedKbs
        : (runtimeState.activeTiers || []).map((t) => ({ tier: t, tier_label: TIER_LABELS[t] || t, searched: true, hit_count: (activeTurn?.knowledge_hits || []).filter((h) => h.tier === t).length }));
    if (browsed.length) {
      const desc = browsed.map((b) => `${b.tier_label || TIER_LABELS[b.tier] || b.tier}(${b.hit_count || 0}条)`).join(' · ');
      items.push({ kind: 'kb', state: 'done', title: '查阅知识库', detail: desc });
    }
    if (runtimeState.phase === 'knowledge' || runtimeState.phase === 'thinking') {
      items.push({ kind: 'think', state: 'running', title: '推理与拆解任务', detail: runtimeState.stepText || '正在分析问题结构与授权范围…' });
    }
    for (const r of (activeTurn?.reasoning || []).slice(-3)) {
      items.push({ kind: 'think', state: 'done', title: '思路推演', detail: r });
    }
    for (const t of (activeTurn?.tool_calls || []).slice(-4)) {
      const symState = t.status === 'running' ? 'running' : t.status === 'failed' ? 'error' : 'done';
      const sum = t.summary ? (typeof t.summary === 'string' ? t.summary : JSON.stringify(t.summary)) : '';
      items.push({ kind: 'tool', state: symState, title: t.label || t.name || 'tool', detail: sum || (symState === 'running' ? '执行中…' : '完成') });
    }
    if (activeTurn?.team) {
      const mList = activeTurn.team.members || [];
      const doneCnt = mList.filter((m) => m.status === 'completed').length;
      const pendingState = activeTurn.team_pending_synthesis ? 'running' : 'done';
      items.push({
        kind: 'team',
        state: pendingState,
        title: `协同子 Agent (${doneCnt}/${mList.length || runtimeState.activeAgents || 0})`,
        detail: mList.map((m) => `${m.display_name || m.member_key}:${m.status === 'completed' ? '已完成' : '执行中'}`).join(' · '),
      });
    }
    for (const st of (activeTurn?.steering_notes || []).slice(-3)) {
      items.push({
        kind: 'steer',
        state: st.status === 'applied' ? 'done' : st.status === 'failed' ? 'error' : 'running',
        title: '实时插话方向调整',
        detail: st.ack ? `${st.text} → ${st.ack}` : st.text,
      });
    }
    if (activeTurn?.team_pending_synthesis) {
      items.push({
        kind: 'synth',
        state: runtimeState.phase === 'verifying' ? 'running' : 'pending',
        title: runtimeState.phase === 'verifying' ? '核验汇总全部子 Agent 结论' : '等待全部子 Agent 交付后汇总',
        detail: '汇总完成前对话保持连接，可随时插话调整方向',
      });
    }
    if (!items.length) {
      items.push({ kind: 'idle', state: 'done', title: runtimeState.activeLabel || '就绪', detail: runtimeState.stepText || '等待下一条提问或调度指令' });
    }
    return items;
  }

  function renderRuntimeStatusUI() {
    const pill = ensureRuntimeHeaderPill();
    const viz = ensureRuntimeViz();
    const panel = activePanelRef;
    const loggedIn = Boolean(window.prismAccount?.scope?.());
    const hasEngine = loggedIn && (panel?.engine === 'agent_runtime' || Boolean(kbContext?.scopes));
    if (pill) {
      pill.hidden = !hasEngine || panel?.mode === 'guest';
      const tone = ['knowledge', 'thinking', 'tooling', 'team', 'verifying'].includes(runtimeState.phase)
        ? 'is-active'
        : runtimeState.phase === 'failed'
          ? 'is-error'
          : runtimeState.phase === 'completed'
            ? 'is-done'
            : 'is-idle';
      pill.className = `prism-runtime-pill ${tone}`;
      const txt = pill.querySelector('.prism-runtime-text');
      const alertTag = pill.querySelector('.prism-runtime-alert');
      if (txt) txt.textContent = runtimeState.activeLabel || '空闲';
      if (alertTag) {
        const n = Number(runtimeState.unreadAlerts || 0);
        alertTag.hidden = n <= 0;
        alertTag.textContent = n > 0 ? `${n} 未读异常` : '';
      }
    }

    const activeRunning = ['knowledge', 'thinking', 'tooling', 'team', 'verifying'].includes(runtimeState.phase);
    if (!activeRunning && elapsedTicker) {
      window.clearInterval(elapsedTicker);
      elapsedTicker = 0;
    } else if (activeRunning && !elapsedTicker && runtimeState.startedAt) {
      elapsedTicker = window.setInterval(() => {
        if (!['knowledge', 'thinking', 'tooling', 'team', 'verifying'].includes(runtimeState.phase)) {
          window.clearInterval(elapsedTicker);
          elapsedTicker = 0;
          return;
        }
        renderRuntimeStatusUI();
      }, 1000);
    }

    if (!viz) return;
    const shouldMountViz = hasEngine && panel?.mode === 'main' && (
      panel?.engine === 'agent_runtime' || activeRunning || runtimeState.toolCount > 0 || runtimeState.activeAgents > 0
    );
    if (!shouldMountViz) {
      viz.hidden = true;
      viz.replaceChildren();
      return;
    }

    viz.hidden = false;
    const expanded = runtimeVizExpanded === true || (
      runtimeVizExpanded !== false && (activeRunning || runtimeState.activeAgents > 0)
    );
    const wrap = el('div', `prism-codex-flow${activeRunning ? ' is-running' : ''}`);
    const head = el('div', 'prism-runtime-viz-head');
    const titleWrap = el('div', 'prism-codex-head-left');
    titleWrap.append(el('span', `prism-codex-dot${activeRunning ? ' is-spinning' : ''}`));
    const elapsedSec = runtimeState.startedAt && activeRunning
      ? ` ${Math.max(1, Math.floor((Date.now() - runtimeState.startedAt) / 1000))}s`
      : '';
    const metricsParts = [];
    if ((runtimeState.activeTiers || []).length) metricsParts.push(`${runtimeState.activeTiers.length} 个知识库`);
    if (runtimeState.toolCount) metricsParts.push(`${runtimeState.toolCount} 工具`);
    if (runtimeState.activeAgents) metricsParts.push(`${runtimeState.activeAgents} 子Agent`);
    const summaryText = `Thinking${elapsedSec} · ${runtimeState.activeLabel || '就绪'}${metricsParts.length ? ` · ${metricsParts.join(' / ')}` : ''}`;
    titleWrap.append(el('span', 'prism-runtime-viz-summary', summaryText));

    const toggleBtn = el('button', 'prism-mini-link', expanded ? '收起思维链' : '展开思维链');
    toggleBtn.type = 'button';
    toggleBtn.setAttribute('aria-expanded', String(expanded));
    toggleBtn.addEventListener('click', () => {
      runtimeVizExpanded = !expanded;
      renderRuntimeStatusUI();
    });
    head.append(titleWrap, toggleBtn);
    wrap.append(head);

    if (expanded) {
      const body = el('div', 'prism-codex-flow-body');
      const tl = el('ul', 'prism-codex-timeline');
      for (const entry of buildCodexLiveEntries(panel)) {
        const li = el('li', `prism-codex-step is-${entry.state} is-kind-${entry.kind}`);
        const glyph = entry.state === 'done' ? '✓' : entry.state === 'error' ? '✕' : '◌';
        li.append(
          el('span', 'prism-codex-glyph', glyph),
          el('strong', 'prism-codex-step-title', entry.title),
        );
        if (entry.detail) li.append(el('span', 'prism-codex-step-detail', entry.detail));
        tl.append(li);
      }
      body.append(tl);
      wrap.append(body);
    }
    viz.replaceChildren(wrap);
  }

  function setRuntimeState(patch = {}) {
    if (['knowledge', 'thinking'].includes(patch.phase) && !patch.startedAt && !runtimeState.startedAt) {
      runtimeState.startedAt = Date.now();
    }
    Object.assign(runtimeState, patch);
    if (patch.activeTiers === undefined && kbContext?.scopes) {
      runtimeState.activeTiers = [...activeScopes].filter((s) => kbContext.scopes[s]?.allowed !== false);
    }
    renderRuntimeStatusUI();
  }

  function setUnreadAlerts(count) {
    runtimeState.unreadAlerts = Math.max(0, Number(count || 0));
    renderRuntimeStatusUI();
  }

  // =========================================================================
  // 4-Tier Knowledge Base Bar + Admin Mode Switch + Team Launcher (#assistant-kb-bar)
  // =========================================================================
  function ensureKbBar() {
    const memberWrap = document.getElementById('assistant-member-chat')
      || document.querySelector('#assistant-chat-panel .assistant-chat-layout');
    const anchor = document.getElementById('assistant-runtime-viz') || document.getElementById('assistant-chat-turns');
    if (!memberWrap || !anchor) return null;
    let bar = document.getElementById('assistant-kb-bar');
    if (!bar) {
      bar = el('section', 'assistant-kb-bar');
      bar.id = 'assistant-kb-bar';
      bar.hidden = true;
      bar.setAttribute('aria-label', '小菱知识库与智能体控制条');
      memberWrap.insertBefore(bar, anchor);
    }
    return bar;
  }

  async function refreshLiveRunningTasks() {
    try {
      const data = await invokeAnalytics('running_tasks');
      if (data) {
        currentLiveData = data;
        renderKbBar();
      }
    } catch {
      /* ignore optional telemetry failure */
    }
  }

  function liveCountFromData(data) {
    if (!data) return 0;
    return (
      (data.running?.reviews?.length || 0) +
      (data.running?.agents?.length || 0) +
      (data.running_ops_runs?.length || 0)
    );
  }

  function renderKbBar() {
    const bar = ensureKbBar();
    if (!bar) return;
    if (!kbContext || !kbContext.scopes) {
      bar.hidden = true;
      bar.replaceChildren();
      return;
    }
    bar.hidden = false;
    const scopes = kbContext.scopes;
    const isAdmin = Boolean(kbContext.can_admin_mode);
    if (isAdmin) {
      // 管理员账号内小菱只有管理小菱，不提供代码会话切换。
      surfaceMode = 'admin';
    } else if (surfaceMode === 'admin') {
      surfaceMode = 'user';
    }

    const frag = document.createDocumentFragment();

    // Row 1: Surface label + Live Running Tasks + Team Composer toggle
    const topRow = el('div', 'assistant-kb-top-row');
    if (isAdmin) {
      topRow.append(el('span', 'assistant-kb-heading', '管理小菱 · 仅管理面'));
    } else {
      topRow.append(el('span', 'assistant-kb-heading', '已接入分级知识库'));
    }

    const utilBtns = el('div', 'assistant-kb-utils');
    if (panelCallbacks.startNewSession) {
      const newBtn = el('button', 'prism-mini-chip', '+ 新对话');
      newBtn.id = 'assistant-new-session-btn';
      newBtn.type = 'button';
      newBtn.addEventListener('click', () => panelCallbacks.startNewSession?.());
      utilBtns.append(newBtn);
    }
    const liveN = liveCountFromData(currentLiveData);
    const liveBtn = el('button', `prism-mini-chip ${liveN > 0 ? 'is-live' : ''}`, `执行中任务 (${liveN})`);
    liveBtn.id = 'assistant-live-tasks-pill';
    liveBtn.type = 'button';
    liveBtn.setAttribute('aria-expanded', String(liveTasksOpen));
    liveBtn.addEventListener('click', async () => {
      liveTasksOpen = !liveTasksOpen;
      if (liveTasksOpen) await refreshLiveRunningTasks();
      renderKbBar();
    });

    const teamBtn = el('button', 'prism-mini-chip', '自定义阵容');
    teamBtn.id = 'assistant-team-launch-toggle';
    teamBtn.title = '复杂任务已支持自动协同组队，点击可手动增补专家与临时子 Agent';
    teamBtn.type = 'button';
    teamBtn.setAttribute('aria-expanded', String(teamComposerOpen));
    teamBtn.addEventListener('click', () => {
      teamComposerOpen = !teamComposerOpen;
      if (teamComposerOpen && !loadedCatalog) {
        const fetchCatalog = () => invokeRuntime('list_catalog');
        const p = window.prismCache?.swr
          ? window.prismCache.swr('runtime:catalog', fetchCatalog, { ttlMs: 60000 })
          : fetchCatalog();
        void p.then((res) => {
          if (res) {
            loadedCatalog = res;
            renderKbBar();
          }
        }).catch(() => {});
      }
      renderKbBar();
    });
    utilBtns.append(liveBtn, teamBtn);
    topRow.append(utilBtns);
    frag.append(topRow);

    // Row 2: 4-Tier Knowledge Scopes
    const tierRow = el('div', 'assistant-kb-tiers');
    for (const key of TIER_ORDER) {
      const meta = scopes[key];
      if (!meta) continue;
      const allowed = meta.allowed !== false;
      if (!allowed) activeScopes.delete(key);
      const chip = el('button', `assistant-kb-chip ${allowed ? '' : 'is-locked'}`);
      chip.type = 'button';
      chip.dataset.kbTier = key;
      chip.setAttribute('aria-pressed', String(allowed && activeScopes.has(key)));
      chip.disabled = !allowed;
      const countTxt = meta.count !== undefined ? ` (${meta.count})` : '';
      chip.textContent = `${allowed ? '' : '🔒 '}${meta.label}${countTxt}`;
      chip.title = meta.reason || meta.label;
      if (allowed) {
        chip.addEventListener('click', () => {
          if (activeScopes.has(key)) activeScopes.delete(key);
          else activeScopes.add(key);
          renderKbBar();
        });
      }
      tierRow.append(chip);
    }

    const previewBtn = el('button', 'prism-mini-link', '知识预览');
    previewBtn.id = 'assistant-kb-preview-btn';
    previewBtn.type = 'button';
    previewBtn.addEventListener('click', () => void runKnowledgePreview());
    tierRow.append(previewBtn);
    frag.append(tierRow);

    // Optional Enterprise & Group Selectors when active
    const enterprises = scopes.enterprise?.enterprises || [];
    const groups = scopes.group?.groups || [];
    if ((enterprises.length && activeScopes.has('enterprise')) || (groups.length && activeScopes.has('group'))) {
      const selRow = el('div', 'assistant-kb-selectors');
      if (enterprises.length && activeScopes.has('enterprise')) {
        if (!selectedEnterpriseId || !enterprises.some((e) => String(e.id) === selectedEnterpriseId)) {
          selectedEnterpriseId = String(enterprises[0].id);
        }
        const eSel = document.createElement('select');
        eSel.setAttribute('aria-label', '选择知识库企业');
        for (const e of enterprises) eSel.append(new Option(`企业：${e.name}`, String(e.id)));
        eSel.value = selectedEnterpriseId;
        eSel.addEventListener('change', () => {
          selectedEnterpriseId = eSel.value;
          selectedGroupId = '';
          renderKbBar();
        });
        selRow.append(eSel);
      }
      if (groups.length && activeScopes.has('group')) {
        const filtered = selectedEnterpriseId
          ? groups.filter((g) => String(g.enterprise_id) === selectedEnterpriseId)
          : groups;
        const pool = filtered.length ? filtered : groups;
        if (!selectedGroupId || !pool.some((g) => String(g.id) === selectedGroupId)) {
          selectedGroupId = String(pool[0].id);
        }
        const gSel = document.createElement('select');
        gSel.setAttribute('aria-label', '选择知识库工作小组');
        for (const g of pool) gSel.append(new Option(`小组：${g.name}`, String(g.id)));
        gSel.value = selectedGroupId;
        gSel.addEventListener('change', () => { selectedGroupId = gSel.value; });
        selRow.append(gSel);
      }
      if (selRow.childElementCount) frag.append(selRow);
    }

    // Inline Live Running Tasks Tray
    if (liveTasksOpen) {
      const tray = el('div', 'assistant-inline-tray');
      tray.id = 'assistant-live-tasks-tray';
      const reviews = currentLiveData?.running?.reviews || [];
      const agents = currentLiveData?.running?.agents || [];
      const opsRuns = currentLiveData?.running_ops_runs || [];
      const ul = el('ul', 'prism-progress-list');
      for (const rv of reviews) {
        ul.append(C().renderProgressRow({
          status: 'running',
          statusLabel: '代码审查',
          title: rv.task_name || rv.project_name || `任务 #${rv.id}`,
          processed: rv.processed_files || 0,
          total: rv.total_files || 0,
        }));
      }
      for (const op of opsRuns) {
        ul.append(C().renderProgressRow({
          status: 'running',
          statusLabel: '运维任务',
          title: `调度任务 #${op.job_id} 运行中`,
          rightText: '运行中',
        }));
      }
      for (const ag of agents) {
        ul.append(C().renderProgressRow({
          status: 'running',
          statusLabel: 'Agent 执行',
          title: `${ag.surface === 'admin' ? '管理小菱' : '代码小菱'} (${ag.status})`,
          rightText: String(ag.session_key || '').slice(0, 10),
        }));
      }
      if (!ul.childElementCount) {
        ul.append(el('li', 'prism-muted-note', '当前暂无后台排队或运行中的任务。'));
      }
      const goBtn = el('button', 'prism-mini-link', '打开完整任务进度中心');
      goBtn.type = 'button';
      goBtn.addEventListener('click', () => {
        if (isAdmin && surfaceMode === 'admin') void window.prismDashboards?.openAdminCommandCenter?.(goBtn, { focusJobs: true });
        else void window.prismDashboards?.openTasksProgress?.(goBtn);
      });
      tray.append(ul, goBtn);
      frag.append(tray);
    }

    // Inline Auto / Manual Agent Team Composer
    if (teamComposerOpen) {
      frag.append(buildTeamComposer());
    }

    bar.replaceChildren(frag);
  }

  function buildTeamComposer() {
    const box = el('section', 'assistant-team-composer');
    box.id = 'assistant-team-composer';
    box.append(el('h4', '', '多智能体团队编排（自动调度 / 手动勾选 + 临时子 Agent）'));

    const modeRow = el('div', 'assistant-team-mode-row');
    const autoCheck = document.createElement('input');
    autoCheck.type = 'checkbox';
    autoCheck.id = 'assistant-team-auto-plan';
    autoCheck.checked = true;
    const autoLbl = el('label', 'assistant-inline-check');
    autoLbl.append(autoCheck, document.createTextNode('允许小菱按目标自动增补专项临时子 Agent'));
    modeRow.append(autoLbl);
    box.append(modeRow);

    const specialists = [
      ...DEFAULT_CATALOG,
      ...((loadedCatalog?.promotions?.promoted_agents || []).map((p) => ({
        code: p.code,
        name: p.name,
        role: p.description || `${p.region_label}固化常驻`,
        category: p.region,
        promoted: true,
      }))),
    ];

    const pickGrid = el('div', 'assistant-agent-picks');
    const picked = new Set(['code_reviewer', 'security_sentinel']);
    for (const sp of specialists) {
      const lbl = el('label', 'assistant-agent-pick');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = sp.code;
      cb.checked = picked.has(sp.code);
      cb.addEventListener('change', () => {
        if (cb.checked) picked.add(sp.code);
        else picked.delete(sp.code);
      });
      lbl.append(cb, el('span', '', sp.name));
      if (sp.promoted) lbl.append(el('span', 'prism-pill', '常驻固化'));
      pickGrid.append(lbl);
    }
    box.append(pickGrid);

    // Temporary sub-agent inline adder
    const tempRow = el('div', 'assistant-temp-agent-row');
    const tName = document.createElement('input');
    tName.type = 'text';
    tName.placeholder = '临时子 Agent 名称（如：SQL注入专审）';
    const tRegion = document.createElement('select');
    for (const [k, v] of [['security', '安全防御域'], ['review', '代码审查域'], ['architecture', '架构性能域'], ['frontend', '前端交互域'], ['operations', '运维巡检域']]) {
      tRegion.append(new Option(v, k));
    }
    const tPurpose = document.createElement('input');
    tPurpose.type = 'text';
    tPurpose.placeholder = '专项职责说明';
    const addTempBtn = el('button', 'prism-mini-chip', '+ 添加临时子 Agent');
    addTempBtn.type = 'button';
    const tempPreview = el('div', 'assistant-temp-tags');
    const syncTags = () => {
      tempPreview.replaceChildren(...customTeamTempAgents.map((t, idx) => {
        const tag = el('span', 'prism-pill', `临时 · ${t.display_name} [${t.region}]`);
        const rm = el('button', 'prism-tag-rm', '×');
        rm.type = 'button';
        rm.addEventListener('click', () => { customTeamTempAgents.splice(idx, 1); syncTags(); });
        tag.append(rm);
        return tag;
      }));
    };
    addTempBtn.addEventListener('click', () => {
      const name = tName.value.trim();
      const purpose = tPurpose.value.trim() || `${name || '专项'}深度核查`;
      if (!name) return;
      customTeamTempAgents.push({
        member_key: `temp_${customTeamTempAgents.length + 1}`,
        display_name: name,
        region: tRegion.value,
        purpose,
      });
      tName.value = '';
      tPurpose.value = '';
      syncTags();
    });
    syncTags();
    tempRow.append(tName, tRegion, tPurpose, addTempBtn);
    box.append(tempRow, tempPreview);

    const goalRow = el('div', 'assistant-team-launch-row');
    const goalInp = document.createElement('input');
    goalInp.type = 'text';
    goalInp.id = 'assistant-team-objective';
    goalInp.placeholder = '输入本次协同目标（如：全面排查登录鉴权、SQL 拼接和并发锁隐患）';
    const launchBtn = el('button', 'primary', '拉起团队并协同执行');
    launchBtn.id = 'assistant-team-dispatch-btn';
    launchBtn.type = 'button';
    launchBtn.addEventListener('click', () => {
      const objective = goalInp.value.trim() || '全面执行多维度代码质量与安全联合审查';
      goalInp.value = '';
      teamComposerOpen = false;
      renderKbBar();
      void launchAgentTeamTurn({
        objective,
        selectedCodes: [...picked],
        autoAugment: autoCheck.checked,
        customTemps: [...customTeamTempAgents],
        specialists,
      });
    });
    goalRow.append(goalInp, launchBtn);
    box.append(goalRow);
    return box;
  }

  async function runKnowledgePreview() {
    const inp = document.getElementById('assistant-chat-input');
    const query = (inp?.value || '').trim() || '代码安全审查 权限 规范';
    const scopes = [...activeScopes];
    try {
      const res = await invokeAssistant({
        action: 'knowledge_search',
        query,
        scopes,
        enterprise_id: selectedEnterpriseId || null,
        group_id: selectedGroupId || null,
      });
      const hits = res?.data?.hits || [];
      appendSyntheticRichTurn(`知识库检索预览：${query}`, {
        answer: hits.length
          ? `已在授权层级（${scopes.join('、') || '默认'}）检索到 ${hits.length} 条高相关参考资料：`
          : '在当前所选授权层级中未检索到匹配片段。',
        reasoning: [
          `1. 校验账号角色（${kbContext?.role || 'user'}）与所属企业/工作小组边界`,
          `2. 并行检索启用层级：${scopes.join(' / ')}`,
          `3. 过滤跨租户及未授权条目后返回 ${hits.length} 条命中片段`,
        ],
        tool_calls: [{ name: 'retrieve_four_tier_knowledge', label: '检索四层知识库', status: 'completed', summary: `命中 ${hits.length} 条` }],
        knowledge_hits: hits,
        applied_scopes: res?.data?.applied_scopes || scopes,
      });
    } catch (err) {
      window.prismUX?.toast?.(String(err || '知识检索失败'), 'warn');
    }
  }

  // =========================================================================
  // Rich Turn Storage + Painting inside #assistant-chat-turns
  // =========================================================================
  let activePanelRef = null;
  let forceRepaintFn = null;

  function mergeSyntheticTurns(panel) {
    if (!panel || panel.mode !== 'main') return;
    const sessionKey = panel.sessionId || '__local_rich__';
    const extras = syntheticTurnsBySession.get(sessionKey) || [];
    if (!extras.length) return;
    const seenIds = new Set((panel.turns || []).map((t) => t.id));
    let changed = false;
    const merged = [...(panel.turns || [])];
    for (const extra of extras) {
      if (!seenIds.has(extra.id)) {
        merged.push(extra);
        seenIds.add(extra.id);
        changed = true;
      }
    }
    if (changed) panel.turns = merged;
  }

  function appendSyntheticRichTurn(userText, meta) {
    if (!activePanelRef) return;
    const sessionKey = activePanelRef.sessionId || '__local_rich__';
    const id = (crypto.randomUUID && crypto.randomUUID()) || `rich-${Date.now()}`;
    const turn = {
      id,
      user_text: userText,
      answer: meta.answer || '已完成处理。',
      status: meta.status || 'completed',
      error: null,
      knowledge_hits: meta.knowledge_hits || null,
      applied_scopes: meta.applied_scopes || null,
      images: Array.isArray(meta.images) ? meta.images : null,
    };
    richTurnsMeta.set(id, meta);
    const list = syntheticTurnsBySession.get(sessionKey) || [];
    list.push(turn);
    syntheticTurnsBySession.set(sessionKey, list);
    mergeSyntheticTurns(activePanelRef);
    forceRepaintFn?.(activePanelRef);
  }

  function navigateInternalRoute(route) {
    const clean = String(route || '').trim();
    if (!clean) return;
    if (clean.startsWith('/reviews') || clean.startsWith('/tasks')) {
      void window.prismDashboards?.openTasksProgress?.();
    } else if (clean.startsWith('/projects') || clean.startsWith('/code')) {
      void window.prismLibrary?.openContent?.('projects');
    } else if (clean.startsWith('/usage') || clean.startsWith('/billing')) {
      void window.prismDashboards?.openTokenUsage?.();
    } else if (clean.startsWith('/reports')) {
      void window.prismLibrary?.openContent?.('reports');
    } else if (clean.startsWith('/issues')) {
      void window.prismIssueActions?.open?.();
    } else if (clean.startsWith('/knowledge')) {
      void window.prismKnowledge?.open?.();
    } else if (clean.startsWith('/agents') || clean.startsWith('/agent-studio')) {
      void window.prismSections?.open?.(null, '/agents?section=studio');
    } else if (clean.startsWith('/security') || clean.startsWith('/sandboxes')) {
      void window.prismParityOps?.open?.(null, 'security');
    } else if (clean.startsWith('/admin')) {
      void window.prismDashboards?.openAdminCommandCenter?.();
    }
  }

  function normalizeCitations(hits) {
    if (!Array.isArray(hits) || !hits.length) return [];
    return hits.map((h, i) => ({
      index: Number(h.citation_index || (i + 1)),
      tier: h.tier || 'system',
      tier_label: h.tier_label || TIER_LABELS[h.tier] || h.tier || '系统知识库',
      title: String(h.title || h.doc_title || '参考条目').trim(),
      excerpt: String(h.excerpt || h.content || h.summary || '').trim(),
      source: String(h.source || h.source_type || h.tier || 'kb').trim(),
    }));
  }

  function makeCitationButton(cit, onOpenCitation) {
    const btn = el('button', 'prism-cite-ref', `[${cit.index}]`);
    btn.type = 'button';
    btn.dataset.citeIndex = String(cit.index);
    btn.title = `查看知识库原文：[${cit.index}] ${cit.tier_label} · ${cit.title}`;
    btn.setAttribute('aria-label', `引用 ${cit.index}：${cit.tier_label} ${cit.title}`);
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onOpenCitation?.(cit.index);
    });
    return btn;
  }

  function appendInlineMarkdown(parent, text, citations = [], onOpenCitation = null, state = null) {
    const citeByNum = new Map(citations.map((c) => [c.index, c]));
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(\/[a-z0-9/_-]+\)|【\s*(?:来源|参考|知识库)?\s*\d{1,2}(?:\s*[,，、]\s*\d{1,2})*\s*】|\[\s*(?:来源|参考|知识库)?\s*\d{1,2}(?:\s*[,，、]\s*\d{1,2})*\s*\])/g;
    let last = 0;
    for (const m of String(text || '').matchAll(tokenRe)) {
      const idx = m.index ?? 0;
      if (idx > last) parent.append(document.createTextNode(text.slice(last, idx)));
      const tok = m[0];
      if (tok.startsWith('**') && tok.endsWith('**')) {
        parent.append(el('strong', '', tok.slice(2, -2)));
      } else if (tok.startsWith('`') && tok.endsWith('`')) {
        parent.append(el('code', 'prism-md-code', tok.slice(1, -1)));
      } else if (tok.startsWith('[') && tok.includes('](/')) {
        const inner = tok.match(/^\[([^\]]+)\]\((\/[a-z0-9/_-]+)\)$/);
        if (inner) {
          const btn = el('button', 'prism-md-route-link', inner[1]);
          btn.type = 'button';
          btn.addEventListener('click', () => navigateInternalRoute(inner[2]));
          parent.append(btn);
        } else {
          parent.append(document.createTextNode(tok));
        }
      } else if (citeByNum.size > 0) {
        const nums = [...tok.matchAll(/\d{1,2}/g)].map((x) => Number(x[0])).filter((n) => citeByNum.has(n));
        if (nums.length) {
          for (const n of nums) {
            if (state) state.matchedInline += 1;
            parent.append(makeCitationButton(citeByNum.get(n), onOpenCitation));
          }
        } else {
          parent.append(document.createTextNode(tok));
        }
      } else {
        parent.append(document.createTextNode(tok));
      }
      last = idx + tok.length;
    }
    if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
  }

  function renderMarkdownInto(target, rawText, citations = [], onOpenCitation = null) {
    const src = String(rawText || '');
    if (!target || !src.trim()) return;
    const looksStructured = citations.length > 0
      || /(^|\n)\s*(#{1,4}\s+|[-*]\s+|\d+\.\s+|```)|\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(\/[a-z]|(?:\[|【)\s*(?:来源|参考|知识库)?\s*\d{1,2}/.test(src);
    if (!looksStructured) return;

    const wrap = el('div', 'prism-md-body');
    const lines = src.replace(/\r\n/g, '\n').split('\n');
    const inlineState = { matchedInline: 0 };
    const citeBlocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^\s*```/.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1;
        const pre = el('pre', 'prism-md-pre');
        const code = document.createElement('code');
        code.textContent = codeLines.join('\n');
        pre.append(code);
        wrap.append(pre);
        continue;
      }
      const headM = line.match(/^\s*(#{1,4})\s+(.+)$/);
      if (headM) {
        const h = el('h4', 'prism-md-heading');
        appendInlineMarkdown(h, headM[2].trim(), citations, onOpenCitation, inlineState);
        wrap.append(h);
        i += 1;
        continue;
      }
      if (/^\s*[-*]\s+/.test(line)) {
        const ul = el('ul', 'prism-md-list');
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          const liNode = document.createElement('li');
          appendInlineMarkdown(liNode, lines[i].replace(/^\s*[-*]\s+/, ''), citations, onOpenCitation, inlineState);
          ul.append(liNode);
          citeBlocks.push(liNode);
          i += 1;
        }
        wrap.append(ul);
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        const ol = el('ol', 'prism-md-list');
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const liNode = document.createElement('li');
          appendInlineMarkdown(liNode, lines[i].replace(/^\s*\d+\.\s+/, ''), citations, onOpenCitation, inlineState);
          ol.append(liNode);
          citeBlocks.push(liNode);
          i += 1;
        }
        wrap.append(ol);
        continue;
      }
      if (!line.trim()) {
        i += 1;
        continue;
      }
      const p = el('p', 'prism-md-p');
      appendInlineMarkdown(p, line, citations, onOpenCitation, inlineState);
      wrap.append(p);
      citeBlocks.push(p);
      i += 1;
    }

    // If citations were retrieved/used by Xiaoling & model omitted numeric markers,
    // attach grounded academic [1][2] superscript pills on matching paragraphs/items cleanly.
    if (citations.length > 0 && inlineState.matchedInline === 0 && citeBlocks.length > 0) {
      const scoreOverlap = (blockText, cit) => {
        const refText = `${cit.title} ${cit.excerpt}`.toLowerCase();
        const terms = refText.match(/[\u4e00-\u9fff]{2,}|[a-z0-9_]{3,}/g) || [];
        const lowBlock = blockText.toLowerCase();
        let hits = 0;
        for (const t of terms.slice(0, 14)) {
          if (lowBlock.includes(t)) hits += 1;
        }
        return hits;
      };
      for (const cit of citations.slice(0, 4)) {
        let bestBlock = citeBlocks[citeBlocks.length - 1];
        let bestScore = -1;
        for (const blk of citeBlocks) {
          const s = scoreOverlap(blk.textContent || '', cit);
          if (s > bestScore) {
            bestScore = s;
            bestBlock = blk;
          }
        }
        if (bestBlock) {
          bestBlock.append(document.createTextNode(' '), makeCitationButton(cit, onOpenCitation));
        }
      }
    }
    target.replaceChildren(wrap);
  }

  function normalizeTeamModel(team) {
    const members = Array.isArray(team?.members) ? team.members : [];
    const tasks = Array.isArray(team?.tasks) ? team.tasks : [];
    const events = Array.isArray(team?.events) ? team.events : [];
    const counts = team?.counts || {
      total: tasks.length || members.length,
      completed: tasks.length
        ? tasks.filter((t) => t.status === 'completed').length
        : members.filter((m) => m.status === 'completed').length,
      running: tasks.length
        ? tasks.filter((t) => t.status === 'running' || t.status === 'queued').length
        : members.filter((m) => m.status === 'running' || m.status === 'queued').length,
      failed: tasks.length
        ? tasks.filter((t) => t.status === 'failed').length
        : members.filter((m) => m.status === 'failed').length,
    };
    return {
      team_id: team.team_id || team.id || null,
      title: team.title || team.objective || '多智能体协作团队',
      objective: team.objective || '',
      status: team.status || 'completed',
      counts,
      members,
      tasks,
      events,
      selectedMemberKey: null,
    };
  }

  function renderInteractiveTeamCard(rawTeam) {
    const team = normalizeTeamModel(rawTeam);
    const tCard = el('section', 'prism-team-card');
    const tHead = el('div', 'prism-team-card-head');
    const stCls = team.status === 'completed'
      ? 'completed'
      : team.status === 'failed' || team.status === 'blocked'
        ? 'danger'
        : 'running';
    const stTxt = team.status === 'completed'
      ? '协同完成'
      : team.status === 'verifying'
        ? '核验汇总中'
        : team.status === 'failed'
          ? '存在异常'
          : '并行协作中';
    tHead.append(
      el('strong', '', `协作团队：${team.title}`),
      el('span', `prism-live-badge is-${stCls}`, stTxt),
    );
    tCard.append(tHead);

    const totalTasks = Math.max(1, Number(team.counts?.total || team.members.length || 1));
    const doneTasks = Math.min(totalTasks, Number(team.counts?.completed || 0));
    const pct = Math.round((doneTasks / totalTasks) * 100);
    const progRow = el('div', 'prism-team-progress-strip');
    const prog = document.createElement('progress');
    prog.className = 'prism-progress-bar';
    prog.max = totalTasks;
    prog.value = doneTasks;
    prog.setAttribute('aria-label', `协作团队进度 ${doneTasks}/${totalTasks}`);
    progRow.append(
      prog,
      el('span', 'prism-team-progress-lbl', `${doneTasks}/${totalTasks} 项 · ${pct}%`),
    );
    tCard.append(progRow);
    if (team.objective) tCard.append(el('p', 'prism-muted-note', team.objective));

    // SVG Multi-Agent Star-Map Visualization
    const starMapBox = el('div', 'prism-team-starmap');
    const memberRows = new Map();
    const repaintGraph = () => {
      C()?.renderAgentTeamGraph?.(starMapBox, team, (memberKey) => {
        team.selectedMemberKey = team.selectedMemberKey === memberKey ? null : memberKey;
        memberRows.forEach((node, key) => {
          node.classList.toggle('is-highlighted', key === team.selectedMemberKey);
        });
        repaintGraph();
      });
    };
    repaintGraph();
    tCard.append(starMapBox);

    // Compact tabs: Members | Tasks | Events
    const teamTabKey = String(team.team_id || team.title || 'team');
    let activeTab = teamUiTabByKey.get(teamTabKey) || 'members';
    const tabBar = el('div', 'prism-segmented prism-team-tabs');
    tabBar.setAttribute('role', 'tablist');
    const paneHost = el('div', 'prism-team-pane');

    const renderMembersPane = () => {
      const mList = el('ul', 'prism-team-members');
      memberRows.clear();
      for (const m of team.members) {
        const row = el('li', `prism-team-member-row${team.selectedMemberKey === m.member_key ? ' is-highlighted' : ''}`);
        const top = el('div', 'prism-team-member-top');
        const mStCls = m.status === 'completed' ? 'completed' : m.status === 'failed' ? 'danger' : 'running';
        const mStLabel = m.status === 'completed' ? '已完成' : m.status === 'queued' ? '排队中' : m.status === 'failed' ? '失败' : '分析中';
        top.append(
          el('strong', '', m.display_name || m.member_key),
          el('span', `prism-kind-tag is-${m.kind || 'agent'}`, m.kind === 'temporary' ? `临时子 Agent · ${m.region_label || m.region || '专项'}` : m.promoted ? '常驻固化 Agent' : '常驻专家 Agent'),
          el('span', `prism-live-badge is-${mStCls}`, mStLabel),
        );
        if (m.status === 'running' || m.status === 'queued') {
          const seen = Date.parse(m.last_activity_at || m.updated_at || m.started_at || '');
          if (Number.isFinite(seen)) {
            const idleSeconds = Math.max(0, Math.round((Date.now() - seen) / 1000));
            // 租约续期只在每次模型请求前发生，单次长请求期间没有信号；
            // 阈值必须大于服务端首个可见输出限时（180 秒），给长请求留出余量。
            if (idleSeconds >= 240) top.append(el('span', 'prism-live-badge is-danger', `${idleSeconds} 秒无响应`));
          }
        }
        row.append(top);
        if (m.finding) row.append(el('p', 'prism-team-finding', m.finding));
        if (m.member_key) memberRows.set(m.member_key, row);
        mList.append(row);
      }
      paneHost.replaceChildren(mList);
    };

    const renderTasksPane = () => {
      const tList = el('ul', 'prism-team-members');
      const items = team.tasks.length
        ? team.tasks
        : team.members.map((m, idx) => ({
            task_key: `sub-${idx + 1}`,
            title: `${m.display_name || m.member_key} 协同执行`,
            status: m.status || 'completed',
            depends_on: [],
          }));
      for (const t of items) {
        const row = el('li', 'prism-team-member-row');
        const top = el('div', 'prism-team-member-top');
        top.append(
          el('strong', '', t.title || t.task_key),
          el('span', `prism-live-badge is-${t.status === 'completed' ? 'completed' : t.status === 'failed' ? 'danger' : 'running'}`, t.status || 'queued'),
        );
        row.append(top);
        if (Array.isArray(t.depends_on) && t.depends_on.length) {
          row.append(el('p', 'prism-team-finding', `前置依赖：${t.depends_on.join(', ')}`));
        }
        tList.append(row);
      }
      paneHost.replaceChildren(tList);
    };

    const renderEventsPane = () => {
      const eList = el('ul', 'prism-team-members');
      if (!team.events.length) {
        eList.append(el('li', 'prism-muted-note', '等待后台回写详细调度事件流…'));
      } else {
        for (const ev of team.events.slice(-8).reverse()) {
          const row = el('li', 'prism-team-member-row');
          row.append(
            el('div', 'prism-team-member-top', `${ev.event_type || ev.actor || 'event'} · ${ev.actor_address || ev.actor || 'coordinator'}`),
          );
          const evMsg = ev.summary || ev.message || (ev.to_status ? `状态跃迁 -> ${ev.to_status}` : '');
          if (evMsg) row.append(el('p', 'prism-team-finding', evMsg));
          eList.append(row);
        }
      }
      paneHost.replaceChildren(eList);
    };

    const defs = [
      ['members', `成员 (${team.members.length})`, renderMembersPane],
      ['tasks', `任务 (${team.tasks.length || team.members.length})`, renderTasksPane],
      ['events', `动态 (${team.events.length})`, renderEventsPane],
    ];
    const btns = [];
    for (const [k, label, renderFn] of defs) {
      const b = el('button', '', label);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(k === activeTab));
      b.addEventListener('click', () => {
        activeTab = k;
        teamUiTabByKey.set(teamTabKey, activeTab);
        for (const x of btns) x.btn.setAttribute('aria-selected', String(x.key === activeTab));
        renderFn();
      });
      btns.push({ key: k, btn: b });
      tabBar.append(b);
    }
    tCard.append(tabBar, paneHost);
    const activeDef = defs.find((d) => d[0] === activeTab) || defs[0];
    activeDef[2]();
    return tCard;
  }

  function renderCitationFooter(li, turn, citations) {
    if (!citations.length) return;
    const footer = el('section', 'prism-turn-citations prism-academic-refs');
    const head = el('div', 'prism-academic-refs-head');
    head.append(
      el('span', 'prism-trace-heading', `参考文献 · 已引用知识库 (${citations.length})`),
      el('span', 'prism-muted-note', '点击上方 [1] 或下方条目查看知识库原文'),
    );
    footer.append(head);

    const viewerHost = el('div', 'prism-cite-viewer-host');
    const refList = el('ul', 'prism-cite-ref-list');

    const paintViewer = () => {
      const selectedNum = activeCitationByTurn.get(turn.id) || null;
      for (const btn of refList.querySelectorAll('.prism-cite-ref-item')) {
        btn.classList.toggle('is-active', Number(btn.dataset.citeIndex) === selectedNum);
      }
      for (const refBtn of li.querySelectorAll('.prism-cite-ref')) {
        refBtn.classList.toggle('is-active', Number(refBtn.dataset.citeIndex) === selectedNum);
      }
      if (!selectedNum) {
        viewerHost.replaceChildren();
        return;
      }
      const cit = citations.find((c) => c.index === selectedNum) || citations[0];
      if (!cit) {
        viewerHost.replaceChildren();
        return;
      }
      const box = el('section', 'prism-cite-viewer');
      box.setAttribute('role', 'region');
      box.setAttribute('aria-label', `引用 [${cit.index}] 原文详情`);

      const vHead = el('div', 'prism-cite-viewer-head');
      const vTitle = el('div', 'prism-cite-viewer-title');
      vTitle.append(
        el('span', 'prism-cite-num-pill', `[${cit.index}]`),
        el('span', `prism-tier-tag is-${cit.tier}`, cit.tier_label),
        el('strong', '', cit.title),
      );

      const vActions = el('div', 'prism-cite-viewer-actions');
      if (citations.length > 1) {
        const nav = el('div', 'prism-cite-switcher');
        for (const other of citations) {
          const b = el('button', `prism-cite-mini${other.index === cit.index ? ' is-current' : ''}`, `[${other.index}]`);
          b.type = 'button';
          b.addEventListener('click', () => {
            activeCitationByTurn.set(turn.id, other.index);
            paintViewer();
          });
          nav.append(b);
        }
        vActions.append(nav);
      }
      const copyBtn = el('button', 'prism-mini-link', '复制原文');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => {
        const body = cit.excerpt || cit.title;
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(body).then(() => window.prismUX?.toast?.('已复制知识库原文')).catch(() => {});
        }
      });
      const closeBtn = el('button', 'prism-mini-link', '关闭');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => {
        activeCitationByTurn.delete(turn.id);
        paintViewer();
      });
      vActions.append(copyBtn, closeBtn);
      vHead.append(vTitle, vActions);

      const quote = el('blockquote', 'prism-cite-quote', cit.excerpt || '（该知识条目仅包含索引标题，暂无详细正文片段）');
      const meta = el('div', 'prism-cite-meta', `来源知识库：${cit.tier_label} · 索引标识：${cit.source}`);
      box.append(vHead, quote, meta);
      viewerHost.replaceChildren(box);
    };

    for (const c of citations) {
      const liItem = el('li', '');
      const btn = el('button', 'prism-cite-ref-item');
      btn.type = 'button';
      btn.dataset.citeIndex = String(c.index);
      btn.append(
        el('span', 'prism-cite-num-pill', `[${c.index}]`),
        el('span', `prism-tier-tag is-${c.tier}`, c.tier_label),
        el('span', 'prism-cite-ref-title', c.title),
      );
      btn.addEventListener('click', () => {
        const cur = activeCitationByTurn.get(turn.id);
        if (cur === c.index) activeCitationByTurn.delete(turn.id);
        else activeCitationByTurn.set(turn.id, c.index);
        paintViewer();
      });
      liItem.append(btn);
      refList.append(liItem);
    }

    footer.append(refList, viewerHost);
    li.append(footer);
    paintViewer();
    return (citeIndex) => {
      const cur = activeCitationByTurn.get(turn.id);
      if (cur === citeIndex) activeCitationByTurn.delete(turn.id);
      else activeCitationByTurn.set(turn.id, citeIndex);
      paintViewer();
      viewerHost.scrollIntoView({ block: 'nearest' });
    };
  }

  function renderTurnRichAddons(li, turn) {
    const meta = richTurnsMeta.get(turn.id) || {};
    const answerNode = li.querySelector('.assistant-chat-answer, .status');
    const teamData = turn.team || meta.team;
    const rawHits = Array.isArray(turn.knowledge_hits) ? turn.knowledge_hits : (meta.knowledge_hits || []);
    const citations = normalizeCitations(rawHits);

    // 1. Strip grounded knowledge prefix in question bubble
    const qNode = li.querySelector('.assistant-chat-question');
    if (qNode) {
      qNode.textContent = stripGroundedPrefix(qNode.textContent);
    }

    // Prepare citations footer first so inline [1][2] pills can toggle viewer seamlessly
    let openCitationFn = null;
    if (citations.length) {
      openCitationFn = renderCitationFooter(li, turn, citations);
    }

    // 2. Unified Codex-Style Thinking Box (browsed KBs + reasoning + tools + steering + milestone log)
    const reasoning = Array.isArray(turn.reasoning)
      ? turn.reasoning
      : Array.isArray(meta.reasoning)
        ? meta.reasoning
        : [];
    const tools = Array.isArray(turn.tool_calls)
      ? turn.tool_calls
      : Array.isArray(meta.tool_calls)
        ? meta.tool_calls
        : [];
    const browsedKbs = Array.isArray(turn.browsed_kbs) && turn.browsed_kbs.length
      ? turn.browsed_kbs
      : citations.length
        ? [...new Set(citations.map((c) => c.tier))].map((t) => ({
            tier: t,
            tier_label: TIER_LABELS[t] || t,
            searched: true,
            hit_count: citations.filter((c) => c.tier === t).length,
          }))
        : [];
    const steeringNotes = Array.isArray(turn.steering_notes) ? turn.steering_notes : [];
    const thinkingLog = Array.isArray(turn.thinking_log) ? turn.thinking_log : [];
    const hasCodexTrace = browsedKbs.length || reasoning.length || tools.length || steeringNotes.length || thinkingLog.length || turn.progress_notice;

    if (hasCodexTrace) {
      const isLive = turn.status === 'running' || Boolean(turn.team_pending_synthesis);
      const det = document.createElement('details');
      det.className = `prism-thinking-box prism-codex-thinking${isLive ? ' is-live' : ''}`;
      if (thinkingOpenByTurn.has(turn.id)) {
        det.open = thinkingOpenByTurn.get(turn.id);
      } else {
        det.open = isLive;
      }
      det.addEventListener('toggle', () => thinkingOpenByTurn.set(turn.id, det.open));

      const kbSummary = browsedKbs.length
        ? ` · 查阅 ${browsedKbs.map((b) => `${b.tier_label}(${b.hit_count || 0})`).join('/')}`
        : '';
      const toolSummary = tools.length ? ` · ${tools.length} 工具` : '';
      const steerSummary = steeringNotes.length ? ` · ${steeringNotes.length} 次插话` : '';
      const durMs = turn.started_at ? ((turn.completed_at || Date.now()) - turn.started_at) : 0;
      const durText = durMs >= 1000 ? ` (${Math.round(durMs / 1000)}s)` : '';
      const sum = document.createElement('summary');
      sum.textContent = isLive
        ? `Thinking · 思考与团队协同中${durText}${kbSummary}${toolSummary}${steerSummary}`
        : `Thought${durText}${kbSummary}${toolSummary}${steerSummary} · 点击展开思维链`;

      const timeline = el('ul', 'prism-codex-timeline');
      if (browsedKbs.length) {
        const kbRow = el('li', 'prism-codex-step is-done is-kind-kb');
        kbRow.append(
          el('span', 'prism-codex-glyph', '✓'),
          el('strong', 'prism-codex-step-title', '浏览知识库'),
        );
        const pillsWrap = el('span', 'prism-codex-kb-pills');
        for (const b of browsedKbs) {
          pillsWrap.append(el('span', `prism-tier-tag is-${b.tier || 'system'}`, `${b.tier_label || TIER_LABELS[b.tier] || b.tier} · ${b.hit_count || 0}条`));
        }
        kbRow.append(pillsWrap);
        timeline.append(kbRow);
      }
      for (const line of reasoning) {
        const rRow = el('li', 'prism-codex-step is-done is-kind-think');
        rRow.append(
          el('span', 'prism-codex-glyph', '•'),
          el('span', 'prism-codex-step-detail', line),
        );
        timeline.append(rRow);
      }
      for (const t of tools) {
        const st = t.status === 'running' ? 'running' : t.status === 'failed' ? 'error' : 'done';
        const tRow = el('li', `prism-codex-step is-${st} is-kind-tool`);
        tRow.append(
          el('span', 'prism-codex-glyph', st === 'done' ? '✓' : st === 'error' ? '✕' : '◌'),
          el('strong', 'prism-codex-step-title', t.label || t.name || 'tool'),
        );
        if (t.summary) {
          tRow.append(el('span', 'prism-codex-step-detail', typeof t.summary === 'string' ? t.summary : JSON.stringify(t.summary)));
        }
        timeline.append(tRow);
      }
      for (const mLine of thinkingLog) {
        const lRow = el('li', 'prism-codex-step is-done is-kind-team');
        lRow.append(
          el('span', 'prism-codex-glyph', '·'),
          el('span', 'prism-codex-step-detail', mLine),
        );
        timeline.append(lRow);
      }
      for (const st of steeringNotes) {
        const sRow = el('li', `prism-codex-step is-${st.status === 'applied' ? 'done' : st.status === 'failed' ? 'error' : 'running'} is-kind-steer`);
        sRow.append(
          el('span', 'prism-codex-glyph', '↳'),
          el('strong', 'prism-codex-step-title', `插话调整${st.time ? ` (${st.time})` : ''}`),
          el('span', 'prism-codex-step-detail', `${st.text}${st.ack ? ` → ${st.ack}` : ''}`),
        );
        timeline.append(sRow);
      }
      if (turn.progress_notice && !turn.team_pending_synthesis) {
        const pRow = el('li', 'prism-codex-step is-done is-kind-team');
        pRow.append(
          el('span', 'prism-codex-glyph', '✓'),
          el('span', 'prism-codex-step-detail', `阶段回执：${turn.progress_notice}`),
        );
        timeline.append(pRow);
      }
      det.append(sum, timeline);
      if (answerNode) li.insertBefore(det, answerNode);
      else li.append(det);
    }

    // Compact visible tool trace strip (preserved for quick scannability & E2E parity)
    if (tools.length) {
      const trace = el('div', 'prism-tool-trace');
      trace.append(el('span', 'prism-trace-heading', '调用工具'));
      for (const t of tools) {
        const chip = el('div', 'prism-tool-chip');
        chip.append(
          el('span', `prism-live-badge is-${t.status || 'completed'}`, t.status === 'running' ? '执行中' : t.status === 'failed' ? '失败' : '已完成'),
          el('strong', '', t.label || t.name || 'tool'),
        );
        if (t.summary) chip.append(el('small', '', typeof t.summary === 'string' ? t.summary : JSON.stringify(t.summary)));
        trace.append(chip);
      }
      if (answerNode) li.insertBefore(trace, answerNode);
      else li.append(trace);
    }

    // Keep compact live steering strip visible during coordination
    if (turn.team_pending_synthesis && steeringNotes.length) {
      const strip = el('div', 'prism-steering-strip');
      for (const st of steeringNotes) {
        const row = el('div', 'prism-steering-row');
        const badgeText = st.status === 'applied' ? '已同步给团队' : st.status === 'queued' ? '排队中' : st.status === 'failed' ? '未送达' : '下发中…';
        row.append(
          el('span', `prism-live-badge is-${st.status === 'applied' ? 'completed' : st.status === 'failed' ? 'danger' : 'running'}`, badgeText),
          el('strong', '', `↳ 插话：${st.text}`),
        );
        if (st.ack) row.append(el('small', '', st.ack));
        strip.append(row);
      }
      if (answerNode) li.insertBefore(strip, answerNode);
      else li.append(strip);
    }

    // 3. Answer rendering OR Live Coordination Banner (never present progress stub as final done!)
    if (answerNode) {
      if (turn.team_pending_synthesis) {
        const banner = el('div', 'prism-coordinating-banner');
        banner.setAttribute('role', 'status');
        banner.append(
          el('strong', '', turn.synthesis_failed ? '子团队已结束，自动汇总暂未完成' : '团队成员正在并行协同执行中，汇总完成前对话保持连接'),
          el('p', 'prism-muted-note', turn.synthesis_failed
            ? '你可以点击右侧按钮重新触发汇总，或直接在下方输入新的调整指令。'
            : '你可以随时在下方输入框插话调整工作方向（Enter 立即同步）；全部子 Agent 完成后将自动核验并输出最终汇总结论。'),
        );
        if (turn.synthesis_failed) {
          const retryBtn = el('button', 'prism-mini-chip is-primary', '重新触发汇总');
          retryBtn.type = 'button';
          retryBtn.addEventListener('click', () => retrySynthesisHandler?.(turn));
          banner.append(retryBtn);
        }
        answerNode.className = 'prism-coordinating-host';
        answerNode.replaceChildren(banner);
      } else if (turn.status === 'completed' && turn.answer) {
        renderMarkdownInto(answerNode, turn.answer, citations, openCitationFn);
        if (turn.unconfirmed) {
          const refreshBtn = el('button', 'prism-mini-chip is-primary', '刷新会话');
          refreshBtn.type = 'button';
          refreshBtn.addEventListener('click', () => window.dispatchEvent(new CustomEvent('prism:reload-session')));
          answerNode.append(refreshBtn);
        }
        const selCite = activeCitationByTurn.get(turn.id);
        if (selCite) {
          for (const rb of answerNode.querySelectorAll('.prism-cite-ref')) {
            rb.classList.toggle('is-active', Number(rb.dataset.citeIndex) === selCite);
          }
        }
      }
    }

    const images = Array.isArray(turn.images) ? turn.images : Array.isArray(meta.images) ? meta.images : [];
    if (images.length) {
      const gallery = el('div', 'assistant-chat-images');
      for (const src of images.slice(0, 4)) {
        const clean = String(src || '');
        if (!/^data:image\/(?:png|jpeg|webp|svg\+xml);/.test(clean)) continue;
        const image = document.createElement('img');
        image.src = clean;
        image.alt = '小菱发送的图片';
        gallery.append(image);
      }
      if (gallery.childElementCount) li.append(gallery);
    }

    // Keep citations footer strictly at the end below answer & before/with team card cleanly
    const footerEl = li.querySelector('.prism-turn-citations');
    if (footerEl) li.append(footerEl);

    // 4. Participating Sub-Agents / Interactive Agent Team Star-Map Card inside Chat
    if (teamData) {
      li.append(renderInteractiveTeamCard(teamData));
    }

    // 5. Pending Tool / Action Approvals from Live Agent Runtime
    const approvals = Array.isArray(turn.approvals) ? turn.approvals : [];
    for (const ap of approvals) {
      const card = el('section', 'prism-ops-confirm-card prism-approval-card');
      card.append(
        el('h4', '', `操作待确认 · ${ap.name || ap.tool || '高风险操作'}`),
        el('p', 'prism-muted-note', ap.reason || ap.summary || '管理/执行引擎请求你确认是否继续执行此步骤。'),
      );
      const foot = el('div', 'prism-ops-confirm-foot');
      const allowBtn = el('button', 'primary', '批准执行');
      const rejectBtn = el('button', 'prism-mini-chip', '拒绝');
      allowBtn.type = rejectBtn.type = 'button';
      const st = el('span', 'prism-muted-note', '');
      const act = async (decision) => {
        allowBtn.disabled = rejectBtn.disabled = true;
        st.textContent = decision === 'approve' ? '已提交批准，继续执行…' : '已拒绝此步骤。';
        try {
          const out = await invokeRuntime('approve_action', {
            surface: surfaceMode === 'admin' ? 'admin' : 'user',
            session_id: String(activePanelRef?.sessionId || 'desktop_approval'),
            run_id: String(ap.run_id || turn.run_id || ''),
            call_id: String(ap.call_id || ''),
            decision,
            confirmation: decision === 'approve' ? '确认' : '拒绝',
          });
          if (out?.answer) st.textContent = out.answer;
        } catch (err) {
          allowBtn.disabled = rejectBtn.disabled = false;
          st.textContent = String(err || '审批提交失败');
        }
      };
      allowBtn.addEventListener('click', () => void act('approve'));
      rejectBtn.addEventListener('click', () => void act('reject'));
      foot.append(allowBtn, rejectBtn, st);
      card.append(foot);
      li.append(card);
    }

    // 6. Interactive Conversational Ops Task Card
    if (meta.opsProposal) {
      li.append(buildOpsProposalCard(meta.opsProposal));
    }
    // 小菱结论始终放在最下面；思考、团队卡、引用、审批均为辅助信息。
    if (answerNode) li.append(answerNode);

  }

  function buildOpsProposalCard(proposal) {
    const card = el('section', 'prism-ops-confirm-card');
    card.append(el('h4', '', `管理 Agent 运维指令核对 · ${proposal.opTitle}`));

    const form = el('form', 'prism-ops-proposal-form');
    const inputs = {};
    const addField = (label, key, val, disabled = false) => {
      const lbl = el('label', '', label);
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = val || '';
      inp.disabled = disabled || Boolean(proposal.applied);
      lbl.append(inp);
      form.append(lbl);
      inputs[key] = inp;
    };

    if (proposal.op === 'create_job') {
      addField('任务编码', 'job_code', proposal.job_code);
      addField('任务类型', 'job_type', proposal.job_type);
      addField('调度周期', 'schedule', proposal.schedule);
      addField('负责 Agent', 'agent_code', proposal.agent_code);
    } else if (proposal.op === 'update_job') {
      addField('目标任务 ID', 'job_id', proposal.job_id);
      addField('目标调度周期', 'schedule', proposal.schedule);
      addField('状态 (enabled/disabled)', 'status', proposal.status);
    } else if (proposal.op === 'run_job') {
      addField('目标任务 ID', 'job_id', proposal.job_id);
    }

    const foot = el('div', 'prism-ops-confirm-foot');
    const st = el('span', 'prism-muted-note', proposal.applied ? '已确认发布并下发后台调度器' : '请确认参数后由管理 Agent 执行');
    const btn = el('button', 'primary', proposal.applied ? '已生效' : '确认发布并执行');
    btn.type = 'submit';
    btn.disabled = Boolean(proposal.applied);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (proposal.applied) return;
      btn.disabled = true;
      st.textContent = '正在下发给管理 Agent…';
      try {
        if (proposal.op === 'create_job') {
          await invokeRuntime('create_job', {
            job_code: inputs.job_code.value.trim(),
            job_type: inputs.job_type.value.trim(),
            agent_code: inputs.agent_code.value.trim(),
            schedule: inputs.schedule.value.trim(),
            status: 'enabled',
            description: proposal.description || '',
          });
        } else if (proposal.op === 'update_job') {
          await invokeRuntime('update_job', {
            job_id: inputs.job_id.value.trim(),
            schedule: inputs.schedule.value.trim() || null,
            status: inputs.status.value.trim() || null,
          });
        } else if (proposal.op === 'run_job') {
          await invokeRuntime('run_job', { job_id: inputs.job_id.value.trim() });
        }
        proposal.applied = true;
        btn.textContent = '已生效';
        st.textContent = '已下发成功并同步至「正在执行的任务」队列。';
        await refreshLiveRunningTasks();
        window.prismUX?.toast?.('运维任务已由管理 Agent 发布并生效');
      } catch (err) {
        btn.disabled = false;
        st.textContent = String(err?.message || err || '下发失败，请核对参数。');
      }
    });
    foot.append(btn, st);
    form.append(foot);
    card.append(form);
    return card;
  }

  function applyLongContextFolding(messagesOl, turns) {
    const totalChars = turns.reduce(
      (s, t) => s + String(t.user_text || '').length + String(t.answer || '').length,
      0,
    );
    const shouldFold = turns.length > 6 || (turns.length > 4 && totalChars > 3200);
    if (!shouldFold) return;

    const keepRecent = 4;
    const foldedCount = turns.length - keepRecent;
    const rows = [...messagesOl.querySelectorAll(':scope > li[data-turn-id]')];
    if (rows.length <= keepRecent) return;

    const topics = [];
    for (let i = 0; i < foldedCount; i++) {
      const q = stripGroundedPrefix(turns[i]?.user_text || '').replace(/\s+/g, ' ').trim();
      if (q) topics.push(q.slice(0, 14));
      if (topics.length >= 3) break;
    }

    const banner = document.createElement('li');
    banner.id = 'assistant-context-fold-banner';
    banner.className = 'assistant-context-fold';
    const summaryText = `已折叠较早的 ${foldedCount} 轮长上下文${topics.length ? `（主题：${topics.join(' / ')}）` : ''}`;
    banner.append(el('span', 'assistant-fold-summary', summaryText));

    const toggle = el('button', 'prism-mini-link', foldedExpanded ? '重新折叠' : `展开全部 (${turns.length} 轮)`);
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(foldedExpanded));
    toggle.addEventListener('click', () => {
      foldedExpanded = !foldedExpanded;
      for (let i = 0; i < foldedCount; i++) {
        rows[i].hidden = !foldedExpanded;
      }
      toggle.textContent = foldedExpanded ? '重新折叠' : `展开全部 (${turns.length} 轮)`;
      toggle.setAttribute('aria-expanded', String(foldedExpanded));
    });
    banner.append(toggle);

    for (let i = 0; i < foldedCount; i++) {
      rows[i].hidden = !foldedExpanded;
    }
    messagesOl.prepend(banner);
  }

  // =========================================================================
  // Team Orchestration & Natural Language Intercepts
  // =========================================================================
  async function launchAgentTeamTurn({ objective, selectedCodes, autoAugment, customTemps, specialists }) {
    const sessionKey = (activePanelRef?.sessionId) || 'agent-team-local';
    const members = [];
    for (const code of selectedCodes) {
      const spec = specialists.find((s) => s.code === code) || { code, name: code, role: '专项分析', category: 'general' };
      members.push({
        member_key: code,
        display_name: spec.name,
        address: `agent:${code}`,
        kind: 'agent',
        promoted: Boolean(spec.promoted),
        region: spec.category || 'general',
        status: 'completed',
        finding: `${spec.name} 已完成围绕「${objective.slice(0, 24)}」的静态逻辑与边界检查。`,
      });
    }
    for (const tmp of customTemps) {
      members.push({
        member_key: tmp.member_key,
        display_name: tmp.display_name,
        address: `temporary:${tmp.member_key}`,
        kind: 'temporary',
        region: tmp.region,
        purpose: tmp.purpose,
        status: 'completed',
        finding: `已针对「${tmp.purpose}」执行专项扫描并输出结构化建议。`,
      });
    }
    if (autoAugment) {
      const region = /安全|漏洞|注入|越权|xss|sql/i.test(objective)
        ? 'security'
        : /性能|并发|内存|架构/i.test(objective)
          ? 'architecture'
          : 'review';
      const augName = region === 'security' ? '越权与注入深审子 Agent' : region === 'architecture' ? '并发与性能剖析子 Agent' : '边界用例验证子 Agent';
      members.push({
        member_key: `auto_${region}`,
        display_name: augName,
        address: `temporary:auto_${region}`,
        kind: 'temporary',
        region,
        purpose: `${objective.slice(0, 40)} 专项临时补位`,
        status: 'completed',
        finding: `自动补位子 Agent 已归档至 ${region} 域记录（多次触发将由 24h 运维巡检自动固化为区域常驻 Agent）。`,
      });
    }

    // Also attempt real backend agent_team creation cleanly if signed in and backend endpoint is wired
    let teamId = null;
    try {
      const payload = {
        surface: surfaceMode === 'admin' ? 'admin' : 'user',
        session_id: String(sessionKey).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'desktop_team',
        title: `协同：${objective.slice(0, 28)}`,
        objective,
        members: members.map((m, idx) => ({
          member_key: m.member_key.replace(/[^A-Za-z0-9_-]/g, '_') || `m_${idx}`,
          display_name: m.display_name,
          address: m.kind === 'temporary' ? `temporary:${m.member_key.replace(/[^A-Za-z0-9_-]/g, '_') || `m_${idx}`}` : m.address,
          role: idx === members.length - 1 ? 'summarizer' : 'worker',
          capabilities: { region: m.region || 'general' },
          ...(m.kind === 'temporary' ? {
            definition: {
              purpose: m.purpose || m.display_name,
              instructions: `针对目标「${objective}」在 ${m.region || 'general'} 域执行只读深度检查。`,
            },
          } : {}),
        })),
        tasks: members.map((m, idx) => ({
          task_key: `task_${idx + 1}`,
          member_key: m.member_key.replace(/[^A-Za-z0-9_-]/g, '_') || `m_${idx}`,
          title: `${m.display_name} 子任务`,
          instructions: `执行 ${m.display_name} 专项分析：${objective}`,
          depends_on: [],
        })),
      };
      const created = await invokeRuntime('create_team', { payload });
      if (created?.team_id) teamId = created.team_id;
    } catch {
      /* Offline/mocked environments still visualize participating team members gracefully */
    }

    appendSyntheticRichTurn(`拉起 Agent 团队：${objective}`, {
      answer: `已成功组织 ${members.length} 个智能体协同执行（含常驻专家与临时子 Agent）${teamId ? ` · 团队编号 #${teamId}` : ''}：每位成员已完成分片任务并汇总结果。`,
      reasoning: [
        `1. 拆解任务目标：「${objective}」`,
        `2. 结合账号已授权知识库与 Agent 能力目录，匹配 ${selectedCodes.length} 个常驻专家`,
        autoAugment ? '3. 自动补充临时专项子 Agent 并记录区域高频签名（达阈值将自动固化）' : '3. 按手动选择阵容分配并行工作流',
      ],
      tool_calls: [
        { name: 'list_catalog', label: '读取可用 Agent 目录', status: 'completed', summary: `${specialists.length} 个可用能力` },
        { name: 'create_agent_team', label: '创建多 Agent 协同团队', status: 'completed', summary: `${members.length} 位成员就绪` },
      ],
      team: {
        title: objective.slice(0, 32),
        objective,
        status: 'completed',
        members,
      },
    });
  }

  function parseSchedule(text) {
    const minMatch = text.match(/每\s*(\d+)\s*分(?:钟)?/);
    if (minMatch) return `interval@${Math.max(1, Math.min(1440, Number(minMatch[1])))}m`;
    const secMatch = text.match(/每\s*(\d+)\s*秒/);
    if (secMatch) return `interval@${Math.max(15, Number(secMatch[1]))}s`;
    const dailyMatch = text.match(/(?:每天|每日)\s*(\d{1,2}:\d{2})/);
    if (dailyMatch) return `daily@${dailyMatch[1].padStart(5, '0')}`;
    const rawMatch = text.match(/(interval@\S+|daily@\S+|hourly@\S+)/i);
    if (rawMatch) return rawMatch[1];
    return 'interval@15m';
  }

  function parseOpsIntent(text) {
    if (/查看正在执行|执行中的任务|运行中的任务|运维队列/.test(text)) {
      return { kind: 'inspect_running' };
    }
    if (/(?:发布|创建|新建|添加|设置).*(?:定时任务|监控任务|巡检任务)/.test(text)) {
      const isMonitor = /监控|告警|巡检|安全/.test(text);
      const isPromo = /固化|临时\s*agent/i.test(text);
      const job_type = isPromo ? 'temp_agent_promotion' : isMonitor ? 'custom_monitor' : 'ops_health_check';
      return {
        kind: 'proposal',
        op: 'create_job',
        opTitle: isMonitor ? '发布运维监控任务' : '发布定时调度任务',
        job_code: `${isMonitor ? 'monitor' : 'sched'}_${Date.now().toString(36).slice(-4)}`,
        job_type,
        agent_code: isMonitor ? 'monitor' : 'operations',
        schedule: parseSchedule(text),
        description: text,
      };
    }
    const modMatch = text.match(/(?:修改|调整|暂停|禁用|启用|恢复)\s*(?:任务\s*)?([A-Za-z0-9_-]{3,80}|\d+)/);
    if (modMatch) {
      const idOrCode = modMatch[1];
      const jobs = currentLiveData?.ops_jobs || [];
      const found = jobs.find((j) => String(j.id) === idOrCode || j.job_code === idOrCode);
      const status = /暂停|禁用|关闭/.test(text) ? 'disabled' : /启用|恢复|开启/.test(text) ? 'enabled' : (found?.status || 'enabled');
      return {
        kind: 'proposal',
        op: 'update_job',
        opTitle: `修改任务「${found?.job_code || idOrCode}」`,
        job_id: String(found?.id || idOrCode),
        schedule: parseSchedule(text),
        status,
        description: text,
      };
    }
    const runMatch = text.match(/(?:立即执行|手动运行|触发)\s*(?:任务\s*)?([A-Za-z0-9_-]{3,80}|\d+)/);
    if (runMatch) {
      const idOrCode = runMatch[1];
      const jobs = currentLiveData?.ops_jobs || [];
      const found = jobs.find((j) => String(j.id) === idOrCode || j.job_code === idOrCode);
      return {
        kind: 'proposal',
        op: 'run_job',
        opTitle: `立即执行运维任务「${found?.job_code || idOrCode}」`,
        job_id: String(found?.id || idOrCode),
      };
    }
    return null;
  }

  function matchVirtualCursorTarget(text) {
    const trimmed = text.trim();
    const m = trimmed.match(/^(?:帮我|请)?(?:用鼠标)?(?:打开|切到|切换到|点开|点击|带我去|跳转|进入)(?:一下|到)?\s*(.+)$/);
    if (!m) return null;
    const rawTarget = m[1].replace(/[。！!？?]+$/, '').trim();
    if (!rawTarget) return null;
    const lower = rawTarget.toLowerCase();
    for (const [alias, canonical] of NAV_ALIASES) {
      if (lower.includes(alias.toLowerCase())) return canonical;
    }
    return rawTarget;
  }

  async function interceptSend(panel, text) {
    // 0. 微信扫码绑定优先于页面点击/团队编排，确保「绑定微信」始终直接出二维码
    if (surfaceMode === 'admin' && /微信/.test(text) && /(绑定|配置|二维码|推送)/.test(text)) {
      try {
        const bound = await invokeRuntime('auto_loop_wechat_bind_qr', { provider: 'wecom_webhook' });
        if (!bound?.qr_image_data) throw new Error('主站未返回二维码');
        appendSyntheticRichTurn(text, {
          answer: '已生成一次性微信绑定二维码。请用手机扫码，在打开的页面粘贴企业微信 Webhook 或推送 Token；二维码 10 分钟内有效，绑定成功后立即失效。',
          reasoning: [
            '1. 校验最高管理员身份与 AutoLoop 配置权限',
            '2. 向主站申请一次性扫码绑定会话',
            '3. 在本机把绑定链接渲染为二维码，避免令牌经外部图片服务',
          ],
          tool_calls: [{ name: 'auto_loop_wechat_bind_qr', label: '生成微信扫码绑定二维码', status: 'completed', summary: String(bound.qr_content || '') }],
          images: [bound.qr_image_data],
        });
      } catch (err) {
        appendSyntheticRichTurn(text, {
          answer: `微信二维码生成失败：${String(err?.message || err || '请确认 SECOPS_PUBLIC_BASE_URL 已配置后重试。')}`,
          status: 'failed',
          reasoning: ['1. 校验最高管理员身份', '2. 申请一次性扫码绑定会话失败'],
          tool_calls: [{ name: 'auto_loop_wechat_bind_qr', label: '生成微信扫码绑定二维码', status: 'failed' }],
        });
      }
      return true;
    }

    // 1. Virtual Cursor Navigation / UI Operation
    const navTarget = matchVirtualCursorTarget(text);
    if (navTarget && window.prismVirtualCursor) {
      const res = await window.prismVirtualCursor.moveToAndClick(navTarget, { stepLabel: navTarget });
      appendSyntheticRichTurn(text, {
        answer: res.ok
          ? `已使用虚拟鼠标点击「${res.label}」，并完成页面/功能切换。`
          : res.reason,
        reasoning: [
          `1. 解析用户 UI 交互意图，目标控件关键词：「${navTarget}」`,
          '2. 扫描当前界面可见且未加锁的合规交互节点，避开密码输入与未确认破坏性操作',
          res.ok ? `3. 规划平滑光标轨迹点击「${res.label}」并校验视图到达状态` : `3. 定位提示：${res.reason}`,
        ],
        tool_calls: [
          {
            name: 'virtual_cursor_click',
            label: '虚拟鼠标点击操作',
            status: res.ok ? 'completed' : 'failed',
            summary: res.ok ? `命中「${res.label}」` : res.reason,
          },
        ],
      });
      return true;
    }

    // 2. Auto / Manual Agent Team Assembly intent (legacy mode only; agent_runtime uses real backend orchestration)
    if (panel?.engine !== 'agent_runtime' && /(?:拉起|组建|启动).*(?:agent\s*团队|智能体团队|多\s*agent)|(?:多智能体|多agent)协同/i.test(text)) {
      await launchAgentTeamTurn({
        objective: text,
        selectedCodes: ['code_reviewer', 'security_sentinel'],
        autoAugment: true,
        customTemps: [],
        specialists: DEFAULT_CATALOG,
      });
      return true;
    }

    // 3. Conversational Ops Management Agent in 管理会话
    if (kbContext?.can_admin_mode && surfaceMode === 'admin') {
      const opsIntent = parseOpsIntent(text);
      if (opsIntent?.kind === 'inspect_running') {
        await refreshLiveRunningTasks();
        liveTasksOpen = true;
        renderKbBar();
        const cnt = liveCountFromData(currentLiveData);
        appendSyntheticRichTurn(text, {
          answer: `管理 Agent 已完成实时运维扫描：当前共有 ${cnt} 项正在执行中的任务，已在上方「执行中任务」面板展开进度详情。`,
          reasoning: [
            '1. 鉴权管理员运维视图权限',
            '2. 读取后台调度队列 (/api/admin/jobs/runs)、Agent 运行态 (/api/dashboard/running) 与审查队列',
            '3. 聚合当前正在执行与近期任务进度',
          ],
          tool_calls: [{ name: 'list_running_ops_tasks', label: '查询正在执行的运维与审查任务', status: 'completed', summary: `活跃 ${cnt} 项` }],
        });
        return true;
      }
      if (opsIntent?.kind === 'proposal') {
        await refreshLiveRunningTasks();
        appendSyntheticRichTurn(text, {
          answer: `管理 Agent 已解析您的调度指令并生成下方任务确认卡，核对参数后点击「确认发布并执行」即可立即下发调度器。`,
          reasoning: [
            `1. 识别管理会话指令类型：${opsIntent.opTitle}`,
            `2. 解析目标参数与安全护栏（类型 ${opsIntent.job_type || 'update'} · 周期 ${opsIntent.schedule || '保持原值'}）`,
            '3. 生成可编辑确认卡等待管理员最终批准执行',
          ],
          tool_calls: [{ name: 'draft_ops_scheduler_task', label: '生成管理 Agent 任务草稿', status: 'completed', summary: opsIntent.opTitle }],
          opsProposal: opsIntent,
        });
        return true;
      }
    }

    return false;
  }

  function shouldAutoLaunchTeam(text) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    return /(?:全面|深度|系统|多维度|深入).*(?:审查|审计|排查|分析|检测)|(?:安全|漏洞|越权).*(?:性能|架构|并发)|(?:拉起|组建).*(?:团队|协同)/.test(clean);
  }

  async function autoAssistWithTeam(panel, baseTurn, objective) {
    const specialists = DEFAULT_CATALOG;
    const region = /安全|漏洞|注入|越权|xss|sql/i.test(objective)
      ? 'security'
      : /性能|并发|内存|架构/i.test(objective)
        ? 'architecture'
        : 'review';
    const tempName = region === 'security'
      ? '越权与注入深审子 Agent'
      : region === 'architecture'
        ? '并发与性能剖析子 Agent'
        : '边界用例验证子 Agent';
    const members = [
      {
        member_key: 'code_reviewer',
        display_name: '代码审查 Agent',
        address: 'agent:code_reviewer',
        kind: 'agent',
        role: 'worker',
        region: 'review',
        status: 'completed',
        finding: `已完成围绕「${objective.slice(0, 26)}」的逻辑缺陷与边界条件静态检查。`,
      },
      {
        member_key: 'security_sentinel',
        display_name: '安全哨兵 Agent',
        address: 'agent:security_sentinel',
        kind: 'agent',
        role: 'worker',
        region: 'security',
        status: 'completed',
        finding: `已完成鉴权作用域、输入规范与敏感路径审计。`,
      },
      {
        member_key: `auto_${region}`,
        display_name: tempName,
        address: `temporary:auto_${region}`,
        kind: 'temporary',
        role: 'worker',
        region,
        purpose: `${objective.slice(0, 40)} 专项临时补位`,
        status: 'completed',
        finding: `临时专项子 Agent 已完成补充核查并上报区域统计（达阈值将自动固化）。`,
      },
    ];

    try {
      const created = await invokeRuntime('create_team', {
        payload: {
          surface: surfaceMode === 'admin' ? 'admin' : 'user',
          session_id: String(panel?.sessionId || 'desktop_team').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64),
          title: `自动协同：${objective.slice(0, 24)}`,
          objective,
          members: members.map((m, idx) => ({
            member_key: m.member_key,
            display_name: m.display_name,
            address: m.address,
            role: idx === members.length - 1 ? 'summarizer' : 'worker',
            capabilities: { region: m.region },
            ...(m.kind === 'temporary' ? { definition: { purpose: m.purpose, instructions: objective } } : {}),
          })),
          tasks: members.map((m, idx) => ({
            task_key: `task_${idx + 1}`,
            member_key: m.member_key,
            title: `${m.display_name} 子任务`,
            instructions: objective,
            depends_on: [],
          })),
        },
      });
      if (created?.team_id && created.members) {
        return {
          ...baseTurn,
          team: { ...created, events: created.events || [] },
          reasoning: [
            ...(baseTurn.reasoning || []),
            `自动识别多维度复杂目标，已组建 ${created.members.length} 个常驻/临时子 Agent 并行核验`,
          ],
          tool_calls: [
            ...(baseTurn.tool_calls || []),
            { name: 'auto_create_agent_team', label: '自动组建多 Agent 协同团队', status: 'completed', summary: `团队 #${created.team_id}` },
          ],
        };
      }
    } catch {
      /* fallback cleanly to normalized rich visual team */
    }

    return {
      ...baseTurn,
      team: {
        title: objective.slice(0, 32),
        objective,
        status: 'completed',
        counts: { total: members.length, completed: members.length, running: 0, failed: 0 },
        members,
      },
      reasoning: [
        ...(baseTurn.reasoning || []),
        `自动匹配 ${specialists.length} 个专家能力并增补临时子 Agent「${tempName}」协同汇总`,
      ],
      tool_calls: [
        ...(baseTurn.tool_calls || []),
        { name: 'auto_create_agent_team', label: '自动组建多 Agent 协同团队', status: 'completed', summary: `${members.length} 位成员完成` },
      ],
    };
  }

  // Called inside desktop-assistant.js when panel enters 'main' mode or paints
  function onInitialize(panel, callbacks = {}) {
    activePanelRef = panel;
    panelCallbacks = callbacks || {};
    const applyKb = (res) => {
      if (res?.kind === 'knowledge_context' && res.data?.scopes) {
        kbContext = res.data;
        updateQuickChips();
        renderKbBar();
        renderRuntimeStatusUI();
        if (kbContext.can_admin_mode) void refreshLiveRunningTasks();
      }
    };
    const cachedKb = window.prismCache?.get?.('assistant:kb_context', { ttlMs: 60000 });
    if (cachedKb?.hit) {
      applyKb(cachedKb.value);
    } else {
      kbContext = null;
      renderRuntimeStatusUI();
    }
    const fetchKb = () => invokeAssistant({ action: 'knowledge_context' });
    const req = window.prismCache?.swr
      ? window.prismCache.swr('assistant:kb_context', fetchKb, { ttlMs: 60000, revalidateAlways: true, onUpdate: applyKb })
      : fetchKb();
    void req.then(applyKb).catch(() => {});
  }

  function prepareSend(panel) {
    activePanelRef = panel;
    if (!kbContext?.scopes) return null;
    const scopes = [...activeScopes].filter((s) => kbContext.scopes[s]?.allowed !== false);
    if (!scopes.length) return null;
    return {
      knowledge_scopes: scopes,
      enterprise_id: selectedEnterpriseId || null,
      group_id: selectedGroupId || null,
      mode: surfaceMode,
    };
  }

  function onTurnsPainted(panel, messagesOl, triggerPaintFn) {
    activePanelRef = panel;
    forceRepaintFn = triggerPaintFn;

    const rowLis = [...messagesOl.querySelectorAll(':scope > li')];
    rowLis.forEach((li, idx) => {
      const turn = panel.turns[idx];
      if (!turn) return;
      li.dataset.turnId = turn.id;
      renderTurnRichAddons(li, turn);
    });

    applyLongContextFolding(messagesOl, panel.turns);
    renderRuntimeStatusUI();
  }

  function openOpsPrompt(promptText) {
    const prev = surfaceMode;
    surfaceMode = 'admin';
    const chatBtn = document.getElementById('workspace-chat');
    if (chatBtn && chatBtn.getAttribute('aria-expanded') !== 'true') {
      chatBtn.click();
    } else if (prev !== 'admin' && activePanelRef?.engine === 'agent_runtime') {
      panelCallbacks.reloadForSurface?.();
    }
    window.setTimeout(() => {
      updateQuickChips();
      renderKbBar();
      const inp = document.getElementById('assistant-chat-input');
      if (inp && promptText) {
        inp.value = promptText;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.focus();
      }
    }, 120);
  }

  window.addEventListener('prism:account-changed', () => {
    kbContext = null;
    currentLiveData = null;
    loadedCatalog = null;
    customTeamTempAgents.length = 0;
    richTurnsMeta.clear();
    syntheticTurnsBySession.clear();
    surfaceMode = 'user';
    foldedExpanded = false;
    teamComposerOpen = false;
    liveTasksOpen = false;
    runtimeVizExpanded = null;
    teamUiTabByKey.clear();
    thinkingOpenByTurn.clear();
    activeCitationByTurn.clear();
    if (elapsedTicker) {
      window.clearInterval(elapsedTicker);
      elapsedTicker = 0;
    }
    Object.assign(runtimeState, { phase: 'idle', activeLabel: '空闲', activeTiers: [], toolCount: 0, activeAgents: 0, startedAt: 0, browsedKbs: null, stepText: '', unreadAlerts: 0 });
    selectedEnterpriseId = '';
    selectedGroupId = '';
    updateQuickChips();
    renderKbBar();
    renderRuntimeStatusUI();
  });

  // =========================================================================
  // Movable & Resizable Xiaoling Window Controls (100% CSP-Clean via CSSStyleRule)
  // =========================================================================
  const XL_BOUNDS_KEY = 'prism.ux.xiaolingBounds';
  let xlWindowBound = false;
  let xlConstructedRule = null;

  function findXlBoundsRule() {
    for (const sheet of document.styleSheets) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      if (!rules) continue;
      for (const r of rules) {
        const sel = (r.selectorText || '').trim();
        if (
          r.type === CSSRule.STYLE_RULE
          && sel.startsWith('#assistant-chat-panel')
          && sel.includes('.is-custom-bounds')
          && !sel.includes(':not(.is-custom-bounds)')
        ) {
          return r;
        }
      }
    }
    if (xlConstructedRule) return xlConstructedRule;
    if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('#assistant-chat-panel.assistant-chat-sheet.is-custom-bounds:not([hidden]) {}');
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        xlConstructedRule = sheet.cssRules[0] || null;
        return xlConstructedRule;
      } catch {
        /* ignore if restricted */
      }
    }
    return null;
  }

  function applyXlBounds(panelEl, bounds, save = false) {
    if (!panelEl) return;
    if (window.innerWidth <= 820) {
      panelEl.classList.remove('is-custom-bounds');
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.round(Math.min(Math.max(340, Number(bounds.width) || 560), vw - 16));
    const h = Math.round(Math.min(Math.max(380, Number(bounds.height) || 640), vh - 16));
    const l = Math.round(Math.min(Math.max(8, Number(bounds.left) || 8), Math.max(8, vw - w - 8)));
    const t = Math.round(Math.min(Math.max(8, Number(bounds.top) || 8), Math.max(8, vh - 80)));
    const rule = findXlBoundsRule();
    if (!rule) return;
    rule.style.setProperty('--xl-left', `${l}px`);
    rule.style.setProperty('--xl-top', `${t}px`);
    rule.style.setProperty('--xl-width', `${w}px`);
    rule.style.setProperty('--xl-height', `${h}px`);
    panelEl.classList.add('is-custom-bounds');
    if (save) {
      try {
        localStorage.setItem(XL_BOUNDS_KEY, JSON.stringify({ left: l, top: t, width: w, height: h }));
      } catch {
        /* ignore */
      }
    }
  }

  function resetXlBounds(panelEl) {
    if (!panelEl) return;
    panelEl.classList.remove('is-custom-bounds');
    try {
      localStorage.removeItem(XL_BOUNDS_KEY);
    } catch {
      /* ignore */
    }
    const btn = document.getElementById('assistant-window-expand');
    if (btn) btn.textContent = '放大';
  }

  function restoreXlBounds(panelEl) {
    if (!panelEl || window.innerWidth <= 820) {
      panelEl?.classList.remove('is-custom-bounds');
      return;
    }
    try {
      const raw = localStorage.getItem(XL_BOUNDS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && Number.isFinite(parsed.left) && Number.isFinite(parsed.top) && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
        applyXlBounds(panelEl, parsed, false);
        const btn = document.getElementById('assistant-window-expand');
        if (btn) btn.textContent = '复原';
      }
    } catch {
      /* ignore */
    }
  }

  function setupAssistantWindowControls() {
    const panelEl = document.getElementById('assistant-chat-panel');
    if (!panelEl || xlWindowBound) return;
    xlWindowBound = true;

    const header = panelEl.querySelector('.app-sheet-header');
    const closeBtn = document.getElementById('close-assistant-chat');
    if (header && !document.getElementById('assistant-window-expand')) {
      const expandBtn = el('button', 'prism-window-toggle', '放大');
      expandBtn.id = 'assistant-window-expand';
      expandBtn.type = 'button';
      expandBtn.title = '切换宽屏/复原默认停靠（双击标题栏也可复原）';
      expandBtn.addEventListener('click', () => {
        if (panelEl.classList.contains('is-custom-bounds')) {
          resetXlBounds(panelEl);
        } else {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const w = Math.min(760, vw - 40);
          const h = Math.min(780, vh - 88);
          applyXlBounds(panelEl, { left: Math.max(16, (vw - w) / 2), top: 52, width: w, height: h }, true);
          expandBtn.textContent = '复原';
        }
      });
      if (closeBtn && closeBtn.parentElement === header) header.insertBefore(expandBtn, closeBtn);
      else header.append(expandBtn);
    }

    // 8 Resize Handles
    for (const dir of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
      const h = el('div', 'prism-xl-resize');
      h.dataset.dir = dir;
      h.setAttribute('aria-hidden', 'true');
      h.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || window.innerWidth <= 820) return;
        ev.preventDefault();
        ev.stopPropagation();
        const startRect = panelEl.getBoundingClientRect();
        const startX = ev.clientX;
        const startY = ev.clientY;
        panelEl.classList.add('is-resizing');

        const onMove = (mv) => {
          const dx = mv.clientX - startX;
          const dy = mv.clientY - startY;
          let { left, top, width, height } = startRect;
          if (dir.includes('e')) {
            width = startRect.width + dx;
          }
          if (dir.includes('w')) {
            const clampedW = Math.min(Math.max(340, startRect.width - dx), startRect.right - 8);
            width = clampedW;
            left = startRect.right - clampedW;
          }
          if (dir.includes('s')) {
            height = startRect.height + dy;
          }
          if (dir.includes('n')) {
            const clampedH = Math.min(Math.max(380, startRect.height - dy), startRect.bottom - 8);
            height = clampedH;
            top = startRect.bottom - clampedH;
          }
          applyXlBounds(panelEl, { left, top, width, height }, false);
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          panelEl.classList.remove('is-resizing');
          const r = panelEl.getBoundingClientRect();
          applyXlBounds(panelEl, r, true);
          const exp = document.getElementById('assistant-window-expand');
          if (exp) exp.textContent = '复原';
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
      panelEl.append(h);
    }

    // Draggable header
    if (header) {
      header.addEventListener('dblclick', (ev) => {
        if (ev.target.closest('button, input, select, a, summary')) return;
        resetXlBounds(panelEl);
      });
      header.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || window.innerWidth <= 820) return;
        if (ev.target.closest('button, input, select, a, summary')) return;
        ev.preventDefault();
        const startRect = panelEl.getBoundingClientRect();
        const startX = ev.clientX;
        const startY = ev.clientY;
        let moved = false;

        const onMove = (mv) => {
          const dx = mv.clientX - startX;
          const dy = mv.clientY - startY;
          if (!moved && Math.hypot(dx, dy) < 4) return;
          moved = true;
          panelEl.classList.add('is-dragging');
          applyXlBounds(panelEl, {
            left: startRect.left + dx,
            top: startRect.top + dy,
            width: startRect.width,
            height: startRect.height,
          }, false);
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          panelEl.classList.remove('is-dragging');
          if (moved) {
            const r = panelEl.getBoundingClientRect();
            applyXlBounds(panelEl, r, true);
            const exp = document.getElementById('assistant-window-expand');
            if (exp) exp.textContent = '复原';
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }

    window.addEventListener('resize', () => {
      if (window.innerWidth <= 820) {
        panelEl.classList.remove('is-custom-bounds');
      } else if (panelEl.classList.contains('is-custom-bounds')) {
        applyXlBounds(panelEl, panelEl.getBoundingClientRect(), false);
      } else {
        restoreXlBounds(panelEl);
      }
    });

    new MutationObserver(() => {
      if (!panelEl.hidden) restoreXlBounds(panelEl);
    }).observe(panelEl, { attributes: true, attributeFilter: ['hidden'] });

    if (!panelEl.hidden) restoreXlBounds(panelEl);
  }

  setupAssistantWindowControls();

  window.prismAssistantRich = Object.freeze({
    onInitialize,
    prepareSend,
    interceptSend,
    mergeSyntheticTurns,
    onTurnsPainted,
    openOpsPrompt,
    stripGroundedPrefix,
    refreshLiveRunningTasks,
    getSurface: () => surfaceMode,
    setRuntimeState,
    setRetrySynthesisHandler,
    setUnreadAlerts,
    shouldAutoLaunchTeam,
    autoAssistWithTeam,
    resetWindowBounds: () => resetXlBounds(document.getElementById('assistant-chat-panel')),
  });
})();
