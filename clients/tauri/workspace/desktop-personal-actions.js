'use strict';
(() => {
  const categories = {
    forum: [['qa','问答'],['tech','技术'],['share','分享'],['announce','公告'],['other','其他']],
    tickets: [['bug','故障'],['account','账号'],['feature','功能'],['performance','性能'],['other','其他']],
    priority: [['low','低'],['medium','中'],['high','高']],
    feedback: [['suggestion','建议'],['complaint','投诉'],['praise','表扬'],['bug','故障'],['other','其他']],
    avatar: [['cat','猫猫'],['fox','狐狸'],['panda','熊猫'],['bunny','兔兔'],['shiba','柴犬'],['penguin','企鹅'],
      ['owl','猫头鹰'],['dino','恐龙'],['chick','小鸡'],['jelly','水母'],['robot','机器人'],['astro','宇航员']],
    level: [['','未设置'],['beginner','初学'],['intermediate','中级'],['advanced','进阶']],
  };
  const node = (tag, text) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  function choice(kind, selected) {
    const select = node('select');
    for (const [value,label] of categories[kind]) select.append(new Option(label, value));
    select.value = selected ?? categories[kind][0][0];
    return select;
  }
  function field(form, label, control) {
    const wrap = node('label', label);
    wrap.append(control);
    form.append(wrap);
    return control;
  }
  function textField(form, label, value, max, multi = false) {
    const box = node(multi ? 'textarea' : 'input');
    box.value = value || '';
    box.maxLength = max;
    if (multi) box.rows = 4;
    return field(form, label, box);
  }
  function composeOptions(form, kind) {
    const selected = choice(kind, kind === 'tickets' ? 'bug' : undefined);
    field(form,kind === 'feedback' ? '反馈类型' : '分类',selected);
    if (kind === 'forum') return () => ({category:selected.value});
    if (kind === 'tickets') {
      const priority = field(form,'优先级',choice('priority','medium'));
      return () => ({category:selected.value, priority:priority.value});
    }
    const contact = textField(form,'联系方式（选填）','',100);
    return () => ({feedback_type:selected.value, contact:contact.value.trim() || null});
  }
  const title = node('h2');
  title.id = 'personal-action-title';
  const close = node('button','关闭');
  close.type = 'button';
  const toolbar = node('header');
  toolbar.className = 'library-toolbar';
  toolbar.append(title, close);
  const status = node('p');
  status.setAttribute('role','status');
  const form = node('form');
  form.className = 'library-form';
  const shell = node('section');
  shell.className = 'library-shell';
  shell.append(toolbar, status, form);
  const dialog = node('dialog');
  dialog.id = 'personal-action-sheet';
  dialog.className = 'app-sheet';
  dialog.setAttribute('aria-labelledby', title.id);
  dialog.append(shell);
  document.body.append(dialog);

  let epoch = 0, active = null;
  function clear() {
    epoch++;
    active = null;
    status.textContent = '';
    form.replaceChildren();
    form.removeAttribute('aria-busy');
    close.disabled = false;
  }
  function dismiss() {
    const origin = active?.origin;
    clear();
    if (dialog.open) dialog.close();
    if (origin?.isConnected) origin.focus({preventScroll:true});
  }
  close.addEventListener('click',dismiss);
  dialog.addEventListener('cancel', e => {
    e.preventDefault();
    if (!close.disabled) dismiss();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) clear();
  });
  window.addEventListener('prism:account-changed',dismiss);

  function preferenceForm(p) {
    const fields = {
      hobbies:textField(form,'兴趣',p.hobbies,2000,true),
      goals:textField(form,'目标',p.goals,2000,true),
      tech_stack:textField(form,'技术栈',p.tech_stack,2000,true),
      focus_areas:textField(form,'关注领域（每行一个）',p.focus_areas.join('\n'),50_000,true),
      preferred_language:textField(form,'常用语言',p.preferred_language,50),
      experience_level:field(form,'经验水平',choice('level',p.experience_level)),
    };
    const learning = node('input');
    learning.type = 'checkbox';
    learning.checked = p.auto_learn;
    field(form,'根据使用记录自动学习',learning);
    return () => {
      const changes = {};
      for (const [key, box] of Object.entries(fields)) {
        const value = key === 'focus_areas' ? box.value.split('\n').map(s=>s.trim()).filter(Boolean) : box.value;
        if (JSON.stringify(value) !== JSON.stringify(p[key])) changes[key] = value;
      }
      if (learning.checked !== p.auto_learn) changes.auto_learn = learning.checked;
      if (!Object.keys(changes).length) throw Error('尚未修改资料。');
      return {action:'save_preferences',changes};
    };
  }
  function avatarName(avatar) {
    if (avatar === 'upload') return '自定义图片';
    return categories.avatar.find(([key])=>'builtin:' + key === avatar)?.[1] || '默认头像';
  }
  function avatarForm(avatar) {
    const mode = field(form, '头像', choice('avatar', avatar?.replace('builtin:','')));
    mode.prepend(new Option('默认头像', 'default'));
    mode.append(new Option('上传图片', 'upload'));
    mode.value = avatar === 'upload' ? 'upload' : avatar?.split(':')[1] || 'default';
    const file = node('input');
    file.type = 'file';
    file.accept = 'image/png,image/jpeg,image/webp,image/gif';
    field(form, '选取图片（最多 512 KB）', file);
    const note = node('p');
    form.append(note);
    const update = () => {
      file.parentElement.hidden = mode.value !== 'upload';
      file.required = mode.value === 'upload';
      note.textContent = mode.value === 'default' && avatar === 'upload' ? '恢复默认头像会删除已上传的图片。' : '';
    };
    mode.addEventListener('change',update);
    update();
    return async () => {
      if (mode.value === 'default') return {action:'clear_avatar'};
      if (mode.value !== 'upload') return {action:'set_avatar',key:mode.value};
      const image = file.files[0];
      if (!image || !image.size || image.size>524288) throw Error('请选择 512 KB 以内的图片。');
      const bytes = new Uint8Array(await image.arrayBuffer());
      let data = '';
      for (let i=0;i<bytes.length;i+=8192) data += String.fromCharCode(...bytes.subarray(i,i+8192));
      return {action:'upload_avatar',image:btoa(data)};
    };
  }
  function postForm(row) {
    const heading = textField(form,'标题',row.edit_title,200);
    const category = field(form,'分类',choice('forum',row.category));
    const content = textField(form,'正文',row.facts.find(([key])=>key==='内容')?.[1],100_000,true);
    heading.required = content.required = true;
    return () => ({action:'update_post',id:row.id,title:heading.value,content:content.value,category:category.value});
  }
  function open(label, scope, origin, build, saved, confirm = '保存') {
    if (!scope) return;
    clear();
    const version = epoch;
    title.textContent = label;
    const collect = build();
    const submit = node('button',confirm);
    submit.type = 'submit';
    submit.className = 'primary';
    form.append(submit);
    active = {scope,origin,collect,saved,version};
    dialog.showModal();
    (form.querySelector('input:not([type=checkbox]),textarea,select') || close).focus();
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!active || close.disabled || !form.reportValidity()) return;
    const {scope,collect,saved,version} = active;
    const submit = form.querySelector('[type=submit]');
    close.disabled = submit.disabled = true;
    form.setAttribute('aria-busy','true');
    status.textContent = '正在核对并保存…';
    try {
      const request = await collect();
      if (version !== epoch) return;
      const result = await window.__TAURI__.core.invoke('workspace_personal_actions',{scope,request});
      if (version !== epoch) return;
      if (result?.verified !== true) throw Error('请刷新核对服务器记录。');
      dismiss();
      await saved();
    } catch (error) {
      if (version !== epoch) return;
      status.textContent = String(error?.message || error);
      if (status.textContent.includes('登录已失效')) void window.prismAccount.current();
    } finally {
      if (version === epoch) {
        close.disabled = submit.disabled = false;
        form.removeAttribute('aria-busy');
      }
    }
  });
  function actionButton(host,label,scope,build,saved,confirm) {
    const trigger = node('button',label);
    trigger.type = 'button';
    trigger.addEventListener('click',()=>open(label,scope,trigger,build,saved,confirm));
    host.append(trigger);
  }
  function confirmAction(host,label,note,scope,request,saved) {
    actionButton(host,label,scope,()=>{
      form.append(node('p',note));
      return () => request;
    },saved,label);
  }
  function forum(host,row,scope,reload,list) {
    if (row.own !== true) return;
    actionButton(host,'编辑我的帖子',scope,()=>postForm(row),reload);
    confirmAction(host,'删除我的帖子','删除后，帖子和回复将从论坛移除。',scope,{action:'delete_post',id:row.id},list);
  }
  function reply(host,id,entry,scope,reload) {
    if (!entry.own_id) return;
    confirmAction(host,'删除我的回复','删除后，这条回复将从帖子中移除。',scope,
      {action:'delete_reply',post:id,reply:entry.own_id},reload);
  }
  function ticket(host,row,scope,reload) {
    if (row.own !== true || row.facts.some(([key,value])=>key==='状态' && value==='closed')) return;
    confirmAction(host,'关闭工单','关闭后，这条工单将保留在我的工单列表中。',scope,{action:'close_ticket',id:row.id},reload);
  }
  window.prismPersonalActions = Object.freeze({
    composeOptions, forum, reply, ticket, avatarName,
    avatar:(host,p,scope,reload)=>actionButton(host,'修改头像',scope,()=>avatarForm(p.avatar),reload),
    preferences:(host,p,scope,reload)=>actionButton(host,'编辑画像',scope,()=>preferenceForm(p),reload),
    categoryName:(kind,value)=>categories[kind]?.find(([key])=>key===value)?.[1] || value,
  });
})();
