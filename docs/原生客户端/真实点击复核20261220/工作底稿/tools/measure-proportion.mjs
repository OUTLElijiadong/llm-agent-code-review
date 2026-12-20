#!/usr/bin/env node
/**
 * measure-proportion.mjs — Prism 原生客户端 workspace「显示比例 / 小菱悬浮窗」headless 量测。
 *
 * 生命周期：
 *   1. 若 127.0.0.1:8765 未在服务，自动在 clients/tauri/workspace 起一个 python3 http.server（结束自动关）。
 *   2. 用 playwright-core 启本机 Chrome headless（deviceScaleFactor=1，CSS px 视作窗口「点」），
 *      为每个视口 × 场景（角色工作台 / 本地源码审查）新建干净 context：
 *        - addInitScript 注入 window.__TAURI__ mock（登录态 reviewer + 真实形状的 workspace_library menu 等）；
 *        - 等待工作台渲染完成 → 截图 + snapshot（initial）；
 *        - 点 #workspace-chat 打开小菱 → snapshot（default 停靠 / 小屏悬浮）；
 *        - 点 #assistant-window-expand「放大」→ snapshot（wide 宽屏，is-custom-bounds）；
 *        - 再点「复原」→ snapshot（restored，核对回到 default）；
 *        - 填 #assistant-chat-input 发「打开 app.py」（interceptSend 合成回合）→ snapshot（defaultTurn / wideTurn）；
 *     本地源码审查场景先调 window.prismLocalWorkspace.openDownloaded({label}) + 点开 app.py 文件，再重复上面。
 *   3. 输出 results/proportion-measurements.json 与 results/screens/*.png。
 *
 * 用法：
 *   node measure-proportion.mjs                  # 全量：4 视口 × 2 场景
 *   node measure-proportion.mjs --no-serve       # 自己已起 8765 静态服务
 *   node measure-proportion.mjs --viewports 1240x800,560x400
 *   PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs CHROME_PATH=/path/to/Chrome node measure-proportion.mjs
 *
 * 前置：clients/tauri/workspace/index.html 可由静态 HTTP 访问；playwright-core 默认取
 *       /tmp/prism-ux-harness/node_modules/playwright-core/index.mjs（工作底稿记录中的 harness）。
 *
 * 注意：headless Chromium 没有真实 Tauri 窗口的 macOS titlebar / 原生弹窗 / 真实 1.31x 截图像素；
 *       本脚本得到的是 CSS px，需要在真机 1240x800 点上复核（量测报告里「真机待复核」一栏）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../../..');
const WORKSPACE = path.join(REPO, 'clients/tauri/workspace');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-serve') out.noServe = true;
    else if (a === '--viewports') out.viewports = argv[++i];
    else if (a === '--base') out.base = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--keep-open') out.keepOpen = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const cli = parseArgs(process.argv.slice(2));
if (cli.help) {
  console.log('node measure-proportion.mjs [--no-serve] [--viewports 1240x800,1024x768,1280x800,560x400] [--base URL] [--out DIR]');
  process.exit(0);
}

const BASE = cli.base || 'http://127.0.0.1:8765/index.html';
const OUT = path.resolve(cli.out || path.join(HERE, 'results'));
const SCREENS = path.join(OUT, 'screens');
fs.mkdirSync(SCREENS, { recursive: true });

const ALL_VIEWPORTS = [[1240, 800], [1024, 768], [1280, 800], [560, 400]];
const VIEWPORTS = cli.viewports
  ? cli.viewports.split(',').map((s) => s.trim().split('x').map(Number)).filter((v) => v.length === 2 && v.every(Number.isFinite))
  : ALL_VIEWPORTS;

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE,
    path.join(HERE, 'node_modules/playwright-core/index.mjs'),
    '/tmp/prism-ux-harness/node_modules/playwright-core/index.mjs',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return await import(pathToFileURL(c).href);
  }
  try {
    return await import('playwright-core');
  } catch {
    throw new Error('找不到 playwright-core；请设置 PLAYWRIGHT_CORE=/绝对路径/playwright-core/index.mjs');
  }
}

function chromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('找不到 Chrome；请设置 CHROME_PATH。');
}

async function ensureServer() {
  if (cli.noServe) return null;
  let ok = false;
  try {
    const r = await fetch(BASE, { signal: AbortSignal.timeout(1200) });
    ok = r.ok;
  } catch {
    ok = false;
  }
  if (ok) return null;
  const u = new URL(BASE);
  const port = u.port || '80';
  const host = u.hostname || '127.0.0.1';
  console.log(`[serve] 启动 python3 -m http.server ${port} --bind ${host} (cwd=${WORKSPACE})`);
  const child = spawn('python3', ['-m', 'http.server', port, '--bind', host], {
    cwd: WORKSPACE,
    stdio: 'ignore',
    detached: false,
  });
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const r = await fetch(BASE, { signal: AbortSignal.timeout(800) });
      if (r.ok) return child;
    } catch {
      /* retry */
    }
  }
  try { child.kill('SIGTERM'); } catch {}
  throw new Error(`静态服务未能就绪：${BASE}（请手动 cd clients/tauri/workspace && python3 -m http.server 8765 --bind 127.0.0.1）`);
}

