/* InkPad 前端画布引擎：压感笔迹 / 橡皮 / 文字 / 撤销重做 / 自动保存 / 停笔触发 AI */
(() => {
  'use strict';

  const board = document.getElementById('board');
  const ctx = board.getContext('2d');
  const overlay = document.getElementById('overlay');
  const octx = overlay.getContext('2d');
  const paperWrap = document.getElementById('paper-wrap');
  const paperOuter = document.getElementById('paper-outer');
  const runway = document.getElementById('canvas-runway');
  const paperSeam = document.getElementById('paper-seam');
  const textLayer = document.getElementById('text-layer');
  const aiLog = document.getElementById('ai-log');
  const saveStatus = document.getElementById('save-status');
  const canvasArea = document.getElementById('canvas-area');

  const COLORS = ['#1f2937', '#2563eb', '#dc2626', '#059669', '#f59e0b', '#7c3aed'];
  const TOOL_KEY = 'inkpad_tool', COLOR_KEY = 'inkpad_color', SIZE_KEY = 'inkpad_size';
  const STORE_KEY = 'inkpad_pages', CUR_KEY = 'inkpad_current';
  const BG_KEY = 'inkpad_bg', AI_ON_KEY = 'inkpad_ai_on';
  const TREE_KEY = 'inkpad_sections', ACTIVE_SEC_KEY = 'inkpad_active_section';
  const NB_KEY = 'inkpad_notebooks', ACTIVE_NB_KEY = 'inkpad_active_notebook';
  const ZOOM_KEY = 'inkpad_zoom';
  const TRASH_KEY = 'inkpad_trash_v1';
  let uidSeq = 0;  // 必须早于 loadNotebooks()（TDZ）

  // ---------- 页面样式模型（P1） ----------
  // 页面样式字段全部可选：旧页面没有这些字段时使用下面的默认值，不需要迁移数据。
  //   bg        'ruled' | 'grid' | 'dots' | 'blank'，缺省时跟随全局默认背景 bgStyle
  //   color     '#rrggbb' 纸张颜色，缺省 '#ffffff'
  //   width     逻辑宽度 px，缺省 1000，限制在 400..12000
  //   height    逻辑高度 px，缺省 1300，限制在 400..24000
  //   template  最近一次应用的模板 id（仅记录用途，可缺省）
  const PAGE_DEFAULT_W = 1000, PAGE_DEFAULT_H = 1300, PAGE_DEFAULT_COLOR = '#ffffff';
  const PAGE_MIN_W = 400, PAGE_MAX_W = 12000, PAGE_MIN_H = 400, PAGE_MAX_H = 24000;
  // ---------- 页面延伸（P1-F） ----------
  // 纸张只向右/向下增长，绝不缩放或平移已有内容。逻辑尺寸最大 12000 × 24000；
  // 交互画布（board / overlay 各自）按 CANVAS_MAX_PIXELS 自适应降低 backing 分辨率，
  // 避免超大页面把显存/内存撑爆；导出仍使用独立的离屏渲染与像素上限。
  const PAGE_EXTEND_CHUNK = 600;       // 手动延伸 / 自动延伸的最小增量（逻辑 px）
  const PAGE_EXTEND_TRIGGER = 32;      // 笔画距右/下边缘多近时触发自动延伸
  const PAGE_EXTEND_MARGIN = 120;      // 内容适配页面时在右/下保留的留白
  // ---------- 无限画布（滚动驱动延伸 / 画到边缘自动滚动） ----------
  // 纸张逻辑范围之外留一段“跑道”，让滚轮、滚动条、触控板/触摸双指平移在到达纸张边缘前
  // 仍有真实的滚动行程；滚动接近/越过纸张右/下边缘时再把纸向后延伸。跑道与延续纸面都按
  // zoom 缩放，所以 100% / 300% 下行为一致；autoExtend 关闭时两者都收起，退化成固定纸张。
  const SCROLL_EXTEND_TRIGGER = 96;    // 纸张边缘进入视口多少 CSS px 内就开始加纸
  const SCROLL_EXTEND_SUPPRESS_MS = 140; // 翻页/缩放/延伸本身造成的 scroll 事件忽略窗口
  const EDGE_SCROLL_ZONE = 64;         // 绘制时指针距画布视口边缘多少 CSS px 内自动滚动
  const EDGE_SCROLL_MIN = 3;           // 边缘自动滚动最小速度（CSS px / 60fps 帧）
  const EDGE_SCROLL_MAX = 24;          // 边缘自动滚动最大速度
  const CANVAS_MAX_PIXELS = 12000000;  // 单张交互画布的最大像素数
  const AUTO_EXTEND_KEY = 'inkpad_auto_extend';
  let autoExtend = localStorage.getItem(AUTO_EXTEND_KEY) !== '0';   // 默认开启
  let boardBackingScale = 1;           // 当前交互画布 backing 比例（调试/对齐用）
  const PAGE_BG_VALUES = ['ruled', 'grid', 'dots', 'blank'];
  const PAGE_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  const PAGE_SIZE_PRESETS = {
    'default': { w: 1000, h: 1300 },
    'a4': { w: 1000, h: 1414 },
    'letter': { w: 1000, h: 1294 },
    'wide': { w: 1400, h: 900 }
  };
  const PAGE_COLOR_PRESETS = ['#ffffff', '#fffdf7', '#fff8e1', '#f3f8f1', '#f1f6fb', '#fbf2f0'];
  // 模板只定义纸张样式和（可选的）示例文字；示例文字只会在空页或用户确认后追加，从不覆盖内容。
  const PAGE_TEMPLATES = {
    blank: { name: '空白', bg: 'blank' },
    ruled: { name: '横线', bg: 'ruled' },
    grid: { name: '方格', bg: 'grid' },
    dots: { name: '点阵', bg: 'dots' },
    todo: { name: '待办清单', bg: 'ruled', title: '待办清单', texts: [
      { x: 80, y: 96, size: 32, color: '#6d4423', text: '待办清单' },
      { x: 80, y: 176, size: 22, color: '#4a4238', text: '☐ 事项 1' },
      { x: 80, y: 232, size: 22, color: '#4a4238', text: '☐ 事项 2' },
      { x: 80, y: 288, size: 22, color: '#4a4238', text: '☐ 事项 3' },
      { x: 80, y: 344, size: 22, color: '#4a4238', text: '☐ 事项 4' }
    ] },
    meeting: { name: '会议记录', bg: 'grid', title: '会议记录', texts: [
      { x: 80, y: 96, size: 32, color: '#6d4423', text: '会议记录' },
      { x: 80, y: 172, size: 22, color: '#4a4238', text: '主题：' },
      { x: 80, y: 226, size: 22, color: '#4a4238', text: '时间：' },
      { x: 80, y: 280, size: 22, color: '#4a4238', text: '参会人：' },
      { x: 80, y: 346, size: 22, color: '#4a4238', text: '讨论要点：' },
      { x: 120, y: 398, size: 22, color: '#4a4238', text: '1. ' },
      { x: 120, y: 450, size: 22, color: '#4a4238', text: '2. ' },
      { x: 120, y: 502, size: 22, color: '#4a4238', text: '3. ' },
      { x: 80, y: 568, size: 22, color: '#4a4238', text: '结论 / 待办：' }
    ] }
  };
  function clampNum(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function pageWidth(pg) {
    const n = Number(pg && pg.width);
    return Number.isFinite(n) && n > 0 ? clampNum(Math.round(n), PAGE_MIN_W, PAGE_MAX_W) : PAGE_DEFAULT_W;
  }
  function pageHeight(pg) {
    const n = Number(pg && pg.height);
    return Number.isFinite(n) && n > 0 ? clampNum(Math.round(n), PAGE_MIN_H, PAGE_MAX_H) : PAGE_DEFAULT_H;
  }
  function pageColorOf(pg) {
    const c = pg && pg.color;
    return (typeof c === 'string' && PAGE_COLOR_RE.test(c)) ? c.toLowerCase() : PAGE_DEFAULT_COLOR;
  }
  function pageBgOf(pg) {
    if (pg && PAGE_BG_VALUES.indexOf(pg.bg) >= 0) return pg.bg;
    return PAGE_BG_VALUES.indexOf(bgStyle) >= 0 ? bgStyle : 'ruled';   // 旧页面跟随全局默认背景
  }
  function pageIsEmpty(pg) {
    return !((pg && pg.strokes && pg.strokes.length)
      || (pg && pg.texts && pg.texts.length)
      || (pg && pg.cards && pg.cards.length));
  }

  let currentTool = localStorage.getItem(TOOL_KEY) || 'pen';
  let currentColor = localStorage.getItem(COLOR_KEY) || COLORS[0];
  let brushSize = parseInt(localStorage.getItem(SIZE_KEY) || '3', 10);
  let bgStyle = localStorage.getItem(BG_KEY) || 'ruled';
  let zoom = (() => { const z = parseFloat(localStorage.getItem(ZOOM_KEY) || '1'); return (z >= 0.5 && z <= 3) ? z : 1; })();
  let aiOn = localStorage.getItem(AI_ON_KEY) !== '0';  // 默认开
  // P2-A：笔记本对话 / 摘要请求状态（跨函数共享，避免重复发送）
  let nbChatBusy = false, summaryBusy = false;
  let drawing = false, activeStroke = null;
  let lassoing = false, lassoPts = [], selectedIdx = new Set();
  let selDrag = null;   // 选区变换手势：{ mode:'move'|'scale'|'rotate', ... }
  // ---------- 触控手势 / 掌拒（P1-C）状态 ----------
  const PEN_TOUCH_GUARD_MS = 1000;    // 笔最后活动后，触摸不参与绘制的时长
  const PALM_CONTACT_MAX_PX = 45;     // 触摸接触 width/height（CSS px）达到该值判为手掌
  const GESTURE_CLICK_GUARD_MS = 450; // 双指手势 / 被拒绝触摸后吞掉 click 的时长
  const touchPointers = new Map();    // pointerId -> { x, y, palm, blocked }
  const penPointers = new Set();      // 当前按下的触控笔 pointerId
  let lastPenActivityAt = -Infinity;
  let gesture = null;                 // 双指手势：{ ids:[a,b], startZoom, startDist, q:{x,y} }
  let suppressClickUntil = 0;
  let activeStrokePointerId = null, activeStrokePointerType = '';
  let lassoPointerId = null, lassoPointerType = '';
  const redoStack = [];
  let notebooks = loadNotebooks();
  let activeNB = localStorage.getItem(ACTIVE_NB_KEY) || notebooks[0].id;
  let sections = activeNBObj().sections;   // 当前笔记本的分区树（引用）
  let activeSection = localStorage.getItem(ACTIVE_SEC_KEY) || sections[0].id;
  let pages = loadPages();
  let pageIndex = parseInt(localStorage.getItem(CUR_KEY) || '0', 10);
  let dragPageGi = null;   // 页面页签拖拽排序的源下标
  let trash = (() => {
    try { const t = JSON.parse(localStorage.getItem(TRASH_KEY)); return Array.isArray(t) ? t : []; }
    catch { return []; }
  })();

  // ---------- 存储 ----------
  function uid() { return 's' + Date.now().toString(36) + (uidSeq++).toString(36); }
  function ensurePageIds(list) {
    let changed = false;
    for (const pg of (list || [])) {
      if (!pg.id) { pg.id = uid(); changed = true; }
    }
    return changed;
  }
  function activeNBObj() { return notebooks.find(n => n.id === activeNB) || notebooks[0]; }
  function saveNotebooks() {
    localStorage.setItem(NB_KEY, JSON.stringify(notebooks));
    scheduleDiskSave();
  }
  function loadNotebooks() {
    let n = null;
    try { n = JSON.parse(localStorage.getItem(NB_KEY)); } catch {}
    if (Array.isArray(n) && n.length && n[0].id && Array.isArray(n[0].sections)) return n;
    // 迁移：旧 inkpad_sections 分区树收进第一个笔记本
    let secs = null;
    try { secs = JSON.parse(localStorage.getItem(TREE_KEY)); } catch {}
    if (!Array.isArray(secs) || !secs.length || !secs[0].id)
      secs = [{ id: uid(), name: '快速笔记', color: '#8b5e3c', open: true, children: [] }];
    const def = { id: uid(), name: '我的笔记本', color: '#8b5e3c', sections: secs };
    localStorage.setItem(NB_KEY, JSON.stringify([def]));
    return [def];
  }
  function blankPage() { return { strokes: [], texts: [], cards: [], sectionId: sections[0].id, title: '', parentId: null }; }
  function saveSections() { saveNotebooks(); }   // 分区树嵌在笔记本里
  function allSections(list, depth = 0) {
    const out = [];
    for (const s of list || []) { out.push({ node: s, depth }); out.push(...allSections(s.children, depth + 1)); }
    return out;
  }
  function findSection(id, list) {
    for (const s of (list || sections)) {
      if (s.id === id) return s;
      const f = findSection(id, s.children);
      if (f) return f;
    }
    return null;
  }
  // 补齐页面结构字段；样式字段不写默认值（缺省即旧数据兼容语义），因此旧数据无需迁移。
  function normalizePages(list) {
    let changed = false;
    const allSecs = new Set(notebooks.flatMap(n => allSections(n.sections).map(x => x.node.id)));
    const fallbackSec = (notebooks[0] && notebooks[0].sections && notebooks[0].sections[0] && notebooks[0].sections[0].id) || '';
    list.forEach((pg, i) => {
      if (!pg.sectionId || !allSecs.has(pg.sectionId)) { pg.sectionId = fallbackSec; changed = true; }
      if (typeof pg.title !== 'string') { pg.title = '第 ' + (i + 1) + ' 页'; changed = true; }
      if (pg.parentId === undefined) { pg.parentId = null; changed = true; }
      if (!Array.isArray(pg.cards)) { pg.cards = []; changed = true; }
      if (!Array.isArray(pg.strokes)) { pg.strokes = []; changed = true; }
      if (!Array.isArray(pg.texts)) { pg.texts = []; changed = true; }
      if (!pg.id) { pg.id = uid(); changed = true; }
    });
    return changed;
  }
  function loadPages() {
    let p = null;
    try { p = JSON.parse(localStorage.getItem(STORE_KEY)); } catch {}
    if (!Array.isArray(p) || !p.length) p = [blankPage()];
    normalizePages(p);
    localStorage.setItem(STORE_KEY, JSON.stringify(p));
    return p;
  }
  function savePages() {
    localStorage.setItem(STORE_KEY, JSON.stringify(pages));
    saveStatus.textContent = '已保存 ' + new Date().toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit'});
    scheduleDiskSave();
  }
  function saveTrash() {
    localStorage.setItem(TRASH_KEY, JSON.stringify(trash));
    scheduleDiskSave();
  }
  function pushTrash(item) {
    const entry = Object.assign({ id: uid(), deletedAt: new Date().toISOString() }, item);
    trash.push(entry);
    if (trash.length > 100) trash = trash.slice(-100);
    saveTrash();
    return entry;
  }
// ---------- 本地文件夹持久化（目录由服务端 INKPAD_NOTES_DIR / INKPAD_DATA_HOME 决定） ----------
  let notesDirInfo = { dir: '', path: '' };
  let diskSaveTimer = null, diskSaving = false, diskDirty = false;
  function scheduleDiskSave() {
    if (diskSaveTimer) clearTimeout(diskSaveTimer);
    diskSaveTimer = setTimeout(saveToDisk, 1200);
  }
  async function saveToDisk() {
    if (diskSaving) { diskDirty = true; return; }
    diskSaving = true;
    try {
      const payload = { version: 1, current: pageIndex, activeNB, activeSection, notebooks, pages, trash };
      const r = await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload) });
      const data = await r.json();
      if (!data.ok) throw new Error(data.error || '保存失败');
      saveStatus.textContent = '已保存到本地 ' + (data.savedAt || '').replace('T', ' ').slice(11, 16);
      saveStatus.title = '已写入 ' + data.path;
    } catch (e) {
      saveStatus.textContent = '本地保存失败';
      saveStatus.title = e.message || '';
    } finally {
      diskSaving = false;
      if (diskDirty) { diskDirty = false; scheduleDiskSave(); }
    }
  }
  // 启动时优先读取本地文件；没有则沿用 localStorage（并触发一次写入）
  async function restoreFromDisk() {
    try {
      const r = await fetch('/api/notes');
      const data = await r.json();
      if (data.notesDir) notesDirInfo = { dir: data.notesDir, path: data.notesPath || '' };
      if (!data.ok || !data.exists || !data.data || !Array.isArray(data.data.pages)) return false;
      const d = data.data;
      if (Array.isArray(d.notebooks) && d.notebooks.length) { notebooks = d.notebooks; }
      if (d.activeNB) activeNB = d.activeNB;
      if (d.activeSection) activeSection = d.activeSection;
      if (Array.isArray(d.pages) && d.pages.length) pages = d.pages;
      if (typeof d.current === 'number') pageIndex = d.current;
      trash = Array.isArray(d.trash) ? d.trash : [];
      localStorage.setItem(TRASH_KEY, JSON.stringify(trash));
      return true;
    } catch (e) { return false; }
  }
  function curPage() { if (!pages[pageIndex]) pages[pageIndex] = blankPage(); return pages[pageIndex]; }
  // 当前分区的页面（下标映射回全局 pages）
  function pagesIn(sectionId) {
    const idx = [];
    pages.forEach((p, i) => { if ((p.sectionId || sections[0].id) === sectionId) idx.push(i); });
    return idx;
  }
  function pageTitle(i) { return (pages[i] && pages[i].title) || ('第 ' + (i + 1) + ' 页'); }

  // ---------- 画布尺寸 ----------
  // 旧版纸张固定逻辑宽度 1000。现在每页可有自己的 width/height/color/bg：
  // 先把当前页样式应用到纸张元素，再按实际像素重设画布；笔迹/文字/卡片坐标不缩放、不改变。
  function applyPageStyle() {
    const pg = curPage();
    const w = pageWidth(pg), h = pageHeight(pg);
    paperWrap.style.width = w + 'px';
    paperWrap.style.height = h + 'px';
    paperWrap.style.minHeight = h + 'px';
    paperWrap.style.backgroundColor = pageColorOf(pg);
    paperWrap.classList.remove('bg-ruled', 'bg-grid', 'bg-dots', 'bg-blank');
    const ebg = pageBgOf(pg);
    paperWrap.classList.add('bg-' + ebg);
    const sel = document.getElementById('bg-select');
    if (sel) sel.value = ebg;
    // 无限画布外观：autoExtend 开启时显示延续纸面（seam），并去掉纸张右/下硬边与阴影；
    // 关闭时恢复固定纸张外观（边框、阴影、无跑道）。
    document.body.classList.toggle('auto-extend-on', !!autoExtend);
    updatePaperSeam();
    updateRunway();
  }
  // 延续纸面：逻辑纸张之外多画 PAGE_EXTEND_CHUNK 的纸（不超过硬上限）。它只是视觉上的
  // “纸张还在继续”，不参与画布 backing / 导出 / 坐标计算；滚动驱动延伸会及时把真实纸张补上。
  function updatePaperSeam() {
    if (!paperSeam) return;
    const pg = curPage();
    const w = pageWidth(pg), h = pageHeight(pg);
    const ew = Math.min(PAGE_EXTEND_CHUNK, Math.max(0, PAGE_MAX_W - w));
    const eh = Math.min(PAGE_EXTEND_CHUNK, Math.max(0, PAGE_MAX_H - h));
    paperSeam.style.width = (w + ew) + 'px';
    paperSeam.style.height = (h + eh) + 'px';
  }
  // 滚动跑道：与纸张同源、放在 paper-outer 之后，高度 = 纸张当前显示高度 + 下方跑道，
  // 使横向/纵向都有额外滚动空间；autoExtend 关闭时归零（固定纸张的滚动范围）。
  function updateRunway() {
    if (!runway) return;
    const pg = curPage();
    const w = pageWidth(pg), h = pageHeight(pg);
    const rw = autoExtend ? Math.min(PAGE_EXTEND_CHUNK, Math.max(0, PAGE_MAX_W - w)) * zoom : 0;
    const rh = autoExtend ? Math.min(PAGE_EXTEND_CHUNK, Math.max(0, PAGE_MAX_H - h)) * zoom : 0;
    runway.style.width = rw + 'px';
    runway.style.height = ((paperOuter ? paperOuter.offsetHeight : 0) + rh) + 'px';
  }
  // 交互画布 backing 比例：优先设备 DPR，但整张画布的像素数不超过 CANVAS_MAX_PIXELS。
  // 画面按逻辑坐标绘制（setTransform 使用 画布像素 / 逻辑px），所以缩放/延伸/选区/文字/卡片
  // 仍然共享同一套逻辑坐标；只是超大页面的笔迹在屏幕上的采样精度会随比例降低。
  function canvasBackingScale(w, h) {
    let dpr = window.devicePixelRatio || 1;
    dpr = Math.max(1, Math.min(3, dpr));
    if (!(w > 0) || !(h > 0)) return 1;
    if (w * h * dpr * dpr <= CANVAS_MAX_PIXELS) return dpr;
    return Math.max(0.1, Math.sqrt(CANVAS_MAX_PIXELS / (w * h)));
  }
  function sizeBackingCanvas(cv, c2, w, h) {
    const s = canvasBackingScale(w, h);
    // floor 而不是 round：保证自适应降采样后像素总数严格不超过预算。
    const pw = Math.max(1, Math.floor(w * s));
    const ph = Math.max(1, Math.floor(h * s));
    cv.width = pw; cv.height = ph;
    // 用实际像素/逻辑像素作为变换，避免 round 带来的比例误差，保证 overlay / 导出对齐。
    c2.setTransform(pw / w, 0, 0, ph / h, 0, 0);
    return s;
  }
  function resize() {
    applyPageStyle();
    // box-sizing:content-box，clientWidth/Height 就是逻辑纸张宽高（不含 1px 边框）
    const w = paperWrap.clientWidth, h = paperWrap.clientHeight;
    if (!(w > 0) || !(h > 0)) { layoutZoom(false); return; }
    boardBackingScale = sizeBackingCanvas(board, ctx, w, h);
    sizeBackingCanvas(overlay, octx, w, h);
    layoutZoom(false);           // 延伸时保持纸张左缘位置，不让画面/坐标跳动
    redraw();
    drawSelection();
    repositionSelectionUI();
  }
  // ---------- 视图缩放（仿 OneNote Ctrl+滚轮 / 右下角滑块） ----------
  // 纸张较窄时水平居中；自动延伸/继续书写时保持左缘不动（resize 传 recenter=false），
  // 避免纸张变宽的一瞬间把正在画的点换算到另一个逻辑坐标。
  function centerPaper() {
    const outer = document.getElementById('paper-outer');
    if (!outer) return;
    const cs = getComputedStyle(canvasArea);
    const padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
    const avail = canvasArea.clientWidth - padL - padR;
    const gap = Math.max(0, Math.floor((avail - outer.offsetWidth) / 2));
    outer.style.marginLeft = gap + 'px';
  }
  function layoutZoom(recenter) {
    paperWrap.style.transform = 'scale(' + zoom + ')';
    const outer = document.getElementById('paper-outer');
    outer.style.width = Math.round(paperWrap.offsetWidth * zoom) + 'px';
    outer.style.height = Math.round(paperWrap.offsetHeight * zoom) + 'px';
    updateRunway();
    if (recenter !== false) centerPaper();
    const zl = document.getElementById('status-zoom');
    if (zl) zl.textContent = '缩放 ' + Math.round(zoom * 100) + '%';
  }

  // ---------- 页面延伸（P1-F） ----------
  let toastTimer = null;
  function showToast(text) {
    const el = document.getElementById('page-toast');
    if (!el) return;
    el.textContent = text;
    el.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }
  let lastLimitToastAt = -Infinity;
  function noticePageLimit() {
    const now = performance.now();
    if (now - lastLimitToastAt < 1500) return;
    lastLimitToastAt = now;
    showToast('已达无限画布实用上限 ' + PAGE_MAX_W + ' × ' + PAGE_MAX_H + ' px，无法继续延伸');
  }
  function setAutoExtend(on) {
    autoExtend = !!on;
    try { localStorage.setItem(AUTO_EXTEND_KEY, autoExtend ? '1' : '0'); } catch (e) {}
    document.body.classList.toggle('auto-extend-on', autoExtend);
    updatePaperSeam();
    updateRunway();
    updateStatus();   // 状态栏在“∞ 无限画布”与固定纸张尺寸之间切换
  }
  // 纯记录层面：只向右/向下增长到能容纳 maxX / maxY（+留白）。opts:
  //   marginX/marginY  在内容外保留多少留白（默认 PAGE_EXTEND_MARGIN）
  //   chunk            每次至少增加多少（默认 PAGE_EXTEND_CHUNK；传 0 表示只精确贴合）
  // 返回 { changed, capped, width, height }；不改 DOM、不保存。
  function growPageRecord(pg, maxX, maxY, opts) {
    opts = opts || {};
    if (!pg) return { changed: false, capped: false };
    const curW = pageWidth(pg), curH = pageHeight(pg);
    const chunk = opts.chunk != null ? Math.max(0, Math.round(opts.chunk)) : PAGE_EXTEND_CHUNK;
    const mx = opts.marginX != null ? opts.marginX : PAGE_EXTEND_MARGIN;
    const my = opts.marginY != null ? opts.marginY : PAGE_EXTEND_MARGIN;
    let nw = curW, nh = curH, capped = false;
    if (Number.isFinite(maxX) && maxX + mx > curW) {
      const want = Math.max(Math.ceil(maxX + mx), curW + chunk);
      nw = Math.min(PAGE_MAX_W, want);
      if (want > PAGE_MAX_W) capped = true;
    }
    if (Number.isFinite(maxY) && maxY + my > curH) {
      const want = Math.max(Math.ceil(maxY + my), curH + chunk);
      nh = Math.min(PAGE_MAX_H, want);
      if (want > PAGE_MAX_H) capped = true;
    }
    if (nw === curW && nh === curH) return { changed: false, capped: capped, width: curW, height: curH };
    pg.width = nw; pg.height = nh;
    return { changed: true, capped: capped, width: nw, height: nh };
  }
  // 当前页内容范围 → 自动增长（不保存；由调用方在常规保存点 savePages）。
  function extendPageForExtent(maxX, maxY, opts) {
    const r = growPageRecord(curPage(), maxX, maxY, opts);
    if (r.changed) { resize(); updateStatus(); }
    if (r.capped) noticePageLimit();
    return r;
  }
  function extendPageForContent(pg, opts) {
    const target = pg || curPage();
    const b = pageContentBounds(target);
    if (!b) return { changed: false, capped: false };
    const r = growPageRecord(target, b.maxX, b.maxY, opts);
    if (r.changed && target === curPage()) { resize(); updateStatus(); }
    if (r.capped) noticePageLimit();
    return r;
  }
  // 自动延伸开关统一入口（关闭后笔迹/内容超出纸张不会自动加纸，但仍可用手动按钮和页面设置）。
  function autoExtendForRect(maxX, maxY) {
    if (!autoExtend) return false;
    return extendPageForExtent(maxX, maxY).changed;
  }
  function autoExtendForTextRecord(rec, el) {
    if (!autoExtend || !rec) return false;
    let maxX, maxY;
    if (el && el.isConnected) {
      // 正在编辑的文字块：按真实 DOM 尺寸（已含缩放 / 旋转）换算回逻辑坐标
      const pr = paperWrap.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      maxX = (r.right - pr.left) / zoom;
      maxY = (r.bottom - pr.top) / zoom;
    } else {
      const b = textBoxOf(rec);
      if (!b) return false;
      maxX = -Infinity; maxY = -Infinity;
      for (const c of rotatedRectCorners(b.x, b.y, b.w, b.h, b.rot)) {
        maxX = Math.max(maxX, c.x); maxY = Math.max(maxY, c.y);
      }
    }
    if (!Number.isFinite(maxX) || !Number.isFinite(maxY)) return false;
    return autoExtendForRect(maxX, maxY);
  }
  function autoExtendForCard(card) {
    if (!autoExtend || !card) return false;
    const x = Number(card.x) || 0, y = Number(card.y) || 0;
    const w = Number(card.w) || 0, h = Number(card.h) || 0;
    return autoExtendForRect(x + w, y + h);
  }
  function extendPageManually(which) {
    const pg = curPage();
    const curW = pageWidth(pg), curH = pageHeight(pg);
    const nw = which === 'right' ? Math.min(PAGE_MAX_W, curW + PAGE_EXTEND_CHUNK) : curW;
    const nh = which === 'down' ? Math.min(PAGE_MAX_H, curH + PAGE_EXTEND_CHUNK) : curH;
    if (nw === curW && nh === curH) { noticePageLimit(); return; }
    pg.width = nw; pg.height = nh;
    resize(); updateStatus(); savePages();
    showToast(which === 'right' ? ('页面已向右延伸：宽 ' + nw + ' px') : ('页面已向下延伸：高 ' + nh + ' px'));
  }
  const btnExtendRight = document.getElementById('btn-extend-right');
  if (btnExtendRight) btnExtendRight.onclick = () => extendPageManually('right');
  const btnExtendDown = document.getElementById('btn-extend-down');
  if (btnExtendDown) btnExtendDown.onclick = () => extendPageManually('down');

  // ---------- 无限画布：滚动驱动延伸 ----------
  // 纸张右/下边缘之外留有滚动跑道（#canvas-runway）。用户滚动、拖滚动条、触控板/触摸平移
  // 到纸张边缘附近时，按“当前视口 + 触发距离 + 至少一个 chunk”向右/下加纸；延伸只改尺寸、
  // 不改 scrollLeft/scrollTop，所以画面不跳。autoExtend 关闭时本模块完全不介入。
  let infiniteExtendBusy = false;
  let scrollExtendSuppressUntil = 0;
  let lastAreaScrollLeft = 0, lastAreaScrollTop = 0;
  function markLayoutChange() {
    // 翻页 / 缩放 / 窗口尺寸变化 / 自己延伸造成的滚动位置钳制，不应被误判成“用户滚动”而扩张纸张。
    scrollExtendSuppressUntil = Math.max(scrollExtendSuppressUntil, performance.now() + SCROLL_EXTEND_SUPPRESS_MS);
  }
  function viewportPaperExtent() {
    const br = board.getBoundingClientRect();
    const ar = canvasArea.getBoundingClientRect();
    const visRight = ar.left + canvasArea.clientWidth;
    const visBottom = ar.top + canvasArea.clientHeight;
    const z = zoom || 1;
    return {
      right: (visRight - br.left) / z,
      bottom: (visBottom - br.top) / z,
      edgeRight: br.left + pageWidth(curPage()) * z - visRight,   // 纸张右缘超出视口右边多少 CSS px
      edgeBottom: br.top + pageHeight(curPage()) * z - visBottom, // 纸张下缘超出视口底边多少 CSS px
      atMaxX: canvasArea.scrollLeft + canvasArea.clientWidth >= canvasArea.scrollWidth - 2,
      atMaxY: canvasArea.scrollTop + canvasArea.clientHeight >= canvasArea.scrollHeight - 2
    };
  }
  // opts.intentX / intentY：本次输入是否真的在向右 / 向下滚动（避免只纵向滚动时无故加宽）。
  function ensureInfiniteExtent(opts) {
    opts = opts || {};
    if (!autoExtend || infiniteExtendBusy) return false;
    const v = viewportPaperExtent();
    const trig = SCROLL_EXTEND_TRIGGER / (zoom || 1);
    const wantX = !!opts.intentX && (v.edgeRight <= SCROLL_EXTEND_TRIGGER || v.atMaxX);
    const wantY = !!opts.intentY && (v.edgeBottom <= SCROLL_EXTEND_TRIGGER || v.atMaxY);
    if (!wantX && !wantY) return false;
    const tx = wantX ? v.right + trig : -Infinity;
    const ty = wantY ? v.bottom + trig : -Infinity;
    infiniteExtendBusy = true;
    try {
      const r = extendPageForExtent(tx, ty, { marginX: 0, marginY: 0 });
      if (r.changed) {
        markLayoutChange();   // 延伸自身可能触发 scroll 事件，忽略它
        savePages();          // 滚动延伸也持久化（磁盘写入本身有 1.2s 去抖）
      }
      return r.changed;
    } finally {
      infiniteExtendBusy = false;
    }
  }
  canvasArea.addEventListener('scroll', () => {
    const sl = canvasArea.scrollLeft, st = canvasArea.scrollTop;
    // 只把“向右 / 向下”的滚动位移当作延伸意图；向上/向左滚动不会自动加纸。
    const movedX = sl > lastAreaScrollLeft + 0.5;
    const movedY = st > lastAreaScrollTop + 0.5;
    lastAreaScrollLeft = sl; lastAreaScrollTop = st;
    if (!autoExtend) return;
    if (performance.now() < scrollExtendSuppressUntil) return;
    ensureInfiniteExtent({ intentX: movedX, intentY: movedY });
  }, { passive: true });
  // 没有可滚动余量 / 滚动条已拖到底时不会再有 scroll 事件：在 wheel 里兜底加纸，
  // 不 preventDefault，让浏览器随后的默认滚动（含触控板惯性）直接落进新纸。
  canvasArea.addEventListener('wheel', e => {
    if (e.ctrlKey || e.metaKey) return;   // Ctrl+滚轮缩放交给上方已有监听
    if (!autoExtend) return;
    const wantRight = e.deltaX > 0 || (e.shiftKey && e.deltaY > 0 && e.deltaX === 0);
    const wantDown = !e.shiftKey && e.deltaY > 0;
    if (!wantRight && !wantDown) return;
    const atMaxX = canvasArea.scrollLeft + canvasArea.clientWidth >= canvasArea.scrollWidth - 2;
    const atMaxY = canvasArea.scrollTop + canvasArea.clientHeight >= canvasArea.scrollHeight - 2;
    if ((wantRight && atMaxX) || (wantDown && atMaxY)) {
      ensureInfiniteExtent({ intentX: wantRight, intentY: wantDown });
    }
  }, { passive: true });

  function applyZoom(next, anchorClient) {
    const prev = zoom;
    zoom = Math.min(3, Math.max(0.5, Math.round(next * 100) / 100));
    if (zoom === prev) return;
    const br = paperWrap.getBoundingClientRect();   // 缩放前位置
    const qx = anchorClient ? (anchorClient.x - br.left) / prev : 0;
    const qy = anchorClient ? (anchorClient.y - br.top) / prev : 0;
    markLayoutChange();
    layoutZoom();
    localStorage.setItem(ZOOM_KEY, String(zoom));
    // 以鼠标位置为锚点缩放
    if (anchorClient) {
      const area = document.getElementById('canvas-area');
      const nr = paperWrap.getBoundingClientRect(); // 缩放后位置
      area.scrollLeft += (nr.left + qx * zoom) - anchorClient.x;
      area.scrollTop += (nr.top + qy * zoom) - anchorClient.y;
    }
    repositionSelectionUI();
    updateRichToolbar();   // P1-D：缩放后把文字格式工具栏重新贴到文字块附近
  }
  document.getElementById('btn-zoom-in').onclick = () => applyZoom(zoom + 0.1);
  document.getElementById('btn-zoom-out').onclick = () => applyZoom(zoom - 0.1);
  document.getElementById('btn-zoom-reset').onclick = () => applyZoom(1);
  document.getElementById('canvas-area').addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    applyZoom(zoom + (e.deltaY < 0 ? 0.1 : -0.1), { x: e.clientX, y: e.clientY });
  }, { passive: false });
  window.addEventListener('resize', () => {
    clearTimeout(window._rz);
    window._rz = setTimeout(() => {
      markLayoutChange();
      resize();
      centerPaper();
      // P2-B：窗口/DPR 变化时同步调整训练画布，避免模糊或坐标错位
      const hwm = document.getElementById('handwriting-modal');
      if (hwm && !hwm.classList.contains('hidden') && hwWork) hwResizeCanvas();
    }, 150);
  });

  // ---------- 触控手势 / 掌拒（P1-C） ----------
  // 设计要点：
  // 1) 只用 Pointer Events（与现有画笔/套索/选区共用一套），在 #canvas-area 的捕获阶段监听，
  //    这样手指落在纸张、文字块、卡片或选区手柄上都能被统一识别；双指手势期间事件被截留在
  //    canvas-area 内，不再传给 #board，因此不会开始/继续笔迹或拖动选区手柄。
  // 2) 第二根手指按下：若第一根手指已经开始笔迹/套索/选区变换，先撤销这一个进行中的动作
  //    （笔迹从 strokes() 中移除并重绘；不触碰之前已有的笔迹），再进入双指缩放/平移。
  // 3) 掌拒阈值（常量见上方）：
  //    - 触控笔 pointerdown 或 pointermove/up/cancel 后 PEN_TOUCH_GUARD_MS 毫秒内，触摸不参与绘制
  //      （仍可组成双指手势）；
  //    - 触摸 contact 的 max(width,height) >= PALM_CONTACT_MAX_PX CSS px 视为手掌，直接忽略
  //      （不绘制、不套索、不点卡片/文字）；width/height 为 0/1（设备未报告接触面积）时不据此判定；
  //    - 正在进行的触摸笔迹遇到 pen pointerdown 会被移除。
  // 4) 双指手势：初始两指中点为锚点，缩放倍率 = 当前两指距离 / 初始两指距离；
  //    同时按“锚点纸张逻辑坐标始终跟随当前两指中点”调整 canvas-area 的 scrollLeft/scrollTop，
  //    因此两指同向拖动就是平移，距离变化就是绕中点缩放。
  // 5) 手势/被拒绝触摸后的 GESTURE_CLICK_GUARD_MS 内，吞掉 canvas-area 内的 click，避免手势尾指
  //    误触卡片按钮等 UI。Ctrl+滚轮缩放与按钮缩放保留；触控板双指滚动由浏览器原生滚动 #canvas-area，
  //    触控板捏合在 Chromium 中通常以 Ctrl+wheel 事件到达，走现有 Ctrl+滚轮缩放。
  function nowMs() { return performance.now(); }
  function contactIsPalm(e) {
    if (e.pointerType !== 'touch') return false;
    const w = Number(e.width) || 0, h = Number(e.height) || 0;
    return Math.max(w, h) >= PALM_CONTACT_MAX_PX;
  }
  function penSuppressesTouch() {
    return penPointers.size > 0 || (nowMs() - lastPenActivityAt) < PEN_TOUCH_GUARD_MS;
  }
  function armClickGuard() { suppressClickUntil = nowMs() + GESTURE_CLICK_GUARD_MS; }
  function captureTouchPointer(pointerId) {
    try { canvasArea.setPointerCapture(pointerId); } catch (err) {}
  }
  function suppressTouchPointer(pointerId) {
    const t = touchPointers.get(pointerId);
    if (t) { t.blocked = true; captureTouchPointer(pointerId); }
  }
  function cancelActiveStroke() {
    if (!drawing) return;
    stopEdgeAutoScroll();
    const id = activeStrokePointerId, type = activeStrokePointerType;
    const ss = strokes();
    const i = ss.indexOf(activeStroke);
    if (i >= 0) ss.splice(i, 1);
    try { board.releasePointerCapture(id); } catch (err) {}
    drawing = false; activeStroke = null; activeStrokePointerId = null; activeStrokePointerType = '';
    redraw();
    if (type === 'touch') suppressTouchPointer(id);
  }
  function cancelLassoInProgress() {
    if (!lassoing) return;
    stopEdgeAutoScroll();
    const id = lassoPointerId, type = lassoPointerType;
    lassoing = false; lassoPts = [];
    lassoPointerId = null; lassoPointerType = '';
    octx.clearRect(0, 0, overlay.width, overlay.height);
    try { board.releasePointerCapture(id); } catch (err) {}
    if (type === 'touch') suppressTouchPointer(id);
  }
  // 新手势/笔落下时，撤销仍在进行中的“触摸”动作；鼠标动作不受影响
  function cancelTouchInteraction() {
    if (drawing && activeStrokePointerType === 'touch') cancelActiveStroke();
    if (lassoing && lassoPointerType === 'touch') cancelLassoInProgress();
    if (selDrag && selDrag.pointerType === 'touch') {
      const id = selDrag.pointerId;
      cancelSelectionTransform();
      suppressTouchPointer(id);
    }
  }
  function beginTouchGesture() {
    const ids = [];
    for (const [id, t] of touchPointers) if (!t.palm) ids.push(id);
    if (ids.length < 2 || gesture) return;
    cancelTouchInteraction();
    const a = touchPointers.get(ids[0]), b = touchPointers.get(ids[1]);
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const rect = paperWrap.getBoundingClientRect();
    gesture = { ids: [ids[0], ids[1]], startZoom: zoom, startDist: Math.max(dist, 1),
                q: { x: (mid.x - rect.left) / zoom, y: (mid.y - rect.top) / zoom },
                lastMid: { x: mid.x, y: mid.y } };
    for (const id of ids) {
      const t = touchPointers.get(id);
      if (t) t.blocked = true;
      captureTouchPointer(id);
    }
    armClickGuard();
  }
  function endTouchGesture() {
    if (!gesture) return;
    gesture = null;
    localStorage.setItem(ZOOM_KEY, String(zoom));
    armClickGuard();
  }
  function updateTouchGesture() {
    if (!gesture) return;
    const a = touchPointers.get(gesture.ids[0]), b = touchPointers.get(gesture.ids[1]);
    if (!a || !b) { endTouchGesture(); return; }
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
    const next = clampNum(gesture.startZoom * (dist / gesture.startDist), 0.5, 3);
    const z = Math.round(next * 1000) / 1000;
    const zoomChanged = z !== zoom;
    if (zoomChanged) { markLayoutChange(); zoom = z; layoutZoom(); }
    const nr = paperWrap.getBoundingClientRect();
    // 让“手势开始时两指中点下的纸张逻辑点”继续跟随当前两指中点
    canvasArea.scrollLeft += (nr.left + gesture.q.x * zoom) - midX;
    canvasArea.scrollTop += (nr.top + gesture.q.y * zoom) - midY;
    // 无限画布：双指中点向左上移动 = 内容向右下平移 → 向右/下滚动。直接把“平移意图”
    // 交给延伸逻辑，不依赖 scroll 事件（捏合时每次指针事件可能短暂改变两指距离并触发
    // markLayoutChange，抑制窗口恰好会盖住连续平移的 scroll 事件）。
    if (autoExtend && gesture.lastMid) {
      const panRight = (gesture.lastMid.x - midX) > 0.5;
      const panDown = (gesture.lastMid.y - midY) > 0.5;
      if (panRight || panDown) ensureInfiniteExtent({ intentX: panRight, intentY: panDown });
    }
    gesture.lastMid = { x: midX, y: midY };
    if (zoomChanged) repositionSelectionUI();
  }
  // 在捕获阶段统一识别触控手势（先于 #board 的指针处理）
  canvasArea.addEventListener('pointerdown', e => {
    if (e.pointerType === 'pen') {
      lastPenActivityAt = nowMs();
      penPointers.add(e.pointerId);
      if (gesture) endTouchGesture();
      cancelTouchInteraction();        // 笔落下时撤销进行中的触摸笔迹/套索/变换
      return;                          // 笔事件照常交给 #board
    }
    if (e.pointerType !== 'touch') return;
    const palm = contactIsPalm(e);
    const t = { x: e.clientX, y: e.clientY, palm, blocked: false };
    touchPointers.set(e.pointerId, t);
    if (gesture) {                     // 手势中的第三指：同样截留
      t.blocked = true; captureTouchPointer(e.pointerId);
      armClickGuard(); e.preventDefault(); e.stopPropagation(); return;
    }
    if (!palm) {
      let fingers = 0;
      for (const v of touchPointers.values()) if (!v.palm) fingers++;
      if (fingers >= 2) {              // 第二根手指落下：开始双指手势
        beginTouchGesture();
        t.blocked = true; armClickGuard();
        e.preventDefault(); e.stopPropagation(); return;
      }
    }
    if (palm || penSuppressesTouch()) {
      // 手掌，或触控笔正在使用/刚用完：不绘制、不套索、不点卡片、不进入文字工具
      t.blocked = true; captureTouchPointer(e.pointerId);
      armClickGuard(); e.preventDefault(); e.stopPropagation();
      return;
    }
    // 正常单指触摸：放行给 #board（原有单指绘制/套索/文字行为保持不变）
  }, true);
  canvasArea.addEventListener('pointermove', e => {
    if (e.pointerType === 'pen') { lastPenActivityAt = nowMs(); return; }
    if (e.pointerType !== 'touch') return;
    const t = touchPointers.get(e.pointerId);
    if (!t) return;
    t.x = e.clientX; t.y = e.clientY;
    if (gesture) {
      if (gesture.ids.indexOf(e.pointerId) >= 0) updateTouchGesture();
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (t.blocked) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  function finishTouchPointer(e) {
    if (e.pointerType === 'pen') { lastPenActivityAt = nowMs(); penPointers.delete(e.pointerId); return false; }
    if (e.pointerType !== 'touch') return false;
    const t = touchPointers.get(e.pointerId);
    touchPointers.delete(e.pointerId);
    try { canvasArea.releasePointerCapture(e.pointerId); } catch (err) {}
    if (gesture && gesture.ids.indexOf(e.pointerId) >= 0) {
      endTouchGesture();
      return true;
    }
    if (t && t.blocked) { armClickGuard(); return true; }
    return false;
  }
  function onPointerEndCapture(e) {
    const swallow = finishTouchPointer(e);
    if (swallow) { e.preventDefault(); e.stopPropagation(); }
  }
  canvasArea.addEventListener('pointerup', onPointerEndCapture, true);
  canvasArea.addEventListener('pointercancel', onPointerEndCapture, true);
  canvasArea.addEventListener('click', e => {
    if (nowMs() < suppressClickUntil) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    }
  }, true);
  canvasArea.addEventListener('lostpointercapture', e => {
    if (e.pointerType === 'pen') return;
    // 手势开始时会把第一根手指的捕获从 #board 转到 canvas-area，#board 因此触发的
    // lostpointercapture 也会冒泡到这里；只有 canvas-area 自己丢了捕获才结束手势。
    if (e.target !== canvasArea) return;
    if (gesture && gesture.ids.indexOf(e.pointerId) >= 0) endTouchGesture();
  }, true);

  // ---------- 绘制 ----------
  // 把一条笔迹画到任意 2D 上下文（主画布、选区截图共用，保证两处渲染一致）
  function paintStroke(c, s, ox = 0, oy = 0) {
    const pts = s.points;
    if (!pts || !pts.length) return;
    c.save();
    c.strokeStyle = s.color;
    c.fillStyle = s.color;
    c.lineCap = 'round'; c.lineJoin = 'round';
    if (s.tool === 'highlighter') { c.globalAlpha = 0.35; c.lineWidth = s.size * 4; }
    else if (s.tool === 'eraser') { c.globalCompositeOperation = 'destination-out'; c.lineWidth = s.size * 6; }
    else { c.lineWidth = s.size; }
    if (pts.length === 1) {
      c.beginPath(); c.arc(pts[0].x - ox, pts[0].y - oy, c.lineWidth/2, 0, Math.PI*2);
      c.fill();
    } else {
      for (let i = 1; i < pts.length; i++) {
        const p0 = pts[i-1], p1 = pts[i];
        // 压感：用压感值调制线宽（鼠标 p 固定 0.5）
        const w = s.tool === 'pen' ? Math.max(0.6, s.size * (0.4 + (p1.p||0.5)*1.2)) : c.lineWidth;
        c.lineWidth = w;
        c.globalAlpha = (s.tool === 'highlighter') ? 0.35 : 1;
        c.beginPath(); c.moveTo(p0.x - ox, p0.y - oy); c.lineTo(p1.x - ox, p1.y - oy); c.stroke();
      }
    }
    c.restore();
  }
  function drawStroke(s) { paintStroke(ctx, s, 0, 0); }
  function redraw() {
    ctx.clearRect(0, 0, board.width, board.height);
    const ss = strokes();
    // 两层绘制：荧光笔永远垫在最下面，笔迹（钢笔/文字/橡皮）盖在上面，
    // 这样荧光笔只做标记，不会盖住原来的笔迹。
    for (const s of ss) if (s.tool === 'highlighter') drawStroke(s);
    for (const s of ss) if (s.tool !== 'highlighter') drawStroke(s);
  }
  function strokes() { return curPage().strokes; }

  // ================= P1-D 富文本核心 =================
  // 文字块记录（"texts" 里的数组项）在旧字段之外新增可选的 rich 字段：
  //   rich = { v: 1, html: "<安全 HTML>", width?: 逻辑像素宽度 }
  //   - html 只由白名单标签/样式组成（见 sanitizeRichHtml），粘贴/拖放只接受纯文本，
  //     因此永远不会写入 script/事件属性/外部 URL；它是普通可 JSON 序列化的字符串。
  //   - text 字段始终保留纯文本等价物：旧版搜索、旧版回退、AI 上下文都用它。
  //   - width 可选：有宽度时按宽度自动换行，并让居左/居中/右对齐有意义。
  //   - 没有 rich 字段的记录与旧版完全一样（textContent 渲染，直接 fillText 导出）。
  // 行内字号一律归一化为 em（相对文字块基础字号 size），所以 P1-B 套索缩放只改 size 即可
  // 让整块所有富文本等比缩放；有 width 时同时等比缩放 width。
  const RT_VERSION = 1;
  const RT_ALLOWED_TAG = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', SPAN: 'span', FONT: 'span',
    A: 'a', BR: 'br', DIV: 'div', P: 'p', UL: 'ul', OL: 'ol', LI: 'li' };
  const RT_FLOW_TAG = { H1: 'div', H2: 'div', H3: 'div', H4: 'div', H5: 'div', H6: 'div',
    BLOCKQUOTE: 'div', PRE: 'div', SECTION: 'div', ARTICLE: 'div', HEADER: 'div', FOOTER: 'div', ADDRESS: 'div' };
  const RT_DROP_TAG = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH',
    'IMG', 'VIDEO', 'AUDIO', 'SOURCE', 'LINK', 'META', 'NOSCRIPT', 'CANVAS', 'INPUT', 'TEXTAREA', 'SELECT',
    'BUTTON', 'FORM', 'OPTION', 'BASE', 'TITLE', 'HEAD']);
  const RT_FONT_CHOICES = [
    { label: '微软雅黑', value: 'Microsoft YaHei' },
    { label: '等线', value: 'DengXian' },
    { label: '宋体', value: 'SimSun' },
    { label: '黑体', value: 'SimHei' },
    { label: '楷体', value: 'KaiTi' },
    { label: '仿宋', value: 'FangSong' },
    { label: 'Arial', value: 'Arial' },
    { label: 'Georgia', value: 'Georgia' },
    { label: 'Times New Roman', value: 'Times New Roman' },
    { label: 'Consolas', value: 'Consolas' }
  ];
  const RT_FONT_MAP = {
    'microsoft yahei': 'Microsoft YaHei', '微软雅黑': 'Microsoft YaHei', 'dengxian': 'DengXian', '等线': 'DengXian',
    'simsun': 'SimSun', '宋体': 'SimSun', 'simhei': 'SimHei', '黑体': 'SimHei', 'kaiti': 'KaiTi', '楷体': 'KaiTi',
    'fangsong': 'FangSong', '仿宋': 'FangSong', 'arial': 'Arial', 'georgia': 'Georgia',
    'times new roman': 'Times New Roman', 'consolas': 'Consolas'
  };
  const RT_SIZE_PRESETS = [12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 48, 64];
  const RT_FONT_SIZE_KEYWORDS = { 'xx-small': 0.63, 'x-small': 0.75, 'small': 0.85, 'medium': 1,
    'large': 1.15, 'x-large': 1.4, 'xx-large': 1.75, 'xxx-large': 2.2 };
  const RT_LEGACY_SIZE_EM = { '1': 0.63, '2': 0.75, '3': 0.85, '4': 1, '5': 1.15, '6': 1.4, '7': 1.75 };
  const RT_DEFAULT_CANVAS_FONT = '"Kaiti SC","STKaiti","Microsoft YaHei",serif';
  const RT_FONT_FALLBACK = ',"Microsoft YaHei","Kaiti SC",serif';
  const RT_MEASURE_CTX = document.createElement('canvas').getContext('2d');
  const RT_HTML_MAX = 400000;
  const RT_MAX_DEPTH = 60;
  // —— 链接（P1-G）——
  // 外部链接：href 只允许 http / https / mailto；内链：href = "inkpad-page:<稳定页面 id>"。
  // 内链的 data-inkpad-auto="1" 表示显示文字是自动取的页面标题，目标改名时会跟着更新。
  const RT_PAGE_LINK_PREFIX = 'inkpad-page:';
  const RT_LINK_COLOR = '#2563eb';
  const RT_BROKEN_LINK_COLOR = '#b04a36';
  const RT_LINK_ATTR = 'data-inkpad-auto';
  const RT_PAGE_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

  function pageIdFromHref(href) {
    const s = String(href == null ? '' : href).trim();
    if (!/^inkpad-page:/i.test(s)) return '';
    const id = s.slice(RT_PAGE_LINK_PREFIX.length);
    return RT_PAGE_ID_RE.test(id) ? id : '';
  }
  function isInternalLinkHref(href) { return !!pageIdFromHref(href); }
  function pageLinkHref(pageId) { return RT_PAGE_LINK_PREFIX + String(pageId || ''); }

  // 白名单 href：用于清洗磁盘/粘贴/编辑 DOM 里的链接。只接受绝对 http(s) / mailto / 内链。
  function safeRichHref(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s || s.length > 4096) return '';
    if (/[\u0000-\u001f\u007f\s\\<>"'`]/.test(s)) return '';
    if (/^inkpad-page:/i.test(s)) {
      const id = pageIdFromHref(s);
      return id ? pageLinkHref(id) : '';
    }
    if (/^mailto:/i.test(s)) return /^mailto:[^\s<>"'`@]+@[^\s<>"'`]+$/i.test(s) ? s : '';
    if (/^https?:\/\//i.test(s)) {
      try {
        const u = new URL(s);
        if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return '';
        return s;
      } catch (e) { return ''; }
    }
    return '';
  }
  // 用户在链接对话框里输入的内容 → 可保存的 href。裸域名自动补 https://，裸邮箱补 mailto:。
  function linkInputToHref(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s || s.length > 2048) return '';
    if (/[\u0000-\u001f\u007f]/.test(s)) return '';
    if (/^(https?|mailto):/i.test(s)) return safeRichHref(s);
    if (/^\/\//.test(s)) return safeRichHref('https:' + s);
    if (/^[^\s@<>"'`\\]+@[^\s@<>"'`\\]+\.[^\s@<>"'`\\]+$/.test(s)) return safeRichHref('mailto:' + s);
    if (/^localhost(?::\d{1,5})?(?:[/?#][^\s<>"'`\\]*)?$/i.test(s)) return safeRichHref('http://' + s);
    if (/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#][^\s<>"'`\\]*)?$/i.test(s) ||
        /^(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?(?:[/?#][^\s<>"'`\\]*)?$/.test(s)) {
      return safeRichHref('https://' + s);
    }
    return '';
  }

  function rtValidColor(value) {
    const s = String(value == null ? '' : value).trim();
    if (!s || s.length > 64) return '';
    if (/[;{}<>\\]/.test(s)) return '';
    if (/url\s*\(|expression\s*\(|var\s*\(|attr\s*\(|javascript:/i.test(s)) return '';
    if (!/^[#a-zA-Z0-9(),.%\s\/-]+$/.test(s)) return '';
    try { if (window.CSS && CSS.supports && !CSS.supports('color', s)) return ''; } catch (e) { return ''; }
    return s;
  }
  function rtNormalizeFont(raw) {
    const first = String(raw == null ? '' : raw).split(',')[0].trim().replace(/^["']+|["']+$/g, '').trim();
    if (!first) return '';
    return RT_FONT_MAP[first.toLowerCase()] || '';
  }
  function rtParseFontSizeEm(value, baseSize) {
    const s = String(value == null ? '' : value).trim().toLowerCase();
    if (!s) return 0;
    if (RT_FONT_SIZE_KEYWORDS[s] != null) return RT_FONT_SIZE_KEYWORDS[s];
    const m = s.match(/^([0-9]*\.?[0-9]+)\s*(px|pt|em|rem|%)$/);
    if (!m) {
      if (RT_LEGACY_SIZE_EM[s] != null) return RT_LEGACY_SIZE_EM[s];
      if (/^[0-9]*\.?[0-9]+$/.test(s)) return clampNum(parseFloat(s), 0.2, 8);
      return 0;
    }
    let n = parseFloat(m[1]);
    if (!Number.isFinite(n) || n <= 0) return 0;
    const base = Number(baseSize) > 0 ? Number(baseSize) : 20;
    if (m[2] === 'px') n = n / base;
    else if (m[2] === 'pt') n = (n * 4 / 3) / base;
    else if (m[2] === '%') n = n / 100;
    return clampNum(n, 0.2, 8);
  }
  // 只保留白名单样式；font-size 统一转成 em，color/font-family 做校验，其余 style 一律丢弃。
  function rtSanitizedStyle(el, baseSize) {
    const props = [];
    const seen = {};
    const set = (k, v) => { if (!v) return; if (seen[k] == null) props.push(k); seen[k] = v; };
    const raw = (el.getAttribute && el.getAttribute('style')) || '';
    for (const decl of raw.split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      const p = decl.slice(0, i).trim().toLowerCase();
      const v = decl.slice(i + 1).replace(/!important/gi, '').trim();
      if (!v) continue;
      if (p === 'font-weight') {
        const lv = v.toLowerCase();
        if (/^(bold|bolder|lighter|normal)$/.test(lv)) set(p, lv);
        else if (/^[1-9]00$/.test(lv)) set(p, parseInt(lv, 10) >= 600 ? 'bold' : 'normal');
      } else if (p === 'font-style') {
        if (/^(normal|italic|oblique)$/i.test(v)) set(p, v.toLowerCase());
      } else if (p === 'text-decoration' || p === 'text-decoration-line') {
        const toks = v.toLowerCase().split(/\s+/);
        if (toks.indexOf('underline') >= 0) set('text-decoration', 'underline');
        else if (toks.indexOf('none') >= 0) set('text-decoration', 'none');
      } else if (p === 'color') {
        const c = rtValidColor(v); if (c) set(p, c);
      } else if (p === 'font-family') {
        const f = rtNormalizeFont(v); if (f) set(p, '"' + f + '"');
      } else if (p === 'font-size') {
        const em = rtParseFontSizeEm(v, baseSize);
        if (em) set(p, Math.round(em * 10000) / 10000 + 'em');
      } else if (p === 'text-align') {
        const al = v.toLowerCase();
        if (al === 'left' || al === 'center' || al === 'right') set(p, al);
        else if (al === 'start') set(p, 'left');
        else if (al === 'end') set(p, 'right');
      }
    }
    // 旧式 <font color/face/size align> 属性
    if (el.tagName === 'FONT') {
      const c = rtValidColor(el.getAttribute('color')); if (c) set('color', c);
      const f = rtNormalizeFont(el.getAttribute('face')); if (f) set('font-family', '"' + f + '"');
      const sz = el.getAttribute('size');
      if (sz && RT_LEGACY_SIZE_EM[sz] != null) set('font-size', RT_LEGACY_SIZE_EM[sz] + 'em');
    }
    const legacyAlign = (el.getAttribute && el.getAttribute('align')) || '';
    if (/^(left|center|right)$/i.test(legacyAlign)) set('text-align', legacyAlign.toLowerCase());
    return props.map(k => k + ':' + seen[k]).join(';');
  }
  function rtCopyChildren(srcParent, dstParent, baseSize, depth, inLink) {
    if (depth > RT_MAX_DEPTH) return;
    for (const child of Array.from(srcParent.childNodes)) {
      if (child.nodeType === 3) { dstParent.appendChild(document.createTextNode(child.nodeValue)); continue; }
      if (child.nodeType !== 1) continue;
      const tag = String(child.tagName || '').toUpperCase();
      if (RT_DROP_TAG.has(tag)) continue;
      if (tag === 'BR') { dstParent.appendChild(document.createElement('br')); continue; }
      if (tag === 'A') {
        const href = safeRichHref(child.getAttribute('href'));
        // 非法协议 / 嵌套链接：只保留文字与安全样式，不留下可点击的 <a>。
        const el = document.createElement((href && !inLink) ? 'a' : 'span');
        const style = rtSanitizedStyle(child, baseSize);
        if (style) el.setAttribute('style', style);
        if (href && !inLink) {
          el.setAttribute('href', href);
          if (pageIdFromHref(href) && child.getAttribute(RT_LINK_ATTR) === '1') {
            el.setAttribute(RT_LINK_ATTR, '1');
          }
        }
        rtCopyChildren(child, el, baseSize, depth + 1, inLink || (!!href && !inLink));
        dstParent.appendChild(el);
        continue;
      }
      const outTag = RT_ALLOWED_TAG[tag] || RT_FLOW_TAG[tag] || 'span';
      const el = document.createElement(outTag);
      const style = rtSanitizedStyle(child, baseSize);
      if (style) el.setAttribute('style', style);
      rtCopyChildren(child, el, baseSize, depth + 1, inLink);
      dstParent.appendChild(el);
    }
  }
  // 把任意 HTML 字符串重建成只含白名单标签/样式的 HTML。未知标签降级为 span/div，内容保留；
  // script/style/iframe/img 等及全部属性（onclick、href、src、class、id...）不会进入结果。
  function sanitizeRichHtml(html, baseSize) {
    let s = String(html == null ? '' : html);
    if (s.length > RT_HTML_MAX) s = s.slice(0, RT_HTML_MAX);
    const tpl = document.createElement('template');
    tpl.innerHTML = s;
    const out = document.createElement('div');
    rtCopyChildren(tpl.content, out, Number(baseSize) > 0 ? Number(baseSize) : 20, 0, false);
    return out.innerHTML;
  }
  function isRichRecord(t) {
    return !!(t && t.rich && typeof t.rich.html === 'string');
  }
  function richPlainFromHtml(html) {
    const clean = sanitizeRichHtml(html, 20);
    const blocks = parseRichHtml(clean, 20);
    const out = [];
    for (const b of blocks) for (const l of (b.lines || [])) out.push(l.map(r => r.text).join(''));
    return out.join('\n');
  }
  // 文字记录的纯文本等价物：优先 rec.text；老数据/异常数据没有 text 时从 rich.html 回退推导。
  function textRecordPlain(t) {
    if (!t) return '';
    const plain = t.text == null ? '' : String(t.text);
    if (plain.trim()) return plain;
    if (isRichRecord(t)) {
      try { return richPlainFromHtml(t.rich.html); } catch (e) { return plain; }
    }
    return plain;
  }
  // HTML 文本节点中的换行（粘贴的纯文本被 execCommand 插入后可能保留 \n）也按行拆开。
  function rtNewCtx() { return { bold: false, italic: false, underline: false, color: '', font: '', scale: 1, align: 'left', link: '' }; }
  function rtRunOf(text, ctx) {
    return { text: String(text), bold: !!ctx.bold, italic: !!ctx.italic, underline: !!ctx.underline,
      color: ctx.color || '', font: ctx.font || '', scale: Number(ctx.scale) || 1, link: ctx.link || '' };
  }
  function rtStyleCtx(el, parent, baseSize) {
    const c = Object.assign({}, parent);
    const tag = el.tagName;
    if (tag === 'B' || tag === 'STRONG') c.bold = true;
    if (tag === 'I' || tag === 'EM') c.italic = true;
    if (tag === 'U') c.underline = true;
    if (tag === 'A') {
      const href = safeRichHref(el.getAttribute('href'));
      if (href) c.link = href;
    }
    const st = el.style || {};
    if (st.fontWeight) {
      const w = String(st.fontWeight).toLowerCase();
      if (w === 'bold' || w === 'bolder' || parseInt(w, 10) >= 600) c.bold = true;
      else if (w === 'normal' || w === 'lighter' || parseInt(w, 10) <= 400) c.bold = false;
    }
    if (st.fontStyle) {
      if (/italic|oblique/i.test(st.fontStyle)) c.italic = true;
      else if (/normal/i.test(st.fontStyle)) c.italic = false;
    }
    const deco = st.textDecorationLine || st.textDecoration || '';
    if (/underline/i.test(deco)) c.underline = true;
    else if (/none/i.test(deco)) c.underline = false;
    const col = rtValidColor(st.color); if (col) c.color = col;
    if (st.fontFamily) { const f = rtNormalizeFont(st.fontFamily); if (f) c.font = f; }
    if (st.fontSize) {
      const fs = rtParseFontSizeEm(st.fontSize, baseSize);
      if (fs) c.scale = clampNum(c.scale * fs, 0.2, 20);
    }
    if (st.textAlign && /^(left|center|right)$/i.test(st.textAlign)) c.align = st.textAlign.toLowerCase();
    if (tag === 'FONT') {
      const fc = rtValidColor(el.getAttribute('color')); if (fc) c.color = fc;
      const ff = rtNormalizeFont(el.getAttribute('face')); if (ff) c.font = ff;
      const fs2 = el.getAttribute('size');
      if (fs2 && RT_LEGACY_SIZE_EM[fs2] != null) c.scale = clampNum(c.scale * RT_LEGACY_SIZE_EM[fs2], 0.2, 20);
    }
    return c;
  }
  // HTML → 块（段落/列表项）→ 行 → 行内 run。块级 DIV/P 各自成段；UL/OL/LI 记为列表项，支持嵌套层级。
  // contentEditable 常在行尾插入一个占位 <br>（如 <div><br></div>），finishBlock 会去掉多出来的空行。
  function parseRichHtml(html, baseSize) {
    const tpl = document.createElement('template');
    tpl.innerHTML = String(html == null ? '' : html);
    const blocks = [];
    const rootCtx = rtNewCtx();
    let open = null, line = null;

    function startBlock(opts) {
      open = { align: opts.align || 'left', list: opts.list || null, level: opts.level || 0, lines: [], _lastWasBr: false };
      blocks.push(open);
      line = [];
      open.lines.push(line);
    }
    function finishBlock() {
      if (!open) return;
      if (open._lastWasBr && open.lines.length > 1) {
        const last = open.lines[open.lines.length - 1];
        if (!last.length) open.lines.pop();
      }
      delete open._lastWasBr;
      open = null; line = null;
    }
    function addLine() {
      if (!open) startBlock({ align: 'left' });
      line = [];
      open.lines.push(line);
      open._lastWasBr = true;
    }
    function addText(text, ctx) {
      if (!open) startBlock({ align: ctx.align });
      const parts = String(text).split(/\r?\n/);
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) { line = []; open.lines.push(line); open._lastWasBr = false; }
        if (parts[i]) { line.push(rtRunOf(parts[i], ctx)); open._lastWasBr = false; }
      }
    }
    function walkInline(node, ctx) {
      if (node.nodeType === 3) {
        const txt = node.nodeValue || '';
        if (!open) {
          if (!txt.replace(/\u200b/g, '').trim()) return;
          startBlock({ align: ctx.align, list: null, level: 0 });
        }
        addText(txt, ctx);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (tag === 'BR') { addLine(); return; }
      if (tag === 'DIV' || tag === 'P' || tag === 'UL' || tag === 'OL' || tag === 'LI') {
        if (open) finishBlock();
        handleFlow(node, ctx, { list: null, level: 0 });
        return;
      }
      const c = rtStyleCtx(node, ctx, baseSize);
      for (const child of node.childNodes) walkInline(child, c);
    }
    function handleLi(li, ctx, listType, level) {
      if (open) finishBlock();
      const c = rtStyleCtx(li, ctx, baseSize);
      startBlock({ align: c.align, list: listType, level });
      for (const child of li.childNodes) {
        if (child.nodeType === 1 && (child.tagName === 'UL' || child.tagName === 'OL')) {
          finishBlock();
          handleList(child, c, level + 1);
          continue;
        }
        if (!open) startBlock({ align: c.align, list: listType, level });
        walkInline(child, c);
      }
      finishBlock();
    }
    function handleList(ul, ctx, level) {
      if (open) finishBlock();
      const c = rtStyleCtx(ul, ctx, baseSize);
      const listType = ul.tagName === 'UL' ? 'ul' : 'ol';
      for (const child of ul.childNodes) {
        if (child.nodeType === 3) {
          if (child.nodeValue && child.nodeValue.replace(/\u200b/g, '').trim()) {
            startBlock({ align: c.align, list: listType, level });
            addText(child.nodeValue, c);
            finishBlock();
          }
          continue;
        }
        if (child.nodeType !== 1) continue;
        if (child.tagName === 'LI') handleLi(child, c, listType, level);
        else if (child.tagName === 'UL' || child.tagName === 'OL') handleList(child, c, level + 1);
        else if (child.tagName === 'BR') continue;
        else {
          startBlock({ align: c.align, list: listType, level });
          walkInline(child, c);
          finishBlock();
        }
      }
    }
    function handleDiv(el, ctx, listCtx) {
      if (open) finishBlock();
      const c = rtStyleCtx(el, ctx, baseSize);
      const kids = Array.from(el.childNodes);
      const blockKid = kids.some(n => n.nodeType === 1 && (n.tagName === 'DIV' || n.tagName === 'P' || n.tagName === 'UL' || n.tagName === 'OL'));
      if (!blockKid) {
        startBlock({ align: c.align, list: listCtx.list || null, level: listCtx.level || 0 });
        for (const child of kids) walkInline(child, c);
        finishBlock();
        return;
      }
      for (const child of kids) {
        if (child.nodeType === 1 && (child.tagName === 'DIV' || child.tagName === 'P' || child.tagName === 'UL' || child.tagName === 'OL')) {
          if (open) finishBlock();
          handleFlow(child, c, listCtx);
        } else {
          if (!open) {
            if (child.nodeType === 3 && !(child.nodeValue || '').replace(/\u200b/g, '').trim()) continue;
            startBlock({ align: c.align, list: listCtx.list || null, level: listCtx.level || 0 });
          }
          walkInline(child, c);
        }
      }
      if (open) finishBlock();
    }
    function handleFlow(node, ctx, listCtx) {
      const tag = node.tagName;
      if (tag === 'UL' || tag === 'OL') { handleList(node, ctx, listCtx.level || 0); return; }
      if (tag === 'LI') { handleLi(node, ctx, listCtx.list || 'ul', listCtx.level || 0); return; }
      if (tag === 'DIV' || tag === 'P') { handleDiv(node, ctx, listCtx); return; }
      if (tag === 'BR') {
        if (!open) startBlock({ align: ctx.align, list: listCtx.list || null, level: listCtx.level || 0 });
        addLine();
        return;
      }
      const c = rtStyleCtx(node, ctx, baseSize);
      for (const child of node.childNodes) walkInline(child, c);
    }
    for (const child of tpl.content.childNodes) {
      if (child.nodeType === 3) {
        const txt = child.nodeValue || '';
        if (!open && !txt.replace(/\u200b/g, '').trim()) continue;
        if (!open) startBlock({ align: 'left' });
        addText(txt, rootCtx);
      } else if (child.nodeType === 1) {
        handleFlow(child, rootCtx, { list: null, level: 0 });
      }
    }
    finishBlock();
    return blocks;
  }

  // —— 富文本度量 / 换行 / 布局（导出、选区截图、套索几何共用同一套） ——
  function rtRunPx(run, baseSize) {
    return Math.max(4, Math.min(2000, baseSize * (Number(run.scale) || 1)));
  }
  function rtFontOf(run, baseSize) {
    const fam = run.font
      ? ('"' + String(run.font).replace(/"/g, '') + '"' + RT_FONT_FALLBACK)
      : RT_DEFAULT_CANVAS_FONT;
    return (run.italic ? 'italic ' : '') + (run.bold ? '700 ' : '') + rtRunPx(run, baseSize) + 'px ' + fam;
  }
  function rtMeasure(text, font) {
    RT_MEASURE_CTX.font = font;
    return RT_MEASURE_CTX.measureText(text).width;
  }
  function rtTokenize(text) {
    const out = [];
    const re = /(\s+)|([\u2E80-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF])|([^\s\u2E80-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]+)/g;
    let m;
    while ((m = re.exec(text))) out.push(m[0]);
    return out;
  }
  function rtWrapRuns(runs, maxWidth, baseSize) {
    const out = [];
    let cur = [], curW = 0;
    const pushLine = () => { out.push(cur); cur = []; curW = 0; };
    const addFrag = (text, run) => { if (text) cur.push({ text: text, run: run }); };
    const addChars = (text, run) => {
      const font = rtFontOf(run, baseSize);
      for (const ch of text) {
        const w = rtMeasure(ch, font);
        if (maxWidth > 0 && curW + w > maxWidth && cur.length) pushLine();
        addFrag(ch, run); curW += w;
      }
    };
    for (const run of runs) {
      const font = rtFontOf(run, baseSize);
      for (const tok of rtTokenize(String(run.text || ''))) {
        const tw = rtMeasure(tok, font);
        const isSpace = /^\s+$/.test(tok);
        if (maxWidth > 0 && cur.length && curW + tw > maxWidth) {
          pushLine();
          if (isSpace) continue;
        }
        if (maxWidth > 0 && tw > maxWidth) { addChars(tok, run); continue; }
        addFrag(tok, run); curW += tw;
      }
    }
    out.push(cur);
    return out;
  }
  function buildRichLayout(html, baseSize, width, fallbackText) {
    baseSize = clampNum(Number(baseSize) || 20, 4, 400);
    width = Number(width) > 0 ? Math.min(Number(width), 40000) : 0;
    let blocks = parseRichHtml(html, baseSize);
    if (!blocks.length) {
      const plain = String(fallbackText == null ? '' : fallbackText).split(/\r?\n/);
      blocks = [{ align: 'left', list: null, level: 0, lines: plain.map(t => (t ? [rtRunOf(t, rtNewCtx())] : [])) }];
    }
    const lines = [];
    const counters = [];
    let y = 0, maxW = baseSize;
    for (const block of blocks) {
      let marker = '';
      if (block.list === 'ul') {
        marker = ['•', '◦', '▪'][Math.min(block.level || 0, 2)];
        for (let i = block.level || 0; i < counters.length; i++) counters[i] = 0;
      } else if (block.list === 'ol') {
        const lv = block.level || 0;
        for (let i = 0; i < lv; i++) if (counters[i] == null) counters[i] = 0;
        counters[lv] = (counters[lv] || 0) + 1;
        for (let i = lv + 1; i < counters.length; i++) counters[i] = 0;
        marker = counters[lv] + '.';
      } else {
        counters.length = 0;
      }
      const indent = block.list ? baseSize * 1.5 * ((block.level || 0) + 1) : 0;
      const avail = width > 0 ? Math.max(20, width - indent) : 0;
      const sourceLines = (block.lines && block.lines.length) ? block.lines : [[]];
      let firstOut = true;
      for (const srcLine of sourceLines) {
        const wrapped = rtWrapRuns(srcLine, avail, baseSize);
        for (const wl of wrapped) {
          let lineW = 0, maxPx = baseSize;
          const frags = [];
          for (const fr of wl) {
            const px = rtRunPx(fr.run, baseSize);
            const w = rtMeasure(fr.text, rtFontOf(fr.run, baseSize));
            frags.push({ text: fr.text, run: fr.run, w: w, px: px });
            lineW += w; if (px > maxPx) maxPx = px;
          }
          const h = maxPx * 1.4;
          let x = indent;
          if (width > 0) {
            if (block.align === 'center') x = indent + Math.max(0, (avail - lineW) / 2);
            else if (block.align === 'right') x = indent + Math.max(0, avail - lineW);
          }
          lines.push({
            y: y, h: h, baseline: y + (h - maxPx) / 2 + maxPx * 0.8, maxPx: maxPx,
            runs: frags, x: x, width: lineW, align: block.align,
            marker: (firstOut && block.list) ? marker : '', markerX: indent - baseSize * 0.35,
            list: block.list, listLevel: block.level || 0
          });
          y += h;
          maxW = Math.max(maxW, width > 0 ? width : indent + lineW);
          firstOut = false;
        }
      }
    }
    const w = width > 0 ? width : Math.max(baseSize, maxW);
    const h = Math.max(baseSize * 1.4, y);
    return { w: w, h: h, lines: lines, base: baseSize };
  }
  const _rtLayoutCache = new WeakMap();
  function richLayoutOf(t) {
    const base = clampNum(parseFloat(t.size) || 20, 4, 400);
    const width = (t.rich && Number(t.rich.width) > 0) ? Number(t.rich.width) : 0;
    const html = (t.rich && t.rich.html) || '';
    const key = base + '|' + width + '|' + (t.text || '') + '|' + html;
    const cached = _rtLayoutCache.get(t);
    if (cached && cached.key === key) return cached.layout;
    const layout = buildRichLayout(html, base, width, textRecordPlain(t));
    _rtLayoutCache.set(t, { key: key, layout: layout });
    return layout;
  }
  // 富文本画进任意 2D 画布：与 textBoxOf 同一个布局；旋转/缩放/多行/列表/对齐/颜色/字体都在这里。
  function paintRichTextRecord(c, t, ox, oy, scale) {
    const L = richLayoutOf(t);
    const x0 = parseFloat(t.x) || 0, y0 = parseFloat(t.y) || 0;
    const wx = (x0 - ox) * scale, wy = (y0 - oy) * scale;
    const w = L.w * scale, h = L.h * scale;
    const rot = Number(t.rot) || 0;
    const baseColor = t.color || '#1f2937';
    c.save();
    c.translate(wx + w / 2, wy + h / 2);
    if (rot) c.rotate(rot * Math.PI / 180);
    c.scale(scale, scale);
    c.translate(-L.w / 2, -L.h / 2);
    c.textBaseline = 'alphabetic';
    for (const ln of L.lines) {
      if (ln.marker) {
        c.save();
        c.font = L.base + 'px ' + RT_DEFAULT_CANVAS_FONT;
        c.fillStyle = baseColor;
        c.textAlign = 'right';
        c.fillText(ln.marker, ln.markerX, ln.baseline);
        c.restore();
      }
      let x = ln.x;
      c.textAlign = 'left';
      for (const fr of ln.runs) {
        const run = fr.run;
        const linkBroken = !!(run.link && rtIsBrokenInternalHref(run.link));
        const linkColor = linkBroken ? RT_BROKEN_LINK_COLOR : RT_LINK_COLOR;
        c.font = rtFontOf(run, L.base);
        c.fillStyle = run.color || (run.link ? linkColor : baseColor);
        c.fillText(fr.text, x, ln.baseline);
        if (run.underline || run.link) {
          c.save();
          c.strokeStyle = run.color || (run.link ? linkColor : baseColor);
          c.lineWidth = Math.max(1, fr.px * 0.055);
          if (linkBroken) { try { c.setLineDash([Math.max(2, fr.px * 0.12), Math.max(2, fr.px * 0.1)]); } catch (e) {} }
          const uy = ln.baseline + fr.px * 0.12;
          c.beginPath(); c.moveTo(x, uy); c.lineTo(x + fr.w, uy); c.stroke();
          c.restore();
        }
        x += fr.w;
      }
    }
    c.restore();
  }
  // 从 contentEditable DOM 取纯文本（保留换行；NBSP 归一化）
  function domPlainText(el) {
    try {
      if (typeof el.innerText === 'string') return el.innerText.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    } catch (e) {}
    return (el.textContent || '').replace(/\r\n?/g, '\n');
  }

  // ---------- 文字度量 / 旋转（选区变换、选区截图、导出共用同一套几何） ----------
  function textBoxOf(t, mc) {
    const x = parseFloat(t.x) || 0, y = parseFloat(t.y) || 0;
    const sz = parseFloat(t.size) || 20;
    if (isRichRecord(t)) {
      const L = richLayoutOf(t);
      return { x: x, y: y, w: L.w, h: L.h, size: sz,
               lines: String(t.text == null ? '' : t.text).split(/\r?\n/), rot: Number(t.rot) || 0 };
    }
    if (!mc) {
      if (!textBoxOf._mc) textBoxOf._mc = document.createElement('canvas').getContext('2d');
      mc = textBoxOf._mc;
    }
    mc.font = sz + 'px "Microsoft YaHei"';
    const lines = String(t.text == null ? '' : t.text).split(/\r?\n/);
    let w = sz;
    for (const l of lines) w = Math.max(w, mc.measureText(l).width);
    return { x, y, w, h: sz * 1.4 * Math.max(1, lines.length), size: sz,
             lines, rot: Number(t.rot) || 0 };
  }
  // 文字以 (x,y) 为未旋转的左上角、按盒子中心旋转 rot 度；返回旋转后四角。
  function rotatedRectCorners(x, y, w, h, rotDeg) {
    const cx = x + w / 2, cy = y + h / 2;
    const rad = (Number(rotDeg) || 0) * Math.PI / 180;
    const ca = Math.cos(rad), sa = Math.sin(rad);
    return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
      .map(([dx, dy]) => ({ x: cx + dx * ca - dy * sa, y: cy + dx * sa + dy * ca }));
  }
  // 把一条文字记录画进任意 2D 画布（带旋转 / 多行），供选区截图和导出复用。
  function paintTextRecord(c, t, ox = 0, oy = 0, scale = 1) {
    if (isRichRecord(t)) { paintRichTextRecord(c, t, ox, oy, scale); return; }
    const b = textBoxOf(t);
    const wx = (b.x - ox) * scale, wy = (b.y - oy) * scale;
    const w = b.w * scale, h = b.h * scale, size = b.size * scale;
    c.save();
    c.translate(wx + w / 2, wy + h / 2);
    if (b.rot) c.rotate(b.rot * Math.PI / 180);
    c.fillStyle = t.color || '#1f2937';
    c.font = size + 'px "Microsoft YaHei"';
    c.textBaseline = 'alphabetic';
    for (let i = 0; i < b.lines.length; i++)
      c.fillText(b.lines[i], -w / 2, -h / 2 + size + i * size * 1.4);
    c.restore();
  }

  function pointFromClient(clientX, clientY, p) {
    const rect = board.getBoundingClientRect();
    return { x: (clientX - rect.left) / zoom, y: (clientY - rect.top) / zoom,
             p: (p === undefined || p === null) ? 0.5 : p };
  }
  function pointFromEvent(e) {
    let p = 0.5;
    if (e.pressure !== undefined && e.pressure > 0) p = e.pressure;
    else if (e.pointerType === 'pen' && e.pressure) p = e.pressure;
    return pointFromClient(e.clientX, e.clientY, p);
  }

  // ---------- 无限画布：绘制到视口边缘时自动滚动 ----------
  // 笔迹（钢笔/荧光笔/橡皮，鼠标/触屏/触控笔）或套索进行中、指针进入 #canvas-area 视口边缘
  // 的 EDGE_SCROLL_ZONE 内时，用 rAF 滚动画布；滚动后纸张在指针下移动，再按当前指针位置补一个
  // 逻辑坐标点，笔迹/套索就连续地“往下写”。指针捕获始终留在 #board 上，不会新建笔迹。
  // 只对进行中的笔迹/套索生效；选区变换（selDrag）不自动滚动，双指手势仍由 P1-C 取消当前笔迹。
  let edgePointer = { x: 0, y: 0 };
  let edgeAutoRAF = 0, edgeAutoLastT = 0;
  function activeEdgeScrollTarget() {
    if (drawing && activeStrokePointerId != null) return { kind: 'stroke', id: activeStrokePointerId };
    if (lassoing && lassoPointerId != null) return { kind: 'lasso', id: lassoPointerId };
    return null;
  }
  function edgeScrollSpeed(depth) {
    return Math.min(EDGE_SCROLL_MAX, EDGE_SCROLL_MIN + Math.max(0, depth) * 0.35);
  }
  function edgeScrollVector() {
    const ar = canvasArea.getBoundingClientRect();
    const visL = ar.left, visT = ar.top;
    const visR = ar.left + canvasArea.clientWidth, visB = ar.top + canvasArea.clientHeight;
    const v = { x: 0, y: 0 };
    if (edgePointer.x > visR - EDGE_SCROLL_ZONE) v.x = edgeScrollSpeed(edgePointer.x - (visR - EDGE_SCROLL_ZONE));
    else if (edgePointer.x < visL + EDGE_SCROLL_ZONE) v.x = -edgeScrollSpeed((visL + EDGE_SCROLL_ZONE) - edgePointer.x);
    if (edgePointer.y > visB - EDGE_SCROLL_ZONE) v.y = edgeScrollSpeed(edgePointer.y - (visB - EDGE_SCROLL_ZONE));
    else if (edgePointer.y < visT + EDGE_SCROLL_ZONE) v.y = -edgeScrollSpeed((visT + EDGE_SCROLL_ZONE) - edgePointer.y);
    if (v.x < 0 && canvasArea.scrollLeft <= 0) v.x = 0;
    if (v.y < 0 && canvasArea.scrollTop <= 0) v.y = 0;
    return v;
  }
  function scheduleEdgeAutoScroll() {
    if (!autoExtend || !activeEdgeScrollTarget() || edgeAutoRAF) return;
    const v = edgeScrollVector();
    if (!v.x && !v.y) return;
    edgeAutoLastT = 0;
    edgeAutoRAF = requestAnimationFrame(edgeAutoScrollTick);
  }
  function stopEdgeAutoScroll() {
    if (edgeAutoRAF) { cancelAnimationFrame(edgeAutoRAF); edgeAutoRAF = 0; }
  }
  function appendActiveStrokePoint(clientX, clientY) {
    if (!drawing || !activeStroke) return;
    const pts = activeStroke.points || (activeStroke.points = []);
    const last = pts.length ? pts[pts.length - 1] : null;
    const pt = pointFromClient(clientX, clientY, last ? last.p : 0.5);
    if (last && Math.abs(last.x - pt.x) < 0.01 && Math.abs(last.y - pt.y) < 0.01) return;
    let grew = false;
    if (autoExtend && activeStroke.tool !== 'eraser') {
      grew = extendPageForExtent(pt.x, pt.y, { marginX: PAGE_EXTEND_TRIGGER, marginY: PAGE_EXTEND_TRIGGER }).changed;
    }
    pts.push(pt);
    if (grew) redraw(); else drawSegment(activeStroke, pts.length - 1);
  }
  function appendActiveLassoPoint(clientX, clientY) {
    if (!lassoing) return;
    const pt = pointFromClient(clientX, clientY, 0.5);
    const last = lassoPts.length ? lassoPts[lassoPts.length - 1] : null;
    if (last && Math.abs(last.x - pt.x) < 0.01 && Math.abs(last.y - pt.y) < 0.01) return;
    lassoPts.push(pt);
    drawLasso();
  }
  function edgeAutoScrollTick(ts) {
    edgeAutoRAF = 0;
    if (!autoExtend) return;
    const target = activeEdgeScrollTarget();
    if (!target) return;
    const v = edgeScrollVector();
    if (!v.x && !v.y) return;
    const dt = edgeAutoLastT ? Math.min(2.5, Math.max(0.4, (ts - edgeAutoLastT) / 16.667)) : 1;
    edgeAutoLastT = ts;
    const dx = v.x * dt, dy = v.y * dt;
    const beforeL = canvasArea.scrollLeft, beforeT = canvasArea.scrollTop;
    canvasArea.scrollLeft = beforeL + dx;
    canvasArea.scrollTop = beforeT + dy;
    let movedX = Math.abs(canvasArea.scrollLeft - beforeL) > 0.01;
    let movedY = Math.abs(canvasArea.scrollTop - beforeT) > 0.01;
    if ((dx > 0 && !movedX) || (dy > 0 && !movedY)) {
      // 到了旧纸张/旧跑道尽头：按视口兜底加纸后再试一次（到硬上限时由 ensure 给出提示）。
      if (ensureInfiniteExtent({ intentX: dx > 0 && !movedX, intentY: dy > 0 && !movedY })) {
        canvasArea.scrollLeft = beforeL + dx;
        canvasArea.scrollTop = beforeT + dy;
        movedX = Math.abs(canvasArea.scrollLeft - beforeL) > 0.01;
        movedY = Math.abs(canvasArea.scrollTop - beforeT) > 0.01;
      }
    }
    if (!movedX && !movedY) return;   // 硬上限或无处可滚：不空转，等下一次指针移动再尝试
    if (target.kind === 'stroke') appendActiveStrokePoint(edgePointer.x, edgePointer.y);
    else if (target.kind === 'lasso') appendActiveLassoPoint(edgePointer.x, edgePointer.y);
    if (activeEdgeScrollTarget()) {
      const v2 = edgeScrollVector();
      if (v2.x || v2.y) edgeAutoRAF = requestAnimationFrame(edgeAutoScrollTick);
    }
  }
  window.addEventListener('blur', () => { stopEdgeAutoScroll(); });

  // 选区描边 / 套索轨迹画在 overlay 上时是逻辑坐标，而 overlay 受 paper-wrap 的 CSS scale 影响；
  // 画布 backing 按自适应比例放大（见 sizeBackingCanvas），setTransform 负责逻辑→设备像素，
  // 因此 overlay / board 绘制都用逻辑像素即可。

  board.addEventListener('pointerdown', e => {
    // P1-C 兜底：若捕获阶段没拦住（例如事件被直接派发到 #board），手掌/笔活动期触摸与
    // 双指手势期间的输入仍不能开始笔迹、套索、选区变换或文字。
    if (gesture) return;
    if (e.pointerType === 'touch' && (contactIsPalm(e) || penSuppressesTouch())) return;
    // 点击画布空白处：取消已选中的卡片边框
    document.querySelectorAll('.math-card.selected').forEach(x => x.classList.remove('selected'));
    if (currentTool === 'text') { placeText(e); return; }
    if (currentTool === 'lasso') {
      // 已有选区时：点手柄缩放/旋转，点框内移动；都不是才画新的套索
      if (beginSelectionTransform(e)) return;
      startLasso(e); return;
    }
    clearSelection();
    try { board.setPointerCapture(e.pointerId); } catch (err) {}
    drawing = true;
    activeStrokePointerId = e.pointerId;
    activeStrokePointerType = e.pointerType || 'mouse';
    const pt = pointFromEvent(e);
    // 落笔点已经贴近右/下边缘时先把纸延伸一点（橡皮不延伸）。
    // 注意：resize() 只改画布尺寸，不会移动已有笔迹；左缘在延伸时保持不动。
    if (autoExtend && currentTool !== 'eraser') {
      extendPageForExtent(pt.x, pt.y, { marginX: PAGE_EXTEND_TRIGGER, marginY: PAGE_EXTEND_TRIGGER });
    }
    activeStroke = { tool: currentTool, color: currentColor, size: brushSize, points: [pt] };
    strokes().push(activeStroke);
    if (currentTool === 'highlighter') redraw(); else drawStroke(activeStroke);
    edgePointer.x = e.clientX; edgePointer.y = e.clientY;
  });
  board.addEventListener('pointermove', e => {
    if (gesture) return;
    if (selDrag) { if (e.pointerId === selDrag.pointerId) updateSelectionTransform(e); return; }
    if (lassoing) {
      if (e.pointerId === lassoPointerId) {
        edgePointer.x = e.clientX; edgePointer.y = e.clientY;
        lassoPts.push(pointFromEvent(e)); drawLasso();
        scheduleEdgeAutoScroll();
      }
      return;
    }
    if (!drawing) { updateSelectionHoverCursor(e); return; }
    if (e.pointerId !== activeStrokePointerId) return;
    edgePointer.x = e.clientX; edgePointer.y = e.clientY;
    const pt = pointFromEvent(e);
    let grew = false;
    if (autoExtend && activeStroke && activeStroke.tool !== 'eraser') {
      // 笔尖接近/越过右/下边缘：自动加纸，新区域足以容纳当前点 + 留白。
      // 指针捕获保持在 board 上；resize() 会按新的纸张尺寸重绘（含进行中的笔迹）。
      grew = extendPageForExtent(pt.x, pt.y, { marginX: PAGE_EXTEND_TRIGGER, marginY: PAGE_EXTEND_TRIGGER }).changed;
    }
    activeStroke.points.push(pt);
    if (grew) redraw(); else drawSegment(activeStroke, activeStroke.points.length - 1);
    scheduleEdgeAutoScroll();
  });
  function drawSegment(s, i) {
    if (i <= 0) return;
    if (s.tool === 'highlighter') { redraw(); return; }   // 荧光笔走分层重绘，避免盖住上层笔迹
    const p0 = s.points[i-1], p1 = s.points[i];
    ctx.save();
    ctx.strokeStyle = s.color; ctx.lineCap='round'; ctx.lineJoin='round';
    if (s.tool === 'eraser') { ctx.globalCompositeOperation='destination-out'; ctx.lineWidth = s.size*6; }
    else if (s.tool === 'highlighter') { ctx.globalAlpha=0.35; ctx.lineWidth=s.size*4; }
    else { ctx.lineWidth = Math.max(0.6, s.size*(0.4+(p1.p||0.5)*1.2)); }
    ctx.beginPath(); ctx.moveTo(p0.x,p0.y); ctx.lineTo(p1.x,p1.y); ctx.stroke();
    ctx.restore();
  }
  function endStroke(e) {
    if (!drawing) return;
    if (e && e.pointerId !== undefined && e.pointerId !== activeStrokePointerId) return;
    stopEdgeAutoScroll();
    drawing = false;
    activeStroke = null;
    activeStrokePointerId = null;
    activeStrokePointerType = '';
    // 以最终内容范围兜底：即使 pointermove 被节流/省略，也会把超出右/下边缘的笔迹包进纸里。
    if (autoExtend) extendPageForContent(curPage());
    savePages();
  }
  board.addEventListener('pointerup', endStroke);
  board.addEventListener('pointercancel', endStroke);
  board.addEventListener('pointerleave', e => { if (drawing && e.pointerId === activeStrokePointerId) endStroke(e); });
  // 文字工具：在空白纸张上按下时，pointerdown 里新建的文字块会立刻 focus()；
  // 若随后 mousedown 的默认聚焦动作落到 canvas 上，刚建的块会瞬间 blur（空块被清理，用户永远打不出字）。
  // 阻止 canvas 的 mousedown 改变焦点即可让新块/正在编辑的块保持焦点。点已有文字块时事件目标是 .txt，不经过这里。
  board.addEventListener('mousedown', e => { if (currentTool === 'text') e.preventDefault(); });

  // ---------- 套索选择（仿 OneNote Lasso Select） ----------
  function clearSelection() {
    if (selDrag) cancelSelectionTransform();
    selectedIdx.clear();
    lassoPts = [];
    lassoing = false;
    lassoPointerId = null; lassoPointerType = '';
    hideSelMenu();
    drawSelection();
  }
  function startLasso(e) {
    clearSelection();
    lassoing = true;
    lassoPointerId = e.pointerId;
    lassoPointerType = e.pointerType || 'mouse';
    lassoPts = [pointFromEvent(e)];
    edgePointer.x = e.clientX; edgePointer.y = e.clientY;
    try { board.setPointerCapture(e.pointerId); } catch (err) {}
    drawLasso();
  }
  function drawLasso() {
    if (!lassoPts.length) return;
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (lassoPts.length < 2) return;
    octx.save();
    octx.beginPath();
    octx.moveTo(lassoPts[0].x, lassoPts[0].y);
    for (let i = 1; i < lassoPts.length; i++) octx.lineTo(lassoPts[i].x, lassoPts[i].y);
    octx.closePath();
    octx.strokeStyle = '#8b5e3c'; octx.lineWidth = 1.5; octx.setLineDash([6, 4]);
    octx.fillStyle = 'rgba(139,94,60,.08)';
    octx.fill(); octx.stroke();
    octx.restore();
  }
  function pointInPolygon(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
      if (((yi > pt.y) !== (yj > pt.y)) && (pt.x < (xj - xi) * (pt.y - yi) / ((yj - yi) || 1e-9) + xi))
        inside = !inside;
    }
    return inside;
  }
  function finishLasso() {
    if (!lassoing) return;
    stopEdgeAutoScroll();
    lassoing = false;
    lassoPointerId = null; lassoPointerType = '';
    const poly = lassoPts;
    const idx = new Set();
    if (poly.length >= 3) {
      const ss = strokes();
      ss.forEach((s, i) => {
        if (s.tool === 'eraser') return;   // 橡皮轨迹不可见，不应被选中，也不该撑大选区
        // 笔迹任一点（或线段中点）落在套索内即选中
        const pts = s.points || [];
        let hit = pts.some(p => pointInPolygon(p, poly));
        if (!hit) {
          for (let k = 1; k < pts.length && !hit; k++)
            if (pointInPolygon({ x: (pts[k-1].x + pts[k].x) / 2, y: (pts[k-1].y + pts[k].y) / 2 }, poly)) hit = true;
        }
        if (hit) idx.add(i);
      });
      // 文字：取（含旋转后的）中心落在套索内
      const texts = curPage().texts;
      texts.forEach((t, i) => {
        const b = textBoxOf(t);
        if (pointInPolygon({ x: b.x + b.w / 2, y: b.y + b.h / 2 }, poly)) idx.add('t' + i);
      });
    }
    lassoPts = [];
    octx.clearRect(0, 0, overlay.width, overlay.height);
    selectedIdx = idx;
    if (idx.size === 0) { hideSelMenu(); hideSelBadge(); return; }
    drawSelection();
    showSelMenu();
  }
  // —— 选区变换（P1-B）：手柄常量按屏幕像素定义，绘制/命中时除以 zoom，保证各缩放级别一致 ——
  const SEL_HANDLE_SCREEN = 4;       // 手柄半边长
  const SEL_ROT_OFFSET_SCREEN = 26;  // 旋转手柄离选区框的距离
  const SEL_HIT_SCREEN = 9;          // 手柄命中容差
  const HANDLE_CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
                           n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };

  function boundsOfCorners(corners) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of corners) {
      minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x); maxY = Math.max(maxY, c.y);
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  function drawSelection() {
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (!selectedIdx.size) { hideSelBadge(); return; }
    if (selDrag) {
      // 拖动中：初始包围盒跟着当前变换移动/缩放/旋转，避免旋转时轴向包围盒越转越大
      const b = selDrag.box0;
      const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]]
        .map(([x, y]) => applySelectionTransformToPoint({ x, y }, selDrag.T));
      drawSelectionFrame(corners, false);
      hideSelBadge();
      return;
    }
    const box = selectionBounds();
    if (!box) { hideSelBadge(); return; }
    const corners = [{ x: box.x, y: box.y }, { x: box.x + box.w, y: box.y },
                     { x: box.x + box.w, y: box.y + box.h }, { x: box.x, y: box.y + box.h }];
    drawSelectionFrame(corners, currentTool === 'lasso');
    showSelBadge(box);
  }
  function drawSelectionFrame(corners, withHandles) {
    octx.save();
    octx.strokeStyle = '#8b5e3c';
    octx.lineWidth = 1.5 / zoom;
    octx.setLineDash([5 / zoom, 4 / zoom]);
    octx.fillStyle = 'rgba(139,94,60,.05)';
    octx.beginPath();
    octx.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < corners.length; i++) octx.lineTo(corners[i].x, corners[i].y);
    octx.closePath();
    octx.fill(); octx.stroke();
    octx.setLineDash([]);
    if (!withHandles) { octx.restore(); return; }
    const box = boundsOfCorners(corners);
    const hs = selectionHandlePoints(box);
    const half = SEL_HANDLE_SCREEN / zoom;
    const edgeMid = { x: box.x + box.w / 2, y: hs.rotAbove ? box.y : box.y + box.h };
    octx.lineWidth = 1 / zoom;
    octx.beginPath(); octx.moveTo(edgeMid.x, edgeMid.y); octx.lineTo(hs.rot.x, hs.rot.y); octx.stroke();
    octx.fillStyle = '#fff';
    for (const k of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
      octx.fillRect(hs[k].x - half, hs[k].y - half, half * 2, half * 2);
      octx.strokeRect(hs[k].x - half, hs[k].y - half, half * 2, half * 2);
    }
    octx.beginPath(); octx.arc(hs.rot.x, hs.rot.y, half + 1 / zoom, 0, Math.PI * 2);
    octx.fill(); octx.stroke();
    octx.fillStyle = '#8b5e3c';
    octx.beginPath(); octx.arc(hs.rot.x, hs.rot.y, 1.5 / zoom, 0, Math.PI * 2); octx.fill();
    octx.restore();
  }
  function selectionBounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, found = false;
    const ss = strokes();
    for (const i of selectedIdx) {
      if (typeof i === 'string') {
        const t = curPage().texts[+i.slice(1)]; if (!t) continue;
        const b = textBoxOf(t);
        for (const c of rotatedRectCorners(b.x, b.y, b.w, b.h, b.rot)) {
          minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
          maxX = Math.max(maxX, c.x); maxY = Math.max(maxY, c.y);
        }
        found = true;
      } else {
        const s = ss[i]; if (!s) continue;
        if (s.tool === 'eraser') continue;
        const hw = (s.tool === 'highlighter' ? s.size * 4 : s.size * 1.6) / 2;
        for (const p of s.points || []) {
          minX = Math.min(minX, p.x - hw); minY = Math.min(minY, p.y - hw);
          maxX = Math.max(maxX, p.x + hw); maxY = Math.max(maxY, p.y + hw);
          found = true;
        }
      }
    }
    if (!found) return null;
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  // 8 个缩放手柄 + 旋转手柄（默认在选区上方；贴近纸张顶边时改到下方，避免不可见）
  function selectionHandlePoints(box) {
    const pts = {
      nw: { x: box.x, y: box.y },
      n: { x: box.x + box.w / 2, y: box.y },
      ne: { x: box.x + box.w, y: box.y },
      e: { x: box.x + box.w, y: box.y + box.h / 2 },
      se: { x: box.x + box.w, y: box.y + box.h },
      s: { x: box.x + box.w / 2, y: box.y + box.h },
      sw: { x: box.x, y: box.y + box.h },
      w: { x: box.x, y: box.y + box.h / 2 },
    };
    const off = SEL_ROT_OFFSET_SCREEN / zoom;
    const above = box.y - off >= 1 / zoom;
    pts.rot = { x: box.x + box.w / 2, y: above ? box.y - off : box.y + box.h + off };
    pts.rotAbove = above;
    return pts;
  }
  function hitSelectionHandle(pt, box) {
    const tol = SEL_HIT_SCREEN / zoom;
    const hs = selectionHandlePoints(box);
    if (Math.hypot(pt.x - hs.rot.x, pt.y - hs.rot.y) <= tol + 2 / zoom) return 'rot';
    let best = null, bestD = Infinity;
    for (const k of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
      const dx = Math.abs(pt.x - hs[k].x), dy = Math.abs(pt.y - hs[k].y);
      if (dx <= tol && dy <= tol) {
        const d = Math.max(dx, dy);
        if (d < bestD) { bestD = d; best = k; }
      }
    }
    return best;
  }
  function pointInBox(pt, box) {
    return !!box && pt.x >= box.x && pt.x <= box.x + box.w && pt.y >= box.y && pt.y <= box.y + box.h;
  }

  // —— 变换数学：从手势开始时的快照计算，逐次覆盖而不是累积，避免误差累积 ——
  function applySelectionTransformToPoint(p, T) {
    let x = p.x, y = p.y;
    if (!T) return { x, y };
    if (T.kind === 'scale') {
      x = T.ax + (x - T.ax) * T.sx;
      y = T.ay + (y - T.ay) * T.sy;
    } else if (T.kind === 'rotate') {
      const dx = x - T.cx, dy = y - T.cy;
      const ca = Math.cos(T.rad), sa = Math.sin(T.rad);
      x = T.cx + dx * ca - dy * sa;
      y = T.cy + dx * sa + dy * ca;
    } else if (T.kind === 'move') {
      x += T.dx; y += T.dy;
    }
    return { x, y };
  }
  function captureSelectionGeometry() {
    const snap = { strokes: [], texts: [] };
    const ss = strokes(), tx = curPage().texts || [];
    for (const i of selectedIdx) {
      if (typeof i === 'number') {
        const s = ss[i]; if (!s || s.tool === 'eraser') continue;
        snap.strokes.push({ idx: i, size: Number(s.size) || 2, sizeRaw: s.size,
          points: (s.points || []).map(p => Object.assign({}, p)) });
      } else if (typeof i === 'string') {
        const ti = +i.slice(1); const t = tx[ti]; if (!t) continue;
        const b = textBoxOf(t);
        const hasRichW = isRichRecord(t) && t.rich.width != null && Number(t.rich.width) > 0;
        snap.texts.push({ idx: ti, x: b.x, y: b.y, size: b.size, rot: b.rot, w: b.w, h: b.h,
          xRaw: t.x, yRaw: t.y, sizeRaw: t.size,
          hasRichW: hasRichW, richW: hasRichW ? Number(t.rich.width) : 0,
          richWRaw: hasRichW ? t.rich.width : null,
          hasRot: Object.prototype.hasOwnProperty.call(t, 'rot'), rotRaw: t.rot });
      }
    }
    return snap;
  }
  function applySelectionSnapshot(drag, T) {
    const ss = strokes(), tx = curPage().texts || [];
    const f = T.kind === 'scale' ? Math.sqrt(Math.abs(T.sx * T.sy)) : 1;
    const rotAdd = T.kind === 'rotate' ? T.rad * 180 / Math.PI : 0;
    for (const it of drag.snap.strokes) {
      const s = ss[it.idx]; if (!s) continue;
      s.points = it.points.map(p => {
        const q = applySelectionTransformToPoint(p, T);
        return Object.assign({}, p, { x: q.x, y: q.y });
      });
      // 线宽按面积缩放因子的平方根调整，压感 p 与 tool/color 原样保留
      s.size = (T.kind === 'scale') ? clampNum(it.size * f, 0.2, 400) : it.sizeRaw;
    }
    for (const it of drag.snap.texts) {
      const t = tx[it.idx]; if (!t) continue;
      const c = applySelectionTransformToPoint({ x: it.x + it.w / 2, y: it.y + it.h / 2 }, T);
      const nw = it.w * f, nh = it.h * f;
      t.x = (c.x - nw / 2) + 'px';
      t.y = (c.y - nh / 2) + 'px';
      t.size = clampNum(it.size * f, 4, 400) + 'px';
      // P1-D：整块等比缩放时，富文本块的固定宽度也跟着缩放（行内字号是 em，跟随 size 自动缩放）
      if (it.hasRichW && t.rich) t.rich.width = clampNum(it.richW * f, 40, 40000);
      const rot = it.rot + rotAdd;
      if (it.hasRot || Math.abs(rot) > 1e-9) t.rot = Math.round(rot * 1000) / 1000;
      else delete t.rot;
    }
  }
  function restoreSelectionSnapshot(drag) {
    const ss = strokes(), tx = curPage().texts || [];
    for (const it of drag.snap.strokes) {
      const s = ss[it.idx]; if (!s) continue;
      s.points = it.points.map(p => Object.assign({}, p));
      s.size = it.sizeRaw;
    }
    for (const it of drag.snap.texts) {
      const t = tx[it.idx]; if (!t) continue;
      t.x = it.xRaw; t.y = it.yRaw; t.size = it.sizeRaw;
      if (isRichRecord(t)) {
        if (it.hasRichW) t.rich.width = it.richWRaw;
        else delete t.rich.width;
      }
      if (it.hasRot) t.rot = it.rotRaw; else delete t.rot;
    }
  }
  // 变换时同步更新文字 DOM（不重建元素，避免闪烁）
  function updateSelectedTextDom() {
    const layer = document.getElementById('text-layer');
    if (!layer) return;
    const tx = curPage().texts || [];
    for (const i of selectedIdx) {
      if (typeof i !== 'string') continue;
      const idx = +i.slice(1), el = layer.children[idx], t = tx[idx];
      if (!el || !t) continue;
      el.style.left = t.x; el.style.top = t.y; el.style.fontSize = t.size;
      // P1-D：富文本块若有固定宽度（对齐用），DOM 宽度同步；缩放时随 size 一起由快照缩放 width。
      const rw = (isRichRecord(t) && Number(t.rich.width) > 0) ? Number(t.rich.width) : 0;
      el.style.width = rw > 0 ? (rw + 'px') : '';
      el.classList.toggle('rt-wrap', rw > 0);
      const rot = Number(t.rot) || 0;
      el.style.transform = rot ? 'rotate(' + rot + 'deg)' : '';
    }
  }
  function beginSelectionTransform(e) {
    if (currentTool !== 'lasso' || selDrag || !selectedIdx.size) return false;
    const pt = pointFromEvent(e);
    const box = selectionBounds(); if (!box) return false;
    const handle = hitSelectionHandle(pt, box);
    let mode = '';
    if (handle === 'rot') mode = 'rotate';
    else if (handle) mode = 'scale';
    else if (pointInBox(pt, box)) mode = 'move';
    else return false;
    const drag = {
      mode, handle, pointerId: e.pointerId, start: pt,
      pointerType: e.pointerType || 'mouse',
      box0: { x: box.x, y: box.y, w: box.w, h: box.h },
      snap: captureSelectionGeometry(), T: { kind: 'identity' }, moved: false,
    };
    if (mode === 'scale') {
      const hs = selectionHandlePoints(box);
      const opp = { nw: 'se', n: 's', ne: 'sw', e: 'w', se: 'nw', s: 'n', sw: 'ne', w: 'e' }[handle];
      drag.anchor = { x: hs[opp].x, y: hs[opp].y };
      drag.startHandle = { x: hs[handle].x, y: hs[handle].y };
      drag.axes = { x: !(handle === 'n' || handle === 's'), y: !(handle === 'e' || handle === 'w') };
    } else if (mode === 'rotate') {
      drag.center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
      drag.startAngle = Math.atan2(pt.y - drag.center.y, pt.x - drag.center.x);
    }
    selDrag = drag;
    hideSelMenu();
    try { board.setPointerCapture(e.pointerId); } catch (err) {}
    board.style.cursor = mode === 'move' ? 'move'
      : (mode === 'rotate' ? 'grabbing' : (HANDLE_CURSORS[handle] || 'crosshair'));
    return true;
  }
  function updateSelectionTransform(e) {
    const d = selDrag; if (!d) return;
    const pt = pointFromEvent(e);
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
    let T;
    if (d.mode === 'move') {
      T = { kind: 'move', dx: pt.x - d.start.x, dy: pt.y - d.start.y };
    } else if (d.mode === 'scale') {
      // 用“相对拖拽量”而不是指针绝对坐标：抓到手柄边缘时不会在按下瞬间跳变
      let sx = 1, sy = 1;
      if (d.axes.x) {
        const den = d.startHandle.x - d.anchor.x;
        if (Math.abs(den) > 1e-6) sx = 1 + (pt.x - d.start.x) / den;
      }
      if (d.axes.y) {
        const den = d.startHandle.y - d.anchor.y;
        if (Math.abs(den) > 1e-6) sy = 1 + (pt.y - d.start.y) / den;
      }
      T = { kind: 'scale', ax: d.anchor.x, ay: d.anchor.y,
            sx: clampNum(sx, 0.05, 100), sy: clampNum(sy, 0.05, 100) };
    } else {
      T = { kind: 'rotate', cx: d.center.x, cy: d.center.y,
            rad: Math.atan2(pt.y - d.center.y, pt.x - d.center.x) - d.startAngle };
    }
    d.T = T;
    if (T.kind === 'identity') { drawSelection(); return; }
    d.moved = true;
    applySelectionSnapshot(d, T);
    redraw();
    updateSelectedTextDom();
    // 选区被拖/缩/转到纸外：自动延伸（只向右/下）；resize 会保留当前变换状态并重绘选区框。
    if (autoExtend) {
      const sb = selectionBounds();
      if (sb) autoExtendForRect(sb.x + sb.w, sb.y + sb.h);
    }
    drawSelection();
  }
  function endSelectionTransform() {
    const d = selDrag; if (!d) return;
    selDrag = null;
    try { board.releasePointerCapture(d.pointerId); } catch (err) {}
    redraw();
    renderTexts();
    if (d.moved && autoExtend) extendPageForContent(curPage());
    if (d.moved) savePages();
    drawSelection();
    repositionSelectionUI();
    board.style.cursor = currentTool === 'lasso' ? 'cell' : (currentTool === 'text' ? 'text' : 'crosshair');
  }
  function cancelSelectionTransform() {
    const d = selDrag; if (!d) return;
    selDrag = null;
    try { board.releasePointerCapture(d.pointerId); } catch (err) {}
    restoreSelectionSnapshot(d);
    redraw();
    renderTexts();
    drawSelection();
    repositionSelectionUI();
  }
  function updateSelectionHoverCursor(e) {
    let cur = currentTool === 'text' ? 'text' : (currentTool === 'lasso' ? 'cell' : 'crosshair');
    if (currentTool === 'lasso' && selectedIdx.size && !selDrag) {
      const box = selectionBounds();
      if (box) {
        const pt = pointFromEvent(e);
        const h = hitSelectionHandle(pt, box);
        if (h === 'rot') cur = 'grab';
        else if (h) cur = HANDLE_CURSORS[h] || 'cell';
        else if (pointInBox(pt, box)) cur = 'move';
      }
    }
    board.style.cursor = cur;
  }
  function hideSelMenu() { const m = document.getElementById('sel-menu'); if (m) m.classList.add('hidden'); }
  function hideSelBadge() { const b = document.getElementById('sel-badge'); if (b) b.classList.add('hidden'); }
  function showSelBadge(box) {
    const b = document.getElementById('sel-badge');
    if (!b) return;
    b.textContent = '已选 ' + selectedIdx.size + ' 项 · 拖动框移动 / 角点缩放 / 圆点旋转';
    b.classList.remove('hidden');
    const pr = paperWrap.getBoundingClientRect();
    b.style.left = Math.max(8, pr.left + box.x * zoom) + 'px';
    b.style.top = Math.max(8, pr.top + box.y * zoom - SEL_ROT_OFFSET_SCREEN - 30) + 'px';
  }
  const AI_ACTIONS = [
    { id: 'recognize', label: '识别内容' },
    { id: 'explain', label: '解释 / 讲解' },
    { id: 'translate', label: '英语联想' },
    { id: 'function', label: '画函数' },
  ];
  // P1-B：把选中的手写内容转成可编辑内容（仍走 /api/think，结果以按钮形式提供“插入”）
  const CONVERT_ACTIONS = [
    { id: 'to_text', label: '转为文字', title: 'AI 识别手写内容，插入为可编辑文字块（保留原笔迹）' },
    { id: 'to_formula', label: '转为公式', title: 'AI 识别为 LaTeX，插入为可编辑的公式卡片（保留原笔迹）' },
  ];
  // 滚动/缩放后重定位选区菜单与徽标
  function repositionSelectionUI() {
    if (!selectedIdx.size) return;
    const box = selectionBounds();
    if (box) showSelBadge(box);
    const m = document.getElementById('sel-menu');
    if (m && !m.classList.contains('hidden') && box) {
      const pr = paperWrap.getBoundingClientRect();
      const mw = m.offsetWidth || 190, mh = m.offsetHeight || 300;
      m.style.left = Math.max(8, Math.min(pr.left + (box.x + box.w) * zoom + 12, window.innerWidth - mw - 8)) + 'px';
      m.style.top = Math.max(8, Math.min(pr.top + box.y * zoom, window.innerHeight - mh - 8)) + 'px';
    }
  }
  window.addEventListener('scroll', repositionSelectionUI, true);
  window.addEventListener('resize', repositionSelectionUI);
  function showSelMenu() {
    const m = document.getElementById('sel-menu');
    if (!m) return;
    m.innerHTML = '';
    const title = document.createElement('div');
    title.className = 'sel-menu-title'; title.textContent = '对选中的 ' + selectedIdx.size + ' 项执行：';
    m.appendChild(title);
    const addAction = a => {
      const btn = document.createElement('button');
      btn.textContent = a.label;
      if (a.title) btn.title = a.title;
      btn.onclick = async () => {
        hideSelMenu();
        await askAI('', true, a.id);   // 用选区图像
      };
      m.appendChild(btn);
    };
    AI_ACTIONS.forEach(addAction);
    const sep = document.createElement('div');
    sep.className = 'sel-menu-label'; sep.textContent = '转为可编辑内容';
    m.appendChild(sep);
    CONVERT_ACTIONS.forEach(addAction);
    const close = document.createElement('button');
    close.textContent = '取消选择';
    close.className = 'sel-menu-close';
    close.onclick = () => clearSelection();
    m.appendChild(close);
    m.classList.remove('hidden');
    const box = selectionBounds();
    const pr = paperWrap.getBoundingClientRect();
    const mw = m.offsetWidth || 190, mh = m.offsetHeight || 300;
    const x = box ? Math.min(pr.left + (box.x + box.w) * zoom + 12, window.innerWidth - mw - 8) : pr.left + 40;
    const y = box ? Math.min(pr.top + box.y * zoom, window.innerHeight - mh - 8) : pr.top + 40;
    m.style.left = Math.max(8, x) + 'px';
    m.style.top = Math.max(8, y) + 'px';
  }
  board.addEventListener('pointerup', e => { if (lassoing && e.pointerId === lassoPointerId) finishLasso(); });
  board.addEventListener('pointercancel', e => {
    if (lassoing && e.pointerId === lassoPointerId) cancelLassoInProgress();
  });
  board.addEventListener('pointerup', e => {
    if (!selDrag || e.pointerId !== selDrag.pointerId) return;
    updateSelectionTransform(e);
    endSelectionTransform();
  });
  board.addEventListener('pointercancel', e => {
    if (selDrag && e.pointerId === selDrag.pointerId) cancelSelectionTransform();
  });

  // ---------- 文字工具 ----------
  // P1-D：当前正在编辑的文字块、最近一次选区（工具栏失焦后恢复用）、状态刷新节流
  let activeTxtEl = null, savedTxtEl = null, savedTxtRange = null;
  let rtPopMode = '', rtStateRaf = 0;

  function textRecordOfEl(el) {
    if (!el || !el._inkRec) return null;
    const arr = curPage().texts || [];
    return arr.indexOf(el._inkRec) >= 0 ? el._inkRec : null;
  }
  // 把 contentEditable DOM 同步回记录：text 永远保存纯文本；有格式时 rich.html 存白名单 HTML。
  // 只有 DOM 里真的出现格式标签/样式时才把旧纯文本块升级为富文本块；纯文本块保持旧路径。
  function syncTextFromDom(el, rec) {
    const base = parseFloat(rec.size) || 20;
    const html = sanitizeRichHtml(el.innerHTML, base);
    rec.text = domPlainText(el);
    const domRich = !!el.querySelector('b,strong,i,em,u,span,font,ul,ol,li,div,p,a') || /\bstyle\s*=/.test(html);
    if (rec.rich || domRich) {
      const width = (rec.rich && Number(rec.rich.width) > 0) ? Number(rec.rich.width) : 0;
      rec.rich = { v: RT_VERSION, html: html };
      if (width) rec.rich.width = width;
    }
  }
  function applyRichTextStyle(el, rec) {
    if (!isRichRecord(rec)) {
      el.classList.remove('rt-rich', 'rt-wrap');
      el.style.width = '';
      return;
    }
    el.classList.add('rt-rich');
    const w = Number(rec.rich.width) > 0 ? Number(rec.rich.width) : 0;
    el.style.width = w > 0 ? w + 'px' : '';
    el.classList.toggle('rt-wrap', w > 0);
  }
  function commitTextEl(el, rec) {
    const arr = curPage().texts || [];
    const at = arr.indexOf(rec);
    if (at < 0) return false;
    syncTextFromDom(el, rec);
    if (!String(rec.text || '').trim()) {
      // 空文字块不留在页面上（旧版会残留空记录）；删除后重建 DOM，保证索引与选区一致。
      arr.splice(at, 1);
      if (activeTxtEl === el) activeTxtEl = null;
      if (savedTxtEl === el) { savedTxtEl = null; savedTxtRange = null; }
      clearSelection();
      savePages();
      renderTexts();
      updateRichToolbar();
      return true;
    }
    autoExtendForTextRecord(rec, el);
    savePages();
    updateRichToolbar();
    return false;
  }
  function flushActiveTextEditor() {
    const el = activeTxtEl;
    if (!el || !el.isConnected) return;
    const rec = textRecordOfEl(el);
    if (rec) commitTextEl(el, rec);
  }
  // —— 粘贴/拖放：文字块内只接受纯文本，绝不插入外部 HTML（避免脚本/事件属性/外链图片） ——
  function insertPlainTextAtCaret(text) {
    let ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
    if (ok) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    r.deleteContents();
    const node = document.createTextNode(text);
    r.insertNode(node);
    r.setStartAfter(node);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  function onTextPaste(e) {
    const el = e.target && e.target.closest ? e.target.closest('.txt') : null;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const cd = e.clipboardData;
    let text = cd ? (cd.getData('text/plain') || '') : '';
    text = String(text).replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
    if (!text) return;
    if (text.length > 100000) text = text.slice(0, 100000);
    insertPlainTextAtCaret(text);
  }
  function onTextDrop(e) {
    const el = e.target && e.target.closest ? e.target.closest('.txt') : null;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const dt = e.dataTransfer;
    if (!dt) return;
    if (dt.files && dt.files.length) return;   // 文字块里不接收文件（图片请拖到空白纸张上）
    let text = dt.getData('text/plain') || '';
    if (!text) return;
    insertPlainTextAtCaret(String(text).replace(/\r\n?/g, '\n'));
  }
  // 文字块事件绑定（新建块与 renderTexts 共用）
  function bindTextEl(el, rec, idx) {
    el._inkRec = rec;
    el.dataset.tx = String(idx);
    el.addEventListener('focus', () => {
      if (activeTxtEl !== el && savedTxtEl !== el) { savedTxtEl = el; savedTxtRange = null; }
      activeTxtEl = el;
      updateRichToolbar();
    });
    el.addEventListener('input', ev => {
      syncTextFromDom(el, rec);
      autoExtendForTextRecord(rec, el);   // 打字撑出纸张时自动向右/下延伸
      updateRichToolbar();
      // 输入 [[ 触发页面链接选择器；输入法组合 / 组合写入的输入事件期间不触发。
      if (!rtComposing && !(ev && (ev.isComposing || ev.inputType === 'insertCompositionText' || ev.inputType === 'insertFromComposition'))) {
        maybeOpenPageLinkPickerFromTrigger(el);
      }
    });
    el.addEventListener('keyup', () => { saveTextRange(); scheduleRichToolbarState(); });
    el.addEventListener('mouseup', () => { saveTextRange(); scheduleRichToolbarState(); });
    el.addEventListener('keydown', ev => {
      // 中文输入法组合期间（isComposing / keyCode 229）的 Enter、Esc 属于输入法，不能当成“提交/结束编辑”。
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); el.blur(); return; }
      // 旧的纯文本块保留“Enter 提交”的习惯；富文本块/列表里 Enter 换行（列表里自动新建列表项）。
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey &&
          !isRichRecord(rec) && !el.querySelector('ul,ol,li,div,p')) {
        ev.preventDefault();
        el.blur();
      }
    });
    el.addEventListener('blur', () => {
      commitTextEl(el, rec);
      // 点击工具栏里的颜色选择器等控件时焦点会短暂离开文字块；只要焦点还在工具栏里就不隐藏。
      setTimeout(() => {
        if (activeTxtEl === el && !el.isConnected) {
          activeTxtEl = null; savedTxtEl = null; savedTxtRange = null;
        }
        const ae = document.activeElement;
        const inToolbar = !!(ae && ae.closest && ae.closest('#rich-toolbar'));
        if (!inToolbar && ae !== el && !(ae && ae.classList && ae.classList.contains('txt'))) {
          if (activeTxtEl === el) activeTxtEl = null;
          if (savedTxtEl === el) { savedTxtEl = null; savedTxtRange = null; }
        }
        updateRichToolbar();
      }, 0);
    });
    el.addEventListener('paste', onTextPaste);
    el.addEventListener('drop', onTextDrop);
  }
  function saveTextRange() {
    const el = activeTxtEl;
    if (!el || !el.isConnected) return;
    const sel = window.getSelection();
    if (selectionInside(el, sel)) {
      savedTxtEl = el;
      try { savedTxtRange = sel.getRangeAt(0).cloneRange(); } catch (e) {}
    }
  }
  function selectionInside(el, sel) {
    if (!el || !sel || !sel.rangeCount) return false;
    const n = sel.anchorNode;
    return !!(n && (n === el || el.contains(n)));
  }
  function restoreTextRange(el) {
    const sel = window.getSelection();
    if (!el || !sel) return false;
    try {
      if (savedTxtEl === el && savedTxtRange &&
          el.contains(savedTxtRange.startContainer) && el.contains(savedTxtRange.endContainer)) {
        sel.removeAllRanges();
        sel.addRange(savedTxtRange);
        return true;
      }
    } catch (e) {}
    return false;
  }
  function collapseToEnd(el) {
    try {
      const sel = window.getSelection();
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
    } catch (e) {}
  }
  // 在“当前选中文字”上执行；若光标折叠（没有选区），则临时全选整块来应用（=作用于整块）。
  function runRichOnSelection(el, fn) {
    const sel = window.getSelection();
    if (!selectionInside(el, sel)) restoreTextRange(el);
    let caret = null;
    let inside = selectionInside(el, window.getSelection());
    if (inside) {
      const s = window.getSelection();
      if (s.isCollapsed) {
        caret = s.getRangeAt(0).cloneRange();
        const all = document.createRange();
        all.selectNodeContents(el);
        s.removeAllRanges();
        s.addRange(all);
      }
    } else {
      const s = window.getSelection();
      const all = document.createRange();
      all.selectNodeContents(el);
      s.removeAllRanges();
      s.addRange(all);
    }
    let ok = false;
    try { ok = fn(); } catch (e) { ok = false; }
    try {
      const s = window.getSelection();
      if (caret) {
        if (el.contains(caret.startContainer)) {
          s.removeAllRanges();
          s.addRange(caret);
        } else {
          collapseToEnd(el);
        }
      } else if (!inside && s && s.rangeCount && s.getRangeAt(0).startContainer === el) {
        collapseToEnd(el);
      }
    } catch (e2) {
      collapseToEnd(el);
    }
    return ok;
  }
  // 居中/右对齐必须给文字块一个容器宽度，否则“居中”在收缩到内容宽度的块上不可见。
  function ensureRichAlignWidth(el, rec) {
    if (!isRichRecord(rec) || Number(rec.rich.width) > 0) return;
    const b = textBoxOf(rec);
    const x = parseFloat(rec.x) || 0;
    const maxAvail = Math.max(200, pageWidth(curPage()) - x - 16);
    const want = Math.min(Math.max(320, Math.round(b.w + 160)), maxAvail);
    rec.rich.width = want;
    el.style.width = want + 'px';
    el.classList.add('rt-wrap');
  }
  function richClearSelection(el) {
    // 只执行浏览器 removeFormat：清除选中文字的行内格式（加粗/斜体/下划线/颜色/字体/行内字号）。
    // 不再额外运行 justifyLeft / 列表 toggle：那会把列表项拆成普通段落（选区内列表被关掉），
    // 属于破坏性副作用。注意 Chrome 的 removeFormat 自己仍会复位段落 text-align（工具栏提示已说明），
    // 列表结构会保留。
    document.execCommand('removeFormat', false);
    return true;
  }
  function richTarget() {
    let el = activeTxtEl && activeTxtEl.isConnected ? activeTxtEl : null;
    if (!el && savedTxtEl && savedTxtEl.isConnected) el = savedTxtEl;
    if (!el) return null;
    const rec = textRecordOfEl(el);
    if (!rec) return null;
    return { el: el, rec: rec };
  }
  function withRichEditor(fn) {
    const t = richTarget();
    if (!t) return false;
    const el = t.el, rec = t.rec;
    activeTxtEl = el; savedTxtEl = el;
    if (document.activeElement !== el) {
      try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    }
    if (!selectionInside(el, window.getSelection())) restoreTextRange(el);
    // preferCSS 输出便于白名单清洗；不支持时静默退回浏览器默认格式标签
    try { document.execCommand('styleWithCSS', false, true); } catch (e) {}
    let preRange = null;
    try {
      const s0 = window.getSelection();
      if (s0 && s0.rangeCount && selectionInside(el, s0)) preRange = s0.getRangeAt(0).cloneRange();
    } catch (e0) {}
    const ok = fn(el, rec, window.getSelection());
    // Chrome 的 removeFormat 有个怪行为：若选区从文字块开头移除格式，它会把焦点丢给页面上
    // 另一个 contenteditable（实测会跳到别的文字块），选区也被清掉。格式命令期间用户正在编辑
    // 当前块，所以浏览器把焦点挪走时要把焦点/选区找回来，否则“清除格式”后无法继续输入。
    if (document.activeElement !== el || activeTxtEl !== el) {
      activeTxtEl = el; savedTxtEl = el;
      try { el.focus({ preventScroll: true }); } catch (e1) { try { el.focus(); } catch (e2) {} }
      try {
        const s1 = window.getSelection();
        if (preRange && el.contains(preRange.startContainer) && el.contains(preRange.endContainer)) {
          s1.removeAllRanges(); s1.addRange(preRange);
        } else {
          collapseToEnd(el);
        }
      } catch (e3) {}
    }
    saveTextRange();
    applyRichTextStyle(el, rec);
    savePages();
    updateRichToolbar();
    return ok;
  }
  // cmd: bold/italic/underline/ul/ol/alignLeft/alignCenter/alignRight/color/font/clear
  function richApplyCommand(cmd, value) {
    return withRichEditor((el, rec, sel) => {
      const ok = runRichOnSelection(el, () => {
        if (cmd === 'bold' || cmd === 'italic' || cmd === 'underline') return document.execCommand(cmd, false);
        if (cmd === 'ul') return document.execCommand('insertUnorderedList', false);
        if (cmd === 'ol') return document.execCommand('insertOrderedList', false);
        if (cmd === 'alignLeft') return document.execCommand('justifyLeft', false);
        if (cmd === 'alignCenter') return document.execCommand('justifyCenter', false);
        if (cmd === 'alignRight') return document.execCommand('justifyRight', false);
        if (cmd === 'color') return document.execCommand('foreColor', false, rtValidColor(value) || rec.color || '#1f2937');
        if (cmd === 'font') return document.execCommand('fontName', false, value);
        if (cmd === 'clear') return richClearSelection(el);
        return false;
      });
      syncTextFromDom(el, rec);
      if ((cmd === 'alignCenter' || cmd === 'alignRight') && isRichRecord(rec)) ensureRichAlignWidth(el, rec);
      return ok;
    });
  }
  function richApplySize(px) {
    return withRichEditor((el, rec) => {
      const size = clampNum(Math.round(Number(px) || 20), 8, 200);
      rec.size = size + 'px';
      el.style.fontSize = rec.size;
      return true;
    });
  }
  // —— 工具栏显示/定位/状态 ——
  function updateRichToolbar() {
    const tb = document.getElementById('rich-toolbar');
    if (!tb) return;
    const el = activeTxtEl && activeTxtEl.isConnected ? activeTxtEl : null;
    if (!activeTxtEl && savedTxtEl && !savedTxtEl.isConnected) { savedTxtEl = null; savedTxtRange = null; }
    const show = !!el || currentTool === 'text';
    if (!show) { tb.classList.add('hidden'); hideRichPop(); return; }
    tb.classList.remove('hidden');
    const enabled = !!(el && textRecordOfEl(el));
    tb.classList.toggle('rt-disabled', !enabled);
    tb.querySelectorAll('[data-rich-cmd], #rt-font-btn, #rt-size-btn, #rt-color, #rt-link-btn, #rt-page-link-btn').forEach(b => { b.disabled = !enabled; });
    const done = document.getElementById('rt-done');
    if (done) done.disabled = !enabled;
    const hint = document.getElementById('rt-hint');
    if (hint) hint.textContent = enabled
      ? 'Enter 换行 · Esc / 完成 结束编辑 · Ctrl+K 链接 · 输入 [[ 内链 · Ctrl+单击打开链接 · 字号作用于整个文字块'
      : (currentTool === 'text' ? '点击纸张创建文字，或单击已有文字块后设置格式' : '单击文字块开始编辑');
    positionRichToolbar(el);
    updateRichToolbarState();
  }
  function positionRichToolbar(el) {
    const tb = document.getElementById('rich-toolbar');
    if (!tb || tb.classList.contains('hidden')) return;
    const th = tb.offsetHeight || 48, tw = tb.offsetWidth || 560;
    let left, top;
    if (el && el.isConnected) {
      const r = el.getBoundingClientRect();
      left = r.left;
      top = r.top - th - 10;
      if (top < 8) top = r.bottom + 10;
    } else {
      const pr = paperWrap.getBoundingClientRect();
      left = pr.left + 12;
      top = pr.top - th - 10;
      if (top < 8) top = Math.min(window.innerHeight - th - 8, pr.top + 12);
    }
    left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - th - 8));
    tb.style.left = Math.round(left) + 'px';
    tb.style.top = Math.round(top) + 'px';
  }
  function rtColorToHex(v) {
    const s = String(v == null ? '' : v).trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(s)) return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
    const m = s.match(/^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)/i);
    if (m) {
      const h = n => ('0' + Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16)).slice(-2);
      return ('#' + h(m[1]) + h(m[2]) + h(m[3])).toLowerCase();
    }
    return '';
  }
  function rtSelectionCss(el) {
    const out = { color: '', font: '' };
    try {
      if (selectionInside(el, window.getSelection())) {
        const sel = window.getSelection();
        let node = sel.anchorNode;
        if (node && node.nodeType === 3) node = node.parentElement;
        if (!node || !el.contains(node)) node = el;
        const cs = window.getComputedStyle(node);
        out.color = rtColorToHex(cs.color);
        out.font = rtNormalizeFont(cs.fontFamily);
      }
    } catch (e) {}
    return out;
  }
  function updateRichToolbarState() {
    const tb = document.getElementById('rich-toolbar');
    if (!tb) return;
    tb.querySelectorAll('[data-rich-cmd]').forEach(b => b.classList.remove('active'));
    const el = activeTxtEl && activeTxtEl.isConnected ? activeTxtEl : null;
    const rec = el ? textRecordOfEl(el) : null;
    const fontBtn = document.getElementById('rt-font-btn');
    const sizeBtn = document.getElementById('rt-size-btn');
    const colorInput = document.getElementById('rt-color');
    if (!el || !rec) {
      if (fontBtn) fontBtn.textContent = '字体';
      if (sizeBtn) sizeBtn.textContent = '字号';
      return;
    }
    const setActive = (cmd, on) => {
      const b = tb.querySelector('[data-rich-cmd="' + cmd + '"]');
      if (b) b.classList.toggle('active', !!on);
    };
    const q = cmd => { try { return document.queryCommandState(cmd); } catch (e) { return false; } };
    setActive('bold', q('bold'));
    setActive('italic', q('italic'));
    setActive('underline', q('underline'));
    setActive('alignLeft', q('justifyLeft'));
    setActive('alignCenter', q('justifyCenter'));
    setActive('alignRight', q('justifyRight'));
    setActive('ul', q('insertUnorderedList'));
    setActive('ol', q('insertOrderedList'));
    let anchor = null;
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && selectionInside(el, sel)) anchor = rtAnchorForRange(el, sel.getRangeAt(0));
    } catch (e) { anchor = null; }
    const linkBtn = document.getElementById('rt-link-btn');
    const pageLinkBtn = document.getElementById('rt-page-link-btn');
    const anchorHref = anchor ? safeRichHref(anchor.getAttribute('href')) : '';
    const anchorInternal = isInternalLinkHref(anchorHref);
    if (linkBtn) linkBtn.classList.toggle('rt-link-active', !!anchor && !anchorInternal);
    if (pageLinkBtn) pageLinkBtn.classList.toggle('rt-link-active', anchorInternal);
    if (sizeBtn) sizeBtn.textContent = '字号 ' + Math.round(parseFloat(rec.size) || 20);
    const css = rtSelectionCss(el);
    if (fontBtn) fontBtn.textContent = css.font ? ((RT_FONT_CHOICES.find(x => x.value === css.font) || { label: css.font }).label) : '字体';
    if (colorInput) colorInput.value = css.color || rtColorToHex(rec.color) || '#1f2937';
  }
  function scheduleRichToolbarState() {
    if (rtStateRaf) return;
    rtStateRaf = requestAnimationFrame(() => {
      rtStateRaf = 0;
      const tb = document.getElementById('rich-toolbar');
      if (tb && !tb.classList.contains('hidden')) updateRichToolbarState();
    });
  }
  function hideRichPop() {
    const pop = document.getElementById('rt-pop');
    if (pop) { pop.classList.add('hidden'); pop.innerHTML = ''; }
    rtPopMode = '';
  }
  function openRichPop(mode, anchor) {
    const pop = document.getElementById('rt-pop');
    if (!pop || !anchor) return;
    if (!pop.classList.contains('hidden') && rtPopMode === mode) { hideRichPop(); return; }
    pop.innerHTML = '';
    rtPopMode = mode;
    const rec = activeTxtEl ? textRecordOfEl(activeTxtEl) : null;
    const title = document.createElement('div');
    title.className = 'rt-pop-title';
    title.textContent = mode === 'font' ? '字体（作用于选中文字或整块）' : '字号（整个文字块）';
    pop.appendChild(title);
    const addItem = (label, active, onPick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rt-pop-item' + (active ? ' active' : '');
      const sp = document.createElement('span'); sp.textContent = label;
      b.appendChild(sp);
      if (active) { const c = document.createElement('span'); c.className = 'rt-pop-check'; c.textContent = '✓'; b.appendChild(c); }
      b.addEventListener('mousedown', e => e.preventDefault());
      b.addEventListener('click', ev => { ev.preventDefault(); hideRichPop(); onPick(); });
      pop.appendChild(b);
    };
    if (mode === 'font') {
      const cur = activeTxtEl ? rtSelectionCss(activeTxtEl).font : '';
      RT_FONT_CHOICES.forEach(ch => addItem(ch.label, cur === ch.value, () => richApplyCommand('font', ch.value)));
    } else {
      const cur = rec ? Math.round(parseFloat(rec.size) || 20) : 0;
      RT_SIZE_PRESETS.forEach(px => addItem(px + ' px', cur === px, () => richApplySize(px)));
    }
    pop.classList.remove('hidden');
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth || 150, ph = pop.offsetHeight || 220;
    pop.style.left = Math.round(Math.max(8, Math.min(r.left, window.innerWidth - pw - 8))) + 'px';
    pop.style.top = Math.round(Math.max(8, Math.min(r.bottom + 6, window.innerHeight - ph - 8))) + 'px';
  }
  function completeTextEdit() {
    hideRichPop();
    const el = activeTxtEl && activeTxtEl.isConnected ? activeTxtEl : (savedTxtEl && savedTxtEl.isConnected ? savedTxtEl : null);
    if (el) { try { el.blur(); } catch (e) {} }
  }
  function initRichToolbar() {
    const tb = document.getElementById('rich-toolbar');
    if (!tb) return;
    // 按钮 mousedown 不抢焦点，保证正文选区不丢；原生 select/颜色输入仍可用。
    tb.addEventListener('mousedown', e => {
      if (e.target && e.target.closest && e.target.closest('button')) e.preventDefault();
    });
    tb.querySelectorAll('[data-rich-cmd]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        const cmd = btn.dataset.richCmd;
        hideRichPop();
        richApplyCommand(cmd);
      });
    });
    const color = document.getElementById('rt-color');
    if (color) color.addEventListener('change', () => { richApplyCommand('color', color.value); });
    const fontBtn = document.getElementById('rt-font-btn');
    if (fontBtn) fontBtn.addEventListener('click', e => { e.preventDefault(); openRichPop('font', fontBtn); });
    const sizeBtn = document.getElementById('rt-size-btn');
    if (sizeBtn) sizeBtn.addEventListener('click', e => { e.preventDefault(); openRichPop('size', sizeBtn); });
    const done = document.getElementById('rt-done');
    if (done) done.addEventListener('click', e => { e.preventDefault(); completeTextEdit(); });
    document.addEventListener('pointerdown', e => {
      const t = e.target;
      const pop = document.getElementById('rt-pop');
      if (pop && !pop.classList.contains('hidden') &&
          !(t && t.closest && (t.closest('#rt-pop') || t.closest('#rt-font-btn') || t.closest('#rt-size-btn')))) {
        hideRichPop();
      }
      // 点了文字块/工具栏以外的地方：等焦点落定后再决定是否结束编辑状态
      if (t && t.closest && (t.closest('.txt') || t.closest('#rich-toolbar'))) return;
      if (!activeTxtEl) return;
      setTimeout(() => {
        const ae = document.activeElement;
        if (!(ae && ae.classList && ae.classList.contains('txt'))) {
          activeTxtEl = null; savedTxtEl = null; savedTxtRange = null;
          hideRichPop();
          updateRichToolbar();
        }
      }, 0);
    }, true);
    document.addEventListener('selectionchange', () => {
      if (!activeTxtEl || !activeTxtEl.isConnected) return;
      const sel = window.getSelection();
      if (selectionInside(activeTxtEl, sel)) {
        savedTxtEl = activeTxtEl;
        try { savedTxtRange = sel.getRangeAt(0).cloneRange(); } catch (e) {}
      }
      scheduleRichToolbarState();
    });
    const reposition = () => {
      const t = document.getElementById('rich-toolbar');
      if (!t || t.classList.contains('hidden')) return;
      positionRichToolbar(activeTxtEl && activeTxtEl.isConnected ? activeTxtEl : null);
    };
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
  }
  initRichToolbar();

  // ================= P1-G 链接：外部超链接 / 页面内链 / 反向链接 =================
  // 编辑上下文：打开链接对话框 / 页面选择器时先捕获（焦点离开文字块后仍能恢复到原选区）。
  let rtLinkCtx = null;
  let pageLinkCtx = null, pageLinkItems = [], pageLinkIndex = -1;
  let rtComposing = false;

  function findPageIndexById(id) {
    if (!id) return -1;
    for (let i = 0; i < pages.length; i++) if (pages[i] && pages[i].id === id) return i;
    return -1;
  }
  function rtIsBrokenInternalHref(href) {
    const id = pageIdFromHref(href);
    return !!id && findPageIndexById(id) < 0;
  }
  function rtPageHtmlTitle(gi) {
    const pg = pages[gi];
    if (!pg) return '';
    return String(pg.title || '').trim() || pageTitle(gi);
  }

  // 从富文本 HTML 中提取所有链接（sanitize 后再解析，磁盘里异常的属性不会进入搜索/上下文）。
  function richLinkEntriesFromHtml(html) {
    const tpl = document.createElement('template');
    // <template> 内容是惰性的（不执行脚本、不加载图片）；这里只读链接，href 还会再过一遍
    // safeRichHref，所以不需要为搜索/AI 重复完整清洗，避免每页每次搜索都做一遍重建。
    tpl.innerHTML = String(html == null ? '' : html).slice(0, RT_HTML_MAX);
    const out = [];
    tpl.content.querySelectorAll('a[href]').forEach(a => {
      const href = safeRichHref(a.getAttribute('href'));
      if (!href) return;
      out.push({ href: href, label: String(a.textContent || '').replace(/\s+/g, ' ').trim(),
        auto: a.getAttribute(RT_LINK_ATTR) === '1' });
    });
    return out;
  }
  function rtContextSnippet(plain, needle) {
    const s = String(plain || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const n = String(needle || '').replace(/\s+/g, ' ').trim();
    const idx = n ? s.indexOf(n) : -1;
    if (idx < 0) return s.length > 90 ? s.slice(0, 90) + '…' : s;
    const start = Math.max(0, idx - 30);
    const end = Math.min(s.length, idx + Math.max(n.length, 1) + 50);
    return (start > 0 ? '…' : '') + s.slice(start, end) + (end < s.length ? '…' : '');
  }
  // 页面内所有链接的清单（外部链接 / 内链；内链在这里解析当前目标标题与路径，供搜索、AI、反向链接共用）。
  function pageLinkEntries(pg, infoArg) {
    const out = [];
    if (!pg) return out;
    const info = infoArg || allSectionInfo();
    for (const t of (pg.texts || [])) {
      if (!isRichRecord(t)) continue;
      const plain = textRecordPlain(t) || '';
      const entries = richLinkEntriesFromHtml(t.rich.html);
      for (const e of entries) {
        const item = { kind: 'external', href: e.href, label: e.label, auto: !!e.auto,
          targetId: '', targetTitle: '', targetGi: -1, notebook: '', section: '', nbId: '', missing: false,
          snippet: rtContextSnippet(plain, e.label) };
        if (isInternalLinkHref(e.href)) {
          item.kind = 'page';
          const id = pageIdFromHref(e.href);
          item.targetId = id;
          const gi = findPageIndexById(id);
          if (gi >= 0) {
            item.targetGi = gi;
            const targetPg = pages[gi];
            item.targetTitle = rtPageHtmlTitle(gi);
            if (item.auto) item.label = item.targetTitle;
            const si = info.get(targetPg.sectionId);
            if (si) {
              item.nbId = si.nb.id;
              item.notebook = si.nb.name;
              item.section = si.path.join(' › ');
            }
            item.snippet = rtContextSnippet(plain, item.label || item.targetTitle);
          } else {
            item.missing = true;
          }
        }
        out.push(item);
      }
    }
    return out;
  }
  // 自动标签：目标页面改名后，把 data-inkpad-auto="1" 的内链文字同步成新标题。
  function normalizeAutoLinkLabels(html, onlyTargetId) {
    const tpl = document.createElement('template');
    tpl.innerHTML = String(html == null ? '' : html);
    let changed = false;
    tpl.content.querySelectorAll('a[' + RT_LINK_ATTR + '="1"]').forEach(a => {
      const id = pageIdFromHref(a.getAttribute('href'));
      if (!id || (onlyTargetId && id !== onlyTargetId)) return;
      const gi = findPageIndexById(id);
      if (gi < 0) return;
      const title = rtPageHtmlTitle(gi);
      if ((a.textContent || '') !== title) { a.textContent = title; changed = true; }
    });
    return changed ? tpl.innerHTML : html;
  }
  function refreshAutoLinkLabelsForPage(targetId) {
    ensurePageIds(pages);
    let changed = false;
    for (const pg of pages) {
      for (const t of ((pg && pg.texts) || [])) {
        if (!isRichRecord(t)) continue;
        if (t.rich.html.indexOf(RT_PAGE_LINK_PREFIX) < 0 || t.rich.html.indexOf(RT_LINK_ATTR) < 0) continue;
        const next = normalizeAutoLinkLabels(t.rich.html, targetId);
        if (next !== t.rich.html) {
          t.rich.html = next;
          t.text = richPlainFromHtml(next);
          changed = true;
        }
      }
    }
    return changed;
  }
  function backlinkGroupsForPage(pageId, infoArg) {
    const info = infoArg || allSectionInfo();
    const out = [];
    pages.forEach((pg, gi) => {
      if (!pg) return;
      const links = pageLinkEntries(pg, info).filter(l => l.kind === 'page' && l.targetId === pageId);
      if (!links.length) return;
      const si = info.get(pg.sectionId);
      out.push({
        gi: gi,
        title: rtPageHtmlTitle(gi),
        notebook: si ? si.nb.name : '',
        section: si ? si.path.join(' › ') : '',
        labels: links.map(l => l.label || l.targetTitle || '').filter(Boolean).slice(0, 5),
        count: links.length,
        snippet: links[0].snippet || ''
      });
    });
    return out;
  }
  // 给可编辑 DOM 里的链接加显示样式与提示（不写回数据；保存时 sanitize 会丢弃 class/title）。
  function rtStyleLinksInElement(el) {
    if (!el || !el.querySelectorAll) return;
    el.querySelectorAll('a').forEach(a => {
      const href = safeRichHref(a.getAttribute('href'));
      a.classList.add('rt-link');
      if (!href) { a.classList.remove('rt-page-link', 'rt-broken-link', 'rt-external-link'); a.removeAttribute('title'); return; }
      const id = pageIdFromHref(href);
      if (id) {
        a.classList.add('rt-page-link');
        a.classList.remove('rt-external-link', 'rt-broken-link');
        const gi = findPageIndexById(id);
        if (gi >= 0) {
          a.title = 'Ctrl+单击跳转到页面：' + rtPageHtmlTitle(gi);
        } else {
          a.classList.add('rt-broken-link');
          a.title = '目标页面不存在或已删除（如果还在回收站里，恢复后即可跳转）';
        }
      } else {
        a.classList.remove('rt-page-link', 'rt-broken-link');
        a.classList.add('rt-external-link');
        a.title = href + '（Ctrl+单击在浏览器中打开）';
      }
    });
  }

  // —— 编辑上下文捕获与恢复 ——
  function rtAnchorForRange(el, range) {
    if (!el || !range) return null;
    let node = range.startContainer;
    if (node && node.nodeType === 3) node = node.parentElement;
    if (!node || !el.contains(node)) return null;
    const a = node.closest ? node.closest('a[href]') : null;
    if (!a || !el.contains(a)) return null;
    if (!range.collapsed) {
      let endNode = range.endContainer;
      if (endNode && endNode.nodeType === 3) endNode = endNode.parentElement;
      if (!(endNode && (a === endNode || a.contains(endNode)))) return null;
    }
    return a;
  }
  function rtCaptureLinkContext() {
    const t = richTarget();
    if (!t) return null;
    const el = t.el, rec = t.rec;
    const sel = window.getSelection();
    let range = null;
    if (sel && sel.rangeCount && selectionInside(el, sel)) {
      try { range = sel.getRangeAt(0).cloneRange(); } catch (e) {}
    }
    if (!range && savedTxtEl === el && savedTxtRange &&
        el.contains(savedTxtRange.startContainer) && el.contains(savedTxtRange.endContainer)) {
      range = savedTxtRange.cloneRange();
    }
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    return { el: el, rec: rec, range: range, anchor: rtAnchorForRange(el, range), trigger: false };
  }
  function rtBeginLinkEdit(ctx) {
    if (!ctx || !ctx.el || !ctx.el.isConnected) return null;
    const el = ctx.el;
    activeTxtEl = el; savedTxtEl = el;
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    const sel = window.getSelection();
    if (!sel) return null;
    if (ctx.range && el.contains(ctx.range.startContainer) && el.contains(ctx.range.endContainer)) {
      try { sel.removeAllRanges(); sel.addRange(ctx.range); } catch (e) {}
    } else {
      collapseToEnd(el);
    }
    if (!sel.rangeCount) return null;
    try { savedTxtRange = sel.getRangeAt(0).cloneRange(); } catch (e) {}
    return sel.getRangeAt(0);
  }
  function rtRestoreEditorContext(ctx) {
    const range = rtBeginLinkEdit(ctx);
    if (range) {
      try { savedTxtRange = range.cloneRange(); } catch (e) {}
    }
    updateRichToolbar();
  }
  function rtPlaceCaretAfter(node) {
    try {
      const r = document.createRange();
      r.setStartAfter(node);
      r.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      savedTxtRange = r.cloneRange();
    } catch (e) {}
  }
  function rtUnwrapAnchor(a) {
    const parent = a && a.parentNode;
    if (!parent) return;
    while (a.firstChild) parent.insertBefore(a.firstChild, a);
    parent.removeChild(a);
    try { parent.normalize(); } catch (e) {}
  }
  function rtFinishLinkEdit(el, rec) {
    if (!el || !el.isConnected) return;
    syncTextFromDom(el, rec);
    autoExtendForTextRecord(rec, el);
    savePages();
    rtStyleLinksInElement(el);
    updateRichToolbar();
  }
  function rtInsertLinkAtRange(range, href, label, opts) {
    const a = document.createElement('a');
    a.setAttribute('href', href);
    if (opts && opts.auto && isInternalLinkHref(href)) a.setAttribute(RT_LINK_ATTR, '1');
    a.textContent = label || href;
    try { range.deleteContents(); } catch (e) {}
    try { range.insertNode(a); } catch (e) {
      const host = range.startContainer && range.startContainer.nodeType === 1
        ? range.startContainer : (range.startContainer && range.startContainer.parentElement);
      if (host) host.appendChild(a);
    }
    rtPlaceCaretAfter(a);
    return a;
  }
  function rtWrapRangeWithLink(range, href, label, opts) {
    opts = opts || {};
    const selectedText = range.toString();
    let frag = null;
    if (opts.useSelection !== false) {
      try { frag = range.extractContents(); } catch (e) { frag = null; }
      if (frag) {
        // 选区里已有链接：先拆掉，避免嵌套 <a>。
        frag.querySelectorAll('a').forEach(a => {
          const parent = a.parentNode;
          if (!parent) return;
          while (a.firstChild) parent.insertBefore(a.firstChild, a);
          parent.removeChild(a);
        });
        if (frag.querySelector('div,p,ul,ol,li,br')) frag = null;
      }
    } else {
      try { range.deleteContents(); } catch (e) {}
    }
    const a = document.createElement('a');
    a.setAttribute('href', href);
    if (opts.auto && isInternalLinkHref(href)) a.setAttribute(RT_LINK_ATTR, '1');
    if (frag && (frag.textContent || '').trim()) {
      a.appendChild(frag);
    } else {
      a.textContent = label || selectedText.trim() || href;
    }
    try { range.insertNode(a); } catch (e) {
      const host = range.startContainer && range.startContainer.nodeType === 1
        ? range.startContainer : (range.startContainer && range.startContainer.parentElement);
      if (host) host.appendChild(a);
    }
    rtPlaceCaretAfter(a);
    return a;
  }
  function rtRemoveLinkAtContext(ctx) {
    const el = ctx && ctx.el, rec = ctx && ctx.rec;
    if (!el || !el.isConnected) return false;
    const range = rtBeginLinkEdit(ctx);
    if (!range) return false;
    const anchors = [];
    const add = a => { if (a && el.contains(a) && anchors.indexOf(a) < 0) anchors.push(a); };
    if (ctx.anchor && ctx.anchor.isConnected && el.contains(ctx.anchor)) add(ctx.anchor);
    let n = range.startContainer;
    if (n && n.nodeType === 3) n = n.parentElement;
    if (n && n.closest) add(n.closest('a[href]'));
    el.querySelectorAll('a[href]').forEach(a => {
      if (anchors.indexOf(a) >= 0) return;
      try {
        if (range.collapsed ? a.contains(range.startContainer) : range.intersectsNode(a)) add(a);
      } catch (e) {}
    });
    if (!anchors.length) return false;
    let caretAfter = null;
    try {
      caretAfter = document.createRange();
      caretAfter.setStartAfter(anchors[anchors.length - 1]);
      caretAfter.collapse(true);
    } catch (e) { caretAfter = null; }
    anchors.forEach(a => rtUnwrapAnchor(a));
    try {
      const sel = window.getSelection();
      if (caretAfter && el.contains(caretAfter.startContainer)) {
        sel.removeAllRanges(); sel.addRange(caretAfter);
        savedTxtRange = caretAfter.cloneRange();
      } else collapseToEnd(el);
    } catch (e2) { collapseToEnd(el); }
    rtFinishLinkEdit(el, rec);
    return true;
  }
  function rtApplyExternalLink(ctx, href, displayText) {
    const el = ctx.el, rec = ctx.rec;
    if (!el || !el.isConnected) return;
    const range = rtBeginLinkEdit(ctx);
    if (!range) return;
    let anchor = (ctx.anchor && ctx.anchor.isConnected && el.contains(ctx.anchor)) ? ctx.anchor : null;
    if (!anchor) anchor = rtAnchorForRange(el, range);
    if (anchor) {
      anchor.setAttribute('href', href);
      anchor.removeAttribute(RT_LINK_ATTR);
      if (displayText && displayText !== anchor.textContent) anchor.textContent = displayText;
      try {
        const r = document.createRange();
        r.selectNodeContents(anchor); r.collapse(false);
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      } catch (e) {}
    } else if (!range.collapsed) {
      const selected = range.toString();
      const useSel = !displayText || displayText === selected.trim();
      rtWrapRangeWithLink(range, href, displayText || selected.trim() || href, { auto: false, useSelection: useSel });
    } else {
      rtInsertLinkAtRange(range, href, displayText || href, { auto: false });
    }
    rtFinishLinkEdit(el, rec);
  }
  function rtApplyInternalLink(ctx, targetId) {
    const el = ctx && ctx.el, rec = ctx && ctx.rec;
    if (!el || !el.isConnected) return false;
    const gi = findPageIndexById(targetId);
    if (gi < 0) { showToast('目标页面不存在，无法链接'); return false; }
    const title = rtPageHtmlTitle(gi);
    const range = rtBeginLinkEdit(ctx);
    if (!range) return false;
    if (ctx.trigger) {
      // 删除 [[ 及其后的查询文字，再插入内链。
      try { range.deleteContents(); } catch (e) {}
      rtInsertLinkAtRange(range, pageLinkHref(targetId), title, { auto: true });
    } else {
      let anchor = (ctx.anchor && ctx.anchor.isConnected && el.contains(ctx.anchor)) ? ctx.anchor : null;
      if (!anchor) anchor = rtAnchorForRange(el, range);
      if (anchor) {
        anchor.setAttribute('href', pageLinkHref(targetId));
        anchor.setAttribute(RT_LINK_ATTR, '1');
        if ((anchor.textContent || '') !== title) anchor.textContent = title;
        try {
          const r = document.createRange(); r.selectNodeContents(anchor); r.collapse(false);
          const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
        } catch (e) {}
      } else if (!range.collapsed) {
        const selected = range.toString().trim();
        const label = selected || title;
        const auto = !selected || selected === title;
        rtWrapRangeWithLink(range, pageLinkHref(targetId), label, { auto: auto, useSelection: !!selected });
      } else {
        rtInsertLinkAtRange(range, pageLinkHref(targetId), title, { auto: true });
      }
    }
    rtFinishLinkEdit(el, rec);
    return true;
  }

  // —— 外部链接对话框 ——
  function rtShowLinkError(msg) {
    const e = document.getElementById('link-error');
    if (!e) return;
    e.textContent = msg || '';
    e.classList.toggle('hidden', !msg);
  }
  function openExternalLinkDialog() {
    const ctx = rtCaptureLinkContext();
    if (!ctx) { showToast('请先在文字块里单击或选中文字，再添加链接'); return; }
    if (ctx.anchor) {
      const href = safeRichHref(ctx.anchor.getAttribute('href'));
      if (isInternalLinkHref(href)) { openPageLinkPicker({ ctx: ctx }); return; }
    }
    rtLinkCtx = ctx;
    const modal = document.getElementById('link-modal');
    if (!modal) { rtLinkCtx = null; return; }
    const editing = !!ctx.anchor;
    document.getElementById('link-modal-title').textContent = editing ? '编辑链接' : '插入链接';
    document.getElementById('link-display').value = editing
      ? (ctx.anchor.textContent || '')
      : (ctx.range.collapsed ? '' : ctx.range.toString());
    document.getElementById('link-href').value = editing ? (ctx.anchor.getAttribute('href') || '') : '';
    document.getElementById('link-remove').classList.toggle('hidden', !editing);
    rtShowLinkError('');
    modal.classList.remove('hidden');
    const hrefInput = document.getElementById('link-href');
    setTimeout(() => { try { hrefInput.focus(); hrefInput.select(); } catch (e) {} }, 0);
  }
  function closeLinkDialog(restoreFocus) {
    const modal = document.getElementById('link-modal');
    if (modal) modal.classList.add('hidden');
    const ctx = rtLinkCtx;
    rtLinkCtx = null;
    if (restoreFocus && ctx) rtRestoreEditorContext(ctx);
  }
  function submitExternalLinkDialog() {
    const ctx = rtLinkCtx;
    if (!ctx) { closeLinkDialog(false); return; }
    const href = linkInputToHref(document.getElementById('link-href').value);
    if (!href) {
      rtShowLinkError('链接地址无效：只支持 http、https、mailto。可直接输入 example.com，会自动补全 https://。');
      return;
    }
    const rawDisplay = document.getElementById('link-display').value;
    const display = rawDisplay.trim() ? rawDisplay.trim() : '';
    const modal = document.getElementById('link-modal');
    if (modal) modal.classList.add('hidden');
    rtLinkCtx = null;
    rtApplyExternalLink(ctx, href, display);
  }
  function removeLinkFromDialog() {
    const ctx = rtLinkCtx;
    if (!ctx) { closeLinkDialog(false); return; }
    const modal = document.getElementById('link-modal');
    if (modal) modal.classList.add('hidden');
    rtLinkCtx = null;
    rtRemoveLinkAtContext(ctx);
  }

  // —— 页面内链选择器 ——
  function pagePickerItemFor(gi, info) {
    const pg = pages[gi];
    const si = info.get(pg.sectionId);
    const title = rtPageHtmlTitle(gi);
    const nb = si ? si.nb.name : '';
    const path = si ? si.path.join(' › ') : '';
    return { gi: gi, id: pg.id, title: title, nb: nb, nbId: si ? si.nb.id : '', path: path,
      hay: (title + ' ' + nb + ' ' + path).toLowerCase() };
  }
  function renderPageLinkResults(reset) {
    if (reset !== false) pageLinkIndex = 0;
    const host = document.getElementById('page-link-results');
    const input = document.getElementById('page-link-search');
    const newBtn = document.getElementById('page-link-new');
    const okBtn = document.getElementById('page-link-ok');
    if (!host) return;
    const rawQ = input ? input.value.trim() : '';
    const q = rawQ.toLowerCase();
    const info = allSectionInfo();
    const items = [];
    pages.forEach((pg, gi) => { if (pg) items.push(pagePickerItemFor(gi, info)); });
    const matches = items.filter(it => !q || it.hay.includes(q));
    matches.sort((a, b) => {
      const ta = a.title.toLowerCase(), tb = b.title.toLowerCase();
      const sa = !q ? 0 : (ta.startsWith(q) ? 0 : (ta.includes(q) ? 1 : 2));
      const sb = !q ? 0 : (tb.startsWith(q) ? 0 : (tb.includes(q) ? 1 : 2));
      if (sa !== sb) return sa - sb;
      const na = a.nbId === activeNB ? 0 : 1, nb = b.nbId === activeNB ? 0 : 1;
      if (na !== nb) return na - nb;
      return a.gi - b.gi;
    });
    pageLinkItems = matches;
    if (!matches.length) pageLinkIndex = -1;
    else if (pageLinkIndex < 0 || pageLinkIndex >= matches.length) pageLinkIndex = 0;
    host.innerHTML = '';
    const curId = curPage() && curPage().id;
    if (!matches.length) {
      const d = document.createElement('div');
      d.className = 'page-link-empty';
      d.textContent = '没有匹配的页面' + (rawQ ? '「' + rawQ + '」' : '') + '。可以新建页面并链接，或换个关键词。';
      host.appendChild(d);
    } else {
      matches.forEach((it, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'page-link-item' + (idx === pageLinkIndex ? ' selected' : '') +
          (it.id && it.id === curId ? ' current' : '');
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', idx === pageLinkIndex ? 'true' : 'false');
        b.dataset.gi = String(it.gi);
        const t = document.createElement('span');
        t.className = 'page-link-item-title'; t.textContent = it.title;
        const p = document.createElement('span');
        p.className = 'page-link-item-path';
        p.textContent = [it.nb, it.path].filter(Boolean).join(' › ');
        b.append(t, p);
        b.addEventListener('mousedown', ev => ev.preventDefault());
        b.addEventListener('click', ev => { ev.preventDefault(); choosePageLink(it.gi); });
        host.appendChild(b);
      });
    }
    if (newBtn) {
      newBtn.classList.toggle('hidden', matches.length > 0);
      newBtn.textContent = rawQ ? ('＋ 新建页面「' + rawQ + '」并链接') : '＋ 新建页面并链接';
    }
    if (okBtn) okBtn.disabled = !matches.length;
    const selected = host.querySelector('.page-link-item.selected');
    if (selected && selected.scrollIntoView) {
      try { selected.scrollIntoView({ block: 'nearest' }); } catch (e) {}
    }
  }
  function openPageLinkPicker(opts) {
    opts = opts || {};
    const ctx = opts.ctx || rtCaptureLinkContext();
    if (!ctx) { showToast('请先在文字块里放置光标，或选中要加链接的文字'); return; }
    ensurePageIds(pages);
    pageLinkCtx = ctx;
    const modal = document.getElementById('page-link-modal');
    if (!modal) { pageLinkCtx = null; return; }
    ctx.trigger = !!opts.trigger;
    if (ctx.trigger) ctx.anchor = null;
    const anchor = ctx.anchor;
    const input = document.getElementById('page-link-search');
    input.value = opts.query || '';
    document.getElementById('page-link-title').textContent = (anchor && !ctx.trigger) ? '更换页面链接' : '链接到页面';
    document.getElementById('page-link-hint').textContent = ctx.trigger
      ? '继续输入可筛选页面；选中后会把 [[ 及其后的查询文字替换为页面链接。没有匹配时可以新建页面并链接。'
      : '从所有笔记本和分区中选择页面；按住 Ctrl 单击文字里的内链即可跳转。内链按页面 ID 保存，移动/改名后仍然有效。';
    document.getElementById('page-link-remove').classList.toggle('hidden', !anchor || ctx.trigger);
    const err = document.getElementById('page-link-error');
    if (err) { err.textContent = ''; err.classList.add('hidden'); }
    modal.classList.remove('hidden');
    renderPageLinkResults(true);
    setTimeout(() => {
      try {
        input.focus();
        const len = input.value.length;
        input.setSelectionRange(len, len);
      } catch (e) {}
    }, 0);
  }
  function takePageLinkContext() {
    const ctx = pageLinkCtx;
    pageLinkCtx = null;
    pageLinkItems = [];
    pageLinkIndex = -1;
    const modal = document.getElementById('page-link-modal');
    if (modal) modal.classList.add('hidden');
    return ctx;
  }
  function closePageLinkModal(restoreFocus) {
    const ctx = takePageLinkContext();
    if (restoreFocus && ctx) rtRestoreEditorContext(ctx);
  }
  function choosePageLink(gi) {
    if (!pageLinkCtx) return;
    const pg = pages[gi];
    if (!pg) return;
    ensurePageIds(pages);
    const targetId = pg.id;
    const ctx = takePageLinkContext();
    if (ctx) rtApplyInternalLink(ctx, targetId);
  }
  function movePageLinkSelection(delta) {
    if (!pageLinkItems.length) return;
    pageLinkIndex = (pageLinkIndex + delta + pageLinkItems.length) % pageLinkItems.length;
    renderPageLinkResults(false);
  }
  function createAndLinkNewPage() {
    if (!pageLinkCtx) return;
    ensurePageIds(pages);
    const input = document.getElementById('page-link-search');
    const q = input ? input.value.trim() : '';
    const title = q || '新页面';
    const curId = pages[pageIndex] && pages[pageIndex].id;
    let at = pages.length;
    if (pageIndex >= 0 && pages[pageIndex] && pages[pageIndex].sectionId === activeSection) {
      at = Math.max.apply(null, subtreeIndices(pageIndex)) + 1;
    }
    const id = uid();
    pages.splice(at, 0, { id: id, strokes: [], texts: [], cards: [], sectionId: activeSection,
      title: title, parentId: null });
    const ci = curId ? pages.findIndex(p => p.id === curId) : -1;
    if (ci >= 0) pageIndex = ci;
    savePages();
    renderSectionTree();
    renderPageList();
    const ctx = takePageLinkContext();
    if (ctx) rtApplyInternalLink(ctx, id);
    showToast('已新建页面「' + title + '」并插入链接');
  }
  function removeLinkFromPagePicker() {
    if (!pageLinkCtx) return;
    const ctx = takePageLinkContext();
    rtRemoveLinkAtContext(ctx);
  }

  // —— 输入 [[ 触发页面选择器（输入法组合期间绝不触发）——
  function rtTextEndingBeforeCaret(el, range) {
    // 返回 { text, node, endOffset }：光标前紧邻文本节点的文本；遇到块边界/换行停止。
    const sc = range.startContainer, so = range.startOffset;
    if (sc.nodeType === 3) {
      if (!el.contains(sc)) return null;
      return { text: (sc.nodeValue || '').slice(0, so), node: sc, endOffset: so };
    }
    if (sc.nodeType !== 1) return null;
    for (let i = so - 1; i >= 0; i--) {
      const c = sc.childNodes[i];
      if (c.nodeType === 3) return { text: c.nodeValue || '', node: c, endOffset: (c.nodeValue || '').length };
      if (c.nodeType === 1) {
        const tag = String(c.tagName || '').toUpperCase();
        if (tag === 'BR' || tag === 'DIV' || tag === 'P' || tag === 'UL' || tag === 'OL' || tag === 'LI') return null;
        let last = null;
        const walker = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) last = n;
        if (last) return { text: last.nodeValue || '', node: last, endOffset: (last.nodeValue || '').length };
      }
    }
    return null;
  }
  function maybeOpenPageLinkPickerFromTrigger(el) {
    if (!el || !el.isConnected) return;
    if (pageLinkCtx) return;
    const lm = document.getElementById('link-modal');
    if (lm && !lm.classList.contains('hidden')) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !selectionInside(el, sel)) return;
    const range = sel.getRangeAt(0);
    if (!range.collapsed) return;
    const before = rtTextEndingBeforeCaret(el, range);
    if (!before) return;
    const m = before.text.match(/\[\[([^\[\]\n]{0,80})$/);
    if (!m) return;
    const triggerRange = document.createRange();
    try {
      triggerRange.setStart(before.node, Math.max(0, before.endOffset - m[0].length));
      triggerRange.setEnd(range.startContainer, range.startOffset);
    } catch (e) { return; }
    const rec = textRecordOfEl(el);
    if (!rec) return;
    const ctx = { el: el, rec: rec, range: triggerRange, anchor: null, trigger: true };
    openPageLinkPicker({ ctx: ctx, query: m[1], trigger: true });
  }

  // —— 打开外部链接 / 激活链接 ——
  async function openExternalHref(href) {
    const url = safeRichHref(href);
    if (!url || isInternalLinkHref(url)) return;
    try {
      const r = await fetch('/api/open-url', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url })
      });
      const d = await r.json();
      if (!d || !d.ok) showToast('无法打开链接：' + ((d && d.error) || '未知错误'));
    } catch (e) {
      showToast('无法打开链接：' + (e && e.message ? e.message : e));
    }
  }
  function rtActivateLinkFromClick(ev) {
    const a = ev.target && ev.target.closest ? ev.target.closest('#text-layer .txt a[href]') : null;
    if (!a) return;
    if (!(ev.ctrlKey || ev.metaKey)) return;
    if (typeof ev.button === 'number' && ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const href = safeRichHref(a.getAttribute('href'));
    if (!href) return;
    const id = pageIdFromHref(href);
    if (id) {
      const gi = findPageIndexById(id);
      if (gi < 0) {
        showToast('链接的页面不存在或已删除（如果它还在回收站里，恢复后即可跳转）');
        rtStyleLinksInElement(a.closest('.txt'));
        return;
      }
      const title = rtPageHtmlTitle(gi);
      activatePage(gi);
      showToast('已跳转到「' + title + '」');
    } else {
      openExternalHref(href);
    }
  }

  // —— 反向链接 / 出链面板 ——
  function renderBacklinks() {
    const target = curPage();
    ensurePageIds(pages);
    const info = allSectionInfo();
    const si = info.get(target.sectionId);
    const targetTitle = rtPageHtmlTitle(pageIndex);
    const tEl = document.getElementById('backlinks-target');
    if (tEl) tEl.textContent = '当前页面：' + targetTitle +
      (si ? '（' + si.nb.name + ' › ' + si.path.join(' › ') + '）' : '');
    const groups = backlinkGroupsForPage(target.id, info);
    const btn = document.getElementById('btn-backlinks');
    if (btn) btn.title = '反向链接：' + groups.length + ' 个页面链接到当前页';
    const list = document.getElementById('backlinks-list');
    if (list) {
      list.innerHTML = '';
      if (!groups.length) {
        const d = document.createElement('div');
        d.className = 'backlinks-empty';
        d.textContent = '还没有其他页面链接到这一页。在上方文字里输入 [[ 或使用「内链」按钮可以链接到其他页面。';
        list.appendChild(d);
      } else {
        groups.forEach(g => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'backlink-item';
          const t = document.createElement('span'); t.className = 'backlink-title'; t.textContent = g.title;
          const p = document.createElement('span'); p.className = 'backlink-path';
          p.textContent = [g.notebook, g.section].filter(Boolean).join(' › ');
          const l = document.createElement('span'); l.className = 'backlink-label';
          l.textContent = '链接文字：' + (g.labels.join(' / ') || '（无文字）') + (g.count > g.labels.length ? ' 等 ' + g.count + ' 处' : '');
          const s = document.createElement('span'); s.className = 'backlink-snippet'; s.textContent = g.snippet || '';
          b.append(t, p, l, s);
          b.title = '点击跳转到来源页面';
          b.onclick = () => { closeBacklinksModal(); activatePage(g.gi); };
          list.appendChild(b);
        });
      }
    }
    const outList = document.getElementById('outgoing-list');
    if (outList) {
      outList.innerHTML = '';
      const entries = pageLinkEntries(target, info);
      const seen = new Set();
      const rows = [];
      for (const e of entries) {
        const key = e.kind + '|' + (e.kind === 'page' ? e.targetId : e.href);
        if (seen.has(key)) continue;
        seen.add(key); rows.push(e);
      }
      if (!rows.length) {
        const d = document.createElement('div');
        d.className = 'backlinks-empty';
        d.textContent = '本页还没有链接。';
        outList.appendChild(d);
      } else {
        rows.forEach(e => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'backlink-item';
          const t = document.createElement('span'); t.className = 'backlink-title';
          const p = document.createElement('span'); p.className = 'backlink-path';
          const l = document.createElement('span'); l.className = 'backlink-label';
          if (e.kind === 'page') {
            t.textContent = e.targetGi >= 0 ? e.targetTitle : '（已删除的页面）';
            p.textContent = e.targetGi >= 0
              ? [e.notebook, e.section].filter(Boolean).join(' › ')
              : '目标页面不存在（可能已在回收站中）';
            l.textContent = '链接文字：' + (e.label || '');
            b.onclick = () => {
              if (e.targetGi >= 0) { closeBacklinksModal(); activatePage(e.targetGi); }
              else showToast('链接的页面不存在或已删除（如果它还在回收站里，恢复后即可跳转）');
            };
          } else {
            t.textContent = e.label || e.href;
            p.textContent = e.href;
            l.textContent = '外部链接（点击在浏览器打开）';
            b.onclick = () => { openExternalHref(e.href); };
          }
          b.append(t, p, l);
          outList.appendChild(b);
        });
      }
    }
  }
  function openBacklinksModal() {
    const modal = document.getElementById('backlinks-modal');
    if (!modal) return;
    renderBacklinks();
    modal.classList.remove('hidden');
  }
  function closeBacklinksModal() {
    const modal = document.getElementById('backlinks-modal');
    if (modal) modal.classList.add('hidden');
  }

  function initLinkUI() {
    document.addEventListener('compositionstart', () => { rtComposing = true; }, true);
    document.addEventListener('compositionend', () => { rtComposing = false; }, true);
    const externalBtn = document.getElementById('rt-link-btn');
    if (externalBtn) externalBtn.addEventListener('click', e => { e.preventDefault(); openExternalLinkDialog(); });
    const pageBtn = document.getElementById('rt-page-link-btn');
    if (pageBtn) pageBtn.addEventListener('click', e => { e.preventDefault(); openPageLinkPicker(); });

    const linkModal = document.getElementById('link-modal');
    if (linkModal) {
      linkModal.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeLinkDialog(true); return; }
        if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') {
          e.preventDefault(); e.stopPropagation(); submitExternalLinkDialog();
        }
      });
      const ok = document.getElementById('link-ok');
      if (ok) ok.onclick = () => submitExternalLinkDialog();
      const cancel = document.getElementById('link-cancel');
      if (cancel) cancel.onclick = () => closeLinkDialog(true);
      const remove = document.getElementById('link-remove');
      if (remove) remove.onclick = () => removeLinkFromDialog();
    }
    const picker = document.getElementById('page-link-modal');
    if (picker) {
      picker.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePageLinkModal(true); }
      });
      const search = document.getElementById('page-link-search');
      if (search) {
        search.addEventListener('input', () => renderPageLinkResults(true));
        search.addEventListener('keydown', e => {
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); movePageLinkSelection(1); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); movePageLinkSelection(-1); }
          else if (e.key === 'Enter') {
            e.preventDefault(); e.stopPropagation();
            if (pageLinkIndex >= 0 && pageLinkItems[pageLinkIndex]) choosePageLink(pageLinkItems[pageLinkIndex].gi);
          }
        });
      }
      const ok = document.getElementById('page-link-ok');
      if (ok) ok.onclick = () => {
        if (pageLinkIndex >= 0 && pageLinkItems[pageLinkIndex]) choosePageLink(pageLinkItems[pageLinkIndex].gi);
      };
      const cancel = document.getElementById('page-link-cancel');
      if (cancel) cancel.onclick = () => closePageLinkModal(true);
      const newBtn = document.getElementById('page-link-new');
      if (newBtn) newBtn.onclick = () => createAndLinkNewPage();
      const remove = document.getElementById('page-link-remove');
      if (remove) remove.onclick = () => removeLinkFromPagePicker();
    }
    const blBtn = document.getElementById('btn-backlinks');
    if (blBtn) blBtn.onclick = () => openBacklinksModal();
    const blClose = document.getElementById('btn-backlinks-close');
    if (blClose) blClose.onclick = () => closeBacklinksModal();
    const blModal = document.getElementById('backlinks-modal');
    if (blModal) {
      blModal.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeBacklinksModal(); }
      });
    }
    document.addEventListener('click', rtActivateLinkFromClick, true);
  }
  initLinkUI();

  function placeText(e) {
    const rect = board.getBoundingClientRect();
    const inp = document.createElement('div');
    inp.className = 'txt';
    inp.contentEditable = 'true';
    inp.style.left = ((e.clientX - rect.left) / zoom) + 'px';
    inp.style.top = ((e.clientY - rect.top) / zoom) + 'px';
    inp.style.fontSize = Math.max(16, brushSize * 6) + 'px';
    inp.style.color = currentColor;
    inp.textContent = '';
    document.getElementById('text-layer').appendChild(inp);
    const rec = { x: inp.style.left, y: inp.style.top, size: inp.style.fontSize, color: currentColor, text: '' };
    curPage().texts.push(rec);
    bindTextEl(inp, rec, curPage().texts.length - 1);
    inp.focus();
    updateRichToolbar();
  }
  function renderTexts() {
    const layer = document.getElementById('text-layer');
    layer.innerHTML = '';
    activeTxtEl = null; savedTxtEl = null; savedTxtRange = null;
    hideRichPop();
    let labelsNormalized = false;
    (curPage().texts || []).forEach((rec, idx) => {
      const d = document.createElement('div');
      d.className = 'txt'; d.contentEditable='true';
      d.style.left=rec.x; d.style.top=rec.y; d.style.fontSize=rec.size; d.style.color=rec.color;
      const rot = Number(rec.rot) || 0;
      if (rot) d.style.transform = 'rotate(' + rot + 'deg)';
      if (isRichRecord(rec)) {
        const base = parseFloat(rec.size) || 20;
        let clean = sanitizeRichHtml(rec.rich.html, base);
        // 自动标签的内链：目标页面改名 / 未命名页序号变化后，显示文字同步为当前标题。
        const synced = (clean.indexOf(RT_LINK_ATTR) >= 0 && clean.indexOf(RT_PAGE_LINK_PREFIX) >= 0)
          ? normalizeAutoLinkLabels(clean, '') : clean;
        if (synced !== clean) {
          clean = synced;
          rec.text = richPlainFromHtml(clean);
          labelsNormalized = true;
        }
        rec.rich.html = clean;   // 载入时也清洗一遍，磁盘里的旧/异常 HTML 不会进入页面
        const w = Number(rec.rich.width) > 0 ? Number(rec.rich.width) : 0;
        d.classList.add('rt-rich');
        if (w > 0) { d.style.width = w + 'px'; d.classList.add('rt-wrap'); }
        d.innerHTML = clean;
        rtStyleLinksInElement(d);
      } else {
        d.textContent = rec.text == null ? '' : String(rec.text);
      }
      bindTextEl(d, rec, idx);
      layer.appendChild(d);
    });
    if (labelsNormalized) savePages();
    updateRichToolbar();
  }

  // ---------- 撤销 / 重做 / 清空 ----------
  function undo() {
    clearSelection();
    const s = strokes(); if (!s.length) return;
    redoStack.push({ stroke: s.pop(), texts: null }); savePages(); redraw();
  }
  function redo() {
    clearSelection();
    const r = redoStack.pop(); if (!r) return;
    strokes().push(r.stroke); savePages(); redraw();
  }
  document.getElementById('btn-undo').onclick = undo;
  document.getElementById('btn-redo').onclick = redo;
  document.getElementById('btn-clear').onclick = () => {
    if (!confirm('清空当前页的所有笔迹和文字？')) return;
    clearSelection();
    curPage().strokes = []; curPage().texts = []; savePages(); redraw(); renderTexts();
  };
  function isTypingTarget(t) {
    return !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' ||
      t.isContentEditable || (t.closest && t.closest('.txt'))));
  }
  document.addEventListener('keydown', e => {
    if (e.isComposing) return;   // 输入法组合中不触发画布快捷键 / 富文本快捷键
    // P2-B：我的笔迹弹窗打开时，不让画布快捷键（撤销/全屏等）抢走按键
    const hwOpen = document.getElementById('handwriting-modal');
    if (hwOpen && !hwOpen.classList.contains('hidden')) {
      if (e.key === 'Escape') closeHandwritingModal();
      return;
    }
    const typing = isTypingTarget(e.target);
    if (typing) {
      // 文字块内 Ctrl+B / Ctrl+I / Ctrl+U 走富文本格式（作用于选中文字，无选区时作用于整块）
      const txtEl = e.target && e.target.closest ? e.target.closest('.txt') : null;
      if (txtEl && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openExternalLinkDialog();
        return;
      }
      if (txtEl && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && /^[biu]$/i.test(e.key)) {
        e.preventDefault();
        const k = e.key.toLowerCase();
        richApplyCommand(k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'underline');
        return;
      }
      // 编辑文字时不把 Ctrl+Z / Ctrl+Y 抢去撤销画布笔迹，交给浏览器在文字块内撤销
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) return;
    } else {
      if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='z') { e.preventDefault(); undo(); return; }
      if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='y') { e.preventDefault(); redo(); return; }
    }
    if (e.key === 'Escape' && !typing) clearSelection();
    if ((e.ctrlKey||e.metaKey) && e.shiftKey && e.key.toLowerCase()==='f') { e.preventDefault(); toggleFocusMode(); }
    if (e.key === 'Escape' && document.body.classList.contains('focus-mode')) toggleFocusMode(false);
  });

  // ---------- 全屏视图（隐藏所有界面，只留纸张，仿 OneNote 全页视图） ----------
  let focusMode = false;
  function toggleFocusMode(force) {
    focusMode = (force !== undefined) ? force : !focusMode;
    closeSizePicker();
    document.body.classList.toggle('focus-mode', focusMode);
    document.getElementById('focus-exit').classList.toggle('hidden', !focusMode);
    document.getElementById('focus-tools').classList.toggle('hidden', !focusMode);
    document.getElementById('focus-tools-show').classList.add('hidden');
    const fnb = document.getElementById('focus-notes-btn');
    if (fnb) fnb.classList.toggle('hidden', !focusMode);
    if (!focusMode) { const fd = document.getElementById('focus-notes'); if (fd) fd.classList.add('hidden'); }
    // 同时切换浏览器全屏（用户手势触发时生效；失败不影响界面全屏）
    const safe = p => { try { if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) {} };
    try {
      if (focusMode && !document.fullscreenElement) {
        const el = document.documentElement;
        safe((el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen || function(){}).call(el));
      } else if (!focusMode && document.fullscreenElement) {
        safe((document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen || function(){}).call(document));
      }
    } catch (e) {}
    if (focusMode) {
      // 全屏自动按可用宽度铺满（以纸张左边缘为锚）
      requestAnimationFrame(() => {
        resize();
        centerPaper();
        const area = document.getElementById('canvas-area');
        const avail = area.clientWidth - 32;
        const pw = pageWidth(curPage());
        if (avail > 0 && pw) applyZoom(avail / pw);
        repositionSelectionUI();
      });
    } else {
      setTimeout(() => { resize(); centerPaper(); repositionSelectionUI(); }, 60);
    }
  }
  // 用户按 Esc / F11 退出浏览器全屏时，同步退出界面全屏
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && focusMode) {
      focusMode = false;
      document.body.classList.remove('focus-mode');
      document.getElementById('focus-exit').classList.add('hidden');
      setTimeout(() => { resize(); centerPaper(); repositionSelectionUI(); }, 60);
    }
  });
  document.getElementById('btn-focus-toggle').onclick = () => toggleFocusMode();
  document.getElementById('focus-exit').onclick = () => toggleFocusMode(false);
  document.getElementById('btn-focus-top').onclick = () => toggleFocusMode();
  // 全屏悬浮笔刷栏 + 右侧 AI 面板折叠
  const focusTools = document.getElementById('focus-tools');
  const focusToolsShow = document.getElementById('focus-tools-show');
  document.getElementById('focus-tools-toggle').onclick = () => {
    closeSizePicker();
    focusTools.classList.add('hidden'); focusToolsShow.classList.remove('hidden');
  };
  focusToolsShow.onclick = () => {
    focusTools.classList.remove('hidden'); focusToolsShow.classList.add('hidden');
  };
  function setAIHidden(hidden) {
    document.body.classList.toggle('ai-hidden', hidden);
    const b = document.getElementById('btn-ai-collapse');
    if (b) b.textContent = hidden ? '«' : '»';
    localStorage.setItem('inkpad_ai_hidden', hidden ? '1' : '0');
  }
  document.getElementById('btn-ai-collapse').onclick = () => setAIHidden(!document.body.classList.contains('ai-hidden'));
  document.getElementById('ai-show').onclick = () => setAIHidden(false);
  if (localStorage.getItem('inkpad_ai_hidden') === '1') setAIHidden(true);

  // ---------- 笔记本 + 分区树 + 页面页签 + 状态栏 ----------
  const bgNames = {ruled:'横线纸', grid:'方格纸', dots:'点阵纸', blank:'空白纸'};
  const SEC_COLORS = ['#8b5e3c','#2563eb','#0d9488','#d97706','#dc2626','#16a34a'];

  function renderNBSelect() {
    const sel = document.getElementById('nb-select');
    if (!sel) return;
    sel.innerHTML = '';
    notebooks.forEach(n => {
      const o = document.createElement('option');
      o.value = n.id; o.textContent = n.name;
      sel.appendChild(o);
    });
    sel.value = activeNB;
  }
  function addNotebook() {
    const name = prompt('新笔记本名称', '新笔记本');
    if (name === null) return;
    const rootSec = { id: uid(), name: '快速笔记', color: SEC_COLORS[notebooks.length % SEC_COLORS.length], open: true, children: [] };
    const nb = { id: uid(), name: name.trim() || '新笔记本', color: SEC_COLORS[notebooks.length % SEC_COLORS.length], sections: [rootSec] };
    notebooks.push(nb); activeNB = nb.id;
    localStorage.setItem(ACTIVE_NB_KEY, activeNB);
    sections = nb.sections; activeSection = rootSec.id;
    localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
    saveNotebooks(); syncSection();
  }
  function notebookMenu(anchor) {
    document.querySelectorAll('.sec-pop').forEach(p => p.remove());
    const pop = document.createElement('div'); pop.className = 'sec-pop';
    const mk = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = e => { e.stopPropagation(); pop.remove(); fn(); }; return b; };
    pop.appendChild(mk('✎ 重命名笔记本', () => {
      const n = prompt('笔记本名称', activeNBObj().name);
      if (n !== null && n.trim()) { activeNBObj().name = n.trim(); saveNotebooks(); renderNBSelect(); updateStatus(); renderNBMeta(); }
    }));
    pop.appendChild(mk('＋ 新建笔记本', () => addNotebook()));
    pop.appendChild(mk('✨ AI 总结与标签…', () => openSummaryModal(true)));
    if (activeNBObj().summary || (Array.isArray(activeNBObj().tags) && activeNBObj().tags.length))
      pop.appendChild(mk('📄 查看摘要与标签', () => openSummaryModal(false)));
    const pal = document.createElement('div'); pal.className = 'sec-palette';
    SEC_COLORS.forEach(c => { const d = document.createElement('span'); d.style.background = c;
      d.onclick = e => { e.stopPropagation(); activeNBObj().color = c; saveNotebooks(); renderSectionTree(); }; pal.appendChild(d); });
    pop.appendChild(pal);
    if (notebooks.length > 1) pop.appendChild(mk('🗑 删除当前笔记本', () => {
      const nb = activeNBObj();
      if (!confirm('删除笔记本「' + nb.name + '」？\n页面不会丢，会先移到其他笔记本，并可在回收站恢复。')) return;
      ensurePageIds(pages);
      const ids = new Set(allSections(nb.sections).map(x => x.node.id));
      const remaining = notebooks.filter(n => n.id !== nb.id);
      const fallback = (remaining[0] || notebooks[0]).sections[0].id;
      const pageMap = [];
      pages.forEach((p, i) => { if (ids.has(p.sectionId)) pageMap.push({ pageId: p.id, sectionId: p.sectionId, index: i }); });
      const nbIndex = notebooks.findIndex(n => n.id === nb.id);
      pushTrash({ type: 'notebook', title: nb.name, notebook: JSON.parse(JSON.stringify(nb)),
        index: nbIndex, pages: pageMap });
      pages.forEach(p => { if (ids.has(p.sectionId)) p.sectionId = fallback; });
      notebooks = remaining;
      activeNB = notebooks[0].id; localStorage.setItem(ACTIVE_NB_KEY, activeNB);
      sections = notebooks[0].sections; activeSection = fallback;
      localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
      saveNotebooks(); savePages(); syncSection();
    }));
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = Math.min(r.bottom + 2, window.innerHeight - 260) + 'px';
    pop.style.left = Math.max(4, r.left - 60) + 'px';
    setTimeout(() => { const close = e => { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener('click', close); } }; document.addEventListener('click', close); }, 0);
  }
  document.getElementById('nb-select').onchange = e => {
    activeNB = e.target.value;
    localStorage.setItem(ACTIVE_NB_KEY, activeNB);
    sections = activeNBObj().sections;
    activeSection = sections[0].id;
    localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
    syncSection();
  };
  document.getElementById('btn-add-notebook').onclick = () => addNotebook();
  document.getElementById('btn-nb-menu').onclick = e => notebookMenu(e.currentTarget);

  function sectionPath(id) {
    const walk = (list, path) => {
      for (const s of list || []) {
        const p2 = path.concat(s.name);
        if (s.id === id) return p2;
        const r = walk(s.children, p2);
        if (r) return r;
      }
      return null;
    };
    return walk(sections, []) || [sections[0].name];
  }
  function renderSectionTree() {
    const host = document.getElementById('section-tree');
    if (!host) return;
    host.innerHTML = '';
    const walk = (list, depth) => {
      for (const s of list) {
        const row = document.createElement('div');
        row.className = 'sec-row' + (s.id === activeSection ? ' active' : '');
        row.style.paddingLeft = (8 + depth * 14) + 'px';
        row.style.setProperty('--sec-color', s.color || '#8b5e3c');
        const caret = document.createElement('span');
        caret.className = 'sec-caret';
        caret.textContent = (s.children && s.children.length) ? (s.open ? '▾' : '▸') : '·';
        caret.onclick = e => { e.stopPropagation(); if (s.children && s.children.length) { s.open = !s.open; saveSections(); renderSectionTree(); } };
        const dot = document.createElement('span');
        dot.className = 'sec-dot'; dot.style.background = s.color || '#8b5e3c';
        const name = document.createElement('span');
        name.className = 'sec-name'; name.textContent = s.name;
        const cnt = document.createElement('span');
        cnt.className = 'sec-count'; cnt.textContent = pagesIn(s.id).length || '';
        const add = document.createElement('button');
        add.className = 'sec-add'; add.title = '在此分区下新建子分区'; add.textContent = '＋';
        add.onclick = e => { e.stopPropagation(); addSection(s.id); };
        const more = document.createElement('button');
        more.className = 'sec-more'; more.title = '重命名 / 颜色 / 删除'; more.textContent = '⋯';
        more.onclick = e => { e.stopPropagation(); sectionMenu(s, more); };
        row.append(caret, dot, name, cnt, add, more);
        row.onclick = () => { activeSection = s.id; localStorage.setItem(ACTIVE_SEC_KEY, s.id); syncSection(); };
        host.appendChild(row);
        if (s.open !== false) walk(s.children || [], depth + 1);
      }
    };
    walk(sections, 0);
  }
  function addSection(parentId) {
    const name = prompt('新分区名称', '新分区');
    if (name === null) return;
    const node = { id: uid(), name: (name.trim() || '新分区'), color: SEC_COLORS[allSections(sections).length % SEC_COLORS.length], open: true, children: [] };
    if (parentId) {
      const p = findSection(parentId);
      if (p) { p.children = p.children || []; p.children.push(node); p.open = true; }
      else sections.push(node);
    } else sections.push(node);
    saveSections(); renderSectionTree();
  }
  function deleteSection(s) {
    if (s.id === sections[0].id) { alert('默认分区不能删除'); return; }
    const descendants = allSections(s.children || []).map(x => x.node);
    const ids = [s.id, ...descendants.map(x => x.id)];
    const n = pagesIn(s.id).length;
    if (!confirm('删除分区「' + s.name + '」' + (n ? '（含 ' + n + ' 页）' : '') + '？\n笔迹不会丢失，页面会先移回默认分区，可在回收站恢复。')) return;
    ensurePageIds(pages);
    const nb = activeNBObj();
    const findContainer = (list, parentId) => {
      for (let i = 0; i < (list || []).length; i++) {
        const node = list[i];
        if (node.id === s.id) return { list, index: i, parentId };
        const r = findContainer(node.children || [], node.id);
        if (r) return r;
      }
      return null;
    };
    const loc = findContainer(nb.sections, null);
    const pageMap = [];
    pages.forEach((p, i) => { if (ids.includes(p.sectionId)) pageMap.push({ pageId: p.id, sectionId: p.sectionId, index: i }); });
    pushTrash({ type: 'section', title: s.name, notebookId: nb.id,
      section: JSON.parse(JSON.stringify(s)), parentId: loc ? loc.parentId : null,
      index: loc ? loc.index : -1, pages: pageMap });
    pages.forEach(p => { if (ids.includes(p.sectionId)) p.sectionId = sections[0].id; });
    if (loc) loc.list.splice(loc.index, 1);
    else {
      const removeFrom = list => {
        const i = (list || []).findIndex(x => x.id === s.id);
        if (i >= 0) { list.splice(i, 1); return true; }
        for (const x of (list || [])) if (removeFrom(x.children)) return true;
        return false;
      };
      removeFrom(sections);
    }
    if (ids.includes(activeSection)) { activeSection = sections[0].id; localStorage.setItem(ACTIVE_SEC_KEY, activeSection); }
    saveSections(); savePages(); syncSection();
  }
  function sectionMenu(s, anchor) {
    document.querySelectorAll('.sec-pop').forEach(p => p.remove());
    const pop = document.createElement('div');
    pop.className = 'sec-pop';
    const mk = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = e => { e.stopPropagation(); pop.remove(); fn(); }; return b; };
    pop.appendChild(mk('✎ 重命名', () => {
      const n = prompt('分区名称', s.name);
      if (n !== null && n.trim()) { s.name = n.trim(); saveSections(); renderSectionTree(); syncSection(); }
    }));
    pop.appendChild(mk('＋ 新建子分区', () => addSection(s.id)));
    const pal = document.createElement('div'); pal.className = 'sec-palette';
    SEC_COLORS.forEach(c => {
      const d = document.createElement('span'); d.style.background = c;
      d.title = '设为该颜色';
      d.onclick = e => { e.stopPropagation(); s.color = c; saveSections(); renderSectionTree(); };
      pal.appendChild(d);
    });
    pop.appendChild(pal);
    pop.appendChild(mk('🗑 删除分区', () => deleteSection(s)));
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = Math.min(r.bottom + 2, window.innerHeight - 180) + 'px';
    pop.style.left = Math.max(4, r.left - 150) + 'px';
    setTimeout(() => { const close = e => { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener('click', close); } }; document.addEventListener('click', close); }, 0);
  }
  // 切换分区后：把 pageIndex 落到该分区的第一页，并全量刷新
  function syncSection() {
    const idxs = pagesIn(activeSection);
    if (idxs.length) pageIndex = idxs[0];
    else { pages.push({ strokes: [], texts: [], cards: [], sectionId: activeSection }); pageIndex = pages.length - 1; savePages(); }
    renderSectionTree(); showPage();
  }
  function pageDepth(gi, idxs) {
    let d = 0, pid = pages[gi] && pages[gi].parentId, guard = 0;
    while (pid && guard++ < 10) {
      const parent = pages.findIndex(p => p.id === pid);
      if (parent < 0) break;
      d++; pid = pages[parent].parentId;
    }
    return Math.min(d, 3);
  }
  // 返回某页连同其所有子页（子孙）在 pages 中的下标，升序。用于复制/移动/合并/拖拽整棵子树。
  function subtreeIndices(gi) {
    const root = pages[gi];
    if (!root) return [];
    const ids = new Set();
    if (root.id) ids.add(root.id);
    const collect = id => {
      for (const p of pages) {
        if (p && p.parentId === id && p.id && !ids.has(p.id)) { ids.add(p.id); collect(p.id); }
      }
    };
    if (root.id) collect(root.id);
    const out = [gi];
    pages.forEach((p, i) => { if (p && p.id && ids.has(p.id) && i !== gi) out.push(i); });
    return out.sort((a, b) => a - b);
  }
  function clearPageDropIndicators() {
    document.querySelectorAll('#page-list .pt-item.drop-before, #page-list .pt-item.drop-after')
      .forEach(x => x.classList.remove('drop-before', 'drop-after'));
  }
  // 拖拽排序：只在同级页面之间允许，带子页的页面整棵子树一起移动。当前页用 id 跟踪，排序后仍选中同一页。
  function reorderPage(dragGi, targetGi, after) {
    ensurePageIds(pages);
    const drag = pages[dragGi], target = pages[targetGi];
    if (!drag || !target || dragGi === targetGi) return false;
    if ((drag.parentId || null) !== (target.parentId || null)) return false;
    const dragIdx = subtreeIndices(dragGi);
    if (dragIdx.indexOf(targetGi) >= 0) return false;   // 不能把页面拖进自己的子树
    const curId = pages[pageIndex] && pages[pageIndex].id;
    const targetIdx = subtreeIndices(targetGi);
    const anchor = pages[after ? targetIdx[targetIdx.length - 1] : targetGi];
    if (!anchor || !anchor.id) return false;
    const anchorId = anchor.id;
    const dragSet = new Set(dragIdx);
    const block = dragIdx.map(i => pages[i]);
    const rest = pages.filter((p, i) => !dragSet.has(i));
    const pos = rest.findIndex(p => p.id === anchorId);
    if (pos < 0) return false;
    rest.splice(after ? pos + 1 : pos, 0, ...block);
    pages = rest;
    const ci = curId ? pages.findIndex(p => p.id === curId) : -1;
    pageIndex = ci >= 0 ? ci : Math.max(0, Math.min(pageIndex, pages.length - 1));
    savePages();
    showPage();
    return true;
  }
  function renderPageList() {
    const list = document.getElementById('page-list');
    if (!list) return;
    list.innerHTML = '';
    const idxs = pagesIn(activeSection);
    const sec = findSection(activeSection) || sections[0];
    const color = (sec && sec.color) || '#8b5e3c';
    // 稳定 id（迁移旧数据没有 id 的页面），补完立即落盘，避免重载后父子关系失效
    let needSave = false;
    idxs.forEach(gi => { if (!pages[gi].id) { pages[gi].id = uid(); needSave = true; } });
    if (needSave) savePages();
    idxs.forEach(gi => {
      const d = document.createElement('div');
      const depth = pageDepth(gi, idxs);
      d.className = 'pt-item' + (gi === pageIndex ? ' active' : '') + (depth ? ' sub' : '');
      d.style.setProperty('--pt-color', color);
      d.style.paddingLeft = (10 + depth * 13) + 'px';
      d.dataset.pageId = pages[gi].id || '';
      d.dataset.index = String(gi);
      const lab = document.createElement('span');
      lab.className = 'pt-label'; lab.textContent = pageTitle(gi);
      lab.title = '双击重命名';
      lab.ondblclick = e => {
        e.stopPropagation();
        const n = prompt('页面标题', pageTitle(gi));
        if (n !== null) {
          pages[gi].title = n.trim() || pageTitle(gi);
          refreshAutoLinkLabelsForPage(pages[gi].id);
          savePages(); showPage();
        }
      };
      const more = document.createElement('button');
      more.className = 'pt-more'; more.title = '页面操作：复制 / 移动 / 合并 / 删除'; more.textContent = '⋯';
      more.onclick = e => { e.stopPropagation(); pageMenu(gi, more); };
      d.append(lab, more);
      d.onclick = () => { pageIndex = gi; savePages(); showPage(); };
      // 拖动排序（同级页面；带子页的页面整棵子树一起移动）
      d.draggable = true;
      d.addEventListener('dragstart', ev => {
        dragPageGi = gi;
        d.classList.add('dragging');
        try {
          ev.dataTransfer.effectAllowed = 'move';
          ev.dataTransfer.setData('text/plain', String(gi));
        } catch (e2) {}
      });
      d.addEventListener('dragend', () => {
        d.classList.remove('dragging');
        dragPageGi = null;
        clearPageDropIndicators();
      });
      d.addEventListener('dragover', ev => {
        if (dragPageGi === null || dragPageGi === gi) return;
        const drag = pages[dragPageGi], over = pages[gi];
        if (!drag || !over) return;
        if ((drag.parentId || null) !== (over.parentId || null)) return;   // 只在同级页之间排序，父子关系不乱
        if (subtreeIndices(dragPageGi).indexOf(gi) >= 0) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
        const r = d.getBoundingClientRect();
        const after = ev.clientY > r.top + r.height / 2;
        clearPageDropIndicators();
        d.classList.add(after ? 'drop-after' : 'drop-before');
      });
      d.addEventListener('dragleave', ev => { if (!d.contains(ev.relatedTarget)) d.classList.remove('drop-before', 'drop-after'); });
      d.addEventListener('drop', ev => {
        ev.preventDefault();
        const after = d.classList.contains('drop-after');
        const from = dragPageGi;
        d.classList.remove('drop-before', 'drop-after');
        dragPageGi = null;
        if (from === null || from === undefined || from === gi) return;
        reorderPage(from, gi, after);
      });
      list.appendChild(d);
    });
  }
  function pageMenu(gi, anchor) {
    document.querySelectorAll('.sec-pop').forEach(p => p.remove());
    const pop = document.createElement('div'); pop.className = 'sec-pop';
    const mk = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = e => { e.stopPropagation(); pop.remove(); fn(); }; return b; };
    pop.appendChild(mk('✎ 重命名', () => {
      ensurePageIds(pages);
      const n = prompt('页面标题', pageTitle(gi));
      if (n !== null) {
        pages[gi].title = n.trim() || pageTitle(gi);
        refreshAutoLinkLabelsForPage(pages[gi].id);
        savePages(); showPage();
      }
    }));
    pop.appendChild(mk('＋ 新建子页', () => addSubPage(gi)));
    pop.appendChild(mk('⧉ 复制页（含子页）', () => copyPage(gi)));
    pop.appendChild(mk('⇄ 移动到分区…', () => openMovePageDialog(gi)));
    pop.appendChild(mk('⤵ 合并到页面…', () => openMergePageDialog(gi)));
    pop.appendChild(mk('✧ 用模板新建页…', () => { pageIndex = gi; savePages(); showPage(); openTemplateNewPageDialog(); }));
    pop.appendChild(mk('⚙ 页面设置…', () => { pageIndex = gi; savePages(); showPage(); openPageSetup(); }));
    if (pages[gi].parentId) pop.appendChild(mk('↰ 升为顶级页', () => { pages[gi].parentId = null; savePages(); showPage(); }));
    pop.appendChild(mk('🗑 删除页', () => {
      if (pages.length <= 1) { alert('至少保留一页'); return; }
      if (!confirm('删除页面「' + pageTitle(gi) + '」？\n会先移入回收站，可随时恢复。')) return;
      ensurePageIds(pages);
      const removedIdx = new Set([gi]);
      const collect = id => { pages.forEach((p, i) => {
        if (p.parentId === id && p.id && !removedIdx.has(i)) { removedIdx.add(i); collect(p.id); }
      }); };
      collect(pages[gi].id);
      const removed = [];
      pages.forEach((p, i) => { if (removedIdx.has(i)) removed.push({ page: JSON.parse(JSON.stringify(p)), index: i }); });
      pushTrash({ type: 'pages', title: pageTitle(gi), pages: removed });
      pages = pages.filter((p, i) => !removedIdx.has(i));
      if (pageIndex >= pages.length) pageIndex = pages.length - 1;
      savePages(); syncSection();
    }));
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = Math.min(r.bottom + 2, window.innerHeight - 190) + 'px';
    pop.style.left = Math.max(4, r.left - 150) + 'px';
    setTimeout(() => { const close = e => { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener('click', close); } }; document.addEventListener('click', close); }, 0);
  }
  // ---------- P1 页面操作：复制 / 移动 / 合并 / 模板 / 页面设置 ----------
  // 复制：深拷贝当前页及全部子页，换新 id 并重映射 parentId，插入原页面组之后；当前页选中副本。
  function copyPage(gi) {
    ensurePageIds(pages);
    const src = pages[gi];
    if (!src) return;
    const idxs = subtreeIndices(gi);
    const srcPages = idxs.map(i => pages[i]);
    const idMap = new Map();
    srcPages.forEach(p => { if (p.id) idMap.set(p.id, uid()); });
    const copies = srcPages.map(p => {
      const cp = JSON.parse(JSON.stringify(p));   // 深层复制，风格字段/笔迹/卡片一并保留
      const oldId = p.id;
      cp.id = idMap.get(oldId) || uid();
      cp.parentId = (p.parentId && idMap.has(p.parentId)) ? idMap.get(p.parentId) : (p.parentId || null);
      if (oldId === src.id) cp.title = (p.title || pageTitle(gi)) + ' 副本';
      return cp;
    });
    const insertAt = Math.max(...idxs) + 1;
    const curId = pages[pageIndex] && pages[pageIndex].id;
    const wasCurrent = curId === src.id;
    pages.splice(insertAt, 0, ...copies);
    if (wasCurrent) pageIndex = insertAt;
    else {
      const ci = curId ? pages.findIndex(p => p.id === curId) : -1;
      pageIndex = ci >= 0 ? ci : Math.min(pageIndex, pages.length - 1);
    }
    savePages();
    showPage();
  }
  // 所有笔记本里的分区（含子分区），带完整路径，用于“移动到分区”选择器。
  function allSectionTargets() {
    const out = [];
    notebooks.forEach(nb => {
      const walk = (list, path) => {
        for (const s of (list || [])) {
          const p = path.concat(s.name);
          out.push({ nbId: nb.id, sectionId: s.id, path: p, label: nb.name + ' › ' + p.join(' › ') });
          walk(s.children || [], p);
        }
      };
      walk(nb.sections || [], []);
    });
    return out;
  }
  function openMovePageDialog(gi) {
    ensurePageIds(pages);
    const src = pages[gi];
    if (!src) return;
    const count = subtreeIndices(gi).length;
    const options = allSectionTargets()
      .filter(t => t.sectionId !== src.sectionId)
      .map(t => ({ value: t.sectionId, label: t.label }));
    if (!options.length) { alert('没有其他分区可移动'); return; }
    openPicker({
      title: '移动页面',
      hint: '把「' + pageTitle(gi) + '」' + (count > 1 ? '（含子页共 ' + count + ' 页）' : '') + '移动到：',
      options, okText: '移动',
      onOk: sectionId => doMovePage(gi, sectionId)
    });
  }
  // 移动：整棵子树换到目标分区末尾；根页面的父页留在原分区，因此 parentId 置空。
  // 若当前页在移动的子树里，则切到目标分区并保持该页选中；否则保持当前页不动。
  function doMovePage(gi, targetSectionId) {
    ensurePageIds(pages);
    const src = pages[gi];
    if (!src) return;
    const target = allSectionTargets().find(t => t.sectionId === targetSectionId);
    if (!target) { alert('目标分区不存在'); return; }
    if (targetSectionId === src.sectionId) return;
    const idxs = subtreeIndices(gi);
    const idxSet = new Set(idxs);
    const block = [pages[gi], ...idxs.filter(i => i !== gi).map(i => pages[i])];
    const curId = pages[pageIndex] && pages[pageIndex].id;
    const curMoved = !!(curId && block.some(p => p.id === curId));
    block[0].parentId = null;                    // 父页留在原分区 → 脱离父页
    block.forEach(p => { p.sectionId = targetSectionId; });
    const rest = pages.filter((p, i) => !idxSet.has(i));
    let at = rest.length;
    for (let i = rest.length - 1; i >= 0; i--) {
      if (rest[i].sectionId === targetSectionId) { at = i + 1; break; }
    }
    rest.splice(at, 0, ...block);
    pages = rest;
    if (curMoved) {
      activeNB = target.nbId;
      sections = activeNBObj().sections;
      activeSection = targetSectionId;
      localStorage.setItem(ACTIVE_NB_KEY, activeNB);
      localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
      pageIndex = pages.findIndex(p => p.id === curId);
    } else {
      const ci = curId ? pages.findIndex(p => p.id === curId) : -1;
      pageIndex = ci >= 0 ? ci : Math.min(pageIndex, pages.length - 1);
    }
    savePages();
    showPage();
  }
  // 页面内容包围盒（笔迹/文字/卡片；橡皮轨迹不可见，不计入）。用于合并时计算追加偏移和扩高。
  function pageContentBounds(pg) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, found = false;
    for (const s of (pg && pg.strokes) || []) {
      if (!s || s.tool === 'eraser') continue;
      const sw = Number(s.size) || 2;
      const hw = (s.tool === 'highlighter' ? sw * 4 : sw * 1.6) / 2;
      for (const p of s.points || []) {
        const x = Number(p.x), y = Number(p.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        minX = Math.min(minX, x - hw); minY = Math.min(minY, y - hw);
        maxX = Math.max(maxX, x + hw); maxY = Math.max(maxY, y + hw);
        found = true;
      }
    }
    const texts = (pg && pg.texts) || [];
    if (texts.length) {
      for (const t of texts) {
        const b = textBoxOf(t);
        for (const c of rotatedRectCorners(b.x, b.y, b.w, b.h, b.rot)) {
          minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
          maxX = Math.max(maxX, c.x); maxY = Math.max(maxY, c.y);
        }
        found = true;
      }
    }
    for (const c of (pg && pg.cards) || []) {
      if (!c) continue;
      const w = Number(c.w) || 0, h = Number(c.h) || 0;
      if (w <= 0 || h <= 0) continue;
      const x = Number(c.x) || 0, y = Number(c.y) || 0;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
      found = true;
    }
    return found ? { minX, minY, maxX, maxY } : null;
  }
  function shiftRecordY(rec, dy) {
    if (!rec) return;
    const y = parseFloat(rec.y);
    if (!Number.isFinite(y)) return;
    rec.y = (typeof rec.y === 'number') ? y + dy : (y + dy) + 'px';
  }
  function openMergePageDialog(gi) {
    ensurePageIds(pages);
    const src = pages[gi];
    if (!src) return;
    const sub = new Set(subtreeIndices(gi).map(i => pages[i].id));
    const info = allSectionInfo();
    const options = [];
    pages.forEach((pg, i) => {
      if (!pg || pg.id === src.id || sub.has(pg.id)) return;
      const si = info.get(pg.sectionId);
      if (!si) return;
      options.push({ value: pg.id, label: pageTitle(i) + ' — ' + si.nb.name + ' › ' + si.path.join(' › ') });
    });
    if (!options.length) { alert('没有可合并的其他页面'); return; }
    openPicker({
      title: '合并到页面',
      hint: '把「' + pageTitle(gi) + '」的笔迹、文字和卡片追加到目标页面下方；当前页' +
        (sub.size > 1 ? '及其子页' : '') + '会移入回收站，可恢复。',
      options, okText: '合并',
      onOk: targetId => mergePageInto(gi, targetId)
    });
  }
  // 合并：深拷贝源页内容，按“目标内容底部 + 间距”的偏移量追加到目标页；
  // 目标页高度（必要时宽度）自动增大；源页（含子页）整组进入回收站，数据不丢。
  function mergePageInto(gi, targetId) {
    ensurePageIds(pages);
    const src = pages[gi];
    const target = pages.find(p => p.id === targetId);
    if (!src || !target || src === target) return;
    const srcSub = subtreeIndices(gi);
    const removedIds = new Set(srcSub.map(i => pages[i].id));
    if (removedIds.has(target.id)) { alert('不能合并到自己的子页'); return; }
    const curId = pages[pageIndex] && pages[pageIndex].id;
    const curRemoved = !!(curId && removedIds.has(curId));
    const sb = pageContentBounds(src);
    const tb = pageContentBounds(target);
    let offsetY = 0;
    if (sb) offsetY = Math.round((tb ? tb.maxY : 0) + 60 - sb.minY);

    const tStrokes = target.strokes || (target.strokes = []);
    const tTexts = target.texts || (target.texts = []);
    const tCards = target.cards || (target.cards = []);
    if (Array.isArray(src.strokes)) {
      for (const s of JSON.parse(JSON.stringify(src.strokes))) {
        for (const p of (s.points || [])) p.y = (Number(p.y) || 0) + offsetY;
        tStrokes.push(s);
      }
    }
    if (Array.isArray(src.texts)) {
      for (const t of JSON.parse(JSON.stringify(src.texts))) {
        shiftRecordY(t, offsetY);
        tTexts.push(t);
      }
    }
    if (Array.isArray(src.cards)) {
      for (const c of JSON.parse(JSON.stringify(src.cards))) {
        c.y = (Number(c.y) || 0) + offsetY;
        delete c._img;
        tCards.push(c);
      }
    }
    if (sb) {
      // 合并后目标页可能变高/变宽：只增不减，保留原有边距与上限（目标页可能不是当前页）。
      const needW = Math.max(sb.maxX, tb ? tb.maxX : 0) + 40;
      const needH = Math.max(sb.maxY + offsetY, tb ? tb.maxY : 0) + 80;
      growPageRecord(target, needW, needH, { marginX: 0, marginY: 0, chunk: 0 });
    }
    const removed = srcSub.map(i => ({ page: JSON.parse(JSON.stringify(pages[i])), index: i }));
    const title = pageTitle(gi);
    pushTrash({ type: 'pages', title, pages: removed });
    pages = pages.filter(p => !removedIds.has(p.id));
    if (curRemoved) {
      const tsec = target.sectionId;
      const nb = notebooks.find(n => allSections(n.sections).some(x => x.node.id === tsec));
      if (nb) {
        activeNB = nb.id; sections = nb.sections; activeSection = tsec;
        localStorage.setItem(ACTIVE_NB_KEY, activeNB);
        localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
      }
      pageIndex = pages.findIndex(p => p.id === targetId);
    } else {
      const ci = curId ? pages.findIndex(p => p.id === curId) : -1;
      pageIndex = ci >= 0 ? ci : Math.min(pageIndex, pages.length - 1);
    }
    if (pageIndex < 0) pageIndex = Math.max(0, pages.length - 1);
    savePages();
    showPage();
  }
  // 模板示例文字 → 页面文字记录。offsetY 用于非空页“追加到底部”。
  function templateTextRecords(tpl, offsetY) {
    return (tpl.texts || []).map(t => ({
      x: t.x + 'px', y: (t.y + (offsetY || 0)) + 'px',
      size: t.size + 'px', color: t.color || '#4a4238', text: t.text
    }));
  }
  function templateAppendOffset(pg, tpl) {
    const b = pageContentBounds(pg);
    if (!b || !tpl.texts || !tpl.texts.length) return 0;
    const top = Math.min(...tpl.texts.map(t => t.y));
    return Math.round(b.maxY + 60 - top);
  }
  // 只追加模板示例文字，绝不覆盖/删除现有内容。非空页必须 allowConfirm 且用户确认。
  function addTemplateContent(pg, tid, allowConfirm) {
    const tpl = PAGE_TEMPLATES[tid];
    if (!tpl || !tpl.texts || !tpl.texts.length) return { ok: true, added: false };
    let offsetY = 0;
    if (!pageIsEmpty(pg)) {
      if (!allowConfirm) return { ok: false, skipped: true };
      const ok = confirm('当前页面已有内容。\n模板「' + tpl.name + '」只会在现有内容下方追加模板文字，' +
        '不会删除或覆盖任何笔迹、文字和卡片。\n继续追加吗？');
      if (!ok) return { ok: true, added: false, skipped: true };
      offsetY = templateAppendOffset(pg, tpl);
    }
    pg.texts = pg.texts || [];
    pg.texts.push(...templateTextRecords(tpl, offsetY));
    return { ok: true, added: true };
  }
  function createPageWithTemplate(tid) {
    const tpl = PAGE_TEMPLATES[tid];
    if (!tpl) return;
    const idxs = pagesIn(activeSection);
    const k = idxs.indexOf(pageIndex);
    const at = k >= 0 ? (Math.max(...subtreeIndices(pageIndex)) + 1) : pages.length;
    const pg = {
      id: uid(), strokes: [], texts: [], cards: [], sectionId: activeSection,
      title: tpl.title || '', parentId: null, bg: tpl.bg, template: tid
    };
    if (tpl.texts && tpl.texts.length) pg.texts.push(...templateTextRecords(tpl, 0));
    pages.splice(at, 0, pg);
    pageIndex = at;
    savePages();
    showPage();
  }
  function openTemplateNewPageDialog() {
    const options = Object.keys(PAGE_TEMPLATES).map(id => ({
      value: id,
      label: PAGE_TEMPLATES[id].name + (PAGE_TEMPLATES[id].texts ? '（含示例文字）' : '')
    }));
    openPicker({
      title: '用模板新建页',
      hint: '在当前页之后新建一页并应用模板，不会改动现有页面。',
      options, okText: '新建',
      onOk: createPageWithTemplate
    });
  }
  // 通用选择器弹窗（移动分区 / 合并目标 / 新建页模板）
  let pickerOnOk = null;
  function openPicker(opts) {
    const m = document.getElementById('picker-modal');
    if (!m) return;
    document.getElementById('picker-title').textContent = opts.title || '请选择';
    document.getElementById('picker-hint').textContent = opts.hint || '';
    const body = document.getElementById('picker-body');
    body.innerHTML = '';
    const sel = document.createElement('select');
    sel.id = 'picker-select';
    (opts.options || []).forEach(o => {
      const op = document.createElement('option');
      op.value = o.value; op.textContent = o.label;
      sel.appendChild(op);
    });
    body.appendChild(sel);
    const okBtn = document.getElementById('picker-ok');
    okBtn.textContent = opts.okText || '确定';
    okBtn.disabled = !(opts.options && opts.options.length);
    pickerOnOk = opts.onOk || null;
    m.classList.remove('hidden');
    setTimeout(() => { try { sel.focus(); } catch (e) {} }, 0);
  }
  const pickerModalEl = document.getElementById('picker-modal');
  if (pickerModalEl) {
    document.getElementById('picker-cancel').onclick = () => {
      pickerModalEl.classList.add('hidden');
      pickerOnOk = null;
    };
    document.getElementById('picker-ok').onclick = () => {
      const sel = document.getElementById('picker-select');
      const v = sel ? sel.value : '';
      const fn = pickerOnOk;
      pickerModalEl.classList.add('hidden');
      pickerOnOk = null;
      if (fn && v) fn(v);
    };
  }
  // 页面设置弹窗：背景 / 颜色 / 尺寸预设+自定义 / 模板
  function buildPageColorPresets() {
    const host = document.getElementById('ps-color-presets');
    if (!host) return;
    host.innerHTML = '';
    PAGE_COLOR_PRESETS.forEach(c => {
      const s = document.createElement('span');
      s.className = 'ps-swatch'; s.style.background = c; s.title = c; s.dataset.color = c;
      s.onclick = () => {
        const inp = document.getElementById('ps-color');
        if (inp) inp.value = c;
        const val = document.getElementById('ps-color-val');
        if (val) val.textContent = c.toUpperCase();
        host.querySelectorAll('.ps-swatch').forEach(x => x.classList.toggle('active', x.dataset.color === c));
      };
      host.appendChild(s);
    });
  }
  function openPageSetup() {
    const m = document.getElementById('page-setup-modal');
    if (!m) return;
    const pg = curPage();
    document.getElementById('ps-bg').value = pageBgOf(pg);
    document.getElementById('ps-template').value = '';
    const color = pageColorOf(pg);
    document.getElementById('ps-color').value = color;
    document.getElementById('ps-color-val').textContent = color.toUpperCase();
    document.querySelectorAll('#ps-color-presets .ps-swatch')
      .forEach(x => x.classList.toggle('active', x.dataset.color === color));
    const w = pageWidth(pg), h = pageHeight(pg);
    document.getElementById('ps-width').value = w;
    document.getElementById('ps-height').value = h;
    const preset = Object.keys(PAGE_SIZE_PRESETS)
      .find(k => PAGE_SIZE_PRESETS[k].w === w && PAGE_SIZE_PRESETS[k].h === h);
    document.getElementById('ps-size-preset').value = preset || 'custom';
    const ae = document.getElementById('ps-auto-extend');
    if (ae) ae.checked = autoExtend;
    const hint = document.getElementById('ps-hint');
    if (hint) {
      const cb = pageContentBounds(pg);
      hint.textContent = '改变纸张大小不会缩放或删除任何内容，坐标保持不变；' +
        (cb ? ('当前内容延伸到 x≈' + Math.ceil(cb.maxX) + '、y≈' + Math.ceil(cb.maxY) +
               ' px，页面不会小于内容范围 + ' + PAGE_EXTEND_MARGIN + ' px 留白。') :
               '页面不会小于内容范围 + ' + PAGE_EXTEND_MARGIN + ' px 留白；最大 ' + PAGE_MAX_W + ' × ' + PAGE_MAX_H + '。');
    }
    m.classList.remove('hidden');
  }
  buildPageColorPresets();
  const pageSetupModalEl = document.getElementById('page-setup-modal');
  if (pageSetupModalEl) {
    const psBg = document.getElementById('ps-bg');
    const psTpl = document.getElementById('ps-template');
    const psColor = document.getElementById('ps-color');
    const psW = document.getElementById('ps-width');
    const psH = document.getElementById('ps-height');
    const psPreset = document.getElementById('ps-size-preset');
    const syncPreset = () => {
      const w = parseInt(psW.value, 10), h = parseInt(psH.value, 10);
      const hit = Object.keys(PAGE_SIZE_PRESETS)
        .find(k => PAGE_SIZE_PRESETS[k].w === w && PAGE_SIZE_PRESETS[k].h === h);
      psPreset.value = hit || 'custom';
    };
    psPreset.onchange = () => {
      const p = PAGE_SIZE_PRESETS[psPreset.value];
      if (p) { psW.value = p.w; psH.value = p.h; }
    };
    psW.oninput = syncPreset;
    psH.oninput = syncPreset;
    psColor.oninput = () => {
      document.getElementById('ps-color-val').textContent = String(psColor.value || '').toUpperCase();
    };
    psTpl.onchange = () => {
      const tpl = PAGE_TEMPLATES[psTpl.value];
      if (tpl) psBg.value = tpl.bg;   // 选中模板时同步其默认纸张背景；之后仍可手动改背景
    };
    const btnSetup = document.getElementById('btn-page-setup');
    if (btnSetup) btnSetup.onclick = openPageSetup;
    document.getElementById('ps-cancel').onclick = () => pageSetupModalEl.classList.add('hidden');
    document.getElementById('ps-apply').onclick = () => {
      const pg = curPage();
      let w = parseInt(psW.value, 10); if (!Number.isFinite(w)) w = pageWidth(pg);
      let h = parseInt(psH.value, 10); if (!Number.isFinite(h)) h = pageHeight(pg);
      w = clampNum(w, PAGE_MIN_W, PAGE_MAX_W);
      h = clampNum(h, PAGE_MIN_H, PAGE_MAX_H);
      // 不允许缩小到内容之外：只有请求尺寸小于内容边界时才向上钳制到“内容右/下边界 + 留白”，
      // 并提示（绝不裁剪内容）；内容本来放得下时尊重用户输入的尺寸。
      let clampedToContent = false;
      const cb = pageContentBounds(pg);
      if (cb) {
        const needW = Math.min(PAGE_MAX_W, Math.ceil(cb.maxX + PAGE_EXTEND_MARGIN));
        const needH = Math.min(PAGE_MAX_H, Math.ceil(cb.maxY + PAGE_EXTEND_MARGIN));
        if (w < Math.ceil(cb.maxX)) { w = needW; clampedToContent = true; }
        if (h < Math.ceil(cb.maxY)) { h = needH; clampedToContent = true; }
      }
      let bg = psBg.value;
      if (PAGE_BG_VALUES.indexOf(bg) < 0) bg = pageBgOf(pg);
      let color = String(psColor.value || '').toLowerCase();
      if (!PAGE_COLOR_RE.test(color)) color = pageColorOf(pg);
      pg.bg = bg; pg.color = color; pg.width = w; pg.height = h;
      const ae = document.getElementById('ps-auto-extend');
      if (ae) setAutoExtend(ae.checked);
      const tid = psTpl.value;
      let templateAdded = false;
      if (tid && PAGE_TEMPLATES[tid]) {
        pg.template = tid;
        const tr = addTemplateContent(pg, tid, true);   // 非空页会先确认；只追加不覆盖
        templateAdded = !!(tr && tr.added);
      }
      if (autoExtend && templateAdded) {
        const nb = pageContentBounds(pg);
        if (nb) growPageRecord(pg, nb.maxX, nb.maxY);
      }
      pageSetupModalEl.classList.add('hidden');
      savePages();
      showPage();
      if (clampedToContent) showToast('页面尺寸不能小于现有内容，已自动调整为 ' + pageWidth(pg) + ' × ' + pageHeight(pg) + ' px');
    };
  }

  function addSubPage(parentGi) {
    const at = parentGi + 1;
    pages.splice(at, 0, { id: uid(), strokes: [], texts: [], cards: [], sectionId: activeSection,
                          title: '子页', parentId: pages[parentGi].id });
    pageIndex = at; savePages(); showPage();
  }
  document.getElementById('btn-add-tab').onclick = () => document.getElementById('btn-new-page').click();
  document.getElementById('btn-new-subpage').onclick = () => {
    const idxs = pagesIn(activeSection), k = idxs.indexOf(pageIndex);
    if (k < 0) { alert('请先在当前分区选一页'); return; }
    addSubPage(idxs[k]);
  };
  function updateStatus() {
    const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    const idxs = pagesIn(activeSection);
    const li = idxs.indexOf(pageIndex) + 1;
    set('status-page', '第 ' + (li || 1) + ' 页，共 ' + idxs.length + ' 页 · ' + sectionPath(activeSection).join(' › '));
    set('status-bg', bgNames[pageBgOf(curPage())] || '横线纸');
    const sbg = document.getElementById('status-bg');
    if (sbg) sbg.title = '纸张 ' + pageWidth(curPage()) + ' × ' + pageHeight(curPage()) + ' px';
    const ssz = document.getElementById('status-size');
    const wNow = pageWidth(curPage()), hNow = pageHeight(curPage());
    if (autoExtend) {
      // 无限画布模式：当前尺寸只是“已经铺好的纸”，不是上限。
      set('status-size', '∞ 无限画布 · ' + wNow + ' × ' + hNow);
      if (ssz) {
        ssz.classList.add('infinite');
        ssz.title = '无限画布：滚轮/滚动条/触控板滚动或书写到右/下边缘会自动继续加纸；当前已铺 ' +
          wNow + ' × ' + hNow + ' px，实用上限 ' + PAGE_MAX_W + ' × ' + PAGE_MAX_H + ' px';
      }
    } else {
      set('status-size', wNow + ' × ' + hNow + ' px');
      if (ssz) {
        ssz.classList.remove('infinite');
        ssz.title = '当前页纸张大小（逻辑像素）；自动延伸已关闭（视图 → 页面设置可开启）；最大 ' +
          PAGE_MAX_W + ' × ' + PAGE_MAX_H + ' px';
      }
    }
    set('status-ai', aiOn ? 'AI 已启用' : 'AI 已关闭');
    const t = pageTitle(pageIndex);
    set('page-tab', t);
    const doc = document.getElementById('tb-doc');
    if (doc) doc.textContent = activeNBObj().name + ' › ' + sectionPath(activeSection).join(' › ');
    const pt = document.getElementById('paper-title');
    if (pt) { pt.value = t; pt.dataset.idx = pageIndex; }
  }
  function switchRibbon(tab) {
    document.querySelectorAll('.rtab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    document.querySelectorAll('.ribbon-page').forEach(p =>
      p.classList.toggle('active', p.dataset.ribbon === tab.dataset.ribbon));
  }
  document.querySelectorAll('.rtab').forEach(tab => { tab.onclick = () => switchRibbon(tab); });
  document.getElementById('btn-add-section').onclick = () => addSection(null);

  // ---------- 全屏模式「笔记」抽屉（切换笔记本 / 分区 / 页面） ----------
  function renderFocusNotes() {
    const nbSel = document.getElementById('focus-nb-select');
    if (nbSel) {
      nbSel.innerHTML = '';
      notebooks.forEach(n => {
        const o = document.createElement('option');
        o.value = n.id; o.textContent = n.name;
        nbSel.appendChild(o);
      });
      nbSel.value = activeNB;
    }
    const treeHost = document.getElementById('focus-section-tree');
    if (treeHost) {
      treeHost.innerHTML = '';
      const walk = (list, depth) => {
        for (const s of list) {
          const row = document.createElement('div');
          row.className = 'fn-sec-row' + (s.id === activeSection ? ' active' : '');
          row.style.paddingLeft = (10 + depth * 14) + 'px';
          const dot = document.createElement('span'); dot.className = 'fn-sec-dot'; dot.style.background = s.color || '#8b5e3c';
          const name = document.createElement('span'); name.className = 'fn-sec-name'; name.textContent = s.name;
          const cnt = document.createElement('span'); cnt.className = 'fn-sec-count'; cnt.textContent = pagesIn(s.id).length || '';
          row.append(dot, name, cnt);
          row.onclick = () => { activeSection = s.id; localStorage.setItem(ACTIVE_SEC_KEY, s.id); syncSection(); };
          treeHost.appendChild(row);
          if (s.children && s.children.length) walk(s.children, depth + 1);
        }
      };
      walk(sections, 0);
    }
    const pageHost = document.getElementById('focus-page-list');
    if (pageHost) {
      pageHost.innerHTML = '';
      const idxs = pagesIn(activeSection);
      idxs.forEach(gi => {
        const d = document.createElement('div');
        d.className = 'fn-page-row' + (gi === pageIndex ? ' active' : '');
        d.textContent = pageTitle(gi);
        d.onclick = () => { pageIndex = gi; savePages(); showPage(); };
        pageHost.appendChild(d);
      });
      if (!idxs.length) {
        const e = document.createElement('div'); e.className = 'fn-empty'; e.textContent = '（此分区暂无页面）';
        pageHost.appendChild(e);
      }
    }
  }
  function toggleFocusNotes(force) {
    const drawer = document.getElementById('focus-notes');
    if (!drawer) return;
    const show = (force !== undefined) ? force : drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !show);
    if (show) renderFocusNotes();
  }
  const fnotesBtn = document.getElementById('focus-notes-btn');
  if (fnotesBtn) fnotesBtn.onclick = () => toggleFocusNotes();
  const fnotesClose = document.getElementById('focus-notes-close');
  if (fnotesClose) fnotesClose.onclick = () => toggleFocusNotes(false);
  const fnb = document.getElementById('focus-nb-select');
  if (fnb) fnb.onchange = e => {
    activeNB = e.target.value;
    localStorage.setItem(ACTIVE_NB_KEY, activeNB);
    sections = activeNBObj().sections;
    activeSection = sections[0].id;
    localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
    syncSection();
  };
  const fnew = document.getElementById('focus-new-page');
  if (fnew) fnew.onclick = () => { document.getElementById('btn-new-page').click(); renderFocusNotes(); };
  const fsec = document.getElementById('focus-new-section');
  if (fsec) fsec.onclick = () => { addSection(null); renderFocusNotes(); };
  const paperTitleInput = document.getElementById('paper-title');
  paperTitleInput.onchange = () => {
    const v = paperTitleInput.value.trim();
    if (pages[pageIndex]) {
      pages[pageIndex].title = v || '无标题页';
      refreshAutoLinkLabelsForPage(pages[pageIndex].id);
      savePages();
    }
    showPage();
  };
  paperTitleInput.onkeydown = e => { if (e.key === 'Enter') paperTitleInput.blur(); };

  // ---------- 翻页 ----------
  function showPage() {
    flushActiveTextEditor();   // P1-D：翻页前先提交正在编辑的文字（空块会被清理）
    clearSelection();
    const idxs = pagesIn(activeSection);
    const li = idxs.indexOf(pageIndex) + 1;
    document.getElementById('page-indicator').textContent = (li || 1);
    applyPageStyle();
    resize();   // 按当前页的宽高/颜色/背景重设画布；内容坐标保持不变
    centerPaper();   // 翻页/应用设置后重新水平居中（自动延伸过程中不会重新居中）
    markLayoutChange();   // 翻页时滚动位置被钳制不算用户滚动
    renderNBSelect(); renderSectionTree(); renderPageList(); updateStatus();
    refreshNotebookAIPanels();
    renderTexts(); renderCards();
    const blm = document.getElementById('backlinks-modal');
    if (blm && !blm.classList.contains('hidden')) renderBacklinks();
  }
  // 在当前分区内翻页 / 新建页
  document.getElementById('btn-next-page').onclick = () => {
    const idxs = pagesIn(activeSection), k = idxs.indexOf(pageIndex);
    if (k < idxs.length - 1) pageIndex = idxs[k+1];
    else { pages.push({ strokes: [], texts: [], cards: [], sectionId: activeSection }); pageIndex = pages.length - 1; savePages(); }
    showPage();
  };
  document.getElementById('btn-prev-page').onclick = () => {
    const idxs = pagesIn(activeSection), k = idxs.indexOf(pageIndex);
    if (k > 0) { pageIndex = idxs[k-1]; showPage(); }
  };
  document.getElementById('btn-new-page').onclick = () => {
    const idxs = pagesIn(activeSection), k = idxs.indexOf(pageIndex);
    const at = k < 0 ? pages.length : (idxs[k] + 1);
    pages.splice(at, 0, { strokes: [], texts: [], cards: [], sectionId: activeSection });
    pageIndex = at; savePages(); showPage();
  };

  // ---------- OneNote 式画笔粗细选择器（Draw 功能区 / 全屏悬浮栏共用） ----------
  const SIZE_MIN = 1, SIZE_MAX = 24;
  const SIZE_PRESETS = [
    { v: 1, name: '特细' }, { v: 2, name: '细' }, { v: 3, name: '中' }, { v: 4, name: '中粗' },
    { v: 6, name: '粗' }, { v: 8, name: '加粗' }, { v: 12, name: '特粗' }, { v: 16, name: '超粗' }, { v: 24, name: '极粗' }
  ];
  let sizePickerAnchor = null;
  function sizePresetFor(n) {
    for (const p of SIZE_PRESETS) if (p.v === n) return p;
    return null;
  }
  function sizePresetName(n) { const p = sizePresetFor(n); return p ? p.name : '自定义'; }
  function safePreviewColor() {
    return /^#[0-9a-fA-F]{6}$/.test(currentColor || '') ? currentColor : '#1f2937';
  }
  // 预览的线宽：钢笔 1:1，荧光笔约为实际笔宽的 4 倍（半透明），橡皮为虚线轮廓；
  // 紧凑按钮内再等比收窄，避免 24px 预设把按钮撑破。
  function sizePreviewMetrics(n, compact) {
    if (currentTool === 'highlighter') {
      return { cls: 'is-highlighter', h: compact ? Math.max(2, Math.min(12, Math.round(n * 2))) : Math.max(3, Math.min(30, Math.round(n * 4))) };
    }
    if (currentTool === 'eraser') {
      return { cls: 'is-eraser', h: compact ? Math.max(6, Math.min(12, Math.round(n * 2))) : Math.max(8, Math.min(30, Math.round(n * 6))) };
    }
    return { cls: '', h: compact ? Math.max(1, Math.min(12, n)) : Math.max(1, Math.min(30, n)) };
  }
  function paintSizeSample(host, n, compact) {
    if (!host) return;
    const m = sizePreviewMetrics(n, compact);
    host.classList.remove('is-highlighter', 'is-eraser');
    if (m.cls) host.classList.add(m.cls);
    const line = host.querySelector('.size-sample-line') || host;
    line.style.height = m.h + 'px';
    if (m.cls === 'is-eraser') {
      line.style.background = '';
      line.style.opacity = '1';
    } else {
      line.style.background = safePreviewColor();
      line.style.opacity = m.cls === 'is-highlighter' ? '0.4' : '1';
    }
  }
  function sizeOptionHTML(n, name, selected) {
    const m = sizePreviewMetrics(n, false);
    const style = 'height:' + m.h + 'px;' + (m.cls === 'is-eraser' ? '' : 'background:' + safePreviewColor() + ';')
      + (m.cls === 'is-highlighter' ? 'opacity:.35;' : '');
    return '<button type="button" class="sp-opt' + (selected ? ' selected' : '') + '" role="option" aria-selected="' + (selected ? 'true' : 'false')
      + '" data-size="' + n + '" title="' + name + ' ' + n + ' px">'
      + '<span class="sp-sample ' + m.cls + '"><span class="sp-sample-line" style="' + style + '"></span></span>'
      + '<span class="sp-name">' + name + ' ' + n + 'px</span></button>';
  }
  function renderSizePicker() {
    const pop = document.getElementById('size-picker');
    if (!pop) return;
    const items = SIZE_PRESETS.map(p => ({ v: p.v, name: p.name, custom: false }));
    if (!sizePresetFor(brushSize)) items.push({ v: brushSize, name: '自定义', custom: true });
    items.sort((a, b) => a.v - b.v);
    let html = '<div class="sp-head"><span class="sp-head-title">画笔粗细</span><span class="sp-tool">'
      + (currentTool === 'highlighter' ? '荧光笔' : currentTool === 'eraser' ? '橡皮' : currentTool === 'text' ? '文字' : '钢笔')
      + '</span></div><div class="sp-list" role="listbox" aria-label="画笔粗细">';
    for (const p of items) html += sizeOptionHTML(p.v, p.custom ? '自定义' : p.name, p.v === brushSize);
    html += '</div><div class="sp-custom"><label for="sp-custom-input">自定义</label>'
      + '<input type="number" id="sp-custom-input" min="1" max="24" step="1" inputmode="numeric" value="' + brushSize + '" aria-label="自定义画笔粗细（1-24）">'
      + '<span>px</span><button type="button" id="sp-custom-apply">应用</button></div>';
    pop.innerHTML = html;
    pop.querySelectorAll('.sp-opt').forEach(b => {
      b.onclick = ev => {
        ev.preventDefault(); ev.stopPropagation();
        const v = parseInt(b.dataset.size, 10);
        if (Number.isFinite(v)) setSize(v);
        closeSizePicker();
      };
    });
    const input = pop.querySelector('#sp-custom-input');
    const apply = pop.querySelector('#sp-custom-apply');
    const doApply = () => {
      const v = parseInt(input && input.value, 10);
      if (!Number.isFinite(v) || v < SIZE_MIN || v > SIZE_MAX) {
        showToast('粗细请输入 1–24 之间的整数');
        if (input) input.focus();
        return;
      }
      setSize(v);
      closeSizePicker();
    };
    if (apply) apply.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); doApply(); };
    if (input) input.onkeydown = ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); doApply(); }
    };
  }
  function updateSizePreviews() {
    const name = sizePresetName(brushSize);
    const nm = document.getElementById('size-name'); if (nm) nm.textContent = name;
    const fn = document.getElementById('focus-size-name'); if (fn) fn.textContent = name;
    const sv = document.getElementById('size-val'); if (sv) sv.textContent = String(brushSize);
    const fv = document.getElementById('focus-size-val'); if (fv) fv.textContent = String(brushSize);
    paintSizeSample(document.getElementById('size-btn-sample'), brushSize, true);
    paintSizeSample(document.getElementById('focus-size-sample'), brushSize, true);
    const pop = document.getElementById('size-picker');
    if (pop && !pop.classList.contains('hidden')) renderSizePicker();
  }
  function closeSizePicker() {
    const pop = document.getElementById('size-picker');
    if (pop) { pop.classList.add('hidden'); pop.setAttribute('aria-hidden', 'true'); }
    if (sizePickerAnchor) sizePickerAnchor.setAttribute('aria-expanded', 'false');
    sizePickerAnchor = null;
  }
  function positionSizePicker(pop, anchor) {
    pop.style.left = '0px'; pop.style.top = '0px';
    const pr = pop.getBoundingClientRect();
    const ar = anchor.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight, pad = 8;
    let left, top;
    if (anchor.closest && anchor.closest('#focus-tools')) {
      // 全屏悬浮栏在屏幕左侧竖排，弹层优先出现在它右边
      left = ar.right + 8;
      if (left + pr.width > vw - pad) left = Math.max(pad, ar.left - pr.width - 8);
      top = ar.top + ar.height / 2 - pr.height / 2;
    } else {
      left = ar.left;
      if (left + pr.width > vw - pad) left = vw - pad - pr.width;
      left = Math.max(pad, left);
      top = ar.bottom + 6;
      if (top + pr.height > vh - pad) top = ar.top - pr.height - 6;
    }
    top = Math.max(pad, Math.min(vh - pad - pr.height, top));
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }
  function openSizePicker(anchor) {
    const pop = document.getElementById('size-picker');
    if (!pop || !anchor) return;
    if (sizePickerAnchor === anchor && !pop.classList.contains('hidden')) { closeSizePicker(); return; }
    if (sizePickerAnchor) sizePickerAnchor.setAttribute('aria-expanded', 'false');
    sizePickerAnchor = anchor;
    renderSizePicker();
    pop.classList.remove('hidden');
    pop.setAttribute('aria-hidden', 'false');
    anchor.setAttribute('aria-expanded', 'true');
    positionSizePicker(pop, anchor);
  }
  (function initSizePicker() {
    const btn = document.getElementById('size-picker-btn');
    const fbtn = document.getElementById('focus-size-btn');
    if (btn) btn.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); openSizePicker(btn); });
    if (fbtn) fbtn.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); openSizePicker(fbtn); });
    const pop = document.getElementById('size-picker');
    if (pop) {
      ['pointerdown', 'pointerup', 'mousedown', 'click', 'touchstart'].forEach(t =>
        pop.addEventListener(t, ev => { ev.stopPropagation(); }, { passive: false }));
    }
    document.addEventListener('pointerdown', ev => {
      const p = document.getElementById('size-picker');
      if (!p || p.classList.contains('hidden')) return;
      const t = ev.target;
      if (p.contains(t)) return;
      if (sizePickerAnchor && sizePickerAnchor.contains(t)) return;
      closeSizePicker();
    }, true);
    // 捕获阶段先处理 Esc：只关弹层，不退出全屏 / 不清空套索选区
    document.addEventListener('keydown', ev => {
      if (ev.key !== 'Escape') return;
      const p = document.getElementById('size-picker');
      if (!p || p.classList.contains('hidden')) return;
      ev.preventDefault(); ev.stopPropagation(); if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      closeSizePicker();
    }, true);
    window.addEventListener('resize', () => closeSizePicker());
    window.addEventListener('blur', () => closeSizePicker());
  })();

  // ---------- 工具切换 ----------
  function setTool(tool) {
    // 离开文字工具时结束文字编辑：提交当前内容、收起富文本工具栏。
    // （真实鼠标点击工具按钮时焦点本来就会离开文字块；这里补上键盘/程序化切换的情况。）
    if (tool !== 'text' && activeTxtEl) {
      flushActiveTextEditor();
      try { if (document.activeElement && document.activeElement.classList &&
                document.activeElement.classList.contains('txt')) document.activeElement.blur(); } catch (e) {}
      activeTxtEl = null; savedTxtEl = null; savedTxtRange = null;
      hideRichPop();
    }
    currentTool = tool;
    localStorage.setItem(TOOL_KEY, tool);
    document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
    board.style.cursor = currentTool === 'text' ? 'text' : (currentTool === 'lasso' ? 'cell' : 'crosshair');
    // 套索模式下文字块不抢指针事件，选区内拖动才能落到画布上做移动/缩放/旋转
    document.body.classList.toggle('lasso-tool', tool === 'lasso');
    if (!lassoing) drawSelection();
    updateRichToolbar();
    updateSizePreviews();
  }
  document.querySelectorAll('[data-tool]').forEach(btn => { btn.onclick = () => setTool(btn.dataset.tool); });
  const colors = ['#1f2937','#ef4444','#2563eb','#16a34a','#f59e0b','#7c3aed','#0ea5e9','#111827'];
  function setColor(color) {
    currentColor = color;
    localStorage.setItem(COLOR_KEY, color);
    document.querySelectorAll('.swatch').forEach(x => x.classList.toggle('active', x.dataset.color === color));
    updateSizePreviews();
  }
  function addSwatches(container) {
    if (!container) return;
    colors.forEach(c => {
      const s = document.createElement('div');
      s.className = 'swatch'; s.dataset.color = c; s.style.background = c;
      s.onclick = () => setColor(c);
      container.appendChild(s);
    });
  }
  addSwatches(document.getElementById('color-grid'));
  addSwatches(document.getElementById('focus-colors'));
  function setSize(v) {
    brushSize = Math.max(SIZE_MIN, Math.min(SIZE_MAX, parseInt(v, 10) || 3));
    localStorage.setItem(SIZE_KEY, String(brushSize));
    updateSizePreviews();
  }
  setTool(currentTool); setColor(currentColor); setSize(brushSize);

  // ---------- 背景样式 + AI 总开关 ----------
  // bgStyle 仍是全局默认（旧页面 / 新建时的缺省背景）。工具栏的背景下拉作用于当前页：
  // 同时写入当前页 bg 和全局默认，从而既保留旧的“全局换背景”体验，又能逐页保存。
  function applyBg() {
    if (PAGE_BG_VALUES.indexOf(bgStyle) < 0) bgStyle = 'ruled';
    localStorage.setItem(BG_KEY, bgStyle);
    applyPageStyle();
    updateStatus();
  }
  document.getElementById('bg-select').onchange = e => {
    bgStyle = e.target.value;
    curPage().bg = bgStyle;   // 显式写入当前页；未写 bg 的旧页仍跟随全局默认
    applyBg();
    savePages();
  };

  function applyAIToggle() {
    const btn = document.getElementById('btn-ai-toggle');
    btn.innerHTML = '<svg class="ic"><use href="#ic-robot"/></svg> AI：' + (aiOn ? '开' : '关');
    btn.classList.toggle('on', aiOn);
    btn.classList.toggle('off', !aiOn);
    document.getElementById('btn-ask').disabled = !aiOn;
    document.getElementById('btn-ai-send').disabled = !aiOn;
    updateNBChatSendState();
    const sg = document.getElementById('summary-generate');
    if (sg) sg.disabled = !aiOn || summaryBusy;
    const nbSum = document.getElementById('btn-nb-summary');
    if (nbSum) nbSum.disabled = !aiOn || summaryBusy;
    document.getElementById('canvas-area').classList.toggle('ai-disabled', !aiOn);
    localStorage.setItem(AI_ON_KEY, aiOn ? '1' : '0');
    updateStatus();
  }
  document.getElementById('btn-ai-toggle').onclick = () => {
    aiOn = !aiOn;
    applyAIToggle();
    if (!aiOn) clearSelection();
  };

  // ---------- AI ----------
  document.getElementById('btn-ask').onclick = () => {
    if (!aiOn) return;
    if (!selectedIdx.size) { alert('请先用套索工具圈选手写内容'); return; }
    showSelMenu();
  };
  // 底部提问/补充要求：有选区时问选区；没有选区时问当前页（只发当前页，不涉及其它页）。
  // 允许空文本发送：等价于让 AI 解释选区或当前页。
  function sendAICustom() {
    if (!aiOn) return;
    const input = document.getElementById('ai-custom');
    if (!input) return;
    const text = input.value.trim();
    if (selectedIdx.size) {
      input.value = '';
      askAI(text, true, 'explain');
      input.focus();
      return;
    }
    const cap = capturePageForAI();
    if (!cap.hasContent) {
      alert('当前页没有可发送的手写内容或文字：请先书写或输入文字，或先用套索圈选要问的内容');
      return;
    }
    input.value = '';
    askAI(text, false, 'explain', cap.image);
    input.focus();
  }
  document.getElementById('btn-ai-send').onclick = sendAICustom;
  (function bindAICustomEnter() {
    const input = document.getElementById('ai-custom');
    if (!input) return;
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.shiftKey) return;
      // 输入法组合期间的 Enter（选词/确认）不能当成发送，避免中文输入法误触
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      sendAICustom();
    });
  })();

  // 把选区单独渲染成白底图片（只含选中的笔迹/文字）
  function captureSelection() {
    const box = selectionBounds();
    if (!box) return null;
    const pad = 24;
    const w = Math.max(40, box.w + pad * 2), h = Math.max(40, box.h + pad * 2);
    // 选区图片同样限制像素预算，避免超大选区一次分配过大画布。
    const dpr = Math.max(0.1, Math.min(3, window.devicePixelRatio || 1,
      Math.sqrt(CANVAS_MAX_PIXELS / Math.max(1, w * h))));
    const c = document.createElement('canvas');
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const cx = c.getContext('2d');
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h);
    // 只画被选中的笔迹（与主画布同一套绘制逻辑，避免两处渲染不一致）
    const ss = strokes();
    const ox = box.x - pad, oy = box.y - pad;
    const sel = new Set([...selectedIdx].filter(i => typeof i === 'number'));
    // 两层重放：先选中荧光笔（垫底），再选中笔迹；橡皮擦按原顺序应用（还原擦除效果）
    let anySelected = false;
    const order = [];
    ss.forEach((s, i) => { if (sel.has(i) && s.tool === 'highlighter') { paintStroke(cx, s, ox, oy); anySelected = true; } });
    ss.forEach((s, i) => {
      if (s.tool === 'highlighter') return;
      if (sel.has(i) && s.tool !== 'eraser') { paintStroke(cx, s, ox, oy); anySelected = true; }
      else if (s.tool === 'eraser' && anySelected) paintStroke(cx, s, ox, oy);
    });
    // 选中文字
    const texts = curPage().texts;
    for (const i of selectedIdx) {
      if (typeof i !== 'string') continue;
      const t = texts[+i.slice(1)]; if (!t) continue;
      paintTextRecord(cx, t, box.x - pad, box.y - pad, 1);
    }
    return c.toDataURL('image/png');
  }

  function capturePageForAI() {
    // 白底（不含横线底纹）渲染当前页的笔迹 + 文字（含富文本），再裁剪到有内容的区域。
    // 返回 { image, hasContent }：hasContent 根据实际渲染像素判断，避免把空白页面发给 AI。
    const d = exportDprForPage(curPage());
    const exportCanvas = renderPageToCanvas(curPage(), {
      dpr: d, background: 'white', cards: false, useLiveBoard: true
    });
    return cropToContent(exportCanvas, d, true);
  }
  function captureRegion() {
    return capturePageForAI().image;
  }
  function cropToContent(canvas, renderDpr, withInfo) {
    const ctx2 = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const data = ctx2.getImageData(0,0,w,h).data;
    let minX=w,minY=h,maxX=0,maxY=0,found=false;
    for (let y=0;y<h;y+=2) for (let x=0;x<w;x+=2){
      const i=(y*w+x)*4;
      const r=data[i],g=data[i+1],b=data[i+2];
      if (r<230||g<230||b<230){ found=true; if(x<minX)minX=x; if(x>maxX)maxX=x; if(y<minY)minY=y; if(y>maxY)maxY=y; }
    }
    if(!found) {
      const emptyImage = canvas.toDataURL('image/png');
      return withInfo ? { image: emptyImage, hasContent: false } : emptyImage;
    }
    const pad=Math.round(40 * (renderDpr || dprPad()));
    minX=Math.max(0,minX-pad); minY=Math.max(0,minY-pad); maxX=Math.min(w,maxX+pad); maxY=Math.min(h,maxY+pad);
    const out=document.createElement('canvas');
    out.width=maxX-minX; out.height=maxY-minY;
    out.getContext('2d').drawImage(canvas,minX,minY,out.width,out.height,0,0,out.width,out.height);
    const image = out.toDataURL('image/png');
    return withInfo ? { image, hasContent: true } : image;
  }
  function dprPad(){ return window.devicePixelRatio||1; }

  async function askAI(customText, useSelection = false, action = '', preImage = null) {
    const selBox = useSelection ? selectionBounds() : null;   // 结果卡片“插入”按钮定位到原选区
    let img = preImage;
    if (!img) {
      if (useSelection) {
        img = captureSelection();
      } else {
        const cap = capturePageForAI();
        if (!cap.hasContent) {
          alert('当前页没有可发送的手写内容或文字：请先书写或输入文字，或先用套索圈选要问的内容');
          return;
        }
        img = cap.image;
      }
    }
    if (!img) { alert(useSelection ? '请先用套索工具圈选内容' : '当前页没有可发送的手写内容或文字'); return; }
    const card = addAICard('识别中…', 'pending', '✨');
    try {
      const body = { image: img, action };
      if (customText) body.custom = customText;
      const resp = await fetch('/api/think', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const data = await resp.json();
      if (!data.ok) throw new Error(data.error || '识别失败');
      updateAICard(card, data, action, selBox);
    } catch (e) {
      card.className = 'ai-card';
      card.innerHTML = `<span class="kind other">错误</span><div class="err">${escapeHtml(e.message)}</div>`;
    }
  }

  function addAICard(text, cls, kindIcon){
    const log = document.getElementById('ai-log');
    const card = document.createElement('div');
    card.className='ai-card';
    card.innerHTML = `<div class="pending">${escapeHtml(text)}</div>`;
    log.appendChild(card); log.scrollTop = log.scrollHeight;
    return card;
  }
  function fmtCost(v){ return '¥' + (Number(v)||0).toFixed(6); }
  function updateCostBadge(total, calls, peak){
    const b = document.getElementById('cost-badge');
    b.innerHTML = '<svg class="ic"><use href="#ic-coin"/></svg> 累计 ' + fmtCost(total) + ' · ' + (calls||0) + '次' + (peak ? ' · 高峰' : '');
    b.classList.toggle('peak', !!peak);
    b.title = 'AI 累计消耗（元）· 依据官方价格与实际 token 用量估算';
    const s = document.getElementById('status-cost');
    if (s) s.textContent = '本次会话 ' + fmtCost(total);
  }
  function updateAICard(card, data, action = '', selBox = null){
    const labels = {math_function:'函数',math_matrix:'矩阵/行列式',english:'英语',chinese:'中文',text:'文字',formula:'公式',other:'问答'};
    const cls = (data.kind==='english'?'english':data.kind==='chinese'?'chinese':data.kind==='other'?'other':'');
    const convert = (action === 'to_text' || action === 'to_formula');
    let html = `<span class="kind ${cls}">${labels[data.kind]||data.kind}</span>`;
    html += `<div class="answer">${escapeHtml(data.answer||'')}</div>`;
    if (action === 'to_formula' && data.render && !data.image)
      html += `<div class="answer">${escapeHtml(data.render)}</div>`;
    if (data.image) html += `<img src="${data.image}" alt="结果">`;
    if (data.warning) html += `<div class="warn">${escapeHtml(data.warning)}</div>`;
    const t = data.tokens || {};
    html += `<div class="cost-line">本次 ${fmtCost(data.cost)} · 输入 ${t.prompt_tokens||0} / 输出 ${t.completion_tokens||0} tokens`
          + `${data.peak?' · 高峰时段':''}</div>`;
    card.innerHTML = html;
    if (!convert) {
      // 原有 AI 结果的通用按钮（保持图像卡片 / 手写卡片行为不变）
      if (data.image) {
        const btn = document.createElement('button');
        btn.className = 'ai-to-card';
        btn.textContent = '存为图像卡片';
        btn.onclick = () => window.__inkpadAddCard(data.render || '', data.image);
        card.appendChild(btn);
        card._data = data;
      }
      if (data.answer) {
        const hb = document.createElement('button');
        hb.className = 'ai-to-card';
        hb.textContent = '写成手写卡片（文字）';
        hb.title = '只把文字讲解写成手写卡片：会自动去掉代码块和 LaTeX 公式，公式图请用「存为图像卡片」；优先用「我的笔迹」里的真实笔画，未训练的字用系统手写字体回退';
        hb.onclick = () => {
          if (window.__inkpadWriteHandwritten(data.answer)) return;
          if (lastHandwritingResult && lastHandwritingResult.error === 'empty') {
            alert('这条回答去掉代码块和公式后没有可写的文字讲解；公式图请点「存为图像卡片」');
          } else {
            alert('还没有可用的笔迹：先在纸上随意写几个字，或打开【我的笔迹】训练几个字（Draw → 我的笔迹）');
          }
        };
        card.appendChild(hb);
      }
    } else if (action === 'to_text') {
      if (data.answer) {
        const ib = document.createElement('button');
        ib.className = 'ai-to-card';
        ib.textContent = '插入为文字';
        ib.title = '在原选区位置插入可编辑文字块（保留原笔迹）';
        ib.onclick = () => insertTextFromSelection(data.answer, selBox);
        card.appendChild(ib);
      }
    } else if (action === 'to_formula') {
      if (data.render) {
        const fb = document.createElement('button');
        fb.className = 'ai-to-card';
        fb.textContent = '插入公式卡片';
        fb.title = '在原选区位置插入可移动、可缩放、可编辑 LaTeX 的公式卡片';
        fb.onclick = async () => {
          if (fb.disabled) return;
          let image = data.image || '';
          if (!image) {
            fb.disabled = true; fb.textContent = '渲染中…';
            const r = await renderFormulaImage(data.render);
            fb.disabled = false; fb.textContent = '插入公式卡片';
            if (!r.ok) { alert('公式渲染失败：' + (r.error || '请检查 LaTeX')); return; }
            image = r.image;
            data.image = image;
            if (!card.querySelector('img')) {
              const im = document.createElement('img'); im.src = image; im.alt = '结果';
              const before = card.querySelector('.warn') || card.querySelector('.cost-line');
              card.insertBefore(im, before || null);
            }
          }
          addFormulaCard(data.render, image, selBox);
        };
        card.appendChild(fb);
      }
    }
    updateCostBadge(data.total_cost, data.calls, data.peak);
    document.getElementById('ai-log').scrollTop = document.getElementById('ai-log').scrollHeight;
  }
  // ---------- 选区转换：AI 结果 → 可编辑文字块 / 公式卡片 ----------
  function selectionTextColor() {
    const counts = {};
    const ss = strokes();
    for (const i of selectedIdx) {
      if (typeof i !== 'number') continue;
      const s = ss[i];
      if (!s || !s.color || s.tool === 'eraser' || s.tool === 'highlighter') continue;
      counts[s.color] = (counts[s.color] || 0) + 1;
    }
    let best = currentColor, n = 0;
    for (const c in counts) if (counts[c] > n) { n = counts[c]; best = c; }
    return best;
  }
  function insertTextFromSelection(text, box) {
    const t = String(text == null ? '' : text).trim();
    if (!t) { alert('没有可插入的文字'); return; }
    const pg = curPage();
    pg.texts = pg.texts || [];
    const pos = box || viewportLogicalCenter();
    const size = clampNum(Math.round(pos.h || 32), 16, 72);
    const rec = { x: Math.round(pos.x) + 'px', y: Math.round(pos.y) + 'px',
                  size: size + 'px', color: selectionTextColor(), text: t };
    pg.texts.push(rec);
    autoExtendForTextRecord(rec);
    // 插入后选中新文字，方便直接移动/缩放/旋转
    selectedIdx = new Set(['t' + (pg.texts.length - 1)]);
    hideSelMenu();
    renderTexts();
    savePages();
    drawSelection();
    repositionSelectionUI();
  }
  async function renderFormulaImage(latex) {
    try {
      const resp = await fetch('/api/render', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ formula: latex }) });
      const data = await resp.json();
      if (!data.ok) return { ok:false, error:data.error || '渲染失败' };
      return { ok:true, image:data.image };
    } catch (e) { return { ok:false, error:e.message }; }
  }
  // 公式卡片：复用 page.cards 与 .math-card 的移动/缩放/删除，额外保存 latex 并支持重新编辑
  function addFormulaCard(latex, image, pos) {
    if (!image) { alert('公式还没有渲染成图片'); return null; }
    const cards = curPage().cards || (curPage().cards = []);
    const p = pos || viewportLogicalCenter();
    const card = { id: 'c' + Date.now().toString(36) + (uidSeq++).toString(36), type: 'formula',
                   latex: String(latex || '').trim(), expr: '', title: '公式', image,
                   x: Math.round(p.x), y: Math.round(p.y), w: 360, h: 120 };
    cards.push(card);
    autoExtendForCard(card);
    clearSelection();
    savePages();
    renderCards();
    // 图片加载后按真实宽高比调整卡片尺寸
    const im = new Image();
    im.onload = () => {
      const dpr = window.devicePixelRatio || 1;
      const ratio = im.width ? (im.height / im.width) : 0.35;
      const w = Math.max(160, Math.min(560, Math.round((im.width || 360) / dpr)));
      card.w = w;
      card.h = Math.max(60, Math.round(w * ratio) + 34);
      autoExtendForCard(card);
      savePages();
      renderCards();
    };
    im.src = image;
    return card;
  }
  async function editFormulaCard(card) {
    const input = prompt('编辑 LaTeX 公式（用本地数学引擎重新渲染）', String(card.latex || ''));
    if (input === null) return;
    const latex = input.trim();
    if (!latex) { alert('公式不能为空'); return; }
    const r = await renderFormulaImage(latex);
    if (!r.ok) { alert('公式渲染失败：' + (r.error || '请检查 LaTeX 语法')); return; }
    card.latex = latex;
    card.image = r.image;
    delete card._img;
    savePages();
    renderCards();
  }
  function escapeHtml(s){ return (s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  document.getElementById('btn-ai-clear').onclick = () => { document.getElementById('ai-log').innerHTML=''; };

  // ---------- P2-A：整本笔记本对话 + AI 总结与标签 ----------
  // 上下文只包含可提取的文字：页面标题、输入的文字、已转换的富文本/公式、卡片标题与表达式。
  // 未识别的手写笔迹只报告数量，绝不上传给模型，也不假装 AI 读懂了它。
  const NB_CHAT_KEY_PREFIX = 'inkpad_nb_chat_v1_';
  const NB_AI_TAB_KEY = 'inkpad_ai_tab';
  const NB_CONTEXT_MAX_CHARS = 20000;   // 前端预算；服务器还有 60000 字的硬上限
  const NB_CHAT_SEND_HISTORY = 24;      // 每次请求最多附带的历史条数
  const NB_CHAT_MSG_MAX = 4000;         // 单条消息最大字符数（与服务器一致）
  const NB_SUMMARY_MIN_CHARS = 20;      // 少于这么多可读文字时不调用 AI 生成摘要
  let nbChatRenderedNB = null;
  let nbChatBusyNB = '';
  let nbChatTab = 'sel';
  let summaryStatusText = '', summaryStatusKind = '';

  function nbChatKey(nbId) { return NB_CHAT_KEY_PREFIX + nbId; }
  function nbChatScope() {
    const el = document.getElementById('nb-chat-scope');
    return el && el.value === 'section' ? 'section' : 'notebook';
  }
  function normalizeAITags(raw) {
    let arr = raw;
    if (typeof arr === 'string') arr = arr.split(/[,，、;；\s]+/);
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const t of arr) {
      if (t == null || typeof t === 'object') continue;
      let s = String(t).trim().replace(/^[#＃\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, 24);
      if (!s || out.includes(s)) continue;
      out.push(s);
      if (out.length >= 8) break;
    }
    return out;
  }

  function loadNBChat(nbId) {
    try {
      const raw = JSON.parse(localStorage.getItem(nbChatKey(nbId)) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter(m => m && (m.role === 'user' || m.role === 'assistant')
          && typeof m.content === 'string' && m.content.trim())
        .map(m => ({ role: m.role, content: m.content.slice(0, 20000), ts: Number(m.ts) || 0,
                     cost: (typeof m.cost === 'number' ? m.cost : undefined),
                     tokens: (m.tokens && typeof m.tokens === 'object' ? m.tokens : undefined),
                     peak: !!m.peak }))
        .slice(-100);
    } catch (e) { return []; }
  }
  function saveNBChat(nbId, list) {
    try { localStorage.setItem(nbChatKey(nbId), JSON.stringify(list.slice(-100))); }
    catch (e) {
      try { localStorage.setItem(nbChatKey(nbId), JSON.stringify(list.slice(-30))); } catch (e2) {}
    }
  }

  // 当前笔记本的分区路径表（只遍历这本笔记本自己的分区树，不碰其他笔记本）。
  function nbSectionPaths(nb) {
    const map = new Map();
    const walk = (list, path) => {
      for (const s of (list || [])) {
        const p = path.concat(s.name || '未命名分区');
        map.set(s.id, p);
        walk(s.children || [], p);
      }
    };
    walk((nb && nb.sections) || [], []);
    return map;
  }
  // 上下文页面顺序与多页 PDF 一致：整本按分区树先序；当前分区用 pagesIn(activeSection)。
  function nbContextPageIndices(nb, scope) {
    const paths = nbSectionPaths(nb);
    const out = [], seen = new Set();
    const add = gi => { if (!seen.has(gi)) { seen.add(gi); out.push(gi); } };
    if (scope === 'section' && paths.has(activeSection)) {
      pagesIn(activeSection).forEach(add);
      return { indices: out, paths };
    }
    for (const x of allSections((nb && nb.sections) || [])) {
      pages.forEach((p, gi) => { if (p && p.sectionId === x.node.id) add(gi); });
    }
    return { indices: out, paths };
  }
  // 构造笔记本上下文（纯文字）+ 统计信息。readableChars 只算正文/公式/卡片文字，不算页面标题。
  function buildNotebookContext(scope) {
    scope = scope === 'section' ? 'section' : 'notebook';
    const nb = activeNBObj();
    const built = nbContextPageIndices(nb, scope);
    const idxs = built.indices, paths = built.paths;
    let nbPageCount = 0;
    pages.forEach(p => { if (p && paths.has(p.sectionId)) nbPageCount++; });
    let readableChars = 0, strokeCount = 0;
    const scopeName = scope === 'section'
      ? ((paths.get(activeSection) || ['当前分区']).join(' › '))
      : '整本笔记本';
    const head = [
      '【笔记本】' + (nb.name || '未命名笔记本'),
      '【范围】' + scopeName,
      '【页面数】范围内 ' + idxs.length + ' 页；这本笔记本共 ' + nbPageCount + ' 页。',
      '【说明】以下只包含页面标题、输入的文字、已从手写转换成的文字或公式、文字中的链接（外部链接与内链目标页面），以及公式/卡片的标题与表达式；尚未识别的手写笔迹不在其中。'
    ].join('\n');
    const blocks = [];
    const linkInfo = allSectionInfo();
    idxs.forEach((gi, n) => {
      const pg = pages[gi] || {};
      const path = paths.get(pg.sectionId) || [];
      const rawTitle = String(pg.title || '').trim();
      const title = rawTitle || ('第 ' + (gi + 1) + ' 页');
      const lines = [];
      lines.push('=== 第 ' + (n + 1) + ' 页：' + title + '（分区：' + (path.join(' › ') || '未分区') + '） ===');
      if (rawTitle) lines.push('页面标题：' + rawTitle);
      const texts = [];
      for (const t of (pg.texts || [])) {
        const plain = String(textRecordPlain(t) || '').trim();
        if (plain) { texts.push(plain); readableChars += plain.length; }
      }
      if (texts.length) {
        lines.push('文字内容：');
        texts.forEach(t => lines.push('- ' + t.replace(/\r\n/g, '\n').split('\n').join('\n  ')));
      }
      // P1-G：把文字里的链接也交给 AI：外部链接写成 [文字](URL)；
      // 内链额外附上目标页面标题与笔记本/分区路径，让 AI 能理解页面之间的链接结构。
      const links = pageLinkEntries(pg, linkInfo);
      const linkLines = [];
      for (const l of links) {
        if (l.kind === 'external') {
          linkLines.push('- [' + (l.label || l.href) + '](' + l.href + ')');
        } else if (l.targetGi >= 0) {
          const where = [l.notebook, l.section].filter(Boolean).join(' › ');
          linkLines.push('- [' + (l.label || l.targetTitle) + '](' + l.href + ') → 参考页面：' +
            l.targetTitle + (where ? '（' + where + '）' : ''));
        } else {
          linkLines.push('- [' + (l.label || l.targetId) + '](' + l.href + ') → 目标页面已删除（' + l.targetId + '）');
        }
      }
      if (linkLines.length) {
        lines.push('链接：');
        linkLines.forEach(s => { lines.push(s); readableChars += s.length; });
      }
      const cards = [];
      for (const c of (pg.cards || [])) {
        const parts = [];
        if (String(c.title || '').trim()) parts.push('标题：' + String(c.title).trim());
        if (String(c.expr || '').trim()) parts.push('表达式：' + String(c.expr).trim());
        if (String(c.latex || '').trim()) parts.push('LaTeX：' + String(c.latex).trim());
        if (parts.length) {
          const s = parts.join('；');
          cards.push(s);
          readableChars += s.length;
        }
      }
      if (cards.length) {
        lines.push('公式 / 卡片：');
        cards.forEach(s => lines.push('- ' + s));
      }
      const ss = (pg.strokes || []).filter(s => s && s.tool !== 'eraser');
      if (ss.length) {
        strokeCount += ss.length;
        lines.push('手写笔迹：' + ss.length + ' 笔（尚未识别为文字，不在 AI 上下文中）');
      }
      if (!texts.length && !cards.length && !ss.length) lines.push('（此页没有文字、公式或笔迹）');
      blocks.push(lines.join('\n'));
    });
    let body = head;
    let included = 0, truncated = false;
    for (const b of blocks) {
      const add = '\n\n' + b;
      if (body.length + add.length > NB_CONTEXT_MAX_CHARS) {
        truncated = true;
        if (included === 0) {
          const room = Math.max(0, NB_CONTEXT_MAX_CHARS - body.length - 2);
          body += '\n\n' + b.slice(0, room) + '…';
          included = 1;
        }
        break;
      }
      body += add;
      included++;
    }
    if (truncated) {
      body += '\n\n【注意：内容超过 ' + NB_CONTEXT_MAX_CHARS + ' 字上限，已截断：只包含前 '
        + included + ' 页（共 ' + idxs.length + ' 页）。】';
    }
    return {
      text: body,
      stats: { scope: scope, pagesInScope: idxs.length, pagesIncluded: included,
               notebookPages: nbPageCount, readableChars: readableChars, strokes: strokeCount,
               truncated: truncated, chars: body.length }
    };
  }

  function nbChatMessageEl(m) {
    const el = document.createElement('div');
    el.className = 'nb-msg ' + m.role;
    const body = document.createElement('div');
    body.textContent = m.content;
    el.appendChild(body);
    if (m.role === 'assistant' && (m.cost != null || m.tokens)) {
      const t = m.tokens || {};
      const meta = document.createElement('div');
      meta.className = 'nb-msg-meta';
      meta.textContent = '本次 ' + fmtCost(m.cost) + ' · 输入 ' + (t.prompt_tokens || 0)
        + ' / 输出 ' + (t.completion_tokens || 0) + ' tokens' + (m.peak ? ' · 高峰时段' : '');
      el.appendChild(meta);
    }
    return el;
  }
  function appendNBChatNotice(text, cls) {
    const log = document.getElementById('nb-chat-log');
    if (!log) return;
    const el = document.createElement('div');
    el.className = 'nb-msg ' + (cls || 'notice');
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
  }
  function renderNBChat() {
    const log = document.getElementById('nb-chat-log');
    if (!log) return;
    const nb = activeNBObj();
    const hist = loadNBChat(nb.id);
    log.innerHTML = '';
    if (!hist.length) {
      const help = document.createElement('div');
      help.className = 'nb-chat-help';
      help.textContent = '问问当前笔记本吧。\n'
        + 'AI 能读到：页面标题、你输入的文字、已转换为文字/公式的手写内容，以及公式卡片的标题和表达式。\n'
        + '未识别的手写笔迹不会被读取或上传——需要先用【套索 → 转为文字 / 转为公式】识别。\n'
        + '每次发送都会附带当前范围的内容并调用 DeepSeek 计费。';
      log.appendChild(help);
    } else {
      hist.forEach(m => log.appendChild(nbChatMessageEl(m)));
    }
    if (nbChatBusy && nbChatBusyNB === nb.id) {
      const pending = document.createElement('div');
      pending.className = 'nb-chat-pending';
      pending.textContent = 'AI 正在阅读笔记并思考…';
      log.appendChild(pending);
    }
    log.scrollTop = log.scrollHeight;
    updateNBChatSendState();
  }
  function updateNBChatSendState() {
    const send = document.getElementById('nb-chat-send');
    if (send) send.disabled = !aiOn || nbChatBusy;
    const inp = document.getElementById('nb-chat-input');
    if (inp) inp.disabled = nbChatBusy;
    const sum = document.getElementById('btn-nb-summary');
    if (sum) sum.disabled = !aiOn || summaryBusy;
    const clear = document.getElementById('btn-nb-chat-clear');
    if (clear) clear.disabled = nbChatBusy;
  }
  function updateNBChatContextInfo() {
    const el = document.getElementById('nb-chat-ctx');
    if (!el) return;
    const ctx = buildNotebookContext(nbChatScope());
    const s = ctx.stats;
    let msg;
    const scopeLabel = s.scope === 'section'
      ? '当前分区（' + sectionPath(activeSection).join(' › ') + '）'
      : '整本笔记本';
    if (s.readableChars === 0) {
      msg = scopeLabel + '没有可提取的文字：' + (s.strokes
        ? '这里只有 ' + s.strokes + ' 笔未识别手写，需先用【套索 → 转为文字 / 转为公式】识别。'
        : '请先输入文字或添加公式。');
    } else {
      msg = scopeLabel + ' · 读取 ' + s.pagesIncluded + '/' + s.pagesInScope + ' 页 · 可读文字 ' + s.readableChars + ' 字';
      if (s.strokes) msg += ' · 未识别手写 ' + s.strokes + ' 笔不在上下文';
      if (s.truncated) msg += ' · 内容过长已截断';
    }
    el.textContent = msg;
    el.classList.toggle('warn', s.readableChars === 0 || s.truncated);
  }

  async function sendNBChat() {
    if (nbChatBusy) return;
    const input = document.getElementById('nb-chat-input');
    const message = input ? input.value.trim() : '';
    if (!message) return;
    if (!aiOn) { appendNBChatNotice('AI 已关闭，请先点击顶部的「AI」开关。', 'error'); return; }
    const nb = activeNBObj();
    const nbId = nb.id;
    const scope = nbChatScope();
    const ctx = buildNotebookContext(scope);
    if (ctx.stats.readableChars === 0) {
      renderNBChat();
      appendNBChatNotice('当前范围没有可提取的文字内容'
        + (ctx.stats.strokes
          ? '：这里只有 ' + ctx.stats.strokes + ' 笔未识别的手写笔迹。请先用【套索 → 转为文字 / 转为公式】识别，或输入文字后再提问。'
          : '。请先输入文字或添加公式。')
        + '\n没有调用 AI。', 'notice');
      return;
    }
    const hist = loadNBChat(nbId);
    hist.push({ role: 'user', content: message.slice(0, NB_CHAT_MSG_MAX), ts: Date.now() });
    saveNBChat(nbId, hist);
    if (input) input.value = '';
    const prior = hist.slice(0, -1).slice(-NB_CHAT_SEND_HISTORY)
      .map(m => ({ role: m.role, content: String(m.content).slice(0, NB_CHAT_MSG_MAX) }));
    nbChatBusy = true; nbChatBusyNB = nbId;
    renderNBChat();
    let data = null;
    try {
      const resp = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: message.slice(0, NB_CHAT_MSG_MAX), history: prior,
                              context: ctx.text, scope: scope }) });
      data = await resp.json();
      if (!data.ok) throw new Error(data.error || 'AI 请求失败');
      const answer = String(data.answer || '').trim();
      if (!answer) throw new Error('AI 没有返回内容');
      const cur = loadNBChat(nbId);
      cur.push({ role: 'assistant', content: answer, ts: Date.now(), cost: data.cost,
                 tokens: data.tokens, peak: data.peak });
      saveNBChat(nbId, cur);
      if (data.total_cost != null) updateCostBadge(data.total_cost, data.calls, data.peak);
      nbChatBusy = false;
      if (activeNB === nbId) { renderNBChat(); updateNBChatContextInfo(); }
    } catch (e) {
      nbChatBusy = false;
      let msg = (e && e.message) ? e.message : String(e);
      if (data && data.total_cost != null) updateCostBadge(data.total_cost, data.calls, data.peak);
      if (data && data.cost != null) {
        msg += '\n本次仍计费 ' + fmtCost(data.cost) + '（输入 '
          + ((data.tokens && data.tokens.prompt_tokens) || 0) + ' / 输出 '
          + ((data.tokens && data.tokens.completion_tokens) || 0) + ' tokens）';
      }
      if (activeNB === nbId) { renderNBChat(); appendNBChatNotice(msg, 'error'); }
    } finally {
      nbChatBusy = false;
      updateNBChatSendState();
    }
  }
  document.getElementById('nb-chat-send').onclick = () => sendNBChat();
  document.getElementById('nb-chat-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendNBChat(); }
  });
  document.getElementById('nb-chat-scope').onchange = () => updateNBChatContextInfo();
  document.getElementById('btn-nb-chat-clear').onclick = () => {
    if (nbChatBusy) return;
    const nb = activeNBObj();
    if (!loadNBChat(nb.id).length) { appendNBChatNotice('当前笔记本还没有对话记录。', 'notice'); return; }
    if (!confirm('清空当前笔记本的 AI 对话记录？笔记内容不会受影响。')) return;
    localStorage.removeItem(nbChatKey(nb.id));
    renderNBChat();
  };

  function setAITab(tab) {
    nbChatTab = tab === 'nb' ? 'nb' : 'sel';
    const sel = document.getElementById('ai-sel-pane');
    const chat = document.getElementById('ai-chat-pane');
    if (sel) sel.classList.toggle('hidden', nbChatTab !== 'sel');
    if (chat) chat.classList.toggle('hidden', nbChatTab !== 'nb');
    const ts = document.getElementById('ai-tab-sel'), tn = document.getElementById('ai-tab-nb');
    if (ts) { ts.classList.toggle('active', nbChatTab === 'sel'); ts.setAttribute('aria-selected', nbChatTab === 'sel' ? 'true' : 'false'); }
    if (tn) { tn.classList.toggle('active', nbChatTab === 'nb'); tn.setAttribute('aria-selected', nbChatTab === 'nb' ? 'true' : 'false'); }
    try { localStorage.setItem(NB_AI_TAB_KEY, nbChatTab); } catch (e) {}
    if (nbChatTab === 'nb') { renderNBChat(); updateNBChatContextInfo(); }
  }
  document.getElementById('ai-tab-sel').onclick = () => setAITab('sel');
  document.getElementById('ai-tab-nb').onclick = () => setAITab('nb');

  function renderNBMeta() {
    const host = document.getElementById('nb-summary-strip');
    if (!host) return;
    host.innerHTML = '';
    const nb = activeNBObj();
    const summary = typeof nb.summary === 'string' ? nb.summary.trim() : '';
    const tags = normalizeAITags(nb.tags);
    if (!summary && !tags.length) { host.classList.add('hidden'); return; }
    host.classList.remove('hidden');
    tags.forEach(t => {
      const chip = document.createElement('span');
      chip.className = 'nb-tag'; chip.textContent = t; chip.title = t;
      host.appendChild(chip);
    });
    const open = document.createElement('button');
    open.type = 'button'; open.className = 'nb-summary-open'; open.textContent = '摘要';
    open.title = summary ? ('查看 AI 摘要：' + summary) : '查看 AI 摘要';
    open.onclick = e => { e.stopPropagation(); openSummaryModal(false); };
    host.appendChild(open);
    if (summary) {
      const p = document.createElement('div');
      p.className = 'nb-summary-preview'; p.textContent = summary;
      host.appendChild(p);
    }
  }
  function refreshNotebookAIPanels() {
    const nb = activeNBObj();
    if (nbChatRenderedNB !== nb.id) {
      nbChatRenderedNB = nb.id;
      renderNBMeta();
      renderNBChat();
    }
    updateNBChatContextInfo();
  }

  function setSummaryStatus(text, kind) {
    summaryStatusText = String(text || '');
    summaryStatusKind = kind || '';
    const el = document.getElementById('summary-status');
    if (el) { el.textContent = summaryStatusText; el.className = 'summary-status' + (summaryStatusKind ? ' ' + summaryStatusKind : ''); }
  }
  function renderSummaryModal() {
    const modal = document.getElementById('summary-modal');
    if (!modal) return;
    const nb = activeNBObj();
    const nameEl = document.getElementById('summary-nb-name');
    if (nameEl) nameEl.textContent = '当前笔记本：' + (nb.name || '未命名笔记本');
    const tagsHost = document.getElementById('summary-tags');
    const tags = normalizeAITags(nb.tags);
    if (tagsHost) {
      tagsHost.innerHTML = '';
      tags.forEach(t => {
        const chip = document.createElement('span');
        chip.className = 'nb-tag'; chip.textContent = t;
        tagsHost.appendChild(chip);
      });
    }
    const summary = typeof nb.summary === 'string' ? nb.summary.trim() : '';
    const textEl = document.getElementById('summary-text');
    if (textEl) {
      textEl.textContent = summary || '还没有摘要。点「生成摘要与标签」开始（只读取文字与公式，不会读取未识别的手写）。';
      textEl.classList.toggle('empty', !summary);
    }
    const gen = document.getElementById('summary-generate');
    if (gen) {
      gen.disabled = !aiOn || summaryBusy;
      gen.textContent = summaryBusy ? '生成中…' : (summary ? '重新生成摘要与标签' : '生成摘要与标签');
    }
    const clr = document.getElementById('summary-clear');
    if (clr) clr.disabled = summaryBusy || (!summary && !tags.length);
    const st = document.getElementById('summary-status');
    if (st) { st.textContent = summaryStatusText; st.className = 'summary-status' + (summaryStatusKind ? ' ' + summaryStatusKind : ''); }
  }
  function openSummaryModal(autoRun) {
    const modal = document.getElementById('summary-modal');
    if (!modal) return;
    setSummaryStatus('', '');
    modal.classList.remove('hidden');
    renderSummaryModal();
    if (autoRun) runNotebookSummary();
  }
  function closeSummaryModal() { const m = document.getElementById('summary-modal'); if (m) m.classList.add('hidden'); }

  async function runNotebookSummary() {
    if (summaryBusy) return;
    if (!aiOn) {
      setSummaryStatus('AI 已关闭，请先点击顶部的「AI」开关。', 'warn');
      renderSummaryModal();
      return;
    }
    const nb = activeNBObj();
    const nbId = nb.id;
    const ctx = buildNotebookContext('notebook');
    if (ctx.stats.readableChars < NB_SUMMARY_MIN_CHARS) {
      const why = ctx.stats.readableChars === 0
        ? '这本笔记本没有可提取的文字内容' + (ctx.stats.strokes ? '（只有 ' + ctx.stats.strokes + ' 笔未识别的手写笔迹）' : '')
        : '可读文字太少（只有 ' + ctx.stats.readableChars + ' 字，少于 ' + NB_SUMMARY_MIN_CHARS + ' 字）';
      setSummaryStatus(why + '。没有调用 AI，原有摘要与标签保持不变。', 'warn');
      renderSummaryModal();
      return;
    }
    summaryBusy = true;
    setSummaryStatus('AI 正在阅读这本笔记本…', '');
    renderSummaryModal();
    updateNBChatSendState();
    let data = null;
    try {
      const resp = await fetch('/api/notebook-summary', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context: ctx.text, notebook: nb.name, scope: 'notebook' }) });
      data = await resp.json();
      if (data.total_cost != null) updateCostBadge(data.total_cost, data.calls, data.peak);
      if (!data.ok) throw new Error(data.error || '生成失败');
      const summary = String(data.summary || '').trim();
      const tags = normalizeAITags(data.tags);
      if (!summary) throw new Error('AI 没有返回有效摘要，原有摘要与标签保持不变');
      const cur = notebooks.find(n => n.id === nbId) || nb;
      cur.summary = summary;
      cur.tags = tags;
      cur.summaryAt = new Date().toISOString();
      cur.summaryModel = String(data.model || '');
      saveNotebooks();
      if (activeNB === nbId) renderNBMeta();
      setSummaryStatus('已保存摘要与 ' + tags.length + ' 个标签 · 本次 ' + fmtCost(data.cost)
        + ' · 输入 ' + ((data.tokens && data.tokens.prompt_tokens) || 0) + ' / 输出 '
        + ((data.tokens && data.tokens.completion_tokens) || 0) + ' tokens'
        + (data.peak ? ' · 高峰时段' : ''), 'ok');
    } catch (e) {
      let msg = (e && e.message) ? e.message : String(e);
      if (data && data.cost != null) msg += '（本次仍计费 ' + fmtCost(data.cost) + '）';
      if (data && data.total_cost != null) updateCostBadge(data.total_cost, data.calls, data.peak);
      setSummaryStatus(msg, 'err');
    } finally {
      summaryBusy = false;
      renderSummaryModal();
      updateNBChatSendState();
    }
  }
  function clearNotebookSummary() {
    if (summaryBusy) return;
    const nb = activeNBObj();
    const had = !!(nb.summary || normalizeAITags(nb.tags).length);
    if (!had) {
      setSummaryStatus('当前笔记本还没有摘要与标签。', 'warn');
      renderSummaryModal();
      return;
    }
    if (!confirm('清除当前笔记本的 AI 摘要与标签？')) return;
    delete nb.summary; nb.tags = []; delete nb.summaryAt; delete nb.summaryModel;
    saveNotebooks();
    renderNBMeta();
    setSummaryStatus('已清除摘要与标签，没有调用 AI。', '');
    renderSummaryModal();
  }
  document.getElementById('btn-nb-summary').onclick = () => openSummaryModal(true);
  document.getElementById('summary-generate').onclick = () => runNotebookSummary();
  document.getElementById('summary-clear').onclick = () => clearNotebookSummary();
  document.getElementById('summary-close').onclick = closeSummaryModal;
  document.getElementById('summary-modal').addEventListener('click', e => {
    if (e.target && e.target.id === 'summary-modal') closeSummaryModal();
  });

  // ---------- 模仿用户笔迹：从本页/本笔记本笔迹学习墨色、粗细、倾斜，生成手写风格图片 ----------
  function learnHandwriting() {
    const ss = [];
    for (const pg of pages) {
      for (const s of (pg.strokes || [])) {
        if (s.tool === 'eraser' || !s.points || s.points.length < 2) continue;
        ss.push(s);
        if (ss.length > 140) break;
      }
      if (ss.length > 140) break;
    }
    if (!ss.length) return null;
    // 墨色：出现最多的颜色
    const colorCount = {};
    let sizeSum = 0, sizeN = 0;
    for (const s of ss) {
      colorCount[s.color] = (colorCount[s.color] || 0) + 1;
      if (typeof s.size === 'number') { sizeSum += s.size; sizeN++; }
    }
    let color = '#1f2937', best = 0;
    for (const c in colorCount) if (colorCount[c] > best) { best = colorCount[c]; color = c; }
    const avgSize = sizeN ? sizeSum / sizeN : 3;
    // 倾斜：用各笔迹起终点连线的平均角度
    let angSum = 0, angN = 0;
    for (const s of ss) {
      const p0 = s.points[0], p1 = s.points[s.points.length - 1];
      const dx = p1.x - p0.x, dy = p1.y - p0.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) {
        const a = Math.atan2(dy, dx);
        if (Math.abs(a) < 1.2) { angSum += a; angN++; }
      }
    }
    const tilt = angN ? Math.max(-0.25, Math.min(0.25, angSum / angN)) : 0;
    return { color, avgSize, tilt, samples: ss.length };
  }
  // ---------- P2-B 我的笔迹：真实个人字形库（已训练字用真实笔画，未训练字用系统手写字体回退） ----------
  const HW_API = '/api/handwriting';
  const HW_MAX_STROKES = 64, HW_MAX_POINTS = 2000, HW_MAX_SAMPLES = 200;
  const HW_SAMPLE_KEY = 'inkpad_hw_samples';
  const HW_DEFAULT_SAMPLES = '0123456789';
  const HW_PRESETS = { digits: '0123456789', chinese: '你好世界', punct: '，。！？' };
  const HW_FONT_STACK = '"KaiTi","STKaiti","KaiTi_GB2312","Segoe Script","Bradley Hand","Microsoft YaHei",cursive';
  let handwritingProfile = { version: 1, enabled: true, glyphs: {}, updatedAt: '' };
  let handwritingLoaded = false;
  let lastHandwritingResult = null;
  let hwWork = null;   // 训练弹窗的工作副本；关闭后丢弃未保存改动

  function hwEl(id) { return document.getElementById(id); }
  function hwModalEl() { return hwEl('handwriting-modal'); }
  function hwRound(v, n) { const f = Math.pow(10, n); return Math.round(v * f) / f; }
  function hwClamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function hwHas(obj, key) { return !!obj && Object.prototype.hasOwnProperty.call(obj, key); }
  function hwClone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function sanitizeHandwritingGlyph(g) {
    if (!g || typeof g !== 'object' || !Array.isArray(g.strokes)) return null;
    if (!g.strokes.length || g.strokes.length > HW_MAX_STROKES) return null;
    const strokes = [];
    for (const s of g.strokes) {
      if (!s || !Array.isArray(s.points) || !s.points.length || s.points.length > HW_MAX_POINTS) return null;
      const w = Number(s.w);
      if (!Number.isFinite(w) || w < 0.001 || w > 0.5) return null;
      const points = [];
      for (const pt of s.points) {
        if (!Array.isArray(pt) || pt.length !== 3) return null;
        const x = Number(pt[0]), y = Number(pt[1]), p = Number(pt[2]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(p)) return null;
        if (x < 0 || x > 1 || y < 0 || y > 1 || p < 0 || p > 1) return null;
        points.push([x, y, p]);
      }
      strokes.push({ w: w, points: points });
    }
    const aspect = Number(g.aspect);
    return { aspect: (Number.isFinite(aspect) && aspect >= 0.05 && aspect <= 10) ? aspect : 1, strokes: strokes };
  }
  function sanitizeHandwritingProfile(raw) {
    const out = { version: 1, enabled: true, glyphs: {}, updatedAt: '' };
    if (!raw || typeof raw !== 'object') return out;
    out.enabled = raw.enabled !== false;
    if (typeof raw.updatedAt === 'string') out.updatedAt = raw.updatedAt;
    const src = (raw.glyphs && typeof raw.glyphs === 'object' && !Array.isArray(raw.glyphs)) ? raw.glyphs : {};
    for (const key of Object.keys(src)) {
      if (key.length < 1 || key.length > 8 || /[\s\u0000-\u001f]/.test(key)) continue;
      const glyph = sanitizeHandwritingGlyph(src[key]);
      if (glyph) out.glyphs[key] = glyph;
      if (Object.keys(out.glyphs).length >= 4000) break;
    }
    return out;
  }
  function personalGlyphsUsable() {
    return !!(handwritingProfile && handwritingProfile.enabled !== false &&
      handwritingProfile.glyphs && Object.keys(handwritingProfile.glyphs).length);
  }
  function updateHandwritingButtonHint() {
    const b = hwEl('btn-handwriting');
    if (!b) return;
    const n = Object.keys(handwritingProfile.glyphs).length;
    if (!n) {
      b.title = '我的笔迹：训练你亲手写的字；生成手写卡片时已训练的字用真实笔画，未训练的字用系统手写字体回退';
    } else if (handwritingProfile.enabled === false) {
      b.title = '我的笔迹：已训练 ' + n + ' 个字，但当前已关闭“优先使用我的笔迹”';
    } else {
      b.title = '我的笔迹：已训练 ' + n + ' 个字；生成手写卡片时已训练的字用你的真实笔画，未训练的字用系统手写字体回退';
    }
  }
  async function loadHandwritingProfile() {
    try {
      const r = await fetch(HW_API, { cache: 'no-store' });
      const data = await r.json();
      if (data && data.ok) {
        handwritingProfile = sanitizeHandwritingProfile(data.profile);
        handwritingLoaded = true;
        updateHandwritingButtonHint();
        return true;
      }
    } catch (e) {}
    handwritingProfile = sanitizeHandwritingProfile(null);
    handwritingLoaded = true;
    updateHandwritingButtonHint();
    return false;
  }

  // 把一个已归一化的字形画进任意 2D 上下文：em 方盒左上角 x、字母基线 baseline、字号 size。
  // 每个采样点都来自用户真实笔迹；压感 p 调制线宽（与主画布钢笔一致）。
  function paintTrainedGlyph(c, glyph, x, baseline, size, color) {
    if (!glyph || !Array.isArray(glyph.strokes)) return;
    const top = baseline - size * 0.88;
    const minW = Math.max(0.75, size * 0.018);
    c.save();
    c.strokeStyle = color; c.fillStyle = color;
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (const st of glyph.strokes) {
      const pts = st && st.points;
      if (!pts || !pts.length) continue;
      const baseW = Math.max(minW, (Number(st.w) || 0) * size);
      if (pts.length === 1) {
        const pt = pts[0];
        const r = Math.max(minW, baseW * (0.4 + (pt[2] == null ? 0.5 : pt[2]) * 1.2)) / 2;
        c.beginPath();
        c.arc(x + pt[0] * size, top + pt[1] * size, r, 0, Math.PI * 2);
        c.fill();
      } else {
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          c.lineWidth = Math.max(minW, baseW * (0.4 + (b[2] == null ? 0.5 : b[2]) * 1.2));
          c.beginPath();
          c.moveTo(x + a[0] * size, top + a[1] * size);
          c.lineTo(x + b[0] * size, top + b[1] * size);
          c.stroke();
        }
      }
    }
    c.restore();
  }
  function hwAdvanceFor(glyph, size) {
    const aspect = Number(glyph && glyph.aspect);
    return size * (0.4 + 0.6 * hwClamp(Number.isFinite(aspect) ? aspect : 1, 0, 1));
  }
  // 把 AI 回答整理成“可手写的纯文字”：去掉代码围栏、LaTeX 环境和整行公式，
  // 保留可读的讲解文字。公式本身应使用“存为图像卡片”的图片卡片。
  function cleanHandwritingText(input) {
    let text = String(input == null ? '' : input).replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
    // 1) 代码围栏：围栏之间的内容（通常是 LaTeX / 代码）整体去掉；未闭合的尾部围栏也去掉。
    {
      const kept = [];
      let inFence = false;
      for (const line of text.split('\n')) {
        const t = line.trim();
        const m = t.match(/^(`{3,}|~{3,})/);
        if (m) {
          const marker = m[1];
          const rest = t.slice(marker.length);
          if (!inFence) {
            const closeAt = rest.indexOf(marker);
            if (closeAt >= 0) {
              // 同一行内的成对围栏：只保留围栏之后的说明文字
              const after = rest.slice(closeAt + marker.length).trim();
              if (after) kept.push(after);
            } else {
              inFence = true;
            }
          } else {
            inFence = false;
            // 关闭围栏后同一行如果还有说明文字，保留它
            const after = rest.replace(new RegExp('^' + marker.replace(/[`~]/g, '\\$&')), '').trim();
            if (after) kept.push(after);
          }
          continue;
        }
        if (!inFence) kept.push(line);
      }
      text = kept.join('\n');
    }
    // 行内 / 残留代码围栏
    text = text.replace(/(`{3,}|~{3,})[\s\S]*?\1/g, ' ').replace(/`{3,}|~{3,}/g, ' ');
    // 2) LaTeX 环境（\begin{...} ... \end{...}），支持多行、嵌套时反复清理
    let prev;
    do {
      prev = text;
      text = text.replace(/\\begin\{([a-zA-Z*]+)\}[\s\S]*?\\end\{\1\}/g, ' ');
    } while (text !== prev);
    // 未配对的 \begin / \end 残留也一并去掉
    text = text.replace(/\\(?:begin|end)\{[a-zA-Z*]+\}/g, ' ');
    // 3) 显示公式 / 括号公式 / 未闭合的显示公式
    text = text.replace(/\$\$[\s\S]*?\$\$/g, ' ');
    text = text.replace(/\\\[[\s\S]*?\\\]/g, ' ');
    text = text.replace(/\\\([\s\S]*?\\\)/g, ' ');
    text = text.replace(/\$\$[\s\S]*$/g, ' ');
    // 4) 整行都是 LaTeX（矩阵行、\frac、\sqrt 等）的行
    text = text.split('\n').filter(line => !isPureLatexLine(line)).join('\n');
    text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
    return text;
  }
  function isPureLatexLine(line) {
    const t = String(line || '').trim();
    if (!t) return false;
    // 含中文的行按讲解文字保留（“截距为 0”等）
    if (/[\u3400-\u9fff]/.test(t)) return false;
    // 不含 LaTeX / 数学标记的普通文字行保留
    if (!/[\\^_{}&$]/.test(t)) return false;
    const stripped = t
      .replace(/\\[a-zA-Z]+\*?/g, ' ')
      .replace(/\\[,;:!]/g, ' ')
      .replace(/[{}$^_&]/g, ' ')
      .replace(/\\/g, ' ')
      .replace(/[0-9]+/g, ' ')
      .replace(/[^A-Za-z]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
    if (!stripped) return true;
    const proseWords = stripped.split(' ').filter(w => w.length >= 2).length;
    const hasLatexCommand = /\\[a-zA-Z]+/.test(t);
    // 去掉 LaTeX 命令后只剩变量名（x、a 等）的公式行
    if (hasLatexCommand && proseWords === 0) return true;
    return false;
  }
  // 系统字体分支的自动换行：中文逐字、英文按单词，超宽折行；保留段落空行。
  function hwWrapPlainParagraphs(paragraphs, meas, maxTextW) {
    const wrapped = [];
    const tokenRe = /[^\s\u2E80-\u9FFF\u3000-\u303F\uFF00-\uFFEF]+|\s+|[\s\S]/g;
    for (const para of paragraphs) {
      if (!para.trim()) { wrapped.push({ text: '', width: 0 }); continue; }
      let line = '', lineW = 0;
      const flush = () => { wrapped.push({ text: line, width: lineW }); line = ''; lineW = 0; };
      const tokens = para.match(tokenRe) || [];
      for (const tok of tokens) {
        if (/^\s+$/.test(tok)) {
          if (!line) continue;   // 折行后的行首不留空格
          const sw = meas.measureText(tok).width;
          if (lineW + sw > maxTextW) { flush(); continue; }
          line += tok; lineW += sw;
          continue;
        }
        const w = meas.measureText(tok).width;
        if (line && lineW + w > maxTextW) flush();
        if (w > maxTextW) {
          // 超长单词 / URL：逐字折行
          for (const ch of tok) {
            const cw = meas.measureText(ch).width;
            if (line && lineW + cw > maxTextW) flush();
            line += ch; lineW += cw;
          }
        } else {
          line += tok; lineW += w;
        }
      }
      if (line) flush();
    }
    return wrapped;
  }
  // 把手写样式的一行文字画成透明底图片：
  //   - 有可用的个人笔迹库时：已训练的字用真实笔画，未训练的字用系统手写字体回退（换行、空格、标点都处理）
  //   - 没有个人笔迹库时：完全保留旧行为（用系统手写字体 + 本页笔迹的墨色/倾斜；没有页内笔迹样本则返回 null）
  function handwritingImage(text, opts = {}) {
    const hw = learnHandwriting();
    const usePersonal = opts.usePersonal !== false && personalGlyphsUsable() &&
      !!(handwritingProfile.glyphs && Object.keys(handwritingProfile.glyphs).length);
    if (!usePersonal) {
      if (!hw) return null;   // 没有可模仿的页内笔迹样本，也没有可用的个人字形库
      const color = opts.color || hw.color;
      const size = opts.size || 40;
      const pad = 14;
      const raw = String(typeof text === 'string' ? text : JSON.stringify(text))
        .replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
      const paragraphs = raw.split('\n');
      while (paragraphs.length && !paragraphs[0].trim()) paragraphs.shift();
      while (paragraphs.length && !paragraphs[paragraphs.length - 1].trim()) paragraphs.pop();
      if (!paragraphs.length) return null;
      const meas = document.createElement('canvas').getContext('2d');
      meas.font = size + 'px ' + HW_FONT_STACK;
      let maxTextW = Number(opts.maxWidth);
      if (!Number.isFinite(maxTextW) || maxTextW <= 0) maxTextW = Math.min(560, Math.max(240, size * 15));
      maxTextW = Math.max(80, maxTextW);
      const lines = hwWrapPlainParagraphs(paragraphs, meas, maxTextW);
      if (!lines.length) return null;
      const lineH = size * 1.5;
      let maxW = 0;
      lines.forEach(l => { maxW = Math.max(maxW, l.width); });
      const cssW = Math.max(maxW, size * 0.5) + pad * 2;
      const cssH = lineH * lines.length + pad * 2;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(cssW * dpr));
      c.height = Math.max(1, Math.ceil(cssH * dpr));
      const cx = c.getContext('2d');
      cx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx.font = `${size}px ${HW_FONT_STACK}`;
      cx.fillStyle = color;
      cx.textBaseline = 'top';
      // 每行轻微随机抖动 + 整体倾斜，模仿手写感
      let seed = 7;
      const rand = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
      lines.forEach((line, i) => {
        const y = pad + i * lineH + (rand() - 0.5) * size * 0.12;
        const x = pad + (rand() - 0.5) * size * 0.3;
        cx.save();
        cx.translate(x, y);
        cx.rotate(hw.tilt + (rand() - 0.5) * 0.03);
        cx.fillText(line.text, 0, 0);
        cx.restore();
      });
      return { image: c.toDataURL('image/png'), color, tilt: hw.tilt, samples: hw.samples,
               personal: false, trained: 0, fallback: 0, lines: lines.length,
               width: cssW, height: cssH };
    }

    // ---------- 个人笔迹库模式 ----------
    const glyphs = handwritingProfile.glyphs;
    const color = opts.color || (hw && hw.color) || '#1f2937';
    const size = opts.size || 40;
    const pad = 14;
    const raw = String(typeof text === 'string' ? text : JSON.stringify(text))
      .replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
    let paragraphs = raw.split('\n');
    while (paragraphs.length && !paragraphs[0].trim()) paragraphs.shift();
    while (paragraphs.length && !paragraphs[paragraphs.length - 1].trim()) paragraphs.pop();
    if (!paragraphs.length) return null;
    const meas = document.createElement('canvas').getContext('2d');
    meas.font = size + 'px ' + HW_FONT_STACK;
    let maxTextW = Number(opts.maxWidth);
    if (!Number.isFinite(maxTextW) || maxTextW <= 0) maxTextW = Math.min(560, Math.max(240, size * 15));
    maxTextW = Math.max(80, maxTextW);
    const lineH = size * 1.5;
    const isSpace = ch => (ch === ' ' || ch === '\u00a0' || ch === '\u3000');
    // 排版：逐字计算前进宽度（已训练字用字形宽高比，未训练字用系统字体度量），超宽自动换行。
    const wrapped = [];
    for (const para of paragraphs) {
      if (!para.trim()) { wrapped.push({ items: [], width: 0 }); continue; }
      let line = [], lineW = 0, wrappedFlag = false;
      const flush = () => { wrapped.push({ items: line, width: lineW }); line = []; lineW = 0; };
      for (const ch of para) {
        if (isSpace(ch)) {
          if (!line.length && wrappedFlag) continue;   // 自动换行后的行首不留空格
          const adv = (ch === '\u3000') ? size * 0.8 : size * 0.34;
          if (line.length && lineW + adv > maxTextW) { flush(); wrappedFlag = true; continue; }
          line.push({ ch: ch, glyph: null, adv: adv, space: true });
          lineW += adv;
          continue;
        }
        const glyph = hwHas(glyphs, ch) ? glyphs[ch] : null;
        const adv = glyph ? hwAdvanceFor(glyph, size) : meas.measureText(ch).width;
        if (line.length && lineW + adv > maxTextW) { flush(); wrappedFlag = true; }
        line.push({ ch: ch, glyph: glyph, adv: adv, space: false });
        lineW += adv;
      }
      flush();
    }
    let maxW = 0;
    wrapped.forEach(l => { if (l.width > maxW) maxW = l.width; });
    const c = document.createElement('canvas');
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const cssW = Math.max(maxW, size * 0.5) + pad * 2;
    const cssH = lineH * wrapped.length + pad * 2;
    c.width = Math.max(1, Math.ceil(cssW * dpr));
    c.height = Math.max(1, Math.ceil(cssH * dpr));
    const cx = c.getContext('2d');
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx.fillStyle = color;
    cx.textBaseline = 'alphabetic';
    const tilt = hw ? hw.tilt : 0;
    let seed = 7;
    const rand = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    let trained = 0, fallback = 0;
    const fallbackChars = [];
    wrapped.forEach((line, i) => {
      const y = pad + i * lineH;
      const jitterY = (rand() - 0.5) * size * 0.12;
      const jitterX = (rand() - 0.5) * size * 0.3;
      const rot = tilt + (rand() - 0.5) * 0.03;
      cx.save();
      cx.translate(pad + jitterX, y + jitterY);
      cx.rotate(rot);
      let x = 0;
      const baseline = (lineH - size) / 2 + size * 0.82;
      for (const item of line.items) {
        if (item.space) { x += item.adv; continue; }
        if (item.glyph) {
          paintTrainedGlyph(cx, item.glyph, x, baseline, size, color);
          trained++;
        } else {
          cx.font = `${size}px ${HW_FONT_STACK}`;
          cx.fillStyle = color;
          cx.textBaseline = 'alphabetic';
          cx.fillText(item.ch, x, baseline);
          fallback++;
          if (fallbackChars.length < 200 && fallbackChars.indexOf(item.ch) < 0) fallbackChars.push(item.ch);
        }
        x += item.adv;
      }
      cx.restore();
    });
    return { image: c.toDataURL('image/png'), color, tilt, samples: hw ? hw.samples : 0,
             personal: true, trained, fallback, fallbackChars, lines: wrapped.length,
             width: cssW, height: cssH, glyphTotal: Object.keys(glyphs).length };
  }
  // 公开：让 AI 结果卡片能把答案转成手写风格图像卡片
  window.__inkpadWriteHandwritten = function(text) {
    // 只把“讲解文字”写成手写卡片：公式 / 代码由“存为图像卡片”渲染成图片卡片
    const cleaned = cleanHandwritingText(text);
    if (!cleaned) {
      lastHandwritingResult = { error: 'empty', cardCreated: false };
      return false;
    }
    const out = handwritingImage(cleaned);
    if (!out) {
      lastHandwritingResult = { error: 'no-handwriting', cardCreated: false };
      return false;
    }
    const personal = !!out.personal;
    const title = personal
      ? ('手写笔记 · 我的笔迹 ' + out.trained + ' 字 / 回退 ' + (out.fallback || 0) + ' 字')
      : '手写笔记（系统字体）';
    lastHandwritingResult = { personal: personal, trained: out.trained || 0, fallback: out.fallback || 0,
      glyphTotal: Object.keys(handwritingProfile.glyphs).length, title: title,
      lines: out.lines || 0, cardCreated: false, cardId: '',
      cleanedText: cleaned };
    const p = viewportLogicalCenter();
    const im = new Image();
    const finishCard = (w, h) => {
      const card = { id: 'c' + Date.now().toString(36), expr: '', title: title, image: out.image,
                     x: Math.round(p.x), y: Math.round(p.y), w, h,
                     hw: { personal: personal, trained: out.trained || 0, fallback: out.fallback || 0 } };
      (curPage().cards || (curPage().cards = [])).push(card); autoExtendForCard(card); savePages(); renderCards();
      lastHandwritingResult.cardCreated = true;
      lastHandwritingResult.cardId = card.id;
      if (!personal) showToast('未训练「我的笔迹」，本卡片使用系统字体；到 Draw → 我的笔迹 可训练你亲手写的字');
    };
    im.onload = () => {
      // 用图片的逻辑像素尺寸（与字号/换行一致）计算卡片大小，保证长回答换行后不会被压扁/裁切。
      const dprFallback = Math.max(1, window.devicePixelRatio || 1);
      const srcW = Number(out.width) > 0 ? Number(out.width) : (im.width ? im.width / dprFallback : 0);
      const srcH = Number(out.height) > 0 ? Number(out.height)
        : (im.width && srcW > 0 ? im.height * (srcW / im.width) : 0);
      let w, h;
      if (srcW > 0 && srcH > 0) {
        w = Math.min(560, Math.max(180, Math.round(srcW)));
        h = Math.max(80, Math.round(srcH * (w / srcW)) + 28);   // 28 = 卡片标题栏高度
      } else {
        w = 420; h = 160;
      }
      finishCard(w, h);
    };
    im.onerror = () => { finishCard(420, 160); };
    im.src = out.image;
    return true;
  };

  // ---------- P2-B 我的笔迹训练弹窗 ----------
  function hwSamplesFromText(text) {
    const seen = new Set(), out = [];
    for (const ch of String(text || '')) {
      if (/\s/.test(ch)) continue;   // 空格/换行不需要训练
      if (seen.has(ch)) continue;
      seen.add(ch); out.push(ch);
      if (out.length >= HW_MAX_SAMPLES) break;
    }
    return out;
  }
  function hwSamplesText(samples) { return (samples || []).join(''); }
  function hwCurrentChar() { return (hwWork && hwWork.samples[hwWork.index]) || ''; }
  function hwNormalizeDraft(strokes) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, count = 0;
    for (const st of strokes) for (const pt of st.points) {
      count++;
      if (pt.x < minX) minX = pt.x; if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y; if (pt.y > maxY) maxY = pt.y;
    }
    if (!count) return null;
    const bw = maxX - minX, bh = maxY - minY;
    const maxDim = Math.max(bw, bh);
    const inner = 0.84;   // 字放在 1em 方盒内，四周留 8% 边距
    if (maxDim < 0.004) {
      // 单点（例如句号/点）：居中方盒中心，保留笔画宽度比例与压感
      return { aspect: 1, strokes: strokes.map(st => ({
        w: hwRound(hwClamp(st.brush * inner, 0.004, 0.35), 4),
        points: st.points.map(pt => [0.5, 0.5, hwRound(hwClamp(pt.p, 0, 1), 3)]) })) };
    }
    const scale = inner / maxDim;
    const offX = 0.08 + (inner - bw * scale) / 2 - minX * scale;
    const offY = 0.08 + (inner - bh * scale) / 2 - minY * scale;
    return {
      aspect: hwRound(hwClamp(bw / Math.max(bh, 4e-4), 0.05, 10), 3),
      strokes: strokes.map(st => ({
        // 笔画宽度相对 1em 方盒（把用户写字时的粗细一起归一化，放大/缩小时比例不变）
        w: hwRound(hwClamp(inner * st.brush / maxDim, 0.004, 0.35), 4),
        points: st.points.map(pt => [hwRound(pt.x * scale + offX, 5), hwRound(pt.y * scale + offY, 5),
                                      hwRound(hwClamp(pt.p, 0, 1), 3)])
      }))
    };
  }
  function hwDraftFromGlyph(g) {
    if (!g || !Array.isArray(g.strokes)) return [];
    return g.strokes.map(st => ({ brush: hwClamp(Number(st.w) || 0.02, 0.001, 0.5),
      points: st.points.map(pt => ({ x: pt[0], y: pt[1], p: pt[2] })) }));
  }
  function hwDisplayOrder(glyphs, samples) {
    const keys = Object.keys(glyphs);
    const inSamples = (samples || []).filter(ch => hwHas(glyphs, ch));
    const rest = keys.filter(k => (samples || []).indexOf(k) < 0);
    rest.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return inSamples.concat(rest);
  }
  function hwPointerFromEvent(e) {
    const cv = hwEl('hw-canvas');
    const rect = cv.getBoundingClientRect();
    const S = Math.max(1, rect.width);
    let p = 0.5;
    if (e.pressure !== undefined && e.pressure > 0) p = e.pressure;
    return { x: hwClamp((e.clientX - rect.left) / rect.width, 0, 1),
             y: hwClamp((e.clientY - rect.top) / rect.height, 0, 1),
             p: hwClamp(p, 0, 1) };
  }
  function hwResizeCanvas() {
    const cv = hwEl('hw-canvas');
    if (!cv || !hwWork) return;
    const rect = cv.getBoundingClientRect();
    const css = Math.max(120, Math.round(rect.width || (rect.height || 300)));
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    cv.width = Math.round(css * dpr);
    cv.height = Math.round(css * dpr);
    cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    hwWork.cssSize = css;
    hwWork.dpr = dpr;
    hwRenderCanvas();
  }
  function hwRenderCanvas() {
    const cv = hwEl('hw-canvas');
    if (!cv || !hwWork) return;
    const S = hwWork.cssSize || Math.round(cv.getBoundingClientRect().width) || 300;
    const c = cv.getContext('2d');
    c.setTransform(hwWork.dpr || 1, 0, 0, hwWork.dpr || 1, 0, 0);
    c.clearRect(0, 0, S, S);
    c.fillStyle = '#fffdf8';
    c.fillRect(0, 0, S, S);
    // 田字格参考线
    c.save();
    c.strokeStyle = '#e6ddcf'; c.lineWidth = 1; c.setLineDash([5, 4]);
    c.strokeRect(0.5, 0.5, S - 1, S - 1);
    c.beginPath();
    c.moveTo(S / 2, 0); c.lineTo(S / 2, S); c.moveTo(0, S / 2); c.lineTo(S, S / 2);
    c.moveTo(0, 0); c.lineTo(S, S); c.moveTo(S, 0); c.lineTo(0, S);
    c.stroke();
    c.restore();
    // 淡淡的示范字
    const ch = hwCurrentChar();
    if (ch) {
      c.save();
      c.fillStyle = 'rgba(139,94,60,.22)';
      c.font = Math.round(S * 0.66) + 'px ' + HW_FONT_STACK;
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(ch, S / 2, S / 2 + S * 0.02);
      c.restore();
    }
    // 用户笔迹
    c.save();
    c.strokeStyle = '#1f2937'; c.fillStyle = '#1f2937';
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (const st of hwWork.draft) {
      const pts = st.points;
      if (!pts || !pts.length) continue;
      const baseW = Math.max(1.2, (Number(st.brush) || 0.02) * S);
      if (pts.length === 1) {
        const pt = pts[0];
        const r = Math.max(1.2, baseW * (0.4 + (pt.p == null ? 0.5 : pt.p) * 1.2)) / 2;
        c.beginPath(); c.arc(pt.x * S, pt.y * S, r, 0, Math.PI * 2); c.fill();
      } else {
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          c.lineWidth = Math.max(1.2, baseW * (0.4 + (b.p == null ? 0.5 : b.p) * 1.2));
          c.beginPath(); c.moveTo(a.x * S, a.y * S); c.lineTo(b.x * S, b.y * S); c.stroke();
        }
      }
    }
    c.restore();
  }
  function hwRenderModalState() {
    if (!hwWork) return;
    const samples = hwWork.samples, n = samples.length, i = hwWork.index;
    const ch = samples[i] || '';
    const trainedCount = Object.keys(hwWork.glyphs).length;
    const prog = hwEl('hw-progress');
    if (prog) {
      prog.textContent = n
        ? ('第 ' + (i + 1) + ' / ' + n + ' 个 · 目标字「' + ch + '」' +
           (hwHas(hwWork.glyphs, ch) ? '（已有笔迹，重写会覆盖）' : '') +
           ' · 本字 ' + hwWork.draft.length + ' 笔 · 笔迹库 ' + trainedCount + ' 字')
        : '没有可训练的字，请在上方输入或选择一个预设。';
    }
    const setDis = (id, dis) => { const el = hwEl(id); if (el) el.disabled = !!dis; };
    setDis('hw-undo', !hwWork.draft.length);
    setDis('hw-clear', !hwWork.draft.length);
    setDis('hw-prev', i <= 0);
    setDis('hw-next', i >= n - 1);
    setDis('hw-skip', i >= n - 1);
    setDis('hw-delete-current', !(ch && hwHas(hwWork.glyphs, ch)));
    setDis('hw-clear-all', trainedCount === 0);
    const useEl = hwEl('hw-use');
    if (useEl) useEl.checked = hwWork.enabled !== false;
    const stateEl = hwEl('hw-state');
    if (stateEl) stateEl.textContent = hwWork.status || '';
    const list = hwEl('hw-glyph-list');
    if (list) {
      list.innerHTML = '';
      const keys = hwDisplayOrder(hwWork.glyphs, samples);
      if (!keys.length) {
        const empty = document.createElement('div');
        empty.className = 'hw-empty';
        empty.textContent = '还没有训练任何字。在左边写一个目标字，然后点【下一个】或【保存我的笔迹】。';
        list.appendChild(empty);
      }
      keys.forEach(k => {
        const chip = document.createElement('span');
        chip.className = 'hw-chip' + (k === ch ? ' current' : '');
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'hw-chip-char'; btn.textContent = k;
        btn.title = '编辑「' + k + '」的笔迹';
        btn.onclick = () => hwJumpToChar(k);
        const del = document.createElement('button');
        del.type = 'button'; del.className = 'hw-chip-del'; del.textContent = '×';
        del.title = '删除「' + k + '」的笔迹';
        del.onclick = ev => { ev.stopPropagation(); hwDeleteGlyph(k); };
        chip.append(btn, del);
        list.appendChild(chip);
      });
    }
    const countEl = hwEl('hw-count');
    if (countEl) countEl.textContent = trainedCount ? ('（' + trainedCount + ' 字）') : '（空）';
    const saveEl = hwEl('hw-save-state');
    if (saveEl) {
      saveEl.textContent = hwWork.saving ? '正在保存…'
        : (hwWork.dirty ? '有未保存的改动，点【保存我的笔迹】写入服务器。'
          : (handwritingProfile.updatedAt ? '已保存 · 最近 ' + handwritingProfile.updatedAt.replace('T', ' ')
            : '尚未保存到服务器'));
      saveEl.className = 'hw-side-note' + (hwWork.dirty ? ' dirty' : '');
    }
    const meta = hwEl('hw-profile-meta');
    if (meta) meta.textContent = '个人字形库存于笔记根目录的 handwriting.json（不属于笔记 JSON 版本历史）。只使用你亲手写下的字，未训练的字使用系统手写字体回退。';
    const saveBtn = hwEl('hw-save');
    if (saveBtn) {
      saveBtn.disabled = !!hwWork.saving;
      saveBtn.textContent = hwWork.saving ? '保存中…' : '保存我的笔迹';
    }
  }
  function hwCommitDraft() {
    if (!hwWork || !hwWork.touched) return false;
    const ch = hwCurrentChar();
    if (!ch) { hwWork.draft = []; hwWork.touched = false; return false; }
    if (hwWork.draft.length) {
      const glyph = hwNormalizeDraft(hwWork.draft);
      if (glyph) {
        const prev = hwHas(hwWork.glyphs, ch) ? hwWork.glyphs[ch] : null;
        if (JSON.stringify(prev) !== JSON.stringify(glyph)) {
          hwWork.glyphs[ch] = glyph;
          hwWork.dirty = true;
          hwWork.status = '已记录「' + ch + '」的笔迹（待保存）';
        } else {
          hwWork.status = '「' + ch + '」的笔迹没有变化';
        }
      }
    }
    hwWork.touched = false;
    return true;
  }
  function hwLoadDraftForCurrent() {
    if (!hwWork) return;
    const ch = hwCurrentChar();
    const glyph = ch && hwHas(hwWork.glyphs, ch) ? hwWork.glyphs[ch] : null;
    hwWork.draft = glyph ? hwDraftFromGlyph(glyph) : [];
    hwWork.touched = false;
    hwWork.activeStroke = null;
  }
  function hwGoto(delta) {
    if (!hwWork) return;
    hwCommitDraft();
    const next = hwWork.index + delta;
    if (next < 0 || next >= hwWork.samples.length) { hwRenderModalState(); return; }
    hwWork.index = next;
    hwLoadDraftForCurrent();
    hwWork.status = '';
    hwRenderCanvas();
    hwRenderModalState();
  }
  function hwJumpToChar(k) {
    if (!hwWork) return;
    hwCommitDraft();
    let idx = hwWork.samples.indexOf(k);
    if (idx < 0) {
      if (hwWork.samples.length >= HW_MAX_SAMPLES) {
        hwWork.status = '目标字序列已满（' + HW_MAX_SAMPLES + ' 个），请先在输入框里删掉一些字。';
        hwRenderModalState(); return;
      }
      hwWork.samples.push(k);
      const input = hwEl('hw-samples');
      if (input) input.value = hwSamplesText(hwWork.samples);
      idx = hwWork.samples.length - 1;
    }
    hwWork.index = idx;
    hwLoadDraftForCurrent();
    hwWork.status = '';
    hwRenderCanvas();
    hwRenderModalState();
  }
  function hwUndo() {
    if (!hwWork || !hwWork.draft.length) return;
    hwWork.draft.pop();
    hwWork.touched = true;
    hwWork.activeStroke = null;
    hwWork.status = '';
    hwRenderCanvas();
    hwRenderModalState();
  }
  function hwClearCurrent() {
    if (!hwWork || !hwWork.draft.length) return;
    const ch = hwCurrentChar();
    hwWork.draft = [];
    hwWork.touched = true;
    hwWork.activeStroke = null;
    hwWork.status = '已清空当前画布' + (ch && hwHas(hwWork.glyphs, ch)
      ? '；已保存的「' + ch + '」仍在，重新写完并保存后会覆盖它' : '');
    hwRenderCanvas();
    hwRenderModalState();
  }
  function hwSkip() {
    if (!hwWork) return;
    const old = hwCurrentChar();
    hwWork.draft = [];
    hwWork.touched = false;
    hwWork.activeStroke = null;
    if (hwWork.index < hwWork.samples.length - 1) {
      hwWork.index++;
      hwLoadDraftForCurrent();
      hwWork.status = '已跳过「' + old + '」';
      hwRenderCanvas();
    } else {
      hwWork.status = '已经是最后一个字，可以直接点【保存我的笔迹】';
    }
    hwRenderModalState();
  }
  async function hwPersist() {
    if (!hwWork) return { ok: false, error: '弹窗未打开' };
    if (hwWork.saving) return { ok: false, error: '正在保存' };
    hwWork.saving = true;
    const body = { version: 1, enabled: hwWork.enabled !== false, glyphs: hwWork.glyphs };
    const snapshot = JSON.stringify(body.glyphs);
    hwRenderModalState();
    try {
      const r = await fetch(HW_API, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body) });
      const data = await r.json();
      if (!data || !data.ok) throw new Error((data && data.error) || '保存失败');
      handwritingProfile = sanitizeHandwritingProfile({ version: 1, enabled: body.enabled,
        glyphs: body.glyphs, updatedAt: data.updatedAt || '' });
      handwritingLoaded = true;
      updateHandwritingButtonHint();
      if (JSON.stringify(hwWork.glyphs) !== snapshot) hwWork.dirty = true;
      else hwWork.dirty = false;
      hwWork.enabled = handwritingProfile.enabled !== false;
      hwWork.status = '已保存 ' + Object.keys(handwritingProfile.glyphs).length + ' 个字的个人笔迹';
      return { ok: true, data: data };
    } catch (e) {
      const msg = (e && e.message) ? e.message : String(e);
      hwWork.dirty = true;
      return { ok: false, error: msg };
    } finally {
      hwWork.saving = false;
    }
  }
  async function hwSaveProfile() {
    if (!hwWork) return;
    hwCommitDraft();
    if (!hwWork.dirty) {
      hwWork.status = '没有需要保存的改动';
      hwRenderModalState();
      return;
    }
    const r = await hwPersist();
    if (!r.ok) hwWork.status = '保存失败：' + r.error + '（服务器上原有笔迹未改动）';
    hwRenderCanvas();
    hwRenderModalState();
  }
  async function hwDeleteGlyph(k) {
    if (!hwWork || !hwHas(hwWork.glyphs, k)) return;
    if (!confirm('删除「' + k + '」的个人笔迹？')) return;
    delete hwWork.glyphs[k];
    hwWork.dirty = true;
    if (hwCurrentChar() === k) {
      hwWork.draft = []; hwWork.touched = false; hwWork.activeStroke = null;
    }
    hwWork.status = '已删除「' + k + '」的笔迹';
    const r = await hwPersist();
    if (!r.ok) hwWork.status = '删除未保存：' + r.error;
    hwRenderCanvas();
    hwRenderModalState();
  }
  async function hwClearAllGlyphs() {
    if (!hwWork) return;
    const n = Object.keys(hwWork.glyphs).length;
    if (!n) return;
    if (!confirm('清空我的笔迹库？共 ' + n + ' 个字，删除后不可恢复（不影响笔记内容）。')) return;
    hwWork.glyphs = {};
    hwWork.dirty = true;
    hwWork.draft = []; hwWork.touched = false; hwWork.activeStroke = null;
    hwWork.status = '已清空笔迹库（' + n + ' 字）';
    const r = await hwPersist();
    if (!r.ok) hwWork.status = '清空未保存：' + r.error;
    hwRenderCanvas();
    hwRenderModalState();
  }
  function hwApplySamplesText() {
    if (!hwWork) return;
    const input = hwEl('hw-samples');
    const text = input ? input.value : '';
    hwCommitDraft();
    hwWork.samples = hwSamplesFromText(text);
    hwWork.index = 0;
    hwLoadDraftForCurrent();
    hwWork.status = hwWork.samples.length ? '' : '请输入要训练的字（空格和换行会自动忽略）';
    try { localStorage.setItem(HW_SAMPLE_KEY, text); } catch (e) {}
    hwRenderCanvas();
    hwRenderModalState();
  }
  function hwSetStatus(text) {
    if (!hwWork) return;
    hwWork.status = text || '';
    const el = hwEl('hw-state');
    if (el) el.textContent = hwWork.status;
  }
  function openHandwritingModal() {
    const modal = hwModalEl();
    if (!modal) return;
    const input = hwEl('hw-samples');
    let text = '';
    try { text = localStorage.getItem(HW_SAMPLE_KEY) || ''; } catch (e) {}
    if (!text) text = HW_DEFAULT_SAMPLES;
    if (input) input.value = text;
    const glyphCopy = sanitizeHandwritingProfile(handwritingProfile).glyphs;
    hwWork = { glyphs: hwClone(glyphCopy), enabled: handwritingProfile.enabled !== false,
      draft: [], touched: false, dirty: false, samples: hwSamplesFromText(text), index: 0,
      pointerId: null, activeStroke: null, cssSize: 0, dpr: 1, saving: false, status: '' };
    hwLoadDraftForCurrent();
    modal.classList.remove('hidden');
    const box = modal.querySelector('.modal-box');
    if (box) { try { box.focus(); } catch (e) {} }
    hwRenderModalState();
    requestAnimationFrame(() => {
      if (!hwWork) return;
      hwResizeCanvas();
      hwRenderModalState();
    });
  }
  function closeHandwritingModal(force) {
    const modal = hwModalEl();
    if (!modal || modal.classList.contains('hidden')) return;
    if (!force && hwWork && hwWork.dirty) {
      if (!confirm('还有未保存的笔迹改动，关闭将丢弃这些改动。确定关闭吗？')) return;
    }
    modal.classList.add('hidden');
    hwWork = null;
  }
  function hwBindUI() {
    const modal = hwModalEl();
    if (!modal) return;
    const btn = hwEl('btn-handwriting');
    if (btn) btn.onclick = openHandwritingModal;
    hwEl('hw-close').onclick = () => closeHandwritingModal(false);
    hwEl('hw-save').onclick = () => { hwSaveProfile(); };
    hwEl('hw-undo').onclick = hwUndo;
    hwEl('hw-clear').onclick = hwClearCurrent;
    hwEl('hw-prev').onclick = () => hwGoto(-1);
    hwEl('hw-next').onclick = () => hwGoto(1);
    hwEl('hw-skip').onclick = hwSkip;
    hwEl('hw-delete-current').onclick = () => {
      const ch = hwCurrentChar();
      if (ch) hwDeleteGlyph(ch);
    };
    hwEl('hw-clear-all').onclick = () => { hwClearAllGlyphs(); };
    const useEl = hwEl('hw-use');
    if (useEl) useEl.addEventListener('change', async () => {
      if (!hwWork) return;
      hwWork.enabled = !!useEl.checked;
      hwWork.dirty = true;
      const r = await hwPersist();
      if (!r.ok) hwWork.status = '保存开关失败：' + r.error;
      else hwWork.status = hwWork.enabled
        ? '已开启：生成手写卡片时优先使用我的笔迹'
        : '已关闭：仍使用原有系统手写字体（本页笔迹墨色/倾斜）';
      hwRenderModalState();
    });
    document.querySelectorAll('[data-hw-preset]').forEach(b => {
      b.onclick = () => {
        if (!hwWork) return;
        const text = HW_PRESETS[b.dataset.hwPreset] || '';
        const input = hwEl('hw-samples');
        if (input) input.value = text;
        hwApplySamplesText();
      };
    });
    const samplesEl = hwEl('hw-samples');
    if (samplesEl) {
      // 还没开始写时实时更新目标序列；正在写这个字时等失焦/回车再应用，避免画布错位
      samplesEl.addEventListener('input', () => {
        if (!hwWork || hwWork.touched || hwWork.draft.length) return;
        hwApplySamplesText();
      });
      samplesEl.addEventListener('change', hwApplySamplesText);
      samplesEl.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); samplesEl.blur(); }
      });
    }
    const cv = hwEl('hw-canvas');
    if (cv) {
      cv.addEventListener('pointerdown', e => {
        if (!hwWork || hwWork.saving) return;
        if (hwWork.pointerId !== null) return;              // 一次只接受一个指针，避免多指乱画
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (hwWork.draft.length >= HW_MAX_STROKES) { hwSetStatus('这个字的笔画太多了（最多 ' + HW_MAX_STROKES + ' 笔）'); return; }
        e.preventDefault(); e.stopPropagation();
        try { cv.setPointerCapture(e.pointerId); } catch (err) {}
        hwWork.pointerId = e.pointerId;
        const pt = hwPointerFromEvent(e);
        const rect = cv.getBoundingClientRect();
        const S = Math.max(1, rect.width);
        const brushPx = Math.max(2.2, S * 0.024);
        const st = { points: [pt], brush: brushPx / S };
        hwWork.draft.push(st);
        hwWork.activeStroke = st;
        hwWork.touched = true;
        hwRenderCanvas();
        hwRenderModalState();
      });
      cv.addEventListener('pointermove', e => {
        if (!hwWork || hwWork.pointerId !== e.pointerId) return;
        const st = hwWork.activeStroke;
        if (!st) return;
        e.preventDefault();
        const pt = hwPointerFromEvent(e);
        const last = st.points[st.points.length - 1];
        if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.0015) return;
        if (st.points.length >= HW_MAX_POINTS) return;
        st.points.push(pt);
        hwRenderCanvas();
      });
      const endStroke = e => {
        if (!hwWork || hwWork.pointerId !== e.pointerId) return;
        try { cv.releasePointerCapture(e.pointerId); } catch (err) {}
        hwWork.pointerId = null;
        hwWork.activeStroke = null;
        hwRenderCanvas();
        hwRenderModalState();
      };
      cv.addEventListener('pointerup', endStroke);
      cv.addEventListener('pointercancel', endStroke);
      cv.addEventListener('lostpointercapture', e => {
        if (hwWork && hwWork.pointerId === e.pointerId) {
          hwWork.pointerId = null;
          hwWork.activeStroke = null;
        }
      });
    }
    // 弹窗内按键不传到主画布快捷键；Ctrl+Z 撤销上一笔（输入框内交给浏览器文本撤销）
    modal.addEventListener('keydown', e => {
      e.stopPropagation();
      const typing = !!(e.target && e.target.id === 'hw-samples');
      if (e.key === 'Escape') { e.preventDefault(); closeHandwritingModal(false); }
      else if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault(); hwUndo();
      }
    });
    modal.addEventListener('click', e => {
      if (e.target === modal) closeHandwritingModal(false);
    });
  }
  hwBindUI();

  // ---------- 函数图像卡片（笔记页内的可拖动/可缩放/可调范围图像块） ----------
  function renderCards() {
    const layer = document.getElementById('card-layer');
    if (!layer) return;
    layer.innerHTML = '';
    for (const card of curPage().cards || []) {
      if (!card.image) continue;
      const el = document.createElement('div');
      el.className = 'math-card';
      el.style.left = card.x + 'px';
      el.style.top = card.y + 'px';
      el.style.width = card.w + 'px';
      el.style.height = card.h + 'px';
      el.dataset.id = card.id;
      const isFormula = !!card.latex;
      const rangeBtn = isFormula ? ''
        : '<button class="mc-btn" data-act="range" title="调整坐标范围">范围</button>';
      el.innerHTML = '<div class="mc-bar"><span class="mc-title"></span>'
        + '<span class="mc-actions">'
        + (isFormula ? '<button class="mc-btn" data-act="edit" title="编辑 LaTeX 公式并重新渲染">编辑</button>' : '')
        + rangeBtn
        + '<button class="mc-btn" data-act="del" title="删除卡片">✕</button></span></div>'
        + '<img class="mc-img" src="' + card.image + '" alt="图像">'
        + '<div class="mc-resize" title="拖动缩放"></div>';
      // 点击选中：显示边框/标题栏；点空白处取消选中
      el.addEventListener('pointerdown', ev => {
        ev.stopPropagation();
        document.querySelectorAll('.math-card.selected').forEach(x => { if (x !== el) x.classList.remove('selected'); });
        el.classList.add('selected');
      });
      el.querySelector('.mc-title').textContent = isFormula
        ? (card.latex || card.title || '公式') : (card.expr || card.title || '图像');
      // 没有表达式的图片卡片不显示“范围”（无坐标范围可调）
      const rangeEl = el.querySelector('[data-act="range"]');
      if (rangeEl && !card.expr) rangeEl.style.display = 'none';
      // 公式卡片：双击卡片（标题栏除外）也能重新编辑 LaTeX
      if (isFormula) el.addEventListener('dblclick', ev => {
        if (ev.target.closest('.mc-bar')) return;
        ev.stopPropagation();
        editFormulaCard(card);
      });
      // 拖动移动
      el.querySelector('.mc-bar').addEventListener('pointerdown', ev => {
        ev.stopPropagation(); ev.preventDefault();
        const startX = ev.clientX, startY = ev.clientY, ox = card.x, oy = card.y;
        const move = e2 => {
          card.x = Math.max(0, ox + (e2.clientX - startX) / zoom);
          card.y = Math.max(0, oy + (e2.clientY - startY) / zoom);
          el.style.left = card.x + 'px'; el.style.top = card.y + 'px';
          autoExtendForCard(card);   // 拖到右/下边缘外时把纸变大
        };
        const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); savePages(); };
        document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
      });
      // 右下角缩放
      el.querySelector('.mc-resize').addEventListener('pointerdown', ev => {
        ev.stopPropagation(); ev.preventDefault();
        const startX = ev.clientX, startY = ev.clientY, ow = card.w, oh = card.h;
        const move = e2 => {
          card.w = Math.max(120, ow + (e2.clientX - startX) / zoom);
          card.h = Math.max(90, oh + (e2.clientY - startY) / zoom);
          el.style.width = card.w + 'px'; el.style.height = card.h + 'px';
          autoExtendForCard(card);   // 放大卡片超出纸张时自动延伸
        };
        const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); savePages(); };
        document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
      });
      // 按钮
      el.querySelectorAll('.mc-btn').forEach(b => b.addEventListener('click', ev => {
        ev.stopPropagation();
        const act = b.dataset.act;
        if (act === 'del') {
          if (!confirm(isFormula ? '删除这张公式卡片？' : '删除这张函数图像卡片？')) return;
          curPage().cards = curPage().cards.filter(c => c.id !== card.id);
          savePages(); renderCards();
        } else if (act === 'range') {
          editCardRange(card, el);
        } else if (act === 'edit') {
          editFormulaCard(card);
        }
      }));
      layer.appendChild(el);
    }
  }
  function editCardRange(card, el) {
    const r = card.range || {};
    const box = document.createElement('div');
    box.className = 'mc-range-pop';
    box.innerHTML = '<div class="mcr-title">坐标范围</div>'
      + '<label>x 最小 <input type="number" step="any" data-k="xmin" value="' + (r.xmin ?? -10) + '"></label>'
      + '<label>x 最大 <input type="number" step="any" data-k="xmax" value="' + (r.xmax ?? 10) + '"></label>'
      + '<label>y 最小 <input type="number" step="any" data-k="ymin" value="' + (r.ymin ?? '') + '" placeholder="自动"></label>'
      + '<label>y 最大 <input type="number" step="any" data-k="ymax" value="' + (r.ymax ?? '') + '" placeholder="自动"></label>'
      + '<div class="mcr-actions"><button data-act="cancel">取消</button><button data-act="ok" class="primary">应用</button></div>';
    document.body.appendChild(box);
    const rect = el.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 230)) + 'px';
    box.style.top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 260)) + 'px';
    box.querySelector('[data-act="cancel"]').onclick = () => box.remove();
    box.querySelector('[data-act="ok"]').onclick = async () => {
      const vals = {};
      box.querySelectorAll('input').forEach(inp => { vals[inp.dataset.k] = inp.value.trim(); });
      const xmin = vals.xmin === '' ? -10 : parseFloat(vals.xmin);
      const xmax = vals.xmax === '' ? 10 : parseFloat(vals.xmax);
      const ymin = vals.ymin === '' ? null : parseFloat(vals.ymin);
      const ymax = vals.ymax === '' ? null : parseFloat(vals.ymax);
      if (!(xmax > xmin)) { alert('x 最大必须大于 x 最小'); return; }
      if (ymin !== null && ymax !== null && !(ymax > ymin)) { alert('y 最大必须大于 y 最小'); return; }
      box.remove();
      el.querySelector('.mc-img').style.opacity = '.35';
      const r2 = await renderFunctionCardImage(card.expr, { xmin, xmax, ymin, ymax });
      el.querySelector('.mc-img').style.opacity = '1';
      if (!r2.ok) { alert(r2.error || '重新渲染失败'); return; }
      card.image = r2.image; card.range = { xmin, xmax, ymin, ymax };
      savePages(); renderCards();
    };
  }
  async function renderFunctionCardImage(expr, range) {
    try {
      const resp = await fetch('/api/render', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ expr, ...(range || {}) }) });
      const data = await resp.json();
      if (!data.ok) return { ok:false, error:data.error || '渲染失败' };
      return { ok:true, image:data.image, kind:data.kind, info:data.info };
    } catch (e) { return { ok:false, error:e.message }; }
  }
  // 把 AI 返回的函数图像存为笔记卡片（供 AI 卡片按钮调用）
  window.__inkpadAddCard = async function(expr, image, range) {
    if (!image) return false;
    const r = range || { xmin:-10, xmax:10, ymin:null, ymax:null };
    const card = { id: 'c' + Date.now().toString(36), expr: expr || '', image, x: 60 + ((curPage().cards||[]).length % 3) * 40,
                   y: 120 + ((curPage().cards||[]).length % 3) * 40, w: 420, h: 300, range: r };
    (curPage().cards || (curPage().cards = [])).push(card);
    autoExtendForCard(card);
    savePages(); renderCards();
    return true;
  };
  // 导入图片文件为笔记卡片
  const fileInput = document.getElementById('file-input');
  document.getElementById('btn-import').onclick = () => fileInput.click();
  fileInput.onchange = () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) { alert('目前只支持插入图片文件（png/jpg/gif/webp）'); fileInput.value = ''; return; }
    if (file.size > 8 * 1024 * 1024) { alert('图片太大（>8MB），请压缩后再插入'); fileInput.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      __inkpadAddImageCard(dataUrl, file.name);
      fileInput.value = '';
    };
    reader.onerror = () => { alert('读取文件失败'); fileInput.value = ''; };
    reader.readAsDataURL(file);
  };

  // ---------- 剪贴板粘贴（Ctrl+V）与文件拖放 ----------
  // 当前视口中心对应的纸张逻辑坐标，用于把粘贴/拖放的图放到眼前
  function viewportLogicalCenter() {
    const area = document.getElementById('canvas-area');
    const ar = area.getBoundingClientRect();
    const wr = paperWrap.getBoundingClientRect();
    const cx = (ar.left + area.clientWidth / 2 - wr.left) / zoom - 200;
    const cy = (ar.top + area.clientHeight / 2 - wr.top) / zoom - 120;
    const pw = pageWidth(curPage()), ph = pageHeight(curPage());
    return { x: Math.max(20, Math.min(pw - 220, cx)), y: Math.max(40, Math.min(ph - 160, cy)) };
  }
  function addImageFile(file, pos) {
    if (!/^image\//.test(file.type || '')) { return false; }
    if (file.size > 8 * 1024 * 1024) { alert('图片太大（>8MB）：' + (file.name || '剪贴板图片')); return false; }
    const reader = new FileReader();
    reader.onload = () => __inkpadAddImageCard(String(reader.result || ''), file.name || '', pos || viewportLogicalCenter());
    reader.onerror = () => alert('读取图片失败');
    reader.readAsDataURL(file);
    return true;
  }
  function addTextAt(text, pos) {
    const p = pos || viewportLogicalCenter();
    const rec = { x: Math.round(p.x) + 'px', y: Math.round(p.y) + 'px', size: Math.max(18, brushSize * 6) + 'px', color: currentColor, text: text };
    curPage().texts.push(rec);
    autoExtendForTextRecord(rec);
    savePages(); renderTexts();
  }
  document.addEventListener('paste', e => {
    const t = e.target;
    // 正在输入框/可编辑文字里，交给浏览器原生粘贴
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const cd = e.clipboardData;
    if (!cd) return;
    const files = [];
    if (cd.items) for (const it of cd.items) { if (it.kind === 'file') { const f = it.getAsFile(); if (f) files.push(f); } }
    if (!files.length && cd.files) for (const f of cd.files) files.push(f);
    if (files.length) {
      e.preventDefault();
      let any = false;
      files.forEach(f => { if (addImageFile(f, viewportLogicalCenter())) any = true; });
      if (!any) alert('剪贴板里的文件不是图片，目前只能插入图片（png/jpg/gif/webp）');
      return;
    }
    const txt = (cd.getData('text/plain') || '').trim();
    if (txt) { e.preventDefault(); addTextAt(txt); }
  });
  // 从资源管理器拖图片到画布上
  canvasArea.addEventListener('dragover', e => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  canvasArea.addEventListener('drop', e => {
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    let any = false;
    for (const f of e.dataTransfer.files) if (addImageFile(f, viewportLogicalCenter())) any = true;
    if (!any) alert('拖入的文件不是图片，目前只能插入图片（png/jpg/gif/webp）');
  });
  document.getElementById('btn-paste').onclick = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        let any = false;
        for (const it of items) {
          const imgType = (it.types || []).find(x => /^image\//.test(x));
          if (imgType) { const blob = await it.getType(imgType); const f = new File([blob], '粘贴图片.png', { type: imgType }); if (addImageFile(f, viewportLogicalCenter())) any = true; }
        }
        if (!any) {
          const txt = await navigator.clipboard.readText().catch(() => '');
          if (txt && txt.trim()) addTextAt(txt.trim());
          else alert('剪贴板里没有图片或文字；也可以直接在页面按 Ctrl+V 粘贴');
        }
        return;
      }
    } catch (err) { /* 权限被拒 → 退回手动 Ctrl+V */ }
    alert('请直接在笔记页按 Ctrl+V 粘贴图片或文字（浏览器未授权读取剪贴板）');
  };
  function __inkpadAddImageCard(image, name, pos) {
    const cards = curPage().cards || (curPage().cards = []);
    const p = pos || viewportLogicalCenter();
    const im = new Image();
    im.onload = () => {
      const maxW = 480, maxH = 520;
      const ratio = im.width ? (im.height / im.width) : 0.75;
      let w = Math.min(maxW, im.width || maxW);
      let h = w * ratio;
      if (h > maxH) { h = maxH; w = Math.max(120, h / (ratio || 0.75)); }
      const card = { id: 'c' + Date.now().toString(36), expr: '', title: name || '图片', image,
                     x: Math.round(p.x), y: Math.round(p.y), w: Math.round(w), h: Math.max(120, Math.round(h)) };
      cards.push(card); autoExtendForCard(card); savePages(); renderCards();
    };
    im.onerror = () => {
      const card = { id: 'c' + Date.now().toString(36), expr: '', title: name || '图片', image,
                     x: Math.round(p.x), y: Math.round(p.y), w: 420, h: 300 };
      cards.push(card); autoExtendForCard(card); savePages(); renderCards();
    };
    im.src = image;
  }

  // ---------- 可复用页面渲染器（P1-D：导出 / 选区截图 / 以后多页 PDF 共用同一套渲染） ----------
  // 背景绘制沿用原来的设备像素坐标，保证与旧导出的底纹一致。
  function drawPageBackground(cx, page, dpr) {
    const W = Math.round(pageWidth(page) * dpr), H = Math.round(pageHeight(page) * dpr);
    cx.save();
    cx.setTransform(1, 0, 0, 1, 0, 0);
    cx.fillStyle = pageColorOf(page); cx.fillRect(0, 0, W, H);
    const exportBg = pageBgOf(page);
    if (exportBg === 'ruled') {
      cx.strokeStyle = '#e8eef7'; cx.lineWidth = 1;
      for (let y = 40*dpr; y < H; y += 40*dpr) { cx.beginPath(); cx.moveTo(0,y); cx.lineTo(W,y); cx.stroke(); }
    } else if (exportBg === 'grid') {
      cx.strokeStyle = '#e3ebf6'; cx.lineWidth = 1;
      for (let x = 40*dpr; x < W; x += 40*dpr) { cx.beginPath(); cx.moveTo(x,0); cx.lineTo(x,H); cx.stroke(); }
      for (let y = 40*dpr; y < H; y += 40*dpr) { cx.beginPath(); cx.moveTo(0,y); cx.lineTo(W,y); cx.stroke(); }
    } else if (exportBg === 'dots') {
      cx.fillStyle = '#c9d6e8';
      for (let y = 26*dpr; y < H; y += 26*dpr)
        for (let x = 26*dpr; x < W; x += 26*dpr) {
          cx.beginPath(); cx.arc(x, y, 1.3*dpr, 0, Math.PI*2); cx.fill();
        }
    }
    cx.restore();
  }
  // 把一页的笔迹离屏重放（先荧光笔、再其他，与画布一致；橡皮的擦除作用保留），不依赖当前画布。
  function renderPageStrokesToCanvas(page, dpr) {
    const W = Math.round(pageWidth(page) * dpr), H = Math.round(pageHeight(page) * dpr);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const cx = c.getContext('2d');
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const ss = (page && page.strokes) || [];
    for (const s of ss) if (s.tool === 'highlighter') paintStroke(cx, s, 0, 0);
    for (const s of ss) if (s.tool !== 'highlighter') paintStroke(cx, s, 0, 0);
    return c;
  }
  // 渲染任意一页：纸张背景 + 笔迹 + 文字（含富文本）+ 卡片图片。
  // opts: { dpr, background:'page'|'white', cards:true, useLiveBoard:false }
  // 以后做多页 PDF 时：await preloadCardImages(pg); renderPageToCanvas(pg, {dpr}) 逐页取 canvas 即可。
  function renderPageToCanvas(page, opts) {
    opts = opts || {};
    const dpr = Number(opts.dpr) > 0 ? Number(opts.dpr) : (window.devicePixelRatio || 1);
    const W = Math.round(pageWidth(page) * dpr), H = Math.round(pageHeight(page) * dpr);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const cx = c.getContext('2d');
    if ((opts.background || 'page') === 'page') drawPageBackground(cx, page, dpr);
    else { cx.fillStyle = opts.fill || '#fff'; cx.fillRect(0, 0, W, H); }
    const live = !!opts.useLiveBoard && page === curPage() && board.width === W && board.height === H;
    if (live) cx.drawImage(board, 0, 0);
    else cx.drawImage(renderPageStrokesToCanvas(page, dpr), 0, 0);
    for (const rec of (page.texts || [])) paintTextRecord(cx, rec, 0, 0, dpr);
    if (opts.cards !== false) {
      for (const card of (page.cards || [])) {
        if (!card.image) continue;
        let im = card._img || null;
        if (!im) { im = new Image(); im.src = card.image; card._img = im; }
        if (im.complete && im.naturalWidth) cx.drawImage(im, card.x*dpr, card.y*dpr, card.w*dpr, card.h*dpr);
      }
    }
    return c;
  }
  // 导出到 WPS 云（PNG/PDF 由后端根据这张 PNG 生成）
  function exportFullPage(format) {
    const pg = curPage();
    // 与多页 PDF 相同：按页面大小自动限制导出 DPR，超大/延伸后的页面不会一次性分配巨型画布。
    return renderPageToCanvas(pg, { dpr: exportDprForPage(pg), useLiveBoard: true }).toDataURL('image/png');
  }
  function preloadCardImages(pg) {
    const cards = (pg || curPage()).cards || [];
    return Promise.all(cards.filter(c => c.image).map(c => new Promise(res => {
      if (c._img && c._img.complete) { res(); return; }
      const im = new Image();
      let settled = false;
      let timer = 0;
      const done = () => { if (settled) return; settled = true; clearTimeout(timer); res(); };
      // 图片损坏/加载卡住时不让整次导出永远挂起（超时后按未加载处理，卡片会被跳过）。
      timer = setTimeout(done, 15000);
      im.onload = () => { c._img = im; done(); };
      im.onerror = () => done();
      im.src = c.image;
    })));
  }
  // 多页导出专用：临时把异步图片加载进 card._img 供共享渲染器使用，渲染后恢复原状，
  // 避免给页面记录新增 _img 字段（保持“导出不改动当前页面数据”）。
  async function preloadCardImagesForExport(pg) {
    const cards = (pg && pg.cards) || [];
    const saved = cards.map(c => ({ card: c, had: Object.prototype.hasOwnProperty.call(c, '_img'), prev: c._img }));
    await preloadCardImages(pg);
    return () => {
      for (const s of saved) {
        if (s.had) s.card._img = s.prev;
        else delete s.card._img;
      }
    };
  }
  document.getElementById('btn-export').onclick = async () => {
    const fmt = (confirm('导出为 PDF？\\n确定 = PDF，取消 = PNG 图片') ? 'pdf' : 'png');
    const name = 'InkPad笔记-第' + (pageIndex+1) + '页-' + new Date().toISOString().slice(0,10);
    const btn = document.getElementById('btn-export');
    const old = btn.innerHTML; btn.disabled = true; btn.title = '导出中…';
    try {
      await preloadCardImages();
      const body = { image: exportFullPage(fmt), format: fmt, name: name };
      const r = await fetch('/api/export', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const data = await r.json();
      if (!data.ok) throw new Error(data.error || '导出失败');
      alert('已导出到 WPS 云同步文件夹：\n' + data.path + '\n\nWPS 会自动上传到云空间。');
    } catch (e) {
      alert('导出失败：' + e.message);
    } finally { btn.innerHTML = old; btn.disabled = false; btn.title = '导出到 WPS 云空间'; }
  };

  // ---------- 打印当前页 ----------
  async function printCurrentPage() {
    try { await preloadCardImages(); } catch (e) {}
    const img = exportFullPage('png');           // 完整页（背景 + 笔迹 + 文字 + 卡片）
    const w = window.open('', '_blank');
    if (!w) { alert('浏览器拦截了新窗口；请允许弹出窗口后再试，或直接用【导出WPS】导出 PDF。'); return; }
    w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>InkPad 打印</title>' +
      '<style>@page{margin:12mm}html,body{margin:0;padding:0}img{width:100%;height:auto;display:block}' +
      '@media print{html,body{margin:0}}</style></head><body><img src="' + img + '" onload="window.focus();window.print()">' +
      '<script>window.onload=function(){setTimeout(function(){window.print()},400)}<\/script></body></html>');
    w.document.close();
  }
  document.getElementById('btn-print').onclick = printCurrentPage;

  // ---------- 多页 / 整本笔记本 PDF 导出（P1-E） ----------
  // 复用 renderPageToCanvas 离屏渲染任意页；页面图像分批上传到服务端暂存，最后用 Pillow 合成 PDF。
  // 整个过程不切换当前页、不改动选区 / 缩放 / 当前画布。
  const PDF_EXPORT_DPR = 2;                       // 常规页面 2× 分辨率
  const PDF_EXPORT_MAX_SIDE = 4096;               // 超大纸张时限制最长边，避免画布内存爆炸
  const PDF_EXPORT_MAX_PIXELS = 12 * 1024 * 1024;
  const PDF_EXPORT_DPI = 192;                     // 2× 像素按 96dpi 逻辑尺寸嵌入 PDF
  const PDF_APPEND_BATCH = 6;                     // 每次上传的页数
  const PDF_APPEND_BATCH_CHARS = 24 * 1024 * 1024; // 单批 data URL 总字符上限
  const pdfModal = document.getElementById('pdf-modal');
  let pdfBusy = false;
  let pdfDirReady = false;
  let pdfCounts = { section: 0, notebook: 0, all: 0 };

  function exportDprForPage(pg) {
    const w = pageWidth(pg), h = pageHeight(pg);
    // 不设 0.5 的下限：超大/延伸后的页面必须服从像素与边长上限（否则会分配巨型画布或被服务端拒绝）。
    return Math.max(0.05, Math.min(PDF_EXPORT_DPR, PDF_EXPORT_MAX_SIDE / Math.max(w, h),
      Math.sqrt(PDF_EXPORT_MAX_PIXELS / (w * h))));
  }
  // 导出范围 → 页面下标（全局 pages 顺序内的相对顺序）。
  //   当前分区：与右侧页签一致的该分区页面顺序（含子页）
  //   整本笔记本 / 全部笔记本：按分区树先序遍历（含子分区），再按各分区的页面顺序
  function exportScopePages(scope) {
    const out = [], seen = new Set();
    const add = gi => { if (!seen.has(gi)) { seen.add(gi); out.push(gi); } };
    if (scope === 'section') {
      pagesIn(activeSection).forEach(add);
      return out;
    }
    const addNotebook = nb => {
      for (const x of allSections(nb.sections || [])) {
        pages.forEach((p, gi) => { if (p && p.sectionId === x.node.id) add(gi); });
      }
    };
    if (scope === 'notebook') addNotebook(activeNBObj());
    else notebooks.forEach(addNotebook);
    return out;
  }
  function exportScopeName(scope) {
    if (scope === 'section') return activeNBObj().name + '-' + sectionPath(activeSection).join('-');
    if (scope === 'notebook') return activeNBObj().name;
    return 'InkPad-全部笔记本';
  }
  function selectedPdfScope() {
    const el = document.querySelector('input[name="pdf-scope"]:checked');
    return el ? el.value : 'section';
  }
  function setPdfStartState() {
    const start = document.getElementById('pdf-start');
    const cancel = document.getElementById('pdf-cancel');
    if (!start) return;
    const n = pdfCounts[selectedPdfScope()] || 0;
    start.disabled = pdfBusy || !pdfDirReady || n < 1;
    start.textContent = pdfBusy ? '导出中…' : '开始导出';
    if (cancel) cancel.disabled = pdfBusy;
  }
  function setPdfResult(kind, text) {
    const el = document.getElementById('pdf-result');
    if (!el) return;
    el.className = 'pdf-result ' + kind;
    el.textContent = text;
  }
  function setPdfProgress(done, total, text) {
    const wrap = document.getElementById('pdf-progress');
    const fill = document.getElementById('pdf-progress-fill');
    const label = document.getElementById('pdf-progress-text');
    if (wrap) wrap.classList.remove('hidden');
    if (fill) fill.style.width = (total > 0 ? Math.max(0, Math.min(100, done / total * 100)) : 0) + '%';
    if (label) label.textContent = text || '';
  }
  async function pdfPost(payload) {
    const r = await fetch('/api/export-pdf', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    let d = null;
    try { d = await r.json(); } catch (e) { throw new Error('导出服务返回异常（HTTP ' + r.status + '）'); }
    if (!d || !d.ok) throw new Error((d && d.error) || '导出失败');
    return d;
  }
  async function openPdfModal() {
    if (pdfBusy) return;
    pdfDirReady = false;
    pdfCounts = { section: exportScopePages('section').length,
                  notebook: exportScopePages('notebook').length,
                  all: exportScopePages('all').length };
    const setText = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    setText('pdf-count-section', pdfCounts.section);
    setText('pdf-count-notebook', pdfCounts.notebook);
    setText('pdf-count-all', pdfCounts.all);
    setText('pdf-scope-section-desc', activeNBObj().name + ' › ' + sectionPath(activeSection).join(' › '));
    setText('pdf-scope-notebook-desc', activeNBObj().name + ' · 所有分区（含子分区、子页）');
    const result = document.getElementById('pdf-result');
    if (result) { result.className = 'pdf-result hidden'; result.textContent = ''; }
    document.getElementById('pdf-progress').classList.add('hidden');
    const fill = document.getElementById('pdf-progress-fill');
    if (fill) fill.style.width = '0%';
    const pt = document.getElementById('pdf-progress-text');
    if (pt) pt.textContent = '';
    const hint = document.getElementById('pdf-dir-hint');
    hint.className = 'pdf-dir-hint checking';
    hint.textContent = '正在检查导出位置…';
    pdfModal.classList.remove('hidden');
    setPdfStartState();
    try {
      const r = await fetch('/api/config');
      const cfg = await r.json();
      const dir = cfg && cfg.wps_dir ? String(cfg.wps_dir) : '';
      if (!dir) {
        hint.className = 'pdf-dir-hint error';
        hint.textContent = '未配置导出文件夹：请先在【设置】→「WPS 云同步目录」指定一个存在的文件夹，再回来导出。';
      } else {
        hint.className = 'pdf-dir-hint ok';
        hint.textContent = '保存到：' + dir + '\\InkPad';
        pdfDirReady = true;
      }
    } catch (e) {
      hint.className = 'pdf-dir-hint error';
      hint.textContent = '检查导出位置失败：' + (e && e.message ? e.message : e);
    }
    setPdfStartState();
  }
  function closePdfModal() {
    if (pdfBusy) return;
    pdfModal.classList.add('hidden');
  }
  async function runPdfExport() {
    if (pdfBusy) return;
    if (!pdfDirReady) { setPdfResult('error', '导出文件夹未配置或不存在，请先在【设置】里指定。'); return; }
    const scope = selectedPdfScope();
    const idxs = exportScopePages(scope);
    const total = idxs.length;
    if (!total) { setPdfResult('error', '该范围内没有可导出的页面。'); return; }
    if (total > 500) { setPdfResult('error', '一次最多导出 500 页，请改用较小的范围（例如当前分区）。'); return; }
    // 若正在编辑文字块，先把 DOM 内容提交回记录，避免导出旧内容；不切换页面/缩放/选区。
    try { flushActiveTextEditor(); } catch (e) {}
    pdfBusy = true;
    setPdfStartState();
    const result = document.getElementById('pdf-result');
    if (result) { result.className = 'pdf-result hidden'; result.textContent = ''; }
    setPdfProgress(0, total, '准备导出…');
    let token = '', okCount = 0, failCount = 0;
    try {
      const init = await pdfPost({ action: 'init', name: exportScopeName(scope), total, dpi: PDF_EXPORT_DPI });
      token = init.token;
      let batch = [], batchChars = 0;
      for (let k = 0; k < total; k++) {
        setPdfProgress(k, total, `正在渲染第 ${k + 1} / ${total} 页…（成功 ${okCount}，失败 ${failCount}）`);
        let image = null;
        let restoreCards = null;
        try {
          const pg = pages[idxs[k]];
          if (!pg) throw new Error('页面不存在');
          restoreCards = await preloadCardImagesForExport(pg);
          const canvas = renderPageToCanvas(pg, { dpr: exportDprForPage(pg), background: 'page', cards: true });
          image = canvas.toDataURL('image/png');
          canvas.width = 0; canvas.height = 0;   // 及时释放离屏画布
        } catch (e) {
          failCount++;
          console.error('多页 PDF：第 ' + (idxs[k] + 1) + ' 页渲染失败', e);
        } finally {
          if (restoreCards) restoreCards();
        }
        if (image) { batch.push({ index: k, image }); batchChars += image.length; }
        if (batch.length && (batch.length >= PDF_APPEND_BATCH || batchChars >= PDF_APPEND_BATCH_CHARS || k === total - 1)) {
          const sent = await pdfPost({ action: 'append', token, pages: batch });
          okCount += Number(sent.accepted) || batch.length;
          batch = []; batchChars = 0;
        }
        setPdfProgress(k + 1, total, `已处理 ${k + 1} / ${total} 页（成功 ${okCount}，失败 ${failCount}）…`);
        await new Promise(resolve => setTimeout(resolve, 0));   // 让界面刷新/保持可响应
      }
      if (!okCount) throw new Error('没有页面成功渲染');
      const fin = await pdfPost({ action: 'finish', token });
      token = '';
      const failText = failCount ? `，失败 ${failCount} 页` : '，全部成功';
      const size = fin.bytes ? `（${(fin.bytes / 1024 / 1024).toFixed(2)} MB）` : '';
      setPdfProgress(total, total, `导出完成：成功 ${fin.pages} 页，失败 ${failCount} 页`);
      setPdfResult('success', `已导出 ${fin.pages} 页（共 ${total} 页${failText}）${size}\n${fin.path}`);
    } catch (e) {
      if (token) { try { await pdfPost({ action: 'abort', token }); } catch (e2) {} }
      setPdfResult('error', '导出失败：' + (e && e.message ? e.message : e) +
        (okCount || failCount ? `\n已成功渲染 ${okCount} 页，失败 ${failCount} 页` : ''));
    } finally {
      pdfBusy = false;
      setPdfStartState();
    }
  }
  document.getElementById('btn-export-multi').onclick = openPdfModal;
  document.getElementById('pdf-cancel').onclick = closePdfModal;
  document.getElementById('pdf-start').onclick = runPdfExport;
  document.querySelectorAll('input[name="pdf-scope"]').forEach(r =>
    r.addEventListener('change', () => { if (!pdfBusy) setPdfStartState(); }));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !pdfModal.classList.contains('hidden')) closePdfModal();
  });

  // ---------- 打开存储文件夹（OneNote 式：按当前笔记本打开对应目录） ----------
  async function openFolder(which) {
    const payload = { which: which || 'notes' };
    if (which === 'notebook') payload.nbName = activeNBObj().name;
    try {
      const r = await fetch('/api/open-folder', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const d = await r.json();
      if (!d.ok) alert('打开文件夹失败：' + (d.error || ''));
    } catch (e) { alert('打开文件夹失败：' + e.message); }
  }
  document.getElementById('btn-open-folder').onclick = () => openFolder('notebook');
  document.getElementById('btn-open-notes-folder').onclick = () => openFolder('notes');

  // ---------- 设置 ----------
  const modal = document.getElementById('settings-modal');
  document.getElementById('btn-settings').onclick = async () => {
    const r = await fetch('/api/config'); const cfg = await r.json();
    document.getElementById('set-apikey').value = '';
    document.getElementById('set-apikey').placeholder = cfg.deepseek_api_key ? '***已配置***（留空不修改）' : 'sk-...';
    document.getElementById('set-model').value = cfg.deepseek_model || 'deepseek-flash';
    document.getElementById('set-wpsdir').value = cfg.wps_export_dir || '';
    document.getElementById('set-wpsdir').placeholder = cfg.wps_dir || '自动检测';
    document.getElementById('wps-dir-hint').textContent = cfg.wps_dir ? ('检测到 WPS 同步目录：' + cfg.wps_dir) : '未检测到 WPS 同步盘，请手动指定文件夹。';
    // 笔记存储位置
    try {
      const nr = await fetch('/api/notes'); const nd = await nr.json();
      const ndir = nd.notesRoot || nd.notesDir || '';
      const nEl = document.getElementById('set-notes-dir');
      if (nEl) nEl.value = ndir || '（未知）';
      const nHint = document.getElementById('notes-dir-hint');
      if (nHint) nHint.textContent = nd.exists
        ? ('笔记文件夹：' + ndir + '（每个笔记本/分区/页面各一个文件）')
        : ('笔记会在你写第一笔后自动保存到：' + (ndir || '(未知)'));
    } catch (e) {}
    modal.classList.remove('hidden');
  };
  document.getElementById('btn-settings-close').onclick = () => modal.classList.add('hidden');
  document.getElementById('btn-settings-save').onclick = async () => {
    const key = document.getElementById('set-apikey').value.trim();
    const model = document.getElementById('set-model').value.trim();
    const wpsdir = document.getElementById('set-wpsdir').value.trim();
    const cfg = {};
    if (key && !key.startsWith('***')) cfg.deepseek_api_key = key;
    cfg.deepseek_model = model;
    cfg.wps_export_dir = wpsdir;
    await fetch('/api/config', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(cfg)});
    modal.classList.add('hidden');
    alert('设置已保存');
  };

  // ---------- 全局搜索（页面标题 / 正文 / 卡片） ----------
  const searchInput = document.getElementById('global-search');
  const searchResults = document.getElementById('search-results');
  let searchTimer = null;
  function allSectionInfo() {
    const map = new Map();
    for (const nb of notebooks) {
      const walk = (list, path) => {
        for (const s of (list || [])) {
          const p = path.concat(s.name);
          map.set(s.id, { nb, path: p });
          walk(s.children || [], p);
        }
      };
      walk(nb.sections || [], []);
    }
    return map;
  }
  function pageSearchText(pg) {
    let s = (pg.title || '') + '\n';
    for (const t of (pg.texts || [])) s += textRecordPlain(t) + '\n';
    // P1-G：链接也参与搜索。外部链接匹配显示文字与 URL；内链额外匹配目标页面标题、
    // 所在笔记本 / 分区路径（目标改名、移动后仍然能按最新标题/路径找到来源页）。
    for (const l of pageLinkEntries(pg)) {
      if (l.kind === 'external') {
        s += (l.label || '') + ' ' + l.href + '\n';
      } else if (l.targetGi >= 0) {
        s += (l.label || '') + ' ' + l.href + ' 参考页面 ' + l.targetTitle + ' ' +
          l.notebook + ' ' + l.section + '\n';
      } else {
        s += (l.label || '') + ' ' + l.href + ' 目标页面已删除\n';
      }
    }
    for (const c of (pg.cards || [])) s += (c.title || '') + '\n' + (c.expr || '') + '\n' + (c.latex || '') + '\n';
    return s;
  }
  function renderSearchResults() {
    if (!searchInput || !searchResults) return;
    const q = searchInput.value.trim();
    if (!q) { searchResults.classList.add('hidden'); searchResults.innerHTML = ''; return; }
    const ql = q.toLowerCase();
    const info = allSectionInfo();
    const results = [];
    pages.forEach((pg, gi) => {
      const si = info.get(pg.sectionId);
      if (!si) return;
      const body = pageSearchText(pg);
      const hay = (body + '\n' + si.nb.name + '\n' + si.path.join(' ')).toLowerCase();
      if (!hay.includes(ql)) return;
      const idx = body.toLowerCase().indexOf(ql);
      let snippet = '标题匹配';
      if (idx >= 0) snippet = body.slice(Math.max(0, idx - 30), idx + q.length + 50).replace(/\s+/g, ' ');
      else if ((si.nb.name + ' ' + si.path.join(' ')).toLowerCase().includes(ql))
        snippet = '笔记本/分区：' + si.nb.name + ' › ' + si.path.join(' › ');
      results.push({ gi, title: pg.title || '无标题页', nb: si.nb.name, path: si.path.join(' › '), snippet });
    });
    searchResults.innerHTML = '';
    if (!results.length) {
      const empty = document.createElement('div');
      empty.className = 'search-empty'; empty.textContent = '没有匹配的页面';
      searchResults.appendChild(empty);
    } else {
      results.slice(0, 30).forEach(r => {
        const item = document.createElement('div');
        item.className = 'search-item';
        const title = document.createElement('div');
        title.className = 'search-item-title'; title.textContent = r.title;
        const path = document.createElement('div');
        path.className = 'search-item-path'; path.textContent = r.nb + ' › ' + r.path;
        const snip = document.createElement('div');
        snip.className = 'search-item-snippet'; snip.textContent = r.snippet;
        item.append(title, path, snip);
        item.onclick = () => {
          const pg = pages[r.gi];
          if (!pg) return;
          const nb = notebooks.find(n => allSections(n.sections).some(x => x.node.id === pg.sectionId));
          if (!nb) return;
          activeNB = nb.id; sections = nb.sections; activeSection = pg.sectionId; pageIndex = r.gi;
          localStorage.setItem(ACTIVE_NB_KEY, activeNB);
          localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
          searchResults.classList.add('hidden');
          savePages(); showPage();
        };
        searchResults.appendChild(item);
      });
    }
    searchResults.classList.remove('hidden');
  }
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderSearchResults, 120);
    });
    searchInput.addEventListener('focus', () => { if (searchInput.value.trim()) renderSearchResults(); });
    searchInput.addEventListener('keydown', e => {
      if (e.key === 'Escape') { searchResults.classList.add('hidden'); searchInput.blur(); }
      if (e.key === 'Enter') {
        const first = searchResults.querySelector('.search-item');
        if (first) first.click();
      }
    });
  }
  document.addEventListener('click', e => {
    if (searchResults && !e.target.closest('.tb-search')) searchResults.classList.add('hidden');
  });
  document.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'f') return;
    if (document.body.classList.contains('focus-mode')) return;
    const hwOpen = document.getElementById('handwriting-modal');
    if (hwOpen && !hwOpen.classList.contains('hidden')) return;
    const inp = document.getElementById('global-search');
    if (!inp) return;
    e.preventDefault();
    inp.focus(); inp.select();
  });

  // ---------- 历史版本 ----------
  const versionsModal = document.getElementById('versions-modal');
  async function loadVersions() {
    const list = document.getElementById('versions-list');
    if (!list) return;
    list.innerHTML = '<div class="versions-empty">加载中…</div>';
    try {
      const r = await fetch('/api/versions');
      const d = await r.json();
      list.innerHTML = '';
      if (!d.ok) throw new Error(d.error || '读取失败');
      if (!d.versions || !d.versions.length) {
        const empty = document.createElement('div');
        empty.className = 'versions-empty';
        empty.textContent = '还没有历史版本，编辑并自动保存后会出现。';
        list.appendChild(empty);
        return;
      }
      d.versions.forEach(v => {
        const row = document.createElement('div'); row.className = 'version-item';
        const meta = document.createElement('div'); meta.className = 'version-meta';
        const when = new Date(v.time).toLocaleString('zh-CN', { hour12: false });
        const time = document.createElement('div'); time.className = 'version-time'; time.textContent = when;
        const size = document.createElement('div'); size.className = 'version-size';
        size.textContent = (Number(v.size) / 1024).toFixed(1) + ' KB';
        meta.append(time, size);
        const btn = document.createElement('button'); btn.className = 'version-btn'; btn.textContent = '恢复';
        btn.onclick = async () => {
          if (!confirm('恢复到 ' + when + ' 的版本？\n当前内容会先自动备份。')) return;
          btn.disabled = true; btn.textContent = '恢复中…';
          try {
            const rr = await fetch('/api/versions/restore', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: v.id })
            });
            const rd = await rr.json();
            if (!rd.ok) throw new Error(rd.error || '恢复失败');
            alert('已恢复历史版本，页面将重新加载。');
            location.reload();
          } catch (err) {
            alert('恢复失败：' + err.message);
            btn.disabled = false; btn.textContent = '恢复';
          }
        };
        row.append(meta, btn); list.appendChild(row);
      });
    } catch (err) {
      list.innerHTML = '';
      const e = document.createElement('div'); e.className = 'versions-empty';
      e.textContent = '读取失败：' + err.message; list.appendChild(e);
    }
  }
  const btnVersions = document.getElementById('btn-versions');
  if (btnVersions) btnVersions.onclick = () => {
    versionsModal.classList.remove('hidden');
    loadVersions();
  };
  document.getElementById('btn-versions-close').onclick = () => versionsModal.classList.add('hidden');

  // ---------- 回收站 ----------
  const trashModal = document.getElementById('trash-modal');
  function trashLabel(item) {
    const t = item.type;
    const name = item.title || '未命名';
    if (t === 'notebook') return '笔记本 · ' + name;
    if (t === 'section') return '分区 · ' + name;
    if (t === 'pages') {
      const n = (item.pages || []).length;
      return '页面 · ' + name + (n > 1 ? '（含子页共 ' + n + ' 页）' : '');
    }
    return '项目 · ' + name;
  }
  function activatePage(gi) {
    const pg = pages[gi];
    if (!pg) { savePages(); showPage(); return; }
    const secId = pg.sectionId;
    const nb = notebooks.find(n => allSections(n.sections).some(x => x.node.id === secId));
    if (nb) {
      activeNB = nb.id; sections = nb.sections; activeSection = secId;
      localStorage.setItem(ACTIVE_NB_KEY, activeNB);
      localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
    }
    pageIndex = gi;
    savePages(); showPage();
  }
  function restoreTrashItem(item) {
    if (!item || !item.id) return false;
    if (item.type === 'pages') {
      const items = (item.pages || []).slice().sort((a, b) => a.index - b.index);
      if (!items.length) { alert('回收站项目没有页面数据'); return false; }
      const sectionIds = new Set();
      notebooks.forEach(n => allSections(n.sections).forEach(x => sectionIds.add(x.node.id)));
      let firstId = null;
      for (const entry of items) {
        const pg = JSON.parse(JSON.stringify(entry.page || {}));
        if (!pg.id) pg.id = uid();
        if (!sectionIds.has(pg.sectionId)) pg.sectionId = activeSection;
        const at = Math.max(0, Math.min(Number.isFinite(entry.index) ? entry.index : pages.length, pages.length));
        pages.splice(at, 0, pg);
        if (!firstId) firstId = pg.id;
      }
      trash = trash.filter(t => t.id !== item.id);
      saveTrash();
      const fi = pages.findIndex(p => p.id === firstId);
      if (fi >= 0) activatePage(fi); else { savePages(); showPage(); }
      return true;
    }
    if (item.type === 'section') {
      const nb = notebooks.find(n => n.id === item.notebookId);
      if (!nb) { alert('所属笔记本已删除，请先到回收站恢复该笔记本。'); return false; }
      const secId = item.section && item.section.id;
      if (!secId || findSection(secId, nb.sections)) { alert('分区已存在，无法恢复。'); return false; }
      const secClone = JSON.parse(JSON.stringify(item.section));
      let container = nb.sections;
      if (item.parentId) {
        const parent = findSection(item.parentId, nb.sections);
        if (parent) { parent.children = parent.children || []; container = parent.children; }
      }
      const at = Math.max(0, Math.min(Number.isFinite(item.index) ? item.index : container.length, container.length));
      container.splice(at, 0, secClone);
      for (const m of (item.pages || [])) {
        const pg = pages.find(p => m.pageId && p.id === m.pageId);
        if (pg) pg.sectionId = m.sectionId;
      }
      trash = trash.filter(t => t.id !== item.id);
      saveTrash();
      activeNB = nb.id; sections = nb.sections; activeSection = secId;
      localStorage.setItem(ACTIVE_NB_KEY, activeNB);
      localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
      saveNotebooks(); savePages(); syncSection();
      return true;
    }
    if (item.type === 'notebook') {
      const nbClone = JSON.parse(JSON.stringify(item.notebook || {}));
      if (!nbClone.id || !Array.isArray(nbClone.sections) || !nbClone.sections.length) {
        alert('回收站项目没有有效的笔记本数据'); return false;
      }
      if (notebooks.some(n => n.id === nbClone.id)) { alert('笔记本已存在，无法恢复。'); return false; }
      const at = Math.max(0, Math.min(Number.isFinite(item.index) ? item.index : notebooks.length, notebooks.length));
      notebooks.splice(at, 0, nbClone);
      for (const m of (item.pages || [])) {
        const pg = pages.find(p => m.pageId && p.id === m.pageId);
        if (pg) pg.sectionId = m.sectionId;
      }
      trash = trash.filter(t => t.id !== item.id);
      saveTrash();
      activeNB = nbClone.id; sections = nbClone.sections; activeSection = nbClone.sections[0].id;
      localStorage.setItem(ACTIVE_NB_KEY, activeNB);
      localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
      saveNotebooks(); savePages(); syncSection();
      return true;
    }
    return false;
  }
  function renderTrash() {
    const host = document.getElementById('trash-list');
    if (!host) return;
    host.innerHTML = '';
    const btn = document.getElementById('btn-trash');
    if (btn) btn.title = '回收站（' + trash.length + ' 项）';
    if (!trash.length) {
      const empty = document.createElement('div');
      empty.className = 'versions-empty'; empty.textContent = '回收站是空的';
      host.appendChild(empty); return;
    }
    trash.slice().reverse().forEach(item => {
      const row = document.createElement('div'); row.className = 'version-item';
      const meta = document.createElement('div'); meta.className = 'version-meta';
      const title = document.createElement('div'); title.className = 'version-time';
      title.textContent = trashLabel(item);
      const when = document.createElement('div'); when.className = 'version-size';
      when.textContent = item.deletedAt ? new Date(item.deletedAt).toLocaleString('zh-CN', { hour12: false }) : '';
      meta.append(title, when);
      const actions = document.createElement('div'); actions.className = 'version-actions';
      const restore = document.createElement('button'); restore.className = 'version-btn'; restore.textContent = '恢复';
      restore.onclick = () => { if (restoreTrashItem(item)) { trashModal.classList.add('hidden'); renderTrash(); } };
      const del = document.createElement('button'); del.className = 'version-btn danger'; del.textContent = '永久删除';
      del.onclick = () => {
        if (!confirm('永久删除「' + (item.title || '该项') + '」？此操作不可撤销。')) return;
        trash = trash.filter(t => t.id !== item.id);
        saveTrash(); renderTrash();
      };
      actions.append(restore, del);
      row.append(meta, actions); host.appendChild(row);
    });
  }
  const btnTrash = document.getElementById('btn-trash');
  if (btnTrash) btnTrash.onclick = () => {
    trashModal.classList.remove('hidden');
    renderTrash();
  };
  document.getElementById('btn-trash-close').onclick = () => trashModal.classList.add('hidden');
  document.getElementById('btn-trash-clear').onclick = () => {
    if (!trash.length) { alert('回收站已经是空的'); return; }
    if (!confirm('清空回收站？共 ' + trash.length + ' 项，此操作不可撤销。')) return;
    trash = [];
    saveTrash(); renderTrash();
  };

  // ---------- 启动 ----------
  // 供自动化测试/排查读取的只读接口（与 focus.js 的 __inkpadFocus 类似）
  window.__inkpadDebug = {
    state: () => ({ zoom, tool: currentTool, size: brushSize, pageIndex, pageCount: pages.length,
                    trashCount: trash.length, selection: [...selectedIdx], selDrag: !!selDrag,
                    aiLogCards: document.querySelectorAll('#ai-log .ai-card').length,
                    drawing, lassoing, gesture: !!gesture, activeTouches: touchPointers.size,
                    penActive: penPointers.size > 0, penGuard: penSuppressesTouch(),
                    richActive: !!(activeTxtEl && activeTxtEl.isConnected),
                    richToolbar: !!document.getElementById('rich-toolbar') &&
                      !document.getElementById('rich-toolbar').classList.contains('hidden') }),
    touch: () => ({ penGuardMs: PEN_TOUCH_GUARD_MS, palmMaxPx: PALM_CONTACT_MAX_PX,
                    clickGuardMs: GESTURE_CLICK_GUARD_MS,
                    penActive: penPointers.size > 0, penGuardActive: penSuppressesTouch(),
                    clickGuardActive: nowMs() < suppressClickUntil,
                    touches: [...touchPointers.entries()].map(([id, t]) =>
                      ({ id, palm: t.palm, blocked: t.blocked })),
                    gesture: gesture ? { ids: gesture.ids.slice(), startZoom: gesture.startZoom } : null }),
    page: () => JSON.parse(JSON.stringify(curPage())),
    selectionBox: () => selectionBounds(),
    selectionHandles: () => { const b = selectionBounds(); return b ? selectionHandlePoints(b) : null; },
    // P1-D 富文本：只读检查/导出辅助（用于自动化验证；不改动记录）
    richInfo: () => {
      const el = activeTxtEl && activeTxtEl.isConnected ? activeTxtEl : null;
      const rec = el ? textRecordOfEl(el) : null;
      const tb = document.getElementById('rich-toolbar');
      return { active: !!el, toolbarVisible: !!(tb && !tb.classList.contains('hidden')),
        toolbarDisabled: !!(tb && tb.classList.contains('rt-disabled')),
        text: rec ? rec.text : '', html: rec && rec.rich ? rec.rich.html : '',
        width: rec && rec.rich && rec.rich.width ? rec.rich.width : 0,
        richCount: (curPage().texts || []).filter(isRichRecord).length };
    },
    richLayout: (idx) => {
      const t = (curPage().texts || [])[idx || 0];
      if (!isRichRecord(t)) return null;
      const L = richLayoutOf(t);
      return { w: L.w, h: L.h, lines: L.lines.map(l => ({ x: l.x, y: l.y, w: l.width, h: l.h,
        marker: l.marker, runs: l.runs.map(f => ({ text: f.text, bold: !!f.run.bold, italic: !!f.run.italic,
          underline: !!f.run.underline, color: f.run.color || '', font: f.run.font || '', scale: f.run.scale })) })) };
    },
    sanitizeRich: (html) => sanitizeRichHtml(html, 20),
    exportPNG: () => exportFullPage('png'),
    // P1-E：多页 PDF 只读辅助（用于自动化验证；不改动状态）
    pdfScopePages: (scope) => exportScopePages(scope || 'section'),
    pdfState: () => ({ busy: pdfBusy, ready: pdfDirReady, scope: selectedPdfScope(),
                       counts: { section: pdfCounts.section, notebook: pdfCounts.notebook, all: pdfCounts.all } }),
    pdfDpr: (gi) => exportDprForPage(pages[gi == null ? pageIndex : gi]),
    renderPageCanvas: (gi) => renderPageToCanvas(pages[gi == null ? pageIndex : gi], { dpr: exportDprForPage(pages[gi == null ? pageIndex : gi]) }).toDataURL('image/png'),
    pageSearchText: (gi) => pageSearchText(pages[gi == null ? pageIndex : gi]),
    // P1-G：链接相关的只读检查辅助（不改动状态）
    linkInfo: (gi) => {
      const i = gi == null ? pageIndex : gi;
      const pg = pages[i] || null;
      const info = allSectionInfo();
      const entries = pageLinkEntries(pg, info).map(l => ({ kind: l.kind, href: l.href, label: l.label,
        auto: l.auto, targetId: l.targetId, targetTitle: l.targetTitle, targetGi: l.targetGi,
        notebook: l.notebook, section: l.section, missing: l.missing, snippet: l.snippet }));
      return { pageGi: i, pageId: pg && pg.id, entries: entries,
        backlinks: pg ? backlinkGroupsForPage(pg.id, info) : [] };
    },
    linkUI: () => {
      const lm = document.getElementById('link-modal');
      const pm = document.getElementById('page-link-modal');
      const bm = document.getElementById('backlinks-modal');
      return {
        linkModal: !!(lm && !lm.classList.contains('hidden')),
        pagePicker: !!(pm && !pm.classList.contains('hidden')),
        backlinks: !!(bm && !bm.classList.contains('hidden')),
        pagePickerItems: pageLinkItems.map(it => ({ gi: it.gi, title: it.title, nb: it.nb, path: it.path })),
        pagePickerIndex: pageLinkIndex,
        linkTitle: (document.getElementById('link-modal-title') || {}).textContent || ''
      };
    },
    safeHref: (href) => safeRichHref(href),
    linkInputToHref: (v) => linkInputToHref(v),
    pageHref: (id) => pageLinkHref(id),
    // P2-A：笔记本对话 / 摘要的只读检查辅助（不改动状态）
    nbChat: () => ({ tab: nbChatTab, busy: nbChatBusy, scope: nbChatScope(),
                     history: loadNBChat(activeNBObj().id) }),
    nbContext: (scope) => buildNotebookContext(scope || 'notebook'),
    nbSummary: () => { const nb = activeNBObj(); return { summary: nb.summary || '',
      tags: normalizeAITags(nb.tags), at: nb.summaryAt || '' }; },
    // P2-B：个人笔迹库只读检查辅助（不改动状态；handwritingRender 只渲染临时画布，不写卡片）
    handwriting: () => ({
      loaded: handwritingLoaded,
      enabled: handwritingProfile.enabled !== false,
      glyphCount: Object.keys(handwritingProfile.glyphs).length,
      glyphs: Object.keys(handwritingProfile.glyphs),
      updatedAt: handwritingProfile.updatedAt || '',
      modalOpen: !!(hwModalEl() && !hwModalEl().classList.contains('hidden')),
      training: hwWork ? { samples: hwWork.samples.slice(), index: hwWork.index,
        draftStrokes: hwWork.draft.length, dirty: !!hwWork.dirty, saving: !!hwWork.saving,
        enabled: hwWork.enabled !== false,
        cssSize: hwWork.cssSize, dpr: hwWork.dpr, workingGlyphs: Object.keys(hwWork.glyphs).length } : null,
      last: lastHandwritingResult
    }),
    handwritingRender: (text, opts) => {
      const out = handwritingImage(text, opts || {});
      if (!out) return null;
      return { personal: !!out.personal, trained: out.trained || 0, fallback: out.fallback || 0,
        fallbackChars: out.fallbackChars || [], color: out.color, tilt: out.tilt,
        samples: out.samples, lines: out.lines || 0, width: out.width || 0, height: out.height || 0,
        image: out.image };
    },
    handwritingClean: (text) => cleanHandwritingText(text),
    saveNow: () => savePages(),
    // P1-F 页面延伸：只读检查辅助（尺寸 / 画布 backing / 自动延伸开关）
    pageExtend: () => ({
      autoExtend, chunk: PAGE_EXTEND_CHUNK, trigger: PAGE_EXTEND_TRIGGER, margin: PAGE_EXTEND_MARGIN,
      maxW: PAGE_MAX_W, maxH: PAGE_MAX_H, canvasMaxPixels: CANVAS_MAX_PIXELS,
      pageW: pageWidth(curPage()), pageH: pageHeight(curPage()),
      paperCssW: paperWrap.clientWidth, paperCssH: paperWrap.clientHeight,
      boardW: board.width, boardH: board.height, overlayW: overlay.width, overlayH: overlay.height,
      boardScale: boardBackingScale, dpr: window.devicePixelRatio || 1,
      contentBounds: pageContentBounds(curPage()),
      toast: (() => { const t = document.getElementById('page-toast'); return t && !t.classList.contains('hidden') ? t.textContent : ''; })(),
      // 无限画布（滚动延伸 / 边缘自动滚动 / 连续性外观）的只读状态
      infinite: {
        on: autoExtend,
        bodyClass: document.body.classList.contains('auto-extend-on'),
        seamW: paperSeam ? paperSeam.offsetWidth : 0,
        seamH: paperSeam ? paperSeam.offsetHeight : 0,
        seamDisplay: paperSeam ? getComputedStyle(paperSeam).display : '',
        paperBorderRight: getComputedStyle(paperWrap).borderRightColor,
        paperBorderBottom: getComputedStyle(paperWrap).borderBottomColor,
        paperShadow: getComputedStyle(paperWrap).boxShadow,
        runwayW: runway ? runway.offsetWidth : 0,
        runwayH: runway ? runway.offsetHeight : 0,
        triggerCss: SCROLL_EXTEND_TRIGGER,
        edgeZone: EDGE_SCROLL_ZONE,
        edgeScrollActive: !!edgeAutoRAF,
        busy: infiniteExtendBusy,
        suppressUntil: scrollExtendSuppressUntil,
        scrollLeft: canvasArea.scrollLeft, scrollTop: canvasArea.scrollTop,
        scrollWidth: canvasArea.scrollWidth, scrollHeight: canvasArea.scrollHeight,
        clientWidth: canvasArea.clientWidth, clientHeight: canvasArea.clientHeight,
        statusSize: (document.getElementById('status-size') || {}).textContent || ''
      }
    }),
  };
  async function boot() {
    document.getElementById('ai-log').innerHTML =
      '<div class="welcome">用法：<br>' +
      '1. 用【套索】圈住手写内容<br>' +
      '2. 拖动选区框可移动，拖角点缩放，拖顶部圆点旋转；Esc 取消选择<br>' +
      '3. 在弹出菜单里选择：识别内容 / 解释 / 英语联想 / 画函数 / 转为文字 / 转为公式<br>' +
      '4. 结果和花费显示在这里<br>' +
      '5. 也可以在下方输入框直接提问（回车发送）：有选区时问选区，没有选区时问当前页（只发送当前页，不含其它页）<br>' +
      '首次使用请点右上【设置】填 DeepSeek API Key。</div>';
    applyBg();
    applyAIToggle();
    // 优先加载本地文件夹里的笔记数据（没有则沿用 localStorage）
    let restored = false;
    try { restored = await restoreFromDisk(); } catch (e) { restored = false; }
    // P2-B：读取个人笔迹库（缺失/损坏时回退为空，不影响主流程）
    try { await loadHandwritingProfile(); } catch (e) { handwritingProfile = sanitizeHandwritingProfile(null); }
    if (restored) {
      sections = activeNBObj().sections;   // notebooks 换过之后重建引用
      localStorage.setItem(NB_KEY, JSON.stringify(notebooks));
      if (!pages.length) pages = [blankPage()];
      const normalized = normalizePages(pages);   // 补全旧数据的结构字段（样式字段缺省即默认值）
      localStorage.setItem(STORE_KEY, JSON.stringify(pages));
      if (normalized) savePages();
      if (pageIndex < 0 || pageIndex >= pages.length) pageIndex = 0;
    }
    // 分区初始化：若当前页不属于激活分区，切到该页所属分区
    if ((pages[pageIndex] && pages[pageIndex].sectionId) !== activeSection) {
      activeSection = (pages[pageIndex] && pages[pageIndex].sectionId) || sections[0].id;
      localStorage.setItem(ACTIVE_SEC_KEY, activeSection);
    }
    if (!findSection(activeSection)) { activeSection = sections[0].id; localStorage.setItem(ACTIVE_SEC_KEY, activeSection); }
    // 读取累计消耗
    fetch('/api/usage').then(r => r.json()).then(d => {
      if (d.ok) updateCostBadge(d.total_cost, d.calls, d.peak);
    }).catch(() => {});
    resize();
    showPage();
    // P2-A：恢复上次使用的 AI 页签（选区 / 笔记本）
    setAITab(localStorage.getItem(NB_AI_TAB_KEY) === 'nb' ? 'nb' : 'sel');
    // 首次运行（本地还没有笔记文件）时，把 localStorage 里的旧笔记写成文件
    if (!restored) scheduleDiskSave();
  }
  boot();
})();
