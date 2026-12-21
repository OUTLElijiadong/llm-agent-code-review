(() => {
  'use strict';
  const el = (tag, text) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    return n;
  };
  const dialog = el('dialog');
  dialog.id = 'desktop-issue-actions';
  dialog.className = 'app-sheet';
  dialog.setAttribute('aria-labelledby', 'issue-actions-heading');
  dialog.innerHTML =
    '<section class="library-shell"><header class="library-toolbar"><button type="button" data-back>返回</button><h2 id="issue-actions-heading" tabindex="-1"></h2><button type="button" data-close>关闭</button></header><p role="status" aria-live="polite"></p><div data-body></div></section>';
  document.body.append(dialog);
  const body = dialog.querySelector('[data-body]'),
    heading = dialog.querySelector('h2');
  const note = dialog.querySelector('[role=status]'),
    close = dialog.querySelector('[data-close]'),
    back = dialog.querySelector('[data-back]');
  const names = {
    unfixed: '未修复',
    fixed: '已修复',
    ignored: '已忽略',
    pending_review: '待复查',
  };
  const defaults = () => ({
    project: null,
    severity: '',
    issue_type: '',
    status: 'active',
    keyword: '',
  });
  let scope,
    trigger,
    generation = 0,
    rights,
    busy = false,
    filters,
    page,
    size,
    selected,
    lastCheckedIdx = -1,
    returnTo,
    afterClose = null,
    lastRow;
  const req = (request) =>
    window.__TAURI__.core.invoke('workspace_issue_actions', { scope, request });
  const valid = (v) =>
    v === generation && dialog.open && scope === window.prismAccount.scope();
  const btn = (text, run) => {
    const b = el('button', text);
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  };
  function label(text, input) {
    const l = el('label', text);
    l.append(input);
    return l;
  }
  function select(options, value) {
    const s = el('select');
    for (const [k, v] of options) s.add(new Option(v, k));
    s.value = value;
    return s;
  }
  function begin(title, prev) {
    ++generation;
    lock(false);
    heading.textContent = title;
    returnTo = prev;
    back.hidden = !prev;
    body.replaceChildren();
    note.textContent = '';
    heading.focus({ preventScroll: true });
    return generation;
  }
  function lock(active) {
    busy = active;
    back.disabled = close.disabled = active;
    dialog.setAttribute('aria-busy', String(active));
  }
  function fail(v, e, retry) {
    if (!valid(v)) return;
    lock(false);
    note.textContent = String(e?.message || e);
    body.replaceChildren(btn('重新读取', retry));
  }
  function choiceForm(fields, onSave, caption = '应用') {
    const form = el('form');
    form.className = 'library-form';
    const save = el('button', caption);
    save.type = 'submit';
    save.className = 'primary';
    form.append(...fields, save);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!busy && form.reportValidity()) onSave();
    });
    return form;
  }
  async function list(message = '') {
    const v = begin('问题中心', null);
    note.textContent = '正在读取问题…';
    try {
      const limits = await req({ action: 'access' });
      if (!valid(v)) return;
      rights = limits;
      const data = await req({
        action: 'list',
        filters,
        page,
        page_size: size,
      });
      if (!valid(v)) return;
      if (!data.items.length && page > 1 && page > data.pages) {
        page = Math.max(1, data.pages);
        return list(message);
      }
      selected = new Set();
      lastCheckedIdx = -1;
      const filtered = filters.status !== 'all' || filters.severity || filters.issue_type || String(filters.keyword || '').trim();
      note.textContent = message || (filtered ? '当前筛选 ' + data.total + ' 条' : '共 ' + data.total + ' 条');
      const tools = el('div');
      tools.className = 'dialog-actions prism-issue-tools';
      const searchForm = el('form');
      searchForm.className = 'library-search';
      searchForm.setAttribute('role', 'search');
      const kwInput = el('input');
      kwInput.type = 'search';
      kwInput.maxLength = 240;
      kwInput.placeholder = '搜索问题关键词…';
      kwInput.setAttribute('aria-label', '搜索问题关键词');
      kwInput.value = filters.keyword || '';
      const kwSubmit = el('button', '搜索');
      kwSubmit.type = 'submit';
      searchForm.append(kwInput, kwSubmit);
      searchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        filters.keyword = kwInput.value.trim();
        page = 1;
        lastRow = null;
        void list();
      });
      tools.append(searchForm, btn('筛选', filterPanel));
      const batch = btn('批量标记已修复', () => void runBatchOptimistic([...selected], 'fixed'));
      const batchIgnore = btn('批量标记已忽略', () => void runBatchOptimistic([...selected], 'ignored'));
      if (rights.batch) {
        batch.disabled = true;
        batchIgnore.disabled = true;
        tools.append(batch, batchIgnore);
      }
      body.append(tools);

      const quickBar = el('div');
      quickBar.className = 'prism-quick-bar';
      const statusPills = el('div');
      statusPills.className = 'prism-quick-pills';
      statusPills.setAttribute('role', 'group');
      statusPills.setAttribute('aria-label', '快捷状态筛选');
      for (const [val, labelText] of [
        ['active', '处理中'],
        ['unfixed', '未修复'],
        ['pending_review', '待复查'],
        ['fixed', '已修复'],
        ['ignored', '已忽略'],
        ['all', '全部'],
      ]) {
        const chip = btn(labelText, () => {
          if (filters.status === val) return;
          filters.status = val;
          page = 1;
          lastRow = null;
          void list();
        });
        chip.className = 'prism-quick-pill';
        chip.setAttribute('aria-pressed', String((filters.status || 'active') === val));
        statusPills.append(chip);
      }
      const sevPills = el('div');
      sevPills.className = 'prism-quick-pills';
      sevPills.setAttribute('role', 'group');
      sevPills.setAttribute('aria-label', '按严重程度筛选');
      for (const [val, labelText] of [['', '全部'], ['严重', '严重'], ['高', '高'], ['中', '中'], ['低', '低']]) {
        const chip = btn(labelText, () => {
          const next = filters.severity === val ? '' : val;
          filters.severity = next;
          page = 1;
          lastRow = null;
          void list();
        });
        chip.className = 'prism-quick-pill';
        chip.setAttribute('aria-pressed', String((filters.severity || '') === val));
        sevPills.append(chip);
      }
      quickBar.append(statusPills, sevPills);
      body.append(quickBar);

      const rows = el('ul');
      rows.className = 'library-list';
      const checkEntries = [];
      const rowStatusById = new Map();
      const batchBar = el('div');
      batchBar.className = 'prism-batch-bar';
      batchBar.hidden = true;
      const batchCountText = el('span', '已选 0 项');
      const syncBatchUi = () => {
        batch.disabled = !selected.size;
        batchIgnore.disabled = !selected.size;
        batchBar.hidden = !rights.batch || !selected.size;
        batchCountText.textContent = `已选 ${selected.size} 项`;
      };
      if (rights.batch) {
        const selectAllBtn = btn('全选本页', () => {
          for (const entry of checkEntries) {
            selected.add(entry.row.id);
            entry.check.checked = true;
            entry.li.classList.add('is-selected');
          }
          syncBatchUi();
        });
        const fixBarBtn = btn('批量标记已修复', () => void runBatchOptimistic([...selected], 'fixed', rowStatusById));
        fixBarBtn.className = 'primary';
        const ignoreBarBtn = btn('批量标记已忽略', () => void runBatchOptimistic([...selected], 'ignored', rowStatusById));
        const clearBarBtn = btn('取消选择', () => {
          selected.clear();
          lastCheckedIdx = -1;
          for (const entry of checkEntries) {
            entry.check.checked = false;
            entry.li.classList.remove('is-selected');
          }
          syncBatchUi();
        });
        batchBar.append(batchCountText, selectAllBtn, fixBarBtn, ignoreBarBtn, clearBarBtn);
      }
      let focus;
      for (const row of data.items) {
        const li = el('li'),
          title = row.title || '问题 #' + row.id;
        li.className = 'prism-issue-row';
        li.dataset.issueId = String(row.id);
        li.dataset.issueStatus = String(row.status || '');
        li.dataset.canHandle = String(Boolean(row.can_handle === true));
        rowStatusById.set(row.id, String(row.status || 'unfixed'));
        const sevRaw = String(row.severity || '').toLowerCase();
        li.dataset.severity = sevRaw.includes('严重') || sevRaw.includes('危急') || sevRaw === 'severe'
          ? 'severe'
          : sevRaw.includes('高') || sevRaw === 'high'
            ? 'high'
            : sevRaw.includes('中') || sevRaw === 'medium'
              ? 'medium'
              : 'low';
        if (row.status === 'fixed' || row.status === 'ignored') {
          li.dataset.resolved = 'true';
        }
        let checkBox = null;
        const b = btn(title, (ev) => {
          if (rights.batch && row.can_handle === true && (ev.metaKey || ev.ctrlKey || ev.shiftKey) && checkBox) {
            ev.preventDefault();
            const entryIdx = checkEntries.findIndex((c) => c.row.id === row.id);
            toggleCheckRange(entryIdx, ev.shiftKey, !checkBox.checked);
            return;
          }
          lastRow = row.id;
          detail(row.id);
        });
        b.className = 'library-row-button';
        if (row.id === lastRow) focus = b;
        if (rights.batch && row.can_handle === true) {
          const check = el('input');
          checkBox = check;
          check.type = 'checkbox';
          check.setAttribute('aria-label', '选择 ' + title);
          const entryIdx = checkEntries.length;
          checkEntries.push({ row, check, li });
          check.addEventListener('click', (ev) => {
            if (ev.shiftKey && lastCheckedIdx >= 0 && lastCheckedIdx !== entryIdx) {
              toggleCheckRange(entryIdx, true, check.checked);
            } else {
              lastCheckedIdx = entryIdx;
              if (check.checked) selected.add(row.id);
              else selected.delete(row.id);
              li.classList.toggle('is-selected', check.checked);
              syncBatchUi();
            }
          });
          li.append(check);
        }
        function toggleCheckRange(targetIdx, useRange, targetVal) {
          if (targetIdx < 0 || !checkEntries.length) return;
          const from = useRange && lastCheckedIdx >= 0 ? Math.min(lastCheckedIdx, targetIdx) : targetIdx;
          const to = useRange && lastCheckedIdx >= 0 ? Math.max(lastCheckedIdx, targetIdx) : targetIdx;
          for (let i = from; i <= to; i++) {
            const entry = checkEntries[i];
            if (!entry) continue;
            entry.check.checked = targetVal;
            entry.li.classList.toggle('is-selected', targetVal);
            if (targetVal) selected.add(entry.row.id);
            else selected.delete(entry.row.id);
          }
          lastCheckedIdx = targetIdx;
          syncBatchUi();
        }
        li.append(
          b,
          el(
            'small',
            [
              row.project,
              row.severity,
              row.file ? (row.line ? `${row.file}:${row.line}` : row.file) : '',
              names[row.status] || row.status,
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        );
        rows.append(li);
      }
      body.append(rows);
      if (rights.batch) {
        body.append(batchBar);
        const onListKeydown = (e) => {
          if (!dialog.open || !rows.isConnected) return;
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
            const tag = document.activeElement?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            e.preventDefault();
            for (const entry of checkEntries) {
              selected.add(entry.row.id);
              entry.check.checked = true;
              entry.li.classList.add('is-selected');
            }
            syncBatchUi();
          }
        };
        rows.setAttribute('tabindex', '-1');
        rows.addEventListener('keydown', onListKeydown);
        dialog.addEventListener('keydown', onListKeydown, { once: false });
      }
      if (!rows.childElementCount) {
        if (window.prismUX?.emptyState) {
          body.append(window.prismUX.emptyState({
            icon: 'check',
            title: '没有符合条件的问题',
            description: '当前筛选条件或状态下暂无待处理缺陷，可以放宽筛选或发起新的代码审查。',
            primaryLabel: '查看全部问题',
            onPrimary: () => {
              filters = { ...defaults(), status: 'all' };
              page = 1;
              void list();
            },
            secondaryLabel: '发起云端审查',
            onSecondary: () => {
              dialog.close();
              if (window.prismQualityReview?.open) window.prismQualityReview.open(trigger);
              else window.prismParityOps?.open?.(trigger, 'start-review');
            },
          }));
        } else {
          body.append(el('p', '没有符合条件的问题。'));
        }
      }
      const pager = el('div');
      pager.className = 'dialog-actions';
      if (page > 1)
        pager.append(
          btn('上一页', () => {
            page--;
            lastRow = null;
            list();
          }),
        );
      if (page < data.pages)
        pager.append(
          btn('下一页', () => {
            page++;
            lastRow = null;
            list();
          }),
        );
      body.append(pager);
      focus?.focus({ preventScroll: true });
    } catch (e) {
      fail(v, e, () => list(message));
    }
  }
  function filterPanel() {
    const v = begin('筛选问题', list);
    const keyword = el('input');
    keyword.maxLength = 240;
    keyword.value = filters.keyword;
    const severity = select(
      [['', '全部'], ...['严重', '高', '中', '低'].map((x) => [x, x])],
      filters.severity,
    );
    const type = select(
      [
        ['', '全部'],
        ...[
          '代码规范',
          '潜在Bug',
          '安全漏洞',
          '性能问题',
          '异常处理',
          '命名规范',
          '可维护性',
          '注释完整性',
        ].map((x) => [x, x]),
      ],
      filters.issue_type,
    );
    const status = select(
      [['active', '处理中'], ['all', '全部状态'], ...Object.entries(names)],
      filters.status,
    );
    const count = select(
      [20, 50, 100].map((n) => [String(n), String(n)]),
      String(size),
    );
    const project = select([['', '全部项目']], ''),
      projectArea = el('div');
    if (filters.project) {
      project.add(new Option('项目 #' + filters.project, filters.project));
      project.value = filters.project;
    }
    if (rights.projects) {
      projectArea.append(label('项目', project));
      const more = btn('加载更多项目', () => loadProjects(projectPage + 1));
      let projectPage = 0;
      async function loadProjects(n) {
        more.disabled = true;
        try {
          const response = await req({ action: 'projects', page: n });
          if (!valid(v)) return;
          for (const row of response.items) {
            const existing = Array.from(project.options).find(
              (o) => o.value === row.id,
            );
            if (existing) existing.textContent = row.name;
            else project.add(new Option(row.name, row.id));
          }
          projectPage = n;
          more.hidden = n >= response.pages;
          note.textContent = '';
        } catch (e) {
          if (valid(v)) note.textContent = String(e?.message || e);
        } finally {
          more.disabled = false;
        }
      }
      projectArea.append(more);
      void loadProjects(1);
    }
    body.append(
      choiceForm(
        [
          label('关键词', keyword),
          projectArea,
          label('严重程度', severity),
          label('问题类型', type),
          label('状态', status),
          label('每页条数', count),
        ],
        () => {
          filters = {
            keyword: keyword.value.trim(),
            project: project.value || null,
            severity: severity.value,
            issue_type: type.value,
            status: status.value,
          };
          page = 1;
          size = Number(count.value);
          lastRow = null;
          list();
        },
      ),
    );
    keyword.focus();
  }
  async function detail(id, expected = null, uncertain = false, task = null) {
    const v = begin('问题详情', list);
    note.textContent = '正在读取问题…';
    try {
      const item = await req({ action: 'detail', id });
      if (!valid(v)) return;
      if (item.id !== id || (task && item.task !== task)) throw Error('回读编号不一致。');
      heading.textContent = item.title || '问题 #' + id;
      note.textContent =
        expected && item.status !== expected
          ? '当前状态与提交值不同，请核对处理记录。'
          : expected
            ? `已更新为「${names[expected] || expected}」。`
            : uncertain
              ? '请核对最新处理记录。'
              : '';
      const dl = el('dl');
      dl.className = 'library-fields';
      for (const [k, value] of [
        ['状态', names[item.status] || item.status],
        ['类型', item.issue_type],
        ['严重程度', item.severity],
        ['文件', item.file],
        ['行号', item.line],
        ['说明', item.description],
        ['修复建议', item.suggestion],
        ['处理人编号', item.handled_by],
        ['处理时间', item.handled_at],
      ]) {
        if (value != null && value !== '')
          dl.append(el('dt', k), el('dd', value));
      }
      body.append(dl);
      const detailActions = el('div');
      detailActions.className = 'prism-detail-quick-actions';
      async function quickTransition(nextStatus) {
        if (busy) return;
        const prevStatus = item.status;
        const firstDd = dl.querySelector('dd');
        if (firstDd) firstDd.textContent = names[nextStatus] || nextStatus;
        lock(true);
        note.textContent = '已更新为' + (names[nextStatus] || nextStatus) + '，正在同步…';
        try {
          await req({ action: 'set_status', id: item.id, status: nextStatus });
          if (!valid(v)) return;
          await detail(item.id, nextStatus);
          window.prismUX?.toast?.(`已标记为${names[nextStatus] || nextStatus}，可在「${names[nextStatus] || nextStatus}」筛选中查看`, {
            undoLabel: '撤销',
            onUndo: async () => {
              await req({ action: 'set_status', id: item.id, status: prevStatus });
              if (dialog.open) await detail(item.id, prevStatus);
            },
          });
        } catch (e) {
          if (firstDd) firstDd.textContent = names[prevStatus] || prevStatus;
          fail(v, e, () => detail(item.id, null, true));
        }
      }
      if (rights.handle && item.can_handle === true) {
        if (item.status !== 'fixed') {
          const markFixed = btn('标记已修复', () => void quickTransition('fixed'));
          markFixed.className = 'primary';
          detailActions.append(markFixed);
        }
        if (item.status !== 'ignored') {
          detailActions.append(btn('标记已忽略', () => void quickTransition('ignored')));
        }
        detailActions.append(btn('更改状态', () => edit(item)));
      }
      if (typeof window.prismLibrary?.openContent === 'function') {
        detailActions.append(
          btn('查看审查任务', () => {
            const origin = trigger;
            dialog.close();
            window.prismLibrary.openContent('tasks', origin, item.task);
          }),
        );
      }
      if (detailActions.childElementCount) body.append(detailActions);
    } catch (e) {
      fail(v, e, () => detail(id, expected, uncertain, task));
    }
  }
  function edit(item) {
    const v = begin('更改状态', () => detail(item.id));
    const status = select(Object.entries(names), item.status);
    const form = choiceForm(
      [label('处理状态', status)],
      async () => {
        const next = status.value;
        if (next === item.status) {
          detail(item.id);
          return;
        }
        lock(true);
        form.querySelector('button').disabled = true;
        status.disabled = true;
        note.textContent = '正在保存…';
        try {
          await req({ action: 'set_status', id: item.id, status: next });
          if (valid(v)) await detail(item.id, next);
        } catch (e) {
          fail(v, e, () => detail(item.id, null, true));
        }
      },
      '保存',
    );
    body.append(form);
    status.focus();
  }
  async function runBatchOptimistic(ids, targetStatus = 'fixed', prevStatusMap = null) {
    if (!rights.batch || !ids.length) return;
    const labelText = targetStatus === 'ignored' ? '已忽略' : '已修复';
    if (ids.length > 10 && window.prismUX?.confirm) {
      const agreed = await window.prismUX.confirm({
        title: `确认批量标记${labelText}`,
        message: `将把选中的 ${ids.length} 条问题统一标记为「${labelText}」，是否继续？`,
        okLabel: `确认标记 ${ids.length} 条`,
        cancelLabel: '取消',
        destructive: targetStatus === 'ignored',
      });
      if (!agreed) return;
    }
    const v = generation;
    const restoreItems = ids.map((id) => ({ id, status: prevStatusMap?.get?.(id) || 'unfixed' }));
    lock(true);
    note.textContent = `正在批量标记 ${ids.length} 条为${labelText}…`;
    try {
      await req({ action: 'batch_status', ids, status: targetStatus, confirmed: true });
      if (!valid(v)) return;
      await list(`已将 ${ids.length} 条问题标记为${labelText}。`);
      window.prismUX?.toast?.(`已批量标记 ${ids.length} 条为${labelText}`, {
        undoLabel: '撤销全部',
        onUndo: async () => {
          for (const entry of restoreItems) {
            await req({ action: 'set_status', id: entry.id, status: entry.status }).catch(() => {});
          }
          if (dialog.open) await list('已撤销上次批量状态修改。');
        },
      });
    } catch (e) {
      fail(v, e, () => confirmBatch(ids, targetStatus));
    }
  }

  async function quickSetStatusFromRow(id, nextStatus, prevStatus) {
    if (!scope || !id) return;
    const rowEl = body.querySelector(`.prism-issue-row[data-issue-id="${CSS.escape(String(id))}"]`);
    if (rowEl) {
      rowEl.dataset.issueStatus = nextStatus;
      rowEl.style.opacity = '0.55';
    }
    try {
      await req({ action: 'set_status', id, status: nextStatus });
      window.prismUX?.toast?.(`问题 #${id} 已标记为${names[nextStatus] || nextStatus}，可在「${names[nextStatus] || nextStatus}」筛选中查看`, {
        undoLabel: '撤销',
        onUndo: async () => {
          await req({ action: 'set_status', id, status: prevStatus || 'unfixed' });
          if (dialog.open) await list();
        },
      });
      if (dialog.open && !busy) await list();
    } catch (err) {
      if (rowEl) {
        rowEl.dataset.issueStatus = prevStatus || '';
        rowEl.style.opacity = '';
      }
      window.prismUX?.toast?.(typeof err === 'string' ? err : '更新状态失败', 'warn');
    }
  }

  function confirmBatch(ids, targetStatus = 'fixed') {
    if (!rights.batch || !ids.length) return;
    const labelText = targetStatus === 'ignored' ? '已忽略' : '已修复';
    const v = begin('批量标记' + labelText, list);
    const apply = btn('确认标记', async () => {
      if (busy) return;
      lock(true);
      apply.disabled = true;
      try {
        await req({ action: 'batch_status', ids, status: targetStatus, confirmed: true });
        if (valid(v)) verify(ids, targetStatus);
      } catch (e) {
        fail(v, e, () => verify(ids, targetStatus));
      }
    });
    body.append(
      el('p', '将选中的 ' + ids.length + ' 条问题标记为' + labelText + '。'),
      apply,
    );
  }
  async function verify(ids, targetStatus = 'fixed') {
    const labelText = targetStatus === 'ignored' ? '已忽略' : '已修复';
    const v = begin('核对问题状态', list);
    note.textContent = '正在核对…';
    try {
      let changed = 0;
      for (let i = 0; i < ids.length; i += 5) {
        const batch = ids.slice(i, i + 5);
        const rows = await Promise.all(
          batch.map((id) => req({ action: 'detail', id })),
        );
        if (!valid(v)) return;
        rows.forEach((r, i) => {
          if (r.id !== batch[i]) throw Error('回读编号不一致。');
          if (r.status === targetStatus) changed++;
        });
      }
      await list(
        changed === ids.length
          ? '已核对 ' + changed + ' 条问题为' + labelText + '。'
          : '已标记' + labelText + ' ' + changed + ' / ' + ids.length + ' 条，请核对当前记录。',
      );
    } catch (e) {
      fail(v, e, () => verify(ids, targetStatus));
    }
  }
  back.addEventListener('click', () => {
    if (!busy && returnTo) returnTo();
  });
  close.addEventListener('click', () => {
    if (!busy) dialog.close();
  });
  dialog.addEventListener('cancel', (e) => {
    if (busy) e.preventDefault();
  });
  function clear() {
    generation++;
    scope = null;
    rights = null;
    selected = null;
    busy = false;
    lastRow = null;
    returnTo = null;
    body.replaceChildren();
    heading.textContent = note.textContent = '';
    dialog.removeAttribute('aria-busy');
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    const finish = afterClose;
    afterClose = null;
    clear();
    if (!document.querySelector('dialog[open]') && trigger?.isConnected)
      trigger.focus();
    // 从审查报告「打开问题详情」而来：关闭后回到原报告页，而不是掉回工作台。
    if (typeof finish === 'function') window.setTimeout(() => { try { finish(); } catch { /* ignore */ } }, 0);
  });
  window.addEventListener('prism:account-changed', () => {
    clear();
    if (dialog.open) dialog.close();
  });
  window.prismIssueActions = Object.freeze({
    async open(origin, issue = null) {
      if (dialog.open || (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]'))) return;
      trigger = origin || document.activeElement;
      afterClose = typeof issue?.returnTo === 'function' ? issue.returnTo : null;
      filters = defaults();
      page = 1;
      size = 20;
      lastRow = null;
      dialog.showModal();
      const v = begin('问题中心', null);
      try {
        const person = await window.prismAccount.current();
        if (v !== generation || !dialog.open) return;
        scope = person?.scope;
        if (!scope) {
          note.textContent = '请先登录 Prism。';
          return;
        }
        if (issue) {
          if (scope !== issue.scope) {
            dialog.close();
            return;
          }
          rights = await req({ action: 'access' });
          if (!valid(v)) return;
          await detail(issue.id, null, false, issue.task);
        } else {
          await list();
        }
      } catch (e) {
        if (v === generation && dialog.open)
          note.textContent = String(e?.message || e);
      }
    },
    quickSetStatus: quickSetStatusFromRow,
  });
})();