// ---------------------------------------------------------------------------
// 注入页面的 __TAURI__ mock：结构与真实 desktop-account / desktop_library / desktop_assistant 一致。
// ---------------------------------------------------------------------------
function mockTauri(data) {
  const calls = [];
  window.__mockCalls = calls;
  const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        calls.push({ cmd, action: args?.request?.action ?? null, args: clone(args) });
        if (cmd === 'workspace_account') {
          const action = args?.request?.action;
          if (action === 'current') return data.identity;
          if (action === 'captcha') return { captcha_id: '00000000-0000-0000-0000-000000000000', question: '1+1=?', image_data: '', beta_registration_enabled: false };
          return null;
        }
        if (cmd === 'workspace_library') {
          const action = args?.request?.action;
          if (action === 'menu') return data.rights;
          if (action === 'dashboard') return data.dashboard;
          if (action === 'review_inbox') return { items: [], more: false };
          return null;
        }
        if (cmd === 'workspace_agent_runtime') {
          const action = args?.request?.action;
          if (action === 'list_conversations') return { items: [] };
          return null;
        }
        if (cmd === 'workspace_account_assistant') {
          if (args?.request?.action === 'knowledge_context') return data.knowledgeContext;
          return null;
        }
        if (cmd === 'workspace_local_review_tasks') return { tasks: [] };
        if (cmd === 'workspace_list') {
          const rel = String(args?.relative ?? '');
          if (rel === '' || rel === '.') return data.listing;
          if (rel === 'src') return data.listingSrc;
          return { entries: [], next_offset: null };
        }
        if (cmd === 'workspace_read') return data.sample;
        if (cmd === 'workspace_recent_workspaces') return [];
        if (cmd === 'workspace_resume_hint') return null;
        if (cmd === 'workspace_context') return null;
        if (cmd === 'workspace_butler_council') return null;
        if (cmd === 'workspace_analytics') return null;
        if (cmd === 'workspace_git_status') return null;
        if (cmd === 'workspace_set_window_status') return null;
        return null;
      },
      Channel: class { constructor() { this.onmessage = null; } },
    },
    event: { listen: async () => () => {} },
  };
}

const MOCK_DATA = {
  identity: {
    id: '101',
    scope: '11111111-1111-4111-8111-111111111111',
    username: 'demo',
    nickname: '演示成员',
    role: 'reviewer',
    expires_in: 3600,
  },
  rights: {
    role: 'reviewer',
    super_admin: false,
    admin: false,
    reviewer: true,
    permissions: ['review:start', 'security:view', 'pentest:view', 'file:view', 'project:create', 'report:view', 'task:view'],
    exchange_submissions: true,
    report_templates: false,
    rate_review: false,
    review_queue: false,
    refund_review: false,
    agent_studio: false,
    companies: [],
    enterprise_member: false,
    sections: ['projects', 'tasks', 'reports', 'issues', 'forum', 'tickets', 'feedback'],
    overview: false,
    audit: false,
    finance: false,
    create_project: true,
    view_files: true,
    partial: false,
  },
  dashboard: {
    facts: [
      ['接入项目', '15'],
      ['代码审查', '19'],
      ['累计发现问题', '122'],
      ['本账号 Token 用量', '277,154'],
      ['钱包可用积分', '99,999,985,499 积分'],
    ],
    recent: [
      { id: '1', title: 'demo-repo 安全审查', project: 'demo-repo', status: 'completed' },
      { id: '2', title: '支付模块审查', project: 'pay-core', status: 'running' },
    ],
  },
  listing: {
    entries: [
      { name: 'src', directory: true },
      { name: 'docs', directory: true },
      { name: 'README.md', directory: false, editable: false },
      { name: 'package.json', directory: false, editable: true },
      { name: 'app.py', directory: false, editable: true },
    ],
    next_offset: null,
  },
  listingSrc: {
    entries: [
      { name: 'main.py', directory: false, editable: true },
      { name: 'auth.py', directory: false, editable: true },
    ],
    next_offset: null,
  },
  sample: Array.from({ length: 80 }, (_, i) =>
    `${String(i + 1).padStart(3, ' ')}  def function_${i + 1}(value):  # TODO: check auth and injection risk`
  ).join('\n'),
  knowledgeContext: {
    kind: 'knowledge_context',
    data: {
      role: 'reviewer',
      can_admin_mode: false,
      scopes: {
        system: { allowed: true, label: '系统知识库', count: 12, mode: 'rules_and_guides', reason: '按账号权限读取系统审查规范与安全基线' },
        personal: { allowed: true, label: '个人知识库', count: 3, chunks: 10, reason: '严格隔离当前登录账号的个人文档与历史知识' },
        group: { allowed: false, label: '小组知识库', count: 0, groups: [], reason: '当前账号暂未分配所属企业工作小组' },
        enterprise: { allowed: false, label: '企业知识库', count: 0, enterprises: [], reason: '当前账号未加入企业' },
      },
    },
  },
};

