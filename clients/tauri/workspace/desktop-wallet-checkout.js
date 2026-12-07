'use strict';

function createDesktopWalletCheckout({
  body, controls, credits, timestamp, validAmount, isId, node, button, facts, focus, isCurrent, repaint, onRestriction,
}) {
  const products = {
    reviewer_month: '个人审查员月度会员',
    enterprise_create: '开通企业',
    enterprise_renew: '续费企业席位',
  };
  const messages = {
    expired: '设备配对已失效。',
    denied: '当前钱包权限已变化。',
    incorrect: '当前账户密码不正确。',
    changed: '积分价格已更新，请重新报价。',
    insufficient: '可用积分不足。',
    exists: '请求编号已有订单，请先核对。',
    conflict: '钱包交易状态已变化，请重新核对。',
    unsupported: '当前主站暂未提供钱包交易。',
    limited: '操作频繁，请稍后再试。',
    invalid: '请核对订阅数量、企业信息或本人密码。',
    unavailable: '暂时无法连接钱包交易，请重试。',
    malformed: '无法核对钱包交易回执。',
    unknown: '扣款结果待核对，请先查询订单。',
    empty: '暂未查询到订单。请再次核对，或核对报价后沿用原请求编号。',
  };
  const known = new Set(Object.values(messages));
  const remembered = new Map();

  function checkoutKey(active) {
    return 'prism:wallet-pending:' + active.identity.deviceId + '/' + active.identity.accountId + '/'
      + (active.enterpriseId ?? 'personal');
  }

  function uuid(value) {
    return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
  }

  function pendingId(active) {
    const key = checkoutKey(active);
    try {
      const saved = window.localStorage.getItem(key);
      if (uuid(saved)) return saved;
    } catch { /* The current window can still reconcile via its in-memory reference. */ }
    return remembered.get(key) ?? null;
  }

  function savePending(active, value) {
    const key = checkoutKey(active);
    if (value) remembered.set(key, value);
    else remembered.delete(key);
    try {
      if (value) window.localStorage.setItem(key, value);
      else window.localStorage.removeItem(key);
    } catch { /* An inaccessible store must not discard the reference in the active window. */ }
  }

  function label(active) {
    const flow = active.checkout;
    if (flow.step === 'orders') return '钱包订单';
    if (flow.step === 'receipt') return '订单回执';
    if (flow.step === 'unknown') return '核对待确认订单';
    if (flow.step === 'confirm') return '确认积分支付';
    return active.enterpriseId === null ? '购买订阅' : products.enterprise_renew;
  }

  function open(active, route) {
    const pending = pendingId(active);
    const seats = active.snapshot.enterprise_subscription?.seat_limit;
    const quantity = Number.isSafeInteger(seats) && seats > 0 && seats <= 10000 ? seats : 1;
    const flow = {
      step: route === 'orders' ? 'orders' : pending ? 'unknown' : 'setup',
      product: active.enterpriseId === null ? 'reviewer_month' : 'enterprise_renew',
      company: '', quantity: String(quantity),
      busy: '', error: '', quote: null, pending, checkedEmpty: false,
      items: new Map(), cursor: null, retry: null,
    };
    active.checkout = flow;
    if (flow.step === 'orders') void readOrders(active, flow);
    else if (flow.step === 'unknown') void reconcile(active, flow);
  }

  function setStep(active, flow, step, key) {
    flow.step = step;
    repaint(active);
    focus(key);
  }

  function current(active, flow) {
    return isCurrent(active) && active.checkout === flow;
  }

  function own(active, data) {
    return data?.device_id === active.identity.deviceId && data.account_id === active.identity.accountId
      && data.enterprise_id === active.enterpriseId;
  }

  function request(active, data) {
    return invoke('workspace_billing_checkout', {
      expectedDeviceId: active.identity.deviceId,
      expectedAccountId: active.identity.accountId,
      request: { ...data, enterprise_id: active.enterpriseId },
    });
  }

  function protection(active, error) {
    if (![messages.expired, messages.denied].includes(error)) return false;
    active.checkout = null;
    onRestriction(active, error);
    return true;
  }

  function details(flow) {
    const enterprise = flow.product === 'enterprise_create';
    const quantity = flow.product === 'reviewer_month' ? 1 : Number(flow.quantity);
    const name = enterprise ? flow.company.trim() : null;
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 10000
      || (enterprise && (!name || Array.from(name).length > 120))) return null;
    return { product: flow.product, quantity, enterprise_name: name };
  }

  function validQuote(quote, draft) {
    return quote?.product === draft.product && quote.quantity === draft.quantity
      && quote.enterprise_name === draft.enterprise_name && typeof quote.pricing_version === 'string'
      && quote.pricing_version.trim() !== '' && quote.pricing_version.length <= 64
      && validAmount(quote.amount_milli) && quote.amount_milli !== '0' && validAmount(quote.available_milli);
  }

  async function getQuote(active, flow) {
    if (!current(active, flow) || flow.busy || flow.step !== 'setup') return;
    const draft = details(flow);
    if (!draft) {
      flow.error = messages.invalid;
      repaint(active);
      return;
    }
    flow.busy = '正在核对积分报价…';
    flow.error = '';
    repaint(active);
    let next = false;
    try {
      const data = await request(active, { action: 'quote', ...draft });
      if (!current(active, flow)) return;
      if (!own(active, data) || !validQuote(data.quote, draft)) throw messages.malformed;
      flow.quote = data.quote;
      next = true;
    } catch (error) {
      if (!current(active, flow) || protection(active, error)) return;
      flow.error = known.has(error) ? error : messages.unavailable;
    } finally {
      if (current(active, flow)) {
        flow.busy = '';
        if (next) setStep(active, flow, 'confirm', BigInt(flow.quote.available_milli) >= BigInt(flow.quote.amount_milli) ? 'password' : undefined);
        else repaint(active);
      }
    }
  }

  function validOrder(active, item) {
    if (!isId(item?.id) || typeof item.order_no !== 'string' || !item.order_no.trim() || item.order_no.length > 80
      || !Object.hasOwn(products, item.product) || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000
      || !validAmount(item.amount_milli) || item.amount_milli === '0'
      || ![item.starts_at, item.ends_at, item.created_at].every(timestamp)
      || !['paid', 'refunded'].includes(item.status)) return false;
    const name = item.enterprise_name;
    if (name !== null && (typeof name !== 'string' || !name.trim())) return false;
    if (item.product === 'reviewer_month') return active.enterpriseId === null && item.enterprise_id === null
      && item.quantity === 1;
    if (item.product === 'enterprise_create') return active.enterpriseId === null && isId(item.enterprise_id);
    return item.enterprise_id === active.enterpriseId && active.enterpriseId !== null;
  }

  function validOrders(active, data, id, before) {
    if (!own(active, data) || data.client_request_id !== id || !Array.isArray(data.items)
      || data.items.length > 30 || !data.items.every(item => validOrder(active, item))) return false;
    if (id !== null) return data.items.length <= 1 && data.next_before_id === null;
    return data.next_before_id === null || (isId(data.next_before_id)
      && data.next_before_id !== before && data.items.at(-1)?.id === data.next_before_id);
  }

  function received(active, flow, order) {
    if (flow.pending && pendingId(active) === flow.pending) savePending(active, null);
    flow.pending = null;
    flow.quote = null;
    flow.order = order;
    flow.error = '';
    setStep(active, flow, 'receipt');
  }

  async function recover(active, flow, id) {
    const data = await request(active, { action: 'orders', before_id: null, client_request_id: id });
    if (!current(active, flow)) return;
    if (!validOrders(active, data, id, null)) throw messages.malformed;
    const found = data.items[0];
    if (found) received(active, flow, found);
    else {
      flow.checkedEmpty = true;
      flow.error = messages.empty;
      setStep(active, flow, 'unknown', 'lookup');
    }
  }

  async function reconcile(active, flow) {
    if (!current(active, flow) || flow.busy || !flow.pending) return;
    flow.error = '';
    flow.checkedEmpty = false;
    flow.busy = '正在核对订单…';
    repaint(active);
    try {
      await recover(active, flow, flow.pending);
    } catch (error) {
      if (!current(active, flow) || protection(active, error)) return;
      flow.error = known.has(error) ? error : messages.unavailable;
    } finally {
      if (current(active, flow)) {
        flow.busy = '';
        repaint(active);
      }
    }
  }

  async function buy(active, flow, input) {
    if (!current(active, flow) || flow.busy || flow.step !== 'confirm' || !flow.quote || !input.reportValidity()) return;
    if (BigInt(flow.quote.available_milli) < BigInt(flow.quote.amount_milli)) return;
    const { product, quantity, enterprise_name, pricing_version, amount_milli } = flow.quote;
    const id = pendingId(active) || window.crypto.randomUUID();
    flow.pending = id;
    savePending(active, id);
    const password = input.value;
    input.value = '';
    flow.busy = '正在核对积分支付…';
    flow.error = '';
    repaint(active);
    try {
      const data = await request(active, {
        action: 'purchase', product, quantity, enterprise_name, client_request_id: id,
        expected_pricing_version: pricing_version, expected_amount_milli: amount_milli, password,
      });
      if (!current(active, flow)) return;
      const receipt = data?.items?.[0];
      if (!validOrders(active, data, id, null) || receipt?.product !== product || receipt.quantity !== quantity
        || receipt.amount_milli !== amount_milli
        || (product === 'enterprise_create' && receipt.enterprise_name !== enterprise_name)) throw messages.malformed;
      received(active, flow, receipt);
    } catch (error) {
      if (!current(active, flow) || protection(active, error)) return;
      if ([messages.changed, messages.insufficient].includes(error)) {
        if (pendingId(active) === id) savePending(active, null);
        flow.pending = flow.quote = null;
        flow.error = error;
        setStep(active, flow, 'setup', 'quote');
      } else if (error === messages.incorrect) {
        flow.error = error;
        flow.credentialRejected = true;
      } else {
        flow.checkedEmpty = false;
        flow.error = messages.unknown;
        setStep(active, flow, 'unknown', 'lookup');
        try {
          await recover(active, flow, id);
        } catch (readError) {
          if (!current(active, flow) || protection(active, readError)) return;
          flow.error = known.has(readError) ? readError : messages.unknown;
        }
      }
    } finally {
      if (current(active, flow)) {
        flow.busy = '';
        repaint(active);
        if (flow.credentialRejected) {
          flow.credentialRejected = false;
          focus('password');
        }
      }
    }
  }

  async function readOrders(active, flow, before = null) {
    if (!current(active, flow) || flow.busy) return;
    flow.busy = '正在读取钱包订单…';
    flow.error = '';
    flow.retry = null;
    repaint(active);
    try {
      const data = await request(active, { action: 'orders', before_id: before, client_request_id: null });
      if (!current(active, flow)) return;
      if (!validOrders(active, data, null, before)) throw messages.malformed;
      if (before === null) flow.items.clear();
      for (const item of data.items) flow.items.set(item.id, item);
      flow.cursor = data.next_before_id;
    } catch (error) {
      if (!current(active, flow) || protection(active, error)) return;
      flow.error = known.has(error) ? error : messages.unavailable;
      flow.retry = { before };
    } finally {
      if (current(active, flow)) {
        flow.busy = '';
        repaint(active);
      }
    }
  }

  function field(label, input, key) {
    const wrap = node('label', '', 'wallet-checkout-field');
    const caption = node('span', label);
    input.dataset.walletFocus = key;
    wrap.append(caption, input);
    return wrap;
  }

  function action(label, callback, key, primary = false) {
    const control = button(label, callback, key);
    if (primary) control.className = 'primary';
    controls.append(control);
    return control;
  }

  function settings(active, flow) {
    const form = node('form', '', 'wallet-checkout-form');
    if (active.enterpriseId === null) {
      const selection = node('select');
      for (const product of ['reviewer_month', 'enterprise_create']) {
        const option = node('option', products[product]);
        option.value = product;
        selection.append(option);
      }
      selection.value = flow.product;
      selection.disabled = Boolean(flow.busy);
      selection.addEventListener('change', () => {
        flow.product = selection.value;
        flow.error = '';
        repaint(active);
        focus('product');
      });
      form.append(field('购买内容', selection, 'product'));
    }
    if (flow.product === 'enterprise_create') {
      const company = node('input');
      company.maxLength = 240;
      company.required = true;
      company.value = flow.company;
      company.disabled = Boolean(flow.busy);
      company.addEventListener('input', () => { flow.company = company.value; });
      form.append(field('公司名称', company, 'company'));
    }
    if (flow.product !== 'reviewer_month') {
      const seats = node('input');
      seats.type = 'number';
      seats.min = '1';
      seats.max = '10000';
      seats.step = '1';
      seats.required = true;
      seats.value = flow.quantity;
      seats.disabled = Boolean(flow.busy);
      seats.addEventListener('input', () => { flow.quantity = seats.value; });
      form.append(field(flow.product === 'enterprise_create' ? '首期席位数' : '下期总席位数', seats, 'seats'));
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      void getQuote(active, flow);
    });
    body.append(form);
    action('查看积分报价', () => form.requestSubmit(), 'quote', true);
  }

  function confirmation(active, flow) {
    const quote = flow.quote;
    const paying = active.enterpriseId === null ? '个人钱包' : '企业钱包';
    const company = quote.enterprise_name ?? active.company?.name;
    const finance = [['商品', products[quote.product]], ['付款钱包', paying], ['当前账户', active.accountLabel]];
    if (company) finance.push(['企业', company]);
    if (quote.product !== 'reviewer_month') {
      finance.push([quote.product === 'enterprise_create' ? '首期席位' : '下期总席位', String(quote.quantity)]);
    }
    finance.push(['应扣积分', credits(quote.amount_milli)], ['当前可用', credits(quote.available_milli)]);
    const availMilli = BigInt(quote.available_milli);
    const costMilli = BigInt(quote.amount_milli);
    const insufficient = availMilli < costMilli;
    const remainText = insufficient ? '余额不足' : credits(String(availMilli - costMilli));
    const triple = node('section', '', 'prism-billing-triple');
    for (const [k, v] of [['当前可用积分', credits(quote.available_milli)], ['本次支付扣除', '− ' + credits(quote.amount_milli)], ['支付后预计剩余', remainText]]) {
      const col = node('div');
      col.append(node('small', k), node('strong', v));
      triple.append(col);
    }
    body.append(triple, facts(finance));
    if (insufficient) body.append(node('p', '可用积分不足。', 'client-community-meta'));
    if (!insufficient) {
      const form = node('form', '', 'wallet-checkout-form');
      const password = node('input');
      password.type = 'password';
      password.autocomplete = 'off';
      password.required = true;
      password.disabled = Boolean(flow.busy);
      form.append(field('当前密码', password, 'password'));
      form.addEventListener('submit', event => {
        event.preventDefault();
        void buy(active, flow, password);
      });
      body.append(form);
      action('确认扣除积分', () => form.requestSubmit(), 'purchase', true);
    }

  }

  function showOrder(active, order) {
    const values = [['订单号', order.order_no], ['状态', order.status === 'paid' ? '已支付' : '已退款'],
      ['商品', products[order.product]], ['实付积分', credits(order.amount_milli)]];
    const company = order.enterprise_name ?? active.company?.name;
    if (company) values.push(['企业', company]);
    if (order.product !== 'reviewer_month') {
      values.push([order.product === 'enterprise_create' ? '首期席位' : '下期总席位', String(order.quantity)]);
    }
    values.push(['生效时间', timestamp(order.starts_at)], ['有效期至', timestamp(order.ends_at)]);
    body.append(facts(values));
  }

  function paint(active) {
    const flow = active.checkout;
    if (flow.step === 'setup') settings(active, flow);
    else if (flow.step === 'confirm') confirmation(active, flow);
    else if (flow.step === 'receipt') showOrder(active, flow.order);
    else if (flow.step === 'unknown') {
      action('再次核对订单', () => void reconcile(active, flow), 'lookup', true);
      if (flow.checkedEmpty) {
        action('重新核对报价', () => {
          if (flow.busy) return;
          flow.error = '';
          setStep(active, flow, 'setup', 'quote');
        }, 're-quote');
      }
    } else {
      if (!flow.busy && !flow.error && !flow.items.size) body.append(node('p', '暂无钱包订单。', 'client-community-meta'));
      const list = node('ul', '', 'activity-list');
      for (const value of flow.items.values()) {
        const line = node('li');
        const description = node('div', '', 'wallet-ledger-info');
        description.append(node('p', products[value.product]), node('small', timestamp(value.created_at)));
        line.append(description, button('查看订单 ' + value.order_no, () => {
          if (flow.busy) return;
          flow.order = value;
          flow.fromOrders = true;
          setStep(active, flow, 'receipt');
        }, 'order/' + value.id));
        list.append(line);
      }
      if (flow.items.size) body.append(list);
      if (flow.retry) action('重试', () => void readOrders(active, flow, flow.retry.before), 'order-refresh');
      else if (flow.cursor) action('加载更多', () => void readOrders(active, flow, flow.cursor), 'order-more');
    }
    if (flow.busy) {
      for (const item of controls.querySelectorAll('button')) item.setAttribute('aria-disabled', 'true');
    }
  }

  function back(active) {
    const flow = active.checkout;
    if (flow.busy === '正在核对积分支付…') return true;
    if (flow.step === 'confirm') {
      flow.error = '';
      flow.quote = null;
      setStep(active, flow, 'setup', 'quote');
      return true;
    }
    if (flow.step === 'receipt' && flow.fromOrders) {
      const id = flow.order.id;
      flow.order = null;
      flow.fromOrders = false;
      setStep(active, flow, 'orders', 'order/' + id);
      return true;
    }
    return false;
  }

  return { open, paint, label, back, pendingId };
}
