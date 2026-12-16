(() => {
  'use strict';
  const node = (tag, label) => {
    const item = document.createElement(tag);
    if (label != null) item.textContent = label;
    return item;
  };
  const button = (label, fn) => {
    const item = node('button', label);
    item.type = 'button'; item.addEventListener('click',fn);
    return item;
  };
  const sheet = node('dialog');
  sheet.id='desktop-finance-dialog'; sheet.setAttribute('aria-label','计费与退款');
  sheet.className='desktop-finance-dialog';
  const wrap=node('div');wrap.className='dialog-content';
  const header=node('div');header.className='desktop-account-heading';
  const title=node('h2','计费与退款'), close=button('关闭',()=>sheet.close());
  header.append(title,close);
  const tools=node('div');tools.className='sheet-actions';
  const notice=node('p');notice.className='status';notice.setAttribute('role','status');
  const rows=node('div'), bottom=node('div');bottom.className='sheet-actions';
  wrap.append(header,tools,notice,rows,bottom);sheet.append(wrap);document.body.append(sheet);
  let session, opener, kind='refunds', statusFilter='all', generation=0, records=[], busy=false, more=false;
  const channels={wallet:'积分钱包',alipay:'支付宝',wechat:'微信支付',wechatpay:'微信支付'};
  const states={manual_review:'待人工审核',requested:'待渠道处理',approved:'已批准',pending:'待处理',created:'已创建',paid:'已支付',refunded:'已退款',cancelled:'已取消',expired:'已过期',pending_payment:'待支付',processing:'渠道处理中',unknown:'结果未知',failed:'失败',succeeded:'已成功',rejected:'已拒绝',closed:'已关闭',not_started:'未发起',ready:'待支付',creating:'创建中'};
  const products={reviewer_month:'个人审查员月度会员',enterprise_create:'企业首购',enterprise_renew:'企业续费',personal_credits:'个人积分充值',enterprise_credits:'企业积分充值'};
  const titleFor=k=>k==='orders'?'平台订单':'退款申请';
  const amount=r=>{
    const wallet=r.channel==='wallet';
    const v=wallet?r.amount_milli:r.amount_fen;
    if (!r.channel || !v || !/^[0-9]+$/.test(v)) return '金额未核定';
    const n=BigInt(v), unit=wallet?1000n:100n;
    const integer=(n/unit).toLocaleString('zh-CN');
    const fraction=String(n%unit).padStart(wallet?3:2,'0');
    if (!wallet) return '¥'+integer+'.'+fraction;
    const f=fraction.replace(/0+$/,'');return integer+(f?'.'+f:'')+' 积分';
  };
  const when=s=>{
    if (!s) return '—';
    const t=new Date(/T[0-9:.]+$/.test(s)?s+'Z':s);
    return Number.isNaN(+t)?'—':new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(t);
  };
  const owner=r=>r.enterprise_id?'企业 #'+r.enterprise_id:r.user_id?'个人 #'+r.user_id:'归属未提供';
  const reference=r=>kind==='orders'?r.order_no:r.refund_no;
  const active=(turn,scope)=>sheet.open&&generation===turn&&session?.scope===scope;
  const query=(scope,request)=>window.__TAURI__.core.invoke('workspace_finance',{scope,request});
  function setTools() {
    const seg = node('div');
    seg.className = 'prism-segmented';
    seg.setAttribute('role', 'tablist');
    for (const [k, label] of [['refunds', '退款申请'], ['orders', '平台订单']]) {
      const b = button(label, () => {
        if (kind === k) return;
        kind = k;
        statusFilter = 'all';
        void load();
      });
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(kind === k));
      seg.append(b);
    }
    const pills = node('div');
    pills.className = 'prism-quick-pills';
    for (const [fKey, fLabel] of [['all', '全部'], ['pending', '待处理'], ['done', '已完成'], ['issue', '异常']]) {
      const p = button(fLabel, () => { statusFilter = fKey; list(); });
      p.className = 'prism-quick-pill';
      p.setAttribute('aria-pressed', String(statusFilter === fKey));
      pills.append(p);
    }
    tools.replaceChildren(seg, pills, button('刷新', () => load()));
  }
  function matchesFilter(row) {
    if (statusFilter === 'all') return true;
    const st = String(row.status || '');
    if (statusFilter === 'pending') return ['manual_review', 'requested', 'approved', 'pending', 'created', 'pending_payment', 'processing', 'ready', 'creating'].includes(st);
    if (statusFilter === 'done') return ['paid', 'refunded', 'succeeded'].includes(st);
    return ['unknown', 'failed', 'rejected', 'cancelled', 'expired', 'closed'].includes(st);
  }
  function list(){
    title.textContent=titleFor(kind);setTools();rows.replaceChildren();bottom.replaceChildren();
    const visible = records.filter(matchesFilter);
    const listEl=node('ul');listEl.className='activity-list';
    for(const row of visible){
      const item=node('li'), a=button('',()=>detail(row));
      const heading=node('strong',amount(row)+' · '+(states[row.status]||row.status));
      const facts=node('small',reference(row)+' · '+owner(row)+' · '+when(row.updated_at||row.created_at));
      a.className='desktop-finance-row';a.append(heading,facts);item.append(a);listEl.append(item);
    }
    if (!visible.length && records.length && window.prismUX?.emptyState) {
      rows.append(window.prismUX.emptyState({
        icon: 'filter',
        title: '当前筛选条件下无记录',
        description: '可切换为“全部”查看所有流水记录。',
        primaryLabel: '查看全部',
        onPrimary: () => { statusFilter = 'all'; list(); },
      }));
    } else {
      rows.append(listEl);
    }
    if(more)bottom.append(button('加载更多',()=>load(true)));
  }
  async function handleFailure(error,turn,scope){
    if(!active(turn,scope))return;
    const msg=typeof error==='string'?error:'数据加载失败，请重试。';
    if(msg.includes('失效')||msg.includes('权限')||msg.includes('管理员')){
      records=[]; more=false;list();await window.prismAccount.current().catch(()=>{});
      if(!active(turn,scope))return;
    }
    notice.textContent=kind==='orders'&&msg.includes('不存在')?'当前主站暂不提供平台订单。可切换到退款申请。':msg;
  }
  async function load(append=false){
    if(append&&(busy||!more))return;
    const scope=session?.scope;if(!scope)return;
    const turn=++generation; busy=true;
    if(!append){records=[];more=false;list();}
    notice.textContent='正在读取…';
    try{
      const rawResult=await query(scope,{kind,before_id:append?records.at(-1)?.id:null});
      if(!active(turn,scope))return;
      const result = Array.isArray(rawResult) ? rawResult : (Array.isArray(rawResult?.items) ? rawResult.items : []);
      const items=new Map((append?records:[]).map(r=>[r.id,r]));for(const r of result)items.set(r.id,r);
      records=[...items.values()];more=result.length===30;list();
      notice.textContent=records.length?'':'暂无'+titleFor(kind)+'。';
    }catch(e){await handleFailure(e,turn,scope);}
    finally{if(active(turn,scope))busy=false;}
  }
  async function detail(row) {
    const scope=session?.scope;if(!scope)return;
    const turn=++generation;busy=true;
    title.textContent=kind==='refunds'?'退款详情':'订单详情';
    tools.replaceChildren(button('返回列表',()=>load()));rows.replaceChildren();bottom.replaceChildren();notice.textContent='正在核对…';
    try {
      const next=BigInt(row.id)+1n;
      const request=next<=9223372036854775807n?{kind,before_id:String(next)}:{kind,reference:reference(row)};
      const result=await query(scope,request);
      if(!active(turn,scope))return;
      const data=result.find(r=>r.id===row.id&&reference(r)===reference(row));
      if(!data){notice.textContent='该记录已不可见。';return;}
      const hero = node('section');
      hero.className = 'prism-report-hero';
      const heroTop = node('div');
      heroTop.className = 'prism-report-hero-top';
      const heroMeta = node('div');
      heroMeta.className = 'prism-report-hero-meta';
      const heroTitle = node('h3', amount(data));
      const refNo = reference(data);
      const subRow = node('div');
      subRow.className = 'prism-detail-quick-actions';
      subRow.append(node('small', `${products[data.product] || data.product || ''} · ${owner(data)}`));
      if (refNo && window.prismUX?.copyButton) subRow.append(window.prismUX.copyButton(refNo, '复制单号'));
      heroMeta.append(heroTitle, subRow);
      const stPill = node('span', states[data.status] || data.status);
      stPill.className = 'prism-score-pill';
      stPill.dataset.tier = ['paid', 'refunded', 'succeeded', 'approved'].includes(data.status)
        ? 'good'
        : ['failed', 'rejected', 'unknown'].includes(data.status) ? 'risk' : 'warn';
      heroTop.append(heroMeta, stPill);
      hero.append(heroTop);

      const makeGroup = (headingText, pairs) => {
        const filtered = pairs.filter(([, v]) => v != null && v !== '');
        if (!filtered.length) return null;
        const sec = node('section');
        sec.className = 'library-group';
        sec.append(node('h4', headingText));
        const dl = node('dl');
        dl.className = 'desktop-finance-facts';
        for (const [k, v] of filtered) dl.append(node('dt', k), node('dd', v));
        sec.append(dl);
        return sec;
      };
      const tradeGroup = makeGroup('交易信息', [
        ['退款单号', data.refund_no],
        [kind === 'orders' ? '订单号' : '原订单号', data.order_no],
        ['渠道', channels[data.channel] || data.channel],
        ['数量', data.quantity == null ? null : String(data.quantity)],
        ['支付状态', states[data.payment_status] || data.payment_status],
        ['渠道状态', data.provider_status],
      ]);
      const timeGroup = makeGroup('时间节点', [
        ['创建时间', when(data.created_at)],
        ['付款时间', data.paid_at ? when(data.paid_at) : null],
        ['更新时间', data.updated_at ? when(data.updated_at) : null],
        ['完成时间', data.completed_at ? when(data.completed_at) : null],
      ]);
      const noteGroup = makeGroup('原因与备注', [
        ['退款原因', data.reason],
        ['审核记录', data.review_note],
      ]);
      notice.textContent = '';
      rows.replaceChildren(hero, ...[tradeGroup, timeGroup, noteGroup].filter(Boolean));
    }catch(e){await handleFailure(e,turn,scope);}
    finally{if(active(turn,scope))busy=false;}
  }
  async function open(trigger){
    if(sheet.open)return;
    const attempt=++generation;
    const snapshot=await window.prismAccount.current();
    if(attempt!==generation)return;
    if(!snapshot){await window.prismAccount.open(trigger);return;}
    if(snapshot.role!=='super_admin')return;
    opener=trigger;session=snapshot;kind='refunds';records=[];more=false;sheet.showModal();void load();
  }
  sheet.addEventListener('close',()=>{
    if(sheet.open)return;
    generation++; session=null;records=[];more=false;busy=false;rows.replaceChildren();tools.replaceChildren();bottom.replaceChildren();
    if(!document.querySelector('dialog[open]')&&opener?.isConnected&&opener.getClientRects().length)opener.focus();
  });
  window.addEventListener('prism:account-changed',()=>{if(sheet.open)sheet.close();});
  window.prismFinance=Object.freeze({open});
})();
