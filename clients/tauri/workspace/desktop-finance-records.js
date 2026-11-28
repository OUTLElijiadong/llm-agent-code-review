(() => {
  'use strict';
  const titles = {
    reservations: '模型账本对账',
    reservationEvents: '预占处理历史',
    statements: '渠道账单对账',
    statementRows: '渠道账单明细',
    rowEvents: '明细审阅记录',
    catalogs: '模型费率目录',
    ledgerReviews: '账本待复核',
    ledgerDetail: '账本提案',
    rateReviews: '费率待复核',
    rateDetail: '待审费率',
    rateCancellations: '待审取消申请',
    futureRates: '即将生效的费率',
    refundReviews: '退款待审核',
  };
  const rootViews = [
    'reservations',
    'statements',
    'catalogs',
    'ledgerReviews',
    'rateReviews',
    'refundReviews',
  ];
  const labels = {
    request_key_suffix: '请求尾号',
    tool_name: '工具',
    held_milli: '冻结积分',
    gross_milli: '总积分',
    subsidized_milli: '平台承担积分',
    user_id: '账户编号',
    enterprise_id: '企业编号',
    group_id: '小组编号',
    server_tool_search_calls: '搜索次数',
    server_tool_fetch_calls: '读取次数',
    tool_cost_cny_micros_per_success: '单次成本',
    tool_price_milli_per_success: '单次积分',
    provider_attempt_started_at: '发起调用时间',
    usage_kind: '用量类别',
    usage_state: '用量状态',
    model_search_calls_evidence: '搜索计数凭据',
    model_fetch_calls_evidence: '读取计数凭据',
    bill_date: '账单日期',
    channel: '渠道',
    bill_type: '账单类型',
    source_origin: '来源',
    file_name: '文件名称',
    id: '编号',
    row_count: '明细数',
    payment_total_fen: '支付总额',
    refund_total_fen: '退款总额',
    received_total_fen: '实收总额',
    received_missing_count: '缺少实收金额的笔数',
    fee_total_micros: '手续费合计',
    fee_missing_count: '缺少手续费的笔数',
    imported_at: '导入时间',
    imported_by: '导入人编号',
    file_sha256: '文件 SHA-256',
    parser_version: '解析器版本',
    file_size: '文件大小（字节）',
    provider_hash_type: '渠道摘要算法',
    provider_hash_value: '渠道摘要',
    source_line_number: '来源行号',
    record_type: '记录类型',
    currency: '币种',
    order_no: '订单号',
    provider_trade_id: '渠道交易号',
    refund_no: '退款单号',
    provider_refund_id: '渠道退款号',
    provider_status: '渠道状态',
    amount_fen: '渠道金额',
    local_amount_fen: '本地订单金额',
    received_fen: '实收金额',
    fee_micros: '手续费',
    local_order_status: '本地订单状态',
    local_refund_no: '本地退款单号',
    local_trade_id: '本地交易号',
    local_provider_refund_id: '本地渠道退款号',
    local_refund_status: '本地退款状态',
    local_refund_amount_fen: '本地退款金额',
    discrepancy_code: '匹配结果',
    review_status: '审阅状态',
    last_reviewed_by: '最近审阅人',
    last_reviewed_at: '最近审阅时间',
    last_review_note: '最近审阅意见',
    version_key: '版本',
    status: '状态',
    effective_at: '生效时间',
    credit_pack_price_fen: '积分包价格',
    credit_pack_credits: '积分包点数',
    fx_cny_per_usd: '汇率（人民币/美元）',
    approved_at: '通过时间',
    created_at: '创建时间',
    approved_by: '批准人',
    rejected_by: '驳回人',
    rejected_at: '驳回时间',
    canceled_by: '取消人',
    canceled_at: '取消时间',
    created_by: '创建人',
    change_note: '变更说明',
    transition_note: '流转说明',
    model_name: '模型',
    pricing_version: '计价版本',
    source_url: '美元模型价格来源',
    source_checked_at: '价格核对时间',
    model_cny_source_url: '人民币模型价格来源',
    model_cny_source_checked_at: '人民币模型价格核对时间',
    fx_source_url: '汇率来源',
    fx_source_checked_at: '汇率核对时间',
    source_sha256: '来源 SHA-256',
    input_rate_numerator: '输入费率分子（毫积分）',
    input_rate_denominator: '输入费率分母（Token）',
    output_rate_numerator: '输出费率分子（毫积分）',
    output_rate_denominator: '输出费率分母（Token）',
    provider_input_usd_micros_per_million: '每百万输入 Token 成本（美元）',
    provider_output_usd_micros_per_million: '每百万输出 Token 成本（美元）',
    provider_input_cny_micros_per_million: '每百万输入 Token 成本（人民币）',
    provider_output_cny_micros_per_million: '每百万输出 Token 成本（人民币）',
    tool_cny_source_url: '工具人民币成本来源',
    tool_cny_source_checked_at: '工具人民币成本核对时间',
    tool_usd_source_url: '工具美元成本来源',
    tool_usd_source_checked_at: '工具美元成本核对时间',
    tool_search_cost_cny_micros_per_success: '搜索单次成本',
    tool_fetch_cost_cny_micros_per_success: '读取单次成本',
    tool_search_price_milli_per_success: '搜索单次积分',
    tool_fetch_price_milli_per_success: '读取单次积分',
    minimum_direct_margin_bps: '最低直接毛利率（基点）',
    requested_milli: '预占积分',
    actual_milli: '实际积分',
    amount_milli: '钱包积分',
    reason: '退款原因',
    product: '商品',
    amount: '金额',
    attempt_count: '处理次数',
    review_note: '审核说明',
    reviewed_by: '审核人',
    requires_reconciliation: '需要对账',
    updated_at: '更新时间',
    completed_at: '完成时间',
    billable_kind: '计量种类',
    decision: '处理结果',
    resolution: '处理方式',
    related_event_id: '关联事件',
    actor_id: '操作人编号',
    reservation_id: '预占编号',
    note: '备注',
    provider_request_id: '模型请求号',
    input_tokens: '输入 Token',
    output_tokens: '输出 Token',
    tool_successful_calls: '成功工具调用',
    evidence_reference: '依据',
    evidence_sha256: '依据 SHA-256',
    action: '操作',
    catalog_id: '目录编号',
    proposed_by: '提案人',
    proposal_note: '提案原因',
    proposed_at: '提案时间',
    decided_by: '处理人',
    decision_note: '处理说明',
    decided_at: '处理时间',
  };
  const words = {
    model: '模型',
    search: '搜索',
    fetch: '读取',
    reserved: '已预占',
    reviewed: '已核对',
    wechat: '微信支付',
    alipay: '支付宝',
    wallet: '积分钱包',
    draft: '草案',
    approved: '已批准',
    rejected: '已驳回',
    canceled: '已取消',
    cancelled: '已取消',
    pending: '待处理',
    unknown: '待对账',
    manual_review: '待人工审核',
    proposed: '已提案',
    processing: '处理中',
    requested: '待处理',
    succeeded: '已成功',
    failed: '失败',
    paid: '已支付',
    refunded: '已退款',
    pending_payment: '待支付',
    not_started: '未发起',
    matched: '已匹配',
    unreviewed: '未审阅',
    acknowledge: '已知悉',
    investigating: '处理中',
    resolved_external: '渠道侧已处理',
    trade: '交易账单',
    ALL: '全部交易',
    SUCCESS: '成功交易',
    REFUND: '退款交易',
    payment: '支付',
    refund: '退款',
    manual_upload: '手动上传',
    alipay_api: '支付宝 API',
    wechat_api: '微信支付 API',
    enterprise_create: '企业首购',
    enterprise_renew: '企业续费',
    personal_credits: '个人积分充值',
    enterprise_credits: '企业积分充值',
    reviewer_month: '审查员月度会员',
  };
  const discrepancies = {
    matched: '已匹配',
    provider_payment_without_local_order: '渠道有支付，本地无订单',
    provider_payment_not_applied: '渠道成功，本地未入账',
    payment_channel_mismatch: '支付渠道不一致',
    payment_amount_mismatch: '支付金额不一致',
    payment_trade_id_mismatch: '交易号不一致',
    provider_refund_without_local_order: '渠道有退款，本地无订单',
    refund_channel_mismatch: '退款渠道不一致',
    provider_refund_without_local_refund: '渠道有退款，本地无退款单',
    provider_refund_succeeded_local_pending: '渠道退款成功，本地未完成',
    local_refund_completed_provider_not_success: '本地退款完成，渠道未成功',
    refund_amount_mismatch: '退款金额不一致',
    refund_no_mismatch: '退款单号不一致',
    refund_provider_id_mismatch: '渠道退款号不一致',
    local_refund_provider_id_missing: '本地未记录渠道退款号',
    refund_trade_id_mismatch: '退款交易号不一致',
    local_payment_event_missing: '本地缺少对应支付事件',
    refund_processing: '渠道退款处理中',
    refund_status_mismatch: '渠道与本地退款状态不一致',
    provider_refund_status_unknown: '渠道退款状态未知',
    unsupported_currency: '非人民币币种',
    local_payment_missing_from_statement_candidate: '本地有支付、账单无记录（候选）',
    local_refund_missing_from_statement_candidate: '本地有退款、账单无记录（候选）',
  };
  function el(tag, text, cls) {
    const item = document.createElement(tag);
    if (text != null) item.textContent = text;
    if (cls) item.className = cls;
    return item;
  }
  function button(text, fn) {
    const b = el('button', text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }
  function scaled(value, digits, unit) {
    if (!/^-?\d+$/.test(String(value))) return '—';
    const n = BigInt(value),
      abs = n < 0n ? -n : n,
      base = 10n ** BigInt(digits);
    return (
      (n < 0n ? '−' : '') +
      (abs / base).toLocaleString('zh-CN') +
      '.' +
      (abs % base).toString().padStart(digits, '0') +
      ' ' +
      unit
    );
  }
  function value(key, v) {
    if (v == null || v === '') return '—';
    if (key.endsWith('_fen')) return scaled(v, 2, '元');
    if (key.includes('_micros')) return scaled(v, 6, key.includes('_usd_') ? '美元' : '元');
    if (key.includes('_milli') && !key.includes('_million')) return scaled(v, 3, '积分');
    if (key.endsWith('_at')) {
      const date = new Date(/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(v) ? v + 'Z' : v);
      if (Number.isFinite(+date))
        return new Intl.DateTimeFormat('zh-CN', {
          timeZone: 'Asia/Shanghai',
          dateStyle: 'short',
          timeStyle: 'medium',
        }).format(date);
    }
    if (typeof v === 'boolean') return v ? '是' : '否';
    const translate = [
      'channel',
      'bill_type',
      'source_origin',
      'record_type',
      'provider_status',
      'local_order_status',
      'local_refund_status',
      'status',
      'decision',
      'resolution',
      'billable_kind',
      'product',
      'review_status',
      'discrepancy_code',
      'action',
    ];
    return translate.includes(key) ? words[v] || discrepancies[v] || String(v) : String(v);
  }
  const sheet = el('dialog', null, 'desktop-finance-dialog');
  sheet.id = 'desktop-finance-records';
  sheet.setAttribute('aria-labelledby', 'finance-records-title');
  const content = el('div', null, 'dialog-content'),
    head = el('div', null, 'desktop-account-heading'),
    heading = el('h2');
  heading.id = 'finance-records-title';
  const tools = el('div', null, 'sheet-actions'),
    status = el('p', null, 'status'),
    body = el('div'),
    paging = el('div', null, 'sheet-actions');
  status.setAttribute('role', 'status');
  head.append(
    heading,
    button('关闭', () => sheet.close()),
  );
  content.append(head, tools, status, body, paging);
  sheet.append(content);
  document.body.append(sheet);
  let stack = [],
    scope = '',
    revision = 0,
    opener;
  const current = () => stack[stack.length - 1];
  const isCurrent = (v) => sheet.open && v === revision;
  const page = (view, params = {}) => ({
    view,
    params,
    keyword: '',
    rows: null,
    choices: [],
    more: null,
  });
  const add = (state) => {
    stack.push(state);
    void show();
  };
  const back = () => {
    stack.pop();
    void show();
  };
  function facts(data) {
    const dl = el('dl', null, 'desktop-finance-facts');
    for (const [k, label] of Object.entries(labels)) {
      if (
        data[k] == null ||
        (data.channel === 'wallet' && k === 'amount_fen') ||
        typeof data[k] === 'object'
      )
        continue;
      dl.append(el('dt', label), el('dd', value(k, data[k])));
    }
    return dl;
  }
  function sections(data) {
    const out = document.createDocumentFragment();
    out.append(facts(data));
    for (const [k, label] of [
      ['reservation', '预占'],
      ['proposal', '提案'],
      ['pending_proposal', '待复核提案'],
      ['catalog', '关联费率目录'],
    ]) {
      if (data[k]) out.append(el('h3', label), sections(data[k]));
    }
    for (const [k, label] of [
      ['items', '模型价格'],
      ['events', '变更记录'],
    ]) {
      if (Array.isArray(data[k]))
        for (const item of data[k]) out.append(el('h3', item.model_name || label), facts(item));
    }
    for (const [k, label] of [
      ['settlement_block_reasons', '结算情况'],
      ['release_block_reasons', '释放情况'],
    ]) {
      if (data[k]?.length) {
        const list = el('ul');
        for (const note of data[k]) list.append(el('li', note));
        out.append(el('h3', label), list);
      }
    }
    if (data.margin_bps) {
      const dl = el('dl', null, 'desktop-finance-facts');
      for (const [model, margins] of Object.entries(data.margin_bps)) {
        dl.append(
          el('dt', model),
          el(
            'dd',
            '输入 ' +
              scaled(margins.input_bps, 2, '%') +
              ' · 输出 ' +
              scaled(margins.output_bps, 2, '%'),
          ),
        );
      }
      if (dl.childElementCount) out.append(el('h3', '直采毛利'), dl);
    }
    if (data.tool_margin_bps)
      out.append(
        el(
          'p',
          '搜索毛利 ' +
            scaled(data.tool_margin_bps.search, 2, '%') +
            ' · 读取毛利 ' +
            scaled(data.tool_margin_bps.fetch, 2, '%'),
        ),
      );
    for (const [k, label] of [
      ['supplier_price_diff', '模型'],
      ['tool_supplier_price_diff', '工具'],
    ]) {
      const changes = data[k];
      if (changes && Array.isArray(changes.increases) && Array.isArray(changes.decreases))
        out.append(
          el(
            'p',
            label +
              '成本上涨 ' +
              changes.increases.length +
              ' 项，下降 ' +
              changes.decreases.length +
              ' 项',
          ),
        );
    }
    return out;
  }
  function summary(r) {
    if (r.reservation)
      return [
        r.reservation.model_name,
        '预占 #' + r.reservation.id,
        value('requested_milli', r.reservation.requested_milli),
      ];
    if (r.request_key_suffix != null || r.billable_kind)
      return [
        r.model_name || r.tool_name || '预占',
        '#' + r.id,
        value('status', r.status),
        value('held_milli', r.held_milli),
      ];
    if (r.refund_no)
      return [
        r.refund_no,
        value('status', r.status || r.review_status),
        r.channel === 'wallet'
          ? value('amount_milli', r.amount_milli)
          : value('amount_fen', r.amount_fen),
      ];
    if (r.bill_date) return [r.bill_date, value('channel', r.channel), r.row_count + ' 条明细'];
    if (r.order_no)
      return [
        r.order_no,
        value('discrepancy_code', r.discrepancy_code),
        value('review_status', r.review_status),
      ];
    if (r.catalog) return [r.catalog.version_key, value('status', r.status), r.proposal_note];
    if (r.version_key)
      return [r.version_key, value('status', r.status), value('effective_at', r.effective_at)];
    return [r.decision ? value('decision', r.decision) : '#' + r.id, r.note || r.record_type || ''];
  }
  function choice(text, options, selected, select) {
    const box = el('select');
    box.setAttribute('aria-label', text);
    for (const [v, label] of options) {
      const option = el('option', label);
      option.value = v;
      box.append(option);
    }
    box.value = selected || '';
    box.addEventListener('change', () => select(box.value));
    return box;
  }
  function displayDetail(s, row) {
    if (s.view === 'ledgerReviews') return add(page('ledgerDetail', { id: row.reservation.id }));
    if (s.view === 'rateReviews') return add(page('rateDetail', { id: row.id }));
    add({ ...page(s.view), detail: row, source: s.view, batchId: s.params.id });
  }
  function render(s) {
    const focusBefore = document.activeElement;
    tools.replaceChildren();
    paging.replaceChildren();
    body.replaceChildren();
    heading.textContent = titles[s.view];
    if (stack.length > 1) tools.append(button('返回', back));
    if (s.detail || s.view === 'ledgerDetail' || s.view === 'rateDetail') {
      body.append(sections(s.detail || s.payload));
      status.textContent = '';
      if (s.source === 'reservations')
        tools.append(button('查看处理历史', () => add(page('reservationEvents', { id: s.detail.id }))));
      if (s.source === 'statements')
        tools.append(button('查看账单明细', () => add(page('statementRows', { id: s.detail.id }))));
      if (s.source === 'statementRows')
        tools.append(button('审阅记录', () => add({ ...page('rowEvents', { id: s.detail.id }), batchId: s.batchId })));
      return;
    }
    if (s.view === 'rateReviews')
      tools.append(
        button('取消申请', () => add(page('rateCancellations'))),
        button('即将生效', () => add(page('futureRates'))),
      );
    const filter = (k, v) => {
      s.params = { ...s.params, offset: 0 };
      delete s.params[k];
      if (v) s.params[k] = v;
      s.choices = [];
      s.rows = null;
      void show();
    };
    if (s.view === 'reservations')
      tools.append(
        choice(
          '预占状态',
          [['', '全部预占状态'], ...['reserved', 'unknown', 'reviewed'].map((v) => [v, words[v]])],
          s.params.status,
          (v) => filter('status', v),
        ),
        choice(
          '计量种类',
          [['', '全部计量种类'], ...['model', 'search', 'fetch'].map((v) => [v, words[v]])],
          s.params.billable_kind,
          (v) => filter('billable_kind', v),
        ),
      );
    if (s.view === 'statements')
      tools.append(
        choice(
          '渠道',
          [
            ['', '全部渠道'],
            ['alipay', '支付宝'],
            ['wechat', '微信支付'],
          ],
          s.params.channel,
          (v) => filter('channel', v),
        ),
      );
    if (s.view === 'statementRows')
      tools.append(
        choice(
          '审阅状态',
          [
            ['', '全部状态'],
            ...['unreviewed', 'acknowledge', 'investigating', 'resolved_external'].map((v) => [
              v,
              words[v],
            ]),
          ],
          s.params.review_status,
          (v) => filter('review_status', v),
        ),
      );
    if (s.view === 'statementRows')
      tools.append(
        choice(
          '匹配结果',
          [['', '全部匹配结果'], ...Object.entries(discrepancies)],
          s.params.discrepancy_code,
          (v) => filter('discrepancy_code', v),
        ),
      );
    const input = el('input');
    input.type = 'search';
    input.placeholder = '筛选当前列表';
    input.setAttribute('aria-label', '筛选当前列表');
    input.value = s.keyword;
    tools.append(input);
    function renderRows() {
      body.replaceChildren();
      const query = s.keyword.trim().toLocaleLowerCase();
      const items = s.rows.filter(
        (r) => !query || summary(r).filter(Boolean).join(' ').toLocaleLowerCase().includes(query),
      );
      status.textContent = items.length
        ? '显示 ' + items.length + ' 条' + (s.total != null ? ' · 共 ' + s.total + ' 条' : '')
        : query
          ? '当前列表没有匹配记录'
          : '暂无记录';
      for (const row of items) {
        const texts = summary(row).filter((x) => x && x !== '—'),
          item = button('', () => displayDetail(s, row));
        item.className = 'desktop-finance-row';
        item.append(el('strong', texts[0]), el('small', texts.slice(1).join(' · ')));
        body.append(item);
      }
    }
    input.addEventListener('input', () => {
      s.keyword = input.value;
      renderRows();
    });
    renderRows();
    if (s.view === 'rowEvents' && s.batchId) {
      tools.append(button('添加审阅意见', () => editStatementReview(s)));
      if (s.notice) status.textContent = s.notice;
    }
    const move = (next) => {
      if (next) {
        s.choices.push({ ...s.params });
        s.params = { ...s.params, ...s.more };
      } else {
        s.params = s.choices.pop();
      }
      s.rows = null;
      void show();
    };
    tools.append(
      button('刷新', () => {
        s.rows = null;
        void show();
      }),
    );
    if (s.choices.length) paging.append(button('上一页', () => move(false)));
    if (s.more) paging.append(button('下一页', () => move(true)));
    if (!focusBefore?.isConnected) heading.focus();
  }
  function editStatementReview(s) {
    const seq = ++revision, latest = s.rows.at(-1)?.id ?? '0';
    tools.replaceChildren(button('取消', () => void show()));
    paging.replaceChildren();
    const form = el('form', null, 'dialog-content');
    const decision = choice('审阅决定', [['', '请选择'], ...['acknowledge', 'investigating', 'resolved_external']
      .map(v => [v, words[v]])], '', () => {});
    decision.required = true;
    const label = el('label', '审阅说明'), note = el('textarea');
    note.required = true; note.maxLength = 500; label.append(note);
    const save = el('button', '保存审阅意见');
    save.type = 'submit';
    form.append(el('p', '账单批次 #' + s.batchId + ' · 明细 #' + s.params.id), decision, label, save);
    body.replaceChildren(form);
    status.textContent = '';
    decision.focus();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!isCurrent(seq) || save.disabled || !decision.value || !note.value.trim()) return;
      const request = {action:'review_statement_row', batch_id:s.batchId, row_id:s.params.id,
        expected_last_event_id:latest, decision:decision.value, note:note.value.trim()};
      save.disabled = true; decision.disabled = true; note.disabled = true;
      tools.replaceChildren();
      status.textContent = '正在保存并读取审阅记录…';
      try {
        const history = await window.__TAURI__.core.invoke('workspace_finance_records', {scope, request});
        if (!isCurrent(seq)) return;
        const entry = history.items.at(-1);
        const detail = stack.at(-2)?.detail;
        if (detail) Object.assign(detail, {review_status:entry.decision, last_review_note:entry.note,
          last_reviewed_by:entry.actor_id, last_reviewed_at:entry.created_at});
        const rows = stack.at(-3);
        if (rows?.view === 'statementRows') rows.rows = null;
        s.rows = history.items;
        s.notice = '审阅意见已保存并核对。';
        await show();
      } catch (error) {
        if (!isCurrent(seq)) return;
        body.replaceChildren();
        s.rows = null; s.notice = '';
        status.textContent = String(error?.message || error);
        tools.append(button('重新读取审阅记录', () => void show()));
      }
    });
  }
  async function show() {
    const seq = ++revision,
      s = current();
    heading.tabIndex = -1;
    tools.replaceChildren();
    body.replaceChildren();
    paging.replaceChildren();
    status.textContent = '';
    heading.textContent = titles[s.view];
    if (s.detail || s.rows) {
      render(s);
      return;
    }
    if (stack.length > 1) tools.append(button('返回', back));
    status.textContent = '正在读取…';
    try {
      const view = s.view === 'futureRates' ? 'rateReviews' : s.view;
      const data = await window.__TAURI__.core.invoke('workspace_finance_records', {
        scope,
        request: { view, ...s.params },
      });
      if (!isCurrent(seq)) return;
      if (['rateDetail', 'ledgerDetail'].includes(s.view)) {
        s.payload = data;
      } else {
        s.rows = s.view === 'futureRates' ? data.future_items : data.items;
        if (!Array.isArray(s.rows)) throw Error('主站列表格式异常。');
        s.total = data.total;
        s.more = null;
        if (data.next_before_id) s.more = { cursor: data.next_before_id };
        if (['reservations', 'statements', 'statementRows', 'ledgerReviews'].includes(view)) {
          const offset = s.params.offset || 0,
            limit = 25;
          if (
            offset + limit <= 100000 &&
            (s.total == null ? s.rows.length > limit : BigInt(offset + limit) < BigInt(s.total))
          )
            s.more = { offset: offset + limit };
          if (view === 'ledgerReviews') s.rows = s.rows.slice(0, limit);
        }
      }
      render(s);
    } catch (e) {
      if (!isCurrent(seq)) return;
      s.rows = null;
      s.payload = null;
      body.replaceChildren();
      paging.replaceChildren();
      // A denied read invalidates earlier drill-down data as well.
      for (const parent of stack.slice(0, -1)) {
        parent.rows = null;
        parent.payload = null;
        delete parent.detail;
      }
      status.textContent = String(e instanceof Error ? e.message : e);
      tools.replaceChildren();
      if (stack.length > 1) tools.append(button('返回', back));
      tools.append(button('重试', () => void show()));
      void window.prismAccount.current().catch(() => {});
    }
  }
  async function open(trigger, view) {
    if (!rootViews.includes(view) || sheet.open) return;
    const seq = ++revision,
      session = await window.prismAccount.current();
    if (seq !== revision) return;
    if (!session) {
      await window.prismAccount.open(trigger);
      return;
    }
    if (
      !['admin', 'super_admin'].includes(session.role) ||
      (['reservations', 'statements', 'catalogs'].includes(view) && session.role !== 'super_admin')
    )
      return;
    opener = trigger;
    scope = session.scope;
    stack = [page(view)];
    sheet.showModal();
    await show();
  }
  sheet.addEventListener('close', () => {
    if (sheet.open) return;
    revision++;
    stack = [];
    scope = '';
    body.replaceChildren();
    tools.replaceChildren();
    paging.replaceChildren();
    status.textContent = '';
    if (
      !document.querySelector('dialog[open]') &&
      opener?.isConnected &&
      opener.getClientRects().length
    )
      opener.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    revision++;
    if (sheet.open) sheet.close();
  });
  window.prismFinanceRecords = Object.freeze({ open });
})();
