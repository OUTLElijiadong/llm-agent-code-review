(() => {
  'use strict';

  const C = () => window.prismCharts;
  const ROLE_NAMES = {
    super_admin: '超级管理员',
    admin: '平台管理员',
    reviewer: '安全审查员',
    user: '成员工作台',
  };
  const AGENT_STATUS_LABELS = {
    running: '运行中',
    thinking: '推理中',
    answering: '生成中',
    approving: '审批中',
    rejecting: '退回中',
    waiting_approval: '待人工确认',
  };

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function icon(code) {
    return window.prismUX?.icon?.(code) || document.createElement('span');
  }

  function showWechatBindQr(data) {
    const overlay = el('div', 'prism-wechat-qr-overlay');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '微信扫码绑定');
    const card = el('div', 'prism-wechat-qr-card');
    const title = el('h3', '', '微信扫码绑定管理小菱');
    const hint = el('p', 'prism-muted-note', '用手机扫码，在打开的页面粘贴企业微信 Webhook 或推送 Token。二维码 10 分钟内有效，绑定成功后立即失效。');
    const image = document.createElement('img');
    image.className = 'prism-wechat-qr-image';
    image.alt = '微信扫码绑定二维码';
    image.src = String(data?.qr_image_data || '');
    const link = el('p', 'prism-muted-note');
    link.textContent = String(data?.qr_content || '');
    const close = el('button', 'prism-mini-chip', '关闭');
    close.type = 'button';
    const dismiss = () => overlay.remove();
    close.addEventListener('click', dismiss);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) dismiss();
    });
    card.append(title, hint, image, link, close);
    overlay.append(card);
    document.body.append(overlay);
    close.focus();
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

  async function cachedAnalytics(action, payload = {}, opts = {}) {
    const key = opts.key || `analytics:${action}:${JSON.stringify(payload)}`;
    const fetcher = () => invokeAnalytics(action, payload);
    if (window.prismCache?.swr) {
      return window.prismCache.swr(key, fetcher, { bindPage: true, ...opts });
    }
    return fetcher();
  }

  let preloadTimer = 0;
  function scheduleDashboardPreload(overviewData, isAdmin) {
    if (!window.prismCache?.preload || !overviewData || (!overviewData.summary && !overviewData.token_usage)) return;
    if (preloadTimer) window.clearTimeout(preloadTimer);
    preloadTimer = window.setTimeout(() => {
      preloadTimer = 0;
      if (!window.prismAccount?.scope?.()) return;
      void window.prismCache.preload(
        'analytics:usage:30::',
        () => invokeAnalytics('token_usage', { days: 30, enterprise_id: null, group_id: null }),
        { ttlMs: 45000 },
      );
      void window.prismCache.preload(
        'analytics:running_tasks',
        () => invokeAnalytics('running_tasks', {}),
        { ttlMs: 12000 },
      );
      if (isAdmin) {
        void window.prismCache.preload(
          'analytics:admin:30',
          () => invokeAnalytics('admin_command_center', { days: 30 }),
          { ttlMs: 30000 },
        );
      }
    }, 250);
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

  function makeDialogPage(id, titleText, subtitleText) {
    let dialog = document.getElementById(id);
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.id = id;
    dialog.className = 'prism-analytics-page';
    dialog.setAttribute('aria-labelledby', `${id}-title`);

    const head = el('header', 'prism-modal-head prism-page-hero-head');
    const titleWrap = el('div', 'prism-page-title-wrap');
    const h2 = el('h2', 'prism-page-title', titleText);
    h2.id = `${id}-title`;
    h2.tabIndex = -1;
    const sub = el('p', 'prism-page-subtitle', subtitleText);
    titleWrap.append(h2, sub);

    const actions = el('div', 'prism-page-head-actions');
    const close = el('button', 'prism-btn-secondary', '关闭');
    close.type = 'button';
    close.dataset.close = 'true';
    close.addEventListener('click', () => dialog.close());
    actions.append(close);

    head.append(titleWrap, actions);

    const status = el('p', 'status prism-page-status');
    status.setAttribute('role', 'status');
    const body = el('div', 'prism-modal-body prism-page-body');
    dialog.append(head, status, body);
    document.body.append(dialog);
    return dialog;
  }

  function kpiTile(label, value, foot, accent = '') {
    const card = el('article', `prism-kpi-tile ${accent ? `is-${accent}` : ''}`);
    card.append(
      el('span', 'prism-kpi-label', label),
      el('strong', 'prism-kpi-value', value),
    );
    if (foot) card.append(el('span', 'prism-kpi-foot', foot));
    return card;
  }

  function sumBillingTotals(items) {
    const out = { inputTokens: 0, outputTokens: 0, chargedMilli: 0, unknownCalls: 0, pendingCalls: 0, reportedCalls: 0 };
    for (const d of Array.isArray(items) ? items : []) {
      out.inputTokens += Number(d.input_tokens || 0);
      out.outputTokens += Number(d.output_tokens || 0);
      out.chargedMilli += Number(d.charged_milli || 0);
      out.unknownCalls += Number(d.unknown_calls || 0);
      out.pendingCalls += Number(d.pending_calls || 0);
      out.reportedCalls += Number(d.reported_calls || 0);
    }
    return out;
  }

  function makeRangeButtons(activeDays, onPick, disabled = false) {
    const group = el('div', 'prism-segmented');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', '统计时间范围');
    for (const d of [7, 30, 90]) {
      const btn = el('button', '', `近 ${d} 天`);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(activeDays === d));
      btn.disabled = disabled;
      btn.addEventListener('click', () => {
        if (activeDays !== d) onPick(d);
      });
      group.append(btn);
    }
    return group;
  }

  // =========================================================================
  // 1. Per-User Overview Bento Dashboard (#prism-home-dashboard in #role-home)
  // =========================================================================
  let homeHost = null;
  let homeDays = 30;
  let homeToken = 0;
  let homePollTimer = 0;
  let lastOverviewData = null;
  let guidanceDismissed = (() => {
    try {
      return sessionStorage.getItem('prism.ux.guidanceDismissed') === '1';
    } catch {
      return false;
    }
  })();

  function openAssistantWithPrompt(promptText) {
    const toggle = document.getElementById('workspace-chat');
    const panel = document.getElementById('assistant-chat-panel');
    if (toggle && (!panel || panel.hidden)) {
      toggle.click();
    }
    window.setTimeout(() => {
      const input = document.getElementById('assistant-chat-input');
      if (input && !input.disabled) {
        if (promptText && !String(input.value || '').trim()) {
          input.value = promptText;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        input.focus({ preventScroll: true });
      }
    }, 60);
  }

  function ensureHomeHost() {
    if (homeHost && homeHost.isConnected) return homeHost;
    const roleHome = document.getElementById('role-home');
    if (!roleHome) return null;
    const anchor = roleHome.querySelector('[data-content], .role-body');
    homeHost = document.createElement('section');
    homeHost.id = 'prism-home-dashboard';
    homeHost.className = 'prism-home-dashboard';
    homeHost.hidden = true;
    homeHost.setAttribute('aria-label', '个人与角色工作台数据大屏');
    if (anchor) roleHome.insertBefore(homeHost, anchor);
    else roleHome.append(homeHost);
    return homeHost;
  }

  function clearHomePoll() {
    if (homePollTimer) {
      window.clearTimeout(homePollTimer);
      homePollTimer = 0;
    }
  }

  function openTaskInLibrary(trigger, id) {
    if (window.prismLibrary?.openContent) {
      if (window.prismPageHost && !window.prismPageHost.prepareSwitch('tasks', { stayOnStage: true })) return;
      void window.prismLibrary.openContent('tasks', trigger, id ? String(id) : undefined, Boolean(id));
    }
  }

  function renderHomeBento(data) {
    const host = ensureHomeHost();
    if (!host) return;
    if (!data || typeof data !== 'object' || (!data.summary && !data.token_usage && !data.running && !data.wallet)) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    lastOverviewData = data;
    host.hidden = false;
    const rights = window.prismRoleRights || {};
    const role = data.role || rights.role || 'user';
    const isAdmin = role === 'admin' || role === 'super_admin' || rights.overview === true;

    const fragment = document.createDocumentFragment();
    const sum = data.summary || {};

    if (!isAdmin && !guidanceDismissed && Number(sum.project_count || 0) === 0) {
      const strip = el('aside', 'prism-guidance-strip');
      strip.setAttribute('aria-label', '下一步建议');
      const copyBox = el('div', 'prism-guidance-copy');
      const badge = el('span', 'prism-guidance-badge', '新手引导');
      const msgText = '先选择本地代码目录或上传云端项目，即可让小菱编排多智能体团队进行深度审查。';
      const msg = el('p', 'prism-guidance-text', msgText);
      copyBox.append(badge, msg);

      const actBox = el('div', 'prism-guidance-actions');
      const coachBtn = el('button', 'prism-mini-chip is-primary', '让小菱引导');
      coachBtn.type = 'button';
      coachBtn.addEventListener('click', () => {
        openAssistantWithPrompt('请结合我的工作台数据，自动拉起 Agent 团队并给出下一步代码审查建议。');
      });
      const dismissBtn = el('button', 'prism-guidance-close', '×');
      dismissBtn.type = 'button';
      dismissBtn.setAttribute('aria-label', '收起下一步建议');
      dismissBtn.title = '本次会话不再显示';
      dismissBtn.addEventListener('click', () => {
        guidanceDismissed = true;
        try {
          sessionStorage.setItem('prism.ux.guidanceDismissed', '1');
        } catch {
          /* ignore */
        }
        strip.remove();
      });
      actBox.append(coachBtn, dismissBtn);
      strip.append(copyBox, actBox);
      fragment.append(strip);
    }

    // Top Bento Toolbar
    const bar = el('div', 'prism-bento-toolbar');
    const titleBox = el('div', 'prism-bento-titlebox');
    titleBox.append(
      el('h3', 'prism-bento-heading', '数据总览'),
      el('span', 'prism-bento-sub', `近 ${homeDays} 天`),
    );
    const controls = el('div', 'prism-bento-controls');
    controls.append(makeRangeButtons(homeDays, (d) => { homeDays = d; void refreshHomeDashboard(); }));

    const usageBtn = el('button', 'prism-mini-chip', isAdmin ? '平台 Token 用量' : '我的 Token 用量');
    usageBtn.type = 'button';
    usageBtn.addEventListener('click', () => openUsagePage(usageBtn));
    const progBtn = el('button', 'prism-mini-chip', '任务进度中心');
    progBtn.type = 'button';
    progBtn.addEventListener('click', () => openTasksProgressPage(progBtn));
    controls.append(usageBtn, progBtn);
    if (!isAdmin) {
      const walletBtn = el('button', 'prism-mini-chip', '我的钱包与会员');
      walletBtn.type = 'button';
      walletBtn.addEventListener('click', () => {
        if (window.prismPageHost && !window.prismPageHost.prepareSwitch('wallet', { stayOnStage: true })) return;
        void window.prismAccountWallet?.open?.(walletBtn);
      });
      controls.append(walletBtn);
    }

    if (isAdmin) {
      const adminBtn = el('button', 'prism-mini-chip is-primary', '系统全景大屏');
      adminBtn.type = 'button';
      adminBtn.addEventListener('click', () => openAdminDashboardPage(adminBtn));
      controls.append(adminBtn);
    }
    bar.append(titleBox, controls);
    fragment.append(bar);

    // KPI Grid
    const tok = data.token_usage;
    const bil = data.billing_usage;
    const wal = data.wallet;
    const kpiGrid = el('div', 'prism-kpi-grid');
    if (data.summary) {
      kpiGrid.append(
        kpiTile('接入项目', C().fmtNum(sum.project_count), `源码文件 ${C().fmtNum(sum.file_count)} 个`),
        kpiTile('代码审查', C().fmtNum(sum.review_count), sum.avg_score ? `平均评分 ${Math.round(sum.avg_score)} 分` : '尚无评分'),
        kpiTile('累计发现问题', C().fmtNum(sum.total_issues), `危急/高危 ${C().fmtNum(sum.severe_issues)} 项`, Number(sum.severe_issues || 0) > 0 ? 'warn' : ''),
      );
    }
    const tokenTotal = tok?.total_tokens ?? null;
    const billingTotal = sumBillingTotals(bil?.items);
    const tokenFoot = tok
      ? `已知调用 ${C().fmtNum(tok.known_calls)} 次${tok.unknown_calls ? ` · 未知 ${C().fmtNum(tok.unknown_calls)}` : ''}`
      : billingTotal.reportedCalls
        ? `计费已记 ${C().fmtNum(billingTotal.reportedCalls)} 次调用`
        : '统计口径基于模型日志';
    kpiGrid.append(
      kpiTile(
        '本账号 Token 用量',
        tokenTotal !== null ? C().fmtNum(tokenTotal) : C().fmtNum(billingTotal.inputTokens + billingTotal.outputTokens),
        tokenFoot,
        'brand',
      ),
    );
    if (wal) {
      const avail = wal.available_milli ?? wal.balance_milli;
      kpiGrid.append(
        kpiTile('钱包可用积分', C().fmtCreditsFromMilli(avail), Number(wal.frozen_milli || 0) > 0 ? `冻结 ${C().fmtCreditsFromMilli(wal.frozen_milli)}` : '实时账户账本'),
      );
    }
    if (kpiGrid.childElementCount) fragment.append(kpiGrid);

    // Live Executing Tasks Strip + Charts Bento
    const grid = el('div', 'prism-bento-grid');

    // Card A: Live Task Progress & Recent Execution
    const runningCard = el('section', 'prism-bento-card prism-span-wide');
    const rcHead = el('div', 'prism-card-head');
    const reviews = Array.isArray(data.running?.reviews) ? data.running.reviews : [];
    const agents = Array.isArray(data.running?.agents) ? data.running.agents : [];
    const liveTotal = reviews.length + agents.length;
    rcHead.append(
      el('h4', '', `正在执行的任务 (${liveTotal})`),
      (() => {
        const more = el('button', 'prism-mini-link', '进入任务进度中心');
        more.type = 'button';
        more.addEventListener('click', () => openTasksProgressPage(more));
        return more;
      })(),
    );
    runningCard.append(rcHead);
    const liveList = el('ul', 'prism-progress-list');
    for (const rv of reviews) {
      liveList.append(C().renderProgressRow({
        status: rv.status === 'running' ? 'running' : 'pending',
        statusLabel: rv.status === 'running' ? '正在审查' : '排队中',
        title: `${rv.project_name || '项目'} · ${rv.task_name || `任务 #${rv.id}`}`,
        processed: rv.processed_files || 0,
        total: rv.total_files || 0,
        subtitle: rv.review_type ? `类型：${rv.review_type}` : '',
        onInspect: (btn) => openTaskInLibrary(btn, rv.id),
      }));
    }
    for (const ag of agents) {
      liveList.append(C().renderProgressRow({
        status: ['running', 'approving', 'rejecting', 'answering'].includes(ag.status) ? 'running' : 'pending',
        statusLabel: ag.status === 'waiting_approval' ? '待你确认' : '智能体运行中',
        title: `${ag.surface === 'admin' ? '管理小菱' : '代码小菱'} · 会话 ${String(ag.session_key || '').slice(0, 14)}`,
        rightText: AGENT_STATUS_LABELS[ag.status] || ag.status,
        subtitle: ag.update_time ? `最近活动 ${String(ag.update_time).slice(0, 19).replace('T', ' ')}` : '',
        onInspect: () => document.getElementById('workspace-chat')?.click(),
        inspectLabel: '打开小菱',
      }));
    }
    if (!liveList.childElementCount) {
      const empty = el('p', 'prism-muted-note', '当前没有排队或运行中的审查/智能体任务，可随时发起审查或查看历史记录。');
      runningCard.append(empty);
    } else {
      runningCard.append(liveList);
    }
    grid.append(runningCard);

    if (!isAdmin) {
      // Card B: Quality Score / Frequency Trend SVG Area Chart
      const trendCard = el('section', 'prism-bento-card');
      const tcHead = el('div', 'prism-card-head');
      const tcTitle = el('h4', '', '代码质量评分趋势');
      const modeSwitch = el('div', 'prism-segmented');
      const btnScore = el('button', '', '评分趋势');
      const btnFreq = el('button', '', '审查频次');
      btnScore.type = btnFreq.type = 'button';
      const trendCanvas = el('div', 'prism-chart-box');

      function paintTrendMode(mode) {
        btnScore.setAttribute('aria-pressed', String(mode === 'score'));
        btnFreq.setAttribute('aria-pressed', String(mode === 'freq'));
        tcTitle.textContent = mode === 'score' ? '代码质量评分趋势' : '每日代码审查频次';
        if (mode === 'score') {
          const pts = (Array.isArray(data.score_trend) ? data.score_trend : []).map((it) => ({
            label: `#${it.task_id}`,
            value: it.score,
          }));
          C().renderAreaLineChart(trendCanvas, pts, { minZero: true, unit: '分', ariaLabel: '质量评分趋势图', emptyTitle: '暂无评分趋势' });
        } else {
          const pts = (Array.isArray(data.review_frequency) ? data.review_frequency : []).map((it) => ({
            label: it.date,
            value: it.count,
          }));
          C().renderAreaLineChart(trendCanvas, pts, { minZero: true, unit: '次', accent: 'teal', ariaLabel: '审查频次趋势图', emptyTitle: '暂无审查频次数据' });
        }
      }
      btnScore.addEventListener('click', () => paintTrendMode('score'));
      btnFreq.addEventListener('click', () => paintTrendMode('freq'));
      modeSwitch.append(btnScore, btnFreq);
      tcHead.append(tcTitle, modeSwitch);
      trendCard.append(tcHead, trendCanvas);
      paintTrendMode((Array.isArray(data.score_trend) && data.score_trend.length) ? 'score' : 'freq');
      grid.append(trendCard);

      // Card C: Risk Severity Donut Chart
      const riskCard = el('section', 'prism-bento-card');
      const rHead = el('div', 'prism-card-head');
      rHead.append(el('h4', '', '风险等级分布'));
      const riskCanvas = el('div', 'prism-chart-box');
      const severityTone = { severe: 'tone-danger', high: 'tone-warn', medium: 'tone-accent', low: 'tone-teal' };
      const severityLabel = { severe: '危急', high: '高危', medium: '中危', low: '低危' };
      const riskItems = (Array.isArray(data.risk_distribution) ? data.risk_distribution : []).map((r) => ({
        name: severityLabel[r.severity] || r.severity,
        value: r.count,
        tone: severityTone[r.severity] || 'tone-1',
      }));
      C().renderDonutChart(riskCanvas, riskItems, { centerLabel: '问题合计', ariaLabel: '风险等级分布图', emptyTitle: '近期暂无风险问题' });
      riskCard.append(rHead, riskCanvas);
      grid.append(riskCard);

      // Card D: Issue Category Horizontal Bars
      const issueCard = el('section', 'prism-bento-card');
      issueCard.append(el('div', 'prism-card-head'));
      issueCard.firstChild.append(el('h4', '', '高频缺陷与问题类型'));
      const issueCanvas = el('div', 'prism-chart-box');
      const issueItems = (Array.isArray(data.issue_types) ? data.issue_types : []).slice(0, 6).map((x, idx) => ({
        label: x.issue_type,
        value: x.count,
        display: `${C().fmtNum(x.count)} 项`,
        tone: `tone-${(idx % 4) + 1}`,
      }));
      C().renderHorizontalBars(issueCanvas, issueItems, { emptyTitle: '暂无分类缺陷统计' });
      issueCard.append(issueCanvas);
      grid.append(issueCard);
    }

    // Card E: Account Daily Token Consumption Wave
    const tokCard = el('section', 'prism-bento-card');
    const tkHead = el('div', 'prism-card-head');
    tkHead.append(
      el('h4', '', '账户 Token 每日消耗趋势'),
      (() => {
        const more = el('button', 'prism-mini-link', '消耗详情');
        more.type = 'button';
        more.addEventListener('click', () => openUsagePage(more));
        return more;
      })(),
    );
    const tokCanvas = el('div', 'prism-chart-box');
    const tokPoints = Array.isArray(tok?.daily)
      ? tok.daily.map((d) => ({ label: d.date, value: d.tokens }))
      : Array.isArray(bil?.items)
        ? bil.items.map((d) => ({ label: d.date, value: Number(d.input_tokens || 0) + Number(d.output_tokens || 0) }))
        : [];
    C().renderAreaLineChart(tokCanvas, tokPoints, {
      minZero: true,
      compact: true,
      unit: 'Token',
      accent: 'indigo',
      ariaLabel: '个人每日 Token 消耗图',
      emptyTitle: '暂无账户 Token 消耗记录',
    });
    tokCard.append(tkHead, tokCanvas);
    grid.append(tokCard);

    fragment.append(grid);
    host.replaceChildren(fragment);
  }

  async function refreshHomeDashboard({ force = false } = {}) {
    const scope = window.prismAccount?.scope?.();
    const roleHome = document.getElementById('role-home');
    if (!scope || !roleHome || roleHome.hidden) return;
    const turn = ++homeToken;
    clearHomePoll();
    try {
      const data = await cachedAnalytics(
        'user_overview',
        { days: homeDays },
        {
          key: `analytics:overview:${homeDays}`,
          ttlMs: 30000,
          force,
          onUpdate: (fresh) => {
            if (turn === homeToken && window.prismAccount?.scope?.() === scope && !roleHome.hidden && fresh) {
              renderHomeBento(fresh);
            }
          },
        },
      );
      if (turn !== homeToken || window.prismAccount?.scope?.() !== scope) return;
      renderHomeBento(data);
      const rights = window.prismRoleRights || {};
      const role = data?.role || rights.role || 'user';
      const isAdmin = role === 'admin' || role === 'super_admin' || rights.overview === true;
      scheduleDashboardPreload(data, isAdmin);
      const activeCount = (data?.running?.reviews?.length || 0) + (data?.running?.agents?.length || 0);
      homePollTimer = window.setTimeout(() => void refreshHomeDashboard({ force: activeCount > 0 }), activeCount > 0 ? 10000 : 45000);
    } catch {
      if (turn === homeToken && !lastOverviewData && homeHost) {
        homeHost.hidden = true;
      }
    }
  }

  // =========================================================================
  // 2. Admin Command Center Embedded Page (#prism-admin-dashboard-page)
  // =========================================================================
  let adminDays = 30;
  let adminBusy = false;

  async function openAdminDashboardPage(trigger, { focusJobs = false, focusAutoLoop = false } = {}) {
    if (window.prismPageHost && !window.prismPageHost.prepareSwitch('admin-panorama', { stayOnStage: true })) return;
    const dialog = makeDialogPage('prism-admin-dashboard-page', '系统全景大屏', '全局算力、财务收支、安全态势、运维调度与区域 Agent 自动固化中心');
    const body = dialog.querySelector('.prism-modal-body');
    const status = dialog.querySelector('.prism-page-status');
    dialog.showModal();
    dialog.querySelector('h2')?.focus({ preventScroll: true });

    await renderAdminContent(dialog, body, status, focusJobs, false, focusAutoLoop);
  }

  async function renderAdminContent(dialog, body, status, focusJobs = false, force = false, focusAutoLoop = false) {
    if (adminBusy) return;
    adminBusy = true;
    const cacheKey = `analytics:admin:${adminDays}`;
    const hasHit = !force && Boolean(window.prismCache?.get?.(cacheKey, { ttlMs: 30000 })?.hit);
    if (!hasHit) {
      status.textContent = '正在汇聚全站系统指标、财务账本与实时运维任务…';
      body.replaceChildren();
    }
    try {
      const data = await cachedAnalytics(
        'admin_command_center',
        { days: adminDays },
        {
          key: cacheKey,
          ttlMs: 30000,
          force,
          onUpdate: (fresh) => {
            if (dialog.open && fresh && !adminBusy) {
              body.replaceChildren();
              void renderAdminContent(dialog, body, status, false, false);
            }
          },
        },
      );
      if (!dialog.open || !data) {
        status.textContent = data === null ? '仅管理员可使用系统全景控制大屏。' : '';
        return;
      }
      status.textContent = '';
      body.replaceChildren();

      // Top Control Strip
      const topBar = el('div', 'prism-page-controls');
      topBar.append(makeRangeButtons(adminDays, (d) => {
        adminDays = d;
        adminBusy = false;
        void renderAdminContent(dialog, body, status, false, false);
      }));
      const refreshBtn = el('button', 'prism-mini-chip', '刷新全景数据');
      refreshBtn.type = 'button';
      refreshBtn.append(icon('refresh'));
      refreshBtn.addEventListener('click', () => {
        adminBusy = false;
        void renderAdminContent(dialog, body, status, false, true);
      });
      const opsChatBtn = el('button', 'prism-mini-chip is-primary', '对话派发运维/监控任务');
      opsChatBtn.type = 'button';
      opsChatBtn.addEventListener('click', () => {
        window.prismAssistantRich?.openOpsPrompt?.('', { clearStale: true });
      });
      topBar.append(refreshBtn, opsChatBtn);
      body.append(topBar);

      // Section 1: Finance / Revenue / Cost (when super_admin)
      if (data.finance) {
        const fin = data.finance;
        const pay = fin.payments || {};
        const wal = fin.wallet || {};
        const cost = fin.cost || {};
        const finCard = el('section', 'prism-bento-card prism-span-wide');
        const head = el('div', 'prism-card-head');
        const topupShortcut = el('button', 'prism-mini-chip is-primary', '向用户钱包充值');
        topupShortcut.type = 'button';
        topupShortcut.addEventListener('click', () => {
          if (window.prismPageHost && !window.prismPageHost.prepareSwitch('wallet-admin', { stayOnStage: true })) return;
          void window.prismWalletAdmin?.open?.(topupShortcut, 'grant');
        });
        head.append(
          el('h3', '', `平台收益与模型消耗总览（近 ${fin.days || adminDays} 天）`),
          el('span', 'prism-pill', fin.pricing ? `现行费率 ${String(fin.pricing.version || '').slice(0, 10)}` : '财务实时核算'),
          topupShortcut,
        );
        finCard.append(head);

        const kpis = el('div', 'prism-kpi-grid');
        kpis.append(
          kpiTile('渠道净收', C().fmtCnyFromFen(pay.net_fen), `收款 ${C().fmtCnyFromFen(pay.gross_fen)} · 退款 ${C().fmtCnyFromFen(pay.refunds_fen)}`, 'teal'),
          kpiTile('托管模型成本', C().fmtCnyFromMicros(cost.platform_cny_micros), `待结算调用 ${C().fmtNum(cost.platform_pending_count)} · 会员未计价 ${C().fmtNum(cost.unpriced_member_requests)}`, 'brand'),
          kpiTile('已记录收支差', cost.documented_difference_cny_micros == null ? '待完整核算' : C().fmtCnyFromMicros(cost.documented_difference_cny_micros), `渠道成单 ${C().fmtNum(pay.paid_count)} 笔`),
          kpiTile('个人/企业积分余池', C().fmtCreditsFromMilli(Number(wal.personal_available_milli || 0) + Number(wal.enterprise_available_milli || 0)), `人工发放 ${C().fmtCreditsFromMilli(wal.admin_issued_milli)}`),
        );
        finCard.append(kpis);

        // 3-column structured breakdown + bar visual
        const cols = el('div', 'prism-three-col');
        const makeCol = (title, pairs) => {
          const sec = el('div', 'prism-ledger-col');
          sec.append(el('h4', '', title));
          const dl = el('dl', 'prism-kv-list');
          for (const [k, v] of pairs) {
            const row = el('div', 'prism-kv-row');
            row.append(el('dt', '', k), el('dd', '', v));
            dl.append(row);
          }
          sec.append(dl);
          return sec;
        };
        cols.append(
          makeCol('渠道收支明细', [
            ['渠道收款', C().fmtCnyFromFen(pay.gross_fen)],
            ['渠道退款', C().fmtCnyFromFen(pay.refunds_fen)],
            ['渠道净收', C().fmtCnyFromFen(pay.net_fen)],
            ['支付订单数', `${C().fmtNum(pay.paid_count)} 笔`],
          ]),
          makeCol('积分账本结构', [
            ['个人可用余额', C().fmtCreditsFromMilli(wal.personal_available_milli)],
            ['企业可用余额', C().fmtCreditsFromMilli(wal.enterprise_available_milli)],
            ['用量预占冻结', C().fmtCreditsFromMilli(wal.reserved_milli)],
            ['人工发放累计', C().fmtCreditsFromMilli(wal.admin_issued_milli)],
            ['余额购买扣款', C().fmtCreditsFromMilli(wal.wallet_charge_milli)],
          ]),
          makeCol('现行平台费率', [
            ['充值包售价', fin.pricing ? `${C().fmtCnyFromFen(fin.pricing.credit_pack_price_fen)} / ${C().fmtNum(fin.pricing.credit_pack_credits)} 积分` : '未配置'],
            ['审查员月费', fin.pricing ? C().fmtCnyFromFen(fin.pricing.reviewer_month_fen) : '—'],
            ['企业席位月费', fin.pricing ? C().fmtCnyFromFen(fin.pricing.enterprise_seat_month_fen) : '—'],
          ]),
        );
        finCard.append(cols);
        body.append(finCard);
      }

      // Section 2: Server Health + Security Posture + Geo Distribution
      const sysSecRow = el('div', 'prism-bento-grid');

      const sys = data.system;
      const sysCard = el('section', 'prism-bento-card');
      sysCard.append(el('div', 'prism-card-head'));
      sysCard.firstChild.append(
        el('h3', '', '宿主机资源与安全态势'),
        el('span', 'prism-pill', sys?.available ? `在线运行时长 ${Math.floor((sys.uptime_seconds || sys.process_uptime_seconds || 0) / 3600)}h` : '只读快照'),
      );
      const resHost = el('div', 'prism-chart-box');
      if (sys?.available) {
        C().renderHorizontalBars(resHost, [
          { label: 'CPU 使用率', value: Number(sys.cpu_percent || 0), display: `${Number(sys.cpu_percent || 0).toFixed(1)}%`, tone: Number(sys.cpu_percent) > 80 ? 'tone-danger' : 'tone-1' },
          { label: '内存使用率', value: Number(sys.memory_percent || 0), display: `${Number(sys.memory_percent || 0).toFixed(1)}% (${C().fmtNum(sys.memory_used_mb)}/${C().fmtNum(sys.memory_total_mb)} MB)`, tone: Number(sys.memory_percent) > 85 ? 'tone-warn' : 'tone-2' },
          { label: '磁盘占用率', value: Number(sys.disk_percent || 0), display: `${Number(sys.disk_percent || 0).toFixed(1)}% (${sys.disk_used_gb || 0}/${sys.disk_total_gb || 0} GB)`, tone: 'tone-3' },
        ], { maxFixed: 100 });
      } else {
        C().emptyState(resHost, '宿主机资源未上报', '');
      }
      sysCard.append(resHost);

      if (data.security) {
        const s = data.security;
        const secStrip = el('div', 'prism-mini-kpis');
        secStrip.append(
          kpiTile('24h 登录成功', C().fmtNum(s.login_success_24h)),
          kpiTile('24h 登录失败', C().fmtNum(s.login_failed_24h), '', Number(s.login_failed_24h) > 20 ? 'warn' : ''),
          kpiTile('24h 拦截恶意文件', C().fmtNum(s.malware_infected_24h), `历史累计 ${C().fmtNum(s.malware_infected_total)}`, Number(s.malware_infected_24h) > 0 ? 'danger' : ''),
        );
        sysCard.append(secStrip);
      }
      sysSecRow.append(sysCard);

      // Geo Login Sources Card
      const geoCard = el('section', 'prism-bento-card');
      geoCard.append(el('div', 'prism-card-head'));
      const geoList = Array.isArray(data.geo) ? data.geo : [];
      geoCard.firstChild.append(el('h3', '', `登录来源地理分布 (${geoList.length})`));
      const geoHost = el('div', 'prism-chart-box');
      C().renderHorizontalBars(
        geoHost,
        geoList.slice(0, 7).map((g, i) => ({
          label: [g.country, g.city, g.ip].filter(Boolean).join(' · ') || '未知位置',
          value: g.count,
          display: `${C().fmtNum(g.count)} 次`,
          tone: `tone-${(i % 4) + 1}`,
        })),
        { emptyTitle: '近 30 天暂无地理登录坐标点' },
      );
      geoCard.append(geoHost);
      sysSecRow.append(geoCard);
      body.append(sysSecRow);

      // Section 3: Platform Daily Token Usage + Calendar Heatmap + Wave Chart
      const tu = data.token_usage;
      const tokCard = el('section', 'prism-bento-card prism-span-wide');
      const tkHead = el('div', 'prism-card-head');
      tkHead.append(
        el('h3', '', `全平台每日模型 Token 消耗与日历热力图（近 ${tu?.days || adminDays} 天）`),
        el('span', 'prism-pill', (tu && tu.start_date && tu.end_date) ? `${tu.start_date} 至 ${tu.end_date} · UTC` : '暂无统计区间'),
      );
      tokCard.append(tkHead);
      if (tu) {
        const knownDays = (tu.daily || []).filter((d) => d.tokens !== null && d.tokens !== undefined);
        const avg = knownDays.length ? Math.round(knownDays.reduce((s, d) => s + Number(d.tokens), 0) / knownDays.length) : null;
        const peak = knownDays.reduce((best, d) => (!best || Number(d.tokens) > Number(best.tokens) ? d : best), null);
        const latest = tu.daily?.[tu.daily.length - 1];
        const tkKpis = el('div', 'prism-kpi-grid');
        tkKpis.append(
          kpiTile('已统计 Token 累计', C().fmtNum(tu.total_tokens), `已知调用 ${C().fmtNum(tu.known_calls)} 次 · 未知 ${C().fmtNum(tu.unknown_calls)} 次`, 'brand'),
          kpiTile('有用量日期日均', avg === null ? '未知' : C().fmtNum(avg), '仅统计已知用量日'),
          kpiTile('最高单日消耗', peak ? C().fmtNum(peak.tokens) : '—', peak ? peak.date : '暂无确认峰日'),
          kpiTile('平台承担成本', tu.platform_cost ? C().fmtCnyFromMicros(tu.platform_cost.actual_cost_cny_micros) : '—', tu.platform_cost ? `结算调用 ${C().fmtNum(tu.platform_cost.settled_calls)} 次` : ''),
        );
        tokCard.append(tkKpis);
        if (latest) {
          const latestBadge = el('p', 'prism-muted-note', `最新自然日 ${latest.date}：${latest.tokens == null ? '未知用量' : `${C().fmtNum(latest.tokens)} Token`}（${C().fmtNum(latest.calls)} 次调用）`);
          tokCard.append(latestBadge);
        }
        const heatBox = el('div', 'prism-chart-box');
        C().renderCalendarHeatmap(heatBox, tu.daily || [], { ariaLabel: '全平台每日 Token 日历热力矩阵' });
        const waveBox = el('div', 'prism-chart-box');
        C().renderAreaLineChart(
          waveBox,
          (tu.daily || []).map((d) => ({ label: d.date, value: d.tokens })),
          { minZero: true, compact: true, unit: 'Token', ariaLabel: '全平台 Token 每日波动波形' },
        );
        tokCard.append(heatBox, waveBox);
      } else {
        const emptyBox = el('div');
        C().emptyState(emptyBox, '暂未获取到平台 Token 统计', '');
        tokCard.append(emptyBox);
      }
      body.append(tokCard);

      // Section 4: Dedicated Live Executing Ops & Scheduled Tasks Board
      const opsSection = el('section', 'prism-bento-card prism-span-wide');
      opsSection.id = 'prism-admin-executing-ops';
      const opsHead = el('div', 'prism-card-head');
      const opsRuns = Array.isArray(data.ops_runs) ? data.ops_runs : [];
      const runningOps = opsRuns.filter((r) => r.status === 'running');
      const liveReviews = Array.isArray(data.running?.reviews) ? data.running.reviews : [];
      const liveAgents = Array.isArray(data.running?.agents) ? data.running.agents : [];
      const totalExecuting = runningOps.length + liveReviews.length + liveAgents.length;
      opsHead.append(
        el('h3', '', `正在执行的运维与定时任务 (${totalExecuting})`),
        (() => {
          const chatQuick = el('button', 'prism-mini-chip is-primary', '在管理对话中查看定时任务');
          chatQuick.type = 'button';
          chatQuick.addEventListener('click', () => {
            window.prismAssistantRich?.openOpsPrompt?.('查看已有定时任务');
          });
          return chatQuick;
        })(),
      );
      opsSection.append(opsHead);

      // Quick conversational command bar directly inside Admin Command Center
      const quickForm = el('form', 'prism-ops-dispatch-bar');
      const quickInput = document.createElement('input');
      quickInput.type = 'text';
      quickInput.maxLength = 300;
      quickInput.placeholder = '查看已有定时任务，或输入“暂停任务 42”';
      quickInput.setAttribute('aria-label', '查看或修改已有运维任务');
      const quickSubmit = el('button', 'primary', '发送至管理对话');
      quickSubmit.type = 'submit';
      quickForm.append(quickInput, quickSubmit);
      quickForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const cmd = quickInput.value.trim();
        if (!cmd) return;
        quickInput.value = '';
        window.prismAssistantRich?.openOpsPrompt?.(cmd, { autoSubmit: true });
      });
      opsSection.append(quickForm);

      const runningBoard = el('ul', 'prism-progress-list');
      for (const r of runningOps) {
        runningBoard.append(C().renderProgressRow({
          status: 'running',
          statusLabel: '运维任务执行中',
          title: `调度作业 #${r.job_id} · 运行记录 #${r.id}`,
          rightText: '运行中',
          subtitle: r.started_at ? `启动于 ${String(r.started_at).slice(0, 19).replace('T', ' ')}` : '',
        }));
      }
      for (const ag of liveAgents) {
        runningBoard.append(C().renderProgressRow({
          status: 'running',
          statusLabel: '智能体执行中',
          title: `${ag.surface === 'admin' ? '管理 Agent' : '小菱'} · 会话 ${String(ag.session_key || '').slice(0, 14)}`,
          rightText: AGENT_STATUS_LABELS[ag.status] || ag.status,
          subtitle: ag.update_time ? `最近更新 ${String(ag.update_time).slice(0, 19).replace('T', ' ')}` : '',
        }));
      }
      for (const rv of liveReviews) {
        runningBoard.append(C().renderProgressRow({
          status: 'running',
          statusLabel: '代码审查执行中',
          title: `${rv.project_name || '项目'} · ${rv.task_name || rv.id}`,
          processed: rv.processed_files || 0,
          total: rv.total_files || 0,
        }));
      }
      if (!runningBoard.childElementCount) {
        runningBoard.append(el('li', 'prism-muted-note', '当前瞬时运行队列为空；下方列出全部已配置的定时、巡检与监控任务。'));
      }
      opsSection.append(runningBoard);

      // Scheduled & Monitoring Jobs Table
      const opsJobs = Array.isArray(data.ops_jobs) ? data.ops_jobs : [];
      if (opsJobs.length) {
        const tblWrap = el('div', 'prism-table-wrap');
        const tbl = el('table', 'sections-table');
        tbl.innerHTML = '<thead><tr><th>任务编码</th><th>类型</th><th>负责 Agent</th><th>调度周期（服务端时区）</th><th>状态</th><th>操作</th></tr></thead>';
        const tbody = document.createElement('tbody');
        for (const job of opsJobs) {
          const tr = document.createElement('tr');
          tr.append(
            el('td', '', job.job_code),
            el('td', '', job.job_type),
            el('td', '', job.agent_code || 'monitor'),
            el('td', '', job.schedule),
            el('td', '', job.status === 'enabled' ? `启用 (${job.last_run_status || '待触发'})` : '已暂停'),
          );
          const tdOp = el('td', 'prism-table-ops');
          const runBtn = el('button', 'prism-mini-link', '立即运行');
          runBtn.type = 'button';
          runBtn.addEventListener('click', async () => {
            runBtn.disabled = true;
            try {
              await invokeRuntime('run_job', { job_id: String(job.id) });
              window.prismUX?.toast?.(`已触发运维任务「${job.job_code}」`);
              window.prismCache?.invalidate('analytics:');
              adminBusy = false;
              void renderAdminContent(dialog, body, status, false, true);
            } catch (err) {
              status.textContent = String(err?.message || err || '运行失败');
              runBtn.disabled = false;
            }
          });
          const toggleBtn = el('button', 'prism-mini-link', job.status === 'enabled' ? '暂停' : '启用');
          toggleBtn.type = 'button';
          toggleBtn.addEventListener('click', async () => {
            toggleBtn.disabled = true;
            try {
              await invokeRuntime('update_job', {
                job_id: String(job.id),
                status: job.status === 'enabled' ? 'disabled' : 'enabled',
              });
              window.prismCache?.invalidate('analytics:');
              adminBusy = false;
              void renderAdminContent(dialog, body, status, false, true);
            } catch (err) {
              status.textContent = String(err?.message || err || '更新状态失败');
              toggleBtn.disabled = false;
            }
          });
          const editChatBtn = el('button', 'prism-mini-link', '对话修改');
          editChatBtn.type = 'button';
          editChatBtn.addEventListener('click', () => {
            window.prismAssistantRich?.openOpsPrompt?.(`修改任务 ${job.job_code} 调度周期为 interval@15m`);
          });
          tdOp.append(runBtn, toggleBtn, editChatBtn);
          tr.append(tdOp);
          tbody.append(tr);
        }
        tbl.append(tbody);
        tblWrap.append(tbl);
        opsSection.append(tblWrap);
      }
      body.append(opsSection);

      // Section 5: 24/7 Management Agent Auto-Promotion of Frequent Temporary Sub-Agents & Active Agent Fleet
      const promoSec = el('section', 'prism-bento-card prism-span-wide');
      const promoHead = el('div', 'prism-card-head');
      const promo = data.promotions || {};
      const promotedAgents = Array.isArray(promo.promoted_agents) ? promo.promoted_agents : [];
      const promoCandidates = Array.isArray(promo.candidates) ? promo.candidates : [];
      promoHead.append(
        el('h3', '', `24小时运维自动固化 · 区域常驻 Agent (${promotedAgents.length})`),
        (() => {
          const scanBtn = el('button', 'prism-mini-chip', '立即巡检固化');
          scanBtn.type = 'button';
          scanBtn.addEventListener('click', async () => {
            scanBtn.disabled = true;
            try {
              const res = await invokeRuntime('scan_promotions');
              const added = res?.promoted_now?.length || 0;
              window.prismCache?.invalidate('analytics:');
              window.prismUX?.toast?.(added ? `已自动固化 ${added} 个区域常驻 Agent` : '巡检完成，暂无新增达到阈值的临时 Agent');
              adminBusy = false;
              void renderAdminContent(dialog, body, status, false, true);
            } catch (err) {
              status.textContent = String(err?.message || err || '巡检失败');
              scanBtn.disabled = false;
            }
          });
          return scanBtn;
        })(),
      );
      promoSec.append(promoHead);

      if (promotedAgents.length) {
        const ul = el('ul', 'prism-promo-grid');
        for (const ag of promotedAgents) {
          const li = el('li', 'prism-promo-card');
          li.append(
            el('div', 'prism-promo-top', `${ag.region_label || ag.region} · 累计识别 ${C().fmtNum(ag.observed_creations)} 次`),
            el('strong', '', ag.name),
            el('p', 'prism-muted-note', ag.description || ag.code),
          );
          ul.append(li);
        }
        promoSec.append(ul);
      } else {
        promoSec.append(el('p', 'prism-muted-note', `当某一业务域内同一职责的临时子 Agent 累计创建达 ${promo.threshold || 3} 次时，24 小时运维管理 Agent 将自动将其固化为该区域内的常驻持久化 Agent。`));
      }
      if (promoCandidates.length) {
        const candList = el('ul', 'prism-cand-list');
        for (const cand of promoCandidates) {
          candList.append(C().renderProgressRow({
            status: 'pending',
            statusLabel: `观察候选 · ${cand.region_label || cand.region}`,
            title: `${cand.display_title} (${cand.purpose || '专项临时职责'})`,
            processed: cand.creations || 0,
            total: cand.threshold || 3,
            subtitle: `再触发 ${cand.remaining} 次后自动固化为区域常驻 Agent`,
          }));
        }
        promoSec.append(candList);
      }

      // Live Agent Activity Matrix
      const agentsList = Array.isArray(data.agents_activity) ? data.agents_activity : [];
      if (agentsList.length) {
        promoSec.append(el('h4', 'prism-sub-heading', `平台 Agent 实时活跃队列 (${agentsList.length})`));
        const agGrid = el('ul', 'prism-agent-fleet');
        for (const ag of agentsList) {
          const card = el('li', 'prism-agent-chip-card');
          const top = el('div', 'prism-agent-chip-top');
          top.append(
            el('strong', '', ag.name || ag.agent_code),
            el('span', `prism-live-badge is-${ag.status === 'working' || ag.status === 'thinking' ? 'running' : ag.status === 'error' ? 'danger' : 'idle'}`, ag.status || 'idle'),
          );
          card.append(
            top,
            el('p', 'prism-muted-note', ag.purpose || ag.agent_code),
            el('small', 'prism-agent-stat', `今日模型 ${C().fmtNum(ag.model_calls_today ?? ag.calls_today ?? 0)} 次 · Token ${C().fmtNum(ag.model_tokens_today ?? 0)}`),
          );
          agGrid.append(card);
        }
        promoSec.append(agGrid);
      }
      body.append(promoSec);

      if (data.can_view_finance === true || data.role === 'super_admin' || Boolean(data.finance) || window.prismRoleRights?.finance === true) {
        const autoCard = el('section', 'prism-bento-card prism-span-wide');
        autoCard.id = 'prism-admin-autoloop-card';
        const autoHead = el('div', 'prism-card-head');
        const autoTitle = el('h3', '', '管理小菱 · GitHub Agent AutoLoop 7×24 自动运维与攻防控制台');
        const modePill = el('span', 'prism-pill', '7×24 自治巡检');
        const runNowBtn = el('button', 'prism-mini-chip is-primary', '立即执行一轮 AutoLoop');
        runNowBtn.type = 'button';
        const cmdOpsBtn = el('button', 'prism-mini-chip', '向管理小菱下发攻防指令');
        cmdOpsBtn.type = 'button';
        cmdOpsBtn.addEventListener('click', () => {
          window.prismAssistantRich?.openOpsPrompt?.('通过 Agent AutoLoop 执行一次全服务器健康自愈与 SecOps 攻击源自动化排查，若有重大高危事项推微信及超管弹窗审批。');
        });
        autoHead.append(autoTitle, modePill, runNowBtn, cmdOpsBtn);

        const pipeline = el('div', 'prism-autoloop-pipeline');
        for (const [idx, stepLabel] of [
          '1. Observe 观测感知',
          '2. Plan 分级裁决',
          '3. Act 白名单自愈/攻防',
          '4. Verify 留存校验',
          '5. Escalate 仅重大审批推送',
        ].entries()) {
          pipeline.append(el('span', `prism-autoloop-step${idx === 2 || idx === 4 ? ' is-active' : ''}`, stepLabel));
        }

        const autoBody = el('div', 'prism-autoloop-body');
        const autoStatusEl = el('p', 'prism-muted-note', '正在读取 Agent AutoLoop 7×24 运行态、攻防态势与微信告警配置…');
        autoStatusEl.id = 'prism-autoloop-status';
        autoCard.append(autoHead, pipeline, autoStatusEl, autoBody);
        body.append(autoCard);

        const renderAutoLoop = (st) => {
          if (!dialog.open || !autoCard.isConnected) return;
          autoBody.replaceChildren();
          if (!st || typeof st !== 'object') {
            modePill.textContent = '待后端接入';
            autoStatusEl.textContent = '当前服务器尚未启用 AutoLoop 独立控制接口；日常运维任务仍可通过上方调度队列和管理小菱对话执行。';
            return;
          }
          const compat = st.backend_deployed === false;
          const loopEnabled = st.enabled === true;
          modePill.textContent = compat ? '兼容巡检模式' : loopEnabled ? '7×24 运行中' : '已暂停';
          autoStatusEl.textContent = compat
            ? '当前后端处于兼容巡检模式（沿用定时监控与 SecOps 接口）；部署新版 admin_autoloop 后端后即可启用完整微信推送与自动闭环策略。'
            : `框架 ${st.framework || 'github-agent-autoloop-v1'} · 仅重大事件需超管审批（微信 + 客户端弹窗），常规运维与 SecOps 拦截静默闭环。`;

          const stats = st.stats || {};
          const kpis = el('div', 'prism-kpi-grid');
          kpis.append(
            kpiTile('累计 AutoLoop 循环', C().fmtNum(stats.cycles_total || 0), loopEnabled ? `每 ${st.interval_seconds || 300}s 一轮` : '已暂停', 'brand'),
            kpiTile('自动运维自愈', C().fmtNum(stats.auto_resolved_total || 0), '宿主机白名单执行器', 'teal'),
            kpiTile('自动攻防拦截', C().fmtNum(stats.auto_blocked_total || 0), '高频攻击源实时封禁'),
            kpiTile('待超管审批/未读重大', C().fmtNum((st.pending_major_count || 0) + (st.unread_critical_count || 0)), '弹窗与微信推送队列', Number(st.pending_major_count || 0) > 0 ? 'warn' : ''),
          );
          autoBody.append(kpis);

          const cfgForm = el('form', 'prism-autoloop-form');
          const checks = el('div', 'prism-autoloop-checks');
          const mkCheck = (labelText, checked) => {
            const lbl = el('label', 'prism-autoloop-check');
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = Boolean(checked);
            lbl.append(cb, el('span', '', labelText));
            checks.append(lbl);
            return cb;
          };
          const cbEnabled = mkCheck('启用 7×24 AutoLoop 循环', loopEnabled);
          const cbOps = mkCheck('常规服务器运维自动自愈 (root 白名单执行器)', st.auto_remediate_ops !== false);
          const cbSec = mkCheck('SecOps 自动攻防封禁拦截', st.auto_secops_defense !== false);
          const cbMajorOnly = mkCheck('仅重大事件推送审批（常规项静默）', st.major_only_notify !== false);
          const cbPopup = mkCheck('客户端最高管理员登录弹窗提醒', st.desktop_popup_enabled !== false);

          const grid = el('div', 'prism-autoloop-grid');
          const mkField = (labelText, control) => {
            const lbl = el('label', 'prism-autoloop-field');
            lbl.append(el('span', '', labelText), control);
            grid.append(lbl);
            return control;
          };
          const intervalInput = document.createElement('input');
          intervalInput.type = 'number';
          intervalInput.min = '60';
          intervalInput.max = '3600';
          intervalInput.value = String(st.interval_seconds || 300);
          mkField('巡检周期 (秒)', intervalInput);

          const iterInput = document.createElement('input');
          iterInput.type = 'number';
          iterInput.min = '1';
          iterInput.max = '10';
          iterInput.value = String(st.max_iterations_per_cycle || 3);
          mkField('单轮最大迭代次数', iterInput);

          const wp = st.wechat_push || {};
          const wpProvider = document.createElement('select');
          for (const [val, txt] of [
            ['wecom_webhook', '企业微信群机器人 (WeCom Webhook)'],
            ['serverchan', 'Server酱 Turbo (微信推送)'],
            ['pushplus', 'PushPlus 微信公众号推送'],
            ['wxpusher', 'WxPusher 微信推送'],
            ['webhook', '自定义 HTTPS Webhook'],
          ]) {
            wpProvider.add(new Option(txt, val));
          }
          wpProvider.value = wp.provider || 'wecom_webhook';
          mkField('微信推送通道', wpProvider);

          const wpTarget = document.createElement('input');
          wpTarget.type = 'text';
          wpTarget.maxLength = 512;
          wpTarget.placeholder = wp.target_masked ? `已配置 (${wp.target_masked})，留空保留原密钥` : 'https://qyapi.weixin.qq.com/... 或 SendKey';
          mkField('Webhook 地址 / SendKey', wpTarget);

          const wpTopic = document.createElement('input');
          wpTopic.type = 'text';
          wpTopic.maxLength = 120;
          wpTopic.value = wp.topic_or_uid || '';
          wpTopic.placeholder = '选填：WxPusher UID 或 PushPlus 群组编码';
          mkField('接收 UID / Topic（选填）', wpTopic);

          const cbWechat = mkCheck('启用微信重大事件推送', wp.enabled === true);

          const acts = el('div', 'prism-autoloop-actions');
          const saveBtn = el('button', 'primary', '保存 AutoLoop 与微信配置');
          saveBtn.type = 'submit';
          const testWechatBtn = el('button', 'prism-mini-chip', '发送微信测试消息');
          testWechatBtn.type = 'button';
          const bindWechatBtn = el('button', 'prism-mini-chip', '微信扫码绑定');
          bindWechatBtn.type = 'button';
          acts.append(saveBtn, bindWechatBtn, testWechatBtn);

          cfgForm.append(checks, grid, acts);
          cfgForm.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            if (saveBtn.disabled) return;
            saveBtn.disabled = true;
            autoStatusEl.textContent = '正在保存 7×24 AutoLoop 与微信配置…';
            try {
              const nextPayload = {
                enabled: cbEnabled.checked,
                interval_seconds: Number(intervalInput.value || 300),
                max_iterations_per_cycle: Number(iterInput.value || 3),
                auto_remediate_ops: cbOps.checked,
                auto_secops_defense: cbSec.checked,
                major_only_notify: cbMajorOnly.checked,
                desktop_popup_enabled: cbPopup.checked,
                wechat_push: {
                  enabled: cbWechat.checked,
                  provider: wpProvider.value,
                  topic_or_uid: wpTopic.value.trim(),
                  ...(wpTarget.value.trim() ? { target: wpTarget.value.trim() } : {}),
                },
              };
              const updated = await invokeRuntime('auto_loop_configure', { payload: nextPayload });
              window.prismUX?.toast?.('已更新 7×24 AutoLoop 与微信推送配置');
              renderAutoLoop(updated);
            } catch (err) {
              autoStatusEl.textContent = String(err?.message || err || '保存 AutoLoop 配置失败。');
            } finally {
              saveBtn.disabled = false;
            }
          });

          bindWechatBtn.addEventListener('click', async () => {
            if (bindWechatBtn.disabled) return;
            bindWechatBtn.disabled = true;
            autoStatusEl.textContent = '正在生成微信扫码绑定二维码…';
            try {
              const bound = await invokeRuntime('auto_loop_wechat_bind_qr', { provider: wpProvider.value });
              if (!bound?.qr_image_data) throw new Error('主站未返回二维码');
              showWechatBindQr(bound);
              autoStatusEl.textContent = '二维码已生成，请用手机扫码完成绑定。';
            } catch (err) {
              autoStatusEl.textContent = String(err?.message || err || '生成微信绑定二维码失败，请确认 SECOPS_PUBLIC_BASE_URL 已配置。');
            } finally {
              bindWechatBtn.disabled = false;
            }
          });

          testWechatBtn.addEventListener('click', async () => {
            if (testWechatBtn.disabled) return;
            testWechatBtn.disabled = true;
            autoStatusEl.textContent = '正在发送微信测试通知…';
            try {
              const res = await invokeRuntime('auto_loop_test_wechat', {
                payload: {
                  provider: wpProvider.value,
                  topic_or_uid: wpTopic.value.trim(),
                  ...(wpTarget.value.trim() ? { target: wpTarget.value.trim() } : {}),
                },
              });
              autoStatusEl.textContent = res?.sent
                ? '微信测试通知发送成功，请在微信端核对消息卡片。'
                : `已提交测试（状态：${res?.status_code || res?.reason || '完成'}）`;
            } catch (err) {
              autoStatusEl.textContent = String(err?.message || err || '发送微信测试失败，请核对 Webhook 或 SendKey。');
            } finally {
              testWechatBtn.disabled = false;
            }
          });

          autoBody.append(cfgForm);

          const programs = Array.isArray(st.programs) ? st.programs : [];
          const progHead = el('div', 'prism-autoloop-prog-head');
          progHead.append(el('h4', 'prism-sub-heading', `自主运维程序清单 (${programs.length})`));
          autoBody.append(progHead);

          if (programs.length) {
            const progList = el('ul', 'prism-progress-list prism-autoloop-prog-list');
            for (const p of programs) {
              const row = el('li', 'prism-progress-row');
              const top = el('div', 'prism-progress-head');
              const left = el('div', 'prism-progress-title-wrap');
              const isEn = p.enabled !== false;
              const autoLbl = p.autonomy === 'approval_required' ? '需超管审批' : '全自动闭环';
              const titleEl = el('strong', 'prism-progress-title', p.name || p.id);
              const metaSpan = el('span', 'prism-muted-note', `最多 ${p.max_iterations || 3} 轮`);
              left.append(
                el('span', `prism-status-badge ${isEn ? 'is-completed' : 'is-pending'}`, isEn ? '运行中' : '已暂停'),
                titleEl,
                el('span', 'prism-pill-tag', autoLbl),
                metaSpan,
              );
              const toggleBtn = el('button', 'prism-mini-chip', isEn ? '暂停' : '启用');
              toggleBtn.type = 'button';
              toggleBtn.addEventListener('click', async () => {
                toggleBtn.disabled = true;
                autoStatusEl.textContent = `正在${isEn ? '暂停' : '启用'} AutoLoop 程序「${p.name || p.id}」…`;
                try {
                  const updated = await invokeRuntime('auto_loop_upsert_program', {
                    program_id: String(p.id),
                    payload: {
                      id: String(p.id),
                      name: String(p.name || p.id),
                      goal: String(p.goal || '持续巡检与自愈'),
                      eval_check: String(p.eval_check || 'ops_service:status'),
                      autonomy: p.autonomy === 'approval_required' ? 'approval_required' : 'auto',
                      max_iterations: Number(p.max_iterations || 3),
                      enabled: !isEn,
                    },
                  });
                  window.prismUX?.toast?.(`已${isEn ? '暂停' : '启用'}：${p.name || p.id}`);
                  renderAutoLoop(updated);
                } catch (err) {
                  autoStatusEl.textContent = String(err?.message || err || '更新 AutoLoop 程序失败。');
                  toggleBtn.disabled = false;
                }
              });
              top.append(left, toggleBtn);
              row.append(top);
              if (p.goal || p.eval_check) {
                row.append(el('small', 'prism-muted-note', `${p.goal || ''} · 评估探针：${p.eval_check || 'ops_service:status'}`));
              }
              progList.append(row);
            }
            autoBody.append(progList);
          }

          const addProgDetails = el('details', 'prism-autoloop-add-prog');
          const addProgSum = el('summary', '', '+ 新增 AutoLoop 自主运维程序');
          const addProgForm = el('form', 'prism-autoloop-form');
          const addProgGrid = el('div', 'prism-autoloop-grid');
          const mkProgField = (labelText, control) => {
            const lbl = el('label', 'prism-autoloop-field');
            lbl.append(el('span', '', labelText), control);
            addProgGrid.append(lbl);
            return control;
          };
          const pidIn = document.createElement('input');
          pidIn.type = 'text';
          pidIn.required = true;
          pidIn.maxLength = 64;
          pidIn.placeholder = '例如 redis_latency_watch';
          mkProgField('程序编码 (英文/数字/下划线)', pidIn);

          const pNameIn = document.createElement('input');
          pNameIn.type = 'text';
          pNameIn.required = true;
          pNameIn.maxLength = 120;
          pNameIn.placeholder = '例如 Redis 延迟与连接池自愈';
          mkProgField('程序名称', pNameIn);

          const pCheckIn = document.createElement('input');
          pCheckIn.type = 'text';
          pCheckIn.maxLength = 120;
          pCheckIn.value = 'ops_service:status';
          mkProgField('验证探针', pCheckIn);

          const pAutoSel = document.createElement('select');
          pAutoSel.add(new Option('全自动闭环（仅失败/重大升级）', 'auto'));
          pAutoSel.add(new Option('需最高管理员审批', 'approval_required'));
          mkProgField('自治等级', pAutoSel);

          const pMaxIn = document.createElement('input');
          pMaxIn.type = 'number';
          pMaxIn.min = '1';
          pMaxIn.max = '10';
          pMaxIn.value = '3';
          mkProgField('单轮最大迭代次数', pMaxIn);

          const pGoalIn = document.createElement('input');
          pGoalIn.type = 'text';
          pGoalIn.required = true;
          pGoalIn.maxLength = 500;
          pGoalIn.placeholder = '目标：监测队列积压并自动清理过期缓存，失败时升级推送超管';
          mkProgField('闭环目标描述', pGoalIn);

          const addProgSubmit = el('button', 'primary', '保存并注册 AutoLoop 程序');
          addProgSubmit.type = 'submit';
          addProgForm.append(addProgGrid, addProgSubmit);
          addProgForm.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            if (addProgSubmit.disabled) return;
            addProgSubmit.disabled = true;
            autoStatusEl.textContent = '正在注册新的 AutoLoop 自主运维程序…';
            try {
              const updated = await invokeRuntime('auto_loop_upsert_program', {
                payload: {
                  id: pidIn.value.trim(),
                  name: pNameIn.value.trim(),
                  goal: pGoalIn.value.trim(),
                  eval_check: pCheckIn.value.trim() || 'ops_service:status',
                  autonomy: pAutoSel.value,
                  max_iterations: Number(pMaxIn.value || 3),
                  enabled: true,
                },
              });
              window.prismUX?.toast?.(`已新增 AutoLoop 程序：${pNameIn.value.trim()}`);
              renderAutoLoop(updated);
            } catch (err) {
              autoStatusEl.textContent = String(err?.message || err || '新增 AutoLoop 程序失败。');
              addProgSubmit.disabled = false;
            }
          });
          addProgDetails.append(addProgSum, addProgForm);
          autoBody.append(addProgDetails);

          const ledger = Array.isArray(st.ledger) ? st.ledger : [];
          if (ledger.length) {
            autoBody.append(el('h4', 'prism-sub-heading', `最近 AutoLoop 闭环执行账本 (${ledger.length})`));
            const tblWrap = el('div', 'prism-table-wrap');
            const tbl = el('table', 'sections-table');
            tbl.innerHTML = '<thead><tr><th>阶段</th><th>执行动作</th><th>校验结果</th><th>摘要</th></tr></thead>';
            const tb = document.createElement('tbody');
            for (const row of ledger.slice(0, 10)) {
              const tr = document.createElement('tr');
              tr.append(
                el('td', '', row.phase || 'loop'),
                el('td', '', row.action || '—'),
                el('td', '', row.verdict || 'kept'),
                el('td', '', row.summary || ''),
              );
              tb.append(tr);
            }
            tbl.append(tb);
            tblWrap.append(tbl);
            autoBody.append(tblWrap);
          }

          const cands = Array.isArray(st.secops_digest?.candidates) ? st.secops_digest.candidates
            : Array.isArray(st.secops_patrol?.candidates) ? st.secops_patrol.candidates : [];
          if (cands.length) {
            autoBody.append(el('h4', 'prism-sub-heading', `SecOps 自动化攻防待处置来源 (${cands.length})`));
            const candList = el('ul', 'prism-progress-list');
            for (const c of cands.slice(0, 5)) {
              const ip = String(c.ip || c.source_ip || '');
              if (!ip) continue;
              candList.append(C().renderProgressRow({
                status: 'pending',
                statusLabel: '攻击源候选',
                title: `${ip} · ${c.country || c.reason || '异常入侵特征'}`,
                rightText: `命中 ${c.hit_count || c.count || 1} 次`,
                inspectLabel: '一键封禁',
                onInspect: async (b) => {
                  b.disabled = true;
                  try {
                    await invokeRuntime('sec_ops_defense', { op: 'block', ip, reason: '超管从 AutoLoop 控制台手动确认封禁' });
                    window.prismUX?.toast?.(`已封禁攻击源 IP ${ip}`);
                  } catch (err) {
                    autoStatusEl.textContent = String(err?.message || err || '封禁失败');
                    b.disabled = false;
                  }
                },
              }));
            }
            autoBody.append(candList);
          }
        };

        runNowBtn.addEventListener('click', async () => {
          if (runNowBtn.disabled) return;
          runNowBtn.disabled = true;
          autoStatusEl.textContent = '正在执行一轮 Agent AutoLoop（Observe → Plan → Act → Verify → Escalate）…';
          try {
            const out = await invokeRuntime('auto_loop_run_cycle');
            window.prismUX?.toast?.('已完成一轮 Agent AutoLoop 自主巡检');
            if (out?.status) renderAutoLoop(out.status);
            else {
              const st = await invokeRuntime('auto_loop_status').catch(() => null);
              if (st) renderAutoLoop(st);
            }
            void window.prismAdminAlerts?.refresh?.();
          } catch (err) {
            autoStatusEl.textContent = String(err?.message || err || '执行 AutoLoop 循环失败。');
          } finally {
            runNowBtn.disabled = false;
          }
        });

        void invokeRuntime('auto_loop_status')
          .then((st) => renderAutoLoop(st))
          .catch(() => renderAutoLoop(null));
      }

      if (focusAutoLoop && document.getElementById('prism-admin-autoloop-card')) {
        document.getElementById('prism-admin-autoloop-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (focusJobs) {
        opsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      status.textContent = String(err?.message || err || '加载系统全景大屏失败。');
    } finally {
      adminBusy = false;
    }
  }

  // =========================================================================
  // 3. Multi-Tier Token Usage Embedded Page (#prism-usage-page)
  // =========================================================================
  let usageDays = 30;
  let usageTab = 'logs';
  let usageEnterpriseId = '';
  let usageGroupId = '';

  async function openUsagePage(trigger, { preferEnterprise = false } = {}) {
    if (preferEnterprise) usageTab = 'enterprise';
    if (window.prismPageHost && !window.prismPageHost.prepareSwitch('token-usage', { stayOnStage: true })) return;
    const dialog = makeDialogPage('prism-usage-page', '各层级账户与企业 Token 消耗详情', '覆盖个人模型日志、计费积分扣费、平台承担调用及企业/工作小组月度配额');
    const body = dialog.querySelector('.prism-modal-body');
    const status = dialog.querySelector('.prism-page-status');
    dialog.showModal();
    dialog.querySelector('h2')?.focus({ preventScroll: true });
    await renderUsageContent(dialog, body, status);
  }

  async function renderUsageContent(dialog, body, status, force = false) {
    const cacheKey = `analytics:usage:${usageDays}:${usageEnterpriseId || ''}:${usageGroupId || ''}`;
    const hasHit = !force && Boolean(window.prismCache?.get?.(cacheKey, { ttlMs: 45000 })?.hit);
    if (!hasHit) {
      status.textContent = '正在读取 Token 用量与配额账本…';
      body.replaceChildren();
    }
    try {
      const data = await cachedAnalytics(
        'token_usage',
        {
          days: usageDays,
          enterprise_id: usageEnterpriseId || null,
          group_id: usageGroupId || null,
        },
        {
          key: cacheKey,
          ttlMs: 45000,
          force,
          onUpdate: (fresh) => {
            if (dialog.open && fresh) {
              void renderUsageContent(dialog, body, status, false);
            }
          },
        },
      );
      if (!dialog.open || !data) {
        status.textContent = '暂无可用 Token 用量数据。';
        return;
      }
      status.textContent = '';
      body.replaceChildren();

      const controls = el('div', 'prism-page-controls');
      controls.append(makeRangeButtons(usageDays, (d) => { usageDays = d; void renderUsageContent(dialog, body, status); }));
      const rfUsageBtn = el('button', 'prism-mini-chip', '刷新用量');
      rfUsageBtn.type = 'button';
      rfUsageBtn.append(icon('refresh'));
      rfUsageBtn.addEventListener('click', () => void renderUsageContent(dialog, body, status, true));
      const tabs = el('div', 'prism-segmented');
      tabs.setAttribute('role', 'tablist');
      const tabDefs = [
        ['logs', '调用日志'],
        ['billing', '计费消耗'],
        ...(data.personal_tokens?.platform_cost?.calls ? [['platform', '平台承担']] : []),
        ...(Array.isArray(data.companies) && data.companies.length ? [['enterprise', '企业与小组用量']] : []),
      ];
      if (!tabDefs.some(([k]) => k === usageTab)) usageTab = 'logs';
      for (const [key, label] of tabDefs) {
        const b = el('button', '', label);
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(usageTab === key));
        b.addEventListener('click', () => { usageTab = key; void renderUsageContent(dialog, body, status); });
        tabs.append(b);
      }
      controls.append(tabs, rfUsageBtn);
      body.append(controls);

      if (usageTab === 'logs') {
        const pt = data.personal_tokens;
        if (!pt) {
          const empty = el('section', 'prism-bento-card');
          C().emptyState(empty, '尚无个人模型调用日志', '');
          body.append(empty);
        } else {
          const kpis = el('div', 'prism-kpi-grid');
          kpis.append(
            kpiTile('已记录总 Token', C().fmtNum(pt.total_tokens), `近 ${pt.days || usageDays} 天`, 'brand'),
            kpiTile('已记录输入 Token', C().fmtNum(pt.input_tokens), 'Prompt 上下文'),
            kpiTile('已记录输出 Token', C().fmtNum(pt.output_tokens), 'Completion 生成'),
            kpiTile('已知用量调用', C().fmtNum(pt.known_calls), `未知用量调用 ${C().fmtNum(pt.unknown_calls)}`),
          );
          body.append(kpis);
          const chartCard = el('section', 'prism-bento-card');
          chartCard.append(el('div', 'prism-card-head'));
          chartCard.firstChild.append(el('h3', '', (pt?.start_date && pt?.end_date) ? `每日 Token 消耗波形 (${pt.start_date} 至 ${pt.end_date} · UTC)` : '每日 Token 消耗波形'));
          const cHost = el('div', 'prism-chart-box');
          C().renderAreaLineChart(cHost, (pt.daily || []).map((d) => ({ label: d.date, value: d.tokens })), { minZero: true, compact: true, unit: 'Token' });
          chartCard.append(cHost);
          body.append(chartCard);

          const tblWrap = el('div', 'prism-table-wrap');
          const tbl = el('table', 'sections-table');
          tbl.innerHTML = '<thead><tr><th>日期（UTC）</th><th>消耗 Token</th><th>调用次数</th><th>未知用量</th></tr></thead>';
          const tbody = document.createElement('tbody');
          for (const d of [...(pt.daily || [])].reverse()) {
            const tr = document.createElement('tr');
            tr.append(
              el('td', '', d.date),
              el('td', '', d.tokens == null ? '未知' : C().fmtNum(d.tokens)),
              el('td', '', C().fmtNum(d.calls)),
              el('td', '', C().fmtNum(d.unknown_calls)),
            );
            tbody.append(tr);
          }
          tbl.append(tbody);
          tblWrap.append(tbl);
          body.append(tblWrap);
        }
      } else if (usageTab === 'billing') {
        const bu = data.billing_usage;
        const tot = sumBillingTotals(bu?.items);
        const kpis = el('div', 'prism-kpi-grid');
        kpis.append(
          kpiTile('已知输入 Token', C().fmtNum(tot.inputTokens), '个人 + 企业计费汇总'),
          kpiTile('已知输出 Token', C().fmtNum(tot.outputTokens), '已核算响应输出'),
          kpiTile('模型已扣费积分', C().fmtCreditsFromMilli(tot.chargedMilli), `未知调用 ${C().fmtNum(tot.unknownCalls)} · 待结算 ${C().fmtNum(tot.pendingCalls)}`, 'brand'),
        );
        body.append(kpis);
        const card = el('section', 'prism-bento-card');
        card.append(el('div', 'prism-card-head'));
        card.firstChild.append(el('h3', '', '计费账本每日 Token 趋势'));
        const cHost = el('div', 'prism-chart-box');
        C().renderAreaLineChart(cHost, (bu?.items || []).map((d) => ({
          label: d.date,
          value: Number(d.input_tokens || 0) + Number(d.output_tokens || 0),
        })), { minZero: true, compact: true, unit: 'Token', accent: 'teal' });
        card.append(cHost);
        body.append(card);
      } else if (usageTab === 'platform') {
        const pc = data.personal_tokens?.platform_cost;
        const kpis = el('div', 'prism-kpi-grid');
        kpis.append(
          kpiTile('平台承担已确认 Token', pc?.total_tokens == null ? '未知' : C().fmtNum(pc.total_tokens), '不扣除个人或企业额度', 'brand'),
          kpiTile('已结算托管成本', C().fmtCnyFromMicros(pc?.actual_cost_cny_micros), `已结算 ${C().fmtNum(pc?.settled_calls)} 次`),
          kpiTile('用量未知 / 待核对', `${C().fmtNum(pc?.unknown_calls)} / ${C().fmtNum(pc?.pending_calls)}`, ''),
        );
        body.append(kpis);
      } else if (usageTab === 'enterprise') {
        const ent = data.enterprise;
        const scopeBar = el('div', 'prism-page-controls');
        const compSel = document.createElement('select');
        compSel.setAttribute('aria-label', '选择企业');
        for (const c of data.companies || []) {
          const id = String(c.id);
          compSel.append(new Option(c.name || `企业 #${id}`, id));
        }
        if (ent?.enterprise?.id) compSel.value = String(ent.enterprise.id);
        compSel.addEventListener('change', () => {
          usageEnterpriseId = compSel.value;
          usageGroupId = '';
          void renderUsageContent(dialog, body, status);
        });
        const grpSel = document.createElement('select');
        grpSel.setAttribute('aria-label', '选择工作小组');
        grpSel.append(new Option('整个企业空间', ''));
        for (const g of ent?.groups || []) {
          grpSel.append(new Option(`小组：${g.name}`, String(g.id)));
        }
        grpSel.value = usageGroupId || '';
        grpSel.addEventListener('change', () => {
          usageGroupId = grpSel.value;
          void renderUsageContent(dialog, body, status);
        });
        scopeBar.append(compSel, grpSel);
        body.append(scopeBar);

        const entTotals = sumBillingTotals(ent?.usage?.items);
        const entKpis = el('div', 'prism-kpi-grid');
        entKpis.append(
          kpiTile('企业/小组输入+输出 Token', C().fmtNum(entTotals.inputTokens + entTotals.outputTokens), `输入 ${C().fmtNum(entTotals.inputTokens)} · 输出 ${C().fmtNum(entTotals.outputTokens)}`, 'brand'),
          kpiTile('企业/小组扣费积分', C().fmtCreditsFromMilli(entTotals.chargedMilli), `未知 ${C().fmtNum(entTotals.unknownCalls)} · 待结算 ${C().fmtNum(entTotals.pendingCalls)}`),
          kpiTile('企业钱包可用积分', C().fmtCreditsFromMilli(ent?.wallet?.available_milli ?? ent?.wallet?.balance_milli), ''),
        );
        body.append(entKpis);

        const limits = Array.isArray(ent?.limits?.items) ? ent.limits.items : [];
        if (limits.length) {
          const limSec = el('section', 'prism-bento-card');
          limSec.append(el('h3', '', `本月积分额度执行情况 (${ent.limits.period || ''})`));
          const ul = el('ul', 'prism-progress-list');
          for (const lim of limits) {
            const used = Number(lim.used_milli || 0) + Number(lim.reserved_milli || 0);
            const cap = Number(lim.limit_milli || 0);
            ul.append(C().renderProgressRow({
              status: cap > 0 && used >= cap ? 'danger' : 'running',
              statusLabel: lim.scope === 'group' ? '小组配额' : lim.scope === 'member' ? '成员配额' : '企业配额',
              title: `${lim.scope === 'group' ? `小组 #${lim.group_id}` : lim.scope === 'member' ? `成员 #${lim.member_id}` : '整企业月度上限'}`,
              processed: used,
              total: cap > 0 ? cap : Math.max(1, used),
              rightText: cap > 0 ? `${C().fmtCreditsFromMilli(used)} / ${C().fmtCreditsFromMilli(cap)}` : `已用 ${C().fmtCreditsFromMilli(used)}（不设上限）`,
              subtitle: cap > 0 ? `剩余可用 ${C().fmtCreditsFromMilli(lim.remaining_milli)}` : '',
            }));
          }
          limSec.append(ul);
          body.append(limSec);
        }

        const cCard = el('section', 'prism-bento-card');
        cCard.append(el('div', 'prism-card-head'));
        cCard.firstChild.append(el('h3', '', '企业与工作小组每日 Token 消耗波形'));
        const cHost = el('div', 'prism-chart-box');
        C().renderAreaLineChart(cHost, (ent?.usage?.items || []).map((d) => ({
          label: d.date,
          value: Number(d.input_tokens || 0) + Number(d.output_tokens || 0),
        })), { minZero: true, compact: true, unit: 'Token', accent: 'indigo' });
        cCard.append(cHost);
        body.append(cCard);
      }
    } catch (err) {
      status.textContent = String(err?.message || err || '读取 Token 用量失败。');
    }
  }

  // =========================================================================
  // 4. Live Task Progress Embedded Page (#prism-tasks-progress-page)
  // =========================================================================
  async function openTasksProgressPage(trigger) {
    if (window.prismPageHost && !window.prismPageHost.prepareSwitch('tasks-progress', { stayOnStage: true })) return;
    const dialog = makeDialogPage('prism-tasks-progress-page', '正在执行的任务与进度中心', '实时跟踪代码审查、小菱推理协作与后台运维任务的执行状态');
    const body = dialog.querySelector('.prism-modal-body');
    const status = dialog.querySelector('.prism-page-status');
    dialog.showModal();
    dialog.querySelector('h2')?.focus({ preventScroll: true });
    let lastTaskUpdated = '';
    let taskAutoTimer = 0;

    const load = async (force = false) => {
      const cacheKey = 'analytics:running_tasks';
      const hasHit = !force && Boolean(window.prismCache?.get?.(cacheKey, { ttlMs: 12000 })?.hit);
      if (!hasHit) status.textContent = '正在同步实时任务进度…';
      try {
        const data = await cachedAnalytics('running_tasks', {}, {
          key: cacheKey,
          ttlMs: 12000,
          force,
          onUpdate: (fresh) => {
            if (dialog.open && fresh) renderRunningBody(fresh);
          },
        });
        if (!dialog.open || !data) return;
        lastTaskUpdated = new Date().toLocaleTimeString('zh-CN', { hour12: false });
        renderRunningBody(data);
      } catch (err) {
        status.textContent = String(err?.message || err || '加载任务进度失败。');
      }
    };
    const renderRunningBody = (data) => {
      if (!dialog.open || !data) return;
      status.textContent = '';
      body.replaceChildren();

      const ctrl = el('div', 'prism-page-controls');
      const rf = el('button', 'prism-mini-chip', '刷新任务队列');
      rf.type = 'button';
      rf.addEventListener('click', async () => {
        if (rf.disabled) return;
        rf.disabled = true;
        rf.textContent = '正在刷新…';
        rf.setAttribute('aria-busy', 'true');
        try {
          await load(true);
        } finally {
          // load() 成功会重绘整个 body（旧按钮已断开），失败则恢复按钮可点
          if (rf.isConnected) {
            rf.disabled = false;
            rf.textContent = '刷新任务队列';
            rf.removeAttribute('aria-busy');
          }
        }
      });
      ctrl.append(rf);
      if (lastTaskUpdated) ctrl.append(el('span', 'prism-muted-note', `上次更新 ${lastTaskUpdated} · 每 12 秒自动刷新`));
      body.append(ctrl);

      const activeCard = el('section', 'prism-bento-card prism-span-wide');
        activeCard.append(el('h3', '', '当前正在执行中的任务'));
        const liveUl = el('ul', 'prism-progress-list');

        for (const rv of data.running?.reviews || []) {
          liveUl.append(C().renderProgressRow({
            status: rv.status === 'running' ? 'running' : 'pending',
            statusLabel: rv.status === 'running' ? '代码审查中' : '等待调度',
            title: `${rv.project_name || '项目'} · ${rv.task_name || rv.id}`,
            processed: rv.processed_files || 0,
            total: rv.total_files || 0,
            subtitle: `审查模式：${rv.review_type || 'standard'}`,
            onInspect: (btn) => openTaskInLibrary(btn, rv.id),
          }));
        }
        for (const ag of data.running?.agents || []) {
          liveUl.append(C().renderProgressRow({
            status: 'running',
            statusLabel: ag.status === 'waiting_approval' ? '等待人工确认' : '智能体执行中',
            title: `${ag.surface === 'admin' ? '管理小菱' : '小菱'} · ${String(ag.session_key || '').slice(0, 18)}`,
            rightText: AGENT_STATUS_LABELS[ag.status] || ag.status,
            subtitle: ag.update_time ? `最近心跳 ${String(ag.update_time).slice(0, 19).replace('T', ' ')}` : '',
            onInspect: () => document.getElementById('workspace-chat')?.click(),
            inspectLabel: '切至对话',
          }));
        }
        for (const op of data.running_ops_runs || []) {
          liveUl.append(C().renderProgressRow({
            status: 'running',
            statusLabel: '运维任务运行中',
            title: `调度作业 #${op.job_id} · Run #${op.id}`,
            rightText: '执行中',
            subtitle: op.started_at ? `启动于 ${String(op.started_at).slice(0, 19).replace('T', ' ')}` : '',
          }));
        }
        if (!liveUl.childElementCount) {
          liveUl.append(el('li', 'prism-muted-note', '目前所有后台执行队列已空闲。'));
        }
        activeCard.append(liveUl);
        body.append(activeCard);

        const recItems = Array.isArray(data.recent_tasks?.items) ? data.recent_tasks.items : [];
        if (recItems.length) {
          const histCard = el('section', 'prism-bento-card prism-span-wide');
          histCard.append(el('h3', '', `近期审查任务进度一览 (${recItems.length})`));
          const hUl = el('ul', 'prism-progress-list');
          for (const t of recItems) {
            hUl.append(C().renderProgressRow({
              status: t.status === 'success' ? 'completed' : t.status === 'failed' ? 'danger' : t.status === 'running' ? 'running' : 'pending',
              statusLabel: ({ success: '已完成', completed: '已完成', failed: '失败', running: '运行中', pending: '待处理', queued: '排队中', cancelled: '已取消' })[t.status] || t.status || '已完成',
              title: `${t.project_name || '项目'} · ${t.task_name || `任务 #${t.id}`}`,
              processed: t.processed_files || 0,
              total: t.total_files || 0,
              subtitle: t.score != null ? `评分 ${t.score} · 问题 ${t.total_issues || 0}` : '',
              onInspect: (btn) => openTaskInLibrary(btn, t.id),
            }));
          }
          histCard.append(hUl);
          body.append(histCard);
        }
    };
    await load(false);
    // 0.27.73: 任务中心打开期间每 12s 自动刷新（关窗即停），配「上次更新 hh:mm:ss」
    taskAutoTimer = window.setInterval(() => {
      if (dialog.open && !dialog.hidden) void load(true);
    }, 12000);
    dialog.addEventListener('close', () => {
      if (taskAutoTimer) { window.clearInterval(taskAutoTimer); taskAutoTimer = 0; }
    }, { once: true });
  }

  // =========================================================================
  // 5. Local Source Code Review Landing Hub (#prism-local-hub-page)
  // =========================================================================
  let localHubOpenedBound = false;

  async function openLocalReviewHub(trigger) {
    if (window.prismPageHost && !window.prismPageHost.prepareSwitch('local', { stayOnStage: true })) return;
    const dialog = makeDialogPage(
      'prism-local-hub-page',
      '本地源码审查工作区',
      '先在此确认本地目录或云端项目，再进入源码浏览、差异审查与小菱智能协同',
    );
    const body = dialog.querySelector('.prism-modal-body');
    const status = dialog.querySelector('.prism-page-status');

    if (!localHubOpenedBound) {
      localHubOpenedBound = true;
      const ws = document.getElementById('workspace');
      ws?.addEventListener('prism:project-opened', () => {
        if (dialog.open) dialog.close();
      });
    }

    dialog.showModal();
    dialog.querySelector('h2')?.focus({ preventScroll: true });

    const renderHub = async () => {
      status.textContent = '';
      body.replaceChildren();

      const grid = el('div', 'prism-bento-grid prism-local-hub-grid');
      const currentLabel = window.prismLocalWorkspace?.currentLabel?.() || '';
      const resumeBtn = document.getElementById('resume-workspace');
      const hasResume = Boolean(resumeBtn && !resumeBtn.hidden);

      // Left / Primary Card: Choose or Resume Local Folder
      const localCard = el('section', 'prism-bento-card prism-local-hub-hero');
      const localHead = el('div', 'prism-card-head');
      localHead.append(
        el('h3', '', '选择本地源码目录'),
        el('span', 'prism-pill-tag', currentLabel ? '已挂载目录' : '安全人工确认'),
      );
      const localDesc = el(
        'p',
        'prism-local-hub-desc',
        currentLabel
          ? `当前已挂载本地项目：「${currentLabel}」。您可以继续进入源码区，或重新选择其他本地仓库目录。`
          : '进入本地审查前不会自动弹出系统文件夹选择窗口。点击下方按钮后，再选取您希望离线分析的源码文件夹。',
      );
      const actionRow = el('div', 'prism-local-hub-actions');
      const chooseBtn = el('button', 'prism-btn-primary', '选择本地文件夹');
      chooseBtn.id = 'prism-local-hub-choose';
      chooseBtn.type = 'button';
      chooseBtn.addEventListener('click', () => {
        if (window.prismLocalWorkspace?.choose) void window.prismLocalWorkspace.choose();
        else document.getElementById('choose')?.click();
      });
      actionRow.append(chooseBtn);

      if (currentLabel || hasResume) {
        const contBtn = el('button', 'prism-btn-secondary', currentLabel ? `进入工作区：${currentLabel}` : '继续上次本地项目');
        contBtn.id = 'prism-local-hub-resume';
        contBtn.type = 'button';
        contBtn.addEventListener('click', () => {
          if (currentLabel && window.prismLocalWorkspace?.focusOrChoose) {
            dialog.close();
            void window.prismLocalWorkspace.focusOrChoose();
          } else if (resumeBtn && !resumeBtn.hidden) {
            resumeBtn.click();
          }
        });
        actionRow.append(contBtn);
      }

      const coachLocalBtn = el('button', 'prism-mini-chip', '让小菱协同本地审查');
      coachLocalBtn.type = 'button';
      coachLocalBtn.addEventListener('click', () => {
        openAssistantWithPrompt('请帮我查看本地项目的代码目录与关键文件，自动组建审查团队梳理潜在隐患。');
      });
      actionRow.append(coachLocalBtn);
      localCard.append(localHead, localDesc, actionRow);
      grid.append(localCard);

      // Right Card: Cloud Project Sync & Remote Start
      const cloudCard = el('section', 'prism-bento-card prism-local-hub-cloud');
      const cloudHead = el('div', 'prism-card-head');
      cloudHead.append(
        el('h3', '', '云端项目同步与发起'),
        el('span', 'prism-pill-tag', '云地协同'),
      );
      const cloudDesc = el(
        'p',
        'prism-local-hub-desc',
        '需要先上传源码或从云端下载团队项目后再审查？可在此一键跳转项目管理上传、下载到本地，或直接发起云端智能审查。',
      );
      const cloudActions = el('div', 'prism-local-hub-actions');
      const projBtn = el('button', 'prism-btn-secondary', '管理云端项目 / 下载到本地');
      projBtn.type = 'button';
      projBtn.addEventListener('click', () => {
        if (window.prismLibrary?.openContent) {
          void window.prismLibrary.openContent('projects', projBtn);
        }
      });
      const remoteBtn = el('button', 'prism-mini-chip is-primary', '发起云端智能审查');
      remoteBtn.type = 'button';
      remoteBtn.addEventListener('click', () => {
        if (window.prismParityOps?.open) void window.prismParityOps.open(remoteBtn, 'start-review');
      });
      cloudActions.append(projBtn, remoteBtn);
      cloudCard.append(cloudHead, cloudDesc, cloudActions);
      grid.append(cloudCard);

      // Bottom Wide Card: Local Review History
      const histCard = el('section', 'prism-bento-card prism-span-wide');
      const histHead = el('div', 'prism-card-head');
      histHead.append(el('h3', '', '本地历史审查记录'));
      const fullHistBtn = el('button', 'prism-mini-chip', '全部本地记录');
      fullHistBtn.type = 'button';
      fullHistBtn.addEventListener('click', () => {
        document.getElementById('local-review-history')?.click();
      });
      histHead.append(fullHistBtn);
      const histHost = el('ul', 'prism-progress-list');
      histHost.append(el('li', 'prism-muted-note', '正在读取本地审查历史…'));
      histCard.append(histHead, histHost);
      grid.append(histCard);

      body.append(grid);

      try {
        const res = window.__TAURI__?.core?.invoke
          ? await window.__TAURI__.core.invoke('workspace_local_review_tasks')
          : null;
        if (!dialog.open) return;
        const tasks = Array.isArray(res?.tasks) ? res.tasks.slice(0, 12) : [];
        histHost.replaceChildren();
        if (!tasks.length) {
          histHost.append(el('li', 'prism-muted-note', '暂无本地源码审查记录。点击“选择本地文件夹”即可开启首次离线代码分析。'));
          return;
        }
        const statusMap = { completed: '已完成', running: '执行中', failed: '已失败', cancelled: '已取消' };
        for (const t of tasks) {
          const dt = new Date(t.finished_at_ms || t.created_at_ms || Date.now());
          const ts = Number.isFinite(dt.getTime()) ? dt.toLocaleString('zh-CN', { hour12: false }) : '';
          histHost.append(C().renderProgressRow({
            status: t.status === 'completed' ? 'completed' : t.status === 'running' ? 'running' : t.status === 'failed' ? 'danger' : 'pending',
            statusLabel: statusMap[t.status] || t.status || '待核对',
            title: `${t.workspace || '本地工作区'} / ${t.relative_path || ''}`,
            rightText: t.report_key ? '含报告' : '',
            subtitle: ts ? `时间 ${ts}` : '',
            onInspect: t.report_key ? () => document.getElementById('local-review-history')?.click() : undefined,
          }));
        }
      } catch {
        if (!dialog.open) return;
        histHost.replaceChildren(el('li', 'prism-muted-note', '暂无法读取本地审查历史记录（可能尚未选择工作区）。'));
      }
    };

    await renderHub();
  }

  // Hook Lifecycle Events cleanly
  window.addEventListener('prism:role-rights', (e) => {
    if (e.detail?.scope) void refreshHomeDashboard();
  });
  window.addEventListener('prism:account-changed', () => {
    clearHomePoll();
    if (preloadTimer) {
      window.clearTimeout(preloadTimer);
      preloadTimer = 0;
    }
    lastOverviewData = null;
    if (homeHost) {
      homeHost.hidden = true;
      homeHost.replaceChildren();
    }
    if (window.prismAccount?.scope?.()) {
      window.setTimeout(() => void refreshHomeDashboard(), 60);
    }
  });
  window.addEventListener('prism:space-changed', () => {
    if (window.prismAccount?.scope?.()) void refreshHomeDashboard();
  });

  if (window.prismAccount?.scope?.()) {
    window.setTimeout(() => void refreshHomeDashboard(), 80);
  }

  window.prismDashboards = Object.freeze({
    refreshHome: refreshHomeDashboard,
    openAdminCommandCenter: openAdminDashboardPage,
    openTokenUsage: openUsagePage,
    openTasksProgress: openTasksProgressPage,
    openLocalReviewHub,
  });
})();
