(() => {
  'use strict';
  const node = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  const button = (label, run) => {
    const b = node('button', label);
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  };
  function attach(body, { scope, file, version, active }) {
    const root = node('section', undefined, 'library-group');
    body.prepend(root);
    const initial = button('与当前版本比较', () => load(1, null));
    const msg = node('p');
    msg.setAttribute('role', 'status');
    const output = node('div');
    root.append(initial, msg, output);
    let generation = 0;
    const valid = (g) =>
      root.isConnected &&
      active() &&
      scope === window.prismAccount.scope() &&
      generation === g;
    const request = (action, args) =>
      window.__TAURI__.core.invoke('workspace_version_actions', {
        scope,
        request: { file, version, action, ...args },
      });
    async function load(page, expected) {
      const g = ++generation;
      initial.disabled = true;
      output.replaceChildren();
      msg.textContent = '正在核对文件版本…';
      try {
        const d = await request('compare', { page, expected });
        if (!valid(g)) return;
        initial.textContent = '重新比较';
        msg.textContent = '';
        const title = node('h4', '当前 v' + d.current + ' 与所选 v' + version);
        title.tabIndex = -1;
        output.append(title);
        title.focus();
        if (!d.original_count && !d.target_count) {
          msg.textContent = '两个版本的正文相同。';
          return;
        }
        const columns = node('div', undefined, 'library-compare-grid');
        function pane(caption, rows, count) {
          const group = node('section');
          group.append(node('h5', caption + ' · 变化区段 ' + count + ' 行'));
          const code = node('pre', undefined, 'library-source library-compare-pane');
          code.tabIndex = 0;
          code.setAttribute('aria-label', caption);
          code.textContent = rows
            .map((line, i) => {
              const end = line.endsWith('\r\n')
                ? ' ⏎ CRLF'
                : line.endsWith('\n')
                  ? ''
                  : ' ⟵ 行末无换行';
              return (
                String(i + d.first) + '  ' + line.replace(/\r?\n$/, '') + end
              );
            })
            .join('\n');
          group.append(code);
          return group;
        }
        columns.append(
          pane('当前版本', d.before, d.original_count),
          pane('历史版本', d.after, d.target_count),
        );
        output.append(columns);
        if (page > 1)
          output.append(button('上一页差异', () => load(page - 1, d.current)));
        if (d.more)
          output.append(button('下一页差异', () => load(page + 1, d.current)));
        if (d.writable)
          output.append(button('还原为此版本', () => confirm(d.current)));
      } catch (e) {
        if (valid(g)) msg.textContent = e?.message || String(e);
      } finally {
        if (valid(g)) initial.disabled = false;
      }
    }
    function confirm(expected) {
      const g = ++generation;
      initial.disabled = true;
      const cancel = button('取消', () => load(1, expected));
      const save = button('确认创建新版本', async () => {
        if (save.disabled || !valid(g)) return;
        if (window.prismUX?.confirm) {
          const agreed = await window.prismUX.confirm({
            title: '确认还原版本',
            message: `将基于当前 v${expected} 之前选中的历史快照创建新版本，请确认操作。`,
            okLabel: '确认还原',
            cancelLabel: '取消',
            destructive: true,
          });
          if (!agreed || !valid(g)) return;
        }
        save.disabled = cancel.disabled = true;
        msg.textContent = '正在创建新版本…';
        try {
          const receipt = await request('restore', {
            expected,
            confirmed: true,
          });
          if (!valid(g)) return;
          if (receipt.version !== expected + 1)
            throw new Error('写入回执需要核对。');
          await verify(expected, true);
        } catch (e) {
          if (!valid(g)) return;
          msg.textContent = (e?.message || String(e)) + ' 请核对版本记录。';
          output.replaceChildren(
            button('核对新版本', () => verify(expected, false)),
          );
          initial.disabled = false;
        }
      });
      msg.textContent =
        '保留当前 v' +
        expected +
        ' 的历史记录，将 v' +
        version +
        ' 的正文保存为 v' +
        (expected + 1) +
        '。';
      output.replaceChildren(cancel, save);
      cancel.focus();
    }
    async function verify(expected, acknowledged) {
      const g = ++generation;
      initial.disabled = true;
      output.replaceChildren();
      try {
        const result = await request('verify', { expected });
        if (valid(g))
          msg.textContent =
            (acknowledged ? '还原已保存。' : '已核对版本记录。') +
            'v' +
            result.version +
            ' 与所选 v' +
            version +
            ' 正文一致，当前为 v' +
            result.current +
            '。';
      } catch (e) {
        if (valid(g)) {
          msg.textContent = e?.message || String(e);
          output.append(
            button('重新核对新版本', () => verify(expected, acknowledged)),
          );
        }
      } finally {
        if (valid(g)) initial.disabled = false;
      }
    }
  }
  // Textareas expose LF even when the source contains CRLF. Preserve the
  // original separators on untouched prefix and suffix lines.
  function sourceText(edited, original) {
    const separators = original.match(/\r\n|\r|\n/g) || [];
    const base = original.split(/\r\n|\r|\n/);
    const lines = edited.split('\n');
    let first = 0, tail = 0;
    while (first < Math.min(base.length, lines.length) && base[first] === lines[first]) first++;
    while (tail < Math.min(base.length, lines.length) - first &&
      base[base.length - 1 - tail] === lines[lines.length - 1 - tail]) tail++;
    return lines.map((line, i) => {
      if (i === lines.length - 1) return line;
      const index = i >= lines.length - tail ? base.length - (lines.length - i) : i;
      return line + (separators[index] || separators[first - 1] || separators[0] || '\n');
    }).join('');
  }

  function attachEditor(body, { scope, file, active, onDeleted }) {
    const host = node('section', undefined, 'library-group');
    const open = button('查看当前云端文件', () => load());
    const message = node('p');
    message.setAttribute('role', 'status');
    const panel = node('div');
    host.append(open, message, panel);
    body.prepend(host);
    let turn = 0;
    const valid = n => host.isConnected && active() && scope === window.prismAccount.scope() && n === turn;
    const call = (action, args = {}) => window.__TAURI__.core.invoke('workspace_version_actions', {
      scope, request: { action, file, ...args },
    });
    async function load() {
      const n = ++turn;
      open.disabled = true;
      message.textContent = '正在读取当前版本…';
      try {
        const current = await call('current');
        if (!valid(n)) return;
        open.hidden = true;
        edit(current, current.content);
      } catch (err) {
        if (valid(n)) { message.textContent = String(err?.message || err); open.disabled = false; }
      }
    }
    function edit(base, text) {
      const n = ++turn;
      panel.replaceChildren();
      message.textContent = `${base.name} · 当前 v${base.version}`;
      const input = node('textarea', undefined, 'library-editor-textarea');
      input.setAttribute('aria-label', '当前文件正文');
      input.spellcheck = false;
      input.rows = 12;
      input.value = text;
      input.readOnly = !base.can_edit;
      const actions = node('div', undefined, 'library-actions');
      panel.append(input, actions);
      const lock = () => { input.readOnly = true; actions.replaceChildren(); };
      const done = (version, current) => {
        message.textContent = `已核对历史 v${version} 与本次草稿一致，当前为 v${current}。`;
        actions.replaceChildren(button('重新读取当前文件', load));
      };
      function uncertain(problem, content) {
        message.textContent = String(problem?.message || problem) + ' 当前草稿已保留。';
        actions.replaceChildren(
          button('核对新版本', () => verify(content)),
          button('对照最新正文', async () => {
            if (!valid(n)) return;
            actions.replaceChildren();
            try {
              const current = await call('current');
              if (!valid(n)) return;
              const upstream = node('pre', current.content, 'library-source');
              upstream.setAttribute('aria-label', '服务器最新正文');
              panel.append(upstream);
              message.textContent = `上方是你的草稿，下方是服务器 v${current.version}。请对照后继续编辑。`;
              if (current.can_edit) actions.append(button(`基于 v${current.version} 继续编辑草稿`, () => edit(current, content)));
            } catch (err) { if (valid(n)) uncertain(err, content); }
          }),
        );
      }
      async function verify(content) {
        if (!valid(n)) return;
        actions.replaceChildren();
        message.textContent = '正在核对保存后的版本记录…';
        try {
          const result = await call('verify_save', { expected: base.version, content });
          if (valid(n)) done(result.version, result.current);
        } catch (err) { if (valid(n)) uncertain(err, content); }
      }
      if (base.can_edit) actions.append(button('保存为新版本', async () => {
        if (!valid(n)) return;
        const content = sourceText(input.value, base.content);
        if (content === base.content) { message.textContent = '正文没有变化。'; return; }
        lock();
        message.textContent = '正在保存草稿…';
        try {
          const result = await call('save_current', { expected: base.version, content });
          if (!valid(n)) return;
          if (result.version !== base.version + 1) throw Error('写入回执与预期版本不一致。');
          await verify(content);
        } catch (err) { if (valid(n)) uncertain(err, content); }
      }));
      if (base.can_delete) actions.append(button('删除当前文件', () => {
        const draft = sourceText(input.value, base.content);
        lock();
        message.textContent = `确认删除「${base.name}」的当前版本 v${base.version}？` +
          (draft === base.content ? '' : ' 此处的草稿还未保存。');
        const cancel = button('保留文件', () => edit(base, draft));
        const confirm = button('确认删除此版本', async () => {
          if (!valid(n) || confirm.disabled) return;
          confirm.disabled = cancel.disabled = true;
          try {
            const receipt = await call('delete_current', { expected: base.version, confirmed: true });
            if (!valid(n)) return;
            if (receipt.deleted_version !== base.version) throw Error('删除回执需要核对。');
            panel.replaceChildren();
            message.textContent = `已删除「${base.name}」v${base.version}。`;
            if (onDeleted) panel.append(button('返回文件列表', () => onDeleted(base.project)));
          } catch (err) {
            if (!valid(n)) return;
            message.textContent = String(err?.message || err) + ' 请核对当前文件状态。';
            const check = button('核对文件状态', async () => {
              check.disabled = true;
              try {
                const result = await call('check_deleted');
                if (!valid(n)) return;
                message.textContent = result.visible ? `文件仍存在，当前为 v${result.version}。` : '此账号已无法读取该文件。';
                if (result.visible) actions.replaceChildren(button('重新读取当前文件', async () => {
                  const current = await call('current').catch(error => {
                    if (valid(n)) message.textContent = String(error?.message || error);
                    return null;
                  });
                  if (current && valid(n)) edit(current, draft === base.content ? current.content : draft);
                }));
              } catch (error) { if (valid(n)) message.textContent = String(error?.message || error); }
              finally { if (valid(n)) check.disabled = false; }
            });
            actions.replaceChildren(check);
          }
        });
        actions.append(cancel, confirm);
        cancel.focus();
      }));
      input.focus();
    }
  }
  window.prismVersionActions = Object.freeze({ attach, attachEditor });
})();