// ---------------------------------------------------------------------------
// 页面内 snapshot（全部在 evaluate 里取 DOM 实测值；输出 JSON 可序列化）。
// ---------------------------------------------------------------------------
function takeSnapshot({ label }) {
  const round = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  const R = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return {
      x: round(b.x), y: round(b.y), w: round(b.width), h: round(b.height),
      top: round(b.top), right: round(b.right), bottom: round(b.bottom), left: round(b.left),
    };
  };
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const vis = (el) => {
    if (!el) return false;
    try {
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return false;
    } catch { /* ignore */ }
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const rect = (s) => R($(s));
  const csOf = (el) => (el ? getComputedStyle(el) : null);
  const overlapArea = (a, b) => {
    if (!a || !b) return 0;
    return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  };
  const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

  const vw = innerWidth, vh = innerHeight;
  const panel = $('#assistant-chat-panel');
  const panelR = R(panel);
  const main = $('main.editor-canvas');
  const mainR = R(main);
  const navR = R($('#prism-nav-rail'));
  const projectR = R($('#project-rail'));
  const roleR = R($('#role-home'));
  const wsR = R($('#workspace'));

  // CSS 文字排版探针（display 后取 computed，另记 line-height/font-size 比）
  const typoProps = {
    body: 'body',
    barTitle: 'header.bar .app-identity h1',
    topTab: '#prism-top-tabs .prism-top-tab',
    navGroupTitle: '#prism-nav-rail .prism-nav-group-title',
    navItem: '#prism-nav-rail .prism-nav-item',
    roleTitle: '#role-home-title',
    roleLink: '#role-home .role-links button',
    metricDt: '.role-metrics dt',
    metricDd: '.role-metrics dd',
    sectionH3: '#role-home .role-block h3',
    roleRowButton: '.role-rows button',
    roleRowSmall: '.role-rows small',
    roleNote: '.role-note',
    entriesButton: '#entries button',
    directory: '#directory',
    sourceTitle: '#file',
    sourceFacts: '#source-facts',
    preview: '#preview',
    codeLines: '#code-lines',
    editorCode: '.prism-ed-code',
    editorGutter: '.prism-ed-gutter',
    canvasStatus: '.canvas-status .status',
    assistantTitle: '#assistant-chat-title',
    assistantSelect: '#assistant-chat-sessions',
    assistantModeBtn: '#assistant-mode',
    quickChip: '.prism-quick-chip',
    turns: '#assistant-chat-turns',
    assistantQuestion: '.assistant-chat-question',
    assistantAnswer: '.assistant-chat-answer',
    mdBody: '.prism-md-body',
    assistantInput: '#assistant-chat-input',
    assistantSend: '#assistant-chat-send',
    runtimePill: '#assistant-runtime-pill',
    assistantError: '#assistant-chat-error',
  };
  const typography = {};
  for (const [key, sel] of Object.entries(typoProps)) {
    const el = $(sel);
    if (!el || !vis(el)) { typography[key] = null; continue; }
    const cs = csOf(el);
    const fs = num(cs.fontSize);
    const lh = cs.lineHeight === 'normal' ? null : num(cs.lineHeight);
    const b = el.getBoundingClientRect();
    typography[key] = {
      fontSizePx: fs,
      lineHeightPx: lh,
      lineHeightRatio: fs && lh ? round(lh / fs) : null,
      fontWeight: cs.fontWeight,
      fontFamily: cs.fontFamily.length > 90 ? cs.fontFamily.slice(0, 90) : cs.fontFamily,
      w: round(b.width), h: round(b.height),
    };
  }

  // 通用滚动条扫描
  const scrollables = [];
  for (const el of $$('body *')) {
    if (!(el instanceof HTMLElement)) continue;
    const cs = getComputedStyle(el);
    if (!['auto', 'scroll'].includes(cs.overflowY)) continue;
    if (!vis(el) || el.clientHeight === 0) continue;
    if (el.scrollHeight > el.clientHeight + 1) {
      scrollables.push({
        name: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className.trim()
          ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        overflowY: cs.overflowY,
        rect: R(el),
      });
    }
  }

  // 可见元素里「内容宽于容器」的裁切候选（只看有实际文本的）
  const clippedCandidates = [];
  for (const el of $$('body *')) {
    if (!(el instanceof HTMLElement) || !vis(el)) continue;
    const cs = getComputedStyle(el);
    if (!/hidden|clip/.test(cs.overflowX)) continue;
    if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2) {
      clippedCandidates.push({
        name: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className.trim()
          ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`,
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 60),
      });
    }
  }

  const overflowingRight = [];
  for (const el of $$('body *')) {
    if (!vis(el)) continue;
    const b = el.getBoundingClientRect();
    if (b.width > 0 && b.right > vw + 1) {
      overflowingRight.push({
        name: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : ''}`,
        right: round(b.right), w: round(b.width), text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 40),
      });
      if (overflowingRight.length >= 15) break;
    }
  }

  // 助手各区块
  const partSelectors = {
    header: '#assistant-chat-panel .app-sheet-header',
    title: '#assistant-chat-title',
    expandBtn: '#assistant-window-expand',
    closeBtn: '#close-assistant-chat',
    runtimePill: '#assistant-runtime-pill',
    memberChat: '#assistant-member-chat',
    guestHelp: '#assistant-guest-help',
    controls: '.assistant-chat-controls',
    sessions: '#assistant-chat-sessions',
    tools: '#assistant-tools',
    kbBar: '#assistant-kb-bar',
    runtimeViz: '#assistant-runtime-viz',
    turns: '#assistant-chat-turns',
    quickPrompts: '#assistant-quick-prompts',
    workReceipt: '#assistant-work-receipt',
    compose: '#assistant-chat-compose',
    input: '#assistant-chat-input',
    send: '#assistant-chat-send',
    fileChipBar: '#assistant-file-chip-bar',
    error: '#assistant-chat-error',
    status: '#assistant-chat-status',
  };
  const parts = {};
  for (const [k, sel] of Object.entries(partSelectors)) {
    const el = $(sel);
    if (!el) { parts[k] = null; continue; }
    parts[k] = {
      visible: vis(el), rect: R(el),
      text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 80),
      scroll: {
        scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, scrollTop: el.scrollTop,
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        overflowY: getComputedStyle(el).overflowY, overflowX: getComputedStyle(el).overflowX,
      },
    };
  }

  const expandEl = $('#assistant-window-expand');
  const expandCs = expandEl ? getComputedStyle(expandEl) : null;
  const after = getComputedStyle(document.body, '::after');
  const afterContent = after.content;
  const hasBackdrop = afterContent && afterContent !== 'none' && afterContent !== 'normal';

  // 助手几何 + 占比
  let assistant = null;
  if (panel) {
    const pcs = getComputedStyle(panel);
    const left = panelR.x, right = vw - panelR.right, top = panelR.y, bottom = vh - panelR.bottom;
    assistant = {
      hidden: panel.hidden,
      classes: panel.className.split(/\s+/).filter(Boolean),
      rect: panelR,
      computed: {
        position: pcs.position,
        left: pcs.left, top: pcs.top, right: pcs.right, bottom: pcs.bottom,
        width: pcs.width, height: pcs.height, maxHeight: pcs.maxHeight,
        minWidth: pcs.minWidth, minHeight: pcs.minHeight,
        borderRadius: pcs.borderRadius, zIndex: pcs.zIndex,
        overflow: pcs.overflow,
      },
      margins: { left: round(left), right: round(right), top: round(top), bottom: round(bottom) },
      ratios: {
        widthPct: round((panelR.w / vw) * 100),
        heightPct: round((panelR.h / vh) * 100),
        areaPct: round(((panelR.w * panelR.h) / (vw * vh)) * 100),
      },
      centerOffset: { dx: round(panelR.x + panelR.w / 2 - vw / 2), dy: round(panelR.y + panelR.h / 2 - vh / 2) },
      expandLabel: expandEl ? expandEl.textContent.trim() : null,
      expandDisplay: expandCs ? expandCs.display : null,
      expandVisible: vis(expandEl),
      backdrop: hasBackdrop ? {
        content: afterContent, position: after.position, backgroundColor: after.backgroundColor,
        zIndex: after.zIndex, pointerEvents: after.pointerEvents, inset: after.inset,
      } : null,
      localStorageBounds: (() => { try { return localStorage.getItem('prism.ux.xiaolingBounds'); } catch { return null; } })(),
    };
  }

  // 布局 + 重叠
  const grid = $('.workbench-grid');
  const layout = {
    breakpoint: {
      min980: matchMedia('(min-width: 980px)').matches,
      max820: matchMedia('(max-width: 820px)').matches,
      min1120: matchMedia('(min-width: 1120px)').matches,
      max1160: matchMedia('(max-width: 1160px)').matches,
    },
    gridTemplateColumns: grid ? getComputedStyle(grid).gridTemplateColumns : null,
    gridRect: R(grid),
    navRail: navR, projectRail: projectR, main: mainR, roleHome: roleR, workspace: wsR,
    navScroll: (() => { const e = $('#prism-nav-rail'); return e ? { clientWidth: e.clientWidth, scrollWidth: e.scrollWidth, clientHeight: e.clientHeight, scrollHeight: e.scrollHeight, overflowX: getComputedStyle(e).overflowX, overflowY: getComputedStyle(e).overflowY } : null; })(),
    mainScroll: (() => { const e = main; return e ? { clientWidth: e.clientWidth, scrollWidth: e.scrollWidth, clientHeight: e.clientHeight, scrollHeight: e.scrollHeight, overflowY: getComputedStyle(e).overflowY } : null; })(),
    document: {
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      clientHeight: document.documentElement.clientHeight,
      scrollHeight: document.documentElement.scrollHeight,
    },
    adjacentOverlaps: {
      navVsProject: round(overlapArea(navR, projectR)),
      navVsMain: round(overlapArea(navR, mainR)),
      projectVsMain: round(overlapArea(projectR, mainR)),
    },
  };

  // 助手 vs 主内容
  let overlap = null;
  if (panelR && mainR && !panel.hidden) {
    const ov = overlapArea(panelR, mainR);
    const mainArea = mainR.w * mainR.h;
    overlap = {
      panelVsMainArea: round(ov),
      pctOfMain: round((ov / mainArea) * 100),
      pctOfPanel: round((ov / (panelR.w * panelR.h)) * 100),
    };
  }

  // 裁切 / 视口检查
  const composeR = parts.compose?.rect || null;
  const inputR = parts.input?.rect || null;
  const sendR = parts.send?.rect || null;
  const clipping = {
    composeInsidePanel: !!(composeR && panelR && composeR.bottom <= panelR.bottom + 0.5 && composeR.top >= panelR.top - 0.5),
    composeInsideViewport: !!(composeR && composeR.top >= 0 && composeR.bottom <= vh + 0.5),
    inputInsideViewport: !!(inputR && inputR.top >= 0 && inputR.bottom <= vh + 0.5),
    sendInsideViewport: !!(sendR && sendR.top >= 0 && sendR.bottom <= vh + 0.5),
    sendVisible: !!(parts.send?.visible),
    panelBottomGap: panelR ? round(vh - panelR.bottom) : null,
    panelRightGap: panelR ? round(vw - panelR.right) : null,
    composeBottomVsPanelBottom: composeR && panelR ? round(composeR.bottom - panelR.bottom) : null,
    turnsBottomVsComposeTop: parts.turns?.rect && composeR ? round(composeR.top - parts.turns.rect.bottom) : null,
  };

  // 角色工作台内容
  const roleHome = (() => {
    const rh = $('#role-home');
    if (!rh || !vis(rh)) return null;
    const cs = getComputedStyle(rh);
    const padX = num(cs.paddingLeft) + num(cs.paddingRight);
    const contentW = round(rh.clientWidth - padX);
    const metricCards = $$('.role-metrics > div').map((card) => {
      const dt = card.querySelector('dt'), dd = card.querySelector('dd');
      const ddcs = dd ? getComputedStyle(dd) : null;
      const ddLH = ddcs ? num(ddcs.lineHeight) : null;
      const ddH = dd ? dd.getBoundingClientRect().height : 0;
      return {
        label: dt ? dt.textContent.trim() : null,
        value: dd ? dd.textContent.trim() : null,
        w: round(card.getBoundingClientRect().width),
        h: round(card.getBoundingClientRect().height),
        ddH: round(ddH),
        ddLines: ddLH ? Math.round(ddH / ddLH) : null,
        ddOverflowX: dd ? dd.scrollWidth > dd.clientWidth + 1 : null,
      };
    });
    const blocks = $$('#role-home .role-block').map((b) => ({
      h: round(b.getBoundingClientRect().height), w: round(b.getBoundingClientRect().width),
      title: (b.querySelector('h3')?.textContent || '').trim().slice(0, 30),
    }));
    return {
      rect: R(rh),
      paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight,
      contentWidth: contentW,
      cjkCharsPerLineAtBody: contentW ? round(contentW / 14) : null,
      scrollHeight: rh.scrollHeight, clientHeight: rh.clientHeight,
      metricGridColumns: getComputedStyle($('.role-metrics')).gridTemplateColumns,
      metricCards,
      metricCardsPerRow: (() => {
        const cards = $$('.role-metrics > div');
        if (!cards.length) return 0;
        const top = cards[0].getBoundingClientRect().top;
        return cards.filter((c) => Math.abs(c.getBoundingClientRect().top - top) < 2).length;
      })(),
      blocks,
      blockCount: blocks.length,
      linksHeight: R($('#role-home .role-links'))?.h ?? null,
      contentScrollHeight: (() => { const e = rh.querySelector('[data-content]'); return e ? e.scrollHeight : null; })(),
    };
  })();

  // 本地源码审查内容
  const workspace = (() => {
    const w = $('#workspace');
    if (!w || !vis(w)) return null;
    const prev = $('#preview');
    const pcs = prev ? getComputedStyle(prev) : null;
    const entries = $$('#entries button');
    return {
      rect: R(w),
      fileTitle: ($('#file')?.textContent || '').trim(),
      sourceFacts: ($('#source-facts')?.textContent || '').trim(),
      preview: prev ? {
        visible: vis(prev), rect: R(prev),
        fontSize: pcs.fontSize, lineHeight: pcs.lineHeight,
        clientHeight: prev.clientHeight, scrollHeight: prev.scrollHeight,
        valueLength: prev.value.length,
      } : null,
      codePaper: R($('#code-paper')),
      codeLines: R($('#code-lines')),
      entryCount: entries.length,
      directoryText: ($('#directory')?.textContent || '').trim(),
      wsShellWidth: w.getBoundingClientRect().width,
      mainContentWidth: round(mainR ? mainR.w : null),
    };
  })();

  // v2 代码引擎的实际渲染（#preview textarea 在 is-v2-engine 下 display:none，真正显示的是 .prism-ed-root 的行）
  const edRoot = $('.prism-ed-root');
  const editor = edRoot && vis(edRoot) ? (() => {
    const ecs = getComputedStyle(edRoot);
    const rows = $$('.prism-ed-row');
    const edCode = $('.prism-ed-code');
    const gutter = $('.prism-ed-gutter');
    const codeCs = edCode ? getComputedStyle(edCode) : null;
    const rowR = rows[0] ? R(rows[0]) : null;
    return {
      rootRect: R(edRoot),
      fontSize: ecs.fontSize, lineHeight: ecs.lineHeight, lineHeightRatio: round(num(ecs.lineHeight) / num(ecs.fontSize)),
      fontFamily: ecs.fontFamily.slice(0, 80),
      rows: rows.length,
      rowHeight: rowR ? rowR.h : null,
      firstRow: rowR,
      codeFontSize: codeCs ? codeCs.fontSize : null,
      codeLineHeight: codeCs ? codeCs.lineHeight : null,
      gutterFontSize: gutter ? getComputedStyle(gutter).fontSize : null,
      codeScrollWidth: edCode ? edCode.scrollWidth : null,
      codeClientWidth: edCode ? edCode.clientWidth : null,
      rootScrollWidth: edRoot.scrollWidth, rootClientWidth: edRoot.clientWidth,
      rootScrollHeight: edRoot.scrollHeight, rootClientHeight: edRoot.clientHeight,
      wrapped: !!$('#code-paper.is-wrapped'),
      codeSample: edCode ? (edCode.textContent || '').slice(0, 80) : null,
    };
  })() : null;

  return {
    label,
    viewport: { w: vw, h: vh, dpr: devicePixelRatio },
    bodyClass: document.body.className,
    assistant,
    layout,
    overlap,
    parts,
    clipping,
    typography,
    roleHome,
    workspace,
    editor,
    detailsOpen: !!document.querySelector('#assistant-tools[open]'),
    kbBarRendered: (() => { const b = document.querySelector('#assistant-kb-bar'); return b ? b.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true }) : null; })(),
    scrollables,
    clippedCandidates,
    overflowingRight,
    scrollbarCount: scrollables.length,
    checks: {
      docHorizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      bodyOverflow: getComputedStyle(document.body).overflow,
      panelDocScroll: panelR ? { scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight, overflowY: pcsOverflow(panel) } : null,
    },
  };

  function pcsOverflow(el) { return getComputedStyle(el).overflowY; }
}

