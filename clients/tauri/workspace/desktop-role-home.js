(() => {
  'use strict';
  const home = document.getElementById('role-home');
  const workspace = document.getElementById('workspace');
  const title = home.querySelector('h2');
  const accountBtn = document.getElementById('role-account');
  const identityLabel = home.querySelector('[data-identity]');
  const links = home.querySelector('[data-links]');
  const body = home.querySelector('[data-content]');
  const status = home.querySelector('[data-status]');
  const refresh = home.querySelector('[data-refresh]');
  const roles = { user: '我的工作台', reviewer: '审查工作台', admin: '管理工作台', super_admin: '平台管理总览' };
  const roleBadges = { user: '普通用户', reviewer: '审查员', admin: '管理员', super_admin: '超级管理员' };
  let session = null, revision = 0, showOverSource = false, focusAfterLogin = false;
  const byId = id => document.getElementById(id);
  const node = (tag, text, css) => {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (css) element.className = css;
    return element;
  };

  // Ensure role & workspace pills exist inside #role-account (hidden from aria-label)
  const rolePill = node('span', '', 'prism-role-badge');
  rolePill.setAttribute('aria-hidden', 'true');
  rolePill.hidden = true;
  const spacePill = node('span', '', 'prism-space-pill');
  spacePill.setAttribute('aria-hidden', 'true');
  spacePill.hidden = true;
  if (accountBtn) accountBtn.append(rolePill, spacePill);

  function makeIcon(icon) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const use = document.createElementNS(ns, 'use');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'prism-icon');
    use.setAttribute('href', '#prism-glyph-' + icon);
    svg.append(use);
    return svg;
  }

  // Decorate top role-tools buttons with crisp vector icons
  for (const [el, code] of [
    [byId('role-open-project'), 'folder'],
    [byId('role-all'), 'grid'],
    [refresh, 'refresh'],
  ]) {
    if (el && !el.querySelector('svg')) el.prepend(makeIcon(code));
  }

  let navigationKey = '', contentKey = '';
  const plates = new Map();
  const lastReplies = new Map();
  const closed = () => !(window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]'));

  function button(label, icon, run) {
    const btn = node('button', label);
    btn.type = 'button';
    if (icon) btn.prepend(makeIcon(icon));
    btn.addEventListener('click', () => run(btn));
    return btn;
  }

  function syncBadges(roleName, enterpriseMember) {
    const r = roleBadges[roleName] || '';
    rolePill.textContent = r;
    rolePill.hidden = !r;
    const sp = window.prismUX?.getSpace?.() === 'enterprise' && enterpriseMember ? '企业空间' : '个人空间';
    spacePill.textContent = session ? sp : '';
    spacePill.hidden = !session;
  }

  const companyRoles = { owner: '企业所有者', admin: '企业管理员', member: '企业成员' };
  let selectedCompanyId = '', activeCompany = null, companyViewKey = '', requestedSpace = null;
  let groupIdentity = null;

  function openCompany(action, trigger) {
    const company = activeCompany;
    if (!company || !session || session.scope !== window.prismAccount.scope()
        || requestedSpace !== 'enterprise') return;
    if (action === 'overview') {
      window.prismEnterprises.open(trigger, company.id);
      return;
    }
    if (company.status !== 'active') return;
    if (action === 'organization') {
      window.prismOrgActions.open({scope: session.scope, enterprise: company.id, trigger});
    } else if (action === 'knowledge') {
      window.prismCompanyKnowledge.open(trigger, company.id);
    } else {
      window.prismAccountCommunity.open({section: action, enterprise: company.id,
        companyName: company.name, scope: session.scope, trigger});
    }
  }
  // Both the home and the navigation rail use the selected, signed-in company's projection.
  window.prismEnterpriseHome = Object.freeze({
    open: openCompany,
    isEnterprise: () => requestedSpace === 'enterprise' && session?.scope === window.prismAccount?.scope?.(),
    selected: () => activeCompany && {id: activeCompany.id, status: activeCompany.status, role: activeCompany.role},
  });

  function clearCompany() {
    activeCompany = null; groupIdentity = null; companyViewKey = '';
  }

  function renderEnterprise(rights) {
    const companies = rights.enterprise_member === true && Array.isArray(rights.companies)
      ? rights.companies.filter(c => c && typeof c.id === 'string' && /^[1-9]\d*$/.test(c.id) && typeof c.name === 'string'
        && Object.hasOwn(companyRoles, c.role)) : [];
    const previous = activeCompany;
    activeCompany = companies.find(c => c.id === selectedCompanyId) || companies[0] || null;
    selectedCompanyId = activeCompany?.id || '';
    if (previous?.id !== activeCompany?.id || previous?.status !== activeCompany?.status || previous?.role !== activeCompany?.role) {
      window.dispatchEvent(new Event('prism:enterprise-context-changed'));
    }
    home.dataset.role = 'enterprise';
    title.textContent = '企业工作台';
    spacePill.textContent = '企业空间';
    const role = activeCompany ? companyRoles[activeCompany.role] : '';
    const key = JSON.stringify([selectedCompanyId, companies]);
    if (companyViewKey !== key) rolePill.textContent = role;
    rolePill.hidden = !role;
    byId('role-open-project').hidden = true;
    byId('role-all').hidden = true;
    if (companyViewKey === key) return;
    const focused = document.activeElement;
    const focusKey = home.contains(focused) ? focused.dataset.companyAction : null;
    companyViewKey = key; groupIdentity = null;
    plates.clear(); lastReplies.clear(); navigationKey = ''; contentKey = '';
    links.replaceChildren(); body.replaceChildren();
    if (!activeCompany) {
      body.append(node('p', '暂无已核实的企业，请刷新后重试。', 'role-note'));
      if (focusKey) refresh.focus({preventScroll:true});
      return;
    }
    const content = plate(activeCompany.name);
    if (companies.length > 1) {
      const select = node('select');
      select.setAttribute('aria-label', '选择企业');
      select.dataset.companyAction = 'choose';
      for (const c of companies) {
        const option = node('option', c.name);
        option.value = c.id;
        select.append(option);
      }
      select.value = selectedCompanyId;
      select.addEventListener('change', () => {
        if (companyViewKey !== key || !companies.some(c => c.id === select.value)) return;
        selectedCompanyId = select.value;
        renderEnterprise(rights);
        void load(true);
      });
      const label = node('label', '选择企业 ');
      label.append(select); content.append(label);
    }
    const company = activeCompany;
    const facts = [['企业身份', role]];
    if (Number.isSafeInteger(company.active_member_count)) facts.push(['有效成员', String(company.active_member_count) + ' 人']);
    if (Number.isSafeInteger(company.seat_limit)) facts.push(['席位上限', String(company.seat_limit)]);
    content.append(factGrid({facts}));
    groupIdentity = node('p', '', 'role-note'); groupIdentity.hidden = true; content.append(groupIdentity);
    if (company.status !== 'active') content.append(node('p', '企业当前不可办理业务。', 'role-note'));
    const actions = [['overview', '企业概览', 'enterprise']];
    if (company.status === 'active') actions.push(
      ['organization', ['owner','admin'].includes(company.role) ? '组织与成员管理' : '企业组织', 'user'],
      ['knowledge','企业知识库','book'], ['chat','企业聊天','chat'], ['forum','企业论坛','chat'],
      ['announcement','企业公告','report'], ['assets','企业 Agent 与 Skill','grid']);
    for (const [action, label, icon] of actions) {
      const item = button(label, icon, b => openCompany(action, b));
      item.dataset.companyAction = action; links.append(item);
    }
    if (focusKey) (home.querySelector('[data-company-action="' + focusKey + '"]') || refresh).focus({preventScroll:true});
  }

  async function readGroupIdentity(turn, scope) {
    const company = activeCompany, label = groupIdentity;
    if (company?.role !== 'member' || company.status !== 'active' || !label) return;
    let leaders = [];
    try {
      const groups = await window.__TAURI__.core.invoke('workspace_enterprise_workspace', {
        scope, request: {action:'groups', enterprise:company.id},
      });
      if (Array.isArray(groups)) leaders = groups.filter(g => g && typeof g.id === 'string' && /^[1-9]\d*$/.test(g.id) && g.enterprise_id === company.id
        && g.status === 'active' && g.my_role === 'leader' && typeof g.name === 'string').map(g => g.name);
    } catch { /* Membership is verified independently of the optional group projection. */ }
    if (!current(turn, scope) || groupIdentity !== label || activeCompany?.id !== company.id) return;
    rolePill.textContent = leaders.length ? '企业成员 · 小组长' : '企业成员';
    label.textContent = leaders.length ? '担任小组长的组：' + leaders.join('、') : '';
    label.hidden = !leaders.length;
  }

  function isPlatformAdmin() {
    const idRole = window.prismAccount?.identity?.()?.role;
    const role = window.prismRoleRights?.role || session?.role || idRole;
    return role === 'admin' || role === 'super_admin' || window.prismRoleRights?.overview === true;
  }

  function applyHomeActions() {
    const admin = isPlatformAdmin();
    byId('role-open-project').hidden = admin;
    byId('role-all').hidden = true;
  }

  function mountOnboardingChecklist() {
    if (!home || !session || ['admin', 'super_admin'].includes(session.role)) return;
    try {
      if (localStorage.getItem('prism:onboarding:dismissed') === '1') return;
    } catch { /* ignore */ }
    if (home.querySelector('#prism-onboarding-card')) return;
    const step1Done = Boolean(document.getElementById('workspace') && !document.getElementById('workspace').hidden)
      || Boolean(window.prismLocalWorkspace?.currentLabel?.());
    const step2Done = (window.prismLocalWorkspace?.getOpenTabs?.()?.length || 0) > 0;
    let step3Done = false;
    try {
      step3Done = Boolean(localStorage.getItem('prism:butler:prefs'));
    } catch { /* ignore */ }
    const doneCount = [step1Done, step2Done, step3Done].filter(Boolean).length;

    const card = node('section', null, 'prism-onboarding-card');
    card.id = 'prism-onboarding-card';
    card.setAttribute('aria-label', '新手快速上手清单');
    const head = node('div', null, 'prism-onboarding-head');
    head.append(
      node('h3', `3 步上手 Prism（${doneCount}/3）`),
      button('知道了', null, () => {
        try { localStorage.setItem('prism:onboarding:dismissed', '1'); } catch { /* ignore */ }
        card.remove();
      }),
    );
    const list = node('ul', null, 'prism-onboarding-list');
    const addStep = (done, label, cta, handler) => {
      const li = node('li', null, done ? 'is-done' : '');
      li.append(node('span', done ? '✓' : '○', 'prism-onboarding-check'), node('span', label, 'prism-onboarding-label'));
      if (!done && cta && typeof handler === 'function') {
        const go = button(cta, null, handler);
        go.className = 'prism-mini-chip';
        li.append(go);
      }
      list.append(li);
    };
    addStep(step1Done, '打开一个本地项目或连接云端代码仓', '选择本地项目', () => window.prismLocalWorkspace?.choose?.());
    addStep(step2Done, '用 ⌘P 快速打开源码文件并尝试本地审查', '快速打开', () => window.prismLocalWorkspace?.openQuickOpen?.());
    addStep(step3Done, '按 ⌘J 唤出小菱，试试 /audit-changes 变更预检', '呼出小菱', () => {
      const panel = document.getElementById('assistant-chat-panel');
      if (panel?.hidden) document.getElementById('workspace-chat')?.click();
    });
    card.append(head, list);
    // 0.27.73: 放在页面顶部（role-links 之前），新用户不用滚到 Token 图下面才看见
    const roleLinks = home.querySelector('.role-links');
    if (roleLinks) home.insertBefore(card, roleLinks);
    else body.prepend(card);
  }

  function showOnboarding() {
    try { localStorage.removeItem('prism:onboarding:dismissed'); } catch { /* ignore */ }
    document.getElementById('workspace-options-dialog')?.close();
    mountOnboardingChecklist();
  }

  function visibility() {
    home.hidden = !session || (!workspace.hidden && !showOverSource);
    document.body.classList.toggle('on-role-home', !home.hidden);
    document.body.classList.toggle('has-role-account', Boolean(session));
    if (!home.hidden) mountOnboardingChecklist();
  }

  function reset(who) {
    navigationKey = ''; contentKey = ''; plates.clear(); lastReplies.clear();
    selectedCompanyId = ''; requestedSpace = null; clearCompany();
    applyHomeActions();
    reviewOffset = 0; revision++; session = who; showOverSource = Boolean(who);
    const r = who?.role || 'user';
    home.dataset.role = r;
    title.textContent = roles[r] || roles.user;
    identityLabel.textContent = who?.nickname || who?.username || '';
    syncBadges(who ? r : '', false);
    links.replaceChildren(); body.replaceChildren(); status.textContent = '';
    refresh.removeAttribute('aria-disabled');
    if (!who) {
      window.prismRoleRights = null;
      window.dispatchEvent(new CustomEvent('prism:role-rights', { detail: null }));
    }
    visibility();
  }

  const current = (turn, scope) => turn === revision && scope === window.prismAccount.scope();
  const call = (scope, action, params = {}) => window.__TAURI__.core.invoke('workspace_library', { scope, request: { action, ...params } });

  function factGrid(record) {
    const dl = node('dl', null, 'role-metrics');
    for (const [label, value] of record.facts || []) {
      const cell = node('div'); cell.append(node('dt', label), node('dd', value)); dl.append(cell);
    }
    return dl;
  }

  // The desktop summary contains task statuses and aggregate counts, without dated samples.
  const reviewStates = { completed: '已完成', success: '已完成', pending: '待处理', queued: '排队中', running: '进行中', failed: '失败', cancelled: '已取消', partial: '部分完成' };

  function recentStatusSummary(recent) {
    if (!recent?.length) return null;
    const counts = new Map();
    for (const row of recent) {
      const state = Object.hasOwn(reviewStates, row.status) ? reviewStates[row.status] : row.status || '未知状态';
      counts.set(state, (counts.get(state) || 0) + 1);
    }
    const section = node('section', null, 'prism-status-summary');
    section.setAttribute('aria-label', '最近审查状态分布');
    section.append(node('h3', '最近审查状态分布'));
    const list = node('ul');
    const TONE = { 已完成: 'success', 进行中: 'info', 失败: 'danger' };
    for (const [label, count] of counts) {
      const item = node('li', label + ' ' + count + ' 项');
      item.dataset.tone = TONE[label] || 'warn';
      const meter = node('meter');
      meter.min = 0; meter.max = recent.length; meter.value = count;
      meter.setAttribute('aria-hidden', 'true');
      item.append(meter);
      list.append(item);
    }
    section.append(list);
    return section;
  }

  function plate(label) {
    if (plates.has(label)) return plates.get(label);
    const section = node('section', null, 'role-block');
    section.append(node('h3', label));
    const content = node('div', null, 'role-values');
    section.append(content); body.append(section); plates.set(label, content); return content;
  }

  function actionLinks(rights) {
    const list = rights.sections || [];
    const perms = new Set(rights.permissions || []);
    const admin = rights.overview === true;
    const reviewer = rights.role === 'reviewer';
    const tiles = [];
    const dest = (label, icon, key) => tiles.push(button(label, icon, b => window.prismSections.open(b, key)));
    const library = (key, label, icon) => {
      if (list.includes(key)) tiles.push(button(label, icon, b => window.prismLibrary.openContent(key, b)));
    };
    if (admin) {
      tiles.push(button('用户与权限中心', 'shield', b =>
        window.prismRbacCenter ? window.prismRbacCenter.open(b, 'users') : window.prismSections.open(b, '/admin/access?section=users'),
      ));
      tiles.push(button('角色与权限树配置', 'key', b =>
        window.prismRbacCenter ? window.prismRbacCenter.open(b, 'roles') : window.prismSections.open(b, '/admin/access?section=roles'),
      ));
      tiles.push(button('治理与审批中心', 'tasks', b =>
        window.prismParityOps ? window.prismParityOps.open(b, 'approvals') : window.prismSections.open(b, '/admin/governance?section=approvals'),
      ));
      dest('运行态势与审计', 'history', '/admin/operations?section=overview');
      if (rights.refund_review === true) tiles.push(button('财务复核与退款', 'wallet', b => window.openPrismAdminActions(b, 'refunds')));
      tiles.push(button('工单与反馈处理', 'chat', b => window.openPrismAdminActions(b, 'tickets')));
    } else {
      if (reviewer) { library('tasks', '云端审查任务', 'tasks'); library('reports', '审查报告中心', 'report'); }
      library('projects', '云端项目列表', 'folder');
      if (!reviewer) { library('tasks', '云端审查任务', 'tasks'); library('reports', '审查报告中心', 'report'); }
      if (perms.has('review:start') && window.prismQualityReview) {
        tiles.push(button('发起云端审查', 'sparkles', b => window.prismQualityReview.open(b)));
      }
      if (perms.has('security:view') && window.prismParityOps) {
        tiles.push(button('安全态势与规则库', 'shield', b => window.prismParityOps.open(b, 'security')));
      }
      if (perms.has('pentest:view') && window.prismParityOps) {
        tiles.push(button('渗透测试与双人授权', 'globe', b => window.prismParityOps.open(b, 'pentest')));
      }
      tiles.push(button('钱包与积分账单', 'wallet', b => window.prismAccountWallet.open(b)));
      if (rights.audit) tiles.push(button('操作审计日志', 'history', b => window.prismRecords.open('audit', b)));
      if (rights.agent_studio) dest('智能体工坊', 'grid', '/agents?section=studio');
      if (rights.enterprise_member === false) library('forum', '开发者社区论坛', 'chat');
    }
    if (rights.enterprise_member === true) {
      const companyList = Array.isArray(rights.companies) ? rights.companies : [];
      const company = companyList.length === 1 ? companyList[0] : null;
      const orgRole = { owner: '企业所有者', admin: '企业管理员', member: '成员' };
      const label = company ? company.name + ' · ' + (orgRole[company.role] || '企业空间') : '企业空间';
      tiles.push(button(label, 'enterprise', b => window.prismEnterprises.open(b, company?.id)));
      const hasAdminRole = companyList.some(c => c && (c.role === 'owner' || c.role === 'admin'));
      if (hasAdminRole && window.prismUX?.getSpace?.() !== 'enterprise') {
        const enterGovBtn = button('进入企业治理台', 'enterprise', () => window.prismUX?.setSpace?.('enterprise'));
        enterGovBtn.className = 'primary';
        tiles.unshift(enterGovBtn);
      }
    }
    links.replaceChildren(...tiles);
  }

  function amount(input, digits, unit) {
    if (typeof input !== 'string' || !/^-?\d+$/.test(input)) throw new Error('金额尚未核对。');
    const raw = BigInt(input), v = raw < 0n ? -raw : raw, scale = 10n ** BigInt(digits);
    let cents = (v % scale).toString().padStart(digits, '0');
    if (unit === '积分' || digits === 6) cents = cents.replace(/0+$/, '');
    const text = (raw < 0n ? '−' : '') + (v / scale).toLocaleString('zh-CN') + (cents ? '.' + cents : '');
    return unit === '积分' ? text + ' 积分' : '¥' + text;
  }

  function financial(data) {
    return factGrid({
      facts: [
        ['收款', amount(data.gross_fen, 2)], ['已退', amount(data.refunds_fen, 2)],
        ['净收款', amount(data.net_fen, 2)], ['已记模型成本', amount(data.platform_micros, 6)],
        ['个人钱包可用', amount(data.personal_milli, 3, '积分')], ['企业钱包可用', amount(data.enterprise_milli, 3, '积分')],
      ],
    });
  }

  function taskRows(record, allowed) {
    const ul = node('ul', null, 'role-rows');
    const tones = { completed: 'success', success: 'success', pending: 'warn', queued: 'warn', running: 'info', failed: 'danger', cancelled: 'warn', partial: 'warn' };
    for (const row of record.recent || []) {
      const li = node('li');
      const label = row.title || '未命名审查';
      const entry = allowed ? button(label, 'report', b => window.prismLibrary.openContent('tasks', b, row.id)) : node('strong', label);
      entry.dataset.record = row.id;
      li.append(entry);
      const meta = node('small');
      if (row.project) meta.append(document.createTextNode(row.project + ' · '));
      const pill = node('span', Object.hasOwn(reviewStates, row.status) ? reviewStates[row.status] : row.status, 'prism-pill');
      if (tones[row.status]) pill.dataset.tone = tones[row.status];
      if (allowed && row.id && window.prismLibrary?.openTaskStatus) {
        const progress = button('查看进度', 'tasks', b => window.prismLibrary.openTaskStatus(b, row.id));
        progress.setAttribute('aria-label', '查看' + label + '的任务进度');
        meta.append(pill, progress);
      } else meta.append(pill);
      li.append(meta);
      ul.append(li);
    }
    if (ul.childElementCount) return ul;
    if (window.prismUX?.emptyState) {
      return window.prismUX.emptyState({
        icon: 'report',
        title: '暂无最近审查记录',
        description: '打开本地代码文件夹立即执行规则预审，或对云端仓库发起多智能体深度审查。',
        primaryLabel: '打开本地项目',
        onPrimary: () => window.prismLocalWorkspace?.choose?.(),
        secondaryLabel: '发起云端审查',
        onSecondary: () => {
          if (window.prismQualityReview?.open) window.prismQualityReview.open(document.activeElement);
          else window.prismParityOps?.open?.(document.activeElement, 'start-review');
        },
      });
    }
    return node('p', '暂无最近审查。', 'role-note');
  }

  let reviewOffset = 0;
  function pendingRows(data, canAuthorize) {
    const ul = node('ul', null, 'role-rows');
    for (const row of data.items || []) {
      const li = node('li');
      li.append(node('strong', row.title));
      const right = node('small', (row.created || '').slice(0, 10));
      li.append(right);
      if (canAuthorize && row.id && window.prismParityOps) {
        li.append(button('去授权', 'shield', b => window.prismParityOps.open(b, 'pentest', { remoteId: row.id })));
      }
      ul.append(li);
    }
    const result = node('div');
    result.append(ul.childElementCount ? ul : node('p', data.more ? '本页没有其他人提交的申请。' : '暂无其他人提交的待授权申请。', 'role-note'));
    if (reviewOffset > 0 || data.more) {
      const controls = node('div', null, 'role-tools');
      const changePage = (offset) => {
        reviewOffset = offset;
        void load().then(() => {
          if (home.hidden || !closed()) return;
          const heading = plates.get('待授权申请')?.previousElementSibling;
          if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
        });
      };
      if (reviewOffset > 0) controls.append(button('上一页', null, () => changePage(Math.max(0, reviewOffset - 5))));
      if (data.more) controls.append(button('下一页', null, () => changePage(reviewOffset + 5)));
      result.append(controls);
    }
    return result;
  }

  async function load(background = false) {
    if (!session || home.hidden) return;
    const turn = ++revision, scope = session.scope;
    refresh.setAttribute('aria-disabled', 'true');
    if (!background) status.textContent = '正在更新…';
    try {
      const rights = await call(scope, 'menu');
      if (!current(turn, scope)) return;
      if (!rights || !Array.isArray(rights.sections)) throw new Error('无法读取当前账号的栏目。');
      const role = rights.role || (rights.overview ? 'admin' : session.role);
      home.dataset.role = role || 'user';
      window.prismRoleRights = { ...rights, scope, role };
      const storedSpace = window.prismUX?.getSpace?.() || 'personal';
      if (requestedSpace === 'personal' && storedSpace === 'enterprise' && rights.enterprise_member === true) {
        window.prismUX.setSpace('personal');
        return;
      }
      if (requestedSpace === null && (rights.enterprise_member === true || rights.enterprise_member === false)) {
        requestedSpace = storedSpace;
      }
      const enterprise = (requestedSpace || storedSpace) === 'enterprise';
      if (enterprise) {
        renderEnterprise(rights);
      } else {
        clearCompany();
        applyHomeActions();
        title.textContent = roles[role] || roles.user;
        syncBadges(role, rights.enterprise_member === true);
      }
      window.dispatchEvent(new CustomEvent('prism:role-rights', { detail: window.prismRoleRights }));
      if (focusAfterLogin && !home.hidden && closed()) {
        focusAfterLogin = false; title.focus({ preventScroll: true });
      }
      if (enterprise) {
        status.textContent = '';
        await readGroupIdentity(turn, scope);
        return;
      }
      const nextNavigation = JSON.stringify([
        role, rights.sections, rights.permissions, rights.audit, rights.agent_studio,
        rights.enterprise_member, rights.overview, rights.refund_review,
        rights.companies?.map(c => [c.id, c.name, c.role]),
      ]);
      if (navigationKey !== nextNavigation) { actionLinks({ ...rights, role }); navigationKey = nextNavigation; }
      const nextContent = JSON.stringify([role, rights.overview, rights.finance, rights.review_queue, rights.sections.includes('tasks')]);
      if (contentKey !== nextContent) {
        plates.clear(); lastReplies.clear(); body.replaceChildren(); contentKey = nextContent;
      }
      const jobs = [];
      const read = (label, action, render) => {
        const place = plate(label);
        const run = async () => {
          place.setAttribute('aria-busy', 'true');
          try {
            const offset = action === 'review_inbox' ? reviewOffset : null;
            const data = await call(scope, action, offset === null ? {} : { offset });
            if (!current(turn, scope)) return;
            const encoded = JSON.stringify([offset, data]);
            if (lastReplies.get(action) !== encoded) {
              const focus = document.activeElement;
              const toRestore = place.contains(focus) && focus.matches('button') ? focus : null;
              render(place, data); lastReplies.set(action, encoded);
              if (toRestore && !focus.isConnected) {
                const equivalent = Array.from(place.querySelectorAll('button')).find(b => toRestore.dataset.record ? b.dataset.record === toRestore.dataset.record : b.textContent === toRestore.textContent);
                (equivalent || refresh).focus({ preventScroll: true });
              }
            }
          } catch (err) {
            if (!current(turn, scope)) return;
            lastReplies.delete(action);
            if (String(err).includes('登录已失效')) void window.prismAccount.current().catch(() => {});
            place.replaceChildren(node('p', String(err?.message || err || '读取失败。'), 'role-note'), button('重试', 'refresh', run));
          } finally { if (current(turn, scope)) place.removeAttribute('aria-busy'); }
        };
        jobs.push(run());
      };
      if (rights.overview) {
        read('平台运行', 'overview', (place, data) => {
          const children = [factGrid(data)];
          if (data.partial) children.push(node('p', '部分统计暂不可用。', 'role-note'));
          place.replaceChildren(...children);
        });
        if (rights.finance) read('近 30 天财务', 'financial_summary', (place, data) => place.replaceChildren(financial(data)));
      } else {
        read('工作概览', 'dashboard', (place, data) => {
          const children = [factGrid(data)];
          const summary = recentStatusSummary(data.recent);
          if (summary) children.push(summary);
          children.push(node('h3', '最近审查'), taskRows(data, rights.sections.includes('tasks')));
          place.replaceChildren(...children);
        });
      }
      const canAuthorize = (rights.permissions || []).includes('pentest:authorize') || rights.overview === true || role === 'reviewer';
      if (rights.review_queue) read('待授权申请', 'review_inbox', (place, data) => place.replaceChildren(pendingRows(data, canAuthorize)));
      await Promise.all(jobs);
      if (current(turn, scope)) status.textContent = rights.partial ? '部分栏目权限暂未核实。' : '';
    } catch (err) {
      if (current(turn, scope)) {
        navigationKey = ''; contentKey = ''; plates.clear(); lastReplies.clear(); clearCompany();
        rolePill.hidden = true;
        window.prismRoleRights = null;
        window.dispatchEvent(new CustomEvent('prism:role-rights', {detail:null}));
        links.replaceChildren(); body.replaceChildren();
        if (String(err).includes('登录已失效')) void window.prismAccount.current().catch(() => {});
        status.textContent = String(err?.message || err || '无法读取工作台。');
      }
    } finally { if (current(turn, scope)) refresh.removeAttribute('aria-disabled'); }
  }

  async function identity() {
    const observed = revision;
    const who = await window.prismAccount.current().catch(() => null);
    if (observed !== revision) return;
    if (who?.scope === session?.scope && who?.role === session?.role) return;
    reset(who);
    if (who) void load();
  }

  function preferHome() {
    if (!session || !closed()) return;
    window.prismPageHost?.closeAllPages?.();
    showOverSource = true; visibility(); title.focus({ preventScroll: true }); void load();
  }

  function leaveHome() {
    if (!showOverSource) return false;
    showOverSource = false;
    visibility();
    return true;
  }

  window.prismRoleHome = Object.freeze({
    preferHome,
    leaveHome,
    isHomeVisible: () => !home.hidden,
    showOnboarding,
  });

  document.getElementById('show-onboarding-again')?.addEventListener('click', showOnboarding);

  workspace.addEventListener('prism:project-opened', () => { showOverSource = false; visibility(); });
  byId('role-home-link').addEventListener('click', preferHome);
  byId('role-open-project').addEventListener('click', () => {
    if (workspace.hidden) { showOverSource = false; byId('choose-from-empty').click(); }
    else { showOverSource = false; visibility(); byId('file').focus({ preventScroll: true }); }
  });
  byId('role-account').addEventListener('click', e => window.prismAccount.open(e.currentTarget));
  byId('role-all').addEventListener('click', e => window.prismLibrary.openMenu(e.currentTarget));
  refresh.addEventListener('click', () => { if (!refresh.hasAttribute('aria-disabled')) void load(); });
  setInterval(() => {
    if (!document.hidden && !home.hidden && session && closed() && !refresh.hasAttribute('aria-disabled')) void load(true);
  }, 60000);
  new MutationObserver(() => {
    visibility();
    if (session && !home.hidden) void load();
  }).observe(workspace, { attributes: true, attributeFilter: ['hidden'] });
  window.addEventListener('prism:inline-login', () => { focusAfterLogin = true; });
  window.addEventListener('prism:space-changed', event => {
    if (!['personal','enterprise'].includes(event.detail)) return;
    if (!session || session.scope !== window.prismAccount.scope()) return;
    requestedSpace = event.detail;
    ++revision;
    navigationKey = ''; contentKey = ''; plates.clear(); lastReplies.clear();
    clearCompany(); body.replaceChildren(); links.replaceChildren(); status.textContent = '';
    const rights = window.prismRoleRights;
    if (requestedSpace === 'enterprise' && rights?.scope === session.scope) {
      renderEnterprise(rights);
    } else {
      const role = rights?.role || session.role;
      title.textContent = roles[role] || roles.user; syncBadges(role, false);
      applyHomeActions();
    }
    void load(true);
  });
  window.addEventListener('prism:ux-prefs-changed', () => {
    if (session && !home.hidden) {
      lastReplies.clear();
      void load(true);
    }
  });
  window.addEventListener('prism:account-changed', () => {
    focusAfterLogin = false;
    reset(null); applyHomeActions(); void identity();
  });
  void identity();
})();
