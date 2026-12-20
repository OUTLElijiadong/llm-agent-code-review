(() => {
  'use strict';

  const invoke = (cmd, args) => window.__TAURI__?.core?.invoke?.(cmd, args);
  const copyText = (txt) => window.prismDiff?.copyClipboard
    ? window.prismDiff.copyClipboard(String(txt || ''))
    : navigator.clipboard?.writeText?.(String(txt || '')).then(() => true, () => false);

  /* =========================================================
   * 1. 全局上下文右键菜单 (#2)
   * ========================================================= */
  const ctxMenu = document.createElement('div');
  ctxMenu.id = 'prism-ctx-menu';
  ctxMenu.className = 'prism-ctx-menu';
  ctxMenu.setAttribute('role', 'menu');
  ctxMenu.hidden = true;
  document.body.append(ctxMenu);

  let ctxReturnFocus = null;
  function closeCtxMenu(restore = false) {
    if (ctxMenu.hidden) return;
    ctxMenu.hidden = true;
    ctxMenu.replaceChildren();
    if (restore && ctxReturnFocus?.isConnected) {
      try { ctxReturnFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
    ctxReturnFocus = null;
  }

  function showContextMenu(x, y, items) {
    const validItems = (items || []).filter(Boolean);
    if (!validItems.length) return;
    ctxReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ctxMenu.replaceChildren();
    for (const item of validItems) {
      if (item.separator) {
        const sep = document.createElement('div');
        sep.className = 'prism-ctx-sep';
        sep.setAttribute('role', 'separator');
        ctxMenu.append(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prism-ctx-item';
      if (item.danger) btn.classList.add('is-danger');
      btn.setAttribute('role', 'menuitem');
      if (item.disabled) btn.disabled = true;
      const lbl = document.createElement('span');
      lbl.className = 'prism-ctx-label';
      lbl.textContent = item.label;
      btn.append(lbl);
      if (item.shortcut) {
        const kbd = document.createElement('kbd');
        kbd.className = 'prism-ctx-kbd';
        kbd.textContent = item.shortcut;
        btn.append(kbd);
      }
      btn.addEventListener('click', () => {
        closeCtxMenu(false);
        void item.action?.();
      });
      ctxMenu.append(btn);
    }
    ctxMenu.hidden = false;
    const rect = ctxMenu.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    ctxMenu.style.left = `${Math.min(Math.max(8, x), maxX)}px`;
    ctxMenu.style.top = `${Math.min(Math.max(8, y), maxY)}px`;
    ctxMenu.querySelector('.prism-ctx-item:not(:disabled)')?.focus({ preventScroll: true });
  }

  ctxMenu.addEventListener('keydown', (e) => {
    const btns = [...ctxMenu.querySelectorAll('.prism-ctx-item:not(:disabled)')];
    if (!btns.length) return;
    const idx = btns.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeCtxMenu(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      btns[(idx + 1) % btns.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      btns[(idx - 1 + btns.length) % btns.length]?.focus();
    }
  });
  document.addEventListener('pointerdown', (e) => {
    if (!ctxMenu.hidden && !ctxMenu.contains(e.target)) closeCtxMenu(false);
  }, true);
  window.addEventListener('blur', () => closeCtxMenu(false));
  window.addEventListener('resize', () => closeCtxMenu(false));

  document.addEventListener('contextmenu', (e) => {
    if (window.prismPageHost?.hasTrueModal?.()) return;
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;

    // 1) Local file tree item (#entries button)
    const entryBtn = target.closest('#entries button[data-relative]');
    if (entryBtn && !entryBtn.disabled) {
      e.preventDefault();
      const rel = entryBtn.dataset.relative;
      const isDir = entryBtn.dataset.isDir === 'true';
      const ws = window.prismLocalWorkspace;
      const items = [
        { label: isDir ? '进入文件夹' : '打开预览', action: () => entryBtn.click() },
        !isDir ? {
          label: '在独立窗口中打开',
          shortcut: '⇧⌘D',
          action: async () => {
            await ws?.openFileAtLine?.(rel);
            await window.prismPopout?.openCurrent?.();
          },
        } : null,
        !isDir ? { label: '发起本地规则审查', action: () => ws?.triggerLocalReviewFor?.(rel) } : null,
        { separator: true },
        {
          label: '复制相对路径',
          action: async () => {
            if (await copyText(rel)) window.prismUX?.toast?.(`已复制路径：${rel}`);
          },
        },
        { label: '在 Finder 中显示', action: () => ws?.revealRelative?.(rel) },
      ];
      showContextMenu(e.clientX, e.clientY, items);
      return;
    }

    // 2) Open file tab (#open-file-tabs .prism-open-tab)
    const tabEl = target.closest('#open-file-tabs .prism-open-tab[data-path]');
    if (tabEl) {
      e.preventDefault();
      const path = tabEl.dataset.path;
      const ws = window.prismLocalWorkspace;
      const tabCount = ws?.getOpenTabs?.()?.length || 0;
      showContextMenu(e.clientX, e.clientY, [
        { label: '关闭标签', shortcut: '⌘W', action: () => ws?.closeTab?.(path) },
        { label: '关闭其他标签', disabled: tabCount <= 1, action: () => ws?.closeOtherTabs?.(path) },
        { separator: true },
        {
          label: '在独立窗口中打开',
          shortcut: '⇧⌘D',
          action: async () => {
            if (ws?.activeFilePath?.() !== path) await ws?.openFileAtLine?.(path);
            await window.prismPopout?.openCurrent?.();
          },
        },
        {
          label: '复制相对路径',
          action: async () => {
            if (await copyText(path)) window.prismUX?.toast?.(`已复制路径：${path}`);
          },
        },
        { label: '在 Finder 中显示', action: () => ws?.revealRelative?.(path) },
      ]);
      return;
    }

    // 3) Code preview area (#preview)
    if (target.closest('#code-paper') && !document.getElementById('preview')?.hidden) {
      e.preventDefault();
      const ws = window.prismLocalWorkspace;
      const rel = ws?.activeFilePath?.();
      const sel = ws?.getSelectionLineRange?.();
      const hasSnippet = Boolean(sel?.snippet);
      const lineRefText = sel
        ? (sel.endLine > sel.startLine ? `L${sel.startLine}-L${sel.endLine}` : `L${sel.startLine}`)
        : 'L1';
      showContextMenu(e.clientX, e.clientY, [
        hasSnippet ? {
          label: '复制所选代码',
          shortcut: '⌘C',
          action: async () => {
            if (await copyText(sel.snippet)) window.prismUX?.toast?.('已复制所选代码');
          },
        } : null,
        rel ? {
          label: `复制带行号引用 (${lineRefText})`,
          action: () => ws?.copyLineReference?.(sel?.startLine || 1, sel?.endLine || 1),
        } : null,
        { label: '问小菱这段代码', action: () => {
          const panel = document.getElementById('assistant-chat-panel');
          if (panel?.hidden) document.getElementById('workspace-chat')?.click();
          const bodySnippet = (sel?.snippet || ws?.getActiveContents?.() || '').slice(0, 1200);
          const q = `请解析 ${rel || '当前文件'} (${lineRefText}) 的逻辑与潜在问题：\n\`\`\`\n${bodySnippet}\n\`\`\``;
          window.dispatchEvent(new CustomEvent('prism:open-report-question', { detail: { text: q } }));
        } },
        { separator: true },
        { label: '文件内查找…', shortcut: '⌘F', action: () => ws?.openFind?.() },
        { label: '跳转到指定行…', shortcut: '⌘G', action: () => ws?.openGotoLine?.() },
        { label: '在独立窗口中对照查看', shortcut: '⇧⌘D', action: () => window.prismPopout?.openCurrent?.() },
        rel ? { label: '在 Finder 中显示', action: () => ws?.revealRelative?.(rel) } : null,
      ]);
      return;
    }

    // 4) Issue list row (#desktop-issue-actions .prism-issue-row)
    const issueRow = target.closest('#desktop-issue-actions .prism-issue-row[data-issue-id]');
    if (issueRow) {
      e.preventDefault();
      const issueId = issueRow.dataset.issueId;
      const issueStatus = issueRow.dataset.issueStatus || '';
      const canHandle = issueRow.dataset.canHandle === 'true';
      const detailBtn = issueRow.querySelector('.library-row-button');
      const link = `prism://open?view=issue&id=${issueId}`;
      showContextMenu(e.clientX, e.clientY, [
        detailBtn ? { label: '查看问题详情', action: () => detailBtn.click() } : null,
        canHandle && issueStatus !== 'fixed' ? {
          label: '标记已修复',
          action: () => window.prismIssueActions?.quickSetStatus?.(Number(issueId), 'fixed', issueStatus),
        } : null,
        canHandle && issueStatus !== 'ignored' ? {
          label: '标记已忽略',
          action: () => window.prismIssueActions?.quickSetStatus?.(Number(issueId), 'ignored', issueStatus),
        } : null,
        { separator: true },
        {
          label: '复制问题直达链接',
          action: async () => {
            if (await copyText(link)) window.prismUX?.toast?.(`已复制链接：${link}`);
          },
        },
      ]);
      return;
    }

    // 5) Cloud library row (#desktop-library .library-list li)
    const libRow = target.closest('#desktop-library .library-list li[data-record-kind][data-record-id]');
    if (libRow) {
      e.preventDefault();
      const kind = libRow.dataset.recordKind;
      const recId = libRow.dataset.recordId;
      const recTitle = libRow.dataset.recordTitle || `${kind} #${recId}`;
      const rowBtn = libRow.querySelector('.library-row-button');
      const viewName = kind === 'reports' ? 'report' : kind === 'tasks' ? 'task' : kind === 'projects' ? 'project' : '';
      const link = viewName ? `prism://open?view=${viewName}&id=${recId}` : '';
      const items = [
        rowBtn ? { label: '查看详情', action: () => rowBtn.click() } : null,
        (kind === 'reports' || kind === 'tasks') ? {
          label: '在独立窗口中打开摘要',
          action: () => window.prismPopout?.openFromRow?.({
            title: recTitle,
            kind: 'report',
            subtitle: `云端${kind === 'reports' ? '审查报告' : '审查任务'} #${recId}`,
            content: `${recTitle}\n\n${libRow.querySelector('small')?.textContent || ''}\n${link ? `\n直达链接：${link}` : ''}`,
            deepLink: link || null,
          }),
        } : null,
        link ? { separator: true } : null,
        link ? {
          label: '复制直达链接',
          action: async () => {
            if (await copyText(link)) window.prismUX?.toast?.(`已复制链接：${link}`);
          },
        } : null,
      ];
      showContextMenu(e.clientX, e.clientY, items);
    }
  });

  window.prismContextMenu = Object.freeze({ show: showContextMenu, close: () => closeCtxMenu(false) });

  /* =========================================================
   * 2. 独立多窗口只读对照 (#14)
   * ========================================================= */
  async function openPayloadPopout({ title, subtitle = '', kind = 'markdown', content = '', deepLink = null }) {
    if (!content) {
      window.prismUX?.toast?.('当前没有可在独立窗口展示的内容');
      return null;
    }
    try {
      const label = await invoke('workspace_open_secondary_window', {
        title: String(title || 'Prism'),
        subtitle: String(subtitle || ''),
        kind: String(kind || 'markdown'),
        content: String(content),
        deepLink: deepLink || null,
      });
      return label;
    } catch (err) {
      window.prismUX?.toast?.(typeof err === 'string' ? err : '无法打开独立窗口', 'warn');
      return null;
    }
  }

  async function openCurrentPopout() {
    const activePage = window.prismPageHost?.activePage?.();
    if (activePage?.id === 'desktop-library' && activePage.dataset.libraryView === 'detail') {
      const heading = activePage.querySelector('.library-detail-title, #library-heading')?.textContent?.trim() || '详情对照';
      const bodyText = activePage.querySelector('#library-body')?.innerText?.trim() || '';
      if (bodyText) {
        return openPayloadPopout({
          title: heading,
          subtitle: activePage.querySelector('#library-heading')?.textContent?.trim() || '云端详情',
          kind: 'report',
          content: bodyText,
        });
      }
    }
    const ws = window.prismLocalWorkspace;
    const rel = ws?.activeFilePath?.();
    const content = ws?.getActiveContents?.();
    if (rel && typeof content === 'string') {
      return openPayloadPopout({
        title: rel.split('/').pop() || rel,
        subtitle: [ws.getScopeLabel?.(), rel].filter(Boolean).join(' / '),
        kind: 'code',
        content,
      });
    }
    window.prismUX?.toast?.('请先打开本地源码文件或云端详情页后再拆出独立窗口');
    return null;
  }

  window.prismPopout = Object.freeze({
    openCurrent: openCurrentPopout,
    openPayload: openPayloadPopout,
    openFromRow: openPayloadPopout,
  });

  /* =========================================================
   * 3. 实时任务进度、Dock 角标与系统通知 (#6, #7)
   * ========================================================= */
  const barActions = document.querySelector('header.bar .actions');
  const progressPill = document.createElement('button');
  progressPill.id = 'prism-live-progress-pill';
  progressPill.type = 'button';
  progressPill.className = 'prism-live-progress-pill';
  progressPill.hidden = true;
  progressPill.title = '查看正在执行的审查与后台任务';
  progressPill.innerHTML = '<span class="prism-live-dot" aria-hidden="true"></span><span class="prism-live-text"></span>';
  progressPill.addEventListener('click', () => {
    window.prismDashboards?.openTasksProgress?.(progressPill);
  });
  if (barActions) barActions.prepend(progressPill);

  let currentBadgeCount = 0;
  let activeProgress = null; // { active, processed, total, label, percent }
  let lastWindowTitle = '';

  const NAV_LABELS = {
    'home': '我的工作台',
    'local': '本地工作区',
    'projects': '云端项目',
    'tasks': '审查任务',
    'task-status': '任务状态',
    'tasks-progress': '任务进度中心',
    'reports': '审查报告',
    'issues': '问题追踪',
    'knowledge': '个人知识库',
    'forum': '开发者论坛',
    'tickets': '支持工单',
    'wallet': '我的钱包',
    'token-usage': 'Token 用量',
    'admin-panorama': '全景大屏',
    'rbac-users': '用户权限',
    'ops-approvals': '治理审批',
    'admin-refunds': '财务复核',
    'sections': '功能导航',
  };

  function syncNativeWindowMeta(pageLabel = '') {
    const prefix = activeProgress?.active
      ? `[${activeProgress.label || '审查中'} ${activeProgress.processed}/${activeProgress.total}] `
      : '';
    const title = `${prefix}${pageLabel ? `${pageLabel} — ` : ''}Prism`;
    if (title === lastWindowTitle) return;
    lastWindowTitle = title;
    document.title = title;
    void invoke?.('workspace_set_window_status', { title });
  }

  function setPendingBadge(count) {
    const n = Math.max(0, Math.min(999, Number(count) || 0));
    if (n === currentBadgeCount) return;
    currentBadgeCount = n;
    void invoke?.('workspace_set_window_status', { badgeCount: n });
  }

  function setTaskProgress(info) {
    if (!info || !info.active) {
      activeProgress = null;
      progressPill.hidden = true;
      void invoke?.('workspace_set_window_status', { progressState: 'none', progressPercent: 0 });
      syncNativeWindowMeta(currentBreadcrumbLeaf());
      return;
    }
    const processed = Math.max(0, Number(info.processed) || 0);
    const total = Math.max(1, Number(info.total) || 1);
    const percent = Math.max(2, Math.min(100, Math.round((processed / total) * 100)));
    const label = String(info.label || '审查中');
    activeProgress = { active: true, processed, total, label, percent };
    progressPill.querySelector('.prism-live-text').textContent = `${label} ${processed}/${total}`;
    progressPill.hidden = false;
    void invoke?.('workspace_set_window_status', { progressState: 'normal', progressPercent: percent });
    syncNativeWindowMeta(currentBreadcrumbLeaf());
  }

  function sendNativeNotification({ title, body, deepLink = null }) {
    void invoke?.('workspace_notify', {
      title: String(title || 'Prism'),
      body: String(body || ''),
      deepLink: deepLink || null,
    });
  }

  window.prismNativeStatus = Object.freeze({
    setPendingBadge,
    setTaskProgress,
    notify: sendNativeNotification,
  });

  // Poll running cloud reviews to keep Dock progress & completion notifications alive
  let trackedRunning = new Map();
  let seededRunning = false;
  async function pollRunningTasks() {
    const scope = window.prismAccount?.scope?.();
    if (!scope || document.hidden) return;
    const isAdmin = window.prismRoleRights?.overview === true || window.prismRoleRights?.role === 'admin' || window.prismRoleRights?.role === 'super_admin';
    if (isAdmin) return;
    try {
      const data = await invoke?.('workspace_analytics', { scope, request: { action: 'running_tasks' } });
      if (!data) return;
      const runningReviews = Array.isArray(data.running?.reviews) ? data.running.reviews : [];
      if (runningReviews.length) {
        const processed = runningReviews.reduce((acc, r) => acc + (Number(r.processed_files) || 0), 0);
        const total = Math.max(runningReviews.length, runningReviews.reduce((acc, r) => acc + (Number(r.total_files) || 0), 0));
        setTaskProgress({ active: true, processed, total, label: runningReviews.length > 1 ? `${runningReviews.length} 项审查中` : '审查中' });
      } else {
        setTaskProgress(null);
      }
      const nextRunning = new Map();
      for (const r of runningReviews) {
        if (r?.id) nextRunning.set(String(r.id), r);
      }
      if (seededRunning) {
        const recent = Array.isArray(data.recent_tasks?.items) ? data.recent_tasks.items : [];
        const recentById = new Map(recent.map((t) => [String(t.id), t]));
        for (const [id, oldTask] of trackedRunning.entries()) {
          if (!nextRunning.has(id)) {
            const finished = recentById.get(id);
            const name = finished?.task_name || oldTask?.task_name || `任务 #${id}`;
            const ok = finished?.status !== 'failed';
            sendNativeNotification({
              title: ok ? '代码审查已完成' : '代码审查未完成',
              body: `${name}${finished?.total_issues != null ? ` · 发现 ${finished.total_issues} 项问题` : ''}`,
              deepLink: `prism://open?view=task&id=${id}`,
            });
          }
        }
      }
      trackedRunning = nextRunning;
      seededRunning = true;
    } catch { /* quiet background check */ }
  }
  window.setInterval(() => void pollRunningTasks(), 25000);
  window.addEventListener('prism:role-rights', () => {
    seededRunning = false;
    trackedRunning.clear();
    window.setTimeout(() => void pollRunningTasks(), 2000);
  });

  /* =========================================================
   * 4. 面包屑栏 + 窗口标题 + 上次页面恢复 (#4, #11)
   * ========================================================= */
  const editorCanvas = document.querySelector('main.editor-canvas');
  const breadcrumbBar = document.createElement('nav');
  breadcrumbBar.id = 'prism-breadcrumb-bar';
  breadcrumbBar.className = 'prism-breadcrumb-bar';
  breadcrumbBar.setAttribute('aria-label', '当前位置导航');
  breadcrumbBar.hidden = true;
  if (editorCanvas) editorCanvas.prepend(breadcrumbBar);

  function currentBreadcrumbLeaf() {
    if (breadcrumbBar.hidden) {
      const adminStage = document.getElementById('prism-admin-stage');
      if (adminStage && !adminStage.hidden) return '小菱协同指挥台';
      return document.body.classList.contains('has-role-account') ? '工作台' : '';
    }
    const items = [...breadcrumbBar.querySelectorAll('.prism-crumb-current, .prism-crumb-link')];
    return items.length ? items[items.length - 1].textContent.trim() : '';
  }

  function crumbItem(label, onClick = null) {
    if (onClick) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prism-crumb-link';
      btn.textContent = label;
      btn.addEventListener('click', onClick);
      return btn;
    }
    const span = document.createElement('span');
    span.className = 'prism-crumb-current';
    span.textContent = label;
    return span;
  }

  function crumbSep() {
    const s = document.createElement('span');
    s.className = 'prism-crumb-sep';
    s.setAttribute('aria-hidden', 'true');
    s.textContent = '›';
    return s;
  }

  const LAST_VIEW_PREFIX = 'prism.desktop.lastView.v1::';
  function rememberLastNavView(navKey) {
    const scope = window.prismAccount?.scope?.();
    if (!scope || !navKey || navKey === 'home' || navKey === 'sections' || navKey === 'local') return;
    try {
      localStorage.setItem(`${LAST_VIEW_PREFIX}${scope}`, JSON.stringify({ navKey, at: Date.now() }));
    } catch { /* ignore */ }
  }

  function renderBreadcrumbs() {
    const signed = document.body.classList.contains('has-role-account');
    if (!signed) {
      breadcrumbBar.hidden = true;
      breadcrumbBar.replaceChildren();
      syncNativeWindowMeta('');
      return;
    }
    const page = window.prismPageHost?.activePage?.();
    const wsEl = document.getElementById('workspace');
    const crumbs = [];

    if (page && page.open) {
      const navKey = window.prismPageHost?.currentNavKey?.() || '';
      rememberLastNavView(navKey);
      crumbs.push({ label: '工作台', click: () => window.prismPageHost?.goHomeCleanly?.() });
      const sectionLabel = NAV_LABELS[navKey] || page.querySelector('h2')?.textContent?.trim() || '详情';
      if (page.id === 'desktop-library') {
        const isDetail = page.dataset.libraryView === 'detail';
        const headingText = document.getElementById('library-heading')?.textContent?.trim() || sectionLabel;
        if (isDetail) {
          const backBtn = document.getElementById('library-back');
          const listLabel = headingText.includes('详情') ? sectionLabel : headingText;
          crumbs.push({ label: listLabel, click: () => backBtn?.click?.() });
          const subTitle = page.querySelector('.library-detail-title')?.textContent?.trim() || headingText;
          crumbs.push({ label: subTitle });
        } else {
          crumbs.push({ label: headingText });
        }
      } else {
        const subTitle = page.querySelector('h2')?.textContent?.trim();
        if (subTitle && subTitle !== sectionLabel) {
          crumbs.push({ label: sectionLabel, click: () => window.prismPageHost?.goBack?.() });
          crumbs.push({ label: subTitle });
        } else {
          crumbs.push({ label: sectionLabel });
        }
      }
    } else if (wsEl && !wsEl.hidden && !document.body.classList.contains('on-role-home')) {
      const ws = window.prismLocalWorkspace;
      const scopeLabel = ws?.getScopeLabel?.() || '本地工作区';
      const loc = ws?.getLocationPath?.() || '';
      const activeFile = ws?.activeFilePath?.() || '';
      crumbs.push({ label: '工作台', click: () => window.prismPageHost?.goHomeCleanly?.() });
      crumbs.push({ label: scopeLabel, click: (loc || activeFile) ? () => ws?.openDirectory?.('') : null });
      const dirParts = (activeFile ? activeFile.split('/').slice(0, -1) : (loc ? loc.split('/') : [])).filter(Boolean);
      let acc = '';
      for (let i = 0; i < dirParts.length; i++) {
        acc = acc ? `${acc}/${dirParts[i]}` : dirParts[i];
        const dirTarget = acc;
        crumbs.push({
          label: dirParts[i],
          click: (activeFile || i < dirParts.length - 1) ? () => ws?.openDirectory?.(dirTarget) : null,
        });
      }
      if (activeFile) {
        crumbs.push({ label: activeFile.split('/').pop() || activeFile });
      }
    } else {
      breadcrumbBar.hidden = true;
      breadcrumbBar.replaceChildren();
      const adminStage = document.getElementById('prism-admin-stage');
      const leafLabel = (adminStage && !adminStage.hidden) ? '小菱协同指挥台' : '工作台';
      syncNativeWindowMeta(leafLabel);
      return;
    }

    breadcrumbBar.replaceChildren();
    crumbs.forEach((c, idx) => {
      if (idx > 0) breadcrumbBar.append(crumbSep());
      breadcrumbBar.append(crumbItem(c.label, c.click));
    });
    breadcrumbBar.hidden = false;
    syncNativeWindowMeta(crumbs[crumbs.length - 1]?.label || '');
  }

  window.addEventListener('prism:page-changed', () => {
    renderBreadcrumbs();
    queueMicrotask(renderBreadcrumbs);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(renderBreadcrumbs);
  });
  window.addEventListener('prism:workspace-updated', renderBreadcrumbs);
  window.addEventListener('prism:space-changed', () => {
    renderBreadcrumbs();
    queueMicrotask(renderBreadcrumbs);
  });
  window.addEventListener('prism:role-rights', renderBreadcrumbs);
  document.addEventListener('close', () => {
    renderBreadcrumbs();
    queueMicrotask(renderBreadcrumbs);
  }, true);
  new MutationObserver(renderBreadcrumbs).observe(document.body, {
    attributes: true,
    attributeFilter: ['class'],
  });
  const adminStageObsEl = document.getElementById('prism-admin-stage');
  if (adminStageObsEl) {
    new MutationObserver(renderBreadcrumbs).observe(adminStageObsEl, {
      attributes: true,
      attributeFilter: ['hidden'],
    });
  }
  window.addEventListener('prism:account-changed', () => {
    renderBreadcrumbs();
    const scope = window.prismAccount?.scope?.();
    if (!scope) return;
    window.setTimeout(() => {
      if (window.prismPageHost?.activePage?.() || !document.body.classList.contains('on-role-home')) return;
      try {
        const raw = localStorage.getItem(`${LAST_VIEW_PREFIX}${scope}`);
        const saved = raw ? JSON.parse(raw) : null;
        if (saved?.navKey && Date.now() - (saved.at || 0) < 7 * 86400000) {
          const btn = document.querySelector(`#prism-nav-rail .prism-nav-item[data-nav-key="${CSS.escape(saved.navKey)}"]`);
          const label = NAV_LABELS[saved.navKey] || btn?.textContent?.trim();
          if (btn && label) {
            window.prismUX?.toast?.(`上次正在查看「${label}」`, {
              undoLabel: '继续查看',
              durationMs: 4500,
              onUndo: () => btn.click(),
            });
          }
        }
      } catch { /* ignore */ }
    }, 900);
  });

  const headingObserver = new MutationObserver(() => {
    if (window.prismPageHost?.activePage?.()) renderBreadcrumbs();
  });
  for (const headingId of ['library-heading', 'prism-ops-title', 'prism-rbac-title', 'sections-title']) {
    const hEl = document.getElementById(headingId);
    if (hEl) headingObserver.observe(hEl, { childList: true, characterData: true, subtree: true });
  }
  const libBodyEl = document.getElementById('library-body');
  if (libBodyEl) headingObserver.observe(libBodyEl, { childList: true });

  /* =========================================================
   * 5. 表单失焦即时校验与未保存脏标记 (#18)
   * ========================================================= */
  const SEARCH_INPUT_IDS = new Set([
    'entries-filter',
    'sections-search',
    'code-find-input',
    'code-goto-input',
    'workspace-search-input',
    'assistant-chat-input',
  ]);

  function shouldTrackField(el) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) return false;
    if (el.readOnly || el.disabled || el.type === 'hidden' || el.type === 'search') return false;
    if (SEARCH_INPUT_IDS.has(el.id)) return false;
    return true;
  }

  function showFieldError(el, msg) {
    const labelHost = el.closest('label') || el.parentElement;
    if (!labelHost) return;
    let errEl = labelHost.querySelector(':scope > .prism-field-error');
    if (!msg) {
      el.removeAttribute('aria-invalid');
      errEl?.remove();
      return;
    }
    el.setAttribute('aria-invalid', 'true');
    if (!errEl) {
      errEl = document.createElement('span');
      errEl.className = 'prism-field-error';
      errEl.setAttribute('role', 'alert');
      labelHost.append(errEl);
    }
    errEl.textContent = msg;
  }

  function fieldWasTouched(el) {
    const form = el.closest('form');
    return Boolean(form && (form.dataset.prismDirty === 'true' || form.dataset.prismSubmitted === 'true'));
  }

  function validateFieldOnBlur(el) {
    if (!shouldTrackField(el)) return;
    const val = String(el.value || '');
    if (el.required && !val.trim()) {
      // 只是 Tab 经过空字段不应立刻报红（新手会被「此项为必填内容」吓到）；
      // 编辑过或已尝试提交后再提示。
      if (!fieldWasTouched(el)) { showFieldError(el, ''); return; }
      showFieldError(el, '此项为必填内容');
      return;
    }
    if (el.minLength > 0 && val.length > 0 && val.length < el.minLength) {
      showFieldError(el, `请至少输入 ${el.minLength} 个字符`);
      return;
    }
    if (el instanceof HTMLInputElement && el.type === 'email' && val.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.trim())) {
      showFieldError(el, '请输入有效的邮箱地址');
      return;
    }
    if (el.id === 'desktop-account-confirm') {
      const pwd = document.getElementById('desktop-account-password')?.value || '';
      if (val && val !== pwd) {
        showFieldError(el, '两次输入的密码不一致');
        return;
      }
    }
    showFieldError(el, '');
  }

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!shouldTrackField(el)) return;
    const form = el.closest('form');
    const dialog = el.closest('dialog[open]');
    if (form) form.dataset.prismDirty = 'true';
    if (dialog && dialog.classList.contains('prism-page-surface')) dialog.dataset.prismDirty = 'true';
    if (el.getAttribute('aria-invalid') === 'true') validateFieldOnBlur(el);
  }, true);

  document.addEventListener('focusout', (e) => {
    validateFieldOnBlur(e.target);
  }, true);

  const clearDirtyOnFormEvent = (e) => {
    const form = e.target instanceof HTMLFormElement ? e.target : e.target?.closest?.('form');
    if (form) {
      form.dataset.prismSubmitted = 'true';
      delete form.dataset.prismDirty;
      form.querySelectorAll('.prism-field-error').forEach((n) => n.remove());
      form.querySelectorAll('[aria-invalid]').forEach((n) => n.removeAttribute('aria-invalid'));
    }
    const dlg = e.target?.closest?.('dialog');
    if (dlg) delete dlg.dataset.prismDirty;
  };
  document.addEventListener('submit', clearDirtyOnFormEvent, true);
  document.addEventListener('reset', clearDirtyOnFormEvent, true);
})();
