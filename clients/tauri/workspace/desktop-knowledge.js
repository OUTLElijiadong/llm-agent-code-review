(() => {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-sheet'; dialog.id = 'knowledge-sheet';
  dialog.setAttribute('aria-label', '个人知识库');
  dialog.innerHTML = `
    <header class="app-sheet-header"><h2>个人知识库</h2><button type="button" data-k="close" autofocus>关闭</button></header>
    <div class="app-sheet-body">
      <p role="status" data-k="status"></p>
      <button type="button" data-k="login" hidden>登录账户</button>
      <section data-k="list"><p data-k="counts"></p>
        <div class="knowledge-actions">
          <button type="button" data-k="add">添加文档</button>
          <button type="button" data-k="search">检索</button>
          <button type="button" data-k="options">列表选项</button>
        </div><ul class="activity-list" data-k="items"></ul>
        <div class="knowledge-actions"><button type="button" data-k="prev">上一页</button>
          <span data-k="position"></span><button type="button" data-k="next">下一页</button></div>
      </section>
      <form data-k="editor" hidden><label>标题<input name="title" required></label>
        <label>正文<textarea name="content" required rows="8"></textarea></label>
        <div class="knowledge-actions"><button type="button" data-back>取消</button><button>保存文档</button></div></form>
      <section data-k="find" hidden><form data-k="query"><label>检索内容<input name="term" required></label>
        <button>查找</button></form><div data-k="hits"></div><button type="button" data-back>返回列表</button></section>
      <section data-k="settings" hidden><label>文档来源<select data-k="filter"></select></label>
        <div class="knowledge-actions"><button type="button" data-k="apply">应用筛选</button>
        <button type="button" data-k="refresh">刷新</button><button type="button" data-k="sync">从平台同步</button>
        <button type="button" data-back>取消</button></div></section>
      <section data-k="confirm" hidden><p data-k="question"></p><div class="knowledge-actions">
        <button type="button" data-back>取消</button><button type="button" data-k="confirm-write">确认</button></div></section>
    </div>`;
  document.body.append(dialog);
  const $ = name=>dialog.querySelector('[data-k="'+name+'"]');
  const sources = {'':'全部来源',upload:'手动上传',manual:'小菱笔记',preference:'小菱偏好',code:'项目代码',
    issue:'审查问题',forum:'论坛',feedback:'反馈',ticket:'工单'};
  for (const [key,label] of Object.entries(sources)) $('filter').add(new Option(label,key));
  const text = (tag,value)=>{ const el=document.createElement(tag); el.textContent=value; return el; };
  const pending = new Set();
  let generation=0, sheetEpoch=0, scope=null, page=1, pages=0, source='', mode='list', target, opener, returnTo;
  const current = g=>dialog.open && g===generation;
  function show(next) {
    mode=next;
    for (const k of ['list','editor','find','settings','confirm']) $(k).hidden = k!==next || !scope;
    $('login').hidden = Boolean(scope);
  }
  function clear() {
    generation++; sheetEpoch++; scope=null; page=1; pages=0; source=''; target=null; returnTo=null;
    $('items').replaceChildren(); $('hits').replaceChildren(); $('editor').reset(); $('query').reset();
    for (const k of ['status','counts','question','position']) $(k).textContent='';
    $('filter').value=''; show('list');
  }
  async function call(request, g) {
    const bound=scope;
    if (!bound || !current(g)) throw Error('账户已变化。');
    const value=await window.__TAURI__.core.invoke('workspace_knowledge',{scope:bound,request});
    const identity=await window.prismAccount.current();
    if (!current(g) || scope!==bound || identity?.scope!==bound) throw Error('账户已变化。');
    return value;
  }
  async function fail(error,g) {
    if (!current(g)) return;
    const message=String(error?.message||error);
    if (/登录已失效|账户已停用|账户已变化|没有此操作的权限/.test(message)) {
      clear();
      await window.prismAccount.current().catch(()=>null);
    }
    if (dialog.open && (current(g) || scope===null)) $('status').textContent=message;
  }
  async function load(notice='') {
    const g=++generation; show('list'); $('status').textContent=notice || '正在读取文档…';
    $('prev').disabled = true; $('next').disabled = true;
    try {
      const identity=await window.prismAccount.current();
      if (!current(g)) return;
      if (!identity) { clear(); $('status').textContent='登录后可查看个人知识库。'; return; }
      scope=identity.scope; show('list');
      const [docs,stats]=await Promise.allSettled([call({action:'list',page,source},g), call({action:'stats'},g)]);
      if (!current(g)) return;
      if (docs.status==='rejected') throw docs.reason;
      if (stats.status==='rejected' && /失效|停用|账户已变化/.test(String(stats.reason))) throw stats.reason;
      const result=docs.value;
      pages=result.pages;
      if (!result.items.length && page>1) { page=Math.max(1,Math.min(page-1,pages)); return load(notice); }
      $('items').replaceChildren();
      for(const doc of result.items) {
        const item=document.createElement('li');
        const name=text('p',doc.title);
        const remove=text('button','删除');
        remove.type='button';
        remove.setAttribute('aria-label','删除 '+doc.title);
        remove.addEventListener('click',()=>confirm({action:'remove',id:doc.id},'删除「'+doc.title+'」？',remove));
        item.append(name,remove,text('small',(sources[doc.source_type]||doc.source_type)+' · '+doc.char_count+' 字 · '+doc.chunk_count+' 个切片'));
        $('items').append(item);
      }
      $('counts').textContent=stats.status==='fulfilled' ?
        '共 '+stats.value.doc_total+' 篇 · '+stats.value.chunk_total+' 个切片 · '+(stats.value.remote_embedding?'语义向量':'本地检索') : '统计暂未读到';
      $('position').textContent='第 '+page+' 页，共 '+result.total+' 篇';
      $('prev').disabled=page<=1; $('next').disabled=page>=pages;
      $('status').textContent=notice || (result.items.length?'':'暂无符合条件的文档。');
    } catch(err) { if(current(g)) $('items').replaceChildren(); await fail(err,g); }
  }
  function enter(next,button) {
    generation++;
    returnTo=button; show(next); $('status').textContent='';
    const first=$(next).querySelector('input,select,button'); first?.focus();
  }
  function back() {
    const restore=returnTo;
    generation++; target=null; $('status').textContent=''; $('editor').reset(); $('query').reset();
    $('hits').replaceChildren(); $('question').textContent=''; show('list');
    (restore?.isConnected && !restore.closest('[hidden]')?restore:$('options')).focus();
    // A request cancelled while this sheet changed mode may not have populated the list.
    if ($('prev').disabled && $('next').disabled && !$('position').textContent) void load();
  }
  function confirm(request,label,button) {
    target=request; $('question').textContent=label; enter('confirm',button);
  }
  async function mutate(request) {
    if(!scope)return;
    if (pending.has(scope)) { $('status').textContent='已有一次提交正在处理。'; return; }
    const bound=scope; const g=++generation; pending.add(bound);
    const startedIn=mode, initialSheet=sheetEpoch;
    dialog.dataset.busy='true'; $('status').textContent='正在提交…';
    try {
      const result=await call(request,g);
      if(!current(g))return;
      const notice=request.action==='add'?'已保存，共 '+result.chunk_count+' 个切片。':
        request.action==='remove'?'文档已删除。':'已同步 '+result.total+' 条。';
      if(request.action!=='remove'){page=1;source='';}
      $('editor').reset(); target=null; await load(notice);
      if (dialog.open && scope===bound && mode==='list') $('add').focus();
    } catch(err) {
      if(!current(g))return;
      const msg=String(err?.message||err);
      if(/暂时|网络|稍后/.test(msg) && request.action==='add'){
        $('editor').reset(); page=1; source='';
        await load('提交结果尚未确认，请先核对文档列表。');
      } else { await fail(err,g); }
    } finally {
      pending.delete(bound);
      if (sheetEpoch!==initialSheet && dialog.open && scope===bound && mode==='list') void load();
      if (scope===bound || !scope) delete dialog.dataset.busy;
      if (scope===bound && mode===startedIn && current(g)) $(mode)?.querySelector('button')?.focus();
    }
  }
  $('close').onclick=()=>dialog.close();
  $('login').onclick=()=>{dialog.close();window.prismAccount.open(opener,'login');};
  $('add').onclick=()=>enter('editor',$('add'));
  $('search').onclick=()=>enter('find',$('search'));
  $('options').onclick=()=>{ $('filter').value=source; enter('settings',$('options')); };
  for (const button of dialog.querySelectorAll('[data-back]')) button.onclick=()=>{if(!pending.has(scope))back();};
  $('prev').onclick=()=>{if(page>1){page--;void load();}};
  $('next').onclick=()=>{if(page<pages){page++;void load();}};
  $('apply').onclick=()=>{source=$('filter').value;page=1;void load();$('options').focus();};
  $('refresh').onclick=()=>{void load();$('options').focus();};
  $('sync').onclick=()=>confirm({action:'sync'},'将本账户可访问的平台内容同步到个人知识库？',$('options'));
  $('confirm-write').onclick=()=>{if(target)void mutate(target);};
  $('editor').onsubmit=e=>{
    e.preventDefault();
    const title=$('editor').elements.namedItem('title').value, content=$('editor').elements.namedItem('content').value;
    void mutate({action:'add',title,content});
  };
  $('query').onsubmit=async e=>{
    e.preventDefault();
    const g=++generation;
    $('hits').replaceChildren(); $('status').textContent='正在检索…';
    try {
      const rows=await call({action:'search',query:$('query').elements.term.value},g);
      if(!current(g))return;
      for(const hit of rows){
        const group=document.createElement('article');
        group.append(text('h3',hit.title),text('small',(sources[hit.source_type]||hit.source_type)+' · 相似度 '+hit.score.toFixed(3)),text('p',hit.content));
        $('hits').append(group);
      }
      $('status').textContent=rows.length?'找到 '+rows.length+' 个相关片段。':'未找到相关片段。';
    } catch(err) {await fail(err,g);}
  };
  dialog.addEventListener('cancel',e=>{if(mode!=='list'){e.preventDefault();if(!pending.has(scope))back();}});
  dialog.addEventListener('close',()=>{if(!dialog.open){clear();if(opener?.isConnected && !document.querySelector('dialog[open]'))opener.focus();}});
  window.addEventListener('prism:account-changed',()=>{clear();if(dialog.open)void load();});
  window.prismKnowledge=Object.freeze({open(trigger){clear();opener=trigger;if(!dialog.open)dialog.showModal();void load();}});
})();
