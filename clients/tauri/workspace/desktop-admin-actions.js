(function desktopAdminActions() {
  'use strict';
  const sheet = document.createElement('dialog');
  sheet.id = 'desktop-admin-actions';
  sheet.className = 'desktop-finance-sheet';
  sheet.setAttribute('aria-labelledby', 'desktop-admin-actions-title');
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = String(text);
    return node;
  };
  const heading = el('h2');
  heading.id = 'desktop-admin-actions-title';
  const header = el('header');
  header.className = 'app-sheet-header';
  const content = el('div');
  content.className = 'dialog-content';
  const status = el('p');
  status.className = 'status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const body = el('div');
  body.className = 'dialog-content';
  const toolbar = el('div');
  toolbar.className = 'dialog-actions';
  function button(label, click) {
    const n = el('button', label);
    n.type = 'button';
    n.addEventListener('click', click);
    return n;
  }
  header.append(
    heading,
    button('关闭', () => sheet.close()),
  );
  content.append(toolbar, status, body);
  sheet.append(header, content);
  document.body.append(sheet);
  const sessionNo = { value: 0 };
  let viewScope = null,
    opener = null,
    mode = 'refunds',
    ticketPage = 1,
    ticketFilter = '',
    refundCursor = null,
    previousCursors = [];
  const states = {
    manual_review: '待人工复核',
    approved: '已批准，待渠道处理',
    rejected: '已拒绝',
    succeeded: '退款成功',
    failed: '失败',
    processing: '处理中',
    unknown: '待核对',
    pending: '待受理',
    resolved: '已解决',
    closed: '已关闭',
    paid: '已支付',
    refunded: '已退款',
    low: '低',
    medium: '中',
    high: '高',
    wallet: '积分钱包',
    alipay: '支付宝',
    wechat: '微信支付',
  };
  const display = (v) => states[v] || v || '—';
  function field(label, input) {
    const l = el('label', label);
    l.append(input);
    return l;
  }
  function choose(options, selected) {
    const s = el('select');
    for (const [value, label] of options) {
      const o = el('option', label);
      o.value = value;
      s.append(o);
    }
    s.value = selected;
    return s;
  }
  function facts(rows) {
    const dl = el('dl');
    dl.className = 'desktop-finance-facts';
    for (const [label, value] of rows) {
      if (value === undefined || value === null || value === '') continue;
      dl.append(el('dt', label), el('dd', value));
    }
    return dl;
  }
  function amount(s, decimal, unit) {
    if (s == null || !/^\d+$/.test(String(s))) return '未提供';
    const n = BigInt(s),
      f = 10n ** BigInt(decimal),
      fraction = (n % f).toString().padStart(decimal, '0').replace(/0+$/, '');
    return (
      (n / f).toLocaleString('zh-CN') +
      (fraction ? '.' + fraction : '') +
      ' ' +
      unit
    );
  }
  const refundAmount = (r) =>
    r.channel === 'wallet'
      ? amount(r.amount_milli, 3, '积分')
      : amount(r.amount_fen, 2, '元');
  function clear(title, msg = '') {
    heading.textContent = title;
    toolbar.replaceChildren();
    body.replaceChildren();
    status.textContent = msg;
  }
  function still(seq) {
    return (
      sheet.open &&
      sessionNo.value === seq &&
      viewScope &&
      window.prismAccount?.scope() === viewScope
    );
  }
  function invoke(request) {
    return window.__TAURI__.core.invoke('workspace_admin_actions', {
      scope: viewScope,
      request,
    });
  }
  function errorText(e) {
    return typeof e === 'string' ? e : e?.message || '主站暂时无法读取。';
  }
  function navigation() {
    return button(mode === 'refunds' ? '返回待审清单' : '返回工单清单', () =>
      list(),
    );
  }
  function start(title, message) {
    const seq = ++sessionNo.value;
    clear(title, message);
    return seq;
  }
  function readFailure(seq, e, retry) {
    if (!still(seq)) return;
    status.textContent = errorText(e);
    body.replaceChildren(button('重新读取', retry));
  }
  function ticketDetail(row) {
    const seq = start('工单处理');
    toolbar.append(navigation());
      const hero = el('section');
      hero.className = 'prism-report-hero';
      const heroTop = el('div');
      heroTop.className = 'prism-report-hero-top';
      const meta = el('div');
      meta.className = 'prism-report-hero-meta';
      meta.append(el('h3', row.title || `工单 #${row.id}`), el('small', `分类：${row.category || '默认'} · 优先级：${display(row.priority)}`));
      const pill = el('span', display(row.status));
      pill.className = 'prism-score-pill';
      pill.dataset.tier = ['resolved', 'closed'].includes(row.status) ? 'good' : 'warn';
      heroTop.append(meta, pill);
      hero.append(heroTop);
      if (window.prismUX?.copyButton) {
        const actRow = el('div');
        actRow.className = 'prism-detail-quick-actions';
        actRow.append(window.prismUX.copyButton(String(row.id), '复制工单编号'));
        hero.append(actRow);
      }
      body.append(hero);
      body.append(
      facts([
        ['工单编号', row.id],
        ['标题', row.title],
        ['分类', row.category],
        ['当前状态', display(row.status)],
        ['优先级', display(row.priority)],
        ['说明', row.description],
        ['已有回复', row.admin_reply],
        ['处理人编号', row.handled_by],
        ['处理时间', row.handled_at],
      ]),
    );
    const form = el('form');
    form.className = 'dialog-content';
    const st = choose(
      Object.entries({
        pending: '待受理',
        processing: '处理中',
        resolved: '已解决',
        closed: '已关闭',
      }),
      row.status,
    );
    const pr = choose(
      [
        ['low', '低'],
        ['medium', '中'],
        ['high', '高'],
      ],
      row.priority,
    );
    const reply = el('textarea');
    reply.maxLength = 50000;
    reply.rows = 3;
    reply.value = row.admin_reply || '';
    const submit = el('button', '核对工单变更');
    submit.type = 'submit';
    form.append(
      field('处理状态', st),
      field('优先级', pr),
      field('管理员回复', reply),
      submit,
    );
    body.append(form);
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!still(seq)) return;
      const req = { action: 'handle_ticket', id: row.id };
      if (st.value !== row.status) req.status = st.value;
      if (pr.value !== row.priority) req.priority = pr.value;
      if (reply.value.trim() !== (row.admin_reply || '')) {
        if (!reply.value.trim()) {
          status.textContent = '请输入回复内容。';
          return;
        }
        req.reply = reply.value.trim();
      }
      if (Object.keys(req).length === 2) {
        status.textContent = '当前没有变更。';
        return;
      }
      const confirm = start('确认处理工单');
      toolbar.append(button('返回详情', () => ticketDetail(row)));
      body.append(
        facts([
          ['工单', row.title],
          ['编号', row.id],
          ['新状态', req.status && display(req.status)],
          ['新优先级', req.priority && display(req.priority)],
          ['新回复', req.reply],
        ]),
        button('确认提交变更', async () => {
          if (!still(confirm)) return;
          const sending = start('工单处理', '正在提交…');
          try {
            await invoke(req);
            if (still(sending)) await readTicket(row.id, '已收到提交回执。');
          } catch (ex) {
            if (still(sending))
              await readTicket(row.id, '提交结果待核对。' + errorText(ex));
          }
        }),
      );
    };
  }
  async function readTicket(id, notice = '') {
    const seq = start('工单详情', notice + '正在重新读取…');
    toolbar.append(navigation());
    try {
      const row = await invoke({ action: 'ticket', id });
      if (!still(seq)) return;
      ticketDetail(row);
      status.textContent = notice ? '已回读当前工单。' + notice : '';
    } catch (e) {
      if (!still(seq)) return;
      status.textContent = notice + errorText(e);
      body.replaceChildren(
        button('重新读取工单', () => readTicket(id, notice)),
      );
    }
  }
  function summarizeReceipt(row) {
    const ledger = {
      verified: '已核对原付款拆分、退回批次和金额',
      incomplete: '尚未核得完整退款入账凭据',
      not_applicable: '本次单据无钱包退款入账核验',
    };
    return facts([
      ['退款单号', row.refund_no],
      ['原订单号', row.order_no],
      ['渠道', display(row.channel)],
      ['退款状态', display(row.status)],
      ['订单状态', display(row.order_status)],
      ['支付状态', display(row.payment_status)],
      ['渠道反馈', row.provider_status],
      ['审核意见', row.review_note],
      ['审核人编号', row.reviewed_by],
      ['账本核对', ledger[row.ledger_state] || '未核对'],
      [
        '已核验入账',
        row.ledger_state === 'verified'
          ? amount(row.verified_milli, 3, '积分')
          : null,
      ],
      ['更新时间', row.updated_at],
    ]);
  }
  async function receipt(no, ack, prefix = '') {
    const seq = start('退款审核回执', '正在回读原单…');
    toolbar.append(navigation());
    if (ack)
      body.append(
        facts([
          ['审核回执单号', ack.refund_no],
          ['原订单号', ack.order_no],
          ['受理后退款状态', display(ack.status)],
          ['审核意见', ack.review_note],
        ]),
      );
    try {
      const row = await invoke({ action: 'refund_receipt', refund_no: no });
      if (!still(seq)) return;
      status.textContent = '已从主站重新读取。';
      body.replaceChildren(
        summarizeReceipt(row),
        button('刷新回执', () => receipt(no, ack, prefix)),
      );
    } catch (e) {
      if (!still(seq)) return;
      status.textContent =
        (ack ? '已收到审核回执。' : prefix) +
        '独立回读暂不可用。' +
        errorText(e);
      body.append(
        el('p', '退款单号 ' + no),
        button('重新读取回执', () => receipt(no, ack, prefix)),
      );
    }
  }
  function review(row) {
    const seq = start('审核退款申请');
    toolbar.append(navigation());
    body.append(
      facts([
        ['退款单号', row.refund_no],
        ['原订单号', row.order_no],
        ['支付渠道', display(row.channel)],
        ['应退金额', refundAmount(row)],
        ['当前状态', display(row.status)],
        ['申请原因', row.reason],
        ['原审核意见', row.review_note],
        ['渠道状态', row.provider_status],
      ]),
    );
    if (
      row.requires_reconciliation ||
      !['approved', 'manual_review'].includes(row.status)
    ) {
      status.textContent = '该单据当前需回读状态。';
      return;
    }
    const form = el('form');
    form.className = 'dialog-content';
    const dec = choose(
      [
        ['', '请选择'],
        ['approve', '批准'],
        ['reject', '拒绝'],
      ],
      '',
    );
    dec.required = true;
    const reason = el('textarea');
    reason.required = true;
    reason.maxLength = 500;
    reason.rows = 3;
    const next = el('button', '核对审核决定');
    next.type = 'submit';
    form.append(field('审核决定', dec), field('审核说明', reason), next);
    body.append(form);
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!still(seq)) return;
      const note = reason.value.trim();
      if (!note || /[\u0000-\u001f\u007f]/.test(note)) {
        status.textContent = '请填写单行审核说明，最多 500 字。';
        return;
      }
      const decision = dec.value,
        stamp = start('确认退款审核决定');
      toolbar.append(button('返回申请', () => review(row)));
      const approved = decision === 'approve';
      body.append(
        facts([
          ['退款单号', row.refund_no],
          ['原订单号', row.order_no],
          ['金额', refundAmount(row)],
          ['决定', approved ? '批准' : '拒绝'],
          ['说明', note],
        ]),
      );
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      const choice = field(
        approved && row.channel === 'wallet'
          ? '我已核对单号及积分，确认由主站按原批次返还。'
          : '我已核对单号、金额及审核决定。',
        checkbox,
      );
      const submit = button('确认' + (approved ? '批准' : '拒绝'), async () => {
        if (!still(stamp) || !checkbox.checked) return;
        const before = start('退款审核', '正在提交决定…');
        let ack;
        try {
          ack = await invoke({
            action: 'decide_refund',
            refund_no: row.refund_no,
            decision,
            reason: note,
            confirmed: true,
          });
        } catch (ex) {
          if (still(before))
            await receipt(
              row.refund_no,
              null,
              '提交结果待核对。' + errorText(ex) + ' ',
            );
          return;
        }
        if (still(before)) await receipt(row.refund_no, ack);
      });
      submit.disabled = true;
      checkbox.onchange = () => {
        submit.disabled = !checkbox.checked;
      };
      body.append(choice, submit);
      checkbox.focus();
    };
  }
  async function list() {
    const refund = mode === 'refunds',
      seq = start(refund ? '财务复核与退款' : '工单与反馈处理', '正在读取…');
    const req = refund
      ? { action: 'refunds', before_id: refundCursor }
      : { action: 'tickets', page: ticketPage, status: ticketFilter || null };
    if (refund) {
      const lookup = el('form');
      lookup.className = 'dialog-actions';
      const no = el('input');
      no.required = true;
      no.maxLength = 64;
      no.pattern = '[A-Za-z0-9_\\-]+';
      no.placeholder = '输入本人审核的退款单号';
      const submit = el('button', '查审核回执');
      submit.type = 'submit';
      lookup.append(field('退款单号', no), submit);
      lookup.onsubmit = (e) => {
        e.preventDefault();
        if (still(seq)) void receipt(no.value.trim(), null);
      };
      toolbar.append(lookup);
    } else {
      const st = choose(
        [
          ['', '全部'],
          ['pending', '待受理'],
          ['processing', '处理中'],
          ['resolved', '已解决'],
          ['closed', '已关闭'],
        ],
        ticketFilter,
      );
      st.onchange = () => {
        ticketFilter = st.value;
        ticketPage = 1;
        void list();
      };
      toolbar.append(field('筛选状态', st));
    }
    try {
      const data = await invoke(req);
      if (!still(seq)) return;
      status.textContent = data.items.length ? '' : '暂无符合条件的记录。';
      const items = el('ul');
      items.className = 'activity-list';
      for (const row of data.items) {
        const li = el('li');
        const label = refund
          ? row.refund_no + ' · ' + refundAmount(row)
          : '#' + row.id + ' · ' + row.title;
        const open = button(label, () =>
          refund ? review(row) : readTicket(row.id),
        );
        open.className = 'desktop-finance-row';
        open.append(
          el(
            'small',
            refund
              ? display(row.channel) + ' · ' + display(row.status)
              : display(row.status) + ' · ' + display(row.priority),
          ),
        );
        li.append(open);
        items.append(li);
      }
      body.append(items);
      if (refund) {
        if (previousCursors.length)
          body.append(
            button('上一页', () => {
              refundCursor = previousCursors.pop();
              void list();
            }),
          );
        if (data.next_before_id)
          body.append(
            button('下一页', () => {
              previousCursors.push(refundCursor);
              refundCursor = data.next_before_id;
              void list();
            }),
          );
      } else {
        if (ticketPage > 1)
          body.append(
            button('上一页', () => {
              ticketPage--;
              void list();
            }),
          );
        if (data.has_more)
          body.append(
            button('下一页', () => {
              ticketPage++;
              void list();
            }),
          );
      }
      toolbar.append(button('刷新清单', () => list()));
    } catch (e) {
      readFailure(seq, e, list);
    }
  }
  window.openPrismAdminActions = async (trigger, section = 'refunds') => {
    if (!['refunds', 'tickets'].includes(section)) return;
    const request = ++sessionNo.value;
    const acct = await window.prismAccount.current().catch(() => null);
    if (
      request !== sessionNo.value ||
      !acct
    )
      return;
    viewScope = acct.scope;
    mode = section;
    opener = trigger;
    ticketPage = 1;
    ticketFilter = '';
    previousCursors = [];
    refundCursor = null;
    if (!sheet.open) sheet.showModal();
    void list();
  };
  window.addEventListener('prism:account-changed', () => {
    if (sheet.open) sheet.close();
  });
  sheet.addEventListener('close', () => {
    ++sessionNo.value;
    viewScope = null;
    clear('');
    const next = opener;
    opener = null;
    if (next?.isConnected && next.getClientRects().length)
      next.focus({ preventScroll: true });
  });
})();
