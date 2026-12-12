/* =====================================================================
   짐승친구들 말랑이 — v5 (2026-12-11)
   ---------------------------------------------------------------------
   * Mesh   : 원작 그림 실루엣에서 뽑은 높이장(height field)을 그대로
              앞면(+z)·뒷면(-z) 두 장의 격자로 세운 '쿠션' 메시.
              → 실루엣·비율·이목구비가 원작과 1:1, 구멍/톱니/이음새 0
   * Relief : 코·부리·주둥이·귀는 높이장에 가우시안 돌출로 미리 구움
   * Texture: 원작 이미지(앞면) + 선 제거·블러 색(뒷면·옆면),
              가장자리는 검정 테두리 → 어떤 각도에서도 만화 외곽선 유지
   * Deform : 공간 연속 변위장(Gaussian + tanh) + 전신 스쿼시/스트레치
              → 텍스처 쿼드가 몸과 똑같이 함께 찌그러진다
   * Render : SW(Canvas2D, 쿼드별 affine 텍스처) / GL(three.js, indexed)
   ===================================================================== */
window.BS = (function () {
  'use strict';

  /* ---------------------------------------------------------------- math */
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function nrm(v) { var l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function mul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function mix3(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
  function rgb(c) { return 'rgb(' + Math.round(clamp(c[0], 0, 255)) + ',' + Math.round(clamp(c[1], 0, 255)) + ',' + Math.round(clamp(c[2], 0, 255)) + ')'; }

  /* -------------------------------------------------------------- camera */
  function Camera() {
    this.target = [0, 1.32, 0];
    this.yaw = 0.0; this.pitch = 0.0;
    this.dist = 8.6; this.minDist = 4.0; this.maxDist = 14;
    this.fov = 34 * Math.PI / 180;
    this.C = [0, 0, 8.6]; this.R = [1, 0, 0]; this.U = [0, 1, 0]; this.F = [0, 0, -1];
    this.w = 1; this.h = 1; this.fpx = 1; this.tx = 0; this.ty = 0; this.cy = 0.44;
  }
  Camera.prototype.update = function (w, h) {
    this.w = w; this.h = h; this.tx = w * 0.5; this.ty = h * this.cy;
    var cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    var cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    this.C = [this.target[0] + this.dist * cp * sy,
              this.target[1] + this.dist * sp,
              this.target[2] + this.dist * cp * cy];
    this.F = nrm([this.target[0] - this.C[0], this.target[1] - this.C[1], this.target[2] - this.C[2]]);
    this.R = nrm(cross(this.F, [0, 1, 0]));
    this.U = cross(this.R, this.F);
    this.fpx = (h / 2) / Math.tan(this.fov / 2);
  };
  Camera.prototype.project = function (p) {
    var dx = p[0] - this.C[0], dy = p[1] - this.C[1], dz = p[2] - this.C[2];
    var z = dx * this.F[0] + dy * this.F[1] + dz * this.F[2];
    if (z < 0.08) z = 0.08;
    var x = dx * this.R[0] + dy * this.R[1] + dz * this.R[2];
    var y = dx * this.U[0] + dy * this.U[1] + dz * this.U[2];
    return [this.tx + this.fpx * x / z, this.ty - this.fpx * y / z, z];
  };
  Camera.prototype.ray = function (sx, sy) {
    var x = (sx - this.tx) / this.fpx, y = -(sy - this.ty) / this.fpx;
    return {
      o: this.C.slice(),
      d: nrm([this.F[0] + this.R[0] * x + this.U[0] * y,
              this.F[1] + this.R[1] * x + this.U[1] * y,
              this.F[2] + this.R[2] * x + this.U[2] * y])
    };
  };

  /* ------------------------------------------------------------- builder */
  /* asset: {w,h,step,gw,gh,hmax,hdata(Uint8Array), tex_sharp, tex_soft, tex_h} */
  var PX = 100;   /* 100 원본px = 1 world unit */

  function decodeContour(b64) {
    var bin = atob(b64);
    var n = bin.length >> 1;
    var i16 = new Int16Array(n);
    for (var i = 0; i < n; i++) i16[i] = (bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8)) << 16 >> 16;
    var out = new Float32Array(n);
    for (i = 0; i < n; i++) out[i] = i16[i] / 4;
    return out;
  }

  function _grow3(arr, need) {
    if (arr.length >= need + 3) return arr;
    var n = Math.max(arr.length * 2, need + 3);
    var b = new Float32Array(n);
    b.set(arr);
    return b;
  }

  function buildChar(spec) {
    var a = spec.asset;
    var W = a.w, H = a.h, step = a.step, gw = a.gw, gh = a.gh;
    var hd = a.hdata, hmax = a.hmax;
    /* 앞뒤 두께(Z) 배율 — 키·정면/뒷면 비율·텍스처는 그대로 두고 깊이만 맞춘다 */
    var dk = (spec.depthK === undefined || spec.depthK === null) ? 1 : spec.depthK;
    /* 단면 형태계수: 둥근 테 반지름 = bevK × 판 한쪽 두께
       (0.5~0.6 = 앞뒤 판은 평평하고 테두리만 도톰하게 말리는 쿠키 단면) */
    var bevK = (spec.bevelK === undefined || spec.bevelK === null) ? 0.55 : spec.bevelK;
    var x0 = -W / (2 * PX);
    var yTop = (H - 3) / PX;
    var nG = gw * gh;
    var Varr = new Float32Array(nG * 2 * 3);
    var vuv = new Float32Array(nG * 2 * 2);
    var vF = new Int32Array(nG), vB = new Int32Array(nG);
    var inside = new Uint8Array(nG);
    var nearEd = new Uint8Array(nG);   /* 윤곽 둥근 테 구간(옆면) 정점 */
    var cont = decodeContour(a.contour);
    var nC = cont.length >> 1;
    var k, ii, jj;

    /* 윤곽 폴리곤 판정: 내부 여부 + 폴리곤까지 최단 거리² + 가장 가까운 윤곽점 */
    var hitIn = false, hitD2 = 0, hitC = 0;
    function probe(px, py) {
      var c = false, best = 1e18, bi = 0;
      for (var q = 0, r = nC - 1; q < nC; r = q++) {
        var xq = cont[q * 2], yq = cont[q * 2 + 1];
        var xr = cont[r * 2], yr = cont[r * 2 + 1];
        if (((yq > py) !== (yr > py)) && (px < (xr - xq) * (py - yq) / (yr - yq) + xq)) c = !c;
        var vx = xq - xr, vy = yq - yr;
        var L2 = vx * vx + vy * vy;
        var t = L2 > 1e-9 ? ((px - xr) * vx + (py - yr) * vy) / L2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        var ex = px - (xr + vx * t), ey = py - (yr + vy * t);
        var dd = ex * ex + ey * ey;
        if (dd < best) { best = dd; bi = q; }
      }
      hitIn = c; hitD2 = best; hitC = bi;
    }
    function isInside(px, py) {
      probe(px, py);
      return hitIn;
    }

    /* 두께 단면: 앞뒤 두 판은 평평하고, 윤곽에서 폭 bev 안쪽만 부드럽게
       말려 올라가는 '도톰한 쿠키/아크릴 키링' 단면.
       (예전 높이장은 가운데가 공처럼 볼록한 럭비공 단면이었다) */
    var halfT = hmax * dk;                                   /* 판 한쪽 두께 */
    var bev = Math.max(0.14, bevK * halfT);                   /* 둥근 테 반지름 */
    function plateH(dw) {
      if (dw <= 0) return 0;
      var t = dw / bev; if (t > 1) t = 1;
      return halfT * t * t * (3 - 2 * t);                     /* 완만한 램프: 가장자리 0 → 안쪽 평평 */
    }

    /* 옆면(둥근 테) 텍스처: 원화를 뭉개 '잉크 검정을 뺀 그 부위 몸색'만 남긴 그림.
       텍스처를 그대로 입히면 검정 테두리가 세로로 늘어나 검은 얼룩·털처럼 보인다.
       실루엣 밖(흰 배경)은 안쪽 색으로 메꾸고 나서 뭉갠다. */
    function makeSideImg(img) {
      if (!img) return null;
      var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
      if (!iw || !ih) return null;
      try {
        var f = 4;
        var sw = Math.max(4, Math.round(iw / f)), sh = Math.max(4, Math.round(ih / f));
        var sm = document.createElement('canvas');
        sm.width = sw; sm.height = sh;
        var scx = sm.getContext('2d');
        scx.drawImage(img, 0, 0, sw, sh);
        var id = scx.getImageData(0, 0, sw, sh), dd = id.data;
        var got = new Uint8Array(sw * sh), xx, yy, k;
        var inm = new Uint8Array(sw * sh);
        for (yy = 0; yy < sh; yy++) {
          for (xx = 0; xx < sw; xx++) {
            var sx0 = (xx + 0.5) * iw / sw, sy0 = (yy + 0.5) * ih / sh;
            inm[yy * sw + xx] = isInside(sx0, sy0) ? 1 : 0;
          }
        }
        /* 실루엣 안쪽 한 칸을 깎아 '잉크 테두리'를 뺀 몸색만 씨앗으로 쓴다 */
        for (yy = 0; yy < sh; yy++) {
          for (xx = 0; xx < sw; xx++) {
            k = yy * sw + xx;
            if (!inm[k]) continue;
            if (xx > 0 && yy > 0 && xx < sw - 1 && yy < sh - 1 &&
                inm[k - 1] && inm[k + 1] && inm[k - sw] && inm[k + sw]) got[k] = 1;
          }
        }
        var nb = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (var pass = 0; pass < 80; pass++) {
          var any = 0;
          for (yy = 0; yy < sh; yy++) {
            for (xx = 0; xx < sw; xx++) {
              k = yy * sw + xx;
              if (got[k]) continue;
              var rr = 0, gg = 0, bb = 0, cc = 0;
              for (var q = 0; q < 4; q++) {
                var nx = xx + nb[q][0], ny = yy + nb[q][1];
                if (nx < 0 || ny < 0 || nx >= sw || ny >= sh) continue;
                var k2 = ny * sw + nx;
                if (got[k2] !== 1) continue;
                rr += dd[k2 * 4]; gg += dd[k2 * 4 + 1]; bb += dd[k2 * 4 + 2]; cc++;
              }
              if (cc) {
                dd[k * 4] = rr / cc; dd[k * 4 + 1] = gg / cc; dd[k * 4 + 2] = bb / cc; dd[k * 4 + 3] = 255;
                got[k] = 2; any++;
              }
            }
          }
          for (k = 0; k < got.length; k++) if (got[k] === 2) got[k] = 1;
          if (!any) break;
        }
        scx.putImageData(id, 0, 0);
        /* 행별 옆면 색(높이마다 한 가지 색) — 쿼드마다 단색으로 칠해 얼룩을 없앤다 */
        var rows = new Float32Array(H * 3), cnt = new Float32Array(H);
        var lastr = 170, lastg = 170, lastb = 170, y4, d2;
        for (yy = 0; yy < sh; yy++) {
          var ar = 0, ag = 0, ab = 0, cc2 = 0;
          for (xx = 0; xx < sw; xx++) {
            k = yy * sw + xx;
            if (!got[k]) continue;
            ar += dd[k * 4]; ag += dd[k * 4 + 1]; ab += dd[k * 4 + 2]; cc2++;
          }
          if (!cc2) continue;
          var yb0 = Math.round(yy * (H - 1) / Math.max(1, sh - 1));
          if (yb0 < 0) yb0 = 0; if (yb0 >= H) yb0 = H - 1;
          rows[yb0 * 3] = ar / cc2; rows[yb0 * 3 + 1] = ag / cc2; rows[yb0 * 3 + 2] = ab / cc2;
          cnt[yb0] = 1;
        }
        for (y4 = 0; y4 < H; y4++) {
          if (cnt[y4]) { lastr = rows[y4 * 3]; lastg = rows[y4 * 3 + 1]; lastb = rows[y4 * 3 + 2]; }
          else { rows[y4 * 3] = lastr; rows[y4 * 3 + 1] = lastg; rows[y4 * 3 + 2] = lastb; }
        }
        var sm3 = new Float32Array(H * 3), R2 = 8;
        for (y4 = 0; y4 < H; y4++) {
          var sr = 0, sg = 0, sb = 0, sc2 = 0;
          for (d2 = -R2; d2 <= R2; d2++) {
            var y5 = y4 + d2; if (y5 < 0) y5 = 0; if (y5 >= H) y5 = H - 1;
            sr += rows[y5 * 3]; sg += rows[y5 * 3 + 1]; sb += rows[y5 * 3 + 2]; sc2++;
          }
          sm3[y4 * 3] = sr / sc2; sm3[y4 * 3 + 1] = sg / sc2; sm3[y4 * 3 + 2] = sb / sc2;
        }
        return { row: sm3 };
      } catch (e) { return null; }
    }
    var siF = makeSideImg(a.img0), siB = makeSideImg(a.img1);

    var vcol = new Float32Array(nG * 2 * 3);
    var nv = 0;
    for (jj = 0; jj < gh; jj++) {
      for (ii = 0; ii < gw; ii++) {
        var gidx = jj * gw + ii;
        var ix = ii * step, iy = jj * step;
        probe(ix, iy);
        var ins = hitIn;
        var h = 0;
        if (ins) {
          inside[gidx] = 1;
          /* 윤곽까지의 거리로 판 두께를 정한다: 판은 평평, 테두리만 둥글게 */
          var dwv = Math.sqrt(hitD2) / PX;
          h = plateH(dwv);
          if (dwv < step * 1.6 / PX) nearEd[gidx] = 1;
        }
        var ux = ix, uy = iy;
        var wx = (ux - W / 2) / PX;
        var wy = yTop - uy / PX;
        var ry = Math.round(iy); if (ry < 0) ry = 0; if (ry >= H) ry = H - 1;
        var rr2 = siF ? siF.row[ry * 3] : 170, rg2 = siF ? siF.row[ry * 3 + 1] : 170, rb2 = siF ? siF.row[ry * 3 + 2] : 170;
        var rb3 = siB ? siB.row[ry * 3] : rr2, rg3 = siB ? siB.row[ry * 3 + 1] : rg2, rb4 = siB ? siB.row[ry * 3 + 2] : rb2;
        vF[gidx] = nv / 3;
        Varr[nv] = wx; Varr[nv + 1] = wy; Varr[nv + 2] = h;
        vuv[(nv / 3) * 2] = ux; vuv[(nv / 3) * 2 + 1] = uy;
        vcol[nv] = rr2; vcol[nv + 1] = rg2; vcol[nv + 2] = rb2;
        nv += 3;
        vB[gidx] = nv / 3;
        Varr[nv] = wx; Varr[nv + 1] = wy; Varr[nv + 2] = -h;
        vuv[(nv / 3) * 2] = ux; vuv[(nv / 3) * 2 + 1] = uy;
        vcol[nv] = rb3; vcol[nv + 1] = rg3; vcol[nv + 2] = rb4;
        nv += 3;
      }
    }

    /* 바깥 정점을 안쪽 이웃 방향으로 윤곽선까지 당긴다(틈 없이 매끈한 실루엣) */
    for (jj = 0; jj < gh; jj++) {
      for (ii = 0; ii < gw; ii++) {
        var gi2 = jj * gw + ii;
        if (inside[gi2]) continue;
        var bx = ii * step, by = jj * step, bestD2 = 1e18, bestQ = -1;
        var nb = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
        for (var nq2 = 0; nq2 < 8; nq2++) {
          var nj = jj + nb[nq2][1], ni2 = ii + nb[nq2][0];
          if (nj < 0 || nj >= gh || ni2 < 0 || ni2 >= gw) continue;
          if (!inside[nj * gw + ni2]) continue;
          var qx2 = ni2 * step, qy2 = nj * step;
          var dd2 = (qx2 - bx) * (qx2 - bx) + (qy2 - by) * (qy2 - by);
          if (dd2 < bestD2) { bestD2 = dd2; bestQ = nq2; }
        }
        if (bestQ < 0) continue;
        var nj2 = jj + nb[bestQ][1], ni3 = ii + nb[bestQ][0];
        var qx3 = ni3 * step, qy3 = nj2 * step;
        var lo = 0, hi2 = 1, mx2, my2;
        for (var it = 0; it < 12; it++) {
          var mid = (lo + hi2) * 0.5;
          mx2 = bx + (qx3 - bx) * mid; my2 = by + (qy3 - by) * mid;
          if (isInside(mx2, my2)) hi2 = mid; else lo = mid;
        }
        mx2 = bx + (qx3 - bx) * hi2; my2 = by + (qy3 - by) * hi2;
        var vf = vF[gi2] * 3, vb = vB[gi2] * 3;
        var wx2 = (mx2 - W / 2) / PX, wy2 = yTop - my2 / PX;
        Varr[vf] = wx2; Varr[vf + 1] = wy2; Varr[vf + 2] = 0;
        Varr[vb] = wx2; Varr[vb + 1] = wy2; Varr[vb + 2] = 0;
        vuv[vF[gi2] * 2] = mx2; vuv[vF[gi2] * 2 + 1] = my2;
        vuv[vB[gi2] * 2] = mx2; vuv[vB[gi2] * 2 + 1] = my2;
      }
    }

    /* 실루엣 코어(변형 따라가는 윤곽 폴리곤) 정점 추가 */
    var contStart = nv / 3;
    for (var cq = 0; cq < nC; cq++) {
      var cx2 = cont[cq * 2], cy2 = cont[cq * 2 + 1];
      Varr = _grow3(Varr, nv);
      Varr[nv] = (cx2 - W / 2) / PX; Varr[nv + 1] = yTop - cy2 / PX; Varr[nv + 2] = 0;
      nv += 3;
    }

    var qi = [], qt = [], qr = [], qs = [];
    for (jj = 0; jj < gh - 1; jj++) {
      for (ii = 0; ii < gw - 1; ii++) {
        var k0 = jj * gw + ii, k1 = k0 + 1, k2 = k0 + gw + 1, k3 = k0 + gw;
        var ni = inside[k0] + inside[k1] + inside[k2] + inside[k3];
        if (ni === 0) continue;
        qi.push(vF[k0], vF[k1], vF[k2], vF[k3], vB[k0], vB[k1], vB[k2], vB[k3]);
        qt.push(0, 1);
        /* 가장자리(높이 0에 닿는) 쿼드 = 림: 잉크 받침으로 그린다 */
        var isRim = (hd[k0] === 0 || hd[k1] === 0 || hd[k2] === 0 || hd[k3] === 0) ? 1 : 0;
        qr.push(isRim, isRim);
        /* 표면이 거의 수직인 쿼드 = 둥근 테(옆면): 잉크가 늘어난 원화 대신 뭉갠 색을 쓴다 */
        var ax3 = vF[k0] * 3, bx3 = vF[k1] * 3, dx3 = vF[k3] * 3;
        var u1x = Varr[bx3] - Varr[ax3], u1y = Varr[bx3 + 1] - Varr[ax3 + 1], u1z = Varr[bx3 + 2] - Varr[ax3 + 2];
        var u2x = Varr[dx3] - Varr[ax3], u2y = Varr[dx3 + 1] - Varr[ax3 + 1], u2z = Varr[dx3 + 2] - Varr[ax3 + 2];
        var nqx = u1y * u2z - u1z * u2y, nqy = u1z * u2x - u1x * u2z, nqz = u1x * u2y - u1y * u2x;
        var nlq = Math.sqrt(nqx * nqx + nqy * nqy + nqz * nqz) || 1;
        var isSide = (Math.abs(nqz) / nlq < 0.85 ||
                      nearEd[k0] || nearEd[k1] || nearEd[k2] || nearEd[k3]) ? 1 : 0;
        qs.push(isSide, isSide);
      }
    }
    var nq = qt.length;
    var ch = {
      core: spec.core || [150, 150, 150],
      contStart: contStart, contN: nC,
      key: spec.key, name: spec.name, kindName: spec.kindName || '',
      emoji: spec.emoji || '🐾',
      W: W, H: H, step: step,
      V: Varr, nv: nv / 3,
      qv: new Int32Array(qi),
      qtex: new Uint8Array(qt),
      qrim: new Uint8Array(qr),
      qside: new Uint8Array(qs),
      edcol: vcol,
      rowF: siF ? siF.row : null,
      uv: vuv,
      nq: nq,
      tex: [a.tex_sharp, a.tex_soft],
      imgs: [a.img0, a.img1],
      height: spec.height, width: W / PX, focus: spec.focus, shadowR: spec.shadowR, squish: spec.squish
    };
    return ch;
  }

  /* ---------------------------------------------------------- soft body */
  function SoftBody(ch) {
    this.ch = ch;
    this.nv = ch.nv;
    this.off = new Float32Array(ch.nv * 3);
    this.pos = new Float32Array(ch.nv * 3);
    this.nodes = [];
    this.live = null;
    this.maxAmp = ch.squish || 0.5;
    this.gs = 0; this.gsv = 0;
    this.glx = 0; this.glxv = 0;
    this.gly = 0; this.glyv = 0;
    this.gT = [0, 0, 0];
    this.H = Math.max(0.4, (ch.height || 2) * 0.58);
    this.sync(1, 1);
  }
  SoftBody.prototype.clear = function () {
    this.nodes.length = 0; this.live = null; this.off.fill(0);
    this.gs = this.glx = this.gly = 0; this.gsv = this.glxv = this.glyv = 0;
    this.gT = [0, 0, 0];
    this.sync(1, 1);
  };
  SoftBody.prototype.contact = function (p, disp, radius, bulge) {
    var n = this.live;
    if (!n) {
      n = this.live = { p: [0, 0, 0], v: [0, 0, 0], r: radius, bulge: bulge, amp: 0, av: 0, target: 1, mag: 0, bb: [0, 0, 0, 0, 0, 0] };
      this.nodes.push(n);
    }
    n.p[0] = p[0]; n.p[1] = p[1]; n.p[2] = p[2];
    n.v[0] = disp[0]; n.v[1] = disp[1]; n.v[2] = disp[2];
    n.mag = Math.sqrt(disp[0] * disp[0] + disp[1] * disp[1] + disp[2] * disp[2]);
    n.r = radius; n.bulge = bulge; n.target = 1;
    var ex = radius * 2.5;
    n.bb[0] = p[0] - ex; n.bb[1] = p[1] - ex; n.bb[2] = p[2] - ex;
    n.bb[3] = p[0] + ex; n.bb[4] = p[1] + ex; n.bb[5] = p[2] + ex;
    this.gT[0] = clamp(-disp[1] * 1.25, -0.10, 0.15);
    this.gT[1] = clamp(disp[0] * 0.80, -0.24, 0.24);
    this.gT[2] = clamp(disp[1] * 0.60, -0.20, 0.20);
    return n;
  };
  SoftBody.prototype.release = function () {
    if (this.live) { this.live.target = 0; this.live = null; }
    this.gT[0] = 0; this.gT[1] = 0; this.gT[2] = 0;
  };
  SoftBody.prototype.step = function (dt, P) {
    var nodes = this.nodes, i, n;
    var k = P.k, c = P.c;
    var gk = k * 0.42, gc = c * 0.75;
    this.gsv += (gk * (this.gT[0] - this.gs) - gc * this.gsv) * dt; this.gs += this.gsv * dt;
    this.glxv += (gk * (this.gT[1] - this.glx) - gc * this.glxv) * dt; this.glx += this.glxv * dt;
    this.glyv += (gk * (this.gT[2] - this.gly) - gc * this.glyv) * dt; this.gly += this.glyv * dt;
    this.gs = clamp(this.gs, -0.16, 0.22);
    this.glx = clamp(this.glx, -0.34, 0.34);
    this.gly = clamp(this.gly, -0.30, 0.30);
    for (i = nodes.length - 1; i >= 0; i--) {
      n = nodes[i];
      n.av += (k * (n.target - n.amp) - c * n.av) * dt;
      n.amp += n.av * dt;
      if (n.amp > 1.45) { n.amp = 1.45; if (n.av > 0) n.av *= -0.25; }
      if (n.amp < -0.45) { n.amp = -0.45; if (n.av < 0) n.av *= -0.25; }
      if (n.target === 0 && Math.abs(n.amp) < 0.004 && Math.abs(n.av) < 0.03) nodes.splice(i, 1);
    }
    var V = this.ch.V, off = this.off, nv = this.nv;
    off.fill(0);
    for (var ni = 0; ni < nodes.length; ni++) {
      n = nodes[ni];
      if (Math.abs(n.amp) < 0.002) continue;
      var bb = n.bb, r2 = n.r * n.r, ex2 = (n.r * 2.5) * (n.r * 2.5);
      var vx = n.v[0], vy = n.v[1], vz = n.v[2];
      var bm = n.bulge ? n.bulge * n.mag : 0;
      for (i = 0; i < nv; i++) {
        var x = V[i * 3], y = V[i * 3 + 1], z = V[i * 3 + 2];
        if (x < bb[0] || x > bb[3] || y < bb[1] || y > bb[4] || z < bb[2] || z > bb[5]) continue;
        var dx = x - n.p[0], dy = y - n.p[1], dz = z - n.p[2];
        var d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > ex2) continue;
        var w = Math.exp(-(d2 / r2) * 2.15) * n.amp;
        off[i * 3] += vx * w; off[i * 3 + 1] += vy * w; off[i * 3 + 2] += vz * w;
        if (bm) {
          var dd = Math.sqrt(d2) || 1e-6;
          var ringv = Math.exp(-Math.pow((dd / n.r - 1.30) / 0.52, 2)) * n.amp * bm;
          var inv = ringv / dd;
          off[i * 3] += dx * inv; off[i * 3 + 1] += dy * inv; off[i * 3 + 2] += dz * inv;
        }
      }
    }
    var ma = this.maxAmp;
    for (i = 0; i < nv; i++) {
      var ox = off[i * 3], oy = off[i * 3 + 1], oz = off[i * 3 + 2];
      var l = Math.sqrt(ox * ox + oy * oy + oz * oz);
      if (l > 1e-9) {
        var s = ma * Math.tanh(l / ma) / l;
        off[i * 3] = ox * s; off[i * 3 + 1] = oy * s; off[i * 3 + 2] = oz * s;
      }
    }
    this.sync(1, 1);
  };
  SoftBody.prototype.sync = function (sx, sy) {
    var V = this.ch.V, off = this.off, pos = this.pos, n = this.ch.nv;
    var gs = this.gs, lx = this.glx, ly = this.gly, H = this.H;
    var ky = 1 - gs, kxz = 1 + 0.5 * gs, i;
    for (i = 0; i < n; i++) {
      var x = V[i * 3] + off[i * 3], y = V[i * 3 + 1] + off[i * 3 + 1], z = V[i * 3 + 2] + off[i * 3 + 2];
      var f = y > 0 ? (y < H ? y / H : 1) : 0; f = f * f;
      pos[i * 3] = (x * kxz + lx * f) * sx;
      pos[i * 3 + 1] = (y * ky + ly * f) * sy;
      pos[i * 3 + 2] = (z * kxz) * sx;
    }
  };
  SoftBody.prototype.mapPoint = function (p) {
    var off = this.dispAt(p);
    var x = p[0] + off[0], y = p[1] + off[1], z = p[2] + off[2];
    var f = y > 0 ? (y < this.H ? y / this.H : 1) : 0; f = f * f;
    var kxz = 1 + 0.5 * this.gs;
    return [x * kxz + this.glx * f, y * (1 - this.gs) + this.gly * f, z * kxz];
  };
  SoftBody.prototype.dispAt = function (p) {
    var out = [0, 0, 0], nodes = this.nodes, i, n;
    for (i = 0; i < nodes.length; i++) {
      n = nodes[i];
      if (Math.abs(n.amp) < 0.002) continue;
      var dx = p[0] - n.p[0], dy = p[1] - n.p[1], dz = p[2] - n.p[2];
      var d2 = dx * dx + dy * dy + dz * dz, ex2 = (n.r * 2.5) * (n.r * 2.5);
      if (d2 > ex2) continue;
      var w = Math.exp(-(d2 / (n.r * n.r)) * 2.15) * n.amp;
      out[0] += n.v[0] * w; out[1] += n.v[1] * w; out[2] += n.v[2] * w;
    }
    return out;
  };

  /* ------------------------------------------------- shared render math */
  function lightDir(cam) {
    return nrm([-0.44 * cam.R[0] + 0.58 * cam.U[0] - 0.69 * cam.F[0],
                -0.44 * cam.R[1] + 0.58 * cam.U[1] - 0.69 * cam.F[1],
                -0.44 * cam.R[2] + 0.58 * cam.U[2] - 0.69 * cam.F[2]]);
  }

  /* ------------------------------------------------- software renderer */
  function SWRenderer(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.w = 1; this.h = 1; this.scale = 1;
    this.px = null; this.py = null; this.pz = null;
    this.vn = null;
    this.order = [];
    this.depth = null;
  }
  SWRenderer.prototype.resize = function (w, h, scale) {
    this.w = w; this.h = h; this.scale = scale || 1;
    this.cv.width = Math.max(1, Math.floor(w * this.scale));
    this.cv.height = Math.max(1, Math.floor(h * this.scale));
  };
  SWRenderer.prototype.render = function (ch, sb, cam, imgs, opt) {
    var ctx = this.ctx, s = this.scale;
    var w = this.w * s, h = this.h * s;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.scale(s, s);

    var P = sb.pos, nv = ch.nv;
    if (!this.px || this.px.length < nv) {
      this.px = new Float32Array(nv); this.py = new Float32Array(nv);
    }
    var px = this.px, py = this.py;
    var C = cam.C, R = cam.R, U = cam.U, F = cam.F;
    var fpx = cam.fpx, tx = cam.tx, ty = cam.ty;
    var i, dx, dy, dz, z, x, y;
    var mnx = 1e9, mxx = -1e9, mny = 1e9, mxy = -1e9;
    for (i = 0; i < nv; i++) {
      dx = P[i * 3] - C[0]; dy = P[i * 3 + 1] - C[1]; dz = P[i * 3 + 2] - C[2];
      z = dx * F[0] + dy * F[1] + dz * F[2];
      if (z < 0.08) z = 0.08;
      x = dx * R[0] + dy * R[1] + dz * R[2];
      y = dx * U[0] + dy * U[1] + dz * U[2];
      var sx0 = tx + fpx * x / z, sy0 = ty - fpx * y / z;
      px[i] = sx0; py[i] = sy0;
      if (sx0 < mnx) mnx = sx0; if (sx0 > mxx) mxx = sx0;
      if (sy0 < mny) mny = sy0; if (sy0 > mxy) mxy = sy0;
    }
    var qv = ch.qv, nq = ch.nq;
    var order = this.order;
    order.length = 0;
    if (!this.cn || this.cn.length < nq * 4) {
      this.cn = new Float32Array(nq * 4);
    }
    var cn = this.cn;
    var camx = C[0], camy = C[1], camz = C[2];
    for (i = 0; i < nq; i++) {
      var i4 = i * 4;
      var a = qv[i4] * 3, b = qv[i4 + 1] * 3, c = qv[i4 + 2] * 3, d = qv[i4 + 3] * 3;
      var e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      var e2x = P[d] - P[a], e2y = P[d + 1] - P[a + 1], e2z = P[d + 2] - P[a + 2];
      var sg = ch.qtex[i] === 0 ? -1 : 1;
      var nx = (e1y * e2z - e1z * e2y) * sg, ny = (e1z * e2x - e1x * e2z) * sg, nz = (e1x * e2y - e1y * e2x) * sg;
      cn[i4] = nx; cn[i4 + 1] = ny; cn[i4 + 2] = nz;
      var mx = (P[a] + P[b] + P[c] + P[d]) * 0.25 - camx;
      var my = (P[a + 1] + P[b + 1] + P[c + 1] + P[d + 1]) * 0.25 - camy;
      var mz = (P[a + 2] + P[b + 2] + P[c + 2] + P[d + 2]) * 0.25 - camz;
      if (nx * mx + ny * my + nz * mz >= 0) continue;
      cn[i4 + 3] = mx * F[0] + my * F[1] + mz * F[2];
      order.push(i);
    }
    order.sort(function (A, B) { return cn[B * 4 + 3] - cn[A * 4 + 3]; });

    var flatView = Math.abs(Math.sin(cam.yaw)) < 0.35;
    /* 실루엣 받침: 정면·뒷면에서는 실루엣을 채우고,
       어떤 각도에서도 윤곽에 잉크 선을 깐다(90°에서 앞뒷면이 만나는 이음새가
       흰 점으로 뜨거나 배경색이 비치는 것을 막는다) */
    if (ch.contN > 2) {
      ctx.setTransform(s, 0, 0, s, 0, 0);
      ctx.beginPath();
      var cc0 = ch.contStart;
      ctx.moveTo(px[cc0], py[cc0]);
      for (i = 1; i < ch.contN; i++) ctx.lineTo(px[cc0 + i], py[cc0 + i]);
      ctx.closePath();
      ctx.fillStyle = rgb(ch.core);
      ctx.fill();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = rgb(ch.core);
      ctx.stroke();
    }

    var BS_CORECSS = rgb(ch.core);
    var useBacking = Math.abs(Math.sin(cam.yaw)) > 0.42;
    var imgS = imgs[0], imgB = imgs[1];
    var imW = [imgS.width, imgB.width], imH = [imgS.height, imgB.height];
    var uv = ch.uv, qtex = ch.qtex, qside = ch.qside, edcol = ch.edcol;
    var Ld = lightDir(cam);
    var uw = [ch.W, ch.W * 0.5], uh = [ch.H, ch.H * 0.5];
    for (var oi = 0; oi < order.length; oi++) {
      var qi = order[oi], qi4 = qi * 4;
      var v0i = qv[qi4], v1i = qv[qi4 + 1], v2i = qv[qi4 + 2], v3i = qv[qi4 + 3];
      var X0 = px[v0i], Y0 = py[v0i], X1 = px[v1i], Y1 = py[v1i];
      var X2 = px[v2i], Y2 = py[v2i], X3 = px[v3i], Y3 = py[v3i];
      if ((X0 < 0 && X1 < 0 && X2 < 0 && X3 < 0) || (X0 > w && X1 > w && X2 > w && X3 > w)) continue;
      if ((Y0 < 0 && Y1 < 0 && Y2 < 0 && Y3 < 0) || (Y0 > h && Y1 > h && Y2 > h && Y3 > h)) continue;
      var tno = qtex[qi];
      /* 화면에서 거의 한 줄로 뭉개지는(옆에서 본) 쿼드는 그리지 않는다:
         텍스처가 무한대로 늘어나 흰 점·줄무늬로 뜨기 때문 */
      var e1x = X1 - X0, e1y = Y1 - Y0, e2x = X3 - X0, e2y = Y3 - Y0;
      if (Math.abs(e1x * e2y - e1y * e2x) < 0.32) continue;
      var ecx = (X0 + X1 + X2 + X3) * 0.25, ecy = (Y0 + Y1 + Y2 + Y3) * 0.25;
      var elx = X1 - X0, ely = Y1 - Y0, el2x = X3 - X0, el2y = Y3 - Y0;
      var el = (Math.sqrt(elx * elx + ely * ely) + Math.sqrt(el2x * el2x + el2y * el2y)) * 0.5;
      var kk = 1 + 1.55 / (el > 4 ? el : 4);
      var isSide = qside[qi] ? 1 : 0;
      var sc = tno === 0 ? 1 : 0.5;
      var Ax = uv[v0i * 2] * sc, Ay = uv[v0i * 2 + 1] * sc;
      var Bx = uv[v1i * 2] * sc, By = uv[v1i * 2 + 1] * sc;
      var Dx = uv[v3i * 2] * sc, Dy = uv[v3i * 2 + 1] * sc;
      var ux = Bx - Ax, uy = By - Ay, vx = Dx - Ax, vy = Dy - Ay;
      var det = ux * vy - uy * vx;
      if (det > -1e-6 && det < 1e-6) continue;
      var pxx = X1 - X0, pxy = Y1 - Y0, qxx = X3 - X0, qxy = Y3 - Y0;
      var ma = (pxx * vy - qxx * uy) / det, mc = (pxy * vy - qxy * uy) / det;
      var mb = (-pxx * vx + qxx * ux) / det, mdd = (-pxy * vx + qxy * ux) / det;
      var me = X0 - ma * Ax - mb * Ay, mf = Y0 - mc * Ax - mdd * Ay;
      ctx.setTransform(s, 0, 0, s, 0, 0);
      ctx.beginPath();
      ctx.moveTo(ecx + (X0 - ecx) * kk, ecy + (Y0 - ecy) * kk);
      ctx.lineTo(ecx + (X1 - ecx) * kk, ecy + (Y1 - ecy) * kk);
      ctx.lineTo(ecx + (X2 - ecx) * kk, ecy + (Y2 - ecy) * kk);
      ctx.lineTo(ecx + (X3 - ecx) * kk, ecy + (Y3 - ecy) * kk);
      ctx.closePath();
      ctx.save();
      ctx.clip();
      ctx.setTransform(s * ma, s * mc, s * mb, s * mdd, s * me, s * mf);
      ctx.drawImage(tno === 0 ? imgS : imgB, 0, 0);
      /* 옆면(둥근 테)은 잉크가 세로로 늘어나 검게 보인다 → 그 부위 몸색을 덮어 지운다 */
      if (isSide && !flatView) {
        var e0 = v0i * 3, e1 = v1i * 3, e2 = v2i * 3, e3 = v3i * 3;
        var qnx = cn[qi4], qny = cn[qi4 + 1], qnz2 = cn[qi4 + 2];
        var qnl = Math.sqrt(qnx * qnx + qny * qny + qnz2 * qnz2) || 1;
        var lamq = (qnx * Ld[0] + qny * Ld[1] + qnz2 * Ld[2]) / qnl;
        var tq = 0.5 + 0.62 * lamq; if (tq < 0) tq = 0; else if (tq > 1) tq = 1;
        var shq = 0.74 + 0.44 * tq;
        ctx.globalAlpha = 0.85;
        ctx.globalCompositeOperation = 'lighten';
        ctx.setTransform(s, 0, 0, s, 0, 0);
        ctx.beginPath();
        ctx.moveTo(ecx + (X0 - ecx) * kk, ecy + (Y0 - ecy) * kk);
        ctx.lineTo(ecx + (X1 - ecx) * kk, ecy + (Y1 - ecy) * kk);
        ctx.lineTo(ecx + (X2 - ecx) * kk, ecy + (Y2 - ecy) * kk);
        ctx.lineTo(ecx + (X3 - ecx) * kk, ecy + (Y3 - ecy) * kk);
        ctx.closePath();
        ctx.fillStyle = rgb([(edcol[e0] + edcol[e1] + edcol[e2] + edcol[e3]) * 0.25 * shq,
                             (edcol[e0 + 1] + edcol[e1 + 1] + edcol[e2 + 1] + edcol[e3 + 1]) * 0.25 * shq,
                             (edcol[e0 + 2] + edcol[e1 + 2] + edcol[e2 + 2] + edcol[e3 + 2]) * 0.25 * shq]);
        ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }
    /* 부드러운 조명: 이미 그려진 캐릭터 위에만(source-atop) 하이라이트+음영 */
    if (mxx > mnx && mxy > mny) {
      var gcx = (mnx + mxx) * 0.5, gcy = (mny + mxy) * 0.5;
      var gx = (mxx - mnx) * 0.5, gyy = (mxy - mny) * 0.5;
      var R0 = Math.max(gx, gyy) * 1.18 + 4;
      ctx.setTransform(s, 0, 0, s, 0, 0);
      ctx.globalCompositeOperation = 'source-atop';
      var lg = ctx.createRadialGradient(gcx - gx * 0.44, gcy - gyy * 0.50, R0 * 0.04,
                                        gcx - gx * 0.18, gcy - gyy * 0.20, R0);
      lg.addColorStop(0.00, 'rgba(255,255,255,0.12)');
      lg.addColorStop(0.28, 'rgba(255,255,255,0.03)');
      lg.addColorStop(0.52, 'rgba(255,255,255,0.00)');
      lg.addColorStop(0.78, 'rgba(14,20,30,0.07)');
      lg.addColorStop(1.00, 'rgba(10,16,26,0.22)');
      ctx.fillStyle = lg;
      ctx.fillRect(mnx - 6, mny - 6, (mxx - mnx) + 12, (mxy - mny) + 12);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };

  /* ------------------------------------------------------ three renderer */
  function GLRenderer(canvas) {
    this.cv = canvas; this.ok = false; this.w = 1; this.h = 1;
    this.THREE = window.THREE;
    this.texObjs = {};
    if (!this.THREE) return;
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true });
      this.renderer.setClearAlpha(0);
      this.renderer.setClearColor(0x000000, 0);
      this.scene = new THREE.Scene();
      this.cam = new THREE.PerspectiveCamera(34, 1, 0.1, 200);
      this.ok = true;
    } catch (e) { this.ok = false; }
  }
  GLRenderer.prototype.resize = function (w, h, scale, cam) {
    this.w = w; this.h = h;
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setSize(w, h, false);
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
    var oy = (0.5 - cam.cy) * h;
    this.cam.setViewOffset(w, h, 0, oy, w, h);
  };
  GLRenderer.prototype.tex = function (key, img) {
    var T = THREE;
    var t = this.texObjs[key];
    if (t) return t;
    t = new T.Texture(img);
    t.flipY = false;
    t.minFilter = T.LinearFilter;
    t.magFilter = T.LinearFilter;
    t.generateMipmaps = false;
    t.wrapS = t.wrapT = T.ClampToEdgeWrapping;
    t.needsUpdate = true;
    this.texObjs[key] = t;
    return t;
  };
  GLRenderer.prototype.setChar = function (ch, imgs) {
    if (!this.ok) return;
    var T = THREE;
    for (var kk in this.texObjs) { this.texObjs[kk].dispose(); }
    this.texObjs = {};
    if (this.grp) {
      this.scene.remove(this.grp);
      this.grp.traverse(function (o) { if (o.geometry) o.geometry.dispose(); });
    }
    this.grp = new T.Group();
    this.scene.add(this.grp);
    var nv = ch.nv, nq = ch.nq, qv = ch.qv, qtex = ch.qtex;
    var pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3);
    var uv = new Float32Array(nv * 2);
    var uvsrc = ch.uv;
    for (var q2 = 0; q2 < nv * 2; q2++) uv[q2] = uvsrc[q2] / (q2 % 2 === 0 ? ch.W : ch.H);
    var meshes = [];
    /* 림 잉크 받침 메시 (불투명) */
    var rimIdx = [];
    for (var ri = 0; ri < nq; ri++) {
      if (!ch.qrim[ri]) continue;
      var ra = qv[ri * 4], rb = qv[ri * 4 + 1], rc = qv[ri * 4 + 2], rd = qv[ri * 4 + 3];
      rimIdx.push(ra, rb, rc, ra, rc, rd);
    }
    if (rimIdx.length) {
      var rg = new T.BufferGeometry();
      rg.setAttribute('position', new T.BufferAttribute(pos, 3).setUsage(T.DynamicDrawUsage));
      rg.setIndex(rimIdx);
      var rm = new T.Mesh(rg, new T.MeshBasicMaterial({
        color: ((ch.core[0] << 16) | (ch.core[1] << 8) | ch.core[2]), side: T.DoubleSide, polygonOffset: true,
        polygonOffsetFactor: 2, polygonOffsetUnits: 2
      }));
      rm.frustumCulled = false;
      rm.renderOrder = 0;
      this.grp.add(rm);
      this.rimMesh = rm;
    }
    for (var face = 0; face < 2; face++) {
      var idx = [];
      for (var i = 0; i < nq; i++) {
        if (qtex[i] !== face) continue;
        var a = qv[i * 4], b = qv[i * 4 + 1], c = qv[i * 4 + 2], d = qv[i * 4 + 3];
        idx.push(a, b, c, a, c, d);
      }
      var g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(pos, 3).setUsage(T.DynamicDrawUsage));
      g.setAttribute('color', new T.BufferAttribute(col, 3).setUsage(T.DynamicDrawUsage));
      g.setAttribute('uv', new T.BufferAttribute(uv, 2));
      g.setIndex(idx);
      var mat = new T.MeshBasicMaterial({
        map: this.tex('t' + face, imgs[face]), vertexColors: true, side: T.DoubleSide,
        alphaTest: 0.35, transparent: false
      });
      var m = new T.Mesh(g, mat);
      m.frustumCulled = false;
      m.renderOrder = face === 0 ? 2 : 1;
      this.grp.add(m);
      meshes.push(m);
    }
    this.meshes = meshes;
    this._pos = pos; this._nor = nor; this._col = col;
    this.ch = ch;
  };
  GLRenderer.prototype.render = function (ch, sb, cam, imgs, opt) {
    if (!this.ok || !this.meshes) return;
    var T = THREE, i, j;
    this.cam.position.set(cam.C[0], cam.C[1], cam.C[2]);
    this.cam.up.set(0, 1, 0);
    this.cam.lookAt(cam.target[0], cam.target[1], cam.target[2]);
    var pos = this._pos, nor = this._nor, col = this._col;
    var P = sb.pos, nv = ch.nv, qv = ch.qv, nq = ch.nq;
    for (i = 0; i < nv; i++) {
      pos[i * 3] = P[i * 3]; pos[i * 3 + 1] = P[i * 3 + 1]; pos[i * 3 + 2] = P[i * 3 + 2];
    }
    for (i = 0; i < nv * 3; i++) nor[i] = 0;
    for (i = 0; i < nq; i++) {
      var a = qv[i * 4] * 3, b = qv[i * 4 + 1] * 3, d = qv[i * 4 + 3] * 3;
      var e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      var e2x = P[d] - P[a], e2y = P[d + 1] - P[a + 1], e2z = P[d + 2] - P[a + 2];
      var sgn = ch.qtex[i] === 0 ? -1 : 1;
      var nx = (e1y * e2z - e1z * e2y) * sgn, ny = (e1z * e2x - e1x * e2z) * sgn, nz = (e1x * e2y - e1y * e2x) * sgn;
      var c = qv[i * 4 + 2] * 3;
      nor[a] += nx; nor[a + 1] += ny; nor[a + 2] += nz;
      nor[b] += nx; nor[b + 1] += ny; nor[b + 2] += nz;
      nor[c] += nx; nor[c + 1] += ny; nor[c + 2] += nz;
      nor[d] += nx; nor[d + 1] += ny; nor[d + 2] += nz;
    }
    var L = lightDir(cam);
    for (i = 0; i < nv; i++) {
      var l = Math.sqrt(nor[i * 3] * nor[i * 3] + nor[i * 3 + 1] * nor[i * 3 + 1] + nor[i * 3 + 2] * nor[i * 3 + 2]) || 1;
      var lam = (nor[i * 3] * L[0] + nor[i * 3 + 1] * L[1] + nor[i * 3 + 2] * L[2]) / l;
      var t01 = 0.5 + 0.62 * lam;
      if (t01 < 0) t01 = 0; else if (t01 > 1) t01 = 1;
      var sh = 0.50 + 0.86 * t01;
      col[i * 3] = sh; col[i * 3 + 1] = sh; col[i * 3 + 2] = sh * 1.01;
    }
    for (i = 0; i < this.meshes.length; i++) {
      var g = this.meshes[i].geometry;
      g.attributes.position.needsUpdate = true;
      g.attributes.color.needsUpdate = true;
    }
    if (this.rimMesh) {
      this.rimMesh.geometry.attributes.position.needsUpdate = true;
      this.rimMesh.visible = Math.abs(Math.sin(cam.yaw)) > 0.42;
    }
    this.renderer.render(this.scene, this.cam);
  };

  /* ------------------------------------------------------- ray triangle */
  function hitTest(ch, sb, cam, sx, sy) {
    var r = cam.ray(sx, sy), o = r.o, dir = r.d;
    var P = sb.pos, qv = ch.qv;
    var bestT = 1e9, bestQ = -1, i;
    function tri(ia, ib, ic) {
      var a = ia * 3, b = ib * 3, c = ic * 3;
      var e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      var e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
      var pxx = dir[1] * e2z - dir[2] * e2y, pyy = dir[2] * e2x - dir[0] * e2z, pzz = dir[0] * e2y - dir[1] * e2x;
      var det = e1x * pxx + e1y * pyy + e1z * pzz;
      if (det > -1e-9 && det < 1e-9) return;
      var inv = 1 / det;
      var tx = o[0] - P[a], ty = o[1] - P[a + 1], tz = o[2] - P[a + 2];
      var u = (tx * pxx + ty * pyy + tz * pzz) * inv;
      if (u < 0 || u > 1) return;
      var qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      var v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv;
      if (v < 0 || u + v > 1) return;
      var t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t > 0.05 && t < bestT) { bestT = t; bestQ = i; }
    }
    for (i = 0; i < ch.nq; i++) {
      var a0 = qv[i * 4], a1 = qv[i * 4 + 1], a2 = qv[i * 4 + 2], a3 = qv[i * 4 + 3];
      tri(a0, a1, a2); tri(a0, a2, a3);
    }
    if (bestQ < 0) return null;
    var i0 = qv[bestQ * 4] * 3, i1 = qv[bestQ * 4 + 1] * 3, i3 = qv[bestQ * 4 + 3] * 3;
    var n = nrm(cross([P[i1] - P[i0], P[i1 + 1] - P[i0 + 1], P[i1 + 2] - P[i0 + 2]],
                      [P[i3] - P[i0], P[i3 + 1] - P[i0 + 1], P[i3 + 2] - P[i0 + 2]]));
    var pt = [o[0] + dir[0] * bestT, o[1] + dir[1] * bestT, o[2] + dir[2] * bestT];
    var cen = [(P[i0] + P[i1] + P[i3]) / 3, (P[i0 + 1] + P[i1 + 1] + P[i3 + 1]) / 3, (P[i0 + 2] + P[i1 + 2] + P[i3 + 2]) / 3];
    if (dot(n, sub(pt, cen)) < 0) n = [-n[0], -n[1], -n[2]];
    return { t: bestT, point: pt, normal: n, quad: bestQ, ray: r, tex: ch.qtex[bestQ] };
  }

  /* ------------------------------------------------------------ assets */
  function loadAssets(defs, cb) {
    var keys = Object.keys(defs), out = {};
    var pending = 0, done = false;
    function finish() { if (!done && pending === 0) { done = true; cb(out); } }
    keys.forEach(function (k) {
      var d = defs[k];
      out[k] = { w: d.w, h: d.h, step: d.step, gw: d.gw, gh: d.gh, hmax: d.hmax, hdata: null, contour: d.contour, core: d.core };
      pending += 3;
      var imgs = [d.tex_sharp, d.tex_soft, d.tex_h];
      imgs.forEach(function (src, idx) {
        var im = new Image();
        im.onload = function () {
          if (idx === 2) {
            var c = document.createElement('canvas');
            c.width = im.width; c.height = im.height;
            var cx = c.getContext('2d');
            cx.drawImage(im, 0, 0);
            var dat = cx.getImageData(0, 0, im.width, im.height).data;
            var arr = new Uint8Array(im.width * im.height);
            for (var p = 0; p < arr.length; p++) arr[p] = dat[p * 4];
            out[k].hdata = arr;
            out[k].gw = im.width; out[k].gh = im.height;
          }
          out[k]['img' + idx] = im;
          pending--; finish();
        };
        im.onerror = function () { pending--; finish(); };
        im.src = src;
      });
    });
    if (!keys.length) cb(out);
  }

  return {
    Camera: Camera, SoftBody: SoftBody, buildChar: buildChar, loadAssets: loadAssets,
    SWRenderer: SWRenderer, GLRenderer: GLRenderer, hitTest: hitTest,
    clamp: clamp, lerp: lerp, smooth: smoothstep, mix3: mix3, rgb: rgb, nrm: nrm,
    cross: cross, dot: dot, sub: sub, add: add, mul: mul
  };
})();
