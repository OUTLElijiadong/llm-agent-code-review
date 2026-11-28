(() => {
  'use strict';
  const node = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  function button(label, action) {
    const b = node('button', label);
    b.type = 'button';
    b.addEventListener('click', action);
    return b;
  }
  const sheet = node('dialog', null, 'app-sheet');
  sheet.id = 'desktop-report-templates';
  const shell = node('section', null, 'library-shell'),
    header = node('header', null, 'library-toolbar');
  const title = node('h2', '报告模板');
  title.id = 'template-title';
  title.tabIndex = -1;
  sheet.setAttribute('aria-labelledby', title.id);
  const close = button('关闭', () => sheet.close());
  header.append(title, close);
  const status = node('p');
  status.setAttribute('role', 'status');
  const body = node('div');
  shell.append(header, status, body);
  sheet.append(shell);
  document.body.append(sheet);
  const types = {
    simple: '精简',
    detailed: '详细',
    compliance: '合规',
    custom: '自定义',
  };
  let origin,
    scope,
    revision = 0,
    busy = false;
  const current = (r) =>
    sheet.open && r === revision && window.prismAccount.scope() === scope;
  const call = (action, fields = {}) =>
    window.__TAURI__.core.invoke('workspace_report_templates', {
      scope,
      request: { action, ...fields },
    });
  function scene(label) {
    title.textContent = label;
    title.focus();
    status.textContent = '';
    body.replaceChildren();
    lock(false);
    return ++revision;
  }
  function lock(on) {
    busy = on;
    close.disabled = on;
    sheet.setAttribute('aria-busy', String(on));
  }
  async function list(verify) {
    const r = scene('报告模板');
    status.textContent = '正在读取模板…';
    try {
      const { items } = await call('list');
      if (!current(r)) return;
      status.textContent = '';
      if (verify) {
        const record = items.find((x) => x.id === verify.id);
        if (
          verify.deleted
            ? record
            : !record || record.revision !== verify.revision
        ) {
          status.textContent = '当前列表与写入回执不同，请核对最新记录。';
        } else
          status.textContent = verify.deleted
            ? '已核实模板删除。'
            : '已保存并读取模板。';
      }
      body.append(
        button('新建模板', () => edit(null)),
        button('刷新', () => list()),
      );
      if (!items.length) {
        body.append(node('p', '暂无模板。'));
        return;
      }
      const rows = node('ul', null, 'library-list');
      for (const row of items) {
        const li = node('li');
        li.append(
          button(row.name, () => detail(row)),
          node(
            'small',
            [types[row.type] || row.type, row.is_builtin ? '内置' : null]
              .filter(Boolean)
              .join(' · '),
          ),
        );
        rows.append(li);
      }
      body.append(rows);
    } catch (e) {
      if (!current(r)) return;
      status.textContent = e?.message || String(e);
      body.append(button('重新读取', () => list(verify)));
    }
  }
  function detail(row) {
    scene(row.name);
    body.append(button('返回列表', () => list()));
    if (row.owned === true)
      body.append(
        button('编辑模板', () => edit(row)),
        button('删除模板', () => confirmDelete(row)),
      );
    body.append(node('p', types[row.type] || row.type));
    if (row.description) body.append(node('p', row.description));
    const source = node('pre', row.content, 'library-source');
    source.tabIndex = 0;
    source.setAttribute('aria-label', '模板原文');
    body.append(source);
  }
  function failed(error) {
    status.textContent =
      (error?.message || String(error)) + ' 请先核对列表中的实际记录。';
    body.replaceChildren(button('核对模板列表', () => list()));
  }
  function edit(row) {
    const r = scene(row ? '编辑模板' : '新建模板');
    const form = node('form', null, 'library-form');
    const field = (label, input) => {
      const l = node('label', label);
      l.append(input);
      form.append(l);
      input.setAttribute('aria-label', label);
      return input;
    };
    const name = field('名称', node('input')),
      kind = field('类型', node('select')),
      description = field('说明', node('input')),
      content = field('模板正文', node('textarea'));
    for (const [key, val] of Object.entries(types)) {
      const o = node('option', val);
      o.value = key;
      kind.append(o);
    }
    content.rows = 9;
    content.maxLength = 262144;
    description.maxLength = 255;
    name.maxLength = 128;
    name.required = content.required = true;
    name.value = row?.name || '';
    kind.value = row?.type || 'custom';
    description.value = row?.description || '';
    content.value = row?.content || '';
    const cancel = button('取消', () => (row ? detail(row) : list()));
    const save = node('button', '保存');
    save.type = 'submit';
    form.append(cancel, save);
    body.append(form);
    name.focus();
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!current(r) || busy || !form.reportValidity()) return;
      const draft = {
        name: name.value.trim(),
        type: kind.value,
        description: description.value,
        content: content.value,
      };
      if (!draft.name || !draft.content.trim()) {
        status.textContent = '请输入名称和模板正文。';
        return;
      }
      lock(true);
      save.disabled = cancel.disabled = true;
      status.textContent = '正在保存…';
      try {
        const receipt = await call(
          row ? 'update' : 'create',
          row ? { id: row.id, revision: row.revision, draft } : { draft },
        );
        if (current(r)) await list(receipt);
      } catch (e) {
        if (current(r)) failed(e);
      } finally {
        if (current(r)) lock(false);
      }
    });
  }
  function confirmDelete(row) {
    const r = scene('删除模板');
    const cancel = button('取消', () => detail(row)),
      remove = button('确认删除', async () => {
        if (!current(r) || busy) return;
        lock(true);
        cancel.disabled = remove.disabled = true;
        try {
          const result = await call('delete', {
            id: row.id,
            revision: row.revision,
            confirmed: true,
          });
          if (current(r)) await list(result);
        } catch (e) {
          if (current(r)) failed(e);
        } finally {
          if (current(r)) lock(false);
        }
      });
    body.append(node('p', '删除“' + row.name + '”？'), cancel, remove);
    cancel.focus();
  }
  window.prismReportTemplates = Object.freeze({
    async open(trigger) {
      if (sheet.open) return;
      const s = window.prismAccount.scope();
      if (!s) return;
      origin = trigger;
      scope = s;
      sheet.showModal();
      await list();
    },
  });
  sheet.addEventListener('cancel', (e) => {
    if (busy) e.preventDefault();
  });
  window.addEventListener('prism:account-changed', () => {
    if (sheet.open) sheet.close();
  });
  sheet.addEventListener('close', () => {
    if (sheet.open) return;
    ++revision;
    scope = null;
    body.replaceChildren();
    status.textContent = '';
    lock(false);
    if (origin?.isConnected && origin.getClientRects().length)
      origin.focus({ preventScroll: true });
    origin = null;
  });
})();
