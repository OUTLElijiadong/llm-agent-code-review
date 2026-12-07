'use strict';
(() => {
  const names = { agents: '我的 Agent', audit: '操作审计', profile: '个性化画像' };
  const dialog = document.createElement('dialog');
  dialog.id = 'desktop-records';
  dialog.className = 'app-sheet';
  dialog.setAttribute('aria-labelledby', 'records-heading');
  dialog.innerHTML = `<section class="library-shell">
    <header class="library-toolbar"><button type="button" data-back hidden>返回</button>
    <h2 id="records-heading" tabindex="-1"></h2><button type="button" data-close>关闭</button></header>
    <p role="status" aria-live="polite" data-status></p><div data-body></div></section>`;
  document.body.append(dialog);
  const heading = dialog.querySelector('h2');
  const status = dialog.querySelector('[data-status]');
  const body = dialog.querySelector('[data-body]');
  const back = dialog.querySelector('[data-back]');
  let origin = null,
    section = null,
    scope = null,
    selected = null,
    page = 1,
    generation = 0;
  let rows = [];
  let savingVersion = null;
  const close = dialog.querySelector('[data-close]');
  function lockEditor(version) {
    savingVersion = version;
    close.disabled = back.disabled = version !== null;
  }

  function element(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(label, onClick) {
    const control = element('button', label);
    control.type = 'button';
    control.addEventListener('click', onClick);
    return control;
  }
  function current(version) {
    return dialog.open && version === generation;
  }
  function reset(title, detail = false) {
    lockEditor(null);
    heading.textContent = title;
    heading.focus();
    back.hidden = !detail;
    body.replaceChildren();
    status.textContent = '';
    rows = [];
    dialog.setAttribute('aria-busy', 'true');
    return ++generation;
  }
  function ready() {
    dialog.removeAttribute('aria-busy');
  }
  function failed(version, error, retry) {
    if (!current(version)) return;
    ready();
    status.textContent = error instanceof Error ? error.message : String(error);
    body.replaceChildren(button('重试', retry));
  }
  function fields(pairs) {
    const dl = element('dl', undefined, 'library-fields');
    for (const [name, value] of pairs) {
      if (value === null || value === undefined || value === '') continue;
      dl.append(element('dt', name), element('dd', String(value)));
    }
    return dl;
  }
  function time(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.valueOf()) ? value : date.toLocaleString('zh-CN', { hour12: false });
  }
  function request(data) {
    return window.__TAURI__.core.invoke('workspace_records', { scope, request: data });
  }
  const agentState = (value) => ({ active: '启用', disabled: '停用' })[value] || value;
  const auditState = (value) => ({ success: '成功', failed: '失败', denied: '拒绝' })[value] || value;

  async function detail(id) {
    const row = rows.find((r) => r.id === id);
    if (!row) return;
    selected = id;
    const version = reset(section === 'agents' ? row.title : row.action, true);
    try {
      if (section === 'agents') {
        const item = await request({ view: 'agent', id });
        if (!current(version)) return;
        heading.textContent = item.title;
        agentContent(item);
      } else {
        const hero = element('section', undefined, 'prism-report-hero');
        const heroTop = element('div', undefined, 'prism-report-hero-top');
        const meta = element('div', undefined, 'prism-report-hero-meta');
        meta.append(element('h3', row.action || '操作记录'), element('small', time(row.create_time) || '—'));
        const badge = element('span', auditState(row.status), 'prism-score-pill');
        badge.dataset.tier = row.status === 'success' ? 'good' : 'risk';
        heroTop.append(meta, badge);
        hero.append(heroTop);
        body.append(
          hero,
          fields([
            ['时间', time(row.create_time)],
            ['结果', auditState(row.status)],
            ['操作人', row.actor_name],
            ['账号编号', row.actor_id],
            ['对象类型', row.target_type],
            ['对象编号', row.target_id],
            ['IP', row.ip],
          ]),
        );
        if (row.content_redacted) body.append(element('p', '原文按账号隔离'));
        else if (row.detail) body.append(element('pre', row.detail, 'library-text'));
      }
      ready();
    } catch (error) {
      failed(version, error, () => {
        rows = [row];
        void detail(id);
      });
    }
  }
  function editor(item) {
    const version = reset(item ? '编辑 Agent' : '新建 Agent', true);
    ready();
    const form = element('form', undefined, 'library-form');
    const name = element('input'), prompt = element('textarea');
    name.required = prompt.required = true;
    name.maxLength = 120; prompt.maxLength = 30000; prompt.rows = 8;
    name.value = item?.title || ''; prompt.value = item?.prompt || '';
    for (const [caption, input] of [['名称', name], ['指令',prompt]]) {
      const label = element('label', caption); label.append(input); form.append(label);
    }
    const save = element('button', '保存', 'primary');
    save.type = 'submit'; form.append(save); body.append(form); name.focus();
    let key = null, lastData = null;
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!current(version) || save.disabled || !form.reportValidity()) return;
      const title = name.value.trim(), text = prompt.value.trim();
      if (!title || !text) { status.textContent = '请输入名称和指令。'; return; }
      const signature = JSON.stringify([title,text]);
      if (signature !== lastData) { key = crypto.randomUUID(); lastData = signature; }
      lockEditor(version); save.disabled = true; name.readOnly = prompt.readOnly = true; status.textContent = '正在保存…';
      let receipt;
      try {
        receipt = await request(item ? {view:'revise_agent',id:item.id,expected:item.current_version,title,prompt:text,key} :
          {view:'create_agent',title,prompt:text,key});
      } catch (error) {
        if (current(version)) {
          lockEditor(null); status.textContent = String(error?.message || error); save.disabled = false; name.readOnly = prompt.readOnly = false;
        }
        return;
      }
      if (!current(version)) return;
      selected = receipt.id;
      await agentReadback(receipt.id);
    });
  }
  async function agentReadback(id) {
    const v = reset('Agent 详情', true);
    try {
      const item = await request({view:'agent',id});
      if (!current(v)) return;
      heading.textContent = item.title; status.textContent = '已保存并读取当前版本。';
      agentContent(item); ready();
    } catch (error) {
      failed(v,error,()=>void agentReadback(id));
      if (current(v)) status.textContent = '已收到保存回执，暂时无法读取当前版本。';
    }
  }
  function agentContent(item) {
    body.append(fields([['版本',item.current_version],['状态',agentState(item.status)],['创建',time(item.create_time)],['更新',time(item.update_time)]]),
      element('h3','指令'),element('pre',item.prompt,'library-text'));
    if (item.status === 'active') body.append(button('编辑 Agent',()=>editor(item)));
    body.append(button('历史版本',()=>void versions(item,1)));
  }
  async function versions(item, number) {
    const v = reset(item.title + ' · 历史版本',true);
    try {
      const data = await request({view:'agent_versions',id:item.id,page:number});
      if (!current(v)) return;
      for (const row of data.items) {
        const fold = element('details');
        fold.append(element('summary','v'+row.version_number+' · '+row.title),element('small',time(row.create_time)),element('pre',row.prompt,'library-text'));
        body.append(fold);
      }
      if (number>1) body.append(button('上一页',()=>void versions(item,number-1)));
      if (data.more) body.append(button('下一页',()=>void versions(item,number+1)));
      ready();
    } catch (error) { failed(v,error,()=>void versions(item,number)); }
  }
  function profile(item) {
    body.append(
      fields([
        ['技术栈', item.tech_stack],
        ['目标', item.goals],
        ['关注领域', item.focus_areas.join('、')],
        ['常用语言', item.preferred_language],
        ['经验水平', item.experience_level],
        ['兴趣', item.hobbies],
        ['自动学习', item.auto_learn ? '已开启' : '已关闭'],
        ['学习摘要', item.derived_summary],
        ['上次学习', time(item.last_learned_at)],
      ]),
    );
    window.prismPersonalActions.preferences(body, item, scope, load);
    const stats = item.derived_stats;
    if (
      stats &&
      (stats.top_focus_types.length ||
        stats.tolerated_types.length ||
        stats.top_languages.length ||
        stats.forum_posts !== null)
    ) {
      body.append(
        element('h3', '行为统计'),
        fields([
          ['最关注的问题类型', stats.top_focus_types.join('、')],
          ['相对宽容的类型', stats.tolerated_types.join('、')],
          ['常用语言', stats.top_languages.join('、')],
          ['论坛发帖数', stats.forum_posts],
        ]),
      );
    }
  }
  function listing(result) {
    rows = result.items;
    if (section === 'agents') body.append(button('新建 Agent',()=>editor(null)));
    if (section === 'audit')
      status.textContent = (result.own ? '本人记录' : '平台记录') + ' · 共 ' + result.total + ' 条';
    if (!rows.length)
      body.append(element('p', section === 'agents' ? '暂无个人 Agent。' : '暂无审计记录。'));
    const list = element('ul', undefined, 'library-list');
    let focus = null;
    for (const row of rows) {
      const li = element('li');
      const control = button(section === 'agents' ? row.title : row.action, () => void detail(row.id));
      control.className = 'library-row-button';
      const note =
        section === 'agents'
          ? 'v' + row.current_version + ' · ' + agentState(row.status)
          : time(row.create_time) + ' · ' + auditState(row.status);
      li.append(control, element('small', note));
      list.append(li);
      if (row.id === selected) focus = control;
    }
    body.append(list);
    const prev = button('上一页', () => {
      page--;
      selected = null;
      void load();
    });
    const next = button('下一页', () => {
      page++;
      selected = null;
      void load();
    });
    prev.disabled = page === 1;
    next.disabled = !result.more;
    if (result.more || page > 1) {
      const nav = element('nav', undefined, 'library-paging');
      nav.setAttribute('aria-label', '记录翻页');
      nav.append(prev, element('span', '第 ' + page + ' 页'), next);
      body.append(nav);
    }
    focus?.focus();
  }
  async function load() {
    const version = reset(names[section]);
    try {
      const who = await window.prismAccount.current();
      if (!current(version)) return;
      if (!who) {
        dialog.close();
        window.prismAccount.open(origin, 'login');
        return;
      }
      if (scope !== null && scope !== who.scope) {
        dialog.close();
        return;
      }
      scope = who.scope;
      const result = await request(
        section === 'profile' ? { view: 'profile' } : { view: section, page },
      );
      if (!current(version)) return;
      if (section === 'profile') profile(result);
      else listing(result);
      ready();
    } catch (error) {
      failed(version, error, () => void load());
    }
  }
  back.addEventListener('click', () => void load());
  dialog.addEventListener('cancel', event => { if (savingVersion === generation) event.preventDefault(); });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    ++generation;
    rows = [];
    scope = null;
    selected = null;
    section = null;
    body.replaceChildren();
    status.textContent = '';
    heading.textContent = '';
    if (!document.querySelector('dialog[open]') && origin?.isConnected) origin.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    ++generation;
    scope = null;
    rows = [];
    selected = null;
    body.replaceChildren();
    heading.textContent = '';
    status.textContent = '';
    if (dialog.open) dialog.close();
  });
  window.prismRecords = Object.freeze({
    open(view, trigger) {
      if (!Object.hasOwn(names, view) || (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]'))) return;
      origin = trigger;
      section = view;
      page = 1;
      selected = null;
      scope = null;
      dialog.showModal();
      void load();
    },
  });
})();
