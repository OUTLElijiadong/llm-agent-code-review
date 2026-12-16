(() => {
  'use strict';
  const statusNames={active:'草稿',pending:'待审批',approved:'已批准',rejected:'已驳回',withdrawn:'已撤回',revoked:'已撤销'};
  const kindName=kind=>kind==='skill'?'Skill':'Agent';

  async function open({context,begin,active,invoke,toolbar,body,status,action,row,make,bodyText,inputLabel,pendingId,forget,message}) {
    const sections={drafts:'我的草稿',mine:'我的发布申请',pending:'待我审批'};
    async function list(type='drafts',offset=0) {
      const turn=begin(sections[type],null);
      for (const [tab,label] of Object.entries(sections)) {
        if (tab!=='pending'||context.admin) toolbar.append(action(label,()=>list(tab)));
      }
      if (type==='drafts') toolbar.append(action('新建草稿',()=>edit()));
      try {
        const rawRows=await invoke({action:'list',list:type,offset});
        if (!active(turn)) return;
        const rows = Array.isArray(rawRows) ? rawRows : (Array.isArray(rawRows?.items) ? rawRows.items : []);
        if (!rows.length) status.textContent='暂无记录。';
        for (const item of rows) {
          const desc=[kindName(item.kind),'v'+item.version,statusNames[item.status]||item.status];
          if (type!=='drafts') desc.push(item.scope==='global'?'公开':'企业内');
          body.append(row(item.title,desc.join(' · '),()=>detail(item.id,type,offset)));
        }
        if (offset>0) toolbar.append(action('上一页',()=>list(type,Math.max(offset-30,0))));
        if (rows.length===30) toolbar.append(action('下一页',()=>list(type,offset+30)));
      } catch(error) {
        if (active(turn)) {status.textContent=message(error);toolbar.append(action('重试',()=>list(type,offset)));}
      }
    }

    function definitionCard(item) {
      const node=make('article');
      node.append(make('h3',item.title),make('p',kindName(item.kind)+' · v'+item.version),
        bodyText(item.prompt??JSON.stringify(item.definition,null,2)));
      return node;
    }
    async function detail(id,type,offset=0,verified=null) {
      const draft=type==='drafts',back=()=>list(type,offset);
      const turn=begin(draft?'草稿详情':'发布申请',back);
      try {
        const item=verified??await invoke({action:draft?'draft':'publication',id});
        if (!active(turn)) return;
        body.append(definitionCard(item));
        if (draft) {
          if (item.prompt==null) {status.textContent='此版本使用其他配置格式，只提供查看。';return;}
          toolbar.append(action('编辑新版本',()=>edit(item)),action('申请企业内发布',()=>publish(item)));
        } else {
          status.textContent=(item.scope==='global'?'公开':'企业内')+' · '+(statusNames[item.status]||item.status);
          if (item.reason) body.append(bodyText(item.reason));
          if (type==='mine' && item.scope==='enterprise' && item.status==='pending' &&
              item.requested_by===context.person && item.prompt!=null) {
            toolbar.append(action('撤回我的申请',()=>withdraw(item,offset)));
          }
          if (type==='pending'&&context.admin&&item.status==='pending'&&item.scope==='enterprise'&&item.requested_by!==context.person) {
            decision(turn,item,type,offset);
          }
          toolbar.append(action('刷新状态',()=>detail(id,type,offset)));
        }
      } catch(error) {
        if(active(turn)) {status.textContent=message(error);toolbar.append(action('重试',()=>detail(id,type,offset)));}
      }
    }
    function decision(turn,item,type,offset) {
      const note=make('textarea');note.maxLength=500; note.rows=2;
      body.append(make('p','申请人 '+item.requested_by+' · 版本编号 '+item.version_id),
        make('p','内容摘要（SHA-256）'),bodyText(item.content_sha256));
      if (item.prompt==null) body.append(make('p','批准后将收入企业目录。此版本的配置不支持小菱运行。'));
      body.append(inputLabel('审批意见',note));
      let busy=false;
      async function decide(approve) {
        if(busy||!active(turn)) return;
        busy=true; accept.disabled=reject.disabled=true;
        try {
          await invoke({action:'decide',id:item.id,content_sha256:item.content_sha256,approve,reason:note.value.trim()});
          if(active(turn)) await detail(item.id,type,offset);
        } catch(error) {if(active(turn)) status.textContent=message(error);}
        finally {if(active(turn)){busy=false;accept.disabled=reject.disabled=false;}}
      }
      const accept=action('批准企业内发布',()=>decide(true)),reject=action('驳回申请',()=>decide(false));
      body.append(accept,reject);
    }
    function withdraw(item,offset) {
      const turn=begin('撤回企业内发布申请',()=>detail(item.id,'mine',offset));
      body.append(definitionCard(item),make('p','企业：'+context.companyName),
        make('p','申请编号：'+item.id+' · 版本编号：'+item.version_id),
        make('p','内容摘要（SHA-256）'),bodyText(item.content_sha256));
      const receiptMatches=receipt=>receipt?.id===item.id && receipt.scope==='enterprise' &&
        receipt.requested_by===context.person && receipt.version===item.version &&
        receipt.version_id===item.version_id && receipt.content_sha256===item.content_sha256;
      async function showReceipt(receipt) {
        if (!active(turn)) return;
        if (!receiptMatches(receipt)) throw new Error('申请版本或内容摘要已变化，请返回重新核对。');
        if (receipt.status==='pending') {
          status.textContent='当前仍为待审批，可重新读取申请状态。';
          return;
        }
        await detail(item.id,'mine',offset,receipt);
      }
      async function reread() {
        if (!active(turn) || refresh.disabled) return;
        refresh.disabled=true;
        try {
          await showReceipt(await invoke({action:'publication',id:item.id}));
        } catch(error) {
          if (active(turn)) status.textContent=message(error);
        } finally {
          if (active(turn)) refresh.disabled=false;
        }
      }
      const refresh=action('重新读取申请状态',reread);
      refresh.hidden=true;
      const confirm=action('确认撤回申请',async()=>{
        if (confirm.disabled || !active(turn)) return;
        confirm.disabled=true;
        status.textContent='正在核对当前申请…';
        try {
          const receipt=await invoke({action:'withdraw',id:item.id,version_id:item.version_id,
            expected_version:item.version,content_sha256:item.content_sha256});
          await showReceipt(receipt);
        } catch(error) {
          if (!active(turn)) return;
          status.textContent=message(error);
          await reread();
        } finally {
          if (active(turn)) { refresh.hidden=false;refresh.focus(); }
        }
      });
      body.append(confirm,refresh);
    }
    function publish(item) {
      const turn=begin('申请企业内发布',()=>detail(item.id,'drafts'));
      body.append(definitionCard(item),make('p','发布范围为'+context.companyName+'。由另一位企业所有者或管理员审批。'));
      const submit=action('确认提交审核',async()=>{
        if(submit.disabled||!active(turn)) return;
        submit.disabled=true;
        try {
          const {slot,key}=await pendingId('asset-submit',item.id,String(item.version),'enterprise',context);
          if(!active(turn)) return;
          const receipt=await invoke({action:'submit',id:item.id,expected_version:item.version,request_key:key});
          forget(slot);
          if(active(turn)) await detail(receipt.id,'mine');
        } catch(error) {if(active(turn))status.textContent=message(error);}
        finally {if(active(turn)) submit.disabled=false;}
      });
      body.append(submit);
    }
    function edit(item=null) {
      const turn=begin(item?'编辑草稿':'新建草稿',item?()=>detail(item.id,'drafts'):()=>list());
      const form=make('form'),kind=make('select'),title=make('input'),prompt=make('textarea');
      for(const value of ['agent','skill']){
        const option=make('option',kindName(value));option.value=value;kind.append(option);
      }
      kind.value=item?.kind||'agent';kind.disabled=Boolean(item);
      title.required=true;title.maxLength=120;title.value=item?.title||'';
      prompt.required=true;prompt.rows=8;prompt.value=item?.prompt||'';
      const save=make('button',item?'保存新版本':'保存草稿');save.type='submit';
      form.append(inputLabel('类型',kind),inputLabel('名称',title),inputLabel('说明指令',prompt),save);
      body.append(form);title.focus();
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        if(save.disabled||!active(turn))return;
        if(!title.value.trim()||!prompt.value.trim()||new TextEncoder().encode(prompt.value).length>4000){
          status.textContent='请填写名称和说明指令，指令最多 4000 字节。'; return;
        }
        const fields={title:title.value.trim(),prompt:prompt.value},kindValue=kind.value;
        save.disabled=kind.disabled=title.disabled=prompt.disabled=true;
        try{
          const {slot,key}=await pendingId('asset-save',item?.id||null,
            JSON.stringify([kindValue,item?.version||0,fields.title]),fields.prompt,context);
          if(!active(turn))return;
          const receipt=await invoke(item?{action:'revise',id:item.id,expected_version:item.version,...fields,request_key:key}:
                                         {action:'create',kind:kindValue,...fields,request_key:key});
          forget(slot);
          if(active(turn))await detail(receipt.id,'drafts');
        }catch(error){if(active(turn))status.textContent=message(error);}
        finally{if(active(turn)){save.disabled=title.disabled=prompt.disabled=false;kind.disabled=Boolean(item);}}
      });
    }
    await list();
  }
  window.prismEnterpriseAssets=Object.freeze({open});
})();
