'use strict';

(() => {
  const dataDialog = byId('client-data-dialog');
  const title = byId('client-data-title');
  const state = byId('client-data-status');
  const failure = byId('client-data-error');
  const items = byId('client-data-items');
  const reload = byId('client-data-reload');
  const pair = byId('client-data-pair');
  const openEnterprises = byId('client-data-enterprises');
  const enterpriseNavigation = byId('client-enterprise-navigation');
  const enterpriseBack = byId('client-enterprise-back');
  const enterpriseTitle = byId('client-enterprise-title');
  const enterpriseDetail = byId('client-enterprise-detail');
  const enterpriseMore = byId('client-enterprise-more');
  const projectTasks = byId('client-project-tasks');
  const projectReports = byId('client-project-reports');
  const announcements = byId('client-open-announcements');
  const forum = byId('client-open-forum');
  const openChat = byId('client-open-conversations');
  const openWallet = byId('client-open-wallet');
  const openEnterpriseWallet = byId('client-open-enterprise-wallet');
  const community = createEnterpriseCommunity(dataDialog);
  const chat = createEnterpriseChat(dataDialog);
  const wallet = createDesktopWallet(dataDialog);
  const projectViews = Object.freeze({
    project: { title: '项目详情', back: '返回项目列表' },
    tasks: { title: '审查任务', back: '返回项目详情', empty: '暂无审查任务。' },
    task: { title: '任务详情', back: '返回任务列表' },
    reports: { title: '审查报告', back: '返回项目详情', empty: '暂无审查报告。' },
    report: { title: '报告详情', back: '返回报告列表' },
  });
  const reviewStates = Object.freeze({
    pending: '待处理', running: '执行中', success: '已完成', partial: '部分完成', failed: '未完成', cancelled: '已取消',
  });
  const severities = Object.freeze({ severe: '严重', high: '高', medium: '中', low: '低' });
  const reviewTypes = Object.freeze({
    quick: '快速审查', standard: '标准审查', security: '安全审查', performance: '性能审查', full: '全面审查', discuss: '圆桌讨论',
    sandbox_test: '沙箱测试', pentest: '渗透测试', security_scan: '安全扫描', fullchain_audit: '全链路审计',
  });
  const enterpriseRoles = Object.freeze({ owner: '所有者', admin: '管理员', member: '成员' });
  const projectRoles = Object.freeze({ admin: '管理员', leader: '组长', editor: '编辑者', reviewer: '审查员', viewer: '查看者' });
  const pairingLost = '设备配对已失效。';
  const projectAccessChanged = '当前企业项目权限已变化。';
  const invalidDirectory = '无法核对企业目录回执。';
  const invalidActivity = '无法核对项目活动回执。';
  const unavailableDirectory = '暂时无法读取企业目录，请重试。';
  const unavailableActivity = '暂时无法读取项目活动，请重试。';
  const unavailableRecord = '当前记录不可用，请返回列表。';
  const retryableDirectoryErrors = new Set([unavailableDirectory, unavailableActivity, '请求过于频繁，请稍后重试。']);
  const sources = byId('task-sources');
  const localSource = byId('show-local-tasks');
  const remoteSource = byId('show-remote-tasks');
  const jobStates = {
    queued: '待处理', running: '执行中', succeeded: '已完成',
    failed: '执行失败', expired: '已过期', cancelled: '已取消',
  };
  const ACTIVE_INTERVAL_MS = 3_000;
  const IDLE_INTERVAL_MS = 12_000;
  let shown;
  let timer;

  function visible(panel) {
    return panel === shown && dataDialog.open;
  }

  function jobInProgress(job) {
    return job.status === 'queued' || job.status === 'running';
  }

  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function row(identifier) {
    const item = document.createElement('li');
    const label = document.createElement('p');
    const detail = document.createElement('small');
    item.append(label, detail);
    if (identifier) {
      item.dataset.jobId = identifier;
      label.setAttribute('aria-live', 'polite');
      const reference = document.createElement('code');
      reference.textContent = identifier;
      item.append(reference);
    }
    return item;
  }

  function accountRow(label, detail) {
    const item = row();
    item.children[0].textContent = label;
    item.children[1].textContent = detail;
    return item;
  }

  function activityRows(jobs) {
    const oldRows = new Map(Array.from(items.children, item => [item.dataset.jobId, item]));
    let position = items.firstElementChild;
    for (const job of jobs) {
      const date = new Date(job.finished_at || job.started_at || job.created_at);
      const time = Number.isFinite(date.getTime()) ? reportDate.format(date) : '';
      const facts = [time];
      if (job.status === 'succeeded' && Number.isInteger(job.total_findings)) {
        facts.push(job.total_findings + ' 项发现');
      }
      if (job.reason && ['expired', 'cancelled', 'failed'].includes(job.status)) {
        facts.push(job.status === 'expired' ? '接单期限已结束' : '桌面审查未完成');
      }
      const item = oldRows.get(job.job_id) || row(job.job_id);
      oldRows.delete(job.job_id);
      setText(item.children[0], jobStates[job.status] || '状态待核对');
      setText(item.children[1], facts.filter(Boolean).join(' · '));
      if (item !== position) items.insertBefore(item, position);
      position = item.nextElementSibling;
    }
    for (const item of oldRows.values()) item.remove();
  }

  function renderLocalTasks(panel, result) {
    const oldRows = new Map(Array.from(items.children, item => [item.dataset.jobId, item]));
    let position = items.firstElementChild;
    for (const task of result.tasks) {
      let item = oldRows.get(task.task_key);
      if (!item) {
        item = row();
        item.dataset.jobId = task.task_key;
        const openReport = document.createElement('button');
        openReport.type = 'button';
        openReport.textContent = '查看报告';
        openReport.addEventListener('click', () => {
          if (!visible(panel) || openReport.hidden) return;
          dataDialog.close();
          void showReview(panel.opener, async () => ({
            reports: [await invoke('workspace_local_review_task_report', { taskKey: task.task_key })],
            unreadable: 0,
          }), '正在读取本地记录…');
        });
        item.append(openReport);
      }
      oldRows.delete(task.task_key);
      setText(item.children[0], task.workspace + ' / ' + task.relative_path);
      const date = new Date(task.finished_at_ms || task.created_at_ms);
      const facts = [localReviewStates[task.status] || '状态待核对'];
      if (Number.isFinite(date.getTime())) facts.push(reportDate.format(date));
      setText(item.children[1], facts.join(' · '));
      item.children[2].hidden = task.status !== 'completed' || !task.report_key;
      if (item !== position) items.insertBefore(item, position);
      position = item.nextElementSibling;
    }
    for (const item of oldRows.values()) item.remove();
    setText(state, result.unreadable ? result.unreadable + ' 项任务无法读取。'
      : result.tasks.length ? '' : '暂无本地审查任务。');
    panel.nextPoll = result.tasks.some(task => task.status === 'running') ? ACTIVE_INTERVAL_MS : null;
  }

  function hideEnterpriseControls() {
    openEnterprises.hidden = true;
    projectTasks.hidden = true;
    projectReports.hidden = true;
    announcements.hidden = true;
    forum.hidden = true;
    openChat.hidden = true;
    openWallet.hidden = true;
    openEnterpriseWallet.hidden = true;
    enterpriseNavigation.hidden = true;
    enterpriseMore.hidden = true;
    setText(enterpriseTitle, '');
    setText(enterpriseDetail, '');
    enterpriseDetail.hidden = true;
    reload.hidden = false;
    reload.textContent = '刷新';
  }

  function paintAccount(panel) {
    hideEnterpriseControls();
    const context = panel.accountContext;
    pair.hidden = Boolean(context);
    if (!context) {
      items.replaceChildren();
      setText(state, '这台电脑尚未配对。');
      return;
    }
    const { account, device } = context;
    items.replaceChildren(
      accountRow(account.display_name || account.username,
        account.display_name ? '账号 ' + account.username : 'Prism 账户'),
      accountRow(device.display_name, '已配对的电脑'),
    );
    openEnterprises.hidden = !panel.identity;
    openWallet.hidden = !panel.identity;
    setText(state, '');
  }

  function directoryCurrent(panel, directory) {
    return visible(panel) && panel.view === 'account' && panel.directory === directory;
  }

  function roleLabel(entry, isProject) {
    const role = (isProject ? projectRoles : enterpriseRoles)[entry.role];
    const facts = [`${isProject ? '项目角色' : '企业角色'} · ${role}`];
    if (entry.status === 'suspended') facts.push('已暂停');
    if (entry.status === 'archived') facts.push('已归档');
    return facts.join(' · ');
  }

  function renderEnterpriseState(view) {
    const isProject = Boolean(view.company);
    openEnterprises.hidden = true;
    openWallet.hidden = true;
    enterpriseNavigation.hidden = false;
    const action = view.activity?.action;
    const navigation = projectViews[action];
    enterpriseBack.textContent = view.backLabel ?? navigation?.back ?? (isProject ? '返回企业' : '返回账户');
    setText(enterpriseTitle, navigation?.title ?? (isProject ? '企业项目' : '我的企业'));
    projectTasks.hidden = action !== 'project' || view.projectDetails?.can_view_tasks !== true;
    projectReports.hidden = action !== 'project' || view.projectDetails?.can_view_reports !== true;
    const canOpenEnterprisePages = ['active', 'suspended'].includes(view.company?.status)
      && !view.activity && !view.accessChanged;
    for (const entry of [announcements, forum, openChat]) {
      entry.hidden = !canOpenEnterprisePages;
      entry.disabled = Boolean(view.pending);
    }
    openEnterpriseWallet.hidden = Boolean(view.activity)
      || !['active', 'suspended'].includes(view.company?.status)
      || !['owner', 'admin'].includes(view.company?.role);
    openEnterpriseWallet.disabled = Boolean(view.pending);
    setText(enterpriseDetail, isProject && !view.accessChanged
      ? view.company.name + ' · ' + roleLabel(view.company, false) : '');
    enterpriseDetail.hidden = !enterpriseDetail.textContent;
    pair.hidden = true;
    const hasMore = view.cursor !== null;
    const moreHadFocus = document.activeElement === enterpriseMore;
    const reloadHadFocus = document.activeElement === reload;
    enterpriseMore.hidden = !hasMore;
    enterpriseMore.setAttribute('aria-disabled', String(Boolean(view.pending)));
    reload.hidden = view.accessChanged;
    reload.setAttribute('aria-disabled', String(Boolean(view.pending)));
    reload.textContent = view.retry ? '重试' : '刷新';
    failure.hidden = !view.error;
    setText(failure, view.error);
    dataDialog.setAttribute('aria-busy', String(Boolean(view.pending)));
    setText(state, view.pending && !view.rows.size ? '正在读取…'
      : view.loaded && !view.error && !view.rows.size
        ? (navigation ? navigation.empty ?? '' : isProject ? '暂无可查看的项目。' : '暂未加入企业。') : '');
    if (view.accessChanged && reloadHadFocus) enterpriseBack.focus({ preventScroll: true });
    else if (!hasMore && moreHadFocus) (view.accessChanged ? enterpriseBack : reload).focus({ preventScroll: true });
  }

  function openDirectoryView(panel, company, activity, opener) {
    const parent = panel.directory ?? null;
    if (parent) parent.pending = null;
    const view = {
      company, activity, parent, opener, rows: new Map(), cursor: null, pending: null,
      loaded: false, retry: null, error: '', accessChanged: false, projectDetails: null,
    };
    panel.directory = view;
    items.replaceChildren();
    renderEnterpriseState(view);
    enterpriseTitle.focus({ preventScroll: true });
    void readEnterprisePage(panel);
  }

  function entryButton(item, name, open) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'client-enterprise-entry';
    button.textContent = name;
    button.addEventListener('click', () => open(button));
    item.children[0].replaceChildren(button);
    return item;
  }

  function enterpriseRow(panel, view, entry) {
    const isProject = Boolean(view.company);
    const item = accountRow(entry.name, roleLabel(entry, isProject));
    return entryButton(item, entry.name, opener => {
      if (!directoryCurrent(panel, view)) return;
      if (isProject) openDirectoryView(panel, view.company, { action: 'project', project: entry }, opener);
      else openDirectoryView(panel, entry, null, opener);
    });
  }

  function clearDirectoryResults(view) {
    view.rows.clear();
    view.cursor = null;
    view.loaded = false;
    view.projectDetails = null;
  }

  function applyDirectoryFailure(panel, view, problem, afterId) {
    const error = typeof problem === 'string' ? problem : view.activity ? unavailableActivity : unavailableDirectory;
    if (error === pairingLost) {
      community.syncIdentity(null);
      chat.syncIdentity(null);
      wallet.reset();
      panel.directory = null;
      panel.identity = null;
      panel.accountContext = null;
      paintAccount(panel);
      setText(state, '');
      setText(failure, error);
      failure.hidden = false;
      reload.removeAttribute('aria-disabled');
      dataDialog.removeAttribute('aria-busy');
      pair.focus({ preventScroll: true });
      return;
    }
    view.error = error;
    if (retryableDirectoryErrors.has(error)) {
      view.retry = { afterId };
      return;
    }
    clearDirectoryResults(view);
    items.replaceChildren();
    if (view.activity && error === unavailableRecord) {
      view.accessChanged = true;
      if (view.parent) {
        clearDirectoryResults(view.parent);
        view.parent.accessChanged = true;
        view.opener = null;
      }
    }
    if (view.parent && [projectAccessChanged, invalidDirectory, invalidActivity].includes(error)) {
      view.accessChanged = true;
      let ancestor = view.parent;
      while (ancestor) {
        clearDirectoryResults(ancestor);
        ancestor.accessChanged = true;
        if (!ancestor.activity) break;
        ancestor = ancestor.parent;
      }
      if (view.activity && ancestor) {
        view.parent = ancestor;
        view.opener = null;
        view.backLabel = '返回项目列表';
      }
    }
  }

  function validDirectoryPage(reply, identity, view, afterId) {
    if (reply?.device_id !== identity.deviceId || reply.account_id !== identity.accountId
      || (reply.enterprise_id ?? null) !== (view.company?.id ?? null)
      || !Array.isArray(reply.items) || reply.items.length > 20) return false;
    const roles = view.company ? projectRoles : enterpriseRoles;
    return reply.items.every(item => typeof item?.id === 'string' && /^[1-9]\d*$/.test(item.id)
        && typeof item.name === 'string' && item.name && Object.hasOwn(roles, item.role))
      && (reply.next_after_id === null || (reply.next_after_id === reply.items.at(-1)?.id && reply.next_after_id !== afterId));
  }

  function activityRequest(view, cursor) {
    const { action, project, entry } = view.activity;
    const request = { action, enterprise_id: view.company.id, project_id: project.id };
    if (action === 'tasks' || action === 'reports') request.page = cursor ?? 1;
    if (entry) request.task_id = entry.id;
    return request;
  }

  function activityReplyIsCurrent(reply, identity, request) {
    return reply?.device_id === identity.deviceId && reply.account_id === identity.accountId
      && reply.enterprise_id === request.enterprise_id && reply.project_id === request.project_id;
  }

  function statusDetail(entry) {
    const status = reviewStates[entry.status] ?? '状态待核对';
    const facts = [status];
    if (Number.isSafeInteger(entry.total_issues)) facts.push(`${entry.total_issues} 项发现`);
    if (Number.isSafeInteger(entry.score)) facts.push(`评分 ${entry.score}`);
    return facts.join(' · ');
  }

  function detailRow(label, value) {
    const item = accountRow(label, value);
    item.classList.add('client-project-detail');
    return item;
  }

  function taskStamp(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? reportDate.format(date) : '';
  }

  function taskDuration(milliseconds) {
    if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) return '';
    if (milliseconds < 1000) return `${milliseconds} 毫秒`;
    if (milliseconds < 60000) return `${(milliseconds / 1000).toFixed(1)} 秒`;
    const seconds = Math.round(milliseconds / 1000);
    return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  }

  function validActivityEntry(entry) {
    return typeof entry?.id === 'string' && /^[1-9]\d*$/.test(entry.id)
      && typeof entry.name === 'string' && Boolean(entry.name);
  }

  function rememberActivityDetails(view) {
    // Keep these same nodes when returning from an account subview.
    Array.from(items.children).forEach((item, index) => view.rows.set(index, item));
  }

  function appendProjectActivity(panel, view, reply, request) {
    const { action, project } = view.activity;
    if (action === 'project') {
      const details = reply.project;
      if (!validActivityEntry(details) || details.id !== request.project_id
        || !Object.hasOwn(projectRoles, details.role)
        || typeof details.can_view_tasks !== 'boolean' || typeof details.can_view_reports !== 'boolean') {
        throw projectAccessChanged;
      }
      view.projectDetails = details;
      const role = roleLabel(details, true);
      items.append(accountRow(details.name, details.status === 'active' ? role + ' · 状态正常' : role));
      if (details.language) items.append(detailRow('主要语言', details.language));
      if (details.description) items.append(detailRow('项目说明', details.description));
      rememberActivityDetails(view);
      return null;
    }
    if (action === 'tasks' || action === 'reports') {
      if (reply.page !== request.page || !Array.isArray(reply.items) || reply.items.length > 20
        || !reply.items.every(validActivityEntry)
        || (reply.next_page !== null && reply.next_page !== request.page + 1)) throw projectAccessChanged;
      const nextAction = action === 'tasks' ? 'task' : 'report';
      for (const entry of reply.items) {
        if (view.rows.has(entry.id)) continue;
        const details = [statusDetail(entry), taskStamp(entry.created_at)].filter(Boolean).join(' · ');
        const item = entryButton(accountRow(entry.name, details), entry.name, opener => {
          if (directoryCurrent(panel, view)) {
            openDirectoryView(panel, view.company, { action: nextAction, project, entry }, opener);
          }
        });
        view.rows.set(entry.id, item);
        items.append(item);
      }
      return reply.next_page;
    }
    const result = reply[action];
    if (!validActivityEntry(result) || result.id !== request.task_id) throw projectAccessChanged;
    const count = result.severity;
    if (action === 'report' && Object.keys(severities).some(level => !Number.isSafeInteger(count?.[level])
      || count[level] < 0)) throw projectAccessChanged;
    items.append(accountRow(result.name, statusDetail(result)));
    if (Number.isSafeInteger(result.total_files) && Number.isSafeInteger(result.processed_files)) {
      items.append(detailRow('处理进度', `已处理 ${result.processed_files} / ${result.total_files} 个文件`));
    }
    const timestamp = taskStamp(result.created_at);
    if (timestamp) items.append(detailRow('创建时间', timestamp));
    const duration = taskDuration(result.duration_ms);
    const metadata = [reviewTypes[result.review_type], duration && '用时 ' + duration].filter(Boolean);
    if (metadata.length) items.append(detailRow('审查信息', metadata.join(' · ')));
    if (action === 'report') {
      const gradeRow = document.createElement('li');
      gradeRow.className = 'client-project-grades';
      const gradeList = document.createElement('ul');
      gradeList.setAttribute('role', 'list');
      gradeList.setAttribute('aria-label', '问题等级');
      for (const [level, label] of Object.entries(severities)) {
        const grade = document.createElement('li');
        grade.textContent = `${label} · ${count[level]}`;
        gradeList.append(grade);
      }
      gradeRow.append(gradeList);
      items.append(gradeRow);
      if (result.summary) items.append(detailRow('报告摘要', result.summary));
    }
    rememberActivityDetails(view);
    return null;
  }

  async function readEnterprisePage(panel, afterId = null) {
    const view = panel?.directory;
    const identity = panel?.identity;
    if (!view || !identity || !directoryCurrent(panel, view) || view.pending) return;
    const ticket = {};
    view.pending = ticket;
    view.retry = null;
    view.error = '';
    if (afterId === null) {
      clearDirectoryResults(view);
      items.replaceChildren();
    }
    renderEnterpriseState(view);
    const isCurrent = () => directoryCurrent(panel, view) && view.pending === ticket && panel.identity === identity;
    try {
      const request = view.activity ? activityRequest(view, afterId) : view.company
        ? { action: 'projects', enterprise_id: view.company.id, after_id: afterId }
        : { action: 'enterprises', after_id: afterId };
      const command = view.activity ? 'workspace_enterprise_activity' : 'workspace_enterprise_directory';
      const reply = await invoke(command, {
        expectedDeviceId: identity.deviceId, expectedAccountId: identity.accountId, request,
      });
      if (!isCurrent()) return;
      if (view.activity) {
        if (!activityReplyIsCurrent(reply, identity, request)) throw projectAccessChanged;
        view.cursor = appendProjectActivity(panel, view, reply, request);
      } else {
        if (!validDirectoryPage(reply, identity, view, afterId)) throw invalidDirectory;
        for (const entry of reply.items) {
          if (view.rows.has(entry.id)) continue;
          const row = enterpriseRow(panel, view, entry);
          view.rows.set(entry.id, row);
          items.append(row);
        }
        view.cursor = reply.next_after_id;
      }
      view.loaded = true;
      view.accessChanged = false;
    } catch (problem) {
      if (isCurrent()) applyDirectoryFailure(panel, view, problem, afterId);
    } finally {
      if (isCurrent()) {
        view.pending = null;
        renderEnterpriseState(view);
      }
    }
  }

  function paintContext(panel, context) {
    panel.nextPoll = null;
    if (panel.view === 'account') {
      panel.accountContext = context;
      const accountId = String(context?.account?.id ?? '');
      const deviceId = context?.device?.device_id;
      panel.identity = typeof deviceId === 'string' && deviceId && /^[1-9]\d*$/.test(accountId)
        ? { accountId, deviceId } : null;
      community.syncIdentity(panel.identity);
      chat.syncIdentity(panel.identity);
      paintAccount(panel);
      return;
    }
    pair.hidden = Boolean(context);
    if (!context) {
      items.replaceChildren();
      setText(state, '这台电脑尚未配对。');
      return;
    }
    const scope = context.account.id + '/' + context.device.device_id;
    if (scope !== panel.scope) items.replaceChildren();
    panel.scope = scope;
    activityRows(context.recent_jobs);
    setText(state, context.recent_jobs.length ? '' : '这台电脑暂无手机派单。');
    panel.nextPoll = context.recent_jobs.some(jobInProgress) ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS;
  }

  async function refresh() {
    const panel = shown;
    if (!panel || !visible(panel) || panel.pending || document.hidden) return;
    window.clearTimeout(timer);
    panel.pending = true;
    panel.nextPoll = null;
    reload.setAttribute('aria-disabled', 'true');
    failure.hidden = true;
    if (!items.childElementCount && !state.textContent) {
      setText(state, '正在读取…');
      dataDialog.setAttribute('aria-busy', 'true');
    }
    try {
      if (panel.view === 'local') {
        const result = await invoke('workspace_local_review_tasks');
        if (visible(panel)) renderLocalTasks(panel, result);
      } else {
        const context = await invoke('workspace_context');
        if (visible(panel)) paintContext(panel, context);
      }
    } catch (problem) {
      if (!visible(panel)) return;
      if (panel.view === 'account') {
        panel.accountContext = null;
        panel.identity = null;
        if (problem === pairingLost) {
          community.syncIdentity(null);
          chat.syncIdentity(null);
        }
        hideEnterpriseControls();
      }
      items.replaceChildren();
      pair.hidden = panel.view !== 'account' || problem !== pairingLost;
      setText(state, '');
      failure.textContent = typeof problem === 'string' ? problem : '无法读取账户和任务。';
      failure.hidden = false;
    } finally {
      panel.pending = false;
      if (visible(panel)) {
        dataDialog.removeAttribute('aria-busy');
        reload.removeAttribute('aria-disabled');
        if (panel.nextPoll && !document.hidden) timer = window.setTimeout(refresh, panel.nextPoll);
      }
    }
  }

  function openDataPanel(view, label, opener) {
    community.reset();
    chat.reset();
    wallet.reset();
    window.clearTimeout(timer);
    shown = { view, opener };
    title.textContent = label;
    sources.hidden = view === 'account';
    localSource.setAttribute('aria-pressed', String(view === 'local'));
    remoteSource.setAttribute('aria-pressed', String(view === 'activity'));
    items.replaceChildren();
    state.textContent = '';
    failure.hidden = true;
    pair.hidden = true;
    hideEnterpriseControls();
    if (!dataDialog.open) dataDialog.showModal();
    void refresh();
  }

  for (const [id, view, label] of [
    ['workspace-activity', 'local', '任务动态'],
  ]) {
    byId(id).addEventListener('click', event => openDataPanel(view, label, event.currentTarget));
  }

  byId('workspace-account').addEventListener('click', event => window.prismAccount.open(event.currentTarget));
  localSource.addEventListener('click', () => {
    if (shown && shown.view !== 'local') openDataPanel('local', '任务动态', shown.opener);
  });
  remoteSource.addEventListener('click', () => {
    if (shown && shown.view !== 'activity') openDataPanel('activity', '任务动态', shown.opener);
  });
  window.addEventListener('prism:open-activity', event => openDataPanel('local', '任务动态', event.detail));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) window.clearTimeout(timer);
    else if (shown?.nextPoll) void refresh();
  });
  byId('close-client-data').addEventListener('click', () => {
    if (!chat.dismissAssistantControls() && !community.cancelOperation() && !wallet.dismissCheckout()) dataDialog.close();
  });
  dataDialog.addEventListener('cancel', event => {
    if (chat.dismissAssistantControls() || community.cancelOperation() || wallet.dismissCheckout()) event.preventDefault();
  });
  reload.addEventListener('click', () => {
    const directory = shown?.directory;
    if (directory) void readEnterprisePage(shown, directory.retry?.afterId ?? null);
    else void refresh();
  });
  openEnterprises.addEventListener('click', () => {
    if (visible(shown) && shown.view === 'account' && shown.identity && !shown.pending) {
      openDirectoryView(shown, null, null, openEnterprises);
    }
  });
  for (const [button, action, access] of [
    [projectTasks, 'tasks', 'can_view_tasks'], [projectReports, 'reports', 'can_view_reports'],
  ]) {
    button.addEventListener('click', () => {
      const panel = shown;
      const view = panel?.directory;
      if (view?.activity?.action === 'project' && view.projectDetails?.[access] === true && directoryCurrent(panel, view)) {
        openDirectoryView(panel, view.company, { action, project: view.projectDetails }, button);
      }
    });
  }
  openWallet.addEventListener('click', () => {
    const panel = shown;
    if (openWallet.hidden || !visible(panel) || panel.view !== 'account'
      || !panel.identity || panel.directory || panel.pending) return;
    const identity = panel.identity;
    wallet.open({
      identity, accountLabel: panel.accountContext?.account?.display_name || panel.accountContext?.account?.username,
      isCurrent: () => visible(panel) && !panel.directory && panel.identity === identity,
      onPairingLost: () => applyDirectoryFailure(panel, null, pairingLost, null),
      onBack: () => openWallet.focus({ preventScroll: true }),
    });
  });
  for (const [opener, surface, kind] of [
    [announcements, community, 'announcements'], [forum, community, 'posts'], [openChat, chat, null],
    [openEnterpriseWallet, wallet, null],
  ]) {
    opener.addEventListener('click', () => {
      const panel = shown;
      const view = panel?.directory;
      if (!view?.company || opener.hidden || view.pending || !panel.identity || !directoryCurrent(panel, view)) return;
      const identity = panel.identity;
      surface.open({
        identity, kind, company: view.company,
        accountLabel: panel.accountContext?.account?.display_name || panel.accountContext?.account?.username,
        isCurrent: () => directoryCurrent(panel, view) && panel.identity === identity,
        onPairingLost: () => applyDirectoryFailure(panel, view, pairingLost, null),
        onBack: recheck => {
          if (!recheck) {
            opener.focus({ preventScroll: true });
            return;
          }
          view.pending = null;
          panel.directory = view.parent;
          if (view.parent) {
            view.parent.pending = null;
            items.replaceChildren();
            renderEnterpriseState(view.parent);
            enterpriseTitle.focus({ preventScroll: true });
            void readEnterprisePage(panel);
          }
        },
      });
    });
  }
  enterpriseMore.addEventListener('click', () => {
    const cursor = shown?.directory?.cursor;
    if (cursor) void readEnterprisePage(shown, cursor);
  });
  enterpriseBack.addEventListener('click', () => {
    const panel = shown;
    const view = panel?.directory;
    if (!view || !directoryCurrent(panel, view)) return;
    view.pending = null;
    panel.directory = view.parent;
    if (!view.parent) {
      failure.hidden = true;
      reload.removeAttribute('aria-disabled');
      dataDialog.removeAttribute('aria-busy');
      paintAccount(panel);
      openEnterprises.focus({ preventScroll: true });
      return;
    }
    const parent = view.parent;
    items.replaceChildren(...parent.rows.values());
    renderEnterpriseState(parent);
    const opener = view.opener;
    (opener?.isConnected && !opener.hidden ? opener : enterpriseTitle).focus({ preventScroll: true });
    if (!parent.loaded) void readEnterprisePage(panel);
  });
  window.addEventListener('prism:account-changed', () => {
    if (shown?.view === 'local' && dataDialog.open) {
      items.replaceChildren();
      dataDialog.close();
    }
  });
  window.addEventListener('prism:device-updated', () => {
    if (visible(shown) && shown.view === 'account') {
      openDataPanel('account', '账户', shown.opener);
      byId('close-client-data').focus({ preventScroll: true });
    }
  });
  pair.addEventListener('click', () => {
    dataDialog.close();
    void window.prismAccount.open(byId('workspace-account'));
  });
  dataDialog.addEventListener('close', () => {
    if (dataDialog.open) return;
    community.reset();
    chat.reset();
    wallet.reset();
    window.clearTimeout(timer);
    if (!document.querySelector('dialog[open]')) focusWorkspaceControl(shown?.opener);
    shown = undefined;
    items.replaceChildren();
    state.textContent = '';
    failure.hidden = true;
    pair.hidden = true;
    hideEnterpriseControls();
    reload.removeAttribute('aria-disabled');
    dataDialog.removeAttribute('aria-busy');
  });
})();
