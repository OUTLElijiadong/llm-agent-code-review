(() => {
  'use strict';
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    return node;
  };
  const btn = (label, handler) => {
    const button = el('button', label);
    button.type = 'button';
    button.addEventListener('click', handler);
    return button;
  };
  const names = {
    owner: '所有者',
    admin: '管理员',
    member: '成员',
    leader: '组长',
    reviewer: '审查员',
    viewer: '只读',
    editor: '编辑者',
  };
  const titleOf = (row) =>
    row.display_name ||
    row.nickname ||
    row.username ||
    row.name ||
    row.project_name ||
    '成员 ' + row.user_id;
  const dialog = el('dialog');
  dialog.className = 'desktop-enterprises';
  dialog.setAttribute('aria-labelledby', 'org-action-title');
  const frame = el('div'),
    header = el('header'),
    title = el('h2'),
    tools = el('div'),
    status = el('p'),
    body = el('div');
  frame.className = 'dialog-content';
  header.className = 'desktop-account-heading';
  title.id = 'org-action-title';
  title.tabIndex = -1;
  tools.className = 'enterprise-native-tools';
  body.className = 'enterprise-native-list';
  status.setAttribute('role', 'status');
  header.append(
    title,
    btn('关闭', () => dialog.close()),
  );
  frame.append(header, tools, status, body);
  dialog.append(frame);
  document.body.append(dialog);
  let seq = 0,
    session = null,
    company = null,
    origin = null;
  const writingScopes = new Set();
  const call = (request) =>
    window.__TAURI__.core.invoke('workspace_org_actions', { scope: session.scope, request });
  const org = (action, fields = {}) => ({ action, enterprise: company.id, ...fields });
  const current = (turn) =>
    turn === seq && dialog.open && session && window.prismAccount.scope() === session.scope;
  const problem = (e) => (typeof e === 'string' ? e : '读取主站失败，请刷新。');
  const admin = () => ['owner', 'admin'].includes(company?.role);
  function reset(heading, back) {
    const turn = ++seq;
    body.replaceChildren();
    tools.replaceChildren();
    status.textContent = '';
    title.textContent = heading;
    title.focus();
    if (back) tools.append(btn('返回', back));
    return turn;
  }
  function listButton(label, detail, handler) {
    const row = handler ? btn('', handler) : el('article');
    row.className = 'enterprise-native-row';
    row.append(el('strong', label));
    if (detail) row.append(el('small', detail));
    body.append(row);
  }
  async function list(heading, back, request, show) {
    const turn = reset(heading, back);
    status.textContent = '正在读取…';
    try {
      const data = await call(request);
      if (!current(turn)) return;
      status.textContent = '';
      show(data);
    } catch (e) {
      if (current(turn)) {
        status.textContent = problem(e);
        tools.append(btn('刷新', () => list(heading, back, request, show)));
      }
    }
  }
  function empty(items) {
    if (!items.length) body.append(el('p', '没有符合条件的记录。'));
  }
  function choose(label, values) {
    const select = el('select');
    for (const [value, caption] of values) {
      const o = el('option', caption);
      o.value = value;
      select.append(o);
    }
    return field(label, select);
  }
  function field(label, control) {
    const node = el('label');
    node.append(el('span', label), control);
    return { node, control };
  }
  const roleField = (values) =>
    choose(
      '角色',
      values.map((v) => [v, names[v]]),
    );
  function textbox(label, type, max) {
    const control = el('input');
    control.type = type;
    control.required = true;
    if (max) control.maxLength = max;
    if (type === 'password') control.autocomplete = 'off';
    return field(label, control);
  }
  function confirm(heading, details, request, back, after, secret = false) {
    const turn = reset(heading, back);
    const isDestructive = /删除|移除|解散|撤销|停用/.test(heading);
    body.append(el('p', details));
    const submit = btn('确认' + heading, async () => {
      if (!current(turn) || submit.disabled) return;
      if (isDestructive && window.prismUX?.confirm) {
        const agreed = await window.prismUX.confirm({
          title: `确认${heading}`,
          message: details,
          okLabel: `确认${heading}`,
          cancelLabel: '取消',
          destructive: true,
        });
        if (!agreed || !current(turn)) return;
      }
      const writeScope = session.scope;
      if (writingScopes.has(writeScope)) {
        status.textContent = '上次提交仍在处理中，请稍后刷新。';
        return;
      }
      writingScopes.add(writeScope);
      submit.disabled = true;
      status.textContent = '正在提交…';
      try {
        const result = await call(request);
        if (!current(turn)) return;
        body.replaceChildren();
        tools.replaceChildren();
        if (secret) {
          const code = el('input');
          code.type = 'text';
          code.readOnly = true;
          code.value = result.token;
          code.setAttribute('aria-label', '本次邀请码');
          body.append(
            el('p', '邀请码仅在此处显示，请交给受邀人。有效期 ' + result.hours + ' 小时。'),
            code,
          );
          status.textContent = result.list_refreshed
            ? '已创建邀请，并刷新了邀请列表。'
            : '已创建邀请；邀请列表待刷新。';
          code.focus();
          code.select();
        } else {
          if (result.verified !== true) throw '无法核对服务端回读。';
          body.append(el('p', details));
          status.textContent = '主站已保存，已核对当前记录。';
        }
        const done = btn('返回列表', after);
        tools.append(done);
        if (!secret) done.focus();
      } catch (e) {
        if (!current(turn)) return;
        status.textContent = problem(e) + ' 请先重新读取记录，再决定是否重新提交。';
        body.replaceChildren();
        const refresh = btn('返回列表', after);
        tools.replaceChildren(refresh);
        refresh.focus();
      } finally {
        writingScopes.delete(writeScope);
      }
    });
    if (isDestructive) submit.classList.add('prism-btn-danger');
    body.append(submit);
  }
  function edit(heading, back, fields, onReview) {
    reset(heading, back);
    const form = el('form');
    form.className = 'sections-fields';
    const submit = el('button', '核对操作');
    submit.type = 'submit';
    form.append(...fields.map((f) => f.node), submit);
    body.append(form);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (form.reportValidity()) onReview(...fields.map((f) => f.control.value.trim()));
    });
    fields[0]?.control.focus();
  }
  function companies() {
    company = null;
    list('我的企业', null, { action: 'companies' }, (rows) => {
      tools.append(btn('使用邀请码加入', join));
      empty(rows);
      for (const c of rows)
        listButton(c.name, names[c.role], () => {
          company = c;
          companyHome();
        });
    });
  }
  function join() {
    const code = textbox('邀请码', 'password', 256);
    edit('加入企业', companies, [code], (token) =>
      confirm(
        '加入企业',
        '将使用此邀请码把当前账号加入对应企业。',
        { action: 'accept_invitation', token },
        join,
        companies,
      ),
    );
  }
  function companyHome() {
    reset(company.name, companies);
    if (company.status !== 'active') {
      status.textContent = '企业已暂停。';
      return;
    }
    if (admin()) {
      listButton('成员与角色', null, members);
      listButton('邀请记录', null, invites);
    }
    listButton('小组与成员', null, groups);
    listButton('企业项目', null, enterpriseProjects);
  }
  function invites() {
    list(company.name + ' · 邀请记录', companyHome, org('invitations'), (rows) => {
      tools.append(
        btn('创建邀请', () => {
          const hours = textbox('有效小时数', 'number');
          hours.control.min = 1;
          hours.control.max = 168;
          hours.control.value = '24';
          const start = () => invites();
          edit('设置邀请有效期', start, [hours], (value) =>
            confirm(
              '创建邀请',
              company.name + ' · 有效 ' + value + ' 小时',
              org('create_invitation', { hours: Number(value) }),
              start,
              invites,
              true,
            ),
          );
        }),
      );
      empty(rows);
      for (const item of rows)
        listButton(
          '邀请 ' + item.id,
          '到期 ' +
            item.expires_at +
            ' · 已使用 ' +
            item.use_count +
            ' 次' +
            (item.revoked_at ? ' · 已撤销' : ''),
          item.revoked_at
            ? null
            : () =>
                confirm(
                  '撤销邀请',
                  company.name + ' · 邀请 ' + item.id,
                  org('revoke_invitation', { invitation: item.id }),
                  invites,
                  invites,
                ),
        );
    });
  }
  function members() {
    list(company.name + ' · 成员', companyHome, org('members'), (rows) => {
      empty(rows);
      for (const m of rows) listButton(titleOf(m), names[m.role], () => memberDetail(m));
    });
  }
  function memberDetail(m) {
    const who = titleOf(m),
      back = () => memberDetail(m);
    reset(who, members);
    body.append(el('p', company.name + ' · ' + names[m.role]));
    if (company.role === 'owner' && m.role !== 'owner') {
      const next = m.role === 'admin' ? 'member' : 'admin';
      tools.append(
        btn('改为' + names[next], () =>
          confirm(
            '修改企业角色',
            company.name + ' · ' + who + ' → ' + names[next],
            org('set_role', { member: m.user_id, role: next }),
            back,
            members,
          ),
        ),
      );
    }
    tools.append(
      btn('设置默认小组', () =>
        list('选择默认小组', back, org('groups'), (rows) => {
          const apply = (g) =>
            confirm(
              '设置默认小组',
              who + ' → ' + (g?.name || '无默认小组'),
              org('set_default_group', { member: m.user_id, group: g?.id || null }),
              back,
              members,
            );
          listButton('清除默认小组', null, () => apply(null));
          rows.forEach((g) => listButton(g.name, '须已加入此小组', () => apply(g)));
        }),
      ),
    );
    if (m.role === 'member' || (m.role === 'admin' && company.role === 'owner'))
      tools.append(
        btn('移出企业', () =>
          confirm(
            '移出企业',
            company.name + ' · ' + who + '；其小组成员关系和显式项目授权将一并撤销。',
            org('remove_member', { member: m.user_id }),
            back,
            members,
          ),
        ),
      );
  }
  function groups() {
    list(company.name + ' · 小组', companyHome, org('groups'), (rows) => {
      if (admin())
        tools.append(
          btn('创建小组', () => {
            const name = textbox('小组名称', 'text', 120);
            edit('创建小组', groups, [name], (v) =>
              confirm(
                '创建小组',
                company.name + ' · ' + v,
                org('create_group', { name: v }),
                groups,
                groups,
              ),
            );
          }),
        );
      empty(rows);
      for (const g of rows) listButton(g.name, names[g.my_role], () => groupMembers(g));
    });
  }
  function groupMembers(g) {
    const back = () => groupMembers(g);
    list(g.name + ' · 成员', groups, org('group_members', { group: g.id }), (rows) => {
      const manager = admin() || g.my_role === 'leader';
      if (manager) tools.append(btn('添加成员', () => directory(g, 0)));
      empty(rows);
      for (const m of rows)
        listButton(
          titleOf(m),
          names[m.role],
          manager && (admin() || m.role !== 'leader')
            ? () => {
                reset(titleOf(m), back);
                if (admin()) tools.append(btn('更改小组角色', () => groupRole(g, m, back)));
                tools.append(
                  btn('移出小组', () =>
                    confirm(
                      '移出小组',
                      g.name + ' · ' + titleOf(m),
                      org('remove_group_member', { group: g.id, member: m.user_id }),
                      back,
                      back,
                    ),
                  ),
                );
              }
            : null,
        );
    });
  }
  function directory(g, offset) {
    list(
      '选择企业成员',
      () => groupMembers(g),
      org('directory', { offset }),
      (rows) => {
        if (offset) tools.append(btn('上一页', () => directory(g, Math.max(0, offset - 30))));
        if (rows.length === 30) tools.append(btn('下一页', () => directory(g, offset + 30)));
        empty(rows);
        for (const m of rows)
          listButton(titleOf(m), null, () => groupRole(g, m, () => directory(g, offset)));
      },
    );
  }
  function groupRole(g, m, back) {
    const role = roleField(admin() ? ['member', 'leader'] : ['member']);
    if (m.role) role.control.value = m.role;
    edit('设置小组成员', back, [role], (r) =>
      confirm(
        '设置小组成员',
        g.name + ' · ' + titleOf(m) + ' → ' + names[r],
        org('set_group_member', { group: g.id, member: m.user_id, role: r }),
        back,
        () => groupMembers(g),
      ),
    );
  }
  function search(label, value, run, min = 0, max = 120) {
    const input = el('input');
    input.type = 'search';
    input.value = value;
    input.maxLength = max;
    input.minLength = min;
    input.required = Boolean(min);
    input.setAttribute('aria-label', label);
    const form = el('form');
    form.className = 'enterprise-native-tools';
    const go = el('button', '搜索');
    go.type = 'submit';
    form.append(input, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (form.reportValidity()) run(input.value.trim());
    });
    tools.append(form);
  }
  function paged(heading, back, request, keyword, offset, load, render) {
    list(heading, back, request, (data) => {
      search('关键词', keyword, (value) => load(value, 0));
      if (offset) tools.append(btn('上一页', () => load(keyword, Math.max(0, offset - 30))));
      if (offset + data.items.length < data.total)
        tools.append(btn('下一页', () => load(keyword, offset + 30)));
      empty(data.items);
      data.items.forEach(render);
    });
  }
  function enterpriseProjects() {
    list(company.name + ' · 企业项目', companyHome, org('enterprise_projects'), (rows) => {
      tools.append(btn('绑定本人项目', () => owned('', 0)));
      empty(rows);
      for (const p of rows)
        listButton(
          p.project_name,
          p.group_name + ' · ' + (names[p.role] || p.role),
          p.can_manage ? () => grants(p, '', 0) : null,
        );
    });
  }
  function owned(keyword, offset) {
    const back = () => owned(keyword, offset);
    paged(
      '本人可绑定的项目',
      enterpriseProjects,
      org('owned_candidates', { keyword, offset }),
      keyword,
      offset,
      owned,
      (p) => {
        listButton(p.project_name, null, () =>
          list('选择责任小组', back, org('groups'), (rows) => {
            empty(rows);
            for (const g of rows)
              listButton(g.name, null, () =>
                confirm(
                  '绑定企业项目',
                  p.project_name +
                    ' → ' +
                    company.name +
                    ' / ' +
                    g.name +
                    '。项目归属和访问权限将调整为企业管理。',
                  org('bind_project', { project: p.project_id, group: g.id }),
                  back,
                  enterpriseProjects,
                ),
              );
          }),
        );
      },
    );
  }
  function grants(p, keyword, offset) {
    const load = (q, o) => grants(p, q, o),
      back = () => load(keyword, offset),
      fields = { project: p.project_id, keyword, offset };
    paged(
      p.project_name + ' · 项目授权',
      enterpriseProjects,
      org('grants', fields),
      keyword,
      offset,
      load,
      (m) => {
        listButton(titleOf(m), names[m.role] || '尚未显式授权', () => {
          reset(titleOf(m), back);
          tools.append(
            btn('设置项目授权', () => {
              const role = roleField(['viewer', 'reviewer', 'editor']);
              if (m.role) role.control.value = m.role;
              edit('设置项目授权', back, [role], (r) =>
                confirm(
                  '设置项目授权',
                  p.project_name + ' · ' + titleOf(m) + ' → ' + names[r],
                  org('set_grant', { ...fields, member: m.user_id, role: r }),
                  back,
                  back,
                ),
              );
            }),
          );
          if (m.role)
            tools.append(
              btn('撤销项目授权', () =>
                confirm(
                  '撤销项目授权',
                  p.project_name + ' · ' + titleOf(m),
                  org('revoke_grant', { ...fields, member: m.user_id }),
                  back,
                  back,
                ),
              ),
            );
        });
      },
    );
  }
  function projectMembers(project) {
    const back = () => projectMembers(project);
    list('项目成员', null, { action: 'project_members', project }, (data) => {
      title.textContent = (data.name || '项目') + ' · 成员';
      if (data.can_manage)
        tools.append(btn('添加项目成员', () => projectCandidates(project, data.name, back)));
      empty(data.items);
      for (const m of data.items)
        listButton(
          titleOf(m),
          names[m.role_in_project],
          data.can_manage && m.role_in_project !== 'owner'
            ? () => {
                reset(titleOf(m), back);
                tools.append(
                  btn('更改项目角色', () => projectRole(project, data.name, m, false, back)),
                  btn('移除项目成员', () =>
                    confirm(
                      '移除项目成员',
                      data.name + ' · ' + titleOf(m),
                      { action: 'remove_project_member', project, member: m.user_id },
                      back,
                      back,
                    ),
                  ),
                );
              }
            : null,
        );
    });
  }
  function projectCandidates(project, name, back, query = '') {
    const draw = (items) => {
      search(
        '登录名或昵称（至少两个字符）',
        query,
        (q) => projectCandidates(project, name, back, q),
        2,
        100,
      );
      if (query) empty(items);
      for (const m of items)
        listButton(titleOf(m), m.username, () => projectRole(project, name, m, true, back));
    };
    if (query) list('选择项目成员', back, { action: 'project_candidates', project, keyword: query }, draw);
    else {
      reset('选择项目成员', back);
      draw([]);
    }
  }
  function projectRole(project, name, m, adding, back) {
    const role = roleField(['viewer', 'reviewer', 'owner']);
    if (m.role_in_project) role.control.value = m.role_in_project;
    const label = adding ? '添加项目成员' : '设置项目角色';
    edit(label, back, [role], (r) =>
      confirm(
        label,
        name + ' · ' + titleOf(m) + ' → ' + names[r],
        {
          action: adding ? 'add_project_member' : 'set_project_role',
          project,
          member: adding ? m.id : m.user_id,
          role: r,
        },
        back,
        back,
      ),
    );
  }
  async function open({ scope, enterprise, project, trigger } = {}) {
    if (dialog.open) return;
    origin = trigger || document.activeElement;
    dialog.showModal();
    const turn = reset('组织与项目', null);
    try {
      const me = await window.prismAccount.current();
      if (turn !== seq || !dialog.open) return;
      if (!me || (scope && me.scope !== scope)) {
        dialog.close();
        return;
      }
      session = me;
      if (project) {
        projectMembers(String(project));
        return;
      }
      if (!enterprise) {
        companies();
        return;
      }
      const rawCompanies = await call({ action: 'companies' });
      if (!current(turn)) return;
      const all = Array.isArray(rawCompanies)
        ? rawCompanies
        : (Array.isArray(rawCompanies?.companies)
          ? rawCompanies.companies
          : (Array.isArray(rawCompanies?.items) ? rawCompanies.items : []));
      company = all.find((x) => String(x.id) === String(enterprise));
      if (!company) {
        status.textContent = '当前账户无法访问该企业。';
        return;
      }
      companyHome();
    } catch (e) {
      if (turn === seq && dialog.open) status.textContent = problem(e);
    }
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    ++seq;
    session = null;
    company = null;
    tools.replaceChildren();
    body.replaceChildren();
    status.textContent = '';
    title.textContent = '';
    if (origin?.isConnected) origin.focus({ preventScroll: true });
    origin = null;
  });
  window.addEventListener('prism:account-changed', () => {
    if (dialog.open) dialog.close();
  });
  window.prismOrgActions = Object.freeze({ open });
})();
