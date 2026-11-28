'use strict';

(() => {
  const dialog = byId('hosting-dialog');
  const opener = byId('workspace-hosting');
  const title = byId('hosting-title');
  const destination = byId('hosting-destination');
  const project = byId('hosting-project');
  const quota = byId('hosting-quota');
  const content = byId('hosting-content');
  const status = byId('hosting-status');
  const error = byId('hosting-error');
  const confirmButton = byId('hosting-confirm');
  const retryButton = byId('hosting-retry');
  const closeButton = byId('hosting-close');
  const more = {
    destinations: byId('hosting-more-destinations'),
    projects: byId('hosting-more-projects'),
    reports: byId('hosting-more-reports'),
  };
  const format = new Intl.NumberFormat('zh-CN');
  const ruleNames = {
    merge_conflict_markers: '合并冲突标记',
    mixed_line_endings: '换行符不一致',
    missing_final_newline: '文件末尾缺少换行',
    blank_line_whitespace: '空行含空格',
    model_clarity: '可读性',
    model_consistency: '一致性',
    model_structure: '结构',
    model_conciseness: '简洁性',
  };
  let panel = null;

  function makeOption(value, text) {
    const option = document.createElement('option');
    option.textContent = text;
    option.value = value;
    return option;
  }

  function alive(scope) {
    return panel === scope && dialog.open;
  }

  function setBusy(scope, busy) {
    scope.busy = busy;
    dialog.setAttribute('aria-busy', String(busy));
    confirmButton.setAttribute('aria-disabled', String(busy));
    for (const control of [destination, project, ...Object.values(more)]) {
      control.disabled = busy;
    }
  }

  async function run(scope, action, retry = true) {
    if (!alive(scope) || scope.busy) return;
    setBusy(scope, true);
    retryButton.hidden = true;
    error.hidden = true;
    status.textContent = '';
    try {
      await action();
    } catch (problem) {
      if (alive(scope)) {
        error.textContent = typeof problem === 'string' ? problem : '无法更新云端报告。';
        error.hidden = false;
        const expired = problem === '账户登录已失效，请重新登录。';
        const forbidden = problem === '没有此范围的托管权限。' || problem === '当前账户没有此操作的权限。';
        const deleted = problem === '此报告已移除，请重新审查生成新报告。';
        if (expired) {
          scope.accountScope = null;
          scope.preview = null;
          destination.replaceChildren(makeOption('', '个人空间'));
          project.replaceChildren();
          byId('hosting-project-label').hidden = true;
          byId('hosting-account').textContent = '';
          for (const control of Object.values(more)) control.hidden = true;
        }
        if (expired || forbidden) {
          content.replaceChildren();
          quota.textContent = '';
          more.reports.hidden = true;
        }
        if (expired || forbidden || deleted) offer(scope, '', null);
        scope.retry = action;
        retryButton.hidden = !retry || expired || forbidden || deleted;
      }
    } finally {
      if (alive(scope)) setBusy(scope, false);
    }
  }

  function request(scope, params) {
    return invoke('workspace_report_hosting', { scope: scope.accountScope, request: params });
  }

  function page(scope, segment, result) {
    scope.cursors[segment] = result.next_before_id;
    more[segment].hidden = !result.next_before_id;
  }

  function target() {
    return {
      enterprise_id: destination.value || null,
      project_id: project.value || null,
    };
  }

  function offer(scope, label, action) {
    scope.confirm = action;
    confirmButton.hidden = !action;
    confirmButton.textContent = label;
  }

  function usage(scope, data) {
    scope.canWrite = data.can_write
      && (!project.value || project.selectedOptions[0]?.dataset.writable === 'true');
    const tier = { free: '基础版', reviewer: '审查员', enterprise: '企业版' }[data.tier] ?? '';
    const units = (bytes) => format.format(bytes / (1024 ** 2));
    quota.textContent = [
      tier,
      format.format(data.used_reports) + ' / ' + format.format(data.report_limit) + ' 份',
      units(data.used_bytes) + ' / ' + units(data.byte_limit) + ' MiB',
    ].filter(Boolean).join(' · ');
  }

  function button(label, action) {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = label;
    control.addEventListener('click', action);
    return control;
  }

  function printPayload(payload) {
    const article = document.createElement('article');
    const heading = document.createElement('h3');
    heading.textContent = payload.title;
    const findings = document.createElement('ul');
    for (const finding of payload.findings) {
      const item = document.createElement('li');
      item.textContent = '第 ' + format.format(finding.line) + ' 行 · ' + (ruleNames[finding.rule_id] ?? finding.rule_id);
      findings.append(item);
    }
    article.append(heading);
    if (payload.summary.text) {
      const summary = document.createElement('p');
      summary.textContent = payload.summary.text;
      article.append(summary);
    }
    if (findings.children.length) article.append(findings);
    return article;
  }

  async function detail(scope, selected, reportKey) {
    const report = await request(scope, { action: 'read', scope: selected, report_key: reportKey });
    if (!alive(scope)) return;
    if (!report) throw '这份云端报告已不可用。';
    const article = printPayload(report.payload);
    const actions = document.createElement('div');
    actions.className = 'hosting-actions';
    actions.append(button('返回报告', () => run(scope, () => list(scope))));
    if (report.can_delete) {
      actions.append(button('移除云端报告', () => {
        if (scope.busy || !alive(scope)) return;
        status.textContent = '移除后将归还托管额度。';
        let removed = false;
        offer(scope, '确认移除', async () => {
          if (!removed) {
            await request(scope, { action: 'delete', scope: selected, report_key: reportKey });
            removed = true;
          }
          if (!alive(scope)) return;
          const remaining = await request(scope, {action:'read',scope:selected,report_key:reportKey});
          if (!alive(scope)) return;
          if (remaining) throw '云端仍有这份报告，请刷新后核对。';
          if (scope.reportKey === reportKey) {
            scope.reportKey = null;
            title.textContent = '云端报告';
          }
          await list(scope);
          if (alive(scope)) status.textContent = '已移除云端报告。';
        });
        confirmButton.focus();
      }));
    }
    article.append(actions);
    content.replaceChildren(article);
    more.reports.hidden = true;
    offer(scope, '', null);
    actions.querySelector('button').focus();
  }

  function appendReport(scope, selected, report) {
    const article = document.createElement('article');
    const heading = document.createElement('h3');
    heading.textContent = report.title;
    const date = document.createElement('p');
    date.className = 'path';
    date.textContent = reportDate.format(new Date(report.created_at));
    article.append(heading, date, button('查看报告', () => run(scope, () => detail(scope, selected, report.report_key))));
    content.append(article);
  }

  async function list(scope, cursor = null) {
    const selected = target();
    if (!cursor) {
      quota.textContent = '';
      content.replaceChildren();
      more.reports.hidden = true;
      offer(scope, '', null);
    }
    if (selected.enterprise_id && !selected.project_id) return;
    const response = await request(scope, { action: 'reports', scope: selected, cursor });
    if (!alive(scope)) return;
    usage(scope, response.quota);
    if (scope.reportKey) {
      const article = printPayload(scope.preview);
      content.replaceChildren(article);
      const hosted = await request(scope, { action: 'read', scope: selected, report_key: scope.reportKey });
      if (!alive(scope)) return;
      if (hosted) {
        article.append(button('查看报告', () => run(scope, () => detail(scope, selected, scope.reportKey))));
      } else if (scope.canWrite) {
        let saved = false;
        const reportKey = scope.reportKey;
        offer(scope, '确认托管', async () => {
          if (!saved) {
            await request(scope, { action: 'put', scope: selected, report_key: reportKey });
            saved = true;
          }
          if (!alive(scope)) return;
          const current = await request(scope, { action: 'reports', scope: selected, cursor: null });
          if (!alive(scope)) return;
          usage(scope, current.quota);
          await detail(scope, selected, reportKey);
          if (alive(scope)) status.textContent = '云端报告已保存。';
        });
      } else {
        status.textContent = '当前没有可用托管额度或写入权限。';
      }
      return;
    }
    for (const report of response.items) appendReport(scope, selected, report);
    page(scope, 'reports', response);
    if (!content.children.length) status.textContent = '暂无云端报告。';
  }

  async function projects(scope, cursor = null) {
    const enterprise = destination.value || null;
    if (!cursor) {
      project.replaceChildren(makeOption('', enterprise ? '选择企业项目' : '个人空间（未关联项目）'));
      more.projects.hidden = true;
      byId('hosting-project-label').hidden = false;
      project.setAttribute('aria-label', enterprise ? '企业项目' : '个人项目');
      byId('hosting-project-label').firstChild.textContent = enterprise ? '企业项目 ' : '个人项目 ';
      await list(scope);
    }
    if (!alive(scope)) return;
    const response = await request(scope, { action: 'projects', enterprise_id: enterprise, cursor });
    if (!alive(scope)) return;
    for (const item of response.items) {
      const option = makeOption(item.project_id, item.project_name);
      option.dataset.writable = item.can_write;
      project.append(option);
    }
    page(scope, 'projects', response);
  }

  async function destinations(scope, cursor = null) {
    const response = await request(scope, { action: 'destinations', cursor });
    if (!alive(scope)) return;
    for (const item of response.items) destination.append(makeOption(item.enterprise_id, item.name));
    page(scope, 'destinations', response);
  }

  async function prepare(scope) {
    const current = await window.prismAccount.current();
    if (!alive(scope)) return;
    if (!current?.scope) {
      status.textContent = '请登录 Prism 后查看云端报告。';
      content.replaceChildren(button('登录 Prism', () => {
        if (alive(scope)) void window.prismAccount.open(closeButton);
      }));
      return;
    }
    scope.accountScope = current.scope;
    byId('hosting-account').textContent = current.nickname || current.username;
    if (scope.reportKey) {
      scope.preview = await invoke('workspace_hosting_preview', { scope: scope.accountScope, reportKey: scope.reportKey });
    }
    if (!alive(scope)) return;
    destination.replaceChildren(makeOption('', '个人空间'));
    await projects(scope);
    if (alive(scope)) await destinations(scope);
  }

  function open(reportKey, from, returnButton = null) {
    const scope = { reportKey, from, returnButton, cursors: {}, busy: false };
    panel = scope;
    title.textContent = reportKey ? '托管报告' : '云端报告';
    destination.replaceChildren(makeOption('', '个人空间'));
    project.replaceChildren();
    byId('hosting-project-label').hidden = true;
    byId('hosting-account').textContent = '';
    quota.textContent = '';
    content.replaceChildren();
    for (const item of Object.values(more)) item.hidden = true;
    offer(scope, '', null);
    dialog.showModal();
    closeButton.focus({ preventScroll: true });
    return run(scope, () => prepare(scope));
  }

  window.addEventListener('prism:account-changed', () => {
    const scope = panel;
    if (!scope || !dialog.open) return;
    if (!scope.accountScope) {
      if (!scope.busy) void run(scope, () => prepare(scope));
      return;
    }
    scope.accountScope = null;
    scope.preview = null;
    scope.returnButton = null;
    content.replaceChildren();
    quota.textContent = '';
    byId('hosting-account').textContent = '';
    destination.replaceChildren();
    project.replaceChildren();
    offer(scope, '', null);
    dialog.close();
  });
  window.openPrismHosting = open;
  opener.addEventListener('click', () => void open(null, opener));
  closeButton.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    const old = panel;
    panel = null;
    if (old?.returnButton?.isConnected) {
      reviewDialog.showModal();
      old.returnButton.focus();
    } else {
      focusWorkspaceControl(old?.from);
    }
  });
  destination.addEventListener('change', () => {
    const scope = panel;
    if (scope?.accountScope) void run(scope, () => projects(scope));
  });
  project.addEventListener('change', () => {
    const scope = panel;
    if (scope?.accountScope) void run(scope, () => list(scope));
  });
  more.destinations.addEventListener('click', () => {
    const scope = panel;
    if (scope?.cursors.destinations) void run(scope, () => destinations(scope, scope.cursors.destinations));
  });
  more.projects.addEventListener('click', () => {
    const scope = panel;
    if (scope?.cursors.projects) void run(scope, () => projects(scope, scope.cursors.projects));
  });
  more.reports.addEventListener('click', () => {
    const scope = panel;
    if (scope?.cursors.reports) void run(scope, () => list(scope, scope.cursors.reports));
  });
  confirmButton.addEventListener('click', () => {
    if (panel?.confirm) void run(panel, panel.confirm);
  });
  retryButton.addEventListener('click', () => {
    if (panel?.retry) void run(panel, panel.retry);
  });
})();
