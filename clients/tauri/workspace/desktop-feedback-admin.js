(() => {
  'use strict';
  const statusNames = {
    new: '待查看',
    read: '已读',
    replied: '已回复',
    closed: '已关闭',
  };
  const typeNames = {
    suggestion: '建议',
    complaint: '投诉',
    praise: '表扬',
    bug: '故障',
    other: '其他',
  };
  const el = (name, text) => {
    const n = document.createElement(name);
    if (text != null) n.textContent = text;
    return n;
  };
  const dialog = el('dialog');
  dialog.id = 'desktop-feedback-admin';
  dialog.className = 'app-sheet';
  dialog.setAttribute('aria-labelledby', 'feedback-admin-title');
  dialog.innerHTML =
    '<section class="library-shell"><header class="library-toolbar"><button data-back type="button">返回</button><h2 tabindex="-1" id="feedback-admin-title"></h2><button type="button" data-close>关闭</button></header><p role="status" aria-live="polite"></p><div data-body></div></section>';
  document.body.append(dialog);
  const body = dialog.querySelector('[data-body]'),
    heading = dialog.querySelector('h2'),
    note = dialog.querySelector('[role=status]');
  const back = dialog.querySelector('[data-back]'),
    close = dialog.querySelector('[data-close]');
  let scope,
    turn = 0,
    origin,
    prior,
    busy = false,
    page = 1,
    status = null,
    type = null,
    selected;
  const valid = (v) =>
    turn === v && dialog.open && scope === window.prismAccount.scope();
  const request = (r) =>
    window.__TAURI__.core.invoke('workspace_feedback_admin', {
      scope,
      request: r,
    });
  const button = (text, fn) => {
    const b = el('button', text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  function lock(value) {
    busy = value;
    back.disabled = close.disabled = value;
    dialog.setAttribute('aria-busy', String(value));
  }
  function panel(title, previous) {
    turn++;
    lock(false);
    body.replaceChildren();
    heading.textContent = title;
    prior = previous;
    back.hidden = !previous;
    note.textContent = '';
    heading.focus();
    return turn;
  }
  function fail(v, e, retry) {
    if (!valid(v)) return;
    lock(false);
    body.replaceChildren(button('重新读取', retry));
    note.textContent = String(e?.message || e);
  }
  function select(values, value, all) {
    const s = el('select');
    if (all) s.add(new Option(all, ''));
    for (const [v, text] of Object.entries(values)) s.add(new Option(text, v));
    s.value = value || '';
    return s;
  }
  function field(text, input) {
    const l = el('label', text);
    l.append(input);
    return l;
  }
  function form(fields, caption, fn) {
    const f = el('form');
    f.className = 'library-form';
    const save = el('button', caption);
    save.className = 'primary';
    save.type = 'submit';
    f.append(...fields, save);
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!busy && f.reportValidity()) fn();
    });
    return f;
  }
  async function list() {
    const v = panel('用户反馈', null);
    note.textContent = '正在读取反馈…';
    try {
      const [data, metrics] = await Promise.all([
        request({ action: 'list', page, status, feedback_type: type }),
        request({ action: 'stats' }),
      ]);
      if (!valid(v)) return;
      if (page > 1 && page > data.pages && !data.items.length) {
        page = Math.max(1, data.pages);
        return list();
      }
      const numbers = el('dl');
      numbers.className = 'library-fields';
      for (const [k, label] of Object.entries(statusNames))
        numbers.append(el('dt', label), el('dd', metrics[k]));
      note.textContent = '当前筛选共 ' + data.total + ' 条';
      body.append(numbers, button('筛选', filters));
      const rows = el('ul');
      rows.className = 'library-list';
      let focus;
      for (const row of data.items) {
        const li = el('li'),
          entry = button(row.content.slice(0, 100) || '反馈 #' + row.id, () => {
            selected = row.id;
            openDetail(row.id);
          });
        li.append(
          entry,
          el(
            'small',
            [
              typeNames[row.feedback_type],
              statusNames[row.status],
              row.create_time?.slice(0, 10),
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        );
        rows.append(li);
        if (row.id === selected) focus = entry;
      }
      body.append(rows);
      if (!rows.childElementCount) body.append(el('p', '没有符合条件的反馈。'));
      if (page > 1)
        body.append(
          button('上一页', () => {
            page--;
            list();
          }),
        );
      if (page < data.pages)
        body.append(
          button('下一页', () => {
            page++;
            list();
          }),
        );
      focus?.focus();
    } catch (e) {
      fail(v, e, list);
    }
  }
  function filters() {
    panel('筛选反馈', list);
    const kind = select(typeNames, type, '全部类型'),
      state = select(statusNames, status, '全部状态');
    body.append(
      form([field('类型', kind), field('状态', state)], '应用', () => {
        type = kind.value || null;
        status = state.value || null;
        page = 1;
        selected = null;
        list();
      }),
    );
    kind.focus();
  }
  async function openDetail(id, expected) {
    const v = panel('反馈详情', list);
    note.textContent = '正在读取详情…';
    try {
      const data = await request({ action: 'detail', id });
      if (!valid(v)) return;
      if (data.id !== id) throw Error('回读编号不一致。');
      note.textContent = expected
        ? Object.entries(expected).every(
            ([k, value]) => (data[k] ?? '') === value,
          )
          ? '已核对保存结果。'
          : '当前处理记录与提交值不同，请核对。'
        : '';
      const dl = el('dl');
      dl.className = 'library-fields';
      for (const [label, val] of [
        ['反馈内容', data.content],
        ['类型', typeNames[data.feedback_type]],
        ['状态', statusNames[data.status]],
        ['提交用户', data.user_id],
        ['联系方式', data.contact],
        ['管理员回复', data.admin_reply],
        ['处理人', data.handled_by],
        ['处理时间', data.handled_at],
        ['提交时间', data.create_time],
      ]) {
        if (val != null && val !== '')
          dl.append(el('dt', label), el('dd', val));
      }
      body.append(dl);
      if (data.status === 'new')
        body.append(
          button('标记已读', () =>
            submit(v, id, { action: 'mark_read', id }, { status: 'read' }),
          ),
        );
      body.append(button('处理反馈', () => edit(data)));
    } catch (e) {
      fail(v, e, () => openDetail(id, expected));
    }
  }
  function edit(data) {
    const v = panel('处理反馈', () => openDetail(data.id)),
      reply = el('textarea'),
      state = select(statusNames, data.status);
    reply.maxLength = 20000;
    reply.rows = 6;
    reply.value = data.admin_reply || '';
    let stateChosen = false;
    state.addEventListener('change', () => {
      stateChosen = true;
    });
    reply.addEventListener('input', () => {
      if (!stateChosen)
        state.value =
          reply.value.trim() &&
          reply.value.trim() !== (data.admin_reply || '').trim()
            ? 'replied'
            : data.status;
    });
    body.append(
      form(
        [field('管理员回复', reply), field('处理状态', state)],
        '保存',
        () => {
          const changes = {};
          if ((data.admin_reply || '').trim() !== reply.value.trim())
            changes.admin_reply = reply.value.trim();
          if (state.value !== data.status) changes.status = state.value;
          if (state.value === 'replied' && !reply.value.trim()) {
            note.textContent = '请填写回复内容。';
            reply.focus();
            return;
          }
          if (!Object.keys(changes).length) {
            openDetail(data.id);
            return;
          }
          submit(
            v,
            data.id,
            { action: 'reply', id: data.id, changes },
            { ...changes, status: state.value },
          );
        },
      ),
    );
    reply.focus();
  }
  async function submit(v, id, r, expected) {
    if (!valid(v) || busy) return;
    lock(true);
    body
      .querySelectorAll('button,textarea,select')
      .forEach((n) => (n.disabled = true));
    note.textContent = '正在保存…';
    try {
      await request(r);
      if (valid(v)) await openDetail(id, expected);
    } catch (e) {
      fail(v, e, () => openDetail(id, expected));
    }
  }
  function clear() {
    turn++;
    scope = null;
    prior = null;
    selected = null;
    body.replaceChildren();
    heading.textContent = note.textContent = '';
    lock(false);
  }
  back.addEventListener('click', () => {
    if (!busy) prior?.();
  });
  close.addEventListener('click', () => {
    if (!busy) dialog.close();
  });
  dialog.addEventListener('cancel', (e) => {
    if (busy) e.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    clear();
    if (!document.querySelector('dialog[open]') && origin?.isConnected)
      origin.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    clear();
    if (dialog.open) dialog.close();
  });
  window.prismFeedbackAdmin = Object.freeze({
    async open(trigger) {
      if (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]')) return;
      origin = trigger || document.activeElement;
      page = 1;
      status = type = selected = null;
      dialog.showModal();
      const v = panel('用户反馈', null);
      try {
        const person = await window.prismAccount.current();
        if (turn !== v || !dialog.open) return;
        scope = person?.scope;
        if (!scope) {
          note.textContent = '请先登录管理账号。';
          return;
        }
        await list();
      } catch (e) {
        if (turn === v && dialog.open)
          note.textContent = String(e?.message || e);
      }
    },
  });
})();
