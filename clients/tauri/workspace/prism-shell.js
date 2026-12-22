(() => {
  'use strict';

  const SIDEBAR_KEY = 'prism.ux.sidebarCollapsed';
  document.body.classList.toggle('is-macos', /mac/i.test(navigator.platform || navigator.userAgent));
  const grid = document.querySelector('.workbench-grid');
  const appIdentity = document.querySelector('.bar .app-identity');
  if (!grid || !appIdentity) return;

  const icon = (code) => window.prismUX?.icon ? window.prismUX.icon(code) : document.createElement('span');

  // Header collapse/drawer toggle button (icon-only, hidden when signed out)
  const toggleBtn = document.createElement('button');
  toggleBtn.id = 'prism-sidebar-toggle';
  toggleBtn.type = 'button';
  toggleBtn.className = 'prism-icon-only';
  toggleBtn.setAttribute('aria-label', '侧栏菜单');
  toggleBtn.setAttribute('aria-controls', 'prism-nav-rail');
  toggleBtn.setAttribute('aria-expanded', 'true');
  toggleBtn.title = '展开或收起主导航侧栏';
  toggleBtn.hidden = true;
  toggleBtn.append(icon('sidebar'));
  appIdentity.insertBefore(toggleBtn, appIdentity.firstChild);

  const rail = document.createElement('aside');
  rail.id = 'prism-nav-rail';
  rail.setAttribute('aria-label', '功能主导航');
  rail.hidden = true;
  grid.prepend(rail);

  const topTabs = document.createElement('nav');
  topTabs.id = 'prism-top-tabs';
  topTabs.className = 'prism-top-tabs';
  topTabs.setAttribute('aria-label', '核心功能快速切换');
  topTabs.hidden = true;
  function buildTopTabs(rights) {
    topTabs.replaceChildren();
    const isAdmin = rights?.overview === true || rights?.role === 'admin' || rights?.role === 'super_admin';
    const specs = isAdmin
      ? [
          { key: 'butler-council', label: '小菱协同指挥台', onOpen: () => window.prismCouncil?.openStage?.() },
          { key: 'admin-panorama', label: '系统全景大屏', onOpen: b => window.prismDashboards?.openAdminCommandCenter?.(b) },
          { key: 'rbac-users', label: '用户与权限中心', onOpen: b => window.prismRbacCenter?.open?.(b, 'users') },
          { key: 'ops-approvals', label: '治理与审批中心', onOpen: b => window.prismParityOps?.open?.(b, 'approvals') },
          { key: 'admin-refunds', label: '财务复核与退款', onOpen: b => window.openPrismAdminActions?.(b, 'refunds') },
        ]
      : [
          { key: 'home', label: '审查工作台' },
          { key: 'projects', label: '云端项目列表' },
          { key: 'tasks-progress', label: '任务进度中心' },
          { key: 'reports', label: '审查报告中心' },
        ];
    for (const spec of specs) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'prism-top-tab';
      tab.dataset.navKey = spec.key;
      tab.textContent = spec.label;
      tab.addEventListener('click', () => {
        if (window.prismPageHost?.hasTrueModal?.()) return;
        const railMatch = rail.querySelector(`.prism-nav-item[data-nav-key="${spec.key}"]`);
        if (railMatch) {
          railMatch.click();
          return;
        }
        if (typeof spec.onOpen === 'function') {
          if (window.prismPageHost && !window.prismPageHost.prepareSwitch(spec.key, { stayOnStage: true })) return;
          spec.onOpen(tab);
          return;
        }
        if (spec.key === 'home') {
          window.prismPageHost?.closeAllPages?.();
          document.getElementById('role-home-link')?.click();
          return;
        }
        if (spec.key === 'tasks-progress') {
          window.prismDashboards?.openTasksProgress?.(tab);
          return;
        }
        if (window.prismPageHost && !window.prismPageHost.prepareSwitch(spec.key, { stayOnStage: true })) return;
        window.prismLibrary?.openContent?.(spec.key, tab);
      });
      topTabs.append(tab);
    }
  }
  buildTopTabs(null);
  appIdentity.insertAdjacentElement('afterend', topTabs);

  let currentRights = null;
  let renderedMenu = null;
  const narrowMedia = window.matchMedia('(max-width: 900px)');

  function isCollapsed() {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === '1';
    } catch {
      return false;
    }
  }

  function setCollapsed(val) {
    try {
      localStorage.setItem(SIDEBAR_KEY, val ? '1' : '0');
    } catch {
      /* ignore */
    }
    syncVisibility();
  }

  function syncVisibility() {
    const signed = Boolean(currentRights);
    toggleBtn.hidden = !signed;
    rail.hidden = !signed;
    topTabs.hidden = !signed;
    document.body.classList.toggle('has-prism-sidebar', signed);
    const collapsed = signed && !narrowMedia.matches && isCollapsed();
    document.body.classList.toggle('prism-sidebar-collapsed', collapsed);
    if (!signed) {
      toggleBtn.setAttribute('aria-expanded', 'false');
      rail.classList.remove('is-drawer-open');
      return;
    }
    if (narrowMedia.matches) {
      const open = rail.classList.contains('is-drawer-open');
      toggleBtn.setAttribute('aria-expanded', String(open));
    } else {
      toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    }
  }

  toggleBtn.addEventListener('click', () => {
    if (narrowMedia.matches) {
      const open = rail.classList.toggle('is-drawer-open');
      syncVisibility();
      if (open) rail.querySelector('button')?.focus();
    } else {
      setCollapsed(!isCollapsed());
    }
  });

  narrowMedia.addEventListener('change', () => {
    const wasInside = rail.contains(document.activeElement);
    rail.classList.remove('is-drawer-open');
    syncVisibility();
    if (wasInside && !rail.getClientRects().length) toggleBtn.focus();
  });

  function closeDrawerIfNarrow() {
    if (narrowMedia.matches && rail.classList.contains('is-drawer-open')) {
      rail.classList.remove('is-drawer-open');
      syncVisibility();
      return true;
    }
    return false;
  }

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing && closeDrawerIfNarrow()) {
      event.preventDefault();
      toggleBtn.focus();
    }
  });
  document.addEventListener('pointerdown', event => {
    if (!rail.contains(event.target) && !toggleBtn.contains(event.target)) closeDrawerIfNarrow();
  });
  rail.addEventListener('focusout', event => {
    if (event.relatedTarget && !rail.contains(event.relatedTarget)) closeDrawerIfNarrow();
  });

  function navItem(label, glyphCode, action, opts = '') {
    const cfg = typeof opts === 'string' ? { badge: opts } : (opts || {});
    const { badge: badgeText = '', navKey = '', stayOnStage = true, skipSwitch = false } = cfg;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'prism-nav-item';
    if (navKey) b.dataset.navKey = navKey;
    b.append(icon(glyphCode));
    const span = document.createElement('span');
    span.textContent = label;
    b.append(span);
    if (badgeText) {
      const badge = document.createElement('span');
      badge.className = 'prism-nav-badge';
      badge.textContent = badgeText;
      b.append(badge);
    }
    b.addEventListener('click', () => {
      if (window.prismPageHost?.hasTrueModal?.()) return;
      if (navKey && window.prismPageHost && !skipSwitch) {
        const ok = stayOnStage
          ? window.prismPageHost.prepareSwitch(navKey, { stayOnStage: true })
          : window.prismPageHost.closeAllPages();
        if (!ok) return;
      }
      const trigger = closeDrawerIfNarrow() ? toggleBtn : b;
      trigger.focus({preventScroll: true});
      action(trigger);
    });
    return b;
  }

  const COLLAPSED_GROUPS_KEY = 'prism.ux.collapsedNavGroups';
  function readCollapsedGroups() {
    try {
      const raw = localStorage.getItem(COLLAPSED_GROUPS_KEY);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch { return new Set(); }
  }
  function saveCollapsedGroups(set) {
    try { localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...set])); } catch { /* ignore */ }
  }
  function navGroup(title, items) {
    if (!items.length) return null;
    const sec = document.createElement('section');
    sec.className = 'prism-nav-group';
    const collapsed = readCollapsedGroups();
    if (collapsed.has(title)) sec.classList.add('is-collapsed');
    const heading = document.createElement('button');
    heading.type = 'button';
    heading.className = 'prism-nav-group-title';
    heading.setAttribute('aria-expanded', String(!collapsed.has(title)));
    const labelSpan = document.createElement('span');
    labelSpan.textContent = title;
    const caret = document.createElement('span');
    caret.textContent = collapsed.has(title) ? '▸' : '▾';
    heading.append(labelSpan, caret);
    heading.addEventListener('click', () => {
      const nowCollapsed = sec.classList.toggle('is-collapsed');
      heading.setAttribute('aria-expanded', String(!nowCollapsed));
      caret.textContent = nowCollapsed ? '▸' : '▾';
      const next = readCollapsedGroups();
      if (nowCollapsed) next.add(title); else next.delete(title);
      saveCollapsedGroups(next);
    });
    sec.append(heading, ...items);
    return sec;
  }

  const spaceDialog = document.createElement('dialog');
  spaceDialog.className = 'app-sheet prism-space-dialog';
  spaceDialog.setAttribute('aria-labelledby', 'prism-space-title');
  spaceDialog.innerHTML = '<header><h2 id="prism-space-title">切换空间</h2><button type="button" data-close>关闭</button></header><div data-options></div>';
  document.body.append(spaceDialog);
  const options = spaceDialog.querySelector('[data-options]');
  spaceDialog.querySelector('[data-close]').onclick = () => spaceDialog.close();
  let spaceOrigin = null;
  spaceDialog.addEventListener('close', () => {
    const origin = spaceOrigin;
    spaceOrigin = null;
    const focused = document.activeElement;
    // A queued native close event can arrive after the user has focused a home control.
    if (origin?.isConnected && !document.querySelector('dialog[open]')
        && (focused === document.body || spaceDialog.contains(focused) || focused === toggleBtn || rail.contains(focused))) {
      origin.focus({preventScroll:true});
    }
  });

  function chooseSpace(trigger) {
    if (!currentRights || (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]'))) return;
    const scope = currentRights.scope;
    spaceOrigin = closeDrawerIfNarrow() ? toggleBtn : trigger;
    const enterprise = currentRights.enterprise_member === true;
    const active = window.prismEnterpriseHome?.isEnterprise() || (enterprise && window.prismUX?.getSpace?.() === 'enterprise') ? 'enterprise' : 'personal';
    options.replaceChildren();
    for (const [key, name] of [['personal', '个人空间'], ['enterprise', '企业空间']]) {
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.textContent = name;
      choice.setAttribute('aria-pressed', String(active === key));
      choice.onclick = () => {
        if (scope !== currentRights?.scope || scope !== window.prismAccount?.scope?.()) { spaceDialog.close(); return; }
        spaceDialog.close();
        if (key === 'enterprise' && currentRights.enterprise_member !== true) {
          window.prismEnterprises?.open?.(spaceOrigin);
          return;
        }
        if (key === 'personal' && window.prismEnterpriseHome?.isEnterprise() && !currentRights.enterprise_member) {
          window.dispatchEvent(new CustomEvent('prism:space-changed', {detail:'personal'}));
        } else {
          window.prismUX?.setSpace?.(key);
        }
        if (spaceOrigin !== toggleBtn) spaceOrigin = rail.querySelector('[data-space-button]');
      };
      options.append(choice);
    }
    spaceDialog.showModal();
    options.querySelector('[aria-pressed=true]')?.focus();
  }

  function renderRail() {
    const fallbackIdRole = window.prismAccount?.identity?.()?.role || '';
    const nextMenu = currentRights
      ? JSON.stringify([window.prismUX?.getSpace?.(), currentRights, window.prismEnterpriseHome?.selected(), window.prismEnterpriseHome?.isEnterprise()])
      : `anon:${fallbackIdRole}`;
    if (nextMenu === renderedMenu) return;
    renderedMenu = nextMenu;
    if (spaceDialog.open) spaceDialog.close();
    const oldFocus = rail.contains(document.activeElement) ? document.activeElement : null;
    const oldLabel = oldFocus?.getAttribute('aria-label') || oldFocus?.textContent;
    rail.replaceChildren();
    if (!currentRights) {
      const idRole = window.prismAccount?.identity?.()?.role;
      const fallbackAdmin = idRole === 'admin' || idRole === 'super_admin';
      document.body.classList.toggle('prism-role-admin', fallbackAdmin);
      document.body.classList.toggle('prism-role-member', Boolean(idRole) && !fallbackAdmin);
      if (fallbackAdmin) {
        buildTopTabs({ role: idRole, overview: true });
        if (!document.body.classList.contains('prism-page-active')) {
          window.prismCouncil?.openStage?.();
        }
      } else {
        window.prismCouncil?.hideStage?.();
        buildTopTabs(null);
      }
      syncVisibility();
      return;
    }
    const r = currentRights;
    const sections = new Set(r.sections || []);
    const perms = new Set(r.permissions || []);
    const isAdmin = r.overview === true;
    // 管理员账号只保留管理面；代码/审查入口在原生导航中同样隔离。
    const platformAdmin = isAdmin || r.role === 'admin' || r.role === 'super_admin';
    document.body.classList.toggle('prism-role-admin', platformAdmin);
    document.body.classList.toggle('prism-role-member', !platformAdmin);
    try {
      const prevSnap = JSON.parse(localStorage.getItem('prism.tray.snapshot') || '{}');
        localStorage.setItem('prism.tray.snapshot', JSON.stringify({
        ...prevSnap,
        role: r.role || prevSnap.role || 'user',
        displayName: window.prismAccount?.identity?.()?.display_name || prevSnap.displayName || '',
        updatedAt: Date.now(),
      }));
    } catch { /* ignore */ }
    if (!platformAdmin && window.__TAURI__?.core?.invoke) {
      void window.__TAURI__.core.invoke('workspace_recent_workspaces').then((items) => {
        if (!Array.isArray(items)) return;
        try {
          const prevSnap = JSON.parse(localStorage.getItem('prism.tray.snapshot') || '{}');
          localStorage.setItem('prism.tray.snapshot', JSON.stringify({
            ...prevSnap,
            recentWorkspaces: items.slice(0, 6),
          }));
        } catch { /* ignore */ }
      }).catch(() => {});
    }
    const platformOwner = r.finance === true;
    const hasPerm = (code) => isAdmin || perms.has(code);
    const space = window.prismUX?.getSpace?.() || 'personal';
    // 管理壳不进入企业空间；企业操作必须使用企业成员账号。
    const inEnterprise = !platformAdmin && (window.prismEnterpriseHome?.isEnterprise() || (space === 'enterprise' && r.enterprise_member === true));

    // 1. Personal / Enterprise Workspace Switcher (1:1 with Web AppSidebar.vue)
    const switcher = document.createElement('button');
    switcher.hidden = platformAdmin;
    switcher.type = 'button';
    switcher.className = 'prism-space-button';
    switcher.dataset.spaceButton = '';
    switcher.setAttribute('aria-label', '切换空间，当前为' + (inEnterprise ? '企业空间' : '个人空间'));
    switcher.setAttribute('aria-haspopup', 'dialog');
    switcher.append(icon(inEnterprise ? 'enterprise' : 'user'),document.createTextNode(inEnterprise ? '企业空间' : '个人空间'), icon('chevron-right'));
    switcher.onclick = () => chooseSpace(switcher);
    rail.append(switcher);

    // 2. Quick Command Palette Search (⌘K)
    const cmdBtn = document.createElement('button');
    cmdBtn.type = 'button';
    cmdBtn.className = 'prism-nav-cmd';
    const cmdLeft = document.createElement('span');
    cmdLeft.append(icon('search'), document.createTextNode('搜索全部分区'));
    const kbd = document.createElement('kbd');
    kbd.setAttribute('aria-hidden', 'true');
    kbd.textContent = '⌘K';
    cmdBtn.append(cmdLeft, kbd);
    cmdBtn.addEventListener('click', () => {
      if (window.prismPageHost && !window.prismPageHost.prepareSwitch('sections', { stayOnStage: true })) return;
      const trigger = closeDrawerIfNarrow() ? toggleBtn : cmdBtn;
      window.prismSections?.open?.(trigger);
    });
    rail.append(cmdBtn);

    let deferredPersonalGroup = null;

    if (inEnterprise) {
      const selected = window.prismEnterpriseHome?.selected();
      const companyLink = (label, glyph, action, navKey) => {
        const item = navItem(label, glyph, b => window.prismEnterpriseHome.open(action, b), { navKey });
        item.disabled = !selected || (action !== 'overview' && selected.status !== 'active');
        return item;
      };
      const entItems = [
        navItem('审查工作台', 'layers', () => {
          if (window.prismRoleHome?.preferHome) {
            window.prismRoleHome.preferHome();
          } else {
            const homeLink = document.getElementById('role-home-link');
            if (homeLink && !document.body.classList.contains('on-role-home')) homeLink.click();
            else document.getElementById('role-home-title')?.focus({ preventScroll: true });
          }
        }, { navKey: 'home', stayOnStage: false }),
        ...(platformAdmin ? [] : [navItem('本地源码审查', 'code', b => {
          window.prismDashboards?.openLocalReviewHub?.(b);
        }, { navKey: 'local', stayOnStage: true })]),
        companyLink('企业空间总览', 'enterprise', 'overview', 'ent-overview'),
        companyLink(['owner','admin'].includes(selected?.role) ? '组织与成员管理' : '企业组织', 'user', 'organization', 'ent-org'),
        companyLink('企业知识库', 'book', 'knowledge', 'ent-knowledge'),
        companyLink('企业公告栏', 'report', 'announcement', 'ent-announcement'),
        companyLink('企业内部论坛', 'chat', 'forum', 'ent-forum'),
        companyLink('企业协作会话', 'sparkles', 'chat', 'ent-chat'),
        ...(['owner', 'admin'].includes(selected?.role)
          ? [navItem('企业小菱协同群', 'chat', () => window.prismCouncil?.openStage?.(), { navKey: 'butler-council', stayOnStage: false })]
          : []),
        navItem('企业与小组用量', 'wallet', b => window.prismDashboards?.openTokenUsage?.(b, { preferEnterprise: true }), { navKey: 'token-usage' }),
      ];
      const g = navGroup('企业空间导航', entItems);
      if (g) rail.append(g);
    } else {
      // Personal Space Groups (1:1 with Web AppSidebar.vue)
      const coreItems = platformAdmin ? [] : [
        navItem('审查工作台', 'layers', () => {
          if (window.prismRoleHome?.preferHome) {
            window.prismRoleHome.preferHome();
          } else {
            const homeLink = document.getElementById('role-home-link');
            if (homeLink && !document.body.classList.contains('on-role-home')) homeLink.click();
            else document.getElementById('role-home-title')?.focus({ preventScroll: true });
          }
        }, { navKey: 'home', stayOnStage: false }),
        navItem('本地源码审查', 'code', b => {
          window.prismDashboards?.openLocalReviewHub?.(b);
        }, { navKey: 'local', stayOnStage: true }),
      ];
      if (sections.has('projects')) {
        coreItems.push(navItem('云端项目列表', 'folder', b => window.prismLibrary?.openContent?.('projects', b), { navKey: 'projects' }));
      }
      if (hasPerm('review:start') && (window.prismQualityReview || window.prismParityOps)) {
        coreItems.push(navItem('发起云端审查', 'sparkles', b => {
          if (window.prismQualityReview?.open) window.prismQualityReview.open(b);
          else window.prismParityOps.open(b, 'start-review');
        }, { navKey: 'ops-start-review', skipSwitch: true }));
      }
      if (sections.has('tasks')) {
        coreItems.push(navItem('云端审查任务', 'tasks', b => window.prismLibrary?.openContent?.('tasks', b), { navKey: 'tasks' }));
      }
      coreItems.push(navItem('任务进度中心', 'tasks', b => window.prismDashboards?.openTasksProgress?.(b), { navKey: 'tasks-progress' }));
      if (sections.has('reports')) {
        coreItems.push(navItem('审查报告中心', 'report', b => window.prismLibrary?.openContent?.('reports', b), { navKey: 'reports' }));
      }
      if (sections.has('issues')) {
        coreItems.push(navItem('缺陷与问题追踪', 'alert', b => window.prismIssueActions?.open?.(b), { navKey: 'issues' }));
      }
      if (platformAdmin) coreItems.length = 0;
      const gCore = navGroup('代码与审查', coreItems);
      if (gCore) rail.append(gCore);

      const secAgentItems = [];
      if (hasPerm('security:view') && window.prismParityOps) {
        secAgentItems.push(navItem('安全态势与规则库', 'shield', b => window.prismParityOps.open(b, 'security'), { navKey: 'ops-security' }));
      }
      if (r.agent_studio === true) {
        secAgentItems.push(navItem('智能体工坊', 'sparkles', b => window.prismSections?.open?.(b, '/agents?section=studio'), { navKey: 'agent-studio' }));
      }
      secAgentItems.push(
        navItem('个人知识库', 'book', b => window.prismKnowledge?.open?.(b), { navKey: 'knowledge' }),
        navItem('共享资产市场', 'grid', b => window.prismCatalog?.open?.(b), { navKey: 'catalog' }),
      );
      const gSec = navGroup('安全与智能体', secAgentItems);
      if (gSec && !platformAdmin) rail.append(gSec);

      const personalItems = [];
      if (!platformAdmin && r.enterprise_member === false && sections.has('forum')) {
        personalItems.push(navItem('开发者社区论坛', 'chat', b => window.prismLibrary?.openContent?.('forum', b), { navKey: 'forum' }));
      }
      personalItems.push(
        navItem('我的 Token 用量', 'layers', b => window.prismDashboards?.openTokenUsage?.(b), { navKey: 'token-usage' }),
        navItem('钱包与积分账单', 'wallet', b => window.prismAccountWallet?.open?.(b), { navKey: 'wallet' }),
      );
      if (sections.has('tickets')) {
        personalItems.push(navItem('技术支持工单', 'tasks', b => window.prismLibrary?.openContent?.('tickets', b), { navKey: 'tickets' }));
      }
      if (r.audit === true) {
        personalItems.push(navItem('操作审计日志', 'history', b => window.prismRecords?.open?.('audit', b), { navKey: 'audit' }));
      }
      const gPersonal = navGroup('社区与账户', personalItems);
      // 管理员：管理分组在前（总览→权限→治理→运行→钱），社区与账户放最后。
      if (gPersonal && !isAdmin) rail.append(gPersonal);
      deferredPersonalGroup = isAdmin ? gPersonal : null;
    }

    // 3. Admin Navigation Groups — 按用户问题域分组（总览 / 权限 / 治理 / 运行 / 钱）
    if (isAdmin) {
      const overviewItems = [
        navItem('小菱协同指挥台', 'chat', () => window.prismCouncil?.openStage?.(), { navKey: 'butler-council', stayOnStage: false }),
        navItem('系统全景大屏', 'grid', b => window.prismDashboards?.openAdminCommandCenter?.(b), { navKey: 'admin-panorama' }),
      ];
      const peopleItems = [
        navItem('用户与权限中心', 'shield', b =>
          window.prismRbacCenter ? window.prismRbacCenter.open(b, 'users') : window.prismSections?.open?.(b, '/admin/access?section=users'),
        { navKey: 'rbac-users' }),
        navItem('角色与权限树配置', 'key', b =>
          window.prismRbacCenter ? window.prismRbacCenter.open(b, 'roles') : window.prismSections?.open?.(b, '/admin/access?section=roles'),
        { navKey: 'rbac-roles' }),
        navItem('权限点字典', 'layers', b =>
          window.prismRbacCenter ? window.prismRbacCenter.open(b, 'permissions') : window.prismSections?.open?.(b, '/admin/access?section=permissions'),
        { navKey: 'rbac-permissions' }),
      ];
      const governanceItems = [
        navItem('治理与审批中心', 'tasks', b =>
          window.prismParityOps ? window.prismParityOps.open(b, 'approvals') : window.prismSections?.open?.(b, '/admin/governance?section=approvals'),
        { navKey: 'ops-approvals' }),
      ];
      if (hasPerm('agent_asset:approve') && window.prismParityOps) {
        governanceItems.push(navItem('Agent 资产审批', 'sparkles', b => window.prismParityOps?.open?.(b, 'agent-releases'), { navKey: 'ops-agent-releases' }));
      }
      if (platformOwner && window.prismParityOps) {
        governanceItems.push(navItem('企业资产发布审批', 'enterprise', b => window.prismParityOps?.open?.(b, 'enterprise-publications'), { navKey: 'ops-enterprise-publications' }));
      }
      if (r.report_templates) governanceItems.push(navItem('报告模板', 'report', b => window.prismReportTemplates?.open?.(b), { navKey: 'templates' }));

      const opsItems = [
        navItem('运行态势与审计', 'history', b => window.prismSections?.open?.(b, '/admin/operations?section=overview'), { navKey: 'ops-overview' }),
      ];
      if (platformOwner) {
        opsItems.push(navItem('7×24 自动运维', 'sparkles', b => window.prismDashboards?.openAdminCommandCenter?.(b, { focusAutoLoop: true }), { badge: 'AutoLoop', navKey: 'admin-autoloop' }));
        if (window.prismParityOps) opsItems.push(navItem('Copilot 安全策略', 'shield', b => window.prismParityOps?.open?.(b, 'copilot-policy'), { navKey: 'ops-copilot-policy' }));
      }
      opsItems.push(navItem('工单与反馈处理', 'chat', b => window.openPrismAdminActions?.(b, 'tickets'), { navKey: 'admin-tickets' }));

      const moneyItems = [];
      if (r.refund_review) moneyItems.push(navItem('财务复核与退款', 'wallet', b => window.openPrismAdminActions?.(b, 'refunds'), { navKey: 'admin-refunds' }));
      if (window.prismRateGovernance) moneyItems.push(navItem('模型费率目录', 'settings', b => window.prismRateGovernance?.open?.(b), { navKey: 'rates' }));
      if (platformOwner) {
        moneyItems.push(navItem('钱包人工充值', 'plus', b => window.prismWalletAdmin?.open?.(b), { badge: '直充', navKey: 'wallet-admin' }));
        if (window.prismFinance) moneyItems.push(navItem('计费与退款流水', 'wallet', b => window.prismFinance.open(b), { navKey: 'finance' }));
      }
      for (const [title, items] of [
        ['总览与协同', overviewItems],
        ['用户与权限', peopleItems],
        ['治理与审批', governanceItems],
        ['运行与安全', opsItems],
        ['钱与账', moneyItems],
      ]) {
        const g = navGroup(title, items);
        if (g) rail.append(g);
      }
      if (deferredPersonalGroup) rail.append(deferredPersonalGroup);
    }

    syncVisibility();
    buildTopTabs(currentRights);
    syncActiveNav();
    if (platformAdmin && !document.body.classList.contains('prism-page-active')) {
      window.prismCouncil?.openStage?.();
    }
    if (oldFocus) {
      const equivalent = [...rail.querySelectorAll('button:not(:disabled)')].find(b =>
        (b.getAttribute('aria-label') || b.textContent) === oldLabel);
      (equivalent || toggleBtn).focus({ preventScroll: true });
    }
  }

  function syncActiveNav() {
    const pageActive = document.body.classList.contains('prism-page-active');
    const activePageKey = pageActive ? window.prismPageHost?.currentNavKey?.() : null;
    const adminStage = document.getElementById('prism-admin-stage');
    const onAdminStage = !pageActive && Boolean(adminStage && !adminStage.hidden);
    const onRoleHome = !pageActive && !onAdminStage && document.body.classList.contains('on-role-home');
    const onLocalWorkspace = !pageActive && !onAdminStage && !onRoleHome && document.body.classList.contains('has-role-account');
    for (const b of [
      ...rail.querySelectorAll('.prism-nav-item[data-nav-key]'),
      ...topTabs.querySelectorAll('.prism-top-tab[data-nav-key]'),
    ]) {
      const k = b.dataset.navKey;
      const active = pageActive
        ? k === activePageKey
        : (onAdminStage ? k === 'butler-council' : (onRoleHome ? k === 'home' : (onLocalWorkspace && k === 'local')));
      if (active) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
  }
  const adminStageSyncTarget = document.getElementById('prism-admin-stage');
  if (adminStageSyncTarget) {
    new MutationObserver(syncActiveNav).observe(adminStageSyncTarget, {
      attributes: true,
      attributeFilter: ['hidden'],
    });
  }

  // Local Project Quick Switcher inside #project-rail (Local <-> Local & Local -> Cloud Projects)
  const projectTree = document.querySelector('#project-rail .project-tree');
  const projectHeading = projectTree?.querySelector('h2');
  let cloudSwitchBtn = null;
  if (projectTree && projectHeading) {
    const switcherBar = document.createElement('div');
    switcherBar.id = 'prism-local-switcher';
    switcherBar.className = 'prism-local-switcher';

    const switchLocalBtn = document.createElement('button');
    switchLocalBtn.type = 'button';
    switchLocalBtn.className = 'prism-local-switch-btn';
    switchLocalBtn.append(icon('folder'), document.createTextNode('换目录'));
    switchLocalBtn.title = '切换本地项目目录';
    switchLocalBtn.addEventListener('click', () => {
      if (window.prismPageHost?.hasTrueModal?.()) return;
      if (window.prismLocalWorkspace?.choose) void window.prismLocalWorkspace.choose();
      else document.getElementById('choose')?.click();
    });

    cloudSwitchBtn = document.createElement('button');
    cloudSwitchBtn.type = 'button';
    cloudSwitchBtn.className = 'prism-local-switch-btn';
    cloudSwitchBtn.hidden = true;
    cloudSwitchBtn.append(icon('cloud'), document.createTextNode('云项目'));
    cloudSwitchBtn.title = '查看云端项目列表';
    cloudSwitchBtn.addEventListener('click', () => {
      if (window.prismPageHost && !window.prismPageHost.prepareSwitch('projects', { stayOnStage: true })) return;
      window.prismLibrary?.openContent?.('projects', cloudSwitchBtn);
    });

    const hubBtn = document.createElement('button');
    hubBtn.type = 'button';
    hubBtn.className = switchLocalBtn?.className || 'prism-local-switch-btn';
    hubBtn.textContent = '引导页';
    hubBtn.title = '打开本地源码引导页';
    hubBtn.addEventListener('click', () => window.prismDashboards?.openLocalReviewHub?.(hubBtn));
    switcherBar.append(hubBtn, switchLocalBtn, cloudSwitchBtn);
    projectHeading.insertAdjacentElement('afterend', switcherBar);
  }

  function syncLocalSwitcher() {
    if (!cloudSwitchBtn) return;
    const sections = new Set(currentRights?.sections || []);
    cloudSwitchBtn.hidden = !(currentRights && sections.has('projects'));
  }

  window.addEventListener('prism:page-changed', () => {
    if (document.body.classList.contains('prism-page-active')) {
      window.prismCouncil?.hideStage?.();
    } else if (document.body.classList.contains('prism-role-admin')) {
      const ws = document.getElementById('workspace');
      const adminStage = document.getElementById('prism-admin-stage');
      if ((!ws || ws.hidden) && adminStage?.hidden) {
        window.prismCouncil?.openStage?.();
      }
    }
    syncActiveNav();
    // 切页后把侧栏定位到当前项，没有当前项时回到顶部；否则上一页的侧栏滚动位置会残留，
    // 用户会找不到「切换空间 / 搜索全部分区」等顶部入口（真机复核发现）。
    const currentNav = rail.querySelector('.prism-nav-item[aria-current="page"]');
    if (currentNav) currentNav.scrollIntoView({ block: 'nearest' });
    else rail.scrollTop = 0;
  });

  new MutationObserver(() => {
    syncActiveNav();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  window.addEventListener('prism:role-rights', (e) => {
    if (e.detail && e.detail.scope !== window.prismAccount?.scope?.()) return;
    currentRights = e.detail || null;
    renderRail();
    syncLocalSwitcher();
  });

  window.addEventListener('prism:enterprise-context-changed', renderRail);

  window.addEventListener('prism:space-changed', () => {
    window.prismPageHost?.closeAllPages?.();
    if (currentRights) renderRail();
    syncLocalSwitcher();
  });

  window.addEventListener('prism:account-changed', () => {
    if (currentRights?.scope !== window.prismAccount?.scope?.()) {
      currentRights = null;
      renderRail();
      syncLocalSwitcher();
    }
  });

  if (window.prismRoleRights && window.prismRoleRights.scope === window.prismAccount?.scope?.()) {
    currentRights = window.prismRoleRights;
    renderRail();
    syncLocalSwitcher();
  }

  const SKIPPED_UPDATE_KEY = 'prism.ux.skippedUpdate';
  function renderUpdateBanner(info) {
    const existing = document.getElementById('prism-update-banner');
    if (existing) existing.remove();
    if (!info?.update_available || !info.latest) return;
    try {
      if (localStorage.getItem(SKIPPED_UPDATE_KEY) === info.latest) return;
    } catch { /* ignore */ }
    const header = document.querySelector('header.bar');
    if (!header) return;
    const banner = document.createElement('div');
    banner.id = 'prism-update-banner';
    banner.className = 'prism-update-banner';
    banner.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = `发现 Prism 桌面客户端新版本 v${info.latest}（当前 v${info.current}）`;
    const actions = document.createElement('div');
    actions.className = 'prism-update-banner-actions';
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'primary';
    dlBtn.textContent = '前往下载新版';
    dlBtn.addEventListener('click', () => {
      void window.__TAURI__?.core?.invoke?.('workspace_open_url', { url: 'https://www.lijiadong.cn/download' });
    });
    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.textContent = '本版不再提醒';
    skipBtn.addEventListener('click', () => {
      try { localStorage.setItem(SKIPPED_UPDATE_KEY, info.latest); } catch { /* ignore */ }
      banner.remove();
    });
    actions.append(dlBtn, skipBtn);
    banner.append(text, actions);
    header.insertAdjacentElement('afterend', banner);
  }

  function applyClientVersion(ver) {
    const clean = String(ver || '').trim();
    if (!clean) return;
    window.__PRISM_CLIENT_VERSION__ = clean;
    const verEl = document.getElementById('prism-client-version');
    if (verEl) verEl.textContent = clean;
    try {
      const raw = localStorage.getItem('prism.tray.snapshot');
      const snap = raw ? JSON.parse(raw) : {};
      if (snap && typeof snap === 'object' && snap.clientVersion !== clean) {
        snap.clientVersion = clean;
        localStorage.setItem('prism.tray.snapshot', JSON.stringify(snap));
      }
    } catch { /* ignore */ }
  }

  async function checkForUpdate(manual = false) {
    try {
      const info = await window.__TAURI__?.core?.invoke?.('workspace_update_check');
      if (info?.current) applyClientVersion(info.current);
      const statusEl = document.getElementById('workspace-resume-status');
      if (info?.update_available && info.latest) {
        if (manual) {
          try { localStorage.removeItem(SKIPPED_UPDATE_KEY); } catch { /* ignore */ }
        }
        renderUpdateBanner(info);
        if (statusEl && manual) statusEl.textContent = `发现新版本 v${info.latest}，顶部已显示下载引导条。`;
      } else if (manual) {
        const msg = `当前 v${info?.current || window.__PRISM_CLIENT_VERSION__ || '0.27.89'} 已是最新版本。`;
        if (statusEl) statusEl.textContent = msg;
        window.prismUX?.toast?.(msg);
      }
    } catch {
      if (manual) window.prismUX?.toast?.('暂时无法连接更新清单，请稍后重试。');
    }
  }

  document.getElementById('manual-check-update')?.addEventListener('click', () => void checkForUpdate(true));

  // Header theme quick cycle (#theme-cycle-btn)
  const themeCycleBtn = document.getElementById('theme-cycle-btn');
  function syncThemeCycleLabel() {
    if (!themeCycleBtn || !window.prismUX?.getThemeLabel) return;
    const label = window.prismUX.getThemeLabel();
    themeCycleBtn.textContent = label;
    themeCycleBtn.setAttribute('aria-label', `切换外观模式（当前：${label}）`);
  }
  if (themeCycleBtn) {
    syncThemeCycleLabel();
    themeCycleBtn.addEventListener('click', () => {
      window.prismUX?.cycleTheme?.();
      syncThemeCycleLabel();
    });
    window.addEventListener('prism:ux-prefs-changed', syncThemeCycleLabel);
  }

  // Shortcuts cheatsheet dialog (#prism-shortcuts-dialog)
  const shortcutsDialog = document.getElementById('prism-shortcuts-dialog');
  const shortcutsClose = document.getElementById('prism-shortcuts-close');
  function openShortcutsModal() {
    if (!shortcutsDialog || shortcutsDialog.open) return;
    if (window.prismPageHost?.hasTrueModal?.()) return;
    shortcutsDialog.showModal();
  }
  shortcutsClose?.addEventListener('click', () => shortcutsDialog?.close());

  // Network offline / reconnect banner
  function syncNetworkBanner() {
    const existing = document.getElementById('prism-network-banner');
    if (navigator.onLine !== false) {
      if (existing) {
        existing.remove();
        window.prismUX?.toast?.('网络已恢复连接', { tone: 'success' });
        window.dispatchEvent(new Event('prism:network-reconnected'));
      }
      return;
    }
    if (existing) return;
    const header = document.querySelector('header.bar');
    if (!header) return;
    const bar = document.createElement('div');
    bar.id = 'prism-network-banner';
    bar.className = 'prism-network-banner';
    bar.setAttribute('role', 'status');
    const msg = document.createElement('span');
    msg.textContent = '当前网络连接已断开，本地文件浏览仍可用；恢复网络后将自动重连。';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = '立即重连';
    retry.addEventListener('click', () => {
      if (navigator.onLine !== false) {
        syncNetworkBanner();
        window.dispatchEvent(new Event('prism:network-reconnected'));
      } else {
        window.prismUX?.toast?.('当前仍处于离线状态，请检查网络连接', 'warn');
      }
    });
    bar.append(msg, retry);
    header.insertAdjacentElement('afterend', bar);
  }
  window.addEventListener('offline', syncNetworkBanner);
  window.addEventListener('online', syncNetworkBanner);
  if (navigator.onLine === false) syncNetworkBanner();

  // Global macOS keyboard shortcuts (⌘\, ⌘J, ⌘O, ⌘P, ⇧⌘T, ⇧⌘Z, ⌥Z, ⌘+/-/0, F8, ⌘., ⌘,, ⌘/, ?)
  document.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const tag = document.activeElement?.tagName;
    const inEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
    const mod = e.metaKey || e.ctrlKey;

    if ((mod && e.key === '.') || (!mod && !e.altKey && e.key === 'Escape' && !document.querySelector('dialog[open]'))) {
      if (window.prismCodingAgent?.isRunning?.()) {
        e.preventDefault();
        window.prismCodingAgent.stop();
        return;
      }
      const stopBtn = document.getElementById('assistant-chat-stop');
      if (stopBtn && !stopBtn.hidden) {
        e.preventDefault();
        stopBtn.click();
        return;
      }
    }

    if (e.altKey && !mod && !e.shiftKey && e.key.toLowerCase() === 'z' && !inEditable) {
      e.preventDefault();
      window.prismLocalWorkspace?.toggleWrap?.();
      return;
    }

    if (window.prismPageHost?.hasTrueModal?.()) return;

    if (!mod && !e.shiftKey && !e.altKey && e.key === 'F8' && !inEditable) {
      e.preventDefault();
      window.prismLocalWorkspace?.stepFinding?.(1);
      return;
    }
    if (!mod && e.shiftKey && !e.altKey && e.key === 'F8' && !inEditable) {
      e.preventDefault();
      window.prismLocalWorkspace?.stepFinding?.(-1);
      return;
    }

    if (!mod && !e.shiftKey && (e.key === '?' || (e.key === '/' && e.shiftKey)) && !inEditable) {
      e.preventDefault();
      openShortcutsModal();
      return;
    }
    if (!mod || e.altKey) return;
    const key = e.key.toLowerCase();
    if (e.shiftKey) {
      if (key === 't') {
        e.preventDefault();
        window.prismLocalWorkspace?.reopenClosedTab?.();
      } else if (key === 'z' && !inEditable) {
        e.preventDefault();
        window.prismLocalWorkspace?.toggleZenMode?.();
      }
      return;
    }
    if (key === '\\') {
      e.preventDefault();
      if (currentRights) toggleBtn.click();
    } else if (key === 'j') {
      e.preventDefault();
      const chatBtn = document.getElementById('workspace-chat');
      const closeChat = document.getElementById('close-assistant-chat');
      const panel = document.getElementById('assistant-chat-panel');
      if (panel && !panel.hidden && closeChat) closeChat.click();
      else chatBtn?.click();
    } else if (key === 'o' && !inEditable) {
      e.preventDefault();
      if (currentRights && currentRights.overview !== true) document.getElementById('choose')?.click();
    } else if (key === 'p') {
      e.preventDefault();
      if (window.prismLocalWorkspace?.openQuickOpen) {
        void window.prismLocalWorkspace.openQuickOpen();
      } else {
        const filterInput = document.getElementById('entries-filter');
        if (filterInput && !filterInput.hidden) {
          window.prismPageHost?.closeAllPages?.();
          filterInput.focus();
          filterInput.select();
        }
      }
    } else if (key === '=' || key === '+') {
      e.preventDefault();
      window.prismLocalWorkspace?.adjustCodeZoom?.(1);
    } else if (key === '-') {
      e.preventDefault();
      window.prismLocalWorkspace?.adjustCodeZoom?.(-1);
    } else if (key === '0' && !inEditable) {
      e.preventDefault();
      window.prismLocalWorkspace?.adjustCodeZoom?.(0);
    } else if (key === ',' && !inEditable) {
      e.preventDefault();
      document.getElementById('workspace-options')?.click();
    } else if (key === '/') {
      e.preventDefault();
      openShortcutsModal();
    }
  });

  // Listen to tray menu & prism:// deep link events (supports view= and kind=, queues until login)
  let pendingDeepLink = '';
  function handleDeepLink(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl));
      if (parsed.protocol !== 'prism:') return;
      const scopeNow = window.prismAccount?.scope?.();
      if (!scopeNow) {
        pendingDeepLink = String(rawUrl);
        window.prismUX?.toast?.('请先登录账户，登录后将自动打开目标页面');
        return;
      }
      pendingDeepLink = '';
      const rawKind = (parsed.searchParams.get('view') || parsed.searchParams.get('kind') || '').toLowerCase();
      const id = parsed.searchParams.get('id');
      if (!window.prismLibrary?.openContent || !id) return;
      if (rawKind === 'report' || rawKind === 'reports') {
        window.prismLibrary.openContent('reports', document.body, id, true);
      } else if (rawKind === 'task' || rawKind === 'tasks' || rawKind === 'review' || rawKind === 'reviews') {
        window.prismLibrary.openContent('tasks', document.body, id, true);
      } else if (rawKind === 'project' || rawKind === 'projects') {
        window.prismLibrary.openContent('projects', document.body, id, true);
      } else if (rawKind === 'issue' || rawKind === 'issues') {
        window.prismLibrary.openContent('issues', document.body, id, true);
      }
    } catch { /* ignore malformed deep link */ }
  }
  window.addEventListener('prism:account-changed', () => {
    if (pendingDeepLink && window.prismAccount?.scope?.()) {
      const url = pendingDeepLink;
      pendingDeepLink = '';
      window.setTimeout(() => handleDeepLink(url), 120);
    }
  });

  function dispatchTrayAction(action) {
    if (action === 'check-update' || action === 'check_update') {
      void checkForUpdate(true);
    } else if (action === 'open_council') {
      window.prismCouncil?.openStage?.();
    } else if (action === 'open_butler') {
      const panel = document.getElementById('assistant-chat-panel');
      if (panel?.hidden) document.getElementById('workspace-chat')?.click();
    } else if (action === 'reports') {
      window.prismLibrary?.openContent?.('reports', document.body);
    } else if (action === 'tasks') {
      window.prismDashboards?.openTasksProgress?.(document.body);
    } else if (action === 'new-review' || action === 'new_review') {
      if (window.prismQualityReview?.open) window.prismQualityReview.open(document.body);
      else window.prismParityOps?.open?.(document.body, 'start-review');
    } else if (action === 'open-folder') {
      window.prismLocalWorkspace?.choose?.();
    } else if (action === 'quick-open') {
      void window.prismLocalWorkspace?.openQuickOpen?.();
    } else if (action === 'reopen-tab') {
      window.prismLocalWorkspace?.reopenClosedTab?.();
    } else if (action === 'toggle-zen') {
      window.prismLocalWorkspace?.toggleZenMode?.();
    } else if (action === 'toggle-wrap') {
      window.prismLocalWorkspace?.toggleWrap?.();
    } else if (action === 'zoom-in') {
      window.prismLocalWorkspace?.adjustCodeZoom?.(1);
    } else if (action === 'zoom-out') {
      window.prismLocalWorkspace?.adjustCodeZoom?.(-1);
    } else if (action === 'zoom-reset') {
      window.prismLocalWorkspace?.adjustCodeZoom?.(0);
    } else if (action.startsWith('open-recent:') || action.startsWith('open_recent:')) {
      const id = action.slice(action.indexOf(':') + 1);
      void window.prismLocalWorkspace?.openRecent?.(id);
    } else if (action === 'close-tab') {
      window.prismLocalWorkspace?.closeActiveTab?.();
    } else if (action === 'toggle-sidebar') {
      if (currentRights) toggleBtn.click();
    } else if (action === 'toggle-assistant') {
      const panel = document.getElementById('assistant-chat-panel');
      if (panel && !panel.hidden) document.getElementById('close-assistant-chat')?.click();
      else document.getElementById('workspace-chat')?.click();
    } else if (action === 'cycle-theme') {
      window.prismUX?.cycleTheme?.();
      syncThemeCycleLabel();
    } else if (action === 'find-in-file') {
      window.prismLocalWorkspace?.openFind?.();
    } else if (action === 'search-workspace') {
      window.prismLocalWorkspace?.openSearch?.();
    } else if (action === 'open-command') {
      window.prismSections?.open?.(document.body);
    } else if (action === 'open-settings') {
      document.getElementById('workspace-options')?.click();
    } else if (action === 'open-shortcuts') {
      openShortcutsModal();
    } else if (action === 'nav-back') {
      window.prismPageHost?.goBack?.();
    } else if (action === 'nav-forward') {
      window.prismPageHost?.goForward?.();
    } else if (action === 'goto-line') {
      window.prismLocalWorkspace?.openGotoLine?.();
    } else if (action === 'detach-window') {
      void window.prismPopout?.openCurrent?.();
    }
  }

  window.__TAURI__?.event?.listen?.('prism:tray-action', (event) => {
    dispatchTrayAction(String(event?.payload || ''));
  });
  window.__TAURI__?.event?.listen?.('prism:deep-link', (event) => handleDeepLink(event?.payload));

  document.getElementById('role-home-link')?.addEventListener('click', () => {
    window.prismCouncil?.hideStage?.();
  });

  window.prismShellUpdate = Object.freeze({ checkForUpdate, handleDeepLink, openShortcutsModal, dispatchTrayAction });

  // 原生启动后立即同步当前版本号，并在 5 秒后静默检查下载清单；不自动替换。
  void window.__TAURI__?.core?.invoke?.('workspace_update_check')
    .then((info) => { if (info?.current) applyClientVersion(info.current); })
    .catch(() => {});
  window.setTimeout(() => void checkForUpdate(false), 5000);
})();
