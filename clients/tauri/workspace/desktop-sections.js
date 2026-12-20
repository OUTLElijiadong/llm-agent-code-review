(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const dialog = byId('sections-dialog');
  const search = byId('sections-search');
  const body = byId('sections-body');
  const status = byId('sections-status');
  const back = byId('sections-back');
  const heading = byId('sections-title');
  const ipc = (name, args) => window.__TAURI__.core.invoke(name, args);
  let menu = [], scope, origin, revision = 0, enterpriseUnavailable = false, role = '';
  const CODE_SECTION_PREFIXES = ['/projects', '/reviews', '/code', '/issues', '/reports', '/rules', '/sandboxes', '/agents', '/agent-studio', '/agent-catalog', '/knowledge', '/evolution', '/forum'];
  function platformAdmin() { return role === 'admin' || role === 'super_admin'; }
  function codeSection(key) { return CODE_SECTION_PREFIXES.some(prefix => key === prefix || String(key).startsWith(prefix + '/') || String(key).startsWith(prefix + '?')); }
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    return node;
  }
  function action(text, fn) {
    const node = element('button', text);
    node.type = 'button';
    node.addEventListener('click', fn);
    return node;
  }
  function reset(text) {
    revision++;
    body.replaceChildren();
    status.textContent = '';
    heading.textContent = text;
    return revision;
  }
  function current(id) { return dialog.open && id === revision; }
  function problem(error) { return typeof error === 'string' ? error : '暂时无法读取，请重试。'; }
  const RECENT_SECTIONS_KEY = 'prism.desktop.recentSections';
  const FRECENCY_KEY = 'prism.desktop.sectionFrecency.v1';
  function readFrecencyMap() {
    try {
      const raw = localStorage.getItem(FRECENCY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      }
      const legacy = JSON.parse(localStorage.getItem(RECENT_SECTIONS_KEY) || '[]');
      if (Array.isArray(legacy)) {
        const seeded = {};
        const now = Date.now();
        legacy.forEach((k, idx) => {
          if (typeof k === 'string') seeded[k] = { count: Math.max(1, 5 - idx), lastUsed: now - idx * 3600000 };
        });
        return seeded;
      }
    } catch { /* ignore */ }
    return {};
  }
  function readRecentSections() {
    const map = readFrecencyMap();
    const scorer = window.prismPinyin?.frecencyScore || ((e) => Number(e?.count || 0));
    return Object.entries(map)
      .sort((a, b) => scorer(b[1]) - scorer(a[1]) || (b[1]?.lastUsed || 0) - (a[1]?.lastUsed || 0))
      .slice(0, 6)
      .map(([k]) => k);
  }
  function pushRecentSection(key) {
    if (!key) return;
    const map = readFrecencyMap();
    const prev = map[key] || { count: 0, lastUsed: 0 };
    map[key] = { count: Math.min(999, Number(prev.count || 0) + 1), lastUsed: Date.now() };
    try {
      localStorage.setItem(FRECENCY_KEY, JSON.stringify(map));
      const legacy = Object.keys(map).slice(0, 6);
      localStorage.setItem(RECENT_SECTIONS_KEY, JSON.stringify(legacy));
    } catch { /* ignore */ }
  }
  function browse(focus = false) {
    reset('功能导航');
    back.hidden = true;
    search.hidden = false;
    const term = search.value.toLocaleLowerCase().trim();
    const rawValue = search.value.trim();
    const urlMatch = rawValue.match(/(?:https:\/\/www\.lijiadong\.cn\/(reports|reviews|projects|issues)\/(\d+)|prism:\/\/open\?(?:.*&)?(?:view|kind)=(report|task|review|project|issue)&id=(\d+))/i);
    if (urlMatch) {
      const kind = (urlMatch[1] || urlMatch[3] || '').toLowerCase();
      const targetId = urlMatch[2] || urlMatch[4];
      const mapSection = kind.startsWith('report')
        ? ['reports', '审查报告']
        : kind.startsWith('review') || kind.startsWith('task')
          ? ['tasks', '审查任务']
          : kind.startsWith('issue')
            ? ['issues', '问题追踪']
            : ['projects', '云端项目'];
      const directGroup = element('section');
      directGroup.append(element('h3', '链接直达'));
      const directList = element('div');
      directList.className = 'sections-options';
      directList.append(action(`打开${mapSection[1]} #${targetId}`, () => {
        const trigger = origin;
        dialog.close();
        window.prismLibrary?.openContent?.(mapSection[0], trigger, targetId, true);
      }));
      directGroup.append(directList);
      body.append(directGroup);
    }
    const idMatch = !urlMatch && rawValue.match(/^#?(\d+)$/);
    if (idMatch && !platformAdmin()) {
      const targetId = idMatch[1];
      const idGroup = element('section');
      idGroup.append(element('h3', '按编号直达'));
      const idList = element('div');
      idList.className = 'sections-options';
      idList.append(
        action(`打开审查任务 #${targetId}`, () => {
          const trigger = origin;
          dialog.close();
          window.prismLibrary?.openContent?.('tasks', trigger, targetId, true);
        }),
        action(`打开审查报告 #${targetId}`, () => {
          const trigger = origin;
          dialog.close();
          window.prismLibrary?.openContent?.('reports', trigger, targetId, true);
        }),
      );
      idGroup.append(idList);
      body.append(idGroup);
    }
    const frecencyMap = readFrecencyMap();
    const quickActionDefs = [
      { key: 'action:cycle-theme', label: `切换外观（当前：${window.prismUX?.getThemeLabel?.() || '跟随系统'}）`, keys: '主题 深色 浅色 外观 theme dark light', run: () => window.prismShellUpdate?.dispatchTrayAction?.('cycle-theme') },
      ...(!platformAdmin() ? [
        { key: 'action:open-folder', label: '打开本地项目文件夹 (⌘O)', keys: '本地 项目 文件夹 open folder', run: () => window.prismShellUpdate?.dispatchTrayAction?.('open-folder') },
        { key: 'action:search-workspace', label: '工作区全局搜索 (⇧⌘F)', keys: '全局 搜索 search workspace find', run: () => window.prismShellUpdate?.dispatchTrayAction?.('search-workspace') },
        { key: 'action:goto-line', label: '跳转到指定行 (⌘G)', keys: '跳转 行号 line goto', run: () => window.prismShellUpdate?.dispatchTrayAction?.('goto-line') },
      ] : []),
      { key: 'action:detach-window', label: '在独立窗口中打开当前内容 (⇧⌘D)', keys: '独立 窗口 分屏 popout window detach', run: () => window.prismShellUpdate?.dispatchTrayAction?.('detach-window') },
      { key: 'action:nav-back', label: '后退到上一页 (⌘[)', keys: '后退 返回 上一页 back', run: () => window.prismShellUpdate?.dispatchTrayAction?.('nav-back') },
      { key: 'action:nav-forward', label: '前进到下一页 (⌘])', keys: '前进 下一页 forward', run: () => window.prismShellUpdate?.dispatchTrayAction?.('nav-forward') },
      { key: 'action:toggle-assistant', label: '打开 / 收起小菱助手 (⌘J)', keys: '小菱 助手 ai chat', run: () => window.prismShellUpdate?.dispatchTrayAction?.('toggle-assistant') },
      { key: 'action:check-update', label: '检查客户端更新', keys: '更新 版本 update', run: () => window.prismShellUpdate?.dispatchTrayAction?.('check-update') },
      { key: 'action:open-shortcuts', label: '快捷键速查 (?)', keys: '快捷键 帮助 shortcuts help', run: () => window.prismShellUpdate?.dispatchTrayAction?.('open-shortcuts') },
    ];
    const quickActions = window.prismPinyin
      ? window.prismPinyin.rankWithFrecency(quickActionDefs, rawValue, frecencyMap, (item) => ({ key: item.key, title: item.label, extra: item.keys }))
      : quickActionDefs.filter(item => !term || `${item.label} ${item.keys}`.toLocaleLowerCase().includes(term));
    if (quickActions.length) {
      const quickGroup = element('section');
      quickGroup.append(element('h3', '快捷动作'));
      const quickList = element('div');
      quickList.className = 'sections-options';
      for (const act of quickActions) {
        quickList.append(action(act.label, () => {
          pushRecentSection(act.key);
          dialog.close();
          act.run();
        }));
      }
      quickGroup.append(quickList);
      body.append(quickGroup);
    }
    const baseVisibleSections = menu.filter(section => !(platformAdmin() && codeSection(section.key)));
    const visibleSections = window.prismPinyin
      ? window.prismPinyin.rankWithFrecency(
          baseVisibleSections,
          rawValue,
          frecencyMap,
          (section) => ({ key: section.key, title: section.title, extra: `${section.group} ${section.key}` }),
        )
      : baseVisibleSections.filter(section => (section.group + section.title + section.key).toLocaleLowerCase().includes(term));
    if (!term) {
      const byKey = new Map(visibleSections.map(s => [s.key, s]));
      const recents = readRecentSections().map(k => byKey.get(k)).filter(Boolean);
      if (recents.length) {
        const recGroup = element('section');
        recGroup.append(element('h3', '最近与常用'));
        const recList = element('div');
        recList.className = 'sections-options';
        for (const item of recents) recList.append(action(item.title, () => detail(item)));
        recGroup.append(recList);
        body.append(recGroup);
      }
    }
    const groups = new Map();
    for (const section of visibleSections) {
      if (!groups.has(section.group)) {
        const group = element('section');
        group.append(element('h3', section.group));
        const list = element('div');
        list.className = 'sections-options';
        group.append(list); body.append(group); groups.set(section.group, list);
      }
      groups.get(section.group).append(action(section.title, () => detail(section)));
    }
    // 主导航入口（侧栏）也纳入「搜索全部分区」：此前这里只检索 sections 分区，
    // 用户搜「钱包」「报告」时找不到侧栏里真实存在的 钱包与积分账单 / 审查报告中心。
    const railNav = [...document.querySelectorAll('#prism-nav-rail .prism-nav-item')]
      .map((btn, index) => ({
        key: `mainnav:${index}`,
        title: String(btn.querySelector('span')?.textContent || btn.textContent || '').replace(/[▾▸]/g, '').trim(),
        btn,
      }))
      .filter(item => item.title && !item.btn.hidden);
    let navHits = [];
    if (term && railNav.length) {
      navHits = window.prismPinyin
        ? window.prismPinyin.rankWithFrecency(railNav, rawValue, {}, item => ({ key: item.key, title: item.title, extra: '主导航' }))
        : railNav.filter(item => item.title.toLocaleLowerCase().includes(term));
      if (navHits.length) {
        const navGroup = element('section');
        navGroup.append(element('h3', '主导航'));
        const navList = element('div');
        navList.className = 'sections-options';
        for (const item of navHits.slice(0, 8)) {
          navList.append(action(item.title, () => {
            dialog.close();
            item.btn.click();
          }));
        }
        navGroup.append(navList);
        body.append(navGroup);
      }
    }
    if (!groups.size && !navHits.length) status.textContent = term ? '没有匹配的分区，可直接让小菱处理。' : '此账户暂无可用分区。';
    if (term) {
      const butlerBox = element('section');
      butlerBox.className = 'prism-sections-butler-fallback';
      butlerBox.append(element('h3', '小菱管家直达'));
      const askBtn = action(`问小菱：「${rawValue}」`, () => {
        dialog.close();
        const chatPanel = document.getElementById('assistant-chat-panel');
        if (chatPanel?.hidden) document.getElementById('workspace-chat')?.click();
        window.dispatchEvent(new CustomEvent('prism:open-report-question', { detail: { text: rawValue } }));
      });
      askBtn.className = 'primary';
      butlerBox.append(askBtn);
      body.append(butlerBox);
    }
    if (enterpriseUnavailable) {
      status.textContent = '暂时无法核验企业权限。';
      body.append(action('重新核验企业分区', () => { dialog.close(); void open(origin); }));
    }
    if (focus) search.focus();
  }
  function option(control, value, label) { control.add(new Option(label, value)); }
  function managesCompany(company) { return company.role === 'owner' || company.role === 'admin'; }
  async function managedGroups(company) {
    const groups = await ipc('workspace_enterprise_workspace', {scope, request:{action:'groups',enterprise:company.id}});
    return groups.filter(g => String(g.enterprise_id) === String(company.id) && g.status === 'active'
      && (managesCompany(company) || g.my_role === 'leader'));
  }
  async function sourceOptions(input, control, id, companiesById) {
    if (input.source === 'companies') {
      const companies = await ipc('workspace_enterprise_workspace', {scope, request:{action:'mine'}});
      if (!current(id)) return;
      for (const c of companies) {
        if (c.status !== 'active' || (input.companyRoles?.length && !input.companyRoles.includes(c.role))) continue;
        if (input.managedGroups && !managesCompany(c)) {
          const groups = await managedGroups(c);
          if (!current(id)) return;
          if (!groups.length) continue;
        }
        companiesById.set(String(c.id), c);
        option(control, c.id, c.name);
      }
    } else {
      // Reuse the native account-scoped project reader, including its pagination.
      let page = 1, count = 0;
      while (current(id)) {
        const result = await ipc('workspace_library', {scope, request:{action:'list',section:'projects',page,keyword:''}});
        if (!current(id)) return;
        for (const row of result.items) option(control,row.id,row.title);
        count += result.items.length;
        if (!result.items.length || count >= result.total) break;
        page++;
      }
    }
  }
  function table(result, output) {
    output.replaceChildren();
    if (!result.rows.length) { output.append(element('p','暂无记录。')); return; }
    const t = element('table');
    const head = t.createTHead().insertRow();
    result.columns.forEach(name => { const th = element('th',name); th.scope = 'col'; head.append(th); });
    const rows = t.createTBody();
    for (const values of result.rows) {
      const tr = rows.insertRow();
      for (const value of values) tr.insertCell().textContent = value ?? '—';
    }
    output.append(t);
  }
  function detail(section, index = 0) {
    pushRecentSection(section.key);
    const id = reset(section.title);
    search.hidden = true; back.hidden = false;
    const form = element('form');
    form.className = 'sections-fields';
    if (section.panels.length > 1) {
      const pick = element('select');
      pick.setAttribute('aria-label', '查看内容');
      section.panels.forEach((p,i) => option(pick, String(i), p.title));
      pick.value = String(index);
      pick.addEventListener('change', () => detail(section, Number(pick.value)));
      form.append(pick);
    }
    if (section.key === '/support?section=feedback' && section.can_handle_feedback === true) {
      body.append(action('处理用户反馈',()=> { const target=origin; dialog.close(); window.prismFeedbackAdmin.open(target); }));
    }
    if (section.can_assign_roles) {
      body.append(action('分配账号角色', () => { const target=origin; dialog.close(); window.prismRoleAssignments.open(target); }));
    }
    if (section.key === '/admin/platform?section=report-templates') {
      body.append(action('管理报告模板', () => { const target = origin; dialog.close(); window.prismReportTemplates.open(target); }));
    }
    if (section.key === '/admin/platform?section=beta-codes') {
      body.append(action('管理内测码', () => { const target = origin; dialog.close(); window.prismBetaCodes.open(target); }));
    }
    if (section.key === '/enterprise?section=knowledge') {
      body.append(action('进入企业知识库', () => { const target = origin; dialog.close(); window.prismCompanyKnowledge.open(target); }));
    }
    const jumpActions = [];
    const jumpRbac = (label, tab) => {
      if (window.prismRbacCenter) jumpActions.push(action(label, () => { const target = origin; dialog.close(); window.prismRbacCenter.open(target, tab); }));
    };
    const jumpOps = (label, tab) => {
      if (window.prismParityOps) jumpActions.push(action(label, () => { const target = origin; dialog.close(); window.prismParityOps.open(target, tab); }));
    };
    if (section.key === '/admin/access?section=users') jumpRbac('进入用户与权限管理台', 'users');
    if (section.key === '/admin/access?section=roles') jumpRbac('配置角色权限树与数据范围', 'roles');
    if (section.key === '/admin/access?section=permissions') jumpRbac('打开交互式权限点字典', 'permissions');
    if (['/reviews/start', '/reviews', '/reviews/:id', '/projects/:id?tasks'].includes(section.key) && window.prismLibrary?.openTaskStatus) {
      jumpActions.push(action('查看已有审查任务', () => {
        const target = origin;
        dialog.close();
        window.prismLibrary.openTaskStatus(target);
      }));
    }
    if (section.key === '/reviews/start') jumpOps('发起云端代码审查', 'start-review');
    if (section.key === '/security') jumpOps('运行安全扫描与管理规则', 'security');
    if (section.key.startsWith('/pentests') || section.key.startsWith('/remote-pentests')) jumpOps('打开渗透测试与双人授权中心', 'pentest');
    if (section.key.startsWith('/admin/governance')) jumpOps('进入治理与提案审批台', 'approvals');
    if (section.key === '/admin/enterprise-asset-publications') jumpOps('审批企业共享资产发布', 'enterprise-publications');
    if (section.key === '/admin/operations?section=copilot-security' || section.key === '/admin/security-center') jumpOps('配置 Copilot 安全策略', 'copilot-policy');
    if (section.key.startsWith('/agents') && (window.prismRoleRights?.overview || (window.prismRoleRights?.permissions || []).includes('agent_asset:approve'))) {
      jumpOps('智能体资产发布审批', 'agent-releases');
    }
    if (jumpActions.length) {
      const jumpBar = element('div');
      jumpBar.className = 'prism-section-jumpbar';
      jumpBar.append(...jumpActions);
      body.append(jumpBar);
    }
    const panel = section.panels[index], inputs = panel.inputs ?? [];
    const controls = new Map(), needed = [], companiesById = new Map();
    const binding = [];
    for (const input of inputs) {
      const label = element('label',input.label);
      const select = input.source || input.type === 'enum';
      const control = element(select ? 'select' : 'input');
      control.name = input.name;
      control.required = Boolean(input.required || input.pathParameter);
      if (input.source) {
        option(control,'','请选择');
        if (input.source === 'managed_groups') control.disabled = true;
        else needed.push([input,control]);
      }
      else if (input.type === 'enum') for (const [k,v] of input.choices) option(control,k,v);
      else if (['page','id'].includes(input.type)) { control.inputMode = 'numeric'; control.pattern = '[0-9]+'; }
      else control.maxLength = 128;
      if (input.default != null) control.value = input.default;
      label.append(control); form.append(label); controls.set(input.name, control);
    }
    const read = element('button','读取'); read.type = 'submit'; form.append(read);
    if (section.key === '/enterprise?section=management' || section.key === '/projects/:id?members') {
      const param = section.key.startsWith('/enterprise') ? 'enterprise' : 'project';
      const control = controls.get(param);
      if (control) {
        const manage = action('组织与成员', () => {
          if (!control.value) { control.focus(); return; }
          window.prismOrgActions.open({scope,[param]:control.value,trigger:manage});
        });
        form.append(manage);
      }
    }
    const community = /^\/enterprise\?section=(chat|forum|announcement|assets)$/.exec(section.key);
    if (community && controls.has('enterprise')) {
      const choose = controls.get('enterprise');
      const button = action('进入' + section.title, () => {
        if (!choose.value) { choose.focus(); return; }
        window.prismAccountCommunity.open({section:community[1],enterprise:choose.value,
          companyName:choose.selectedOptions[0].text,scope,trigger:button});
      });
      form.append(button);
    }
    const out = element('div'); out.className = 'sections-table'; out.tabIndex = 0;
    out.setAttribute('aria-label',panel.title);
    body.append(form,out);
    let flight = 0, groupLoad = 0;
    const companyControl = controls.get('enterprise');
    const groupControl = inputs.some(i => i.source === 'managed_groups') ? controls.get('group') : null;
    function parametersChanged() {
      flight++;
      out.replaceChildren();
      out.removeAttribute('aria-busy');
      status.textContent = '';
    }
    form.addEventListener('input', parametersChanged);
    form.addEventListener('change', parametersChanged);
    async function refreshGroups() {
      const token = ++groupLoad;
      const company = companiesById.get(companyControl.value);
      groupControl.replaceChildren(new Option('请选择',''));
      groupControl.disabled = true;
      read.disabled = true;
      if (!company) return;
      try {
        const groups = await managedGroups(company);
        if (!current(id) || token !== groupLoad || companyControl.value !== String(company.id)) return;
        groups.forEach(g => option(groupControl,g.id,g.name));
        groupControl.disabled = !groups.length;
        read.disabled = !groups.length;
        if (!groups.length) status.textContent = '此企业没有可管理的小组。';
      } catch (e) {
        if (!current(id) || token !== groupLoad) return;
        status.textContent = problem(e);
        const retry = action('重新读取小组', refreshGroups);
        out.replaceChildren(retry);
      }
    }
    if (groupControl && companyControl) {
      read.disabled = true;
      companyControl.addEventListener('change', () => { void refreshGroups(); });
    }
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (read.disabled || (groupControl && !groupControl.value)) return;
      const ticket = ++flight; out.replaceChildren();
      status.textContent = '正在读取…'; out.setAttribute('aria-busy','true');
      try {
        const values = Object.fromEntries([...controls].map(([k,v]) => [k,v.value]));
        const result = await ipc('workspace_sections',{scope,request:{action:'read',key:section.key,panel:panel.index ?? index,values}});
        if (!current(id) || flight !== ticket) return;
        table(result,out); status.textContent = '';
      } catch (e) {
        if (current(id) && flight === ticket) status.textContent = problem(e);
      } finally {
        if (current(id) && flight === ticket) out.removeAttribute('aria-busy');
      }
    });
    for (const [input,control] of needed) binding.push(sourceOptions(input,control,id,companiesById));
    Promise.all(binding).then(() => {
      if (current(id) && !flight && !inputs.some(i => (i.required || i.pathParameter) && !controls.get(i.name).value)) form.requestSubmit();
    }).catch(e => { if (current(id)) { status.textContent = problem(e); body.append(action('重试',()=>detail(section,index))); } });
    heading.focus({preventScroll:true});
  }
  async function open(trigger, destination) {
    if (dialog.open) return;
    origin = trigger || document.activeElement;
    const id = reset('功能导航');
    search.value = ''; search.hidden = back.hidden = true;
    dialog.showModal(); status.textContent = '正在读取…';
    try {
      const account = await window.prismAccount.current();
      if (!current(id)) return;
      if (!account) { dialog.close(); window.prismAccount.open(origin); return; }
      scope = account.scope;
      role = String(account.role || '');
      const result = await ipc('workspace_sections',{scope,request:{action:'menu'}});
      if (current(id)) {
        menu = Array.isArray(result) ? result : (Array.isArray(result?.sections) ? result.sections : []);
        enterpriseUnavailable = !Array.isArray(result) && result.enterpriseUnavailable === true;
        if (!destination) { browse(true); return; }
        if (platformAdmin() && codeSection(destination)) {
          browse(true); status.textContent = '管理员账号仅用于管理，不进入代码审查分区。'; return;
        }
        const section = menu.find(item => item.key === destination);
        if (section) detail(section);
        else { browse(true); status.textContent = '此账号没有该分区的访问权限。'; }
      }
    } catch (e) { if (current(id)) { status.textContent = problem(e); body.append(action('重试',()=>{ dialog.close(); open(origin,destination); })); } }
  }
  search.addEventListener('input', () => browse());
  search.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (['ArrowDown', 'Enter'].includes(e.key)) {
      e.preventDefault();
      body.querySelector('button')?.[e.key === 'Enter' ? 'click' : 'focus']();
    }
  });
  body.addEventListener('keydown', e => {
    if (e.isComposing || !back.hidden) return;
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const buttons = Array.from(body.querySelectorAll('button'));
    const idx = buttons.indexOf(document.activeElement);
    if (idx === -1) return;
    e.preventDefault();
    if (e.key === 'ArrowDown') buttons[(idx + 1) % buttons.length]?.focus();
    else if (idx === 0) search.focus();
    else buttons[idx - 1]?.focus();
  });
  back.addEventListener('click', () => browse(true));
  byId('sections-close').addEventListener('click', () => dialog.close());
  byId('sections-open').addEventListener('click', e=>open(e.currentTarget));
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    revision++; scope = null; menu = []; role = '';
    body.replaceChildren(); status.textContent = ''; search.value = '';
    if (!document.querySelector('dialog[open]')) origin?.focus({preventScroll:true});
  });
  window.addEventListener('prism:account-changed', () => { if (dialog.open && scope) { revision++; dialog.close(); } });
  document.addEventListener('keydown', e => {
    if (window.prismOmnibar?.open) return;
    const blocked = window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]');
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='k' && !e.isComposing && !blocked) {
      e.preventDefault();
      if (dialog.open) return;
      if (window.prismPageHost && !window.prismPageHost.prepareSwitch('sections', { stayOnStage: true })) return;
      open(document.activeElement);
    }
  });
  window.prismSections = Object.freeze({open});
})();
