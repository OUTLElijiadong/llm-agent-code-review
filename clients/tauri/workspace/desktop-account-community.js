(() => {
  'use strict';
  const sections = { chat: '企业聊天', forum: '企业论坛', announcement: '企业公告', assets:'企业 Agent 与 Skill' };
  const make = (tag, text, cls) => {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (cls) element.className = cls;
    return element;
  };
  const action = (label, fn) => {
    const control = make('button', label);
    control.type = 'button';
    control.addEventListener('click', fn);
    return control;
  };
  const dialog = make('dialog');
  dialog.className = 'desktop-enterprises';
  dialog.setAttribute('aria-labelledby', 'account-community-title');
  const frame = make('div');
  frame.className = 'dialog-content';
  const header = make('header');
  header.className = 'desktop-account-heading';
  const title = make('h2');
  title.id = 'account-community-title';
  title.tabIndex = -1;
  header.append(title, action('关闭', () => dialog.close()));
  const toolbar = make('div'), body = make('div'), status = make('p');
  toolbar.className = 'enterprise-native-tools';
  body.className = 'enterprise-native-list';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  frame.append(header, toolbar, status, body);
  dialog.append(frame);
  document.body.append(dialog);

  const pending = new Map();
  const idPattern = /^[1-9][0-9]{0,18}$/;
  let context, epoch = 0, opening = 0, trigger;
  function active(turn) { return dialog.open && turn === epoch && Boolean(context); }
  function begin(heading, back) {
    ++epoch;
    title.textContent = heading + ' · ' + context.companyName;
    title.focus();
    status.textContent = '';
    toolbar.replaceChildren();
    body.replaceChildren();
    if (back) toolbar.append(action('返回', back));
    return epoch;
  }
  function invoke(operation) {
    return window.__TAURI__.core.invoke('workspace_account_community', {
      scope: context.scope, request: { enterprise: context.enterprise, operation },
    });
  }
  function message(error) { return typeof error === 'string' ? error : '无法连接企业服务，请重试。'; }
  function row(name, detail, click) {
    const node = click ? action('',click) : make('article');
    node.className = 'enterprise-native-row';
    node.append(make('strong',name));
    if (detail) node.append(make('small',detail));
    return node;
  }
  function bodyText(text) {
    const p = make('p', text);
    p.className = 'community-prewrap';
    return p;
  }
  async function readPage(heading, back, operation, draw) {
    const turn = begin(heading,back);
    status.textContent = '正在读取…';
    try {
      const result = await invoke(operation);
      if (!active(turn)) return;
      status.textContent = '';
      draw(result);
    } catch (error) {
      if (!active(turn)) return;
      status.textContent = message(error);
      toolbar.append(action('重试',() => readPage(heading,back,operation,draw)));
    }
  }
  function more(rows, label, page) {
    if (rows.length === 30) toolbar.append(action(label,() => page(rows[rows.length-1].id)));
  }
  function roomLabel(room) {
    if (!room || typeof room !== 'object') return '会话';
    if (room.kind === 'company') return '公司群';
    if (room.kind === 'group') return '小组群 ' + (room.group_id ?? '');
    const peer = room.participant_low_id === context.person ? room.participant_high_id : room.participant_low_id;
    return peer != null ? ('私聊 · 成员 ' + peer) : '会话';
  }
  const asArray = (raw) => (Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw?.companies) ? raw.companies : [])));
  function rooms() {
    return readPage('企业聊天',null,{action:'rooms'}, raw => {
      const rows = asArray(raw);
      toolbar.append(action('打开公司群',() => openRoom({action:'open_company'},rooms)),
        action('选择小组群',groups),action('选择私聊成员',() => directory(0)),action('刷新',rooms));
      if (!rows.length) status.textContent = '暂无会话。';
      for (const item of rows) body.append(row(roomLabel(item),item.last_message_preview,() => messages(item)));
    });
  }
  function openRoom(operation,back) {
    return readPage('打开会话',back,operation,room => messages(room));
  }
  function groups() {
    return readPage('选择小组',rooms,{action:'groups'}, raw => {
      const rows = asArray(raw);
      if (!rows.length) status.textContent = '暂无可用小组。';
      for (const item of rows) body.append(row(item.name,item.my_role,() => openRoom({action:'open_group',group:item.id},groups)));
    });
  }
  function directory(offset) {
    return readPage('选择私聊成员',rooms,{action:'directory',offset}, raw => {
      const rows = asArray(raw);
      for (const item of rows.filter(item => item.user_id !== context.person)) {
        body.append(row(item.display_name || '成员 '+item.user_id,null,() => openRoom({action:'open_direct',member:item.user_id},() => directory(offset))));
      }
      if (!body.childElementCount) status.textContent = '本页没有其他成员。';
      if (offset > 0) toolbar.append(action('上一页',() => directory(Math.max(0,offset-30))));
      if (rows.length === 30) toolbar.append(action('下一页',() => directory(offset+30)));
    });
  }
  function messages(room,before = null) {
    return readPage(roomLabel(room),rooms,{action:'messages',room:room.id,before}, raw => {
      const rows = asArray(raw);
      toolbar.append(action('发消息',() => compose('send',room.id,() => messages(room),roomLabel(room),null,room)),action('最新消息',() => messages(room)));
      if (!rows.length) status.textContent = '暂无消息。';
      for (const item of rows) {
        const author = item.sender_type === 'assistant' ? '小菱' : item.sender_id === context.person ? '我' : '成员 ' + item.sender_id;
        body.append(row(author + ' · ' + (item.create_time || ''),null),bodyText(item.content));
        if (item.sender_id === context.person && item.sender_type === 'human' && item.content.includes('@小菱') && item.client_message_id) {
          body.append(action('查看小菱请求',() => assistant(room,item)));
        }
      }
      if (rows.length === 30) toolbar.append(action('更早消息',() => messages(room,rows[0].id)));
    });
  }
  const runLabels = {queued:'排队中',running:'正在回复',completed:'已完成',failed:'失败',
    cancelled:'已停止',incomplete:'未完成',waiting_approval:'等待审批',waiting_input:'等待补充',
    awaiting_clarification:'等待澄清',awaiting_reconciliation:'等待计费核对',retryable:'运行中断',
    max_rounds_exceeded:'已达到轮次上限',suppressed:'已结束',charged_without_output:'已计费，尚无回复',output_ready:'正在保存回复'};
  async function assistant(room, source) {
    const turn = begin('企业小菱 · ' + roomLabel(room),() => messages(room));
    const origin = {room:room.id,source:source.id,key:source.client_message_id};
    const controls = make('div'), result = make('div');
    body.append(bodyText(source.content), result, controls);
    async function check() {
      if (!active(turn)) return;
      controls.replaceChildren();
      status.textContent = '正在查询这条消息的小菱请求…';
      try {
        const run = await invoke({action:'assistant_receipt',...origin});
        if (!active(turn)) return;
        if (run.status !== 'not_started') {
          status.textContent = '小菱 · ' + (runLabels[run.status] || run.status);
          result.replaceChildren(...(run.message ? [bodyText(run.message.content)] : []));
          if (['queued','running','output_ready'].includes(run.status)) {
            setTimeout(() => { if (active(turn)) void check(); }, 2500);
          } else controls.append(action('刷新状态',check));
          return;
        }
        const billing = await invoke({action:'assistant_billing',room:room.id});
        if (!active(turn)) return;
        if (!billing.enabled || billing.status === 'default_group_required') {
          status.textContent = billing.status === 'default_group_required' ? '请联系企业管理员设置默认计费小组。' : '该会话的小菱暂不可用。';
          controls.append(action('重新查询',check));
          return;
        }
        const label = billing.status === 'group' ? billing.group_name : '未分组';
        status.textContent = '消息已发送。使用企业积分，预计计费归属为' + label + '。';
        const confirm = action('确认使用企业积分并请求回复',async () => {
          if (confirm.disabled || !active(turn)) return;
          confirm.disabled = true;
          status.textContent = '正在提交小菱请求…';
          try {
            await invoke({action:'start_assistant',...origin,billing_group:billing.group_id});
            if (active(turn)) await check();
          } catch (error) { failed(error); }
        });
        controls.append(confirm);
      } catch (error) { failed(error); }
    }
    function failed(error) {
      if (!active(turn)) return;
      status.textContent = '原消息已发送。' + message(error);
      controls.replaceChildren(action('查询原消息的请求',check));
    }
    await check();
  }

  function stories(kind,before = null) {
    const forum = kind === 'forum', heading = sections[kind];
    return readPage(heading,before ? () => stories(kind) : null,{action:forum?'posts':'announcements',before}, raw => {
      const rows = asArray(raw);
      if (forum || context.admin) {
        const label = forum?'发帖':'发布公告';
        toolbar.append(action(label,() => compose(forum?'publish_post':'publish_announcement',null,() => stories(kind),heading)));
      }
      toolbar.append(action('刷新',() => stories(kind)));
      if (!rows.length) status.textContent = forum ? '暂无帖子。' : '暂无公告。';
      for (const item of rows) {
        if (forum) {
          const card = make('article');
          card.className = 'prism-forum-card is-enterprise-card';
          const meta = make('div');
          meta.className = 'prism-forum-card-meta';
          meta.append(make('span', '企业讨论', 'prism-forum-cat-badge is-cat-tech'),
            make('span', '成员 ' + item.author_id, 'prism-forum-author'),
            make('span', String(item.create_time || ''), 'prism-forum-time'));
          const titleBtn = action(item.title, () => thread(item.id));
          titleBtn.className = 'library-row-button prism-forum-card-title';
          const foot = make('div');
          foot.className = 'prism-forum-card-foot';
          foot.append(make('span', '点击进入帖子与回复 →', 'prism-forum-enter'));
          card.append(meta, titleBtn, foot);
          body.append(card);
        } else {
          body.append(row(item.title,'成员 '+item.author_id+' · '+item.create_time),bodyText(item.content));
          if(context.admin) {
            body.append(action('编辑公告',()=>compose('edit_announcement',item.id,()=>stories(kind),item.title,item)),
              action('删除公告',()=>removeAnnouncement(item,()=>stories(kind))));
          }
        }
      }
      more(rows,'更早记录',next => stories(kind,next));
    });
  }
  function thread(post,after=null) {
    return readPage('帖子与回复',() => stories('forum'),{action:'replies',post,after}, data => {
      const article = make('article');
      article.className = 'prism-forum-article';
      const head = make('div');
      head.className = 'prism-forum-article-head';
      head.append(make('span', '企业讨论', 'prism-forum-cat-badge is-cat-tech'),
        make('span', '成员 ' + data.post.author_id, 'prism-forum-author'),
        make('span', String(data.post.create_time || ''), 'prism-forum-time'));
      const heading = make('h3', data.post.title);
      heading.className = 'library-detail-title prism-forum-article-title';
      const contentBox = bodyText(data.post.content);
      contentBox.className = 'community-prewrap prism-forum-para';
      article.append(head, heading, contentBox);
      body.append(article);

      toolbar.append(action('回复帖子',() => compose('reply',post,() => thread(post),data.post.title)));
      if (after) toolbar.append(action('从头看回复',() => thread(post)));
      const repliesBox = make('section');
      repliesBox.className = 'prism-forum-replies';
      const repHead = make('h4', `全部回复（${data.replies.length}）`);
      repliesBox.append(repHead);
      if (!data.replies.length) repliesBox.append(make('p','本页暂无回复。'));
      data.replies.forEach((item, idx) => {
        const rep = make('article');
        rep.className = 'library-reply prism-forum-reply-card';
        const rHead = make('div');
        rHead.className = 'prism-forum-reply-head';
        rHead.append(make('span', `#${idx + 1}`, 'prism-forum-floor'),
          make('strong', '成员 ' + item.author_id),
          make('span', String(item.create_time || ''), 'prism-forum-time'));
        const rText = bodyText(item.content);
        rText.className = 'community-prewrap prism-forum-para';
        rep.append(rHead, rText);
        repliesBox.append(rep);
      });
      body.append(repliesBox);
      if (data.replies.length === 100) toolbar.append(action('后续回复',() => thread(post,data.replies.at(-1).id)));
    });
  }
  async function pendingId(action, target, heading, text, ctx) {
    const seed = JSON.stringify([ctx.person,ctx.enterprise,action,target,heading,text]);
    const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(seed));
    const slot = 'prism:community:' + Array.from(new Uint8Array(hash),n => n.toString(16).padStart(2,'0')).join('');
    let key = pending.get(slot);
    try { key ||= sessionStorage.getItem(slot); } catch {}
    if (!key) key = crypto.randomUUID();
    pending.set(slot,key);
    try { sessionStorage.setItem(slot,key); } catch {}
    return {slot,key};
  }
  function forget(slot) {
    pending.delete(slot);
    try { sessionStorage.removeItem(slot); } catch {}
  }
  function inputLabel(text,control) {
    const label=make('label');
    label.append(make('span',text),control);
    return label;
  }
  function removeAnnouncement(item, back) {
    const turn=begin('删除公告',back);
    body.append(make('h3',item.title),bodyText(item.content));
    const confirm=action('确认删除',async()=>{
      if (!active(turn)||confirm.disabled) return;
      confirm.disabled=true;
      try {
        await invoke({action:'delete_announcement',target:item.id});
        if(active(turn)) await back();
      } catch(error){if(active(turn))status.textContent=message(error);}
      finally{if(active(turn))confirm.disabled=false;}
    });
    body.append(confirm);confirm.focus();
  }
  function compose(operation,target,back,destination,existing=null,room=null) {
    const names={send:'发送消息',reply:'发布回复',publish_post:'发布帖子',publish_announcement:'发布公告',edit_announcement:'修改公告'};
    const turn=begin(names[operation],back);
    const ctx=context, form=make('form'), heading=make('input'), entry=make('textarea');
    const named=['publish_post','publish_announcement','edit_announcement'].includes(operation);
    if (named) {
      heading.required=true;
      heading.maxLength=200;heading.value=existing?.title || '';
      form.append(inputLabel('标题',heading));
    }
    entry.required=true;
    entry.rows=6;entry.value=existing?.content || '';
    entry.maxLength=operation==='send'?10000:20000;
    form.append(make('p','发送至 '+ctx.companyName+' · '+destination),inputLabel('正文',entry));
    if (room) {
      const choices = make('div');
      choices.hidden = true;
      choices.setAttribute('role','group');
      choices.setAttribute('aria-label','提及对象');
      const choose = name => {
        const start = entry.selectionStart || 0;
        const from = start > 0 && entry.value[start-1] === '@' ? start-1 : start;
        entry.setRangeText('@'+name+' ',from,entry.selectionEnd,'end');
        choices.hidden = true;
        entry.focus();
      };
      let choiceRevision = 0;
      async function showChoices(offset=0) {
        const revision = ++choiceRevision;
        choices.hidden = false;
        choices.replaceChildren(action('小菱',() => choose('小菱')));
        if (room.kind === 'direct') {
          const peer = room.participant_low_id === ctx.person ? room.participant_high_id : room.participant_low_id;
          if (peer) choices.append(action('成员 '+peer,() => choose('成员 '+peer)));
          return;
        }
        try {
          const people = await invoke(room.kind === 'group' ? {action:'group_members',group:room.group_id} : {action:'directory',offset});
          if (!active(turn) || choices.hidden || revision !== choiceRevision) return;
          for (const person of people.filter(person => person.user_id !== ctx.person)) {
            const name = person.display_name || '成员 '+person.user_id;
            choices.append(action(name,() => choose(name)));
          }
          if (room.kind === 'company' && people.length === 30) choices.append(action('更多成员',() => showChoices(offset+30)));
        } catch (error) { if (active(turn)) status.textContent=message(error); }
      }
      const mention = action('@ 提及',() => choices.hidden ? showChoices() : (choices.hidden=true));
      form.append(mention,choices);
      entry.addEventListener('input',() => {
        if (entry.value.slice(0,entry.selectionStart).endsWith('@')) void showChoices();
        else choices.hidden = true;
      });
      entry.addEventListener('keydown',event => {
        if (event.key === 'Escape' && !choices.hidden) {
          event.preventDefault(); event.stopPropagation(); choices.hidden=true;
        }
        if (!event.isComposing && !event.repeat && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault(); choices.hidden=true; form.requestSubmit();
        }
      });
    }
    const review=make('button','核对内容');
    review.type='submit';
    form.append(review);
    const confirm=make('section');
    confirm.hidden=true;
    body.append(form,confirm);
    (named?heading:entry).focus();
    let busy=false;
    form.addEventListener('submit',event => {
      event.preventDefault();
      if (busy || !active(turn) || !form.reportValidity()) return;
      const caption=named?heading.value.trim():'', text=entry.value.trim();
      if (!text || (named && !caption)) { status.textContent='请填写完整内容。'; return; }
      form.hidden=true;
      confirm.hidden=false;
      status.textContent='';
      const edit=action('返回编辑',() => {
        if (busy) return;
        form.hidden=false;
        confirm.hidden=true;
        status.textContent='';
        entry.focus();
      });
      const submit=action('确认'+names[operation],async () => {
        if (!active(turn) || busy) return;
        busy=true;
        edit.disabled=submit.disabled=true;
        status.textContent='正在提交并核对记录…';
        try {
          const {slot,key}=await pendingId(operation,target,caption,text,ctx);
          if (!active(turn)) return;
          const payload=operation==='edit_announcement'?{action:operation,content:text,target}:{action:operation,content:text,key};
          if (named) payload.title=caption;
          if (operation==='reply') payload.post=target;
          if (operation==='send') payload.room=target;
          const result=await invoke(payload);
          forget(slot);
          if (!active(turn)) return;
          if (operation==='send' && text.includes('@小菱')) await assistant(room,result);
          else if (operation==='publish_post') await thread(result.id);
          else if (operation==='reply') await thread(target,(BigInt(result.id)-1n>0n?(BigInt(result.id)-1n).toString():null));
          else await back();
        } catch(error) {
          if (!active(turn)) return;
          status.textContent=message(error);
        } finally {
          busy=false;
          if (active(turn)) edit.disabled=submit.disabled=false;
        }
      });
      confirm.replaceChildren(make('p','发送至 '+ctx.companyName+' · '+destination),...(named?[make('h3',caption)]:[]),bodyText(text),edit,submit);
      submit.focus();
    });
  }
  function wipe() {
    ++opening;
    ++epoch;
    context=null;
    status.textContent='';
    body.replaceChildren();
    toolbar.replaceChildren();
  }
  dialog.addEventListener('close',() => { wipe(); trigger?.focus?.(); trigger=null; });
  window.addEventListener('prism:account-changed',() => { wipe(); if(dialog.open) dialog.close(); });
  async function open(options) {
    if (!options || !Object.hasOwn(sections,options.section) || !idPattern.test(options.enterprise) || !options.scope) return;
    const ticket=++opening;
    const person=await window.prismAccount.current();
    if (opening!==ticket || person?.scope!==options.scope) return;
    context={scope:person.scope,person:person.id,enterprise:String(options.enterprise),companyName:options.companyName || '企业',admin:false};
    trigger=options.trigger;
    if (!dialog.open) dialog.showModal();
    const turn=begin(sections[options.section],null);
    status.textContent='正在核对企业身份…';
    try {
      const rawCompanies=await window.__TAURI__.core.invoke('workspace_enterprise_workspace',{scope:person.scope,request:{action:'mine'}});
      if (!active(turn)) return;
      const companies = asArray(rawCompanies);
      const company=companies.find(c=>String(c.id)===String(context.enterprise) && c.status==='active');
      if (!company) throw '当前账号没有此企业的有效成员资格。';
      context.companyName=company.name;
      context.admin=['owner','admin'].includes(company.role);
      if(options.section==='chat') await rooms();
      else if(options.section==='assets') await window.prismEnterpriseAssets.open({
        context, begin, active, invoke:request=>invoke({action:'assets',request}), toolbar, body, status,
        action, row, make, bodyText, inputLabel, pendingId, forget, message,
      });
      else await stories(options.section);
    } catch(error) {
      if (!active(turn)) return;
      status.textContent=message(error);
      toolbar.append(action('重试',() => open(options)));
    }
  }
  window.prismAccountCommunity=Object.freeze({open});
})();
