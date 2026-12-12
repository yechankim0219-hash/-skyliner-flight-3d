/* =====================================================================
   말랑이 3D v2 — app: input, physics loop, fx, sound, UI
   ===================================================================== */
(function () {
  'use strict';
  var BS = window.BS, CHARS = window.CHARS;

  /* ------------------------------------------------------------ presets */
  var PRESETS = [
    { key: 'mochi', name: '모찌', desc: '모찌 — 포근하고 천천히 돌아와', dot: '#f3e3cf',
      k: 470, c: 29, diff: 0.06, maxAmp: 0.24, press: 0.19, spread: 0.86 },
    { key: 'jelly', name: '젤리', desc: '젤리 — 탱탱! 크게 출렁출렁', dot: '#ff9ec4',
      k: 1400, c: 10, diff: 0.24, maxAmp: 0.30, press: 0.25, spread: 1.06 },
    { key: 'marsh', name: '마시멜로', desc: '마시멜로 — 폭신폭신 도톰하게', dot: '#fff2d2',
      k: 310, c: 25, diff: 0.05, maxAmp: 0.21, press: 0.17, spread: 0.92 },
    { key: 'pudding', name: '푸딩', desc: '푸딩 — 찰랑찰랑 물결처럼', dot: '#ffd166',
      k: 760, c: 7.5, diff: 0.18, maxAmp: 0.28, press: 0.22, spread: 1.0 }
  ];

  /* --------------------------------------------------------------- dom */
  var stage = document.getElementById('stage');
  var glCv = document.getElementById('glCv');
  var swCv = document.getElementById('swCv');
  var shCv = document.getElementById('shadowCv');
  var fxCv = document.getElementById('fxCv');
  var elChars = document.getElementById('chars');
  var elMats = document.getElementById('mats');
  var elMatLabel = document.getElementById('matlabel');
  var elChipName = document.getElementById('chipName');
  var elChipKind = document.getElementById('chipKind');
  var elMeterFill = document.getElementById('meterFill');
  var elMeterNum = document.getElementById('meterNum');
  var elCombo = document.getElementById('combo');
  var elHint = document.getElementById('hint');
  var btnSound = document.getElementById('btnSound');
  var sndWave = document.getElementById('sndWave');

  /* ------------------------------------------------------------ render */
  var cam = new BS.Camera();
  var W = 0, H = 0, DPR = 1;
  var swR = new BS.SWRenderer(swCv);
  var glR = null, useGL = false;
  var swScale = 1, swScaleMax = 1;

  function webglOK() {
    try {
      var c = document.createElement('canvas');
      var gl = c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl');
      return !!gl;
    } catch (e) { return false; }
  }
  function resize() {
    W = stage.clientWidth || window.innerWidth;
    H = stage.clientHeight || window.innerHeight;
    DPR = Math.min(2, window.devicePixelRatio || 1);
    [shCv, fxCv].forEach(function (cv) {
      cv.width = Math.floor(W * DPR); cv.height = Math.floor(H * DPR);
    });
    cam.update(W, H);
    if (useGL && glR) glR.resize(W, H, 1, cam);
    else { swScaleMax = Math.min(DPR, 1.12); swScale = Math.min(swScale, swScaleMax); swR.resize(W, H, swScale); }
  }

  /* ----------------------------------------------------------- state */
  /* 정면 전용: 시점은 항상 이 각도에 고정된다(옆면·뒤면 없음).
     PITCH=0 이어야 한다. 조금이라도 내려다보면 발밑 실루엣 아래로 판의
     둥근 테(비벨)가 삐져나와 '깨진' 것처럼 보였다. */
  var FRONT_YAW = 0.0, FRONT_PITCH = 0.0;

  var chKey = (function () { try { return localStorage.getItem('ts.char') || 'cat'; } catch (e) { return 'cat'; } })();
  var charObj = CHARS.byKey[chKey] || null;
  var sb = null;
  var preset = PRESETS[1];
  var T = 0;
  var bobX = 1, bobY = 1;
  var happy = 0, squeeze = 0, mouth = 0, blush = 0, exprBoost = 0;
  var energy = 0, score = 0, combo = 0, comboT = 0, comboBest = 0;
  var ampScale = 1;

  function frameChar() {
    ampScale = charObj.height / 2.6;
    cam.target = [0, charObj.focus, 0];
    /* 항상 정면 고정 */
    cam.yaw = FRONT_YAW; cam.pitch = FRONT_PITCH;
    /* 화면에 꽉 차되 잘리지 않게: 가로/세로 중 빡빡한 쪽 기준 */
    cam.update(W || 390, H || 780);
    var pxW = 0.62 * (W || 390) / Math.max(0.3, charObj.width);
    var pxH = 0.52 * (H || 780) / Math.max(0.4, charObj.height);
    var px = Math.min(pxW, pxH);
    cam.dist = BS.clamp(cam.fpx / px, charObj.height * 1.3, charObj.height * 6);
    cam.minDist = Math.max(1.4, charObj.height * 0.95);
    cam.maxDist = charObj.height * 6.5;
  }

  /* ---------------------------------------------------------- audio */
  var actx = null, muted = false, noiseBuf = null;
  function initAudio() {
    if (!window.AudioContext && !window.webkitAudioContext) return;
    try {
      if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      if (!noiseBuf) {
        var n = actx.sampleRate * 0.5;
        noiseBuf = actx.createBuffer(1, n, actx.sampleRate);
        var d = noiseBuf.getChannelData(0);
        for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1);
      }
    } catch (e) { actx = null; }
  }
  function tone(t, type, f0, f1, dur, vol, filt) {
    var o = actx.createOscillator(), g = actx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    o.connect(g);
    var out = g;
    if (filt) {
      var bq = actx.createBiquadFilter();
      bq.type = filt.type || 'lowpass';
      bq.frequency.setValueAtTime(filt.f || 900, t);
      if (filt.f2) bq.frequency.exponentialRampToValueAtTime(filt.f2, t + dur);
      bq.Q.value = filt.q === undefined ? 0.8 : filt.q;
      g.connect(bq); out = bq;
    }
    out.connect(actx.destination);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, vol), t + (filt && filt.a ? filt.a : 0.014));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.start(t); o.stop(t + dur + 0.03);
    return o;
  }
  function noise(t, dur, vol, type, f0, f1, q) {
    if (!noiseBuf) return;
    var s = actx.createBufferSource(); s.buffer = noiseBuf;
    var bq = actx.createBiquadFilter(); bq.type = type || 'bandpass';
    bq.frequency.setValueAtTime(f0 || 1200, t);
    if (f1) bq.frequency.exponentialRampToValueAtTime(f1, t + dur);
    bq.Q.value = q === undefined ? 1.0 : q;
    var g = actx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(bq); bq.connect(g); g.connect(actx.destination);
    s.start(t); s.stop(t + dur + 0.02);
  }
  /* 재질별 손맛 소리 — 확연히 다른 4가지 질감 */
  function squashSound(power, kind) {
    if (!actx || muted) return;
    var t = actx.currentTime, pull = kind === 'pull';
    var pw = BS.clamp(power, 0.05, 1);
    if (preset.key === 'mochi') {
      /* 묵직하고 포근한 중저음 "폭~" */
      tone(t, 'sine', (pull ? 168 : 138) * (0.85 + 0.35 * pw), (pull ? 118 : 92), pull ? 0.34 : 0.26,
           0.10 + 0.13 * pw, { type: 'lowpass', f: 520 + 260 * pw, f2: 300, q: 0.7, a: 0.03 });
      tone(t, 'triangle', 78, 62, 0.24, 0.05 + 0.07 * pw, { type: 'lowpass', f: 300, q: 0.6, a: 0.04 });
      noise(t, 0.16, 0.02 + 0.03 * pw, 'lowpass', 700, 260, 0.5);
    } else if (preset.key === 'jelly') {
      /* 탱탱 튀는 "뽀잉~ 뽀용!" */
      var up = 300 + 340 * pw;
      var o = actx.createOscillator(), g = actx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(up * 0.55, t);
      o.frequency.exponentialRampToValueAtTime(up * 1.9, t + 0.055);
      o.frequency.exponentialRampToValueAtTime(up * 0.82, t + (pull ? 0.30 : 0.20));
      o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.10 + 0.14 * pw, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (pull ? 0.32 : 0.22));
      o.start(t); o.stop(t + 0.35);
      tone(t, 'triangle', up * 2.2, up * 1.1, 0.10, 0.03 + 0.04 * pw, { type: 'bandpass', f: 1400, q: 2.4 });
      noise(t, 0.05, 0.05 + 0.05 * pw, 'bandpass', 2400, 900, 3.2);
    } else if (preset.key === 'marsh') {
      /* 폭신폭신 "포옥~" — 부풀었다가 포근하게 내려앉는 저중음.
         고역 노이즈는 전혀 쓰지 않고, 부드러운 사인 스웰 + 아주 옅은 저역 바람만. */
      var m0 = (pull ? 250 : 238) * (0.94 + 0.12 * pw);      /* 시작음 */
      var mp = m0 * (1.26 + 0.14 * pw);                       /* 살짝 부풀어 오르는 정점 */
      var m1 = (pull ? 206 : 194) * (0.95 + 0.11 * pw);      /* 포근히 가라앉는 끝 */
      var md = pull ? 0.36 : 0.28;
      var mo = actx.createOscillator(), mg = actx.createGain();
      mo.type = 'sine';
      mo.frequency.setValueAtTime(m0, t);
      mo.frequency.exponentialRampToValueAtTime(mp, t + 0.085);
      mo.frequency.exponentialRampToValueAtTime(m1, t + md);
      var mlp = actx.createBiquadFilter();
      mlp.type = 'lowpass';
      mlp.frequency.setValueAtTime(840, t);
      mlp.frequency.exponentialRampToValueAtTime(560, t + md);
      mlp.Q.value = 0.5;
      mo.connect(mg); mg.connect(mlp); mlp.connect(actx.destination);
      mg.gain.setValueAtTime(0.0001, t);
      mg.gain.exponentialRampToValueAtTime(0.10 + 0.12 * pw, t + (pull ? 0.026 : 0.020));
      mg.gain.exponentialRampToValueAtTime(0.0001, t + md);
      mo.start(t); mo.stop(t + md + 0.05);
      /* 한 옥타브 아래 둥근 몸통 — 도톰한 느낌만 살짝 */
      tone(t + 0.01, 'triangle', m0 * 0.5, m1 * 0.46, md * 0.85, 0.035 + 0.04 * pw,
           { type: 'lowpass', f: 440, f2: 320, q: 0.55, a: 0.028 });
      /* 아주 옅은 저역 바람 "포옥" — 450→160Hz 로우패스, 낮은 게인 */
      noise(t, pull ? 0.28 : 0.22, 0.014 + 0.020 * pw, 'lowpass', 450, 160, 0.7);
    } else {
      /* 푸딩: 맑게 찰랑거리는 워블 */
      var f = (pull ? 700 : 620) * (0.9 + 0.3 * pw);
      var o2 = actx.createOscillator(), g2 = actx.createGain();
      o2.type = 'sine';
      o2.frequency.setValueAtTime(f, t);
      o2.frequency.exponentialRampToValueAtTime(f * 1.22, t + 0.09);
      o2.frequency.exponentialRampToValueAtTime(f * 0.98, t + (pull ? 0.36 : 0.24));
      var lfo = actx.createOscillator(), lg = actx.createGain();
      lfo.type = 'sine'; lfo.frequency.value = 15 + 9 * pw; lg.gain.value = f * 0.10;
      lfo.connect(lg); lg.connect(o2.frequency);
      o2.connect(g2); g2.connect(actx.destination);
      g2.gain.setValueAtTime(0.0001, t);
      g2.gain.exponentialRampToValueAtTime(0.07 + 0.08 * pw, t + 0.012);
      g2.gain.exponentialRampToValueAtTime(0.0001, t + (pull ? 0.38 : 0.28));
      o2.start(t); o2.stop(t + 0.42); lfo.start(t); lfo.stop(t + 0.42);
      tone(t + 0.055, 'sine', f * 1.5, f * 1.42, 0.16, 0.03 + 0.035 * pw, { type: 'lowpass', f: 2600, q: 0.7 });
      noise(t, 0.04, 0.03 + 0.03 * pw, 'bandpass', 1800, 1200, 2.6);
    }
  }
  function chime(step) {
    if (!actx || muted) return;
    var t = actx.currentTime, base = 523.25 * Math.pow(1.12246, (step % 5));
    [0, 0.07].forEach(function (d, i) {
      var o = actx.createOscillator(), g = actx.createGain();
      o.type = 'triangle'; o.frequency.value = base * (i ? 1.5 : 1);
      o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(0.05, t + d + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.24);
      o.start(t + d); o.stop(t + d + 0.26);
    });
  }

  /* --------------------------------------------------------- particles */
  var P = [];
  var COLORS = { heart: ['#ff7fae', '#ff9ec4', '#ff5d8f'], star: ['#ffd93d', '#ffe98a', '#ffb600'],
                 spark: ['#ffffff', '#d8f2ff', '#ffe9ff'], drop: ['#8fd8ff', '#bdeaff'] };
  function burst(x, y, n, kinds) {
    for (var i = 0; i < n; i++) {
      var kind = kinds[(Math.random() * kinds.length) | 0];
      var pal = COLORS[kind] || COLORS.spark;
      P.push({
        x: x + (Math.random() - 0.5) * 26, y: y + (Math.random() - 0.5) * 20,
        vx: (Math.random() - 0.5) * 90, vy: -60 - Math.random() * 150,
        g: 150 + Math.random() * 90, life: 0, max: 0.7 + Math.random() * 0.6,
        size: 7 + Math.random() * 9, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 7,
        kind: kind, col: pal[(Math.random() * pal.length) | 0]
      });
    }
    if (P.length > 220) P.splice(0, P.length - 220);
  }
  function drawParticles(dt) {
    var ctx = fxCv.getContext('2d');
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    for (var i = P.length - 1; i >= 0; i--) {
      var p = P[i];
      p.life += dt;
      if (p.life > p.max) { P.splice(i, 1); continue; }
      p.vy += p.g * dt * 0.4;
      p.vx *= (1 - dt * 1.2);
      p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
      var a = 1 - Math.pow(p.life / p.max, 2);
      var s = p.size * (0.6 + 0.5 * Math.min(1, p.life * 6));
      ctx.save();
      ctx.globalAlpha = Math.max(0, a);
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = p.col;
      if (p.kind === 'heart') {
        ctx.beginPath();
        ctx.moveTo(0, s * 0.38);
        ctx.bezierCurveTo(-s * 0.95, -s * 0.35, -s * 0.45, -s * 1.05, 0, -s * 0.42);
        ctx.bezierCurveTo(s * 0.45, -s * 1.05, s * 0.95, -s * 0.35, 0, s * 0.38);
        ctx.fill();
      } else if (p.kind === 'star') {
        ctx.beginPath();
        for (var k = 0; k < 10; k++) {
          var rr = (k % 2 ? s * 0.42 : s);
          var ang = -Math.PI / 2 + k * Math.PI / 5;
          if (k === 0) ctx.moveTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
          else ctx.lineTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
        }
        ctx.closePath(); ctx.fill();
      } else if (p.kind === 'drop') {
        ctx.beginPath(); ctx.arc(0, 0, s * 0.42, 0, 6.2832); ctx.fill();
        ctx.beginPath(); ctx.moveTo(-s * 0.3, -s * 0.1); ctx.lineTo(0, -s * 0.9); ctx.lineTo(s * 0.3, -s * 0.1);
        ctx.closePath(); ctx.fill();
      } else {
        ctx.beginPath();
        for (var k2 = 0; k2 < 4; k2++) {
          var a2 = k2 * Math.PI / 2;
          ctx.moveTo(Math.cos(a2) * s, Math.sin(a2) * s);
          ctx.lineTo(Math.cos(a2 + Math.PI / 4) * s * 0.16, Math.sin(a2 + Math.PI / 4) * s * 0.16);
          ctx.lineTo(Math.cos(a2 + Math.PI / 2) * s, Math.sin(a2 + Math.PI / 2) * s);
          ctx.lineTo(Math.cos(a2 + Math.PI * 0.75) * s * 0.16, Math.sin(a2 + Math.PI * 0.75) * s * 0.16);
        }
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /* ------------------------------------------------------------ shadow */
  function drawShadow() {
    var ctx = shCv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, shCv.width, shCv.height);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    var R = charObj.shadowR;
    var mnx = 1e9, mxx = -1e9, mny = 1e9, mxy = -1e9;
    for (var i = 0; i < 20; i++) {
      var a = i / 20 * Math.PI * 2;
      var p = cam.project([Math.cos(a) * R, 0.004, Math.sin(a) * R]);
      if (p[0] < mnx) mnx = p[0]; if (p[0] > mxx) mxx = p[0];
      if (p[1] < mny) mny = p[1]; if (p[1] > mxy) mxy = p[1];
    }
    var cx = (mnx + mxx) / 2, cy = (mny + mxy) / 2;
    var rx = (mxx - mnx) / 2, ry = Math.max(6, (mxy - mny) / 2);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, Math.max(0.2, ry / Math.max(1, rx)));
    var grd = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(4, rx));
    grd.addColorStop(0, 'rgba(26,40,54,0.44)');
    grd.addColorStop(0.5, 'rgba(26,40,54,0.24)');
    grd.addColorStop(1, 'rgba(26,40,54,0)');
    ctx.fillStyle = grd;
    ctx.beginPath(); ctx.arc(0, 0, Math.max(4, rx), 0, 6.2832); ctx.fill();
    ctx.restore();
  }

  /* ------------------------------------------------------------ input */
  var drag = null, pinch = null, pointers = {};
  function localPos(e) {
    var r = stage.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  function hitAt(x, y) { return BS.hitTest(charObj, sb, cam, x, y); }
  function pdown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    initAudio();
    hideHint();
    var p = localPos(e);
    pointers[e.pointerId] = { x: p[0], y: p[1] };
    var ids = Object.keys(pointers);
    if (ids.length === 2) {
      var a = pointers[ids[0]], b = pointers[ids[1]];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), camD: cam.dist };
      drag = null;
      return;
    }
    if (pinch) return;
    var hit = hitAt(p[0], p[1]);
    if (hit) {
      drag = { mode: 'squish', id: e.pointerId, x0: p[0], y0: p[1], x: p[0], y: p[1], t: 0,
               hit: hit, moved: 0, depth: 0, pull: [0, 0, 0], lastSound: -1 };
      squeeze = Math.min(1, squeeze + 0.5);
      exprBoost = 1;
      for (var k = 0; k < 4; k++) burst(p[0], p[1], 1, ['spark', 'star']);
    } else {
      /* 배경 드래그는 아무것도 돌리지 않는다(정면 고정). 두 손가락 확대만 허용 */
      drag = null;
    }
    try { stage.setPointerCapture(e.pointerId); } catch (err) {}
  }
  function pmove(e) {
    var p = localPos(e);
    if (pointers[e.pointerId]) { pointers[e.pointerId].x = p[0]; pointers[e.pointerId].y = p[1]; }
    var ids = Object.keys(pointers);
    if (pinch && ids.length >= 2) {
      var a = pointers[ids[0]], b = pointers[ids[1]];
      var d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      cam.dist = BS.clamp(pinch.camD * pinch.d / d, cam.minDist, cam.maxDist);
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    var dx = p[0] - drag.x, dy = p[1] - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = p[0]; drag.y = p[1];
  }
  function pup(e) {
    var p = localPos(e);
    delete pointers[e.pointerId];
    if (pinch) { if (Object.keys(pointers).length < 2) pinch = null; return; }
    if (!drag || drag.id !== e.pointerId) return;
    if (drag.mode === 'squish') {
      var power = Math.min(1, drag.moved / 220 + drag.depth * 0.7);
      releaseSquish(p[0], p[1], power);
      sb.release();
      drag = null;
    }
  }

  function addScore(amount, x, y) {
    score += amount;
    energy = Math.min(100, energy + amount * 0.55);
    var now = T;
    if (now - comboT < 0.85) combo++; else combo = 1;
    comboT = now;
    if (combo > comboBest) comboBest = combo;
    elMeterNum.textContent = Math.floor(score);
    elMeterFill.style.width = energy.toFixed(0) + '%';
    if (combo >= 3) {
      elCombo.innerHTML = '콤보 ' + combo + '!<small>+' + amount + ' 말랑</small>';
      elCombo.classList.add('on');
      clearTimeout(elCombo._t);
      elCombo._t = setTimeout(function () { elCombo.classList.remove('on'); }, 700);
    }
    if (energy >= 99.5 && !elCombo._max) {
      elCombo._max = true;
      elCombo.innerHTML = '초말랑!<small>손맛 최고야</small>';
      elCombo.classList.add('on');
      setTimeout(function () { elCombo.classList.remove('on'); elCombo._max = false; }, 1100);
      chime(combo);
      burst(x, y, 18, ['heart', 'star', 'spark']);
    }
  }
  function releaseSquish(x, y, power) {
    burst(x, y, 5 + Math.round(power * 9), power > 0.55 ? ['heart', 'star', 'spark'] : ['spark', 'star', 'drop']);
    squashSound(power * 0.9, 'shake');
    addScore(Math.round(6 + power * 16), x, y);
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
    exprBoost = 1.3;
  }

  stage.addEventListener('pointerdown', pdown, { passive: true });
  stage.addEventListener('pointermove', pmove, { passive: true });
  stage.addEventListener('pointerup', pup, { passive: true });
  stage.addEventListener('pointercancel', pup, { passive: true });
  stage.addEventListener('wheel', function (e) {
    e.preventDefault();
    cam.dist = BS.clamp(cam.dist + e.deltaY * 0.006, cam.minDist, cam.maxDist);
    hideHint();
  }, { passive: false });

  function hideHint() { if (!elHint.classList.contains('hide')) elHint.classList.add('hide'); }

  /* ------------------------------------------------------------- loop */
  var lastT = performance.now(), avgFrame = 16;
  function loop(now) {
    requestAnimationFrame(loop);
    var dt = Math.min(0.05, (now - lastT) / 1000) || 0.016;
    lastT = now;
    T += dt;

    var br = Math.sin(T * 1.9);
    bobX = 1 + 0.007 * br;
    bobY = 1 - 0.012 * br;

    var touching = drag && drag.mode === 'squish';
    squeeze += ((touching ? 0.9 : 0) - squeeze) * Math.min(1, dt * 8);
    exprBoost = Math.max(0, exprBoost - dt * 1.6);

    /* 정면 고정 보증: 어떤 경로로도 시점이 돌아가지 않는다 */
    cam.yaw = FRONT_YAW; cam.pitch = FRONT_PITCH;
    cam.update(W, H);

    if (touching) {
      drag.t += dt;
      var wpp = 2 * Math.tan(cam.fov / 2) * drag.hit.t / H;
      var dxw = (drag.x - drag.x0) * wpp, dyw = (drag.y - drag.y0) * wpp;
      var moveLen = Math.sqrt(dxw * dxw + dyw * dyw);
      if (moveLen > 0.05) {
        var cl = Math.min(1, Math.min(0.60, moveLen) / moveLen);
        drag.pull = [(cam.R[0] * dxw - cam.U[0] * dyw) * cl,
                     (cam.R[1] * dxw - cam.U[1] * dyw) * cl,
                     (cam.R[2] * dxw - cam.U[2] * dyw) * cl];
      } else drag.pull = [0, 0, 0];
      drag.depth = preset.press * ampScale * (0.42 + 0.58 * Math.min(1, drag.t / 0.45));
      var n = drag.hit.normal;
      var disp = [drag.pull[0] - n[0] * drag.depth,
                  drag.pull[1] - n[1] * drag.depth,
                  drag.pull[2] - n[2] * drag.depth];
      var mag = Math.sqrt(disp[0] * disp[0] + disp[1] * disp[1] + disp[2] * disp[2]);
      var radius = Math.max(0.17 * charObj.height, 1.7 * mag) * preset.spread;
      sb.contact(drag.hit.point, disp, radius, 0.5);
      if (moveLen > 0.03 && T - drag.lastSound > 0.18) {
        drag.lastSound = T;
        squashSound(Math.min(1, moveLen * 2.2), moveLen > 0.15 ? 'pull' : 'shake');
        if (navigator.vibrate) { try { navigator.vibrate(6); } catch (e) {} }
        if (moveLen > 0.10) addScore(2, drag.x, drag.y);
      }
    } else if (sb.live) sb.release();

    var Pset = { k: preset.k, c: preset.c };
    sb.maxAmp = Math.min(charObj.squish, preset.maxAmp * 1.6 * ampScale);
    var half = dt * 0.5;
    sb.step(half, Pset);
    sb.step(half, Pset);
    sb.sync(bobX, bobY);

    energy = Math.max(0, energy - dt * 4.2);
    elMeterFill.style.width = energy.toFixed(1) + '%';

    drawShadow();
    if (useGL && glR) glR.render(charObj, sb, cam, charObj.imgs, {});
    else swR.render(charObj, sb, cam, charObj.imgs, {});
    drawParticles(dt);
  }

  /* ---------------------------------------------------------------- ui */
  function avatar(key) {
    var src = (CHARS.THUMB && CHARS.THUMB[key]) || '';
    return '<img src="' + src + '" alt="">';
  }

  function buildUI() {
    elChars.innerHTML = '';
    CHARS.list.forEach(function (c) {
      var btn = document.createElement('button');
      btn.className = 'chbtn' + (c.key === chKey ? ' on' : '');
      btn.setAttribute('data-key', c.key);
      btn.innerHTML = '<span class="av">' + avatar(c.key) + '</span><span>' + c.name + '</span>';
      btn.addEventListener('click', function () { pickChar(c.key); });
      elChars.appendChild(btn);
    });
    elMats.innerHTML = '';
    PRESETS.forEach(function (p) {
      var btn = document.createElement('button');
      btn.className = 'mat' + (p === preset ? ' on' : '');
      btn.innerHTML = '<i style="background:' + p.dot + '"></i>' + p.name;
      btn.addEventListener('click', function () {
        preset = p;
        [].forEach.call(elMats.children, function (x) { x.classList.remove('on'); });
        btn.classList.add('on');
        elMatLabel.textContent = p.desc;
        store('ts.mat', p.key);
        squashSound(0.45, 'shake');
        energy = Math.min(100, energy + 4);
      });
      elMats.appendChild(btn);
    });
    elMatLabel.textContent = preset.desc;
  }

  function pickChar(key) {
    if (key === chKey) { frameChar(); return; }
    chKey = key;
    charObj = CHARS.byKey[key];
    sb = new BS.SoftBody(charObj);
    frameChar();
    if (useGL && glR) glR.setChar(charObj, charObj.imgs);
    P.length = 0;
    [].forEach.call(elChars.children, function (x) {
      x.classList.toggle('on', x.getAttribute('data-key') === key);
    });
    store('ts.char', key);
    elChipName.textContent = charObj.name;
    elChipKind.textContent = charObj.kindName;
    chime(3);
    energy = Math.min(100, energy + 6);
  }

  btnSound.addEventListener('click', function () {
    muted = !muted;
    initAudio();
    sndWave.setAttribute('d', muted ? 'M16 9.5 l5 5 M21 9.5 l-5 5' : 'M16.5 8.5a5 5 0 0 1 0 7');
    btnSound.style.opacity = muted ? '0.55' : '1';
  });

  /* -------------------------------------------------------------- boot */
  function store(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function load(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }

  function boot() {
    var savedChar = load('ts.char'), savedMat = load('ts.mat');
    if (savedChar && CHARS.byKey[savedChar]) { chKey = savedChar; charObj = CHARS.byKey[chKey]; sb = new BS.SoftBody(charObj); }
    if (savedMat) { for (var pi = 0; pi < PRESETS.length; pi++) if (PRESETS[pi].key === savedMat) preset = PRESETS[pi]; }
    resize();
    /* 렌더러 선택 — 웹 브라우저(크롬·사파리)에는 WebGL이 있어서 예전엔
       GLRenderer로 그렸는데, 그 경로는 Three.js 조명·재질이 원화 색을 밝게
       들어 올려 앱(안드로이드 WebView, WebGL 차단)에서 보던 빛깔과 달라졌다.
       그래서 웹에서도 앱과 똑같은 소프트웨어 렌더러로 그린다.
       Three.js 경로는 주소에 ?render=gl 을 붙였을 때만 쓴다(점검용). */
    useGL = /[?&]render=gl($|[&#])/.test(window.location.search || '') && webglOK();
    if (useGL) {
      glR = new BS.GLRenderer(glCv);
      if (glR.ok) {
        glCv.style.display = 'block';
        swCv.style.display = 'none';
        glR.setChar(charObj, charObj.imgs);
        glR.resize(W, H, 1, cam);
      } else useGL = false;
    }
    if (!useGL) { swCv.style.display = 'block'; glCv.style.display = 'none'; swR.resize(W, H, swScale); }
    frameChar();
    buildUI();
    elChipName.textContent = charObj.name;
    elChipKind.textContent = charObj.kindName;
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', function () { setTimeout(resize, 250); });
    document.addEventListener('visibilitychange', function () { lastT = performance.now(); });
    requestAnimationFrame(loop);
    setTimeout(hideHint, 9000);
    document.documentElement.setAttribute('data-render', useGL ? 'webgl' : 'software');
  }
  window.__G = {
    cam: cam, swR: swR, get sb() { return sb; }, get ch() { return charObj; },
    get gl() { return glR; }, get useGL() { return useGL; },
    hit: function (x, y) { return BS.hitTest(charObj, sb, cam, x, y); }
  };
  document.documentElement.setAttribute('data-ready', '0');
  CHARS.buildAll(function () {
    charObj = CHARS.byKey[chKey] || CHARS.list[0];
    chKey = charObj.key;
    sb = new BS.SoftBody(charObj);
    boot();
    document.documentElement.setAttribute('data-ready', '1');
  });
})();
