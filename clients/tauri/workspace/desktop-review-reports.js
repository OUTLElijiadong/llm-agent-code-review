(() => {
  'use strict';
  const labels = {
    id: '编号',
    project: '项目',
    task: '任务',
    task_id: '任务编号',
    project_id: '项目编号',
    task_name: '任务名称',
    name: '名称',
    review_type: '审查方式',
    project_name: '项目',
    language: '语言',
    total_files: '文件数',
    total_issues: '问题数',
    processed_files: '已处理文件',
    duration_ms: '耗时',
    score: '评分',
    score_scope: '评分范围',
    score_breakdown: '评分明细',
    score_audit: '评分复核',
    score_version: '评分版本',
    status: '状态',
    create_time: '创建时间',
    update_time: '更新时间',
    coverage: '覆盖情况',
    error_message: '错误信息',
    agent_releases: '参与的 Agent',
    risk_level: '风险等级',
    dimension_scores: '维度评分',
    by_type: '问题分布',
    file_name: '文件',
    file_path: '路径',
    file_id: '文件编号',
    line_number: '起始行',
    end_line: '结束行',
    title: '标题',
    description: '描述',
    severity: '严重度',
    issue_type: '问题类型',
    suggestion: '建议',
    fixed_code: '修复建议代码',
    remediation: '修复方案',
    evidence_quality: '证据质量',
    human_review_status: '人工复核',
    compliance_mapping: '合规映射',
    severity_breakdown: '严重度分布',
    confirmed: '已确认',
    refuted: '已驳回',
    fixed: '已修复',
    high: '高',
    severe: '严重',
    medium: '中',
    low: '低',
    summary: '摘要',
    rule_name: '规则名称',
    rule_code: '规则编号',
    rule_type: '规则类型',
    reason: '原因',
    label: '说明',
    version: '版本',
    score_source: '评分来源',
    available: '可用',
    issues: '问题',
    source: '来源',
    type: '类型',
    stats_basis: '统计依据',
    score_unavailable_reason: '缺少评分的原因',
  };
  const statuses = {
    success: '已完成',
    partial: '部分完成',
    failed: '失败',
    expired: '已过期',
    cancelled: '已取消',
    stopped: '已停止',
    pending: '待处理',
  };
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  const makeButton = (name, action) => {
    const b = el('button', name);
    b.type = 'button';
    b.addEventListener('click', action);
    return b;
  };
  function formatDuration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '未记录';
    if (n < 1000) return Math.round(n) + ' 毫秒';
    const sec = n / 1000;
    if (sec < 60) return sec.toFixed(1) + ' 秒';
    const wholeSec = Math.round(sec);
    const m = Math.floor(wholeSec / 60);
    const s = wholeSec % 60;
    return s ? `${m} 分 ${s} 秒` : `${m} 分钟`;
  }
  function fieldList(obj) {
    const dl = el('dl', undefined, 'library-fields');
    for (const [key, value] of Object.entries(obj || {})) {
      if (
        value == null ||
        value === '' ||
        (typeof value === 'object' && !Object.keys(value).length)
      )
        continue;
      dl.append(el('dt', labels[key] || key));
      const dd = el('dd');
      if (typeof value === 'object') {
        const d = el('details');
        d.append(el('summary', '展开'), fieldList(value));
        dd.append(d);
      } else {
        const display =
          key === 'status'
            ? statuses[value] || value
            : key === 'duration_ms'
              ? formatDuration(value)
              : value === true
                ? '是'
                : value === false
                  ? '否'
                  : value;
        dd.textContent = String(display);
        dd.className = 'library-field-wrap';
      }
      dl.append(dd);
    }
    return dl;
  }
  function fold(title, obj) {
    const d = el('details', undefined, 'library-reply');
    d.append(el('summary', title));
    let filled = false;
    d.addEventListener('toggle', () => {
      if (d.open && !filled) {
        filled = true;
        d.append(fieldList(obj));
      }
    });
    return d;
  }
  function listGroup(label, rows, caption) {
    const details = el('details', undefined, 'library-group'),
      content = el('div');
    details.append(el('summary', label + '（' + rows.length + '）'), content);
    let count = 0;
    const more = makeButton('显示更多', appendNext);
    function appendNext() {
      more.remove();
      for (const row of rows.slice(count, count + 25)) {
        ++count;
        content.append(fold(caption(row) || label + ' ' + count, row));
      }
      if (rows.length > count) content.append(more);
    }
    details.addEventListener('toggle', () => {
      if (details.open && !count) appendNext();
    });
    return details;
  }
  const formats = { pdf: 'PDF', word: 'Word', json: 'JSON', html: 'HTML' };
  const templates = { detailed: '详细', simple: '精简', compliance: '合规' };
  function chooser(label, entries) {
    const control = el('select');
    control.setAttribute('aria-label', label);
    for (const [value, title] of entries) {
      const o = el('option', title);
      o.value = value;
      control.append(o);
    }
    const wrap = el('label', label);
    wrap.append(control);
    return { wrap, control };
  }
  function attach(body, { scope, id, active, back, openIssue, openImmediately = false }) {
    const launcher = makeButton('阅读完整报告', open);
    if (openImmediately) void open();
    else body.append(launcher);
    async function open() {
      if (!active()) return;
      const section = el('section', undefined, 'library-group');
      const message = el('p', '正在读取报告…');
      message.setAttribute('role', 'status');
      body.replaceChildren(section);
      section.append(message);
      const valid = () =>
        active() &&
        section.isConnected &&
        window.prismAccount.scope() === scope;
      const request = (action, fields = {}) =>
        window.__TAURI__.core.invoke('workspace_review_reports', {
          scope,
          request: { action, id, ...fields },
        });
      try {
        const { report, formats: permitted, can_view_issues } = await request('detail');
        if (!valid()) return;
        const title = el(
          'h3',
          report.task.task_name || report.task.name || '代码审查报告',
        );
        title.tabIndex = -1;
        const hero = el('section', undefined, 'prism-report-hero');
        const heroTop = el('div', undefined, 'prism-report-hero-top');
        const heroTitleWrap = el('div', undefined, 'prism-report-hero-meta');
        const projNote = el('small', [report.project?.project_name || '项目', statuses[report.task.status] || report.task.status || ''].filter(Boolean).join(' · '));
        heroTitleWrap.append(title, projNote);

        const rawScore = report.stats?.score;
        const scoreNum = typeof rawScore === 'number' && Number.isFinite(rawScore) ? Math.round(rawScore) : null;
        const scoreBadge = el('div', scoreNum !== null ? `${scoreNum} 分` : '未评估', 'prism-score-pill');
        if (scoreNum !== null) {
          scoreBadge.dataset.tier = scoreNum >= 80 ? 'good' : scoreNum >= 60 ? 'warn' : 'risk';
        } else {
          scoreBadge.dataset.tier = 'muted';
        }
        heroTop.append(heroTitleWrap, scoreBadge);

        const heroKpis = el('div', undefined, 'prism-report-hero-kpis');
        for (const [k, v] of [
          ['审查文件', report.stats?.total_files ?? report.task?.total_files ?? '—'],
          ['发现问题', report.stats?.total_issues ?? '—'],
          ['总耗时', report.task?.duration_ms != null ? formatDuration(report.task.duration_ms) : '—'],
        ]) {
          const item = el('span');
          item.append(el('small', k), el('strong', v));
          heroKpis.append(item);
        }
        hero.append(heroTop, heroKpis);
        const linkRow = el('div', undefined, 'prism-detail-quick-actions');
        const webReportUrl = `https://www.lijiadong.cn/reports/${encodeURIComponent(id)}`;
        if (window.prismUX?.copyButton) linkRow.append(window.prismUX.copyButton(webReportUrl, '复制网页链接'));
        linkRow.append(makeButton('在浏览器打开', () => {
          void window.__TAURI__?.core?.invoke?.('workspace_open_url', { url: webReportUrl });
        }));
        hero.append(linkRow);
        section.replaceChildren(hero);
        title.focus();
        if (report.summary) {
          const text = el('p', report.summary, 'library-text library-text-pre');
          section.append(text);
        }
        const source = report.source || {};
        const domain = {
          security_scan: '安全扫描', fullchain_audit: '全链路审计',
          sandbox_test: '沙箱测试', pentest: '安全评估',
        }[source.type];
        if (domain) {
          const snapshot = source.security_report;
          const text = snapshot?.report_md || source.domain_report_md;
          section.append(el('h4', domain + '报告'));
          if (text && text !== report.summary) section.append(el('pre', text, 'library-text'));
          const findings = snapshot?.findings || source.domain_findings;
          if (Array.isArray(findings))
            section.append(listGroup('发现记录', findings, r => r.title || r.name || r.severity));
        }
        section.append(
          fold('任务详情', report.task),
          fold('统计与评分', report.stats),
          fold('项目信息', report.project),
          fold('统计来源', domain ? { type: source.type, stats_basis: source.stats_basis } : source),
          listGroup(
            '涉及文件',
            report.files,
            (r) => r.file_name || r.file_path,
          ),
          listGroup(
            '审查规则',
            report.rules_snapshot,
            (r) => r.rule_name || r.name || r.rule_code,
          ),
        );
        let sequence = 0;
        const issues = el('div', undefined, 'library-group');
        if (can_view_issues === true) {
          issues.append(makeButton('查看问题', () => readPage(1)));
          section.append(issues);
        }
        async function readPage(page) {
          const turn = ++sequence;
          issues.setAttribute('aria-busy', 'true');
          try {
            const data = await request('issues', { page });
            if (!valid() || turn !== sequence) return;
            const caption = el('h4', '问题 · ' + String(data.total) + ' 条');
            caption.tabIndex = -1;
            issues.replaceChildren(caption);
            for (const row of data.items) {
              const sevRaw = String(row.severity || '').toLowerCase();
              const sevTier = sevRaw.includes('危急') || sevRaw.includes('严重') || sevRaw === 'severe' || sevRaw === 'critical'
                ? 'severe'
                : sevRaw.includes('高') || sevRaw === 'high'
                  ? 'high'
                  : sevRaw.includes('中') || sevRaw === 'medium'
                    ? 'medium'
                    : 'low';
              const problem = fold((row.severity ? `[${row.severity}] ` : '') + (row.title || row.description || '问题 ' + row.id), row);
              problem.dataset.severity = sevTier;
              problem.classList.add('prism-report-issue-fold');
              if (openIssue && ['quick', 'standard'].includes(report.task.review_type)
                  && String(row.task_id) === id && /^[1-9]\d*$/.test(String(row.id))) {
                problem.append(makeButton('打开问题详情', () => {
                  if (valid() && turn === sequence) openIssue(String(row.id));
                }));
              }
              issues.append(problem);
            }
            if (page > 1)
              issues.append(makeButton('上一页', () => readPage(page - 1)));
            if (BigInt(page) * 25n < BigInt(data.total))
              issues.append(makeButton('下一页', () => readPage(page + 1)));
            caption.focus();
          } catch (e) {
            if (valid() && turn === sequence)
              issues.replaceChildren(
                el('p', e?.message || e),
                makeButton('重试读取问题', () => readPage(page)),
              );
          } finally {
            if (valid() && turn === sequence)
              issues.removeAttribute('aria-busy');
          }
        }
        if (permitted.length) {
          const options = el('details', undefined, 'library-group');
          const fmt = chooser(
            '格式',
            permitted
              .filter((v) => Object.hasOwn(formats, v))
              .map((v) => [v, formats[v]]),
          );
          const tpl = chooser('模板', Object.entries(templates));
          const save = makeButton('选取保存位置', async () => {
            if (save.disabled || !valid()) return;
            save.disabled = fmt.control.disabled = tpl.control.disabled = true;
            message.textContent = '等待保存…';
            try {
              const result = await request('export', {
                format: fmt.control.value,
                template: tpl.control.value,
              });
              if (valid())
                message.textContent = result.saved
                  ? '报告已保存。'
                  : '已取消保存。';
            } catch (e) {
              if (valid()) message.textContent = e?.message || String(e);
            } finally {
              if (valid())
                save.disabled =
                  fmt.control.disabled =
                  tpl.control.disabled =
                    false;
            }
          });
          options.append(el('summary', '导出报告'), fmt.wrap, tpl.wrap, save);
          section.append(options);
        }
        message.textContent = '';
        section.append(message);
      } catch (e) {
        if (valid())
          section.replaceChildren(
            el('p', e?.message || e),
            makeButton('重新读取', open),
            makeButton('返回摘要', back),
          );
      }
    }
  }
  window.prismReviewReports = Object.freeze({ attach });
})();
