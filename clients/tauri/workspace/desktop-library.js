'use strict';
(() => {
  const panel = byId('desktop-library');
  const title = byId('library-heading');
  const back = byId('library-back');
  const body = byId('library-body');
  const message = byId('library-message');
  // 0.27.72: 搜索结果里把命中的关键词标出来（<mark>），一眼知道为什么匹配。
  function highlightSearchText(node, term) {
    const q = String(term || '').trim();
    if (!q || !node) return node;
    const text = node.textContent || '';
    const lower = text.toLowerCase();
    const needle = q.toLowerCase();
    if (!needle || !lower.includes(needle)) return node;
    const frag = document.createDocumentFragment();
    let i = 0;
    while (i < text.length) {
      const j = lower.indexOf(needle, i);
      if (j < 0) { frag.append(text.slice(i)); break; }
      if (j > i) frag.append(text.slice(i, j));
      const mark = document.createElement('mark');
      mark.className = 'library-search-hit';
      mark.textContent = text.slice(j, j + needle.length);
      frag.append(mark);
      i = j + needle.length;
    }
    node.replaceChildren(frag);
    return node;
  }

  const names = {
    projects: '云端项目',
    tasks: '云端审查任务',
    reports: '审查报告',
    issues: '问题追踪',
    forum: '开发者论坛',
    tickets: '我的工单',
    feedback: '我的反馈',
  };
  const statuses = {
    active: '使用中',
    pending: '待处理',
    running: '运行中',
    success: '已完成',
    failed: '失败',
    partial: '部分完成',
    cancelled: '已取消',
    unfixed: '待修复',
    fixed: '已修复',
    ignored: '已忽略',
    pending_review: '待复核',
    processing: '处理中',
    resolved: '已解决',
    closed: '已关闭',
    new: '待处理',
    read: '已读',
    replied: '已回复',
    severe: '严重',
    high: '高',
    medium: '中',
    low: '低',
  };
  let statusOnly = false;
  let enteredViaMenu = true;
  let canViewFiles = false;
  let currentPermissions = new Set();
  let isSuperAdminRole = false;
  let returnFromSources = null;
  let canCreateProject = false,
    keyword = '',
    taskStatusFilter = '',
    reportStatusFilter = '',
    forumCategory = '',
    forumSort = 'default';
  const FORUM_CATS = [
    ['', '全部讨论'],
    ['qa', '问答'],
    ['tech', '技术'],
    ['share', '分享'],
    ['announce', '公告'],
    ['other', '其他'],
  ];
  function formatForumTime(raw) {
    if (!raw) return '';
    const iso = String(raw).replace(' ', 'T');
    const stamp = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + 'Z');
    return Number.isFinite(stamp.getTime()) ? stamp.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : String(raw);
  }
  function renderForumBodyNodes(host, rawText) {
    const contentText = String(rawText || '').trim();
    if (!contentText) {
      host.append(el('p', '暂无正文内容。', 'prism-forum-para is-empty'));
      return;
    }
    const parts = contentText.split(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g);
    for (let i = 0; i < parts.length; i++) {
      if (i % 3 === 0) {
        const chunk = parts[i].trim();
        if (chunk) host.append(el('p', chunk, 'prism-forum-para'));
      } else if (i % 3 === 2) {
        const lang = parts[i - 1]?.trim();
        const codeWrap = el('div', undefined, 'prism-forum-code-wrap');
        if (lang) codeWrap.append(el('span', lang, 'prism-forum-code-lang'));
        const pre = el('pre', parts[i].replace(/^\n+|\n+$/g, ''), 'prism-forum-code');
        pre.tabIndex = 0;
        codeWrap.append(pre);
        host.append(codeWrap);
      }
    }
  }
  let origin,
    session,
    section,
    page,
    generation = 0,
    view,
    sending = false,
    returnFocus = null;
  const el = (tag, text, style) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (style) node.className = style;
    return node;
  };
  function button(label, run, style) {
    const item = el('button', label, style);
    item.type = 'button';
    item.addEventListener('click', run);
    return item;
  }
  function reset(label, screen) {
    const step = ++generation;
    view = screen;
    panel.dataset.libraryView = screen;
    panel.dataset.libraryRoot = enteredViaMenu ? 'menu' : 'section';
    title.textContent = label;
    back.hidden = screen === 'menu' || (!enteredViaMenu && screen === 'list');
    back.disabled = false;
    body.replaceChildren();
    message.textContent = '';
    panel.removeAttribute('aria-busy');
    return step;
  }
  const current = (step) => panel.open && generation === step;
  const call = (request) => invoke('workspace_library', { scope: session.scope, request });
  function fail(step, error, retry) {
    if (!current(step)) return;
    panel.removeAttribute('aria-busy');
    const note = String(error instanceof Error ? error.message : error);
    message.textContent = note;
    if (note === '账户登录已失效，请重新登录。') {
      void window.prismAccount.current();
      return;
    }
    if (retry) body.append(button('重试', retry));
  }
  function awaitRead() {
    panel.setAttribute('aria-busy', 'true');
    message.textContent = '正在读取…';
  }
  function ready() {
    panel.removeAttribute('aria-busy');
    message.textContent = '';
  }
  function exitTo(next) {
    const trigger = origin;
    panel.close();
    next(trigger);
  }
  function group(label) {
    const group = el('section', undefined, 'library-group');
    group.append(el('h3', label));
    const list = el('div', undefined, 'library-grid');
    group.append(list);
    body.append(group);
    return list;
  }
  async function menu() {
    statusOnly = false;
    const step = reset('工作台', 'menu');
    section = null;
    keyword = '';
    taskStatusFilter = '';
    forumCategory = '';
    forumSort = 'default';
    canCreateProject = false;
    canViewFiles = false;
    returnFromSources = null;
    const local = group('这台电脑');
    for (const [label, id] of [
      ['打开项目', 'choose'],
      ['任务动态', 'workspace-activity'],
      ['本地记录', 'local-review-history'],
      ['云端报告', 'workspace-hosting'],
      ['小菱', 'workspace-chat'],
    ]) {
      local.append(
        button(label, () =>
          exitTo(() => {
            const target = byId(id);
            if (id !== 'workspace-chat' || target.getAttribute('aria-expanded') !== 'true')
              target.click();
            else target.focus();
          }),
        ),
      );
    }
    const account = group('我的账户');
    try {
      const user = await window.prismAccount.current();
      if (!current(step)) return;
      session = user;
      if (!user) {
        account.append(
          button(
            '登录 Prism',
            () => exitTo((trigger) => window.prismAccount.open(trigger, 'login')),
            'primary',
          ),
          button('注册账户', () => exitTo((trigger) => window.prismAccount.open(trigger, 'register'))),
        );
        return;
      }
      for (const [kind, label] of [
        ['profile', '个人资料'],
        ['usage', '我的 Token 用量'],
      ]) {
        account.append(
          button(label, () => exitTo((trigger) => window.prismPersonal.open(kind, trigger))),
        );
      }
      account.append(
        button('个人知识库', () => exitTo((trigger) => window.prismKnowledge.open(trigger))),
        button('我的 Agent', () => exitTo((trigger) => window.prismRecords.open('agents', trigger))),
        button('个性化画像', () => exitTo((trigger) => window.prismRecords.open('profile', trigger))),
        button('共享 Agent 与 Skill', () => exitTo((trigger) => window.prismCatalog.open(trigger))),
      );
      account.append(
        button('我的企业', () => exitTo((trigger) => window.prismEnterprises.open(trigger))),
      );
      account.append(button('账户模型配置', () => exitTo(trigger => window.prismAccountProvider.open(trigger))));
      account.append(button('我的钱包', () => exitTo(trigger => window.prismAccountWallet.open(trigger))));
      account.append(button('浏览全部分区', () => exitTo(trigger => window.prismSections.open(trigger))));
      account.append(button('账号设置', () => exitTo((trigger) => window.prismAccount.open(trigger))));
      awaitRead();
      const result = await call({ action: 'menu' });
      if (!current(step)) return;
      ready();
      canCreateProject = result.create_project === true;
      canViewFiles = result.view_files === true;
      currentPermissions = new Set(result.permissions || []);
      isSuperAdminRole = result.super_admin === true || result.role === 'super_admin' || result.finance === true;
      const dashboard = el('section', undefined, 'library-dashboard');
      dashboard.setAttribute('aria-label', '工作概览');
      body.prepend(dashboard);
      const readSummary = async () => {
        try {
          const record = await call({ action: 'dashboard' });
          if (!current(step)) return;
          const terms = el('dl');
          for (const [label, count] of record.facts) {
            const pair = el('div');
            pair.append(el('dt', label), el('dd', count));
            terms.append(pair);
          }
          dashboard.replaceChildren(terms);
        } catch (error) {
          if (!current(step)) return;
          if (String(error) === '账户登录已失效，请重新登录。') {
            void window.prismAccount.current();
            return;
          }
          dashboard.replaceChildren(button('重新读取工作概览', readSummary));
        }
      };
      void readSummary();
      const library = group('云端内容');
      if (canViewFiles) library.append(button('打开云端源码', openSourceAddress));
      if (result.partial) {
        message.textContent = '部分栏目暂时无法核对权限。';
        body.append(button('重新读取栏目', menu));
      }
      if (result.exchange_submissions) account.append(
        button('我的共享发布', () => exitTo(trigger => window.prismExchangeSubmissions.open(trigger))),
      );
      if (result.report_templates) library.append(
        button('报告模板', () => exitTo(trigger => window.prismReportTemplates.open(trigger))),
      );
      if (result.audit) {
        account.append(
          button('操作审计', () => exitTo((trigger) => window.prismRecords.open('audit', trigger))),
        );
      }
      if (result.overview) {
        const administration = group('平台管理');
        administration.append(button('管理总览', showOverview));
        if (window.prismRbacCenter) {
          administration.append(
            button('用户与权限中心', () => exitTo(trigger => window.prismRbacCenter.open(trigger, 'users'))),
            button('角色权限与数据范围', () => exitTo(trigger => window.prismRbacCenter.open(trigger, 'roles'))),
          );
        }
        if (window.prismParityOps) {
          administration.append(
            button('治理与审批中心', () => exitTo(trigger => window.prismParityOps.open(trigger, 'approvals'))),
          );
        }
        administration.append(button('处理用户反馈',()=>exitTo(trigger=>window.prismFeedbackAdmin.open(trigger))));
        administration.append(button('内测码管理',()=>exitTo(trigger=>window.prismBetaCodes.open(trigger))));
        administration.append(button('账号角色分配', () => exitTo(trigger => window.prismRoleAssignments.open(trigger))));
        if (result.rate_review) administration.append(
          button('处理费率复核', () => exitTo(trigger => window.prismRateGovernance.open(trigger))),
        );
        if (result.finance) administration.append(
          button('赠送积分', () => exitTo(trigger => window.prismWalletAdmin.open(trigger))),
          button('历史会员赠予', () => exitTo(trigger => window.prismWalletAdmin.open(trigger, 'history'))),
        );
        administration.append(button('财务查询', () => showFinanceMenu(result.finance)));
        if (result.finance)
          administration.append(
            button('计费与退款', () => exitTo((trigger) => window.prismFinance.open(trigger))),
          );
      }
      for (const key of result.sections) {
        if (Object.hasOwn(names, key)) library.append(button(names[key], () => key === 'issues' ? exitTo(trigger => window.prismIssueActions.open(trigger)) : showList(key, 1)));
      }
    } catch (error) {
      fail(step, error, menu);
    }
  }
  function showFinanceMenu(platform) {
    reset('财务查询', 'finance-menu');
    const list = group('选择记录');
    const views = [
      ['ledgerReviews', '账本待复核'],
      ['rateReviews', '费率待复核'],
      ['refundReviews', '退款待审核'],
    ];
    if (platform)
      views.unshift(
        ['statements', '渠道账单对账'],
        ['catalogs', '模型费率目录'],
        ['reservations', '模型账本对账'],
      );
    for (const [view, label] of views) {
      list.append(
        button(label, () => exitTo((trigger) => window.prismFinanceRecords.open(trigger, view))),
      );
    }
    title.focus({ preventScroll: true });
  }
  async function showOverview() {
    const step = reset('管理总览', 'overview');
    awaitRead();
    try {
      const record = await call({ action: 'overview' });
      if (!current(step)) return;
      ready();
      if (record.facts.length) body.append(recordFacts(record));
      else message.textContent = '暂无统计数据。';
      if (record.partial) {
        message.textContent = '平台 Token 统计暂时无法读取。';
        body.append(button('重试', showOverview));
      }
    } catch (error) {
      fail(step, error, showOverview);
    }
  }
  function value(label, raw) {
    if (label === '优先级') return window.prismPersonalActions.categoryName('priority', raw);
    if (label === '分类' || label === '类型') return window.prismPersonalActions.categoryName(section, raw);
    if (label === '状态' || label === '严重度') return statuses[raw] || String(raw);
    if (/时间$/.test(label)) {
      const stamp = new Date(raw);
      if (Number.isFinite(stamp.getTime())) return stamp.toLocaleString('zh-CN', { hour12: false });
    }
    return String(raw);
  }
  function recordFacts(row) {
    const facts = el('dl', undefined, 'library-fields');
    for (const [label, raw] of row.facts) facts.append(el('dt', label), el('dd', value(label, raw)));
    return facts;
  }
  async function showList(key, next, focusId) {
    const step = reset(names[key], 'list');
    section = key;
    page = next;
    returnFocus = null;
    const cacheKey = `library:list:${key}:${next}:${keyword}${key === 'forum' ? `:${forumCategory}:${forumSort}` : ''}`;
    const hasHit = Boolean(window.prismCache?.get?.(cacheKey, { ttlMs: 30000 })?.hit);
    if (!hasHit) awaitRead();
    const reqSignal = window.prismPageHost?.currentSignal?.() || null;
    const renderList = (result) => {
      if (reqSignal?.aborted || !current(step) || view !== 'list' || section !== key || page !== next) return;
      ready();
      body.replaceChildren();
      if (key === 'forum') {
        const forumShell = el('div', undefined, 'prism-forum-shell');
        const hero = el('div', undefined, 'prism-forum-header');
        const heroText = el('div', undefined, 'prism-forum-header-copy');
        const heroTitle = el('div', undefined, 'prism-forum-header-top');
        heroTitle.append(el('h3', '开发者社区讨论区'), el('span', `共 ${result.total ?? 0} 篇帖子`, 'prism-forum-total-pill'));
        heroText.append(heroTitle, el('p', '围绕代码审查实践、规则调优、智能体协同与问题排查展开真实交流。', 'prism-forum-subtitle'));
        hero.append(heroText, button('发布帖子', () => compose(), 'primary'));
        forumShell.append(hero);

        const catsBar = el('div', undefined, 'prism-forum-cats');
        catsBar.setAttribute('role', 'group');
        catsBar.setAttribute('aria-label', '按分类筛选帖子');
        for (const [catCode, catLabel] of FORUM_CATS) {
          const catBtn = button(catLabel, () => {
            if (forumCategory === catCode) return;
            forumCategory = catCode;
            void showList('forum', 1);
          }, 'prism-forum-cat-btn');
          catBtn.setAttribute('aria-pressed', String(forumCategory === catCode));
          catsBar.append(catBtn);
        }
        forumShell.append(catsBar);

        const controls = el('div', undefined, 'prism-forum-controls');
        const sortBox = el('div', undefined, 'prism-segmented');
        sortBox.setAttribute('role', 'group');
        sortBox.setAttribute('aria-label', '排序方式');
        for (const [sortCode, sortLabel] of [['default', '置顶优先'], ['newest', '最新发布']]) {
          const sBtn = button(sortLabel, () => {
            if (forumSort === sortCode) return;
            forumSort = sortCode;
            void showList('forum', 1);
          });
          sBtn.setAttribute('aria-pressed', String(forumSort === sortCode));
          sortBox.append(sBtn);
        }
        const filter = el('form', undefined, 'library-search');
        filter.setAttribute('role', 'search');
        const input = el('input');
        input.type = 'search';
        input.maxLength = 128;
        input.setAttribute('aria-label', '搜索开发者论坛');
        input.placeholder = '搜索开发者论坛主题或正文…';
        input.value = keyword;
        const submit = el('button', '搜索');
        submit.type = 'submit';
        filter.append(input, submit);
        filter.addEventListener('submit', (e) => {
          e.preventDefault();
          keyword = input.value.trim();
          void showList('forum', 1);
        });
        controls.append(sortBox, filter);
        forumShell.append(controls);

        const feed = el('ul', undefined, 'prism-forum-feed');
        if (!result.items.length) {
          feed.append(el('li', keyword || forumCategory ? '当前筛选条件下暂无帖子，换个分类或关键词试试。' : '社区暂时还没有帖子，欢迎点击「发布帖子」发起第一篇讨论。', 'library-empty prism-forum-empty'));
        }
        for (const row of result.items) {
          const card = el('li', undefined, 'prism-forum-card' + (row.is_pinned ? ' is-pinned' : ''));
          const factMap = new Map(Array.isArray(row.facts) ? row.facts : []);
          const rawCat = row.category || factMap.get('分类') || '';
          const catLabel = rawCat ? window.prismPersonalActions.categoryName('forum', rawCat) : '讨论';
          const authorName = row.author || factMap.get('作者') || '社区成员';
          const replyNum = row.reply_count ?? factMap.get('回复数') ?? 0;
          const viewNum = row.view_count;
          const timeText = formatForumTime(row.updated_at || row.created_at || factMap.get('更新时间'));

          const meta = el('div', undefined, 'prism-forum-card-meta');
          if (row.is_pinned) meta.append(el('span', '置顶', 'prism-forum-pin-badge'));
          meta.append(el('span', catLabel, `prism-forum-cat-badge is-cat-${rawCat || 'other'}`));
          const authorChip = el('span', undefined, 'prism-forum-author');
          authorChip.append(el('span', authorName.slice(0, 1).toUpperCase(), 'prism-forum-avatar'), el('span', authorName));
          meta.append(authorChip);
          if (timeText) meta.append(el('span', timeText, 'prism-forum-time'));

          const titleBtn = button(row.title, () => detail(row.id), 'library-row-button prism-forum-card-title');

          const foot = el('div', undefined, 'prism-forum-card-foot');
          const stats = el('div', undefined, 'prism-forum-stats');
          stats.append(el('span', `${replyNum} 回复`, 'prism-forum-stat'));
          if (viewNum !== undefined && viewNum !== null) {
            stats.append(el('span', `${viewNum} 浏览`, 'prism-forum-stat'));
          }
          foot.append(stats, el('span', '查看讨论 →', 'prism-forum-enter'));

          card.append(meta, titleBtn, foot);
          feed.append(card);
          if (row.id === focusId && row.readable) titleBtn.focus();
        }
        forumShell.append(feed);
        body.append(forumShell);

        if (next > 1 || next < result.pages) {
          const nav = el('nav', undefined, 'library-paging');
          nav.setAttribute('aria-label', '内容分页');
          if (next > 1) nav.append(button('上一页', () => showList('forum', next - 1)));
          nav.append(el('span', next + ' / ' + Math.max(next, result.pages)));
          if (next < result.pages) nav.append(button('下一页', () => showList('forum', next + 1)));
          body.append(nav);
        }
        return;
      }
      const actions = el('div', undefined, 'library-paging');
      const total = el('span', result.total + ' 条记录', 'path');
      actions.append(total);
      if (['projects', 'forum', 'issues', 'reports'].includes(key)) {
        const filter = el('form', undefined, 'library-search');
        filter.setAttribute('role', 'search');
        const input = el('input');
        input.type = 'search';
        input.maxLength = 128;
        input.setAttribute('aria-label', '搜索' + names[key]);
        input.placeholder = '搜索' + names[key];
        input.value = keyword;
        const submit = el('button', '搜索');
        submit.type = 'submit';
        filter.append(input, submit);
        if (key === 'reports') {
          const statusSel = el('select');
          statusSel.setAttribute('aria-label', '筛选报告状态');
          for (const [val, textLabel] of [['', '全部状态'], ['success', '已完成'], ['partial', '部分完成'], ['failed', '失败']]) {
            statusSel.add(new Option(textLabel, val));
          }
          statusSel.value = reportStatusFilter;
          statusSel.addEventListener('change', () => {
            reportStatusFilter = statusSel.value;
            void showList(key, 1);
          });
          filter.append(statusSel);
        }
        actions.append(filter);
        filter.addEventListener('submit', (e) => {
          e.preventDefault();
          keyword = input.value.trim();
          void showList(key, 1);
        });
      }
      if (key === 'projects' && canCreateProject)
        actions.append(button('新建项目', () => compose(), 'primary'));
      if (key === 'tasks' && !statusOnly && (isSuperAdminRole || currentPermissions.has('review:start')) && window.prismParityOps)
        actions.append(button('发起云端审查', () => exitTo(trigger => window.prismParityOps.open(trigger, 'start-review')), 'primary'));
      if (['tickets', 'feedback', 'forum'].includes(key))
        actions.append(
          button(
            { tickets: '提交工单', feedback: '提交反馈', forum: '发布帖子' }[key],
            () => compose(),
            'primary',
          ),
        );
      body.append(actions);
      if (key === 'tasks') {
        const statusBar = el('div', undefined, 'prism-quick-pills');
        statusBar.setAttribute('role', 'group');
        statusBar.setAttribute('aria-label', '筛选当前页任务状态');
        const list = el('ul', undefined, 'library-list');
        const applyTaskFilter = () => {
          let visibleCount = 0;
          for (const li of list.children) {
            if (li.classList.contains('library-empty')) continue;
            const st = li.dataset.taskStatus || '';
            const show = !taskStatusFilter || st === taskStatusFilter;
            li.hidden = !show;
            if (show) visibleCount++;
          }
          total.textContent = taskStatusFilter ? `本页匹配 ${visibleCount} / 共 ${result.total} 条` : `${result.total} 条记录`;
        };
        for (const [val, textLabel] of [['', '全部'], ['running', '运行中'], ['success', '已完成'], ['failed', '失败']]) {
          const pill = button(textLabel, () => {
            taskStatusFilter = val;
            for (const b of statusBar.children) b.setAttribute('aria-pressed', String(b === pill));
            applyTaskFilter();
          }, 'prism-quick-pill');
          pill.setAttribute('aria-pressed', String(taskStatusFilter === val));
          statusBar.append(pill);
        }
        body.append(statusBar);
        body.append(list);
        if (!result.items.length) list.append(el('li', '暂无记录。', 'library-empty'));
        for (const row of result.items) {
          const item = el('li');
          item.dataset.recordKind = key;
          if (row.id != null) item.dataset.recordId = String(row.id);
          item.dataset.recordTitle = String(row.title || '');
          const rowStatus = String(row.status || (row.facts?.find?.(([k]) => k === '状态')?.[1]) || '').toLowerCase();
          item.dataset.taskStatus = rowStatus;
          const caption = row.readable
            ? button(row.title, () => statusOnly ? taskStatus(row.id) : detail(row.id), 'library-row-button')
            : el('span', row.title);
          item.append(caption);
          for (const [label, raw] of row.facts || []) {
            item.append(el('small', `${label}：${value(label, raw)}`));
          }
          list.append(item);
        }
        applyTaskFilter();
        if (next > 1 || next < result.pages) {
          const nav = el('nav', undefined, 'library-paging');
          nav.setAttribute('aria-label', '内容翻页');
          if (next > 1) nav.append(button('上一页', () => showList(key, next - 1)));
          nav.append(el('span', next + ' / ' + result.pages));
          if (next < result.pages) nav.append(button('下一页', () => showList(key, next + 1)));
          body.append(nav);
        }
        title.focus({ preventScroll: true });
        return;
      }
      const list = el('ul', undefined, 'library-list');
      body.append(list);
      if (!result.items.length) {
        if (window.prismUX?.emptyState) {
          // 0.27.70: 有搜索词时不要显示「暂无云端项目 / 打开本地项目」的首次空态，
          // 否则 15 条项目搜不到时会被误以为一条都没有。
          const searchCta = keyword ? {
            icon: key === 'projects' ? 'folder' : key === 'reports' ? 'report' : key === 'tasks' ? 'tasks' : 'grid',
            title: key === 'projects' ? `没有找到匹配「${keyword}」的云端项目`
              : key === 'reports' ? `没有找到匹配「${keyword}」的审查报告`
                : key === 'tasks' ? `没有找到匹配「${keyword}」的审查任务` : `没有找到匹配「${keyword}」的记录`,
            description: '换个关键词试试，或清空搜索查看全部。',
            primaryLabel: '清空搜索',
            onPrimary: () => { keyword = ''; void showList(key, 1); },
          } : null;
          const cta = searchCta || (key === 'projects'
            ? {
                icon: 'folder',
                title: '暂无云端项目',
                description: '您可以先打开本地项目目录进行预审，或等待团队共享云端仓库。',
                primaryLabel: '打开本地项目',
                onPrimary: () => {
                  panel.close();
                  void window.prismLocalWorkspace?.choose?.();
                },
              }
            : key === 'tasks' || key === 'reports'
              ? {
                  icon: key === 'reports' ? 'report' : 'tasks',
                  title: key === 'reports' ? '暂无审查报告' : '暂无审查任务',
                  description: '发起一次代码审查任务后，实时进度与结构化报告会呈现在这里。',
                  primaryLabel: '发起云端审查',
                  onPrimary: () => {
                    panel.close();
                    if (window.prismQualityReview?.open) window.prismQualityReview.open(origin);
                    else window.prismParityOps?.open?.(origin, 'start-review');
                  },
                }
              : {
                  icon: 'grid',
                  title: '暂无记录',
                  description: keyword ? `未找到匹配「${keyword}」的记录，试试清空搜索关键词。` : '当前分组下暂时没有内容。',
                  primaryLabel: keyword ? '清空筛选' : '',
                  onPrimary: keyword ? () => { keyword = ''; void showList(key, 1); } : null,
                });
          list.append(el('li', undefined, 'library-empty'));
          list.lastElementChild.append(window.prismUX.emptyState(cta));
        } else {
          list.append(el('li', '暂无记录。', 'library-empty'));
        }
      }
      for (const row of result.items) {
        const item = el('li');
        item.dataset.recordKind = key;
        if (row.id != null) item.dataset.recordId = String(row.id);
        item.dataset.recordTitle = String(row.title || '');
        const caption = highlightSearchText(row.readable
          ? button(row.title, () => statusOnly ? taskStatus(row.id) : detail(row.id), 'library-row-button')
          : row.domain_report
            ? button(row.title + '（领域报告）', () => {
                const sequence = reset('审查报告', 'detail');
                returnFocus = row.id;
                window.prismReviewReports.attach(body, {
                  scope: session.scope, id: row.id, active: () => current(sequence),
                  back: () => showList('reports', page), openImmediately: true,
                });
              }, 'library-row-button')
            : el('strong', row.title), keyword);
        item.append(caption);
        if (key === 'tasks' && row.readable && !statusOnly) {
          const status = button('查看进度', () => taskStatus(row.id));
          status.setAttribute('aria-label', '查看' + row.title + '的任务进度');
          item.append(status);
        }
        const brief = row.facts
          .filter(
            ([label]) =>
              !['反馈内容', '问题描述', '描述', '问题说明', '修复建议', '处理回复'].includes(label),
          )
          .slice(0, key === 'reports' ? 6 : (row.readable ? 2 : 4));
        if (brief.length)
          item.append(
            el('small', brief.map(([label, v]) => label + ' ' + value(label, v)).join(' · ')),
          );
        list.append(item);
        if (row.id === focusId && row.readable) caption.focus();
      }
      if (next > 1 || next < result.pages) {
        const nav = el('nav', undefined, 'library-paging');
        nav.setAttribute('aria-label', '内容分页');
        if (next > 1) nav.append(button('上一页', () => showList(key, next - 1)));
        nav.append(el('span', next + ' / ' + Math.max(next, result.pages)));
        if (next < result.pages) nav.append(button('下一页', () => showList(key, next + 1)));
        body.append(nav);
      }
    };
    try {
      const fetcher = () => call({
        action: 'list',
        section: key,
        page: next,
        keyword,
        ...(key === 'reports' ? { status: reportStatusFilter } : {}),
        ...(key === 'forum' ? { category: forumCategory, sort: forumSort } : {}),
      });
      const result = window.prismCache?.swr
        ? await window.prismCache.swr(cacheKey, fetcher, {
            ttlMs: 30000,
            revalidateAlways: true,
            signal: reqSignal,
            onUpdate: (fresh) => renderList(fresh),
          })
        : await fetcher();
      if (result) renderList(result);
    } catch (error) {
      fail(step, error, () => showList(key, next));
    }
  }
  function reportIssueLink(task) {
    const scope = session.scope;
    return (id) => {
      if (window.prismAccount.scope() !== scope) return;
      const returnTo = () => {
        const el = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
        window.prismLibrary?.openContent?.('reports', el, task);
      };
      exitTo(trigger => window.prismIssueActions.open(trigger, { id, task, scope, returnTo }));
    };
  }
  function addTaskReport(row, step) {
    if (row.can_open_report !== true) return;
    body.append(button('查看报告', () => {
      if (!current(step) || session.scope !== window.prismAccount.scope()) return;
      const previous = view;
      const sequence = reset('审查报告', previous === 'progress' ? 'progress-report' : 'detail-report');
      window.prismReviewReports.attach(body, {
        scope: session.scope, id: row.id, active: () => current(sequence), openImmediately: true,
        back: () => previous === 'progress' ? taskStatus(row.id) : detail(row.id),
        openIssue: reportIssueLink(row.id),
      });
    }));
  }
  let taskPollTimer = 0;
  function stopTaskPoll() {
    if (taskPollTimer) { window.clearTimeout(taskPollTimer); taskPollTimer = 0; }
  }
  function taskStillRunning(row) {
    const state = (Array.isArray(row?.facts) ? row.facts : []).find(([label]) => label === '状态')?.[1];
    return !['success', 'failed', 'partial', 'cancelled', 'deleted'].includes(String(state || ''));
  }
  function scheduleTaskPoll(row, step) {
    stopTaskPoll();
    if (!taskStillRunning(row)) return;
    taskPollTimer = window.setTimeout(async () => {
      if (!current(step)) { stopTaskPoll(); return; }
      try {
        const next = await call({ action: 'task_status', id: row.id });
        if (!current(step)) { stopTaskPoll(); return; }
        if (taskStillRunning(next)) { scheduleTaskPoll(next, step); return; }
        stopTaskPoll();
        await taskStatus(row.id);
      } catch (error) {
        if (current(step)) scheduleTaskPoll(row, step);
      }
    }, 2000);
  }
  async function taskStatus(id) {
    stopTaskPoll();
    const step = reset('审查任务进度', 'progress');
    returnFocus = id;
    awaitRead();
    try {
      const row = await call({ action: 'task_status', id });
      if (!current(step)) return;
      if (!row || row.id !== id || !Array.isArray(row.facts)) throw new Error('任务回执无法核对。');
      ready();
      body.append(el('h3', row.title), recordFacts(row), button('刷新任务状态', () => taskStatus(id)));
      if (taskStillRunning(row)) body.append(el('p', '正在自动刷新任务状态（每 2 秒）…', 'role-note'));
      addTaskReport(row, step);
      scheduleTaskPoll(row, step);
      title.focus({ preventScroll: true });
    } catch (error) {
      fail(step, error, () => taskStatus(id));
    }
  }
  function confirmTaskChange(row, deleting) {
    const verb = deleting ? '删除任务' : '停止运行';
    const step = reset(verb, 'task-action');
    body.append(el('h3', row.title), el('p', deleting ? '此任务将从审查列表中移除。' : '停止后将保留已经产生的审查结果。'));
    const cancel = button('返回', () => detail(row.id));
    const submit = button('确认' + verb, async () => {
      if (!current(step) || submit.disabled) return;
      submit.disabled = cancel.disabled = true;
      message.textContent = '正在核对任务状态…';
      try {
        await call({action:deleting?'delete_task':'cancel_task', id:row.id});
        window.prismCache?.invalidate('library:');
        if (!current(step)) return;
        if (deleting) await showList('tasks', page);
        else await detail(row.id);
      } catch (error) {
        if (!current(step)) return;
        message.textContent = String(error?.message || error);
        body.replaceChildren(button('重新读取任务', () => showList('tasks', page)));
      }
    });
    body.append(cancel,submit); cancel.focus();
  }
  function projectEdit(row, deleting) {
    const step=reset(deleting ? '删除项目' : '编辑项目资料','detail');
    const form=el('form');form.className='library-form';
    const entries=deleting ? [['项目名称','confirmed_name','',100]] : [
      ['项目名称','project_name',row.title,100],['描述','description',row.description || '',500],['语言','language',row.language || '',50]
    ];
    const inputs=new Map();
    if (deleting) body.append(el('p','输入「'+row.title+'」以确认删除。项目及其审查历史将从列表移除。'));
    for (const [label,key,value,max] of entries) {
      const field=el('label',label), input=el(key==='description'?'textarea':'input');
      input.maxLength=max;input.value=value;
      input.required=key==='project_name'||deleting;field.append(input);form.append(field);inputs.set(key,input);
    }
    const save=el('button',deleting?'确认删除':'保存');save.type='submit';
    form.append(button('取消',()=>detail(row.id)),save);body.append(form);inputs.values().next().value.focus();
    form.onsubmit=async event=>{
      event.preventDefault();if(!current(step)||save.disabled)return;
      let request;
      if (deleting) {
        const name=inputs.get('confirmed_name').value;
        if(name!==row.title){ message.textContent='项目名称不一致。';return; }
        request={action:'delete_project',id:row.id,confirmed_name:name};
      } else {
        const changes={};
        for (const [,key,old] of entries) {const value=inputs.get(key).value.trim();if(value!==old)changes[key]=value;}
        if(!Object.keys(changes).length){message.textContent='尚未修改资料。';return;}
        request={action:'update_project',id:row.id,changes};
      }
      for (const control of form.elements) control.disabled=true;
      message.textContent='正在提交…';
      try {
        await call(request);
        window.prismCache?.invalidate('library:');
        if(!current(step))return;
        if(deleting){ window.prismUX?.toast?.(`已删除项目「${row.title}」`); await showList('projects',1); } else await detail(row.id);
      } catch(error) {
        if(!current(step))return;
        message.textContent=String(error?.message || error)+' 请先重新读取项目。';
        body.append(button('重新读取',()=>deleting?showList('projects',1):detail(row.id)));
      }
    };
  }
  async function detail(id, created = false, focusFiles = false, replyId = null) {
    const key = section,
      step = reset(names[key], 'detail');
    returnFocus = id;
    awaitRead();
    try {
      const row = await call({ action: 'detail', section: key, id });
      if (!current(step)) return;
      if (key === 'projects') {
        // 发起云端审查时优先带出「最近查看的项目」，而不是上次发起过的项目。
        try { localStorage.setItem('prism.desktop.lastQualityProject', String(id)); } catch { /* ignore */ }
      }
      ready();
      if (key === 'forum') {
        const factMap = new Map(Array.isArray(row.facts) ? row.facts : []);
        const rawCat = row.category || factMap.get('分类') || '';
        const catLabel = rawCat ? window.prismPersonalActions.categoryName('forum', rawCat) : '讨论';
        const authorName = row.author || factMap.get('作者') || '社区成员';
        const postBody = row.content ?? factMap.get('内容') ?? '';
        const timeText = formatForumTime(row.updated_at || row.created_at || factMap.get('更新时间'));

        const thread = el('div', undefined, 'prism-forum-thread');
        const article = el('article', undefined, 'prism-forum-article');
        const artHead = el('div', undefined, 'prism-forum-article-head');
        if (row.is_pinned) artHead.append(el('span', '置顶', 'prism-forum-pin-badge'));
        artHead.append(el('span', catLabel, `prism-forum-cat-badge is-cat-${rawCat || 'other'}`));
        const opChip = el('span', undefined, 'prism-forum-author');
        opChip.append(el('span', authorName.slice(0, 1).toUpperCase(), 'prism-forum-avatar'), el('span', authorName), el('span', '楼主', 'prism-forum-op-badge'));
        artHead.append(opChip);
        if (timeText) artHead.append(el('span', timeText, 'prism-forum-time'));
        if (row.view_count !== undefined && row.view_count !== null) {
          artHead.append(el('span', `${row.view_count} 浏览`, 'prism-forum-stat'));
        }

        const headingEl = el('h3', row.title, 'library-detail-title prism-forum-article-title');
        const artBody = el('div', undefined, 'prism-forum-article-body');
        renderForumBodyNodes(artBody, postBody);

        const artActions = el('div', undefined, 'prism-forum-article-actions');
        window.prismPersonalActions.forum(artActions, row, session.scope, () => detail(id), () => showList(key, page));
        if (row.can_pin === true) {
          let isPinned = Boolean(row.is_pinned);
          const pinBtn = button(isPinned ? '取消置顶' : '置顶帖子', async () => {
            if (!current(step) || pinBtn.disabled) return;
            const prevPinned = isPinned;
            isPinned = !isPinned;
            pinBtn.textContent = isPinned ? '取消置顶' : '置顶帖子';
            let pinBadge = artHead.querySelector('.prism-forum-pin-badge');
            if (isPinned && !pinBadge) {
              pinBadge = el('span', '置顶', 'prism-forum-pin-badge');
              artHead.prepend(pinBadge);
            } else if (!isPinned && pinBadge) {
              pinBadge.remove();
            }
            pinBtn.disabled = true;
            try {
              await call({ action: 'pin_post', id, pinned: isPinned });
              window.prismCache?.invalidate('library:');
              window.prismUX?.toast?.(isPinned ? '已置顶该帖子' : '已取消置顶');
            } catch (err) {
              if (current(step)) {
                isPinned = prevPinned;
                pinBtn.textContent = isPinned ? '取消置顶' : '置顶帖子';
                const badgeNow = artHead.querySelector('.prism-forum-pin-badge');
                if (isPinned && !badgeNow) artHead.prepend(el('span', '置顶', 'prism-forum-pin-badge'));
                else if (!isPinned && badgeNow) badgeNow.remove();
                message.textContent = String(err?.message || err || '置顶操作失败。');
              }
            } finally {
              if (current(step)) pinBtn.disabled = false;
            }
          });
          artActions.append(pinBtn);
        }

        article.append(artHead, headingEl, artBody);
        if (artActions.childElementCount) article.append(artActions);
        thread.append(article);

        const repliesSec = el('section', undefined, 'prism-forum-replies');
        const repHead = el('div', undefined, 'prism-forum-replies-head');
        repHead.append(
          el('h4', `全部回复（${row.replies.length}）`),
          button('回复帖子', () => compose(id), 'primary'),
        );
        repliesSec.append(repHead);

        if (!row.replies.length) {
          repliesSec.append(el('p', '还没有回复，欢迎在下方发表看法。', 'prism-forum-replies-empty'));
        }
        row.replies.forEach((reply, idx) => {
          const item = el('article', undefined, 'library-reply prism-forum-reply-card');
          const rHead = el('div', undefined, 'prism-forum-reply-head');
          rHead.append(el('span', `#${idx + 1}`, 'prism-forum-floor'));
          const rAuthor = el('span', undefined, 'prism-forum-author');
          const rName = reply.author || '用户';
          rAuthor.append(el('span', rName.slice(0, 1).toUpperCase(), 'prism-forum-avatar is-sm'), el('strong', rName));
          if (rName === authorName) rAuthor.append(el('span', '楼主', 'prism-forum-op-badge'));
          rHead.append(rAuthor);
          const rTime = formatForumTime(reply.created_at);
          if (rTime) rHead.append(el('span', rTime, 'prism-forum-time'));
          item.append(rHead);

          const rBody = el('div', undefined, 'prism-forum-reply-body');
          renderForumBodyNodes(rBody, reply.text);
          item.append(rBody);

          const rFoot = el('div', undefined, 'prism-forum-reply-foot');
          window.prismPersonalActions.reply(rFoot, id, reply, session.scope, () => detail(id));
          if (rFoot.childElementCount) item.append(rFoot);
          repliesSec.append(item);
        });

        // Inline quick reply form right inside the thread
        const quickForm = el('form', undefined, 'prism-forum-quick-reply');
        const quickLabel = el('label', '快速回复');
        const quickInput = el('textarea');
        quickInput.rows = 3;
        quickInput.maxLength = 50_000;
        quickInput.required = true;
        quickInput.placeholder = '输入你的观点或代码片段，支持 ``` 代码块…';
        quickLabel.append(quickInput);
        const quickBtn = el('button', '发送回复', 'primary');
        quickBtn.type = 'submit';
        quickForm.append(quickLabel, quickBtn);
        quickForm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          if (sending || !quickInput.value.trim()) return;
          sending = true;
          quickBtn.disabled = true;
          back.disabled = true;
          message.textContent = '正在发送回复…';
          try {
            const res = await call({ action: 'reply', id, content: quickInput.value.trim() });
            if (current(step)) {
              window.prismCache?.invalidate('library:');
              await detail(res.id || id, true, false, res.reply_id);
            }
          } catch (error) {
            if (current(step)) {
              message.textContent = String(error?.message || error || '发送回复失败。');
              quickBtn.disabled = false;
            }
          } finally {
            sending = false;
            if (current(step)) back.disabled = false;
          }
        });
        repliesSec.append(quickForm);
        thread.append(repliesSec);
        body.append(thread);

        if (row.view_count !== undefined && !created) {
          void call({ action: 'record_post_view', id }).catch(() => {});
        }
        if (replyId && !row.replies.some(reply => reply.own_id === replyId)) {
          message.textContent = '回复已提交，尚未在帖子内读到该回复。';
          body.append(button('重新读取回复', () => detail(id, true, false, replyId)));
        } else if (created) message.textContent = section === 'projects' ? '云端项目已创建，已读回最新记录。' : '已提交，已读回最新记录。';
        title.focus({ preventScroll: true });
        return;
      }
      body.append(el('h3', row.title, 'library-detail-title'), recordFacts(row));
      if (key === 'tasks' || key === 'projects' || key === 'reports') {
        const webPath = key === 'reports'
          ? `/reports/${encodeURIComponent(id)}`
          : key === 'tasks'
            ? `/reviews/${encodeURIComponent(id)}`
            : `/projects/${encodeURIComponent(id)}`;
        const webUrl = `https://www.lijiadong.cn${webPath}`;
        const shareRow = el('div', undefined, 'prism-detail-quick-actions');
        if (window.prismUX?.copyButton) shareRow.append(window.prismUX.copyButton(webUrl, '复制网页链接'));
        shareRow.append(button('在浏览器打开', () => {
          void window.__TAURI__?.core?.invoke?.('workspace_open_url', { url: webUrl });
        }));
        if (key === 'tasks' || key === 'reports') {
          shareRow.append(button('独立窗口对照', () => {
            void window.prismPopout?.openCurrent?.();
          }));
        }
        body.append(shareRow);
      }
      if (key === 'tasks') {
        addTaskReport(row, step);
        if ((isSuperAdminRole || currentPermissions.has('review:rerun')) && window.prismParityOps) {
          body.append(button('重新运行审查', () => exitTo(trigger => window.prismParityOps.open(trigger, 'start-review', { rerunTaskId: id, title: row.title }))));
        }
        if (row.cancel_task) body.append(button('停止运行', () => confirmTaskChange(row, false)));
        if (row.delete_task) body.append(button('删除任务', () => confirmTaskChange(row, true)));
      }
      if (key === 'reports') {
        if (row.overview_only) body.append(el('p', '当前权限可查看报告统计。'));
        else window.prismReviewReports.attach(body,{scope:session.scope,id,active:()=>current(step),back:()=>void detail(id),openIssue:reportIssueLink(id)});
      }
      let filesButton;
      if (key === 'projects') {
        const capturedScope = session.scope;
        const actionBar = el('div', undefined, 'prism-project-actions');
        if ((isSuperAdminRole || currentPermissions.has('review:start')) && window.prismQualityReview) {
          actionBar.append(
            button('发起云端审查', () => {
              const targetOrigin = origin;
              panel.close();
              window.prismQualityReview.open(targetOrigin, String(id));
            }, 'primary'),
          );
        }
        if (canViewFiles) {
          filesButton = button('代码文件', () =>
            showSource({ kind: 'files', project: id, page: 1 }, '代码文件', () =>
              detail(id, false, true),
            ),
            (isSuperAdminRole || currentPermissions.has('review:start')) ? '' : 'primary',
          );
          actionBar.append(filesButton);
        }
        const members = button('项目成员', () => window.prismOrgActions.open({scope:capturedScope, project:id, trigger:members}));
        actionBar.append(members);
        if (row.edit_project) actionBar.append(button('编辑项目资料',()=>projectEdit(row,false)));
        if (row.delete_project) actionBar.append(button('删除项目',()=>projectEdit(row,true)));
        body.append(actionBar);

        if (window.__TAURI__?.core?.invoke) {
          void window.__TAURI__.core
            .invoke('workspace_source_transfers', {
              scope: capturedScope,
              request: { action: 'options', project: String(id) },
            })
            .then((opts) => {
              if (!current(step) || !opts?.download) return;
              const downloadBusy = (busy) => {
                actionBar.querySelectorAll('button').forEach((b) => { b.disabled = busy; });
              };
              const downloadLocalBtn = button('下载到本地并打开', async () => {
                if (!current(step)) return;
                downloadBusy(true);
                message.textContent = '正在下载并校验云端项目源码…';
                try {
                  const res = await window.__TAURI__.core.invoke('workspace_source_transfers', {
                    scope: capturedScope,
                    request: { action: 'download_project_to_local', project: String(id) },
                  });
                  if (!current(step)) return;
                  if (res?.status === 'cancelled') {
                    message.textContent = '已取消下载。';
                  } else if (res?.status === 'opened') {
                    const countText = res.file_count ? `（${res.file_count} 个文件）` : '';
                    window.prismUX?.toast?.(`已下载并切换到本地项目「${res.label || row.title}」${countText}`);
                    if (window.prismLocalWorkspace?.openDownloaded) {
                      await window.prismLocalWorkspace.openDownloaded(res, downloadLocalBtn);
                    }
                    return;
                  } else {
                    message.textContent = '云端项目下载完成。';
                  }
                } catch (err) {
                  if (current(step)) message.textContent = String(err?.message || err || '下载项目失败。');
                } finally {
                  if (current(step)) downloadBusy(false);
                }
              }, canViewFiles ? '' : 'primary');
              const downloadZipBtn = button('下载源码 (.zip)', async () => {
                if (!current(step)) return;
                downloadBusy(true);
                message.textContent = '正在打包并保存源码压缩包…';
                try {
                  const res = await window.__TAURI__.core.invoke('workspace_source_transfers', {
                    scope: capturedScope,
                    request: { action: 'download_archive', project: String(id) },
                  });
                  if (!current(step)) return;
                  if (res?.status === 'cancelled') {
                    message.textContent = '已取消保存。';
                  } else if (res?.status === 'saved') {
                    const nameText = res.filename || 'project.zip';
                    message.textContent = `已保存云端源码压缩包「${nameText}」。`;
                    window.prismUX?.toast?.(`已保存源码压缩包「${nameText}」`);
                  }
                } catch (err) {
                  if (current(step)) message.textContent = String(err?.message || err || '下载压缩包失败。');
                } finally {
                  if (current(step)) downloadBusy(false);
                }
              });
              const insertBefore = members.parentElement === actionBar ? members : null;
              actionBar.insertBefore(downloadLocalBtn, insertBefore);
              actionBar.insertBefore(downloadZipBtn, insertBefore);
            })
            .catch(() => {});
        }
      }
      if (key === 'tickets') window.prismPersonalActions.ticket(body, row, session.scope, () => detail(id));
      if (key === 'forum') {
        window.prismPersonalActions.forum(body, row, session.scope, () => detail(id), () => showList(key, page));
        const replies = el('section', undefined, 'library-group');
        replies.append(el('h3', '回复（' + row.replies.length + '）'));
        for (const reply of row.replies) {
          const item = el('article', undefined, 'library-reply');
          item.append(el('strong', reply.author), el('p', reply.text));
          window.prismPersonalActions.reply(item, id, reply, session.scope, () => detail(id));
          replies.append(item);
        }
        replies.append(button('回复帖子', () => compose(id)));
        body.append(replies);
      }
      if (replyId && !row.replies.some(reply => reply.own_id === replyId)) {
        message.textContent = '回复已提交，尚未在帖子内读到该回复。';
        body.append(button('重新读取回复', () => detail(id, true, false, replyId)));
      } else if (created) message.textContent = section === 'projects' ? '云端项目已创建，已读回最新记录。' : '已提交，已读回最新记录。';
      (focusFiles && filesButton ? filesButton : title).focus({ preventScroll: true });
    } catch (error) {
      fail(step, error, () => detail(id, created, focusFiles, replyId));
      if (created && current(step))
        message.textContent = '已提交，编号 ' + id + '。详情读取失败，可点重试。';
    }
  }
  function openSourceAddress() {
    reset('打开云端源码', 'source-address');
    const form = el('form', undefined, 'library-form');
    const label = el('label', '项目编号或 Prism 代码链接');
    const input = el('input');
    input.required = true;
    input.maxLength = 1024;
    input.placeholder = '项目编号或 https://…/code/…';
    label.append(input);
    const submit = el('button', '打开', 'primary');
    submit.type = 'submit';
    form.append(label, submit);
    body.append(form);
    input.focus();
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const text = input.value.trim();
      let project, file;
      if (/^[1-9]\d{0,18}$/.test(text)) {
        project = text;
      } else {
        try {
          const url = new URL(text);
          if (
            ['https://lijiadong.cn', 'https://www.lijiadong.cn'].includes(url.origin) &&
            !url.username &&
            !url.password
          ) {
            const match = /^\/code\/([1-9]\d{0,18})(?:\/file\/([1-9]\d{0,18})\/versions)?\/?$/.exec(
              url.pathname,
            );
            if (match) {
              project = match[1];
              file = match[2];
            }
          }
        } catch {
          /* The input can also be a project number. */
        }
      }
      if (!project) {
        message.textContent = '请输入有效项目编号或 Prism 代码链接。';
        input.focus();
        return;
      }
      if (file) void showSource({ kind: 'versions', file, page: 1 }, '版本历史', openSourceAddress);
      else void showSource({ kind: 'files', project, page: 1 }, '代码文件', openSourceAddress);
    });
  }
  async function showSource(query, heading, parent, focusKey = null) {
    const step = reset(heading, 'source');
    returnFromSources = parent;
    awaitRead();
    try {
      const result = await call({ action: 'source', query });
      if (!current(step)) return;
      ready();
      if (query.kind === 'content') {
        if (result.note) body.append(el('p', result.note));
        const code = el('pre', result.content, 'library-source');
        code.tabIndex = 0;
        code.setAttribute('aria-label', '版本 ' + result.version + ' 的源码');
        body.append(code);
        window.prismVersionActions.attach(body,{scope:session.scope,file:query.file,version:query.version,active:()=>current(step)});
        if (session.role === 'admin' || session.role === 'super_admin' ||
            currentPermissions.has('file:edit') || currentPermissions.has('file:delete')) {
          window.prismVersionActions.attachEditor(body, {
            scope: session.scope, file: query.file, active: () => current(step),
            onDeleted: project => showSource({ kind: 'files', project, page: 1 }, '代码文件', () => showList('projects', 1)),
          });
        }
        if (!result.content) message.textContent = '此版本为空文件。';
      } else {
        const files = query.kind === 'files';
        const list = el('ul', undefined, 'library-list');
        let selected;
        for (const row of result.items) {
          const item = el('li');
          const id = files ? row.id : row.version;
          const label = files ? row.label : '版本 ' + row.version;
          if (files && row.binary) {
            item.append(el('strong', label), el('small', '二进制文件 · ' + row.meta));
          } else {
            const child = files
              ? { kind: 'versions', file: id, page: 1 }
              : { kind: 'content', file: query.file, version: id };
            const openRow = button(label, () =>
              showSource(child, label, () => showSource(query, heading, parent, id)),
            );
            item.append(openRow);
            const caption = files
              ? row.meta
              : [row.label, row.date && value('创建时间', row.date)].filter(Boolean).join(' · ');
            if (caption) item.append(el('small', caption));
            if (focusKey === id) selected = openRow;
          }
          list.append(item);
        }
        body.append(list);
        if (files) window.prismSourceTransfers.attach(body, {
          scope: session.scope, project: query.project, items: result.items,
          active: () => current(step), refresh: () => showSource(query,heading,parent),
        });
        if (!result.items.length)
          message.textContent = files ? '这个项目暂无文件。' : '此文件暂无版本记录。';
        if (result.pages > 1) {
          const nav = el('nav', undefined, 'library-pagination');
          nav.setAttribute('aria-label', heading + '分页');
          const turn = (page) => showSource({ ...query, page }, heading, parent);
          if (query.page > 1) nav.append(button('上一页', () => turn(query.page - 1)));
          nav.append(el('span', query.page + ' / ' + result.pages));
          if (query.page < result.pages) nav.append(button('下一页', () => turn(query.page + 1)));
          body.append(nav);
        }
        if (selected) {
          selected.focus();
          return;
        }
      }
      title.focus({ preventScroll: true });
    } catch (error) {
      fail(step, error, () => showSource(query, heading, parent, focusKey));
    }
  }
  function compose(postId = null) {
    const project = section === 'projects',
      ticket = section === 'tickets',
      forum = section === 'forum',
      hasTitle = project || ticket || (forum && !postId);
    reset(
      project
        ? '新建项目'
        : ticket
          ? '提交工单'
          : forum
            ? postId
              ? '回复帖子'
              : '发布帖子'
            : '提交反馈',
      'compose',
    );
    const form = el('form', undefined, 'library-form');
    const heading = el('input');
    heading.type = 'text';
    heading.maxLength = project ? 100 : forum ? 200 : 150;
    if (hasTitle) {
      heading.required = true;
      const label = el('label', project ? '项目名称' : '主题');
      label.append(heading);
      form.append(label);
    }
    const language = el('input');
    language.type = 'text';
    language.maxLength = 50;
    if (project) {
      const label = el('label', '语言（选填）');
      label.append(language);
      form.append(label);
    }
    const options = !project && !postId ? window.prismPersonalActions.composeOptions(form, section) : () => ({});
    const draftStorageKey = forum ? `prism:forum-draft:${session?.scope || 'me'}:${postId || 'new'}` : null;
    const savedDraft = (() => {
      if (!draftStorageKey) return null;
      try {
        const raw = localStorage.getItem(draftStorageKey);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    })();

    const content = el('textarea');
    content.rows = forum ? 7 : 5;
    content.maxLength = project ? 500 : ticket ? 50_000 : forum ? (postId ? 50_000 : 100_000) : 20_000;
    content.required = !project;

    let previewBox = null;
    let assistBox = null;
    if (forum) {
      if (hasTitle && savedDraft?.title && !heading.value) heading.value = savedDraft.title;
      if (savedDraft?.content) {
        content.value = savedDraft.content;
        message.textContent = '已恢复上次未发布的社区草稿。';
      }
      const saveDraft = () => {
        if (!draftStorageKey) return;
        try {
          if (!heading.value.trim() && !content.value.trim()) {
            localStorage.removeItem(draftStorageKey);
          } else {
            localStorage.setItem(draftStorageKey, JSON.stringify({
              title: heading.value,
              content: content.value,
            }));
          }
        } catch {
          /* Ignore quota errors for optional local draft. */
        }
      };
      if (hasTitle) heading.addEventListener('input', saveDraft);
      content.addEventListener('input', saveDraft);

      const composeBar = el('div', undefined, 'prism-forum-compose-bar');
      const modeGroup = el('div', undefined, 'prism-segmented');
      modeGroup.setAttribute('role', 'group');
      modeGroup.setAttribute('aria-label', '编辑或预览正文');
      previewBox = el('div', undefined, 'prism-forum-preview-box');
      previewBox.hidden = true;
      const editTab = button('编辑', () => {
        editTab.setAttribute('aria-pressed', 'true');
        prevTab.setAttribute('aria-pressed', 'false');
        content.hidden = false;
        previewBox.hidden = true;
      });
      editTab.setAttribute('aria-pressed', 'true');
      const prevTab = button('预览', () => {
        editTab.setAttribute('aria-pressed', 'false');
        prevTab.setAttribute('aria-pressed', 'true');
        previewBox.replaceChildren();
        renderForumBodyNodes(previewBox, content.value);
        content.hidden = true;
        previewBox.hidden = false;
      });
      modeGroup.append(editTab, prevTab);

      assistBox = el('div', undefined, 'prism-forum-assist-card');
      assistBox.hidden = true;
      const aiBtn = button('AI 辅助润色', async () => {
        if (aiBtn.disabled) return;
        aiBtn.disabled = true;
        message.textContent = '正在结合知识库生成社区发帖建议…';
        try {
          const res = await call({
            action: 'forum_assist',
            title: hasTitle ? heading.value : '',
            draft: content.value,
          });
          assistBox.hidden = false;
          assistBox.replaceChildren();
          const adviceText = res?.suggestion || res?.advice || res?.refined_draft || res?.content || '';
          const improvedTitle = res?.suggested_title || res?.title || '';
          const improvedDraft = res?.refined_draft || res?.improved_content || res?.draft || adviceText;
          assistBox.append(el('strong', 'AI 社区发帖助手建议'));
          if (improvedTitle) assistBox.append(el('p', `建议标题：${improvedTitle}`, 'prism-forum-assist-tip'));
          if (adviceText) assistBox.append(el('p', adviceText, 'prism-forum-assist-tip'));
          if (improvedDraft) {
            const applyBtn = button('采纳到正文', () => {
              if (hasTitle && improvedTitle && !heading.value.trim()) heading.value = improvedTitle;
              content.value = improvedDraft;
              saveDraft();
              if (!previewBox.hidden) {
                previewBox.replaceChildren();
                renderForumBodyNodes(previewBox, content.value);
              }
              message.textContent = '已将 AI 建议填入正文，可继续修改后发布。';
            }, 'prism-wa-preset-chip');
            assistBox.append(applyBtn);
          }
          message.textContent = '已生成 AI 润色建议。';
        } catch (err) {
          message.textContent = String(err?.message || err || '暂时无法生成 AI 发帖建议。');
        } finally {
          aiBtn.disabled = false;
        }
      }, 'prism-wa-preset-chip');

      const clearDraftBtn = button('清空草稿', () => {
        if (hasTitle) heading.value = '';
        content.value = '';
        if (draftStorageKey) localStorage.removeItem(draftStorageKey);
        if (!previewBox.hidden) {
          previewBox.replaceChildren();
          renderForumBodyNodes(previewBox, '');
        }
        assistBox.hidden = true;
        message.textContent = '草稿已清空。';
      });
      composeBar.append(modeGroup, aiBtn, clearDraftBtn);
      form.append(composeBar);
    }

    const description = el(
      'label',
      project ? '项目描述（选填）' : ticket ? '问题描述' : forum ? '正文（支持 ``` 代码块）' : '反馈内容',
    );
    description.append(content);
    if (previewBox) description.append(previewBox);
    form.append(description);
    if (assistBox) form.append(assistBox);
    const confirm = el('button', '提交', 'primary');
    confirm.type = 'submit';
    form.append(confirm);
    body.append(form);
    (hasTitle ? heading : content).focus();
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (sending || !form.reportValidity()) return;
      const step = generation;
      sending = true;
      confirm.disabled = true;
      back.disabled = true;
      message.textContent = '正在提交…';
      try {
        const result = await call(
          project
            ? {
                action: 'create_project',
                title: heading.value,
                description: content.value,
                language: language.value,
              }
            : ticket
              ? { action: 'create_ticket', title: heading.value, description: content.value, ...options() }
              : forum
                ? postId
                  ? { action: 'reply', id: postId, content: content.value }
                  : { action: 'create_post', title: heading.value, content: content.value, ...options() }
                : { action: 'create_feedback', content: content.value, ...options() },
        );
        if (current(step)) {
          if (draftStorageKey) localStorage.removeItem(draftStorageKey);
          window.prismCache?.invalidate('library:');
          page = 1;
          keyword = '';
          await detail(result.id, true, false, result.reply_id);
        }
      } catch (error) {
        if (current(step)) {
          // These endpoints have no idempotency key. An ambiguous response must be checked in the list.
          fail(step, error);
          message.append(' 请先返回列表核对记录。');
        }
      } finally {
        if (current(step)) back.disabled = false;
        sending = false;
      }
    });
  }
  back.addEventListener('click', () => {
    if (sending) return;
    if (statusOnly && view === 'list') { panel.close(); return; }
    if (view === 'progress-report') void taskStatus(returnFocus);
    else if (view === 'detail-report') void detail(returnFocus);
    else if (view === 'source' && returnFromSources) void returnFromSources();
    else if (
      view === 'list' ||
      view === 'overview' ||
      view === 'finance-menu' ||
      view === 'source-address'
    )
      void menu();
    else void showList(section, page, returnFocus);
  });
  byId('library-close').addEventListener('click', () => {
    if (!sending) panel.close();
  });
  panel.addEventListener('cancel', (event) => {
    if (sending) event.preventDefault();
  });
  panel.addEventListener('close', () => {
    if (panel.open) return;
    ++generation;
    session = null;
    returnFromSources = null;
    body.replaceChildren();
    message.textContent = '';
    if (!document.querySelector('dialog[open]')) {
      const target = origin?.getClientRects().length ? origin : byId('desktop-account-name');
      target?.focus({preventScroll:true});
    }
  });
  window.addEventListener('prism:account-changed', () => {
    ++generation;
    session = null;
    body.replaceChildren();
    if (panel.open && statusOnly) panel.close();
    else if (panel.open) void menu();
  });
  const welcomeAccount = byId('welcome-account');
  let accountRevision = 0;
  async function refreshWelcomeAccount() {
    const revision = ++accountRevision;
    try {
      const identity = await window.prismAccount.current();
      if (revision !== accountRevision) return;
      welcomeAccount.textContent = identity ? '我的账户' : '登录 Prism';
      byId('workspace-empty-title').textContent = identity ? '打开本地项目' : '登录工作台';
      byId('choose-from-empty').classList.toggle('primary', Boolean(identity));
      welcomeAccount.classList.toggle('primary', !identity);
    } catch {
      if (revision === accountRevision) welcomeAccount.textContent = '登录 Prism';
    }
  }
  void refreshWelcomeAccount();
  welcomeAccount.addEventListener('click', () => window.prismAccount.open(welcomeAccount, 'login'));
  window.addEventListener('prism:account-changed', refreshWelcomeAccount);
  const open = (event) => {
    origin = event.currentTarget;
    enteredViaMenu = true;
    if (!panel.open) panel.showModal();
    void menu();
  };
  async function openContent(key, trigger, recordId, readStatus = false) {
    if (!Object.hasOwn(names, key) || (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]'))) return;
    origin = trigger;
    enteredViaMenu = false;
    statusOnly = readStatus && key === 'tasks';
    panel.showModal();
    const step = reset(names[key], 'list');
    awaitRead();
    try {
      const who = await window.prismAccount.current();
      if (!current(step)) return;
      if (!who) { exitTo(opener => window.prismAccount.open(opener)); return; }
      session = who;
      const rights = await call({action:'menu'});
      if (!current(step)) return;
      if (!rights.sections.includes(key)) throw new Error('此账号没有该栏目的权限。');
      section = key; keyword = ''; reportStatusFilter = ''; forumCategory = ''; forumSort = 'default'; page = 1; returnFocus = null;
      canCreateProject = rights.create_project === true;
      canViewFiles = rights.view_files === true;
      currentPermissions = new Set(rights.permissions || []);
      isSuperAdminRole = rights.super_admin === true || rights.role === 'super_admin' || rights.finance === true;
      if (key === 'issues' && !recordId) { exitTo(opener => window.prismIssueActions.open(opener)); return; }
      if (recordId && statusOnly) await taskStatus(recordId);
      else if (recordId) await detail(recordId);
      else await showList(key, 1);
    } catch (error) { fail(step,error,statusOnly ? undefined : menu); }
  }
  const openTaskStatus = (trigger, id) => openContent('tasks', trigger, id, true);
  window.prismLibrary = Object.freeze({openContent,openTaskStatus,openMenu:trigger=>open({currentTarget:trigger})});
  byId('desktop-home').addEventListener('click', open);
})();
