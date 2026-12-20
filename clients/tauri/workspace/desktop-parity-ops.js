(() => {
  'use strict';

  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  const btn = (label, fn, cls = '') => {
    const b = el('button', label, cls);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  const pill = (text, tone = '') => {
    const s = el('span', text, 'prism-pill');
    if (tone) s.dataset.tone = tone;
    return s;
  };

  const dialog = el('dialog');
  dialog.id = 'prism-ops-dialog';
  dialog.setAttribute('aria-labelledby', 'prism-ops-title');

  const head = el('header', null, 'prism-modal-head');
  const titleEl = el('h2', '业务与权限闭环工作台');
  titleEl.id = 'prism-ops-title';
  titleEl.tabIndex = -1;
  const closeBtn = btn('关闭', () => dialog.close());
  head.append(titleEl, closeBtn);

  const tabBar = el('div', null, 'prism-modal-tabs');
  tabBar.setAttribute('role', 'tablist');
  const statusEl = el('p', '', 'status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  const body = el('div', null, 'prism-modal-body');

  dialog.append(head, tabBar, body);
  document.body.append(dialog);

  let scope = null;
  let origin = null;
  let activeTab = 'start-review';
  let contextArgs = {};
  let turn = 0;

  const valid = (v) => dialog.open && v === turn && scope === window.prismAccount?.scope?.();
  const invoke = (request) => window.__TAURI__.core.invoke('workspace_parity_ops', { scope, request });

  function visibleTabs() {
    const r = window.prismRoleRights || {};
    const perms = new Set(r.permissions || []);
    const isAdmin = r.overview === true || r.admin === true || r.role === 'admin' || r.role === 'super_admin';
    const isSuper = r.super_admin === true || r.role === 'super_admin' || r.finance === true;
    const has = (p) => isSuper || isAdmin || perms.has(p);

    const tabs = [];
    if (has('review:start') || has('review:rerun') || activeTab === 'start-review') {
      tabs.push(['start-review', '发起/重跑云端审查']);
    }
    if (has('security:view') || has('rule:view') || activeTab === 'security') {
      tabs.push(['security', '安全扫描与规则库']);
    }
    if (has('pentest:view') || activeTab === 'pentest') {
      tabs.push(['pentest', '渗透测试与双人授权']);
    }
    if (activeTab === 'cloud-file') {
      tabs.push(['cloud-file', '云端代码编辑']);
    }
    if (activeTab === 'domain-report') {
      tabs.push(['domain-report', '领域报告阅读器']);
    }
    if (isAdmin) {
      tabs.push(['approvals', '治理与提案审批']);
      if (has('agent_asset:approve')) tabs.push(['agent-releases', 'Agent 发布审批']);
      tabs.push(['copilot-policy', '小菱安全策略']);
    }
    if (isSuper) {
      tabs.push(['enterprise-publications', '企业共享资产审批']);
    }
    return tabs;
  }

  function renderTabs() {
    tabBar.replaceChildren();
    for (const [id, label] of visibleTabs()) {
      const b = btn(label, () => switchTab(id, {}));
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(activeTab === id));
      tabBar.append(b);
    }
  }

  function switchTab(nextTab, extra = {}) {
    activeTab = nextTab;
    contextArgs = extra || {};
    renderTabs();
    if (nextTab === 'start-review') void renderStartReview();
    else if (nextTab === 'security') void renderSecurityAndRules();
    else if (nextTab === 'pentest') void renderPentestCenter();
    else if (nextTab === 'cloud-file') void renderCloudFileEditor();
    else if (nextTab === 'domain-report') void renderDomainReport();
    else if (nextTab === 'approvals') void renderGovernanceApprovals();
    else if (nextTab === 'agent-releases') void renderAgentReleases();
    else if (nextTab === 'enterprise-publications') void renderEnterprisePublications();
    else if (nextTab === 'copilot-policy') void renderCopilotPolicy();
  }

  // ==================== 1. CLOUD REVIEW START & RERUN ====================
  async function renderStartReview() {
    const v = ++turn;
    titleEl.textContent = '云端代码审查启动与重跑';
    body.replaceChildren(statusEl);
    if (!contextArgs.rerunTaskId && window.prismQualityReview?.open) {
      statusEl.textContent = '';
      const guideBox = el('section', null, 'prism-perm-module');
      guideBox.append(
        el('h3', '新版云端代码审查向导'),
        el('p', '已整合项目记忆、文件筛选与场景预设，可在完整向导中更顺畅地发起云端审查。', 'role-note'),
      );
      const goBtn = btn('打开云端审查向导', () => {
        const trg = origin;
        dialog.close();
        window.prismQualityReview.open(trg);
      }, 'primary');
      guideBox.append(goBtn);
      body.append(guideBox);
      return;
    }
    statusEl.textContent = '正在加载可审查项目…';

    if (contextArgs.rerunTaskId) {
      const rerunBox = el('section', null, 'prism-perm-module');
      rerunBox.append(
        el('h3', `重新运行审查任务 · ${contextArgs.title || '#' + contextArgs.rerunTaskId}`),
        el('p', '将按原审查任务绑定的项目、审查深度与关联文件重新触发一次云端审查任务。', 'role-note'),
      );
      const runBtn = btn('立即重跑审查任务', async () => {
        if (!valid(v) || runBtn.disabled) return;
        runBtn.disabled = true;
        statusEl.textContent = '正在提交重跑任务…';
        try {
          const res = await invoke({ action: 'rerun_review', task_id: String(contextArgs.rerunTaskId) });
          if (!valid(v)) return;
          const newId = res.task_id || res.id || '';
          window.prismUX?.toast?.(`已成功创建重跑审查任务 ${newId ? '#' + newId : ''}`);
          dialog.close();
          if (newId) window.prismLibrary?.openContent?.('tasks', origin, String(newId));
        } catch (err) {
          if (!valid(v)) return;
          runBtn.disabled = false;
          statusEl.textContent = String(err?.message || err || '重跑任务失败。');
        }
      }, 'primary');
      rerunBox.append(runBtn);
      body.append(rerunBox);
    }

    try {
      const setup = await invoke({ action: 'review_setup' });
      if (!valid(v)) return;
      statusEl.textContent = '';
      if (!setup.can_start) {
        if (!contextArgs.rerunTaskId) statusEl.textContent = '当前账号暂无发起云端审查的权限。';
        return;
      }

      const box = el('section', null, 'prism-perm-module');
      box.append(el('h3', '新建云端代码审查任务'));

      const projSel = el('select');
      projSel.setAttribute('aria-label', '选择项目');
      projSel.add(new Option('请选择云端项目', ''));
      for (const p of setup.projects || []) {
        projSel.add(new Option(`${p.project_name} (#${p.id})`, String(p.id)));
      }

      const typeSel = el('select');
      typeSel.setAttribute('aria-label', '审查模式');
      for (const [val, label] of [
        ['standard', '标准综合审查'],
        ['quick', '快速轻量扫描'],
        ['security', '深度安全专项审查'],
        ['performance', '性能与并发瓶颈审查'],
        ['full', '多智能体全量会审'],
      ]) {
        typeSel.add(new Option(label, val));
      }

      const nameInput = el('input');
      nameInput.placeholder = '选填：自定义审查任务名称';
      nameInput.maxLength = 100;

      const fProj = el('label', '目标项目 ', 'prism-field'); fProj.append(projSel);
      const fType = el('label', '审查模式 ', 'prism-field'); fType.append(typeSel);
      const fName = el('label', '任务名称 ', 'prism-field'); fName.append(nameInput);
      box.append(fProj, fType, fName);

      const fileHost = el('div', null, 'prism-perm-module');
      fileHost.append(el('small', '请先选择项目以加载可审查代码文件。', 'role-note'));
      const selectedFileIds = new Set();

      projSel.addEventListener('change', async () => {
        selectedFileIds.clear();
        if (!projSel.value) {
          fileHost.replaceChildren(el('small', '请先选择项目。', 'role-note'));
          return;
        }
        fileHost.replaceChildren(el('small', '正在读取项目文件…', 'role-note'));
        try {
          const res = await invoke({ action: 'project_files', project_id: projSel.value });
          if (!valid(v)) return;
          const files = (res.items || []).filter(f => Number(f.is_binary) !== 1);
          if (!files.length) {
            const box = el('div', '', 'prism-empty-file-hint');
            const note = el('small', '该项目暂无可审查的文本代码文件，请先上传文件。', 'role-note');
            const goBtn = el('button', '去项目上传文件', 'prism-inline-action-btn');
            goBtn.type = 'button';
            goBtn.addEventListener('click', () => {
              if (window.prismLibrary?.openContent) {
                void window.prismLibrary.openContent('projects', goBtn, String(projSel.value), true);
              }
            });
            box.append(note, goBtn);
            fileHost.replaceChildren(box);
            return;
          }
          const headRow = el('div', null, 'prism-perm-module-head');
          headRow.append(
            el('span', `勾选待审查代码文件（共 ${files.length} 个）`),
            btn('全选文件', () => {
              for (const cb of grid.querySelectorAll('input[type="checkbox"]')) {
                cb.checked = true;
                selectedFileIds.add(Number(cb.dataset.fid));
              }
            }),
          );
          const grid = el('div', null, 'prism-perm-grid');
          for (const f of files) {
            const fid = Number(f.id);
            selectedFileIds.add(fid);
            const lbl = el('label', null, 'prism-perm-check');
            const cb = el('input');
            cb.type = 'checkbox';
            cb.checked = true;
            cb.dataset.fid = String(fid);
            cb.addEventListener('change', () => {
              if (cb.checked) selectedFileIds.add(fid);
              else selectedFileIds.delete(fid);
            });
            const txt = el('span');
            txt.append(el('strong', f.file_name), el('code', f.file_path || f.language || `#${f.id}`));
            lbl.append(cb, txt);
            grid.append(lbl);
          }
          fileHost.replaceChildren(headRow, grid);
        } catch (err) {
          if (valid(v)) fileHost.replaceChildren(el('small', String(err?.message || err), 'role-note'));
        }
      });

      const startBtn = btn('启动云端审查', async () => {
        if (!valid(v) || startBtn.disabled) return;
        if (!projSel.value || !selectedFileIds.size) {
          statusEl.textContent = '请选择项目并至少勾选 1 个代码文件。';
          return;
        }
        startBtn.disabled = true;
        statusEl.textContent = '正在向云端调度审查智能体…';
        try {
          const created = await invoke({
            action: 'start_review',
            project_id: projSel.value,
            file_ids: Array.from(selectedFileIds),
            review_type: typeSel.value,
            task_name: nameInput.value.trim(),
          });
          if (!valid(v)) return;
          const tid = created.task_id || created.id || '';
          window.prismUX?.toast?.(`云端审查任务已启动 ${tid ? '#' + tid : ''}`);
          dialog.close();
          if (tid) window.prismLibrary?.openContent?.('tasks', origin, String(tid));
        } catch (err) {
          if (!valid(v)) return;
          startBtn.disabled = false;
          statusEl.textContent = String(err?.message || err || '发起云端审查失败。');
        }
      }, 'primary');

      box.append(fileHost, startBtn);
      body.append(box);
    } catch (err) {
      if (valid(v)) statusEl.textContent = String(err?.message || err || '加载失败。');
    }
  }

  // ==================== 2. SECURITY POSTURE & CUSTOM RULES CRUD ====================
  async function renderSecurityAndRules() {
    const v = ++turn;
    titleEl.textContent = '安全态势扫描与自定义审查规则库';
    body.replaceChildren(statusEl);
    statusEl.textContent = '正在加载安全态势与规则列表…';
    try {
      const data = await invoke({ action: 'security_overview' });
      if (!valid(v)) return;
      statusEl.textContent = '';

      if (data.can_scan) {
        const scanBox = el('section', null, 'prism-perm-module');
        scanBox.append(el('h3', '发起项目级深度安全扫描'));
        const row = el('div', null, 'prism-filter-bar');
        const projSel = el('select');
        projSel.setAttribute('aria-label', '选择扫描项目');
        for (const p of data.projects || []) {
          projSel.add(new Option(`${p.project_name} (#${p.id})`, String(p.id)));
        }
        const modeSel = el('select');
        modeSel.setAttribute('aria-label', '扫描模式');
        modeSel.add(new Option('整包静态 + 有界语义追踪', 'static_full'));
        modeSel.add(new Option('高危优先快速分诊', 'triage'));
        modeSel.add(new Option('全量跨文件数据流语义审计', 'full'));
        const runScan = btn('立即扫描项目安全漏洞', async () => {
          if (!valid(v) || !projSel.value || runScan.disabled) return;
          runScan.disabled = true;
          statusEl.textContent = '正在执行安全扫描，请稍候…';
          try {
            const res = await invoke({
              action: 'scan_project_security',
              project_id: projSel.value,
              scan_mode: modeSel.value,
            });
            if (!valid(v)) return;
            window.prismUX?.toast?.(`项目安全扫描完成，发现 ${res.total_findings ?? res.findings?.length ?? 0} 项风险`);
            await renderSecurityAndRules();
          } catch (err) {
            if (!valid(v)) return;
            runScan.disabled = false;
            statusEl.textContent = String(err?.message || err || '安全扫描未完成。');
          }
        }, 'primary');
        row.append(projSel, modeSel, runScan);
        scanBox.append(row);
        body.append(scanBox);
      }

      if (data.can_create_rule) {
        const createDetails = el('details', null, 'prism-perm-module');
        createDetails.append(el('summary', '新建自定义审查规则'));
        const codeIn = el('input'); codeIn.placeholder = '规则编码，如 SEC_NO_EVAL'; codeIn.maxLength = 50;
        const nameIn = el('input'); nameIn.placeholder = '规则名称，如 禁止动态执行未校验代码'; nameIn.maxLength = 100;
        const typeSel = el('select');
        for (const [k, label] of [
          ['security', '安全漏洞'],
          ['correctness', '逻辑正确性'],
          ['performance', '性能优化'],
          ['robustness', '健壮性'],
          ['maintainability', '可维护性'],
        ]) typeSel.add(new Option(label, k));
        const sevSel = el('select');
        for (const s of ['严重', '高', '中', '低']) sevSel.add(new Option(`严重度：${s}`, s));
        const contentIn = el('textarea'); contentIn.rows = 3; contentIn.placeholder = '详细描述触发条件、风险点与修复示范';

        const bar = el('div', null, 'prism-filter-bar');
        bar.append(codeIn, nameIn, typeSel, sevSel);
        const submitRule = btn('保存自定义规则', async () => {
          if (!valid(v) || submitRule.disabled) return;
          submitRule.disabled = true;
          statusEl.textContent = '正在创建规则…';
          try {
            await invoke({
              action: 'create_rule',
              rule_code: codeIn.value,
              rule_name: nameIn.value,
              rule_type: typeSel.value,
              severity: sevSel.value,
              language: '*',
              rule_content: contentIn.value,
            });
            if (!valid(v)) return;
            window.prismUX?.toast?.('自定义规则已创建');
            await renderSecurityAndRules();
          } catch (err) {
            if (!valid(v)) return;
            submitRule.disabled = false;
            statusEl.textContent = String(err?.message || err || '创建规则失败。');
          }
        }, 'primary');
        const contentField = el('div', null, 'prism-field');
        contentField.append(contentIn);
        createDetails.append(bar, contentField, submitRule);
        body.append(createDetails);
      }

      const rulesBox = el('section', null, 'prism-perm-module');
      const rules = Array.isArray(data.rules) ? data.rules : [];
      rulesBox.append(el('h3', `审查规则列表 (${rules.length})`));
      const list = el('div', null, 'prism-card-list');
      for (const r of rules.slice(0, 60)) {
        const card = el('div', null, 'prism-item-card');
        const info = el('div', null, 'prism-user-info');
        const top = el('div', null, 'prism-user-line1');
        const enabled = Number(r.enabled ?? 1) === 1;
        top.append(
          el('strong', r.rule_name || r.rule_code),
          pill(r.rule_code, 'info'),
          pill(r.severity || '中', r.severity === '严重' || r.severity === '高' ? 'danger' : 'warn'),
          pill(enabled ? '已启用' : '已停用', enabled ? 'success' : 'warn'),
        );
        info.append(top, el('small', (r.rule_content || '').slice(0, 120), 'role-note'));
        const acts = el('div', null, 'prism-row-actions');
        if (data.can_update_rule) {
          acts.append(btn(enabled ? '停用' : '启用', async () => {
            try {
              await invoke({ action: 'toggle_rule', rule_id: String(r.id), enabled: enabled ? 0 : 1 });
              if (valid(v)) await renderSecurityAndRules();
            } catch (err) {
              if (valid(v)) statusEl.textContent = String(err?.message || err);
            }
          }));
        }
        if (data.can_delete_rule && !r.is_builtin) {
          acts.append(btn('删除', async () => {
            try {
              await invoke({ action: 'delete_rule', rule_id: String(r.id), confirmed: true });
              if (valid(v)) {
                window.prismUX?.toast?.('规则已删除');
                await renderSecurityAndRules();
              }
            } catch (err) {
              if (valid(v)) statusEl.textContent = String(err?.message || err);
            }
          }, 'prism-btn-danger'));
        }
        card.append(info, acts);
        list.append(card);
      }
      rulesBox.append(list);
      body.append(rulesBox);
    } catch (err) {
      if (valid(v)) statusEl.textContent = String(err?.message || err || '读取安全与规则信息失败。');
    }
  }

  // ==================== 3. PENTEST & DUAL-PERSON AUTHORIZATION ====================
  async function renderPentestCenter() {
    const v = ++turn;
    titleEl.textContent = '渗透测试与远程评估双人授权中心';
    body.replaceChildren(statusEl);
    statusEl.textContent = '正在同步远程评估与授权申请…';
    try {
      const data = await invoke({ action: 'pentest_overview' });
      if (!valid(v)) return;
      statusEl.textContent = '';

      if (data.can_start) {
        const createDetails = el('details', null, 'prism-perm-module');
        createDetails.append(el('summary', '新建远程 HTTPS 网站只读安全评估委托'));
        const nameIn = el('input'); nameIn.placeholder = '评估任务名称（如 生产门户月度体检）';
        const urlIn = el('input'); urlIn.placeholder = 'https://example.com';
        const basisIn = el('textarea'); basisIn.rows = 2; basisIn.placeholder = '资产归属与书面授权依据说明（至少 12 个字符）';
        const f1 = el('div', null, 'prism-filter-bar'); f1.append(nameIn, urlIn);
        const f2 = el('div', null, 'prism-field'); f2.append(basisIn);
        const createBtn = btn('登记评估范围并提交双人授权申请', async () => {
          if (!valid(v) || createBtn.disabled) return;
          createBtn.disabled = true;
          statusEl.textContent = '正在登记远程目标并提交授权申请…';
          try {
            const created = await invoke({
              action: 'create_remote_pentest',
              task_name: nameIn.value,
              target_url: urlIn.value,
              authorization_basis: basisIn.value,
              scope_notes: '',
            });
            if (created.public_id) {
              await invoke({ action: 'submit_remote_auth', public_id: String(created.public_id), window_hours: 4 });
            }
            if (!valid(v)) return;
            window.prismUX?.toast?.('已登记评估并提交双人授权审批');
            await renderPentestCenter();
          } catch (err) {
            if (!valid(v)) return;
            createBtn.disabled = false;
            statusEl.textContent = String(err?.message || err || '提交失败。');
          }
        }, 'primary');
        createDetails.append(f1, f2, createBtn);
        body.append(createDetails);
      }

      const remoteBox = el('section', null, 'prism-perm-module');
      const tasks = Array.isArray(data.remote_tasks) ? data.remote_tasks : [];
      remoteBox.append(el('h3', `远程网站安全评估委托 (${tasks.length})`));
      if (!tasks.length) {
        remoteBox.append(el('p', '当前暂无远程安全评估记录。', 'role-note'));
      } else {
        const list = el('div', null, 'prism-card-list');
        for (const t of tasks) {
          const pubId = String(t.public_id || t.id || '');
          const isOwn = String(t.owner_id || '') === String(data.user_id || '');
          const card = el('div', null, 'prism-item-card');
          const info = el('div', null, 'prism-user-info');
          const top = el('div', null, 'prism-user-line1');
          top.append(
            el('strong', t.task_name || t.target_host || pubId),
            pill(t.status || 'draft', t.status === 'authorized' || t.status === 'completed' ? 'success' : 'warn'),
          );
          if (contextArgs.remoteId === pubId) top.append(pill('待您核验', 'danger'));
          info.append(top, el('small', `${t.target_url || t.target_host || ''} · 编号 ${pubId}`, 'role-note'));

          const acts = el('div', null, 'prism-row-actions');
          if (t.status === 'draft' && isOwn && data.can_start) {
            acts.append(btn('提交授权申请', async () => {
              try {
                await invoke({ action: 'submit_remote_auth', public_id: pubId, window_hours: 4 });
                if (valid(v)) await renderPentestCenter();
              } catch (err) {
                if (valid(v)) statusEl.textContent = String(err?.message || err);
              }
            }));
          }
          if (t.status === 'pending_authorization' && !isOwn && data.can_authorize) {
            acts.append(btn('独立批准授权 (双人复核)', async () => {
              try {
                await invoke({ action: 'authorize_remote_pentest', public_id: pubId, confirmed: true });
                if (valid(v)) {
                  window.prismUX?.toast?.(`已批准远程评估 ${pubId}`);
                  await renderPentestCenter();
                }
              } catch (err) {
                if (valid(v)) statusEl.textContent = String(err?.message || err);
              }
            }, 'primary'));
          }
          if (t.status === 'authorized' && isOwn && data.can_start) {
            acts.append(btn('启动评估流水线', async () => {
              try {
                await invoke({ action: 'start_remote_pentest', public_id: pubId });
                if (valid(v)) {
                  window.prismUX?.toast?.('远程只读评估已启动');
                  await renderPentestCenter();
                }
              } catch (err) {
                if (valid(v)) statusEl.textContent = String(err?.message || err);
              }
            }, 'primary'));
          }
          card.append(info, acts);
          list.append(card);
        }
        remoteBox.append(list);
      }
      body.append(remoteBox);
    } catch (err) {
      if (valid(v)) statusEl.textContent = String(err?.message || err || '读取渗透测试数据失败。');
    }
  }

  // ==================== 4. CLOUD CODE FILE ONLINE EDIT & DELETE ====================
  async function renderCloudFileEditor() {
    const v = ++turn;
    titleEl.textContent = '云端代码文件在线编辑与管理';
    body.replaceChildren(statusEl);
    const fid = String(contextArgs.fileId || '');
    if (!fid) {
      statusEl.textContent = '请从云端项目的文件列表中选择要编辑的文件。';
      return;
    }
    statusEl.textContent = '正在读取云端文件最新版本号与源码…';
    try {
      const file = await invoke({ action: 'read_cloud_file', file_id: fid });
      if (!valid(v)) return;
      statusEl.textContent = `${file.file_name} · 当前版本 v${file.version_no}`;

      const box = el('section', null, 'prism-perm-module');
      const editor = el('textarea');
      editor.rows = 14;
      editor.spellcheck = false;
      editor.value = file.content || '';
      editor.readOnly = !file.can_edit;
      editor.setAttribute('aria-label', '云端文件内容');

      const desc = el('input');
      desc.placeholder = '版本变更说明（选填）';
      desc.maxLength = 255;

      const f1 = el('div', null, 'prism-field'); f1.append(editor);
      const f2 = el('div', null, 'prism-field'); f2.append(desc);
      box.append(f1);
      if (file.can_edit) box.append(f2);

      const acts = el('div', null, 'prism-row-actions');
      if (file.can_edit) {
        const saveBtn = btn('保存为云端新版本', async () => {
          if (!valid(v) || saveBtn.disabled) return;
          saveBtn.disabled = true;
          statusEl.textContent = '正在按乐观锁版本号提交保存…';
          try {
            await invoke({
              action: 'update_cloud_file',
              file_id: fid,
              expected_version: Number(file.version_no),
              content: editor.value,
              change_desc: desc.value,
            });
            if (!valid(v)) return;
            window.prismUX?.toast?.('云端文件已保存并生成新版本');
            await renderCloudFileEditor();
          } catch (err) {
            if (!valid(v)) return;
            saveBtn.disabled = false;
            statusEl.textContent = String(err?.message || err || '保存失败。');
          }
        }, 'primary');
        acts.append(saveBtn);
      }
      if (file.can_delete) {
        acts.append(btn('删除云端文件', async () => {
          try {
            await invoke({ action: 'delete_cloud_file', file_id: fid, confirmed: true });
            if (valid(v)) {
              window.prismUX?.toast?.('云端文件已删除');
              dialog.close();
            }
          } catch (err) {
            if (valid(v)) statusEl.textContent = String(err?.message || err);
          }
        }, 'prism-btn-danger'));
      }
      box.append(acts);
      body.append(box);
    } catch (err) {
      if (valid(v)) statusEl.textContent = String(err?.message || err || '读取云端文件失败。');
    }
  }

  // ==================== 5. DOMAIN REPORT READER ====================
  async function renderDomainReport() {
    const v = ++turn;
    titleEl.textContent = '专用领域安全与审计报告阅读器';
    body.replaceChildren(statusEl);
    const rid = String(contextArgs.reportId || '');
    if (!rid) {
      statusEl.textContent = '未指定报告编号。';
      return;
    }
    statusEl.textContent = '正在读取领域报告…';
    try {
      const report = await invoke({ action: 'domain_report', id: rid });
      if (!valid(v)) return;
      statusEl.textContent = '';
      const box = el('section', null, 'prism-perm-module');
      box.append(
        el('h3', report.task?.task_name || `领域报告 #${rid}`),
        pill(report.source?.type || report.task?.review_type || 'domain', 'info'),
      );
      const md = report.source?.domain_report_md || report.summary || JSON.stringify(report.source || report.stats || {}, null, 2);
      const pre = el('pre', md, 'prism-diff-view');
      box.append(pre);
      body.append(box);
    } catch (err) {
      if (valid(v)) statusEl.textContent = String(err?.message || err || '读取领域报告失败。');
    }
  }

  // ==================== 6. ADMIN GOVERNANCE & PROPOSALS ====================
  async function renderGovernanceApprovals() {
    const v = ++turn;
    titleEl.textContent = '平台治理与自演化提案审批中心';
    body.replaceChildren(statusEl);
    statusEl.textContent = '正在读取待办审批与自演化提案…';
    try {
      const data = await invoke({ action: 'governance_overview' });
      if (!valid(v)) return;
      statusEl.textContent = '';
      const proposals = Array.isArray(data.proposals) ? data.proposals : [];
      const box = el('section', null, 'prism-perm-module');
      box.append(el('h3', `智能体自演化提案 (${proposals.length})`));
      if (!proposals.length) {
        box.append(el('p', '当前暂无待处理的自演化提案。', 'role-note'));
      } else {
        const list = el('div', null, 'prism-card-list');
        for (const p of proposals.slice(0, 40)) {
          const card = el('div', null, 'prism-item-card');
          const info = el('div', null, 'prism-user-info');
          info.append(
            el('strong', p.title || `提案 #${p.id}`),
            el('small', `${p.agent_code || ''} · 状态 ${p.status || 'pending'}`, 'role-note'),
          );
          const acts = el('div', null, 'prism-row-actions');
          if (p.status === 'pending' || p.status === 'evaluated') {
            acts.append(
              btn('批准生效', async () => {
                await invoke({ action: 'decide_proposal', proposal_id: String(p.id), approve: true, reason: '' });
                if (valid(v)) { window.prismUX?.toast?.('提案已批准'); await renderGovernanceApprovals(); }
              }, 'primary'),
              btn('驳回', async () => {
                await invoke({ action: 'decide_proposal', proposal_id: String(p.id), approve: false, reason: '管理员复核驳回' });
                if (valid(v)) { window.prismUX?.toast?.('提案已驳回'); await renderGovernanceApprovals(); }
              }, 'prism-btn-danger'),
            );
          }
          card.append(info, acts);
          list.append(card);
        }
        box.append(list);
      }
      body.append(box);
    } catch (err) {
      if (valid(v)) statusEl.textContent = String(err?.message || err || '读取治理数据失败。');
    }
  }

  // ==================== 7. AGENT RELEASE APPROVALS ====================
  async function renderAgentReleases() {
    const v = ++turn;
    titleEl.textContent = '智能体发布审批台 (agent_asset:approve / publish)';
    body.replaceChildren(statusEl);
    statusEl.textContent = '正在读取智能体发布审批队列…';
    try {
      const data = await invoke({ action: 'agent_releases' });
      if (!valid(v)) return;
      statusEl.textContent = '';
      const items = Array.isArray(data.items) ? data.items : [];
      const box = el('section', null, 'prism-perm-module');
      box.append(el('h3', `Agent 发布申请 (${items.length})`));
      if (!items.length) {
        box.append(el('p', '当前没有待审批的 Agent 发布申请。', 'role-note'));
      } else {
        const list = el('div', null, 'prism-card-list');
        for (const item of items) {
          const card = el('div', null, 'prism-item-card');
          const info = el('div', null, 'prism-user-info');
          info.append(
            el('strong', item.title || item.agent?.name || `审批 #${item.id}`),
            el('small', `状态：${item.status || 'pending'} · 风险：${item.risk?.level || 'normal'}`, 'role-note'),
          );
          const acts = el('div', null, 'prism-row-actions');
          if (item.status === 'pending') {
            if (data.can_publish) {
              acts.append(btn('批准发布', async () => {
                await invoke({ action: 'decide_agent_release', approval_id: String(item.id), approve: true, note: '审核通过' });
                if (valid(v)) { window.prismUX?.toast?.('已批准发布'); await renderAgentReleases(); }
              }, 'primary'));
            }
            acts.append(btn('驳回申请', async () => {
              await invoke({ action: 'decide_agent_release', approval_id: String(item.id), approve: false, note: '需补充测试证据' });
              if (valid(v)) { window.prismUX?.toast?.('已驳回申请'); await renderAgentReleases(); }
            }, 'prism-btn-danger'));
          }
          card.append(info, acts);
          list.append(card);
        }
        box.append(list);
      }
      body.append(box);
    } catch (err) {
      if (valid(v)) statusEl.textContent = String(err?.message || err || '读取失败。');
    }
  }

  // ==================== 8. SUPER-ADMIN ENTERPRISE PUBLICATIONS ====================
  async function renderEnterprisePublications() {
    const v = ++turn;
    titleEl.textContent = '企业全局共享资产发布审批 (超级管理员)';
    body.replaceChildren(statusEl);
    statusEl.textContent = '正在读取企业共享资产发布申请…';
    try {
      const data = await invoke({ action: 'enterprise_publications', status: 'pending' });
      if (!valid(v)) return;
      statusEl.textContent = '';
      const items = Array.isArray(data.items) ? data.items : [];
      const box = el('section', null, 'prism-perm-module');
      box.append(el('h3', `待审批企业全局发布 (${items.length})`));
      if (!items.length) {
        box.append(el('p', '当前没有待审批的企业全局资产申请。', 'role-note'));
      } else {
        const list = el('div', null, 'prism-card-list');
        for (const item of items) {
          const card = el('div', null, 'prism-item-card');
          const info = el('div', null, 'prism-user-info');
          info.append(
            el('strong', item.title || `发布申请 #${item.id}`),
            el('small', `${item.kind || 'asset'} · v${item.version_number || 1}`, 'role-note'),
          );
          const acts = el('div', null, 'prism-row-actions');
          acts.append(
            btn('批准上架', async () => {
              await invoke({ action: 'decide_enterprise_publication', publication_id: String(item.id), approve: true, reason: '复核通过' });
              if (valid(v)) { window.prismUX?.toast?.('已批准上架全局市场'); await renderEnterprisePublications(); }
            }, 'primary'),
            btn('驳回', async () => {
              await invoke({ action: 'decide_enterprise_publication', publication_id: String(item.id), approve: false, reason: '不符合全局发布规范' });
              if (valid(v)) { window.prismUX?.toast?.('已驳回'); await renderEnterprisePublications(); }
            }, 'prism-btn-danger'),
          );
          card.append(info, acts);
          list.append(card);
        }
        box.append(list);
      }
      body.append(box);
    } catch (err) {
      if (valid(v)) statusEl.textContent = String(err?.message || err || '读取失败。');
    }
  }

  // ==================== 9. COPILOT SECURITY POLICY ====================
  async function renderCopilotPolicy() {
    const v = ++turn;
    titleEl.textContent = '小菱 Copilot 安全防护策略中心';
    body.replaceChildren(statusEl);
    statusEl.textContent = '正在读取小菱安全态势与实时策略…';
    try {
      const data = await invoke({ action: 'copilot_policy' });
      if (!valid(v)) return;
      statusEl.textContent = '';
      const policy = data.policy || {};
      const posture = data.posture || {};

      const box = el('section', null, 'prism-perm-module');
      const top = el('div', null, 'prism-user-line1');
      top.append(
        el('h3', '当前生效防护态势'),
        pill(`评分 ${posture.score ?? '—'} (${posture.grade || 'A'})`, 'success'),
        pill(`预设：${policy.preset || policy.mode || 'balanced'}`, 'info'),
        pill(policy.kill_switch ? '紧急停机已开启' : '运行正常', policy.kill_switch ? 'danger' : 'success'),
      );
      box.append(top);

      const canWrite = data.can_write === true || (data.can_write == null && window.prismRoleRights?.super_admin === true);
      if (canWrite) {
        const presetBar = el('div', null, 'prism-filter-bar');
        presetBar.append(el('span', '切换防护预设（超级管理员）：'));
        for (const [preset, caption] of [
          ['monitor', '仅审计监控 (monitor)'],
          ['balanced', '均衡防护 (balanced)'],
          ['strict', '严格拦截 (strict)'],
          ['max', '最高隔离闸门 (max)'],
        ]) {
          presetBar.append(btn(caption, async () => {
            await invoke({ action: 'apply_copilot_preset', preset, confirmed: true });
            if (valid(v)) {
              window.prismUX?.toast?.(`已切换为 ${preset} 预设`);
              await renderCopilotPolicy();
            }
          }, policy.preset === preset ? 'primary' : ''));
        }
        const killBtn = btn(policy.kill_switch ? '解除紧急停机恢复服务' : '开启紧急停机开关 (Kill Switch)', async () => {
          await invoke({
            action: 'toggle_copilot_kill_switch',
            enabled: !policy.kill_switch,
            reason: policy.kill_switch ? '' : '原生管理端手动启用安全熔断',
            confirmed: true,
          });
          if (valid(v)) {
            window.prismUX?.toast?.(policy.kill_switch ? '已恢复小菱服务' : '已启用紧急停机开关');
            await renderCopilotPolicy();
          }
        }, policy.kill_switch ? 'primary' : 'prism-btn-danger');
        box.append(presetBar, killBtn);
      } else {
        box.append(el('small', '当前管理员为只读态势视图；修改安全预设或停机开关需超级管理员身份。', 'role-note'));
      }
      body.append(box);
    } catch (err) {
      if (valid(v)) statusEl.textContent = String(err?.message || err || '读取小菱安全策略失败。');
    }
  }

  dialog.addEventListener('close', () => {
    // 同一对话框在治理页之间切换时会被 prepareSwitch 关闭后立刻 showModal 重开；
    // close 事件是排队派发的。若此时已被新的 open() 重开，这次迟到事件不能
    // 清空刚渲染的新页面，也不能递增 turn 让新请求失效（否则侧栏切换像“没反应”）。
    if (dialog.open) return;
    turn++;
    scope = null;
    body.replaceChildren();
    statusEl.textContent = '';
    if (!document.querySelector('dialog[open]') && origin?.isConnected) {
      origin.focus({ preventScroll: true });
    }
  });

  window.addEventListener('prism:account-changed', () => {
    if (dialog.open) dialog.close();
  });

  window.prismParityOps = Object.freeze({
    async open(trigger, initialTab = 'start-review', extra = {}) {
      if (window.prismPageHost?.hasTrueModal?.()) return;
      const openDialog = window.prismPageHost ? window.prismPageHost.activePage() : document.querySelector('dialog[open]');
      if (openDialog && openDialog !== dialog) openDialog.close();
      origin = trigger || document.activeElement;
      if (!dialog.open) dialog.showModal();
      titleEl.focus({ preventScroll: true });
      const v = ++turn;
      body.replaceChildren(statusEl);
      statusEl.textContent = '正在核对账户会话与权限…';
      try {
        const who = await window.prismAccount.current();
        if (v !== turn || !dialog.open) return;
        if (!who?.scope) {
          dialog.close();
          window.prismAccount.open(origin);
          return;
        }
        scope = who.scope;
        switchTab(initialTab, extra);
      } catch (err) {
        if (v === turn && dialog.open) {
          statusEl.textContent = String(err?.message || err || '读取账户失败。');
        }
      }
    },
  });
})();