// ---------------------------------------------------------------------------
// 场景驱动
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(page, fn, arg, timeout = 15000) {
  await page.waitForFunction(fn, arg, { timeout });
}

async function openHome(page) {
  await page.goto(BASE, { waitUntil: 'load' });
  await waitFor(page, () => {
    const rh = document.querySelector('#role-home');
    const sb = document.querySelector('#prism-nav-rail');
    return rh && !rh.hidden && sb && !sb.hidden && document.querySelector('.role-metrics');
  });
  await sleep(250);
}

async function enterLocalWorkspace(page) {
  await page.evaluate(() => window.prismLocalWorkspace.openDownloaded({ label: 'demo-repo', identity: 'demo' }));
  await waitFor(page, () => {
    const ws = document.querySelector('#workspace');
    return ws && !ws.hidden && document.querySelectorAll('#entries button').length > 0;
  });
  await sleep(250);
  // 560x400 下 app.py 按钮会被上层导航拦住 pointer 事件（Playwright click 实测被 intercept），
  // 为继续量布局，这里用 DOM .click() 触发同一个按钮 handler，并把拦截情况记下来。
  const entryClick = await page.evaluate(() => {
    const b = document.querySelector('#entries button[data-relative="app.py"]');
    if (!b) return { found: false };
    b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    const blockedBy = hit && !b.contains(hit)
      ? `${hit.tagName.toLowerCase()}${hit.id ? '#' + hit.id : ''}${typeof hit.className === 'string' && hit.className.trim() ? '.' + hit.className.trim().split(/\s+/)[0] : ''}`
      : null;
    b.click();
    return {
      found: true,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      hitTest: hit ? `${hit.tagName.toLowerCase()}${hit.id ? '#' + hit.id : ''}` : null,
      blockedBy,
    };
  });
  await waitFor(page, () => {
    const p = document.querySelector('#preview');
    return p && p.value.length > 100 && document.querySelector('#file').textContent.includes('app.py');
  });
  await sleep(350);
  return entryClick;
}

