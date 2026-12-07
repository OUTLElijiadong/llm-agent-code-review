(() => {
  'use strict';

  const CELL_BUDGET = 250000;
  const PAGE_SIZE = 64;
  const splitLines = text => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || [];

  // Unique lines in ascending order on both sides are safe anchors for a large comparison.
  function uniqueAnchors(left, right, start, lEnd, rEnd) {
    function positions(lines, end) {
      const pos = new Map();
      for (let i = start; i < end; i++) pos.set(lines[i], pos.has(lines[i]) ? -1 : i);
      return pos;
    }
    const lPos = positions(left, lEnd), rPos = positions(right, rEnd);
    const pairs = [], tails = [], previous = [];
    for (const [line, i] of lPos) {
      const j = rPos.get(line);
      if (i < 0 || j === undefined || j < 0) continue;
      let lo = 0, hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (pairs[tails[mid]][1] < j) lo = mid + 1;
        else hi = mid;
      }
      previous.push(lo ? tails[lo - 1] : -1);
      tails[lo] = pairs.length;
      pairs.push([i, j]);
    }
    const path = [];
    for (let i = tails.at(-1); i >= 0; i = previous[i]) path.push(pairs[i]);
    return path.reverse();
  }

  function compare(before, after) {
    const left = splitLines(before), right = splitLines(after), hunks = [];
    let budget = CELL_BUDGET;
    function add(a, b, c, d, precise = true) {
      if (a !== b || c !== d) hunks.push({leftStart:a, leftEnd:b, rightStart:c, rightEnd:d, precise});
    }
    function segment(a, b, c, d) {
      while (a < b && c < d && left[a] === right[c]) { a++; c++; }
      while (a < b && c < d && left[b - 1] === right[d - 1]) { b--; d--; }
      const n = b - a, m = d - c;
      if (!n || !m) { add(a,b,c,d); return; }
      const cells = (n + 1) * (m + 1);
      if (cells > budget) { add(a,b,c,d,false); return; }
      budget -= cells;
      const stride = m + 1;
      const lengths = new Uint16Array(cells);
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          const at = i * stride + j;
          lengths[at] = left[a+i] === right[c+j] ? lengths[at+stride+1] + 1
            : Math.max(lengths[at+stride], lengths[at+1]);
        }
      }
      let i = 0, j = 0, beginL = a, beginR = c;
      while (i < n && j < m) {
        if (left[a+i] === right[c+j]) {
          add(beginL,a+i,beginR,c+j);
          beginL = a + ++i; beginR = c + ++j;
        } else if (lengths[(i+1)*stride+j] >= lengths[i*stride+j+1]) i++;
        else j++;
      }
      add(beginL,b,beginR,d);
    }

    let start = 0, lEnd = left.length, rEnd = right.length;
    while (start < lEnd && start < rEnd && left[start] === right[start]) start++;
    while (start < lEnd && start < rEnd && left[lEnd-1] === right[rEnd-1]) { lEnd--; rEnd--; }
    let a = start, c = start;
    if ((lEnd-start+1) * (rEnd-start+1) > budget && lEnd > start && rEnd > start) {
      for (const [i,j] of uniqueAnchors(left,right,start,lEnd,rEnd)) {
        segment(a,i,c,j);
        a = i+1; c = j+1;
      }
    }
    segment(a,lEnd,c,rEnd);
    return {left,right,hunks};
  }

  function element(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function show(host, before, after) {
    const {left,right,hunks} = compare(before,after);
    const grid = element('div');
    grid.className = 'diff prism-source-columns';
    const toolbar = element('div');
    toolbar.className = 'prism-source-toolbar';
    const summary = element('p');
    summary.tabIndex = -1;
    summary.setAttribute('aria-live','polite');
    host.replaceChildren(summary);
    if (!hunks.length) { summary.textContent = '两份源码相同。'; return; }

    let active = 0, page = 0, unified = false;
    const totalDel = hunks.reduce((sum, h) => sum + (h.leftEnd - h.leftStart), 0);
    const totalAdd = hunks.reduce((sum, h) => sum + (h.rightEnd - h.rightStart), 0);
    const button = (label, change) => {
      const btn = element('button', label);
      btn.type = 'button';
      btn.onclick = () => { change(); paint(); summary.focus({preventScroll:true}); };
      toolbar.append(btn);
      return btn;
    };
    const prev = button('上一处差异', () => { active--; page = 0; });
    const next = button('下一处差异', () => { active++; page = 0; });
    const pagePrev = button('上一页行', () => page--);
    const pageNext = button('下一页行', () => page++);
    const viewToggle = button('切换统一视图', () => { unified = !unified; viewToggle.textContent = unified ? '切换并排视图' : '切换统一视图'; });
    const chips = element('div');
    chips.className = 'prism-quick-pills';
    chips.setAttribute('aria-label', '快速跳转差异块');
    const chipButtons = hunks.map((_, idx) => {
      const c = element('button', `#${idx + 1}`);
      c.type = 'button';
      c.className = 'prism-diff-hunk-chip';
      c.onclick = () => { active = idx; page = 0; paint(); };
      chips.append(c);
      return c;
    });
    host.append(toolbar, chips, grid);

    function appendLine(pre, lineText, lineNum, changeKind) {
      const ending = lineText.endsWith('\r\n') ? 'CRLF' : lineText.endsWith('\n') ? 'LF' : lineText.endsWith('\r') ? 'CR' : '无换行';
      const code = element('code', lineText.replace(/(?:\r\n|\r|\n)$/, ''));
      code.className = 'prism-source-line';
      code.dataset.line = String(lineNum + 1);
      code.dataset.ending = ending;
      if (changeKind) code.dataset.change = changeKind;
      code.title = '第 ' + (lineNum + 1) + ' 行 · ' + ending;
      code.setAttribute('aria-label', code.title + '，' + code.textContent);
      pre.append(code);
    }

    function pane(label, kind, source, start, end, precise) {
      const ctxStart = Math.max(0, start - 3);
      const ctxEnd = Math.min(source.length, end + 3);
      const section = element('section');
      const first = Math.min(ctxStart + page * PAGE_SIZE, ctxEnd);
      const last = Math.min(first + PAGE_SIZE, ctxEnd);
      const range = start === end ? `第 ${first+1}–${last} 行（上下文）` : `第 ${first+1}–${last} 行`;
      const heading = element('h3', label + ' · ' + range);
      section.append(heading);
      const pre = element('pre');
      if (host.id === 'edit-source-diff') pre.id = kind === 'del' ? 'before' : 'after';
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', heading.textContent);
      for (let i = first; i < last; i++) {
        const insideHunk = i >= start && i < end;
        appendLine(pre, source[i], i, !insideHunk ? 'ctx' : (precise ? kind : undefined));
      }
      section.append(pre);
      grid.append(section);
    }

    function paintUnified(h) {
      const section = element('section');
      section.style.gridColumn = '1 / -1';
      section.append(element('h3', `统一对照 · 修改前 L${h.leftStart + 1} / 修改后 L${h.rightStart + 1}`));
      const pre = element('pre');
      pre.tabIndex = 0;
      const beforeCtxStart = Math.max(0, h.leftStart - 3);
      for (let i = beforeCtxStart; i < h.leftStart; i++) appendLine(pre, '  ' + left[i], i, 'ctx');
      for (let i = h.leftStart; i < Math.min(h.leftEnd, h.leftStart + PAGE_SIZE); i++) appendLine(pre, '- ' + left[i], i, h.precise ? 'del' : undefined);
      for (let i = h.rightStart; i < Math.min(h.rightEnd, h.rightStart + PAGE_SIZE); i++) appendLine(pre, '+ ' + right[i], i, h.precise ? 'add' : undefined);
      const afterCtxEnd = Math.min(right.length, h.rightEnd + 3);
      for (let i = h.rightEnd; i < afterCtxEnd; i++) appendLine(pre, '  ' + right[i], i, 'ctx');
      section.append(pre);
      grid.append(section);
    }

    function paint() {
      grid.replaceChildren();
      const h = hunks[active];
      const pages = Math.max(1, Math.ceil(Math.max(h.leftEnd - h.leftStart + 6, h.rightEnd - h.rightStart + 6) / PAGE_SIZE));
      prev.disabled = active === 0; next.disabled = active+1 === hunks.length;
      pagePrev.hidden = pageNext.hidden = unified || pages === 1;
      pagePrev.disabled = page === 0; pageNext.disabled = page+1 === pages;
      chipButtons.forEach((c, idx) => c.setAttribute('aria-current', String(idx === active)));
      const counts = h.precise ? `本处 -${h.leftEnd-h.leftStart} / +${h.rightEnd-h.rightStart}（全文共 -${totalDel} / +${totalAdd} 行）`
        : '区段过大，逐页对照原文';
      const currentPage = (unified || pages === 1) ? '' : ` · 第 ${page+1} / ${pages} 页`;
      summary.textContent = `第 ${active+1} / ${hunks.length} 处 · ${counts}${currentPage}`;
      if (unified) paintUnified(h);
      else {
        pane('修改前','del',left,h.leftStart,h.leftEnd,h.precise);
        pane('修改后','add',right,h.rightStart,h.rightEnd,h.precise);
      }
    }
    paint();
  }

  window.prismSourceDiff = Object.freeze({compare, show});
})();
