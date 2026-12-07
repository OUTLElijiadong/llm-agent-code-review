(() => {
  'use strict';
  const titles = { user: '普通用户', reviewer: '审查员', admin: '管理员' };
  const roleAction = 'user.set_role';
  const accountActions = new Map([
    ['user.change_status', '启用与停用'],
    ['rbac.role_permissions_update', '角色功能权限'],
    ['rbac.role_data_scope_update', '角色数据范围'],
    ['user.reset_password', '重置密码'],
    ['user.delete', '删除账户'],
    ['user.delete_batch', '批量删除账户'],
  ]);
  const node = (tag, text) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    return n;
  };
  function button(label, fn) {
    const b = node('button', label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }
  function field(label, control) {
    const n = node('label', label);
    n.append(control);
    return n;
  }
  const dialog = node('dialog');
  dialog.id = 'desktop-role-assignments';
  dialog.className = 'app-sheet';
  dialog.setAttribute('aria-labelledby', 'role-assignment-title');
  dialog.innerHTML =
    '<section class="library-shell"><header class="library-toolbar"><h2 tabindex="-1" id="role-assignment-title"></h2><button type="button" data-close>关闭</button></header><p role="status" aria-live="polite"></p><div data-body></div></section>';
  document.body.append(dialog);
  const body = dialog.querySelector('[data-body]'),
    note = dialog.querySelector('[role=status]'),
    heading = dialog.querySelector('h2');
  let owner = false;
  let scope = null,
    origin,
    turn = 0;
  const valid = (v) =>
    turn === v && dialog.open && scope === window.prismAccount.scope();
  const call = (r) =>
    window.__TAURI__.core.invoke('workspace_role_assignments', {
      scope,
      request: r,
    });
  function panel(title) {
    turn++;
    body.replaceChildren();
    note.textContent = '';
    heading.textContent = title;
    heading.focus();
    return turn;
  }
  function form(control, caption, fn) {
    const f = node('form');
    f.className = 'library-form';
    const submit = node('button', caption);
    submit.type = 'submit';
    submit.className = 'primary';
    f.append(control, submit);
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      if (f.reportValidity()) fn();
    });
    return f;
  }
  function search(last = '') {
    const v = panel('分配账号角色');
    const input = node('input');
    input.required = true;
    input.maxLength = 80;
    input.value = last;
    input.autocomplete = 'off';
    body.append(
      form(field('账号名', input), '查找', () => {
        if (valid(v) && input.value.trim()) lookup(input.value.trim());
      }),
    );
    if (owner) body.append(
      button('待审批的角色变更', () => pending()),
      button('账户安全审批', () => pending('user.change_status')),
    );
    input.focus();
  }
  function readError(v, username, expected, error) {
    if (!valid(v)) return;
    body.replaceChildren();
    note.textContent = String(error?.message || error || '读取失败');
    body.append(
      button('重新读取', () => lookup(username, expected)),
      button('查找其他账号', () => search()),
    );
    if (role === 'user') actionBtn.classList.add('prism-btn-danger');
    body.append(
      node('p', row.username + ' · ' + titles[row.role] + ' → ' + titles[role]),
      node('p', owner ? '变更后，该账号需要重新登录。' : '最高平台管理员批准后生效。'),
      button('返回', () => record(row)),
      actionBtn,
    );
  }
  async function lookup(username, expected) {
    const v = panel('账号角色');
    note.textContent = '正在读取…';
    try {
      const row = await call({ action: 'lookup', username });
      if (!valid(v)) return;
      if (expected && row.id !== expected.id)
        throw Error('账号与提交目标不同。');
      record(row, expected);
    } catch (e) {
      readError(v, username, expected, e);
    }
  }
  function record(row, expected) {
    const v = panel('账号角色');
    if (expected)
      note.textContent =
        row.role === expected.role && row.revision === expected.revision
          ? '已核对角色变更。'
          : '账号当前状态与提交记录不同，请核实。';
    const facts = node('dl');
    facts.className = 'library-fields';
    for (const [key, val] of [
      ['账号', row.username],
      ['当前角色', titles[row.role]],
    ])
      facts.append(node('dt', key), node('dd', val));
    const select = node('select');
    for (const r of row.choices) {
      if (Object.hasOwn(titles, r)) select.add(new Option(titles[r], r));
    }
    select.value = row.role;
    body.append(
      facts,
      form(field('新角色', select), '核对变更', () => {
        if (!valid(v)) return;
        if (!select.value || select.value === row.role) {
          note.textContent = '请选择与当前不同的角色。';
          return;
        }
        confirm(row, select.value);
      }),
      button('查找其他账号', () => search()),
    );
  }
  function confirm(row, role) {
    const v = panel('核对角色变更');
    const actionBtn = button(owner ? '确认变更' : '提交审批', async () => {
      if (!valid(v)) return;
      if (window.prismUX?.confirm) {
        const agreed = await window.prismUX.confirm({
          title: '核对角色变更',
          message: `${row.username} · ${titles[row.role]} → ${titles[role]}\n${owner ? '变更后，该账号需要重新登录。' : '需最高平台管理员批准后生效。'}`,
          okLabel: owner ? '确认变更' : '提交审批',
          cancelLabel: '取消',
          destructive: role === 'user',
        });
        if (!agreed || !valid(v)) return;
      }
      const t = panel('正在保存');
      const expected = { id: row.id, role, revision: row.revision + 1 };
      try {
        const result = await call({
          action: 'assign',
          id: row.id,
          expected_role: row.role,
          expected_revision: row.revision,
          role,
          confirmed: true,
        });
        if (!valid(t)) return;
        if (result.status === 'pending') {
          if (result.id !== row.id || result.role !== row.role || result.revision !== row.revision ||
              typeof result.approval_id !== 'string' || !/^[1-9][0-9]*$/.test(result.approval_id)) {
            throw Error('申请回执不一致，请核对审批记录。');
          }
          panel('等待角色审批');
          note.textContent = '申请单 ' + result.approval_id + ' 已提交。当前角色仍为' + titles[row.role] + '。';
          body.append(button('查看当前角色', () => lookup(row.username)));
          return;
        }
        if (
          result.id !== row.id ||
          result.role !== role ||
          result.revision !== expected.revision
        )
          throw Error('写入回执不一致，请重新读取。');
        window.dispatchEvent(new Event('prism:user-role-updated'));
        await lookup(row.username, expected);
      } catch (e) {
        readError(t, row.username, expected, e);
      }
    });
    if (role === 'user') actionBtn.classList.add('prism-btn-danger');
    body.append(
      node('p', row.username + ' · ' + titles[row.role] + ' → ' + titles[role]),
      node('p', owner ? '变更后，该账号需要重新登录。' : '最高平台管理员批准后生效。'),
      button('返回', () => record(row)),
      actionBtn,
    );
  }
  function describeTargets(item, kind) {
    if (kind.startsWith('rbac.')) return titles[item.role_code] || item.role_code || '历史申请';
    return kind === roleAction ? (item.username || '历史申请')
      : (item.targets || []).map(target => target.name + ' (#' + target.id + ')').join('、') || '历史申请';
  }
  function actionLabel(kind, item) {
    if (kind === roleAction) return '角色变更';
    if (kind === 'user.change_status' && item.verified) return item.status === 1 ? '启用账户' : '停用账户';
    return accountActions.get(kind);
  }
  async function pending(kind = roleAction, before, earlier = []) {
    const v = panel(kind === roleAction ? '待审批的角色变更' : '账户安全审批');
    body.append(button('返回', () => search()));
    if (kind !== roleAction) {
      const selector = node('select');
      for (const [code, title] of accountActions) selector.add(new Option(title, code));
      selector.value = kind;
      selector.onchange = () => pending(selector.value);
      body.append(field('操作类型', selector));
    }
    note.textContent = '正在读取…';
    try {
      const rows = await call({action: 'pending', kind, ...(before ? {before} : {})});
      if (!valid(v)) return;
      note.textContent = rows.length ? '' : '暂无待审批申请。';
      for (const item of rows) {
        const article = node('article');
        article.className = 'library-group';
        article.append(node('strong', describeTargets(item, kind)), node('span', '申请单 ' + item.id));
        if (item.verified) {
          article.append(node('p', kind === roleAction ? titles[item.from] + ' → ' + titles[item.to] : actionLabel(kind, item)),
            button('核对并批准', () => decision(item, true, kind, before, earlier)));
        }
        article.append(button('核对并驳回', () => decision(item, false, kind, before, earlier)));
        body.append(article);
      }
      if (earlier.length) body.append(button('上一页', () => pending(kind, earlier.at(-1), earlier.slice(0, -1))));
      if (rows.length === 100) body.append(button('下一页', () => pending(kind, rows.at(-1).id, [...earlier, before])));
    } catch (e) {
      if (valid(v)) {
        note.textContent = e?.message || String(e);
        body.append(button('重试读取', () => pending(kind, before, earlier)));
      }
    }
  }
  function decision(item, approve, kind, before, earlier) {
    const showQueue = () => pending(kind, before, earlier);
    const v = panel((approve ? '批准' : '驳回') + actionLabel(kind, item));
    body.append(node('p', describeTargets(item, kind) + ' · 申请单 ' + item.id));
    if (item.verified && kind === roleAction) body.append(node('p', titles[item.from] + ' → ' + titles[item.to]));
    if (item.verified && kind.startsWith('rbac.')) {
      const preview = node('dl');
      preview.className = 'library-fields';
      if (kind === 'rbac.role_permissions_update') {
        const before = item.before.permission_codes, after = item.after.permission_codes;
        preview.append(node('dt','新增权限'), node('dd', after.filter(c => !before.includes(c)).join('、') || '无'),
          node('dt','撤销权限'), node('dd', before.filter(c => !after.includes(c)).join('、') || '无'));
        const names = {name:'名称',description:'说明',status:'状态',sort:'顺序'};
        for (const key of Object.keys(names)) if (Object.hasOwn(item.after.metadata, key))
          preview.append(node('dt',names[key]),node('dd',String(item.before.metadata[key] ?? '空') + ' → ' + String(item.after.metadata[key] ?? '空')));
      } else {
        const describe = state => {
          const scope = state.data_scope;
          if (!scope) return '尚未配置';
          const label = {all:'全部',own:'本人',custom:'指定项目'}[scope.scope_type] || scope.scope_type;
          return scope.project_ids.length ? label + ' · ' + scope.project_ids.join('、') : label;
        };
        preview.append(node('dt','原范围'),node('dd',describe(item.before)),node('dt','申请范围'),node('dd',describe(item.after)));
      }
      body.append(preview);
    }
    if (approve && kind === 'user.reset_password') body.append(node('p', '批准后，申请人可在账号管理中领取一次临时密码。'));
    body.append(button('返回', showQueue), button(approve ? '确认批准' : '确认驳回', async () => {
      if (!valid(v) || !owner) return;
      const t = panel('正在处理审批');
      try {
        const receipt = await call({action: 'decide', kind, id: item.id, approve, confirmed: true});
        if (!valid(t)) return;
        if (receipt.id !== item.id || receipt.status !== (approve ? 'approved' : 'rejected')) throw Error('回执不一致。');
        note.textContent = (kind === roleAction ? '角色申请' : actionLabel(kind, item) + '申请') + (approve ? '已批准。' : '已驳回。');
        if (kind === roleAction && item.username) body.append(button('核对账号角色', () => lookup(item.username)));
      } catch (e) {
        if (!valid(t)) return;
        note.textContent = '请核对审批记录。' + (e?.message || String(e));
      }
      body.append(button('查看待审批申请', showQueue));
    }));
  }
  function clear() {
    turn++;
    owner = false;
    scope = null;
    body.replaceChildren();
    note.textContent = heading.textContent = '';
  }
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    dialog.classList.remove('prism-modal-only');
    clear();
    if ((!document.querySelector('dialog[open]') || origin?.isConnected) && origin?.isConnected) {
      if (!window.prismPageHost?.hasTrueModal?.()) origin.focus({ preventScroll: true });
    }
  });
  window.addEventListener('prism:account-changed', () => {
    clear();
    if (dialog.open) dialog.close();
  });
  window.prismRoleAssignments = Object.freeze({
    async open(trigger, username) {
      if (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]')) return;
      origin = trigger || document.activeElement;
      if (username && window.prismPageHost?.activePage?.()) {
        dialog.classList.add('prism-modal-only');
      } else {
        dialog.classList.remove('prism-modal-only');
      }
      dialog.showModal();
      const v = panel('分配账号角色');
      try {
        const actor = await window.prismAccount.current();
        if (turn !== v || !dialog.open) return;
        if (
          !actor?.scope ||
          actor.scope !== window.prismAccount.scope() ||
          !['admin', 'super_admin'].includes(actor.role)
        ) {
          note.textContent = '需要平台管理员权限。';
          return;
        }
        scope = actor.scope;
        owner = actor.role === 'super_admin' && actor.username === 'admin';
        if (username) await lookup(username);
        else search();
      } catch {
        if (turn === v && dialog.open) note.textContent = '读取登录状态失败。';
      }
    },
  });
})();
