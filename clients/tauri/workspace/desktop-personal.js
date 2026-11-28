// Account surfaces. A new account scope invalidates every in-flight read.
(() => {
  const sheet = document.createElement('dialog');
  sheet.id = 'personal-sheet';
  sheet.className = 'app-sheet';
  sheet.setAttribute('aria-label', '个人中心');
  sheet.innerHTML = `
    <header class="app-sheet-header"><h2 data-title>个人中心</h2>
      <div class="personal-actions"><button type="button" data-refresh>刷新</button>
      <button type="button" data-close autofocus>关闭</button></div></header>
    <div class="app-sheet-body">
      <div class="personal-toolbar" hidden><button type="button" data-options>统计选项</button><span data-period></span></div>
      <form class="personal-options" hidden><fieldset><legend>统计时间</legend>
        <label><input type="radio" name="prism-personal-days" value="7"> 7 天</label>
        <label><input type="radio" name="prism-personal-days" value="30"> 30 天</label>
        <label><input type="radio" name="prism-personal-days" value="90"> 90 天</label></fieldset>
        <fieldset><legend>数据来源</legend>
        <label><input type="radio" name="prism-personal-source" value="logs"> 调用日志</label>
        <label><input type="radio" name="prism-personal-source" value="ledger"> 计费账本</label>
        <label><input type="radio" name="prism-personal-source" value="platform"> 平台承担</label></fieldset>
        <div class="personal-actions"><button type="button" data-cancel>取消</button><button type="submit">应用</button></div>
      </form>
      <form data-password hidden>
        <label>当前密码<input type="password" name="old" autocomplete="current-password" required></label>
        <label>新密码<input type="password" name="next" autocomplete="new-password" required aria-describedby="personal-password-rule"></label>
        <small id="personal-password-rule">15 至 64 个字符，编码后最多 72 字节。</small>
        <label>确认新密码<input type="password" name="repeat" autocomplete="new-password" required></label>
        <div class="personal-actions"><button type="button" data-password-cancel>取消</button>
          <button type="submit" data-password-confirm>保存并重新登录</button></div>
      </form>
      <p data-status role="status" aria-live="polite"></p>
      <button type="button" data-login hidden>登录账户</button>
      <div data-content></div>
    </div>`;
  document.body.append(sheet);

  const $ = selector => sheet.querySelector(selector);
  const content = $('[data-content]');
  const status = $('[data-status]');
  const login = $('[data-login]');
  const options = $('.personal-options');
  const password = $('[data-password]');
  const confirmChange = $('[data-password-confirm]');
  const toolbar = $('.personal-toolbar');
  const refresh = $('[data-refresh]');
  const period = $('[data-period]');
  const labels = {logs:'调用日志', ledger:'计费账本', platform:'平台承担'};
  const kinds = {super_admin:'平台管理员', admin:'管理员', reviewer:'审查员', user:'普通用户'};
  const decimal = n => n == null ? '未知' : BigInt(n).toLocaleString('zh-CN');
  function scaled(n, places) {
    const x = BigInt(n);
    const unit = 10n ** BigInt(places);
    const tail = (x % unit).toString().padStart(places, '0').replace(/0+$/, '');
    return decimal(x / unit) + (tail ? '.' + tail : '');
  }
  const amount = n => scaled(n, 3);
  const cny = n => '¥' + scaled(n, 6);
  const text = (tag, label, cls) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    el.textContent = label;
    return el;
  };
  function details(summary) {
    const group = document.createElement('details');
    group.append(text('summary', summary));
    return group;
  }
  function summaryGrid(rows, className = 'personal-metrics') {
    const grid = document.createElement('dl');
    grid.className = className;
    for (const [key, value] of rows) {
      const entry = document.createElement('div');
      entry.append(text('dt', key), text('dd', value));
      grid.append(entry);
    }
    return grid;
  }
  function dayTable(rows, columns) {
    const container = document.createElement('div');
    container.className = 'personal-table';
    container.setAttribute('tabindex', '0');
    container.setAttribute('aria-label', '每日用量明细，可横向滚动');
    const table = document.createElement('table');
    const head = table.createTHead().insertRow();
    for (const [,label] of columns) {
      const cell = text('th', label);
      cell.scope = 'col';
      head.append(cell);
    }
    const body = table.createTBody();
    for (const day of [...rows].reverse()) {
      const row = body.insertRow();
      for (const [key,,format] of columns) row.insertCell().textContent = (format || decimal)(day[key]);
    }
    container.append(table);
    return container;
  }
  const dateColumn = ['date', '日期（UTC）', String];
  function daysDetails(rows, columns, label = '每日明细') {
    const group = details(label);
    group.append(dayTable(rows, [dateColumn, ...columns]));
    return group;
  }
  function dailyChart(rows, value) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 640 88');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '每日已知 Token 趋势，下方可展开每日明细');
    svg.classList.add('personal-chart');
    const values = rows.map(row => value(row) == null ? null : BigInt(value(row)));
    const maximum = values.reduce((max,n) => n !== null && n > max ? n : max, 1n);
    const cell = 640 / Math.max(1, values.length);
    values.forEach((n,i) => {
      if (n === null) return;
      const height = Number(n * 78n / maximum);
      const rect = document.createElementNS(svgNS, 'rect');
      rect.setAttribute('x', String(i * cell + cell * .13));
      rect.setAttribute('width', String(cell * .74));
      rect.setAttribute('y', String(82 - height));
      rect.setAttribute('height', String(n === 0n ? 1 : Math.max(2, height)));
      rect.setAttribute('rx','1.2');
      svg.append(rect);
    });
    return svg;
  }
  const beijingTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  function profileTime(raw) {
    if (!raw) return '—';
    const iso = raw.replace(' ', 'T');
    const instant = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + 'Z');
    return Number.isFinite(instant.getTime()) ? beijingTime.format(instant) : '—';
  }
  function renderProfile(p) {
    const fields = [['用户名',p.username],['昵称',p.nickname],['邮箱',p.email],['头像',window.prismPersonalActions.avatarName(p.avatar)],
      ['角色',kinds[p.role] || p.role],['状态',p.status === 1 ? '正常' : '已禁用'],
      ['最近登录（北京时间）',profileTime(p.last_login)],['注册时间（北京时间）',profileTime(p.create_time)]];
    const change = text('button', '修改密码');
    change.type = 'button';
    change.dataset.changePassword = '';
    change.addEventListener('click', () => {
      serial++;
      sheet.removeAttribute('aria-busy');
      password.hidden = false;
      content.hidden = true;
      refresh.hidden = true;
      status.textContent = '';
      password.elements.namedItem('old').focus();
    });
    content.replaceChildren(summaryGrid(fields.map(([key,v])=>[key,v || '—']), 'personal-profile'),change);
    window.prismPersonalActions.avatar(content, p, activeScope, read);
  }
  function renderLogs(value) {
    content.replaceChildren(summaryGrid([
      ['已记录 Token', decimal(value.total_tokens)], ['已记录输入', decimal(value.input_tokens)],
      ['已记录输出', decimal(value.output_tokens)], ['已知用量调用', decimal(value.known_calls)],
      ['用量未知调用', decimal(value.unknown_calls)]
    ]), dailyChart(value.daily, day=>day.tokens), daysDetails(value.daily, [
      ['tokens','Token'],['calls','调用次数'],['known_calls','已知调用'],['unknown_calls','未知调用']]));
    if (value.component_unknown_calls !== '0') content.append(text('p',
      '有 ' + decimal(value.component_unknown_calls) + ' 次调用缺少输入或输出分项。'));
  }
  function renderPlatform(p) {
    content.replaceChildren(summaryGrid([
      ['平台已结算成本', cny(p.actual_cost_cny_micros)], ['已知 Token', decimal(p.total_tokens)],
      ['已知输入', decimal(p.input_tokens)], ['已知输出', decimal(p.output_tokens)],
      ['调用次数', decimal(p.calls)], ['已结算', decimal(p.settled_calls)],
      ['待结算', decimal(p.pending_calls)], ['未知', decimal(p.unknown_calls)]]),
      dailyChart(p.daily, day=>day.tokens), daysDetails(p.daily, [
        ['tokens','Token'],['input_tokens','输入'],['output_tokens','输出'],
        ['calls','调用'],['settled_calls','已结算'],['pending_calls','待结算'],
        ['unknown_calls','未知'],['actual_cost_cny_micros','成本（元）',cny]]));
  }
  const ledgerColumns = [
    ['input_tokens','已知输入 Token'], ['output_tokens','已知输出 Token'], ['reported_calls','已知调用'],
    ['unknown_calls','未知调用'], ['pending_calls','待结算调用'], ['charged_milli','模型已扣积分',amount],
    ['enterprise_wallet_charged_milli','企业钱包已扣积分',amount], ['personal_wallet_charged_milli','个人钱包已扣积分',amount],
    ['enterprise_personal_fallback_milli','企业调用个人补付积分',amount]
  ];
  const toolColumns = ['search','fetch'].flatMap(tool => {
    const name = tool === 'search' ? 'Search' : 'Fetch';
    return [['success_calls','成功'],['unknown_calls','未知'],['pending_calls','待处理'],
      ['not_billable_calls','不计费'],['charged_milli','已扣积分'],['unknown_milli','未知冻结积分'],['pending_milli','待处理冻结积分']]
      .map(([k,label]) => [tool+'_'+k, name+' '+label, k.endsWith('milli') ? amount : decimal]);
  }).concat([['server_tool_search_calls','模型内 Search'],['server_tool_fetch_calls','模型内 Fetch'],
    ['server_tool_usage_reported_calls','已报告工具计数的模型调用']]);
  function renderLedger(value) {
    const total = key => value.items.reduce((a, item)=>a+BigInt(item[key]), 0n);
    const metrics = fields => fields.map(([key,label,fmt])=>[label,(fmt||decimal)(total(key))]);
    const tools = details('工具调用与扣费');
    tools.append(summaryGrid(metrics(toolColumns)), dayTable(value.items,[dateColumn,...toolColumns]));
    content.replaceChildren(summaryGrid(metrics(ledgerColumns)),
      dailyChart(value.items, day=>(BigInt(day.input_tokens)+BigInt(day.output_tokens))),
      daysDetails(value.items, ledgerColumns),tools,text('p',value.scope_note,'personal-note'));
  }

  let serial = 0, view = 'profile', days = 30, source = 'logs', opener, activeScope, requestedPassword = false, completion = '';
  const current = id => id === serial && sheet.open;
  function optionsMode(show) {
    options.hidden = !show;
    content.hidden = show;
    toolbar.hidden = show || view !== 'usage' || !activeScope;
    refresh.hidden = show || !activeScope;
    if (show) {
      options.elements.namedItem('prism-personal-days').value = String(days);
      options.elements.namedItem('prism-personal-source').value = source;
      options.querySelector('input:checked').focus();
    }
  }
  async function read() {
    const request = ++serial;
    status.textContent = '正在读取…';
    sheet.setAttribute('aria-busy', 'true');
    login.hidden = true;
    try {
      const session = await window.prismAccount.current();
      if (!current(request)) return;
      if (!session) {
        requestedPassword = false;
        activeScope = null;
        content.replaceChildren();
        status.textContent = completion || '登录 Prism 后可查看此账户的数据。';
        login.hidden = false;
        optionsMode(false);
        return;
      }
      if (activeScope !== session.scope) content.replaceChildren();
      completion = '';
      activeScope = session.scope;
      optionsMode(false);
      period.textContent = labels[source] + ' · 最近 ' + days + ' 天（UTC）';
      const query = view === 'profile' ? {view:'profile'} : {view:source === 'platform'?'logs':source,days};
      const value = await window.__TAURI__.core.invoke('workspace_personal', { scope:session.scope, request:query });
      if (!current(request)) return;
      const after = await window.prismAccount.current();
      if (!current(request)) return;
      if (after?.scope !== session.scope || (view === 'profile' && value.id !== session.id)) {
        content.replaceChildren();
        throw new Error('账户已变化，请重新打开。');
      }
      if (view === 'profile') {
        renderProfile(value);
        if (requestedPassword) {
          requestedPassword = false;
          $('[data-change-password]').click();
        }
      }
      else if (source === 'logs') renderLogs(value);
      else if (source === 'ledger') renderLedger(value);
      else renderPlatform(value.platform_cost);
      status.textContent = '';
    } catch (err) {
      if (!current(request)) return;
      const message = String(err?.message || err);
      const unavailable = ['暂时', '频繁', '稍后', '网络'].some(word=>message.includes(word));
      // Keep the prior snapshot only for recoverable transport/rate-limit failures.
      if (!unavailable) content.replaceChildren();
      if (message.includes('登录已失效') || message.includes('账户已停用')) {
        content.replaceChildren();
        activeScope = null;
        await window.prismAccount.current().catch(()=>null);
        if (!current(request)) return;
        login.hidden = false;
        optionsMode(false);
      }
      status.textContent = message;
    } finally {
      if (current(request)) sheet.removeAttribute('aria-busy');
    }
  }
  function clear() {
    serial++;
    activeScope = null;
    password.reset();
    password.hidden = true;
    confirmChange.disabled = false;
    $('[data-password-cancel]').disabled = false;
    content.replaceChildren();
    status.textContent = '';
    login.hidden = true;
    optionsMode(false);
  }
  function open(next, trigger) {
    if (!['profile','usage','change-password'].includes(next)) return;
    clear();
    requestedPassword = next === 'change-password';
    view = requestedPassword ? 'profile' : next; days = 30; source = 'logs'; completion = '';
    opener = trigger;
    const title = view === 'profile' ? '个人中心' : '我的 Token 用量';
    $('[data-title]').textContent = title;
    sheet.setAttribute('aria-label',title);
    if (!sheet.open) sheet.showModal();
    void read();
  }
  $('[data-close]').addEventListener('click',()=>sheet.close());
  $('[data-options]').addEventListener('click',()=>optionsMode(true));
  $('[data-cancel]').addEventListener('click',()=>{ optionsMode(false); $('[data-options]').focus(); });
  options.addEventListener('submit',e=>{
    e.preventDefault();
    const nextDays = Number(options.elements.namedItem('prism-personal-days').value);
    const nextSource = options.elements.namedItem('prism-personal-source').value;
    if (![7,30,90].includes(nextDays) || !Object.hasOwn(labels,nextSource)) return;
    optionsMode(false);
    $('[data-options]').focus();
    if (nextDays === days && nextSource === source) return;
    days = nextDays; source = nextSource;
    content.replaceChildren();
    void read();
  });
  function cancelPassword() {
    serial++;
    password.reset();
    password.hidden = true;
    content.hidden = false;
    refresh.hidden = false;
    status.textContent = '';
    $('[data-change-password]')?.focus();
  }
  $('[data-password-cancel]').addEventListener('click', cancelPassword);
  password.addEventListener('submit', async e=>{
    e.preventDefault();
    if (confirmChange.disabled || !activeScope || password.hidden) return;
    const oldPassword = password.elements.namedItem('old').value;
    const nextPassword = password.elements.namedItem('next').value;
    if (nextPassword !== password.elements.namedItem('repeat').value) {
      status.textContent = '两次输入的新密码不一致。';
      password.elements.namedItem('repeat').focus();
      return;
    }
    if ([...oldPassword].length < 6 || [...oldPassword].length > 64 ||
        [...nextPassword].length < 15 || [...nextPassword].length > 64 ||
        new TextEncoder().encode(nextPassword).length > 72) {
      status.textContent = '请核对旧密码和新密码的长度。';
      return;
    }
    const request = ++serial;
    const scope = activeScope;
    confirmChange.disabled = true;
    $('[data-password-cancel]').disabled = true;
    status.textContent = '正在修改密码…';
    try {
      await window.__TAURI__.core.invoke('workspace_personal', {
        scope, request: {view:'change_password', old_password:oldPassword, new_password:nextPassword}
      });
      if (current(request)) {
        clear();
        completion = '密码已修改，请使用新密码登录。';
        status.textContent = completion;
        login.hidden = false;
        login.focus();
      }
      await window.prismAccount.current();
    } catch (err) {
      if (!current(request)) return;
      const message = String(err?.message || err);
      if (message.includes('登录已失效') || message.includes('账户已停用')) {
        clear();
        await read();
      } else {
        password.elements.namedItem('old').value = '';
        password.elements.namedItem('old').focus();
        status.textContent = /暂时|网络/.test(message) ? '尚未确认改密结果，请先用新密码核对登录。' : message;
      }
    } finally {
      if (current(request)) {
        confirmChange.disabled = false;
        $('[data-password-cancel]').disabled = false;
      }
    }
  });
  sheet.addEventListener('cancel', e=>{
    if (!password.hidden) {
      e.preventDefault();
      if (!confirmChange.disabled) cancelPassword();
      return;
    }
    if (options.hidden) return;
    e.preventDefault();
    optionsMode(false);
    $('[data-options]').focus();
  });
  sheet.addEventListener('close',()=>{
    if (sheet.open) return;
    clear();
    if (opener?.isConnected && !document.querySelector('dialog[open]')) opener.focus({preventScroll:true});
  });
  refresh.addEventListener('click',()=>void read());
  login.addEventListener('click',()=>{
    sheet.close();
    window.prismAccount.open(opener, 'login');
  });
  window.addEventListener('prism:account-changed',()=>{
    if (!sheet.open) return;
    clear();
    void read();
  });
  window.prismPersonal = Object.freeze({open});
})();
