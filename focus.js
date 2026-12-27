/* InkPad 专注模式：摄像头 + MediaPipe FaceMesh 检测分心/离开，定时提醒
   依赖本地 vendor/facemesh（离线可用）。所有检测在本机完成，不上传图像。 */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  var FACE_MESH_BASE = 'vendor/facemesh/';
  var video = document.getElementById('focus-video');
  var panel = document.getElementById('focus-panel');
  var reminder = document.getElementById('focus-reminder');
  var btnOpen = document.getElementById('btn-focus-mode');
  var stateText = document.getElementById('focus-state-text');
  var stateDot = document.getElementById('focus-dot');
  var statsEl = document.getElementById('focus-stats');
  var delayInput = document.getElementById('focus-delay');
  var sensInput = document.getElementById('focus-sens');
  var btnPause = document.getElementById('focus-pause');
  var camSel = document.getElementById('focus-cam');
  var CAM_KEY = 'inkpad_focus_cam';
  var stream = null, faceMesh = null, running = false, paused = false, loaded = false;
  var lastResult = null, lastFrameTime = 0;
  var focusedSince = 0, awaySince = 0, remindCount = 0, focusSeconds = 0;
  var baseline = null;      // 校准得到的基准：脸中心 x、鼻子长度（比例）、眼睛位置
  var awayTimer = null, warnTimer = null, tickTimer = null;
  var remindCooldownUntil = 0;

  function showLoading(t) { if (stateText) stateText.textContent = t; }
  function setState(state, text) {
    if (stateText) stateText.textContent = text;
    if (stateDot) stateDot.className = 'fp-dot ' + state;
    if (statsEl) statsEl.textContent = '专注 ' + Math.round(focusSeconds) + ' 秒 · 提醒 ' + remindCount + ' 次';
  }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = resolve; s.onerror = function () { reject(new Error('加载失败: ' + src)); };
      document.head.appendChild(s);
    });
  }

  async function ensureMesh() {
    if (loaded) return faceMesh;
    showLoading('正在加载人脸模型（本地）…');
    await loadScript(FACE_MESH_BASE + 'face_mesh.js');
    if (!window.FaceMesh) throw new Error('FaceMesh 未加载');
    faceMesh = new window.FaceMesh({ locateFile: function (f) { return FACE_MESH_BASE + f; } });
    await new Promise(function (resolve, reject) {
      faceMesh.setOptions({
        maxNumFaces: 1, refineLandmarks: false, selfieMode: true,
        // 降低分辨率，省 CPU
        // modelComplexity 通过 setOptions 的 modelSelection 控制（默认 1）
      });
      faceMesh.onResults(onResults);
      faceMesh.initialize().then(resolve).catch(reject);
    });
    loaded = true;
    return faceMesh;
  }

  async function listCameras() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
    try {
      var devs = await navigator.mediaDevices.enumerateDevices();
      return devs.filter(function (d) { return d.kind === 'videoinput'; });
    } catch (e) { return []; }
  }
  async function refreshCamList() {
    if (!camSel) return;
    var cams = await listCameras();
    var saved = localStorage.getItem(CAM_KEY) || '';
    camSel.innerHTML = '';
    if (!cams.length) { var o = document.createElement('option'); o.textContent = '（无可用摄像头）'; camSel.appendChild(o); return; }
    var isBad = function (c) { return /ir\b|infrared|红外|hello|virtual|虚拟|smart connect/i.test(c.label || ''); };
    cams.forEach(function (c, i) {
      var o = document.createElement('option');
      o.value = c.deviceId;
      var label = (c.label || ('摄像头 ' + (i + 1))).replace(/\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').trim();
      if (isBad(c)) label += '（虚拟/红外，勿选）';
      o.textContent = label;
      camSel.appendChild(o);
    });
    // 已保存的选择只有在不是虚拟/红外外观时才算数
    var savedCam = saved ? cams.find(function (c) { return c.deviceId === saved; }) : null;
    var savedBad = savedCam && isBad(savedCam);
    if (savedCam && !savedBad) { camSel.value = saved; }
    else {
      // 自动挑：优先内置彩色摄像头（Integrated Camera / 内置），排除红外/Windows Hello/虚拟
      var pick = cams.find(function (c) { return /integrated camera|内置/i.test(c.label || '') && !isBad(c); })
              || cams.find(function (c) { return !isBad(c); })
              || cams[0];
      camSel.value = (pick || {}).deviceId || '';
      if (savedBad) localStorage.removeItem(CAM_KEY);
    }
  }
  // 先拿到摄像头权限，enumerateDevices 才会返回真实设备名（否则浏览器隐藏 label）
  async function ensurePermission() {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
      var s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      s.getTracks().forEach(function (t) { t.stop(); });
    } catch (e) { /* 权限被拒/无设备时继续，refreshCamList 会显示无设备 */ }
  }
  function isBadLabel(text) { return /虚拟\/红外/.test(text || ''); }
  function currentTrackDeviceId() {
    try {
      var t = stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
      if (!t || !t.getSettings) return '';
      var s = t.getSettings();
      return s.deviceId || '';
    } catch (e) { return ''; }
  }
  async function openCamera() {
    if (stream) return stream;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('浏览器不支持摄像头');
    var id = (camSel && camSel.value) || localStorage.getItem(CAM_KEY) || '';
    // 实测：deviceId 必须用 exact 才能可靠打开指定摄像头；用 ideal 会打开默认（虚拟）设备或报 Device in use
    var attempts = [];
    var cams = await listCameras();
    if (id) attempts.push({ deviceId: { exact: id }, width: 640, height: 480 });
    // 按优先级列出候选（先彩色非虚拟，再其它）
    var good = cams.filter(function (c) { return !/ir\b|infrared|红外|hello|virtual|虚拟|smart connect/i.test(c.label || ''); });
    var others = cams.filter(function (c) { return !good.some(function (g) { return g.deviceId === c.deviceId; }); });
    good.concat(others).forEach(function (c) { if (c.deviceId !== id) attempts.push({ deviceId: { exact: c.deviceId }, width: 640, height: 480 }); });
    attempts.push({ width: 640, height: 480 });   // 最后兜底：默认摄像头
    var lastErr = null;
    for (var i = 0; i < attempts.length; i++) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: attempts[i], audio: false });
        break;
      } catch (e) { lastErr = e; stream = null; }
    }
    if (!stream) throw lastErr || new Error('没有可用的摄像头');
    var actual = '';
    try { actual = (stream.getVideoTracks()[0].getSettings() || {}).deviceId || ''; } catch (e) {}
    if (actual && camSel) {
      var hit = cams.find(function (c) { return c.deviceId === actual; });
      if (hit) camSel.value = actual;
    }
    video.srcObject = stream;
    await video.play().catch(function () {});
    return stream;
  }

  function closeCamera() {
    if (video.srcObject) { var t = video.srcObject.getTracks(); t.forEach(function (x) { x.stop(); }); video.srcObject = null; }
    if (stream) { stream.getTracks().forEach(function (x) { x.stop(); }); stream = null; }
  }

  function calcFeatures(landmarks) {
    // 468 个关键点：取关键点做特征
    // 1-33 是左眼/右眼/鼻/嘴轮廓的关键索引（MediaPipe FACEMESH）
    var leftEye = landmarks[33], rightEye = landmarks[263], nose = landmarks[1], chin = landmarks[152];
    var forehead = landmarks[10];
    if (!leftEye || !rightEye || !nose || !chin || !forehead) return null;
    var eyeMid = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };
    var faceH = Math.abs(chin.y - forehead.y);
    var faceW = Math.abs(rightEye.x - leftEye.x);
    // 眼睛相对脸高度：抬头时眼睛位置偏下，低头偏上
    var eyeRatio = (eyeMid.y - forehead.y) / (faceH || 1e-6);
    // 头左右转：鼻子相对眼睛中点的水平偏移（按脸宽归一）
    var yawOffset = (nose.x - eyeMid.x) / (faceW || 1e-6);
    // 眼睛开合：用上下眼睑点（左眼 159/145，右眼 386/374）
    var lTop = landmarks[159], lBot = landmarks[145], rTop = landmarks[386], rBot = landmarks[374];
    var eyeOpen = 1;
    if (lTop && lBot && rTop && rBot) {
      var lOpen = Math.abs(lBot.y - lTop.y) / (faceH || 1e-6);
      var rOpen = Math.abs(rBot.y - rTop.y) / (faceH || 1e-6);
      eyeOpen = (lOpen + rOpen) / 2;
    }
    return { eyeRatio: eyeRatio, yawOffset: yawOffset, eyeOpen: eyeOpen, cx: nose.x, cy: nose.y, faceH: faceH };
  }

  function onResults(results) {
    if (!running || paused) return;
    var lms = results && results.multiFaceLandmarks && results.multiFaceLandmarks[0];
    var now = performance.now();
    if (!lms) {
      // 没检测到人脸：可能是离开、遮挡或侧过身
      setState('away', '没看到人脸…');
      if (!awaySince) awaySince = now;
      lastResult = null;
      checkAway(now);
      return;
    }
    var f = calcFeatures(lms);
    if (!f) return;
    lastResult = f;
    awaySince = 0;

    if (!baseline) { // 还没校准：用第一帧当基准
      baseline = f;
      setState('focus', '已就绪，正在学习你的坐姿…');
      return;
    }

    // 判断分心：头转开或低头太久
    var yawDiff = Math.abs(f.yawOffset - baseline.yawOffset);
    var eyeDiff = Math.abs(f.eyeRatio - baseline.eyeRatio);
    var sens = parseInt(sensInput && sensInput.value || '3', 10);
    var yawTh = 0.38 - sens * 0.03;       // 灵敏度越高阈值越低
    var eyeTh = 0.20 - sens * 0.02;
    var loose = (yawDiff > yawTh) || (eyeDiff > eyeTh);
    if (loose) {
      setState('loose', '别走神，看着屏幕…');
      if (!warnTimer) warnTimer = setTimeout(function () {
        warnTimer = null;
        if (loose) triggerReminder('开小差了，回到学习吧');
      }, Math.max(3, parseInt(delayInput && delayInput.value || '8', 10)) * 1000);
    } else {
      if (warnTimer) { clearTimeout(warnTimer); warnTimer = null; }
      setState('focus', '专注中');
      focusedSince += now - lastFrameTime;
    }
    lastFrameTime = now;
  }

  function checkAway(now) {
    if (!awaySince) return;
    var awayMs = now - awaySince;
    var showAfter = Math.max(3, parseInt(delayInput && delayInput.value || '8', 10)) * 1000;
    if (awayMs > showAfter && now > remindCooldownUntil) triggerReminder('你似乎离开了座位，回来继续吧');
  }

  function triggerReminder(text) {
    remindCount++;
    remindCooldownUntil = performance.now() + 15000;   // 15 秒内不重复提醒
    if (reminder) {
      document.getElementById('focus-reminder-text').textContent = text;
      reminder.classList.remove('hidden');
      setTimeout(function () { reminder.classList.add('hidden'); }, 4500);
    }
    if (statsEl) statsEl.textContent = '专注 ' + Math.round(focusSeconds) + ' 秒 · 提醒 ' + remindCount + ' 次';
    if (warnTimer) { clearTimeout(warnTimer); warnTimer = null; }
    // 触发后重置计时，等用户回来
    focusedSince = 0;
  }

  var looper;
  async function loop() {
    if (!running) return;
    if (!paused && faceMesh && video.readyState >= 2) {
      try { await faceMesh.send({ image: video }); } catch (e) {}
    }
    looper = requestAnimationFrame(loop);
  }

  async function start() {
    if (running) return;
    panel && panel.classList.remove('hidden');
    btnOpen && btnOpen.classList.add('active');
    try {
      // 关键：先拿到权限，enumerateDevices 才给出真实设备名，才能避开虚拟/红外摄像头
      setState('idle', '正在获取摄像头…');
      await ensurePermission();
      await refreshCamList();
      await openCamera();
      // 双保险：若打开的实际设备是虚拟/红外（或名字带“勿选”），自动换成 Integrated Camera
      await autoSwitchIfBad();
      await ensureMesh();
      running = true; paused = false; baseline = null; awaySince = 0; focusedSince = 0; remindCount = 0; focusSeconds = 0;
      btnPause && (btnPause.textContent = '暂停监测');
      setState('focus', '已开启，请坐好并看向屏幕');
      loop();
      tickTimer = setInterval(function () { if (running && !paused) { focusSeconds += 1; if (statsEl) statsEl.textContent = '专注 ' + focusSeconds + ' 秒 · 提醒 ' + remindCount + ' 次'; } }, 1000);
    } catch (e) {
      setState('error', '摄像头/模型不可用：' + (e && e.message ? e.message : e));
      running = false;
    }
  }
  // 打开后校验：当前流对应的设备如果是虚拟/红外，则切到 Integrated Camera
  async function autoSwitchIfBad() {
    try {
      var id = currentTrackDeviceId();
      var cams = await listCameras();
      var cur = cams.find(function (c) { return c.deviceId === id; });
      var bad = cur && (/ir\b|infrared|红外|hello|virtual|虚拟|smart connect/i.test(cur.label || '') || (camSel && camSel.selectedOptions[0] && isBadLabel(camSel.selectedOptions[0].textContent)));
      if (!bad) return;
      var good = cams.find(function (c) { return /integrated camera|内置/i.test(c.label || '') && !/ir\b|infrared|红外|hello|virtual|虚拟/i.test(c.label || ''); });
      if (!good) return;
      closeCamera();
      if (camSel) camSel.value = good.deviceId;
      localStorage.setItem(CAM_KEY, good.deviceId);
      await openCamera();
    } catch (e) { /* 忽略，保持当前画面 */ }
  }

  function stop() {
    running = false;
    if (looper) cancelAnimationFrame(looper);
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (warnTimer) { clearTimeout(warnTimer); warnTimer = null; }
    closeCamera();
    panel && panel.classList.add('hidden');
    btnOpen && btnOpen.classList.remove('active');
    reminder && reminder.classList.add('hidden');
  }

  // 暂停/恢复
  function togglePause() {
    paused = !paused;
    if (btnPause) btnPause.textContent = paused ? '恢复监测' : '暂停监测';
    setState(paused ? 'idle' : 'focus', paused ? '已暂停监测' : '专注中');
    if (paused) { awaySince = 0; if (warnTimer) { clearTimeout(warnTimer); warnTimer = null; } }
  }

  // 重新校准：用下一帧作为新基准
  function calibrate() {
    baseline = null;
    setState('focus', '正在重新校准坐姿…');
  }

  btnOpen && (btnOpen.onclick = function () { start(); });
  btnPause && (btnPause.onclick = togglePause);
  camSel && (camSel.onchange = async function () {
    localStorage.setItem(CAM_KEY, camSel.value);
    if (!running) return;
    // 切换摄像头：释放旧的、用新设备重开
    closeCamera();
    try { await openCamera(); baseline = null; setState('focus', '已切换摄像头，重新校准坐姿…'); }
    catch (e) { setState('error', '切换摄像头失败：' + (e && e.message ? e.message : e)); }
  });
  document.getElementById('focus-calibrate') && (document.getElementById('focus-calibrate').onclick = calibrate);
  document.getElementById('focus-close') && (document.getElementById('focus-close').onclick = stop);
  window.addEventListener('beforeunload', function () { stop(); });
  // 暴露少量接口便于测试/后续扩展
  window.__inkpadFocus = { start: start, stop: stop, isRunning: function () { return running; }, togglePause: togglePause };
})();
