(() => {
  'use strict';
  const sheet = document.createElement('dialog');
  sheet.className = 'app-sheet';
  sheet.id = 'desktop-beta-codes';
  sheet.setAttribute('aria-labelledby', 'beta-heading');
  sheet.innerHTML =
    '<section class="library-shell"><header class="library-toolbar"><h2 id="beta-heading" tabindex="-1">内测码</h2><button data-close type="button">关闭</button></header><p role="status"></p><div data-body></div></section>';
  document.body.append(sheet);
  const body = sheet.querySelector('[data-body]');
  const note = sheet.querySelector('[role=status]');
  const heading = sheet.querySelector('h2');
  const close = sheet.querySelector('[data-close]');
  const labels = {
    active: '可使用',
    used: '已使用',
    revoked: '已撤销',
    expired: '已过期',
  };
  let writeEpoch = 0,
    scope,
    origin,
    revision = 0,
    page = 1,
    status = '',
    writing = false;
  const el = (type, text) => {
    const node = document.createElement(type);
    if (text != null) node.textContent = text;
    return node;
  };
  function btn(text, run) {
    const node = el('button', text);
    node.type = 'button';
    node.addEventListener('click', run);
    return node;
  }
  function screen(title) {
    heading.textContent = title;
    body.replaceChildren();
    note.textContent = '';
    heading.focus();
    return ++revision;
  }
  const valid = (id) =>
    sheet.open && id === revision && scope === window.prismAccount.scope();
  const call = (request) =>
    window.__TAURI__.core.invoke('workspace_beta_codes', { scope, request });
  function field(parent, label, control) {
    const wrap = el('label', label);
    wrap.append(control);
    parent.append(wrap);
  }
  async function commit(id, request) {
    if (!valid(id) || writing) return;
    const write = ++writeEpoch;
    writing = true;
    close.disabled = true;
    body.querySelectorAll('button,input').forEach((e) => {
      e.disabled = true;
    });
    note.textContent = '正在提交…';
    try {
      const result = await call(request);
      if (!valid(id)) return;
      if (request.action === 'generate') {
        screen('保存内测码');
        note.textContent = '明文仅在这里显示一次。关闭前请保存。';
        const codes = el('textarea');
        codes.readOnly = true;
        codes.value = result.codes.join('\n');
        codes.rows = Math.min(8, result.codes.length + 1);
        field(body, '本次生成的内测码', codes);
        body.append(
          btn('复制', async () => {
            const current = revision;
            try {
              await navigator.clipboard.writeText(codes.value);
              if (valid(current)) note.textContent = '已复制。';
            } catch {
              if (valid(current)) {
                codes.focus();
                codes.select();
                note.textContent = '已选中，可按 ⌘C 复制。';
              }
            }
          }),
          btn('完成', () => {
            page = 1;
            void list();
          }),
        );
      } else {
        await list('操作已完成。');
      }
    } catch (error) {
      if (valid(id)) {
        screen('核对内测码');
        note.textContent =
          String(error?.message || error) + ' 请先刷新列表核对结果。';
        body.append(btn('刷新列表', () => list()));
      }
    } finally {
      if (
        sheet.open &&
        scope === window.prismAccount.scope() &&
        write === writeEpoch
      ) {
        writing = false;
        close.disabled = false;
      }
    }
  }
  function form() {
    const id = screen('生成内测码'),
      form = el('form');
    form.className = 'library-form';
    const number = (name, value, max) => {
      const input = el('input');
      input.type = 'number';
      input.min = '1';
      input.max = String(max);
      input.value = value;
      input.required = true;
      field(form, name, input);
      return input;
    };
    const count = number('数量', '1', 100),
      days = number('有效天数', '7', 90),
      label = el('input');
    label.maxLength = 100;
    field(form, '备注（选填）', label);
    const save = el('button', '生成');
    save.type = 'submit';
    save.className = 'primary';
    form.append(
      btn('返回', () => list()),
      save,
    );
    body.append(form);
    count.focus();
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (form.reportValidity())
        void commit(id, {
          action: 'generate',
          count: count.valueAsNumber,
          days: days.valueAsNumber,
          label: label.value.trim(),
        });
    });
  }
  async function confirm(row, action) {
    const verb = action === 'revoke' ? '撤销' : '删除';
    const detailMsg = action === 'delete'
      ? `将永久删除内测码 ${row.display_prefix}（${labels[row.status]}），删除后无法恢复。`
      : `确认撤销内测码 ${row.display_prefix}？撤销后此码无法继续用于注册。`;
    const ok = await (window.prismUX?.confirm
      ? window.prismUX.confirm({
          title: `${verb}内测码`,
          message: detailMsg,
          okLabel: `确认${verb}`,
          cancelLabel: '取消',
          destructive: true,
        })
      : Promise.resolve(true));
    if (!ok) return;
    await commit(generation, { action, id: row.id });
  }
  async function list(message = '') {
    const id = screen('内测码');
    note.textContent = '正在读取…';
    try {
      const data = await call({ action: 'list', page, status: status || null });
      if (!valid(id)) return;
      if (!data.items.length && page > 1) {
        page--;
        return list(message);
      }
      note.textContent =
        (message ? message + ' ' : '') + '共 ' + data.total + ' 条';
      const toolbar = el('div');
      toolbar.className = 'dialog-actions';
      const filter = el('select');
      filter.setAttribute('aria-label', '内测码状态');
      for (const [key, name] of Object.entries({ '': '全部状态', ...labels }))
        filter.add(new Option(name, key));
      filter.value = status;
      filter.onchange = () => {
        status = filter.value;
        page = 1;
        void list();
      };
      toolbar.append(filter, btn('生成内测码', form));
      body.append(toolbar);
      for (const row of data.items) {
        const item = el('article');
        item.className = 'library-item';
        item.append(
          el('strong', row.display_prefix),
          el(
            'small',
            [
              labels[row.status],
              row.label,
              '有效期至 ' + row.expires_at.slice(0, 10),
              row.used_by ? '使用账号 ' + row.used_by : null,
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        );
        if (row.status === 'active')
          item.append(btn('撤销', () => confirm(row, 'revoke')));
        if (data.can_delete)
          item.append(btn('删除', () => confirm(row, 'delete')));
        body.append(item);
      }
      if (!data.items.length) body.append(el('p', '没有符合条件的内测码。'));
      if (page > 1)
        body.append(
          btn('上一页', () => {
            page--;
            void list();
          }),
        );
      if (data.more)
        body.append(
          btn('下一页', () => {
            page++;
            void list();
          }),
        );
    } catch (error) {
      if (valid(id)) {
        note.textContent = String(error?.message || error);
        body.append(btn('重试', () => list()));
      }
    }
  }
  close.onclick = () => sheet.close();
  sheet.addEventListener('cancel', (e) => {
    if (writing) e.preventDefault();
  });
  sheet.addEventListener('close', () => {
    if (sheet.open) return;
    revision++;
    writeEpoch++;
    scope = null;
    writing = false;
    close.disabled = false;
    body.replaceChildren();
    note.textContent = '';
    if (!document.querySelector('dialog[open]') && origin?.isConnected)
      origin.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    revision++;
    writeEpoch++;
    scope = null;
    body.replaceChildren();
    if (sheet.open) sheet.close();
  });
  window.prismBetaCodes = Object.freeze({
    open(trigger) {
      if (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]')) return;
      scope = window.prismAccount.scope();
      if (!scope) return;
      origin = trigger;
      page = 1;
      status = '';
      writing = false;
      close.disabled = false;
      sheet.showModal();
      void list();
    },
  });
})();
