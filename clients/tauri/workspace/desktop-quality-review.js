(() => {
  'use strict';
  const el = (tag, text) => {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    return element;
  };
  const button = (text, click) => {
    const b = el('button', text);
    b.type = 'button';
    b.addEventListener('click', click);
    return b;
  };
  const dialog = el('dialog');
  dialog.className = 'app-sheet prism-modal-only';
  dialog.setAttribute('aria-labelledby', 'quality-review-title');
  const shell = el('section');
  shell.className = 'library-shell';
  const header = el('header');
  header.className = 'library-toolbar';
  const title = el('h2', '发起云端代码审查');
  title.id = 'quality-review-title';
  title.tabIndex = -1;
  const close = button('关闭', () => dialog.close());
  const status = el('p');
  status.setAttribute('role', 'status');
  const body = el('div');
  header.append(title, close);
  shell.append(header, status, body);
  dialog.append(shell);
  document.body.append(dialog);

  let generation = 0;
  let origin;
  const reset = () => {
    ++generation;
    close.disabled = false;
    body.replaceChildren();
    status.textContent = '';
  };
  dialog.addEventListener('cancel', (event) => { if (close.disabled) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    reset();
    if (!document.querySelector('dialog[open]') && origin?.isConnected) origin.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    reset();
    if (dialog.open) dialog.close();
  });

  const LAST_PROJECT_KEY = 'prism.desktop.lastQualityProject';
  async function open(trigger, preselectProjectId = null) {
    if (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]')) return;
    origin = trigger || document.activeElement;
    reset();
    const turn = generation;
    dialog.showModal();
    title.focus();
    const validTurn = () => turn === generation && dialog.open;
    try {
      const account = await window.prismAccount.current();
      if (!validTurn()) return;
      const scope = account?.scope;
      if (!scope) throw Error('请先登录 Prism。');
      const active = () => validTurn() && scope === window.prismAccount.scope();
      const req = (request) => window.__TAURI__.core.invoke('workspace_quality_review', { scope, request });
      const project = el('select');
      project.setAttribute('aria-label', '云端项目');
      project.add(new Option('选择云端项目', ''));
      const recentHint = el('p');
      recentHint.className = 'role-note';
      const name = el('input');
      name.maxLength = 100;
      const nameLabel = el('label', '任务名称（选填）');
      nameLabel.append(name);
      const files = el('fieldset');
      files.append(el('legend', '审查文件'));
      const fileToolbar = el('div');
      fileToolbar.className = 'prism-file-toolbar';
      const fileSearch = el('input');
      fileSearch.type = 'search';
      fileSearch.placeholder = '按文件名搜索…';
      fileSearch.setAttribute('aria-label', '按文件名搜索');
      const selectAllBtn = button('全选已加载', () => {
        const inputs = Array.from(rows.querySelectorAll('label:not([hidden]) input[type="checkbox"]'));
        for (const input of inputs) {
          if (selected.size >= 500) break;
          if (!input.checked) {
            input.checked = true;
            selected.add(input.dataset.fileId);
          }
        }
        syncSelectionState();
      });
      const clearAllBtn = button('清空', () => {
        selected.clear();
        for (const input of rows.querySelectorAll('input[type="checkbox"]')) input.checked = false;
        syncSelectionState();
      });
      const selectedSummary = el('span', '已选 0 个');
      selectedSummary.className = 'prism-file-count';
      fileToolbar.append(fileSearch, selectAllBtn, clearAllBtn, selectedSummary);
      const rows = el('div');
      rows.className = 'prism-file-rows';
      const selected = new Set();
      function syncSelectionState() {
        selectedSummary.textContent = `已选 ${selected.size} 个`;
        submit.disabled = !selected.size || selected.size > 500;
        if (selected.size > 500) status.textContent = '单次最多选择 500 个文件。';
      }
      function applyFileSearch() {
        const kw = fileSearch.value.trim().toLowerCase();
        for (const row of rows.children) {
          const nameText = String(row.dataset.fileName || '').toLowerCase();
          row.hidden = Boolean(kw && !nameText.includes(kw));
        }
      }
      fileSearch.addEventListener('input', applyFileSearch);
      let projectPage = 0;
      let filePage = 0;
      let fileTurn = 0;
      let recentHintShown = false;
      let posting = false;
      const moreProjects = button('读取更多项目', () => loadProjects());
      const moreFiles = button('读取更多文件', () => loadFiles());
      const submit = button('启动审查', async () => {
        if (!active() || posting || !project.value || !selected.size) return;
        posting = true;
        close.disabled = true;
        panel.disabled = true;
        status.textContent = '正在提交审查…';
        try {
          const data = await req({ action: 'start', project: project.value, files: [...selected], name: name.value.trim() });
          if (!active()) return;
          status.textContent = '已创建任务 #' + data.task;
          body.replaceChildren(button('查看任务进度', () => {
            dialog.close();
            window.prismPageHost?.prepareSwitch?.('task-status', { stayOnStage: true });
            window.prismLibrary?.openTaskStatus(origin, data.task);
          }));
        } catch (error) {
          if (!active()) return;
          status.textContent = String(error?.message || error);
          body.replaceChildren(button('核对任务列表', () => {
            dialog.close();
            window.prismPageHost?.prepareSwitch?.('tasks', { stayOnStage: true });
            window.prismLibrary?.openContent('tasks', origin);
          }));
        } finally {
          if (active()) close.disabled = false;
        }
      });
      submit.className = 'primary';
      submit.disabled = true;
      async function loadProjects() {
        const page = projectPage + 1;
        moreProjects.disabled = true;
        try {
          const result = await req({action:'projects',page});
          if (!active() || posting) return;
          for (const item of result.items) project.add(new Option(item.name, item.id));
          projectPage = page;
          moreProjects.hidden = !result.more;
          const desired = preselectProjectId || (() => {
            try { return localStorage.getItem(LAST_PROJECT_KEY) || ''; } catch { return ''; }
          })();
          if (!project.value && desired && Array.from(project.options).some(o => o.value === String(desired))) {
            project.value = String(desired);
            if (!preselectProjectId && !recentHintShown) {
              recentHint.textContent = '已带入最近查看的项目（可改选）。';
              recentHintShown = true;
            }
            project.dispatchEvent(new Event('change'));
          } else if (!project.value) {
            status.textContent = project.options.length > 1 ? '' : '当前没有可审查的项目。';
          }
        } catch (error) {
          if (active() && !posting) {
            status.textContent = String(error?.message || error);
            moreProjects.hidden = false;
          }
        } finally {
          if (active() && !posting) moreProjects.disabled = false;
        }
      }
      async function loadFiles() {
        const version = fileTurn;
        const page = filePage + 1;
        moreFiles.disabled = true;
        try {
          const result = await req({action:'files',project:project.value,page});
          if (!active() || posting || version !== fileTurn) return;
          for (const item of result.items) {
            const label = el('label');
            label.dataset.fileName = item.name;
            const input = el('input');
            input.type = 'checkbox';
            input.dataset.fileId = String(item.id);
            input.addEventListener('change', () => {
              if (input.checked) selected.add(String(item.id));
              else selected.delete(String(item.id));
              syncSelectionState();
            });
            label.append(input, document.createTextNode(item.name));
            rows.append(label);
          }
          filePage = page;
          moreFiles.hidden = !result.more;
          applyFileSearch();
          syncSelectionState();
          status.textContent = rows.childElementCount ? '' : '本页没有可审查的文本文件。';
        } catch (error) {
          if (active() && !posting && version === fileTurn) {
            status.textContent = String(error?.message || error);
            moreFiles.hidden = false;
          }
        } finally {
          if (active() && !posting && version === fileTurn) moreFiles.disabled = false;
        }
      }
      project.addEventListener('change', () => {
        ++fileTurn;
        filePage = 0;
        selected.clear();
        fileSearch.value = '';
        rows.replaceChildren();
        moreFiles.hidden = !project.value;
        syncSelectionState();
        if (project.value) {
          try { localStorage.setItem(LAST_PROJECT_KEY, String(project.value)); } catch { /* ignore */ }
        }
        status.textContent = project.value ? '正在读取文件…' : '';
        if (project.value) void loadFiles();
      });
      moreFiles.hidden = true;
      files.append(fileToolbar, rows, moreFiles);
      const panel = el('fieldset');
      panel.className = 'library-form';
      panel.append(project, recentHint, moreProjects, nameLabel, files, submit);
      body.replaceChildren(panel);
      status.textContent = '正在读取项目…';
      await loadProjects();
    } catch (error) {
      if (validTurn()) status.textContent = String(error?.message || error);
    }
  }
  window.prismQualityReview = Object.freeze({ open });
})();
