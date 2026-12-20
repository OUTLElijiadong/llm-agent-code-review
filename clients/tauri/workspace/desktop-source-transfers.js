(() => {
  'use strict';
  const el = (tag, text) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    return n;
  };
  function button(name, run) {
    const b = el('button', name);
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  }
  window.prismSourceTransfers = Object.freeze({
    async attach(body, { scope, project, items, active, refresh }) {
      const current = () => active() && scope === window.prismAccount.scope();
      const call = (action, fields = {}) =>
        window.__TAURI__.core.invoke('workspace_source_transfers', {
          scope,
          request: { action, project, ...fields },
        });
      const slot = el('div');
      body.append(slot);
      let busy = false;
      async function probe() {
        if (!current()) return;
        slot.replaceChildren();
        try {
          const options = await call('options');
          if (!current()) return;
          if (options.upload || (options.download && items.length))
            slot.append(button('文件传输', () => open(options)));
        } catch {
          if (current()) slot.append(button('重新读取文件传输权限', probe));
        }
      }
      function open(options) {
        if (!current()) return;
        body.replaceChildren();
        const back = button('返回文件列表', refresh);
        const heading = el('h3', options.name + ' · 文件传输');
        heading.tabIndex = -1;
        const operations = el('div'),
          status = el('p');
        status.setAttribute('role', 'status');
        operations.className = 'library-form';
        body.append(heading, back, operations, status);
        heading.focus();
        function locked(value) {
          busy = value;
          back.disabled = value;
          operations.querySelectorAll('button,select').forEach((n) => {
            n.disabled = value;
          });
        }
        async function transfer(action, fields) {
          if (!current() || busy) return;
          locked(true);
          status.textContent = '等待系统文件窗口…';
          try {
            const result = await call(action, fields);
            if (!current()) return;
            if (result.status === 'cancelled') status.textContent = '已取消。';
            else if (action === 'upload' && result.status === 'uploaded') {
              const notice =
                '已上传「' + result.name + '」，当前版本 ' + result.version + '。';
              status.textContent = notice;
              window.prismUX?.toast?.(notice);
              operations.replaceChildren();
              back.textContent = '刷新文件列表';
              // 上传成功后直接重读文件列表，避免继续显示旧的「这个项目暂无文件。」
              refresh();
              return;
            } else if (action === 'upload' && result.status === 'quarantined') {
              status.textContent = '服务器已将上传文件隔离。';
              window.prismUX?.toast?.('上传文件已被隔离，请刷新列表核对。');
              operations.replaceChildren();
              back.textContent = '刷新文件列表';
              refresh();
              return;
            } else if (action === 'download' && result.status === 'saved')
              status.textContent = '已保存并核对文件摘要。';
            else throw Error('传输回执无法核对，请刷新文件列表。');
          } catch (error) {
            if (!current()) return;
            status.textContent = error?.message || String(error);
            if (action === 'upload') {
              operations.replaceChildren();
              back.textContent = '刷新文件列表';
            }
          } finally {
            if (current()) locked(false);
          }
        }
        if (options.upload)
          operations.append(
            button('选择本机文件上传', () => transfer('upload')),
          );
        if (options.download && items.length) {
          const label = el('label', '下载本页文件');
          const select = el('select');
          label.append(select);
          for (const file of items) {
            const option = el(
              'option',
              file.label + (file.binary ? ' · 原始文件' : ' · UTF-8 文本副本'),
            );
            option.value = file.id;
            select.append(option);
          }
          operations.append(
            label,
            button('选择保存位置', () =>
              transfer('download', { file: select.value }),
            ),
          );
        }
      }
      await probe();
    },
  });
})();
