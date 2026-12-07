(() => {
  'use strict';
  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function button(label, click) {
    const node = el('button', label);
    node.type = 'button';
    node.addEventListener('click', click);
    return node;
  }
  function labeled(label, control) {
    const node = el('label');
    node.append(el('span', label), control);
    return node;
  }
  function input(type, required = true) {
    const node = el('input');
    node.type = type;
    node.required = required;
    return node;
  }
  function submit(label) {
    const node = el('button', label, 'primary');
    node.type = 'submit';
    return node;
  }
  function facts(values) {
    const dl = el('dl', null, 'desktop-finance-facts');
    values.filter(([, value]) => value != null && value !== '').forEach(([label, value]) => {
      dl.append(el('dt', label), el('dd', value));
    });
    return dl;
  }
  function amount(raw, decimals = 3) {
    if (typeof raw !== 'string' || !/^-?\d+$/.test(raw)) return '—';
    const n = BigInt(raw);
    const abs = n < 0n ? -n : n;
    const unit = 10n ** BigInt(decimals);
    const remainder = (abs % unit).toString().padStart(decimals, '0').replace(/0+$/, '');
    return (n < 0n ? '−' : '') + (abs / unit).toLocaleString('zh-CN') + (remainder ? '.' + remainder : '') + (decimals === 2 ? ' 元' : ' 积分');
  }
  function when(value) {
    if (!value) return '';
    const date = new Date(/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(value) ? value + 'Z' : value);
    return Number.isFinite(+date) ? date.toLocaleString('zh-CN') : '';
  }
  const products = { personal_credits:'个人积分充值', enterprise_credits:'企业积分充值', reviewer_month:'审查员月订阅', enterprise_create:'创建企业订阅', enterprise_renew:'企业席位续期' };
  const states = { paid:'已支付', refunded:'已退款', manual_review:'待人工复核', requested:'已申请', pending:'待处理', succeeded:'已完成', rejected:'已驳回', processing:'处理中', unknown:'结果待核实', cancelled:'已取消', expired:'已过期', created:'已创建', unpaid:'未支付', approved:'已批准' };
  const channels = {wallet:'积分钱包', alipay:'支付宝', wechat:'微信支付'};
  const definiteFailures = new Set(['积分价格已变化，主站未扣款。','积分余额不足，主站未扣款。']);
  const sheet = el('dialog', null, 'desktop-finance-dialog');
  sheet.id = 'desktop-account-wallet';
  const content = el('div', null, 'dialog-content');
  const heading = el('h2', '个人钱包');
  heading.id = 'desktop-account-wallet-title';
  sheet.setAttribute('aria-labelledby', heading.id);
  const head = el('div', null, 'desktop-account-heading');
  head.append(heading, button('关闭', () => sheet.close()));
  const nav = el('div', null, 'sheet-actions');
  const status = el('p', '', 'status');
  status.setAttribute('role', 'status');
  const body = el('div', null, 'desktop-wallet-content');
  content.append(head, nav, status, body);
  sheet.append(content);
  document.body.append(sheet);
  let session = null, origin = null, generation = 0;
  const call = (request) => window.__TAURI__.core.invoke('workspace_account_wallet', {scope:session.scope, request});
  const current = (version) => sheet.open && session !== null && version === generation;
  const storageKey = () => 'prism.native.account-wallet.v1.' + session.id;
  function pending() {
    const saved = localStorage.getItem(storageKey());
    if (!saved) return null;
    const result = JSON.parse(saved);
    if (!result || typeof result.client_request_id !== 'string' || !result.selection || !/^[1-9]\d*$/.test(result.expected_amount_milli)
      || typeof result.expected_pricing_version !== 'string') throw Error('本机待核对支付记录异常，请从订单记录核对。');
    return result;
  }
  function remember(attempt) {
    const key = storageKey();
    if (attempt) localStorage.setItem(key, JSON.stringify(attempt));
    else localStorage.removeItem(key);
  }
  function start(title, back) {
    generation++;
    heading.textContent = title;
    body.replaceChildren();
    nav.replaceChildren();
    if (back) nav.append(button('返回', back));
    status.textContent = '';
    return generation;
  }
  function fail(v, error, retry) {
    if (!current(v)) return;
    status.textContent = String(error?.message || error || '读取失败，请重试。');
    if (status.textContent.includes('重新登录')) {
      body.append(button('重新登录', () => { sheet.close(); window.prismAccount.open(origin,'login'); }));
    } else if (retry) body.append(button('重试', retry));
  }
  async function home() {
    const v = start('个人钱包');
    const notice = el('section', null, 'prism-wallet-notice');
    notice.append(
      el('strong', '钱包充值与按量自动扣款说明'),
      el('p', '当账户余额充足时，托管模型代码审查、小菱智能体编排与工具调用将按平台现行费率自动扣款；也可直接用钱包积分购买审查员会员或开通企业席位。'),
      el('p', '如需增加额度，可由平台最高管理员向您的账户钱包直接充值（即时到账）。'),
    );
    const heroShortcuts = el('div', null, 'prism-wallet-shortcuts');
    if (window.prismRoleRights?.finance === true && window.prismWalletAdmin?.open) {
      const adminTopupBtn = button('管理员直接充值', () => {
        sheet.close();
        void window.prismWalletAdmin.open(adminTopupBtn, 'grant');
      });
      adminTopupBtn.className = 'primary';
      heroShortcuts.append(adminTopupBtn);
    }
    if (window.prismDashboards?.openTokenUsage) {
      heroShortcuts.append(button('查看 Token 消耗明细', () => {
        sheet.close();
        void window.prismDashboards.openTokenUsage(origin);
      }));
    }
    if (heroShortcuts.childElementCount) notice.append(heroShortcuts);

    const grid = el('div', null, 'prism-wallet-action-grid');
    const mkAction = (titleText, descText, fn, primary = false) => {
      const card = el('div', null, 'prism-wallet-action-card' + (primary ? ' is-primary' : ''));
      const b = button(titleText, fn);
      b.className = 'prism-wallet-action-btn' + (primary ? ' primary' : '');
      card.append(b, el('p', descText, 'prism-wallet-action-desc'));
      return card;
    };
    grid.append(
      mkAction('积分购买与续期', '自助购买审查员月卡、开通企业或续期企业席位', checkout, true),
      mkAction('自动续费设置', '配置会员到期自动扣款授权与每月扣款上限', renewal),
      mkAction('积分到账记录', '核对管理员直接充值与平台积分发放流水', () => history('grants')),
      mkAction('订单与退款', '查看会员/企业积分订单收据或提交退款申请', () => history('orders')),
      mkAction('算力费率与充值说明', '查看模型按量自动扣款单价、会员积分价与线上渠道状态', pricingView),
    );
    body.append(notice, grid);
    status.textContent = '正在读取余额和订阅权益…';
    const results = await Promise.allSettled([call({action:'balance'}),call({action:'entitlement'})]);
    if (!current(v)) return;
    const [balance, entitlement] = results;
    const hero = el('section', null, 'prism-wallet-hero');
    const balVal = balance.status === 'fulfilled' ? amount(balance.value.available_milli) : '读取失败';
    const revOn = entitlement.status === 'fulfilled' ? entitlement.value.reviewer : null;
    const heroLeft = el('div', null, 'prism-wallet-hero-main');
    heroLeft.append(el('span', '可用余额', 'prism-wallet-hero-label'), el('strong', balVal, 'prism-wallet-hero-balance'));
    const heroRight = el('div', null, 'prism-wallet-hero-meta');
    heroRight.append(
      el('span', '审查员权益', 'prism-wallet-hero-label'),
      el('span', revOn === null ? '待核对' : revOn ? '已生效' : '未生效', 'prism-wallet-badge ' + (revOn ? 'is-active' : 'is-idle')),
    );
    hero.append(heroLeft, heroRight);
    body.prepend(hero);
    const failed = results.find(r => r.status==='rejected');
    status.textContent = '';
    if (failed) fail(v, failed.reason, home);
    try {
      if (pending()) nav.append(button('核对待确认扣款', checkout));
    } catch (error) { fail(v,error); }
  }
  async function pricingView() {
    const v = start('算力费率与充值说明', home);
    status.textContent = '正在读取平台现行费率目录…';
    try {
      const p = await call({ action: 'pricing' });
      if (!current(v)) return;
      status.textContent = '';
      const yen = (fen) => typeof fen === 'number' ? '¥' + (fen / 100).toFixed(2) : '—';
      const ch = p.channels || {};
      const chNote = p.sales_enabled
        ? `已开通：${['alipay', 'wechat'].filter(k => ch[k]).map(k => channels[k]).join(' / ')}`
        : '线上现金支付通道暂未开启，请由平台最高管理员直接向账户钱包充值积分后自助购买。';
      const summary = facts([
        ['费率版本', p.pricing_version || '—'],
        ['算力按量扣款', p.model_pricing_ready ? '已启用（按模型 Token 与工具调用自动扣费）' : '暂未就绪'],
        ['审查员月订阅', p.reviewer_month ? `${Number(p.reviewer_month.credits || 0).toLocaleString('zh-CN')} 积分 / ${yen(p.reviewer_month.price_fen)}` : '—'],
        ['企业席位月费', p.enterprise_seat_month ? `${Number(p.enterprise_seat_month.credits || 0).toLocaleString('zh-CN')} 积分 / ${yen(p.enterprise_seat_month.price_fen)}` : '—'],
        ['标准积分包', p.credit_pack ? `${Number(p.credit_pack.credits || 0).toLocaleString('zh-CN')} 积分 / ${yen(p.credit_pack.price_fen)}` : '—'],
        ['线上充值渠道', chNote],
      ]);
      body.append(summary);

      const models = Array.isArray(p.billable_models) ? p.billable_models : [];
      if (models.length) {
        const creditsPack = Number(p.credit_pack?.credits || 1000);
        const priceFenPack = Number(p.credit_pack?.price_fen || 400);
        const yuanPerCredit = creditsPack > 0 ? (priceFenPack / 100) / creditsPack : 0.004;
        const sec = el('section', null, 'prism-wallet-rates');
        sec.append(el('h3', '托管模型按量计费参考（每百万 Token）'));
        const list = el('div', null, 'prism-wallet-rate-list');
        const rateMap = p.model_milli_per_token || {};
        for (const modelName of models) {
          const r = rateMap[modelName];
          const row = el('div', null, 'prism-wallet-rate-row');
          let txt = '暂未定价';
          if (typeof r === 'object' && r !== null) {
            const inCreditsM = Number(r.input || 0) * 1000;
            const outCreditsM = Number(r.output || 0) * 1000;
            const inYuan = (inCreditsM * yuanPerCredit).toFixed(2);
            const outYuan = (outCreditsM * yuanPerCredit).toFixed(2);
            txt = `输入 ${inCreditsM.toLocaleString('zh-CN')} 积分（约 ¥${inYuan}） · 输出 ${outCreditsM.toLocaleString('zh-CN')} 积分（约 ¥${outYuan}）｜精确 ${r.input ?? '—'}/${r.output ?? '—'} 毫积分/Token`;
          } else if (r != null) {
            txt = `${r} 毫积分/Token`;
          }
          row.append(el('strong', String(modelName)), el('span', txt));
          list.append(row);
        }
        sec.append(list);
        body.append(sec);
      }
    } catch (error) {
      fail(v, error, pricingView);
    }
  }
  async function history(view, cursors = [null]) {
    const v = start(view==='orders'?'订单与退款':'积分到账记录',home);
    status.textContent = '正在读取…';
    try {
      const page = await call({action:view,before_id:cursors.at(-1)});
      if (!current(v)) return;
      status.textContent = '';
      if (view==='grants') body.append(el('p','显示平台向本人钱包发放的积分。','client-community-meta'));
      if (!page.items.length) body.append(el('p','暂无记录。'));
      for (const item of page.items) {
        if (view==='grants') {
          body.append(facts([['入账积分',amount(item.amount_milli)],['到账时间',when(item.created_at)]]));
          continue;
        }
        const label = (products[item.product] || item.product) + ' · ' + (states[item.status] || item.status);
        const row = button(label, () => order(item.order_no, () => history(view,cursors)));
        row.className='desktop-finance-row';
        row.append(el('small',item.order_no + ' · ' + (item.channel==='wallet'?amount(item.amount_milli):amount(item.amount_fen,2)) + ' · ' + when(item.created_at)));
        row.disabled = item.detail_access==='unavailable';
        body.append(row);
      }
      if (cursors.length>1) nav.append(button('上一页',() => history(view,cursors.slice(0,-1))));
      if (page.next_before_id) nav.append(button('下一页',() => history(view,[...cursors,page.next_before_id])));
    } catch (error) {fail(v,error,() => history(view,cursors));}
  }
  async function order(no, back = () => history('orders'), confirmed = false) {
    const v = start('订单详情',back);
    status.textContent = '正在核对订单…';
    try {
      const row = await call({action:'order',order_no:no});
      if (!current(v)) return;
      if (confirmed) {
        const saved=pending();
        if(saved?.order_no===no) remember(null);
      }
      status.textContent='';
      body.append(facts([['订单号',row.order_no],['商品',products[row.product] || row.product],['支付渠道',channels[row.channel] || row.channel],
        ['实付',row.channel==='wallet'?amount(row.amount_milli):amount(row.amount_fen,2)],['订单状态',states[row.status] || row.status],
        ['下单时间',when(row.created_at)],['订阅开始',when(row.starts_at)],['订阅结束',when(row.ends_at)]]));
      if (row.detail_access==='personal_receipt' || !['paid','refunded'].includes(row.status)) return;
      const active = await call({action:'refund',order_no:no});
      if (!current(v)) return;
      if (active) {
        body.append(facts([['退款单号',active.refund_no],['处理状态',states[active.status] || active.status],['退款原因',active.reason],
          ['审核说明',active.review_note],['更新时间',when(active.updated_at)]]));
      } else if (row.status==='paid') {
        const form = el('form'), reason = el('textarea'), save = submit('提交退款申请');
        reason.required = true; reason.maxLength=500; reason.rows=2;
        form.append(labeled('申请退款原因',reason),save);
        form.addEventListener('submit',async (event) => {
          event.preventDefault();
          const why=reason.value.trim();
          if (!current(v) || save.disabled || !why) return;
          save.disabled=true; reason.disabled=true; status.textContent='正在提交并核对退款记录…';
          try {
            await call({action:'request_refund',order_no:no,reason:why});
            if (current(v)) await order(no,back);
          } catch (error) {
            if (current(v)) {
              fail(v,error);
              body.append(button('重新读取退款状态', () => order(no,back)));
            }
          }
        });
        body.append(form);
      }
    } catch (error) {
      const why = confirmed ? '主站已确认扣款，订单号 ' + no + '。' + String(error?.message || error) : error;
      fail(v,why,()=>order(no,back,confirmed));
    }
  }
  function checkout() {
    const v = start('积分购买与续期',home);
    try {
      const previous=pending();
      if (previous?.order_no) {void order(previous.order_no,home,true);return;}
      if (previous) {confirmation(previous,true); return;}
    } catch (error) {fail(v,error);return;}
    const planMeta = {
      reviewer_month: ['个人高级审查、智能体工坊与优先调度', '每月到期可配自动扣款'],
      enterprise_create: ['创建独立企业空间、企业知识库与多人席位', '从个人钱包一次性扣款开通'],
      enterprise_renew: ['为已有企业工作区批量续期席位', '从指定企业的企业钱包扣款'],
    };
    const planGrid = el('div', null, 'prism-plan-cards');
    const form=el('form'), product=el('select');
    for (const value of ['reviewer_month','enterprise_create','enterprise_renew']) {
      const opt=el('option',products[value]); opt.value=value; product.append(opt);
      const card = el('div', null, 'prism-plan-card' + (value === 'reviewer_month' ? ' is-selected' : ''));
      card.dataset.product = value;
      const pickBtn = button(products[value], () => {
        product.value = value;
        product.dispatchEvent(new Event('change'));
      });
      pickBtn.className = 'prism-plan-pick';
      const [desc, note] = planMeta[value];
      card.append(pickBtn, el('small', desc), el('span', note, 'prism-plan-note'));
      planGrid.append(card);
    }
    const qty=input('number'), name=input('text'), company=input('text');
    qty.min='1'; qty.max='10000'; qty.value='1'; name.maxLength=120; company.inputMode='numeric'; company.pattern='[1-9][0-9]*';
    const subfields=el('div'), quote=submit('获取主站报价');
    function options() {
      subfields.replaceChildren();
      for (const card of planGrid.querySelectorAll('.prism-plan-card')) {
        card.classList.toggle('is-selected', card.dataset.product === product.value);
      }
      if (product.value==='enterprise_create') subfields.append(labeled('企业名称',name));
      if (product.value==='enterprise_renew') subfields.append(labeled('企业编号',company),el('p','续期款从所选企业的钱包支付。'));
      if (product.value!=='reviewer_month') subfields.append(labeled('订阅席位数',qty));
    }
    product.addEventListener('change',options);
    options();
    form.append(planGrid, labeled('订阅项目',product),subfields,quote); body.append(form);
    form.addEventListener('submit',async event => {
      event.preventDefault();
      if (quote.disabled || !current(v)) return;
      const selection={product:product.value};
      if (selection.product!=='reviewer_month') selection.quantity=Number(qty.value);
      if (selection.product==='enterprise_create') selection.enterprise_name=name.value.trim();
      if (selection.product==='enterprise_renew') selection.enterprise_id=company.value.trim();
      quote.disabled=true; status.textContent='正在读取报价…';
      try {
        const priced=await call({action:'quote',selection});
        if (!current(v)) return;
        confirmation({selection,expected_amount_milli:priced.amount_milli,expected_pricing_version:priced.pricing_version},false,priced.available_milli);
      } catch(error) {if(current(v)){quote.disabled=false;fail(v,error);}}
    });
  }
  function confirmation(attempt,reconcile,available) {
    const v=start(reconcile?'核对待确认扣款':'确认积分支付',home);
    const selection=attempt.selection;
    body.append(facts([['订阅项目',products[selection.product]],['企业名称',selection.enterprise_name],['企业编号',selection.enterprise_id],
      ['数量',String(selection.quantity || 1)],['应扣积分',amount(attempt.expected_amount_milli)],['钱包可用',available==null?null:amount(available)],
      ['报价版本',attempt.expected_pricing_version]]));
    if (reconcile) body.append(el('p','将用上次确认的价格和请求编号重试。主站会核对原订单。'));
    const pay=button(reconcile?'用原请求核对扣款':'确认扣除积分',async () => {
      if (!current(v) || pay.disabled) return;
      pay.disabled=true;
      try {
        const stored=pending();
        if (!reconcile && stored) {confirmation(stored,true); return;}
        if (reconcile && (!stored || stored.client_request_id!==attempt.client_request_id)) {await home();return;}
        if (!attempt.client_request_id) attempt={...attempt,client_request_id:crypto.randomUUID()};
        remember(attempt);
        status.textContent='正在核对主站交易…';
        const receipt=await call({action:'purchase',...attempt});
        if (!current(v)) return;
        remember({...attempt,order_no:receipt.order_no});
        await order(receipt.order_no,home,true);
      } catch(error) {
        if (!current(v)) return;
        const text=String(error?.message || error);
        if (definiteFailures.has(text)) {
          remember(null);
          body.append(button('重新报价',checkout));
        } else {
          body.append(button('核对待确认记录',checkout));
        }
        fail(v,error);
      }
    });
    if (!reconcile && BigInt(available)<BigInt(attempt.expected_amount_milli)) {
      pay.disabled=true; status.textContent='可用积分不足。';
      body.append(el('p', '当前钱包余额不足以完成本次扣款，请联系平台管理员直接充值积分后重试。', 'prism-wallet-shortage-tip'));
    }
    body.append(pay);
  }
  async function renewal() {
    const v=start('个人自动续费',home);
    status.textContent='正在读取主站授权…';
    try {
      const currentAuth=await call({action:'renewal'});
      if (!current(v)) return;
      status.textContent='';
      body.append(
        el('p', '说明：代码审查与小菱智能体消耗按量从钱包余额自动扣款；下方设置用于在个人会员到期时自动从钱包扣费续订（不超过设定上限）。', 'prism-wallet-shortage-tip'),
        facts([['自动续费',currentAuth.enabled?'已开启':'已关闭'],['每期扣款上限',currentAuth.enabled?amount(currentAuth.max_amount_milli):null]]),
      );
      const form=el('form'), limit=input('text'), enable=submit(currentAuth.enabled?'更新扣款上限':'授权自动续费');
      limit.inputMode='decimal';limit.pattern='[0-9]+([.][0-9]{1,3})?';
      const capPresets = el('div', null, 'prism-wa-presets');
      for (const presetVal of ['5000', '10000', '20000']) {
        capPresets.append(button(`上限 ${Number(presetVal).toLocaleString('zh-CN')} 积分`, () => {
          limit.value = presetVal;
          limit.focus();
        }));
      }
      const cancel=button('关闭自动续费',()=>save(false));
      form.append(labeled('每月最多扣除多少积分',limit), capPresets, enable);
      if(currentAuth.enabled) form.append(cancel);
      let saving=false;
      async function save(on) {
        if (saving || !current(v)) return;
        let cap;
        if(on){
          if (!/^\d+(?:\.\d{1,3})?$/.test(limit.value.trim())) return;
          const [whole,fraction='']=limit.value.trim().split('.');
          cap=(BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0'))).toString();
          if (BigInt(cap)<=0n || BigInt(cap)>9223372036854775807n){status.textContent='扣款上限超出有效范围。'; return;}
        }
        saving=true;enable.disabled=true;cancel.disabled=true;status.textContent='正在保存并回读授权…';
        try {
          await call({action:'set_renewal',enabled:on,...(on?{max_amount_milli:cap}:{})});
          if (current(v)) await renewal();
        } catch(error){fail(v,error,renewal);}
      }
      form.addEventListener('submit',event=>{event.preventDefault();void save(true);});
      body.append(form);
    } catch(error){fail(v,error,renewal);}
  }
  function reset() {
    generation++;session=null;body.replaceChildren();nav.replaceChildren();status.textContent='';
  }
  sheet.addEventListener('close',()=>{
    if(sheet.open)return;
    reset();
    if(origin?.isConnected) origin.focus();
    origin=null;
  });
  window.addEventListener('prism:account-changed',()=>{
    if(session){reset();if(sheet.open)sheet.close();}
  });
  let opening=0;
  window.prismAccountWallet=Object.freeze({async open(trigger) {
    if(sheet.open) return;
    const ticket=++opening;
    const who=await window.prismAccount.current();
    if(ticket!==opening || sheet.open) return;
    if(!who){window.prismAccount.open(trigger,'login');return;}
    origin=trigger || document.activeElement;
    session=who;sheet.showModal();await home();
  }});
})();