async function openAssistant(page) {
  await page.click('#workspace-chat');
  await waitFor(page, () => {
    const p = document.querySelector('#assistant-chat-panel');
    const inp = document.querySelector('#assistant-chat-input');
    return p && !p.hidden && inp && !inp.disabled;
  });
  // 等 runtime pill（空闲）出现，确认初始化完成
  await sleep(600);
}

async function clickExpand(page) {
  const info = await page.evaluate(() => {
    const b = document.querySelector('#assistant-window-expand');
    if (!b) return { exists: false };
    const r = b.getBoundingClientRect();
    const cs = getComputedStyle(b);
    return { exists: true, visible: r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden', text: b.textContent.trim(), x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (!info.exists || !info.visible) return false;
  await page.click('#assistant-window-expand');
  await sleep(350);
  return true;
}

async function sendSyntheticTurn(page) {
  // 在 560x400 下发送按钮被裁切（见 clipping.sendInsideViewport），不能依赖真实 pointer click；
  // 这里用原生 value setter + input 事件 + form.requestSubmit 走同一条 submit → sendMessage → interceptSend 链路。
  const sent = await page.evaluate(() => {
    const inp = document.querySelector('#assistant-chat-input');
    if (!inp) return { ok: false, reason: 'no input' };
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(inp, '打开 app.py');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    const form = document.querySelector('#assistant-chat-compose');
    form.requestSubmit(document.querySelector('#assistant-chat-send'));
    return { ok: true, disabled: document.querySelector('#assistant-chat-send')?.disabled };
  });
  if (!sent.ok) throw new Error('无法发起合成回合：' + JSON.stringify(sent));
  await page.waitForFunction(() => document.querySelectorAll('#assistant-chat-turns > li').length >= 1, null, { timeout: 8000 });
  await sleep(700);
}

async function runScenario(browser, vw, vh, scene) {
  const context = await browser.newContext({
    viewport: { width: vw, height: vh },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
  await page.addInitScript(mockTauri, MOCK_DATA);

  const shots = {};
  const snap = async (name) => {
    const s = await page.evaluate(takeSnapshot, { label: name });
    s.label = name;
    s.pageErrors = pageErrors.slice();
    return s;
  };

  const result = { scene, viewport: { width: vw, height: vh }, states: {}, screens: shots };
  await openHome(page);
  result.states.initial = await snap('initial');
  if (scene === 'local') {
    result.entryClick = await enterLocalWorkspace(page);
    result.states.localInitial = await snap('localInitial');
  }
  await page.screenshot({ path: path.join(SCREENS, `${vw}x${vh}-${scene}-initial.png`) });
  result.screens.initial = `${vw}x${vh}-${scene}-initial.png`;

  await openAssistant(page);
  result.states.default = await snap('default');
  await page.screenshot({ path: path.join(SCREENS, `${vw}x${vh}-${scene}-default.png`) });
  result.screens.default = `${vw}x${vh}-${scene}-default.png`;

  const expandAvailable = await clickExpand(page);
  result.expandAvailable = expandAvailable;
  if (expandAvailable) {
    result.states.wide = await snap('wide');
    await page.screenshot({ path: path.join(SCREENS, `${vw}x${vh}-${scene}-wide.png`) });
    result.screens.wide = `${vw}x${vh}-${scene}-wide.png`;
    // 复原 → 回到 default
    const back = await clickExpand(page);
    result.restoreClicked = back;
    await sleep(250);
    result.states.restored = await snap('restored');
  }

  // 发一条会被 interceptSend 合成回合的消息（不依赖后端）→ 看对话区有内容时有没有滚动条
  await sendSyntheticTurn(page);
  result.states.defaultTurn = await snap('defaultTurn');
  await page.screenshot({ path: path.join(SCREENS, `${vw}x${vh}-${scene}-default-turn.png`) });
  result.screens.defaultTurn = `${vw}x${vh}-${scene}-default-turn.png`;

  if (expandAvailable) {
    await page.click('#assistant-window-expand');
    await sleep(350);
    result.states.wideTurn = await snap('wideTurn');
    await page.screenshot({ path: path.join(SCREENS, `${vw}x${vh}-${scene}-wide-turn.png`) });
    result.screens.wideTurn = `${vw}x${vh}-${scene}-wide-turn.png`;
  }

  result.calls = await page.evaluate(() => {
    const seen = new Map();
    for (const c of window.__mockCalls || []) {
      const key = c.cmd + (c.action ? `:${c.action}` : '');
      seen.set(key, (seen.get(key) || 0) + 1);
    }
    return [...seen.entries()].map(([key, n]) => ({ key, n }));
  });

  await context.close();
  return result;
}

// ---------------------------------------------------------------------------
async function main() {
  const { chromium } = await loadPlaywright();
  const server = await ensureServer();
  const browser = await chromium.launch({ executablePath: chromeExecutable(), headless: true, args: ['--no-sandbox'] });

  const meta = {
    generatedAt: new Date().toISOString(),
    baseUrl: BASE,
    repo: REPO,
    chrome: chromeExecutable(),
    viewportDeviceScaleFactor: 1,
    colorScheme: 'light',
    reducedMotion: 'reduce',
    note: 'CSS px 视作窗口「点」；headless Chromium 无 macOS 原生 titlebar/真实 1.31x 截图像素。',
    screens: SCREENS,
  };

  const out = { meta, viewports: [] };
  try {
    for (const [vw, vh] of VIEWPORTS) {
      console.log(`\n=== ${vw}x${vh} ===`);
      const entry = { width: vw, height: vh, scenes: {} };
      for (const scene of ['roleHome', 'local']) {
        process.stdout.write(`  - ${scene} ... `);
        const r = await runScenario(browser, vw, vh, scene);
        entry.scenes[scene] = r;
        const d = r.states.default;
        const w = r.states.wide;
        console.log(
          `default ${d.assistant?.rect?.w}x${d.assistant?.rect?.h} @(${d.assistant?.rect?.x},${d.assistant?.rect?.y})` +
          (w ? ` | wide ${w.assistant?.rect?.w}x${w.assistant?.rect?.h} @(${w.assistant?.rect?.x},${w.assistant?.rect?.y})` : ' | wide: 不可用')
        );
      }
      out.viewports.push(entry);
    }
  } finally {
    await browser.close();
    if (server && !cli.keepOpen) {
      try { server.kill('SIGTERM'); } catch {}
    }
  }

  const file = path.join(OUT, 'proportion-measurements.json');
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`\n已写 ${file}`);
  console.log(`截图目录：${SCREENS}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
