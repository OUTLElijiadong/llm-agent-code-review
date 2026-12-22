(() => {
  'use strict';

  const C = () => window.prismCharts;
  const TIER_ORDER = ['system', 'personal', 'group', 'enterprise'];
  const REVIEW_SPECIALISTS = [
    ['code_reviewer', '代码质量审查'],
    ['project_analyzer', '项目结构分析'],
  ];
  const REVIEW_TOPICS = ['项目命名规范', '代码可读性', '重复代码', '异常处理', '边界条件', '模块依赖', '测试覆盖', '代码可维护性'];

  const NAV_ALIASES = [
    ['系统全景大屏', '系统全景大屏'],
    ['全景大屏', '系统全景大屏'],
    ['admin大屏', '系统全景大屏'],
    ['审查报告中心', '审查报告中心'],
    ['审查报告', '审查报告中心'],
    ['报告中心', '审查报告中心'],
    ['报告', '审查报告中心'],
    ['钱包与积分账单', '钱包与积分账单'],
    ['积分账单', '钱包与积分账单'],
    ['钱包', '钱包与积分账单'],
    ['积分', '钱包与积分账单'],
    ['账单', '钱包与积分账单'],
    ['工作区选项', '工作区选项'],
    ['偏好设置', '工作区选项'],
    ['设置', '工作区选项'],
    ['治理与审批中心', '治理与审批中心'],
    ['审批中心', '治理与审批中心'],
    ['审批', '治理与审批中心'],
    ['待审', '治理与审批中心'],
    ['开发者社区论坛', '开发者社区论坛'],
    ['开发者论坛', '开发者社区论坛'],
    ['社区论坛', '开发者社区论坛'],
    ['企业内部论坛', '企业内部论坛'],
    ['企业论坛', '企业内部论坛'],
    ['论坛', '开发者社区论坛|企业内部论坛'],
    ['企业公告栏', '企业公告栏'],
    ['企业公告', '企业公告栏'],
    ['公告', '企业公告栏'],
    ['企业协作会话', '企业协作会话'],
    ['企业聊天', '企业协作会话'],
    ['协作会话', '企业协作会话'],
    ['小菱协同指挥台', '小菱协同指挥台'],
    ['协同指挥台', '小菱协同指挥台'],
    ['指挥台', '小菱协同指挥台'],
    ['企业小菱协同群', '企业小菱协同群'],
    ['小菱协同群', '企业小菱协同群'],
    ['协同群', '企业小菱协同群'],
    ['模型费率目录', '模型费率目录'],
    ['模型费率', '模型费率目录'],
    ['Copilot 安全策略', 'Copilot 安全策略'],
    ['安全策略', 'Copilot 安全策略'],
    ['技术支持工单', '技术支持工单'],
    ['支持工单', '技术支持工单'],
    ['工单', '技术支持工单'],
    ['共享资产市场', '共享资产市场'],
    ['资产市场', '共享资产市场'],
    ['智能体工坊', '智能体工坊'],
    ['缺陷与问题追踪', '缺陷与问题追踪'],
    ['问题追踪', '缺陷与问题追踪'],
    ['缺陷', '缺陷与问题追踪'],
    ['安全态势与规则库', '安全态势与规则库'],
    ['安全态势', '安全态势与规则库'],
    ['规则库', '安全态势与规则库'],
    ['操作审计日志', '操作审计日志'],
    ['操作审计', '操作审计日志'],
    ['审计日志', '操作审计日志'],
    ['发起云端审查', '发起云端审查'],
    ['发起审查', '发起云端审查'],
    ['云端审查任务', '云端审查任务'],
    ['审查任务', '云端审查任务'],
    ['token用量', '我的 Token 用量'],
    ['token', '我的 Token 用量'],
    ['我的用量', '我的 Token 用量'],
    ['企业用量', '企业与小组用量'],
    ['任务进度中心', '任务进度中心'],
    ['任务进度', '任务进度中心'],
    ['正在执行', '任务进度中心'],
    ['云端项目', '云端项目列表'],
    ['个人知识库', '个人知识库'],
    ['企业知识库', '企业知识库'],
    ['知识库', '个人知识库|企业知识库'],
    ['用户与权限', '用户与权限中心'],
    ['角色与权限', '角色与权限树配置'],
    ['本地源码', '本地源码审查'],
    ['本地项目', '本地源码审查'],
    ['首页', '审查工作台'],
    ['工作台', '审查工作台'],
    // 管理端入口（原表把「报告」「审批」等短别名排在前面，且缺少这些管理页名）
    ['报告模板', '报告模板'],
    ['财务复核与退款', '财务复核与退款'],
    ['财务复核', '财务复核与退款'],
    ['退款复核', '财务复核与退款'],
    ['角色与权限树配置', '角色与权限树配置'],
    ['权限点字典', '权限点字典'],
    ['Agent 资产审批', 'Agent 资产审批'],
    ['Agent 发布审批', 'Agent 发布审批'],
    ['企业资产发布审批', '企业资产发布审批'],
    ['企业共享资产审批', '企业共享资产审批'],
    ['钱包人工充值', '钱包人工充值'],
    ['计费与退款流水', '计费与退款流水'],
    ['7×24 自动运维', '7×24 自动运维'],
    ['自动运维', '7×24 自动运维'],
    ['AutoLoop', '7×24 自动运维'],
    ['运行态势与审计', '运行态势与审计'],
    ['工单与反馈处理', '工单与反馈处理'],
    ['数据大屏', '系统全景大屏'],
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



  const richTurnsMeta = new Map();
  const syntheticTurnsBySession = new Map();

  // 本地秒回/界面操作的回执只存在内存里会随重启/切会话消失 → 按会话持久化到 localStorage。
  function syntheticTurnsStorageKey() {
    try {
      // scope 是每次登录随机 Uuid → 重启后对不上；id（用户 id）才是稳定账号标识。
      const account = window.prismAccount?.identity?.() || null;
      const accountId = account?.id || account?.username || 'anon';
      return `prism:assistant:synthetic-turns:${accountId}:v1`;
    } catch (_) { return 'prism:assistant:synthetic-turns:anon:v1'; }
  }
  function loadSyntheticTurnsFromStorage() {
    try {
      const raw = window.localStorage.getItem(syntheticTurnsStorageKey());
      if (!raw) return;
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      for (const [key, list] of Object.entries(data)) {
        if (key && key !== '__local_rich__' && Array.isArray(list) && list.length) syntheticTurnsBySession.set(key, list.slice(-60));
      }
    } catch (_) { /* 本地缓存损坏时忽略 */ }
  }
  function persistSyntheticTurns() {
    try {
      const out = {};
      const entries = [...syntheticTurnsBySession.entries()].filter(([key, list]) => key && key !== '__local_rich__' && Array.isArray(list) && list.length);
      for (const [key, list] of entries.slice(-20)) out[key] = list.slice(-60);
      window.localStorage.setItem(syntheticTurnsStorageKey(), JSON.stringify(out));
    } catch (_) { /* 存储已满/禁用时忽略 */ }
  }
  function clearPersistedSyntheticTurns() {
    try { window.localStorage.removeItem(syntheticTurnsStorageKey()); } catch (_) {}
  }
  loadSyntheticTurnsFromStorage();

  function listSyntheticSessions() {
    const out = [];
    for (const [id, list] of syntheticTurnsBySession.entries()) {
      if (!id || !Array.isArray(list) || !list.length) continue;
      const title = String(list[0]?.user_text || '本地会话').slice(0, 40);
      out.push({ id, title });
    }
    return out;
  }
  const teamDrafts = new Map();
  const pendingDecisions = new Set();
  const TEAM_STATUS_LABELS = {
    created: '已创建', queued: '排队中', waiting_dependency: '等待依赖', running: '执行中',
    verifying: '核验中', completed: '已完成', failed: '失败', blocked: '已阻塞',
    expired: '已超时', cancelled: '已取消', reclaimed: '已回收', dead_letter: '投递失败',
    archived: '已归档',
  };
  const TEAM_EVENT_LABELS = {
    'team.created': '组建协作团队',
    'team.status_changed': '团队状态更新',
    'team.cancelled': '团队已取消',
    'team.retry_requested': '发起失败任务重试',
    'team.archived': '团队记录已归档',
    'task.created': '任务已创建',
    'task.queued': '任务进入队列',
    'task.claimed': '开始执行任务',
    'task.completed': '任务已完成',
    'task.failed': '任务执行失败',
    'task.blocked': '任务被前置依赖阻塞',
    'task.dead_letter': '任务多次失败终止',
    'task.expired': '任务等待超时',
    'task.cancelled': '任务已取消',
    'task.retry_queued': '任务已重新排队',
  };
  function friendlyEventActor(ev, memberNames) {
    const raw = ev.actor_address || ev.actor || '';
    if (!raw || raw === 'coordinator' || raw === 'agent:coordinator') return '小菱总控';
    if (memberNames?.get(raw)) return memberNames.get(raw);
    const shortKey = raw.replace(/^agent:/, '');
    return memberNames?.get(shortKey) || shortKey;
  }
  function teamStatusLabel(status) {
    return TEAM_STATUS_LABELS[status] || '状态待核对';
  }
  function teamStatusTone(status) {
    if (['failed', 'blocked', 'expired', 'dead_letter'].includes(status)) return 'danger';
    if (['running', 'verifying'].includes(status)) return 'running';
    return status === 'completed' ? 'completed' : 'neutral';
  }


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
    ['团队复核', '请小菱组织团队，只读检查当前项目的代码可维护性'],
    ['页面操作', '当前页面有什么能点的'],
  ];

  const ADMIN_QUICK_CHIPS = [
    ['定时任务', '查看已有定时任务'],
    ['在跑任务', '查看正在执行的任务'],
    ['全景大屏', '带我去看系统全景大屏'],
    ['待审批事项', '查看待审批事项'],
  ];

  function ensureQuickPrompts() {
    const memberWrap = document.getElementById('assistant-member-chat');
    const compose = document.getElementById('assistant-chat-compose');
    const fallbackTools = document.getElementById('assistant-tools-content');
    const host = memberWrap && compose ? memberWrap : fallbackTools;
    if (!host) return null;
    let quick = document.getElementById('assistant-quick-prompts') || host.querySelector('.prism-quick-chips');
    if (!quick && kbContext?.scopes) {
      quick = el('div', 'prism-quick-chips');
      quick.setAttribute('aria-label', '小菱快捷指令');
      if (memberWrap && compose) {
        quick.classList.add('is-composer-bar');
        memberWrap.insertBefore(quick, compose);
      } else {
        fallbackTools?.append(quick);
      }
    } else if (quick && memberWrap && compose && quick.parentElement !== memberWrap) {
      quick.classList.add('is-composer-bar');
      memberWrap.insertBefore(quick, compose);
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
      pill.append(dot, txt);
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

  const TOOL_LABELS = {
    list_agents: '查看可用成员', create_agent_team: '创建审查团队', get_agent_team: '读取团队状态',
    cancel_agent_team: '停止团队', cancel_agent_team_task: '停止任务', retry_agent_team: '重新提交团队任务',
    retrieve_four_tier_knowledge: '检索已授权知识库',
  };

  function toolState(status) {
    return ['success', 'completed', 'succeeded'].includes(status) ? 'done'
      : ['failed', 'error', 'blocked', 'rejected'].includes(status) ? 'error'
      : ['running', 'started', 'in_progress', 'executing'].includes(status) ? 'running' : 'pending';
  }

  function toolActivities(tools, live) {
    const list = Array.isArray(tools) ? tools : [];
    const later = new Set();
    const recovered = new Set();
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const st = toolState(list[i]?.status);
      if (st === 'done') later.add(list[i].name);
      else if (st === 'error' && later.has(list[i].name)) recovered.add(i);
    }
    return list.map((tool, i) => {
      const title = (typeof tool?.label === 'string' && tool.label) || TOOL_LABELS[tool?.name] || '工具调用';
      let state = toolState(tool?.status);
      if (recovered.has(i)) state = 'recovered';
      else if (!live && (state === 'running' || state === 'pending')) state = 'idle';
      const detail = {
        done: '已完成', error: '未完成', recovered: '已自动修正',
        running: '进行中', pending: '等待确认', idle: '未返回结果',
      }[state];
      return { kind: 'tool', state, title, detail };
    });
  }

  function partialTeam(team) {
    return Boolean(team && team.status !== 'cancelled'
      && (team.summary?.partial === true || (['completed','failed','blocked','expired'].includes(team.status)
        && Number(team.counts?.completed) > 0 && (Number(team.counts?.failed) > 0 || Number(team.counts?.blocked) > 0))));
  }

  function buildCodexLiveEntries(panel) {
    const turn = panel?.turns?.at(-1);
    const items = toolActivities(turn?.tool_calls, true).slice(-4);
    if (turn?.team) {
      items.push({kind:'team', state:'pending', title:'团队进度',
        detail:partialTeam(turn.team) ? '部分完成' : teamStatusLabel(turn.team.status)});
    }
    if (!items.length) items.push({kind:'task', state:'pending', title:'等待运行回执', detail:''});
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
      if (txt) txt.textContent = runtimeState.activeLabel || '空闲';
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
      activeRunning
    );
    if (!shouldMountViz) {
      viz.hidden = true;
      viz.replaceChildren();
      return;
    }

    viz.hidden = false;
    const expanded = runtimeVizExpanded === true;
    const wrap = el('div', `prism-codex-flow${activeRunning ? ' is-running' : ''}`);
    const head = el('div', 'prism-runtime-viz-head');
    const titleWrap = el('div', 'prism-codex-head-left');
    titleWrap.append(el('span', `prism-codex-dot${activeRunning ? ' is-spinning' : ''}`));
    const elapsedSec = runtimeState.startedAt && activeRunning
      ? ` ${Math.max(1, Math.floor((Date.now() - runtimeState.startedAt) / 1000))}s`
      : '';
    const metricsParts = [];
    if (runtimeState.toolCount) metricsParts.push(`${runtimeState.toolCount} 工具`);
    if (runtimeState.activeAgents) metricsParts.push(`${runtimeState.activeAgents} 子Agent`);
    const summaryText = `${runtimeState.activeLabel || '处理进度'}${elapsedSec}${metricsParts.length ? ` · ${metricsParts.join(' / ')}` : ''}`;
    titleWrap.append(el('span', 'prism-runtime-viz-summary', summaryText));

    const toggleBtn = el('button', 'prism-mini-link', expanded ? '收起进度' : '查看进度');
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
        const glyph = entry.state === 'done' ? '✓' : entry.state === 'error' ? '✕' : (entry.state === 'recovered' || entry.state === 'idle') ? '·' : '◌';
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
    const tools = document.getElementById('assistant-tools-content');
    if (!tools) return null;
    let bar = document.getElementById('assistant-kb-bar');
    if (!bar) {
      bar = el('section', 'assistant-kb-bar');
      bar.id = 'assistant-kb-bar';
      bar.hidden = true;
      bar.setAttribute('aria-label', '知识库与协作团队');
      tools.prepend(bar);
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
    teamBtn.title = '选择静态审查成员并填写本次目标';
    teamBtn.type = 'button';
    teamBtn.setAttribute('aria-expanded', String(teamComposerOpen));
    teamBtn.addEventListener('click', () => {
      teamComposerOpen = !teamComposerOpen;
      renderKbBar();
    });
    utilBtns.append(liveBtn);
    if (!isAdmin) utilBtns.append(teamBtn);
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
    if (!isAdmin && teamComposerOpen) {
      frag.append(buildTeamComposer());
    }

    bar.replaceChildren(frag);
  }

  function buildTeamSourcePicker(draft) {
    const row = el('div', 'assistant-source-picker');
    row.id = 'assistant-team-source';
    const scope = window.prismAccount?.scope?.();
    function redraw() {
      const current = document.getElementById('assistant-team-source');
      if (!current) return;
      const wasFocused = current.contains(document.activeElement);
      const next = buildTeamSourcePicker(draft);
      current.replaceWith(next);
      if (wasFocused) (next.querySelector('select') || next.querySelector('button'))?.focus();
    }
    const button = (label, handler) => {
      const node = el('button', 'ghost', label);
      node.type = 'button';
      node.disabled = draft.sending;
      node.addEventListener('click', handler);
      row.append(node);
      return node;
    };
    async function load(project, page) {
      const owner = activePanelRef;
      const session = owner?.sessionId;
      const picker = { project, page, busy: true };
      draft.sourcePicker = picker;
      redraw();
      try {
        const request = project
          ? { action: 'source', query: { kind: 'files', project: project.id, page } }
          : { action: 'list', section: 'projects', page };
        const result = await window.__TAURI__.core.invoke('workspace_library', { scope, request });
        if (!Array.isArray(result?.items)) throw new Error('未收到当前账号的源码列表。');
        picker.items = result.items.filter(item => !project || item.binary === false);
        picker.pages = result.pages;
      } catch (error) {
        picker.error = String(error?.message || error || '无法读取云端源码列表。');
      } finally {
        picker.busy = false;
        if (draft.sourcePicker === picker && activePanelRef === owner && owner?.sessionId === session
            && window.prismAccount?.scope?.() === scope) {
          redraw();
        }
      }
    }
    const picker = draft.sourcePicker;
    if (draft.source) row.append(el('span', '', draft.source.projectName + ' / ' + draft.source.fileName));
    if (!picker) {
      button(draft.source ? '更换源码' : '选择云端源码', () => load(null, 1)).id = 'assistant-team-source-open';
      if (draft.source) button('移除源码', () => { draft.source = null; redraw(); });
      return row;
    }
    if (picker.busy || picker.error) {
      const status = el('span', 'prism-muted-note', picker.error || '正在读取…');
      status.setAttribute('role', 'status');
      row.append(status);
      if (picker.error) button('重试', () => load(picker.project, picker.page));
    } else {
      const select = el('select');
      select.id = 'assistant-team-source-choice';
      const title = picker.project ? '选择文本文件' : '选择云端项目';
      select.setAttribute('aria-label', title);
      select.add(new Option(picker.items.length ? title : (picker.project ? '本页没有文本文件' : '本页没有可选项目'), ''));
      for (const item of picker.items) select.add(new Option(picker.project ? item.label : item.title, item.id));
      select.addEventListener('change', () => {
        const item = picker.items.find(candidate => String(candidate.id) === select.value);
        if (!item) return;
        if (!picker.project) { void load({id: String(item.id), name: item.title}, 1); return; }
        draft.source = {project_id: picker.project.id, file_id: String(item.id),
          projectName: picker.project.name, fileName: item.label};
        draft.sourcePicker = null;
        redraw();
        document.querySelector('#assistant-team-objective')?.focus();
      });
      row.append(select);
      if (picker.page > 1) button('上一页', () => load(picker.project, picker.page - 1));
      if (picker.page < picker.pages) button('下一页', () => load(picker.project, picker.page + 1));
      if (picker.project) button('返回项目', () => load(null, 1));
    }
    button('取消选择', () => { draft.sourcePicker = null; redraw(); });
    return row;
  }

  function buildTeamComposer() {
    const session = activePanelRef?.sessionId || '';
    const key = JSON.stringify([surfaceMode, session]);
    if (!teamDrafts.has(key)) teamDrafts.set(key, {
      objective: '', members: new Set(['code_reviewer']), extraReviewers: new Set(),
      autoAugment: true, sending: false, message: '',
    });
    const draft = teamDrafts.get(key);
    const box = el('section', 'assistant-team-composer');
    box.id = 'assistant-team-composer';
    box.append(el('h4', '', '静态代码质量审查阵容'), buildTeamSourcePicker(draft));

    const choices = el('div', 'assistant-agent-picks');
    const addChoice = (parent, label, value, selected) => {
      const wrap = el('label', 'assistant-agent-pick');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = value;
      cb.checked = selected.has(value);
      cb.disabled = draft.sending;
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(value);
        else selected.delete(value);
      });
      wrap.append(cb, document.createTextNode(label));
      parent.append(wrap);
    };
    for (const [code, label] of REVIEW_SPECIALISTS) addChoice(choices, label, code, draft.members);
    box.append(choices);
    const temp = el('details', 'assistant-team-mode-row');
    temp.append(el('summary', '', '增补临时复核员'));
    const extraChoices = el('div', 'assistant-agent-picks');
    for (const topic of REVIEW_TOPICS) {
      addChoice(extraChoices, topic, topic, draft.extraReviewers);
    }
    temp.append(extraChoices);
    box.append(temp);
    const autoLabel = el('label', 'assistant-inline-check');
    const auto = el('input');
    auto.type = 'checkbox';
    auto.checked = draft.autoAugment;
    auto.disabled = draft.sending;
    auto.addEventListener('change', () => { draft.autoAugment = auto.checked; });
    autoLabel.append(auto, document.createTextNode('允许小菱增补静态复核成员'));
    box.append(autoLabel);

    const goalRow = el('div', 'assistant-team-launch-row');
    const goal = el('input');
    goal.id = 'assistant-team-objective';
    goal.setAttribute('aria-label', '静态审查目标');
    goal.setAttribute('list', 'assistant-static-review-topics');
    const goalHelp = el('p', 'prism-muted-note', '选好源码后，填写要检查的内容。每次模型回复最多 1024 token。');
    goalHelp.id = 'assistant-team-goal-help';
    goal.setAttribute('aria-describedby', goalHelp.id);
    goal.maxLength = 240;
    goal.placeholder = '例如，检查 UserService.ts 处理空列表的返回值';
    goal.value = draft.objective;
    goal.disabled = draft.sending;
    goal.addEventListener('input', () => { draft.objective = goal.value; });
    const topics = el('datalist');
    topics.id = 'assistant-static-review-topics';
    for (const topic of REVIEW_TOPICS) topics.append(new Option(topic, topic));
    const launch = el('button', 'primary', draft.sending ? '正在提交…' : '提交给小菱');
    launch.id = 'assistant-team-dispatch-btn';
    launch.type = 'button';
    launch.disabled = draft.sending;
    const feedback = el('p', 'prism-muted-note', draft.message);
    feedback.setAttribute('role', 'status');
    launch.addEventListener('click', async () => {
      if (draft.sending) return;
      if (draft.sourcePicker) {
        feedback.textContent = '请先选择一个文本文件，或取消选择。';
        return;
      }
      draft.objective = goal.value.trim();
      const topic = draft.objective;
      const sourceConcern = /代码|源码|命名|函数|方法|类名|变量|参数|返回值|空值|边界|异常|重复|测试覆盖|依赖|模块|分支|复杂度|可读|维护|并发|类型|资源释放|注释|接口契约|一致性|readability|naming|error handling|nullability|return type|test coverage|code quality/i;
      const externalAction = /:\/\/|www\.|运行|执行|部署|联网|发请求|探测|扫描站|渗透|攻击|漏洞利用|绕过|入侵|payload|exploit|pentest|execute|deploy|shell|命令|脚本命令/i;
      if (!topic || topic.length > goal.maxLength || !sourceConcern.test(topic) || externalAction.test(topic)) {
        feedback.textContent = draft.message = '请填写文件和要检查的内容，例如 UserService.ts 的异常处理。审查范围已限定为静态阅读源码。';
        goal.focus();
        return;
      }
      if (!draft.members.size && !draft.extraReviewers.size && !draft.autoAugment) {
        feedback.textContent = draft.message = '请选择成员，或允许小菱增补成员。';
        return;
      }
      if (activePanelRef?.engine !== 'agent_runtime' || surfaceMode !== 'user' || !panelCallbacks.submitTeamPlan) {
        feedback.textContent = draft.message = '当前会话无法启动静态代码审查团队。';
        return;
      }
      const owner = activePanelRef;
      const surface = surfaceMode;
      const roster = [...draft.members, ...Array.from(draft.extraReviewers, value => value + '临时复核员')];
      const text = [
        '请小菱组织团队，仅阅读当前已授权项目的源代码进行静态代码质量检查。只使用源码读取与分析成员，若无法按此范围组队请说明原因。',
        ...(draft.source ? ['本轮选择的文件：' + JSON.stringify(draft.source.fileName)] : []),
        '源码审查目标：' + JSON.stringify(topic),
        '指定成员：' + (roster.join('、') || '由小菱选择') + '。',
        draft.autoAugment ? '允许按上述目标增补静态复核成员。' : '请按指定阵容复核。',
        '请根据实际完成的工作提供文件位置和结论。',
      ].join('\n');
      draft.sending = true;
      draft.message = '';
      renderKbBar();
      try {
        const source = draft.source && {project_id: draft.source.project_id, file_id: draft.source.file_id};
        const receipt = panelCallbacks.submitTeamPlan({ text, source });
        const dispatchSession = owner.sessionId || '';
        let receiptKey = key;
        if (!session && dispatchSession && teamDrafts.get(key) === draft) {
          receiptKey = JSON.stringify([surface, dispatchSession]);
          teamDrafts.delete(key);
          teamDrafts.set(receiptKey, draft);
        }
        const result = await receipt;
        if (teamDrafts.get(receiptKey) !== draft) return;
        if (result?.accepted) {
          teamDrafts.delete(receiptKey);
          if (activePanelRef === owner && surfaceMode === surface && (owner.sessionId || '') === dispatchSession) teamComposerOpen = false;
        } else {
          draft.message = result?.message || '未收到主站回执，可核对会话后重试。';
        }
      } catch (err) {
        draft.message = String(err?.message || err || '团队请求提交失败。');
      } finally {
        draft.sending = false;
        renderKbBar();
      }
    });
    goalRow.append(goal, topics, launch);
    box.append(goalHelp, goalRow, feedback);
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

  function clearSyntheticTurns(sessionId = null) {
    if (sessionId === null) {
      syntheticTurnsBySession.delete('__local_rich__');
      if (activePanelRef?.sessionId) syntheticTurnsBySession.delete(activePanelRef.sessionId);
    } else {
      syntheticTurnsBySession.delete(sessionId || '__local_rich__');
    }
    if (activePanelRef) {
      activePanelRef.turns = (activePanelRef.turns || []).filter((t) => !richTurnsMeta.has(t.id));
    }
    persistSyntheticTurns();
  }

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
    // 0.27.63: 之前所有「新会话」的本地秒回都共用 __local_rich__ 桶 → 点「新会话」会把上一段
    // 本地对话带过来。现在第一次本地回执就给这个会话分配独立 id（local_…），并可被
    // 会话下拉看到 / 重启后从 localStorage 恢复。
    if (!activePanelRef.sessionId) {
      const raw = (crypto.randomUUID && crypto.randomUUID().replace(/-/g, ''))
        || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      activePanelRef.sessionId = `local_${raw.slice(0, 20)}`;
      // 会话 id 从 null 改成 local_… 后，发送路径的 draft 清理会早退 → 清掉旧「新会话」草稿，
      // 否则重启后 新会话 输入框里还留着刚才发过的文字（真机：变成 你好你好）。
      try { window.localStorage.removeItem('prism:assistant:draft::default'); } catch (_) {}
      try { window.prismAssistantActions?.refreshSelector?.(); } catch (_) {}
    }
    const sessionKey = activePanelRef.sessionId || '__local_rich__';
    const id = (crypto.randomUUID && crypto.randomUUID()) || `rich-${Date.now()}`;
    const turn = {
      id,
      user_text: userText,
      answer: meta.answer || '已完成处理。',
      status: meta.status || 'completed',
      error: meta.error || (meta.status === 'failed' ? (meta.answer || '操作未完成。') : null),
      knowledge_hits: meta.knowledge_hits || null,
      applied_scopes: meta.applied_scopes || null,
      timeline: Array.isArray(meta.timeline) ? meta.timeline : null,
      tool_calls: Array.isArray(meta.tool_calls) ? meta.tool_calls : null,
      images: Array.isArray(meta.images) ? meta.images : null,
    };
    richTurnsMeta.set(id, meta);
    const list = syntheticTurnsBySession.get(sessionKey) || [];
    list.push(turn);
    syntheticTurnsBySession.set(sessionKey, list);
    mergeSyntheticTurns(activePanelRef);
    persistSyntheticTurns();
    try { window.prismAssistantActions?.refreshSelector?.(); } catch (_) {}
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
        const innerCode = tok.slice(1, -1);
        const fileLoc = innerCode.match(/^([A-Za-z0-9_.\-/]+\.[A-Za-z0-9]{1,12}):(\d+)$/);
        if (fileLoc && !/^https?$/i.test(fileLoc[1])) {
          const btn = el('button', 'prism-md-file-link', innerCode);
          btn.type = 'button';
          btn.dataset.filePath = fileLoc[1];
          btn.dataset.fileLine = fileLoc[2];
          btn.title = `在编辑器中打开 ${fileLoc[1]} 第 ${fileLoc[2]} 行`;
          btn.addEventListener('click', () => {
            void openLocalFileTarget(fileLoc[1], Number(fileLoc[2]) || 1);
          });
          parent.append(btn);
        } else {
          parent.append(el('code', 'prism-md-code', innerCode));
        }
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
    if (!looksStructured) {
      target.textContent = src;
      return;
    }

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
        const rawCode = codeLines.join('\n');
        const codeBox = el('div', 'prism-md-code-box');
        const codeBar = el('div', 'prism-detail-quick-actions');
        if (window.prismUX?.copyButton) codeBar.append(window.prismUX.copyButton(rawCode, '复制代码'));
        if (window.prismLocalWorkspace?.activeFilePath?.()) {
          const diffBtn = el('button', 'prism-mini-chip', '预览差异');
          diffBtn.type = 'button';
          diffBtn.addEventListener('click', () => {
            void window.prismLocalWorkspace?.openProposedDiff?.(rawCode);
          });
          codeBar.append(diffBtn);
        }
        if (window.prismPopout?.openPayload) {
          const popBtn = el('button', 'prism-mini-chip', '独立窗口');
          popBtn.type = 'button';
          popBtn.addEventListener('click', () => {
            void window.prismPopout.openPayload({
              title: window.prismLocalWorkspace?.activeFilePath?.()?.split('/').pop() || '小菱代码建议',
              subtitle: window.prismLocalWorkspace?.activeFilePath?.() || '小菱输出代码块',
              kind: 'code',
              content: rawCode,
            });
          });
          codeBar.append(popBtn);
        }
        const pre = el('pre', 'prism-md-pre');
        const code = document.createElement('code');
        code.textContent = rawCode;
        pre.append(code);
        if (codeBar.childElementCount) codeBox.append(codeBar);
        codeBox.append(pre);
        wrap.append(codeBox);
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
      total: tasks.length,
      completed: tasks.filter((t) => t.status === 'completed').length,
    };
    return {
      team_id: team.team_id || team.id || null,
      title: team.title || team.objective || '多智能体协作团队',
      objective: team.objective || '',
      status: team.status,
      counts,
      members,
      tasks,
      events,
      selectedMemberKey: null,
    };
  }

  function renderTaskDelivery(task, finalText) {
    const result = task.result;
    if (task.status !== 'completed' || !result || (result.status && result.status !== 'completed')) return null;
    const summary = typeof result.summary === 'string' && result.summary.trim() !== finalText?.trim()
      ? result.summary.trim() : '';
    const isAnalysis = result.execution_mode === 'analysis_only';
    const findings = isAnalysis && Array.isArray(result.findings)
      ? result.findings.filter(f => typeof f?.title === 'string' && typeof f?.description === 'string') : [];
    const limitations = isAnalysis && Array.isArray(result.limitations)
      ? result.limitations.filter(v => typeof v === 'string' && v.trim()) : [];
    if (!summary && !findings.length && !limitations.length && result.complete !== false) return null;
    const details = el('details', 'prism-team-delivery');
    details.append(el('summary', '', task.title ? `查看「${task.title}」结果` : '查看任务结果'));
    if (summary) details.append(el('p', 'prism-team-finding', summary));
    const sources = (Array.isArray(result.evidence) ? result.evidence : [])
      .filter(item => item?.source === 'temporary_agent_analysis' && Array.isArray(item.data?.sources))
      .flatMap(item => item.data.sources);
    for (const finding of findings) {
      const item = el('div', 'prism-team-finding');
      item.append(el('strong', '', finding.title), el('p', '', finding.description));
      if (Number.isSafeInteger(finding.file_id) && finding.file_id > 0) {
        const source = sources.find(src => src?.type === 'source_file' && src.file_id === finding.file_id
          && (!finding.project_id || src.project_id === finding.project_id)
          && Array.isArray(finding.evidence_refs) && finding.evidence_refs.includes(src.id));
        const location = typeof source?.file_name === 'string' && source.file_name
          ? source.file_name : `文件 #${finding.file_id}`;
        const line = Number.isSafeInteger(finding.line_number) && finding.line_number > 0 ? ` · 第 ${finding.line_number} 行` : '';
        item.append(el('small', 'prism-muted-note', location + line));
      }
      details.append(item);
    }
    if (limitations.length) {
      const list = el('ul', 'prism-md-list');
      for (const text of limitations) list.append(el('li', '', text));
      details.append(el('strong', 'prism-team-finding', '检查范围与限制'), list);
    }
    if (result.complete === false) details.append(el('p', 'prism-muted-note', '主站此次仅返回结果摘要。'));
    return details;
  }

  function renderInteractiveTeamCard(rawTeam, finalText) {
    const team = normalizeTeamModel(rawTeam);
    const tCard = el('details', 'prism-team-card');
    const tHead = el('summary', 'prism-team-card-head');
    const openKey = `team:${team.team_id}`;
    tCard.open = thinkingOpenByTurn.get(openKey) === true;
    tCard.addEventListener('toggle', () => thinkingOpenByTurn.set(openKey, tCard.open));
    const stCls = teamStatusTone(team.status);
    const stTxt = partialTeam(rawTeam) ? '部分完成' : teamStatusLabel(team.status);
    tHead.append(
      el('strong', '', `协作团队：${team.title}`),
      el('span', `prism-live-badge is-${stCls}`, stTxt),
    );
    tCard.append(tHead);

    const totalTasks = Number(team.counts.total || 0);
    const doneTasks = Math.min(totalTasks, Number(team.counts?.completed || 0));
    const pct = totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0;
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
    const failedCount = Number(team.counts?.failed || 0) + Number(team.counts?.blocked || 0);
    if (failedCount > 0 && team.status !== 'cancelled') {
      const retryBtn = el('button', 'prism-team-retry-btn', doneTasks > 0 ? `仅重试失败项（${failedCount}）` : `重试失败项（${failedCount}）`);
      retryBtn.type = 'button';
      retryBtn.title = '预填指令到输入框：保留已完成结果，只重试失败或阻塞任务';
      retryBtn.addEventListener('click', () => {
        const inp = document.getElementById('assistant-chat-input');
        if (inp && !inp.disabled) {
          const teamNo = team.team_id ? ` #${team.team_id}` : '';
          inp.value = doneTasks > 0
            ? `请保留团队${teamNo} 已完成的任务结果，仅针对失败或阻塞的任务调整策略后重试。`
            : `请重新检查团队${teamNo} 失败的任务原因并调整方案后重试。`;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.focus();
        }
      });
      progRow.append(retryBtn);
    }
    if (totalTasks) tCard.append(progRow);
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
      if (!team.members.length) mList.append(el('li', 'prism-muted-note', '暂无成员明细。'));
      for (const m of team.members) {
        const row = el('li', `prism-team-member-row${team.selectedMemberKey === m.member_key ? ' is-highlighted' : ''}`);
        const top = el('div', 'prism-team-member-top');
        const mStCls = teamStatusTone(m.status);
        const mStLabel = teamStatusLabel(m.status);
        top.append(
          el('strong', '', m.display_name || m.member_key),
          el('span', `prism-kind-tag is-${m.kind || 'agent'}`, { temporary: '临时成员', custom: '自定义成员', runtime: '内置成员' }[m.kind] || '团队成员'),
          el('span', `prism-live-badge is-${mStCls}`, mStLabel),
        );
        if (m.status === 'running' || m.status === 'queued') {
          const seen = Date.parse(m.last_activity_at || m.updated_at || m.started_at || '');
          if (Number.isFinite(seen)) {
            const idleSeconds = Math.max(0, Math.round((Date.now() - seen) / 1000));
            // 租约续期只在每次模型请求前发生，单次长请求期间没有信号；
            // 阈值必须大于服务端首个可见输出限时（180 秒），给长请求留出余量。
            if (idleSeconds >= 240) top.append(el('span', 'prism-muted-note', `${idleSeconds} 秒前更新`));
          }
        }
        row.append(top);
        for (const task of team.tasks) {
          if (!m.member_key || task.member_key !== m.member_key
              || (m.member_id != null && task.member_id != null && String(task.member_id) !== String(m.member_id))) continue;
          const delivery = renderTaskDelivery(task, finalText);
          if (delivery) row.append(delivery);
        }
        if (m.member_key) memberRows.set(m.member_key, row);
        mList.append(row);
      }
      paneHost.replaceChildren(mList);
    };

    const memberNames = new Map(team.members.map(m => [m.member_key, m.display_name || m.member_key]));
    const taskTitles = new Map(team.tasks.map(t => [t.task_key, t.title || t.task_key]));

    const renderTasksPane = () => {
      const tList = el('ul', 'prism-team-members');
      if (!team.tasks.length) tList.append(el('li', 'prism-muted-note', '暂无任务明细。'));
      for (const t of team.tasks) {
        const row = el('li', 'prism-team-member-row');
        const top = el('div', 'prism-team-member-top');
        top.append(
          el('strong', '', t.title || t.task_key),
          el('span', `prism-live-badge is-${teamStatusTone(t.status)}`, teamStatusLabel(t.status)),
        );
        row.append(top);
        if (t.member_key) row.append(el('p', 'prism-muted-note', '负责成员：' + (memberNames.get(t.member_key) || t.member_key)));
        const delivery = renderTaskDelivery(t, finalText);
        if (delivery) row.append(delivery);
        else if (['failed','blocked','expired','dead_letter'].includes(t.status) && typeof t.result?.summary === 'string') {
          row.append(el('p', 'prism-muted-note', t.result.summary));
        }
        if (Array.isArray(t.depends_on) && t.depends_on.length) {
          const depNames = t.depends_on.map((key) => taskTitles.get(key) || key);
          row.append(el('p', 'prism-team-finding', `前置依赖：${depNames.join('、')}`));
        }
        tList.append(row);
      }
      paneHost.replaceChildren(tList);
    };

    const renderEventsPane = () => {
      const eList = el('ul', 'prism-team-members');
      if (!team.events.length) {
        eList.append(el('li', 'prism-muted-note', '暂无执行动态。'));
      } else {
        for (const ev of team.events.slice(-8).reverse()) {
          const row = el('li', 'prism-team-member-row');
          const actionLabel = TEAM_EVENT_LABELS[ev.event_type] || ev.event_type || '阶段动态';
          const actorLabel = friendlyEventActor(ev, memberNames);
          row.append(
            el('div', 'prism-team-member-top', `${actorLabel} · ${actionLabel}`),
          );
          const evMsg = ev.to_status ? `状态更新为${teamStatusLabel(ev.to_status)}` : '';
          if (evMsg) row.append(el('p', 'prism-team-finding', evMsg));
          eList.append(row);
        }
      }
      paneHost.replaceChildren(eList);
    };

    const defs = [
      ['members', `成员 (${team.members.length})`, renderMembersPane],
      ['tasks', `任务 (${team.tasks.length})`, renderTasksPane],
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

    const tools = Array.isArray(turn.tool_calls) ? turn.tool_calls : (meta.tool_calls || []);
    const browsed = Array.isArray(turn.browsed_kbs) ? turn.browsed_kbs : (meta.browsed_kbs || []);
    const steeringNotes = Array.isArray(turn.steering_notes) ? turn.steering_notes : [];
    const entries = [];
    if (browsed.some(k => k.searched === true || k.hit_count > 0)) {
      entries.push({title:'检索已授权知识库', detail:'已收到回执'});
    }
    const live = turn.status === 'running' || Boolean(turn.team_pending_synthesis)
      || ['waiting_input', 'waiting_approval'].includes(turn.status);
    entries.push(...toolActivities(tools, live));
    if (entries.length) {
      const details = document.createElement('details');
      details.className = 'prism-thinking-box';
      const problems = entries.filter(e => e.state === 'error');
      // 只有整轮失败（进程停止/无法输出）才用红色警告；回答已给出、只是某一步没成功 → 中性提示。
      const fatalProblem = problems.length > 0 && ['failed', 'not_submitted', 'unconfirmed'].includes(String(turn.status || ''));
      if (fatalProblem) details.classList.add('has-problem');
      else if (problems.length) details.classList.add('has-note');
      details.open = thinkingOpenByTurn.get(turn.id) === true;
      details.addEventListener('toggle', () => thinkingOpenByTurn.set(turn.id, details.open));
      const problemWord = fatalProblem ? '未完成' : '未成功';
      const summarySuffix = problems.length
        ? ` · ${problems.length} 项${problemWord}：${Array.from(new Set(problems.map(e => e.title))).slice(0, 2).join('、')}${turn.status === 'completed' ? '（不影响已给出的回答）' : ''}` : '';
      details.append(el('summary', '', `处理记录（${entries.length}）${summarySuffix}`));
      const list = el('ul', 'prism-thinking-steps');
      for (const entry of entries) list.append(el('li', '', `${entry.title} · ${entry.detail}`));
      details.append(list);
      li.append(details);
    }

    // Keep compact live steering strip visible during coordination
    if (turn.team_pending_synthesis && steeringNotes.length) {
      const strip = el('div', 'prism-steering-strip');
      for (const st of steeringNotes) {
        const row = el('div', 'prism-steering-row');
        const badgeText = st.status === 'applied' ? '已记录' : st.status === 'queued' ? '排队中' : st.status === 'failed' ? '未送达' : '下发中…';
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

    if (answerNode) {
      const partial = partialTeam(teamData);
      const held = turn.status === 'cancelled' || teamData?.status === 'cancelled';
      if (held) {
        answerNode.className = 'assistant-turn-notice';
        answerNode.textContent = '已停止。';
      } else if (turn.status === 'not_submitted') {
        answerNode.className = 'assistant-turn-notice';
        answerNode.textContent = turn.error || '本次审查尚未提交。';
        const edit = el('button', 'prism-mini-chip', turn.team_plan_draft ? '查看阵容并重试' : '编辑问题');
        edit.type = 'button';
        edit.addEventListener('click', () => {
          if (turn.team_plan_draft) {
            teamComposerOpen = true;
            renderKbBar();
            document.getElementById('assistant-team-dispatch-btn')?.focus();
          } else panelCallbacks.editFailedQuestion?.(turn);
        });
        answerNode.append(edit);
      } else if (turn.team_pending_synthesis) {
        answerNode.className = 'assistant-turn-notice';
        answerNode.textContent = '团队审查进行中，可查看团队进度。';
      } else if (turn.status === 'running') {
        answerNode.className = 'assistant-turn-notice';
        answerNode.textContent = '运行进行中。';
      } else if ((turn.status === 'completed' && turn.answer) || partial || turn.status === 'failed' || turn.status === 'unconfirmed') {
        answerNode.className = ((turn.status === 'failed' && !partial) || turn.status === 'unconfirmed')
          ? 'assistant-turn-notice' : 'assistant-chat-answer prism-turn-conclusion';
        if (partial || (turn.status === 'completed' && turn.answer)) {
          const finalText = partial && turn.status !== 'completed'
            ? (teamData?.summary?.final_result?.summary || '') : turn.answer;
          if (finalText) renderMarkdownInto(answerNode, finalText, citations, openCitationFn);
          else answerNode.replaceChildren();
          if (partial) answerNode.prepend(el('strong', 'prism-turn-result-status', finalText
            ? '部分完成，以下为已核验的结果。' : '部分完成：已交付的结果可在团队详情查看，未完成部分可重新发起。'));
        } else {
          const failedText = turn.status === 'failed' ? (turn.error || '本轮未完成。') : '运行状态待核对。';
          answerNode.textContent = failedText;
          // 后端错误已以「未完成」开头时不要重复前置，避免「未完成本次运行未完成。…」
          if (turn.status === 'failed' && !/^(未完成|本次运行未完成)/.test(failedText)) {
            answerNode.prepend(el('strong', 'prism-turn-result-status', '未完成'));
          }
        }
        if (partial || turn.status === 'failed' || turn.status === 'unconfirmed' || turn.unconfirmed) {
          const refresh = el('button', 'prism-mini-chip', '刷新状态');
          refresh.type = 'button';
          refresh.dataset.reviewRecovery = 'refresh';
          refresh.addEventListener('click', () => panelCallbacks.reloadSession?.());
          answerNode.append(refresh);
          if (!partial && turn.status === 'failed' && turn.user_text && panelCallbacks.editFailedQuestion) {
            const edit = el('button', 'prism-mini-chip', '编辑问题');
            edit.type = 'button';
            edit.addEventListener('click', () => panelCallbacks.editFailedQuestion(turn));
            answerNode.append(edit);
          }
        }
      }
    }

    const timelineSteps = Array.isArray(turn.timeline) ? turn.timeline : (meta.timeline || []);
    if (timelineSteps.length && window.prismButler?.renderButlerTimeline) {
      const timelineEl = window.prismButler.renderButlerTimeline(timelineSteps);
      if (timelineEl) {
        if (answerNode) li.insertBefore(timelineEl, answerNode);
        else li.append(timelineEl);
      }
    }

    if (Array.isArray(tools) && tools.length && window.prismButler?.renderDenialRecoveryCard) {
      for (const tc of tools) {
        if (!tc?.denial_recovery) continue;
        const card = window.prismButler.renderDenialRecoveryCard(tc.denial_recovery, (followText) => {
          const inp = document.getElementById('assistant-chat-input');
          const form = document.getElementById('assistant-chat-compose');
          if (inp && form && followText) {
            inp.value = String(followText).slice(0, inp.maxLength);
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            form.requestSubmit(document.getElementById('assistant-chat-send'));
          }
        });
        if (card) li.append(card);
      }
    }

    const turnsList = activePanelRef?.turns || [];
    if (turnsList.length && turnsList[turnsList.length - 1]?.id === turn.id && turn.status !== 'running' && turn.user_text) {
      const regen = el('button', 'prism-mini-chip prism-regen-btn', '重新生成');
      regen.type = 'button';
      regen.addEventListener('click', () => window.prismAssistantActions?.regenerateLast?.());
      li.append(regen);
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
      li.append(renderInteractiveTeamCard(teamData, turn.answer));
    }

    // 5. Pending Tool / Action Approvals from Live Agent Runtime
    const approvals = Array.isArray(turn.approvals) ? turn.approvals : [];
    if (approvals.length && answerNode && answerNode.classList.contains('status') && turn.status === 'waiting_approval') {
      answerNode.hidden = true;
    }
    for (const ap of approvals) {
      const card = el('section', 'prism-ops-confirm-card prism-approval-card');
      const operation = ap.operation || ap.tool_name || ap.name || ap.tool || '需要确认的操作';
      card.append(el('h4', '', operation));
      if (ap.danger) card.append(el('strong', '', '高风险操作'));
      const impact = ap.impact || ap.reason || ap.summary;
      if (impact) card.append(el('p', 'prism-muted-note', impact));
      const preview = ap.preview ?? ap.arguments;
      if (preview && (typeof preview !== 'object' || Object.keys(preview).length)) {
        const details = el('details', 'prism-approval-preview');
        details.append(el('summary', '', '查看操作明细'),
          el('pre', '', typeof preview === 'string' ? preview : JSON.stringify(preview, null, 2)));
        card.append(details);
      }
      const foot = el('div', 'prism-ops-confirm-foot');
      const allowBtn = el('button', 'primary', '批准执行');
      const rejectBtn = el('button', 'prism-mini-chip', '拒绝');
      allowBtn.type = rejectBtn.type = 'button';
      const st = el('span', 'prism-muted-note', '');
      const owner = activePanelRef;
      const sessionId = owner?.sessionId;
      const runId = ap.run_id || turn.run_id;
      const callId = ap.call_id || ap.tool_call_id;
      const decisionKey = JSON.stringify([sessionId, runId, callId]);
      allowBtn.disabled = rejectBtn.disabled = !sessionId || !runId || !callId || pendingDecisions.has(decisionKey);
      const act = async (decision) => {
        if (owner !== activePanelRef || sessionId !== owner?.sessionId || pendingDecisions.has(decisionKey)) return;
        pendingDecisions.add(decisionKey);
        allowBtn.disabled = rejectBtn.disabled = true;
        st.textContent = '正在提交决定…';
        try {
          const out = await invokeRuntime('approve_action', {
            surface: owner.surface || surfaceMode,
            session_id: sessionId,
            run_id: runId,
            call_id: callId,
            decision,
            confirmation: decision === 'approve' ? '确认' : '拒绝',
          });
          if (!out) throw new Error('未收到主站回执，请刷新会话核对。');
          st.textContent = out.answer || '已收到主站回执。';
        } catch (err) {
          allowBtn.disabled = rejectBtn.disabled = false;
          st.textContent = String(err?.message || err || '审批提交失败');
          return;
        } finally {
          pendingDecisions.delete(decisionKey);
        }
        if (owner === activePanelRef && owner.sessionId === sessionId) await panelCallbacks.reloadSession?.();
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

  async function readScheduledJobs() {
    const data = await invokeRuntime('list_jobs');
    if (!Array.isArray(data?.jobs)) throw new Error('未收到主站的调度任务清单。');
    return data.jobs;
  }

  function scheduledJobSummary(job) {
    const status = { enabled: '已启用', disabled: '已暂停' }[job.status] || '状态待核对';
    return `${job.job_code || job.id}（#${job.id}） · ${status} · 周期（服务端时区） ${job.schedule || '待核对'}`;
  }

  function buildOpsProposalCard(proposal) {
    const card = el('section', 'prism-ops-confirm-card');
    if (!['update_job', 'run_job'].includes(proposal.op)) {
      card.append(el('p', '', '当前主站暂不支持新建调度任务。请查看已有定时任务。'));
      return card;
    }
    const updating = proposal.op === 'update_job';
    const owner = activePanelRef;
    const sessionId = owner?.sessionId;
    card.append(el('h4', '', proposal.opTitle));
    const form = el('form', 'prism-ops-proposal-form');
    form.append(el('p', '', `目标任务编号 · ${proposal.job_id}`));
    let scheduleInput;
    if (updating && proposal.status) {
      form.append(el('p', '', proposal.status === 'enabled' ? '恢复原有周期' : '暂停原有周期'));
    } else if (updating) {
      const label = el('label', '', '调度周期（服务端时区）');
      scheduleInput = document.createElement('input');
      scheduleInput.type = 'text';
      scheduleInput.value = proposal.schedule || '';
      scheduleInput.disabled = Boolean(proposal.submitted || proposal.applied);
      label.append(scheduleInput);
      form.append(label);
    }

    const foot = el('div', 'prism-ops-confirm-foot');
    const st = el('span', 'prism-muted-note', proposal.statusText || '');
    st.setAttribute('role', 'status');
    const buttonText = () => proposal.applied ? (updating ? '已读取' : '已提交')
      : proposal.submitted ? '重新读取' : (updating ? '确认修改' : '确认执行');
    const btn = el('button', 'primary', buttonText());
    btn.type = 'submit';
    btn.disabled = Boolean(proposal.applied || proposal.submitting);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (proposal.applied || proposal.submitting) return;
      proposal.submitting = true;
      btn.disabled = true;
      st.textContent = proposal.submitted ? '正在读取任务…' : '正在提交…';
      try {
        if (updating) {
          if (!proposal.submitted) {
            const change = proposal.status ? { status: proposal.status } : { schedule: scheduleInput.value.trim() };
            if (!change.status && !change.schedule) throw new Error('请填写调度周期。');
            const receipt = await invokeRuntime('update_job', { job_id: proposal.job_id, ...change });
            if (!receipt) throw new Error('未收到修改回执，请查看已有任务核对状态。');
            proposal.submitted = true;
            proposal.requested = change;
            if (scheduleInput) scheduleInput.disabled = true;
          }
          const jobs = await readScheduledJobs();
          const job = jobs.find((row) => String(row.id) === String(proposal.job_id));
          if (!job?.status || !job.schedule) throw new Error('任务回读信息不完整。');
          const differs = Object.entries(proposal.requested || {}).some(([field, value]) => job[field] !== value);
          proposal.statusText = (differs ? '当前设置与提交值不同。' : '') + scheduledJobSummary(job);
        } else {
          const receipt = await invokeRuntime('run_job', { job_id: proposal.job_id });
          if (!receipt) throw new Error('未收到主站回执，请查看任务状态。');
          proposal.statusText = '主站已收到任务请求。';
        }
        proposal.applied = true;
        void refreshLiveRunningTasks();
        window.prismUX?.toast?.(proposal.statusText);
      } catch (err) {
        const detail = String(err?.message || err || '请稍后重试。');
        proposal.statusText = proposal.submitted ? `已收到修改回执，当前状态待核对。${detail}` : detail;
      } finally {
        proposal.submitting = false;
        st.textContent = proposal.statusText;
        btn.textContent = buttonText();
        btn.disabled = Boolean(proposal.applied);
        if (owner === activePanelRef && owner?.sessionId === sessionId && !form.isConnected) {
          forceRepaintFn?.(owner);
        }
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
  function parseSchedule(text) {
    const minMatch = text.match(/每\s*(\d+)\s*分(?:钟)?/);
    if (minMatch) return `interval@${Math.max(1, Math.min(1440, Number(minMatch[1])))}m`;
    const secMatch = text.match(/每\s*(\d+)\s*秒/);
    if (secMatch) return `interval@${Math.max(15, Number(secMatch[1]))}s`;
    const dailyMatch = text.match(/(?:每天|每日)\s*(\d{1,2}:\d{2})/);
    if (dailyMatch) return `daily@${dailyMatch[1].padStart(5, '0')}`;
    const rawMatch = text.match(/(interval@\S+|daily@\S+|hourly@\S+)/i);
    if (rawMatch) return rawMatch[1];
    return null;
  }

  function parseOpsIntent(text) {
    if (/查看正在执行|执行中的任务|运行中的任务|运维队列/.test(text)) {
      return { kind: 'inspect_running' };
    }
    if (/(?:发布|创建|新建|新增|添加|设置).*(?:定时任务|调度任务|监控任务|巡检任务)/.test(text)) {
      return { kind: 'list_schedules', requestedCreation: true };
    }
    if (/(?:查看|列出|显示|查询).*(?:定时任务|调度任务|任务计划)/.test(text)) {
      return { kind: 'list_schedules' };
    }
    const modMatch = text.match(/(?:修改|调整|暂停|禁用|启用|恢复)\s*(?:任务\s*)?([A-Za-z0-9_-]{3,80}|\d+)/);
    if (modMatch) {
      const idOrCode = modMatch[1];
      const jobs = currentLiveData?.ops_jobs || [];
      const found = jobs.find((j) => String(j.id) === idOrCode || j.job_code === idOrCode);
      const status = /暂停|禁用|关闭/.test(text) ? 'disabled' : /启用|恢复|开启/.test(text) ? 'enabled' : null;
      return {
        kind: 'proposal',
        op: 'update_job',
        opTitle: `修改任务「${found?.job_code || idOrCode}」`,
        job_id: String(found?.id || idOrCode),
        schedule: status ? null : parseSchedule(text),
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

  async function openLocalFileTarget(rawTarget, line = 1) {
    const clean = String(rawTarget || '').trim().replace(/^['"`「]|['"`」]$/g, '');
    if (!clean) return { ok: false, reason: '未指定本地文件名或相对路径。' };
    const wsLabel = window.prismLocalWorkspace?.currentLabel?.() || '';
    if (!wsLabel || !window.prismLocalWorkspace?.openFileAtLine) {
      window.prismUX?.hud?.('info', '请先打开一个本地项目目录');
      return { ok: false, reason: `当前尚未打开本地源码项目目录，请先点击「选择文件夹」打开项目后再打开 \`${clean}\`。` };
    }
    const lineNum = Math.max(1, Number(line) || 1);
    const basename = clean.split('/').pop() || clean;
    let resolvedPath = clean;
    try {
      const listed = await window.__TAURI__?.core?.invoke?.('workspace_list_files', { query: basename, limit: 30 });
      const files = Array.isArray(listed?.files) ? listed.files : [];
      const lower = clean.toLowerCase();
      const baseLower = basename.toLowerCase();
      const match = files.find((f) => f?.path && f.path.toLowerCase() === lower)
        || files.find((f) => f?.path && f.path.toLowerCase().endsWith('/' + lower))
        || files.find((f) => f?.path && f.path.split('/').pop().toLowerCase() === baseLower);
      if (match?.path) {
        resolvedPath = match.path;
      } else if (!clean.includes('/')) {
        return { ok: false, reason: `未在当前项目「${wsLabel}」中找到 \`${clean}\`，可以试试 \`/find ${basename}\` 或 按 \`⌘P\` 搜索。` };
      }
    } catch {
      /* fallback to raw path when directory listing IPC is unavailable */
    }
    window.prismPageHost?.closeAllPages?.();
    if (document.body.classList.contains('on-role-home')) {
      if (window.prismRoleHome?.leaveHome) {
        window.prismRoleHome.leaveHome();
      } else {
        const wsEl = document.getElementById('workspace');
        if (wsEl && !wsEl.hidden) document.getElementById('role-open-project')?.click();
      }
    }
    const opened = await window.prismLocalWorkspace.openFileAtLine(resolvedPath, lineNum);
    if (opened === false) {
      return { ok: false, reason: `未能打开文件 \`${resolvedPath}\`，请确认文件路径位于当前已打开的项目中。` };
    }
    window.prismUX?.hud?.('sparkles', `已打开 ${resolvedPath}:${lineNum}`);
    return { ok: true, path: resolvedPath, line: lineNum };
  }

  function matchLocalFileCommand(text) {
    const m = String(text || '').trim().match(
      /^(?:帮我|请)?(?:打开|查看|跳转到|定位到|跳到)(?:一下|到)?\s*(?:本地)?(?:源码|文件)?\s*[「"'`]?([A-Za-z0-9_.\-/]+\.[A-Za-z0-9]{1,12})[」"'`]?(?:(?:\s*[:：#]|\s*第\s*)(\d+)\s*行?)?\s*[。！!？?]*$/i,
    );
    if (!m) return null;
    return { target: m[1], line: m[2] ? Number(m[2]) : 1 };
  }

  function matchVirtualCursorTarget(text) {
    const trimmed = text.trim();
    const m = trimmed.match(/^(?:帮我|请)?(?:用鼠标)?(?:打开|切到|切换到|点开|点击|带我去|跳转|进入)(?:一下|到)?\s*(.+)$/);
    if (!m) return null;
    const rawTarget = m[1].replace(/[。！!？?]+$/, '').trim();
    if (!rawTarget) return null;
    const lower = rawTarget.toLowerCase();
    // 长别名优先：「报告模板」不应被更早登记的短别名「报告」抢先命中，
    // 「Agent 资产审批」也不应被「审批」抢先命中。
    const ordered = [...NAV_ALIASES].sort((a, b) => String(b[0]).length - String(a[0]).length);
    for (const [alias, canonical] of ordered) {
      if (lower.includes(alias.toLowerCase())) return canonical;
    }
    return rawTarget;
  }

  // 纯能力介绍/自我介绍：本地秒回，不启动团队（避免「你能做什么」也组队 25 秒、并防止临时成员把自身限制说成小菱的限制）。
  const CAPABILITY_INTRO_RE = /^(?:你好[，,\s]*)?(?:请问[，,\s]*)?(?:小菱|你)(?:是(?:谁|做什么的)?|(?:能|可以|会)(?:帮我)?(?:做|干)?(?:些)?什么|能干什么|有什么(?:功能|能力|用处)|有哪些(?:功能|能力)|能为我做什么)[？?。.!！\s呀啊呢嘛哦啦~～]*$/;
  const SELF_INTRO_RE = /^(?:请)?(?:你)?(?:介绍|说说|讲讲|说一下)(?:一下)?(?:你|小菱)(?:自己)?[？?。.!！\s呀啊呢嘛哦啦~～]*$|^(?:你|小菱)(?:叫什么名字|叫什么|的名字是什么)[？?。.!！\s呀啊呢嘛哦啦~～]*$/;
  const GREETING_RE = /^(?:小菱[，,\s]*)?(?:你好|您好|hi|hello|嗨|哈啰|哈喽|在吗|在不在|早上好|上午好|下午好|晚上好)(?:[，,\s]*小菱)?[\s！!。.~～,，]*$/i;
  const THANKS_RE = /^(?:谢谢|多谢|感谢|thanks|thank you|多谢啦|谢啦)[\s！!。.~～,，]*$/i;
  function capabilityIntroAnswer() {
    return [
      '小菱是 Prism 平台上的智能助手，可以帮你：',
      '',
      '· 查看云端项目、审查任务和审查报告；',
      '· 发起代码审查（选项目/文件 → 看进度 → 看报告与问题详情）；',
      '· 组织多成员专家团队做只读复核并汇总核验；',
      '· 查看安全态势与规则库、渗透测试与双人授权、操作审计等（按你的权限）；',
      '· 直接在客户端里替你操作：点击按钮、填写输入框、滚动页面、列出当前页面可点控件；',
      '· 电脑级操作：截图、全屏/最小化窗口、打开应用或网址。',
      '',
      '比如可以直接说：「点击云端项目列表」「在项目名称输入 xxx」「滚动到底部」「截图」「打开计算器」。',
      '把具体问题或项目名直接发我，我来处理。',
    ].join('\n');
  }

  const COMPUTER_APPS = [
    '计算器', 'Calculator', '备忘录', 'Notes', '访达', 'Finder', 'Safari',
    '文本编辑', 'TextEdit', '系统设置', 'System Settings', '日历', 'Calendar',
    '提醒事项', 'Reminders', '预览', 'Preview',
  ];
  const COMPUTER_APP_ALIASES = {
    '计算器': 'Calculator', '备忘录': 'Notes', '访达': 'Finder', '文本编辑': 'TextEdit',
    '系统设置': 'System Settings', '日历': 'Calendar', '提醒事项': 'Reminders', '预览': 'Preview',
  };
  let lastScreenshotPath = '';

  function parseComputerCommand(text) {
    const t = String(text || '').trim();
    if (!t || t.length > 120) return null;
    const url = t.match(/https?:\/\/[^\s，。""'<>]+/i);
    if (url && /(?:打开|访问|浏览|看看|去|进入)/.test(t)) return { action: 'open_url', target: url[0] };
    if (/(?:屏幕录制|录屏权限|录屏设置).*(?:设置|权限|打开)|(?:打开|去|查看).*(?:屏幕录制|录屏权限|录屏设置)/.test(t) && t.length <= 40) {
      return { action: 'open_screen_recording_settings' };
    }
    if (/(?:打开|查看|看看|看).*(?:截图|截屏)|(?:刚才|刚刚).*(?:截图|截屏)/.test(t) && t.length <= 40) {
      return { action: /访达|文件夹|显示/.test(t) ? 'reveal_screenshot' : 'open_screenshot' };
    }
    if (/(?:截图|截屏|截个图|屏幕截图|截一张|再截|截一下|截个屏|给我截)/.test(t) && t.length <= 30) return { action: 'screenshot' };
    if (/(?:全屏|最大化窗口|窗口最大化|退出全屏)/.test(t) && t.length <= 30) return { action: 'window_fullscreen' };
    if (/(?:最小化)/.test(t) && t.length <= 30) return { action: 'window_minimize' };
    const m = t.match(/(?:打开|启动|开一下)(?:应用|程序|软件)?\s*[「"']?(.+?)[」"']?(?:应用|程序|软件)?[。!！\s]*$/);
    if (m) {
      const name = String(m[1] || '').trim();
      if (COMPUTER_APPS.some((app) => app.toLowerCase() === name.toLowerCase())) {
        return { action: 'open_app', target: COMPUTER_APP_ALIASES[name] || name };
      }
    }
    return null;
  }

  async function interceptSend(panel, text) {
    const quickText = String(text || '').trim();

    // Coding Agent（0.27.78+）：/code <任务>、编程任务：<任务>、继续编程任务
    if (window.prismCodingAgent?.matches?.(quickText)) {
      const statusEl = document.getElementById('assistant-chat-status');
      const stopBtn = document.getElementById('assistant-chat-stop');
      const onProgress = (ev) => {
        if (statusEl && ev?.detail?.message) statusEl.textContent = String(ev.detail.message);
      };
      const onStopClick = (ev) => {
        if (window.prismCodingAgent?.isRunning?.()) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          window.prismCodingAgent.stop();
        }
      };
      const prevStopHidden = stopBtn ? stopBtn.hidden : true;
      const prevStopLabel = stopBtn ? stopBtn.textContent : '停止回答';
      window.addEventListener('prism:coding-agent-progress', onProgress);
      if (stopBtn) {
        stopBtn.hidden = false;
        stopBtn.disabled = false;
        stopBtn.textContent = '停止编程任务';
        stopBtn.addEventListener('click', onStopClick, true);
      }
      try {
        const outcome = await window.prismCodingAgent.run(quickText);
        appendSyntheticRichTurn(text, outcome);
      } finally {
        window.removeEventListener('prism:coding-agent-progress', onProgress);
        if (stopBtn) {
          stopBtn.removeEventListener('click', onStopClick, true);
          stopBtn.hidden = prevStopHidden;
          stopBtn.textContent = prevStopLabel;
        }
      }
      return true;
    }
    if (CAPABILITY_INTRO_RE.test(quickText) || SELF_INTRO_RE.test(quickText)) {
      appendSyntheticRichTurn(text, { answer: capabilityIntroAnswer(), status: 'completed' });
      return true;
    }
    if (GREETING_RE.test(quickText)) {
      appendSyntheticRichTurn(text, { answer: '你好！我是小菱。\n\n' + capabilityIntroAnswer(), status: 'completed' });
      return true;
    }
    if (THANKS_RE.test(quickText)) {
      appendSyntheticRichTurn(text, { answer: '不客气！还有需要就直接告诉我。', status: 'completed' });
      return true;
    }

    // 0.45 电脑级操作（打开应用/网址、截图、窗口全屏/最小化）——按提示代用户操作。
    const computer = parseComputerCommand(quickText);
    if (computer) {
      const wantsScreenshotFile = computer.action === 'open_screenshot' || computer.action === 'reveal_screenshot';
      if (wantsScreenshotFile && !lastScreenshotPath) {
        appendSyntheticRichTurn(text, {
          answer: '还没有截图。先对我说「截图」，再让我打开。', status: 'completed',
        });
        return true;
      }
      try {
        const res = await window.__TAURI__.core.invoke('workspace_computer_action', {
          action: computer.action,
          target: wantsScreenshotFile ? lastScreenshotPath : (computer.target || null),
        });
        if (computer.action === 'screenshot' && res?.path) lastScreenshotPath = res.path;
        let answer;
        if (computer.action === 'open_url') answer = `已在系统浏览器中打开：${computer.target}`;
        else if (computer.action === 'open_app') answer = `已打开应用「${computer.target}」。`;
        else if (computer.action === 'screenshot') answer = `已截屏${res?.width ? `（${res.width}×${res.height}）` : ''}，保存到：${res?.path || '临时目录'}`;
        else if (computer.action === 'window_fullscreen') answer = res?.fullscreen ? '已切换为全屏。' : '已退出全屏。';
        else if (computer.action === 'window_minimize') answer = '已最小化窗口（可从程序坞重新打开）。';
        else if (computer.action === 'open_screen_recording_settings') answer = '已打开系统设置的「屏幕录制」权限页：在列表里勾选 Prism，然后回到这里再说一次「截图」。';
        else if (computer.action === 'open_screenshot') answer = '已打开刚才的截图。';
        else if (computer.action === 'reveal_screenshot') answer = '已在访达中显示刚才的截图。';
        else answer = '已完成电脑操作。';
        if (computer.action === 'window_fullscreen') {
          // 全屏切换会夺走输入框焦点：切回后把光标还回小菱输入框
          window.setTimeout(() => {
            const input = document.querySelector('#prism-assistant-input, textarea[placeholder*="给小菱"], textarea[aria-label="给小菱发消息"]');
            if (input && typeof input.focus === 'function') { try { input.focus(); } catch (_) {} }
          }, 500);
        }
        appendSyntheticRichTurn(text, {
          answer, status: 'completed',
          tool_calls: [{ name: `computer_${computer.action}`, label: '电脑操作', status: 'completed', summary: answer }],
        });
      } catch (err) {
        appendSyntheticRichTurn(text, {
          answer: computer.action === 'screenshot'
            ? `电脑操作未完成：${String(err?.message || err || '请稍后重试')} 可对我说「打开屏幕录制设置」去授权。`
            : `电脑操作未完成：${String(err?.message || err || '请稍后重试')}`,
          status: 'failed',
          tool_calls: [{ name: `computer_${computer.action}`, label: '电脑操作', status: 'failed' }],
        });
      }
      return true;
    }

    // 0.46 「当前页面有什么能点的」——基于真实可见控件观察回答
    if (/(?:这个|当前|现在)?(?:页面|界面|屏幕).*(?:有(?:什么|哪些)|能(?:点|操作|做)(?:什么|哪些))|(?:有(?:什么|哪些)(?:按钮|入口|可以点)|能(?:看到|操作)(?:什么|哪些)(?:按钮|入口)?)/.test(quickText)) {
      const opts = window.prismVirtualCursor?.observe?.() || [];
      const inputs = window.prismVirtualCursor?.observeInputs?.() || [];
      const labels = [...new Set(opts.map((o) => String(o.label || '').trim()).filter(Boolean))].slice(0, 30);
      const inputLabels = [...new Set(inputs.map((o) => String(o.label || '输入框').trim()).filter(Boolean))].slice(0, 12);
      const lines = labels.map((label, i) => `${i + 1}. ${label}`);
      const answer = labels.length
        ? `当前能点到的控件（${labels.length} 个）：\n${lines.join('\n')}` + (inputLabels.length ? `\n\n可填写：${inputLabels.join('、')}` : '') + '\n\n直接说「点击 xxx」或「在 xxx 输入 …」我就来操作。'
        : '当前页面没有看到可操作的按钮或输入框。';
      appendSyntheticRichTurn(text, { answer, status: 'completed' });
      return true;
    }
    // 0. 微信扫码绑定优先于页面点击/团队编排，确保「绑定微信」始终直接出二维码
    if (surfaceMode === 'admin' && /微信/.test(text) && /(绑定|配置|二维码|推送)/.test(text)) {
      try {
        const bound = await invokeRuntime('auto_loop_wechat_bind_qr', { provider: 'wecom_webhook' });
        if (!bound?.qr_image_data) throw new Error('主站未返回二维码');
        appendSyntheticRichTurn(text, {
          answer: '已生成一次性微信绑定二维码。请用手机扫码，在打开的页面粘贴企业微信 Webhook 或推送 Token；二维码 10 分钟内有效，绑定成功后立即失效。',
          tool_calls: [{ name: 'auto_loop_wechat_bind_qr', label: '生成微信扫码绑定二维码', status: 'completed', summary: String(bound.qr_content || '') }],
          images: [bound.qr_image_data],
        });
      } catch (err) {
        appendSyntheticRichTurn(text, {
          answer: `微信二维码生成失败：${String(err?.message || err || '请确认 SECOPS_PUBLIC_BASE_URL 已配置后重试。')}`,
          status: 'failed',

          tool_calls: [{ name: 'auto_loop_wechat_bind_qr', label: '生成微信扫码绑定二维码', status: 'failed' }],
        });
      }
      return true;
    }

    // 0. Local Codex-grade Butler workflows (/audit-changes, /scan-project, /find, /fix, /clear, /review)
    if (window.prismButler?.interceptSlash) {
      const butlerRes = await window.prismButler.interceptSlash(text);
      if (butlerRes) {
        if (butlerRes.clearChat) {
          clearSyntheticTurns(panel?.sessionId ?? null);
          panelCallbacks.startNewSession?.();
          window.prismUX?.hud?.('check', butlerRes.answer || '已清空当前对话');
          return true;
        }
        if (butlerRes.handled) {
          appendSyntheticRichTurn(text, {
            answer: butlerRes.answer,
            timeline: butlerRes.timeline || [],
            status: 'completed',
          });
          return true;
        }
        if (butlerRes.rewrittenPrompt) {
          if (Array.isArray(butlerRes.timeline) && butlerRes.timeline.length) {
            window.prismUX?.hud?.('sparkles', `已完成 ${butlerRes.timeline.length} 步本地代码采集，交由小菱深度推理`);
          }
          return { rewrittenPrompt: butlerRes.rewrittenPrompt, timeline: butlerRes.timeline || [] };
        }
      }
    }

    // 1a. Local Workspace File Open / Jump (e.g. 打开 workspace.js, 查看 main.py:42)
    const fileCmd = matchLocalFileCommand(text);
    if (fileCmd) {
      const openedRes = await openLocalFileTarget(fileCmd.target, fileCmd.line);
      appendSyntheticRichTurn(text, {
        answer: openedRes.ok
          ? `已在编辑器中为你打开本地文件 \`${openedRes.path}:${openedRes.line}\`。`
          : openedRes.reason,
        status: 'completed',
        tool_calls: [{
          name: 'open_local_file',
          label: `打开本地文件 ${fileCmd.target}`,
          status: openedRes.ok ? 'completed' : 'failed',
          summary: openedRes.ok ? `${openedRes.path}:${openedRes.line}` : openedRes.reason,
        }],
      });
      return true;
    }

    // 1a.5 撤销上一步界面操作（只回滚最近一次填入 / 下拉选择）
    if (/^(?:请|麻烦|帮我)?\s*(?:撤销|撤回)(?:上一步|刚才的?(?:操作|输入|修改|填写|选择)?)?[。!！?？\s]*$/.test(quickText)
        && window.prismVirtualCursor?.undoLast) {
      const undone = window.prismVirtualCursor.undoLast();
      appendSyntheticRichTurn(text, {
        answer: undone.ok
          ? `已撤销上一步：把「${undone.label}」改回「${undone.previous || '（空）'}」。`
          : (undone.reason || '没有可撤销的上一步。'),
        status: 'completed',
        tool_calls: [{
          name: 'virtual_cursor_undo',
          label: '撤销上一步',
          status: undone.ok ? 'completed' : 'failed',
          summary: undone.ok ? `恢复为「${undone.previous || '（空）'}」` : (undone.reason || '没有可撤销的步骤'),
        }],
      });
      return true;
    }

    // 1b. Structured Multi-Step Virtual Cursor Navigation / UI Operation
    let uiPlan = window.prismVirtualCursor?.parseNaturalUiPlan?.(text, NAV_ALIASES) || [];
    let retryUiPlan = false;
    if (!uiPlan.length && /^(?:重试|再试一次|重试未完成|继续完成|继续|继续刚才的)[。!！?？\s]*$/.test(quickText)
        && window.prismVirtualCursor?.hasPendingPlan?.()) {
      uiPlan = window.prismVirtualCursor.getPendingPlan?.() || [];
      retryUiPlan = true;
    }
    if (uiPlan.length && window.prismVirtualCursor?.executePlan) {
      const results = retryUiPlan
        ? await window.prismVirtualCursor.retryPendingPlan()
        : await window.prismVirtualCursor.executePlan(uiPlan);
      const okSteps = results.filter((r) => r?.ok);
      const failed = results.find((r) => !r?.ok);
      // UI 里点不到时：如果是「打开 X」，可能是应用名 → 试着启动已安装的应用
      if (!okSteps.length && failed && /^(?:请|麻烦|帮我|帮忙)?\s*(?:打开|启动|开一下)/.test(quickText)) {
        const appName = quickText.replace(/^(?:请|麻烦|帮我|帮忙)?\s*(?:打开|启动|开一下)(?:应用|程序|软件)?\s*[「"']?/, '').replace(/[」"']?(?:应用|程序|软件)?[。!！\s]*$/, '').trim();
        if (appName && appName.length <= 40) {
          try {
            await window.__TAURI__.core.invoke('workspace_computer_action', { action: 'open_app', target: appName });
            appendSyntheticRichTurn(text, {
              answer: `已打开应用「${appName}」。`, status: 'completed',
              tool_calls: [{ name: 'computer_open_app', label: '电脑操作', status: 'completed', summary: `已打开应用「${appName}」` }],
            });
            return true;
          } catch (_) { /* fall through to UI failure answer */ }
        }
      }
      const summaryLines = results.map((r, idx) =>
        `${idx + 1}. ${r?.ok ? `已执行「${r.label || uiPlan[idx]?.stepLabel || '界面操作'}」${r.value ? `（${r.value}）` : ''}` : `未完成：${r?.reason || '目标控件不可用'}`}`
      );
      const answer = !results.length
        ? '未能执行该界面操作，请确认目标功能在当前界面可用（可按 Esc 重置接管状态）。'
        : (failed && !okSteps.length
          ? `${failed.reason}\n\n已自动重试 3 次仍未完成。可以调整说法再说一次，或检查目标在当前界面是否可见。`
          : `已协同完成 ${okSteps.length}/${results.length} 步界面操作（随时可按 Esc 停止接管）：\n${summaryLines.join('\n')}`
            + (failed ? '\n\n未完成的那一步已自动重试 3 次；可以再说「重试」接着完成剩余步骤。' : ''));
      appendSyntheticRichTurn(text, {
        answer,
        status: 'completed',
        tool_calls: results.map((r, idx) => ({
          name: `virtual_cursor_${uiPlan[idx]?.action || 'click'}`,
          label: (results[idx]?.label || uiPlan[idx]?.stepLabel || '界面协同操作').split('|')[0],
          status: r?.ok ? 'completed' : 'failed',
          summary: r?.ok ? `命中「${r.label || String(uiPlan[idx]?.target || '').split('|')[0]}」` : (r?.reason || '未完成'),
        })),
      });
      return true;
    }
    const navTarget = matchVirtualCursorTarget(text);
    if (navTarget && window.prismVirtualCursor) {
      const res = await window.prismVirtualCursor.moveToAndClick(navTarget, { stepLabel: navTarget });
      appendSyntheticRichTurn(text, {
        answer: res.ok
          ? `已使用虚拟鼠标点击「${res.label}」，并完成页面/功能切换。`
          : res.reason,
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

    // 3. Conversational Ops Management Agent in 管理会话
    if (kbContext?.can_admin_mode && surfaceMode === 'admin') {
      const opsIntent = parseOpsIntent(text);
      if (opsIntent?.kind === 'list_schedules') {
        const ownerSession = panel.sessionId;
        const prefix = opsIntent.requestedCreation ? '当前主站暂不支持新建调度任务。\n' : '';
        let answer;
        let status = 'completed';
        try {
          const jobs = await readScheduledJobs();
          answer = prefix + (jobs.length ? jobs.map(scheduledJobSummary).join('\n') : '主站当前没有可见的调度任务。');
        } catch (err) {
          status = 'failed';
          answer = prefix + '读取已有任务失败。' + String(err?.message || err);
        }
        if (activePanelRef === panel && panel.sessionId === ownerSession) appendSyntheticRichTurn(text, { answer, status });
        return true;
      }
      if (opsIntent?.kind === 'inspect_running') {
        await refreshLiveRunningTasks();
        liveTasksOpen = true;
        renderKbBar();
        const cnt = liveCountFromData(currentLiveData);
        appendSyntheticRichTurn(text, {
          answer: `管理 Agent 已完成实时运维扫描：当前共有 ${cnt} 项正在执行中的任务，已在上方「执行中任务」面板展开进度详情。`,
          tool_calls: [{ name: 'list_running_ops_tasks', label: '查询正在执行的运维与审查任务', status: 'completed', summary: `活跃 ${cnt} 项` }],
        });
        return true;
      }
      if (opsIntent?.kind === 'proposal') {
        await refreshLiveRunningTasks();
        appendSyntheticRichTurn(text, {
          answer: opsIntent.op === 'update_job' ? '请核对目标任务和要修改的设置。'
            : '请核对需要执行的已有任务。',
          opsProposal: opsIntent,
        });
        return true;
      }
    }

    if (window.prismButler?.enrichNaturalPrompt) {
      const enriched = await window.prismButler.enrichNaturalPrompt(text);
      if (enriched) {
        if (enriched.handled) {
          appendSyntheticRichTurn(text, {
            answer: enriched.answer,
            timeline: enriched.timeline || [],
            status: 'completed',
          });
          return true;
        }
        if (enriched.rewrittenPrompt) {
          if (Array.isArray(enriched.timeline) && enriched.timeline.length) {
            window.prismUX?.hud?.('sparkles', `已完成 ${enriched.timeline.length} 步本地代码采集，交由小菱深度推理`);
          }
          return { rewrittenPrompt: enriched.rewrittenPrompt, timeline: enriched.timeline || [] };
        }
      }
    }

    return false;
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

  function openOpsPrompt(promptText, opts = {}) {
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
      const form = document.getElementById('assistant-chat-compose');
      const sendBtn = document.getElementById('assistant-chat-send');
      if (inp) {
        if (promptText) {
          inp.value = String(promptText).slice(0, inp.maxLength > 0 ? inp.maxLength : 4096);
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (opts.clearStale !== false && inp.value) {
          inp.value = '';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (!inp.disabled) inp.focus();
        if (opts.autoSubmit && promptText && form && sendBtn && !sendBtn.disabled) {
          form.requestSubmit(sendBtn);
        }
      }
    }, 120);
  }

  window.addEventListener('prism:account-changed', () => {
    kbContext = null;
    currentLiveData = null;
    teamDrafts.clear();
    pendingDecisions.clear();
    richTurnsMeta.clear();
    syntheticTurnsBySession.clear();
    // 账户切换/登录完成：按新 scope 重新载入本地快答（不要删持久化，否则重启即丢）
    loadSyntheticTurnsFromStorage();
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
        // 自定义拖拽/缩放只在本会话保留：重启后回到默认停靠，避免上次拖出来的
        // 493×730 之类尺寸在新会话里直接盖住主区（真机复核反馈）。
        sessionStorage.setItem(XL_BOUNDS_KEY, JSON.stringify({ left: l, top: t, width: w, height: h }));
        localStorage.removeItem(XL_BOUNDS_KEY);
      } catch {
        /* ignore */
      }
    }
  }

  function resetXlBounds(panelEl) {
    if (!panelEl) return;
    panelEl.classList.remove('is-custom-bounds');
    try {
      sessionStorage.removeItem(XL_BOUNDS_KEY);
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
      const raw = sessionStorage.getItem(XL_BOUNDS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && Number.isFinite(parsed.left) && Number.isFinite(parsed.top) && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
        const safeTop = Math.max(54, Number(parsed.top) || 72);
        const safeHeight = Math.min(Number(parsed.height) || 620, Math.max(380, window.innerHeight - safeTop - 16));
        applyXlBounds(panelEl, { ...parsed, top: safeTop, height: safeHeight }, false);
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
    // 旧版把自定义 bounds 写进 localStorage，会跨启动恢复成奇怪尺寸；升级时清掉。
    try { localStorage.removeItem(XL_BOUNDS_KEY); } catch { /* ignore */ }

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
          const minTop = 72;
          const w = Math.min(720, Math.max(460, Math.round(vw * 0.56)));
          const h = Math.min(680, Math.max(440, Math.round(vh * 0.78)));
          const top = Math.max(minTop, Math.min(Math.max(minTop, vh - h - 24), Math.round((vh - h) / 2)));
          const left = Math.max(16, Math.round((vw - w) / 2));
          applyXlBounds(panelEl, { left, top, width: w, height: h }, true);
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

  // File context chip above compose box + `/` slash command palette (N-L3, X2)
  function initComposerAddons() {
    const compose = document.getElementById('assistant-chat-compose');
    const inp = document.getElementById('assistant-chat-input');
    const chipBar = document.getElementById('assistant-file-chip-bar');
    const chipBtn = document.getElementById('assistant-file-chip');
    if (!compose || !inp || compose.dataset.prismRichBound === '1') return;
    compose.dataset.prismRichBound = '1';
    compose.style.position = 'relative';

    const syncFileChip = () => {
      if (!chipBar || !chipBtn) return;
      const activePath = window.prismLocalWorkspace?.activeFilePath?.();
      chipBar.hidden = !activePath || activePanelRef?.mode === 'guest';
      if (activePath) {
        const base = String(activePath).split('/').pop() || activePath;
        chipBtn.textContent = `当前文件：${base}`;
        const alreadyMentioned = inp.value.includes(activePath);
        chipBtn.setAttribute('aria-pressed', String(alreadyMentioned));
      }
    };
    if (chipBtn) {
      chipBtn.addEventListener('click', () => {
        const activePath = window.prismLocalWorkspace?.activeFilePath?.();
        if (!activePath || inp.disabled) return;
        const prefix = `结合文件 ${activePath}：`;
        if (!inp.value.includes(activePath)) {
          inp.value = `${prefix}${inp.value}`.slice(0, inp.maxLength);
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }
        inp.focus();
        syncFileChip();
      });
    }
    window.addEventListener('prism:workspace-updated', syncFileChip);
    window.addEventListener('prism:file-opened', syncFileChip);
    syncFileChip();

    const PINNED_KEY = 'prism.desktop.pinnedPrompts';
    const SLASH_PRESETS = [
      { cmd: '/codex', desc: '多步采集 Git/引用与智能切片定位问题', fill: '/codex ' },
      { cmd: '/verify', desc: '探测并实时流式运行本地白名单测试', fill: '/verify' },
      { cmd: '/apply-batch', desc: '提取最近回答的多文件补丁，批量 Hunk Diff 应用', fill: '/apply-batch' },
      { cmd: '/escalations', desc: '查看转交管理员协同群的协助回执', fill: '/escalations' },
      { cmd: '/audit-changes', desc: 'Codex 级本地 Git 变更批量预审', fill: '/audit-changes' },
      { cmd: '/scan-project', desc: '全项目文件索引与规则体检', fill: '/scan-project' },
      { cmd: '/find', desc: '全项目全文检索关键词（如 /find token）', fill: '/find ' },
      { cmd: '/fix', desc: '读取当前源码并让小菱生成修复代码', fill: '/fix' },
      { cmd: '/help', desc: '查看小菱原生端全部能力与快捷键', fill: '/help' },
      { cmd: '/clear', desc: '清空当前小菱对话视图并开启新会话', fill: '/clear' },
      { cmd: '/review', desc: '审查本地 Git 未提交改动风险', fill: '/review' },
      { cmd: '/审查', desc: '审查当前文件或项目代码风险', fill: '请重点审查当前代码的注入、鉴权越权与边界异常风险，并给出修复建议：' },
      { cmd: '/解释', desc: '逐步讲解核心逻辑与调用链路', fill: '请清晰梳理当前文件或模块的核心流程、关键状态流转与潜在注意点：' },
      { cmd: '/修安全', desc: '给出可落地的安全修复代码', fill: '请针对当前安全风险给出可直接应用替换的完整安全修复代码：' },
      { cmd: '/补单测', desc: '设计核心分支与异常单测', fill: '请为当前函数和边界路径补充高覆盖率单元测试用例：' },
      { cmd: '/看报告', desc: '打开审查报告中心', fill: '/看报告' },
    ];
    const readPinned = () => {
      try {
        const raw = localStorage.getItem(PINNED_KEY);
        const list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list.filter(x => x && typeof x.fill === 'string') : [];
      } catch { return []; }
    };
    const menu = document.createElement('div');
    menu.className = 'prism-slash-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    compose.append(menu);
    let slashActive = 0;
    let currentMatches = [];
    let atQueryTimer = 0;

    const closeSlash = () => { menu.hidden = true; currentMatches = []; };
    const paintMenuRows = (onPick) => {
      menu.replaceChildren();
      currentMatches.forEach((it, idx) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'prism-slash-item';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(idx === slashActive));
        row.append(el('strong', '', it.cmd), el('span', '', it.desc));
        row.addEventListener('mousedown', (e) => { e.preventDefault(); onPick(it); });
        menu.append(row);
      });
      menu.hidden = false;
    };
    const applySlash = (item) => {
      closeSlash();
      if (item.replaceRange) {
        const val = inp.value;
        const { start, end } = item.replaceRange;
        const nextVal = val.slice(0, start) + item.fill + val.slice(end);
        inp.value = nextVal.slice(0, inp.maxLength);
        const caret = Math.min(inp.value.length, start + item.fill.length);
        inp.setSelectionRange(caret, caret);
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.focus();
        return;
      }
      if (typeof item.action === 'function') {
        inp.value = '';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        item.action();
        return;
      }
      inp.value = item.fill.slice(0, inp.maxLength);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.focus();
    };
    const detectAtToken = () => {
      if (document.body.classList.contains('prism-role-admin')) return null;
      if (document.getElementById('workspace')?.hidden) return null;
      const val = inp.value;
      const caret = inp.selectionStart ?? val.length;
      const before = val.slice(0, caret);
      const m = before.match(/(^|[^A-Za-z0-9_.])@([A-Za-z0-9_.\-/]*)$/);
      if (!m) return null;
      const start = before.length - m[2].length - 1;
      return { start, end: caret, query: m[2] };
    };
    const renderAtMenu = async (tokenInfo) => {
      const qLower = tokenInfo.query.toLowerCase();
      const base = [];
      const ap = window.prismLocalWorkspace?.activeFilePath?.() || '';
      if (ap) base.push({ cmd: '@current-file', desc: `当前文件：${ap}`, fill: '@current-file ' });
      base.push({ cmd: '@git-diff', desc: '注入当前 Git 未提交改动上下文', fill: '@git-diff ' });

      let fileItems = [];
      try {
        const listed = await window.__TAURI__?.core?.invoke?.('workspace_list_files', {
          query: tokenInfo.query || null,
          limit: 10,
        });
        fileItems = (Array.isArray(listed?.files) ? listed.files : [])
          .filter((f) => f?.path && f.editable !== false)
          .slice(0, 8)
          .map((f) => ({ cmd: `@${f.path}`, desc: f.lines ? `${f.lines} 行源码` : '工作区源码', fill: `@${f.path} ` }));
      } catch {
        fileItems = [];
      }
      const nowTok = detectAtToken();
      if (!nowTok || nowTok.start !== tokenInfo.start) return;
      const all = [
        ...base.filter((b) => !qLower || b.cmd.toLowerCase().includes(qLower) || b.desc.toLowerCase().includes(qLower)),
        ...fileItems,
      ];
      if (!all.length) { closeSlash(); return; }
      currentMatches = all.map((it) => ({ ...it, replaceRange: { start: nowTok.start, end: nowTok.end } }));
      slashActive = Math.min(slashActive, currentMatches.length - 1);
      paintMenuRows(applySlash);
    };
    const renderSlash = () => {
      window.clearTimeout(atQueryTimer);
      const val = inp.value;
      if (val.startsWith('/') && !/\s/.test(val.slice(1))) {
        const q = val.slice(1).trim().toLowerCase();
        const all = [...SLASH_PRESETS, ...readPinned().map((p, idx) => ({ cmd: `/收藏${idx + 1}`, desc: p.title || p.fill.slice(0, 18), fill: p.fill }))];
        currentMatches = all.filter(it => !q || it.cmd.toLowerCase().includes(q) || it.desc.toLowerCase().includes(q));
        if (!currentMatches.length) { closeSlash(); return; }
        slashActive = Math.min(slashActive, currentMatches.length - 1);
        paintMenuRows(applySlash);
        return;
      }
      const atInfo = detectAtToken();
      if (atInfo) {
        atQueryTimer = window.setTimeout(() => void renderAtMenu(atInfo), 90);
        return;
      }
      closeSlash();
    };
    inp.addEventListener('input', () => { renderSlash(); syncFileChip(); });
    inp.addEventListener('keydown', (e) => {
      if (menu.hidden || !currentMatches.length || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopImmediatePropagation();
        slashActive = (slashActive + 1) % currentMatches.length;
        paintMenuRows(applySlash);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopImmediatePropagation();
        slashActive = (slashActive - 1 + currentMatches.length) % currentMatches.length;
        paintMenuRows(applySlash);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        e.stopImmediatePropagation();
        applySlash(currentMatches[slashActive]);
      } else if (e.key === 'Enter' && !e.shiftKey) {
        const picked = currentMatches[slashActive];
        const typed = inp.value.trim().toLowerCase();
        const exactCmd = picked && typed === picked.cmd.toLowerCase();
        if (picked?.action || !exactCmd) {
          e.preventDefault();
          e.stopImmediatePropagation();
          applySlash(picked);
        } else {
          // Command already fully typed (e.g. /help): close menu and let form submit cleanly.
          closeSlash();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeSlash();
        // 若 Esc 只关闭了补全菜单（未触发 surface 的 Esc 收起），把焦点留在输入框。
        window.setTimeout(() => { if (inp.getClientRects().length && document.activeElement !== inp) inp.focus({ preventScroll: true }); }, 0);
      }
    }, true);
    inp.addEventListener('blur', () => window.setTimeout(closeSlash, 150));
  }

  setupAssistantWindowControls();
  initComposerAddons();

  window.prismAssistantRich = Object.freeze({
    onInitialize,
    prepareSend,
    interceptSend,
    mergeSyntheticTurns,
    clearSyntheticTurns,
    listSyntheticSessions,
    onTurnsPainted,
    openOpsPrompt,
    stripGroundedPrefix,
    refreshLiveRunningTasks,
    getSurface: () => surfaceMode,
    setRuntimeState,
    setUnreadAlerts,
    resetWindowBounds: () => resetXlBounds(document.getElementById('assistant-chat-panel')),
  });
})();
