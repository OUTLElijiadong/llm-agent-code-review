'use strict';

function createDesktopWallet(dialog) {
  const root = byId('client-wallet');
  const heading = byId('client-wallet-title');
  const context = byId('client-wallet-context');
  const back = byId('client-wallet-back');
  const status = byId('client-wallet-status');
  const alert = byId('client-wallet-error');
  const body = byId('client-wallet-body');
  const controls = byId('client-wallet-actions');
  const expired = '设备配对已失效。';
  const denied = '当前钱包权限已变化。';
  const unavailable = '暂时无法读取钱包，请重试。';
  const unsupported = '当前主站暂未提供钱包。';
  const malformed = '无法核对钱包回执。';
  const limited = '查询频繁，请稍后重试。';
  const sourceNames = {
    subscription: '订阅发放', purchase: '购买充值', trial: '试用发放',
    permanent: '长期权益', admin_topup: '平台赠送', wallet_refund: '退款返还',
  };
  const subscriptionStates = {
    active: '生效中', grace: '宽限期', expired: '已到期', none: '暂无企业订阅',
  };
  const renewResults = { price_limit: '超过授权上限，未扣款', insufficient_balance: '积分余额不足，未扣款' };
  const verifiedOrderStates = { paid: '已扣款', refunded: '已退款' };
  const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
  let scope;
  const checkout = createDesktopWalletCheckout({
    body, controls, credits, timestamp, validAmount, isId, node, button, facts, focus: focusControl,
    isCurrent: active => current(active) && active.mode === 'checkout',
    repaint: paint,
    onRestriction: (active, problem) => {
      handleFailure(active, problem, null);
      if (current(active)) {
        paint(active);
        back.focus({ preventScroll: true });
      }
    },
  });

  function node(tag, text, className) {
    const result = document.createElement(tag);
    if (text) result.textContent = text;
    if (className) result.className = className;
    return result;
  }

  function button(label, onClick, key = label) {
    const result = node('button', label);
    result.type = 'button';
    result.dataset.walletFocus = key;
    result.addEventListener('click', onClick);
    return result;
  }

  function validAmount(value) {
    return typeof value === 'string' && /^(0|[1-9][0-9]{0,37})$/.test(value);
  }

  function credits(milli) {
    const digits = milli.padStart(4, '0');
    const whole = digits.slice(0, -3).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const fraction = digits.slice(-3).replace(/0+$/, '');
    return whole + (fraction ? '.' + fraction : '') + ' 积分';
  }

  function timestamp(value) {
    if (typeof value !== 'string' || !value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : dateTime.format(date);
  }

  function isId(value) {
    return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
  }

  function valid(scope, data, cursor) {
    if (data?.device_id !== scope.identity.deviceId || data.account_id !== scope.identity.accountId
      || data.enterprise_id !== scope.enterpriseId
      || ![data.available_milli, data.reserved_milli, data.refund_reserved_milli].every(validAmount)
      || !Array.isArray(data.items) || data.items.length > 20
      || !data.items.every(item => isId(item?.id) && validAmount(item.amount_milli)
        && Object.hasOwn(sourceNames, item.kind) && Boolean(timestamp(item.created_at)))) return false;
    const next = data.next_before_id;
    if (next !== null && (!isId(next) || next === cursor || next !== data.items.at(-1)?.id)) return false;
    const subscription = data.enterprise_subscription;
    if (scope.enterpriseId !== null) {
      if (data.reviewer !== null || (subscription !== null
        && (typeof subscription?.active !== 'boolean' || typeof subscription.status !== 'string'
          || !optionalQuantity(subscription.seat_limit, 0) || !optionalTime(subscription.expires_at)))) return false;
    } else if (typeof data.reviewer !== 'boolean' || subscription !== null) return false;
    const renewal = data.auto_renewal;
    return typeof renewal?.enabled === 'boolean' && optionalQuantity(renewal.quantity)
      && (renewal.max_amount_milli === null || validAmount(renewal.max_amount_milli))
      && (renewal.last_attempt === null || (typeof renewal.last_attempt?.status === 'string'
        && Boolean(timestamp(renewal.last_attempt.at))));
  }

  function optionalQuantity(value, minimum = 1) {
    return value === null || (Number.isSafeInteger(value) && value >= minimum);
  }

  function optionalTime(value) {
    return value === null || Boolean(timestamp(value));
  }

  function current(active) {
    return scope === active && dialog.open && active.isCurrent();
  }

  function reset() {
    scope = null;
    root.hidden = true;
    root.removeAttribute('aria-busy');
    delete dialog.dataset.wallet;
    heading.textContent = '';
    context.textContent = '';
    status.textContent = '';
    alert.textContent = '';
    alert.hidden = true;
    body.replaceChildren();
    controls.replaceChildren();
  }

  function open(options) {
    reset();
    scope = {
      ...options, enterpriseId: options.company?.id ?? null, mode: 'overview',
      entries: new Map(), snapshot: null, cursor: null, error: '',
    };
    root.hidden = false;
    dialog.dataset.wallet = '';
    root.parentElement.scrollTop = 0;
    void read(scope, null);
    heading.focus();
  }

  function focusControl(key) {
    const control = key && [...root.querySelectorAll('[data-wallet-focus]')]
      .find(candidate => candidate.dataset.walletFocus === key);
    (control || heading).focus({ preventScroll: true });
  }

  function select(mode) {
    if (!scope || !current(scope) || !scope.snapshot || scope.blocked) return;
    scope.mode = mode;
    paint(scope);
    root.parentElement.scrollTop = 0;
    heading.focus();
  }

  function goBack() {
    const active = scope;
    if (!active || !current(active)) return;
    if (active.mode === 'checkout') {
      dismissCheckout();
      return;
    }
    if (active.mode !== 'overview' && !active.blocked) {
      const previous = active.mode;
      active.mode = 'overview';
      paint(active);
      focusControl(previous);
      return;
    }
    reset();
    active.onBack(Boolean(active.recheck));
  }

  function openCheckout(active, route) {
    if (!current(active) || active.loading || !active.snapshot || active.blocked) return;
    active.mode = 'checkout';
    checkout.open(active, route);
    active.checkoutRoute = route;
    paint(active);
    root.parentElement.scrollTop = 0;
    focusControl();
  }

  function dismissCheckout() {
    const active = scope;
    if (!active || !current(active) || active.mode !== 'checkout') return false;
    if (!checkout.back(active)) {
      const refresh = active.checkout.step === 'receipt';
      const route = active.checkoutRoute;
      active.checkout = null;
      active.mode = 'overview';
      paint(active);
      focusControl(route);
      if (refresh) void read(active, null);
    }
    return true;
  }

  function facts(values, className = 'wallet-data') {
    const list = node('dl', '', className);
    for (const [label, value] of values) {
      if (!value) continue;
      const item = node('div');
      item.append(node('dt', label), node('dd', value));
      list.append(item);
    }
    return list;
  }

  function section(label, entries) {
    const region = node('section', '', 'wallet-group');
    region.append(node('h4', label));
    if (entries.length) region.append(facts(entries));
    return region;
  }

  function walletOverview(active) {
    const data = active.snapshot;
    body.append(facts([
      ['可用积分', credits(data.available_milli)], ['使用预占', credits(data.reserved_milli)],
      ['退款冻结', credits(data.refund_reserved_milli)],
    ], 'wallet-metrics'));
    let membership;
    if (active.enterpriseId === null) {
      membership = [['个人审查员', data.reviewer ? '已开通' : '未开通']];
    } else {
      const subscription = data.enterprise_subscription;
      const state = subscriptionStates[subscription?.status ?? 'none'] ?? '状态待核对';
      membership = [['企业订阅', state]];
      if (subscription?.seat_limit !== null && subscription?.seat_limit !== undefined) {
        membership.push(['企业席位', String(subscription.seat_limit)]);
      }
      if (subscription?.expires_at) membership.push(['有效期至', timestamp(subscription.expires_at)]);
      if (subscription && !subscription.active && ['active', 'grace'].includes(subscription.status)) {
        membership.push(['当前权益', '未生效']);
      }
    }
    body.append(section('当前订阅', membership));
    const pending = checkout.pendingId(active);
    const buy = button(pending ? '核对待确认订单' : active.enterpriseId === null ? '购买订阅' : '续费企业席位',
      () => openCheckout(active, 'buy'), 'buy');
    buy.className = 'primary';
    controls.append(buy, button('钱包订单', () => openCheckout(active, 'orders'), 'orders'),
      button('积分入账', () => select('history'), 'history'),
      button('自动续费', () => select('renewal'), 'renewal'));
  }

  function walletEntries(active) {
    if (!active.entries.size) {
      body.append(node('p', '暂无积分入账记录。', 'client-community-meta'));
      return;
    }
    const list = node('ul', '', 'activity-list');
    for (const item of active.entries.values()) {
      const line = node('li');
      const info = node('div', '', 'wallet-ledger-info');
      info.append(node('p', sourceNames[item.kind]), node('small', timestamp(item.created_at)));
      line.append(info, node('span', credits(item.amount_milli), 'wallet-ledger-amount'));
      list.append(line);
    }
    body.append(list);
    if (active.cursor && active.retryCursor === undefined) {
      controls.append(button('加载更多', () => void read(active, active.cursor), 'more'));
    }
  }

  function walletRenewal(active) {
    const renewal = active.snapshot.auto_renewal;
    const details = [['授权状态', renewal.enabled ? '已启用' : '已关闭']];
    if (active.enterpriseId !== null && renewal.quantity !== null) {
      details.push(['每期续费席位', String(renewal.quantity)]);
    }
    if (renewal.max_amount_milli !== null) details.push(['每期扣款上限', credits(renewal.max_amount_milli)]);
    body.append(facts(details));
    const last = renewal.last_attempt;
    if (last) {
      const result = last.status === 'paid' ? verifiedOrderStates[last.order_status] ?? '订单状态待核对'
        : renewResults[last.status] ?? '状态待核对';
      body.append(section('上次续费', [
        ['结果', result],
        ['时间', timestamp(last.at)],
      ]));
    }
  }

  function paint(active) {
    const focused = root.contains(document.activeElement) ? document.activeElement.dataset.walletFocus : null;
    heading.textContent = active.mode === 'checkout' ? checkout.label(active) : active.mode === 'history' ? '积分入账' : active.mode === 'renewal' ? '自动续费'
      : active.enterpriseId === null ? '个人钱包' : '企业钱包';
    context.textContent = active.blocked ? '' : active.company?.name ?? '';
    context.hidden = !context.textContent;
    back.textContent = active.recheck ? '返回企业列表'
      : active.mode === 'checkout' && active.checkout.fromOrders ? '返回钱包订单'
        : active.mode === 'checkout' && active.checkout.step === 'confirm' ? '返回报价设置'
          : active.mode !== 'overview' && !active.blocked ? '返回钱包'
        : active.enterpriseId ? '返回企业项目' : '返回账户';
    const buying = active.mode === 'checkout';
    alert.textContent = buying ? active.checkout.error : active.error;
    alert.hidden = !alert.textContent;
    status.textContent = buying ? active.checkout.busy : active.loading ? '正在读取钱包…' : '';
    root.setAttribute('aria-busy', String(Boolean(active.loading || (buying && active.checkout.busy))));
    const scroll = root.parentElement;
    const scrollTop = scroll.scrollTop;
    body.replaceChildren();
    controls.replaceChildren();
    if (buying) checkout.paint(active);
    else if (active.snapshot) {
      if (active.mode === 'overview') walletOverview(active);
      else if (active.mode === 'history') walletEntries(active);
      else walletRenewal(active);
    }
    if (!active.blocked && !buying) {
      controls.append(button(active.retryCursor !== undefined ? '重试' : '刷新',
        () => void read(active, active.retryCursor ?? null), 'refresh'));
      for (const action of controls.querySelectorAll('button')) {
        action.setAttribute('aria-disabled', String(Boolean(active.loading)));
      }
    }
    scroll.scrollTop = scrollTop;
    if (focused && document.activeElement === document.body) {
      const moreHidden = !active.cursor || active.retryCursor !== undefined;
      focusControl(focused === 'more' && moreHidden ? 'refresh' : focused);
    }
  }

  function handleFailure(active, problem, cursor) {
    if (problem === expired) {
      reset();
      active.onPairingLost();
      return;
    }
    if ([denied, unsupported, malformed].includes(problem)) {
      active.snapshot = null;
      active.entries.clear();
      active.cursor = null;
      active.mode = 'overview';
      active.blocked = true;
      active.recheck = problem !== unsupported && active.enterpriseId !== null;
      active.error = problem;
      return;
    }
    active.error = problem === limited ? limited : unavailable;
    active.retryCursor = cursor;
  }

  async function read(active, cursor) {
    if (!current(active) || active.loading || active.blocked) return;
    active.loading = true;
    active.error = '';
    active.retryCursor = undefined;
    paint(active);
    try {
      const data = await invoke('workspace_billing', {
        expectedDeviceId: active.identity.deviceId,
        expectedAccountId: active.identity.accountId,
        request: { enterprise_id: active.enterpriseId, before_id: cursor },
      });
      if (!current(active)) return;
      if (!valid(active, data, cursor)) throw malformed;
      if (cursor === null) active.entries.clear();
      for (const item of data.items) active.entries.set(item.id, item);
      active.snapshot = data;
      active.cursor = data.next_before_id;
    } catch (problem) {
      if (current(active)) handleFailure(active, problem, cursor);
    } finally {
      if (current(active)) {
        active.loading = false;
        paint(active);
        if (active.blocked) back.focus();
      }
    }
  }

  back.addEventListener('click', goBack);
  return { open, reset, dismissCheckout };
}
