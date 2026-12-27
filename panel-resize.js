/* InkPad 可拖动分栏（左侧笔记本栏 / 右侧页面栏 / AI 面板）
 *
 * 独立 IIFE，不触碰 app.js 内部状态：
 *   - 拖动 / 方向键 / 双击只改各栏的 width，并在需要时派发 window resize，
 *     让 app.js 现有的 resize() / centerPaper() / markLayoutChange() 路径
 *     重新计算纸张居中、选区手柄与无限画布跑道（逻辑纸张尺寸不变）。
 *   - 宽度保存在 localStorage（inkpad_pane_widths_v1），刷新后恢复。
 *   - 工作区至少保留 WORKSPACE_MIN；窗口变窄或栏显示/隐藏时按比例收缩各栏。
 *     窗口极窄、连各栏的拖动最小值都放不下时，自动夹紧会临时突破拖动最小值
 *     （下探到 hardMin，优先保住画布），但用户拖动 / 方向键仍以 min 为下限。
 */
(() => {
  'use strict';

  const main = document.getElementById('main');
  if (!main) return;

  const STORE_KEY = 'inkpad_pane_widths_v1';
  const WORKSPACE_MIN = 320;
  const PANES = {
    notebook: { el: document.getElementById('notebook'), handle: document.getElementById('resizer-notebook'),
      min: 140, hardMin: 96, max: 420, def: 200, dir: 1, label: '左栏' },
    pagetabs: { el: document.getElementById('page-tabs'), handle: document.getElementById('resizer-pagetabs'),
      min: 110, hardMin: 72, max: 360, def: 180, dir: -1, label: '页面栏' },
    ai: { el: document.getElementById('ai-panel'), handle: document.getElementById('resizer-ai'),
      min: 240, hardMin: 150, max: 600, def: 300, dir: -1, label: 'AI 面板' }
  };
  const KEYS = Object.keys(PANES);
  const workspaceEl = document.getElementById('workspace');
  for (const k of KEYS) {
    if (!PANES[k].el || !PANES[k].handle) return;   // 页面结构不完整：保持原样、不启用
  }

  const prefs = {};      // 用户选择保存的宽度；窗口临时 clamp 不写回，窗口变宽后恢复
  const current = {};    // 当前实际写入 DOM 的宽度
  let drag = null;
  let syncRaf = 0;
  let selfSync = false;
  let lastFocus = false;
  let lastAiHidden = false;

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function paneVisible(k) { return getComputedStyle(PANES[k].el).display !== 'none'; }
  function handleVisible(k) {
    const h = PANES[k].handle;
    return !!h && getComputedStyle(h).display !== 'none';
  }

  // ---------- 持久化 ----------
  try {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { saved = null; }
    for (const k of KEYS) {
      const p = PANES[k];
      const v = saved && Number(saved[k]);
      prefs[k] = Number.isFinite(v) ? clamp(Math.round(v), p.min, p.max) : p.def;
    }
  } catch (e) {
    for (const k of KEYS) prefs[k] = PANES[k].def;
  }
  function savePrefs() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(prefs)); } catch (e) {}
  }

  // ---------- 布局计算 ----------
  // 在“可见栏 + 可见把手 + 工作区最小宽度”的预算内分配宽度：
  // 先按偏好宽度，放不下时按各栏可压缩空间（宽度 - min）等比例收缩；
  // 还放不下（窗口极窄）再按 min→hardMin 的余量继续收缩，优先保住 WORKSPACE_MIN。
  function fitVisible(vis) {
    let handleW = 0;
    for (const k of KEYS) {
      if (paneVisible(k) && handleVisible(k)) handleW += PANES[k].handle.getBoundingClientRect().width || 0;
    }
    const budget = Math.max(0, main.clientWidth - handleW - WORKSPACE_MIN);
    const eff = {};
    let sum = 0;
    for (const k of vis) {
      eff[k] = clamp(Math.round(prefs[k]), PANES[k].min, PANES[k].max);
      sum += eff[k];
    }
    if (sum > budget) {
      let deficit = sum - budget;
      let reducible = 0;
      for (const k of vis) reducible += Math.max(0, eff[k] - PANES[k].min);
      if (reducible > 0 && deficit > 0) {
        const take = Math.min(deficit, reducible);
        for (const k of vis) {
          const room = eff[k] - PANES[k].min;
          if (room > 0) eff[k] -= take * (room / reducible);
        }
        deficit -= take;
      }
      // 各栏都到拖动下限后仍放不下：临时突破拖动下限（下探到 hardMin）保住画布。
      if (deficit > 0) {
        let emergency = 0;
        for (const k of vis) emergency += Math.max(0, PANES[k].min - PANES[k].hardMin);
        if (emergency > 0) {
          const take = Math.min(deficit, emergency);
          for (const k of vis) {
            const room = PANES[k].min - PANES[k].hardMin;
            if (room > 0) eff[k] -= take * (room / emergency);
          }
        }
      }
    }
    return eff;
  }

  function setWidth(k, w) {
    const p = PANES[k];
    current[k] = w;
    p.el.style.width = w + 'px';
    const h = p.handle;
    h.setAttribute('aria-valuenow', String(w));
    h.setAttribute('aria-valuemin', String(Math.min(p.min, w)));
    h.setAttribute('aria-valuemax', String(p.max));
    h.setAttribute('aria-valuetext', w + ' 像素');
    h.title = '拖动调整' + p.label + '宽度（当前 ' + w + ' px） · 双击恢复默认 · 方向键微调';
  }

  function applyLayout() {
    const vis = KEYS.filter(paneVisible);
    const eff = fitVisible(vis);
    for (const k of KEYS) {
      const p = PANES[k];
      if (vis.includes(k)) {
        setWidth(k, Math.max(p.hardMin, Math.floor(eff[k])));
      } else {
        // 隐藏的栏保持保存的宽度：AI 折叠后再展开、全屏视图退出后都能恢复。
        setWidth(k, clamp(Math.round(prefs[k]), p.min, p.max));
      }
    }
  }

  // 把当前可见栏的实际宽度记为用户偏好（用于拖动结束 / 方向键 / 双击，避免“恢复”时跳变）
  function bakeVisible() {
    for (const k of KEYS) if (paneVisible(k)) prefs[k] = current[k];
  }

  // 拖动时其他可见栏的宽度之和，用于计算当前栏可用的最大宽度
  function othersWidth(k) {
    let sum = 0;
    for (const key of KEYS) if (key !== k && paneVisible(key)) sum += current[key];
    return sum;
  }
  function maxWidthFor(k) {
    let handleW = 0;
    for (const key of KEYS) {
      if (paneVisible(key) && handleVisible(key)) handleW += PANES[key].handle.getBoundingClientRect().width || 0;
    }
    const budget = main.clientWidth - handleW - WORKSPACE_MIN;
    const room = budget - othersWidth(k);
    return Math.max(PANES[k].hardMin, Math.min(PANES[k].max, Math.floor(room)));
  }

  // 让 app.js 现有的 window resize 处理（150ms 去抖）重新居中纸张 / 重绘。
  // selfSync 标记本次是我们自己派发的，避免我们自己的 resize 监听再次 applyLayout
  // （否则 AI 折叠后会被误当成窗口变大，其他栏会趁机扩张）。
  function fireResize() {
    selfSync = true;
    try { window.dispatchEvent(new Event('resize')); }
    finally { selfSync = false; }
  }
  function syncLayout() {
    if (syncRaf) return;
    syncRaf = requestAnimationFrame(() => {
      syncRaf = 0;
      fireResize();
    });
  }
  function syncLayoutNow() {
    if (syncRaf) { cancelAnimationFrame(syncRaf); syncRaf = 0; }
    fireResize();
  }

  // ---------- 拖动 ----------
  function onPointerDown(e) {
    if (drag) return;
    if (e.button !== 0) return;                   // 仅主键 / 触摸 / 笔尖
    const handle = e.currentTarget;
    const k = handle.getAttribute('data-pane');
    if (!k || !PANES[k] || !paneVisible(k) || !handleVisible(k)) return;
    e.preventDefault();
    e.stopPropagation();
    try { handle.focus({ preventScroll: true }); } catch (err) { try { handle.focus(); } catch (e2) {} }
    drag = { key: k, pointerId: e.pointerId, startX: e.clientX, startWidth: current[k], handle };
    handle.classList.add('dragging');
    document.body.classList.add('pane-resizing');
    try { handle.setPointerCapture(e.pointerId); } catch (err) {}
  }

  function endDrag(commit) {
    if (!drag) return;
    const d = drag;
    drag = null;
    d.handle.classList.remove('dragging');
    document.body.classList.remove('pane-resizing');
    try {
      if (d.handle.hasPointerCapture && d.handle.hasPointerCapture(d.pointerId)) d.handle.releasePointerCapture(d.pointerId);
    } catch (err) {}
    if (commit && current[d.key] !== d.startWidth) {
      bakeVisible();
      savePrefs();
    }
    applyLayout();
    syncLayoutNow();
  }

  function onPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    const p = PANES[drag.key];
    const raw = drag.startWidth + p.dir * (e.clientX - drag.startX);
    // 极窄窗口下当前宽度可能已低于拖动下限：从当前宽度起算，避免按下/按方向键时跳变。
    const floor = Math.min(p.min, drag.startWidth);
    const w = clamp(Math.round(raw), floor, maxWidthFor(drag.key));
    if (w !== current[drag.key]) {
      setWidth(drag.key, w);
      syncLayout();
    }
  }
  function onPointerUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    endDrag(true);
  }
  function onPointerCancel(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    endDrag(false);
  }

  // ---------- 双击重置 / 键盘微调 ----------
  function resetPane(k) {
    if (!paneVisible(k)) return;
    bakeVisible();
    prefs[k] = PANES[k].def;
    savePrefs();
    applyLayout();
    syncLayoutNow();
  }
  function nudge(k, delta) {
    if (!paneVisible(k)) return;
    const p = PANES[k];
    const floor = Math.min(p.min, current[k]);
    const w = clamp(Math.round(current[k] + delta), floor, Math.min(p.max, maxWidthFor(k)));
    if (w === current[k]) return;
    bakeVisible();
    prefs[k] = w;
    savePrefs();
    applyLayout();
    syncLayoutNow();
  }
  function onHandleKey(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const k = e.currentTarget.getAttribute('data-pane');
    const p = PANES[k];
    if (!p) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 48 : 16;
      const move = e.key === 'ArrowRight' ? 1 : -1;
      nudge(k, move * p.dir * step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      resetPane(k);
    }
  }

  // ---------- 初始化 ----------
  for (const k of KEYS) {
    const h = PANES[k].handle;
    h.addEventListener('pointerdown', onPointerDown);
    h.addEventListener('keydown', onHandleKey);
    h.addEventListener('dblclick', e => { e.preventDefault(); e.stopPropagation(); resetPane(k); });
    h.addEventListener('lostpointercapture', e => {
      if (drag && drag.key === k && drag.pointerId === e.pointerId) endDrag(true);
    });
  }
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerCancel, true);
  window.addEventListener('blur', () => { if (drag) endDrag(false); });
  window.addEventListener('keydown', e => {
    if (drag && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      endDrag(false);
    }
  }, true);
  window.addEventListener('resize', () => { if (!drag && !selfSync) applyLayout(); });

  lastFocus = document.body.classList.contains('focus-mode');
  lastAiHidden = document.body.classList.contains('ai-hidden');
  // 全屏视图 / AI 折叠只改 body class。隐藏时不必重算（CSS 已隐藏栏与把手）；
  // 展开 AI 前先把其他可见栏固定为当前宽度，保证 AI 恢复自己保存的宽度。
  new MutationObserver(() => {
    const focus = document.body.classList.contains('focus-mode');
    const aiHidden = document.body.classList.contains('ai-hidden');
    if (focus === lastFocus && aiHidden === lastAiHidden) return;
    const oldFocus = lastFocus, oldAi = lastAiHidden;
    lastFocus = focus; lastAiHidden = aiHidden;
    if (drag && !paneVisible(drag.key)) endDrag(false);
    if (drag) return;
    const onlyHidden = (focus && !oldFocus && aiHidden === oldAi) || (aiHidden && !oldAi && focus === oldFocus);
    if (onlyHidden) {
      syncLayout();
      return;
    }
    if (!aiHidden && oldAi) {
      // AI 即将重新出现：先把其他可见栏锁定为当前宽度
      for (const k of KEYS) if (k !== 'ai' && paneVisible(k)) prefs[k] = current[k];
    }
    applyLayout();
    syncLayout();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  applyLayout();

  // 只读调试接口（与 __inkpadDebug 风格一致，便于自动化验证）
  window.__inkpadPanes = {
    info: () => {
      const widths = {}, prefsOut = {}, defaults = {}, mins = {}, hardMins = {}, maxs = {}, visible = {}, handlesVisible = {};
      for (const k of KEYS) {
        widths[k] = current[k]; prefsOut[k] = prefs[k];
        defaults[k] = PANES[k].def; mins[k] = PANES[k].min; hardMins[k] = PANES[k].hardMin; maxs[k] = PANES[k].max;
        visible[k] = paneVisible(k); handlesVisible[k] = handleVisible(k);
      }
      return {
        storageKey: STORE_KEY, workspaceMin: WORKSPACE_MIN, widths, prefs: prefsOut,
        defaults, mins, hardMins, maxs, visible, handlesVisible, dragging: !!drag,
        mainWidth: main.clientWidth,
        workspaceWidth: workspaceEl ? Math.round(workspaceEl.getBoundingClientRect().width) : 0
      };
    }
  };
})();
