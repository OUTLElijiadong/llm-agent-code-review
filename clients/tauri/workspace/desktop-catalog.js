'use strict';
(() => {
  const sheet = document.createElement('dialog');
  sheet.className = 'app-sheet';
  sheet.id = 'shared-catalog';
  sheet.setAttribute('aria-labelledby', 'catalog-title');
  sheet.innerHTML = `<div class="library-shell">
    <header class="library-toolbar"><button type="button" data-back>返回</button><h2 id="catalog-title" tabindex="-1">共享 Agent 与 Skill</h2><button type="button" data-close autofocus>关闭</button></header>
    <p data-status role="status" aria-live="polite"></p><div data-content class="catalog-content"></div></div>`;
  document.body.append(sheet);
  const content = sheet.querySelector('[data-content]');
  const title = sheet.querySelector('h2');
  const status = sheet.querySelector('[data-status]');
  const back = sheet.querySelector('[data-back]');
  const sources = {exchange:'开源 Agent', enterprise:'企业共享 Agent 与 Skill', personal:'公开个人 Agent'};
  let generation = 0, origin, scope, source = 'exchange', cursor, previous = [], view, catalogKeyword = '', kindFilter = '';
  const el = (tag, label) => {
    const node = document.createElement(tag);
    if (label !== undefined) node.textContent = label;
    return node;
  };
  function button(label, click) {
    const control = el('button', label);
    control.type = 'button';
    control.addEventListener('click', click);
    return control;
  }
  function renderModeTabs(activeKey) {
    const seg = el('div');
    seg.className = 'prism-segmented';
    seg.setAttribute('role', 'tablist');
    for (const [key, labelText] of [...Object.entries(sources), ['installed', '我已安装']]) {
      const b = button(labelText, () => {
        cursor = null;
        previous = [];
        if (key === 'installed') {
          void installed();
        } else {
          source = key;
          void list();
        }
      });
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(activeKey === key));
      seg.append(b);
    }
    return seg;
  }
  function reset(screen, heading) {
    ++generation;
    view = screen;
    content.replaceChildren();
    status.textContent = '';
    sheet.removeAttribute('aria-busy');
    title.textContent = heading;
    back.hidden = screen === 'sources';
    return generation;
  }
  const current = n => sheet.open && n === generation;
  function choose() {
    reset('sources','共享 Agent 与 Skill');
    const choices = el('div');
    choices.className = 'library-grid';
    for (const [key, name] of Object.entries(sources)) choices.append(button(name, () => {
      source = key;
      cursor = null;
      previous = [];
      void list();
    }));
    choices.append(button('我安装的 Agent', () => {
      cursor = null;
      previous = [];
      void installed();
    }));
    content.append(choices);
  }
  async function request(gate, args, render, retry) {
    status.textContent = '正在读取…';
    sheet.setAttribute('aria-busy','true');
    try {
      const reply = await window.__TAURI__.core.invoke('workspace_shared_catalog',{scope, request:args});
      if (!current(gate)) return;
      status.textContent = '';
      render(reply);
    } catch (error) {
      if (!current(gate)) return;
      const note = error instanceof Error ? error.message : String(error);
      status.textContent = note;
      if (note === '账户登录已失效，请重新登录。') {
        void window.prismAccount.current().catch(() => {});
      } else {
        content.append(button('重试',retry));
      }
    } finally {
      if (current(gate)) sheet.removeAttribute('aria-busy');
    }
  }
  async function list(focusId) {
    const gate = reset('list',sources[source]);
    await request(gate,{action:'list', source, cursor}, page => {
      const topControls = el('div');
      topControls.className = 'prism-quick-bar';
      topControls.append(renderModeTabs(source));
      const filterRow = el('div');
      filterRow.className = 'prism-quick-bar';
      const searchIn = el('input');
      searchIn.type = 'search';
      searchIn.placeholder = '按名称筛选 Agent / Skill…';
      searchIn.setAttribute('aria-label', '按名称筛选共享资产');
      searchIn.value = catalogKeyword;
      const kindGroup = el('div');
      kindGroup.className = 'prism-quick-pills';
      const items = el('div');
      items.className = 'prism-catalog-grid';
      const paintFiltered = () => {
        items.replaceChildren();
        const kw = catalogKeyword.trim().toLowerCase();
        const visible = page.items.filter(entry =>
          (!kindFilter || entry.kind === kindFilter) && (!kw || String(entry.title || '').toLowerCase().includes(kw))
        );
        if (!visible.length) {
          items.append(el('p', page.items.length ? '当前筛选条件无匹配资产。' : '暂无已公开的资产。'));
          return;
        }
        for (const entry of visible) {
          const card = button('', () => void detail(entry));
          card.className = 'prism-catalog-card';
          const cHead = el('div');
          cHead.className = 'prism-catalog-card-head';
          cHead.append(el('strong', entry.title), el('span', entry.kind === 'skill' ? 'Skill' : 'Agent'));
          card.append(cHead, el('small', `版本 v${entry.version}${entry.description ? ' · ' + entry.description.slice(0, 48) : ''}`));
          items.append(card);
          if (focusId === entry.id) queueMicrotask(() => { if (current(gate)) card.focus(); });
        }
      };
      for (const [kVal, kLab] of [['', '全部'], ['agent', 'Agent'], ['skill', 'Skill']]) {
        const kp = button(kLab, () => { kindFilter = kVal; for (const btnNode of kindGroup.children) btnNode.setAttribute('aria-pressed', String(btnNode.dataset.kind === kindFilter)); paintFiltered(); });
        kp.dataset.kind = kVal;
        kp.className = 'prism-quick-pill';
        kp.setAttribute('aria-pressed', String(kindFilter === kVal));
        kindGroup.append(kp);
      }
      searchIn.addEventListener('input', () => { catalogKeyword = searchIn.value; paintFiltered(); });
      filterRow.append(searchIn, kindGroup);
      paintFiltered();
      content.append(topControls, filterRow, items);
      const nav = el('nav');
      nav.className = 'library-paging';
      nav.setAttribute('aria-label','共享目录分页');
      if (previous.length) nav.append(button('上一页',()=>{cursor=previous.pop(); void list();}));
      if (page.next) nav.append(button('下一页',()=>{previous.push(cursor); cursor=page.next; void list();}));
      if (nav.childElementCount) content.append(nav);
    },()=>void list(focusId));
  }
  async function change(action, item) {
    const gate = reset('installed', '我安装的 Agent');
    const args = {action, id:item.id};
    if (action === 'install' || action === 'bind') {
      args.version_id = item.version_id;
      args.digest = item.digest;
    }
    await request(gate, args, () => {
      cursor = null;
      previous = [];
      void installed();
    }, () => void installed());
    if (current(gate) && status.textContent) {
      const retry = content.querySelector('button');
      if (retry) retry.textContent = '重新读取安装状态';
    }
  }

  async function installed() {
    const gate = reset('installed', '我安装的 Agent');
    await request(gate, {action:'installations', cursor}, page => {
      content.append(renderModeTabs('installed'));
      const listEl = el('div');
      listEl.className = 'prism-catalog-grid';
      if (!page.items.length) listEl.append(el('p', '当前账号尚未安装共享 Agent。'));
      for (const entry of page.items) {
        const row = el('article');
        row.className = 'prism-catalog-card';
        if (entry.available) {
          const cardHead = el('div');
          cardHead.className = 'prism-catalog-card-head';
          cardHead.append(el('strong', entry.title), el('span', entry.bound_to_xiaoling ? '已绑定小菱' : '未绑定'));
          row.append(cardHead, el('small', 'v' + entry.version));
          const cardActs = el('div');
          cardActs.className = 'prism-detail-quick-actions';
          cardActs.append(button(entry.bound_to_xiaoling ? '解除绑定' : '绑定到我的小菱',
            () => void change(entry.bound_to_xiaoling ? 'unbind' : 'bind', entry)));
          cardActs.append(button('移除安装', () => void change('uninstall', entry)));
          row.append(cardActs);
        } else {
          row.append(el('strong', '已失效的共享 Agent'), el('small', '发布编号 ' + entry.id + ' · 当前无法绑定'), button('移除安装', () => void change('uninstall', entry)));
        }
        listEl.append(row);
      }
      content.append(listEl);
      const nav = el('nav');
      nav.className = 'library-paging';
      nav.setAttribute('aria-label', '已安装目录分页');
      if (previous.length) nav.append(button('上一页', () => {cursor = previous.pop(); void installed();}));
      if (page.next) nav.append(button('下一页', () => {previous.push(cursor); cursor = page.next; void installed();}));
      if (nav.childElementCount) content.append(nav);
    }, () => void installed());
  }
  let detailId = null;
  async function detail(selected) {
    const gate = reset('detail','版本详情');
    detailId = selected.id;
    await request(gate,{action:'detail', source, cursor, id:selected.id, version:selected.version, digest:selected.digest}, entry => {
      title.textContent = entry.title;
      const facts = el('dl');
      facts.className = 'library-fields';
      for (const [label,value] of [['类型',entry.kind === 'skill'?'Skill':'Agent'], ['来源',sources[source]],
        ['版本',String(entry.version)], ['协议',entry.license], ['署名',entry.attribution]]) {
        if (value) facts.append(el('dt',label),el('dd',value));
      }
      content.append(facts);
      if (entry.digest) {
        const secDetails = el('details');
        secDetails.className = 'library-reply';
        secDetails.append(el('summary', '安全校验信息 (SHA-256)'));
        const hashRow = el('div');
        hashRow.className = 'prism-detail-quick-actions';
        hashRow.append(el('code', entry.digest));
        if (window.prismUX?.copyButton) hashRow.append(window.prismUX.copyButton(entry.digest, '复制摘要'));
        secDetails.append(hashRow);
        content.append(secDetails);
      }
      if (entry.description) {
        const description = el('p',entry.description);
        description.className = 'catalog-description';
        content.append(el('h3','公开说明'),description);
      }
      if (source === 'exchange' && entry.version_id && entry.digest) {
        content.append(button('安装到我的账号', () => void change('install', entry)));
      }
      title.focus({preventScroll:true});
    },()=>void detail(selected));
  }
  back.addEventListener('click',()=>{
    if (view === 'detail') void list(detailId);
    else choose();
  });
  sheet.querySelector('[data-close]').addEventListener('click',()=>sheet.close());
  sheet.addEventListener('close',()=>{
    if (sheet.open) return;
    ++generation; scope=null; cursor=null; source=null; detailId=null; previous=[];
    content.replaceChildren(); status.textContent='';
    if (!document.querySelector('dialog[open]') && origin?.isConnected) origin.focus();
  });
  window.addEventListener('prism:account-changed',()=>{
    ++generation;
    scope = null;
    if (sheet.open) { content.replaceChildren(); sheet.close(); }
  });
  async function open(trigger, retry = false) {
    if (sheet.open && !retry) return;
    const otherModal = () => Array.from(document.querySelectorAll('dialog[open]')).some(dialog => dialog !== sheet && (!window.prismPageHost || window.prismPageHost.isModal(dialog)));
    if (otherModal()) return;
    origin = trigger;
    const gate = ++generation;
    try {
      const who = await window.prismAccount.current();
      if (gate !== generation || otherModal()) return;
      if (!who) {
        if (sheet.open) sheet.close();
        window.prismAccount.open(trigger, 'login');
        return;
      }
      scope = who.scope;
      if (!sheet.open) sheet.showModal();
      source = 'exchange';
      cursor = null;
      previous = [];
      void list();
    } catch (error) {
      if (gate !== generation || otherModal()) return;
      if (!sheet.open) sheet.showModal();
      reset('sources', '共享 Agent 与 Skill');
      status.textContent = error instanceof Error ? error.message : String(error);
      content.append(button('重试', () => void open(trigger, true)));
    }
  }
  window.prismCatalog = Object.freeze({open});
})();
