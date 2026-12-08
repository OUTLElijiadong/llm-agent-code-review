((root) => {
  'use strict';

  function routeOmnibarQuery(rawQuery) {
    const q = String(rawQuery ?? '').trim();
    if (q.startsWith('>')) {
      return { mode: 'command', term: q.slice(1).trim(), label: '执行动作 (>)' };
    }
    if (q.startsWith('/')) {
      return { mode: 'search', term: q.slice(1).trim(), label: '全文搜索 (/)' };
    }
    if (q.startsWith('?')) {
      return { mode: 'butler', term: q.slice(1).trim(), label: '直接问小菱 (?)' };
    }
    return { mode: 'all', term: q, label: '全能搜索 · 支持 >动作 /全文 ?问小菱' };
  }

  const exportedApi = { routeOmnibarQuery };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportedApi;
  }
  if (typeof document === 'undefined') return;

  const backdrop = document.createElement('div');
  backdrop.id = 'prism-omnibar-backdrop';
  backdrop.className = 'prism-omnibar-backdrop';
  backdrop.hidden = true;
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', 'Prism 全能指挥栏');

  const panel = document.createElement('div');
  panel.className = 'prism-omnibar-panel';

  const head = document.createElement('div');
  head.className = 'prism-omnibar-head';
  const modeBadge = document.createElement('span');
  modeBadge.className = 'prism-omnibar-mode';
  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'prism-omnibar-input';
  input.placeholder = '跳转页面 / 打开文件 / >命令 / /全文搜索 / ?直接问小菱…';
  input.autocomplete = 'off';
  input.spellcheck = false;
  head.append(modeBadge, input);

  const list = document.createElement('ul');
  list.className = 'prism-omnibar-list';

  const foot = document.createElement('div');
  foot.className = 'prism-omnibar-foot';
  const hintLeft = document.createElement('span');
  hintLeft.textContent = '↑↓ 选择 · Enter 执行 · Esc 关闭';
  const hintRight = document.createElement('span');
  hintRight.textContent = '⌘K 随时呼出';
  foot.append(hintLeft, hintRight);

  panel.append(head, list, foot);
  backdrop.append(panel);
  document.body.append(backdrop);

  let items = [];
  let selectedIdx = 0;
  let searchTimer = 0;

  function isAdminRole() {
    return document.body.classList.contains('prism-role-admin')
      || ['admin', 'super_admin'].includes(root.prismRoleRights?.role);
  }

  function close() {
    backdrop.hidden = true;
    input.value = '';
    items = [];
  }

  function buildStaticItems(term) {
    const out = [];
    const low = term.toLowerCase();
    const isAdmin = isAdminRole();
    const commands = [
      { id: 'cmd-council', group: '协同与指令', title: '打开小菱协同群与审批流', run: () => root.prismCouncil?.openStage?.() },
      { id: 'cmd-butler', group: '协同与指令', title: '展开 / 收起小菱专属管家', run: () => document.getElementById('workspace-chat')?.click() },
      { id: 'cmd-theme', group: '偏好', title: '切换浅色 / 深色 / 跟随系统外观', run: () => document.getElementById('theme-cycle-btn')?.click() },
      { id: 'cmd-settings', group: '偏好', title: '打开工作区设置', run: () => document.getElementById('workspace-options')?.click() },
      { id: 'cmd-shortcuts', group: '帮助', title: '查看全部快捷键清单', run: () => root.prismShellUpdate?.openShortcutsModal?.() },
    ];
    if (!isAdmin) {
      commands.push(
        { id: 'cmd-choose', group: '工作区', title: '打开本地项目文件夹 (⌘O)', run: () => document.getElementById('choose')?.click() },
        { id: 'cmd-review', group: '审查', title: '本地批量预检改动文件', run: () => document.getElementById('git-batch-review-btn')?.click() },
        { id: 'cmd-edit', group: '源码', title: '切换行内编辑模式 (⌘E)', run: () => root.prismEditor?.setEditMode?.(true) },
        { id: 'cmd-inline', group: '源码', title: '唤起行内小菱改写与 Hunk Diff (⌘I)', run: () => root.prismEditor?.openInlineButler?.() },
      );
    }

    for (const c of commands) {
      if (!low || c.title.toLowerCase().includes(low) || c.group.toLowerCase().includes(low)) {
        out.push(c);
      }
    }

    for (const nav of document.querySelectorAll('#prism-nav-rail .prism-nav-item')) {
      const label = nav.textContent?.trim();
      if (!label) continue;
      if (!low || label.toLowerCase().includes(low)) {
        out.push({
          id: `nav-${nav.dataset.navKey || label}`,
          group: '导航',
          title: label,
          run: () => nav.click(),
        });
      }
    }

    if (!isAdmin) {
      const tabs = root.prismLocalWorkspace?.getOpenTabs?.() || [];
      for (const tab of tabs) {
        if (!tab?.path) continue;
        if (!low || tab.path.toLowerCase().includes(low)) {
          out.push({
            id: `tab-${tab.path}`,
            group: '已打开文件',
            title: tab.path,
            run: () => root.prismLocalWorkspace?.openFileAtLine?.(tab.path, 1),
          });
        }
      }
    }
    return out.slice(0, 14);
  }

  function renderList() {
    list.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('li');
      empty.className = 'prism-omnibar-item';
      empty.textContent = '未找到匹配结果 — 可输入 ?内容 直接问小菱';
      list.append(empty);
      return;
    }
    items.forEach((item, idx) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prism-omnibar-item';
      if (idx === selectedIdx) btn.classList.add('is-selected');
      const title = document.createElement('span');
      title.textContent = item.title;
      const meta = document.createElement('span');
      meta.className = 'prism-omnibar-mode';
      meta.textContent = item.group || '';
      btn.append(title, meta);
      btn.addEventListener('click', () => {
        close();
        item.run();
      });
      li.append(btn);
      list.append(li);
    });
  }

  async function updateResults() {
    const routed = routeOmnibarQuery(input.value);
    modeBadge.textContent = routed.label;
    selectedIdx = 0;

    if (routed.mode === 'butler') {
      items = [{
        id: 'butler-ask',
        group: '问小菱',
        title: routed.term ? `向小菱提问：“${routed.term}”` : '打开小菱对话框',
        run: () => {
          const panelEl = document.getElementById('assistant-chat-panel');
          if (panelEl?.hidden) document.getElementById('workspace-chat')?.click();
          if (routed.term) {
            root.dispatchEvent(new CustomEvent('prism:open-report-question', { detail: { text: routed.term } }));
          }
        },
      }];
      renderList();
      return;
    }

    if (routed.mode === 'search' && !isAdminRole()) {
      items = buildStaticItems(routed.term);
      if (routed.term.length >= 2 && root.__TAURI__?.core?.invoke) {
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(async () => {
          try {
            const res = await root.__TAURI__.core.invoke('workspace_search_text', {
              query: routed.term,
              maxResults: 12,
            });
            const hits = Array.isArray(res?.matches) ? res.matches : [];
            items = hits.map((h, i) => ({
              id: `hit-${i}`,
              group: `${h.relative}:${h.line}`,
              title: String(h.preview || h.line_text || h.relative).trim().slice(0, 90),
              run: () => root.prismLocalWorkspace?.openFileAtLine?.(h.relative, h.line || 1),
            }));
            selectedIdx = 0;
            renderList();
          } catch {
            renderList();
          }
        }, 160);
      } else {
        renderList();
      }
      return;
    }

    items = buildStaticItems(routed.term);
    if (routed.mode === 'all' && !isAdminRole() && routed.term.length >= 2 && root.__TAURI__?.core?.invoke) {
      try {
        const res = await root.__TAURI__.core.invoke('workspace_list_files', {
          query: routed.term,
          limit: 8,
        });
        const files = Array.isArray(res?.files) ? res.files : [];
        for (const f of files) {
          items.push({
            id: `file-${f}`,
            group: '项目文件',
            title: f,
            run: () => root.prismLocalWorkspace?.openFileAtLine?.(f, 1),
          });
        }
      } catch { /* ignore when no project selected */ }
    }
    renderList();
  }

  function open(initial = '') {
    backdrop.hidden = false;
    input.value = initial;
    void updateResults();
    input.focus();
  }

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  input.addEventListener('input', () => void updateResults());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length) {
        selectedIdx = (selectedIdx + 1) % items.length;
        renderList();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) {
        selectedIdx = (selectedIdx - 1 + items.length) % items.length;
        renderList();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = items[selectedIdx];
      if (target) {
        close();
        target.run();
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (backdrop.hidden) open();
      else close();
    }
  }, true);

  document.getElementById('sections-open')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    open();
  }, true);

  root.prismOmnibar = Object.freeze({
    ...exportedApi,
    open,
    close,
  });
})(typeof window !== 'undefined' ? window : globalThis);
