(() => {
  'use strict';
  const sheet = document.createElement('dialog');
  sheet.id = 'desktop-wallet-admin';
  sheet.className = 'app-sheet library-sheet';
  sheet.setAttribute('aria-labelledby', 'wallet-admin-title');
  sheet.innerHTML =
    '<section class="library-shell"><header class="library-toolbar"><h2 id="wallet-admin-title" tabindex="-1"></h2><button type="button" data-close>关闭</button></header><p role="status" aria-live="polite"></p><div data-body></div></section>';
  document.body.append(sheet);
  const body = sheet.querySelector('[data-body]'),
    title = sheet.querySelector('h2'),
    status = sheet.querySelector('[role=status]'),
    close = sheet.querySelector('[data-close]');
  let who,
    origin,
    turn = 0,
    writeEpoch = 0,
    lock = false;
  const valid = (n) =>
    sheet.open && n === turn && who?.scope === window.prismAccount.scope();
  const command = (request) =>
    window.__TAURI__.core.invoke('workspace_wallet_admin', {
      scope: who.scope,
      request,
    });
  const el = (tag, text, cls) => {
    const x = document.createElement(tag);
    if (text != null) x.textContent = text;
    if (cls) x.className = cls;
    return x;
  };
  const button = (name, run, cls) => {
    const b = el('button', name, cls);
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  };
  const facts = (pairs) => {
    const dl = el('dl', null, 'prism-wa-facts');
    for (const [k, v] of pairs) {
      if (v == null || v === '') continue;
      const row = el('div', null, 'prism-wa-fact-row');
      row.append(el('dt', k), el('dd', v));
      dl.append(row);
    }
    return dl;
  };
  const PRESET_AMOUNTS = [
    ['500', '+500 积分'],
    ['1000', '+1,000 积分'],
    ['5000', '+5,000 积分（审查员月卡）'],
    ['10000', '+10,000 积分'],
    ['50000', '+50,000 积分'],
  ];
  const PRESET_REASONS = [
    '管理员直接充值',
    '算力额度补充',
    '审查员会员充值',
    '企业试用算力补贴',
  ];
  const view = (heading) => {
    turn++;
    body.replaceChildren();
    status.textContent = '';
    title.textContent = heading;
    title.focus();
    return turn;
  };
  const keyName = () => 'prism:wallet-topup:pending:' + who.id;
  const credit = (value) => {
    const n = BigInt(value);
    return (
      (n / 1000n).toLocaleString('zh-CN') +
      (n % 1000n
        ? '.' + (n % 1000n).toString().padStart(3, '0').replace(/0+$/, '')
        : '')
    );
  };
  const accountName = (kind) =>
    kind === 'enterprise' ? '企业钱包' : '个人钱包';
  function input(form, name, control) {
    const label = el('label', name);
    label.append(control);
    form.append(label);
    return control;
  }
  function busy(state) {
    lock = state;
    close.disabled = state;
    sheet.setAttribute('aria-busy', String(state));
  }
  function result(receipt) {
    view('积分发放回执');
    const card = el('section', null, 'prism-wa-receipt-card');
    card.append(
      el('h3', credit(receipt.amount_milli) + ' 积分', 'prism-wa-amount-hero'),
      facts([
        ['入账对象', accountName(receipt.owner_type) + ' #' + receipt.owner_id],
        ['发放批次', '发放批次 #' + receipt.batch_id],
        ['到账状态', '已实时入账（用户可立即购卡或按量自动扣款）'],
      ]),
    );
    const actRow = el('div', null, 'prism-wa-actions-row');
    actRow.append(
      button('继续下一笔充值', () => grantForm(), 'primary'),
      button('完成', () => sheet.close()),
    );
    body.append(card, actRow);
  }
  async function digest(data) {
    const bytes = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify(data)),
    );
    return Array.from(new Uint8Array(bytes), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  }
  function grantForm(draft, pending) {
    const n = view(pending ? '核对原发放请求' : '赠送积分');
    const shell = el('div', null, 'prism-wa-shell');

    const topNav = el('div', null, 'prism-wa-top-nav');
    const tabGrant = button('人工直接充值', () => grantForm(), 'prism-wa-tab is-active');
    const tabHistory = button('历史会员赠予', () => { void history(); }, 'prism-wa-tab');
    const poolSlot = el('div', null, 'prism-wa-pool-slot');
    const poolBtn = button('查看钱包余池', async () => {
      if (!valid(n) || poolBtn.disabled) return;
      poolBtn.disabled = true;
      poolBtn.textContent = '读取中…';
      try {
        const ov = await command({ action: 'overview' });
        if (!valid(n)) return;
        poolBtn.disabled = false;
        poolBtn.textContent = '刷新钱包余池';
        poolSlot.replaceChildren(facts([
          ['个人余池', ov.personal_available_milli ? credit(ov.personal_available_milli) + ' 积分' : '—'],
          ['企业余池', ov.enterprise_available_milli ? credit(ov.enterprise_available_milli) + ' 积分' : '—'],
          ['累计人工发放', ov.admin_issued_milli ? credit(ov.admin_issued_milli) + ' 积分' : '—'],
          ['钱包消费扣款', ov.wallet_charge_milli ? credit(ov.wallet_charge_milli) + ' 积分' : '—'],
        ]));
      } catch (err) {
        if (valid(n)) {
          poolBtn.disabled = false;
          poolBtn.textContent = '查看钱包余池';
          status.textContent = String(err?.message || err || '无法读取钱包余池。');
        }
      }
    }, 'prism-wa-tab');
    topNav.append(tabGrant, tabHistory, poolBtn);
    shell.append(topNav, poolSlot);

    const guide = el(
      'p',
      '向用户或企业钱包直接充值后即时到账；收款用户可在「钱包与积分账单」自行购买审查员会员、企业席位，或在模型审查与智能体调用时按量自动扣款。',
      'prism-wa-guide',
    );
    shell.append(guide);

    const pickerCard = el('section', null, 'prism-wa-picker');
    const pickerRow = el('div', null, 'prism-wa-picker-row');
    const pickerInput = el('input');
    pickerInput.type = 'search';
    pickerInput.maxLength = 80;
    pickerInput.placeholder = '输入用户名 / 昵称 / 邮箱查找收款人…';
    pickerInput.setAttribute('aria-label', '按用户名/昵称/邮箱搜索收款人');
    const pickerBtn = button('查找用户', () => void runUserSearch());
    pickerRow.append(pickerInput, pickerBtn);
    const pickerSelected = el('p', draft?.owner_label ? `已选收款人：${draft.owner_label} (#${draft.owner_id})` : '', 'prism-wa-selected-tip');
    pickerSelected.hidden = !draft?.owner_label;
    const pickerResults = el('div', null, 'prism-wa-picker-results');
    const entResults = el('div', null, 'prism-wa-picker-results');
    pickerCard.append(el('strong', '快速定位收款账户'), pickerRow, pickerSelected, pickerResults, entResults);
    shell.append(pickerCard);

    const form = el('form');
    form.className = 'library-form prism-wa-form';
    const kind = el('select');
    for (const [value, name] of [
      ['user', '个人钱包'],
      ['enterprise', '企业钱包'],
    ]) {
      const o = el('option', name);
      o.value = value;
      kind.append(o);
    }
    input(form, '收款钱包', kind).value = draft?.owner_type || 'user';
    const target = input(form, '钱包所属账号或企业编号', el('input'));
    target.inputMode = 'numeric';
    target.pattern = '[1-9][0-9]*';
    target.required = true;
    target.value = draft?.owner_id || '';

    const balancePreview = el('dl', null, 'prism-wa-facts prism-wa-balance-preview');
    balancePreview.hidden = true;
    let currentTargetAvailMilli = null;
    const renderProjectedBalance = () => {
      if (currentTargetAvailMilli === null) return;
      const amtRaw = String(amount?.value || '').trim();
      let addMilli = 0n;
      if (/^[0-9]+([.][0-9]{1,3})?$/.test(amtRaw)) {
        const [iPart, fPart = ''] = amtRaw.split('.');
        addMilli = BigInt(iPart) * 1000n + BigInt(fPart.padEnd(3, '0'));
      }
      const afterMilli = currentTargetAvailMilli + addMilli;
      balancePreview.hidden = false;
      balancePreview.replaceChildren(
        ...facts([
          ['充值前可用余额', credit(currentTargetAvailMilli) + ' 积分'],
          ['充值后预计余额', credit(afterMilli) + ' 积分'],
        ]).childNodes,
      );
    };
    async function fetchTargetBalance(ownerType, ownerId) {
      if (!/^[1-9][0-9]*$/.test(String(ownerId || '').trim())) return;
      try {
        const res = await command({
          action: 'target_balance',
          owner_type: ownerType,
          owner_id: String(ownerId).trim(),
        });
        if (!valid(n) || !res || res.available_milli == null) return;
        currentTargetAvailMilli = BigInt(String(res.available_milli));
        renderProjectedBalance();
      } catch {
        /* Silently skip when endpoint or mock does not expose target_balance. */
      }
    }
    const balLookupRow = el('div', null, 'prism-wa-reasons');
    const balLookupBtn = button('查询当前余额', () => {
      void fetchTargetBalance(kind.value, target.value);
    }, 'prism-wa-preset-chip');
    balLookupRow.append(balLookupBtn);
    form.append(balLookupRow, balancePreview);

    const amount = input(form, '赠送积分', el('input'));
    amount.inputMode = 'decimal';
    amount.pattern = '[0-9]+([.][0-9]{1,3})?';
    amount.required = true;
    amount.value = draft?.amount_raw || (draft?.amount_milli ? credit(draft.amount_milli).replaceAll(',', '') : '');
    amount.addEventListener('input', renderProjectedBalance);

    const presetRow = el('div', null, 'prism-wa-presets');
    for (const [val, label] of PRESET_AMOUNTS) {
      presetRow.append(button(label, () => {
        amount.value = val;
        renderProjectedBalance();
        amount.focus();
      }, 'prism-wa-preset-chip'));
    }
    form.append(presetRow);

    const why = input(form, '发放原因', el('textarea'));
    why.required = true;
    why.maxLength = 500;
    why.value = draft?.reason || '';

    const reasonRow = el('div', null, 'prism-wa-reasons');
    for (const reasonLabel of PRESET_REASONS) {
      reasonRow.append(button(reasonLabel, () => {
        why.value = reasonLabel;
      }, 'prism-wa-preset-chip'));
    }
    form.append(reasonRow);

    async function loadUserEnterprises(uid) {
      entResults.replaceChildren();
      if (kind.value !== 'enterprise' || !/^[1-9][0-9]*$/.test(String(uid || ''))) return;
      try {
        const res = await command({ action: 'user_enterprises', user_id: String(uid) });
        if (!valid(n)) return;
        const rows = Array.isArray(res?.items) ? res.items : [];
        if (!rows.length) {
          entResults.append(el('small', '该用户名下暂无关联企业，可切换为「个人钱包」或手动填写企业编号。'));
          return;
        }
        entResults.append(el('small', '名下企业（点击填入企业编号）：'));
        for (const comp of rows) {
          entResults.append(button(`${comp.name || '企业'} #${comp.id}`, () => {
            target.value = String(comp.id);
            pickerSelected.textContent = `已选企业：${comp.name || '企业'} (#${comp.id})`;
            pickerSelected.hidden = false;
            void fetchTargetBalance('enterprise', comp.id);
          }, 'prism-wa-user-chip'));
        }
      } catch {
        /* Keep manual enterprise ID entry usable even when lookup fails. */
      }
    }

    async function runUserSearch() {
      if (!valid(n) || pickerBtn.disabled) return;
      pickerBtn.disabled = true;
      pickerResults.replaceChildren(el('small', '正在查找用户…'));
      try {
        const res = await command({ action: 'search_users', keyword: pickerInput.value.trim() });
        if (!valid(n)) return;
        const items = Array.isArray(res?.items) ? res.items : [];
        pickerResults.replaceChildren();
        if (!items.length) {
          pickerResults.append(el('small', '未找到匹配用户，请尝试其他关键词或直接填写编号。'));
          return;
        }
        for (const u of items) {
          const disp = u.nickname ? `${u.nickname} (${u.username})` : u.username;
          const chip = button(`${disp} · #${u.id}`, () => {
            pickerSelected.textContent = `已选收款人：${disp} (#${u.id})`;
            pickerSelected.hidden = false;
            if (kind.value === 'user') {
              target.value = String(u.id);
              void fetchTargetBalance('user', u.id);
            } else {
              void loadUserEnterprises(u.id);
            }
          }, 'prism-wa-user-chip');
          pickerResults.append(chip);
        }
      } catch (err) {
        if (valid(n)) {
          pickerResults.replaceChildren(el('small', String(err?.message || err || '查询用户失败，可直接填写编号。')));
        }
      } finally {
        if (valid(n)) pickerBtn.disabled = false;
      }
    }

    kind.addEventListener('change', () => {
      if (kind.value === 'user') entResults.replaceChildren();
    });
    pickerInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        void runUserSearch();
      }
    });

    const next = el('button', '核对发放', 'primary');
    next.type = 'submit';
    form.append(next);
    shell.append(form);
    body.append(shell);
    if (pending)
      status.textContent =
        '有一笔待确认的请求。可按原内容重试，或按请求号查看回执。';
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!valid(n) || lock || !form.reportValidity()) return;
      try {
        const [integer, fraction = ''] = amount.value.split('.');
        const milli = BigInt(integer) * 1000n + BigInt(fraction.padEnd(3, '0'));
        if (
          milli < 1n ||
          milli > 9223372036854775807n ||
          BigInt(target.value) > 9223372036854775807n ||
          !why.value.trim()
        )
          throw Error('请核对积分、编号与发放原因。');
        const data = {
          owner_type: kind.value,
          owner_id: target.value,
          amount_milli: String(milli),
          reason: why.value.trim(),
        };
        const hash = await digest(data);
        if (!valid(n)) return;
        if (pending && pending.hash !== hash)
          throw Error('内容与原请求不同，请核对原发放的对象、积分和原因。');
        confirmGrant(
          data,
          pending || { key: crypto.randomUUID(), hash },
          pending,
        );
      } catch (error) {
        if (valid(n)) status.textContent = String(error.message || error);
      }
    });
  }
  function confirmGrant(data, entry, pending) {
    const n = view('确认赠送积分');
    const send = button('确认发放', async () => {
      if (!valid(n) || lock) return;
      const write = ++writeEpoch;
      busy(true);
      send.disabled = true;
      back.disabled = true;
      try {
        // Store only the request reference and fingerprint; the reason and wallet details stay in memory.
        localStorage.setItem(keyName(), JSON.stringify(entry));
        status.textContent = '正在发放并核对回执…';
        const receipt = await command({
          action: 'issue',
          key: entry.key,
          ...data,
        });
        if (!valid(n)) return;
        if (
          receipt.decision === 'declined' ||
          (receipt.decision === 'before_send' && !pending)
        ) {
          localStorage.removeItem(keyName());
          grantForm(data);
          status.textContent = receipt.message;
          return;
        }
        if (receipt.decision === 'before_send') throw Error(receipt.message);
        localStorage.removeItem(keyName());
        result(receipt);
      } catch (error) {
        if (valid(n)) {
          status.textContent = String(error?.message || error);
          body.replaceChildren(
            button('查询本次回执', () => resume(entry, data)),
          );
        }
      } finally {
        if (write === writeEpoch) busy(false);
      }
    }, 'primary');
    const back = button('返回修改', () => grantForm(data, pending));
    const card = el('section', null, 'prism-wa-confirm-card');
    card.append(
      el('h3', credit(data.amount_milli) + ' 积分', 'prism-wa-amount-hero'),
      facts([
        ['收款钱包', accountName(data.owner_type) + ' #' + data.owner_id],
        ['发放原因', data.reason],
      ]),
    );
    const actRow = el('div', null, 'prism-wa-actions-row');
    actRow.append(back, send);
    body.append(card, actRow);
  }
  async function resume(entry, draft) {
    const n = view('核对发放回执');
    try {
      const receipt = await command({ action: 'receipt', key: entry.key });
      if (!valid(n)) return;
      if (receipt) {
        localStorage.removeItem(keyName());
        result(receipt);
        return;
      }
      status.textContent = '当前未查到已入账回执。请求号 ' + entry.key;
      body.append(
        button('重新查询', () => resume(entry, draft)),
        button('按原请求重试', () => grantForm(draft, entry)),
      );
    } catch (error) {
      if (valid(n)) {
        status.textContent = String(error?.message || error);
        body.append(button('重新查询', () => resume(entry, draft)));
      }
    }
  }
  function revoke(row) {
    const n = view('撤销历史赠予');
    body.append(
      el(
        'p',
        row.target +
          ' · ' +
          (row.enterprise ||
            (row.product === 'enterprise' ? '企业套餐' : '审查员会员')),
      ),
    );
    const form = el('form');
    form.className = 'library-form';
    const note = input(form, '撤销原因', el('textarea'));
    note.maxLength = 500;
    note.required = true;
    const back = button('取消', () => history()),
      apply = el('button', '确认撤销');
    apply.type = 'submit';
    form.append(back, apply);
    body.append(form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!valid(n) || lock || !note.value.trim()) return;
      const write = ++writeEpoch;
      busy(true);
      back.disabled = true;
      apply.disabled = true;
      try {
        await command({
          action: 'revoke',
          id: row.id,
          reason: note.value.trim(),
        });
        if (valid(n)) await history('已撤销。');
      } catch (error) {
        if (valid(n)) {
          status.textContent = String(error?.message || error);
          body.replaceChildren(button('刷新历史记录', () => history()));
        }
      } finally {
        if (write === writeEpoch) busy(false);
      }
    });
  }
  async function history(message = '') {
    const n = view('历史会员赠予');
    const topNav = el('div', null, 'prism-wa-top-nav');
    topNav.append(
      button('人工直接充值', () => grantForm(), 'prism-wa-tab'),
      button('历史会员赠予', () => { void history(); }, 'prism-wa-tab is-active'),
    );
    body.append(topNav);
    try {
      const { items } = await command({ action: 'history' });
      if (!valid(n)) return;
      status.textContent =
        message ||
        (items.length
          ? '最近 ' + items.length + ' 条记录'
          : '暂无历史赠予记录。');
      for (const row of items) {
        const details = el('details'),
          summary = el(
            'summary',
            row.target +
              ' · ' +
              (row.product === 'enterprise' ? '企业套餐' : '审查员会员'),
          );
        const dates = el('p', row.starts + ' — ' + row.ends);
        details.append(
          summary,
          dates,
          el('p', row.effective ? '生效中' : row.status === 'revoked' ? '已撤销' : '未生效或已过期'),
          el(
            'p',
            row.cap +
              ' Token / 月' +
              (row.seats ? ' · ' + row.seats + ' 席' : ''),
          ),
          el('p', row.enterprise || ''),
          el('p', row.reason || ''),
        );
        if (row.status === 'active')
          details.append(button('撤销赠予', () => revoke(row)));
        else if (row.revoke_reason) details.append(el('p', row.revoke_reason));
        body.append(details);
      }
    } catch (error) {
      if (valid(n)) {
        status.textContent = String(error?.message || error);
        body.append(button('重试', () => history()));
      }
    }
  }
  async function open(trigger, kind = 'grant', prefill = null) {
    const seq = ++turn;
    const current = await window.prismAccount.current();
    const uid = current?.id ?? current?.user_id;
    if (
      seq !== turn ||
      !uid ||
      current.scope !== window.prismAccount.scope()
    )
      return;
    who = { ...current, id: uid };
    origin = trigger;
    sheet.showModal();
    busy(false);
    if (kind === 'history') {
      void history();
      return;
    }
    try {
      const stored = localStorage.getItem(keyName());
      if (stored && !prefill) {
        void resume(JSON.parse(stored));
        return;
      }
      grantForm(prefill || undefined);
    } catch {
      view('赠送积分');
      status.textContent = '无法读取本机的待确认发放记录。';
    }
  }
  close.addEventListener('click', () => sheet.close());
  sheet.addEventListener('cancel', (e) => {
    if (lock) e.preventDefault();
  });
  sheet.addEventListener('close', () => {
    turn++;
    writeEpoch++;
    who = null;
    body.replaceChildren();
    status.textContent = '';
    if (origin?.isConnected) origin.focus();
    origin = null;
  });
  window.addEventListener('prism:account-changed', () => {
    turn++;
    if (sheet.open) sheet.close();
  });
  window.prismWalletAdmin = Object.freeze({ open });
})();
