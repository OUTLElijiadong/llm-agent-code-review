(() => {
  'use strict';
  const el = (tag, text) => {
    const item = document.createElement(tag);
    if (text != null) item.textContent = text;
    return item;
  };
  const button = (label, fn) => {
    const item = el('button', label);
    item.type = 'button';
    item.addEventListener('click', fn);
    return item;
  };
  const roleText = { owner: '企业所有者', admin: '企业管理员', member: '成员', leader: '小组长' };
  const sheet = el('dialog');
  sheet.className = 'desktop-enterprises';
  sheet.setAttribute('aria-labelledby', 'desktop-enterprises-title');
  const frame = el('div');
  frame.className = 'dialog-content';
  const head = el('div');
  head.className = 'desktop-account-heading';
  const title = el('h2', '我的企业');
  title.id = 'desktop-enterprises-title';
  title.tabIndex = -1;
  const close = button('关闭', () => sheet.close());
  head.append(title, close);
  const toolbar = el('div'),
    status = el('p'),
    body = el('div');
  toolbar.className = 'enterprise-native-tools';
  body.className = 'enterprise-native-list';
  status.setAttribute('role', 'status');
  frame.append(head, toolbar, status, body);
  sheet.append(frame);
  document.body.append(sheet);

  let generation = 0,
    opener,
    person,
    company,
    group,
    memberNames = new Map();
  const admin = () => company?.role === 'owner' || company?.role === 'admin';
  const canReadUsage = () => admin() || group?.my_role === 'leader';
  const same = (epoch) => sheet.open && generation === epoch;
  const call = (request) =>
    window.__TAURI__.core.invoke('workspace_enterprise_workspace', { scope: person.scope, request });
  const activeName = (id) =>
    memberNames.get(id) || (person?.id === id && (person.nickname || person.username)) || '成员 ' + id;
  const row = (text, detail, fn) => {
    const item = fn ? button('', fn) : el('div');
    item.className = 'enterprise-native-row';
    item.append(el('strong', text));
    if (detail) item.append(el('small', detail));
    return item;
  };
  function begin(name, back) {
    const turn = ++generation;
    close.disabled=false;toolbar.inert=false;
    title.textContent = name;
    title.focus();
    toolbar.replaceChildren();
    body.replaceChildren();
    status.textContent = '';
    if (back) toolbar.append(button('返回', back));
    sheet.removeAttribute('aria-busy');
    return turn;
  }
  async function renderRead(name, back, read, show) {
    const turn = begin(name, back);
    status.textContent = '正在读取…';
    sheet.setAttribute('aria-busy', 'true');
    try {
      const result = await read();
      if (!same(turn)) return;
      status.textContent = '';
      show(result);
    } catch (error) {
      if (!same(turn)) return;
      status.textContent = typeof error === 'string' ? error : '读取失败，请重试。';
      body.replaceChildren();
      if (error === '账户登录已失效，请重新登录。') await window.prismAccount.current().catch(() => {});
      else toolbar.append(button('重试', () => renderRead(name, back, read, show)));
    } finally {
      if (same(turn)) sheet.removeAttribute('aria-busy');
    }
  }
  function companies(preferred = null) {
    company = null;
    group = null;
    memberNames.clear();
    return renderRead(
      '我的企业',
      null,
      () => call({ action: 'mine' }),
      (raw) => {
        const items = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw?.companies) ? raw.companies : []));
        const match = preferred != null && items.find(item => String(item.id) === String(preferred));
        if (match) { company=match; showCompany(); return; }
        const join = button('使用邀请码加入企业', () => window.prismOrgActions.open({scope:person.scope, trigger:join}));
        toolbar.append(join);
        if (!items.length) {
          status.textContent = '';
          if (window.prismUX?.emptyState) {
            body.append(window.prismUX.emptyState({
              icon: 'enterprise',
              title: '尚未加入任何企业空间',
              description: '凭企业管理员提供的邀请码加入，或前往个人钱包开通属于你的企业。',
              primaryLabel: '输入邀请码加入企业',
              onPrimary: () => window.prismOrgActions.open({ scope: person.scope, trigger: join }),
            }));
          } else {
            status.textContent = '尚未加入企业。';
          }
          return;
        }
        for (const item of items)
          body.append(
            row(item.name, roleText[item.role] || item.role, () => {
              company = item;
              memberNames.clear();
              showCompany();
            }),
          );
      },
    );
  }
  function showCompany() {
    group = null;
    begin(company.name, companies);
    status.textContent =
      (roleText[company.role] || company.role) + ' · ' + company.active_member_count + ' 人';
    if (company.status === 'suspended') status.textContent += ' · 已暂停';
    const addSection = (titleText, nodes) => {
      if (!nodes.length) return;
      const sec = el('section');
      sec.className = 'prism-enterprise-group';
      const h = el('h4', titleText);
      h.className = 'prism-enterprise-group-title';
      const grid = el('div');
      grid.className = 'prism-enterprise-cards';
      grid.append(...nodes);
      sec.append(h, grid);
      body.append(sec);
    };
    const commNodes = [];
    const teamNodes = [row('企业小组', '按小组查看成员与讨论', groups)];
    const adminNodes = [];
    if (company.status === 'active') {
      commNodes.push(row('企业知识库', '共享文档与团队规范', () => { const id = company.id, trigger = opener; sheet.close(); window.prismCompanyKnowledge.open(trigger, id); }));
      for (const [section, label, desc] of [
        ['chat', '企业聊天', '内部协作群聊'],
        ['forum', '企业论坛', '技术问答与公告讨论'],
        ['announcement', '企业公告', '公司重要通知'],
        ['assets', '企业 Agent 与 Skill', '团队共享智能体'],
      ]) {
        const entry = row(label, desc, () => window.prismAccountCommunity.open({
          section, enterprise: company.id, companyName: company.name, scope: person.scope, trigger: entry,
        }));
        (section === 'assets' ? teamNodes : commNodes).push(entry);
      }
      const org = row(admin() ? '组织与项目管理' : '企业组织', '查看架构与项目归属', () => window.prismOrgActions.open({
        scope: person.scope, enterprise: company.id, trigger: org,
      }));
      teamNodes.unshift(org);
    }
    if (admin()) {
      adminNodes.push(row('小菱主动讨论', '配置群聊自动响应预算', () => proactivePolicy()));
      if (company.status === 'active') adminNodes.push(row('月度积分额度', '设置成员消费上限', () => quotas(showCompany)));
      adminNodes.push(row('企业成员', '查看花名册与权限', () => roster(0)));
      adminNodes.push(row('企业 Token 用量', '统计各模型消费趋势', () => usage(null, 30, showCompany)));
    }
    addSection('协作沟通', commNodes);
    addSection('团队与资产', teamNodes);
    addSection('企业管理', adminNodes);
  }
  function proactivePolicy(verified = null, notice = '') {
    const enterprise = company.id;
    return renderRead('小菱主动讨论', showCompany,
      () => verified ?? call({action: 'proactive_policy', enterprise}),
      policy => {
        const turn = generation;
        const form = el('form');
        const enabled = el('input'), budget = el('input');
        const toggle = el('label'), budgetLabel = el('label', '每月预算（企业积分）');
        enabled.type = 'checkbox';
        enabled.checked = policy.enabled;
        toggle.append(enabled, document.createTextNode(' 开启主动讨论'));
        budget.type = 'number';
        budget.min = '0'; budget.max = '100000000'; budget.step = '1'; budget.required = true;
        budget.value = String(policy.monthly_credits);
        budgetLabel.append(budget);
        const save = el('button', '保存设置');
        save.type = 'submit';
        const ready = company.status === 'active' && policy.metering_ready && policy.worker_ready;
        let saving = false;
        function validate() {
          enabled.disabled = saving || (!ready && !enabled.checked);
          const credits = budget.valueAsNumber;
          save.disabled = saving || !budget.validity.valid || !Number.isSafeInteger(credits)
            || (enabled.checked && (!ready || credits === 0))
            || (enabled.checked === policy.enabled && credits === policy.monthly_credits);
        }
        form.addEventListener('input', validate);
        form.append(toggle, budgetLabel, el('p', '启用后，公司群和小组群的消息可能发送给模型服务，费用从企业积分中扣除。'));
        if (!policy.metering_ready) form.append(el('p', '平台计量尚未就绪。'));
        if (!policy.worker_ready) form.append(el('p', '主动讨论服务未开启。'));
        if (company.status !== 'active') form.append(el('p', '企业已暂停。'));
        form.append(save);
        body.append(form);
        toolbar.append(button('重新读取', () => proactivePolicy()));
        status.textContent = notice;
        validate();
        form.addEventListener('submit', async event => {
          event.preventDefault();
          if (!same(turn) || save.disabled || saving) return;
          saving = true;
          const request = {action: 'set_proactive_policy', enterprise, expected_version: policy.version,
            monthly_credits: budget.valueAsNumber, enabled: enabled.checked};
          close.disabled = true; toolbar.inert = true; budget.disabled = true;
          validate();
          status.textContent = '正在保存并核对…';
          try {
            const current = await call(request);
            if (same(turn)) await proactivePolicy(current, '设置已保存并核对。');
          } catch (error) {
            if (!same(turn)) return;
            close.disabled = false; toolbar.inert = false;
            form.remove();
            status.textContent = typeof error === 'string' ? error : '设置结果待核对，请重新读取。';
            toolbar.lastElementChild.focus();
          }
        });
      });
  }
  function groups() {
    group = null;
    return renderRead(
      '小组',
      showCompany,
      () => call({ action: 'groups', enterprise: company.id }),
      (items) => {
        if (!items.length) status.textContent = '暂无可查看的小组。';
        for (const item of items)
          body.append(
            row(item.name, roleText[item.my_role], () => {
              group = item;
              showGroup();
            }),
          );
      },
    );
  }
  function showGroup() {
    begin(group.name, groups);
    body.append(row('小组成员', null, () => roster(0)));
    if(company.status==='active' && canReadUsage()) body.append(row('小组月度积分额度',null,()=>quotas(showGroup)));
    if (canReadUsage()) body.append(row('小组 Token 用量', null, () => usage(null, 30, showGroup)));
  }
  function roster(page) {
    const inGroup = group != null;
    const back = inGroup ? showGroup : showCompany;
    const org = company.id,
      groupId = group?.id;
    return renderRead(
      inGroup ? '小组成员' : '企业成员',
      back,
      () => call({ action: 'members', enterprise: org, group: groupId || null }),
      (members) => {
        const last = Math.max(0, Math.ceil(members.length / 50) - 1);
        const currentPage = Math.min(page, last);
        for (const entry of members.slice(currentPage * 50, (currentPage + 1) * 50)) {
          const id = entry.user_id;
          if (entry.display_name) memberNames.set(id, entry.display_name);
          const open = canReadUsage() ? () => usage(id, 30, () => roster(currentPage)) : undefined;
          body.append(row(activeName(id), roleText[entry.role] || entry.role, open));
        }
        if (!members.length) status.textContent = '暂无成员。';
        if (currentPage) toolbar.append(button('上一页', () => roster(currentPage - 1)));
        if (currentPage < last) toolbar.append(button('下一页', () => roster(currentPage + 1)));
      },
    );
  }
  const quotaCredits = milli => {
    const v=BigInt(milli), remainder=String(v%1000n).padStart(3,'0').replace(/0+$/,'');
    return (v/1000n).toLocaleString('zh-CN')+(remainder?'.'+remainder:'');
  };
  const nextPeriod = period => {
    const [year,month]=period.split('-').map(Number);
    return month===12?(year+1)+'-01':year+'-'+String(month+1).padStart(2,'0');
  };
  function quotas(previous,period=null,current=null,notice='',verified=null) {
    const enterprise=company.id,groupId=group?.id??null;
    return renderRead('月度积分额度',previous,
      ()=>verified??call({action:'limits',enterprise,group:groupId,period}),
      result=>{
        const first=current||result.period,options=el('select');
        options.setAttribute('aria-label','额度月份');
        for(const p of [first,nextPeriod(first)]){
          const option=el('option',p);option.value=p;options.append(option);
        }
        options.value=result.period;
        options.addEventListener('change',()=>quotas(previous,options.value,first));
        toolbar.append(options,button('设置额度',()=>quotaEditor(previous,result,first)),button('刷新额度',()=>quotas(previous,result.period,first)));
        if(notice)status.textContent=notice;
        if(!result.items.length)body.append(el('p','这个月尚未设置额度。'));
        for(const v of result.items){
          const target=v.member_id?activeName(v.member_id):v.group_id?(group?.id===v.group_id?group.name:'小组 '+v.group_id):company.name;
          const card=el('article');card.className='enterprise-native-row';card.append(el('strong',target));
          if(v.member_id&&v.group_id)card.append(el('small','小组 '+v.group_id));
          card.append(el('span','上限 '+quotaCredits(v.limit_milli)+' 积分'),el('small','已用 '+quotaCredits(v.used_milli)+' · 预占 '+quotaCredits(v.reserved_milli)+' · 剩余 '+quotaCredits(v.remaining_milli)));
          body.append(card);
        }
      });
  }
  function quotaEditor(previous,limits,first) {
    const enterprise=company.id,g=group?.id??null;
    const ret=()=>quotas(previous,limits.period,first);
    return renderRead('设置月度积分额度',ret,
      ()=>call({action:'members',enterprise,group:g}),
      members=>{
        const turn=generation,selection=el('select'),amount=el('input'),form=el('form');
        const owner=el('option',group?'整个小组':'整个企业');owner.value='';selection.append(owner);
        for(const m of members){
          if(m.display_name) memberNames.set(m.user_id,m.display_name);
          if(!admin()&&m.role==='leader')continue;
          const option=el('option',m.display_name||activeName(m.user_id));option.value=m.user_id;selection.append(option);
        }
        function populate(){
          const v=limits.items.find(r=>r.group_id===g && r.member_id===(selection.value||null));
          amount.value=v?String(BigInt(v.limit_milli)/1000n):'';
        }
        selection.addEventListener('change',populate);amount.type='text';amount.inputMode='numeric';amount.pattern='[0-9]{1,9}';amount.required=true;amount.maxLength=9;
        const which=el('label','额度范围'),label=el('label','每月积分');
        which.append(selection);label.append(amount);const next=el('button','核对额度');next.type='submit';
        form.append(el('p',limits.period+' · '+(group?.name??company.name)),which,label,next);body.append(form);populate();
        form.addEventListener('submit',e=>{
          e.preventDefault();if(!same(turn))return;
          const text=amount.value.trim(),credits=Number(text);
          if(!/^\d{1,9}$/.test(text)||credits>100000000){status.textContent='请填写 0 至 100000000 的整数积分。';return;}
          const member=selection.value||null,name=selection.selectedOptions[0].textContent;
          form.hidden=true;const confirm=el('section'),decline=button('返回修改',()=>{confirm.remove();form.hidden=false;next.focus()});
          const save=button('确认保存',async()=>{
            if(!same(turn)||save.disabled)return;
            save.disabled=decline.disabled=close.disabled=true;toolbar.inert=true;sheet.setAttribute('aria-busy','true');
            try{
              const verified=await call({action:'set_limit',enterprise,group:g,member,period:limits.period,credits,confirmed:true});
              if(same(turn))await quotas(previous,limits.period,first,name+'的额度已保存并核对。',verified);
            }catch(error){
              if(!same(turn))return;
              confirm.remove();status.textContent=typeof error==='string'?error:'额度结果待确认，请重新读取原月份。';
              body.replaceChildren(button('重新读取额度',ret));
            }finally{
              // A later account must not inherit an old write's busy state.
              if(same(turn)){
                close.disabled=false;toolbar.inert=false;sheet.removeAttribute('aria-busy');
              }
            }
          });
          confirm.append(el('p','将'+name+'在 '+limits.period+' 的额度设为 '+credits.toLocaleString('zh-CN')+' 积分？'),decline,save);
          body.append(confirm);decline.focus();
        });
      });
  }
  function usageHistory(days, previous, after = '0', windowKey = null) {
    const enterprise = company.id, groupId = group?.id || null;
    return renderRead('历史成员 · 近 ' + days + ' 天', previous,
      () => call({action:'usage', enterprise, group:groupId, member:null, days, history_after:after}),
      data => {
        const dates = data.items || [];
        const currentWindow = [dates[0]?.date, dates.at(-1)?.date].join('/');
        if (after !== '0' && currentWindow !== windowKey) {void usageHistory(days,previous);return;}
        const history = data.historical_members;
        if (!history) {status.textContent='当前主站尚未返回历史成员数据。';return;}
        for (const item of history.items) {
          body.append(row((groupId ? '已移组成员 #' : '已移出成员 #') + item.user_id, null,
            () => usage(item.user_id, days, () => usageHistory(days, previous, after, currentWindow))));
        }
        if (!history.items.length) status.textContent = '本周期没有已结算用量的历史成员。';
        if (after !== '0') toolbar.append(button('回到首页',()=>usageHistory(days,previous)));
        if (history.next_after && BigInt(history.next_after) > BigInt(after)) {
          toolbar.append(button('更多历史成员', () => usageHistory(days,previous,history.next_after,currentWindow)));
        }
      });
  }
  function usage(member, days, back) {
    const org = company.id,
      scopeGroup = group?.id || null;
    const name = member ? activeName(member) : group?.name || company.name;
    return renderRead(
      name + ' · Token 用量',
      back,
      () =>
        call({
          action: 'usage',
          enterprise: org,
          group: scopeGroup,
          member,
          days,
        }),
      (result) => {
        const select = el('select');
        select.setAttribute('aria-label', '统计周期');
        for (const size of [7, 30, 90]) {
          const opt = el('option', '近 ' + size + ' 天');
          opt.value = String(size);
          select.append(opt);
        }
        select.value = String(days);
        select.addEventListener('change', () => usage(member, Number(select.value), back));
        toolbar.append(select);
        if (!member && canReadUsage()) toolbar.append(button('历史成员', ()=>usageHistory(days,()=>usage(null,days,back))));
        const fmt = (n) => n.toLocaleString('zh-CN');
        let input = 0n,
          output = 0n,
          unknown = 0n,
          pending = 0n;
        for (const day of result.items) {
          input += BigInt(day.input_tokens);
          output += BigInt(day.output_tokens);
          unknown += BigInt(day.unknown_calls);
          pending += BigInt(day.pending_calls);
        }
        const summary = el('dl');
        summary.className = 'enterprise-native-totals';
        for (const [label, value] of [
          ['输入 Token', input],
          ['输出 Token', output],
        ]) {
          const cell = el('div');
          cell.append(el('dt', label), el('dd', fmt(value)));
          summary.append(cell);
        }
        body.append(summary);
        status.textContent =
          result.timezone +
          (pending ? ' · 待确定 ' + fmt(pending) + ' 次' : '') +
          (unknown ? ' · 用量未知 ' + fmt(unknown) + ' 次' : '');
        if (!result.items.length) {
          body.append(el('p', '该周期暂无记录。'));
          return;
        }
        const table = el('table'),
          head = el('thead'),
          headRow = el('tr'),
          data = el('tbody');
        table.setAttribute('aria-label', '每日 Token 用量');
        for (const col of ['日期', '输入', '输出', '已报告调用']) {
          const th = el('th', col);
          th.scope = 'col';
          headRow.append(th);
        }
        head.append(headRow);
        for (const d of [...result.items].reverse()) {
          const tr = el('tr');
          const date = el('th', d.date);
          date.scope = 'row';
          tr.append(date);
          for (const value of [d.input_tokens, d.output_tokens, d.reported_calls])
            tr.append(el('td', fmt(BigInt(value))));
          data.append(tr);
        }
        table.append(head, data);
        body.append(table);
      },
    );
  }
  async function open(trigger,enterpriseId) {
    if (sheet.open) return;
    const turn = ++generation;
    opener = trigger;
    try {
      const next = await window.prismAccount.current();
      if (turn !== generation) return;
      if (!next) {
        await window.prismAccount.open(trigger);
        return;
      }
      person = next;
      sheet.showModal();
      void companies(enterpriseId);
    } catch {
      if (turn !== generation) return;
      sheet.showModal();
      begin('我的企业');
      status.textContent = '无法读取当前登录账户。';
    }
  }
  sheet.addEventListener('cancel', e=>{if(close.disabled)e.preventDefault()});
  sheet.addEventListener('close', () => {
    close.disabled=false;toolbar.inert=false;
    if (sheet.open) return;
    ++generation;
    person = null;
    company = null;
    group = null;
    memberNames.clear();
    toolbar.replaceChildren();
    body.replaceChildren();
    status.textContent = '';
    if (!document.querySelector('dialog[open]') && opener?.isConnected) opener.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    if (sheet.open) {
      ++generation;
      body.replaceChildren();
      status.textContent = '';
      sheet.close();
    }
  });
  window.prismEnterprises = Object.freeze({ open });
})();
