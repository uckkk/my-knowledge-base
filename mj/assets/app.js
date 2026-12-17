(function () {
  'use strict';

  var DATA = window.PKU_DATA;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };
  var grid = $('#grid'), chipsEl = $('#chips'), statusEl = $('#status'), emptyEl = $('#empty');
  var qInput = $('#q'), qClear = $('#q-clear'), countEl = $('#count'), syncEl = $('#sync');
  var drawer = $('#drawer'), sheet = $('#info');

  if (!DATA) {
    emptyEl.hidden = false;
    emptyEl.innerHTML = '<p>数据文件 data.js 没有加载出来</p><p>请先运行 scripts/build_site.py 生成数据</p>';
    return;
  }

  /* ---------------- 工具 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function fold(s) { return String(s || '').toLowerCase(); }

  var toastEl = null, toastTimer = 0;
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 1700);
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function flash(btn) {
    if (!btn || btn._busy) return;
    btn._busy = true;
    var old = btn.innerHTML;
    btn.classList.add('ok');
    btn.innerHTML = '<svg class="ic"><use href="#i-check"/></svg>已复制';
    setTimeout(function () {
      btn.classList.remove('ok');
      btn.innerHTML = old;
      btn._busy = false;
    }, 1400);
  }

  function copy(text, btn) {
    var done = function (ok) {
      if (!ok) { toast('复制失败，请手动选择'); return; }
      toast('已复制 ' + (text.length > 44 ? text.slice(0, 44) + '…' : text));
      flash(btn);
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(fallbackCopy(text)); });
    } else {
      done(fallbackCopy(text));
    }
  }

  /* 复制规则：每段提示词有「English」「中文」两个复制框。
     参数在构建时已规范化（--profile → --p、参数之间补空格、漏横线补齐），这里只负责叠参考图和变体。 */
  function hasP(text) { return /--p\s+[A-Za-z0-9]+/i.test(text); }
  function stripP(text) {
    return text.replace(/--p\s+[A-Za-z0-9]+(?:\s+[A-Za-z0-9]+)*/gi, '')
      .replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  function withSref(text, item) {
    if (/--sref\s/i.test(text)) return text;
    if (!item.images || !item.images.length) return text;
    return text.replace(/\s+$/, '') + ' --sref ' + location.origin + '/img/' + item.images[0].f + ' --sw 100';
  }

  /* ---------------- 模糊搜索 ---------------- */
  var CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
  var FIELDS = [['name', 0.6], ['num', 0.65], ['pvals', 0.65], ['htags', 0.7], ['tags', 0.75], ['prompt', 1], ['notes', 1]];

  function lev(a, b) {
    var m = a.length, n = b.length, i, j;
    if (!m) return n;
    if (!n) return m;
    var prev = [], cur = [];
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur[0] = i;
      for (j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      var t = prev; prev = cur; cur = t;
    }
    return prev[n];
  }

  // 在文本里找与词最接近的一段（允许 maxErr 处错字、漏字、多字）
  function bestWindow(term, text, maxErr) {
    var m = term.length, best = maxErr + 1;
    for (var len = Math.max(1, m - maxErr); len <= m + maxErr; len++) {
      for (var i = 0; i + len <= text.length; i++) {
        var d = lev(term, text.substr(i, len));
        if (d < best) best = d;
        if (best === 0) return 0;
      }
    }
    return best;
  }

  // 粗筛：词里至少 need 个字符出现在文本中
  function prefilter(term, text, need) {
    var needMap = {}, keys = [], ok = 0, i;
    for (i = 0; i < term.length; i++) {
      if (needMap[term[i]] === undefined) { needMap[term[i]] = 0; keys.push(term[i]); }
      needMap[term[i]]++;
    }
    for (i = 0; i < keys.length; i++) {
      var ch = keys[i], have = 0, idx = text.indexOf(ch);
      while (idx !== -1 && have < needMap[ch]) { have++; idx = text.indexOf(ch, idx + 1); }
      ok += Math.min(needMap[ch], have);
      if (ok >= need) return true;
    }
    return false;
  }

  function isSubseq(term, text) {
    var i = 0;
    for (var j = 0; j < text.length && i < term.length; j++) if (text[j] === term[i]) i++;
    return i === term.length;
  }

  function coverage(term, text) {
    var hit = 0, total = 0;
    for (var i = 0; i + 1 < term.length; i++) { total++; if (text.indexOf(term.substr(i, 2)) !== -1) hit++; }
    return total ? hit / total : 0;
  }

  // 分数越小越相关；Infinity 表示不匹配。标题、编号、P 值、标签优先于提示词和备注。
  function termScore(term, rec) {
    var best = Infinity, k, i, cjk = CJK.test(term) && term.length >= 2;
    for (k = 0; k < FIELDS.length; k++) {
      var text = rec[FIELDS[k][0]], w = FIELDS[k][1], s;
      if (!text) continue;
      i = text.indexOf(term);
      if (i >= 0) s = w < 1 ? w * (0.05 + Math.min(i, 200) / 2000) : 0.3 + Math.min(i, 400) / 4000;
      else if (cjk) {
        // 中文：按相邻两字的重合度，语序不同、中间隔字也能找到
        var cov = coverage(term, text);
        if (cov >= 0.5) s = w < 1 ? w * (0.2 + 0.15 * (1 - cov)) : 0.5 + 0.3 * (1 - cov);
      }
      if (s !== undefined && s < best) best = s;
    }
    if (best < Infinity) return best;

    // 错别字：做近似匹配（长字段只看开头一段）
    var maxErr = term.length >= 9 ? 3 : (term.length >= 6 ? 2 : (term.length >= 4 ? 1 : 0));
    if (maxErr >= 1) {
      for (k = 0; k < FIELDS.length; k++) {
        var st = rec[FIELDS[k][0]], fw = FIELDS[k][1];
        if (!st) continue;
        if (st.length > 240) st = st.slice(0, 240);
        if (!prefilter(term, st, term.length - maxErr)) continue;
        var d = bestWindow(term, st, maxErr);
        if (d <= maxErr) { var fs = fw < 1 ? fw * (0.4 + 0.2 * d / maxErr) : 0.7 + 0.2 * d / maxErr; if (fs < best) best = fs; }
      }
      if (best < Infinity) return best;
    }

    // 中文：所有字按顺序出现
    if (CJK.test(term) && term.length >= 3 && isSubseq(term, rec.all)) return 0.9;
    return Infinity;
  }

  function parseQuery(q) {
    return fold(q).replace(/[，。、；：,.;:|｜\/\\]+/g, ' ').split(/\s+/).filter(Boolean);
  }

  function search(items, terms) {
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i], total = 0, ok = true;
      for (var j = 0; j < terms.length; j++) {
        var s = termScore(terms[j], it._s);
        if (s === Infinity) { ok = false; break; }
        total += s;
      }
      if (ok) out.push({ it: it, score: total });
    }
    out.sort(function (a, b) { return a.score - b.score; });
    return out.map(function (x) { return x.it; });
  }

  function highlight(text, terms) {
    var lower = fold(text), ranges = [], i, j;
    for (i = 0; i < terms.length; i++) {
      var idx = lower.indexOf(terms[i]);
      while (idx !== -1) { ranges.push([idx, idx + terms[i].length]); idx = lower.indexOf(terms[i], idx + terms[i].length); }
    }
    if (!ranges.length) return esc(text);
    ranges.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    for (i = 0; i < ranges.length; i++) {
      var last = merged[merged.length - 1];
      if (last && ranges[i][0] <= last[1]) last[1] = Math.max(last[1], ranges[i][1]);
      else merged.push(ranges[i].slice());
    }
    var out = '', pos = 0;
    for (j = 0; j < merged.length; j++) {
      out += esc(text.slice(pos, merged[j][0])) + '<mark>' + esc(text.slice(merged[j][0], merged[j][1])) + '</mark>';
      pos = merged[j][1];
    }
    return out + esc(text.slice(pos));
  }

  /* ---------------- 数据整理 ---------------- */
  function prep(item, isCase) {
    var prompts = item.prompts.map(function (p) { return [p.text, p.en, p.zh].filter(Boolean).join('\n'); }).join('\n');
    var notes = item.notes.map(function (n) { return n.text; }).join('\n');
    var title = isCase ? item.title : item.name;
    item._title = title;
    item._s = {
      name: fold(title), num: fold(item.num || ''), pvals: fold(item.pvals.join(' ')),
      htags: fold((item.htags || []).join(' ')), tags: fold(item.tags.join(' ')),
      prompt: fold(prompts), notes: fold(notes)
    };
    item._s.all = [item._s.name, item._s.num, item._s.pvals, item._s.htags, item._s.tags, item._s.prompt, item._s.notes].join(' ');
    item._catText = fold([title].concat(item.htags || [], isCase ? item.tags : []).join(' '));
    return item;
  }
  DATA.entries.forEach(function (e) { prep(e, false); });
  DATA.cases.forEach(function (c) { prep(c, true); });
  var COLLECTIONS = { entries: DATA.entries, cases: DATA.cases };
  var BY_ID = {};
  DATA.entries.concat(DATA.cases).forEach(function (it) { BY_ID[it.id] = it; });

  var CATS = [
    ['中式美学', /中式|古风|国风|武侠|仙侠|港风/],
    ['电影感', /电影|静帧|分镜/],
    ['3D 写实', /3d|cg|写实/],
    ['概念场景', /概念场景|场景|建筑/],
    ['人像写真', /人像|写真|肖像|立绘/],
    ['胶片摄影', /胶片|摄影/],
    ['科幻', /科幻|赛博|机甲|机器人/],
    ['奇幻暗黑', /奇幻|暗黑|哥特/]
  ];

  /* ---------------- 状态 ---------------- */
  var state = { col: 'entries', cat: null, q: '' };
  var visible = [];
  var terms = [];

  function catItems(items) {
    var out = [];
    CATS.forEach(function (c) {
      var n = items.filter(function (it) { return c[1].test(it._catText); }).length;
      if (n >= 3) out.push([c[0], c[1], n]);
    });
    out.sort(function (a, b) { return b[2] - a[2]; });
    return out.slice(0, 8);
  }

  function compute() {
    var items = COLLECTIONS[state.col];
    var cats = catItems(items);
    var cat = null;
    for (var i = 0; i < cats.length; i++) if (cats[i][0] === state.cat) cat = cats[i];
    if (!cat) state.cat = null;
    var list = items;
    if (cat) list = list.filter(function (it) { return cat[1].test(it._catText); });
    terms = parseQuery(state.q);
    visible = terms.length ? search(list, terms) : list;
    return cats;
  }

  function renderChips(cats) {
    var total = COLLECTIONS[state.col].length;
    var h = '<div class="seg" role="tablist">' +
      '<button role="tab" data-col="entries" class="' + (state.col === 'entries' ? 'on' : '') + '" aria-selected="' + (state.col === 'entries') + '">风格库<span>' + DATA.entries.length + '</span></button>' +
      '<button role="tab" data-col="cases" class="' + (state.col === 'cases' ? 'on' : '') + '" aria-selected="' + (state.col === 'cases') + '">案例集<span>' + DATA.cases.length + '</span></button></div>';
    h += '<button class="chip' + (state.cat ? '' : ' on') + '" data-cat="">全部<span>' + total + '</span></button>';
    cats.forEach(function (c) {
      h += '<button class="chip' + (state.cat === c[0] ? ' on' : '') + '" data-cat="' + esc(c[0]) + '">' + esc(c[0]) + '<span>' + c[2] + '</span></button>';
    });
    chipsEl.innerHTML = h;
    countEl.textContent = total;
  }

  function renderStatus() {
    if (!terms.length) { statusEl.hidden = true; return; }
    statusEl.hidden = false;
    statusEl.innerHTML = '<span>找到 <b>' + visible.length + '</b> 条</span><button type="button" data-clear>清空搜索</button>' +
      '<span class="hint">模糊匹配：部分字词、错别字、语序不同也能找到</span>';
    qClear.hidden = false;
  }

  function cardHTML(it) {
    var im = it.images[0];
    var p = it.pvals.length ? '--p ' + it.pvals[0] : '';
    var title = highlight(it._title, terms);
    var h = '<a class="card" href="#' + it.id + '" data-id="' + it.id + '">';
    if (im) {
      h += '<div class="thumb" style="aspect-ratio:' + im.r + '">' +
        '<img src="img/' + im.t + '" loading="lazy" decoding="async" alt="' + esc((it.num ? it.num + ' ' : '') + it._title) + '">';
      if (it.images.length > 1) h += '<span class="nimg">' + it.images.length + '</span>';
      if (p) h += '<div class="over"><span class="pv">' + esc(p) + '</span><span class="cp" data-copy="' + esc(p) + '"><svg class="ic"><use href="#i-copy"/></svg>复制</span></div>';
      h += '</div>';
    } else {
      h += '<div class="thumb blank" style="aspect-ratio:4/3"><span>' + esc(p || '无配图') + '</span></div>';
    }
    h += '<div class="meta">' + (it.num ? '<b>' + esc(it.num) + '</b>' : '') + title + '</div></a>';
    return h;
  }

  function render() {
    var cats = compute();
    renderChips(cats);
    renderStatus();
    if (!visible.length) {
      grid.innerHTML = '';
      emptyEl.hidden = false;
      emptyEl.innerHTML = '<p>没有找到「' + esc(state.q) + '」</p><p>试试更短的关键词，或换个说法</p>' +
        '<button type="button" data-clear>清空搜索和筛选</button>';
    } else {
      emptyEl.hidden = true;
      grid.innerHTML = visible.map(cardHTML).join('');
    }
    document.title = (state.col === 'cases' ? '提示词案例集' : 'MJ 风格化 P 值库') + (state.q ? ' · ' + state.q : '');
  }

  /* ---------------- 详情抽屉 ---------------- */
  var current = null, navList = [], imgIdx = 0, lastFocus = null;

  function navFor(item) {
    var list = visible.indexOf(item) !== -1 ? visible : COLLECTIONS[state.col];
    if (list.indexOf(item) === -1) list = COLLECTIONS.entries.indexOf(item) !== -1 ? COLLECTIONS.entries : COLLECTIONS.cases;
    return list;
  }

  function renderDrawer(item) {
    var isCase = item.id.charAt(0) === 'c';
    var idx = navList.indexOf(item);
    $('#d-pos').textContent = isCase ? '案例 ' + (idx + 1) + ' / ' + navList.length : 'No. ' + esc(item.num);
    $('#d-title').textContent = item._title;
    var sub = [];
    if (item.htags && item.htags.length) sub.push(item.htags.join(' · '));
    if (item.images.length) sub.push(item.images.length + ' 张图');
    sub.push(item.prompts.length + ' 段提示词');
    $('#d-sub').textContent = sub.join(' · ');
    $('#d-img-wrap').hidden = !item.images.length;
    if (item.images.length) showImage(item, 0);

    var h = '', PV_LIMIT = 6;
    item.pvals.forEach(function (p, i) {
      var t = '--p ' + p;
      h += '<button type="button" class="pvrow' + (i >= PV_LIMIT ? ' extra' : '') + '" data-copy="' + esc(t) + '"><code>' + esc(t) + '</code><span class="btn"><svg class="ic"><use href="#i-copy"/></svg>复制</span></button>';
    });
    if (item.pvals.length > PV_LIMIT) {
      h += '<button type="button" class="pv-more" data-pvmore>展开全部 ' + item.pvals.length + ' 个 P 值</button>';
    }
    $('#d-pvals').innerHTML = h;
    $('#d-pvals').classList.remove('expanded');
    $('#d-pv-sec').hidden = !item.pvals.length;

    h = '';
    if (item.prompts.length) {
      h += '<p class="code-hint">每段提示词有「English」「中文」两个复制框，参数已统一成官方写法（--p，参数之间补齐空格）。<br>' +
        '「复制」= 提示词 + 站内首图作参考图（--sw 100）；「无 P 值版」去掉 --p、只用参考图（账号没解锁个性化也能跑）；「仅 P 值」不叠参考图；「原文」= 飞书原文。</p>';
    }
    item.prompts.forEach(function (p) {
      var boxes = [];
      if (p.en) boxes.push(['English', p.en]);
      if (p.zh) boxes.push(['中文', p.zh]);
      if (!boxes.length) boxes.push(['原文', p.text, true]);
      boxes.forEach(function (b, bi) {
        var lang = b[0], text = b[1], rawOnly = !!b[2];
        var long = text.length > 420 || text.split('\n').length > 9;
        var main = rawOnly ? text : withSref(text, item);
        var noP = !rawOnly && hasP(text) ? withSref(stripP(text), item) : '';
        var onlyP = !rawOnly && hasP(text) ? text : '';
        var alt = '';
        if (noP && noP !== main) alt += '<button type="button" class="cp" data-copy="' + esc(noP) + '">无 P 值版</button>';
        if (onlyP && onlyP !== main && onlyP !== noP) alt += '<button type="button" class="cp" data-copy="' + esc(onlyP) + '">仅 P 值</button>';
        if (bi === 0 && !rawOnly) alt += '<button type="button" class="cp" data-copy="' + esc(p.text) + '">原文</button>';
        h += '<div class="code' + (long ? '' : ' open') + '">' +
          '<div class="code-lang">' + esc(lang) + '</div>' +
          '<pre>' + esc(text) + '</pre>' +
          '<div class="code-bar">' + (long ? '<button type="button" class="more-btn" data-expand>展开全部</button>' : '') +
          '<button type="button" class="cp" data-copy="' + esc(main) + '"><svg class="ic"><use href="#i-copy"/></svg>复制</button>' + alt +
          '</div></div>';
      });
    });
    $('#d-prompts').innerHTML = h;
    $('#d-prompt-sec').hidden = !item.prompts.length;

    $('#d-tags').innerHTML = item.tags.map(function (t) {
      return '<button type="button" data-tag="' + esc(t) + '">' + esc(t) + '</button>';
    }).join('');
    $('#d-tag-sec').hidden = !item.tags.length;

    h = '';
    var open = false;
    item.notes.forEach(function (n) {
      if (n.kind === 'header') { if (open) { h += '</ul>'; open = false; } h += '<h4>' + esc(n.text) + '</h4>'; }
      else { if (!open) { h += '<ul>'; open = true; } h += '<li' + (n.kind === 'param' ? ' class="param"' : '') + '>' + esc(n.text) + '</li>'; }
    });
    if (open) h += '</ul>';
    $('#d-notes').innerHTML = h;
    $('#d-note-sec').hidden = !item.notes.length;

    var prev = navList[idx - 1], next = navList[idx + 1];
    var pb = $('#d-prev'), nb = $('#d-next');
    pb.disabled = !prev; nb.disabled = !next;
    pb.querySelector('span').textContent = prev ? '上一条 · ' + prev._title : '已是第一条';
    nb.querySelector('span').textContent = next ? '下一条 · ' + next._title : '已是最后一条';
    $('.d-body').scrollTop = 0;
  }

  function showImage(item, i) {
    imgIdx = i;
    var im = item.images[i];
    var img = $('#d-main');
    img.src = 'img/' + im.f;
    img.alt = item._title;
    $('#d-link').href = 'img/' + im.f;
    $('#d-link').style.maxWidth = Math.round(Math.min(window.innerHeight * 0.58, 520) * im.r) + 'px';
    $('#d-count').textContent = (i + 1) + ' / ' + item.images.length;
    $('#d-cap').textContent = im.c || '';
    $('#d-cap').hidden = !im.c;
    var th = $('#d-thumbs');
    th.hidden = item.images.length < 2;
    th.innerHTML = item.images.map(function (x, j) {
      return '<button type="button" class="' + (j === i ? 'on' : '') + '" data-img="' + j + '" aria-label="第 ' + (j + 1) + ' 张"><img src="img/' + x.t + '" alt=""></button>';
    }).join('');
  }

  function openItem(id, opts) {
    var item = BY_ID[id];
    if (!item) return;
    opts = opts || {};
    var col = id.charAt(0) === 'c' ? 'cases' : 'entries';
    if (state.col !== col) { state.col = col; state.cat = null; compute(); renderChips(catItems(COLLECTIONS[col])); renderStatus(); }
    current = item;
    navList = navFor(item);
    renderDrawer(item);
    if (drawer.hidden) {
      lastFocus = document.activeElement;
      drawer.hidden = false;
      document.body.style.overflow = 'hidden';
      $('#d-close').focus({ preventScroll: true });
    }
    if (opts.hash !== false) history.replaceState(null, '', '#' + id);
  }

  function closeDrawer() {
    if (drawer.hidden) return;
    drawer.hidden = true;
    current = null;
    document.body.style.overflow = '';
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
    else {
      var card = grid.querySelector('.card');
      if (card) card.focus({ preventScroll: true });
    }
  }

  function step(delta) {
    if (!current) return;
    var item = navList[navList.indexOf(current) + delta];
    if (item) openItem(item.id);
  }

  /* ---------------- 说明 ---------------- */
  function renderIntro() {
    var h = '';
    DATA.intro.forEach(function (it) {
      if (it.type === 'callout') {
        h += '<div class="callout"><span class="em">' + esc(it.emoji) + '</span>';
        var open = false;
        it.lines.forEach(function (l) {
          var isLi = l.kind === 'ordered' || l.kind === 'bullet';
          if (isLi && !open) { h += '<ol>'; open = true; }
          if (!isLi && open) { h += '</ol>'; open = false; }
          h += isLi ? '<li>' + esc(l.text) + '</li>' : esc(l.text) + '<br>';
        });
        if (open) h += '</ol>';
        h += '</div>';
      } else if (it.type === 'heading') {
        h += '<h3>' + (it.link ? '<a href="' + esc(it.link) + '" target="_blank" rel="noopener noreferrer">' + esc(it.text) + ' ↗</a>' : esc(it.text)) + '</h3>';
      } else if (it.type === 'text') {
        if (it.link && it.link === it.text) h += '<p><a href="' + esc(it.link) + '" target="_blank" rel="noopener noreferrer">' + esc(it.text) + '</a></p>';
        else if (it.link) h += '<p>' + esc(it.text) + ' <a href="' + esc(it.link) + '" target="_blank" rel="noopener noreferrer">打开链接 ↗</a></p>';
        else h += '<p>' + esc(it.text) + '</p>';
      } else if (it.type === 'image') {
        h += '<img src="img/' + it.f + '" loading="lazy" alt="">';
      } else if (it.type === 'divider') {
        h += '<hr>';
      }
    });
    $('#info-body').innerHTML = h;
  }

  function openInfo() {
    lastFocus = document.activeElement;
    sheet.hidden = false;
    document.body.style.overflow = 'hidden';
    $('#info-close').focus({ preventScroll: true });
  }
  function closeInfo() {
    if (sheet.hidden) return;
    sheet.hidden = true;
    if (drawer.hidden) document.body.style.overflow = '';
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
  }

  /* ---------------- 事件 ---------------- */
  function setQuery(q, opts) {
    state.q = q;
    if (qInput.value !== q) qInput.value = q;
    qClear.hidden = !q;
    render();
    if (opts && opts.url !== false) {
      var u = new URL(location.href);
      if (q) u.searchParams.set('q', q); else u.searchParams.delete('q');
      history.replaceState(null, '', u.pathname + (u.search ? u.search : '') + (location.hash || ''));
    }
  }

  var timer = 0;
  qInput.addEventListener('input', function () {
    clearTimeout(timer);
    timer = setTimeout(function () { setQuery(qInput.value); }, 90);
  });
  qInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      clearTimeout(timer);
      setQuery(qInput.value);
      if (visible.length) { openItem(visible[0].id); qInput.blur(); }
    }
  });
  qClear.addEventListener('click', function () { setQuery(''); qInput.focus(); });

  chipsEl.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.col) {
      if (state.col === b.dataset.col) return;
      state.col = b.dataset.col; state.cat = null;
    } else if (b.dataset.cat !== undefined) {
      state.cat = b.dataset.cat || null;
    } else return;
    render();
  });

  function onDataClick(e) {
    var cp = e.target.closest('[data-copy]');
    if (cp) {
      e.preventDefault();
      e.stopPropagation();
      copy(cp.getAttribute('data-copy'), cp.querySelector('.btn, .cp') || cp);
      return true;
    }
    return false;
  }
  grid.addEventListener('click', function (e) {
    if (onDataClick(e)) return;
    var card = e.target.closest('.card');
    if (!card) return;
    e.preventDefault();
    openItem(card.dataset.id);
  });
  statusEl.addEventListener('click', function (e) { if (e.target.closest('[data-clear]')) setQuery(''); });
  emptyEl.addEventListener('click', function (e) {
    if (e.target.closest('[data-clear]')) { state.cat = null; setQuery(''); }
  });

  drawer.addEventListener('click', function (e) {
    if (onDataClick(e)) return;
    if (e.target.closest('[data-close]')) { closeDrawer(); return; }
    var more = e.target.closest('[data-pvmore]');
    if (more) {
      var box = $('#d-pvals'), open = box.classList.toggle('expanded');
      more.textContent = open ? '收起' : '展开全部 ' + current.pvals.length + ' 个 P 值';
      return;
    }
    var im = e.target.closest('[data-img]');
    if (im) { showImage(current, +im.dataset.img); return; }
    if (e.target.closest('[data-expand]')) {
      var box = e.target.closest('.code');
      var open = box.classList.toggle('open');
      e.target.textContent = open ? '收起' : '展开全部';
      return;
    }
    var tag = e.target.closest('[data-tag]');
    if (tag) { var t = tag.dataset.tag; closeDrawer(); state.cat = null; setQuery(t); return; }
    if (e.target.closest('#d-prev')) { step(-1); return; }
    if (e.target.closest('#d-next')) { step(1); }
  });
  $('#d-link').addEventListener('click', function (e) { e.stopPropagation(); });

  $('#btn-info').addEventListener('click', openInfo);
  sheet.addEventListener('click', function (e) { if (e.target.closest('[data-close]') || e.target === sheet) closeInfo(); });

  document.addEventListener('keydown', function (e) {
    var inInput = e.target === qInput;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (!drawer.hidden) closeDrawer();
      qInput.focus(); qInput.select();
      return;
    }
    if (e.key === '/' && !inInput && drawer.hidden && sheet.hidden) { e.preventDefault(); qInput.focus(); return; }
    if (e.key === 'Escape') {
      if (!sheet.hidden) { closeInfo(); return; }
      if (!drawer.hidden) { closeDrawer(); return; }
      if (inInput) { if (qInput.value) setQuery(''); else qInput.blur(); return; }
      if (state.q) setQuery('');
      return;
    }
    if (!drawer.hidden && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    }
  });

  window.addEventListener('hashchange', function () {
    var id = location.hash.slice(1);
    if (id && BY_ID[id]) openItem(id, { hash: false });
    else closeDrawer();
  });

  /* ---------------- 启动 ---------------- */
  var synced = (DATA.meta.synced_at || '').slice(0, 10);
  syncEl.textContent = synced ? '已同步 · ' + synced.slice(5) : '';
  syncEl.title = synced ? '文档同步于 ' + (DATA.meta.synced_at || '').replace('T', ' ').slice(0, 16) + '，每周一 03:00 自动同步' : '';
  renderIntro();

  var q0 = new URL(location.href).searchParams.get('q') || '';
  if (q0) { state.q = q0; qInput.value = q0; }
  render();
  var h0 = location.hash.slice(1);
  if (h0 && BY_ID[h0]) openItem(h0, { hash: false });
})();
