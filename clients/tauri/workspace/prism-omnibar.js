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
    return { mode: 'all', term: q, label: '全能搜索' };
  }

  function normalizeSearchHit(hit) {
    if (!hit || typeof hit !== 'object') return null;
    const path = String(hit.path || hit.relative || '').trim();
    if (!path) return null;
    const line = Math.max(1, Number(hit.line) || 1);
    const preview = String(hit.preview || hit.line_text || path).trim();
    return { path, line, preview };
  }

  function normalizeFileEntry(entry) {
    if (typeof entry === 'string') return entry.trim();
    if (entry && typeof entry === 'object') {
      return String(entry.path || entry.relative || entry.name || '').trim();
    }
    return '';
  }

  const exportedApi = { routeOmnibarQuery, normalizeSearchHit, normalizeFileEntry };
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

  const modeBar = document.createElement('div');
  modeBar.className = 'prism-omnibar-modes';
  const MODE_SWITCHES = [
    { id: 'all', label: '全部', prefix: '' },
    { id: 'command', label: '> 命令', prefix: '> ' },
    { id: 'search', label: '/ 全文', prefix: '/ ' },
    { id: 'butler', label: '? 问小菱', prefix: '? ' },
  ];
  const modeBtns = new Map();
  for (const spec of MODE_SWITCHES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'prism-omnibar-mode-btn';
    b.dataset.mode = spec.id;
    b.textContent = spec.label;
    b.addEventListener('click', () => {
      const current = routeOmnibarQuery(input.value).term;
      input.value = `${spec.prefix}${current}`;
      void updateResults();
      input.focus();
    });
    modeBtns.set(spec.id, b);
    modeBar.append(b);
  }

  const list = document.createElement('ul');
  list.className = 'prism-omnibar-list';

  const foot = document.createElement('div');
  foot.className = 'prism-omnibar-foot';
  const hintLeft = document.createElement('span');
  hintLeft.textContent = '↑↓ 选择 · Enter 执行 · Esc 关闭';
  const hintRight = document.createElement('span');
  hintRight.textContent = '⌘K 随时呼出';
  foot.append(hintLeft, hintRight);

  panel.append(head, modeBar, list, foot);
  backdrop.append(panel);
  document.body.append(backdrop);

  let items = [];
  let selectedIdx = 0;
  let searchTimer = 0;
  let searchSeq = 0;

  function isAdminRole() {
    const idRole = root.prismAccount?.identity?.()?.role;
    return document.body.classList.contains('prism-role-admin')
      || ['admin', 'super_admin'].includes(root.prismRoleRights?.role)
      || ['admin', 'super_admin'].includes(idRole);
  }

  function matchesQuery(text, term) {
    if (!term) return true;
    const raw = String(text || '');
    if (raw.toLowerCase().includes(term.toLowerCase())) return true;
    if (typeof root.prismPinyin?.match === 'function') {
      try {
        return Boolean(root.prismPinyin.match(raw, term));
      } catch {
        return false;
      }
    }
    return false;
  }

  function close() {
    backdrop.hidden = true;
    input.value = '';
    items = [];
    window.clearTimeout(searchTimer);
    searchSeq++;
  }

  function buildStaticItems(term) {
    const out = [];
    const isAdmin = isAdminRole();
    const canCouncil = isAdmin
      || root.prismRoleRights?.enterprise_admin === true
      || (Array.isArray(root.prismRoleRights?.companies) && root.prismRoleRights.companies.some((c) => ['owner', 'admin'].includes(c?.role)));
    const commands = [
      ...(canCouncil ? [{ id: 'cmd-council', group: '协同与指令', title: '打开小菱协同群与审批流', run: () => root.prismCouncil?.openStage?.() }] : []),
      { id: 'cmd-butler', group: '协同与指令', title: '展开 / 收起小菱专属管家', run: () => document.getElementById('workspace-chat')?.click() },
      { id: 'cmd-theme', group: '偏好', title: '切换浅色 / 深色 / 跟随系统外观', run: () => document.getElementById('theme-cycle-btn')?.click() },
      { id: 'cmd-settings', group: '偏好', title: '打开工作区设置', run: () => document.getElementById('workspace-options')?.click() },
      { id: 'cmd-shortcuts', group: '帮助', title: '查看全部快捷键清单', run: () => root.prismShellUpdate?.openShortcutsModal?.() },
    ];
    if (isAdmin) {
      commands.push(
        { id: 'cmd-admin-panorama', group: '治理与运维', title: '打开系统全景控制大屏', run: () => root.prismDashboards?.openAdminCommandCenter?.() },
        { id: 'cmd-admin-ops', group: '治理与运维', title: '执行服务器动态运维巡检 (status / db_health)', run: () => root.prismCouncil?.openOpsTab?.() },
        { id: 'cmd-admin-rbac', group: '治理与运维', title: '打开用户权限与审批治理中心', run: () => root.prismRbacCenter?.open?.(document.body, 'users') },
      );
    } else {
      commands.push(
        { id: 'cmd-choose', group: '工作区', title: '打开本地项目文件夹 (⌘O)', run: () => document.getElementById('choose')?.click() },
        { id: 'cmd-review', group: '审查', title: '本地批量预检改动文件', run: () => document.getElementById('git-batch-review-btn')?.click() },
        { id: 'cmd-edit', group: '源码', title: '切换行内编辑模式 (⌘E)', run: () => root.prismEditor?.setEditMode?.(true) },
        { id: 'cmd-inline', group: '源码', title: '唤起行内小菱改写与 Hunk Diff (⌘I)', run: () => root.prismEditor?.openInlineButler?.() },
      );
    }

    for (const c of commands) {
      if (matchesQuery(c.title, term) || matchesQuery(c.group, term)) {
        out.push(c);
      }
    }

    for (const nav of document.querySelectorAll('#prism-nav-rail .prism-nav-item')) {
      const label = nav.textContent?.trim();
      if (!label) continue;
      if (matchesQuery(label, term)) {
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
        if (matchesQuery(tab.path, term)) {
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

  function renderList(emptyHint = '') {
    list.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('li');
      empty.className = 'prism-omnibar-empty';
      empty.textContent = emptyHint || '未找到匹配结果 — 可输入 ?内容 直接问小菱';
      list.append(empty);
      return;
    }
    let selectedEl = null;
    items.forEach((item, idx) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prism-omnibar-item';
      if (idx === selectedIdx) {
        btn.classList.add('is-selected');
        selectedEl = btn;
      }
      const title = document.createElement('span');
      title.className = 'prism-omnibar-item-title';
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
    if (selectedEl && typeof selectedEl.scrollIntoView === 'function') {
      selectedEl.scrollIntoView({ block: 'nearest' });
    }
  }

  async function updateResults() {
    const routed = routeOmnibarQuery(input.value);
    modeBadge.textContent = routed.label;
    for (const [id, btn] of modeBtns.entries()) {
      btn.setAttribute('aria-pressed', String(id === routed.mode));
    }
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
            root.dispatchEvent(new CustomEvent('prism:open-report-question', {
              detail: { text: routed.term, replaceDraft: true, autoSubmit: true },
            }));
          }
        },
      }];
      renderList();
      return;
    }

    if (routed.mode === 'search') {
      if (isAdminRole()) {
        items = [];
        renderList('管理员工作台仅面向协同管理与运维，不包含本地源码全文检索。');
        return;
      }
      if (routed.term.length < 2) {
        items = [];
        renderList('请输入至少 2 个字符开始工作区全文搜索…');
        return;
      }
      if (root.__TAURI__?.core?.invoke) {
        const mySeq = ++searchSeq;
        items = [];
        renderList('正在工作区检索源码内容…');
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(async () => {
          try {
            const res = await root.__TAURI__.core.invoke('workspace_search_text', {
              query: routed.term,
              maxResults: 16,
            });
            if (mySeq !== searchSeq || backdrop.hidden) return;
            const rawHits = Array.isArray(res?.matches) ? res.matches : [];
            const hits = rawHits.map(normalizeSearchHit).filter(Boolean);
            items = hits.map((h, i) => ({
              id: `hit-${i}`,
              group: `${h.path}:${h.line}`,
              title: h.preview.slice(0, 96),
              run: () => root.prismLocalWorkspace?.openFileAtLine?.(h.path, h.line),
            }));
            selectedIdx = 0;
            renderList('未找到包含该关键词的源码行。');
          } catch {
            if (mySeq !== searchSeq || backdrop.hidden) return;
            items = [];
            renderList('请先打开一个本地项目文件夹再执行全文检索。');
          }
        }, 160);
      } else {
        renderList();
      }
      return;
    }

    items = buildStaticItems(routed.term);
    if (routed.mode === 'all' && !isAdminRole() && routed.term.length >= 2 && root.__TAURI__?.core?.invoke) {
      const mySeq = ++searchSeq;
      try {
        const res = await root.__TAURI__.core.invoke('workspace_list_files', {
          query: routed.term,
          limit: 8,
        });
        if (mySeq !== searchSeq || backdrop.hidden) return;
        const files = Array.isArray(res?.files) ? res.files : [];
        const seen = new Set(items.map((x) => x.title));
        for (const rawEntry of files) {
          const fpath = normalizeFileEntry(rawEntry);
          if (!fpath || seen.has(fpath)) continue;
          seen.add(fpath);
          items.push({
            id: `file-${fpath}`,
            group: '项目文件',
            title: fpath,
            run: () => root.prismLocalWorkspace?.openFileAtLine?.(fpath, 1),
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
    if (e.key === 'Escape' && !backdrop.hidden) {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === 'k' || e.code === 'KeyK')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const legacySections = document.getElementById('sections-dialog');
      if (legacySections?.open) legacySections.close();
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
