/* 轻量拼音首字母匹配与 Frecency 排序，兼容浏览器与 Node 单元测试。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.prismPinyin = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 按拼音首字母分组的常用及 Prism 功能词汉字映射表
  const GROUPS = {
    a: '安案按暗奥爱',
    b: '报版本包板帮保倍备编标表别并博补不部步',
    c: '查册产常场超撤成程重出初处除传窗创词次从存错',
    d: '打大代带待单当导到得登等低底地第点电典调定订动冻读度端断段对兑多',
    e: '二额恶',
    f: '发翻反范方防访放飞非费分丰风封服浮符福辅复副负付',
    g: '改概干刚高告格个给根跟更工公功攻共构购估孤固关观管光广归规滚过',
    h: '还海含函行航好号合何核和黑痕很红后候呼忽狐户护花划华画话坏欢环换回汇会混活火或获',
    j: '机积基及极急级即集几己计记既继加家假价架间检简见建将降交教较接阶结解界借今金仅进近禁京经精景静净镜九久就旧居局举矩句具据聚卷绝决军均',
    k: '开刊看康考科可克客肯空控口扣苦库跨快宽框况亏扩',
    l: '来蓝览栏劳老乐类冷离理力历立利例粒连联怜练量聊料列林临邻灵铃菱零领令流留六龙漏露路录滤履律绿论略轮罗落络',
    m: '码买卖满慢忙毛么没每美门们萌盟迷密秘免面描秒名明铭模末莫某母木目牧',
    n: '拿哪内南难脑闹呢能你拟逆年念娘鸟您牛农弄奴女暖挪诺',
    o: '偶欧',
    p: '排牌盘判旁抛跑配佩赔喷朋批皮片便平评凭瓶破迫剖铺普谱',
    q: '七期欺齐其奇歧起启企气器恰千迁前潜浅欠嵌枪强墙抢悄切且亲侵轻清情请庆穷区驱趋曲取去全权缺确群',
    r: '然燃染让饶热人认任日容融冗柔肉如入软锐若弱',
    s: '三散扫色森杀删山闪伤商上尚烧少设社射涉申伸身深神审慎升生声省胜剩失师诗施十石时识实史使始示世市事试势视室释收手守首寿受授售书输熟属术数述树刷双谁水顺说司丝私思死四似松送搜苏俗诉速素算虽随岁损缩所锁',
    t: '他她它塔台太态谈探碳堂讨特腾提题体替天添条调贴铁厅听停通同统痛偷头投透图突涂徒途土吐团推退吞托拖脱妥',
    w: '挖外完玩晚万王网往忘望危微威为违唯维伟伪尾未位味喂温文闻问稳翁我握卧污乌无五午武舞务物误',
    x: '西吸希息稀习席洗喜系细隙下夏先纤鲜闲显险现限线相箱详想向象项销消小晓校笑效协写泄谢心新信兴星行形型醒兴修休秀袖虚须需许序叙宣选学雪寻询巡训迅讯',
    y: '压押鸦鸭牙芽亚烟言严研延沿颜掩眼演验厌宴燕扬羊阳杨洋仰养样邀腰摇遥咬要药也业叶页一伊衣医依仪宜移遗已以尾异易意毅议译翼因阴音银引饮印应英迎盈营影映硬拥永用优幽邮犹油游友有又右幼诱于余鱼愉渔与语玉域育预遇喻御愈元员原园圆源远愿院月越跃云匀允运晕韵',
    z: '杂灾载在再咱暂赞脏早造责择则增赠扎摘宅窄债沾展占战站张章涨掌丈账招找召照遮折者这真针侦珍诊阵震镇争征整正证政之支枝知织执直值职指止只至制治智置中终种重周洲州舟骤珠株诸逐主助住注驻祝专砖转传装状追追踪准桌捉着资姿滋子自字宗综总纵走租足族阻组钻嘴最罪尊遵左作做坐座',
  };

  const CHAR_MAP = Object.create(null);
  for (const [letter, chars] of Object.entries(GROUPS)) {
    for (const ch of chars) {
      if (!CHAR_MAP[ch]) CHAR_MAP[ch] = letter;
      else if (!CHAR_MAP[ch].includes(letter)) CHAR_MAP[ch] += letter;
    }
  }

  function initials(text) {
    const src = String(text || '');
    let out = '';
    for (const ch of src) {
      if (/[a-zA-Z0-9]/.test(ch)) {
        out += ch.toLowerCase();
      } else if (CHAR_MAP[ch]) {
        out += CHAR_MAP[ch][0];
      }
    }
    return out;
  }

  function isSubsequence(needle, haystack) {
    if (!needle) return true;
    let ni = 0;
    for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
      if (haystack[hi] === needle[ni]) ni += 1;
    }
    return ni === needle.length;
  }

  function matchScore(query, title, extraKeys = '') {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return 1;
    const titleStr = String(title || '').toLowerCase();
    const combined = `${titleStr} ${String(extraKeys || '').toLowerCase()}`;
    if (titleStr === q) return 120;
    if (titleStr.startsWith(q)) return 100;
    if (titleStr.includes(q)) return 80;
    if (combined.includes(q)) return 65;

    if (/^[a-z0-9]+$/.test(q)) {
      const pyTitle = initials(title);
      if (pyTitle.startsWith(q)) return 75;
      if (pyTitle.includes(q)) return 55;
      const pyAll = initials(`${title} ${extraKeys}`);
      if (pyAll.startsWith(q)) return 50;
      if (pyAll.includes(q)) return 40;
      if (isSubsequence(q, pyTitle)) return 28;
    }

    if (isSubsequence(q, combined)) return 15;
    return 0;
  }

  function frecencyScore(entry, nowMs = Date.now()) {
    if (!entry || !entry.count) return 0;
    const ageDays = Math.max(0, (nowMs - (Number(entry.lastUsed) || nowMs)) / 86400000);
    const decay = Math.pow(0.5, ageDays / 7);
    return Math.round(entry.count * decay * 10);
  }

  function rankWithFrecency(items, query, frecencyMap = {}, getFields = (item) => ({ key: item.key, title: item.title, extra: '' })) {
    const q = String(query || '').trim();
    const nowMs = Date.now();
    const scored = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const { key, title, extra } = getFields(item);
      const m = matchScore(q, title, extra);
      if (q && m <= 0) continue;
      const freq = frecencyScore(frecencyMap?.[key], nowMs);
      const total = q ? m * 10 + freq : freq;
      scored.push({ item, match: m, frecency: freq, score: total, index: i });
    }
    scored.sort((a, b) => b.score - a.score || b.match - a.match || a.index - b.index);
    return scored.map((entry) => entry.item);
  }

  return { initials, matchScore, frecencyScore, rankWithFrecency };
});
