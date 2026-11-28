(() => {
  'use strict';

  const ROLE_NAMES = {
    user: '普通用户',
    reviewer: '审查员',
    admin: '管理员',
    super_admin: '超级管理员',
  };
  const ROLE_TONES = {
    user: 'info',
    reviewer: 'success',
    admin: 'warn',
    super_admin: 'danger',
  };
  const MODULE_NAMES = {
    project: '项目管理 (project)',
    file: '代码文件 (file)',
    review: '代码审查 (review)',
    issue: '缺陷追踪 (issue)',
    rule: '审查规则 (rule)',
    report: '审查报告 (report)',
    agent: '智能体工坊 (agent)',
    security: '安全中心 (security)',
    pentest: '渗透与远程评估 (pentest)',
    user: '用户与组织 (user)',
    audit: '安全审计 (audit)',
    server_ops: '服务器运维 (server_ops · 超管专属)',
  };
  const SCOPE_LABELS = [
    ['all', '全部项目数据 (all) — 可访问平台内所有项目与报告'],
    ['project_member', '参与项目数据 (project_member) — 仅限本人创建或加入的项目'],
    ['project_own', '仅本人创建项目 (project_own) — 严格隔离为本人创建的项目'],
    ['custom', '自定义指定项目 (custom) — 手动勾选允许访问的项目集合'],
  ];

  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  const btn = (label, fn, cls = '') => {
    const b = el('button', label, cls);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  const pill = (text, tone = '') => {
    const s = el('span', text, 'prism-pill');
    if (tone) s.dataset.tone = tone;
    return s;
  };

  const dialog = el('dialog');
  dialog.id = 'prism-rbac-dialog';
  dialog.setAttribute('aria-labelledby', 'prism-rbac-title');

  const head = el('header', null, 'prism-modal-head');
  const titleEl = el('h2', '用户与权限管理中心 (RBAC)', null);
  titleEl.id = 'prism-rbac-title';
  titleEl.tabIndex = -1;
  const closeBtn = btn('关闭', () => dialog.close());
  head.append(titleEl, closeBtn);

  const tabBar = el('div', null, 'prism-modal-tabs');
  tabBar.setAttribute('role', 'tablist');
  const statusEl = el('p', '', 'status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  const body = el('div', null, 'prism-modal-body');

  dialog.append(head, tabBar, body);

  // Nested modal exclusively for destructive / password / confirmation actions from User rows
  const actionModal = el('dialog', null, 'prism-action-modal');
  actionModal.setAttribute('aria-labelledby', 'prism-rbac-action-title');
  const actionHead = el('header', null, 'prism-action-modal-head');
  const actionTitle = el('h3', '');
  actionTitle.id = 'prism-rbac-action-title';
  actionTitle.tabIndex = -1;
  const actionCloseBtn = btn('×', () => closeActionModal(), 'prism-action-close');
  actionCloseBtn.setAttribute('aria-label', '关闭弹窗');
  actionHead.append(actionTitle, actionCloseBtn);
  const actionNote = el('p', '', 'status');
  actionNote.setAttribute('aria-live', 'polite');
  const actionBody = el('div', null, 'prism-action-modal-body');
  actionModal.append(actionHead, actionNote, actionBody);
  dialog.append(actionModal);

  document.body.append(dialog);

  let scope = null;
  let origin = null;
  let activeTab = 'users';
  let turn = 0;
  let actionTurn = 0;
  let actionTrigger = null;

  // Users state
  let userPage = 1;
  let userKeyword = '';
  let userRoleFilter = '';
  let userStatusFilter = '';

  // Roles & Permissions state
  let catalogCache = null;
  let selectedRoleCode = 'reviewer';
  let roleSubTab = 'perms'; // 'perms' | 'scope' | 'members' | 'info'
  let permKeyword = '';
  let dictModuleFilter = '';
  let dictKeyword = '';

  const valid = (v) => dialog.open && v === turn && scope === window.prismAccount?.scope?.();
  const invoke = (request) => window.__TAURI__.core.invoke('workspace_rbac_center', { scope, request });

  const TABS = [
    ['users', '用户管理与角色分配'],
    ['roles', '角色权限树与数据范围'],
    ['permissions', '权限点字典 (全量)'],
  ];

  function renderTabs() {
    tabBar.replaceChildren();
    for (const [id, label] of TABS) {
      const b = btn(label, () => switchTab(id));
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(activeTab === id));
      tabBar.append(b);
    }
  }

  function switchTab(nextTab) {
    closeActionModal();
    activeTab = nextTab;
    renderTabs();
    window.prismPageHost?.refreshNav?.();
    if (nextTab === 'users') void loadUsers();
    else if (nextTab === 'roles') void loadRolesWorkspace();
    else void loadPermissionsDictionary();
  }

  window.addEventListener('prism:user-role-updated', () => {
    if (dialog.open && activeTab === 'users') void loadUsers();
  });

  // ==================== TAB 1: USER MANAGEMENT ====================
  async function loadUsers() {
    const v = ++turn;
    body.replaceChildren(statusEl);
    statusEl.textContent = '正在读取用户列表…';

    const filterForm = el('form', null, 'prism-filter-bar');
    const kwInput = el('input');
    kwInput.type = 'search';
    kwInput.placeholder = '搜索用户名 / 昵称 / 邮箱';
    kwInput.setAttribute('aria-label', '搜索用户');
    kwInput.maxLength = 80;
    kwInput.value = userKeyword;

    const roleSelect = el('select');
    roleSelect.setAttribute('aria-label', '按角色筛选');
    for (const [val, label] of [
      ['', '全部角色'],
      ['user', '普通用户'],
      ['reviewer', '审查员'],
      ['admin', '管理员'],
      ['super_admin', '超级管理员'],
    ]) {
      roleSelect.add(new Option(label, val));
    }
    roleSelect.value = userRoleFilter;

    const statusSelect = el('select');
    statusSelect.setAttribute('aria-label', '按状态筛选');
    for (const [val, label] of [
      ['', '全部状态'],
      ['1', '正常启用'],
      ['0', '已停用'],
    ]) {
      statusSelect.add(new Option(label, val));
    }
    statusSelect.value = userStatusFilter;

    const searchBtn = el('button', '查询', 'primary');
    searchBtn.type = 'submit';
    const resetBtn = btn('重置筛选', () => {
      userKeyword = '';
      userRoleFilter = '';
      userStatusFilter = '';
      userPage = 1;
      void loadUsers();
    });
    filterForm.append(kwInput, roleSelect, statusSelect, searchBtn, resetBtn);
    filterForm.addEventListener('submit', (e) => {
      e.preventDefault();
      userKeyword = kwInput.value.trim();
      userRoleFilter = roleSelect.value;
      userStatusFilter = statusSelect.value;
      userPage = 1;
      void loadUsers();
    });
    body.insertBefore(filterForm, statusEl);

    try {
      const data = await invoke({
        action: 'list_users',
        page: userPage,
        page_size: 20,
        keyword: userKeyword,
        role: userRoleFilter,
        status: userStatusFilter,
      });
      if (!valid(v)) return;
      statusEl.textContent = `共 ${data.total ?? 0} 名用户（第 ${data.page ?? userPage} / ${Math.max(1, data.pages ?? 1)} 页）`;

      const actorId = String(data.actor?.id || '');
      const actorSuper = data.actor?.super_admin === true;
      const list = el('div', null, 'prism-card-list');

      if (!(data.items || []).length) {
        list.append(el('p', '没有符合筛选条件的用户。', 'role-note'));
      }

      for (const u of data.items || []) {
        const uid = String(u.id);
        const isSelf = uid === actorId;
        const isTargetSuper = u.role === 'super_admin';
        const isInitialAdmin = u.username === 'admin';
        const enabled = Number(u.status) === 1;

        const card = el('article', null, 'prism-user-card' + (enabled ? '' : ' is-disabled'));
        const left = el('div', null, 'prism-user-line1');
        const avatar = el('span', (u.nickname || u.username || 'U').slice(0, 1).toUpperCase(), 'prism-user-avatar');
        const info = el('div', null, 'prism-user-info');
        const line1 = el('div', null, 'prism-user-line1');
        line1.append(
          el('strong', u.nickname ? `${u.nickname} (${u.username})` : u.username),
          pill(ROLE_NAMES[u.role] || u.role, ROLE_TONES[u.role] || 'info'),
          pill(enabled ? '正常' : '已停用', enabled ? 'success' : 'danger'),
        );
        if (isSelf) line1.append(pill('当前账号', 'info'));
        if (isInitialAdmin) line1.append(pill('系统保护', 'warn'));

        const line2 = el('div', null, 'prism-user-line2');
        line2.append(el('span', `ID #${uid}`));
        if (u.email) line2.append(el('span', u.email));
        if (u.last_login) line2.append(el('span', '最近登录 ' + String(u.last_login).slice(0, 16).replace('T', ' ')));
        info.append(line1, line2);
        left.append(avatar, info);

        const actions = el('div', null, 'prism-row-actions');
        const canManageTarget = !isSelf && !isInitialAdmin && !isTargetSuper && (actorSuper || u.role !== 'admin');

        if (actorSuper && window.prismWalletAdmin?.open) {
          const topupBtn = btn('充值积分', () => {
            if (window.prismPageHost) {
              window.prismPageHost.prepareSwitch?.('wallet-admin', { stayOnStage: true });
            } else if (dialog.open) {
              dialog.close();
            }
            void window.prismWalletAdmin.open(window.prismPageHost ? topupBtn : origin, 'grant', {
              owner_type: 'user',
              owner_id: uid,
              owner_label: u.nickname ? `${u.nickname} (${u.username})` : u.username,
            });
          });
          actions.append(topupBtn);
        }

        if (canManageTarget) {
          const assignBtn = btn('分配角色', () => {
            if (!window.prismRoleAssignments?.open) {
              statusEl.textContent = '账号角色面板暂未加载，请重新打开客户端。';
              return;
            }
            if (!window.prismPageHost && dialog.open) dialog.close();
            void window.prismRoleAssignments.open(window.prismPageHost ? assignBtn : origin, u.username);
          });
          const toggleBtn = btn(enabled ? '停用账号' : '启用账号', () => confirmToggleStatus(u, enabled ? 0 : 1, toggleBtn));
          const resetBtn = btn('重置密码', () => confirmResetPassword(u, resetBtn));
          const delBtn = btn('删除', () => confirmDeleteUser(u, delBtn), 'prism-btn-danger');
          actions.append(assignBtn, toggleBtn, resetBtn, delBtn);
        } else {
          actions.append(
            el('small', isSelf ? '本人账号不可在此变更' : isInitialAdmin ? '初始超管受保护' : '需超级管理员操作', 'role-note'),
          );
        }

        card.append(left, actions);
        list.append(card);
      }
      body.append(list);

      if (userPage > 1 || userPage < (data.pages || 1)) {
        const pager = el('div', null, 'prism-filter-bar');
        if (userPage > 1) pager.append(btn('上一页', () => { userPage--; void loadUsers(); }));
        pager.append(el('span', `${userPage} / ${data.pages || 1}`));
        if (userPage < (data.pages || 1)) pager.append(btn('下一页', () => { userPage++; void loadUsers(); }));
        body.append(pager);
      }
    } catch (err) {
      if (!valid(v)) return;
      statusEl.textContent = String(err?.message || err || '读取用户列表失败。');
      body.append(btn('重试', () => void loadUsers()));
    }
  }

  function closeActionModal() {
    actionTurn++;
    actionNote.textContent = '';
    actionBody.replaceChildren();
    if (actionModal.open) actionModal.close();
  }

  function openActionModal(titleText, triggerEl) {
    actionTurn++;
    actionTrigger = triggerEl || document.activeElement;
    actionTitle.textContent = titleText;
    actionNote.textContent = '';
    actionBody.replaceChildren();
    if (!actionModal.open) actionModal.showModal();
    actionTitle.focus({ preventScroll: true });
    return actionTurn;
  }

  const actionValid = (v, av) => valid(v) && av === actionTurn && actionModal.open;

  actionModal.addEventListener('close', () => {
    actionTurn++;
    actionNote.textContent = '';
    actionBody.replaceChildren();
    if (dialog.open && actionTrigger?.isConnected) {
      actionTrigger.focus({ preventScroll: true });
    }
    actionTrigger = null;
  });

  function showPending(receipt, password = false) {
    if (receipt?.status !== 'pending') return false;
    actionNote.textContent = `已提交平台审批 #${receipt.approval_id}。` +
      (password ? '批准后请在此处再次重置以领取临时密码。' : '');
    actionBody.replaceChildren(btn('返回用户列表', () => {
      closeActionModal();
      void loadUsers();
    }, 'primary'));
    return true;
  }

  function confirmToggleStatus(user, nextStatus, triggerEl) {
    const v = turn;
    const av = openActionModal(`确认${nextStatus === 1 ? '启用' : '停用'}账号 · ${user.username}`, triggerEl);
    const verb = nextStatus === 1 ? '启用' : '停用';
    const desc = el('p', nextStatus === 0 ? '停用后该账号的现有会话将被拦截，无法登录平台，但名下项目与历史审查记录完整保留。' : '启用后该账号可立即恢复正常登录与权限访问。', 'role-note');
    const actions = el('div', null, 'prism-row-actions');
    const cancel = btn('取消', () => closeActionModal());
    const confirm = btn(`确认${verb}`, async () => {
      if (!actionValid(v, av) || confirm.disabled) return;
      confirm.disabled = cancel.disabled = true;
      actionNote.textContent = `正在${verb}账号…`;
      try {
        const receipt = await invoke({ action: 'toggle_user_status', user_id: String(user.id), status: nextStatus, confirmed: true });
        if (!actionValid(v, av) || showPending(receipt)) return;
        window.prismUX?.toast?.(`账号 ${user.username} 已${verb}`);
        closeActionModal();
        await loadUsers();
      } catch (err) {
        if (!actionValid(v, av)) return;
        confirm.disabled = cancel.disabled = false;
        actionNote.textContent = String(err?.message || err || '操作失败。');
      }
    }, nextStatus === 0 ? 'prism-btn-danger' : 'primary');
    actions.append(cancel, confirm);
    actionBody.append(desc, actions);
    confirm.focus({ preventScroll: true });
  }

  function confirmResetPassword(user, triggerEl) {
    const v = turn;
    const av = openActionModal(`重置登录密码 · ${user.username}`, triggerEl);
    const desc = el('p', '系统将生成一次性 24 位高强度随机密码，该临时密码仅在本次操作完成后展示一次，请复制并安全传达给用户。', 'role-note');
    const actions = el('div', null, 'prism-row-actions');
    const cancel = btn('取消', () => closeActionModal());
    const confirm = btn('确认生成一次性临时密码', async () => {
      if (!actionValid(v, av) || confirm.disabled) return;
      confirm.disabled = cancel.disabled = true;
      actionNote.textContent = '正在重置密码…';
      try {
        const res = await invoke({ action: 'reset_user_password', user_id: String(user.id), confirmed: true });
        if (!actionValid(v, av) || showPending(res, true)) return;
        actionTitle.textContent = `${user.username} 的一次性临时密码`;
        actionNote.textContent = '密码已重置，请立即复制下方一次性临时密码：';
        const pwdBox = el('div', null, 'prism-filter-bar');
        const pwdInput = el('input');
        pwdInput.readOnly = true;
        pwdInput.value = res.temporary_password;
        pwdInput.setAttribute('aria-label', '一次性临时密码');
        const copyBtn = btn('复制临时密码', () => {
          window.prismDiff?.copyClipboard?.(res.temporary_password);
          window.prismUX?.toast?.('已复制一次性临时密码');
        }, 'primary');
        const doneBtn = btn('已完成复制，返回列表', () => {
          closeActionModal();
          void loadUsers();
        });
        pwdBox.append(pwdInput, copyBtn, doneBtn);
        actionBody.replaceChildren(
          el('p', '关闭此界面后将无法再次查看该密码。', 'role-note'),
          pwdBox,
        );
        copyBtn.focus({ preventScroll: true });
      } catch (err) {
        if (!actionValid(v, av)) return;
        confirm.disabled = cancel.disabled = false;
        actionNote.textContent = String(err?.message || err || '重置密码失败。');
      }
    }, 'primary');
    actions.append(cancel, confirm);
    actionBody.append(desc, actions);
    confirm.focus({ preventScroll: true });
  }

  function confirmDeleteUser(user, triggerEl) {
    const v = turn;
    const av = openActionModal(`软删除用户 · ${user.username}`, triggerEl);
    const desc = el('p', `请输入用户名「${user.username}」确认软删除。软删除会禁止该账号登录，但保留历史审查与审计数据。`, 'role-note');
    const input = el('input');
    input.placeholder = user.username;
    input.setAttribute('aria-label', '输入用户名确认删除');
    const wrap = el('div', null, 'prism-field');
    wrap.append(input);
    const actions = el('div', null, 'prism-row-actions');
    const cancel = btn('取消', () => closeActionModal());
    const confirm = btn('确认软删除', async () => {
      if (!actionValid(v, av) || confirm.disabled) return;
      if (input.value.trim() !== user.username) {
        actionNote.textContent = '输入的用户名不一致，请核对。';
        input.focus();
        return;
      }
      confirm.disabled = cancel.disabled = true;
      actionNote.textContent = '正在执行软删除…';
      try {
        const receipt = await invoke({ action: 'delete_user', user_id: String(user.id), confirmed_username: user.username });
        if (!actionValid(v, av) || showPending(receipt)) return;
        window.prismUX?.toast?.(`已删除用户 ${user.username}`);
        closeActionModal();
        await loadUsers();
      } catch (err) {
        if (!actionValid(v, av)) return;
        confirm.disabled = cancel.disabled = false;
        actionNote.textContent = String(err?.message || err || '删除失败。');
      }
    }, 'prism-btn-danger');
    actions.append(cancel, confirm);
    actionBody.append(desc, wrap, actions);
    input.focus();
  }

  // ==================== TAB 2: ROLE PERMISSION TREE & DATA SCOPE ====================
  async function loadRolesWorkspace(forceRefreshCatalog = false) {
    const v = ++turn;
    body.replaceChildren(statusEl);
    statusEl.textContent = '正在同步角色与全量权限树…';
    try {
      if (!catalogCache || forceRefreshCatalog) {
        const result = await invoke({ action: 'catalog' });
        if (!valid(v)) return;
        catalogCache = result;
      }
      const roles = catalogCache.roles || [];
      const allPerms = catalogCache.permissions || [];
      if (!roles.length) {
        statusEl.textContent = '暂无角色数据。';
        return;
      }
      const activeRole = roles.find(r => r.code === selectedRoleCode) || roles[0];
      selectedRoleCode = activeRole.code;

      const detail = await invoke({
        action: 'role_detail',
        role_id: String(activeRole.id),
        role_code: activeRole.code,
        tab: roleSubTab,
      });
      if (!valid(v)) return;
      statusEl.textContent = '';

      const layout = el('div', null, 'prism-perm-layout');
      const rail = el('nav', null, 'prism-role-rail');
      rail.setAttribute('aria-label', '角色列表');

      for (const r of roles) {
        const item = el('button', null, 'prism-role-item');
        item.type = 'button';
        item.setAttribute('aria-current', String(r.code === activeRole.code));
        const top = el('div', null, 'prism-user-line1');
        top.append(
          el('strong', r.name || ROLE_NAMES[r.code] || r.code),
          pill(r.code, ROLE_TONES[r.code] || 'info'),
        );
        const countText = r.code === 'super_admin'
          ? `全量权限 (${allPerms.length})`
          : `已分配 ${(r.permission_codes || []).length} 项权限`;
        item.append(top, el('small', countText, 'role-note'));
        item.addEventListener('click', () => {
          selectedRoleCode = r.code;
          void loadRolesWorkspace(false);
        });
        rail.append(item);
      }

      const main = el('div', null, 'prism-card-list');
      const subNav = el('div', null, 'prism-filter-bar');
      for (const [subId, subLabel] of [
        ['perms', '功能权限树分配'],
        ['scope', '数据范围 (DataScope)'],
        ['members', '关联成员'],
        ['info', '角色资料'],
      ]) {
        const sb = btn(subLabel, () => {
          roleSubTab = subId;
          void loadRolesWorkspace(false);
        }, roleSubTab === subId ? 'primary' : '');
        subNav.append(sb);
      }
      subNav.append(btn('刷新', () => void loadRolesWorkspace(true)));
      main.append(subNav);

      if (roleSubTab === 'perms') {
        if (!Array.isArray(detail) || !allPerms.length || !Array.isArray(activeRole.permission_codes)) {
          throw Error('权限未完整加载，请刷新后再编辑。');
        }
        const known = new Map(allPerms.map(p => [String(p.id), p.code]));
        const codes = new Set(detail.map(p => p.code));
        if (activeRole.code !== 'super_admin' && (detail.some(p => known.get(String(p.id)) !== p.code) ||
            activeRole.permission_codes.length !== codes.size || activeRole.permission_codes.some(code => !codes.has(code)))) {
          throw Error('权限目录与该角色当前权限不一致，请刷新后再编辑。');
        }
        renderPermissionTreeEditor(main, activeRole, allPerms, detail, v);
      } else if (roleSubTab === 'scope') {
        renderDataScopeEditor(main, activeRole, detail, v);
      } else if (roleSubTab === 'members') {
        renderRoleMembersView(main, activeRole, detail);
      } else {
        renderRoleInfoEditor(main, activeRole, v);
      }

      layout.append(rail, main);
      body.append(layout);
    } catch (err) {
      if (!valid(v)) return;
      statusEl.textContent = String(err?.message || err || '读取角色权限树失败。');
      body.append(btn('重试', () => void loadRolesWorkspace(true)));
    }
  }

  function reviewChange(editor, trigger, title, summary, v, submit) {
    if (!valid(v) || editor.inert) return;
    const panel = el('section', null, 'prism-perm-module');
    const heading = el('h3', title);
    heading.tabIndex = -1;
    const message = el('p', summary);
    const cancel = btn('返回编辑', () => {
      panel.remove();
      editor.inert = false;
      statusEl.textContent = '';
      trigger.focus();
    });
    const confirm = btn('确认保存', async () => {
      if (!valid(v) || confirm.disabled) return;
      confirm.disabled = cancel.disabled = true;
      statusEl.textContent = '正在保存并回读核对…';
      try {
        const result = await submit();
        if (!valid(v)) return;
        if (result?.status === 'pending') {
          if (!/^[1-9]\d*$/.test(result.approval_id)) throw Error('审批回执缺少有效单号');
          statusEl.textContent = `已提交平台审批 #${result.approval_id}，当前配置尚未生效。`;
          panel.replaceChildren(heading, btn('返回角色配置', () => void loadRolesWorkspace(true)));
          heading.focus();
          return;
        }
        window.prismUX?.toast?.('已保存并核对');
        await loadRolesWorkspace(true);
      } catch (err) {
        if (!valid(v)) return;
        statusEl.textContent = String(err?.message || err || '无法核对保存结果，请刷新。');
        panel.replaceChildren(heading, btn('重新读取', () => void loadRolesWorkspace(true)));
      }
    }, 'primary');
    editor.inert = true;
    editor.after(panel);
    panel.append(heading, message, cancel, confirm);
    heading.focus();
  }

  function renderPermissionTreeEditor(host, role, allPerms, assignedList, v) {
    const isSuperRole = role.code === 'super_admin';
    const selectedIds = new Set(
      isSuperRole
        ? allPerms.map(p => String(p.id))
        : assignedList.map(p => String(p.id)),
    );

    const originalIds = new Set(selectedIds);
    const toolbar = el('div', null, 'prism-filter-bar');
    const search = el('input');
    search.type = 'search';
    search.placeholder = '按权限编码或名称筛选（如 review:start）';
    search.setAttribute('aria-label', '筛选权限树');
    search.value = permKeyword;
    const countBadge = pill(`已勾选 ${selectedIds.size} / ${allPerms.length} 项权限`, 'info');
    toolbar.append(search, countBadge);

    if (!isSuperRole) {
      toolbar.append(
        btn('全选当前可见', () => {
          for (const cb of treeWrap.querySelectorAll('input[data-perm-id]:not(:disabled)')) {
            cb.checked = true;
            selectedIds.add(cb.dataset.permId);
          }
          syncModuleHeaders();
        }),
        btn('清空可见', () => {
          for (const cb of treeWrap.querySelectorAll('input[data-perm-id]:not(:disabled)')) {
            cb.checked = false;
            selectedIds.delete(cb.dataset.permId);
          }
          syncModuleHeaders();
        }),
        btn('保存角色权限树', (event) => {
          const added = [...selectedIds].filter(id => !originalIds.has(id));
          const removed = [...originalIds].filter(id => !selectedIds.has(id));
          if (!added.length && !removed.length) { statusEl.textContent = '权限未更改。'; return; }
          const names = ids => allPerms.filter(p => ids.includes(String(p.id))).map(p => p.name).join('、');
          const summary = [
            added.length ? `新增 ${added.length} 项：${names(added)}。` : '',
            removed.length ? `撤销 ${removed.length} 项：${names(removed)}。` : '',
            selectedIds.size ? `保存后共 ${selectedIds.size} 项。` : '保存后将清空该角色的全部已分配权限。',
          ].join('');
          reviewChange(host, event.currentTarget, `确认更改「${role.name}」的权限`, summary, v, () =>
            invoke({ action: 'assign_role_permissions', role_id: String(role.id),
              permission_ids: [...selectedIds], expected_permission_ids: [...originalIds], confirmed: true }));
        }, 'primary'),
      );
    } else {
      toolbar.append(el('small', '超级管理员固定拥有系统全量权限，无需手动修改。', 'role-note'));
    }
    host.append(toolbar);

    const treeWrap = el('div', null, 'prism-card-list');
    const moduleRefs = [];

    const renderModules = () => {
      treeWrap.replaceChildren();
      moduleRefs.length = 0;
      const kw = search.value.trim().toLowerCase();
      permKeyword = search.value;

      const byModule = new Map();
      for (const p of allPerms) {
        if (kw && !`${p.code} ${p.name} ${p.description || ''} ${p.module}`.toLowerCase().includes(kw)) continue;
        if (!byModule.has(p.module)) byModule.set(p.module, []);
        byModule.get(p.module).push(p);
      }

      for (const [mod, items] of byModule) {
        const modCard = el('section', null, 'prism-perm-module');
        const modHead = el('div', null, 'prism-perm-module-head');
        const modLabel = el('label', null, 'prism-user-line1');
        const modCheck = el('input');
        modCheck.type = 'checkbox';
        modCheck.disabled = isSuperRole || items.every(p => p.code.startsWith('server_ops:'));
        modLabel.append(modCheck, el('span', MODULE_NAMES[mod] || mod));
        const modStat = el('small', '', 'role-note');
        modHead.append(modLabel, modStat);

        const grid = el('div', null, 'prism-perm-grid');
        const childBoxes = [];
        for (const p of items) {
          const pid = String(p.id);
          const itemLabel = el('label', null, 'prism-perm-check');
          const cb = el('input');
          cb.type = 'checkbox';
          cb.dataset.permId = String(pid);
          cb.checked = selectedIds.has(pid);
          cb.disabled = isSuperRole || p.code.startsWith('server_ops:');
          cb.addEventListener('change', () => {
            if (cb.checked) selectedIds.add(pid);
            else selectedIds.delete(pid);
            syncModuleHeaders();
          });
          const textWrap = el('span');
          textWrap.append(el('strong', p.name), el('code', p.code));
          itemLabel.append(cb, textWrap);
          childBoxes.push([pid, cb]);
          grid.append(itemLabel);
        }

        modCheck.addEventListener('change', () => {
          for (const [pid, cb] of childBoxes) {
            if (cb.disabled) continue;
            cb.checked = modCheck.checked;
            if (modCheck.checked) selectedIds.add(pid);
            else selectedIds.delete(pid);
          }
          syncModuleHeaders();
        });

        moduleRefs.push({ modCheck, modStat, childBoxes });
        modCard.append(modHead, grid);
        treeWrap.append(modCard);
      }
      if (!byModule.size) treeWrap.append(el('p', '没有匹配的权限点。'));
      syncModuleHeaders();
    };

    function syncModuleHeaders() {
      countBadge.textContent = `已勾选 ${selectedIds.size} / ${allPerms.length} 项权限`;
      for (const { modCheck, modStat, childBoxes } of moduleRefs) {
        const checkedCount = childBoxes.filter(([, cb]) => cb.checked).length;
        modStat.textContent = `${checkedCount} / ${childBoxes.length}`;
        modCheck.checked = childBoxes.length > 0 && checkedCount === childBoxes.length;
        modCheck.indeterminate = checkedCount > 0 && checkedCount < childBoxes.length;
      }
    }

    search.addEventListener('input', renderModules);
    renderModules();
    host.append(treeWrap);
  }

  function renderDataScopeEditor(host, role, current, v) {
    const locked = role.code === 'super_admin';
    const box = el('section', null, 'prism-perm-module');
    box.append(el('h3', `${role.name}的数据范围`),
      el('p', '此配置用于记录数据范围。实际项目访问由项目成员关系等权限校验决定。', 'role-note'));
    if (!current) box.append(el('p', '尚未保存数据范围配置。', 'role-note'));
    const select = el('select');
    select.setAttribute('aria-label', '数据范围类型');
    for (const [key, label] of SCOPE_LABELS) select.add(new Option(label.split(' (')[0], key));
    select.value = current?.scope_type || 'project_own';
    select.disabled = locked;
    box.append(select);
    const selected = new Set((current?.project_ids || []).map(String));
    const picker = el('section', null, 'prism-perm-module');
    const search = el('input');
    search.type = 'search';
    search.maxLength = 80;
    search.setAttribute('aria-label', '搜索项目名称');
    const grid = el('div', null, 'prism-perm-grid');
    const selection = el('small', '', 'role-note');
    let generation = 0;
    let ready = false;
    const badge = () => { selection.textContent = `已选择 ${selected.size} 个项目`; };
    const save = btn('保存数据范围配置', (event) => {
      const kind = select.value;
      if (kind === 'custom' && (!ready || !selected.size)) {
        statusEl.textContent = '请先读取项目并至少选择一个。'; return;
      }
      const ids = kind === 'custom' ? [...selected] : [];
      const original = (current?.project_ids || []).map(String);
      if (kind === current?.scope_type && ids.length === original.length && ids.every(id => original.includes(id))) {
        statusEl.textContent = '数据范围未更改。'; return;
      }
      const label = select.selectedOptions[0].textContent;
      reviewChange(host, event.currentTarget, `确认更改「${role.name}」的数据范围`,
        kind === 'custom' ? `${label}，共 ${ids.length} 个项目。` : label, v, () =>
          invoke({ action: 'update_role_data_scope', role_id: String(role.id), scope_type: kind,
            project_ids: ids, expected_data_scope: current, confirmed: true }));
    }, 'primary');
    async function load(page, keyword) {
      const seq = ++generation;
      ready = false;
      grid.replaceChildren(el('p', '正在读取项目…'));
      try {
        const result = await invoke({ action: 'scope_projects', page, keyword });
        if (seq !== generation || !valid(v)) return;
        grid.replaceChildren();
        for (const project of result.items) {
          const id = String(project.id);
          const row = el('label', null, 'prism-perm-check');
          const cb = el('input');
          cb.type = 'checkbox';
          cb.checked = selected.has(id);
          cb.disabled = locked;
          cb.addEventListener('change', () => {
            if (cb.checked) selected.add(id); else selected.delete(id);
            badge();
          });
          row.append(cb, el('span', project.project_name || `项目 #${id}`));
          grid.append(row);
        }
        if (!result.items.length) grid.append(el('p', '没有匹配的项目。'));
        if (page > 1) grid.append(btn('上一页项目', () => void load(page - 1, keyword)));
        if (page < result.pages) grid.append(btn('下一页项目', () => void load(page + 1, keyword)));
        ready = true;
      } catch (err) {
        if (!valid(v) || seq !== generation) return;
        grid.replaceChildren(el('p', String(err?.message || err)), btn('重试', () => void load(page, keyword)));
      }
    }
    const filter = el('form', null, 'prism-filter-bar');
    const find = el('button', '查询项目');
    find.type = 'submit';
    filter.append(search, find);
    filter.addEventListener('submit', event => { event.preventDefault(); void load(1, search.value.trim()); });
    picker.append(filter, selection, grid);
    const update = () => {
      picker.hidden = select.value !== 'custom';
      if (!picker.hidden) void load(1, search.value.trim());
    };
    select.addEventListener('change', update);
    badge();
    update();
    box.append(picker);
    if (!locked) box.append(save);
    host.append(box);
  }

  function renderRoleMembersView(host, role, users) {
    const box = el('section', null, 'prism-perm-module');
    box.append(el('h3', `拥有「${role.name}」角色的账号 (${users.length})`));
    if (!users.length) {
      box.append(el('p', '当前暂无账号绑定此角色。', 'role-note'));
    } else {
      const list = el('div', null, 'prism-card-list');
      for (const u of users) {
        const row = el('div', null, 'prism-item-card');
        const info = el('div', null, 'prism-user-line1');
        info.append(
          el('strong', u.nickname ? `${u.nickname} (${u.username})` : u.username),
          pill(Number(u.status) === 1 ? '正常' : '已停用', Number(u.status) === 1 ? 'success' : 'danger'),
        );
        row.append(info, el('small', u.email || `ID #${u.id}`, 'role-note'));
        list.append(row);
      }
      box.append(list);
    }
    host.append(box);
  }

  function renderRoleInfoEditor(host, role, v) {
    const box = el('section', null, 'prism-perm-module');
    box.append(el('h3', `编辑角色信息 · ${role.code}`));
    const nameInput = el('input');
    nameInput.maxLength = 64;
    nameInput.required = true;
    nameInput.value = role.name || '';
    const descInput = el('textarea');
    descInput.rows = 3;
    descInput.maxLength = 255;
    descInput.value = role.description || '';

    const f1 = el('label', '角色显示名称', 'prism-field');
    f1.append(nameInput);
    const f2 = el('label', '角色职责说明', 'prism-field');
    f2.append(descInput);

    if (role.code === 'super_admin') {
      nameInput.readOnly = descInput.readOnly = true;
      box.append(f1, f2, el('p', '超级管理员资料由系统固定。', 'role-note'));
      host.append(box);
      return;
    }
    const save = btn('保存角色描述', async () => {
      if (!valid(v) || save.disabled || !nameInput.value.trim()) return;
      save.disabled = true;
      statusEl.textContent = '正在更新角色资料…';
      try {
        await invoke({
          action: 'update_role',
          role_id: String(role.id),
          name: nameInput.value.trim(),
          description: descInput.value.trim(),
        });
        if (!valid(v)) return;
        window.prismUX?.toast?.('角色信息已保存');
        await loadRolesWorkspace(true);
      } catch (err) {
        if (!valid(v)) return;
        save.disabled = false;
        statusEl.textContent = String(err?.message || err || '更新角色失败。');
      }
    }, 'primary');
    box.append(f1, f2, save);
    host.append(box);
  }

  // ==================== TAB 3: FULL PERMISSION DICTIONARY ====================
  async function loadPermissionsDictionary() {
    const v = ++turn;
    body.replaceChildren(statusEl);
    statusEl.textContent = '正在加载系统权限点字典…';
    try {
      if (!catalogCache) {
        const result = await invoke({ action: 'catalog' });
        if (!valid(v)) return;
        catalogCache = result;
      }
      const allPerms = catalogCache.permissions || [];
      const modules = Array.from(new Set(allPerms.map(p => p.module)));
      statusEl.textContent = `当前账号可见 ${allPerms.length} 项权限点（共 ${modules.length} 个业务模块）`;

      const bar = el('div', null, 'prism-filter-bar');
      const kw = el('input');
      kw.type = 'search';
      kw.placeholder = '搜索权限编码、名称或描述';
      kw.setAttribute('aria-label', '搜索权限点字典');
      kw.value = dictKeyword;

      const modSel = el('select');
      modSel.setAttribute('aria-label', '按模块筛选权限点');
      modSel.add(new Option('全部业务模块', ''));
      for (const m of modules) modSel.add(new Option(MODULE_NAMES[m] || m, m));
      modSel.value = dictModuleFilter;
      bar.append(kw, modSel);

      const listHost = el('div', null, 'prism-card-list');
      const renderDict = () => {
        listHost.replaceChildren();
        dictKeyword = kw.value;
        dictModuleFilter = modSel.value;
        const q = kw.value.trim().toLowerCase();
        const filtered = allPerms.filter(p =>
          (!dictModuleFilter || p.module === dictModuleFilter) &&
          (!q || `${p.code} ${p.name} ${p.description || ''}`.toLowerCase().includes(q)),
        );
        if (!filtered.length) {
          listHost.append(el('p', '没有匹配的权限点。', 'role-note'));
          return;
        }
        for (const p of filtered) {
          const card = el('div', null, 'prism-item-card');
          const left = el('div', null, 'prism-user-info');
          const top = el('div', null, 'prism-user-line1');
          top.append(el('strong', p.name), pill(p.code, 'info'), pill(MODULE_NAMES[p.module] || p.module));
          left.append(top, el('small', p.description || '系统标准 RBAC 功能权限点', 'role-note'));
          const copyCode = btn('复制编码', () => window.prismDiff?.copyClipboard?.(p.code));
          card.append(left, copyCode);
          listHost.append(card);
        }
      };
      kw.addEventListener('input', renderDict);
      modSel.addEventListener('change', renderDict);
      renderDict();
      body.append(bar, listHost);
    } catch (err) {
      if (!valid(v)) return;
      statusEl.textContent = String(err?.message || err || '读取权限点字典失败。');
    }
  }

  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    closeActionModal();
    turn++;
    catalogCache = null;
    scope = null;
    body.replaceChildren();
    statusEl.textContent = '';
    if (!document.querySelector('dialog[open]') && origin?.isConnected) {
      origin.focus({ preventScroll: true });
    }
  });

  window.addEventListener('prism:account-changed', () => {
    closeActionModal();
    turn++;
    scope = catalogCache = null;
    selectedRoleCode = 'reviewer';
    userPage = 1;
    userKeyword = userRoleFilter = userStatusFilter = permKeyword = dictKeyword = dictModuleFilter = '';
    body.replaceChildren();
    if (dialog.open) dialog.close();
  });

  window.prismRbacCenter = Object.freeze({
    async open(trigger, initialTab = 'users') {
      if (window.prismPageHost?.hasTrueModal?.()) return;
      const openDialog = window.prismPageHost ? window.prismPageHost.activePage() : document.querySelector('dialog[open]');
      if (openDialog && openDialog !== dialog) openDialog.close();
      closeActionModal();
      origin = trigger || document.activeElement;
      activeTab = ['users', 'roles', 'permissions'].includes(initialTab) ? initialTab : 'users';
      renderTabs();
      if (!dialog.open) dialog.showModal();
      titleEl.focus({ preventScroll: true });
      const v = ++turn;
      body.replaceChildren(statusEl);
      statusEl.textContent = '正在核对管理员身份…';
      try {
        const who = await window.prismAccount.current();
        if (v !== turn || !dialog.open) return;
        if (!who?.scope || who.scope !== window.prismAccount.scope()) {
          dialog.close();
          window.prismAccount.open(origin);
          return;
        }
        scope = who.scope;
        switchTab(activeTab);
      } catch (err) {
        if (v === turn && dialog.open) {
          statusEl.textContent = String(err?.message || err || '读取账户状态失败。');
        }
      }
    },
  });
})();
