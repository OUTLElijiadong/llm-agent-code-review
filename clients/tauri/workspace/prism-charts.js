(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    return node;
  }

  function dom(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function fmtNum(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return new Intl.NumberFormat('zh-CN').format(Math.round(n));
  }

  function fmtCnyFromFen(fenVal) {
    const n = Number(fenVal);
    if (!Number.isFinite(n)) return '—';
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(Math.round(n));
    const yuan = Math.floor(abs / 100);
    const rem = String(abs % 100).padStart(2, '0');
    return `${sign}¥${new Intl.NumberFormat('zh-CN').format(yuan)}.${rem}`;
  }

  function fmtCnyFromMicros(microsVal) {
    const n = Number(microsVal);
    if (!Number.isFinite(n)) return '—';
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(Math.round(n));
    const yuan = Math.floor(abs / 1_000_000);
    const frac = String(abs % 1_000_000).padStart(6, '0').replace(/0+$/, '');
    return `${sign}¥${new Intl.NumberFormat('zh-CN').format(yuan)}${frac ? `.${frac}` : '.00'}`;
  }

  function fmtCreditsFromMilli(milliVal) {
    const n = Number(milliVal);
    if (!Number.isFinite(n)) return '—';
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(Math.round(n));
    const whole = Math.floor(abs / 1000);
    const frac = abs % 1000;
    const base = new Intl.NumberFormat('zh-CN').format(whole);
    return frac === 0 ? `${sign}${base} 积分` : `${sign}${base}.${String(frac).padStart(3, '0').replace(/0+$/, '')} 积分`;
  }

  function emptyState(container, title, subtitle) {
    const box = dom('div', 'prism-chart-empty');
    box.append(dom('strong', 'prism-chart-empty-title', title));
    if (subtitle) box.append(dom('p', 'prism-chart-empty-sub', subtitle));
    container.replaceChildren(box);
  }

  function renderAreaLineChart(container, points, opts = {}) {
    const list = Array.isArray(points) ? points : [];
    const valid = list.filter((p) => p && p.value !== null && p.value !== undefined && Number.isFinite(Number(p.value)));
    if (!list.length || !valid.length) {
      emptyState(container, opts.emptyTitle || '暂无趋势数据', opts.emptyNote || '仅在接口返回真实时序点后展示曲线');
      return;
    }

    const w = 520;
    const h = 168;
    let padL = 36;
    const padR = 14;
    const padT = 16;
    const padB = 28;
    const plotH = h - padT - padB;
    const minVal = opts.minZero ? 0 : Math.min(...valid.map((p) => Number(p.value)));
    const maxRaw = Math.max(...valid.map((p) => Number(p.value)));
    const maxVal = maxRaw <= minVal ? minVal + 1 : maxRaw;
    // 0.27.70: 轴标签按实际字数留白，避免 2107.3k 被裁成 107.3k（大用量账号真机复现）。
    const fmtTick = (tickVal) => (opts.compact
      ? (tickVal >= 1000000
        ? `${Math.round(tickVal / 100000) / 10}M`
        : tickVal >= 1000 ? `${Math.round(tickVal / 100) / 10}k` : String(Math.round(tickVal)))
      : String(Math.round(tickVal)));
    const tickLabels = [0, 1, 2, 3].map((g) => fmtTick(maxVal - ((maxVal - minVal) * g) / 3));
    padL = Math.max(36, Math.ceil(Math.max(...tickLabels.map((t) => String(t).length)) * 6.4 + 12));
    const plotW = w - padL - padR;

    const uid = `prism-grad-${Math.random().toString(36).slice(2, 8)}`;
    const svg = svgEl('svg', {
      viewBox: `0 0 ${w} ${h}`,
      class: `prism-svg-chart ${opts.accent ? `is-${opts.accent}` : ''}`,
      role: 'img',
      'aria-label': opts.ariaLabel || '趋势图表',
    });

    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: uid, x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.append(
      svgEl('stop', { offset: '0%', class: 'prism-area-stop-top' }),
      svgEl('stop', { offset: '100%', class: 'prism-area-stop-bottom' }),
    );
    defs.append(grad);
    svg.append(defs);

    for (let g = 0; g <= 3; g++) {
      const yy = padT + (plotH * g) / 3;
      svg.append(svgEl('line', { x1: padL, y1: yy.toFixed(1), x2: w - padR, y2: yy.toFixed(1), class: 'prism-chart-gridline' }));
      const lbl = svgEl('text', { x: padL - 6, y: (yy + 3).toFixed(1), 'text-anchor': 'end', class: 'prism-chart-axis-text' });
      lbl.textContent = tickLabels[g];
      svg.append(lbl);
    }

    const mapped = list.map((p, idx) => {
      const x = list.length === 1 ? padL + plotW / 2 : padL + (plotW * idx) / (list.length - 1);
      const raw = p && p.value !== null && p.value !== undefined && Number.isFinite(Number(p.value)) ? Number(p.value) : null;
      const y = raw === null ? null : padT + plotH - ((raw - minVal) / (maxVal - minVal)) * plotH;
      return { x, y, raw, label: String(p?.label || '') };
    });

    // Build continuous segments across non-null points (leaving true gaps for unknown data)
    let segments = [];
    let currentSeg = [];
    for (const pt of mapped) {
      if (pt.y === null) {
        if (currentSeg.length) {
          segments.push(currentSeg);
          currentSeg = [];
        }
      } else {
        currentSeg.push(pt);
      }
    }
    if (currentSeg.length) segments.push(currentSeg);

    const readout = dom('p', 'prism-chart-readout', opts.defaultReadout || `共 ${list.length} 个观测点 · 悬停或聚焦数据点看读数`);
    readout.setAttribute('aria-live', 'polite');
    const chartTip = dom('div', 'prism-chart-tooltip');
    chartTip.hidden = true;

    for (const seg of segments) {
      if (seg.length >= 2) {
        const lineD = seg.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
        const areaD = `${lineD} L${seg[seg.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${seg[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
        const area = svgEl('path', { d: areaD, class: 'prism-chart-area' });
        area.setAttribute('fill', `url(#${uid})`);
        svg.append(area);
        svg.append(svgEl('path', { d: lineD, class: 'prism-chart-line' }));
      }
    }

    // 0.27.72: 点太多时（如 30 天 Token 趋势）视觉圆点抽稀，但每个点仍可悬停/聚焦读读数。
    const denseSeries = mapped.length > 16;
    const dotStep = denseSeries ? Math.ceil(mapped.length / 12) : 1;
    for (let pi = 0; pi < mapped.length; pi += 1) {
      const pt = mapped[pi];
      if (pt.y === null) continue;
      const sampledDot = !denseSeries || pi % dotStep === 0 || pi === mapped.length - 1;
      const dot = svgEl('circle', {
        cx: pt.x.toFixed(1),
        cy: pt.y.toFixed(1),
        r: sampledDot ? (list.length <= 14 ? '4' : '2.8') : '8',
        class: sampledDot ? 'prism-chart-dot' : 'prism-chart-hit',
        tabindex: '0',
      });
      const tip = `${pt.label} · ${opts.unit ? `${fmtNum(pt.raw)} ${opts.unit}` : fmtNum(pt.raw)}`;
      const titleNode = svgEl('title');
      titleNode.textContent = tip;
      dot.append(titleNode);
      const showTip = () => {
        readout.textContent = tip;
        chartTip.textContent = tip;
        chartTip.hidden = false;
        const dr = dot.getBoundingClientRect();
        const wr = wrap.getBoundingClientRect();
        chartTip.style.left = `${Math.round(dr.left - wr.left + dr.width / 2)}px`;
        chartTip.style.top = `${Math.max(0, Math.round(dr.top - wr.top - 30))}px`;
      };
      const hideTip = () => { chartTip.hidden = true; };
      dot.addEventListener('mouseenter', showTip);
      dot.addEventListener('mouseleave', hideTip);
      dot.addEventListener('focus', showTip);
      dot.addEventListener('blur', hideTip);
      dot.addEventListener('click', showTip);
      svg.append(dot);
    }

    const labelIndices = mapped.length <= 4
      ? mapped.map((_, i) => i)
      : [0, Math.floor((mapped.length - 1) / 2), mapped.length - 1];
    for (const i of labelIndices) {
      const pt = mapped[i];
      const tx = svgEl('text', {
        x: pt.x.toFixed(1),
        y: h - 7,
        'text-anchor': i === 0 ? 'start' : i === mapped.length - 1 ? 'end' : 'middle',
        class: 'prism-chart-axis-text',
      });
      tx.textContent = pt.label.slice(-10);
      svg.append(tx);
    }

    const wrap = dom('div', 'prism-chart-wrap');
    wrap.append(svg, readout, chartTip);
    container.replaceChildren(wrap);
  }

  function renderDonutChart(container, items, opts = {}) {
    const list = (Array.isArray(items) ? items : []).filter((x) => Number(x?.value || 0) > 0);
    const total = list.reduce((s, x) => s + Number(x.value || 0), 0);
    if (!total) {
      emptyState(container, opts.emptyTitle || '暂无分布记录', opts.emptyNote || '当前统计周期内没有相关记录');
      return;
    }

    const size = 148;
    const cx = size / 2;
    const cy = size / 2;
    const r = 52;
    const circ = 2 * Math.PI * r;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${size} ${size}`,
      class: 'prism-donut-svg',
      role: 'img',
      'aria-label': opts.ariaLabel || '环形分布图',
    });
    svg.append(svgEl('circle', { cx, cy, r, class: 'prism-donut-track' }));

    let offset = 0;
    const legend = dom('ul', 'prism-donut-legend');
    list.forEach((item, idx) => {
      const val = Number(item.value || 0);
      const frac = val / total;
      const segLen = Math.max(2, frac * circ);
      const tone = item.tone || `tone-${(idx % 5) + 1}`;
      const arc = svgEl('circle', {
        cx,
        cy,
        r,
        class: `prism-donut-slice ${tone}`,
        'stroke-dasharray': `${segLen.toFixed(2)} ${circ.toFixed(2)}`,
        'stroke-dashoffset': (-offset).toFixed(2),
        transform: `rotate(-90 ${cx} ${cy})`,
      });
      const t = svgEl('title');
      t.textContent = `${item.name}: ${fmtNum(val)} (${Math.round(frac * 100)}%)`;
      arc.append(t);
      svg.append(arc);
      offset += frac * circ;

      const li = dom('li', 'prism-donut-legend-item');
      li.append(
        dom('span', `prism-legend-dot ${tone}`),
        dom('span', 'prism-legend-name', item.name),
        dom('strong', 'prism-legend-val', `${fmtNum(val)} · ${Math.round(frac * 100)}%`),
      );
      legend.append(li);
    });

    const centerVal = svgEl('text', { x: cx, y: cy - 2, 'text-anchor': 'middle', class: 'prism-donut-center-val' });
    centerVal.textContent = opts.centerValue !== undefined ? String(opts.centerValue) : fmtNum(total);
    const centerLbl = svgEl('text', { x: cx, y: cy + 15, 'text-anchor': 'middle', class: 'prism-donut-center-lbl' });
    centerLbl.textContent = opts.centerLabel || '累计';
    svg.append(centerVal, centerLbl);

    const wrap = dom('div', 'prism-donut-wrap');
    wrap.append(svg, legend);
    container.replaceChildren(wrap);
  }

  function renderHorizontalBars(container, items, opts = {}) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) {
      emptyState(container, opts.emptyTitle || '暂无排行或占比数据', opts.emptyNote || '');
      return;
    }
    const max = Math.max(1, opts.maxFixed || 0, ...list.map((i) => Number(i.value || 0)));
    const ul = dom('ul', 'prism-hbar-list');

    list.forEach((item, idx) => {
      const val = Number(item.value || 0);
      const pct = Math.max(0, Math.min(100, (val / max) * 100));
      const li = dom('li', 'prism-hbar-row');
      const head = dom('div', 'prism-hbar-head');
      head.append(
        dom('span', 'prism-hbar-label', item.label),
        dom('strong', 'prism-hbar-val', item.display || fmtNum(val)),
      );
      const barSvg = svgEl('svg', {
        viewBox: '0 0 100 8',
        preserveAspectRatio: 'none',
        class: 'prism-hbar-svg',
        'aria-hidden': 'true',
      });
      barSvg.append(
        svgEl('rect', { x: 0, y: 0, width: 100, height: 8, rx: 4, class: 'prism-hbar-track' }),
        svgEl('rect', {
          x: 0,
          y: 0,
          width: val > 0 ? Math.max(2, pct).toFixed(1) : '0',
          height: 8,
          rx: 4,
          class: `prism-hbar-fill ${item.tone || `tone-${(idx % 4) + 1}`}`,
        }),
      );
      li.append(head, barSvg);
      if (item.meta) li.append(dom('small', 'prism-hbar-meta', item.meta));
      ul.append(li);
    });
    container.replaceChildren(ul);
  }

  function renderCalendarHeatmap(container, days, opts = {}) {
    const list = Array.isArray(days) ? days : [];
    if (!list.length) {
      emptyState(container, opts.emptyTitle || '暂无日历用量数据', '');
      return;
    }
    const knownMax = Math.max(
      1,
      ...list.map((d) => (d.tokens !== null && d.tokens !== undefined ? Number(d.tokens) : 0)),
    );
    const wrap = dom('div', 'prism-heatmap-card');
    const readout = dom(
      'p',
      'prism-heat-readout',
      opts.defaultReadout || '点击或悬停任意日期查看当日模型消耗详情',
    );
    readout.setAttribute('role', 'status');

    const grid = dom('div', 'prism-heatmap-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', opts.ariaLabel || '每日 Token 用量热力矩阵');

    const firstDate = list[0]?.date ? new Date(`${list[0].date}T00:00:00Z`) : null;
    const leadingSpacers = firstDate && !Number.isNaN(firstDate.getTime()) ? firstDate.getUTCDay() : 0;
    for (let s = 0; s < leadingSpacers; s++) {
      grid.append(dom('span', 'prism-heat-spacer'));
    }

    for (const day of list) {
      const btn = dom('button', 'prism-heat-cell');
      btn.type = 'button';
      let lv = 'lv-0';
      if (day.tokens === null || day.tokens === undefined) {
        lv = day.unknown_calls > 0 ? 'lv-unknown' : 'lv-0';
      } else if (Number(day.tokens) > 0) {
        const ratio = Number(day.tokens) / knownMax;
        lv = ratio > 0.75 ? 'lv-4' : ratio > 0.45 ? 'lv-3' : ratio > 0.18 ? 'lv-2' : 'lv-1';
      }
      btn.classList.add(lv);
      const tokenStr = day.tokens === null || day.tokens === undefined ? '用量未知' : `${fmtNum(day.tokens)} Token`;
      const desc = `${day.date} · ${tokenStr} · 调用 ${fmtNum(day.calls || 0)} 次${day.unknown_calls ? `（未知 ${fmtNum(day.unknown_calls)} 次）` : ''}`;
      btn.setAttribute('aria-label', desc);
      btn.title = desc;
      btn.dataset.heatDate = String(day.date || '');
      const selectDay = () => {
        for (const prev of grid.querySelectorAll('.prism-heat-cell.is-selected')) prev.classList.remove('is-selected');
        btn.classList.add('is-selected');
        readout.textContent = desc;
      };
      btn.addEventListener('click', selectDay);
      btn.addEventListener('mouseenter', () => { readout.textContent = desc; });
      grid.append(btn);
    }

    const legend = dom('div', 'prism-heat-legend');
    legend.append(
      dom('span', 'prism-heat-legend-lbl', '低 / 真实 0'),
      dom('span', 'prism-heat-cell lv-0'),
      dom('span', 'prism-heat-cell lv-1'),
      dom('span', 'prism-heat-cell lv-2'),
      dom('span', 'prism-heat-cell lv-3'),
      dom('span', 'prism-heat-cell lv-4'),
      dom('span', 'prism-heat-legend-lbl', '高'),
      dom('span', 'prism-heat-cell lv-unknown'),
      dom('span', 'prism-heat-legend-lbl', '未知用量'),
    );

    wrap.append(grid, legend, readout);
    container.replaceChildren(wrap);
  }

  function renderProgressRow(item) {
    const row = dom('li', 'prism-progress-row');
    const head = dom('div', 'prism-progress-head');
    const titleWrap = dom('div', 'prism-progress-title-wrap');
    titleWrap.append(
      dom('span', `prism-live-badge is-${item.status || 'running'}`, item.statusLabel || '执行中'),
      dom('strong', 'prism-progress-name', item.title || '任务'),
    );
    const total = Math.max(0, Number(item.total || 0));
    const processed = Math.max(0, Number(item.processed || 0));
    const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : null;
    head.append(
      titleWrap,
      dom('span', 'prism-progress-pct', pct !== null ? `${processed}/${total} · ${pct}%` : (item.rightText || '进行中')),
    );
    row.append(head);

    if (total > 0) {
      const prog = document.createElement('progress');
      prog.className = 'prism-progress-bar';
      prog.max = total;
      prog.value = Math.min(total, processed);
      prog.setAttribute('aria-label', `${item.title || '任务'} 进度 ${pct}%`);
      row.append(prog);
    } else {
      const ind = document.createElement('progress');
      ind.className = 'prism-progress-bar';
      ind.setAttribute('aria-label', `${item.title || '任务'} 正在执行`);
      row.append(ind);
    }

    if (item.subtitle || item.onInspect) {
      const foot = dom('div', 'prism-progress-foot');
      foot.append(dom('span', 'prism-progress-sub', item.subtitle || ''));
      if (typeof item.onInspect === 'function') {
        const btn = dom('button', 'prism-mini-link', item.inspectLabel || '查看详情');
        btn.type = 'button';
        btn.addEventListener('click', () => item.onInspect(btn));
        foot.append(btn);
      }
      row.append(foot);
    }
    return row;
  }

  function renderRuntimePipeline(container, state = {}) {
    if (!container) return;
    const stages = [
      { key: 'knowledge', label: '知识检索' },
      { key: 'thinking', label: '思考拆解' },
      { key: 'tooling', label: '工具调用' },
      { key: 'team', label: '团队协作' },
      { key: 'verifying', label: '核验汇总' },
    ];
    const phaseOrder = { idle: -1, knowledge: 0, thinking: 1, tooling: 2, team: 3, verifying: 4, completed: 5, failed: 99 };
    const phase = String(state.phase || 'idle');
    const curIdx = phaseOrder[phase] ?? -1;

    const w = 460;
    const h = 58;
    const xs = [46, 138, 230, 322, 414];
    const svg = svgEl('svg', {
      viewBox: `0 0 ${w} ${h}`,
      class: 'prism-pipe-svg',
      role: 'img',
      'aria-label': `小菱运转状态：${state.activeLabel || '空闲'}`,
    });

    for (let i = 0; i < stages.length - 1; i++) {
      const done = phase === 'completed' || (curIdx > i && phase !== 'failed');
      const active = phase !== 'failed' && curIdx === i;
      const cls = done ? 'is-done' : active ? 'is-active' : 'is-pending';
      svg.append(svgEl('line', {
        x1: xs[i] + 13,
        y1: 20,
        x2: xs[i + 1] - 13,
        y2: 20,
        class: `prism-pipe-edge ${cls}`,
      }));
    }

    stages.forEach((st, idx) => {
      let nodeCls = 'is-pending';
      if (phase === 'completed') nodeCls = 'is-done';
      else if (phase === 'failed') nodeCls = idx <= Number(state.lastIdx ?? 1) ? 'is-error' : 'is-pending';
      else if (curIdx > idx) nodeCls = 'is-done';
      else if (curIdx === idx) nodeCls = 'is-active';

      const g = svgEl('g', { class: `prism-pipe-node ${nodeCls}` });
      if (nodeCls === 'is-active') {
        g.append(svgEl('circle', { cx: xs[idx], cy: 20, r: 14, class: 'prism-pipe-halo' }));
      }
      g.append(svgEl('circle', { cx: xs[idx], cy: 20, r: 9.5, class: 'prism-pipe-dot' }));
      const num = svgEl('text', { x: xs[idx], y: 23.5, 'text-anchor': 'middle', class: 'prism-pipe-num' });
      num.textContent = String(idx + 1);
      const lbl = svgEl('text', { x: xs[idx], y: 48, 'text-anchor': 'middle', class: 'prism-pipe-label' });
      lbl.textContent = st.label;
      g.append(num, lbl);
      svg.append(g);
    });

    const wrap = dom('div', 'prism-pipe-wrap');
    const meta = dom('div', 'prism-pipe-meta');
    const tiers = Array.isArray(state.activeTiers) ? state.activeTiers : [];
    const tierNames = { system: '系统库', personal: '个人库', group: '小组库', enterprise: '企业库' };
    if (tiers.length) {
      const tierStrip = dom('div', 'prism-pipe-tiers');
      for (const t of tiers) {
        tierStrip.append(dom('span', `prism-tier-tag is-${t}`, tierNames[t] || t));
      }
      meta.append(tierStrip);
    }
    const stats = dom(
      'span',
      'prism-pipe-stat',
      `工具 ${Number(state.toolCount || 0)} · 子 Agent ${Number(state.activeAgents || 0)}${state.stepText ? ` · ${state.stepText}` : ''}`,
    );
    meta.append(stats);
    wrap.append(svg, meta);
    container.replaceChildren(wrap);
  }

  function renderAgentTeamGraph(container, team, onSelectMember) {
    if (!container) return;
    const members = Array.isArray(team?.members) ? team.members : [];
    if (!members.length) {
      emptyState(container, '暂无协同星图节点', '当任务触发多智能体协作时，成员星图与依赖将在此展示。');
      return;
    }

    const workers = members.filter((m) => m.role !== 'verifier' && m.role !== 'summarizer');
    const aggregators = members.filter((m) => m.role === 'verifier' || m.role === 'summarizer');
    const workerList = workers.length ? workers : members;
    const rightList = aggregators.length && workers.length
      ? aggregators
      : [{
          member_key: '__synth_summary__',
          display_name: '小菱核验汇总',
          role: 'summarizer',
          kind: 'synthesizer',
          status: team.status === 'completed' ? 'completed' : team.status === 'failed' ? 'failed' : team.status === 'verifying' ? 'running' : 'queued',
          synthetic: true,
        }];

    const rows = Math.max(workerList.length, rightList.length, 1);
    const w = 560;
    const rowStep = 48;
    const h = Math.max(128, rows * rowStep + 28);
    const midY = h / 2;
    const rootX = 58;
    const workX = 278;
    const sumX = 496;
    const rootHalf = 44;
    const workHalf = 82;
    const sumHalf = 54;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${w} ${h}`,
      class: 'prism-team-graph-svg',
      role: 'img',
      'aria-label': `多智能体协同星图：${team.title || '协作团队'}`,
    });

    const workerCoords = new Map();
    const distributeY = (idx, total) => (total <= 1 ? midY : 26 + ((h - 52) * idx) / (total - 1));

    const edgeClsFor = (status) => {
      if (status === 'completed') return 'is-completed';
      if (status === 'running' || status === 'verifying') return 'is-running';
      if (status === 'failed' || status === 'blocked') return 'is-failed';
      return 'is-queued';
    };

    const drawCurve = (x1, y1, x2, y2, cls) => {
      const mx = (x1 + x2) / 2;
      svg.append(svgEl('path', {
        d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${mx.toFixed(1)} ${y1.toFixed(1)}, ${mx.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
        class: `prism-graph-edge ${cls}`,
      }));
    };

    // Precompute worker positions & edges Root -> Workers -> Summarizers
    workerList.forEach((m, idx) => {
      const cy = distributeY(idx, workerList.length);
      workerCoords.set(m.member_key, { x: workX, y: cy, member: m });
      drawCurve(rootX + rootHalf, midY, workX - workHalf, cy, edgeClsFor(m.status));
    });

    rightList.forEach((m, idx) => {
      const ry = distributeY(idx, rightList.length);
      workerCoords.forEach(({ y: wy, member: wm }) => {
        const cls = wm.status === 'completed' ? edgeClsFor(m.status === 'queued' ? 'running' : m.status) : 'is-queued';
        drawCurve(workX + workHalf, wy, sumX - sumHalf, ry, cls);
      });
    });

    const addNodeBox = (cx, cy, halfW, title, badge, status, clickKey) => {
      const stCls = edgeClsFor(status);
      const g = svgEl('g', {
        class: `prism-graph-node ${stCls}${clickKey && team.selectedMemberKey === clickKey ? ' is-selected' : ''}`,
        tabindex: clickKey ? '0' : undefined,
        role: clickKey ? 'button' : undefined,
        'aria-label': `${title} · ${badge}`,
      });
      const tip = svgEl('title');
      tip.textContent = `${title} (${badge})`;
      g.append(tip);
      if (stCls === 'is-running') {
        g.append(svgEl('rect', {
          x: (cx - halfW - 3).toFixed(1),
          y: (cy - 18).toFixed(1),
          width: ((halfW + 3) * 2).toFixed(1),
          height: 36,
          rx: 12,
          class: 'prism-graph-halo',
        }));
      }
      g.append(svgEl('rect', {
        x: (cx - halfW).toFixed(1),
        y: (cy - 15).toFixed(1),
        width: (halfW * 2).toFixed(1),
        height: 30,
        rx: 9,
        class: 'prism-graph-card',
      }));
      g.append(svgEl('circle', { cx: (cx - halfW + 10).toFixed(1), cy: cy.toFixed(1), r: 3.6, class: `prism-graph-dot ${stCls}` }));
      const shortName = String(title || '').length > 16 ? `${String(title).slice(0, 15)}…` : String(title || '');
      const tx = svgEl('text', { x: (cx - halfW + 18).toFixed(1), y: (cy - 1.5).toFixed(1), class: 'prism-graph-name' });
      tx.textContent = shortName;
      const sub = svgEl('text', { x: (cx - halfW + 18).toFixed(1), y: (cy + 10.5).toFixed(1), class: 'prism-graph-sub' });
      sub.textContent = badge;
      g.append(tx, sub);

      if (clickKey && typeof onSelectMember === 'function') {
        const trigger = () => onSelectMember(clickKey);
        g.addEventListener('click', trigger);
        g.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            trigger();
          }
        });
      }
      svg.append(g);
    };

    const rootStatus = team.status === 'completed' ? 'completed' : team.status === 'failed' ? 'failed' : 'running';
    addNodeBox(rootX, midY, rootHalf, '小菱主控', '总调度', rootStatus, null);

    workerList.forEach((m, idx) => {
      const cy = distributeY(idx, workerList.length);
      const badge = m.kind === 'temporary' ? '临时子Agent' : m.promoted ? '区域固化' : '常驻专家';
      addNodeBox(workX, cy, workHalf, m.display_name || m.member_key, badge, m.status, m.member_key);
    });

    rightList.forEach((m, idx) => {
      const ry = distributeY(idx, rightList.length);
      const badge = m.synthetic ? '自动核验' : '核验汇总';
      addNodeBox(sumX, ry, sumHalf, m.display_name || '核验汇总', badge, m.status, m.synthetic ? null : m.member_key);
    });

    container.replaceChildren(svg);
  }

  window.prismCharts = Object.freeze({
    fmtNum,
    fmtCnyFromFen,
    fmtCnyFromMicros,
    fmtCreditsFromMilli,
    emptyState,
    renderAreaLineChart,
    renderDonutChart,
    renderHorizontalBars,
    renderCalendarHeatmap,
    renderProgressRow,
    renderRuntimePipeline,
    renderAgentTeamGraph,
  });
})();
