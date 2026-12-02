
(function () {
  'use strict';

  /* ============================================================
   * 工具函数
   * ============================================================ */
  var clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };
  var TAU = Math.PI * 2;
  var $ = function (id) { return document.getElementById(id); };

  function hslToRgb(h, s, l) {
    h = ((h % 1) + 1) % 1;
    var a = s * Math.min(l, 1 - l);
    var f = function (n) {
      var k = (n + h * 12) % 12;
      return l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
    };
    return [f(0), f(8), f(4)];
  }
  function midiToFreq(m) { return 432 * Math.pow(2, (m - 69) / 12); }

  var toastEl = $('toast'), toastTimer = 0;
  function toast(html, ms) {
    toastEl.innerHTML = html;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, ms || 4200);
  }

  /* ============================================================
   * 克拉尼图形：模型参数
   * ============================================================ */
  var ZEROS = [
    [2.4048, 5.5201, 8.6537, 11.7915, 14.9309],
    [3.8317, 7.0156, 10.1735, 13.3237, 16.4706],
    [5.1356, 8.4172, 11.6198, 14.7960, 17.9598],
    [6.3802, 9.7610, 13.0152, 16.2235, 19.4094],
    [7.5883, 11.0647, 14.3725, 17.6160, 20.8269],
    [8.7715, 12.3386, 15.7002, 18.9801, 22.2178]
  ];
  /* 30 个模态：按 n 由低到高、m 由低到高排列；索引 8 正好是 (m2,n2) */
  var MODES = [];
  (function () {
    for (var nn = 1; nn <= 5; nn++) {
      for (var mm = 0; mm <= 5; mm++) MODES.push({ m: mm, n: nn, z: ZEROS[mm][nn - 1] });
    }
  })();
  /* 频率 → 连续模态位置：345Hz = 8.0（即 m2 n2），0Hz → 0，∞ → 末端 */
  var LOG_LO = Math.log10(21), LOG_SPAN = Math.log10(540001) - LOG_LO;
  function freqToModePos(f) {
    if (!(f > 0)) return 0;
    var t = clamp((Math.log10(f + 1) - LOG_LO) / LOG_SPAN, 0, 1);
    return t * (MODES.length - 1);
  }
  function hueForFreq(f) {
    if (!(f > 0)) return state.themeHue;
    var l = Math.log2(f / 345);
    if (!isFinite(l)) l = 0;
    return state.themeHue - clamp(l, -3.5, 3.5) * 0.05;
  }

  /* ============================================================
   * 粒子系统
   * ============================================================ */
  var R_WORLD = 7.5;
  var isMobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent) ||
                 Math.min(window.screen.width, window.screen.height) < 560;
  var COUNT = isMobile ? 42000 : 82000;
  var LUT_N = 1024;

  var posArr = new Float32Array(COUNT * 3);
  var seedArr = new Float32Array(COUNT);
  var prevArr = new Float32Array(COUNT);
  var curArr = new Float32Array(COUNT);
  var scratch = new Float32Array(COUNT);
  var lutIdx = new Float32Array(COUNT);
  var cosM = [];
  var scratchA = new Float32Array(COUNT);
  var scratchB = new Float32Array(COUNT);
  var lutCache = {};

  (function buildPoints() {
    for (var m = 0; m < 6; m++) cosM.push(new Float32Array(COUNT));
    for (var i = 0; i < COUNT; i++) {
      var r = Math.sqrt(Math.random());          // 圆盘内均匀分布
      var th = Math.random() * TAU;
      posArr[i * 3] = Math.cos(th) * r * R_WORLD;
      posArr[i * 3 + 1] = 0;
      posArr[i * 3 + 2] = Math.sin(th) * r * R_WORLD;
      seedArr[i] = Math.random();
      lutIdx[i] = r * (LUT_N - 1);
      cosM[0][i] = 1;
      for (var k = 1; k < 6; k++) cosM[k][i] = Math.cos(k * th);
    }
  })();

  function besselJ(m, x) {
    if (x < 0) x = -x;
    var half = x * 0.5, term = 1, k;
    for (k = 1; k <= m; k++) term *= half / k;
    var sum = term;
    var factor = -half * half;
    for (k = 1; k <= 90; k++) {
      term *= factor / (k * (k + m));
      sum += term;
      if (Math.abs(term) < 1e-14) break;
    }
    return sum;
  }

  function getLut(m, z) {
    var key = m + ':' + z.toFixed(5);
    var arr = lutCache[key];
    if (arr) return arr;
    arr = new Float32Array(LUT_N);
    for (var i = 0; i < LUT_N; i++) arr[i] = besselJ(m, z * (i / (LUT_N - 1)));
    lutCache[key] = arr;
    return arr;
  }

  /* 计算单个模态的振幅场 */
  function computeMode(m, z, out) {
    var L = getLut(m, z);
    var cm = cosM[m];
    for (var i = 0; i < COUNT; i++) {
      var fi = lutIdx[i];
      var i0 = fi | 0;
      var fr = fi - i0;
      var j = L[i0] + (L[i0 + 1] - L[i0]) * fr;
      out[i] = Math.abs(j * cm[i]);
    }
  }

  /* ============================================================
   * WebGL 初始化
   * ============================================================ */
  var canvas = $('stage');
  var GL_OPTS = { alpha: false, antialias: true, depth: false, stencil: false, powerPreference: 'high-performance' };
  var gl = canvas.getContext('webgl2', GL_OPTS) || canvas.getContext('webgl', GL_OPTS) || canvas.getContext('experimental-webgl', GL_OPTS);
  var GL_OK = !!gl;

  function fatal(msg) {
    var d = document.createElement('div');
    d.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;background:#05070a;color:#dfeef2;font-size:14px;line-height:1.9;text-align:center;cursor:pointer';
    d.innerHTML = msg + '<div style="margin-top:18px;font-size:12px;opacity:.6">轻触任意处继续使用其他功能</div>';
    d.addEventListener('pointerdown', function () { try { d.parentNode.removeChild(d); } catch (e) {} });
    document.body.appendChild(d);
  }
  /* 没有 WebGL 时给一个空壳 GL：画面不渲染，但音频/音游/曲库等其余功能照常可用 */
  function makeGLStub() {
    var cache = {};
    return new Proxy({}, {
      get: function (t, k) {
        if (k === 'canvas') return canvas;
        if (!cache[k]) cache[k] = function () { return {}; };
        return cache[k];
      }
    });
  }
  if (!gl) {
    gl = makeGLStub();
    fatal('当前浏览器无法创建 WebGL（图形渲染）上下文，音流画面无法显示。<br>其他功能仍可使用；建议用手机 Chrome / Safari 打开。');
  }

  var VS = [
    'precision highp float;',
    'attribute vec3 aPos;',
    'attribute float aPrev;',
    'attribute float aCur;',
    'attribute float aSeed;',
    'uniform mat4 uProj;',
    'uniform mat4 uView;',
    'uniform float uMix;',
    'uniform float uSharp;',
    'uniform float uPx;',
    'uniform float uDpr;',
    'uniform float uPulse;',
    'uniform float uGain;',
    'uniform float uR;',
    'uniform float uTime;',
    'uniform float uWave;',
    'uniform float uDbg;',
    'uniform float uWaveAmp;',
    'uniform vec3 uColor;',
    'uniform vec4 uChordA;',
    'uniform vec4 uChordB;',
    'uniform vec4 uChordC;',
    'uniform float uOnset;',
    'uniform float uOnsetAmp;',
    'uniform vec3 uChordCol;',
    'uniform float uSides;',
    'uniform float uPoly;',
    'uniform float uMusic;',
    'uniform float uBright;',
    'varying vec3 vColor;',
    'void main(){',
    '  float ang = atan(aPos.z, aPos.x);',
    '  float pcIdx = floor((ang / 6.2831853 + 0.5) * 12.0);',
    '  float m0 = mod(pcIdx, 12.0);',
    '  float cm = 0.0;',
    '  if (abs(m0 - 0.0) < 0.5) cm = uChordA.x;',
    '  else if (abs(m0 - 1.0) < 0.5) cm = uChordA.y;',
    '  else if (abs(m0 - 2.0) < 0.5) cm = uChordA.z;',
    '  else if (abs(m0 - 3.0) < 0.5) cm = uChordA.w;',
    '  else if (abs(m0 - 4.0) < 0.5) cm = uChordB.x;',
    '  else if (abs(m0 - 5.0) < 0.5) cm = uChordB.y;',
    '  else if (abs(m0 - 6.0) < 0.5) cm = uChordB.z;',
    '  else if (abs(m0 - 7.0) < 0.5) cm = uChordB.w;',
    '  else if (abs(m0 - 8.0) < 0.5) cm = uChordC.x;',
    '  else if (abs(m0 - 9.0) < 0.5) cm = uChordC.y;',
    '  else if (abs(m0 - 10.0) < 0.5) cm = uChordC.z;',
    '  else cm = uChordC.w;',
    '  float since = uOnset - aSeed * 0.20;',
    '  float ow = 0.0;',
    '  if (since > -0.05 && since < 1.2) ow = exp(-max(0.0, since) * 5.0) * uOnsetAmp;',
    '  float r = length(aPos.xz) / uR;',
    '  float fly = (0.035 + 0.085 * aSeed) * mix(1.0, 0.38, uMusic);',
    '  float angF = atan(aPos.z, aPos.x);',
    '  float tang = sin(uTime * 0.40 + r * 1.6) * 0.12 * uMusic;',
    '  float breath = sin(uTime * 0.68 + r * 2.1) * 0.045 * uMusic;',
    '  float flowPhase = uTime * 0.28 + r * 1.7 + aSeed * 0.7;',
    '  float fx = sin(flowPhase) * fly - sin(angF) * (tang + breath);',
    '  float fz = cos(flowPhase) * fly + cos(angF) * (tang + breath);',
    '  float fy = sin(uTime * 0.45 + r * 2.2 + aSeed * 0.4) * fly * 0.15;',
    '  float prowav = 1.0;',
    '  if (uPoly > 0.5) {',
    '    float pm = 0.5 + 0.5 * cos(ang * uSides);',
    '    prowav = 0.74 + 0.26 * pm;',
    '  }',
    '  vec3 fp = aPos * vec3(prowav, 1.0, prowav) + vec3(fx, fy, fz);',
    '  vec4 mv = uView * vec4(fp, 1.0);',
    '  gl_Position = uProj * mv;',
    '  float fl = 0.5 + 0.5 * sin(uTime * (0.75 + aSeed * 0.55) + aSeed * 6.2831);',
    '  float blink = 0.5 + 0.5 * sin(uTime * 0.48 + r * 2.1 + aSeed * 0.9);',
    '  float sizeLayer = 0.78 + 0.32 * (0.5 + 0.5 * sin(aSeed * 6.2831 + r * 1.4));',
    '  gl_PointSize = clamp(uPx * uDpr * (22.0 / max(8.0, -mv.z)), 1.0, 22.0) * sizeLayer * (0.93 + 0.10 * blink);',
    '  if (uDbg > 2.5 && uDbg < 3.5) {',
    '    gl_Position = vec4(aPos.x * 0.1, aPos.z * 0.1, 0.0, 1.0);',
    '    gl_PointSize = 12.0;',
    '  } else if (uDbg > 3.5 && uDbg < 4.5) {',
    '    gl_PointSize = 8.0;',
    '  }',
    '  float val = mix(aPrev, aCur, uMix);',
    '  float glow = exp(-val * uSharp);',
    '  glow = pow(glow, 1.12);',
    '  float edge = 1.0 - smoothstep(0.94, 1.0, r);',
    '  float field = 0.97 + 0.03 * sin(r * 6.0 - uTime * 0.32 + aSeed * 0.45);',
    '  float b = glow * uPulse * edge * field * (0.92 + aSeed * 0.18) * uGain * uBright;',
    '  float pulseSync = mix(0.985 + 0.025 * blink, 0.99 + 0.08 * ow, uMusic);',
    '  b *= pulseSync;',
    '  float wr = uWave * 1.25;',
    '  float wq = (r - wr) * 6.2;',
    '  float ring = exp(-wq * wq) * uWaveAmp;',
    '  b += ring * edge * 0.42;',
    '  b = min(b, 1.25);',
    '  if (uDbg > 2.5) {',
    '    vColor = vec3(0.0, 1.0, 1.0);',
    '  } else {',
    '    vColor = uColor * b;',
    '  }',
    '}'
  ].join('\n');

  var FS = [
    'precision mediump float;',
    'varying vec3 vColor;',
    'void main(){',
    '  vec2 p = gl_PointCoord - 0.5;',
    '  float d = length(p) * 2.0;',
    '  float a = max(0.0, 1.0 - d);',
    '  a = a * a;',
    '  gl_FragColor = vec4(vColor * a, 1.0);',
    '}'
  ].join('\n');

  function compile(type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error('Shader: ' + gl.getShaderInfoLog(sh));
    }
    return sh;
  }

  var prog, U = {}, A = {};
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (e) {
    GL_OK = false;
    gl = makeGLStub();
    prog = null;
    fatal('着色器创建失败：' + e.message + '<br>音流画面无法显示，其他功能仍可使用。');
  }
  gl.useProgram(prog);

  ['aPos', 'aPrev', 'aCur', 'aSeed'].forEach(function (n) {
    A[n] = gl.getAttribLocation(prog, n);
  });
  ['uProj', 'uView', 'uMix', 'uSharp', 'uPx', 'uDpr', 'uPulse', 'uGain', 'uR', 'uTime', 'uWave', 'uWaveAmp', 'uDbg', 'uColor', 'uChordA', 'uChordB', 'uChordC', 'uOnset', 'uOnsetAmp', 'uChordCol', 'uSides', 'uPoly', 'uMusic', 'uBright'].forEach(function (n) {
    U[n] = gl.getUniformLocation(prog, n);
  });

  /* ---- 音符事件总线：让每颗粒子"听懂"和弦与起音 ---- */
  var NOTE = { chroma: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], onsetT: -99, amp: 0, music: 0, lastT: 0 };
  window.__czNotes = function (midi, vel, delay) {
    try {
      var pc = ((Math.round(midi) % 12) + 12) % 12;
      var v = Math.max(0.15, Math.min(1, vel || 0.6));
      NOTE.chroma[pc] = Math.min(1.3, NOTE.chroma[pc] + v * 0.8);
      var now = performance.now() / 1000;
      NOTE.onsetT = now + Math.min(0.35, Math.max(0, delay || 0));
      NOTE.amp = Math.max(NOTE.amp * 0.5, v);
    } catch (e) {}
  };
  function hsl2rgb(h, sat, li) {
    h = ((h % 1) + 1) % 1;
    var c = (1 - Math.abs(2 * li - 1)) * sat, x = c * (1 - Math.abs((h * 6) % 2 - 1)), m = li - c / 2;
    var r = 0, g = 0, b = 0;
    if (h < 1 / 6) { r = c; g = x; } else if (h < 2 / 6) { r = x; g = c; }
    else if (h < 3 / 6) { g = c; b = x; } else if (h < 4 / 6) { g = x; b = c; }
    else if (h < 5 / 6) { r = x; b = c; } else { r = c; b = x; }
    return [r + m, g + m, b + m];
  }

  /* ---- 四季渐变背景 ---- */
  var bgProg = null, bgU = {}, bgA = -1, bgBuf = null;
  (function initBg() {
    var bvs = [
      'attribute vec2 aClip;',
      'varying vec2 vUv;',
      'void main(){ vUv = aClip * 0.5 + 0.5; gl_Position = vec4(aClip, 0.0, 1.0); }'
    ].join('\n');
    var bfs = [
      'precision mediump float;',
      'varying vec2 vUv;',
      'uniform vec3 uBgA;',
      'uniform vec3 uBgB;',
      'uniform float uBgT;',
      'uniform float uBgAspect;',
      'uniform float uMode;',
      'uniform sampler2D uBgTex;',
      'void main(){',
      '  vec3 col;',
      '  if (uMode > 0.5) {',
      '    col = texture2D(uBgTex, vUv).rgb;',
      '    col *= 0.72;',
      '  } else {',
      '    vec2 p = vUv - vec2(0.5, 0.5);',
      '    p.x *= uBgAspect;',
      '    float d = length(p);',
      '    float fall = exp(-d * d * 2.0);',
      '    col = mix(uBgB, uBgA, fall);',
      '    col *= 0.92 + 0.08 * fall;',
      '  }',
      '  float n = fract(sin(dot(vUv * 1024.0, vec2(12.9898, 78.233)) + uBgT) * 43758.5453);',
      '  col += (n - 0.5) * 0.014;',
      '  gl_FragColor = vec4(col, 1.0);',
      '}'
    ].join('\n');
    try {
      bgProg = gl.createProgram();
      gl.attachShader(bgProg, compile(gl.VERTEX_SHADER, bvs));
      gl.attachShader(bgProg, compile(gl.FRAGMENT_SHADER, bfs));
      gl.linkProgram(bgProg);
      if (!gl.getProgramParameter(bgProg, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(bgProg));
      bgA = gl.getAttribLocation(bgProg, 'aClip');
      ['uBgA', 'uBgB', 'uBgT', 'uBgAspect', 'uMode', 'uBgTex'].forEach(function (n) { bgU[n] = gl.getUniformLocation(bgProg, n); });
      bgBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, bgBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    } catch (e) {
      bgProg = null;
    }
  })();
  var bgTex = null;
  function setBgImage(img) {
    if (!gl) return;
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (bgTex) { try { gl.deleteTexture(bgTex); } catch (e) {} }
    bgTex = tex;
  }
  function drawBackground(col, tt, aspect) {
    if (!bgProg || state.bgMode === 'black') return;
    gl.useProgram(bgProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, bgBuf);
    gl.enableVertexAttribArray(bgA);
    gl.vertexAttribPointer(bgA, 2, gl.FLOAT, false, 0, 0);
    var imageMode = state.bgMode === 'image' && bgTex;
    gl.uniform1f(bgU.uMode, imageMode ? 1 : 0);
    if (imageMode) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, bgTex);
      gl.uniform1i(bgU.uBgTex, 0);
    }
    gl.uniform3f(bgU.uBgA, col[0] * 0.42, col[1] * 0.42, col[2] * 0.42);
    gl.uniform3f(bgU.uBgB, col[0] * 0.06 + 0.004, col[1] * 0.06 + 0.004, col[2] * 0.06 + 0.007);
    gl.uniform1f(bgU.uBgT, tt % 500);
    gl.uniform1f(bgU.uBgAspect, aspect);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  function makeBuffer(data, usage) {
    var b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    return b;
  }
  var posBuf = makeBuffer(posArr, gl.STATIC_DRAW);
  var seedBuf = makeBuffer(seedArr, gl.STATIC_DRAW);
  var prevBuf = makeBuffer(prevArr, gl.DYNAMIC_DRAW);
  var curBuf = makeBuffer(curArr, gl.DYNAMIC_DRAW);

  function bindAttr(loc, buf, size) {
    if (loc < 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  }
  function bindParticleAttrs() {
    bindAttr(A.aPos, posBuf, 3);
    bindAttr(A.aPrev, prevBuf, 1);
    bindAttr(A.aCur, curBuf, 1);
    bindAttr(A.aSeed, seedBuf, 1);
  }
  bindParticleAttrs();

  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.clearColor(0, 0, 0, 1);

  /* ============================================================
   * 状态
   * ============================================================ */
  var state = {
    masterVol: 1.0,
    masterMuted: false,
    brainVol: 0.35,
    chineseTone: true,        /* 琵琶/古筝用中国合成音色，而不是三味线/日本筝采样 */
    tune432: 'rate',          /* 放歌时的 432Hz 校准：off / rate（变速）/ keep（保速） */
    gsScale: 'penta',
    freq: 432,
    m: 2,
    n: 2,
    modeA: 8,
    modeB: 8,
    modeFrac: 0,
    hue: 0.55,
    hueTarget: 0.55,
    modeDirty: true,
    transMix: 0,
    time: 0,
    beatEnv: 0,
    energy: 0,
    instrument: 'musicbox',
    bright: (function () { try { var v = parseFloat(localStorage.getItem('cz_bright')); return isFinite(v) && v > 0.2 ? v : 1.5; } catch (e) { return 1.5; } })(),
    musicDots: (function () { try { var v = localStorage.getItem('cz_music_dots'); return v == null ? true : v === '1'; } catch (e) { return true; } })(),
    polySides: (function () { try { var v = parseInt(localStorage.getItem('cz_poly_sides') || '0', 10); return isNaN(v) ? 0 : v; } catch (e) { return 0; } })(),
    micOn: false,
    seqOn: false,
    musicOn: false,
    level: 0,
    centroid: 0,
    gainPeak: 0.08,
    bassHist: [],
    beatTimes: [],
    lastBeat: 0,
    bpm: 0,
    wave: 0,
    waveAmp: 0,
    harmonicEnv: 0,
    smoothEnergy: 0,
    silent: 0,
    silentHinted: false,
    prevBass: 0,
    fluxHist: [],
    audioHz: 0,
    manualFreq: 432,
    lastFreqPush: 0,
    themeId: 'cyan',
    season: 'cycle',
    bgMode: 'black',
    themeHue: 0.55,
    keyRange: '13',
    sysOn: false,
    humOn: false,
    currentPiece: null,
    genStyle: 'auto',
    humNotes: [],
    humLastMidi: 0,
    humLastStart: 0,
    humLastChange: 0,
    humLastActive: 0,
    humCandidate: 0,
    humCandidateSince: 0,
    recSecs: 15,
    medOn: false,
    instOverride: null,
    pitchHz: 0,
    pitchConf: 0,
    rms: 0,
    lastAiT: 0
  };

  var POINT_SIZE = isMobile ? 2.0 : 1.7;
  var HALO = false;

  function setMode(aIdx, bIdx, frac) {
    var A = MODES[aIdx] || MODES[0];
    var B = MODES[bIdx] || A;
    computeMode(A.m, A.z, scratchA);
    if (B !== A && frac > 0.001) {
      computeMode(B.m, B.z, scratchB);
      for (var i = 0; i < COUNT; i++) scratch[i] = scratchA[i] * (1 - frac) + scratchB[i] * frac;
    } else {
      scratch.set(scratchA);
    }
    var mix = state.transMix;
    for (var k = 0; k < COUNT; k++) prevArr[k] = prevArr[k] * (1 - mix) + curArr[k] * mix;
    curArr.set(scratch);

    gl.bindBuffer(gl.ARRAY_BUFFER, prevBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, prevArr);
    gl.bindBuffer(gl.ARRAY_BUFFER, curBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, curArr);

    state.transMix = 0;
  }

  /* ============================================================
   * 相机
   * ============================================================ */
  var cam = { theta: 0.55, phi: 0.6, dist: 22, tTheta: 0.55, tPhi: 0.6, tDist: 22, userZoom: false };
  var lastInteract = 0;
  var eye = [0, 0, 0];
  var matProj = new Float32Array(16);
  var matView = new Float32Array(16);

  /* 按屏幕宽高比自动取景：竖屏更俯视、横屏更侧视 */
  function defaultPhi() {
    var aspect = window.innerWidth / window.innerHeight;
    if (aspect < 0.75) return 0.46;
    if (aspect < 1.05) return 0.55;
    return 0.64;
  }
  function fitDist(phi) {
    var aspect = Math.max(0.2, window.innerWidth / window.innerHeight);
    var tanH = Math.tan(Math.PI / 8);           // fov 45° 的一半
    var dH = (R_WORLD * 1.06) / (tanH * aspect);
    var dV = (R_WORLD * Math.cos(phi) * 1.3) / tanH;
    return clamp(Math.max(dH, dV), 14, 110);
  }
  function resetCamera() {
    cam.tPhi = defaultPhi();
    cam.tDist = fitDist(cam.tPhi);
    cam.tTheta = 0.55;
  }

  function perspective(out, fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    out[0] = f / aspect; out[1] = 0; out[2] = 0; out[3] = 0;
    out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
    out[8] = 0; out[9] = 0; out[10] = (far + near) * nf; out[11] = -1;
    out[12] = 0; out[13] = 0; out[14] = 2 * far * near * nf; out[15] = 0;
  }
  function lookAt(out, e, c, up) {
    var zx = e[0] - c[0], zy = e[1] - c[1], zz = e[2] - c[2];
    var len = Math.hypot(zx, zy, zz) || 1;
    zx /= len; zy /= len; zz /= len;
    var xx = up[1] * zz - up[2] * zy;
    var xy = up[2] * zx - up[0] * zz;
    var xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1;
    xx /= len; xy /= len; xz /= len;
    var yx = zy * xz - zz * xy;
    var yy = zz * xx - zx * xz;
    var yz = zx * xy - zy * xx;
    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
    out[12] = -(xx * e[0] + xy * e[1] + xz * e[2]);
    out[13] = -(yx * e[0] + yy * e[1] + yz * e[2]);
    out[14] = -(zx * e[0] + zy * e[1] + zz * e[2]);
    out[15] = 1;
  }

  var dpr = 1, dprCap = 2;
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, dprCap);
    var w = Math.max(1, Math.floor(window.innerWidth * dpr));
    var h = Math.max(1, Math.floor(window.innerHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    perspective(matProj, Math.PI / 4, w / h, 0.1, 300);
    if (!cam.userZoom) resetCamera();
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', function () { setTimeout(resize, 120); });

  /* ============================================================
   * 音频引擎
   * ============================================================ */
  var Audio = (function () {
    var ctx = null, master = null, comp = null, verbSend = null, shaper = null, outLp = null;
    var noiseBuf = null, playerBus = null, verbWet = null;

    function makeIR(dur, decay) {
      var rate = ctx.sampleRate;
      var len = Math.max(1, Math.floor(rate * dur));
      var buf = ctx.createBuffer(2, len, rate);
      for (var ch = 0; ch < 2; ch++) {
        var d = buf.getChannelData(ch);
        for (var i = 0; i < len; i++) {
          var t = i / len;
          /* 稀疏早期反射 + 更饱满的尾巴：原来纯噪声 IR 被 WebAudio 归一化后几乎听不见 */
          var tap = (i % Math.floor(rate * 0.013) === 0) ? 0.5 : 1;
          var early = i < rate * 0.09 ? (0.7 + Math.random() * 0.8) : 1;
          d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (i < 32 ? i / 32 : 1) * tap * early;
        }
      }
      return buf;
    }
    function makeNoise(dur) {
      var rate = ctx.sampleRate, len = Math.floor(rate * dur);
      var buf = ctx.createBuffer(1, len, rate);
      var d = buf.getChannelData(0);
      for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      return buf;
    }

    function ensure() {
      if (!ctx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) throw new Error('Web Audio 不可用');
        try { ctx = new AC({ latencyHint: 'playback' }); } catch (e2) { ctx = new AC(); }
        master = ctx.createGain();
        master.gain.value = 0.55;
        comp = ctx.createDynamicsCompressor();
        /* 温和限幅：原来 ratio 10 / 阈值 -26 太狠，滑音叠几个音就把后面全压瘪（听感变干） */
        comp.threshold.value = -14;
        comp.knee.value = 24;
        comp.ratio.value = 3.5;
        comp.attack.value = 0.012;
        comp.release.value = 0.25;
        var shelf = ctx.createBiquadFilter();
        shelf.type = 'highshelf';
        shelf.frequency.value = 6200;
        shelf.gain.value = -2.2;
        master.connect(shelf);
        shelf.connect(comp);
        shaper = ctx.createWaveShaper();
        var curve = new Float32Array(2048);
        for (var ci = 0; ci < 2048; ci++) {
          var xv = (ci / 2047) * 2 - 1;
          curve[ci] = Math.max(-1, Math.min(1, Math.tanh(xv * 1.25) / Math.tanh(1.25)));
        }
        shaper.curve = curve;
        try { shaper.oversample = '4x'; } catch (e3) {}
        outLp = ctx.createBiquadFilter();
        outLp.type = 'lowpass'; outLp.frequency.value = 16000; outLp.Q.value = 0.5;
        comp.connect(shaper);
        shaper.connect(outLp);
        outLp.connect(ctx.destination);

        var conv = ctx.createConvolver();
        conv.normalize = true;
        conv.buffer = makeIR(2.6, 2.6);
        var wet = ctx.createGain();
        wet.gain.value = 0.46;
        verbWet = wet;
        verbSend = ctx.createGain();
        verbSend.gain.value = 0.72;
        verbSend.connect(conv);
        conv.connect(wet);
        wet.connect(master);

        noiseBuf = makeNoise(1.0);
      }
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      return ctx;
    }

    var voiceCount = 0;
    function outBus(wet, dest, tone, f, inst) {
      var input = ctx.createGain();
      input.gain.value = voiceCount > 60 ? 0.82 : 1;
      voiceCount++;
      setTimeout(function () { voiceCount = Math.max(0, voiceCount - 1); }, 2600);
      var p = tone || {};
      var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = p.hp || 28; hp.Q.value = 0.55;
      var lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
      var cutoff = tone ? Math.min(p.lp || 12000, 16000) : 16000;
      lp.frequency.value = cutoff; lp.Q.value = 0.55;
      var body = null;
      input.connect(hp);
      if (p.body && p.bodyDb) {
        body = ctx.createBiquadFilter(); body.type = 'peaking';
        body.frequency.value = Math.min(p.body, (f || 440) * 5);
        body.Q.value = p.bodyQ || 0.8; body.gain.value = Math.max(-2, Math.min(2.5, p.bodyDb));
        hp.connect(body); body.connect(lp);
      } else hp.connect(lp);
      var pan = null;
      if (ctx.createStereoPanner) {
        pan = ctx.createStereoPanner();
        pan.pan.value = (Math.random() - 0.5) * 0.4;
        lp.connect(pan);
      }
      (pan || lp).connect(dest || master);
      var s = null, tails = [];
      var REFLECT_INST = /^(violin|flute|clarinet|panflute|piccolo|recorder|sax|trumpet)$/;
      if (wet >= 0.24 && !dest && REFLECT_INST.test(inst || '')) {
        s = ctx.createGain(); s.gain.value = Math.min(0.65, wet);
        lp.connect(s); s.connect(verbSend);
        var taps = [[0.061, 0.14], [0.113, 0.09], [0.189, 0.055]];
        for (var ti = 0; ti < taps.length; ti++) {
          var dl = ctx.createDelay(0.6); dl.delayTime.value = taps[ti][0];
          var dg = ctx.createGain(); dg.gain.value = taps[ti][1] * Math.min(1.25, wet);
          lp.connect(dl); dl.connect(dg); dg.connect(pan || master); tails.push(dl, dg);
        }
      }
      setTimeout(function () {
        try { input.disconnect(); hp.disconnect(); lp.disconnect(); } catch (e) {}
        if (body) { try { body.disconnect(); } catch (e) {} }
        if (pan) { try { pan.disconnect(); } catch (e) {} }
        if (s) { try { s.disconnect(); } catch (e) {} }
        for (var tj = 0; tj < tails.length; tj++) { try { tails[tj].disconnect(); } catch (e) {} }
      }, 7000);
      return input;
    }
    function seqBus() {
      ensure();
      var g = ctx.createGain();
      g.gain.value = 1;
      g.connect(master);
      var s = ctx.createGain();
      s.gain.value = 0.7;
      g.connect(s);
      s.connect(verbSend);
      return g;
    }
    function dampReverb(sec) {
      if (!verbWet) return;
      var t = ctx.currentTime;
      try {
        verbWet.gain.cancelScheduledValues(t);
        verbWet.gain.setValueAtTime(verbWet.gain.value, t);
        verbWet.gain.linearRampToValueAtTime(0, t + 0.04);
        verbWet.gain.linearRampToValueAtTime(0.5, t + 0.04 + (sec || 0.3));
      } catch (e) {}
    }

    /* 拨弦乐器：噪声起音 + 分音衰减 + 琴体共鸣（比单一振荡器更接近真实琴弦） */
    var PLUCK_VOICE = {
      pipa:    { hp: 200, body: 620, bodyGain: 6, body2: 1500, body2Gain: 5, gain: 0.25, parts: [[1, 0.46, 1.5, 'triangle'], [2.004, 0.24, 0.55, 'sine'], [3.01, 0.15, 0.33, 'sine'], [4.03, 0.09, 0.20, 'sine'], [5.02, 0.05, 0.13, 'sine'], [6.02, 0.028, 0.09, 'sine'], [8.0, 0.012, 0.055, 'sine']], pick: 5200 },
      guzheng: { hp: 130, body: 560, bodyGain: 6, gain: 0.30, parts: [[1, 0.5, 1.5, 'triangle'], [2.006, 0.18, 0.42, 'sine'], [3.01, 0.09, 0.26, 'sine'], [4.02, 0.05, 0.18, 'sine']], pick: 3300 },
      guitar:  { hp: 85,  body: 235, bodyGain: 6, gain: 0.31, parts: [[1, 0.55, 1.6, 'triangle'], [2.004, 0.12, 0.45, 'sine'], [3.02, 0.05, 0.24, 'sine']], pick: 1800 },
      bass:    { hp: 55,  body: 135, bodyGain: 5, gain: 0.38, parts: [[1, 0.62, 1.7, 'sine'], [2.002, 0.10, 0.5, 'triangle'], [3.01, 0.04, 0.28, 'sine']], pick: 900 },
      harp:    { hp: 95,  body: 380, bodyGain: 4, gain: 0.26, parts: [[1, 0.5, 2.0, 'sine'], [2.003, 0.10, 0.6, 'triangle'], [3.01, 0.04, 0.32, 'sine']], pick: 2200 }
    };
    function pluckVoice(c, inst, f, t, vel, out, R) {
      var pr = PLUCK_VOICE[inst];
      var hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = pr.hp;
      var body = c.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = pr.body; body.Q.value = 1.15; body.gain.value = pr.bodyGain;
      var bodyTail = body;
      if (pr.body2 && pr.body2Gain) {
        bodyTail = c.createBiquadFilter(); bodyTail.type = 'peaking';
        bodyTail.frequency.value = pr.body2; bodyTail.Q.value = 1.3; bodyTail.gain.value = pr.body2Gain;
        body.connect(bodyTail);
      }
      var g = c.createGain(); g.gain.value = pr.gain * (0.5 + 0.5 * vel);
      hp.connect(body); bodyTail.connect(g); g.connect(out);
      for (var i = 0; i < pr.parts.length; i++) {
        var pt = pr.parts[i];
        var o = c.createOscillator();
        o.type = pt[3];
        var det = (R - 0.5) * 0.0025;
        o.frequency.setValueAtTime(f * pt[0] * (1 + det), t);
        var og = c.createGain();
        var amp = pt[1] * (0.7 + 0.5 * vel) * (i === 0 ? 1 : (0.75 + 0.5 * R));
        og.gain.setValueAtTime(0.0001, t);
        og.gain.linearRampToValueAtTime(amp, t + 0.004 + i * 0.002);
        og.gain.exponentialRampToValueAtTime(0.0002, t + pt[2] * (0.9 + 0.2 * R));
        o.connect(og); og.connect(body);
        o.start(t); o.stop(t + pt[2] * (0.9 + 0.2 * R) + 0.1);
      }
      var pn = c.createBufferSource(); pn.buffer = noiseBuf;
      var pbp = c.createBiquadFilter(); pbp.type = 'bandpass'; pbp.frequency.value = pr.pick * (0.85 + 0.3 * R); pbp.Q.value = 1.1;
      var pg = c.createGain();
      pg.gain.setValueAtTime(0.030 * vel, t);
      pg.gain.exponentialRampToValueAtTime(0.0001, t + 0.018);
      pn.connect(pbp); pbp.connect(pg); pg.connect(body);
      pn.start(t); pn.stop(t + 0.04);
    }

    /* 真实乐器单音采样（FluidR3 GM 音色库，MIT；按 A4=432 相对音高重采样） */
    var SAMPLE_BANK = {
      piano: { src: 'acoustic_grand_piano', zones: [
        { note: 'C3', midi: 48, hz: 130.813, data: 'samples/piano-C3.mp3' },
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/piano-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/piano-C5.mp3' }
      ] },
      ep: { src: 'electric_piano_1', zones: [
        { note: 'C3', midi: 48, hz: 130.813, data: 'samples/ep-C3.mp3' },
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/ep-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/ep-C5.mp3' }
      ] },
      guitar: { src: 'electric_guitar_clean', zones: [
        { note: 'E2', midi: 40, hz: 82.407, data: 'samples/guitar-E2.mp3' },
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/guitar-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/guitar-C5.mp3' }
      ] },
      bass: { src: 'electric_bass_finger', zones: [
        { note: 'E2', midi: 40, hz: 82.407, data: 'samples/bass-E2.mp3' },
        { note: 'A3', midi: 57, hz: 220, data: 'samples/bass-A3.mp3' },
        { note: 'E4', midi: 64, hz: 329.628, data: 'samples/bass-E4.mp3' }
      ] },
      harp: { src: 'orchestral_harp', zones: [
        { note: 'C3', midi: 48, hz: 130.813, data: 'samples/harp-C3.mp3' },
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/harp-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/harp-C5.mp3' }
      ] },
      violin: { src: 'violin', zones: [
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/violin-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/violin-C5.mp3' },
        { note: 'C6', midi: 84, hz: 1046.502, data: 'samples/violin-C6.mp3' }
      ] },
      flute: { src: 'flute', zones: [
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/flute-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/flute-C5.mp3' },
        { note: 'C6', midi: 84, hz: 1046.502, data: 'samples/flute-C6.mp3' }
      ] },
      clarinet: { src: 'clarinet', zones: [
        { note: 'C3', midi: 48, hz: 130.813, data: 'samples/clarinet-C3.mp3' },
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/clarinet-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/clarinet-C5.mp3' }
      ] },
      panflute: { src: 'pan_flute', zones: [
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/panflute-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/panflute-C5.mp3' },
        { note: 'C6', midi: 84, hz: 1046.502, data: 'samples/panflute-C6.mp3' }
      ] },
      pipa: { src: 'shamisen', zones: [
        { note: 'C3', midi: 48, hz: 130.813, data: 'samples/pipa-C3.mp3' },
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/pipa-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/pipa-C5.mp3' }
      ] },
      bell: { src: 'tubular_bells', zones: [
        { note: 'C3', midi: 48, hz: 130.813, data: 'samples/bell-C3.mp3' },
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/bell-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/bell-C5.mp3' }
      ] },
      guzheng: { src: 'koto', zones: [
        { note: 'C3', midi: 48, hz: 130.813, data: 'samples/guzheng-C3.mp3' },
        { note: 'C4', midi: 60, hz: 261.626, data: 'samples/guzheng-C4.mp3' },
        { note: 'C5', midi: 72, hz: 523.251, data: 'samples/guzheng-C5.mp3' }
      ] }
    };
    var sampleCache = {}, sampleLoading = {};
    function loadSample(inst, c) {
      if (sampleCache[inst] || sampleLoading[inst] || !SAMPLE_BANK[inst]) return;
      sampleLoading[inst] = 1;
      var meta = SAMPLE_BANK[inst];
      var zones = meta.zones || [];
      var jobs = zones.map(function (z, idx) {
        return fetch(z.data).then(function (r) { return r.arrayBuffer(); }).then(function (ab) {
          return c.decodeAudioData(ab);
        }).then(function (buf) {
          /* 量一下这个音区的响度：滑音跨音区时音量不会忽大忽小 */
          var ch = buf.getChannelData(0), n2 = Math.min(ch.length, Math.floor(buf.sampleRate * 0.4));
          var sum = 0;
          for (var i2 = 0; i2 < n2; i2 += 4) sum += ch[i2] * ch[i2];
          var rms = Math.sqrt(sum / Math.max(1, n2 / 4)) || 0.05;
          return { buf: buf, hz: z.hz, midi: z.midi, comp: Math.max(0.4, Math.min(3.2, 0.14 / rms)) };
        }).catch(function () { return null; });
      });
      Promise.all(jobs).then(function (list) {
        var ok = list.filter(Boolean).sort(function (a, b) { return a.midi - b.midi; });
        if (ok.length) sampleCache[inst] = ok; else sampleLoading[inst] = 0;
      }).catch(function () { sampleLoading[inst] = 0; });
      if (!zones.length) sampleLoading[inst] = 0;
    }
    /* 就近找音区：音高越接近原采样，音色越真 */
    function pickZone(zones, f) {
      var best = null, bestD = 1e9;
      for (var i = 0; i < zones.length; i++) {
        var z = zones[i];
        if (!z) continue;
        var d = Math.abs(Math.log(f / z.hz) / Math.LN2);
        if (d < bestD) { bestD = d; best = z; }
      }
      return best;
    }
    var SUSTAIN_INST = { flute: 1, clarinet: 1, violin: 1, piccolo: 1, recorder: 1, panflute: 1, synth: 1, ep: 1 };
    /* 长音垫层：把同音持续到下一个音，解决管弦乐断句 */
    function sustainVoice(c, inst, f, t, vel, out, dur, R) {
      var hum = inst === 'violin' ? 'sawtooth' : (inst === 'clarinet' ? 'square' : 'triangle');
      var lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = inst === 'violin' ? Math.min(4200, f * 7) : (inst === 'clarinet' ? Math.min(2600, f * 5) : Math.min(5200, f * 9));
      lp.Q.value = 0.7;
      var g = c.createGain();
      var lvl = (SUSTAIN_COLOR[inst] || 0.03) * (0.7 + 0.45 * vel);
      var att = inst === 'violin' ? 0.10 : 0.055;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(lvl, t + att);
      g.gain.setValueAtTime(lvl * 0.96, t + Math.max(att + 0.02, dur - 0.25));
      g.gain.exponentialRampToValueAtTime(0.0002, t + dur + 0.45);   /* 缓释，长音不会突然掉 */
      var o = c.createOscillator(); o.type = hum; o.frequency.setValueAtTime(f, t);
      var o2 = c.createOscillator(); o2.type = 'sine'; o2.frequency.setValueAtTime(f * 2.002, t);
      var o2g = c.createGain(); o2g.gain.value = 0.25;
      var vib = c.createOscillator(); vib.type = 'sine'; vib.frequency.value = 4.6 + R * 1.4;
      var vibG = c.createGain(); vibG.gain.setValueAtTime(0, t);
      vibG.gain.linearRampToValueAtTime(f * 0.004, t + Math.min(0.5, dur * 0.5));
      vib.connect(vibG); vibG.connect(o.frequency);
      o.connect(lp); o2.connect(o2g); o2g.connect(lp); lp.connect(g); g.connect(out);
      o.start(t); o2.start(t); vib.start(t);
      o.stop(t + dur + 0.1); o2.stop(t + dur + 0.1); vib.stop(t + dur + 0.1);
      /* 一点气息噪声，让长音更像真实吹奏而不是纯电子音 */
      try {
        var an2 = c.createBufferSource(); an2.buffer = noiseBuf;
        var abp = c.createBiquadFilter(); abp.type = 'bandpass';
        abp.frequency.value = Math.min(6000, Math.max(600, f * 2)); abp.Q.value = 0.8;
        var ag = c.createGain();
        ag.gain.setValueAtTime(0.0001, t);
        ag.gain.linearRampToValueAtTime(lvl * 0.22, t + Math.min(0.12, dur * 0.3));
        ag.gain.setValueAtTime(lvl * 0.2, t + Math.max(0.15, dur - 0.4));
        ag.gain.exponentialRampToValueAtTime(0.0002, t + dur + 0.05);
        an2.connect(abp); abp.connect(ag); ag.connect(out);
        an2.start(t); an2.stop(t + dur + 0.1);
      } catch (e) {}
    }

    var sampleVoices = {};
    var SUSTAIN_SAMPLE = { flute: 1, clarinet: 1, violin: 1, panflute: 1, piccolo: 1, recorder: 1, sax: 1, trumpet: 1 };
    /* Normalized sample trims keep a consistent mix without erasing each source's character. */
    /* Relative trim per sampled instrument: keeps the old loudness while taming boomy bass. */
    var SAMPLE_TRIM = { piano: 1.05, ep: 0.95, guitar: 1.05, bass: 1.45, harp: 1.10, violin: 0.95, viola: 0.95, cello: 0.95, tubular: 1.05, flute: 0.85, clarinet: 1.40, panflute: 0.85, pipa: 1.00, guzheng: 1.00, bell: 1.10 };
    /* Sample-specific voicing: preserve the instrument's attack/body while avoiding a generic one-size EQ. */
    var SAMPLE_VOICE = {
      piano:    { hp: 32, lp: 8600, lpVel: 4200, atk: 0.007, rel: 0.10, velPow: 1.08 },
      ep:       { hp: 48, lp: 6200, lpVel: 2500, peak: 1450, q: 0.8, pg: 1.8, atk: 0.005, rel: 0.14, velPow: 1.02 },
      guitar:   { hp: 72, lp: 7600, lpVel: 2400, peak: 190, q: 0.9, pg: 1.2, atk: 0.004, rel: 0.10, velPow: 1.05 },
      bass:     { hp: 28, lp: 1450, lpVel: 650, peak: 115, q: 0.75, pg: 1.8, atk: 0.012, rel: 0.09, velPow: 0.96 },
      harp:     { hp: 48, lp: 9800, lpVel: 2600, peak: 2100, q: 0.8, pg: 0.8, atk: 0.012, rel: 0.16, velPow: 1.02 },
      violin:   { hp: 135, lp: 6800, lpVel: 2200, peak: 2500, q: 0.85, pg: 1.0, atk: 0.034, rel: 0.18, velPow: 0.96 },
      flute:    { hp: 175, lp: 7600, lpVel: 1800, peak: 1050, q: 0.7, pg: 1.2, atk: 0.045, rel: 0.16, velPow: 0.94 },
      clarinet: { hp: 92, lp: 5700, lpVel: 1750, peak: 720, q: 0.85, pg: 1.6, atk: 0.028, rel: 0.14, velPow: 0.96 },
      panflute: { hp: 180, lp: 6900, lpVel: 1700, peak: 900, q: 0.75, pg: 1.0, atk: 0.055, rel: 0.18, velPow: 0.94 },
      pipa:     { hp: 90, lp: 8700, lpVel: 1900, peak: 2300, q: 0.9, pg: 1.4, atk: 0.003, rel: 0.10, velPow: 1.08 },
      guzheng:  { hp: 80, lp: 9200, lpVel: 2100, peak: 1800, q: 0.8, pg: 1.2, atk: 0.005, rel: 0.15, velPow: 1.0 },
      bell:     { hp: 120, lp: 10500, lpVel: 1600, peak: 3100, q: 0.7, pg: 0.6, atk: 0.003, rel: 0.22, velPow: 0.92 }
    };
    var SUSTAIN_COLOR = { flute: 0.085, clarinet: 0.080, violin: 0.095, panflute: 0.078, piccolo: 0.055, recorder: 0.066, sax: 0.082, trumpet: 0.075 };
    function playSample(inst, c, f, t, vel, out, short, holdDur, glideToF, glideDur, vibDepth, vibRate, breath) {
      var cache = sampleCache[inst];
      if (!cache || !cache.length) return false;
      var sm = pickZone(cache, f);
      if (!sm) return false;
      var src = c.createBufferSource();
      src.buffer = sm.buf;
      var rate = f / sm.hz;
      if (!(rate > 0.25)) rate = 0.25;
      if (rate > 4) rate = 4;
      src.playbackRate.value = rate;
      /* 连续滑音：一个音本身把播放速率平滑推到目标音高（真滑音，不是阶梯） */
      if (glideToF && glideToF > 0) {
        var maxRatio = Math.pow(2, 4 / 12);
        var targetF = Math.max(f / maxRatio, Math.min(f * maxRatio, glideToF));
        var r2 = Math.max(0.25, Math.min(4, targetF / sm.hz));
        var gt = Math.max(0.08, glideDur || 0.14);
        src.playbackRate.setValueAtTime(rate, t);
        src.playbackRate.linearRampToValueAtTime(r2, t + gt);
      }
      /* 揉弦：给这一个音加音高 LFO */
      var vibNodes = null;
      if (vibDepth && vibRate) {
        var vibOsc = c.createOscillator(), vibG = c.createGain();
        vibOsc.type = 'sine';
        vibOsc.frequency.value = vibRate;
        vibG.gain.value = rate * (Math.pow(2, vibDepth / 1200) - 1);
        vibOsc.connect(vibG); vibG.connect(src.playbackRate);
        vibOsc.start(t); vibOsc.stop(t + 4);
        vibNodes = [vibOsc, vibG];
      }
      var g = c.createGain();
      if (!isFinite(vel)) vel = 0.8;
      var v = Math.max(0.08, Math.min(1, vel));
      var vp = SAMPLE_VOICE[inst] || { hp: 40, lp: 7800, lpVel: 2200, atk: 0.008, rel: 0.12, velPow: 1.0 };
      var trim = 1.7 * (SAMPLE_TRIM[inst] || 1.6) * (sm.comp || 1);
      var nat = sm.buf.duration / rate;
      var want = holdDur || 0;
      var dur = short ? Math.min(0.5, nat * 0.6) : Math.min(2.6, nat);
      if (glideToF && glideToF > 0) dur = Math.min(dur, 0.55);
      if (false && !short && want > nat * 0.8 && SUSTAIN_SAMPLE[inst]) {
        /* 长音：在稳定段循环，让连奏不断句 */
        var bDur = sm.buf.duration;
        src.loop = true;
        src.loopStart = Math.max(0.05, bDur * 0.42);
        src.loopEnd = Math.max(src.loopStart + 0.08, bDur * 0.80);
        dur = Math.min(3.4, want + 0.22);
      }
      /* Looped instruments receive their own slow attack and release; plucks keep the sample transient. */
      if (src.loop && (inst === 'violin' || inst === 'sax' || inst === 'trumpet')) dur = Math.min(3.4, want + 0.3);
      else if (src.loop && (inst === 'flute' || inst === 'clarinet' || inst === 'panflute' || inst === 'piccolo' || inst === 'recorder')) dur = Math.min(3.4, want + 0.18);
      /* 管乐气声：起音处一小段带通噪声，按气息型音色轻量混入 */
      if (breath) {
        try {
          var nb = c.createBufferSource();
          nb.buffer = noiseBuf;
          var nf = c.createBiquadFilter();
          nf.type = 'bandpass';
          nf.frequency.value = Math.min(6500, Math.max(800, f * 2.2));
          nf.Q.value = 1.3;
          var ng = c.createGain();
          ng.gain.setValueAtTime(0.0001, t);
          ng.gain.linearRampToValueAtTime(0.10 * v * (breath === true ? 1 : breath), t + 0.012);
          ng.gain.exponentialRampToValueAtTime(0.0002, t + 0.17);
          nb.connect(nf); nf.connect(ng); ng.connect(out);
          nb.start(t); nb.stop(t + 0.2);
        } catch (e) {}
      }
      var vCurve = Math.pow(v, vp.velPow || 1);
      var peakLevel = trim * vCurve;
      var attack = src.loop ? Math.max(0.018, vp.atk || 0.03) : Math.max(0.004, vp.atk || 0.008);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peakLevel, t + attack);
      if (src.loop) {
        var holdAt = t + Math.max(attack + 0.01, dur - Math.max(0.1, vp.rel || 0.12));
        g.gain.setValueAtTime(peakLevel * 0.94, holdAt);
        g.gain.setTargetAtTime(0.0002, holdAt, Math.max(0.035, vp.rel || 0.12));
      } else {
        /* 拨弦/敲击类保持自然衰减包络，避免多音叠加时一直顶在满音量 */
        g.gain.exponentialRampToValueAtTime(0.0002, t + Math.max(attack + 0.08, dur));
      }
      src.connect(g);
      g.connect(out);
      src.start(t); src.stop(t + dur + 0.03);
      var list = sampleVoices[inst] || (sampleVoices[inst] = []);
      list.push({ src: src, end: t + dur });
      while (list.length > 48) {
        var oldV = list.shift();
        try { oldV.src.stop(); } catch (e) {}
      }
      setTimeout(function () {
        for (var i = list.length - 1; i >= 0; i--) if (list[i].src === src) list.splice(i, 1);
        if (vibNodes) { try { vibNodes[0].disconnect(); vibNodes[1].disconnect(); } catch (e) {} }
      }, (t - c.currentTime + dur + 4.2) * 1000);
      return true;
    }

    var SYNTH_VOICE = {
      piano: { hp: 28, lp: 9800, body: 220, bodyQ: 0.8, bodyDb: 1.8, atk: 0.006, rel: 0.22, tail: 1.9, velPow: 1.05, wet: 0.38 },
      ep: { hp: 45, lp: 6800, body: 1450, bodyQ: 0.8, bodyDb: 2.2, atk: 0.005, rel: 0.2, tail: 1.7, velPow: 1.0, wet: 0.38 },
      pipa: { hp: 110, lp: 9000, body: 820, bodyQ: 0.9, bodyDb: 1.2, atk: 0.003, rel: 0.1, tail: 0.85, velPow: 1.08, wet: 0.32 },
      guzheng: { hp: 75, lp: 9300, body: 610, bodyQ: 0.85, bodyDb: 1.5, atk: 0.005, rel: 0.14, tail: 1.25, velPow: 1.02, wet: 0.35 },
      guitar: { hp: 65, lp: 8000, body: 210, bodyQ: 0.9, bodyDb: 1.6, atk: 0.004, rel: 0.12, tail: 1.15, velPow: 1.02, wet: 0.32 },
      bass: { hp: 28, lp: 1900, body: 115, bodyQ: 0.8, bodyDb: 2.0, atk: 0.014, rel: 0.12, tail: 0.8, velPow: 0.96, wet: 0.22 },
      musicbox: { hp: 160, lp: 10500, body: 3300, bodyQ: 0.7, bodyDb: 1.4, atk: 0.002, rel: 0.26, tail: 1.8, velPow: 0.92, wet: 0.42 },
      flute: { hp: 180, lp: 8200, body: 1050, bodyQ: 0.65, bodyDb: 1.0, atk: 0.05, rel: 0.18, tail: 0.5, velPow: 0.94, wet: 0.34 },
      clarinet: { hp: 95, lp: 6200, body: 700, bodyQ: 0.8, bodyDb: 2.0, atk: 0.035, rel: 0.16, tail: 0.5, velPow: 0.96, wet: 0.34 },
      panflute: { hp: 190, lp: 7200, body: 950, bodyQ: 0.7, bodyDb: 1.0, atk: 0.055, rel: 0.18, tail: 0.5, velPow: 0.94, wet: 0.34 },
      recorder: { hp: 130, lp: 6800, body: 1250, bodyQ: 0.7, bodyDb: 1.1, atk: 0.028, rel: 0.14, tail: 0.5, velPow: 0.94, wet: 0.34 },
      piccolo: { hp: 260, lp: 9800, body: 2200, bodyQ: 0.65, bodyDb: 0.8, atk: 0.025, rel: 0.12, tail: 0.45, velPow: 0.92, wet: 0.30 },
      sax: { hp: 85, lp: 7200, body: 1150, bodyQ: 0.8, bodyDb: 1.8, atk: 0.025, rel: 0.16, tail: 0.55, velPow: 0.95, wet: 0.34 },
      trumpet: { hp: 95, lp: 7900, body: 1450, bodyQ: 0.9, bodyDb: 1.6, atk: 0.022, rel: 0.14, tail: 0.5, velPow: 0.96, wet: 0.30 },
      violin: { hp: 120, lp: 7600, body: 2500, bodyQ: 0.85, bodyDb: 1.5, atk: 0.065, rel: 0.24, tail: 0.6, velPow: 0.95, wet: 0.26 },
      viola: { hp: 95, lp: 5600, body: 1700, bodyQ: 0.85, bodyDb: 2.0, atk: 0.07, rel: 0.26, tail: 0.7, velPow: 0.95, wet: 0.24 },
      cello: { hp: 60, lp: 4200, body: 780, bodyQ: 0.8, bodyDb: 2.4, atk: 0.085, rel: 0.3, tail: 0.9, velPow: 0.95, wet: 0.22 },
      oboe: { hp: 210, lp: 6400, body: 1300, bodyQ: 1.4, bodyDb: 2.6, atk: 0.035, rel: 0.18, tail: 0.5, velPow: 0.95, wet: 0.20 },
      bassoon: { hp: 55, lp: 3200, body: 440, bodyQ: 0.9, bodyDb: 2.2, atk: 0.045, rel: 0.2, tail: 0.6, velPow: 0.95, wet: 0.20 },
      horn: { hp: 70, lp: 4300, body: 620, bodyQ: 0.8, bodyDb: 2.0, atk: 0.07, rel: 0.24, tail: 0.7, velPow: 0.96, wet: 0.26 },
      celesta: { hp: 160, lp: 10000, body: 2800, bodyQ: 0.7, bodyDb: 1.4, atk: 0.003, rel: 0.2, tail: 1.4, velPow: 0.92, wet: 0.18 },
      tubular: { hp: 110, lp: 9800, body: 2400, bodyQ: 0.8, bodyDb: 1.2, atk: 0.003, rel: 0.3, tail: 3.0, velPow: 0.92, wet: 0.20 },
      harpsichord: { hp: 120, lp: 9000, body: 1200, bodyQ: 0.9, bodyDb: 1.6, atk: 0.003, rel: 0.14, tail: 1.1, velPow: 0.85, wet: 0.16 },
      kalimba: { hp: 260, lp: 9500, body: 1800, bodyQ: 1.0, bodyDb: 1.2, atk: 0.003, rel: 0.16, tail: 1.2, velPow: 0.95, wet: 0.16 },
      ocarina: { hp: 240, lp: 4200, body: 900, bodyQ: 0.8, bodyDb: 1.4, atk: 0.045, rel: 0.2, tail: 0.5, velPow: 0.94, wet: 0.18 },
      shakuhachi: { hp: 220, lp: 5200, body: 1100, bodyQ: 0.8, bodyDb: 1.8, atk: 0.055, rel: 0.22, tail: 0.55, velPow: 0.94, wet: 0.20 },
      xun: { hp: 120, lp: 2600, body: 520, bodyQ: 0.9, bodyDb: 2.2, atk: 0.06, rel: 0.24, tail: 0.6, velPow: 0.95, wet: 0.18 },
      sheng: { hp: 150, lp: 5600, body: 1250, bodyQ: 1.1, bodyDb: 2.0, atk: 0.04, rel: 0.2, tail: 0.6, velPow: 0.95, wet: 0.18 },
      morin: { hp: 80, lp: 4600, body: 720, bodyQ: 0.85, bodyDb: 2.0, atk: 0.08, rel: 0.28, tail: 0.8, velPow: 0.95, wet: 0.22 },
      mandolin: { hp: 190, lp: 8800, body: 520, bodyQ: 0.9, bodyDb: 1.8, atk: 0.003, rel: 0.12, tail: 0.9, velPow: 1.02, wet: 0.14 },
      steeldrum: { hp: 130, lp: 8200, body: 520, bodyQ: 0.9, bodyDb: 2.0, atk: 0.004, rel: 0.2, tail: 1.6, velPow: 0.95, wet: 0.18 },
      theremin: { hp: 60, lp: 7000, body: 1200, bodyQ: 0.7, bodyDb: 1.0, atk: 0.06, rel: 0.26, tail: 0.8, velPow: 0.92, wet: 0.24 },
      harp: { hp: 55, lp: 9800, body: 2200, bodyQ: 0.8, bodyDb: 1.4, atk: 0.012, rel: 0.18, tail: 1.7, velPow: 1.0, wet: 0.40 },
      marimba: { hp: 95, lp: 8700, body: 650, bodyQ: 0.9, bodyDb: 1.6, atk: 0.003, rel: 0.1, tail: 0.85, velPow: 0.96, wet: 0.32 },
      bell: { hp: 180, lp: 11500, body: 3200, bodyQ: 0.8, bodyDb: 1.0, atk: 0.002, rel: 0.3, tail: 2.5, velPow: 0.9, wet: 0.40 },
      bianzhong: { hp: 110, lp: 10500, body: 1800, bodyQ: 0.8, bodyDb: 1.4, atk: 0.003, rel: 0.28, tail: 2.3, velPow: 0.92, wet: 0.44 },
      handpan: { hp: 65, lp: 6800, body: 420, bodyQ: 0.95, bodyDb: 2.0, atk: 0.008, rel: 0.22, tail: 1.6, velPow: 0.94, wet: 0.42 },
      synth: { hp: 35, lp: 7900, body: 900, bodyQ: 0.7, bodyDb: 1.0, atk: 0.025, rel: 0.22, tail: 0.65, velPow: 1.0, wet: 0.32 }
    };

    function note(midi, opts) {
      opts = opts || {};
      var c = ensure();
      var t = Math.max(c.currentTime + 0.006, opts.when || 0);
      var f = midiToFreq(midi) * (opts.cents ? Math.pow(2, opts.cents / 1200) : 1);
      if (!isFinite(f) || f <= 0 || f > 20000) return;   /* 防止非法音高把 AudioParam 弄成 NaN */
      var vel = opts.vel == null ? 1 : opts.vel;
      if (!isFinite(vel)) vel = 0.8;
      if (opts.humanize !== false) {
        var humT = (Math.random() - 0.5) * 0.014;
        t = Math.max(c.currentTime + 0.006, t + humT);
        vel = Math.max(0.02, Math.min(1.25, vel * (0.93 + Math.random() * 0.14)));
      }
      var inst = opts.inst || state.instrument;
      try { if (window.__czNotes) window.__czNotes(midi, vel, Math.max(0, t - c.currentTime)); } catch (e9) {}
      if (opts.humanize !== false) {
        f = f * (1 + (Math.random() - 0.5) * 0.003);
      }
      var R = Math.random();             /* 本音符随机量，用于音色微差 */
      if (inst === 'strings') inst = 'violin';
      if (inst === 'organ') inst = 'handpan';
      /* Keep named guitar on its sample bank; generic pluck aliases to guzheng. */
      if (inst === 'pluck') inst = 'guzheng';
      var INST_OCT = { flute: 12, piccolo: 12 };
      if (INST_OCT[inst]) f = f * Math.pow(2, INST_OCT[inst] / 12);
      var profile = SYNTH_VOICE[inst] || SYNTH_VOICE.piano;
      var WET_BY_INST = { piano: 0.16, ep: 0.18, guitar: 0.14, bass: 0.06, harp: 0.22, guzheng: 0.14, pipa: 0.13, violin: 0.24, viola: 0.22, cello: 0.20, oboe: 0.18, bassoon: 0.18, horn: 0.22, celesta: 0.14, tubular: 0.20, harpsichord: 0.12, kalimba: 0.14, ocarina: 0.16, shakuhachi: 0.18, xun: 0.16, sheng: 0.16, morin: 0.20, mandolin: 0.12, steeldrum: 0.16, theremin: 0.22, flute: 0.22, clarinet: 0.20, panflute: 0.22, piccolo: 0.18, recorder: 0.18, sax: 0.20, trumpet: 0.18, marimba: 0.16, bell: 0.16, bianzhong: 0.18, handpan: 0.22, musicbox: 0.18, synth: 0.22 };
      var wet = (opts.wet != null) ? opts.wet : (WET_BY_INST[inst] != null ? WET_BY_INST[inst] : 0.15);
      var out = outBus(wet, opts.bus, profile, f, inst);
      var INST_TRIM = { musicbox: 0.95, piano: 0.9, ep: 1.2, flute: 0.8, bell: 0.8, handpan: 0.8, synth: 1.2, marimba: 0.6, clarinet: 1.2, guzheng: 0.45, pipa: 1.3, bianzhong: 0.9, violin: 0.91, viola: 0.90, cello: 0.92, oboe: 0.85, bassoon: 0.92, horn: 0.85, celesta: 0.85, tubular: 0.95, harpsichord: 0.85, kalimba: 0.9, ocarina: 0.85, shakuhachi: 0.85, xun: 0.85, sheng: 0.85, morin: 0.9, mandolin: 0.85, steeldrum: 0.85, theremin: 0.8, harp: 0.85, piccolo: 0.92, sax: 0.8, trumpet: 0.85, guitar: 0.82, bass: 0.95, recorder: 0.9, panflute: 0.86 };
      out.gain.value = INST_TRIM[inst] || 1;
      var SAMPLE_ALIAS = { bianzhong: 'bell', piccolo: 'flute', recorder: 'flute', lyre: 'harp', flowzither: 'guzheng', viola: 'violin', cello: 'violin', tubular: 'bell' };
      var sKey = SAMPLE_ALIAS[inst] || inst;
      var holdDur = opts.dur ? Math.min(8.0, Math.max(0, opts.dur)) : 0;
      var GLIDE_OK = { violin: 1, flute: 1, clarinet: 1, panflute: 1, piccolo: 1, recorder: 1, sax: 1, trumpet: 1, pipa: 1, guzheng: 1, synth: 1, cello: 1 };
      if (opts.glideTo && !GLIDE_OK[inst]) opts.glideTo = 0;   /* 竖琴/吉他/贝斯等不做滑音，避免变调怪声 */
      var CHINESE_SYNTH = { pipa: 1, guzheng: 1 };
      if (CHINESE_SYNTH[inst] && state.chineseTone && PLUCK_VOICE[inst] && !opts.glideTo && !opts.vibDepth) {
        pluckVoice(c, inst, f, t, vel, out, R);
        return;
      }
      var NO_SAMPLE = { bell: 1, bianzhong: 1 };
      if (SAMPLE_BANK[sKey] && !NO_SAMPLE[inst]) {
        loadSample(sKey, c);
        if (playSample(sKey, c, f, t, vel, out, opts.short, holdDur, opts.glideTo ? midiToFreq(opts.glideTo) : 0, opts.glideDur, opts.vibDepth, opts.vibRate, opts.breath)) {
          /* Sample already carries the instrument timbre; use only a very quiet sustain color on looped winds/bow. */
          if (holdDur > 0.45 && SUSTAIN_SAMPLE[sKey]) sustainVoice(c, inst, f, t, vel, out, holdDur, R);
          return;
        }
      }
      if (holdDur > 0.45 && SUSTAIN_INST[inst]) sustainVoice(c, inst, f, t, vel, out, holdDur, R);
      var o, g, o2, g2, lp, lfo, lfoG;

      if (PLUCK_VOICE[inst]) {
        pluckVoice(c, inst, f, t, vel, out, R);
        return;
      }
      var env = profile;
      function shapeVoice(gainNode, peak, attack, release, sustain) {
        var atk = Math.max(0.002, attack == null ? env.atk : attack);
        var rel = Math.max(0.04, release == null ? env.rel : release);
        var level = peak * Math.pow(Math.max(0.05, Math.min(1.25, vel)), env.velPow || 1);
        gainNode.gain.setValueAtTime(0.0001, t);
        gainNode.gain.linearRampToValueAtTime(level, t + atk);
        if (sustain) {
          var hold = Math.max(t + atk + 0.01, t + Math.min(holdDur || 1.2, 1.2));
          gainNode.gain.setValueAtTime(level * 0.9, hold);
          gainNode.gain.setTargetAtTime(0.0002, hold, rel);
        } else gainNode.gain.setTargetAtTime(0.0002, t + atk + 0.08, rel);
      }

      if (inst === 'musicbox') {
        o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f * 2, t);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.16 * vel, t + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0004, t + 1.3);
        o.connect(g); g.connect(out); o.start(t); o.stop(t + 1.4);

        o2 = c.createOscillator(); o2.type = 'sine'; o2.frequency.setValueAtTime(f * 3.02, t);
        g2 = c.createGain();
        g2.gain.setValueAtTime(0.0001, t);
        g2.gain.linearRampToValueAtTime(0.05 * vel, t + 0.003);
        g2.gain.exponentialRampToValueAtTime(0.0002, t + 0.32);
        o2.connect(g2); g2.connect(out); o2.start(t); o2.stop(t + 0.36);
      } else if (inst === 'piano') {
        o = c.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(f, t);
        lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(1800 + 2200 * vel, t);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.19 * vel, t + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0004, t + 1.9);
        o.connect(lp); lp.connect(g); g.connect(out); o.start(t); o.stop(t + 2.0);

        o2 = c.createOscillator(); o2.type = 'sine'; o2.frequency.setValueAtTime(f * 2, t);
        g2 = c.createGain();
        g2.gain.setValueAtTime(0.0001, t);
        g2.gain.linearRampToValueAtTime((0.045 + Math.random() * 0.03) * vel, t + 0.01);
        g2.gain.exponentialRampToValueAtTime(0.0002, t + 0.65 + Math.random() * 0.3);
        o2.connect(g2); g2.connect(out); o2.start(t); o2.stop(t + 0.8);

        var p3o = c.createOscillator(); p3o.type = 'sine'; p3o.frequency.setValueAtTime(f * 3.01, t);
        var p3g = c.createGain();
        p3g.gain.setValueAtTime(0.0001, t);
        p3g.gain.linearRampToValueAtTime(0.022 * vel, t + 0.012);
        p3g.gain.exponentialRampToValueAtTime(0.0002, t + 0.4);
        p3o.connect(p3g); p3g.connect(out); p3o.start(t); p3o.stop(t + 0.45);
      } else if (inst === 'flute') {
        o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f * 0.982, t);
        o.frequency.exponentialRampToValueAtTime(f, t + 0.1);
        lfo = c.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 4.1 + R * 1.7;
        lfoG = c.createGain(); lfoG.gain.setValueAtTime(0, t);
        lfoG.gain.linearRampToValueAtTime(f * (0.0026 + Math.random() * 0.0018), t + 0.3);
        lfo.connect(lfoG); lfoG.connect(o.frequency);
        lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = (2500 + R * 1100) * (0.65 + 0.7 * vel);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.17 * vel, t + 0.05);
        g.gain.setValueAtTime(0.16 * vel, t + 1.15);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 3.0);
        var fo2 = c.createOscillator(); fo2.type = 'triangle'; fo2.frequency.setValueAtTime(f * 2, t);
        var fo2g = c.createGain(); fo2g.gain.setValueAtTime(0.0001, t);
        fo2g.gain.linearRampToValueAtTime(0.028 * vel, t + 0.08);
        fo2g.gain.exponentialRampToValueAtTime(0.0002, t + 1.4);
        o.connect(lp); fo2.connect(fo2g); fo2g.connect(lp); lp.connect(g); g.connect(out);
        o.start(t); o.stop(t + 3.1); fo2.start(t); fo2.stop(t + 3.1);
        lfo.start(t); lfo.stop(t + 3.1);
        var fkNc = c.createBufferSource(); fkNc.buffer = noiseBuf;
        var fkBp = c.createBiquadFilter(); fkBp.type = 'bandpass'; fkBp.frequency.value = 3400; fkBp.Q.value = 1.6;
        var fkNg = c.createGain(); fkNg.gain.setValueAtTime(0.02 * vel, t); fkNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.03);
        fkNc.connect(fkBp); fkBp.connect(fkNg); fkNg.connect(out); fkNc.start(t); fkNc.stop(t + 0.04);
        var flN = c.createBufferSource(); flN.buffer = noiseBuf;
        var flHp = c.createBiquadFilter(); flHp.type = 'highpass'; flHp.frequency.value = 2200;
        var flNg = c.createGain();
        flNg.gain.setValueAtTime(0.0001, t);
        flNg.gain.linearRampToValueAtTime((0.025 + Math.random() * 0.012) * vel, t + 0.09);
        flNg.gain.setValueAtTime((0.016 + Math.random() * 0.008) * vel, t + 1.0);
        flNg.gain.exponentialRampToValueAtTime(0.0002, t + 2.2);
        flN.connect(flHp); flHp.connect(flNg); flNg.connect(out); flN.start(t); flN.stop(t + 2.3);
        var fl2o = c.createOscillator(); fl2o.type = 'sine'; fl2o.frequency.setValueAtTime(f * 2, t);
        var fl2g = c.createGain();
        fl2g.gain.setValueAtTime(0.0001, t);
        fl2g.gain.linearRampToValueAtTime(0.042 * vel, t + 0.06);
        fl2g.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
        fl2o.connect(fl2g); fl2g.connect(out); fl2o.start(t); fl2o.stop(t + 1.1);
      } else if (inst === 'ep') {
        o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f, t);
        o2 = c.createOscillator(); o2.type = 'sine'; o2.frequency.setValueAtTime(f * 2, t);
        var modG = c.createGain();
        modG.gain.setValueAtTime(f * 1.4, t);
        modG.gain.exponentialRampToValueAtTime(Math.max(1, f * 0.12), t + 0.55);
        o2.connect(modG); modG.connect(o.frequency);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.17 * vel, t + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0004, t + 1.45);
        o.connect(g); g.connect(out);
        o.start(t); o2.start(t); o.stop(t + 1.8); o2.stop(t + 1.8);
      } else if (inst === 'bell') {
        /* 钟琴 Glockenspiel：金属棒的非谐泛音，起音清脆、高频衰减更快 */
        var gparts = [[1, 0.17, 2.0], [2.76, 0.10, 1.2], [5.40, 0.055, 0.68], [8.93, 0.025, 0.4], [13.34, 0.010, 0.22]];
        var gbright = 0.55 + 0.55 * vel;
        for (var gi = 0; gi < gparts.length; gi++) {
          var gFreq = f * gparts[gi][0];
          if (gFreq > c.sampleRate * 0.42) continue;   /* 防止高音区泛音混叠 */
          var go = c.createOscillator(); go.type = 'sine';
          go.frequency.setValueAtTime(gFreq * (1 + (Math.random() - 0.5) * 0.0009), t);
          var gg = c.createGain();
          gg.gain.setValueAtTime(0.0001, t);
          gg.gain.linearRampToValueAtTime(gparts[gi][1] * vel * (gi === 0 ? 1 : gbright), t + 0.002);
          gg.gain.exponentialRampToValueAtTime(0.0002, t + gparts[gi][2] * (0.9 + 0.2 * Math.random()));
          go.connect(gg); gg.connect(out);
          go.start(t); go.stop(t + gparts[gi][2] + 0.1);
        }
        var gN = c.createBufferSource(); gN.buffer = noiseBuf;
        var gBp = c.createBiquadFilter(); gBp.type = 'bandpass';
        gBp.frequency.value = Math.min(9500, Math.max(3200, f * 6)); gBp.Q.value = 1.5;
        var gNg = c.createGain();
        gNg.gain.setValueAtTime(0.016 * vel, t);
        gNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.022);
        gN.connect(gBp); gBp.connect(gNg); gNg.connect(out);
        gN.start(t); gN.stop(t + 0.06);
      } else if (inst === 'handpan') {
        var hparts = [[1, 0.2 * vel, 3.0], [2, 0.07 * vel, 2.0], [3, 0.03 * vel, 1.3], [4.1, 0.015 * vel, 0.8], [5.4, 0.008 * vel, 0.5], [7.1, 0.004 * vel, 0.3]];
        for (var hpi = 0; hpi < hparts.length; hpi++) {
          var hpo = c.createOscillator(); hpo.type = 'sine';
          hpo.frequency.setValueAtTime(f * hparts[hpi][0], t);
          var hpg = c.createGain();
          hpg.gain.setValueAtTime(0.0001, t);
          hpg.gain.linearRampToValueAtTime(hparts[hpi][1], t + 0.008);
          hpg.gain.exponentialRampToValueAtTime(0.0002, t + hparts[hpi][2]);
          hpo.connect(hpg); hpg.connect(out);
          hpo.start(t); hpo.stop(t + hparts[hpi][2] + 0.1);
        }
      } else if (inst === 'marimba') {
        var mparts = [[1, 0.24 * vel, 1.05], [3, 0.085 * vel, 0.55], [6, 0.035 * vel, 0.28], [10, 0.016 * vel, 0.16], [15, 0.008 * vel, 0.1]];
        for (var mi = 0; mi < mparts.length; mi++) {
          var mFreq = f * mparts[mi][0];
          if (mFreq > c.sampleRate * 0.42) continue;
          var mo = c.createOscillator(); mo.type = 'sine';
          mo.frequency.setValueAtTime(mFreq, t);
          var mg2 = c.createGain();
          mg2.gain.setValueAtTime(0.0001, t);
          mg2.gain.linearRampToValueAtTime(mparts[mi][1] * (0.8 + Math.random() * 0.4), t + 0.004);
          mg2.gain.exponentialRampToValueAtTime(0.0002, t + mparts[mi][2]);
          mo.connect(mg2); mg2.connect(out);
          mo.start(t); mo.stop(t + mparts[mi][2] + 0.05);
        }
      } else if (inst === 'lyre') {
        var lyLp = c.createBiquadFilter(); lyLp.type = 'lowpass'; lyLp.frequency.value = Math.min(9000, f * 12) * (0.75 + 0.35 * vel);
        var lyBody = c.createBiquadFilter(); lyBody.type = 'peaking'; lyBody.frequency.value = Math.min(1200, f * 2); lyBody.Q.value = 1; lyBody.gain.value = 5;
        var lyParts = [[1, 0.19, 3.6], [2, 0.085, 2.6], [3, 0.05, 1.8], [4, 0.028, 1.2], [5, 0.014, 0.85], [6, 0.008, 0.6], [8, 0.004, 0.4]];
        for (var lyi = 0; lyi < lyParts.length; lyi++) {
          var lyo = c.createOscillator(); lyo.type = 'sine';
          lyo.frequency.setValueAtTime(f * lyParts[lyi][0] * (1 + (Math.random() - 0.5) * 0.0012), t);
          var lyg = c.createGain();
          lyg.gain.setValueAtTime(0.0001, t);
          lyg.gain.linearRampToValueAtTime(lyParts[lyi][1] * vel * (0.85 + Math.random() * 0.3), t + 0.004);
          lyg.gain.exponentialRampToValueAtTime(0.0002, t + lyParts[lyi][2] * (0.9 + Math.random() * 0.2));
          lyo.connect(lyg); lyg.connect(lyLp);
          lyo.start(t); lyo.stop(t + lyParts[lyi][2] + 0.2);
        }
        lyLp.connect(lyBody); lyBody.connect(out);
        var lyN = c.createBufferSource(); lyN.buffer = noiseBuf;
        var lyBp = c.createBiquadFilter(); lyBp.type = 'bandpass'; lyBp.frequency.value = Math.min(6000, f * 5); lyBp.Q.value = 1.2;
        var lyNg = c.createGain(); lyNg.gain.setValueAtTime(0.0001, t);
        lyNg.gain.linearRampToValueAtTime(0.03 * vel, t + 0.003);
        lyNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.05);
        lyN.connect(lyBp); lyBp.connect(lyNg); lyNg.connect(out); lyN.start(t); lyN.stop(t + 0.06);
      } else if (inst === 'flowzither') {
        var fzLp = c.createBiquadFilter(); fzLp.type = 'lowpass'; fzLp.frequency.value = Math.min(8000, f * 10) * (0.7 + 0.4 * vel);
        var fzParts = [[1, 0.17, 3.2], [2, 0.1, 2.2], [3, 0.06, 1.5], [4, 0.035, 1.0], [5, 0.018, 0.7], [7, 0.009, 0.45]];
        for (var fzi = 0; fzi < fzParts.length; fzi++) {
          var fzo = c.createOscillator(); fzo.type = fzi % 2 === 0 ? 'triangle' : 'sine';
          fzo.frequency.setValueAtTime(f * fzParts[fzi][0] * (1 + (Math.random() - 0.5) * 0.0018), t);
          var fzg = c.createGain();
          fzg.gain.setValueAtTime(0.0001, t);
          fzg.gain.linearRampToValueAtTime(fzParts[fzi][1] * vel * (0.85 + Math.random() * 0.3), t + 0.004);
          fzg.gain.exponentialRampToValueAtTime(0.0002, t + fzParts[fzi][2] * (0.9 + Math.random() * 0.25));
          fzo.connect(fzg); fzg.connect(fzLp);
          fzo.start(t); fzo.stop(t + fzParts[fzi][2] + 0.2);
        }
        fzLp.connect(out);
        var fzN = c.createBufferSource(); fzN.buffer = noiseBuf;
        var fzBp = c.createBiquadFilter(); fzBp.type = 'bandpass'; fzBp.frequency.value = Math.min(5200, f * 4); fzBp.Q.value = 1.5;
        var fzNg = c.createGain(); fzNg.gain.setValueAtTime(0.0001, t);
        fzNg.gain.linearRampToValueAtTime(0.028 * vel, t + 0.003);
        fzNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.04);
        fzN.connect(fzBp); fzBp.connect(fzNg); fzNg.connect(out); fzN.start(t); fzN.stop(t + 0.05);
      } else if (inst === 'clarinet') {
        /* 单簧管：柱形管奇次泛音 1/3/5/7，暖而空 */
        var clParts = [[1, 0.16], [3, 0.08], [5, 0.038], [7, 0.018], [9, 0.009]];
        var clVib = c.createOscillator(); clVib.type = 'sine'; clVib.frequency.value = 4.8 + R * 1.2;
        var clVibG = c.createGain(); clVibG.gain.setValueAtTime(0, t);
        clVibG.gain.linearRampToValueAtTime(f * 0.0018, t + 0.3);
        clVib.connect(clVibG);
        var clLp = c.createBiquadFilter(); clLp.type = 'lowpass';
        clLp.frequency.value = Math.min(3800, f * 8) * (0.75 + 0.6 * vel); clLp.Q.value = 0.6;
        var clBus = c.createGain(); clBus.gain.value = 1;
        for (var cli = 0; cli < clParts.length; cli++) {
          var clo = c.createOscillator(); clo.type = 'sine';
          clo.frequency.setValueAtTime(f * clParts[cli][0], t);
          clVibG.connect(clo.frequency);
          var clg = c.createGain(); clg.gain.value = clParts[cli][1] * (0.85 + Math.random() * 0.3);
          clo.connect(clg); clg.connect(clLp);
          clo.start(t); clo.stop(t + 3.0);
        }
        clLp.connect(clBus);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.3 * vel, t + 0.05);
        g.gain.setValueAtTime(0.26 * vel, t + 1.1);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 3.0);
        clBus.connect(g); g.connect(out);
        clVib.start(t); clVib.stop(t + 3.1);
      } else if (inst === 'guzheng') {
        /* 真古筝：拨弦噪声 + 双弦 + 琴体共鸣 + 轻揉弦 */
        var zNoise = c.createBufferSource(); zNoise.buffer = noiseBuf;
        var zBp = c.createBiquadFilter(); zBp.type = 'bandpass'; zBp.frequency.value = Math.min(5200, f * 5); zBp.Q.value = 1.1;
        var zNg = c.createGain();
        zNg.gain.setValueAtTime(0.09 * vel, t);
        zNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.04);
        zNoise.connect(zBp); zBp.connect(zNg); zNg.connect(out);
        zNoise.start(t); zNoise.stop(t + 0.05);
        o = c.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(f * 1.004, t);
        o2 = c.createOscillator(); o2.type = 'sine'; o2.frequency.setValueAtTime(f * 2.002, t);
        var zVib = c.createOscillator(); zVib.type = 'sine'; zVib.frequency.value = 5.6;
        var zVibG = c.createGain(); zVibG.gain.value = f * 0.004;
        zVib.connect(zVibG); zVibG.connect(o.frequency);
        var zBody = c.createBiquadFilter(); zBody.type = 'peaking'; zBody.frequency.value = Math.min(2600, f * 2.6); zBody.Q.value = 1.4; zBody.gain.value = 5;
        var zLp = c.createBiquadFilter(); zLp.type = 'lowpass'; zLp.frequency.setValueAtTime(Math.min(6500, f * 7), t);
        zLp.frequency.exponentialRampToValueAtTime(Math.max(600, f * 2.2), t + 0.9);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.21 * vel, t + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 2.0);
        o.connect(zBody); o2.connect(zBody); zBody.connect(zLp); zLp.connect(g); g.connect(out);
        var zPart = [[3.01, 0.05, 1.1], [4.02, 0.026, 0.7], [5.03, 0.014, 0.45], [6.05, 0.008, 0.3]];
        for (var zpi = 0; zpi < zPart.length; zpi++) {
          var zpo = c.createOscillator(); zpo.type = 'sine';
          zpo.frequency.setValueAtTime(f * zPart[zpi][0], t);
          var zpg = c.createGain();
          zpg.gain.setValueAtTime(0.0001, t);
          zpg.gain.linearRampToValueAtTime(zPart[zpi][1] * (0.72 + Math.random() * 0.56) * vel, t + 0.006);
          zpg.gain.exponentialRampToValueAtTime(0.0002, t + zPart[zpi][2]);
          zpo.connect(zpg); zpg.connect(out); zpo.start(t); zpo.stop(t + zPart[zpi][2] + 0.05);
        }
        o.start(t); o2.start(t); o.stop(t + 2.1); o2.stop(t + 2.1); zVib.start(t); zVib.stop(t + 2.1);
        try { o.frequency.exponentialRampToValueAtTime(f * 0.993, t + 1.1); } catch (e) {}
      } else if (inst === 'pipa') {
        /* 真琵琶：明亮拨弦 + 轮指颤音 + 短促噪声 */
        var pNoise = c.createBufferSource(); pNoise.buffer = noiseBuf;
        var pBp = c.createBiquadFilter(); pBp.type = 'bandpass'; pBp.frequency.value = Math.min(4200, f * 4); pBp.Q.value = 1.4;
        var pNg = c.createGain();
        pNg.gain.setValueAtTime(0.1 * vel, t);
        pNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.035);
        pNoise.connect(pBp); pBp.connect(pNg); pNg.connect(out);
        pNoise.start(t); pNoise.stop(t + 0.045);
        o = c.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(f, t);
        o2 = c.createOscillator(); o2.type = 'sawtooth'; o2.frequency.setValueAtTime(f * 1.001, t);
        var pF = c.createBiquadFilter(); pF.type = 'bandpass'; pF.frequency.value = Math.min(3000, f * 2.4) * (0.88 + Math.random() * 0.24); pF.Q.value = 1.6 + Math.random() * 0.5;
        var pTrem = c.createOscillator(); pTrem.type = 'sine'; pTrem.frequency.value = 7.5;
        var pTremG = c.createGain(); pTremG.gain.value = 0.06 * vel;
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.2 * vel, t + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 0.85);
        pTrem.connect(pTremG); pTremG.connect(g.gain);
        o.connect(pF); o2.connect(pF); pF.connect(g); g.connect(out);
        o.start(t); o2.start(t); o.stop(t + 0.95); o2.stop(t + 0.95); pTrem.start(t); pTrem.stop(t + 0.95);
        var pPart = [[2.01, 0.07, 0.55], [3.03, 0.04, 0.4], [4.05, 0.02, 0.28], [5.08, 0.011, 0.2]];
        for (var ppi = 0; ppi < pPart.length; ppi++) {
          var ppo = c.createOscillator(); ppo.type = 'sine';
          ppo.frequency.setValueAtTime(f * pPart[ppi][0], t);
          var ppg = c.createGain();
          ppg.gain.setValueAtTime(0.0001, t);
          ppg.gain.linearRampToValueAtTime(pPart[ppi][1] * vel, t + 0.004);
          ppg.gain.exponentialRampToValueAtTime(0.0002, t + pPart[ppi][2]);
          ppo.connect(ppg); ppg.connect(out); ppo.start(t); ppo.stop(t + pPart[ppi][2] + 0.05);
        }
      } else if (inst === 'bianzhong') {
        /* 编钟：青铜钟两个基音、非谐泛音、长余韵与缓慢拍频 */
        var bzBase = f * 0.5;
        var bzParts = [[1, 0.16, 3.1], [2.03, 0.082, 2.3], [2.42, 0.055, 1.8], [3.02, 0.032, 1.25], [4.18, 0.017, 0.85], [5.43, 0.009, 0.55]];
        for (var bzi = 0; bzi < bzParts.length; bzi++) {
          var bzo = c.createOscillator(); bzo.type = 'sine';
          bzo.frequency.setValueAtTime(bzBase * bzParts[bzi][0] * (1 + (Math.random() - 0.5) * 0.003), t);
          var bzg = c.createGain();
          bzg.gain.setValueAtTime(0.0001, t);
          bzg.gain.linearRampToValueAtTime(bzParts[bzi][1] * vel, t + 0.004);
          bzg.gain.exponentialRampToValueAtTime(0.0002, t + bzParts[bzi][2] * (0.92 + 0.16 * Math.random()));
          bzo.connect(bzg); bzg.connect(out);
          bzo.start(t); bzo.stop(t + bzParts[bzi][2] + 0.1);
        }
        var bzBeat = c.createOscillator(); bzBeat.type = 'sine';
        bzBeat.frequency.setValueAtTime(bzBase * 1.006, t);
        var bzBeatG = c.createGain();
        bzBeatG.gain.setValueAtTime(0.0001, t);
        bzBeatG.gain.linearRampToValueAtTime(0.030 * vel, t + 0.01);
        bzBeatG.gain.exponentialRampToValueAtTime(0.0002, t + 2.6);
        bzBeat.connect(bzBeatG); bzBeatG.connect(out);
        bzBeat.start(t); bzBeat.stop(t + 2.7);
      } else if (inst === 'oboe') {
        /* 双簧管：强奇偶泛音 + 1.3k 鼻音共振 */
        var obLp = c.createBiquadFilter(); obLp.type = 'lowpass';
        obLp.frequency.value = Math.min(5600, f * 6) * (0.8 + 0.4 * vel); obLp.Q.value = 1.1;
        var obF1 = c.createBiquadFilter(); obF1.type = 'peaking'; obF1.frequency.value = 1300; obF1.Q.value = 1.7; obF1.gain.value = 7;
        var obF2 = c.createBiquadFilter(); obF2.type = 'peaking'; obF2.frequency.value = 2900; obF2.Q.value = 1.4; obF2.gain.value = 5;
        var obVib = c.createOscillator(); obVib.type = 'sine'; obVib.frequency.value = 5.0 + R * 0.8;
        var obVibG = c.createGain(); obVibG.gain.setValueAtTime(0, t); obVibG.gain.linearRampToValueAtTime(f * 0.0042, t + 0.35);
        obVib.connect(obVibG);
        var obA = c.createOscillator(); obA.type = 'sawtooth'; obA.frequency.setValueAtTime(f, t); obVibG.connect(obA.frequency);
        var obB = c.createOscillator(); obB.type = 'square'; obB.frequency.setValueAtTime(f * 1.002, t); obVibG.connect(obB.frequency);
        var obBg = c.createGain(); obBg.gain.value = 0.22;
        g = c.createGain();
        var obHold = Math.max(0.3, holdDur || 1.2);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.13 * vel, t + 0.035);
        g.gain.setValueAtTime(0.115 * vel, t + Math.max(0.1, obHold - 0.25));
        g.gain.exponentialRampToValueAtTime(0.0003, t + obHold + 0.35);
        obA.connect(obLp); obB.connect(obBg); obBg.connect(obLp); obLp.connect(obF1); obF1.connect(obF2); obF2.connect(g); g.connect(out);
        obA.start(t); obB.start(t); obVib.start(t); obA.stop(t + obHold + 0.5); obB.stop(t + obHold + 0.5); obVib.stop(t + obHold + 0.5);
      } else if (inst === 'bassoon') {
        /* 巴松：低音木管，暗而厚，带簧片噪声 */
        var bsLp2 = c.createBiquadFilter(); bsLp2.type = 'lowpass'; bsLp2.frequency.value = Math.min(2400, f * 7) * (0.8 + 0.4 * vel); bsLp2.Q.value = 1.0;
        var bsF = c.createBiquadFilter(); bsF.type = 'peaking'; bsF.frequency.value = 460; bsF.Q.value = 1.1; bsF.gain.value = 6;
        var bsO = c.createOscillator(); bsO.type = 'sawtooth'; bsO.frequency.setValueAtTime(f, t);
        var bsO2 = c.createOscillator(); bsO2.type = 'triangle'; bsO2.frequency.setValueAtTime(f * 0.5, t);
        var bsG2 = c.createGain(); bsG2.gain.value = 0.35;
        g = c.createGain();
        var bsHold = Math.max(0.35, holdDur || 1.2);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.16 * vel, t + 0.05);
        g.gain.setValueAtTime(0.14 * vel, t + Math.max(0.12, bsHold - 0.3));
        g.gain.exponentialRampToValueAtTime(0.0003, t + bsHold + 0.4);
        bsO.connect(bsLp2); bsO2.connect(bsG2); bsG2.connect(bsLp2); bsLp2.connect(bsF); bsF.connect(g); g.connect(out);
        bsO.start(t); bsO2.start(t); bsO.stop(t + bsHold + 0.5); bsO2.stop(t + bsHold + 0.5);
        var bsN2 = c.createBufferSource(); bsN2.buffer = noiseBuf;
        var bsBp2 = c.createBiquadFilter(); bsBp2.type = 'bandpass'; bsBp2.frequency.value = 900; bsBp2.Q.value = 1.2;
        var bsNg2 = c.createGain(); bsNg2.gain.setValueAtTime(0.02 * vel, t); bsNg2.gain.exponentialRampToValueAtTime(0.0002, t + 0.12);
        bsN2.connect(bsBp2); bsBp2.connect(bsNg2); bsNg2.connect(g); bsN2.start(t); bsN2.stop(t + 0.15);
      } else if (inst === 'horn') {
        /* 圆号：柔和铜管，慢起音，低通偏暗 */
        var hnLp = c.createBiquadFilter(); hnLp.type = 'lowpass'; hnLp.frequency.value = Math.min(3200, f * 5) * (0.75 + 0.4 * vel); hnLp.Q.value = 0.8;
        var hnF = c.createBiquadFilter(); hnF.type = 'peaking'; hnF.frequency.value = 520; hnF.Q.value = 1.0; hnF.gain.value = 4;
        var hnVib = c.createOscillator(); hnVib.type = 'sine'; hnVib.frequency.value = 4.4 + R * 0.6;
        var hnVibG = c.createGain(); hnVibG.gain.setValueAtTime(0, t); hnVibG.gain.linearRampToValueAtTime(f * 0.0032, t + 0.5);
        hnVib.connect(hnVibG);
        var hnO = c.createOscillator(); hnO.type = 'sawtooth'; hnO.frequency.setValueAtTime(f * 0.997, t); hnVibG.connect(hnO.frequency);
        var hnO2 = c.createOscillator(); hnO2.type = 'square'; hnO2.frequency.setValueAtTime(f, t);
        var hnG2 = c.createGain(); hnG2.gain.value = 0.18;
        g = c.createGain();
        var hnHold = Math.max(0.4, holdDur || 1.2);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.115 * vel, t + 0.075);
        g.gain.setValueAtTime(0.10 * vel, t + Math.max(0.15, hnHold - 0.3));
        g.gain.exponentialRampToValueAtTime(0.0003, t + hnHold + 0.45);
        hnO.connect(hnLp); hnO2.connect(hnG2); hnG2.connect(hnLp); hnLp.connect(hnF); hnF.connect(g); g.connect(out);
        hnO.start(t); hnO2.start(t); hnVib.start(t); hnO.stop(t + hnHold + 0.6); hnO2.stop(t + hnHold + 0.6); hnVib.stop(t + hnHold + 0.6);
      } else if (inst === 'celesta') {
        /* 钢片琴：柔和金属片，起音轻、泛音短 */
        var ceParts = [[1, 0.16, 1.8], [4.02, 0.055, 0.7], [9.9, 0.018, 0.3]];
        for (var cei = 0; cei < ceParts.length; cei++) {
          var ceF = f * ceParts[cei][0];
          if (ceF > c.sampleRate * 0.42) continue;
          var ceO = c.createOscillator(); ceO.type = 'sine';
          ceO.frequency.setValueAtTime(ceF, t);
          var ceG = c.createGain();
          ceG.gain.setValueAtTime(0.0001, t);
          ceG.gain.linearRampToValueAtTime(ceParts[cei][1] * vel, t + 0.004);
          ceG.gain.exponentialRampToValueAtTime(0.0002, t + ceParts[cei][2]);
          ceO.connect(ceG); ceG.connect(out);
          ceO.start(t); ceO.stop(t + ceParts[cei][2] + 0.1);
        }
      } else if (inst === 'harpsichord') {
        /* 古钢琴：明亮拨弦，无力度层次 */
        var hcLp = c.createBiquadFilter(); hcLp.type = 'lowpass';
        hcLp.frequency.value = Math.min(7200, f * 8); hcLp.Q.value = 0.7;
        var hcHp = c.createBiquadFilter(); hcHp.type = 'highpass'; hcHp.frequency.value = 220;
        var hcParts = [[1, 0.16, 1.35, 'sawtooth'], [2.006, 0.07, 0.75, 'triangle'], [3.01, 0.035, 0.45, 'sine']];
        for (var hci = 0; hci < hcParts.length; hci++) {
          var hco = c.createOscillator(); hco.type = hcParts[hci][3];
          hco.frequency.setValueAtTime(f * hcParts[hci][0] * (1 + (Math.random() - 0.5) * 0.002), t);
          var hcg = c.createGain();
          hcg.gain.setValueAtTime(0.0001, t);
          hcg.gain.linearRampToValueAtTime(hcParts[hci][1] * vel, t + 0.002);
          hcg.gain.exponentialRampToValueAtTime(0.0002, t + hcParts[hci][2] * (0.9 + 0.2 * Math.random()));
          hco.connect(hcg); hcg.connect(hcHp); hco.start(t); hco.stop(t + hcParts[hci][2] + 0.1);
        }
        hcHp.connect(hcLp); hcLp.connect(out);
      } else if (inst === 'kalimba') {
        /* 卡林巴：金属簧片，泛音偏亮、衰减快 */
        var kbParts = [[1, 0.18, 1.15], [2.32, 0.05, 0.5], [4.65, 0.022, 0.26], [7.2, 0.008, 0.14]];
        for (var kbi = 0; kbi < kbParts.length; kbi++) {
          var kbF = f * kbParts[kbi][0];
          if (kbF > c.sampleRate * 0.42) continue;
          var kbo = c.createOscillator(); kbo.type = 'sine';
          kbo.frequency.setValueAtTime(kbF * (1 + (Math.random() - 0.5) * 0.001), t);
          var kbg = c.createGain();
          kbg.gain.setValueAtTime(0.0001, t);
          kbg.gain.linearRampToValueAtTime(kbParts[kbi][1] * vel, t + 0.003);
          kbg.gain.exponentialRampToValueAtTime(0.0002, t + kbParts[kbi][2]);
          kbo.connect(kbg); kbg.connect(out); kbo.start(t); kbo.stop(t + kbParts[kbi][2] + 0.1);
        }
      } else if (inst === 'ocarina') {
        /* 陶笛：圆润空腔音，气息明显 */
        var ocHold = Math.max(0.3, holdDur || 1.1);
        var ocLp = c.createBiquadFilter(); ocLp.type = 'lowpass'; ocLp.frequency.value = Math.min(3800, f * 8); ocLp.Q.value = 0.7;
        var ocO = c.createOscillator(); ocO.type = 'sine'; ocO.frequency.setValueAtTime(f, t);
        var ocO2 = c.createOscillator(); ocO2.type = 'triangle'; ocO2.frequency.setValueAtTime(f * 2.002, t);
        var ocG2 = c.createGain(); ocG2.gain.value = 0.18;
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.14 * vel, t + 0.045);
        g.gain.setValueAtTime(0.125 * vel, t + Math.max(0.12, ocHold - 0.25));
        g.gain.exponentialRampToValueAtTime(0.0003, t + ocHold + 0.4);
        ocO.connect(ocLp); ocO2.connect(ocG2); ocG2.connect(ocLp); ocLp.connect(g); g.connect(out);
        ocO.start(t); ocO2.start(t); ocO.stop(t + ocHold + 0.5); ocO2.stop(t + ocHold + 0.5);
        var ocN = c.createBufferSource(); ocN.buffer = noiseBuf;
        var ocBp = c.createBiquadFilter(); ocBp.type = 'bandpass'; ocBp.frequency.value = Math.min(4000, f * 3); ocBp.Q.value = 0.9;
        var ocNg = c.createGain();
        ocNg.gain.setValueAtTime(0.0001, t); ocNg.gain.linearRampToValueAtTime(0.02 * vel, t + 0.05);
        ocNg.gain.exponentialRampToValueAtTime(0.0002, t + ocHold * 0.8);
        ocN.connect(ocBp); ocBp.connect(ocNg); ocNg.connect(g); ocN.start(t); ocN.stop(t + ocHold);
      } else if (inst === 'shakuhachi') {
        /* 尺八：强气息、起音带下滑、颤音晚入 */
        var skHold = Math.max(0.3, holdDur || 1.2);
        var skLp = c.createBiquadFilter(); skLp.type = 'lowpass'; skLp.frequency.value = Math.min(5200, f * 7); skLp.Q.value = 0.8;
        var skVib = c.createOscillator(); skVib.type = 'sine'; skVib.frequency.value = 5.4 + R * 0.9;
        var skVibG = c.createGain(); skVibG.gain.setValueAtTime(0, t); skVibG.gain.linearRampToValueAtTime(f * 0.006, t + 0.45);
        skVib.connect(skVibG);
        var skO = c.createOscillator(); skO.type = 'sine';
        skO.frequency.setValueAtTime(f * 0.985, t);
        skO.frequency.linearRampToValueAtTime(f, t + 0.12);
        skVibG.connect(skO.frequency);
        var skO2 = c.createOscillator(); skO2.type = 'triangle'; skO2.frequency.setValueAtTime(f * 2.001, t);
        var skG2 = c.createGain(); skG2.gain.value = 0.16;
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.13 * vel, t + 0.06);
        g.gain.setValueAtTime(0.115 * vel, t + Math.max(0.15, skHold - 0.25));
        g.gain.exponentialRampToValueAtTime(0.0003, t + skHold + 0.4);
        skO.connect(skLp); skO2.connect(skG2); skG2.connect(skLp); skLp.connect(g); g.connect(out);
        skO.start(t); skO2.start(t); skVib.start(t); skO.stop(t + skHold + 0.5); skO2.stop(t + skHold + 0.5); skVib.stop(t + skHold + 0.5);
        var skN = c.createBufferSource(); skN.buffer = noiseBuf;
        var skBp = c.createBiquadFilter(); skBp.type = 'bandpass'; skBp.frequency.value = Math.min(5200, f * 4); skBp.Q.value = 0.7;
        var skNg = c.createGain();
        skNg.gain.setValueAtTime(0.0001, t); skNg.gain.linearRampToValueAtTime(0.055 * vel, t + 0.04);
        skNg.gain.linearRampToValueAtTime(0.035 * vel, t + Math.max(0.2, skHold - 0.5));
        skNg.gain.exponentialRampToValueAtTime(0.0002, t + skHold + 0.2);
        skN.connect(skBp); skBp.connect(skNg); skNg.connect(g); skN.start(t); skN.stop(t + skHold + 0.3);
      } else if (inst === 'xun') {
        /* 埙：陶土腔体，暗、圆、气息重 */
        var xnHold = Math.max(0.3, holdDur || 1.2);
        var xnLp = c.createBiquadFilter(); xnLp.type = 'lowpass'; xnLp.frequency.value = Math.min(2400, f * 6); xnLp.Q.value = 0.7;
        var xnO = c.createOscillator(); xnO.type = 'sine'; xnO.frequency.setValueAtTime(f, t);
        var xnO2 = c.createOscillator(); xnO2.type = 'sine'; xnO2.frequency.setValueAtTime(f * 2.003, t);
        var xnG2 = c.createGain(); xnG2.gain.value = 0.12;
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.15 * vel, t + 0.06);
        g.gain.setValueAtTime(0.13 * vel, t + Math.max(0.15, xnHold - 0.3));
        g.gain.exponentialRampToValueAtTime(0.0003, t + xnHold + 0.4);
        xnO.connect(xnLp); xnO2.connect(xnG2); xnG2.connect(xnLp); xnLp.connect(g); g.connect(out);
        xnO.start(t); xnO2.start(t); xnO.stop(t + xnHold + 0.5); xnO2.stop(t + xnHold + 0.5);
        var xnN = c.createBufferSource(); xnN.buffer = noiseBuf;
        var xnBp = c.createBiquadFilter(); xnBp.type = 'bandpass'; xnBp.frequency.value = 700; xnBp.Q.value = 0.9;
        var xnNg = c.createGain();
        xnNg.gain.setValueAtTime(0.0001, t); xnNg.gain.linearRampToValueAtTime(0.03 * vel, t + 0.05);
        xnNg.gain.exponentialRampToValueAtTime(0.0002, t + xnHold * 0.85);
        xnN.connect(xnBp); xnBp.connect(xnNg); xnNg.connect(g); xnN.start(t); xnN.stop(t + xnHold);
      } else if (inst === 'sheng') {
        /* 笙：多簧片轻微失谐，带拍频 */
        var shHold = Math.max(0.3, holdDur || 1.2);
        var shLp = c.createBiquadFilter(); shLp.type = 'lowpass'; shLp.frequency.value = Math.min(5200, f * 7); shLp.Q.value = 0.9;
        var shF = c.createBiquadFilter(); shF.type = 'peaking'; shF.frequency.value = 1250; shF.Q.value = 1.2; shF.gain.value = 4;
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.11 * vel, t + 0.04);
        g.gain.setValueAtTime(0.10 * vel, t + Math.max(0.15, shHold - 0.3));
        g.gain.exponentialRampToValueAtTime(0.0003, t + shHold + 0.4);
        for (var shi = 0; shi < 3; shi++) {
          var sho = c.createOscillator(); sho.type = 'sawtooth';
          sho.frequency.setValueAtTime(f * (1 + (shi - 1) * 0.004), t);
          var shg = c.createGain(); shg.gain.value = shi === 1 ? 0.5 : 0.22;
          sho.connect(shg); shg.connect(shLp); sho.start(t); sho.stop(t + shHold + 0.5);
        }
        shLp.connect(shF); shF.connect(g); g.connect(out);
      } else if (inst === 'morin') {
        /* 马头琴：低音弓弦、鼻音重、颤音深 */
        var moHold = Math.max(0.35, holdDur || 1.2);
        var moLp = c.createBiquadFilter(); moLp.type = 'lowpass'; moLp.frequency.value = Math.min(4200, f * 6); moLp.Q.value = 0.8;
        var moF1 = c.createBiquadFilter(); moF1.type = 'peaking'; moF1.frequency.value = 820; moF1.Q.value = 1.3; moF1.gain.value = 6;
        var moVib = c.createOscillator(); moVib.type = 'sine'; moVib.frequency.value = 5.2 + R * 0.8;
        var moVibG = c.createGain(); moVibG.gain.setValueAtTime(0, t); moVibG.gain.linearRampToValueAtTime(f * 0.007, t + 0.4);
        moVib.connect(moVibG);
        var moO = c.createOscillator(); moO.type = 'sawtooth'; moO.frequency.setValueAtTime(f, t); moVibG.connect(moO.frequency);
        var moO2 = c.createOscillator(); moO2.type = 'triangle'; moO2.frequency.setValueAtTime(f * 0.5, t); moVibG.connect(moO2.frequency);
        var moG2 = c.createGain(); moG2.gain.value = 0.3;
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.15 * vel, t + 0.09);
        g.gain.setValueAtTime(0.13 * vel, t + Math.max(0.15, moHold - 0.3));
        g.gain.exponentialRampToValueAtTime(0.0003, t + moHold + 0.45);
        moO.connect(moLp); moO2.connect(moG2); moG2.connect(moLp); moLp.connect(moF1); moF1.connect(g); g.connect(out);
        moO.start(t); moO2.start(t); moVib.start(t); moO.stop(t + moHold + 0.6); moO2.stop(t + moHold + 0.6); moVib.stop(t + moHold + 0.6);
      } else if (inst === 'mandolin') {
        /* 曼陀林：双弦拨奏，明亮短促 */
        var mdLp = c.createBiquadFilter(); mdLp.type = 'lowpass'; mdLp.frequency.setValueAtTime(Math.min(8200, f * 9), t);
        mdLp.frequency.exponentialRampToValueAtTime(Math.min(2200, f * 3), t + 0.5);
        var mdHp = c.createBiquadFilter(); mdHp.type = 'highpass'; mdHp.frequency.value = 240;
        for (var mdi = 0; mdi < 2; mdi++) {
          var mdo = c.createOscillator(); mdo.type = 'sawtooth';
          mdo.frequency.setValueAtTime(f * (1 + (mdi ? 0.0035 : -0.0025)), t);
          var mdg = c.createGain();
          mdg.gain.setValueAtTime(0.0001, t);
          mdg.gain.linearRampToValueAtTime((mdi ? 0.07 : 0.10) * vel, t + 0.003);
          mdg.gain.exponentialRampToValueAtTime(0.0002, t + 0.9);
          mdo.connect(mdg); mdg.connect(mdHp); mdo.start(t); mdo.stop(t + 1.0);
        }
        mdHp.connect(mdLp); mdLp.connect(out);
        var mdN = c.createBufferSource(); mdN.buffer = noiseBuf;
        var mdBp = c.createBiquadFilter(); mdBp.type = 'bandpass'; mdBp.frequency.value = Math.min(6000, f * 5); mdBp.Q.value = 1.2;
        var mdNg = c.createGain(); mdNg.gain.setValueAtTime(0.03 * vel, t); mdNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.03);
        mdN.connect(mdBp); mdBp.connect(mdNg); mdNg.connect(out); mdN.start(t); mdN.stop(t + 0.05);
      } else if (inst === 'steeldrum') {
        /* 钢鼓：带谐波的金属盘，橡胶槌敲击 */
        var sdParts = [[1, 0.17, 1.9], [2.0, 0.06, 1.2], [3.0, 0.03, 0.8], [4.35, 0.015, 0.5], [5.6, 0.008, 0.35]];
        for (var sdi = 0; sdi < sdParts.length; sdi++) {
          var sdF = f * sdParts[sdi][0];
          if (sdF > c.sampleRate * 0.42) continue;
          var sdo = c.createOscillator(); sdo.type = 'sine';
          sdo.frequency.setValueAtTime(sdF, t);
          var sdg = c.createGain();
          sdg.gain.setValueAtTime(0.0001, t);
          sdg.gain.linearRampToValueAtTime(sdParts[sdi][1] * vel, t + 0.004);
          sdg.gain.exponentialRampToValueAtTime(0.0002, t + sdParts[sdi][2] * (0.9 + 0.2 * Math.random()));
          sdo.connect(sdg); sdg.connect(out); sdo.start(t); sdo.stop(t + sdParts[sdi][2] + 0.1);
        }
        var sdN = c.createBufferSource(); sdN.buffer = noiseBuf;
        var sdBp = c.createBiquadFilter(); sdBp.type = 'bandpass'; sdBp.frequency.value = 1800; sdBp.Q.value = 1.0;
        var sdNg = c.createGain(); sdNg.gain.setValueAtTime(0.02 * vel, t); sdNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.05);
        sdN.connect(sdBp); sdBp.connect(sdNg); sdNg.connect(out); sdN.start(t); sdN.stop(t + 0.07);
      } else if (inst === 'theremin') {
        /* 特雷门琴：慢起音、无敲击、颤音渐入 */
        var thHold = Math.max(0.5, holdDur || 1.4);
        var thVib = c.createOscillator(); thVib.type = 'sine'; thVib.frequency.value = 5.6 + R * 0.6;
        var thVibG = c.createGain();
        thVibG.gain.setValueAtTime(0, t);
        thVibG.gain.linearRampToValueAtTime(f * 0.009, t + 0.6);
        thVib.connect(thVibG);
        var thO = c.createOscillator(); thO.type = 'sine';
        thO.frequency.setValueAtTime(f * 0.97, t);
        thO.frequency.linearRampToValueAtTime(f, t + 0.25);
        thVibG.connect(thO.frequency);
        var thO2 = c.createOscillator(); thO2.type = 'sine'; thO2.frequency.setValueAtTime(f * 2, t);
        var thG2 = c.createGain(); thG2.gain.value = 0.1;
        var thLp = c.createBiquadFilter(); thLp.type = 'lowpass'; thLp.frequency.value = Math.min(6000, f * 9);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.13 * vel, t + 0.12);
        g.gain.setValueAtTime(0.12 * vel, t + Math.max(0.2, thHold - 0.3));
        g.gain.exponentialRampToValueAtTime(0.0003, t + thHold + 0.5);
        thO.connect(thLp); thO2.connect(thG2); thG2.connect(thLp); thLp.connect(g); g.connect(out);
        thO.start(t); thO2.start(t); thVib.start(t); thO.stop(t + thHold + 0.7); thO2.stop(t + thHold + 0.7); thVib.stop(t + thHold + 0.7);
      } else if (inst === 'harp') {
        var hpBody = c.createBiquadFilter(); hpBody.type = 'peaking';
        hpBody.frequency.value = Math.min(1600, f * 2.4); hpBody.Q.value = 1.1; hpBody.gain.value = 5;
        var hpLp = c.createBiquadFilter(); hpLp.type = 'lowpass';
        hpLp.frequency.value = Math.min(7000, f * 9) * (0.8 + 0.35 * vel);
        var hpParts = [[1, 0.17, 3.2], [2, 0.075, 2.3], [3, 0.042, 1.5], [4, 0.022, 1.0], [5, 0.011, 0.7], [6, 0.006, 0.5]];
        for (var hpi = 0; hpi < hpParts.length; hpi++) {
          var hpo = c.createOscillator(); hpo.type = 'sine';
          hpo.frequency.setValueAtTime(f * hpParts[hpi][0] * (1 + (Math.random() - 0.5) * 0.0016), t);
          var hpg = c.createGain();
          hpg.gain.setValueAtTime(0.0001, t);
          hpg.gain.linearRampToValueAtTime(hpParts[hpi][1] * vel * (0.82 + Math.random() * 0.36), t + 0.006);
          hpg.gain.exponentialRampToValueAtTime(0.0002, t + hpParts[hpi][2] * (0.85 + Math.random() * 0.3));
          hpo.connect(hpg); hpg.connect(hpBody);
          hpo.start(t); hpo.stop(t + hpParts[hpi][2] + 0.2);
        }
        hpBody.connect(hpLp); hpLp.connect(out);
        var hpN = c.createBufferSource(); hpN.buffer = noiseBuf;
        var hpF = c.createBiquadFilter(); hpF.type = 'bandpass'; hpF.frequency.value = Math.min(5000, f * 4); hpF.Q.value = 1;
        var hpNG = c.createGain(); hpNG.gain.setValueAtTime(0.025 * vel, t);
        hpNG.gain.exponentialRampToValueAtTime(0.0002, t + 0.06);
        hpN.connect(hpF); hpF.connect(hpNG); hpNG.connect(out); hpN.start(t); hpN.stop(t + 0.07);
      } else if (inst === 'violin') {
        var viLp = c.createBiquadFilter(); viLp.type = 'lowpass';
        viLp.frequency.value = Math.min(3400, 1200 + f * 1.8) * (0.8 + 0.4 * vel);
        var viForm = c.createBiquadFilter(); viForm.type = 'peaking';
        viForm.frequency.value = Math.min(1400, f * 2); viForm.Q.value = 1.2; viForm.gain.value = 5;
        var viVib = c.createOscillator(); viVib.type = 'sine'; viVib.frequency.value = 5.0 + Math.random() * 1.2;
        var viVibG = c.createGain(); viVibG.gain.setValueAtTime(0, t);
        viVibG.gain.linearRampToValueAtTime(f * 0.0035, t + 0.35);
        viVib.connect(viVibG);
        var viBus = c.createGain(); viBus.gain.value = 0.28;
        var viDet = [-0.004, 0.0, 0.0045];
        for (var vii2 = 0; vii2 < viDet.length; vii2++) {
          var vio = c.createOscillator(); vio.type = 'sawtooth';
          vio.frequency.setValueAtTime(f * (1 + viDet[vii2]), t);
          viVibG.connect(vio.frequency); vio.connect(viLp); vio.start(t); vio.stop(t + 2.8);
        }
        viLp.connect(viForm); viForm.connect(viBus);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.16 * vel, t + 0.14);
        g.gain.setValueAtTime(0.14 * vel, t + 1.4);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 2.7);
        viBus.connect(g); g.connect(out);
        var viN = c.createBufferSource(); viN.buffer = noiseBuf;
        var viBp = c.createBiquadFilter(); viBp.type = 'bandpass'; viBp.frequency.value = 2100; viBp.Q.value = 1.1;
        var viNg = c.createGain(); viNg.gain.setValueAtTime(0.02 * vel, t);
        viNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.4);
        viN.connect(viBp); viBp.connect(viNg); viNg.connect(out); viN.start(t); viN.stop(t + 0.42);
        viVib.start(t); viVib.stop(t + 2.8);
      } else if (inst === 'piccolo') {
        var piLp = c.createBiquadFilter(); piLp.type = 'lowpass';
        piLp.frequency.value = (4200 + Math.random() * 2200) * (0.7 + 0.5 * vel);
        o = c.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(f * 0.99, t);
        o.frequency.exponentialRampToValueAtTime(f, t + 0.05);
        o2 = c.createOscillator(); o2.type = 'triangle'; o2.frequency.setValueAtTime(f * 2, t);
        var piVib = c.createOscillator(); piVib.type = 'sine'; piVib.frequency.value = 5.4 + Math.random();
        var piVibG = c.createGain(); piVibG.gain.setValueAtTime(0, t);
        piVibG.gain.linearRampToValueAtTime(f * 0.003, t + 0.25);
        piVib.connect(piVibG); piVibG.connect(o.frequency);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.11 * vel, t + 0.05);
        g.gain.setValueAtTime(0.1 * vel, t + 0.8);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 2.2);
        o.connect(piLp); o2.connect(piLp); piLp.connect(g); g.connect(out);
        o.start(t); o2.start(t); o.stop(t + 2.3); o2.stop(t + 2.3);
        piVib.start(t); piVib.stop(t + 2.3);
        var piN = c.createBufferSource(); piN.buffer = noiseBuf;
        var piHp = c.createBiquadFilter(); piHp.type = 'highpass'; piHp.frequency.value = 3200;
        var piNg = c.createGain(); piNg.gain.setValueAtTime(0.015 * vel, t);
        piNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.15);
        piN.connect(piHp); piHp.connect(piNg); piNg.connect(out); piN.start(t); piN.stop(t + 0.17);
      } else if (inst === 'sax') {
        var sxLp = c.createBiquadFilter(); sxLp.type = 'lowpass'; sxLp.frequency.value = 2600 * (0.7 + 0.4 * vel); sxLp.Q.value = 1.2;
        var sxF1 = c.createBiquadFilter(); sxF1.type = 'peaking'; sxF1.frequency.value = 850; sxF1.Q.value = 1.4; sxF1.gain.value = 7;
        var sxF2 = c.createBiquadFilter(); sxF2.type = 'peaking'; sxF2.frequency.value = 1600; sxF2.Q.value = 1.2; sxF2.gain.value = 5;
        var sxVib = c.createOscillator(); sxVib.type = 'sine'; sxVib.frequency.value = 4.8 + Math.random() * 0.8;
        var sxVibG = c.createGain(); sxVibG.gain.setValueAtTime(0, t); sxVibG.gain.linearRampToValueAtTime(f * 0.005, t + 0.4);
        sxVib.connect(sxVibG);
        o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(f, t);
        sxVibG.connect(o.frequency);
        o2 = c.createOscillator(); o2.type = 'square'; o2.frequency.setValueAtTime(f * 1.003, t);
        var sxG2 = c.createGain(); sxG2.gain.value = 0.18; sxVibG.connect(o2.frequency);
        g = c.createGain(); g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.16 * vel, t + 0.05);
        g.gain.setValueAtTime(0.13 * vel, t + 1.2);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 2.4);
        o.connect(sxLp); o2.connect(sxG2); sxG2.connect(sxLp); sxLp.connect(sxF1); sxF1.connect(sxF2); sxF2.connect(g); g.connect(out);
        o.start(t); o2.start(t); sxVib.start(t);
        o.stop(t + 2.5); o2.stop(t + 2.5); sxVib.stop(t + 2.5);
        var sxN = c.createBufferSource(); sxN.buffer = noiseBuf;
        var sxBp = c.createBiquadFilter(); sxBp.type = 'bandpass'; sxBp.frequency.value = 1900; sxBp.Q.value = 0.9;
        var sxNg = c.createGain(); sxNg.gain.setValueAtTime(0.02 * vel, t); sxNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.12);
        sxN.connect(sxBp); sxBp.connect(sxNg); sxNg.connect(out); sxN.start(t); sxN.stop(t + 0.14);
      } else if (inst === 'trumpet') {
        var tpLp = c.createBiquadFilter(); tpLp.type = 'lowpass'; tpLp.frequency.value = 3600 * (0.7 + 0.45 * vel); tpLp.Q.value = 0.9;
        var tpF = c.createBiquadFilter(); tpF.type = 'peaking'; tpF.frequency.value = 1500; tpF.Q.value = 1.2; tpF.gain.value = 6;
        var tpVib = c.createOscillator(); tpVib.type = 'sine'; tpVib.frequency.value = 5.2 + Math.random();
        var tpVibG = c.createGain(); tpVibG.gain.setValueAtTime(0, t); tpVibG.gain.linearRampToValueAtTime(f * 0.004, t + 0.3);
        tpVib.connect(tpVibG);
        o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(f * 0.995, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
        o2 = c.createOscillator(); o2.type = 'square'; o2.frequency.setValueAtTime(f * 1.002, t);
        var tpG2 = c.createGain(); tpG2.gain.value = 0.25;
        tpVibG.connect(o.frequency); tpVibG.connect(o2.frequency);
        g = c.createGain(); g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.17 * vel, t + 0.025);
        g.gain.setValueAtTime(0.14 * vel, t + 1.0);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 2.0);
        o.connect(tpLp); o2.connect(tpG2); tpG2.connect(tpLp); tpLp.connect(tpF); tpF.connect(g); g.connect(out);
        o.start(t); o2.start(t); tpVib.start(t); o.stop(t + 2.1); o2.stop(t + 2.1); tpVib.stop(t + 2.1);
      } else if (inst === 'guitar') {
        var gtLp = c.createBiquadFilter(); gtLp.type = 'lowpass';
        gtLp.frequency.setValueAtTime(Math.min(6500, f * 8), t);
        gtLp.frequency.exponentialRampToValueAtTime(Math.min(1400, f * 3), t + 0.6);
        var gtBody = c.createBiquadFilter(); gtBody.type = 'peaking'; gtBody.frequency.value = 220; gtBody.Q.value = 1.1; gtBody.gain.value = 4;
        var gtParts = [[1, 0.2], [2, 0.09], [3, 0.05], [4, 0.03], [5, 0.018]];
        for (var gti = 0; gti < gtParts.length; gti++) {
          var gto = c.createOscillator(); gto.type = gti === 0 ? 'triangle' : 'sawtooth';
          gto.frequency.setValueAtTime(f * gtParts[gti][0] * (1 + (Math.random() - 0.5) * 0.002), t);
          var gtG = c.createGain(); gtG.gain.setValueAtTime(0.0001, t);
          gtG.gain.linearRampToValueAtTime(gtParts[gti][1] * vel, t + 0.004);
          gtG.gain.exponentialRampToValueAtTime(0.0002, t + (gtParts[gti][0] === 1 ? 1.8 : 0.7));
          gto.connect(gtG); gtG.connect(gtLp); gto.start(t); gto.stop(t + (gtParts[gti][0] === 1 ? 1.9 : 0.8));
        }
        gtLp.connect(gtBody); gtBody.connect(out);
        var gtN = c.createBufferSource(); gtN.buffer = noiseBuf;
        var gtBp = c.createBiquadFilter(); gtBp.type = 'bandpass'; gtBp.frequency.value = Math.min(4200, f * 4); gtBp.Q.value = 1.4;
        var gtNg = c.createGain(); gtNg.gain.setValueAtTime(0.05 * vel, t); gtNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.04);
        gtN.connect(gtBp); gtBp.connect(gtNg); gtNg.connect(out); gtN.start(t); gtN.stop(t + 0.05);
      } else if (inst === 'bass') {
        var bsLp = c.createBiquadFilter(); bsLp.type = 'lowpass';
        bsLp.frequency.setValueAtTime(Math.min(1600, f * 6), t);
        bsLp.frequency.exponentialRampToValueAtTime(260, t + 0.4);
        var bsO = c.createOscillator(); bsO.type = 'sine'; bsO.frequency.setValueAtTime(f, t);
        var bsO2 = c.createOscillator(); bsO2.type = 'sawtooth'; bsO2.frequency.setValueAtTime(f, t);
        var bsG2 = c.createGain(); bsG2.gain.value = 0.3;
        var bsG = c.createGain(); bsG.gain.setValueAtTime(0.0001, t);
        bsG.gain.linearRampToValueAtTime(0.3 * vel, t + 0.006);
        bsG.gain.exponentialRampToValueAtTime(0.0003, t + 1.3);
        bsO.connect(bsG); bsO2.connect(bsG2); bsG2.connect(bsG);
        bsG.connect(bsLp); bsLp.connect(out);
        bsO.start(t); bsO2.start(t); bsO.stop(t + 1.4); bsO2.stop(t + 1.4);
      } else if (inst === 'recorder') {
        var rcLp = c.createBiquadFilter(); rcLp.type = 'lowpass'; rcLp.frequency.value = 3800 * (0.7 + 0.4 * vel);
        o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f, t);
        o2 = c.createOscillator(); o2.type = 'triangle'; o2.frequency.setValueAtTime(f * 2, t);
        var rcVib = c.createOscillator(); rcVib.type = 'sine'; rcVib.frequency.value = 5.1;
        var rcVibG = c.createGain(); rcVibG.gain.setValueAtTime(0, t); rcVibG.gain.linearRampToValueAtTime(f * 0.0025, t + 0.3);
        rcVib.connect(rcVibG); rcVibG.connect(o.frequency);
        var rcG2 = c.createGain(); rcG2.gain.value = 0.25;
        g = c.createGain(); g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.13 * vel, t + 0.035);
        g.gain.setValueAtTime(0.11 * vel, t + 0.9);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 1.8);
        o.connect(rcLp); o2.connect(rcG2); rcG2.connect(rcLp); rcLp.connect(g); g.connect(out);
        o.start(t); o2.start(t); rcVib.start(t); o.stop(t + 1.9); o2.stop(t + 1.9); rcVib.stop(t + 1.9);
        var rcN = c.createBufferSource(); rcN.buffer = noiseBuf;
        var rcHp = c.createBiquadFilter(); rcHp.type = 'bandpass'; rcHp.frequency.value = 2600; rcHp.Q.value = 1.2;
        var rcNg = c.createGain(); rcNg.gain.setValueAtTime(0.022 * vel, t); rcNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.08);
        rcN.connect(rcHp); rcHp.connect(rcNg); rcNg.connect(out); rcN.start(t); rcN.stop(t + 0.1);
      } else if (inst === 'panflute') {
        var pfLp = c.createBiquadFilter(); pfLp.type = 'lowpass'; pfLp.frequency.value = (2600 + Math.random() * 900) * (0.75 + 0.35 * vel);
        o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f * 0.99, t);
        o.frequency.exponentialRampToValueAtTime(f, t + 0.07);
        o2 = c.createOscillator(); o2.type = 'triangle'; o2.frequency.setValueAtTime(f * 2, t);
        var pfVib = c.createOscillator(); pfVib.type = 'sine'; pfVib.frequency.value = 4.6 + Math.random() * 1.2;
        var pfVibG = c.createGain(); pfVibG.gain.setValueAtTime(0, t); pfVibG.gain.linearRampToValueAtTime(f * 0.004, t + 0.35);
        pfVib.connect(pfVibG); pfVibG.connect(o.frequency);
        var pfG2 = c.createGain(); pfG2.gain.value = 0.2;
        g = c.createGain(); g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.14 * vel, t + 0.06);
        g.gain.setValueAtTime(0.12 * vel, t + 1.1);
        g.gain.exponentialRampToValueAtTime(0.0003, t + 2.3);
        o.connect(pfLp); o2.connect(pfG2); pfG2.connect(pfLp); pfLp.connect(g); g.connect(out);
        o.start(t); o2.start(t); pfVib.start(t); o.stop(t + 2.4); o2.stop(t + 2.4); pfVib.stop(t + 2.4);
        var pfN = c.createBufferSource(); pfN.buffer = noiseBuf;
        var pfBp = c.createBiquadFilter(); pfBp.type = 'bandpass'; pfBp.frequency.value = 1400 + Math.random() * 600; pfBp.Q.value = 0.8;
        var pfNg = c.createGain(); pfNg.gain.setValueAtTime(0.045 * vel, t); pfNg.gain.exponentialRampToValueAtTime(0.0002, t + 0.16);
        pfN.connect(pfBp); pfBp.connect(pfNg); pfNg.connect(out); pfN.start(t); pfN.stop(t + 0.18);
      } else {
        o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(f, t);
        o2 = c.createOscillator(); o2.type = 'sawtooth'; o2.frequency.setValueAtTime(f * 1.004, t);
        lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 2.2;
        lp.frequency.setValueAtTime(Math.min(4200, f * 5), t);
        lp.frequency.exponentialRampToValueAtTime(Math.max(120, f), t + 0.8);
        g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.06 * vel, t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0004, t + 1.2);
        o.connect(lp); o2.connect(lp); lp.connect(g); g.connect(out);
        o.start(t); o2.start(t); o.stop(t + 1.3); o2.stop(t + 1.3);
      }
    }

    function kick(when, vel, bus) {
      var c = ensure();
      var t = Math.max(c.currentTime + 0.006, when || 0);
      var dest = bus || master;
      var v = vel || 1;

      /* 低频主体：缓慢下滑，长余音，像远古的鼓腔共振 */
      var o = c.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(96, t);
      o.frequency.exponentialRampToValueAtTime(54, t + 0.45);
      var lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320; lp.Q.value = 0.6;
      var g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.37 * v, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0003, t + 2.4);
      o.connect(lp); lp.connect(g); g.connect(dest);
      o.start(t); o.stop(t + 2.5);

      /* 鼓腔泛音：让余音更绵长 */
      var o2 = c.createOscillator(); o2.type = 'sine';
      o2.frequency.setValueAtTime(128, t);
      o2.frequency.exponentialRampToValueAtTime(84, t + 0.8);
      var g2 = c.createGain();
      g2.gain.setValueAtTime(0.0001, t);
      g2.gain.linearRampToValueAtTime(0.07 * v, t + 0.05);
      g2.gain.exponentialRampToValueAtTime(0.0002, t + 1.9);
      o2.connect(g2); g2.connect(dest);
      o2.start(t); o2.stop(t + 2.0);

      /* 鼓皮轻击：闷、没有尖头 */
      var n = c.createBufferSource(); n.buffer = noiseBuf;
      var bp = c.createBiquadFilter(); bp.type = 'lowpass'; bp.frequency.value = 420; bp.Q.value = 0.7;
      var ng = c.createGain();
      ng.gain.setValueAtTime(0.05 * v, t);
      ng.gain.exponentialRampToValueAtTime(0.0002, t + 0.16);
      n.connect(bp); bp.connect(ng); ng.connect(dest);
      n.start(t); n.stop(t + 0.18);

      /* 框鼓的悠远空间感：额外混响 */
      var send = c.createGain(); send.gain.value = 0.85;
      g.connect(send); send.connect(verbSend);
      var send2 = c.createGain(); send2.gain.value = 0.5;
      g2.connect(send2); send2.connect(verbSend);
    }

    function hat(when, vel, bus) {
      var c = ensure();
      var t = Math.max(c.currentTime + 0.006, when || 0);
      var n = c.createBufferSource(); n.buffer = noiseBuf;
      var hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 6200;
      var g = c.createGain();
      g.gain.setValueAtTime(0.045 * (vel || 1), t);
      g.gain.exponentialRampToValueAtTime(0.0002, t + 0.05);
      n.connect(hp); hp.connect(g); g.connect(bus || master);
      n.start(t); n.stop(t + 0.07);
    }

    function bass(when, midi, vel, bus) {
      var c = ensure();
      var t = Math.max(c.currentTime + 0.006, when || 0);
      var f = midiToFreq(midi) / 2;
      var o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f, t);
      var g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.2 * (vel || 1), t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0003, t + 1.1);
      o.connect(g); g.connect(bus || master);
      o.start(t); o.stop(t + 1.2);
    }

    function pad(when, midis, vel, bus) {
      var c = ensure();
      var t = Math.max(c.currentTime + 0.006, when || 0);
      var out = outBus(0.75, bus);
      var lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1900;
      lp.connect(out);
      for (var i = 0; i < midis.length; i++) {
        var f = midiToFreq(midis[i]);
        var o = c.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(f, t);
        var o2 = c.createOscillator(); o2.type = 'sine'; o2.frequency.setValueAtTime(f * 2.002, t);
        var g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.085 * (vel || 1), t + 0.7);
        g.gain.linearRampToValueAtTime(0.032 * (vel || 1), t + 2.3);
        g.gain.exponentialRampToValueAtTime(0.0002, t + 4.2);
        o.connect(g); o2.connect(g); g.connect(lp);
        o.start(t); o.stop(t + 4.3); o2.start(t); o2.stop(t + 4.3);
      }
    }

    function player() {
      ensure();
      if (!playerBus) {
        playerBus = ctx.createGain();
        playerBus.gain.value = 0.9;
        playerBus.connect(master);
      }
      return playerBus;
    }

    return {
      ensure: ensure,
      ctx: function () { return ctx; },
      now: function () { return ctx ? ctx.currentTime : 0; },
      player: player,
      bus: seqBus,
      dampReverb: dampReverb,
      master: function () { ensure(); return master; },
      note: note, kick: kick, hat: hat, bass: bass, pad: pad,
      getSamples: function (inst) { return sampleCache[inst] || null; },
      debug: function () { return { voices: voiceCount, verbWet: verbWet ? verbWet.gain.value : null, master: master ? master.gain.value : null }; },
      nodes: function () { return { ctx: ctx, master: master, verbWet: verbWet, verbSend: verbSend, comp: comp, shaper: shaper, outLp: outLp }; },
      samples: function () { return Object.keys(sampleCache); },
      bankInfo: function () { var o = {}; Object.keys(SAMPLE_BANK).forEach(function (k) { o[k] = SAMPLE_BANK[k].zones.length; }); return o; }
    };
  })();

    /* ============================================================
   * 自动作曲 · 曲库 · 浮动曲名
   * ============================================================ */
  var visQueue = [];

  var SCALES = {
    penta: [0, 2, 4, 7, 9],
    minorPenta: [0, 3, 5, 7, 10],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    major: [0, 2, 4, 5, 7, 9, 11]
  };
  /* 曲库不再内置预设曲目：所有曲目都由用户生成（天籁 / 生成风格 / 冥想） */
  var OLD_PRESET_SEEDS = [20260501, 88112233, 710001, 710002, 710003, 710004, 710005, 710006, 710007, 710008, 710009, 710010, 710011, 710012, 710013, 710014, 710015];

  /* ===== 乐器分类（音色家族）：分库分组、专属风格、独奏/合奏配器都按它走 ===== */
  var INST_CATS = [
    { id: 'keys', name: '键盘', icon: '🎹', insts: ['piano', 'ep', 'synth'] },
    { id: 'pluck', name: '弹拨', icon: '🪕', insts: ['guzheng', 'pipa', 'harp', 'guitar', 'bass', 'lyre', 'flowzither'] },
    { id: 'bow', name: '拉弦', icon: '🎻', insts: ['violin', 'viola', 'cello'] },
    { id: 'wood', name: '木管', icon: '🪈', insts: ['flute', 'clarinet', 'piccolo', 'recorder', 'panflute', 'sax', 'oboe', 'bassoon'] },
    { id: 'brass', name: '铜管', icon: '🎺', insts: ['trumpet', 'horn'] },
    { id: 'struck', name: '敲击', icon: '🔔', insts: ['marimba', 'bell', 'bianzhong', 'handpan', 'musicbox', 'celesta', 'tubular'] },
    { id: 'world', name: '世界', icon: '🌏', insts: ['harpsichord', 'kalimba', 'ocarina', 'shakuhachi', 'xun', 'sheng', 'morin', 'mandolin', 'steeldrum', 'theremin'] }
  ];
  var INST_CAT_MAP = {};
  INST_CATS.forEach(function (c) { c.insts.forEach(function (i) { INST_CAT_MAP[i] = c.id; }); });
  function instCat(id) { return INST_CAT_MAP[id] || 'keys'; }
  function instCatName(id) { for (var i = 0; i < INST_CATS.length; i++) if (INST_CATS[i].id === id) return INST_CATS[i].name; return ''; }
  function instCatIcon(id) { for (var i = 0; i < INST_CATS.length; i++) if (INST_CATS[i].id === id) return INST_CATS[i].icon; return '🎵'; }

  /* ===== 演奏法（idiom）：同一风格里，不同乐器要"像它自己" =====
     legato=连奏倾向 wave=揉/颤 grace=装饰音密度 dyad=双音/和弦感 dens=碎片过滤强度 */
  var INST_IDIOM = {
    bow:    { name: '长弓连奏', legato: 1.35, wave: 1.15, grace: 0.08, denom: 0.6, dyad: 0.05, trem: 0.3 },
    wood:   { name: '长音吐音', legato: 1.25, wave: 0.55, grace: 0.12, denom: 0.6, dyad: 0.03, trem: 0.25 },
    pluck:  { name: '轮指扫弦', legato: 0.62, wave: 0.28, grace: 0.30, denom: 0.5, dyad: 0.06, trem: 0.7 },
    struck: { name: '颗粒敲击', legato: 0.42, wave: 0.14, grace: 0.12, denom: 0.5, dyad: 0.22, trem: 0.4 },
    keys:   { name: '分解和弦', legato: 1.00, wave: 0.22, grace: 0.10, denom: 0.5, dyad: 0.10, trem: 0.1 },
    brass:  { name: '号角强奏', legato: 0.95, wave: 0.90, grace: 0.05, denom: 0.7, dyad: 0.20, trem: 0.2 },
    world:  { name: '民族呼吸', legato: 1.0, wave: 0.5, grace: 0.18, denom: 0.55, dyad: 0.08, trem: 0.4 }
  };
  function idiomOf(inst) { return INST_IDIOM[instCat(inst)] || INST_IDIOM.keys; }
  function hhash(a, b) { var x = (a * 2654435761 + b * 40503) >>> 0; x ^= x >>> 13; x = (x * 1274126177) >>> 0; return ((x >>> 8) % 1000) / 1000; }
  /* 按乐器习性改写旋律：连奏/呼吸/装饰音/双音/颗粒感 */
  function idiomShape(piece, instId, rnd) {
    var fam = instCat(instId), im = INST_IDIOM[fam] || INST_IDIOM.keys;
    var mel = (piece.melody || []).slice();
    if (!mel.length) return piece;
    mel.sort(function (a, b) { return a.t - b.t; });
    var out = [];
    for (var i = 0; i < mel.length; i++) {
      var n = mel[i];
      if (out.length) {
        var prev = out[out.length - 1];
        var gap = n.t - prev.t;
        /* 木管/弦乐：去掉太密的碎音，让长音有呼吸 */
        if ((fam === 'wood' || fam === 'bow') && gap < 0.26 && rnd() < im.denom) continue;
        /* 铜管：非强拍的碎音去掉，留长音和号角式强拍 */
        if (fam === 'brass' && gap < 0.4 && rnd() < im.denom) continue;
        /* 弹拨/敲击：允许密，但不要连成一片 */
        if ((fam === 'pluck' || fam === 'struck') && gap < 0.1 && rnd() < 0.5) continue;
      }
      out.push(n);
      if ((fam === 'pluck' || fam === 'struck') && rnd() < im.grace) {
        out.push({ t: n.t + 0.07, midi: n.midi + (rnd() < 0.5 ? 2 : -1), vel: n.vel * 0.42 });
      }
      if (rnd() < im.dyad) out.push({ t: n.t, midi: n.midi - (rnd() < 0.5 ? 7 : 12), vel: n.vel * 0.55 });
    }
    /* 技法密度：受风格微调的 techAmt 控制（0=干净单音，0.5=默认，1=很密） */
    var twAmt = 0.5;
    try { var _st0 = styleById(piece.styleId); if (_st0 && _st0.techAmt != null) twAmt = _st0.techAmt; } catch (e) {}
    var tsc = Math.max(0, Math.min(2.2, twAmt * 2));
    if (tsc <= 0.03) {
      /* 技法密度拉到 0：干净单音，连基础装饰也去掉 */
      out.forEach(function (n) { delete n.tech; delete n.to; });
    }
    /* 弹拨类：把琵琶/古筝的技法写进音符事件里（轮指、推拉、揉弦、扫弦） */
    if (fam === 'pluck') {
      out.sort(function (a, b) { return a.t - b.t; });
      var phr = 0;
      for (var pi2 = 0; pi2 < out.length; pi2++) {
        var nn = out[pi2], nx = out[pi2 + 1];
        var gapPrev = pi2 > 0 ? nn.t - out[pi2 - 1].t : 9;
        if (gapPrev > 1.2) phr++;
        var beatPos = nn.t % 1;
        if (hhash(pi2, phr) < 0.05 * tsc && !nn.tech) {
          nn.tech = 'vib';                       /* 揉弦 */
        } else if (gapPrev > 1.6 && hhash(pi2, phr + 3) < 0.4 * tsc) {
          nn.tech = 'roll';                      /* 轮指：只在长音处滚 */
        } else if (nx && Math.abs(nx.midi - nn.midi) >= 2 && hhash(pi2, phr + 7) < 0.08 * tsc) {
          nn.tech = 'bend'; nn.to = nx.midi;     /* 推拉/滑音 */
        }
        /* 句头扫弦：加一根低音错开 12ms，形成"扫"的颗粒 */
        if (gapPrev > 1.4 && hhash(pi2, phr + 11) < 0.5 * tsc) {
          out.push({ t: nn.t + 0.012, midi: nn.midi - 7, vel: nn.vel * 0.55, tech: 'strum' });
        }
      }
    }
    /* 管乐：吐音、滑音、长音颤音（笛子/单簧管/竖笛/排箫共用） */
    if (fam === 'wood') {
      out.sort(function (a, b) { return a.t - b.t; });
      for (var wi = 0; wi < out.length; wi++) {
        var wn = out[wi], wnx = out[wi + 1];
        var wPrev = wi > 0 ? wn.t - out[wi - 1].t : 9;
        var wNext = wnx ? wnx.t - wn.t : 9;
        if (wNext < 0.32 && hhash(wi, 5) < 0.42 * tsc) {
          wn.tech = 'tongue';                       /* 吐音 */
        } else if (wNext > 1.1 && hhash(wi, 9) < 0.55 * tsc) {
          wn.tech = 'vib';                          /* 长音颤音 */
        } else if (wnx && Math.abs(wnx.midi - wn.midi) >= 3 && hhash(wi, 13) < 0.22 * tsc) {
          wn.tech = 'slide'; wn.to = wnx.midi;      /* 滑音 */
        }
      }
    }
    piece.melody = out;
    piece.legato = Math.max(0, Math.min(1.6, (piece.legato || 0) * im.legato));
    piece.wave = (piece.wave == null ? 0.4 : piece.wave) * im.wave;
    piece.idiom = im.name;
    piece.instFamily = fam;
    /* 伴奏层也跟着乐器走：管乐/弦乐少碎音，弹拨/敲击保留琶音 */
    if (piece.arp && piece.arp.length) {
      if (fam === 'wood' || fam === 'brass' || fam === 'bow') {
        piece.arp = piece.arp.filter(function (a) { return a.perc || rnd() < 0.55; });
      }
    }
    if (piece.sparkles && piece.sparkles.length && (fam === 'wood' || fam === 'brass')) {
      piece.sparkles = piece.sparkles.filter(function () { return rnd() < 0.72; });
    }
    return piece;
  }

  var STYLES = [
    { id: 'aurora', name: '极光 · 空灵', icon: '🌌', mood: '空灵', bpm: 162, bpmRange: [152, 170], scale: 'penta', drums: 'soft', wet: 0.78, octave: 24, bright: true, school: 'debussy', soloChance: 0.35, introBeats: 8, introTex: 0, altScales: ['dorian', 'minorPenta'], velScale: 0.95, liveliness: 1.92, gain: 2.4, arpChance: 0.5, sparkle: 2.2, legato: 1.05, wave: 0.4, waveCycles: 3, swing: 0.06, groove: 0.6, percLayer: 1, pats: [[0, 1, 2, 3, 4, 5, 6], [0, 0.5, 1.5, 2, 3, 4, 4.5, 5.5, 6], [0, 1.5, 2, 3, 3.5, 4.5, 5, 6]], motifs: ['clair','gymnopedie','gnossienne','arabesque','reverie','laFille','voiles','jardins','cathedrale','ravelPavane','jeuxDEau','maMere','miroirs','valseRavel','sakura','furusato','akatombo','kojo','mujige','fisherboat','erquan','moonPalace','highMountain','lull','drift','hover','chime','bells','aquarium','elephant','real_albeniz_0','real_albeniz_5','real_bach_10','real_bach_15','real_beethoven_20','real_beethoven_25','real_beethoven_30','real_burgmueller_35','real_burgmueller_40','real_chopin_45','mdl_004','mdl_022','mdl_034','mdl_046','mdl_058','mdl_068','mdl_080','mdl_094','mdl_108','mdl_124','mdl_135','mdl_152','nn_000','nn_014','nn_028','nn_056','nn_070','nn_000','nn_008','nn_020','nn_031','nn_040','nn_072','nn_080','nn_089','nn_097','nn_106','nn_000','nn_008','nn_018','nn_027','nn_034','nn_041','nn_049','nn_059','nn_071','nn_081','nn_090','nn_099'], instPool: ['flute', 'harp', 'ep', 'piano', 'clarinet', 'violin', 'marimba', 'bell', 'musicbox', 'guzheng', 'panflute', 'recorder', 'handpan', 'synth', 'bianzhong'],
      desc: '极光与霞光。空灵通透的多层合奏：主奏 + 和声 + 琶音 + 打击，句子舒展、留白仍在。',
      visual: { hex: '#b388ff', hue: 0.75 },
      game: { insts: ['flute', 'harp', 'guzheng'], scale: 'penta', tip: '五声慢板 · 长音铺展' } },
    { id: 'night',  name: '夜色 · 心动', icon: '🌃', mood: '优美', bpm: 104, bpmRange: [96, 112], scale: 'major', drums: 'soft', wet: 0.45, octave: 24, bright: true, school: 'schubert', soloChance: 0.3, introBeats: 8, introTex: 2, altScales: ['penta'], velScale: 0.9, liveliness: 1.15, gain: 1.5, arpChance: 0.4, sparkle: 1.25, legato: 1.06, wave: 0.5, waveCycles: 2, swing: 0.035, pats: [[0, 1.5, 2.5, 3.5, 5], [0, 1, 2, 3.5, 4.5, 5.5, 6.5], [0, 2, 3, 4.5, 6]], motifs: ['chopin','schubert','serenade','aveMaria','traumerei','liebestraum','consolation','barcarolle','sicilienne','pavaneFaure','nocturne','melancolie','brahms','lullabyBrahms','adagioBruch','intermezzo','wangchunfeng','yuyehua','jasmine','liuyang','kangding','riverWater','laPaloma','cumparsita','minuet','court','lull','siciliano','moonlight','etudeTristesse','real_bach_10','real_bach_15','real_beethoven_20','real_beethoven_25','real_beethoven_30','real_burgmueller_35','real_burgmueller_40','real_chopin_45','real_chopin_50','real_chopin_55','mdl_032','mdl_044','mdl_052','mdl_066','mdl_077','mdl_087','mdl_106','mdl_120','mdl_132','mdl_147','mdl_164','mdl_172','nn_019','nn_026','nn_040','nn_047','nn_061','nn_068','nn_075','nn_089','nn_015','nn_027','nn_038','nn_048','nn_070','nn_078','nn_087','nn_095','nn_102','nn_115','nn_123','nn_016','nn_024','nn_032','nn_039','nn_047','nn_057','nn_068','nn_079','nn_087','nn_097','nn_106','nn_114'], instPool: ['ep', 'piano', 'guzheng', 'pipa', 'bell', 'musicbox', 'harp', 'flute', 'clarinet'],
      desc: '夜色归途。温暖电钢与钟琴，中速、有呼吸感。',
      visual: { hex: '#ff9ec7', hue: 0.95 },
      game: { insts: ['ep', 'piano', 'musicbox'], scale: 'major', tip: '大调中速 · 温暖和弦' } },
    { id: 'neon',   name: '霓虹 · 律动', icon: '🌈', mood: '律动', bpm: 140, bpmRange: [130, 152], scale: 'penta', drums: 'groove', wet: 0.35, octave: 24, bright: true, school: 'reich', soloChance: 0.25, introBeats: 0, introTex: 2, altScales: ['minorPenta', 'major'], velScale: 0.88, liveliness: 1.45, gain: 1.0, arpChance: 0.55, sparkle: 1.4, groove: 1.0, percLayer: 1, wave: 0.12, waveCycles: 4, swing: 0.06, pats: [[0, 1, 2, 3, 4, 5, 6], [0, 1, 1.5, 2, 3, 4, 4.5, 5, 6], [0, 0.5, 1.5, 2.5, 3, 4, 5, 6]], motifs: ['turkish','elise','play','classical','rise','march','habanera','mapleLeaf','entertainer','easyWinners','stride','blues12','boogie','cakewalk','ragStride','goldenSnake','horseRace','purpleBamboo','diudiu','tianheihei','alamuhan','tarantella','bumblebee','cancan','williamTell','barberSeville','gazza','rondo','sonatina','twinkle','eineKleine','queenNight','real_beethoven_20','real_beethoven_25','real_beethoven_30','real_burgmueller_35','real_burgmueller_40','real_chopin_45','real_chopin_50','real_chopin_55','real_chopin_60','real_chopin_65','mdl_049','mdl_062','mdl_073','mdl_085','mdl_103','mdl_115','mdl_129','mdl_140','mdl_159','mdl_170','mdl_180','mdl_189','nn_024','nn_031','nn_038','nn_080','nn_087','nn_101','nn_036','nn_044','nn_057','nn_068','nn_075','nn_093','nn_100','nn_110','nn_120','nn_132','nn_030','nn_037','nn_045','nn_055','nn_064','nn_076','nn_085','nn_095','nn_102','nn_112','nn_121','nn_128'], instPool: ['synth', 'marimba', 'pipa', 'guzheng', 'bell', 'piccolo', 'ep', 'piano'],
      desc: '城市霓虹。明亮合成器与马林巴，短句推进。',
      visual: { hex: '#00e5ff', hue: 0.55 },
      game: { insts: ['synth', 'pipa', 'piccolo'], scale: 'penta', tip: '五声律动 · 短促跳跃' } },
    { id: 'pulse',  name: '脉冲 · 震撼', icon: '⚡', mood: '震撼', bpm: 100, bpmRange: [94, 112], scale: 'penta', drums: 'soft', wet: 0.5, octave: 12, bright: false, school: 'bruckner', soloChance: 0.2, introBeats: 16, introTex: 1, altScales: ['minorPenta', 'dorian'], velScale: 0.9, liveliness: 0.95, legato: 1.1, gain: 1.32, arpChance: 0.3, sparkle: 0.9, groove: 0.55, percLayer: 1, wave: 1.35, waveCycles: 2, swing: 0, pats: [[0, 2, 4, 6], [0, 1, 2, 3, 4, 5, 6], [0, 2, 3, 4, 6]], motifs: ['canon','march','fall','ode','swan','spring','springRiver','chaconne','passacaglia','organToccata','winter','fugue','symphony5','pathetique','newWorld','moldau','finlandia','pomp','nimrod','venus','jupiter','polovtsian','scheherazade','mountainKing','danceMacabre','revolutionary','polonaise','paganini','emperor','highMountain','horseRace','colorfulClouds','erquan','real_beethoven_30','real_burgmueller_35','real_burgmueller_40','real_chopin_45','real_chopin_50','real_chopin_55','real_chopin_60','real_chopin_65','real_chopin_70','real_chopin_75','mdl_069','mdl_081','mdl_095','mdl_112','mdl_125','mdl_136','mdl_153','mdl_168','mdl_178','mdl_187','mdl_199','mdl_211','nn_036','nn_043','nn_057','nn_071','nn_078','nn_099','nn_106','nn_113','nn_055','nn_081','nn_090','nn_098','nn_108','nn_118','nn_129','nn_140','nn_150','nn_157','nn_043','nn_053','nn_061','nn_072','nn_082','nn_092','nn_100','nn_109','nn_118','nn_126','nn_133','nn_147'], instPool: ['clarinet', 'flute', 'handpan', 'marimba', 'ep', 'piano', 'bianzhong', 'bell', 'guzheng'],
      desc: '惊涛与穹顶。厚重低音，浪涌式渐强。',
      visual: { hex: '#ffb74d', hue: 0.09 },
      game: { insts: ['bianzhong', 'handpan', 'clarinet'], scale: 'minor', tip: '小调低音 · 浪涌推进' } },
    { id: 'grow',   name: '潮生 · 律动', icon: '🌀', mood: '律动', bpm: 136, bpmRange: [124, 150], scale: 'major', drums: 'groove', wet: 0.42, octave: 24, bright: true, evolving: true, school: 'reich', soloChance: 0.25, introBeats: 4, introTex: 1, altScales: ['penta', 'dorian'], velScale: 0.92, liveliness: 1.55, gain: 1.15, arpChance: 0.62, sparkle: 1.3, groove: 0.9, percLayer: 1, wave: 0.9, waveCycles: 4, swing: 0.05, legato: 1.0, pats: [[0, 1, 1.5, 2, 2.5, 3, 4, 5], [0, 0.5, 1, 2, 2.5, 3.5, 4, 5, 5.5, 6], [0, 0.75, 1.5, 2.25, 3, 3.75, 4.5, 5.25]], motifs: ['round','wave','rise','springRiver','jasmine','irish','plum','kalinka','troika','korobeiniki','volga','czardas','santaLucia','funiculi','bellaCiao','ohSusanna','campTown','redRiver','homeRange','skyBoat','irishWasherwoman','swallowtail','planxty','danny','auldLang','kangding','mujige','gada','alamuhan','colorfulClouds','fisherboat','goldenSnake','purpleBamboo','riverWater','yangguan','real_burgmueller_40','real_chopin_45','real_chopin_50','real_chopin_55','real_chopin_60','real_chopin_65','real_chopin_70','real_chopin_75','real_christmas_80','real_clementi_85','mdl_088','mdl_107','mdl_122','mdl_134','mdl_148','mdl_165','mdl_174','mdl_184','mdl_194','mdl_209','mdl_217','mdl_229','nn_048','nn_055','nn_076','nn_083','nn_090','nn_097','nn_118','nn_125','nn_071','nn_079','nn_096','nn_103','nn_116','nn_125','nn_136','nn_148','nn_155','nn_164','nn_058','nn_070','nn_080','nn_089','nn_098','nn_107','nn_115','nn_124','nn_131','nn_140','nn_155','nn_164'], instPool: ['marimba', 'bell', 'harp', 'guzheng', 'pipa', 'flute', 'piano', 'musicbox'],
      desc: '潮起潮落。马林巴与钟琴，循环渐层生长。',
      visual: { hex: '#36f1a1', hue: 0.42 },
      game: { insts: ['marimba', 'guzheng', 'harp'], scale: 'major', tip: '大调循环 · 渐层生长' } },

  ];
  /* ===== Text-to-Audio 音乐生成 prompt（英文） ===== */
  var SYSTEM_PREFIX = `acoustic chamber instrumental, no vocals, no singing, elegant layered arrangement, 3-5 instruments in clear harmonic layers: lead melody, harmonic pad, colour accents, no percussion, no drums, natural acoustic timbre, high-fidelity studio recording, voice leading, smooth modal harmony, intentional negative space, slow organic dynamic shaping, subtle expression, large diffused hall reverb, wide stereo, harmonic suspension and gentle resolution, music for cymatics resonance visualization, no busy overfilled texture, 60-90 seconds duration`;

  var INTRO_DIRECTIVE = `starting immediately at full energy, no intro: main melody and harmonic layers present from the first bar, immediate climactic material, instruments add subtle layers as it evolves, gradual fade-out ending`;

  var promptAurora = `${SYSTEM_PREFIX}, style: aurora ethereal (极光·空灵), airy transparent timbre with soft overtones, long connected melodic lines, spacious layering, large diffuse hall reverb with gentle delay, clean clear mids and highs, no percussion, BPM 72`;

  var promptNight = `${SYSTEM_PREFIX}, style: night heartbeat (夜色·心动), warm electric piano and bells, soft grains, mid-tempo groove, memorable rising and falling melody, warm room reverb, gentle lows, no percussion, BPM 104`;

  var promptNeon = `${SYSTEM_PREFIX}, style: neon pulse (霓虹·律动), bright synth and marimba with crisp grains, steady four-on-the-floor pulse, short phrase drive, wide stereo short reverb, bright but not harsh, no drums, BPM 126`;

  var promptPulse = `${SYSTEM_PREFIX}, style: pulse impact (脉冲·震撼), thick low end with brass and bells, layered full arrangement, low foundation and gradual crescendo, restrained not explosive, grand hall reverb, rolled-off highs, no drums, BPM 92`;

  var promptTide = `${SYSTEM_PREFIX}, style: tide growing (潮生·律动), clean marimba and bells, crisp articulation, cyclic layered growth, gentle groove, light reverb, clear separation, no drums, BPM 104`;

  var NEG_PROMPT = `human voice, singing, lyrics, harsh distortion, cheap plastic digital synth, cheesy preset sounds, overly sweet cutesy melody, clashing dissonance, loud explosive drums, loudness war, over-compressed, wall of sound, crowded mix, dense clutter, piercing high frequencies, aggressive attack, drums, percussion, kick drum, hi-hat, beat, metronome, rapid busy arpeggios, chaotic overcrowded layers, bad voice leading, out-of-tune, clicks, pops, generic stock background music, abrupt cut, short clip, looped repetition, electric guitar, EDM drop`;

  var TTA_SYSTEM_PREFIX = SYSTEM_PREFIX;
  var TTA_NEGATIVE_PROMPT = NEG_PROMPT;

  var TTA_STYLE_PROMPTS = {
    aurora: { bpm: [66, 78], instruments: ['flute', 'harp', 'bells'], composers: 'Claude Debussy, Erik Satie', prompt: promptAurora, intro: [8, 16], introText: 'slow unfolding intro: soft pad and long lines, no percussion', structure: 'long_intro -> unfold -> floating -> fade_out' },
    night:  { bpm: [96, 112], instruments: ['electric piano', 'piano', 'bells'], composers: 'modern city-pop / R&B', prompt: promptNight, intro: [4, 8], introText: 'short warm intro: soft chords establish the beat', structure: 'warm_intro -> theme -> lift -> fade' },
    neon:   { bpm: [118, 134], instruments: ['synth', 'marimba', 'bells'], composers: 'modern pop / EDM', prompt: promptNeon, intro: [0, 4], introText: 'immediate intro: bright pulse starts right away', structure: 'immediate -> steady pulse -> build -> fade' },
    pulse:  { bpm: [86, 100], instruments: ['french horn', 'clarinet', 'timpani'], composers: 'Anton Bruckner, Tan Dun', prompt: promptPulse, intro: [10, 18], introText: 'building intro: low drone gathers weight, gradual crescendo', structure: 'building_intro -> grand_theme -> layers -> resolve' },
    grow:   { bpm: [96, 112], instruments: ['marimba', 'bells', 'handpan'], composers: 'Steve Reich, Keiko Abe', prompt: promptTide, intro: [4, 8], introText: 'light cyclic intro: pattern establishes and grows', structure: 'loop_intro -> growth -> layers -> fade' }
  };

  function clampBpm(style, bpm) {
    var r = style && style.bpmRange;
    if (!r) return bpm;
    return Math.max(r[0], Math.min(r[1], Math.round(bpm)));
  }

  function buildMusicPrompt(styleId) {
    var st = styleById(styleId);
    var def = TTA_STYLE_PROMPTS[styleId] || TTA_STYLE_PROMPTS.aurora;
    var arr = sanitizeInstruments(def.instruments);
    var duration = clampDuration(60 + Math.round(Math.random() * 25));  // 60-85s
    var bpm = clampBpm(st, st.bpm || Math.round((def.bpm[0] + def.bpm[1]) / 2));
    var body = def.prompt.indexOf(SYSTEM_PREFIX) === 0
      ? def.prompt.slice(SYSTEM_PREFIX.length).replace(/^,\s*/, '')
      : def.prompt;
    var introRange = def.intro || [0, 0];
    var introSec = Math.round(introRange[0] + Math.random() * Math.max(0, introRange[1] - introRange[0]));
    var introText = introSec > 0 ? (def.introText || 'slow intro') : 'no intro, starting immediately at full texture';
    var prompt = body
      + " (max three instruments: " + arr.join(', ') + "; solo sections may use one)."
      + " Total duration " + duration + " seconds (60-90s). " + introText + ". Then the main theme continues, layers evolve gently, gradual fade-out ending. "
      + "Clean instrument separation, long natural reverb tails, spacious mix, no drums no percussion, gentle flow for cymatics visuals. Instrumental only, no vocals.";
    return {
      styleId: styleId,
      title: genTitleFromStyle(styleId),
      system: TTA_SYSTEM_PREFIX,
      prompt: prompt,
      negative_prompt: TTA_NEGATIVE_PROMPT,
      bpm: bpm,
      bpm_range: def.bpm,
      instruments: arr,
      active_instruments: arr,
      max_instruments: TTA_MAX_INSTRUMENTS,
      instrument_separation: true,
      seed: (Date.now() % 2147483647) >>> 0,
      duration: duration,
      intro_seconds: [introSec, introSec],
      structure: def.structure || 'intro -> theme -> layers_evolve -> fade_out',
      crossfade_seconds: 2,
      layer_roles: ['lead_melody', 'harmonic_pad', 'colour_accents', 'low_drone', 'soft_percussion'],
      pitch_shift_cents: A4_SHIFT_CENTS,
      tuning: 'A4=' + CYMATICS_A4_HZ + 'Hz'
    };
  }
  function genTitleFromStyle(styleId) {
    var st = styleById(styleId) || {};
    var key = st.custom ? (st.baseId || 'aurora') : styleId;
    var b = TITLE_BANKS[key] || TITLE_BANKS.aurora;
    return makeTitle(
      b.a[Math.floor(Math.random() * b.a.length)],
      b.b[Math.floor(Math.random() * b.b.length)],
      b.c[Math.floor(Math.random() * b.c.length)]
    );
  }

  var CYMATICS_A4_HZ = 432;
  var A4_SHIFT_CENTS = 1200 * Math.log2(CYMATICS_A4_HZ / 440);  // ≈ -31.8 cents
  var TTA_DURATION = { min: 60, max: 90, target: 75 };
  var TTA_MAX_INSTRUMENTS = 3;
  var TTA_ALLOWED_INSTRUMENTS = ['music box', 'electric keyboard', 'electric piano', 'flute', 'bells',
    'handpan', 'marimba', 'clarinet', 'synth'];

  function sanitizeInstruments(list) {
    var out = [];
    (list || []).forEach(function (name) {
      var n = String(name).toLowerCase();
      if (TTA_ALLOWED_INSTRUMENTS.indexOf(n) >= 0 && out.indexOf(n) < 0) out.push(n);
    });
    return out.slice(0, TTA_MAX_INSTRUMENTS);
  }
  function clampDuration(sec) {
    return Math.max(TTA_DURATION.min, Math.min(TTA_DURATION.max, Math.round(sec || TTA_DURATION.target)));
  }

  var TTA_CONFIG = {
    endpoint: (typeof window !== 'undefined' && window.CYMATICS_TTA_ENDPOINT) || '',
    getEndpoint: function () {
      if (this.endpoint) return this.endpoint;
      try { return localStorage.getItem('cz_tta_endpoint') || ''; } catch (e) { return ''; }
    }
  };
  var tta = { src: null, on: false };

  function stopTTA() {
    if (!tta.on) return;
    tta.on = false;
    clearInterval(tta.fadeTimer);
    try { tta.src.stop(); } catch (e) {}
    try { tta.src.disconnect(); } catch (e) {}
    tta.src = null;
    state.musicOn = false;
    analyser = null;
    audioData = null;
  }

  function fetchTTA(req) {
    var ep = TTA_CONFIG.getEndpoint();
    if (!ep) return Promise.reject(new Error('no TTA endpoint'));
    return fetch(ep, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system: req.system,
        prompt: req.prompt,
        negative_prompt: req.negative_prompt,
        bpm: req.bpm,
        bpm_range: req.bpm_range,
        duration: req.duration,
        seed: req.seed,
        active_instruments: req.active_instruments,
        max_instruments: 3,
        instrument_separation: true,
        pitch_shift_cents: req.pitch_shift_cents,
        tuning: req.tuning,
        intro_seconds: req.intro_seconds,
        structure: req.structure,
        crossfade_seconds: req.crossfade_seconds,
        layer_roles: req.layer_roles
      })
    }).then(function (res) {
      if (!res.ok) throw new Error('TTA HTTP ' + res.status);
      return res.arrayBuffer();
    }).then(function (buf) {
      var c = Audio.ensure();
      return new Promise(function (resolve, reject) {
        c.decodeAudioData(buf, resolve, reject);
      });
    });
  }

  function playTTAudio(buffer, req) {
    stopSeq();
    stopAllAudio('tta');
    Audio.ensure();
    var c = Audio.ctx();
    var src = c.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    try { src.detune.value = A4_SHIFT_CENTS; }
    catch (e) { try { src.playbackRate.value = CYMATICS_A4_HZ / 440; } catch (e2) {} }
    var an = newAnalyser(c);
    src.connect(an);
    var sink = c.createGain();
    sink.gain.value = 0.85;
    an.connect(sink);
    sink.connect(Audio.master());
    var ttaGain = c.createGain();
    ttaGain.gain.value = 1;
    try { src.disconnect(an); } catch (e) {}
    src.connect(ttaGain);
    ttaGain.connect(an);
    analyser = an;
    audioData = new Uint8Array(an.frequencyBinCount);
    tta.src = src;
    tta.on = true;
    src.start();
    tta.startTime = c.currentTime;
    tta.dur = buffer.duration || 60;
    clearInterval(tta.fadeTimer);
    tta.fadeTimer = setInterval(function () {
      if (!tta.on) return;
      var t2 = c.currentTime;
      var pos = (t2 - tta.startTime) % tta.dur;
      var remain = tta.dur - pos;
      var tg = remain < 2 ? Math.max(0.2, remain / 2) : (pos < 1.5 ? Math.min(1, 0.2 + pos / 1.5) : 1);
      try { ttaGain.gain.setTargetAtTime(tg, t2, 0.12); } catch (e) {}
    }, 200);
    state.musicOn = true;
    state.seqOn = true;
    state.currentPiece = { name: req.title, styleId: req.styleId, bpm: req.bpm };
    if (autoBtn) { autoBtn.textContent = '⏹ 停演'; autoBtn.classList.add('on'); }
    showNowTitle(state.currentPiece);
    if (bpmTag) { bpmTag.hidden = false; bpmTag.textContent = req.bpm + ' BPM'; }
    toast('🎼 TTA 生成完成：<b>' + req.title + '</b><br>A4=432Hz 已后期移调', 4200);
  }

  function buildHumTTAPrompt(notes) {
    var sid = (state.genStyle && state.genStyle !== 'auto') ? state.genStyle : pickStyleId();
    var req = buildMusicPrompt(sid);
    var contour = notes.slice(0, 16).map(function (n) { return n.midi; });
    req.source = 'hum';
    req.prompt += " This arrangement follows a hummed melody (MIDI pitches: " + contour.join('-') + "); "
      + "keep its contour and rhythm, render it purely instrumentally with the listed instruments, no vocals.";
    req.melody_midi = notes.map(function (n) {
      return { t: Math.round(n.t * 1000) / 1000, midi: n.midi, dur: Math.round((n.dur || 0.3) * 1000) / 1000 };
    });
    return req;
  }

  function humTTAGenerate() {
    if (!state.humNotes.length) { toast('还没有哼唱：先点「🎤 哼唱」哼几句', 4200); return; }
    var req = buildHumTTAPrompt(state.humNotes);
    if (TTA_CONFIG.getEndpoint()) {
      toast('🎼 正在把哼唱交给 text-to-audio 编曲…', 2600);
      fetchTTA(req).then(function (buf) {
        playTTAudio(buf, req);
      }).catch(function (err) {
        console.warn('[hum-tta]', err);
        toast('TTA 不可用，先用本地音色回放哼唱', 2600);
        playHum();
      });
    } else {
      toast('未配置 TTA 服务：先用本地音色回放哼唱', 3200);
      playHum();
    }
  }

  /* 曲名：按风格主题自由组合（意象 + 场景/情绪 + 连接词），不再是固定词组 */
  var TITLE_BANKS = {
    aurora: {
      a: ['极光', '星河', '月蚀', '霜降', '萤火', '雾岛', '光隙', '风隙', '云海', '晨雾', '雪原', '天光'],
      b: ['之梦', '低语', '漫游', '呼吸', '倒影', '余晖', '微光', '深处', '回响', '远方', '初雪', '流云'],
      c: ['·', '的', '与', '']
    },
    night: {
      a: ['夜色', '霓虹', '街灯', '晚风', '车窗', '月色', '雨夜', '月台', '巷口', '渡口', '灯火', '归途'],
      b: ['心动', '漫游', '低语', '回旋', '余温', '倒影', '守候', '晚祷', '絮语', '旧梦', '晚安', '轻叹'],
      c: ['·', '的', '与', '']
    },
    neon: {
      a: ['霓虹', '脉冲', '星火', '光速', '电光', '斑斓', '车流', '街角', '信号', '光斑', '天桥', '夜行'],
      b: ['律动', '轨迹', '派对', '回声', '闪烁', '狂奔', '热浪', '电流', '节拍', '不眠', '加速', '心跳'],
      c: ['·', '的', '与', '', '']
    },
    pulse: {
      a: ['脉冲', '涟漪', '鎏光', '光隙', '雷纹', '星火', '惊涛', '巨浪', '渊海', '穹顶', '山脊', '风暴'],
      b: ['轨迹', '回旋', '序曲', '光晕', '潮涌', '暗涌', '低鸣', '震颤', '回响', '壮阔', '奔雷', '远岸'],
      c: ['·', '的', '与', '']
    },
    grow: {
      a: ['潮生', '蔓长', '涌流', '回环', '星涌', '渐强', '溪流', '新叶', '年轮', '春潮', '萤火', '水光'],
      b: ['律动', '之潮', '上行', '渐变', '回声', '生长', '更迭', '复苏', '涟漪', '青苔', '晨露', '远方'],
      c: ['·', '的', '与', '']
    }
  };
  function makeTitle(w1, w2, c) {
    var out = w1 + c + w2;
    return out.replace(/^[·\s]+|[·\s]+$/g, '');
  }
  var PROGS = {
    '空灵': [[0, 5, 3, 4], [0, 3, 5, 4], [0, 4, 3, 5], [0, 5, 6, 4]],
    '优美': [[0, 3, 5, 4], [0, 4, 5, 3], [0, 5, 3, 4], [0, 2, 3, 4]],
    '震撼': [[0, 4, 5, 3], [0, 3, 4, 5], [0, 6, 5, 4], [0, 5, 4, 3]],
    '律动': [[0, 3, 3, 0], [0, 2, 0, 3]]
  };
  var RHYTHMS = {
    '空灵': [[0, 3, 5], [0, 4, 6.5], [0, 2.5, 6], [1, 4, 7]],
    '优美': [[0, 1.5, 3, 5], [0, 2, 3.5, 6], [0, 1, 2.5, 4, 6], [0, 2, 4, 5.5, 7]],
    '震撼': [[0, 1, 2, 3, 4, 5, 6, 7], [0, 0.5, 1, 2, 3, 4, 4.5, 5, 6], [0, 1, 2, 2.5, 3, 4, 5, 6, 7]],
    '律动': [[0, 1.5, 2.5, 3.5], [0, 0.75, 1.5, 2.5, 3.5], [0, 1, 2, 2.5, 3, 3.5]]
  };

  var SCHOOLS = {
    mozart: {
      prog: [[0, 3, 4, 0], [0, 4, 5, 0], [0, 5, 3, 4]],
      pats: [[0, 1, 2, 3, 4, 5, 6], [0, 2, 3, 4, 6], [0, 1, 2, 4, 5, 6]],
      alberti: true, counter: false, ostinato: false, grace: true
    },
    bach: {
      prog: [[0, 3, 4, 0], [0, 3, 5, 4], [0, 4, 3, 0]],
      pats: [[0, 1.5, 2, 3.5, 4, 5, 6], [0, 2, 3, 4, 5, 6]],
      alberti: false, counter: true, ostinato: false, grace: true
    },
    bartok: {
      prog: [[0, 3, 4, 0], [0, 2, 3, 0]],
      pats: [[0, 1.5, 2.5, 3, 4.5, 5.5, 6.5], [0, 1, 2.5, 4, 5, 5.5]],
      alberti: false, counter: false, ostinato: true, grace: false
    },
    debussy: {
      prog: [[0, 2, 3, 2], [0, 3, 1, 2], [0, 4, 2, 3]],
      pats: [[0, 2.5, 4, 6], [0, 1.5, 4, 6], [0, 3, 4, 6]],
      alberti: false, counter: false, ostinato: false, grace: true, suspension: true
    },
    beethoven: {
      prog: [[0, 3, 4, 0], [0, 4, 3, 0]],
      pats: [[0, 1, 2, 3, 4, 5, 6, 7], [0, 2, 3, 4, 6]],
      alberti: false, counter: false, ostinato: false, grace: false
    },
    reich: {
      prog: [[0, 3, 3, 0], [0, 2, 0, 3]],
      pats: [[0, 1, 1.5, 2, 2.5, 3, 4, 5, 5.5, 6, 6.5, 7], [0, 1, 2, 3, 4, 5, 6]],
      alberti: false, counter: false, ostinato: true, grace: false, phase: true
    },
    schubert: {
      prog: [[0, 5, 2, 4], [0, 3, 5, 2]],
      pats: [[0, 1.5, 2, 3.5, 4, 6], [0, 2, 3, 5, 6]],
      alberti: false, counter: true, ostinato: false, grace: true
    },
    part: {
      prog: [[0, 0, 3, 0], [0, 2, 0, 4]],
      pats: [[0, 3, 6], [0, 2.5, 6], [0, 4, 6]],
      alberti: false, counter: false, ostinato: false, grace: true, static: true
    },
    bruckner: {
      prog: [[0, 4, 3, 5], [0, 3, 5, 4]],
      pats: [[0, 1.5, 2, 4, 6], [0, 2, 3.5, 5, 6]],
      alberti: false, counter: true, ostinato: false, grace: true, wide: true
    }
  };

  var MEL_PATTERNS = {
    '空灵': [[0, 2.5, 4, 6], [0, 3, 4, 6], [0, 2, 4, 6.5], [0, 2.5, 4.5, 6]],
    '优美': [[0, 1, 2, 4, 6], [0, 2, 4, 5, 6], [0, 1.5, 4, 6], [0, 3, 4, 6]],
    '震撼': [[0, 1, 2, 3, 4, 5, 6, 7], [0, 1, 2, 4, 5, 6], [0, 2, 3, 4, 6, 7]],
    '律动': [[0, 1.5, 2.5, 4, 6], [0, 2, 4, 5, 6]]
  };
  var CONTOURS = [[0, 1, 2, 1, 0, 1], [1, 2, 1, 0, 1, 2], [0, 1, 0, -1, 0, 1], [2, 1, 0, 1, 2, 1]];

  /* 经典动机库：公共领域旋律型提炼（250 条，覆盖巴洛克/古典/浪漫/印象/东方/世界/拉格/圣咏） */
  /* 主题库：古典曲的和声进行与主题轮廓（来自公有领域 MIDI 分析） */
  /* 内置曲库：1381 首公有领域 MIDI（gzip+base64，运行时解压） */
  var MIDI_PACK_B64="";

var MIDI_PACK_INDEX=[];

var SKELETONS = [{"n":"Albeniz__alb_se2","bpm":105,"root":7,"mode":"minor","prog":[[0,0],[2,0],[2,1],[7,1],[7,1],[7,1],[10,0],[3,0],[10,0],[7,1],[2,0],[7,1],[7,1],[7,1],[10,0],[10,0]],"theme":[[0.0,0],[1.0,2],[1.5,3],[2.5,2],[3.0,0],[4.0,0],[6.0,0],[7.0,2],[7.5,3]],"step":1.0,"dur":254,"notes":120},{"n":"Albeniz__alb_se4","bpm":97,"root":8,"mode":"major","prog":[[1,0],[1,0],[5,1],[1,0],[1,0],[8,0],[1,0],[1,0],[8,0],[5,0],[10,0],[3,1],[0,1],[0,1],[8,0],[1,0]],"theme":[[0.0,0],[1.0,0],[2.0,0],[3.0,0],[3.17,-2],[4.0,-2],[4.0,0],[5.0,0],[6.0,0],[7.0,0],[8.0,0]],"step":1.0,"dur":213,"notes":120},{"n":"Albeniz__alb_se5","bpm":129,"root":2,"mode":"minor","prog":[[7,1],[7,1],[10,0],[7,1],[7,1],[7,1],[2,0],[2,0],[2,1],[2,0],[2,0],[2,1],[7,1],[7,1],[10,0],[7,1]],"theme":[[0.0,0],[0.25,0],[0.5,0],[0.75,1],[1.0,0],[1.5,0],[1.75,0],[2.0,0],[2.5,0],[3.0,0],[3.25,0],[3.5,0],[3.75,1],[4.0,0],[4.5,0],[4.75,0],[5.0,0],[5.5,0],[6.0,0],[6.25,0],[6.5,0],[6.75,1],[7.0,0],[7.5,0],[7.75,0],[8.0,0]],"step":1.0,"dur":275,"notes":120},{"n":"Albeniz__alb_se8","bpm":119,"root":3,"mode":"major","prog":[[3,0],[3,0],[7,1],[3,0],[7,1],[3,0],[3,0],[3,0],[5,1],[3,0],[3,0],[7,1],[3,0],[7,1],[3,0],[3,0]],"theme":[[0.0,0],[2.0,0],[3.0,1],[5.0,1],[6.0,0],[8.0,0]],"step":1.0,"dur":272,"notes":120},{"n":"Borodin__bor_ps7","bpm":81,"root":10,"mode":"minor","prog":[[8,0],[8,1],[4,0],[1,0],[6,0],[6,0],[6,0],[6,0],[1,0],[6,0],[0,0],[5,0],[2,1],[7,1],[7,1],[5,0]],"theme":[[0.0,0],[0.5,0],[1.0,2],[1.5,2],[2.0,0],[2.5,0],[3.0,2],[3.5,2],[4.0,0],[4.5,0],[5.0,2],[5.5,2],[6.0,0],[6.5,0],[7.0,2],[7.5,2],[8.0,0]],"step":1.0,"dur":122,"notes":120},{"n":"Chopin__chpn-p18","bpm":126,"root":5,"mode":"minor","prog":[[10,1],[10,1],[3,0],[0,0],[3,1],[3,1],[8,0],[5,0],[10,1],[7,1],[0,0],[5,1],[5,1],[0,0],[5,1],[5,1]],"theme":[[0.0,0],[0.25,-2],[0.5,-2],[4.0,0],[4.25,-2],[4.5,-2],[8.0,0]],"step":1.0,"dur":39,"notes":120},{"n":"Grieg__grieg_wanderer","bpm":100,"root":6,"mode":"minor","prog":[[7,0],[2,0],[6,0],[11,1],[2,0],[2,0],[2,0],[6,0],[10,0],[6,0],[6,0],[11,0],[0,0],[11,1],[11,1],[7,0]],"theme":[[0.0,0],[0.5,-2],[3.0,0],[3.25,-2],[3.38,0],[3.5,-2]],"step":1.0,"dur":55,"notes":120},{"n":"Haydn__haydn_8_3","bpm":51,"root":7,"mode":"major","prog":[[7,0],[7,0],[7,0],[4,1],[7,0],[7,0],[7,0],[4,1],[2,1],[9,1],[4,1],[4,1],[4,1],[7,0],[9,1],[4,1]],"theme":[[0.0,0],[0.5,0],[1.25,2],[1.38,4],[1.5,5],[2.0,5],[2.5,5],[3.5,4],[4.0,2],[4.5,2],[4.75,0],[5.5,0],[8.0,0]],"step":1.0,"dur":86,"notes":120},{"n":"Liszt__liz_et2","bpm":100,"root":7,"mode":"minor","prog":[[3,0],[8,0],[11,0],[2,1],[10,0],[10,0],[10,0],[10,0],[3,0],[3,0],[3,0],[3,0],[10,0],[10,0],[10,0],[10,0]],"theme":[[0.0,0],[0.12,0],[4.0,1],[4.12,1],[5.12,1],[6.12,1],[7.12,1]],"step":1.0,"dur":183,"notes":120},{"n":"Mussorgsky__muss_6","bpm":160,"root":1,"mode":"minor","prog":[[0,0],[10,0],[4,0],[10,1],[1,0],[9,0],[3,1],[6,0],[5,0],[5,0],[3,1],[6,0],[5,1],[10,0],[9,0],[9,0]],"theme":[[0.0,0],[0.12,0],[0.46,0],[0.79,0],[1.0,0],[1.06,2],[1.12,0],[2.0,0],[2.12,0],[2.46,0],[2.79,0],[3.0,0],[3.06,2],[3.12,0],[4.0,-1],[4.12,-1],[4.46,-1],[4.79,-1],[5.0,-1],[5.06,0],[5.12,-1],[6.0,-3],[6.12,-3],[6.46,-3],[6.79,-3],[7.0,-3],[7.06,-2],[7.12,-3],[8.0,-1]],"step":1.0,"dur":86,"notes":120},{"n":"Ravel__rav_gib","bpm":50,"root":10,"mode":"minor","prog":[[10,0],[10,0],[3,1],[3,1],[10,0],[3,0],[3,0],[3,1],[10,0],[3,1],[3,1],[10,0],[10,0],[10,0],[3,0],[3,0]],"theme":[[0.0,0],[0.5,0],[1.5,0],[2.0,0],[3.0,0],[4.0,0],[4.5,0],[5.5,0],[6.0,0],[7.0,0],[8.0,0]],"step":1.0,"dur":262,"notes":120},{"n":"Schubert__schub_d760_4","bpm":146,"root":4,"mode":"minor","prog":[[0,0],[1,1],[2,0],[3,0],[10,1],[9,1],[4,1],[2,1],[0,0],[4,0],[5,0],[9,0],[5,1],[4,1],[2,0],[2,0]],"theme":[[0.0,0],[0.5,1],[1.0,3],[1.5,4],[2.5,4],[3.0,4],[5.5,3],[6.5,3],[7.0,3]],"step":1.0,"dur":201,"notes":120},{"n":"Schumann__scn16_3","bpm":100,"root":7,"mode":"minor","prog":[[7,1],[7,1],[7,1],[7,1],[0,1],[7,1],[7,1],[7,1],[10,0],[0,1],[2,0],[7,1],[7,1],[0,1],[7,1],[7,1]],"theme":[[0.0,0],[2.0,0],[2.5,0],[2.83,2],[3.0,4],[3.5,3],[3.83,4],[4.0,6],[5.5,4],[5.83,6],[6.0,7],[6.5,6],[6.83,7],[7.0,9],[7.5,7],[7.83,9],[8.0,11]],"step":1.0,"dur":250,"notes":120},{"n":"Tchaikovsky__ty_september","bpm":126,"root":11,"mode":"minor","prog":[[2,0],[2,0],[7,0],[7,0],[7,0],[7,0],[7,0],[7,0],[7,0],[9,1],[11,1],[1,1],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[1.75,0],[2.0,0],[3.75,0],[4.0,0],[5.75,0],[6.0,0],[7.75,0],[8.0,0]],"step":1.0,"dur":170,"notes":120},{"n":"anna-magdalena-03","bpm":120,"root":9,"mode":"minor","prog":[[2,1],[5,0],[0,0],[5,0],[5,0],[0,0],[2,1],[0,0],[0,0],[0,0],[10,0],[9,0],[9,0],[9,0],[4,1],[7,0]],"theme":[[0.0,0],[1.0,2],[1.25,4],[1.5,5],[2.0,4],[3.0,5],[3.33,4],[3.67,2],[4.0,0],[6.0,2],[6.33,3],[6.67,2],[7.0,0],[7.33,2],[7.67,0]],"step":1.0,"dur":46,"notes":120},{"n":"ashover27","bpm":120,"root":7,"mode":"major","prog":[[7,0],[0,0],[7,0],[2,0],[0,0],[7,0],[7,0],[0,0],[7,0],[9,1],[7,0],[7,0],[7,0],[0,0],[7,0],[7,0]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.5,0],[3.0,1],[4.0,1],[4.5,1],[5.0,3],[5.5,1],[6.0,0],[7.0,0],[7.5,0]],"step":1.0,"dur":49,"notes":120},{"n":"ashover31","bpm":120,"root":1,"mode":"minor","prog":[[9,0],[4,0],[9,0],[9,0],[9,0],[4,0],[9,0],[9,0],[9,0],[9,0],[9,0],[6,1],[9,0],[9,0],[9,0],[6,1]],"theme":[[0.0,0],[0.5,0],[0.75,2],[1.0,0],[1.5,0],[1.75,2],[2.0,0],[3.0,0],[3.5,0],[3.75,2],[4.0,0],[4.5,0],[4.75,2],[5.0,0],[8.0,0]],"step":1.0,"dur":32,"notes":120},{"n":"ashover42","bpm":120,"root":11,"mode":"minor","prog":[[0,0],[7,0],[7,0],[4,0],[4,0],[11,1],[9,0],[4,1],[2,0],[7,0],[7,0],[4,0],[4,1],[11,1],[2,0],[7,0]],"theme":[[0.0,0],[1.0,0],[2.0,-1],[2.5,0],[3.0,0],[8.0,0]],"step":1.0,"dur":128,"notes":120},{"n":"hpps1","bpm":120,"root":7,"mode":"major","prog":[[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[2,0]],"theme":[[0.0,0],[5.0,0],[5.5,0],[6.5,0],[7.0,0],[8.0,0]],"step":1.0,"dur":96,"notes":120},{"n":"hpps45","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[7,0],[2,0],[4,1],[2,0],[7,0],[2,0],[2,0],[2,0],[7,0],[2,0],[4,1],[2,0],[7,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[3.0,4],[4.0,2],[4.5,4],[5.0,5],[7.0,5],[8.0,7]],"step":1.0,"dur":97,"notes":120},{"n":"hpps54","bpm":120,"root":9,"mode":"minor","prog":[[5,0],[4,0],[9,1],[4,0],[9,1],[4,0],[5,0],[4,0],[5,0],[4,0],[9,1],[4,0],[9,1],[4,0],[5,0],[4,0]],"theme":[[0.0,0],[1.0,-1],[2.0,-2],[3.0,-4],[3.5,-5],[4.0,-7],[4.5,-5],[5.0,-4],[6.0,-5],[6.5,-7]],"step":1.0,"dur":33,"notes":76},{"n":"jigs101","bpm":120,"root":2,"mode":"major","prog":[[7,0],[2,0],[7,0],[7,0],[2,0],[2,0],[7,0],[2,0],[7,0],[7,0],[2,0],[2,0],[7,0],[7,0],[0,0],[0,0]],"theme":[[0.0,0],[0.5,-2],[3.0,-2],[6.0,0],[6.5,-2],[7.5,0],[7.75,1],[8.0,3]],"step":1.0,"dur":73,"notes":120},{"n":"jigs120","bpm":120,"root":2,"mode":"major","prog":[[7,0],[7,0],[7,0],[7,0],[7,0],[4,1],[7,0],[7,0],[7,0],[7,0],[7,0],[2,0],[2,0],[2,0],[2,0],[9,0]],"theme":[[0.0,0],[3.5,2],[4.5,2],[5.0,0],[5.5,2],[6.0,3],[6.5,2],[8.0,2]],"step":1.0,"dur":49,"notes":106},{"n":"jigs126","bpm":120,"root":9,"mode":"major","prog":[[2,0],[2,0],[2,0],[7,0],[9,0],[9,0],[2,0],[2,0],[2,0],[7,0],[9,0],[9,0],[2,0],[2,0],[7,0],[9,0]],"theme":[[0.0,0],[0.25,2],[0.5,4],[1.0,5],[1.5,4],[2.0,4],[2.5,5],[3.0,4],[3.5,2],[4.5,0],[5.0,0],[6.0,2],[6.5,4],[7.0,5],[7.5,4],[8.0,4]],"step":1.0,"dur":49,"notes":120},{"n":"jigs139","bpm":120,"root":4,"mode":"minor","prog":[[4,1],[0,0],[4,1],[2,0],[4,1],[2,0],[4,1],[0,0],[4,1],[2,0],[11,1],[4,1],[0,0],[2,0],[2,0],[0,0]],"theme":[[0.0,0],[1.0,2],[1.5,4],[2.0,2],[2.5,0],[6.0,0],[7.0,2],[7.5,4],[8.0,2]],"step":1.0,"dur":47,"notes":120},{"n":"jigs158","bpm":120,"root":2,"mode":"major","prog":[[2,0],[7,0],[2,0],[2,0],[7,0],[2,0],[2,0],[7,0],[2,0],[2,0],[7,0],[2,0],[2,0],[2,0],[0,0],[0,0]],"theme":[[0.0,0],[1.5,0],[2.0,-2],[3.5,0],[4.0,2],[4.5,4],[5.0,5],[5.5,7],[6.0,5],[6.5,4],[7.0,2],[7.5,0],[8.0,-1]],"step":1.0,"dur":49,"notes":120},{"n":"jigs169","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[11,1],[2,0],[11,1],[11,1],[2,0],[2,0],[11,1],[2,0],[11,1],[11,1],[2,0],[2,0],[11,1],[2,0]],"theme":[[0.0,0],[3.0,0],[3.5,2],[4.0,4],[4.5,2],[5.0,0],[6.0,0]],"step":1.0,"dur":96,"notes":120},{"n":"jigs184","bpm":120,"root":4,"mode":"minor","prog":[[9,1],[0,0],[0,0],[0,0],[7,0],[4,1],[9,1],[0,0],[0,0],[0,0],[7,0],[4,1],[9,1],[4,1],[9,1],[0,0]],"theme":[[0.0,0],[2.5,1],[4.0,1],[5.0,3],[5.5,5],[6.0,6],[6.5,5],[7.0,5],[7.5,3],[8.0,1]],"step":1.0,"dur":49,"notes":118},{"n":"jigs213","bpm":120,"root":9,"mode":"major","prog":[[2,0],[2,0],[9,0],[2,0],[2,0],[4,1],[2,0],[2,0],[9,0],[2,0],[2,0],[4,1],[2,0],[2,0],[9,0],[2,0]],"theme":[[0.0,0],[0.25,2],[0.5,4],[1.5,4],[2.0,4],[3.0,4],[3.5,2],[4.0,4],[4.5,2],[5.0,0],[6.0,0],[6.5,-1],[7.5,0],[8.0,2]],"step":1.0,"dur":97,"notes":120},{"n":"jigs22","bpm":120,"root":7,"mode":"major","prog":[[7,0],[4,1],[7,0],[2,0],[2,0],[2,0],[7,0],[4,1],[7,0],[0,0],[7,0],[2,0],[7,0],[4,1],[7,0],[2,0]],"theme":[[0.0,0],[0.17,2],[0.33,4],[0.5,5],[2.0,4],[3.5,2],[5.0,0],[8.0,0]],"step":1.0,"dur":145,"notes":120},{"n":"jigs229","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[7,0],[2,0],[2,0],[2,0],[2,0],[2,0],[7,0],[2,0],[2,0],[2,0],[2,0],[4,1],[2,0]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.0,-1],[2.5,0],[4.0,0],[7.0,-1],[7.5,0],[8.0,2]],"step":1.0,"dur":49,"notes":120},{"n":"jigs238","bpm":120,"root":4,"mode":"minor","prog":[[7,0],[6,1],[0,0],[0,0],[7,0],[4,1],[2,0],[6,1],[0,0],[0,0],[7,0],[2,0],[4,1],[11,0],[4,1],[4,1]],"theme":[[0.0,0],[1.0,2],[1.5,4],[2.5,4],[3.0,4],[3.5,2],[4.0,0],[4.5,2],[5.5,2],[6.0,2],[6.5,0],[7.0,-1],[7.5,0]],"step":1.0,"dur":48,"notes":106},{"n":"jigs250","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[6,1],[2,0],[4,1],[2,0],[2,0],[2,0],[6,1],[2,0],[4,1],[2,0],[2,0],[4,1],[9,0],[2,0]],"theme":[[0.0,0],[2.5,-1],[3.0,0],[5.5,-1],[6.0,0],[7.0,-1],[7.5,0]],"step":1.0,"dur":47,"notes":98},{"n":"jigs261","bpm":120,"root":7,"mode":"major","prog":[[4,1],[7,0],[2,0],[4,1],[4,1],[7,0],[4,1],[7,0],[2,0],[4,1],[4,1],[7,0],[0,0],[2,0],[0,0],[4,1]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.0,1],[2.5,3],[3.0,5],[4.0,5],[4.5,5],[6.0,3],[7.0,3],[7.5,3]],"step":1.0,"dur":47,"notes":108},{"n":"jigs268","bpm":120,"root":2,"mode":"minor","prog":[[2,1],[2,1],[0,0],[9,1],[2,1],[7,1],[2,1],[2,1],[0,0],[9,1],[2,1],[7,1],[2,1],[5,0],[0,0],[0,0]],"theme":[[0.0,0],[1.0,2],[1.5,3],[2.5,5],[3.0,7],[3.5,5],[4.0,3],[4.5,2],[5.0,0]],"step":1.0,"dur":49,"notes":120},{"n":"jigs272","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[7,0],[2,0],[4,1],[2,0],[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[9,0],[2,0]],"theme":[[0.0,0],[3.0,0],[3.5,2],[4.5,2],[5.0,4],[6.0,6],[6.5,7],[8.0,7]],"step":1.0,"dur":47,"notes":120},{"n":"jigs292","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[9,0],[2,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,0],[1.5,0],[5.5,-1],[6.0,0],[6.5,2],[7.0,0],[7.5,0]],"step":1.0,"dur":49,"notes":120},{"n":"jigs295","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[5,0],[2,0],[11,0],[0,0],[0,0],[0,0],[9,0],[2,0],[7,0],[0,0],[0,0],[9,1],[9,1],[2,0]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.5,0],[3.0,0],[4.5,0],[5.5,0],[6.0,2],[7.0,2],[7.5,2]],"step":1.0,"dur":48,"notes":79},{"n":"jigs305","bpm":120,"root":9,"mode":"major","prog":[[2,0],[6,1],[4,1],[2,0],[4,1],[2,0],[2,0],[6,1],[4,1],[2,0],[4,1],[2,0],[6,1],[6,1],[6,1],[6,1]],"theme":[[0.0,0],[1.5,0],[2.5,1],[3.0,3],[4.0,1],[4.5,0],[6.0,0],[7.5,0]],"step":1.0,"dur":47,"notes":113},{"n":"jigs336","bpm":120,"root":2,"mode":"minor","prog":[[2,1],[2,1],[4,1],[2,1],[0,0],[4,1],[2,1],[2,1],[4,1],[2,1],[0,0],[4,1],[2,1],[2,1],[2,1],[2,1]],"theme":[[0.0,0],[0.5,1],[1.0,0],[3.0,0],[3.5,1],[4.0,0],[6.0,0],[6.5,1],[7.0,0],[8.0,0]],"step":1.0,"dur":47,"notes":111},{"n":"jigs34","bpm":120,"root":4,"mode":"minor","prog":[[9,1],[9,1],[7,0],[7,0],[9,1],[9,1],[9,1],[9,1],[7,0],[7,0],[9,1],[9,1],[9,1],[0,0],[0,0],[7,0]],"theme":[[0.0,0],[1.0,1],[2.0,3],[2.5,5],[3.0,3],[3.5,1],[4.0,0],[7.0,0],[8.0,1]],"step":1.0,"dur":49,"notes":120},{"n":"jigs37","bpm":120,"root":4,"mode":"minor","prog":[[9,1],[9,1],[7,0],[4,1],[9,1],[9,1],[9,1],[9,1],[7,0],[4,1],[9,1],[9,1],[9,1],[0,0],[4,1],[0,0]],"theme":[[0.0,0],[1.0,1],[2.0,3],[2.5,5],[3.0,3],[3.5,1],[4.0,0],[7.0,0],[8.0,1]],"step":1.0,"dur":49,"notes":112},{"n":"jigs6","bpm":120,"root":2,"mode":"minor","prog":[[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[1,1],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,3],[1.5,2],[2.0,0],[6.0,0],[6.5,2],[7.0,3],[7.5,2],[8.0,0]],"step":1.0,"dur":128,"notes":120},{"n":"jigs70","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[7,0],[2,0],[2,0]],"theme":[[0.0,0],[1.5,0],[3.0,0],[4.0,0],[4.5,2],[5.0,4],[5.5,4],[6.0,4],[6.5,5],[7.0,4],[7.5,5],[8.0,7]],"step":1.0,"dur":49,"notes":120},{"n":"morris10","bpm":120,"root":2,"mode":"major","prog":[[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[0.5,0],[1.0,-2],[1.5,-3],[2.0,-5],[4.0,-5],[4.5,-3],[5.0,-2],[5.5,0],[6.0,2],[6.5,0],[7.0,2],[7.5,0],[8.0,0]],"step":1.0,"dur":193,"notes":120},{"n":"morris7","bpm":120,"root":7,"mode":"major","prog":[[2,0],[7,0],[0,0],[7,0],[2,0],[7,0],[0,0],[2,0],[7,0],[7,0],[0,0],[7,0],[2,0],[7,0],[0,0],[2,0]],"theme":[[0.0,0],[1.0,0],[2.0,0],[2.5,-1],[4.0,0],[5.0,2],[5.5,4],[6.0,5],[7.0,4],[7.5,5],[8.0,7]],"step":1.0,"dur":145,"notes":120},{"n":"reelsa-c23","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[7,0],[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[7,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.0,4],[2.5,4],[3.0,4],[4.0,5],[4.5,4],[5.0,2],[7.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsa-c27","bpm":120,"root":7,"mode":"major","prog":[[2,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[9,1],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[9,1]],"theme":[[0.0,0],[1.0,0],[1.5,1],[2.0,3],[2.5,5],[3.0,3],[3.5,1],[4.0,0],[6.0,1],[6.5,3],[7.0,1],[7.5,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsa-c35","bpm":120,"root":4,"mode":"minor","prog":[[4,1],[9,0],[4,1],[9,0],[4,1],[9,0],[9,1],[4,1],[4,1],[9,0],[4,1],[9,0],[4,1],[9,0],[9,1],[4,1]],"theme":[[0.0,0],[2.0,-2],[3.0,-2],[3.5,0],[4.0,-2],[8.0,0]],"step":1.0,"dur":63,"notes":120},{"n":"reelsa-c36","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[7,0],[9,0],[2,0],[2,0],[7,0],[9,0]],"theme":[[0.0,0],[0.5,0],[0.75,0],[1.0,0],[1.5,0],[2.0,2],[2.5,2],[2.75,2],[3.0,2],[3.5,2],[4.0,0],[4.5,0],[4.75,0],[5.0,0],[8.0,0]],"step":1.0,"dur":31,"notes":120},{"n":"reelsa-c49","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[2,0],[2,0],[2,0],[7,0],[0,0],[2,0],[7,0],[7,0],[2,0],[2,0],[2,0],[7,0],[0,0],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-3],[3.0,-3],[4.0,-5],[4.5,-3],[5.0,-2],[7.0,-2]],"step":1.0,"dur":33,"notes":62},{"n":"reelsa-c5","bpm":120,"root":9,"mode":"major","prog":[[9,0],[9,0],[2,0],[9,0],[4,0],[9,0],[2,0],[4,0],[9,0],[9,0],[2,0],[9,0],[4,0],[9,0],[2,0],[4,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.0,4],[3.0,5],[3.5,4],[4.0,2],[4.5,0],[7.0,0]],"step":1.0,"dur":64,"notes":102},{"n":"reelsa-c51","bpm":120,"root":0,"mode":"major","prog":[[7,0],[0,0],[0,0],[5,0],[5,0],[7,0],[7,0],[0,0],[0,0],[0,0],[2,0],[7,0],[7,0],[0,0],[2,0],[7,0]],"theme":[[0.0,0],[1.0,2],[2.0,4],[3.0,5],[5.0,5],[7.0,5]],"step":1.0,"dur":64,"notes":73},{"n":"reelsa-c53","bpm":120,"root":7,"mode":"major","prog":[[2,0],[7,0],[9,1],[7,0],[7,0],[0,0],[4,1],[9,1],[2,0],[7,0],[9,1],[7,0],[7,0],[9,1],[2,0],[0,0]],"theme":[[0.0,0],[1.0,1],[2.0,3],[4.0,1],[5.5,0],[6.0,1],[7.0,3]],"step":1.0,"dur":64,"notes":90},{"n":"reelsa-c61","bpm":120,"root":2,"mode":"minor","prog":[[9,0],[2,1],[5,0],[2,1],[9,1],[2,1],[5,0],[2,1],[2,1],[2,1],[5,0],[2,1],[9,1],[2,1],[5,0],[2,1]],"theme":[[0.0,0],[1.0,0],[1.5,2],[2.0,4],[2.5,2],[3.0,0],[3.5,2],[4.0,4],[4.5,2],[5.0,0],[5.5,2],[8.0,0]],"step":1.0,"dur":65,"notes":118},{"n":"reelsa-c66","bpm":120,"root":9,"mode":"major","prog":[[0,0],[9,0],[4,0],[9,0],[4,0],[9,0],[4,0],[9,0],[1,1],[9,0],[4,0],[9,0],[4,0],[9,0],[4,0],[9,0]],"theme":[[0.0,0],[0.5,0],[1.5,0],[2.5,0],[3.5,2],[4.0,4],[4.5,2],[5.0,0],[8.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsa-c67","bpm":120,"root":2,"mode":"major","prog":[[6,0],[2,0],[9,0],[2,0],[9,0],[4,1],[4,1],[4,1],[4,1],[2,0],[9,0],[2,0],[7,0],[6,0],[2,0],[4,1]],"theme":[[0.0,0],[1.0,-2],[1.5,-2],[2.0,-2],[4.0,0],[4.5,-2],[5.0,-2],[5.5,-2],[6.0,-2],[8.0,-2]],"step":1.0,"dur":64,"notes":120},{"n":"reelsa-c71","bpm":120,"root":2,"mode":"major","prog":[[9,0],[7,0],[2,0],[2,0],[7,0],[2,0],[2,0],[2,0],[4,1],[7,0],[2,0],[4,1],[9,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[0.33,2],[0.67,4],[1.0,5],[2.0,5],[2.5,5],[3.0,5],[4.0,4],[4.5,2],[5.0,0],[5.5,2],[6.5,0],[8.0,0]],"step":1.0,"dur":192,"notes":120},{"n":"reelsa-c8","bpm":120,"root":9,"mode":"major","prog":[[2,0],[9,0],[9,0],[9,0],[7,0],[9,0],[9,0],[1,1],[9,0],[9,0],[9,0],[9,0],[7,0],[9,0],[9,0],[1,1]],"theme":[[0.0,0],[0.5,-2],[1.0,-3],[6.0,-3],[6.5,-2],[7.0,0]],"step":1.0,"dur":65,"notes":118},{"n":"reelsd-g11","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[4,1],[2,0],[4,1],[2,0],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[1.0,0],[2.0,0],[3.0,2],[4.0,0],[5.0,2],[6.0,0],[8.0,0]],"step":1.0,"dur":79,"notes":120},{"n":"reelsd-g37","bpm":120,"root":4,"mode":"minor","prog":[[11,0],[4,1],[7,0],[4,1],[2,0],[4,1],[7,0],[4,1],[4,1],[4,1],[7,0],[4,1],[2,0],[4,1],[7,0],[4,1]],"theme":[[0.0,0],[1.0,0],[1.5,2],[2.0,4],[2.5,5],[3.0,4],[3.5,2],[4.0,0],[5.0,0],[5.5,2],[6.0,4]],"step":1.0,"dur":64,"notes":120},{"n":"reelsd-g52","bpm":120,"root":4,"mode":"minor","prog":[[0,0],[7,0],[7,0],[0,0],[0,0],[7,0],[2,0],[7,0],[9,0],[2,1],[7,0],[4,1],[9,1],[9,1],[7,0],[3,0]],"theme":[[0.0,0],[2.0,0],[2.5,-1],[3.0,0],[4.0,-1],[6.0,-1],[6.5,-3],[7.0,-1],[8.0,-3]],"step":1.0,"dur":62,"notes":97},{"n":"reelsd-g53","bpm":120,"root":11,"mode":"minor","prog":[[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[0,0],[2,0],[7,0],[7,0],[7,0],[7,0],[2,0],[7,0],[0,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,0],[1.5,-2],[4.0,0],[4.5,2],[5.0,0],[8.0,0]],"step":1.0,"dur":65,"notes":106},{"n":"reelsd-g57","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[7,0],[4,1],[7,0],[2,0],[2,0],[0,0],[2,0],[7,0],[7,0],[7,0],[7,0],[2,0],[9,0],[2,0]],"theme":[[0.0,0],[1.0,1],[2.0,3],[3.0,3],[4.0,3],[5.0,5],[6.0,3]],"step":1.0,"dur":64,"notes":89},{"n":"reelsd-g58","bpm":120,"root":2,"mode":"major","prog":[[4,0],[2,0],[2,0],[9,0],[9,0],[2,0],[7,0],[9,0],[2,0],[2,0],[2,0],[9,0],[9,0],[2,0],[7,0],[9,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-4],[5.0,-4],[6.5,-4],[7.0,-4],[8.0,-4]],"step":1.0,"dur":33,"notes":58},{"n":"reelsd-g61","bpm":120,"root":9,"mode":"major","prog":[[2,0],[2,0],[2,0],[4,1],[9,0],[2,0],[2,0],[4,1],[9,0],[2,0],[2,0],[4,1],[9,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.0,2],[2.5,4],[3.0,2],[4.0,0],[5.0,0],[6.5,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsd-g70","bpm":120,"root":7,"mode":"major","prog":[[4,1],[7,0],[7,0],[9,1],[7,0],[7,0],[7,0],[9,1],[7,0],[7,0],[7,0],[9,1],[7,0],[7,0],[7,0],[9,1]],"theme":[[0.0,0],[1.0,0],[2.0,-2],[2.5,0],[3.0,1],[3.5,0],[4.0,1],[4.5,0],[5.0,-2],[5.5,0],[6.0,1],[6.5,3],[7.0,5],[8.0,3]],"step":1.0,"dur":65,"notes":120},{"n":"reelsh-l16","bpm":120,"root":5,"mode":"major","prog":[[0,0],[5,0],[2,1],[0,0],[5,0],[5,0],[0,0],[2,1],[0,0],[5,0],[2,1],[0,0],[5,0],[5,0],[0,0],[2,1]],"theme":[[0.0,0],[1.0,0],[1.5,-1],[2.0,0],[3.0,0],[3.5,2],[4.0,4],[4.5,2],[5.0,0],[5.5,-1],[6.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsh-l20","bpm":120,"root":2,"mode":"major","prog":[[6,0],[2,0],[2,0],[2,0],[2,0],[7,0],[7,0],[2,0],[4,1],[2,0],[2,0],[2,0],[2,0],[4,0],[1,1],[9,0]],"theme":[[0.0,0],[1.0,1],[2.0,3],[4.0,3],[6.0,3],[7.0,3],[8.0,5]],"step":1.0,"dur":64,"notes":75},{"n":"reelsh-l25","bpm":120,"root":9,"mode":"major","prog":[[1,0],[9,0],[9,0],[9,0],[11,1],[11,1],[4,0],[4,0],[1,1],[9,0],[9,0],[9,0],[2,0],[2,0],[1,1],[4,0]],"theme":[[0.0,0],[0.5,1],[1.0,3],[1.5,5],[2.0,3],[2.5,1],[3.0,0],[7.0,0]],"step":1.0,"dur":64,"notes":120},{"n":"reelsh-l33","bpm":120,"root":9,"mode":"major","prog":[[1,0],[9,0],[9,0],[9,0],[11,1],[4,0],[4,0],[4,0],[9,0],[9,0],[9,0],[9,0],[2,0],[9,1],[9,0],[4,0]],"theme":[[0.0,0],[0.5,1],[1.0,3],[1.5,5],[2.0,3],[2.5,1],[3.0,0],[7.0,0]],"step":1.0,"dur":64,"notes":117},{"n":"reelsh-l44","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[2,0],[2,0],[2,0],[7,0],[2,0],[4,1],[9,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[4.0,0],[5.0,0],[6.0,1],[6.5,0],[7.0,1],[8.0,3]],"step":1.0,"dur":64,"notes":120},{"n":"reelsh-l45","bpm":120,"root":9,"mode":"major","prog":[[4,1],[2,0],[2,0],[6,1],[7,0],[1,1],[11,0],[2,0],[6,1],[2,0],[6,1],[4,0],[4,0],[9,0],[1,0],[4,0]],"theme":[[0.0,0],[1.0,2],[2.0,0],[4.0,0],[5.0,2],[6.0,0],[8.0,0]],"step":1.0,"dur":193,"notes":120},{"n":"reelsh-l58","bpm":120,"root":7,"mode":"major","prog":[[9,0],[7,0],[7,0],[9,1],[2,0],[7,0],[4,1],[9,1],[7,0],[7,0],[7,0],[9,1],[2,0],[7,0],[4,1],[9,1]],"theme":[[0.0,0],[0.5,-2],[2.5,-2],[3.0,0],[4.0,0],[6.5,-2],[7.0,0],[8.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsh-l59","bpm":120,"root":7,"mode":"major","prog":[[9,1],[7,0],[7,0],[9,1],[9,1],[7,0],[4,1],[9,1],[7,0],[7,0],[7,0],[9,1],[9,1],[7,0],[4,1],[9,1]],"theme":[[0.0,0],[0.5,-1],[3.5,-1],[4.0,0],[4.5,-1],[7.5,-1]],"step":1.0,"dur":65,"notes":120},{"n":"reelsh-l70","bpm":120,"root":9,"mode":"minor","prog":[[4,0],[9,1],[9,1],[11,0],[4,0],[9,1],[9,1],[4,0],[9,1],[9,1],[9,1],[11,0],[4,0],[9,1],[9,1],[4,0]],"theme":[[0.0,0],[1.0,0],[2.0,0],[2.5,1],[3.0,0],[4.0,0],[4.5,1],[5.0,0],[5.5,-2],[8.0,0]],"step":1.0,"dur":97,"notes":120},{"n":"reelsh-l92","bpm":120,"root":5,"mode":"major","prog":[[0,0],[0,0],[2,1],[5,0],[7,1],[0,0],[2,1],[0,0],[5,0],[0,0],[2,1],[5,0],[7,1],[0,0],[2,1],[0,0]],"theme":[[0.0,0],[1.5,0],[2.0,2],[3.0,0],[3.5,2],[4.0,4],[5.0,2],[5.5,4],[6.0,5],[7.0,4],[7.5,5],[8.0,7]],"step":1.0,"dur":65,"notes":120},{"n":"reelsm-q11","bpm":120,"root":9,"mode":"major","prog":[[2,0],[6,1],[6,1],[11,1],[11,1],[6,1],[9,0],[11,1],[9,0],[6,1],[6,1],[11,1],[11,1],[6,1],[9,0],[11,1]],"theme":[[0.0,0],[0.5,-2],[1.0,-3],[3.5,-5],[6.5,-5],[7.0,-3],[8.0,-5]],"step":1.0,"dur":65,"notes":120},{"n":"reelsm-q32","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[4,1],[2,0],[9,0],[2,0],[4,1],[6,1],[2,0],[2,0],[4,1],[2,0],[9,0],[2,0],[4,1],[6,1]],"theme":[[0.0,0],[0.5,0],[1.0,0],[1.5,2],[2.0,4],[3.0,2],[3.5,4],[4.0,5],[6.0,5],[7.0,4],[7.5,2],[8.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsm-q40","bpm":120,"root":2,"mode":"major","prog":[[2,0],[7,0],[2,0],[9,0],[2,0],[7,0],[9,0],[2,0],[2,0],[7,0],[2,0],[9,0],[2,0],[7,0],[9,0],[2,0]],"theme":[[0.0,0],[2.5,2],[3.5,2],[4.0,2],[5.0,2],[6.0,0],[7.0,0],[7.5,2],[8.0,0]],"step":1.0,"dur":64,"notes":120},{"n":"reelsm-q58","bpm":120,"root":2,"mode":"minor","prog":[[2,0],[2,1],[2,1],[2,1],[2,1],[5,0],[2,1],[0,0],[9,0],[2,1],[2,1],[2,1],[2,1],[7,1],[9,0],[2,1]],"theme":[[0.0,0],[1.0,2],[2.0,3],[4.0,2],[5.0,0],[6.0,0],[8.0,0]],"step":1.0,"dur":64,"notes":88},{"n":"reelsm-q59","bpm":120,"root":2,"mode":"major","prog":[[6,0],[2,0],[2,0],[2,0],[2,0],[7,0],[7,0],[2,0],[6,1],[2,0],[2,0],[2,0],[2,0],[4,0],[1,1],[9,0]],"theme":[[0.0,0],[1.0,1],[2.0,3],[4.0,3],[5.0,5],[6.0,3],[7.0,1],[8.0,0]],"step":1.0,"dur":64,"notes":72},{"n":"reelsm-q68","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[1.5,0],[2.0,0],[3.5,0],[4.0,0],[5.5,0],[6.5,0],[7.0,1],[8.0,0]],"step":1.0,"dur":128,"notes":120},{"n":"reelsm-q7","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[7,0],[2,0],[2,0],[7,0],[4,0],[9,0],[2,0],[7,0],[2,0],[11,1],[4,0],[9,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.5,2],[3.0,0],[4.0,2],[5.0,4]],"step":1.0,"dur":64,"notes":82},{"n":"reelsr-t12","bpm":120,"root":4,"mode":"minor","prog":[[7,0],[4,1],[4,1],[4,1],[9,1],[4,1],[4,1],[4,1],[4,1],[4,1],[4,1],[4,1],[9,1],[4,1],[4,1],[4,1]],"theme":[[0.0,0],[0.5,2],[1.0,3],[1.5,2],[2.0,0],[2.5,-2],[3.0,0],[3.5,-2]],"step":1.0,"dur":65,"notes":120},{"n":"reelsr-t14","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[7,0],[9,0],[2,0],[2,0],[7,0],[9,0],[2,0],[2,0],[7,0],[9,0],[2,0],[2,0],[7,0],[9,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[3.0,4],[4.0,2],[4.5,4],[5.0,5],[6.0,4],[7.0,2],[8.0,0]],"step":1.0,"dur":64,"notes":114},{"n":"reelsr-t2","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[9,0],[9,0],[2,0],[2,0],[9,0],[9,0],[2,0],[2,0],[4,1],[9,0],[2,0],[2,0],[7,0],[2,0]],"theme":[[0.0,0],[2.0,0],[4.0,0],[5.25,2],[6.0,2],[6.5,0],[7.25,0],[7.5,2],[8.0,0]],"step":1.0,"dur":48,"notes":120},{"n":"reelsr-t21","bpm":120,"root":0,"mode":"major","prog":[[9,0],[0,0],[5,0],[0,0],[5,0],[0,0],[5,0],[0,0],[5,0],[0,0],[5,0],[0,0],[5,0],[0,0],[5,0],[0,0]],"theme":[[0.0,0],[1.0,-2],[2.5,-4],[3.0,-5],[4.0,-7],[5.0,-9],[5.5,-7],[6.0,-9]],"step":1.0,"dur":65,"notes":120},{"n":"reelsr-t23","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[1.0,0],[2.5,0],[3.0,2],[4.0,0],[5.0,0],[6.5,0],[7.0,2],[8.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsr-t30","bpm":120,"root":7,"mode":"major","prog":[[7,0],[2,0],[7,0],[0,0],[2,0],[2,0],[7,0],[0,0],[7,0],[2,0],[7,0],[0,0],[2,0],[2,0],[7,0],[0,0]],"theme":[[0.0,0],[0.5,2],[1.0,3],[2.0,3],[3.0,2],[4.0,2],[5.0,0],[6.0,0],[6.5,2],[7.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsr-t40","bpm":120,"root":0,"mode":"major","prog":[[7,0],[0,0],[0,0],[2,1],[2,1],[7,0],[0,0],[9,1],[7,0],[0,0],[0,0],[9,1],[2,1],[9,1],[2,0],[0,0]],"theme":[[0.0,0],[1.0,0],[2.0,2],[3.0,4],[4.0,2],[5.0,2],[5.5,0],[6.0,0],[8.0,2]],"step":1.0,"dur":64,"notes":96},{"n":"reelsr-t46","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[0,0],[9,1],[7,0],[2,0],[7,0],[4,1],[2,0],[7,0],[0,0],[9,1],[7,0],[2,0],[7,0],[4,1]],"theme":[[0.0,0],[0.5,1],[1.0,3],[2.0,3],[3.0,3],[4.0,3],[5.0,5],[6.0,3],[7.0,1],[8.0,0]],"step":1.0,"dur":128,"notes":120},{"n":"reelsr-t48","bpm":120,"root":2,"mode":"major","prog":[[7,0],[7,0],[7,0],[2,0],[2,0],[2,0],[2,0],[4,1],[7,0],[7,0],[7,0],[0,0],[9,1],[7,0],[2,0],[7,0]],"theme":[[0.0,0],[1.0,0],[1.5,-2],[4.0,0],[5.0,0],[5.5,-2],[8.0,0]],"step":1.0,"dur":99,"notes":120},{"n":"reelsr-t53","bpm":120,"root":2,"mode":"major","prog":[[2,0],[11,1],[2,0],[7,0],[2,0],[11,1],[2,0],[7,0],[2,0],[11,1],[2,0],[7,0],[2,0],[11,1],[2,0],[7,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.5,5],[3.0,4],[3.5,2],[4.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsr-t76","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[0,0],[11,1],[7,0],[7,0],[0,0],[11,1],[2,0],[2,0],[0,0],[7,0],[2,0],[2,0],[0,0],[7,0]],"theme":[[0.0,0],[2.0,0],[4.0,0],[5.25,1],[5.75,1],[6.25,1],[7.25,1],[7.5,3],[7.75,5],[8.0,3]],"step":1.0,"dur":48,"notes":120},{"n":"reelsr-t81","bpm":120,"root":2,"mode":"major","prog":[[4,0],[2,0],[2,0],[4,1],[4,1],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[4,1],[4,1],[2,0],[2,0],[9,0]],"theme":[[0.0,0],[1.0,2],[3.0,2],[5.0,2],[5.5,3],[6.0,2],[6.5,0],[7.0,-2],[7.5,-1],[8.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsr-t91","bpm":120,"root":7,"mode":"major","prog":[[9,0],[7,0],[7,0],[4,1],[9,1],[7,0],[7,0],[7,0],[7,0],[7,0],[7,0],[4,1],[9,1],[7,0],[7,0],[7,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-4],[2.0,-4],[2.5,-2],[3.0,-4],[8.0,-4]],"step":1.0,"dur":65,"notes":120},{"n":"reelsu-z26","bpm":120,"root":7,"mode":"major","prog":[[2,0],[7,0],[0,0],[0,0],[2,0],[7,0],[0,0],[0,0],[7,0],[7,0],[0,0],[0,0],[2,0],[7,0],[0,0],[0,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[1.5,2],[2.0,0],[5.0,0],[7.0,0]],"step":1.0,"dur":65,"notes":120},{"n":"reelsu-z33","bpm":120,"root":9,"mode":"major","prog":[[1,0],[1,1],[9,0],[2,0],[1,1],[9,0],[9,0],[11,1],[11,1],[9,0],[9,0],[2,0],[9,0],[2,0],[9,0],[11,1]],"theme":[[0.0,0],[0.5,1],[1.0,3],[2.0,3],[2.5,5],[3.0,3],[3.5,1],[4.0,0],[4.5,-2]],"step":1.0,"dur":97,"notes":120},{"n":"slip4","bpm":120,"root":9,"mode":"major","prog":[[1,1],[9,0],[2,0],[4,0],[9,0],[1,1],[4,0],[9,0],[9,0],[9,0],[11,1],[9,0],[2,0],[1,1],[2,0],[2,0]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.0,1],[2.5,3],[3.0,1],[3.5,0],[4.0,-2],[4.5,0],[5.5,0],[6.0,0],[6.5,-2],[7.5,-2]],"step":1.0,"dur":36,"notes":104},{"n":"slip7","bpm":120,"root":7,"mode":"minor","prog":[[7,1],[7,1],[7,1],[2,0],[7,1],[7,1],[0,1],[0,1],[7,1],[7,1],[7,1],[7,1],[2,0],[7,1],[7,1],[0,1]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.0,-1],[3.0,-1],[4.5,0],[5.5,0],[6.0,0],[6.5,-1],[7.5,-1],[8.0,0]],"step":1.0,"dur":107,"notes":120},{"n":"slip8","bpm":120,"root":4,"mode":"minor","prog":[[0,0],[9,1],[9,1],[7,0],[4,1],[9,1],[9,1],[4,1],[4,1],[7,0],[2,0],[9,1],[9,1],[7,0],[9,1],[4,1]],"theme":[[0.0,0],[0.5,1],[1.0,0],[1.5,-2],[2.0,-4],[2.5,-5],[7.5,-5],[8.0,-4]],"step":1.0,"dur":38,"notes":90},{"n":"waltzes13","bpm":120,"root":7,"mode":"major","prog":[[7,0],[11,0],[4,1],[0,1],[7,0],[9,1],[7,0],[11,0],[4,1],[0,1],[11,1],[7,0],[0,0],[0,0],[7,0],[7,0]],"theme":[[0.0,0],[1.5,-1],[2.0,0],[3.0,-2],[4.0,0],[5.0,-2],[6.0,-4],[8.0,-4]],"step":1.0,"dur":96,"notes":120},{"n":"waltzes33","bpm":120,"root":7,"mode":"major","prog":[[7,0],[0,0],[7,0],[7,0],[7,0],[9,1],[2,0],[0,0],[7,0],[7,0],[2,0],[7,0],[7,0],[4,1],[11,1],[4,1]],"theme":[[0.0,0],[1.0,0],[2.5,-2],[3.0,-3],[4.0,-5],[5.5,-7],[6.0,-5],[7.0,-3]],"step":1.0,"dur":60,"notes":95},{"n":"waltzes38","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[0,0],[7,0],[7,0],[4,1],[2,0],[7,0],[0,0],[7,0],[7,0],[2,0],[2,0],[7,0],[9,1],[2,0]],"theme":[[0.0,0],[1.0,0],[2.5,-2],[3.0,-3],[4.0,-3],[5.0,-5],[7.0,-7],[8.0,-8]],"step":1.0,"dur":96,"notes":120},{"n":"waltzes40","bpm":120,"root":5,"mode":"major","prog":[[5,0],[0,0],[2,1],[2,1],[10,0],[10,0],[2,1],[9,0],[2,1],[2,1],[10,0],[5,0],[5,0],[5,0],[5,0],[0,0]],"theme":[[0.0,0],[1.0,0],[3.0,0],[4.0,0],[6.0,2],[7.0,0]],"step":1.0,"dur":96,"notes":120},{"n":"xmas2","bpm":120,"root":10,"mode":"major","prog":[[3,0],[5,0],[3,0],[10,0],[3,0],[5,0],[3,0],[10,0],[10,0],[0,1],[7,1],[5,0],[7,1],[5,0],[3,0],[10,0]],"theme":[[0.0,0],[1.0,0],[2.0,2],[2.5,0],[3.0,-1],[3.5,-3],[8.0,-3]],"step":1.0,"dur":47,"notes":100},{"n":"Burgmueller__burg_spinnerlied","bpm":110,"root":2,"mode":"major","prog":[[9,0],[2,0],[2,0],[6,1],[11,1],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[6,1],[11,1],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[1.0,0],[1.83,0],[2.0,2],[2.17,0],[2.83,0],[3.0,2],[3.17,0],[4.0,0],[4.83,2],[5.0,4],[5.17,2],[5.67,0],[5.83,2],[6.0,4],[6.17,6],[6.33,7],[6.5,9],[6.67,11],[6.83,12],[7.0,13],[7.17,16],[7.33,14],[7.5,12],[7.67,14],[7.83,12],[8.0,11]],"step":0.9615384615384616,"dur":87,"notes":120},{"n":"reelsm-q71","bpm":120,"root":7,"mode":"minor","prog":[[7,1],[2,0],[7,1],[7,1],[7,1],[2,0],[7,1],[7,1],[7,1],[2,0],[0,1],[7,1],[7,1],[2,0],[0,1],[7,1]],"theme":[[0.0,0],[0.25,-1],[0.5,0],[0.75,1],[1.0,0],[1.25,-2],[1.5,-4],[1.75,-5],[2.0,-7],[2.5,-4],[3.0,-4],[3.25,-5],[3.5,-7],[4.5,-5],[5.0,-5],[5.25,-7],[6.0,-7],[6.5,-7],[6.75,-5],[7.0,-4],[7.25,-5],[7.5,-4],[7.75,-2],[8.0,0]],"step":0.9565217391304348,"dur":32,"notes":120},{"n":"Haydn__haydn_7_1","bpm":89,"root":0,"mode":"major","prog":[[0,0],[0,0],[0,0],[0,0],[7,0],[0,0],[0,0],[0,0],[0,0],[7,0],[0,0],[7,0],[0,0],[0,0],[0,0],[0,0]],"theme":[[0.0,0],[0.25,0],[0.5,0],[0.71,0],[0.88,0],[2.62,0],[2.75,1],[2.88,3],[3.38,8],[3.88,7],[4.38,5],[4.88,3],[5.88,1],[6.0,3],[6.12,1],[6.25,3],[6.38,1],[6.5,3],[6.62,1],[6.71,3],[6.79,1],[6.88,0],[7.88,0]],"step":0.9545454545454546,"dur":61,"notes":120},{"n":"Burgmueller__burg_perlen","bpm":84,"root":0,"mode":"major","prog":[[0,0],[0,0],[0,0],[5,0],[0,0],[0,0],[0,0],[0,0],[0,0],[5,0],[0,0],[0,0],[7,0],[7,0],[7,0],[7,0]],"theme":[[0.0,0],[0.12,2],[0.25,3],[0.38,5],[0.5,7],[0.62,7],[0.75,8],[0.88,10],[1.0,12],[1.12,14],[1.25,15],[1.38,17],[1.5,19],[2.75,0],[2.88,2],[3.0,3],[3.12,5],[3.25,7],[3.38,8],[3.5,10],[3.62,10],[3.75,12],[3.88,14],[4.0,15],[4.12,17],[4.25,19],[4.38,20],[4.5,22],[6.12,0],[6.25,2],[6.38,3],[6.5,5],[6.62,5],[6.75,7],[6.88,8],[7.0,10],[7.12,12],[7.25,14],[7.38,15],[7.5,17]],"step":0.9487179487179487,"dur":79,"notes":120},{"n":"Burgmueller__burg_geschwindigkeit","bpm":125,"root":0,"mode":"major","prog":[[0,0],[0,0],[2,1],[0,0],[0,0],[2,0],[0,0],[0,0],[2,1],[0,0],[0,0],[0,0],[4,1],[4,1],[0,0],[7,0]],"theme":[[0.0,0],[0.25,2],[0.5,4],[0.75,5],[1.0,6],[1.25,7],[1.5,9],[1.75,7],[2.0,6],[2.25,7],[2.5,9],[2.75,11],[3.0,12],[3.25,14],[3.5,16],[3.75,17],[4.0,18],[4.25,19],[4.5,21],[4.75,19],[5.0,18],[5.25,19],[5.5,21],[5.75,23],[6.0,24],[6.25,28],[6.5,31],[6.75,29],[7.0,28],[7.25,26],[7.5,24],[7.75,23],[8.0,21]],"step":0.9375,"dur":67,"notes":120},{"n":"Burgmueller__burg_trennung","bpm":133,"root":3,"mode":"major","prog":[[10,0],[3,0],[0,1],[10,0],[10,0],[0,1],[0,1],[3,0],[10,0],[3,0],[0,1],[10,0],[10,0],[0,1],[0,1],[3,0]],"theme":[[0.0,0],[0.33,0],[1.0,0],[1.33,0],[2.0,0],[2.33,0],[3.0,0],[3.33,0],[4.0,0],[4.33,0],[5.0,0],[5.33,0],[6.0,0],[6.33,0],[7.0,0],[7.33,0],[8.0,3]],"step":0.9375,"dur":70,"notes":120},{"n":"reelsa-c29","bpm":120,"root":2,"mode":"major","prog":[[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[1.0,1],[1.5,3],[1.67,2],[1.83,0],[2.0,-2],[3.0,0],[3.5,2],[4.0,3],[4.5,5],[4.67,3],[4.83,2],[5.0,3],[5.5,-2],[6.0,-4],[6.17,-2],[6.33,-4]],"step":0.9375,"dur":34,"notes":120},{"n":"Grieg__grieg_zwerge","bpm":162,"root":2,"mode":"major","prog":[[2,1],[2,1],[2,1],[7,1],[7,1],[2,1],[9,1],[9,1],[3,0],[9,1],[9,0],[1,1],[9,0],[6,0],[9,0],[2,1]],"theme":[[0.0,0],[0.5,5],[1.0,5],[1.5,4],[2.0,4],[2.5,3],[3.0,3],[3.5,2],[4.0,2],[4.5,1],[5.0,1],[5.5,0],[7.62,0],[7.75,1],[7.88,3],[8.0,5]],"step":0.9333333333333333,"dur":143,"notes":120},{"n":"hpps15","bpm":120,"root":9,"mode":"minor","prog":[[4,0],[9,1],[0,0],[9,1],[4,0],[9,1],[0,0],[9,1],[9,1],[9,1],[0,0],[9,1],[4,0],[9,1],[0,0],[9,1]],"theme":[[0.0,0],[0.5,1],[1.0,0],[1.5,1],[2.0,3],[2.5,5],[3.0,6],[3.5,5],[4.0,1],[4.5,3],[5.5,1],[6.0,3],[6.5,5],[7.0,3],[7.5,1],[8.0,0]],"step":0.9333333333333333,"dur":33,"notes":80},{"n":"jigs104","bpm":120,"root":9,"mode":"major","prog":[[9,0],[9,0],[9,0],[4,0],[9,0],[9,0],[4,0],[9,0],[9,0],[4,0],[9,0],[9,0],[4,0],[9,0],[2,0],[2,0]],"theme":[[0.0,0],[0.25,-1],[0.5,-3],[1.0,-5],[1.5,-7],[2.0,-8],[3.5,-8],[4.0,-7],[4.5,-8],[5.0,-8],[5.5,0],[6.0,-1],[6.5,-3],[7.0,-5],[7.5,-7],[8.0,-8]],"step":0.9333333333333333,"dur":49,"notes":120},{"n":"jigs53","bpm":120,"root":9,"mode":"minor","prog":[[9,1],[4,0],[9,1],[4,0],[4,0],[4,0],[9,1],[4,0],[9,1],[4,0],[4,0],[4,0],[9,1],[7,0],[9,1],[4,0]],"theme":[[0.0,0],[0.5,0],[1.0,0],[1.5,2],[2.0,3],[2.5,2],[3.0,7],[3.5,7],[4.0,7],[5.0,5],[5.5,3],[6.0,2],[6.5,0],[7.0,0],[7.5,2],[8.0,3]],"step":0.9333333333333333,"dur":49,"notes":120},{"n":"reelsd-g65","bpm":120,"root":9,"mode":"minor","prog":[[4,0],[9,1],[0,0],[9,1],[4,0],[9,1],[0,0],[9,1],[9,1],[9,1],[0,0],[9,1],[4,0],[9,1],[0,0],[9,1]],"theme":[[0.0,0],[0.5,1],[1.0,0],[1.5,1],[2.0,3],[2.5,5],[3.0,6],[3.5,5],[4.0,1],[4.5,3],[5.5,1],[6.0,3],[6.5,5],[7.0,3],[7.5,1],[8.0,0]],"step":0.9333333333333333,"dur":65,"notes":120},{"n":"jigs103","bpm":120,"root":7,"mode":"major","prog":[[7,0],[2,0],[7,0],[4,1],[9,1],[7,0],[7,0],[2,0],[7,0],[4,1],[9,1],[7,0],[7,0],[2,0],[7,0],[4,1]],"theme":[[0.0,0],[0.25,-2],[0.5,-4],[1.5,-4],[2.0,-4],[2.5,-2],[3.0,0],[3.5,-2],[4.5,-2],[5.0,-2],[5.5,0],[6.0,1],[6.5,3],[7.5,0],[8.0,1]],"step":0.9285714285714286,"dur":73,"notes":120},{"n":"jigs178","bpm":120,"root":2,"mode":"major","prog":[[2,0],[9,0],[2,0],[2,0],[9,0],[2,0],[2,0],[9,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.5,2],[2.0,0],[3.0,0],[3.5,-2],[4.0,0],[4.5,-2],[5.0,-3],[5.5,-5],[6.0,-7],[6.5,-5],[7.0,-3],[7.5,-2],[8.0,-7]],"step":0.9285714285714286,"dur":49,"notes":120},{"n":"reelsr-t7","bpm":120,"root":9,"mode":"major","prog":[[6,1],[9,0],[9,0],[9,0],[4,1],[9,0],[9,0],[9,0],[6,1],[9,0],[9,0],[9,0],[4,1],[9,0],[9,0],[9,0]],"theme":[[0.0,0],[0.5,2],[1.0,3],[1.5,5],[2.0,7],[2.5,5],[3.0,2],[3.5,3],[4.5,2],[5.0,3],[5.5,5],[6.0,3],[6.5,2],[7.0,0],[8.0,0]],"step":0.9285714285714286,"dur":65,"notes":120},{"n":"ashover2","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[4,1],[2,0],[9,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[9,0],[2,0],[4,1],[2,0]],"theme":[[0.0,0],[0.75,2],[1.0,0],[1.75,-2],[2.0,-3],[3.0,-7],[3.33,-5],[3.67,-3],[4.0,-2],[4.75,0],[5.0,-2],[5.75,-3],[6.0,-5],[8.0,-3]],"step":0.9230769230769231,"dur":65,"notes":120},{"n":"jigs100","bpm":120,"root":2,"mode":"major","prog":[[7,0],[7,0],[7,0],[2,0],[2,0],[2,0],[7,0],[7,0],[7,0],[2,0],[2,0],[2,0],[7,0],[7,0],[7,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.25,4],[1.5,2],[2.0,2],[2.5,4],[3.0,6],[3.5,7],[5.0,7],[6.0,0],[6.5,2],[7.25,4],[7.5,2],[8.0,2]],"step":0.9230769230769231,"dur":52,"notes":120},{"n":"jigs275","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[4,1],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[0.5,2],[1.0,0],[1.5,0],[2.5,0],[3.0,5],[4.0,5],[4.5,5],[5.0,4],[5.5,2],[6.0,0],[6.5,2],[7.0,0],[7.5,0]],"step":0.9230769230769231,"dur":73,"notes":120},{"n":"reelsd-g10","bpm":120,"root":11,"mode":"minor","prog":[[7,0],[2,0],[0,0],[7,0],[2,0],[2,0],[7,0],[7,0],[7,0],[2,0],[0,0],[7,0],[2,0],[2,0],[2,0],[7,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[1.5,5],[2.0,4],[2.5,2],[3.0,0],[3.5,4],[4.5,2],[5.0,4],[5.5,5],[6.0,4],[6.5,2],[7.5,2]],"step":0.9230769230769231,"dur":31,"notes":72},{"n":"reelsd-g26","bpm":120,"root":10,"mode":"major","prog":[[10,0],[10,0],[3,0],[5,0],[10,0],[10,0],[3,0],[10,0],[10,0],[10,0],[3,0],[5,0],[10,0],[10,0],[3,0],[10,0]],"theme":[[0.0,0],[0.5,0],[1.0,-1],[1.5,0],[2.0,2],[2.5,4],[3.5,0],[4.5,0],[5.0,2],[5.5,0],[6.0,-1],[7.0,-1],[7.5,0],[8.0,1]],"step":0.9230769230769231,"dur":63,"notes":120},{"n":"reelsh-l1","bpm":120,"root":9,"mode":"minor","prog":[[0,0],[9,1],[9,1],[7,0],[4,1],[9,1],[9,1],[7,0],[9,1],[9,1],[9,1],[7,0],[4,1],[9,1],[9,1],[7,0]],"theme":[[0.0,0],[0.5,-1],[2.5,-1],[3.0,0],[3.5,-1],[4.0,0],[4.5,2],[5.0,4],[5.5,2],[6.0,4],[6.5,6],[7.0,7],[7.5,4],[8.0,2]],"step":0.9230769230769231,"dur":65,"notes":120},{"n":"reelsh-l6","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[0,0],[2,0],[7,0],[7,0],[9,1],[7,0],[7,0],[7,0],[0,0],[2,0],[7,0],[7,0],[9,1],[7,0]],"theme":[[0.0,0],[1.0,0],[2.0,2],[2.5,0],[3.0,2],[3.5,4],[4.0,5],[4.5,2],[5.0,0],[5.5,-2],[6.0,-3],[7.0,-5],[7.5,-3],[8.0,-5]],"step":0.9230769230769231,"dur":63,"notes":120},{"n":"reelsr-t75","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[0.33,2],[0.67,4],[1.0,5],[2.0,5],[2.5,9],[3.0,7],[3.5,5],[4.0,4],[4.5,2],[5.0,0],[6.0,0],[6.5,2],[7.0,0]],"step":0.9230769230769231,"dur":65,"notes":120},{"n":"hpps47","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0]],"theme":[[0.0,0],[0.5,1],[1.0,3],[1.5,8],[2.0,7],[2.5,5],[3.0,3],[3.5,1],[4.0,0],[4.5,-2],[5.5,0],[7.0,0],[8.0,0]],"step":0.9166666666666666,"dur":33,"notes":82},{"n":"jigs123","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[9,0],[2,0],[11,1],[9,0]],"theme":[[0.0,0],[0.5,12],[1.5,12],[2.0,10],[2.5,9],[3.0,7],[3.5,5],[4.0,4],[4.5,2],[5.0,0],[7.0,0],[7.5,2],[8.0,0]],"step":0.9166666666666666,"dur":49,"notes":120},{"n":"jigs124","bpm":120,"root":2,"mode":"major","prog":[[7,0],[7,0],[0,0],[2,0],[7,0],[9,1],[7,0],[7,0],[0,0],[2,0],[7,0],[9,1],[7,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.5,2],[3.0,4],[3.5,2],[4.0,0],[4.5,0],[6.0,9],[6.5,7],[7.0,5],[7.5,4],[8.0,2]],"step":0.9166666666666666,"dur":49,"notes":120},{"n":"jigs180","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[4,1],[9,0],[9,0],[2,0],[2,0],[2,0],[4,1],[9,0],[9,0],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[0.25,1],[0.5,3],[1.5,3],[2.0,5],[2.5,3],[3.0,2],[3.5,3],[5.0,-4],[6.0,-2],[6.5,0],[7.5,0],[8.0,1]],"step":0.9166666666666666,"dur":49,"notes":118},{"n":"jigs242","bpm":120,"root":9,"mode":"major","prog":[[9,0],[9,0],[11,1],[9,0],[9,0],[1,1],[9,0],[6,1],[4,0],[9,0],[6,1],[4,0],[6,1],[2,0],[9,0],[2,0]],"theme":[[0.0,0],[1.5,0],[2.5,0],[3.0,2],[3.5,4],[4.5,4],[5.0,5],[5.5,4],[6.0,5],[6.5,2],[7.0,4],[7.5,5],[8.0,7]],"step":0.9166666666666666,"dur":61,"notes":120},{"n":"jigs64","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[11,1],[4,1],[2,0],[2,0],[2,0],[2,0],[11,1],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0]],"theme":[[0.0,0],[2.5,0],[3.0,2],[3.5,0],[4.0,2],[4.5,4],[5.0,5],[5.5,4],[6.0,5],[6.5,2],[7.0,4],[7.5,5],[8.0,7]],"step":0.9166666666666666,"dur":49,"notes":120},{"n":"jigs76","bpm":120,"root":9,"mode":"major","prog":[[9,0],[9,0],[4,1],[9,0],[9,0],[9,0],[9,0],[9,0],[4,1],[9,0],[9,0],[9,0],[9,0],[9,0],[4,1],[9,0]],"theme":[[0.0,0],[0.5,0],[1.0,2],[1.5,0],[3.0,0],[3.5,2],[4.0,4],[4.5,5],[5.0,7],[6.0,0],[6.5,0],[7.0,2],[7.5,0]],"step":0.9166666666666666,"dur":47,"notes":116},{"n":"jigs91","bpm":120,"root":7,"mode":"major","prog":[[7,0],[0,0],[9,1],[2,0],[0,0],[0,0],[7,0],[7,0],[2,0],[9,1],[0,0],[0,0],[7,0],[7,0],[7,0],[7,0]],"theme":[[0.0,0],[0.25,-2],[0.5,-4],[1.5,-4],[2.0,-4],[3.0,8],[3.5,8],[4.0,7],[4.5,5],[5.0,3],[6.5,1],[7.5,0],[8.0,-2]],"step":0.9166666666666666,"dur":25,"notes":59},{"n":"jigs92","bpm":120,"root":2,"mode":"major","prog":[[7,0],[1,1],[7,0],[2,0],[2,0],[2,0],[7,0],[1,1],[7,0],[2,0],[2,0],[2,0],[7,0],[2,0],[9,0],[2,0]],"theme":[[0.0,0],[0.5,-1],[1.5,-3],[2.0,-5],[2.5,-6],[3.0,-5],[3.5,-3],[4.0,-5],[4.5,-8],[6.0,-8],[6.5,-7],[7.5,-6],[8.0,-5]],"step":0.9166666666666666,"dur":49,"notes":116},{"n":"reelsa-c69","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[2,0],[4,0],[9,0],[2,0],[11,1],[4,1],[2,0],[2,0],[2,0],[4,0],[9,0],[2,0],[11,1],[4,1]],"theme":[[0.0,0],[0.33,2],[0.67,3],[1.67,2],[2.17,3],[2.67,5],[3.67,3],[4.17,5],[4.67,7],[5.67,3],[6.67,3],[7.17,5],[7.67,3]],"step":0.9166666666666666,"dur":129,"notes":120},{"n":"reelsa-c72","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[9,0],[2,0],[2,0],[2,0],[9,0],[7,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[9,0],[7,0]],"theme":[[0.0,0],[0.5,-1],[1.0,0],[1.5,2],[2.0,4],[3.0,2],[3.5,0],[4.0,-1],[5.0,-1],[5.5,0],[6.0,2],[6.5,-1],[8.0,0]],"step":0.9166666666666666,"dur":97,"notes":120},{"n":"reelsd-g16","bpm":120,"root":7,"mode":"major","prog":[[7,0],[0,0],[7,0],[0,0],[0,0],[0,0],[4,1],[9,1],[7,0],[0,0],[7,0],[0,0],[0,0],[4,1],[2,0],[7,0]],"theme":[[0.0,0],[1.0,0],[2.0,0],[2.5,2],[3.0,4],[3.5,0],[4.0,2],[5.0,0],[6.0,0],[6.5,2],[7.0,4],[7.5,5],[8.0,7]],"step":0.9166666666666666,"dur":62,"notes":117},{"n":"reelsh-l10","bpm":120,"root":7,"mode":"major","prog":[[0,0],[2,0],[7,0],[9,1],[2,0],[0,0],[2,0],[9,0],[2,0],[2,0],[7,0],[9,1],[2,0],[0,0],[2,0],[9,0]],"theme":[[0.0,0],[0.5,1],[1.0,3],[1.5,2],[2.0,3],[2.5,5],[3.0,3],[3.5,1],[4.0,0],[4.5,-2],[5.0,0],[6.0,-4],[7.0,-4]],"step":0.9166666666666666,"dur":65,"notes":120},{"n":"reelsr-t10","bpm":120,"root":7,"mode":"major","prog":[[2,0],[7,0],[2,0],[2,1],[2,0],[0,0],[2,0],[0,0],[7,0],[7,0],[11,1],[7,0],[0,0],[9,0],[7,0],[2,0]],"theme":[[0.0,0],[1.0,2],[1.5,0],[2.0,-1],[2.5,0],[3.0,2],[3.5,0],[4.5,-2],[5.0,0],[5.5,5],[6.0,4],[6.5,2],[7.0,0]],"step":0.9166666666666666,"dur":65,"notes":120},{"n":"reelsu-z34","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[2,0],[7,0],[9,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[7,0],[9,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[1.0,0],[1.5,2],[2.0,0],[3.0,4],[3.5,2],[4.0,0],[5.0,0],[5.5,2],[6.0,0],[7.0,2],[7.5,4],[8.0,5]],"step":0.9166666666666666,"dur":65,"notes":120},{"n":"slip1","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[7,0],[7,0],[4,1],[7,0],[7,0],[7,0],[7,0],[9,1],[7,0],[7,0],[7,0],[0,0],[7,0],[7,0]],"theme":[[0.0,0],[0.25,1],[0.5,3],[1.5,1],[2.0,0],[3.0,0],[3.5,0],[4.5,0],[5.0,3],[6.0,1],[6.5,0],[7.5,0],[8.0,1]],"step":0.9166666666666666,"dur":38,"notes":108},{"n":"Chopin__chpn_op7_2","bpm":144,"root":9,"mode":"minor","prog":[[4,0],[2,1],[1,1],[9,1],[4,0],[4,1],[4,1],[2,1],[4,0],[2,1],[10,0],[4,0],[9,1],[2,1],[1,1],[9,1]],"theme":[[0.0,0],[1.0,1],[1.75,0],[2.0,-2],[3.0,1],[4.0,1],[6.0,0],[7.0,-2],[7.17,0],[7.33,-2],[7.5,-3],[8.0,-2]],"step":0.9090909090909091,"dur":150,"notes":120},{"n":"hpps21","bpm":120,"root":6,"mode":"minor","prog":[[6,1],[2,0],[2,0],[6,1],[4,1],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[6,1],[4,1],[2,0],[2,0],[9,0]],"theme":[[0.0,0],[1.5,0],[2.5,0],[3.5,0],[4.5,0],[5.0,5],[5.5,7],[6.0,9],[6.5,7],[7.0,5],[7.5,4],[8.0,2]],"step":0.9090909090909091,"dur":33,"notes":98},{"n":"jigs142","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[9,1],[2,0],[7,0],[9,1],[7,0],[7,0],[9,1],[2,0],[7,0],[9,1],[7,0],[7,0],[2,0],[2,0]],"theme":[[0.0,0],[0.25,-2],[0.5,-3],[1.5,-3],[3.0,-3],[4.5,-3],[5.0,0],[5.5,-2],[6.0,-3],[6.5,-2],[7.0,-3],[7.5,-2]],"step":0.9090909090909091,"dur":49,"notes":120},{"n":"jigs199","bpm":120,"root":9,"mode":"major","prog":[[9,0],[4,0],[6,1],[4,0],[4,0],[9,0],[9,0],[4,0],[6,1],[4,0],[4,0],[9,0],[9,0],[4,0],[6,1],[4,0]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.5,0],[3.0,2],[4.0,4],[4.5,5],[5.5,7],[6.0,9],[7.0,9],[7.5,7],[8.0,4]],"step":0.9090909090909091,"dur":85,"notes":120},{"n":"jigs26","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[9,0],[2,0],[2,0],[4,0],[2,0],[2,0],[9,0],[2,0],[2,0],[9,0],[2,0],[2,0],[1,1],[2,0]],"theme":[[0.0,0],[0.5,5],[1.5,5],[2.0,5],[3.0,5],[3.5,5],[4.5,5],[5.0,5],[6.0,5],[6.5,7],[7.5,7],[8.0,7]],"step":0.9090909090909091,"dur":49,"notes":114},{"n":"jigs90","bpm":120,"root":9,"mode":"major","prog":[[9,0],[9,0],[9,0],[4,0],[9,0],[4,0],[9,0],[9,0],[9,0],[4,0],[9,0],[4,0],[9,0],[2,0],[4,0],[9,0]],"theme":[[0.0,0],[0.25,1],[0.5,3],[1.0,5],[1.5,3],[2.0,1],[2.5,0],[4.5,0],[6.0,0],[6.5,0],[7.5,0],[8.0,3]],"step":0.9090909090909091,"dur":49,"notes":118},{"n":"reelsd-g1","bpm":120,"root":7,"mode":"major","prog":[[4,0],[7,0],[7,0],[2,0],[4,1],[7,0],[7,0],[2,0],[4,1],[7,0],[7,0],[2,0],[4,1],[7,0],[7,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,3],[2.0,3],[2.5,5],[3.0,3],[4.0,-2],[4.5,-4],[5.0,-5],[6.0,-7],[7.0,-5],[8.0,-5]],"step":0.9090909090909091,"dur":129,"notes":120},{"n":"reelsd-g72","bpm":120,"root":9,"mode":"major","prog":[[2,0],[2,0],[2,0],[2,0],[9,0],[9,0],[9,0],[4,1],[2,0],[2,0],[2,0],[2,0],[9,0],[9,0],[9,0],[4,1]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.0,4],[3.0,4],[3.5,2],[4.0,0],[4.5,2],[5.0,4],[6.0,4],[7.0,4],[8.0,0]],"step":0.9090909090909091,"dur":65,"notes":112},{"n":"reelsd-g79","bpm":120,"root":9,"mode":"major","prog":[[9,0],[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[9,0]],"theme":[[0.0,0],[0.33,2],[0.67,4],[1.0,5],[2.0,0],[3.0,0],[3.5,2],[4.0,0],[6.0,0],[6.5,2],[7.0,0],[8.0,0]],"step":0.9090909090909091,"dur":65,"notes":120},{"n":"xmas10","bpm":120,"root":2,"mode":"minor","prog":[[2,1],[2,1],[2,1],[2,1],[2,1],[2,1],[9,0],[5,0],[5,0],[0,0],[2,1],[2,1],[2,1],[2,1],[2,1],[2,1]],"theme":[[0.0,0],[0.5,0],[1.5,7],[2.0,7],[3.0,5],[3.5,3],[4.5,3],[5.0,3],[6.0,2],[6.5,0],[7.5,2],[8.0,3]],"step":0.9090909090909091,"dur":53,"notes":108},{"n":"xmas12","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[7,0],[7,0],[7,0],[7,0],[2,0],[7,0],[9,1],[7,0],[0,0],[7,0],[7,0],[7,0],[0,0],[2,0]],"theme":[[0.0,0],[0.5,0],[1.5,2],[2.0,4],[3.0,2],[3.5,0],[4.5,2],[5.0,4],[6.0,2],[6.5,0],[7.5,7],[8.0,7]],"step":0.9090909090909091,"dur":42,"notes":79},{"n":"reelsr-t50","bpm":120,"root":4,"mode":"minor","prog":[[0,0],[7,0],[7,0],[9,1],[7,0],[7,0],[7,0],[9,1],[7,0],[9,1],[7,0],[2,0],[7,0],[9,1],[7,0],[2,0]],"theme":[[0.0,0],[1.0,5],[1.5,5],[2.0,7],[2.25,5],[2.5,4],[2.75,2],[3.0,0],[3.5,0],[4.0,2],[4.25,0],[4.5,-2],[4.75,-3],[5.0,-2],[5.5,-2],[6.0,-3],[6.5,-3],[7.0,0],[7.25,2],[7.5,0],[7.75,-2],[8.0,-3]],"step":0.9047619047619048,"dur":48,"notes":120},{"n":"Chopin__chpn-p16","bpm":83,"root":10,"mode":"minor","prog":[[5,0],[10,1],[10,1],[10,1],[3,1],[3,1],[3,1],[3,1],[10,1],[10,1],[10,1],[0,1],[0,1],[1,0],[1,0],[3,1]],"theme":[[0.0,0],[0.42,-1],[1.08,-2],[1.75,-3],[2.42,-5],[3.08,-6],[3.75,-1],[4.0,-3],[4.25,-6],[4.5,-5],[5.5,-6],[5.75,-5],[6.0,-3],[6.25,-1],[6.5,1],[6.75,3],[7.0,4],[7.25,6],[7.5,7],[7.75,9],[8.0,11]],"step":0.9,"dur":130,"notes":120},{"n":"Grieg__grieg_kobold","bpm":170,"root":10,"mode":"minor","prog":[[3,0],[3,1],[5,0],[8,1],[3,1],[1,0],[6,0],[1,0],[11,0],[10,0],[8,1],[10,0],[11,1],[1,0],[4,0],[7,0]],"theme":[[0.0,0],[1.0,0],[2.0,0],[3.5,0],[4.0,-1],[5.5,-1],[6.0,-1],[7.5,-2],[7.75,0],[8.0,1],[8.0,5]],"step":0.9,"dur":85,"notes":120},{"n":"hpps4","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[7,0],[2,0]],"theme":[[0.0,0],[0.33,2],[1.33,0],[2.33,0],[3.33,2],[3.83,3],[4.33,5],[4.83,3],[5.33,5],[6.33,-2],[7.83,-2]],"step":0.9,"dur":33,"notes":84},{"n":"hpps50","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[9,0],[2,0],[0,0],[4,1],[2,0],[4,1],[2,0],[4,1],[2,0],[4,1],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[1.0,0],[2.0,0],[3.0,0],[4.0,-1],[4.5,0],[5.0,2],[5.5,-1],[6.0,0],[7.5,2],[8.0,4]],"step":0.9,"dur":25,"notes":61},{"n":"jigs148","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[2,0],[7,0],[2,0],[2,0],[2,0],[6,0],[11,1],[9,0],[2,0],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[0.25,2],[1.25,2],[1.75,2],[2.75,0],[4.25,2],[4.75,7],[5.75,9],[6.25,11],[7.25,11],[7.75,11]],"step":0.9,"dur":25,"notes":51},{"n":"jigs150","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[9,0],[2,0],[2,0],[4,1],[9,0],[2,0],[7,0],[2,0],[9,0],[2,0],[2,0],[6,1],[2,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[1.5,5],[2.0,4],[2.5,2],[3.0,0],[3.5,2],[4.0,4],[5.0,0],[8.0,0]],"step":0.9,"dur":49,"notes":120},{"n":"jigs246","bpm":120,"root":9,"mode":"major","prog":[[9,0],[9,0],[2,0],[9,0],[9,0],[11,1],[9,0],[4,0],[11,0],[4,0],[4,0],[11,0],[1,1],[9,0],[2,0],[9,0]],"theme":[[0.0,0],[0.25,2],[1.25,0],[2.25,2],[2.75,7],[3.25,6],[4.25,4],[4.75,2],[6.75,4],[7.25,2],[7.75,0]],"step":0.9,"dur":49,"notes":117},{"n":"jigs266","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[2,0],[2,0],[9,0],[2,0],[7,0],[7,0],[0,0],[7,0],[2,0],[7,0],[4,1],[4,1],[2,0],[4,1]],"theme":[[0.0,0],[0.5,2],[1.5,0],[2.0,2],[3.0,3],[3.5,5],[4.0,7],[4.5,5],[5.0,2],[5.5,0],[6.5,0]],"step":0.9,"dur":46,"notes":96},{"n":"jigs280","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[2,0],[7,0],[2,0],[2,0],[2,0],[2,0],[2,0],[7,0],[2,0],[9,0],[2,0],[9,0],[7,0]],"theme":[[0.0,0],[1.0,-5],[1.5,-5],[3.5,-5],[4.0,-3],[4.5,-5],[6.0,-3],[6.5,-1],[7.0,0],[7.5,2],[8.0,4]],"step":0.9,"dur":47,"notes":120},{"n":"reelsa-c20","bpm":120,"root":7,"mode":"minor","prog":[[0,0],[7,1],[7,1],[5,0],[5,0],[7,1],[7,1],[5,0],[7,1],[7,1],[7,1],[5,0],[5,0],[7,1],[7,1],[5,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-4],[2.0,-5],[2.5,-4],[3.5,-5],[4.0,-4],[4.5,-2],[5.0,0],[6.0,0],[7.0,5]],"step":0.9,"dur":97,"notes":120},{"n":"reelsa-c38","bpm":120,"root":0,"mode":"major","prog":[[0,0],[0,0],[2,1],[0,0],[0,0],[0,0],[7,0],[0,0],[0,0],[0,0],[2,1],[0,0],[0,0],[0,0],[7,0],[0,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.0,0],[3.0,0],[4.0,2],[4.5,4],[5.0,5],[5.5,4],[6.0,2],[6.5,0]],"step":0.9,"dur":65,"notes":120},{"n":"reelsa-c50","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[7,0],[7,0],[9,1],[9,1],[9,1],[2,0],[7,0],[7,0],[7,0],[7,0],[9,1],[9,1],[9,1],[2,0]],"theme":[[0.0,0],[0.5,1],[1.0,3],[1.5,3],[2.0,3],[2.5,3],[3.0,2],[4.0,3],[5.0,5],[6.0,3],[7.0,0]],"step":0.9,"dur":64,"notes":120},{"n":"reelsa-c73","bpm":120,"root":7,"mode":"major","prog":[[2,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[0,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[0,0]],"theme":[[0.0,0],[1.5,2],[2.0,5],[2.5,4],[3.0,2],[3.5,0],[4.0,-1],[5.0,-1],[5.5,0],[6.0,2],[8.0,0]],"step":0.9,"dur":97,"notes":120},{"n":"reelsd-g32","bpm":120,"root":2,"mode":"major","prog":[[4,0],[2,0],[6,1],[7,0],[1,1],[2,0],[2,0],[7,0],[2,0],[2,0],[6,1],[7,0],[1,1],[2,0],[2,0],[7,0]],"theme":[[0.0,0],[1.5,0],[3.0,0],[3.5,2],[4.0,0],[4.5,2],[5.0,4],[5.5,5],[6.0,2],[6.5,0],[7.0,-2]],"step":0.9,"dur":65,"notes":120},{"n":"reelsd-g39","bpm":120,"root":7,"mode":"major","prog":[[2,0],[4,1],[7,0],[4,1],[9,1],[4,1],[7,0],[0,0],[7,0],[4,1],[7,0],[4,1],[9,1],[4,1],[7,0],[0,0]],"theme":[[0.0,0],[2.0,0],[3.0,0],[3.5,2],[4.0,4],[5.0,4],[5.5,2],[6.0,4],[6.5,5],[7.0,7],[8.0,0]],"step":0.9,"dur":65,"notes":120},{"n":"reelsd-g9","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[0,0],[7,0],[2,0],[7,0],[0,0],[2,0],[7,0],[7,0],[0,0],[7,0],[2,0],[7,0],[0,0],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-3],[2.0,-3],[2.5,-2],[3.0,-3],[3.5,-5],[4.0,-7],[6.5,-7],[7.0,-2],[8.0,0]],"step":0.9,"dur":65,"notes":120},{"n":"reelsm-q70","bpm":120,"root":9,"mode":"major","prog":[[1,0],[9,0],[4,0],[6,1],[11,1],[9,0],[4,0],[2,0],[9,0],[9,0],[4,0],[6,1],[11,1],[9,0],[4,0],[2,0]],"theme":[[0.0,0],[0.5,1],[1.0,3],[2.0,0],[2.5,-2],[3.0,-4],[4.0,-4],[5.0,-2],[6.0,0],[6.5,-2],[7.0,-4]],"step":0.9,"dur":65,"notes":120},{"n":"Haydn__hay_40_2","bpm":160,"root":7,"mode":"major","prog":[[7,0],[7,0],[0,0],[7,0],[7,0],[4,1],[4,1],[2,0],[2,0],[2,0],[7,0],[7,0],[0,0],[7,0],[7,0],[4,1]],"theme":[[0.0,0],[2.75,0],[3.25,0],[4.75,3],[5.25,3],[5.75,3],[6.25,3],[6.75,3],[7.25,3],[8.0,5]],"step":0.8888888888888888,"dur":179,"notes":120},{"n":"ashover7","bpm":120,"root":7,"mode":"major","prog":[[2,1],[2,1],[0,0],[0,0],[2,1],[2,1],[0,0],[0,0],[2,1],[2,1],[0,0],[0,0],[2,1],[2,1],[0,0],[0,0]],"theme":[[0.0,0],[1.0,0],[2.0,-1],[3.0,-3],[4.0,0],[5.0,0],[5.5,0],[6.0,-1],[7.0,-3],[8.0,-5]],"step":0.8888888888888888,"dur":71,"notes":114},{"n":"hpps36","bpm":120,"root":7,"mode":"major","prog":[[9,0],[4,1],[9,1],[2,0],[7,0],[4,1],[9,1],[2,0],[7,0],[4,1],[9,1],[2,0],[7,0],[4,1],[9,1],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-4],[1.5,-5],[2.0,-4],[2.5,-7],[4.0,-7],[4.5,-9],[5.0,-11],[6.0,-11]],"step":0.8888888888888888,"dur":33,"notes":76},{"n":"jigs112","bpm":120,"root":9,"mode":"minor","prog":[[9,1],[9,1],[7,0],[7,0],[9,1],[4,1],[9,1],[9,1],[7,0],[7,0],[9,1],[4,1],[9,1],[4,1],[0,0],[7,0]],"theme":[[0.0,0],[0.25,2],[0.5,3],[1.5,0],[2.0,0],[3.0,0],[4.5,0],[5.0,0],[6.0,0],[6.5,2]],"step":0.8888888888888888,"dur":49,"notes":120},{"n":"jigs165","bpm":120,"root":7,"mode":"major","prog":[[7,0],[0,0],[7,0],[7,0],[0,0],[7,0],[7,0],[0,0],[7,0],[7,0],[0,0],[7,0],[7,0],[7,0],[0,0],[7,0]],"theme":[[0.0,0],[0.5,2],[0.75,3],[1.0,2],[1.5,0],[6.0,3],[6.5,2],[6.75,3],[7.0,2],[7.5,0]],"step":0.8888888888888888,"dur":49,"notes":120},{"n":"jigs167","bpm":120,"root":4,"mode":"minor","prog":[[4,1],[4,1],[2,0],[2,0],[4,1],[7,0],[4,1],[4,1],[2,0],[2,0],[4,1],[7,0],[4,1],[2,0],[4,1],[11,1]],"theme":[[0.0,0],[0.5,2],[1.5,0],[2.0,2],[2.5,4],[3.0,5],[6.5,0],[7.0,2],[7.5,0],[8.0,0]],"step":0.8888888888888888,"dur":49,"notes":120},{"n":"jigs175","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[4,1],[4,1],[4,1],[2,0],[2,0],[2,0],[4,1],[4,1],[9,0],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[1.0,0],[3.0,0],[4.0,0],[4.5,-4],[5.0,-5],[5.5,-4],[6.0,-2],[7.0,-4],[7.5,-5]],"step":0.8888888888888888,"dur":49,"notes":103},{"n":"jigs179","bpm":120,"root":11,"mode":"minor","prog":[[4,1],[2,0],[11,1],[4,1],[11,1],[4,1],[4,1],[2,0],[11,1],[4,1],[11,1],[4,1],[4,1],[9,0],[11,1],[4,1]],"theme":[[0.0,0],[0.5,0],[1.5,-2],[2.0,0],[3.0,2],[3.5,3],[6.0,-2],[6.5,-2],[7.0,0],[7.5,-2]],"step":0.8888888888888888,"dur":47,"notes":112},{"n":"jigs284","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[4,1],[2,0],[2,0],[9,0],[2,0],[2,0],[4,1],[2,0],[2,0],[9,0],[2,0],[2,0],[9,0],[6,1]],"theme":[[0.0,0],[0.5,-2],[3.0,-2],[3.5,3],[4.0,5],[4.5,3],[5.0,2],[5.5,0],[6.0,-2],[6.5,0]],"step":0.8888888888888888,"dur":49,"notes":120},{"n":"jigs297","bpm":120,"root":9,"mode":"minor","prog":[[9,1],[9,1],[4,0],[9,1],[7,0],[4,0],[9,1],[9,1],[4,0],[9,1],[7,0],[4,0],[9,0],[2,1],[7,0],[9,1]],"theme":[[0.0,0],[1.0,-2],[1.5,-4],[2.0,-5],[2.5,-4],[3.0,-7],[4.5,-7],[5.5,-7],[6.0,-5],[7.5,-5]],"step":0.8888888888888888,"dur":49,"notes":120},{"n":"jigs328","bpm":120,"root":9,"mode":"minor","prog":[[9,1],[9,1],[0,0],[4,1],[9,1],[4,0],[9,1],[9,1],[0,0],[4,1],[9,1],[4,0],[9,1],[9,1],[4,1],[0,0]],"theme":[[0.0,0],[1.5,0],[2.5,2],[3.0,4],[3.5,5],[4.0,4],[4.5,4],[5.0,6],[5.5,7],[6.0,2]],"step":0.8888888888888888,"dur":49,"notes":108},{"n":"jigs42","bpm":120,"root":11,"mode":"minor","prog":[[11,1],[11,1],[9,0],[11,1],[2,0],[11,1],[11,1],[11,1],[9,0],[11,1],[2,0],[11,1],[2,0],[11,1],[9,0],[11,1]],"theme":[[0.0,0],[1.0,-3],[1.5,-1],[3.0,-3],[4.0,-1],[4.5,0],[5.5,2],[6.0,4],[7.0,4],[7.5,2]],"step":0.8888888888888888,"dur":47,"notes":120},{"n":"reelsa-c42","bpm":120,"root":7,"mode":"major","prog":[[7,0],[9,1],[7,0],[9,1],[7,0],[9,1],[7,0],[9,1],[7,0],[2,0],[7,0],[2,1],[7,0],[2,0],[7,0],[2,1]],"theme":[[0.0,0],[1.5,0],[2.25,0],[2.5,2],[3.0,2],[3.5,-2],[5.5,-2],[6.25,-2],[6.5,0],[7.0,0]],"step":0.8888888888888888,"dur":32,"notes":90},{"n":"reelsa-c46","bpm":120,"root":7,"mode":"major","prog":[[9,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[7,0]],"theme":[[0.0,0],[1.0,2],[2.0,-2],[3.0,-2],[4.0,0],[4.5,2],[5.0,3],[5.5,2],[6.0,0],[6.5,-2]],"step":0.8888888888888888,"dur":65,"notes":120},{"n":"reelsa-c52","bpm":120,"root":9,"mode":"major","prog":[[6,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[0.5,2],[1.0,0],[3.0,0],[4.0,5],[5.0,7],[6.0,9],[7.0,7],[7.5,9],[8.0,10]],"step":0.8888888888888888,"dur":96,"notes":120},{"n":"reelsa-c79","bpm":120,"root":9,"mode":"major","prog":[[4,0],[9,0],[9,0],[7,0],[2,0],[9,0],[6,1],[7,0],[9,0],[9,0],[9,0],[7,0],[2,0],[9,0],[6,1],[7,0]],"theme":[[0.0,0],[0.33,2],[0.67,4],[1.0,5],[2.0,5],[5.0,7],[5.33,5],[5.67,3],[6.0,0],[7.0,0]],"step":0.8888888888888888,"dur":97,"notes":120},{"n":"reelsd-g78","bpm":120,"root":2,"mode":"major","prog":[[7,0],[6,1],[2,0],[4,1],[9,0],[6,1],[2,0],[4,1],[2,0],[6,1],[2,0],[4,1],[9,0],[6,1],[2,0],[4,1]],"theme":[[0.0,0],[2.0,0],[3.0,2],[4.0,4],[5.0,5],[5.5,4],[6.0,5],[6.5,7],[7.0,9],[8.0,12]],"step":0.8888888888888888,"dur":64,"notes":120},{"n":"reelsh-l40","bpm":120,"root":9,"mode":"major","prog":[[4,0],[9,0],[9,0],[2,0],[9,0],[9,0],[9,0],[2,0],[9,0],[9,0],[9,0],[9,0],[9,0],[2,0],[11,1],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.5,-2],[2.0,0],[4.0,0],[4.5,-2],[5.5,-2],[6.0,0],[7.5,8],[8.0,7]],"step":0.8888888888888888,"dur":98,"notes":120},{"n":"reelsm-q20","bpm":120,"root":4,"mode":"minor","prog":[[4,1],[2,0],[11,0],[4,1],[4,1],[2,0],[11,0],[4,1],[4,1],[2,0],[11,0],[4,1],[4,1],[2,0],[11,0],[4,1]],"theme":[[0.0,0],[0.5,0],[1.0,0],[2.0,-1],[2.5,-2],[3.0,-2],[4.0,-2],[4.5,-2],[5.0,-2],[8.0,7]],"step":0.8888888888888888,"dur":62,"notes":111},{"n":"reelsm-q72","bpm":120,"root":2,"mode":"major","prog":[[6,0],[2,0],[2,0],[7,0],[6,1],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[7,0],[6,1],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[0.5,1],[1.0,3],[2.5,5],[3.0,3],[4.0,1],[5.0,0],[6.0,-4],[7.0,-4],[8.0,-2]],"step":0.8888888888888888,"dur":96,"notes":120},{"n":"reelsu-z5","bpm":120,"root":9,"mode":"major","prog":[[2,0],[7,0],[2,0],[7,0],[2,0],[7,0],[2,0],[7,0],[2,0],[9,0],[2,0],[9,0],[9,0],[9,0],[2,0],[9,0]],"theme":[[0.0,0],[1.0,4],[1.25,2],[1.5,0],[2.0,0],[2.5,0],[3.0,-1],[3.25,0],[3.5,2],[4.0,2],[4.5,0],[4.75,-1],[5.25,-1],[5.5,0],[5.75,-1],[6.0,0],[6.25,2],[6.5,4],[8.0,0]],"step":0.8888888888888888,"dur":48,"notes":120},{"n":"waltzes8","bpm":120,"root":5,"mode":"major","prog":[[5,0],[5,0],[10,0],[5,0],[5,0],[7,1],[0,0],[5,0],[10,0],[5,0],[0,0],[5,0],[5,0],[5,0],[0,0],[0,0]],"theme":[[0.0,0],[0.5,1],[1.0,3],[2.5,5],[3.0,3],[4.0,3],[5.5,5],[6.0,3],[7.0,8],[8.0,7]],"step":0.8888888888888888,"dur":48,"notes":85},{"n":"Beethoven__beethoven_opus22_3","bpm":111,"root":7,"mode":"minor","prog":[[10,0],[2,1],[7,1],[2,1],[0,1],[2,1],[10,0],[2,1],[7,1],[2,1],[0,1],[2,1],[7,1],[2,0],[7,1],[3,0]],"theme":[[0.0,0],[0.06,-2],[0.56,-2],[0.81,0],[1.06,1],[3.0,0],[3.06,-2],[3.56,-2],[3.81,0],[4.06,1],[4.81,0],[5.06,1],[5.81,3],[6.06,5],[6.81,7],[7.06,1],[7.06,7]],"step":0.875,"dur":198,"notes":120},{"n":"Mozart__mz_311_2","bpm":50,"root":7,"mode":"major","prog":[[7,0],[7,0],[7,0],[4,1],[4,1],[2,0],[0,0],[7,0],[0,0],[7,0],[4,1],[4,1],[11,1],[2,0],[4,1],[4,0]],"theme":[[0.0,0],[0.38,3],[0.5,1],[0.88,0],[1.5,0],[2.0,1],[2.5,3],[3.0,1],[3.25,0],[4.0,1],[4.5,0],[5.0,5],[5.75,3],[6.0,1],[6.5,0],[7.0,0],[8.0,0]],"step":0.875,"dur":282,"notes":120},{"n":"ashover9","bpm":120,"root":7,"mode":"minor","prog":[[7,1],[9,1],[0,1],[6,1],[7,1],[2,0],[7,1],[0,1],[2,1],[2,1],[0,1],[7,1],[0,1],[7,1],[0,1],[2,0]],"theme":[[0.0,0],[1.0,2],[2.0,0],[4.0,0],[4.5,0],[5.0,0],[6.0,2],[7.0,0],[7.0,3]],"step":0.875,"dur":94,"notes":120},{"n":"hpps6","bpm":120,"root":2,"mode":"major","prog":[[11,1],[2,0],[4,1],[2,0],[11,1],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[11,1],[2,0],[4,1],[2,0]],"theme":[[0.0,0],[0.5,-3],[1.0,-3],[5.0,-3],[6.0,-3],[6.33,-1],[6.67,0],[7.0,2],[8.0,0]],"step":0.875,"dur":33,"notes":88},{"n":"jigs141","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[9,1],[0,0],[7,0],[9,1],[7,0],[7,0],[9,1],[0,0],[7,0],[9,1],[7,0],[7,0],[2,0],[2,0]],"theme":[[0.0,0],[0.25,-2],[0.5,-3],[3.5,-3],[4.5,-3],[5.0,0],[5.5,-2],[6.0,-3],[6.5,-2]],"step":0.875,"dur":49,"notes":120},{"n":"jigs239","bpm":120,"root":7,"mode":"major","prog":[[7,0],[0,0],[7,0],[9,1],[4,1],[2,0],[7,0],[0,0],[4,1],[7,0],[7,0],[7,0],[0,0],[7,0],[11,1],[9,1]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.0,-1],[2.5,0],[3.0,2],[4.0,-3],[4.5,-3],[5.0,-5]],"step":0.875,"dur":46,"notes":90},{"n":"morris23","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[9,1],[9,1],[7,0],[0,0],[0,0],[2,0],[7,0],[7,0],[9,1],[9,1],[7,0],[0,0],[0,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.0,2],[3.0,4],[4.0,0],[5.0,2],[6.0,2],[7.0,2]],"step":0.875,"dur":81,"notes":120},{"n":"playford7","bpm":120,"root":7,"mode":"minor","prog":[[2,0],[7,1],[7,1],[0,1],[10,0],[10,0],[2,0],[7,1],[7,1],[0,1],[10,0],[10,0],[10,0],[5,0],[3,0],[7,1]],"theme":[[0.0,0],[2.0,-1],[3.0,-3],[3.5,-2],[4.0,0],[6.0,-5],[7.0,-7],[7.5,-9],[8.0,-10]],"step":0.875,"dur":71,"notes":120},{"n":"reelsa-c47","bpm":120,"root":7,"mode":"major","prog":[[6,0],[7,0],[4,1],[7,0],[7,0],[7,0],[4,1],[2,0],[7,0],[7,0],[4,1],[7,0],[7,0],[7,0],[4,1],[2,0]],"theme":[[0.0,0],[0.5,-1],[1.0,-3],[2.0,-5],[2.5,-7],[3.0,-8],[4.0,-10],[5.0,-8],[6.0,-12]],"step":0.875,"dur":129,"notes":120},{"n":"reelsa-c81","bpm":120,"root":9,"mode":"minor","prog":[[4,0],[4,0],[9,1],[9,1],[9,1],[2,1],[9,1],[4,0],[9,1],[4,0],[9,1],[9,1],[9,1],[2,1],[9,1],[4,0]],"theme":[[0.0,0],[1.0,5],[2.0,4],[3.0,5],[4.0,7],[5.0,8],[6.0,7],[7.0,8],[8.0,10]],"step":0.875,"dur":64,"notes":104},{"n":"reelsd-g55","bpm":120,"root":9,"mode":"major","prog":[[9,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[9,0]],"theme":[[0.0,0],[0.33,1],[1.33,0],[1.83,1],[2.83,1],[5.83,1],[6.33,5],[7.33,3],[7.83,1]],"step":0.875,"dur":65,"notes":120},{"n":"reelsd-g59","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[7,0],[0,0],[9,1],[7,0],[4,1],[2,0],[7,0],[7,0],[7,0],[0,0],[9,1],[7,0],[4,1],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-3],[2.0,-3],[2.5,-2],[3.0,-5],[4.0,-5],[4.5,-3],[8.0,-5]],"step":0.875,"dur":97,"notes":120},{"n":"reelsh-l75","bpm":120,"root":9,"mode":"minor","prog":[[9,0],[9,1],[7,0],[9,1],[0,0],[9,1],[7,0],[9,1],[0,0],[9,1],[7,0],[9,1],[0,0],[9,1],[7,0],[9,1]],"theme":[[0.0,0],[1.0,-5],[2.0,-5],[3.0,-7],[3.5,-5],[4.0,-5],[4.5,-7],[5.0,-5],[6.0,-7]],"step":0.875,"dur":130,"notes":120},{"n":"reelsm-q2","bpm":120,"root":7,"mode":"major","prog":[[7,0],[0,0],[4,1],[4,1],[2,0],[0,0],[4,1],[7,0],[0,0],[0,0],[2,0],[2,0],[2,0],[0,0],[7,0],[7,0]],"theme":[[0.0,0],[0.5,0],[1.5,-3],[2.0,-5],[2.5,-7],[3.5,-5],[4.0,-7],[4.5,-7],[7.0,-7]],"step":0.875,"dur":32,"notes":67},{"n":"reelsm-q30","bpm":120,"root":2,"mode":"major","prog":[[2,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0]],"theme":[[0.0,0],[1.0,5],[2.0,4],[2.5,2],[3.0,0],[3.5,-1],[4.0,-3],[5.5,-3],[7.0,-3]],"step":0.875,"dur":65,"notes":120},{"n":"reelsm-q41","bpm":120,"root":2,"mode":"major","prog":[[2,0],[7,0],[7,0],[2,0],[2,0],[7,0],[7,0],[2,0],[7,0],[7,0],[7,0],[2,0],[2,0],[7,0],[7,0],[2,0]],"theme":[[0.0,0],[1.5,0],[2.0,3],[3.0,5],[3.5,3],[4.0,1],[4.5,0],[5.0,-2],[8.0,-2]],"step":0.875,"dur":66,"notes":120},{"n":"reelsm-q48","bpm":120,"root":2,"mode":"major","prog":[[7,0],[2,0],[4,1],[2,0],[4,1],[2,0],[4,1],[2,0],[2,0],[2,0],[7,0],[2,0],[4,1],[2,0],[7,0],[6,1]],"theme":[[0.0,0],[1.0,-1],[1.5,0],[2.0,2],[2.5,-1],[4.0,-1],[5.0,0],[6.5,-1],[8.0,0]],"step":0.875,"dur":33,"notes":63},{"n":"reelsm-q51","bpm":120,"root":9,"mode":"major","prog":[[4,0],[6,1],[9,0],[6,1],[4,1],[6,1],[9,0],[4,1],[9,0],[6,1],[9,0],[6,1],[4,1],[6,1],[9,0],[4,1]],"theme":[[0.0,0],[1.0,0],[2.0,2],[3.0,3],[4.0,2],[5.0,0],[6.0,-2],[7.0,-3],[8.0,-7]],"step":0.875,"dur":64,"notes":110},{"n":"reelsr-t20","bpm":120,"root":2,"mode":"major","prog":[[4,0],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-4],[2.0,-7],[3.0,-9],[5.0,-9],[5.5,-7],[6.0,-9],[7.0,-9]],"step":0.875,"dur":65,"notes":120},{"n":"reelsr-t54","bpm":120,"root":2,"mode":"major","prog":[[2,0],[11,1],[2,0],[7,0],[2,0],[11,1],[2,0],[4,1],[2,0],[11,1],[2,0],[7,0],[2,0],[11,1],[2,0],[4,1]],"theme":[[0.0,0],[0.5,2],[1.0,4],[1.5,2],[2.0,0],[2.5,-1],[3.0,2],[3.5,0],[4.0,-1]],"step":0.875,"dur":65,"notes":120},{"n":"reelsr-t55","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[2,0],[7,0],[4,1],[9,0],[1,0],[9,0],[2,0],[2,0],[2,0],[7,0],[4,1],[9,0],[1,0],[9,0]],"theme":[[0.0,0],[1.0,9],[2.0,9],[3.0,9],[4.0,7],[5.0,5],[6.0,5],[7.0,5],[8.0,4]],"step":0.875,"dur":64,"notes":94},{"n":"reelsr-t56","bpm":120,"root":2,"mode":"major","prog":[[7,0],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[0.5,4],[1.0,2],[1.5,0],[2.0,0],[2.5,-1],[3.0,-3],[4.0,-3],[5.5,-3]],"step":0.875,"dur":65,"notes":120},{"n":"reelsr-t87","bpm":120,"root":2,"mode":"major","prog":[[2,0],[7,0],[9,0],[2,0],[2,0],[7,0],[9,0],[2,0],[2,0],[7,0],[9,0],[2,0],[2,0],[7,0],[9,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,0],[5.5,0],[6.0,2],[6.5,4],[7.0,5],[7.5,2],[8.0,0]],"step":0.875,"dur":63,"notes":120},{"n":"reelsu-z21","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[7,0],[7,0],[9,1],[7,0],[7,0],[4,1],[7,0],[7,0],[7,0],[7,0],[9,1],[7,0],[7,0],[4,1]],"theme":[[0.0,0],[1.0,0],[1.5,3],[2.0,1],[2.5,0],[4.0,0],[5.0,0],[6.0,0],[8.0,0]],"step":0.875,"dur":65,"notes":120},{"n":"waltzes17","bpm":120,"root":2,"mode":"major","prog":[[2,0],[4,1],[2,0],[7,0],[11,1],[1,1],[2,0],[2,0],[11,1],[11,1],[6,1],[2,0],[2,0],[11,0],[4,1],[2,0]],"theme":[[0.0,0],[1.0,0],[2.0,0],[3.0,0],[4.5,-2],[5.0,-2],[6.0,1],[7.0,1],[8.0,1]],"step":0.875,"dur":46,"notes":82},{"n":"waltzes27","bpm":120,"root":2,"mode":"major","prog":[[2,0],[7,0],[2,0],[2,0],[2,0],[4,0],[2,0],[7,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[9,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.5,2],[3.0,0],[4.0,0],[5.0,-3],[6.0,-5],[7.0,-5]],"step":0.875,"dur":48,"notes":90},{"n":"waltzes6","bpm":120,"root":9,"mode":"minor","prog":[[9,1],[9,1],[2,1],[4,0],[5,0],[9,1],[4,0],[9,1],[2,1],[4,0],[5,0],[9,1],[4,0],[9,1],[2,1],[4,0]],"theme":[[0.0,0],[2.0,2],[3.0,3],[4.0,2],[5.0,0],[6.0,7],[7.0,5],[7.5,3],[8.0,2]],"step":0.875,"dur":72,"notes":120},{"n":"xmas8","bpm":120,"root":5,"mode":"major","prog":[[5,0],[5,0],[7,1],[5,0],[5,0],[5,0],[7,1],[5,0],[5,0],[5,0],[7,1],[5,0],[5,0],[5,0],[7,1],[5,0]],"theme":[[0.0,0],[1.5,-2],[2.0,-3],[3.0,-5],[4.0,-7],[5.0,-5],[6.0,-3],[7.0,-7],[8.0,-5]],"step":0.875,"dur":55,"notes":113},{"n":"Albeniz__alb_se6","bpm":107,"root":9,"mode":"minor","prog":[[2,1],[2,1],[9,1],[1,1],[1,1],[1,1],[0,0],[0,0],[10,1],[0,0],[0,0],[10,1],[0,0],[0,0],[0,0],[2,1]],"theme":[[0.0,0],[0.5,-1],[0.67,0],[0.83,-1],[1.0,-3],[1.25,-1],[1.5,0],[1.75,-3],[2.0,-1],[3.0,0],[3.5,-1],[3.67,0],[3.83,-1],[4.0,-3],[4.25,-1],[4.5,0],[4.75,-3],[5.0,-1],[6.0,-3],[6.25,-1],[7.0,-3],[7.25,-1],[7.5,0],[8.0,-3]],"step":0.8695652173913043,"dur":212,"notes":120},{"n":"jigs140","bpm":120,"root":7,"mode":"major","prog":[[7,0],[2,0],[4,1],[7,0],[2,0],[2,0],[7,0],[2,0],[4,1],[7,0],[2,0],[2,0],[7,0],[7,0],[7,0],[2,0]],"theme":[[0.0,0],[0.5,5],[1.5,0],[2.0,-2],[2.5,-3],[3.0,-5],[3.5,-3],[4.0,-2],[4.5,0],[5.0,-2],[5.5,-3],[6.0,-5],[6.5,-7],[7.0,-5],[7.5,-3],[8.0,-2]],"step":0.8666666666666667,"dur":73,"notes":120},{"n":"jigs251","bpm":120,"root":9,"mode":"major","prog":[[9,0],[1,1],[9,0],[9,0],[1,1],[9,0],[9,0],[1,1],[9,0],[9,0],[1,1],[9,0],[9,0],[1,1],[9,0],[9,0]],"theme":[[0.0,0],[0.5,5],[1.0,4],[1.5,2],[2.0,0],[2.5,2],[3.0,4],[3.5,5],[4.0,4],[4.5,5],[5.0,2],[6.0,0],[6.5,2],[7.0,0],[7.5,-2],[8.0,-3]],"step":0.8666666666666667,"dur":145,"notes":120},{"n":"jigs252","bpm":120,"root":7,"mode":"major","prog":[[7,0],[4,1],[7,0],[7,0],[4,1],[7,0],[7,0],[4,1],[7,0],[7,0],[4,1],[7,0],[7,0],[7,0],[7,0],[4,1]],"theme":[[0.0,0],[0.25,0],[0.5,0],[1.0,-3],[1.5,-3],[2.0,-3],[2.5,-5],[3.0,-7],[3.5,-5],[4.0,-7],[4.5,-5],[5.0,-3],[5.5,-7],[7.0,-7],[7.5,-7],[8.0,-7]],"step":0.8666666666666667,"dur":49,"notes":120},{"n":"jigs4","bpm":120,"root":7,"mode":"major","prog":[[7,0],[4,1],[7,0],[9,1],[4,1],[2,0],[7,0],[4,1],[7,0],[9,1],[4,1],[2,0],[7,0],[7,0],[7,0],[2,0]],"theme":[[0.0,0],[0.25,-2],[0.5,-3],[1.5,-3],[2.0,-3],[2.5,5],[3.0,4],[3.5,2],[4.5,2],[5.0,2],[5.5,4],[6.0,5],[6.5,0],[7.0,2],[7.5,0],[8.0,0]],"step":0.8666666666666667,"dur":73,"notes":120},{"n":"jigs73","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[7,0],[4,1],[2,0]],"theme":[[0.0,0],[0.5,0],[1.0,5],[1.5,5],[2.0,5],[2.5,4],[3.0,2],[3.5,0],[4.0,2],[4.5,0],[5.0,0],[6.0,0],[6.5,0],[7.0,5],[7.5,5],[8.0,5]],"step":0.8666666666666667,"dur":49,"notes":120},{"n":"reelsd-g71","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[4,1],[2,0],[9,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[9,0],[2,0],[4,1],[2,0]],"theme":[[0.0,0],[1.0,0],[1.5,2],[2.0,0],[2.5,2],[3.0,4],[3.5,0],[4.0,2],[4.5,0],[5.0,2],[5.5,4],[6.0,2],[6.5,4],[7.0,5],[7.5,2],[8.0,0]],"step":0.8666666666666667,"dur":65,"notes":120},{"n":"Beethoven__beethoven_opus22_4","bpm":86,"root":10,"mode":"major","prog":[[10,0],[5,0],[10,0],[5,0],[10,0],[5,0],[10,0],[10,0],[10,0],[7,1],[7,1],[5,0],[2,1],[5,0],[2,1],[5,0]],"theme":[[0.0,0],[0.25,2],[0.5,0],[0.75,-2],[1.0,-3],[1.25,-5],[1.5,-7],[1.75,-8],[2.25,-7],[2.75,-6],[3.25,-5],[4.0,1],[4.25,4],[4.5,2],[4.75,0],[5.0,-2],[5.25,-3],[5.5,-5],[5.75,-7],[6.25,-5],[6.75,-4],[7.25,-3],[8.0,0]],"step":0.8636363636363636,"dur":278,"notes":120},{"n":"Haydn__haydn_35_2","bpm":120,"root":5,"mode":"major","prog":[[5,0],[5,0],[0,0],[5,0],[0,0],[5,0],[0,0],[7,1],[0,0],[0,0],[0,0],[0,0],[0,0],[0,0],[5,0],[0,0]],"theme":[[0.0,0],[0.25,-1],[2.5,-1],[3.0,0],[4.0,6],[4.25,4],[4.5,2],[4.75,0],[5.0,-1],[5.5,0],[6.0,2],[6.5,3],[7.0,4],[7.75,6],[8.0,9]],"step":0.8571428571428571,"dur":169,"notes":120},{"n":"ashover6","bpm":120,"root":7,"mode":"major","prog":[[6,0],[2,0],[7,0],[2,0],[7,0],[4,1],[9,1],[7,0],[2,0],[2,0],[7,0],[2,0],[7,0],[4,1],[9,1],[7,0]],"theme":[[0.0,0],[1.0,1],[2.5,3],[3.0,1],[4.0,0],[5.0,1],[6.0,-4],[8.0,-2]],"step":0.8571428571428571,"dur":97,"notes":120},{"n":"hpps39","bpm":120,"root":7,"mode":"major","prog":[[0,0],[7,0],[0,0],[7,0],[9,1],[7,0],[0,0],[2,0],[7,0],[7,0],[0,0],[7,0],[9,1],[7,0],[0,0],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-3],[2.0,-3],[3.0,-3],[3.33,-2],[3.67,0],[4.0,-3],[5.0,-2],[6.0,-2],[6.5,-3],[7.0,-2],[7.33,0],[7.67,2],[8.0,-2]],"step":0.8571428571428571,"dur":33,"notes":116},{"n":"jigs12","bpm":120,"root":4,"mode":"minor","prog":[[4,1],[4,1],[2,0],[4,1],[4,1],[4,1],[4,1],[4,1],[2,0],[4,1],[4,1],[4,1],[0,0],[9,1],[4,1],[9,1]],"theme":[[0.0,0],[1.0,-2],[1.5,0],[2.5,-4],[4.0,-4],[6.0,-2],[7.0,-4],[7.5,-2]],"step":0.8571428571428571,"dur":48,"notes":80},{"n":"jigs125","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[4,1],[2,0],[2,0],[9,0],[2,0],[2,0],[4,1],[2,0],[2,0],[9,0],[2,0],[2,0],[4,1],[2,0]],"theme":[[0.0,0],[0.25,2],[0.5,4],[1.5,2],[2.0,0],[3.0,-1],[3.5,0],[4.5,-3]],"step":0.8571428571428571,"dur":145,"notes":120},{"n":"jigs196","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[4,1],[2,0],[9,0],[2,0],[2,0],[2,0],[4,1],[2,0],[9,0],[2,0],[9,0],[7,0],[2,0]],"theme":[[0.0,0],[4.5,0],[5.0,0],[6.0,0],[6.5,2],[7.0,4],[7.5,5],[8.0,0]],"step":0.8571428571428571,"dur":49,"notes":112},{"n":"jigs222","bpm":120,"root":2,"mode":"major","prog":[[2,0],[7,0],[2,0],[2,0],[7,0],[2,0],[2,0],[7,0],[2,0],[2,0],[7,0],[2,0],[2,0],[4,1],[2,0],[6,1]],"theme":[[0.0,0],[1.5,0],[3.0,2],[3.5,0],[4.0,2],[4.5,4],[5.0,5],[7.5,0]],"step":0.8571428571428571,"dur":49,"notes":120},{"n":"jigs227","bpm":120,"root":4,"mode":"minor","prog":[[4,1],[4,0],[2,0],[7,0],[4,0],[2,0],[4,1],[4,0],[2,0],[7,0],[4,0],[2,0],[4,1],[4,1],[2,0],[2,0]],"theme":[[0.0,0],[0.25,-1],[0.5,-3],[3.5,-3],[4.5,-3],[5.0,0],[5.5,-1],[6.0,-3]],"step":0.8571428571428571,"dur":73,"notes":120},{"n":"jigs299","bpm":120,"root":7,"mode":"major","prog":[[7,0],[2,0],[7,0],[0,0],[0,0],[7,0],[2,0],[7,0],[4,1],[7,0],[0,0],[7,0],[0,0],[2,0],[7,0],[0,0]],"theme":[[0.0,0],[0.5,0],[1.0,0],[2.0,0],[2.5,2],[3.0,5],[3.5,4],[4.0,2],[4.5,0],[5.5,0],[6.0,7],[6.5,7],[7.0,7],[7.5,5],[8.0,4]],"step":0.8571428571428571,"dur":49,"notes":120},{"n":"jigs319","bpm":120,"root":9,"mode":"major","prog":[[2,0],[9,0],[2,0],[9,0],[9,0],[2,0],[2,0],[9,0],[2,0],[9,0],[9,0],[2,0],[2,0],[9,0],[2,0],[9,0]],"theme":[[0.0,0],[0.75,-1],[1.0,0],[1.5,2],[2.25,-1],[3.0,-1],[3.75,0],[4.0,2],[4.5,4],[5.25,2],[5.5,4],[6.0,5],[6.75,4],[7.0,5],[7.5,2]],"step":0.8571428571428571,"dur":49,"notes":120},{"n":"jigs41","bpm":120,"root":11,"mode":"minor","prog":[[11,1],[4,1],[11,1],[11,1],[4,1],[6,0],[11,1],[4,1],[11,1],[11,1],[4,1],[6,0],[2,0],[9,0],[11,1],[6,1]],"theme":[[0.0,0],[1.0,2],[1.5,3],[2.0,2],[2.5,0],[3.0,5],[4.0,7],[4.5,8],[5.0,7],[5.5,5],[6.0,7],[6.5,12],[7.0,12],[7.5,12],[8.0,10]],"step":0.8571428571428571,"dur":49,"notes":120},{"n":"jigs52","bpm":120,"root":9,"mode":"major","prog":[[9,0],[6,1],[9,0],[4,0],[6,1],[1,1],[9,0],[6,1],[9,0],[4,0],[6,1],[1,1],[9,0],[2,0],[9,0],[4,0]],"theme":[[0.0,0],[0.25,-2],[0.5,-3],[1.0,-2],[1.5,-3],[2.0,-3],[2.5,-5],[4.0,-3],[4.5,0],[5.0,2],[6.0,0],[6.5,-3],[7.0,-2],[7.5,-3],[8.0,-3]],"step":0.8571428571428571,"dur":49,"notes":120},{"n":"jigs9","bpm":120,"root":9,"mode":"major","prog":[[2,0],[2,0],[2,0],[4,1],[1,1],[9,0],[2,0],[2,0],[2,0],[4,1],[1,1],[9,0],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[0.5,9],[1.5,9],[2.0,9],[2.5,10],[3.0,12],[3.5,5],[4.5,5],[5.0,5],[5.5,4],[6.0,2],[6.5,0],[7.0,2],[7.5,0],[8.0,0]],"step":0.8571428571428571,"dur":73,"notes":120},{"n":"jigs94","bpm":120,"root":7,"mode":"major","prog":[[0,0],[0,0],[0,0],[7,0],[7,0],[7,0],[0,0],[0,0],[0,0],[7,0],[7,0],[4,1],[5,0],[5,0],[0,0],[0,0]],"theme":[[0.0,0],[0.5,2],[1.0,3],[2.0,3],[2.5,3],[3.0,5],[3.5,7],[5.5,0]],"step":0.8571428571428571,"dur":48,"notes":103},{"n":"morris6","bpm":120,"root":5,"mode":"major","prog":[[5,0],[2,0],[7,1],[0,0],[5,0],[2,0],[7,1],[0,0],[5,0],[0,0],[5,0],[2,0],[5,0],[0,0],[5,0],[2,1]],"theme":[[0.0,0],[1.0,0],[1.5,2],[2.0,4],[2.5,0],[6.0,0],[6.5,2],[7.5,2]],"step":0.8571428571428571,"dur":50,"notes":58},{"n":"morris9","bpm":120,"root":2,"mode":"major","prog":[[2,0],[11,1],[2,0],[2,0],[11,1],[2,0],[2,0],[11,1],[2,0],[2,0],[11,1],[2,0],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[0.5,-1],[1.0,0],[1.5,4],[2.5,2],[3.0,0],[5.0,0],[7.5,0]],"step":0.8571428571428571,"dur":242,"notes":120},{"n":"reelsa-c17","bpm":120,"root":9,"mode":"minor","prog":[[9,1],[4,1],[9,1],[4,1],[9,1],[4,1],[9,1],[4,1],[9,1],[4,1],[9,1],[4,1],[9,1],[4,1],[9,1],[4,1]],"theme":[[0.0,0],[0.5,0],[1.0,2],[1.5,3],[2.0,5],[2.5,7],[5.0,0],[8.0,0]],"step":0.8571428571428571,"dur":32,"notes":100},{"n":"reelsa-c18","bpm":120,"root":9,"mode":"minor","prog":[[9,1],[7,0],[4,1],[9,1],[9,1],[7,0],[4,1],[9,1],[0,0],[4,1],[4,1],[9,1],[0,0],[4,1],[4,1],[9,1]],"theme":[[0.0,0],[0.5,2],[0.75,0],[1.0,-1],[1.5,0],[1.75,-1],[2.5,-1],[4.0,-1],[4.25,0],[4.5,2],[5.0,4],[5.5,2],[6.0,7],[7.5,2],[8.0,4]],"step":0.8571428571428571,"dur":32,"notes":106},{"n":"reelsa-c24","bpm":120,"root":2,"mode":"major","prog":[[7,0],[2,0],[7,0],[2,0],[7,0],[2,0],[7,0],[2,0],[7,0],[2,0],[7,0],[2,0],[7,0],[2,0],[7,0],[2,0]],"theme":[[0.0,0],[2.0,-2],[4.0,5],[5.0,3],[5.5,1],[6.0,0],[6.5,-2],[8.0,0]],"step":0.8571428571428571,"dur":63,"notes":120},{"n":"reelsa-c80","bpm":120,"root":2,"mode":"major","prog":[[9,0],[2,0],[9,0],[0,0],[4,1],[2,0],[4,1],[2,0],[2,0],[2,0],[9,0],[0,0],[4,1],[2,0],[4,1],[2,0]],"theme":[[0.0,0],[1.0,0],[1.5,5],[2.0,5],[2.5,4],[3.0,5],[3.5,7],[4.0,9],[4.5,5],[5.0,7],[5.5,5],[6.0,4],[6.5,2],[7.0,0],[8.0,0]],"step":0.8571428571428571,"dur":97,"notes":120},{"n":"reelsd-g18","bpm":120,"root":4,"mode":"minor","prog":[[4,0],[9,1],[7,0],[9,1],[9,1],[9,1],[7,0],[9,1],[9,1],[0,0],[0,0],[0,0],[9,1],[0,0],[0,0],[0,0]],"theme":[[0.0,0],[0.5,1],[4.5,0],[5.0,1],[5.5,3],[6.0,0],[7.0,0],[8.0,0]],"step":0.8571428571428571,"dur":41,"notes":102},{"n":"reelsd-g19","bpm":120,"root":9,"mode":"minor","prog":[[4,0],[9,1],[0,0],[7,0],[7,0],[9,1],[9,1],[4,1],[9,1],[9,1],[0,0],[7,0],[7,0],[9,1],[9,1],[4,1]],"theme":[[0.0,0],[2.5,0],[4.0,1],[4.5,0],[5.0,-2],[6.0,-2],[6.5,0],[7.5,3]],"step":0.8571428571428571,"dur":65,"notes":114},{"n":"reelsd-g3","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[2,0],[4,1],[9,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[9,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[0.5,2],[1.0,4],[1.5,5],[2.0,4],[2.5,2],[3.0,0],[4.5,-3]],"step":0.8571428571428571,"dur":65,"notes":114},{"n":"reelsd-g45","bpm":120,"root":2,"mode":"major","prog":[[1,0],[2,0],[2,0],[2,0],[6,1],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0],[6,1],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,3],[1.5,-2],[3.5,0],[4.0,-2],[7.5,0],[8.0,-2]],"step":0.8571428571428571,"dur":65,"notes":120},{"n":"reelsh-l13","bpm":120,"root":7,"mode":"major","prog":[[2,0],[7,0],[7,0],[0,0],[0,0],[7,0],[4,1],[9,0],[2,0],[7,0],[7,0],[0,0],[0,0],[7,0],[2,0],[7,0]],"theme":[[0.0,0],[0.5,0],[1.0,0],[3.0,-3],[4.0,-5],[5.0,-7],[7.0,-5],[8.0,-7]],"step":0.8571428571428571,"dur":64,"notes":81},{"n":"reelsh-l18","bpm":120,"root":7,"mode":"major","prog":[[2,0],[7,0],[7,0],[2,0],[7,0],[7,0],[0,0],[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[0,0],[2,0]],"theme":[[0.0,0],[2.0,0],[2.5,2],[3.0,4],[3.5,5],[4.0,7],[6.0,4],[8.0,2]],"step":0.8571428571428571,"dur":64,"notes":116},{"n":"reelsh-l34","bpm":120,"root":2,"mode":"major","prog":[[7,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[2.0,0],[4.0,2],[5.0,0],[6.0,9],[7.0,9],[7.5,7],[8.0,9]],"step":0.8571428571428571,"dur":65,"notes":120},{"n":"reelsh-l35","bpm":120,"root":7,"mode":"major","prog":[[7,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[2.0,0],[4.0,2],[5.0,0],[6.0,9],[7.0,9],[7.5,7],[8.0,9]],"step":0.8571428571428571,"dur":129,"notes":120},{"n":"reelsh-l5","bpm":120,"root":9,"mode":"major","prog":[[2,0],[9,0],[9,0],[2,0],[4,0],[9,0],[6,1],[6,1],[4,0],[9,0],[9,0],[2,0],[2,0],[9,0],[4,0],[6,1]],"theme":[[0.0,0],[1.0,-2],[2.0,-2],[3.0,-3],[4.0,-5],[5.0,-7],[6.0,-7],[6.5,-3]],"step":0.8571428571428571,"dur":192,"notes":120},{"n":"reelsh-l66","bpm":120,"root":0,"mode":"major","prog":[[7,0],[0,0],[0,0],[5,0],[7,0],[9,1],[4,1],[2,1],[7,0],[0,0],[0,0],[5,0],[4,1],[0,0],[0,0],[5,0]],"theme":[[0.0,0],[0.33,2],[0.67,4],[1.0,5],[4.0,5],[5.0,9],[7.0,7],[8.0,5]],"step":0.8571428571428571,"dur":128,"notes":120},{"n":"reelsh-l83","bpm":120,"root":10,"mode":"major","prog":[[3,0],[10,0],[10,0],[3,0],[0,1],[5,0],[10,0],[5,0],[10,0],[10,0],[10,0],[3,0],[0,1],[5,0],[10,0],[5,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[1.5,5],[2.0,4],[2.5,2],[3.0,0],[8.0,5]],"step":0.8571428571428571,"dur":65,"notes":110},{"n":"reelsh-l84","bpm":120,"root":2,"mode":"major","prog":[[2,0],[11,1],[2,0],[6,1],[2,0],[9,1],[9,0],[6,1],[4,1],[9,0],[11,1],[11,1],[9,0],[1,1],[9,0],[4,0]],"theme":[[0.0,0],[1.0,0],[2.0,-1],[3.0,-3],[4.0,0],[5.0,0],[6.0,-1],[7.0,-3]],"step":0.8571428571428571,"dur":62,"notes":89},{"n":"reelsh-l89","bpm":120,"root":4,"mode":"minor","prog":[[7,0],[11,0],[7,0],[0,0],[7,0],[7,0],[2,0],[2,0],[7,0],[4,1],[9,0],[2,0],[7,0],[11,0],[7,0],[0,0]],"theme":[[0.0,0],[0.25,4],[1.75,4],[3.25,4],[4.75,4],[5.75,5],[6.25,4],[7.75,4]],"step":0.8571428571428571,"dur":192,"notes":120},{"n":"reelsm-q10","bpm":120,"root":9,"mode":"major","prog":[[2,0],[6,1],[9,0],[11,1],[4,0],[6,1],[9,0],[2,0],[9,0],[6,1],[9,0],[11,1],[4,0],[6,1],[9,0],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-3],[3.5,-5],[6.5,-5],[7.0,-2],[7.5,-3],[8.0,-5]],"step":0.8571428571428571,"dur":65,"notes":120},{"n":"reelsm-q33","bpm":120,"root":2,"mode":"major","prog":[[7,0],[2,0],[4,1],[2,0],[2,0],[2,0],[9,0],[4,1],[7,0],[2,0],[4,1],[2,0],[2,0],[2,0],[9,0],[4,1]],"theme":[[0.0,0],[0.5,-2],[1.0,-3],[3.5,-5],[4.0,-3],[5.0,-5],[6.0,0],[7.0,0]],"step":0.8571428571428571,"dur":65,"notes":120},{"n":"reelsm-q42","bpm":120,"root":7,"mode":"major","prog":[[2,0],[2,0],[7,0],[9,1],[2,0],[7,0],[7,0],[2,0],[7,0],[2,0],[7,0],[9,1],[2,0],[7,0],[7,0],[2,0]],"theme":[[0.0,0],[1.5,2],[2.0,4],[3.0,2],[4.0,0],[6.0,0],[7.0,4],[8.0,2]],"step":0.8571428571428571,"dur":64,"notes":112},{"n":"reelsr-t5","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[7,0],[2,0],[1,1],[2,0],[7,0],[2,0],[2,0],[2,0],[7,0],[2,0],[1,1],[2,0],[7,0],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[3.0,4],[4.5,2],[5.0,0],[6.0,-3],[7.0,-3]],"step":0.8571428571428571,"dur":65,"notes":120},{"n":"reelsr-t59","bpm":120,"root":9,"mode":"major","prog":[[9,0],[4,0],[9,0],[2,0],[9,0],[4,0],[9,0],[2,0],[9,0],[9,0],[2,0],[4,0],[6,1],[1,1],[6,1],[9,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-4],[1.5,-5],[4.5,-7],[5.0,-4],[6.0,-2],[8.0,0]],"step":0.8571428571428571,"dur":47,"notes":102},{"n":"waltzes10","bpm":120,"root":7,"mode":"major","prog":[[7,0],[4,1],[2,0],[4,1],[7,0],[0,0],[7,0],[4,1],[2,0],[4,1],[7,0],[2,0],[7,0],[7,0],[4,1],[7,0]],"theme":[[0.0,0],[0.5,2],[1.0,4],[2.5,2],[3.0,4],[4.0,0],[6.0,0],[7.0,2]],"step":0.8571428571428571,"dur":48,"notes":86},{"n":"waltzes37","bpm":120,"root":0,"mode":"major","prog":[[0,0],[0,0],[5,0],[0,0],[7,0],[0,0],[0,0],[7,0],[0,0],[0,0],[5,0],[0,0],[3,0],[7,0],[0,0],[0,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-4],[3.0,-2],[4.0,0],[5.0,3],[6.0,3],[7.0,1]],"step":0.8571428571428571,"dur":48,"notes":74},{"n":"waltzes39","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[9,0],[2,0],[2,0],[4,1],[2,0],[2,0],[9,0],[2,0],[4,1],[2,0],[2,0],[2,0],[7,0],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.0,-3],[2.5,-2],[3.0,-1],[3.5,0],[6.0,5],[7.0,4]],"step":0.8571428571428571,"dur":48,"notes":77},{"n":"waltzes48","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[4,1],[2,0],[7,0],[4,1],[2,0],[11,1],[4,1],[2,0],[4,1],[0,0],[4,1],[4,1],[11,1],[4,1]],"theme":[[0.0,0],[1.0,5],[2.5,4],[3.0,2],[4.0,0],[5.5,-2],[6.0,-3],[7.0,-5]],"step":0.8571428571428571,"dur":48,"notes":85},{"n":"waltzes52","bpm":120,"root":7,"mode":"major","prog":[[7,0],[2,0],[0,0],[7,0],[2,0],[4,1],[2,0],[2,0],[0,0],[4,1],[2,0],[7,0],[7,0],[7,0],[0,0],[9,1]],"theme":[[0.0,0],[0.33,1],[1.83,3],[2.33,5],[3.33,3],[4.33,5],[5.33,8],[6.33,10]],"step":0.8571428571428571,"dur":48,"notes":73},{"n":"xmas4","bpm":120,"root":4,"mode":"minor","prog":[[4,0],[4,1],[4,1],[4,1],[11,0],[4,1],[4,1],[4,1],[11,0],[9,1],[7,0],[4,1],[2,0],[4,1],[2,0],[4,1]],"theme":[[0.0,0],[1.0,0],[2.0,7],[3.0,7],[4.0,5],[5.0,3],[6.0,2],[7.0,0]],"step":0.8571428571428571,"dur":40,"notes":66},{"n":"Chopin__chpn_op7_1","bpm":144,"root":10,"mode":"major","prog":[[5,0],[3,0],[10,0],[10,0],[10,0],[10,0],[10,0],[10,0],[10,0],[5,0],[3,0],[10,0],[10,0],[10,0],[10,0],[10,0]],"theme":[[0.0,0],[0.75,2],[1.0,4],[2.0,5],[2.5,7],[3.0,9],[3.75,11],[4.0,12],[4.12,14],[4.25,12],[4.38,14],[4.5,12],[4.62,14],[4.75,12],[4.88,14],[5.0,11],[5.5,9],[5.88,7],[6.0,12],[6.75,12],[7.0,4]],"step":0.85,"dur":129,"notes":120},{"n":"hpps52","bpm":120,"root":7,"mode":"major","prog":[[2,0],[2,0],[7,0],[7,0],[2,0],[2,0],[7,0],[7,0],[7,0],[2,0],[7,0],[7,0],[2,0],[2,0],[7,0],[7,0]],"theme":[[0.0,0],[1.0,0],[1.33,2],[1.67,4],[2.0,2],[3.0,2],[3.33,4],[3.67,2],[4.0,0],[4.33,4],[4.67,7],[5.0,12],[5.33,11],[5.67,12],[6.0,14],[6.33,12],[6.67,11],[7.0,9],[7.33,7],[7.67,5],[8.0,4]],"step":0.85,"dur":33,"notes":120},{"n":"jigs102","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[4,1],[2,0],[2,0],[6,1],[2,0],[2,0],[4,1],[2,0],[2,0],[6,1],[2,0],[2,0],[2,0],[4,1]],"theme":[[0.0,0],[0.25,-2],[0.5,-3],[1.5,0],[2.0,5],[3.0,7],[3.5,9],[4.0,10],[4.5,9],[5.0,7],[6.0,9],[6.5,10],[7.5,9],[8.0,7]],"step":0.8461538461538461,"dur":49,"notes":120},{"n":"jigs187","bpm":120,"root":7,"mode":"major","prog":[[7,0],[2,0],[7,0],[0,0],[7,0],[7,0],[7,0],[2,0],[7,0],[0,0],[7,0],[7,0],[7,0],[2,0],[7,0],[0,0]],"theme":[[0.0,0],[0.25,2],[0.5,4],[1.5,0],[2.0,2],[2.5,0],[4.0,0],[4.5,0],[5.5,0],[6.0,2],[6.5,4],[7.0,2],[7.5,0],[8.0,4]],"step":0.8461538461538461,"dur":145,"notes":120},{"n":"jigs206","bpm":120,"root":7,"mode":"major","prog":[[4,1],[11,1],[0,0],[4,1],[11,1],[2,0],[4,1],[11,1],[0,0],[4,1],[11,1],[2,0],[7,0],[2,0],[7,0],[7,0]],"theme":[[0.0,0],[0.25,-2],[0.5,-4],[1.5,-7],[2.0,-7],[2.5,-5],[3.0,-7],[3.5,-9],[5.0,-9],[6.0,-9],[6.5,-7],[7.0,-5],[7.5,-9],[8.0,-7]],"step":0.8461538461538461,"dur":61,"notes":120},{"n":"jigs25","bpm":120,"root":7,"mode":"major","prog":[[7,0],[0,0],[4,1],[0,0],[0,0],[4,1],[7,0],[0,0],[4,1],[0,0],[0,0],[4,1],[7,0],[0,0],[4,1],[0,0]],"theme":[[0.0,0],[1.5,0],[2.0,3],[2.5,5],[3.5,3],[4.0,5],[4.5,7],[5.0,8],[5.5,7],[6.0,5],[6.5,3],[7.0,5],[7.5,3],[8.0,0]],"step":0.8461538461538461,"dur":145,"notes":120},{"n":"jigs325","bpm":120,"root":7,"mode":"minor","prog":[[7,0],[2,0],[0,0],[2,0],[7,0],[7,0],[2,0],[2,0],[0,0],[2,0],[7,0],[7,0],[2,0],[2,0],[0,0],[2,0]],"theme":[[0.0,0],[0.5,-2],[1.5,1],[2.0,0],[2.5,1],[3.0,3],[4.5,-2],[5.0,0],[5.5,1],[6.0,3],[6.5,1],[7.0,3],[7.5,5],[8.0,3]],"step":0.8461538461538461,"dur":193,"notes":120},{"n":"jigs98","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[9,0],[2,0],[2,0],[9,0],[2,0],[2,0],[9,0],[2,0],[2,0],[9,0],[2,0],[2,0],[2,0],[11,1]],"theme":[[0.0,0],[0.5,1],[1.0,3],[2.0,0],[2.5,1],[3.5,-2],[4.0,0],[4.5,1],[5.0,0],[5.5,0],[6.0,-2],[6.5,-4],[7.5,-2],[8.0,-2]],"step":0.8461538461538461,"dur":49,"notes":120},{"n":"reelsa-c33","bpm":120,"root":7,"mode":"major","prog":[[7,0],[7,0],[0,0],[7,0],[7,0],[7,0],[0,0],[2,0],[7,0],[4,1],[0,0],[7,0],[7,0],[4,1],[0,0],[2,0]],"theme":[[0.0,0],[1.5,0],[2.0,1],[2.5,0],[2.75,1],[3.0,3],[3.75,5],[4.0,3],[4.5,0],[6.0,0],[6.5,3],[7.0,1],[7.75,3],[8.0,1]],"step":0.8461538461538461,"dur":32,"notes":84},{"n":"reelsh-l63","bpm":120,"root":7,"mode":"major","prog":[[2,0],[4,1],[7,0],[9,1],[2,0],[4,1],[7,0],[9,1],[0,0],[7,0],[4,1],[7,0],[2,0],[0,0],[7,0],[9,1]],"theme":[[0.0,0],[1.0,0],[1.5,0],[2.0,4],[2.5,2],[3.0,4],[3.5,5],[4.0,7],[5.0,7],[5.5,7],[6.0,4],[7.0,4],[7.5,4],[8.0,2]],"step":0.8461538461538461,"dur":68,"notes":120},{"n":"reelsh-l67","bpm":120,"root":7,"mode":"major","prog":[[9,0],[7,0],[7,0],[0,0],[2,0],[7,0],[7,0],[0,0],[2,0],[7,0],[7,0],[0,0],[2,0],[7,0],[7,0],[0,0]],"theme":[[0.0,0],[0.5,-2],[1.5,0],[2.0,3],[2.5,0],[3.5,-2],[4.0,0],[4.5,-2],[5.5,0],[6.0,1],[6.5,3],[7.0,1],[7.5,0],[8.0,-2]],"step":0.8461538461538461,"dur":65,"notes":120},{"n":"reelsm-q74","bpm":120,"root":9,"mode":"major","prog":[[2,0],[4,1],[9,0],[4,1],[9,0],[4,1],[9,0],[4,1],[9,0],[6,1],[9,0],[9,0],[9,0],[6,1],[9,0],[9,0]],"theme":[[0.0,0],[0.25,1],[0.5,3],[1.0,3],[1.25,5],[1.5,3],[1.75,0],[2.0,-2],[2.25,-4],[2.5,1],[3.0,1],[3.25,3],[3.5,1],[3.75,-2],[4.0,-4],[4.5,-2],[5.0,-2],[5.25,0],[5.5,-2],[6.25,0],[6.5,-2],[6.75,-5],[7.0,-7],[7.25,-9],[7.75,-9],[8.0,-9]],"step":0.84,"dur":32,"notes":120},{"n":"Albeniz__alb_esp1","bpm":93,"root":9,"mode":"minor","prog":[[9,0],[0,0],[10,0],[9,0],[9,0],[9,0],[9,0],[0,0],[10,0],[2,1],[9,1],[7,1],[9,0],[9,0],[2,0],[9,0]],"theme":[[0.0,0],[0.5,7],[3.75,5],[3.88,7],[4.0,5],[4.5,3],[5.0,5],[5.5,7],[6.0,8],[6.5,10],[7.0,7],[7.5,8],[8.0,7]],"step":0.8333333333333334,"dur":110,"notes":120},{"n":"Beethoven__beethoven_les_adieux_2","bpm":56,"root":0,"mode":"minor","prog":[[6,1],[6,1],[7,0],[7,0],[2,1],[2,1],[0,1],[8,0],[0,0],[0,0],[2,0],[2,0],[2,0],[2,0],[2,0],[2,0]],"theme":[[0.0,0],[1.0,2],[4.0,0],[5.0,2],[7.0,2],[7.75,8],[8.0,8]],"step":0.8333333333333334,"dur":179,"notes":120},{"n":"Chopin__chpn-p11","bpm":111,"root":11,"mode":"major","prog":[[6,0],[6,0],[6,0],[11,0],[11,0],[6,0],[11,0],[8,1],[3,1],[4,0],[6,0],[6,0],[11,0],[6,0],[6,0],[11,0]],"theme":[[0.0,0],[2.99,-1],[3.49,0],[3.99,2],[4.49,0],[4.99,-2],[5.49,-3],[5.99,-5],[6.49,-12],[6.74,-8],[6.99,-10],[7.49,-12],[7.99,-12]],"step":0.8333333333333334,"dur":42,"notes":120},{"n":"Clementi__clementi_opus36_3_3","bpm":125,"root":0,"mode":"major","prog":[[0,0],[0,0],[7,0],[0,0],[0,0],[0,0],[5,0],[0,0],[0,0],[0,0],[0,0],[2,0],[7,0],[2,0],[2,0],[0,0]],"theme":[[0.0,0],[1.5,4],[2.0,2],[2.25,0],[2.5,-1],[2.75,2],[3.0,0],[4.0,0],[4.25,2],[4.5,0],[4.75,-1],[5.0,0],[5.25,2],[5.5,4],[5.75,5],[6.0,7],[6.5,7],[7.0,7],[8.0,12]],"step":0.8333333333333334,"dur":78,"notes":120},{"n":"Granados__gra_esp_3","bpm":170,"root":11,"mode":"minor","prog":[[1,1],[2,0],[1,1],[9,1],[11,1],[9,0],[2,0],[2,0],[1,1],[9,1],[11,1],[9,0],[2,0],[2,0],[7,0],[2,1]],"theme":[[0.0,0],[2.0,0],[3.0,3],[4.0,2],[5.88,2],[6.0,0],[8.0,0]],"step":0.8333333333333334,"dur":181,"notes":120},{"n":"ashover1","bpm":120,"root":2,"mode":"minor","prog":[[7,0],[2,0],[7,0],[2,0],[2,0],[5,0],[7,0],[2,0],[7,0],[7,0],[2,0],[7,0],[0,0],[2,1],[5,0],[0,0]],"theme":[[0.0,0],[1.0,-2],[3.0,-5],[4.0,-7],[5.5,-5],[6.0,-4],[7.0,-5]],"step":0.8333333333333334,"dur":46,"notes":64},{"n":"ashover39","bpm":120,"root":4,"mode":"minor","prog":[[7,0],[9,1],[4,0],[9,1],[7,0],[2,0],[7,0],[9,1],[4,0],[9,1],[7,0],[7,0],[2,0],[0,0],[7,0],[0,0]],"theme":[[0.0,0],[2.0,-2],[3.0,-5],[4.5,-7],[5.0,-9],[6.0,-7],[8.0,-5]],"step":0.8333333333333334,"dur":94,"notes":120},{"n":"hpps14","bpm":120,"root":7,"mode":"major","prog":[[9,0],[7,0],[9,1],[0,0],[2,0],[7,0],[9,1],[7,0],[7,0],[7,0],[9,1],[0,0],[2,0],[7,0],[9,1],[7,0]],"theme":[[0.0,0],[0.5,-2],[3.0,0],[4.0,0],[4.5,3],[5.0,1],[5.33,0],[5.67,1],[6.0,-2],[6.5,0],[7.0,1],[7.5,3],[8.0,5]],"step":0.8333333333333334,"dur":33,"notes":86},{"n":"hpps65","bpm":120,"root":7,"mode":"major","prog":[[7,0],[2,0],[4,1],[2,0],[7,0],[2,0],[4,1],[2,0],[7,0],[2,0],[4,1],[2,0],[7,0],[2,0],[4,1],[2,0]],"theme":[[0.0,0],[0.5,2],[1.0,3],[1.5,5],[2.5,5],[3.5,3],[4.0,2],[4.5,3],[5.0,0],[5.5,5],[6.5,5],[7.5,3],[8.0,2]],"step":0.8333333333333334,"dur":63,"notes":120},{"n":"jigs182","bpm":120,"root":2,"mode":"major","prog":[[2,0],[2,0],[4,0],[9,0],[9,0],[2,0],[2,0],[2,0],[4,0],[4,0],[1,0],[1,1],[2,0],[6,0],[2,0],[4,1]],"theme":[[0.0,0],[0.25,-2],[0.5,-4],[2.0,-9],[3.5,-9],[4.5,-7],[5.0,-9]],"step":0.8333333333333334,"dur":97,"notes":120},{"n":"jigs190","bpm":120,"root":2,"mode":"major","prog":[[2,0],[7,0],[9,0],[2,0],[7,0],[9,0],[2,0],[7,0],[9,0],[2,0],[7,0],[9,0],[2,0],[7,0],[9,0],[2,0]],"theme":[[0.0,0],[0.5,1],[1.0,0],[1.5,1],[3.0,3],[3.5,3],[4.5,1],[5.0,0],[6.0,8],[6.5,8],[7.0,7],[7.5,8],[8.0,5]],"step":0.8333333333333334,"dur":49,"notes":120}];

  var MOTIFS = {
    arch: [[0,0],[1,1],[2,1],[3,1],[4,0],[5,-1],[6,-1],[7,-2]],
    rise: [[0,0],[1,1],[2,1],[3,2],[4,1],[5,1],[6,1],[7,0]],
    fall: [[0,0],[1,-1],[2,-1],[3,-2],[4,-1],[5,-1],[6,-1],[7,0]],
    wave: [[0,0],[1,2],[2,1],[3,-1],[4,0],[5,2],[6,1],[7,-1]],
    lilt: [[0,0],[1.5,2],[2,1],[3.5,0],[4,2],[5.5,1],[6,0],[7,-1]],
    lull: [[0,0],[2,1],[3,0],[4,2],[6,1],[7,0]],
    march: [[0,0],[1,0],[2,1],[3,1],[4,2],[5,2],[6,1],[7,0]],
    play: [[0,0],[0.5,2],[1,0],[1.5,1],[2,0],[2.5,-1],[3,0],[4,2],[4.5,1],[5,0],[5.5,2],[6,1],[6.5,0],[7,0]],
    classical: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[2.5,1],[3,0],[4,0],[4.5,-1],[5,-2],[5.5,-3],[6,-1],[6.5,-2],[7,0]],
    ode: [[0,0],[1,0],[2,0],[3,1],[4,2],[5,2],[6,1],[7,0]],
    court: [[0,4],[0.5,2],[1,0],[2,2],[3,4],[4,-4],[5,-2],[6,0],[7,-2]],
    round: [[0,0],[1,2],[2,1],[3,2],[4,0],[5,2],[6,1],[7,2]],
    hover: [[0,0],[1,1],[2,0],[3,-1],[4,0],[5,1],[6,2],[7,1]],
    sigh: [[0,2],[1,1],[2,0],[3,-1],[4,-2],[5,-1],[6,0],[7,-1]],
    leap: [[0,0],[1,4],[2,2],[3,5],[4,-5],[6,-2],[7,-4]],
    spiral: [[0,0],[1,2],[2,1],[3,3],[4,-3],[5,-1],[6,-2],[7,0]],
    ripple: [[0,0],[0.5,1],[1,0],[1.5,2],[2,1],[2.5,0],[3,1],[4,0],[4.5,1],[5,2],[5.5,1],[6,0],[7,0]],
    run: [[0,0],[0.5,1],[1,2],[1.5,3],[2,4],[2.5,3],[3,-3],[3.5,-4],[4,-3],[5,-2],[6,-1],[7,0]],
    bells: [[0,0],[2,0],[3,1],[4,0],[6,2],[7,0]],
    question: [[0,0],[1,2],[2,3],[3,-3],[4,-2],[6,0]],
    pendulum: [[0,2],[1,0],[2,1],[3,0],[4,2],[5,0],[6,1],[7,0]],
    drive: [[0,0],[0.5,0],[1,1],[1.5,1],[2,2],[2.5,1],[3,-1],[4,-2],[4.5,-1],[5,-1],[6,0],[7,0]],
    drift: [[0,0],[2,1],[4,0],[5,1],[6,0]],
    chime: [[0,0],[3,2],[4,0],[7,1]],
    minuet: [[0,0],[1,2],[2,3],[3,4],[4,-4],[5,-3],[6,-2],[7,0]],
    spring: [[0,0],[1,2],[2,3],[3,2],[4,-2],[5,-3],[6,-2],[7,0]],
    canon: [[0,0],[1,2],[2,4],[3,2],[4,0],[5,-1],[6,0],[7,2]],
    airBach: [[0,4],[2,3],[4,2],[6,1],[7,0]],
    badinerie: [[0,0],[0.5,1],[1,2],[1.5,3],[2,4],[3,-1],[3.5,-1],[4,-1],[4.5,-1],[5,0],[5.5,2],[6,1],[6.5,0],[7,0]],
    preludeC: [[0,0],[0.5,2],[1,4],[1.5,2],[2,0],[2.5,2],[3,4],[3.5,-4],[4,-2],[4.5,0],[5,-2],[5.5,-4],[6,-2],[7,0]],
    sarabande: [[0,0],[2,1],[3,2],[4,1],[5,0],[6,-1],[7,0]],
    watermusic: [[0,0],[1,2],[1.5,3],[2,2],[3,4],[4,-4],[5,-2],[6,-3],[7,-2]],
    hallelujah: [[0,0],[1,0],[2,2],[3,2],[4,-2],[5,-2],[6,0],[7,0]],
    winter: [[0,4],[1,4],[2,3],[3,3],[4,2],[4.5,1],[5,1],[6,0],[7,0]],
    fugue: [[0,0],[1,3],[2,3],[3,2],[4,-2],[5,-3],[6,-2],[7,0]],
    gigue: [[0,0],[0.5,1],[1,2],[2,3],[2.5,4],[3,3],[4,-3],[4.5,-4],[5,-3],[6,-2],[7,-1]],
    bourree: [[0,0],[0.5,1],[1,0],[2,2],[3,1],[4,0],[4.5,1],[5,2],[6,1],[7,0]],
    allemande: [[0,2],[1,2],[2,1],[3,0],[4,0],[5,-1],[6,-2],[7,-2]],
    chaconne: [[0,4],[1,3],[2,2],[3,1],[4,-1],[5,-2],[6,-3],[7,-4]],
    gavotte: [[0,2],[0.5,3],[1,2],[2,0],[3,2],[4,-2],[5,0],[6,-2],[7,-3]],
    passacaglia: [[0,0],[1,-1],[2,-2],[3,-3],[4,-2],[5,-1],[6,0],[7,-1]],
    toccata: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[2.5,4],[3,-4],[4,-2],[5,-3],[6,-1],[7,-2]],
    siciliano: [[0,2],[1,1],[1.5,0],[2,1],[3,2],[4,3],[5,2],[6,1],[7,0]],
    solfeggietto: [[0,0],[0.5,1],[1,2],[1.5,3],[2,2],[2.5,1],[3,0],[4,-1],[5,0],[6,1],[7,2]],
    concertoGrosso: [[0,0],[1,2],[2,4],[3,2],[4,-2],[5,-4],[6,-2],[7,0]],
    trio: [[0,1],[1,0],[2,1],[3,2],[4,1],[5,0],[6,1],[7,0]],
    canzon: [[0,0],[1,1],[2,2],[3,1],[4,0],[5,1],[6,2],[7,0]],
    turkish: [[0,0],[0.5,1],[1,2],[1.5,3],[2,4],[3,4],[4,-4],[4.5,-4],[5,-3],[6,-2],[7,-1]],
    elise: [[0,0],[0.5,1],[1,0],[1.5,1],[2,0],[2.5,-1],[3,1],[4,0],[4.5,1],[5,0],[5.5,1],[6,0],[7,-1]],
    moonlight: [[0,0],[1,3],[2,4],[3,2],[4,-2],[5,-4],[6,-2],[7,0]],
    eineKleine: [[0,0],[1,4],[2,0],[3,4],[4,-4],[5,0],[6,-4],[7,0]],
    twinkle: [[0,0],[1,0],[2,4],[3,4],[4,-4],[5,-4],[6,0]],
    surprise: [[0,0],[2,2],[3,2],[4,0],[4.5,0],[5,0],[6,3],[7,2]],
    emperor: [[0,0],[1,2],[2,2],[3,1],[4,0],[5,2],[6,3],[7,2]],
    symphony5: [[0,0],[0.5,0],[1,0],[2,-2],[4,0],[4.5,0],[5,0],[6,-2]],
    pastoral: [[0,0],[1,0],[2,1],[3,2],[4,2],[5,1],[6,0],[7,0]],
    pathetique: [[0,4],[1,3],[2,2],[3,1],[4,0],[5,-1],[6,0],[7,1]],
    minuetG: [[0,0],[1,2],[2,1],[3,0],[4,2],[5,3],[6,2],[7,0]],
    concerto21: [[0,0],[1,0],[2,2],[3,2],[4,3],[5,2],[6,1],[7,2]],
    hornCall: [[0,0],[1,0],[2,4],[3,4],[4,-4],[6,-4],[7,0]],
    queenNight: [[0,0],[1,1],[2,2],[2.5,3],[3,4],[3.5,-4],[4,-3],[5,-2],[6,-1],[7,0]],
    laCiDarem: [[0,0],[1,2],[2,1],[3,0],[4,2],[5,3],[6,2],[7,1]],
    sullAria: [[0,0],[2,0],[3,2],[4,4],[5,3],[6,2],[7,1]],
    rondo: [[0,0],[1,2],[2,4],[3,4],[4,-4],[5,-4],[6,-2],[7,0]],
    sonatina: [[0,0],[1,1],[2,2],[3,1],[4,0],[4.5,2],[5,1],[6,0],[7,0]],
    divertimento: [[0,0],[1,2],[2,0],[3,2],[4,1],[5,0],[6,1],[7,0]],
    fluteQuartet: [[0,0],[1,3],[2,3],[3,4],[4,-4],[5,-3],[6,-2],[7,0]],
    clarinetConcerto: [[0,0],[2,0],[3,1],[4,2],[5,1],[6,0],[7,0]],
    fidelio: [[0,0],[1,0],[2,2],[3,2],[4,4],[5,2],[6,0],[7,0]],
    dieZauber: [[0,0],[1,1],[2,2],[3,3],[4,2],[5,1],[6,2],[7,1]],
    chopin: [[0,0],[1,1],[2,3],[3,2],[4,-2],[5,-3],[6,-2],[7,0]],
    rain: [[0,4],[1,4],[2,2],[3,2],[4,-2],[5,-2],[6,-4],[7,-4]],
    swan: [[0,4],[1,4],[2,2],[3,1],[4,-1],[5,-2],[6,-3],[7,-4]],
    nutcrack: [[0,0],[1,2],[2,1],[3,2],[4,3],[5,2],[6,1],[7,0]],
    brahms: [[0,0],[1,1],[2,2],[3,2],[4,-2],[5,-2],[6,-1],[7,0]],
    schubert: [[0,2],[1,1],[2,2],[3,3],[4,2],[5,1],[6,0],[7,1]],
    serenade: [[0,0],[2,1],[3,2],[4,1],[5,0],[6,2],[7,0]],
    aveMaria: [[0,0],[1,1],[2,2],[3,1],[4,0],[5,2],[6,1],[7,0]],
    trout: [[0,0],[0.5,1],[1,2],[1.5,3],[2,4],[2.5,-1],[3,-1],[3.5,-1],[4,-1],[4.5,1],[5,1],[5.5,0],[6,1],[7,0]],
    traumerei: [[0,2],[1,2],[2,2],[3,3],[4,2],[5,1],[6,0],[7,1]],
    wildHorseman: [[0,0],[0.5,1],[1,0],[1.5,2],[2,0],[2.5,3],[3,0],[4,0],[4.5,1],[5,0],[5.5,2],[6,0],[7,0]],
    happyFarmer: [[0,0],[1,2],[2,1],[3,2],[4,0],[5,1],[6,0],[7,0]],
    liebestraum: [[0,0],[1,1],[2,2],[3,3],[4,2],[5,1],[6,0],[7,2]],
    consolation: [[0,0],[1,2],[2,2],[3,0],[4,2],[5,1],[6,0],[7,0]],
    wedding: [[0,0],[0.5,0],[1,0],[2,2],[3,2],[4,3],[4.5,2],[5,1],[6,0],[7,0]],
    springSong: [[0,0],[1,0],[1.5,1],[2,2],[3,0],[4,0],[5,-2],[6,-1],[7,0]],
    humoresque: [[0,0],[1,2],[2,1],[2.5,0],[3,1],[4,2],[4.5,1],[5,0],[5.5,1],[6,2],[7,0]],
    newWorld: [[0,0],[1,0],[2,2],[3,3],[4,2],[5,0],[6,1],[7,0]],
    morning: [[0,0],[1,2],[2,0],[3,2],[4,4],[6,2],[7,0]],
    mountainKing: [[0,0],[0.5,0],[1,-1],[1.5,-1],[2,-2],[3,-2],[4,-1],[5,0],[6,-1],[7,-2]],
    solveig: [[0,0],[2,1],[4,2],[5,1],[6,0],[7,0]],
    barcarolle: [[0,0],[1,2],[2,1],[3,0],[4,2],[4.5,3],[5,2],[6,1],[7,0]],
    blueDanube: [[0,0],[1,1],[2,4],[3,2],[4,-2],[5,-4],[6,-2],[7,0]],
    radetzky: [[0,0],[0.5,0],[1,0],[2,2],[3,2],[4,3],[5,2],[6,0],[7,0]],
    cancan: [[0,0],[0.5,2],[1,1],[1.5,0],[2,1],[2.5,2],[3,-2],[4,-1],[4.5,0],[5,-1],[6,-2],[7,0]],
    meditation: [[0,2],[1,3],[2,2],[3,1],[4,0],[5,2],[6,1],[7,0]],
    pavaneFaure: [[0,0],[1,2],[2,2],[3,1],[4,0],[5,1],[6,0],[7,0]],
    sicilienne: [[0,0],[1,1],[1.5,2],[2,1],[3,0],[4,2],[5,1],[6,0],[7,0]],
    bolero: [[0,0],[1,0],[2,1],[3,1],[4,2],[5,2],[6,1],[7,1]],
    hungarian: [[0,0],[0.5,1],[1,2],[1.5,1],[2,3],[3,2],[4,-2],[4.5,-3],[5,-1],[6,-2],[7,-1]],
    polonaise: [[0,0],[0.5,0],[1,1],[2,2],[2.5,3],[3,-3],[4,-2],[5,-1],[6,0],[7,0]],
    waltzChopin: [[0,0],[1,3],[2,1],[3,2],[4,3],[5,2],[6,1],[7,0]],
    etudeTristesse: [[0,3],[1,2],[2,1],[3,0],[4,2],[5,1],[6,0],[7,1]],
    revolutionary: [[0,4],[0.5,3],[1,2],[1.5,1],[2,0],[2.5,-1],[3,0],[4,2],[5,1],[6,0],[7,-1]],
    berceuse: [[0,0],[1,1],[2,0],[3,1],[4,2],[5,1],[6,0],[7,0]],
    mazurka: [[0,0],[0.5,1],[1,2],[2,1],[3,0],[4,2],[5,3],[6,2],[7,0]],
    fantaisie: [[0,0],[1,1],[2,3],[3,4],[4,-4],[5,-3],[6,-2],[7,0]],
    paganini: [[0,0],[0.5,2],[1,2],[1.5,3],[2,4],[2.5,3],[3,-3],[3.5,-4],[4,-3],[5,-2],[6,-1],[7,0]],
    romeo: [[0,0],[2,1],[3,3],[4,2],[5,1],[6,0],[7,1]],
    flowersWaltz: [[0,4],[1,2],[2,2],[3,1],[4,-1],[5,-2],[6,-3],[7,-4]],
    sugarPlum: [[0,0],[0.5,1],[1,2],[1.5,3],[2,2],[2.5,4],[3,-4],[4,-2],[4.5,-3],[5,-2],[6,-1],[7,0]],
    pianoConcertoTchaik: [[0,0],[1,2],[2,2],[3,2],[4,-2],[5,-2],[6,-2],[7,0]],
    polovtsian: [[0,0],[1,0],[2,1],[3,0],[4,2],[5,1],[6,0],[7,-1]],
    promenade: [[0,0],[1,1],[2,2],[3,2],[4,4],[5,2],[6,0],[7,0]],
    scheherazade: [[0,0],[1,1],[2,2],[3,1],[4,3],[5,2],[6,1],[7,0]],
    bumblebee: [[0,0],[0.5,1],[1,2],[1.5,1],[2,3],[2.5,2],[3,4],[3.5,-4],[4,-2],[4.5,-3],[5,-1],[6,-2],[7,-1]],
    adagioBruch: [[0,2],[1,3],[2,1],[3,0],[4,0],[5,-1],[6,-2],[7,-2]],
    intermezzo: [[0,0],[1,2],[2,2],[3,1],[4,0],[5,2],[6,1],[7,0]],
    brindisi: [[0,0],[0.5,1],[1,2],[2,2],[3,3],[4,2],[4.5,1],[5,0],[6,1],[7,0]],
    barberSeville: [[0,0],[0.5,2],[1,1],[1.5,0],[2,2],[2.5,1],[3,0],[4,1],[4.5,2],[5,0],[6,1],[7,0]],
    williamTell: [[0,0],[0.5,0],[1,0],[2,2],[2.5,2],[3,2],[4,1],[5,0],[6,-1],[7,0]],
    gazza: [[0,0],[0.5,2],[1,0],[1.5,3],[2,2],[2.5,4],[3,-4],[4,-2],[5,-3],[6,0],[7,-2]],
    torero: [[0,0],[0.5,1],[1,2],[2,2],[3,1],[4,0],[5,1],[6,0],[7,-1]],
    intermezzoCarmen: [[0,2],[1,4],[2,2],[3,1],[4,0],[5,2],[6,1],[7,0]],
    danceMacabre: [[0,4],[0.5,0],[1,0],[1.5,-1],[2,-1],[3,-2],[3.5,-1],[4,0],[5,0],[6,1],[7,0]],
    aquarium: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[2.5,4],[3,-4],[4,-2],[4.5,-3],[5,-1],[6,-2],[7,0]],
    elephant: [[0,0],[1,-1],[2,-2],[3,-1],[4,0],[5,-2],[6,-1],[7,0]],
    slavonic: [[0,0],[1,2],[2,1],[3,3],[4,2],[5,1],[6,0],[7,0]],
    anitra: [[0,4],[0.5,3],[1,4],[1.5,3],[2,2],[2.5,1],[3,-1],[4,-2],[5,-3],[6,-4],[7,-3]],
    clair: [[0,3],[1,2],[2,1],[3,2],[4,-2],[5,-1],[6,-2],[7,-3]],
    gymnopedie: [[0,0],[2,2],[4,4],[6,2],[7,0]],
    gnossienne: [[0,0],[1,0],[2,1],[3,0],[4,-1],[5,0],[6,1],[7,0]],
    arabesque: [[0,0],[0.5,1],[1,2],[2,1],[3,3],[4,2],[5,1],[6,2],[7,0]],
    golliwog: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[3,4],[4,-4],[4.5,-2],[5,-3],[6,-1],[7,-2]],
    laFille: [[0,0],[1,2],[2,1],[3,2],[4,-2],[5,-1],[6,-2],[7,0]],
    voiles: [[0,3],[2,2],[4,1],[5,2],[6,3],[7,1]],
    jardins: [[0,0],[1,2],[2,4],[3,3],[4,-3],[5,-4],[6,-2],[7,0]],
    cathedrale: [[0,0],[2,1],[3,2],[4,3],[5,2],[6,1],[7,0]],
    reverie: [[0,0],[1,2],[2,2],[3,1],[4,3],[5,2],[6,1],[7,0]],
    ravelPavane: [[0,0],[2,1],[3,0],[4,2],[5,1],[6,0],[7,0]],
    boleroRavel: [[0,0],[1,0],[2,1],[3,1],[4,2],[5,1],[6,2],[7,1]],
    jeuxDEau: [[0,0],[0.5,3],[1,1],[1.5,3],[2,2],[2.5,4],[3,-4],[4,-2],[5,-3],[6,-1],[7,-2]],
    maMere: [[0,0],[1,3],[2,2],[3,3],[4,2],[5,1],[6,0],[7,1]],
    tombeau: [[0,2],[1,1],[2,2],[3,3],[4,-3],[5,-2],[6,-1],[7,-2]],
    miroirs: [[0,0],[0.5,1],[1,0],[1.5,2],[2,1],[2.5,3],[3,2],[4,1],[5,0],[6,2],[7,0]],
    valseRavel: [[0,0],[1,2],[2,1],[3,3],[4,2],[5,1],[6,2],[7,0]],
    sakura: [[0,0],[1,0],[2,1],[3,0],[4,0],[5,-1],[6,-1],[7,0]],
    jasmine: [[0,0],[1,2],[2,2],[3,1],[4,-1],[5,-2],[6,-2],[7,0]],
    springRiver: [[0,0],[1,1],[2,2],[3,3],[4,2],[5,1],[6,2],[7,0]],
    plum: [[0,0],[1,0],[2,2],[3,2],[4,1],[5,1],[6,0],[7,-1]],
    kojo: [[0,0],[1,2],[2,1],[3,0],[4,1],[5,2],[6,1],[7,0]],
    akatombo: [[0,0],[1,2],[2,3],[3,2],[4,1],[5,0],[6,1],[7,0]],
    furusato: [[0,0],[1,2],[2,2],[3,1],[4,0],[5,1],[6,2],[7,0]],
    takeda: [[0,0],[1,0],[2,-1],[3,0],[4,-2],[5,-1],[6,0],[7,-1]],
    arirang: [[0,0],[1,2],[2,3],[3,2],[4,1],[5,0],[6,2],[7,0]],
    doraji: [[0,0],[1,2],[2,1],[3,2],[4,1],[5,0],[6,1],[7,0]],
    erquan: [[0,0],[1,1],[1.5,0],[2,-1],[3,0],[4,1],[5,2],[6,1],[7,0]],
    yangguan: [[0,0],[1,2],[2,3],[3,2],[4,1],[5,2],[6,1],[7,0]],
    highMountain: [[0,0],[1,4],[2,4],[3,2],[4,-2],[5,-4],[6,-2],[7,0]],
    fisherboat: [[0,0],[1,3],[2,1],[3,3],[4,-3],[5,-1],[6,-2],[7,0]],
    purpleBamboo: [[0,0],[1,3],[2,1],[3,0],[4,2],[5,1],[6,0],[7,1]],
    goldenSnake: [[0,0],[0.5,1],[1,2],[1.5,3],[2,2],[3,-2],[4,-3],[5,-2],[6,-1],[7,0]],
    horseRace: [[0,0],[0.5,1],[1,1],[1.5,3],[2,2],[2.5,4],[3,-4],[4,-2],[5,-3],[6,-1],[7,-2]],
    colorfulClouds: [[0,0],[1,2],[2,3],[3,2],[4,1],[5,2],[6,0],[7,0]],
    moonPalace: [[0,2],[1,3],[2,2],[3,1],[4,2],[5,0],[6,1],[7,0]],
    fengyang: [[0,0],[0.5,2],[1,1],[2,0],[3,1],[4,2],[5,1],[6,0],[7,0]],
    xiaobaicai: [[0,2],[1,1],[2,0],[3,-1],[4,0],[5,1],[6,0],[7,-1]],
    liuyang: [[0,0],[1,3],[2,2],[3,1],[4,-1],[5,-2],[6,-2],[7,0]],
    kangding: [[0,0],[1,2],[2,3],[3,2],[4,0],[5,1],[6,2],[7,1]],
    riverWater: [[0,0],[2,2],[3,2],[4,3],[5,2],[6,1],[7,0]],
    gada: [[0,0],[1,2],[2,1],[3,0],[4,-1],[5,0],[6,1],[7,0]],
    mujige: [[0,0],[2,0],[3,1],[4,2],[6,1],[7,0]],
    alamuhan: [[0,0],[0.5,2],[1,1],[2,3],[2.5,2],[3,1],[4,0],[5,2],[6,1],[7,0]],
    wangchunfeng: [[0,0],[1,1],[2,1],[3,2],[4,3],[5,2],[6,1],[7,0]],
    yuyehua: [[0,0],[1,1],[2,0],[3,1],[4,2],[5,1],[6,0],[7,-1]],
    diudiu: [[0,0],[0.5,1],[1,2],[1.5,1],[2,3],[3,2],[4,1],[5,0],[6,1],[7,0]],
    tianheihei: [[0,0],[1,1],[2,0],[3,2],[4,1],[5,0],[6,1],[7,0]],
    irish: [[0,0],[1,1],[2,2],[3,1],[4,0],[5,-1],[6,0],[7,1]],
    habanera: [[0,0],[1,2],[2,0],[3,2],[4,1],[5,3],[6,1],[7,2]],
    danny: [[0,4],[1,3],[2,2],[3,1],[4,0],[4.5,0],[5,-1],[6,-2],[7,-3]],
    greensleeves: [[0,0],[1,0],[2,-2],[3,-3],[4,-2],[5,-1],[6,0],[7,-1]],
    auldLang: [[0,0],[1,4],[2,2],[3,0],[4,2],[5,1],[6,0],[7,0]],
    amazingGrace: [[0,0],[1,3],[2,4],[3,2],[4,0],[5,-1],[6,0],[7,2]],
    ohSusanna: [[0,0],[0.5,1],[1,2],[2,1],[3,0],[4,2],[5,1],[6,0],[7,0]],
    campTown: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[3,1],[4,0],[5,2],[6,1],[7,0]],
    yankee: [[0,0],[0.5,1],[1,2],[1.5,1],[2,2],[3,3],[4,2],[5,1],[6,0],[7,0]],
    frereJacques: [[0,0],[1,2],[2,4],[3,0],[4,0],[5,2],[6,4],[7,0]],
    auClair: [[0,0],[1,1],[2,2],[3,2],[4,3],[5,2],[6,1],[7,0]],
    surLePont: [[0,0],[1,2],[2,4],[3,2],[4,1],[5,1],[6,0],[7,0]],
    marseillaise: [[0,0],[0.5,0],[1,0],[1.5,2],[2,2],[2.5,2],[3,0],[4,1],[5,2],[6,1],[7,0]],
    santaLucia: [[0,0],[1,2],[2,1],[3,2],[4,4],[5,2],[6,1],[7,0]],
    osoleMio: [[0,0],[1,3],[2,3],[3,2],[4,1],[5,2],[6,0],[7,0]],
    funiculi: [[0,0],[0.5,1],[1,2],[1.5,1],[2,0],[3,2],[4,1],[5,0],[6,1],[7,0]],
    tarantella: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[2.5,4],[3,-4],[3.5,-2],[4,-3],[5,-1],[6,-2],[7,0]],
    bellaCiao: [[0,0],[1,4],[2,1],[3,2],[4,3],[5,2],[6,1],[7,0]],
    kalinka: [[0,0],[0.5,0],[1,1],[2,0],[3,-1],[4,0],[5,1],[6,2],[7,0]],
    troika: [[0,0],[1,1],[2,0],[3,2],[4,1],[5,0],[6,-1],[7,0]],
    volga: [[0,2],[1,2],[2,0],[3,-1],[4,-2],[5,-1],[6,0],[7,-1]],
    korobeiniki: [[0,0],[1,4],[2,3],[3,4],[4,-4],[5,-3],[6,-2],[7,0]],
    czardas: [[0,0],[0.5,1],[1,2],[1.5,3],[2,2],[3,1],[4,-1],[4.5,-2],[5,-3],[6,-2],[7,-1]],
    laPaloma: [[0,0],[1,2],[2,2],[3,1],[4,0],[5,1],[6,0],[7,-1]],
    cumparsita: [[0,0],[1,2],[2,0],[3,-1],[4,0],[5,1],[6,2],[7,1]],
    asturias: [[0,0],[1,1],[2,0],[2.5,2],[3,1],[4,-1],[5,-2],[6,0],[7,-1]],
    malaguena: [[0,4],[1,3],[1.5,2],[2,1],[3,0],[4,0],[5,-1],[6,-2],[7,-3]],
    granada: [[0,0],[1,1],[2,2],[3,3],[4,2],[5,1],[6,0],[7,0]],
    havaNagila: [[0,0],[0.5,2],[1,2],[1.5,3],[2,2],[3,1],[4,-1],[4.5,-2],[5,-3],[6,-2],[7,-1]],
    lorelei: [[0,0],[1,2],[2,2],[3,1],[4,0],[5,-1],[6,0],[7,1]],
    stilleNacht: [[0,0],[1,2],[2,2],[3,2],[4,3],[5,2],[6,1],[7,0]],
    jingleBells: [[0,0],[1,0],[2,0],[3,0],[4,2],[4.5,0],[5,0],[6,0]],
    homeRange: [[0,0],[1,2],[2,4],[3,2],[4,1],[5,0],[6,1],[7,0]],
    redRiver: [[0,2],[1,2],[2,0],[3,-1],[4,0],[5,1],[6,0],[7,-1]],
    myBonnie: [[0,0],[1,0],[2,2],[3,1],[4,0],[5,1],[6,2],[7,0]],
    skyBoat: [[0,0],[1,1],[2,1],[3,3],[4,-3],[5,-1],[6,-2],[7,0]],
    scotlandBrave: [[0,0],[1,0],[2,1],[3,2],[4,3],[5,2],[6,1],[7,0]],
    irishWasherwoman: [[0,0],[0.5,1],[1,2],[1.5,0],[2,1],[2.5,2],[3,1],[4,0],[5,2],[6,1],[7,0]],
    swallowtail: [[0,0],[0.5,4],[1,1],[1.5,3],[2,2],[2.5,4],[3,-4],[4,-2],[5,-3],[6,-1],[7,-2]],
    planxty: [[0,2],[1,1],[2,1],[3,0],[4,0],[5,-1],[6,-2],[7,-2]],
    sanza: [[0,0],[0.5,0],[1,2],[1.5,0],[2,1],[2.5,1],[3,3],[4,0],[5,2],[6,1],[7,0]],
    mapleLeaf: [[0,0],[0.5,1],[1,2],[1.5,3],[2,2],[2.5,1],[3,-1],[4,-2],[4.5,-3],[5,-2],[6,-1],[7,0]],
    entertainer: [[0,0],[0.5,1],[1,2],[2,1],[2.5,2],[3,1],[4,-1],[4.5,-2],[5,-1],[6,-2],[7,-1]],
    easyWinners: [[0,0],[0.5,0],[1,1],[1.5,2],[2,1],[3,3],[4,2],[4.5,1],[5,0],[6,2],[7,0]],
    stride: [[0,0],[1,2],[2,1],[3,3],[4,2],[4.5,-2],[5,-3],[6,-1],[7,-2]],
    blues12: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[2.5,1],[3,-1],[4,-2],[4.5,-3],[5,-1],[6,-2],[7,0]],
    boogie: [[0,0],[0.5,2],[1,0],[1.5,2],[2,1],[2.5,3],[3,1],[3.5,-1],[4,-3],[4.5,-1],[5,-2],[6,0],[7,-2]],
    cakewalk: [[0,0],[0.5,1],[1,2],[1.5,0],[2,1],[3,2],[4,-2],[4.5,-1],[5,0],[6,-2],[7,-1]],
    ragStride: [[0,0],[0.5,2],[1,1],[1.5,2],[2,0],[2.5,1],[3,-1],[4,0],[4.5,-2],[5,-1],[6,-2],[7,0]],
    aveMariaGounod: [[0,0],[1,1],[2,2],[3,1],[4,0],[5,1],[6,2],[7,1]],
    nimrod: [[0,0],[2,1],[3,2],[4,1],[5,3],[6,2],[7,1]],
    pomp: [[0,0],[1,0],[1.5,2],[2,2],[3,1],[4,0],[5,2],[6,3],[7,2]],
    finlandia: [[0,0],[1,3],[2,1],[3,0],[4,-1],[5,0],[6,1],[7,0]],
    moldau: [[0,0],[1,3],[2,4],[3,3],[4,-3],[5,-4],[6,-2],[7,0]],
    lark: [[0,0],[0.5,0],[1,1],[1.5,3],[2,2],[2.5,4],[3,-4],[4,-2],[5,-3],[6,-1],[7,-2]],
    venus: [[0,0],[2,1],[4,2],[5,3],[6,2],[7,1]],
    jupiter: [[0,0],[1,-1],[2,1],[3,2],[4,3],[5,2],[6,1],[7,0]],
    chorale: [[0,2],[1,2],[2,1],[3,1],[4,0],[5,0],[6,1],[7,0]],
    amen: [[0,2],[1,1],[2,2],[3,1],[4,0],[5,-1],[6,0],[7,0]],
    gloria: [[0,0],[0.5,1],[1,2],[1.5,3],[2,4],[3,-4],[4,-3],[5,-2],[6,-1],[7,0]],
    teDeum: [[0,0],[1,3],[2,2],[3,1],[4,3],[5,2],[6,1],[7,0]],
    weddingWagner: [[0,0],[1,0],[2,2],[3,2],[4,1],[5,1],[6,0],[7,0]],
    requiemFaure: [[0,2],[1,2],[2,2],[3,3],[4,2],[5,1],[6,0],[7,0]],
    inParadisum: [[0,0],[1,4],[2,3],[3,2],[4,-2],[5,-3],[6,-2],[7,0]],
    organToccata: [[0,0],[0.5,0],[1,1],[1.5,1],[2,2],[2.5,2],[3,-2],[4,-2],[5,-1],[6,-1],[7,0]],
    lux: [[0,0],[2,2],[3,3],[4,2],[6,0],[7,0]],
    minuetBach: [[0,0],[1,0],[2,4],[3,2],[4,-2],[5,-4],[6,-2],[7,0]],
    k545: [[0,0],[1,2],[2,4],[3,2],[4,0],[5,1],[6,0],[7,0]],
    turkishMarch: [[0,0],[0.5,1],[1,2],[2,4],[3,2],[4,-2],[5,-4],[6,-2],[7,-1]],
    lullabyBrahms: [[0,0],[1,0],[2,2],[3,1],[4,0],[5,2],[6,1],[7,0]],
    melancolie: [[0,2],[1,2],[2,0],[3,1],[4,2],[5,1],[6,0],[7,-1]],
    nocturne: [[0,0],[2,1],[3,2],[4,1],[5,0],[6,2],[7,1]],
    waltzFlowers: [[0,0],[1,2],[2,1],[3,0],[4,0],[5,-1],[6,-2],[7,0]],
    brandenburg: [[0,0],[0.5,1],[1,2],[1.5,3],[2,4],[2.5,3],[3,2],[4,4],[5,3],[6,2],[7,1]],
    airG: [[0,4],[1,3],[2,2],[3,3],[4,1],[5,0],[6,1],[7,0]],
    largoHandel: [[0,0],[1,0],[2,1],[3,2],[4,1],[5,0],[6,1],[7,0]],
    littlePrelude: [[0,0],[0.5,1],[1,2],[1.5,1],[2,3],[2.5,2],[3,1],[4,2],[5,1],[6,0],[7,0]],
    handelSarabande: [[0,0],[1,2],[2,3],[3,2],[4,1],[5,2],[6,1],[7,0]],
    gigueSuite: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[3,1],[4,0],[5,2],[6,1],[7,0]],
    k331: [[0,0],[1,2],[2,3],[3,2],[4,1],[5,0],[6,1],[7,0]],
    springSonata: [[0,2],[1,1],[2,2],[3,3],[4,2],[5,1],[6,2],[7,1]],
    haydnSerenade: [[0,0],[1,2],[2,3],[3,2],[4,0],[5,1],[6,2],[7,0]],
    aveVerum: [[0,0],[1,1],[2,2],[3,1],[4,0],[5,-1],[6,0],[7,0]],
    requiemMozart: [[0,0],[1,1],[2,3],[3,2],[4,1],[5,0],[6,0],[7,1]],
    clementi: [[0,0],[0.5,1],[1,2],[2,3],[3,2],[4,1],[5,2],[6,1],[7,0]],
    beethovenMinuet: [[0,0],[1,2],[2,1],[3,2],[4,3],[5,2],[6,1],[7,2]],
    gluckMelody: [[0,2],[1,2],[2,1],[3,0],[4,2],[5,2],[6,1],[7,0]],
    laCampanella: [[0,4],[1,4],[2,2],[3,2],[4,4],[5,3],[6,1],[7,0]],
    vocalise: [[0,2],[1,2],[2,1],[3,0],[4,-1],[5,0],[6,1],[7,0]],
    ogrande: [[0,2],[1,1],[2,2],[3,3],[4,2],[5,4],[6,3],[7,2]],
    liebestod: [[0,0],[1,2],[2,3],[3,2],[4,4],[5,3],[6,2],[7,1]],
    tornaSurriento: [[0,0],[1,2],[2,1],[3,3],[4,2],[5,1],[6,0],[7,1]],
    ketzer: [[0,0],[0.5,0],[1,2],[1.5,2],[2,1],[3,0],[4,2],[5,1],[6,0],[7,0]],
    offenbach: [[0,0],[1,1],[2,0],[3,1],[4,2],[5,1],[6,2],[7,0]],
    sousa: [[0,0],[0.5,2],[1,1],[2,0],[3,2],[4,1],[5,0],[6,1],[7,0]],
    tannhauser: [[0,0],[1,1],[2,2],[3,1],[4,3],[5,2],[6,1],[7,0]],
    anitraDance: [[0,2],[0.5,3],[1,2],[1.5,4],[2,3],[3,2],[4,1],[5,2],[6,0],[7,0]],
    faune: [[0,3],[1,2],[2,3],[3,1],[4,2],[5,0],[6,1],[7,0]],
    desir: [[0,0],[1,2],[2,1],[3,3],[4,2],[5,4],[6,3],[7,2]],
    butterfly: [[0,0],[1,2],[2,4],[3,2],[4,3],[5,1],[6,2],[7,0]],
    fisherSong: [[0,2],[1,1],[2,2],[3,0],[4,2],[5,1],[6,0],[7,0]],
    bubugao: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[3,4],[4,2],[5,1],[6,2],[7,0]],
    xiyangyang: [[0,0],[1,2],[2,3],[3,2],[4,1],[5,3],[6,2],[7,0]],
    yaoDance: [[0,0],[1,1],[2,3],[3,2],[4,1],[5,2],[6,1],[7,0]],
    xiangjiang: [[0,0],[1,2],[2,1],[3,3],[4,2],[5,4],[6,3],[7,1]],
    mumin: [[0,0],[1,2],[2,4],[3,2],[4,1],[5,2],[6,0],[7,0]],
    typhoon: [[0,0],[0.5,1],[1,2],[1.5,1],[2,3],[2.5,4],[3,3],[4,2],[5,1],[6,2],[7,0]],
    generalOrder: [[0,0],[1,0],[2,1],[3,2],[4,1],[5,0],[6,-1],[7,0]],
    satoNoAki: [[0,2],[1,1],[2,2],[3,3],[4,2],[5,1],[6,2],[7,0]],
    nanatsuNoKo: [[0,0],[1,2],[2,1],[3,2],[4,3],[5,2],[6,1],[7,0]],
    katyusha: [[0,0],[1,2],[2,1],[3,2],[4,3],[5,2],[6,1],[7,2]],
    laCucaracha: [[0,0],[0.5,1],[1,2],[1.5,1],[2,3],[2.5,2],[3,1],[4,0],[5,1],[6,0],[7,0]],
    grenadier: [[0,0],[1,1],[2,0],[3,2],[4,1],[5,0],[6,1],[7,0]],
    sakuraSakura: [[0,0],[1,1],[2,0],[3,2],[4,1],[5,2],[6,1],[7,0]],
    tiritomba: [[0,0],[0.5,2],[1,1],[1.5,3],[2,2],[3,1],[4,2],[5,0],[6,1],[7,0]],
    erdbeer: [[0,2],[1,2],[2,1],[3,0],[4,2],[5,3],[6,2],[7,1]],
    pineappleRag: [[0,0],[0.5,1],[1,2],[1.5,3],[2,2],[3,1],[4,2],[5,3],[6,1],[7,0]],
    swipesy: [[0,0],[0.5,2],[1,1],[2,0],[2.5,2],[3,1],[4,3],[5,2],[6,1],[7,0]],
    gregorian: [[0,0],[2,0],[3,1],[4,0],[5,-1],[6,0],[7,0]],
    adoroTe: [[0,2],[1,2],[2,1],[3,1],[4,0],[5,0],[6,1],[7,0]],
    sanctus: [[0,0],[1,2],[2,2],[3,3],[4,2],[5,2],[6,1],[7,0]],
    real_albeniz_0: [[0,0],[1,4],[2,5],[3,-5],[4,4],[5,3],[6,-3],[7,1]],
    real_albeniz_1: [[0,0],[0.5,2],[1,2],[1.5,3],[2,-5],[2.5,2],[3,3],[3.5,2],[4,2],[4.5,-2]],
    real_albeniz_2: [[0,0],[0.5,2],[1,3],[1.5,2],[2,2],[2.5,-2]],
    real_albeniz_3: [[0,0],[1,0],[2,0],[3,0],[4,0],[5,0],[6,0],[7,0]],
    real_albeniz_4: [[0,0],[0.5,0],[0.75,0],[1,0],[2,0],[3,0],[4,0],[5,0],[6,0],[7,0]],
    real_albeniz_5: [[0,0],[0.5,0],[1.5,0],[2,0],[2.5,0],[3.5,0],[4,0],[4.5,0],[5.5,0],[6,4]],
    real_albeniz_6: [[0,0],[0.5,0],[1.5,0],[2,-1],[2.5,1],[3,1],[3.5,-1],[4,3],[5,-5],[6,5]],
    real_albeniz_7: [[0,0],[0.5,0],[1.5,0],[2,0],[2.5,0],[3.5,0],[4,0],[4.5,0],[5.5,0],[6,0]],
    real_albeniz_8: [[0,0],[1.5,-4],[2.5,-1],[2.75,-5],[3,1],[4,1],[4.25,-2],[5,2],[5.25,1],[5.5,-2]],
    real_albeniz_9: [[0,0],[1,1],[1.25,-2],[2,2],[2.25,1],[2.5,-2]],
    real_bach_10: [[0,0],[0.5,-1],[1,-1],[2,-1],[2.5,-1],[2.75,0],[3,1],[3.25,-1],[3.5,-1],[3.75,0]],
    real_bach_11: [[0,0],[0.5,1],[1,-3],[1.25,1],[1.5,1],[1.75,1],[2,1],[2.25,1],[2.5,1],[3,1]],
    real_bach_12: [[0,0],[0.5,-1],[0.75,1],[1,1],[1.5,-5],[2,1],[2.25,1],[3,-1],[3.5,-1],[3.75,-1]],
    real_bach_13: [[0,0],[0.5,1],[0.75,1],[1.5,-1],[2,-1],[2.25,-1]],
    real_bach_14: [[0,0],[0.5,1],[1,1],[1.5,1],[2,0],[2.5,1],[3,1],[3.5,-5],[4.5,-1],[5.5,-1]],
    real_bach_15: [[0,0],[0.5,1],[1,1],[1.5,-5],[2.5,-1],[3.5,-1]],
    real_beethoven_16: [[0,0],[0.5,-2],[1,-2],[1.5,0],[1.75,-1],[2,-2],[2.5,-2],[2.75,-2],[3,0],[3.5,-1]],
    real_beethoven_17: [[0,0],[1,-2],[1.5,0],[1.75,-1],[2,-1],[2.25,-1],[2.5,1],[2.75,-1],[3,-1],[3.25,-1]],
    real_beethoven_18: [[0,0],[1.5,0],[2,-2],[2.5,-2],[3,2],[4.5,0],[5,-2],[5.5,-2],[6,2],[7.5,0]],
    real_beethoven_19: [[0,0],[1,0],[2,-1],[3,3],[4,-1],[5,0],[6,-2],[7,-4],[7.5,1]],
    real_beethoven_20: [[0,0],[0.25,0],[1,-2],[2,1],[2.5,-1],[3.5,1],[4,-1],[5,4],[5.5,0],[7,-4]],
    real_beethoven_21: [[0,0],[1,1],[1.5,-1],[2.5,4],[3,0],[4.5,-4],[6,2],[6.5,2],[7,3],[7.5,2]],
    real_beethoven_22: [[0,0],[0.25,1],[0.5,0],[0.75,-1],[1,0],[2.5,-1],[4,-3],[4.5,3],[5,2],[5.5,5]],
    real_beethoven_23: [[0,0],[1.5,-1],[3,-3],[3.5,3],[4,2],[4.5,5]],
    real_beethoven_24: [[0,0],[1.5,0],[2,-1],[3,-2],[3.25,0],[4,-1],[5,-1],[6,-1],[7,-4]],
    real_beethoven_25: [[0,0],[0.5,1],[1.5,-3],[2,-5],[2.5,3],[3.5,0],[4.5,0],[5.5,0],[6.5,0],[7.5,0]],
    real_beethoven_26: [[0,0],[1,0],[2,0],[3,0],[4,0],[5,0],[5.5,0],[6,0],[6.5,0],[7,0]],
    real_beethoven_27: [[0,0],[1,-1],[2,3],[3.5,-1],[4,-1],[4.5,2],[5,3],[5.5,1],[6,-4],[7.5,0]],
    real_beethoven_28: [[0,0],[0.5,0],[1,3],[2.5,-3],[3,3],[3.5,-3],[4,0],[4.5,-1],[6,0],[6.5,0]],
    real_beethoven_29: [[0,0],[0.5,1],[1,2],[1.25,-1],[1.5,-1],[2,1],[2.5,1],[3,1],[4,0],[5,0]],
    real_beethoven_30: [[0,0],[1,0],[1.5,1],[2,1],[3,0],[3.5,1],[4,-2],[5,0],[5.5,1],[6,-2]],
    real_beethoven_31: [[0,0],[0.5,1],[1,1],[2,0],[2.5,1],[3,-2],[4,0],[4.5,1],[5,-2],[6,6]],
    real_beethoven_32: [[0,0],[0.5,-1],[1,1],[1.5,2],[2,-1],[2.5,-1],[3,-1],[3.5,-1],[4.5,0],[5.5,0]],
    real_beethoven_33: [[0,0],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,1],[1.75,-1],[2,-1],[2.25,1]],
    real_beethoven_34: [[0,0],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,1],[1.75,-1],[2,1],[2.25,-1]],
    real_burgmueller_35: [[0,0],[1,0],[2,0],[3,-1],[4,-1],[5,1],[6,3],[7,-2]],
    real_burgmueller_36: [[0,0],[1,1],[2,3],[3,-2],[4,-1],[5,-1],[6,2],[7,-1]],
    real_burgmueller_37: [[0,0],[1,-1],[2,2],[3,-1],[4,-1],[5,1],[6,1],[7,0]],
    real_burgmueller_38: [[0,0],[1,1],[2,1],[3,0],[4,0],[5,0],[6,1],[7,-3]],
    real_burgmueller_39: [[0,0],[0.5,-1],[0.75,-2],[1,0],[1.25,-1],[1.5,1],[3,-1],[4.5,1],[6,-1],[7.5,1]],
    real_burgmueller_40: [[0,0],[0.5,1],[2,-1],[3.5,1],[5,-1],[6.5,1]],
    real_burgmueller_41: [[0,0],[1.5,1],[3,-2],[4.5,-3],[6,-2],[7.5,2]],
    real_chopin_42: [[0,0],[0.5,0],[1,0],[2,0],[2.5,0],[3,0],[4,0],[4.5,0],[5,0],[6,4]],
    real_chopin_43: [[0,0],[1.5,-2],[3,-2],[4.5,-4],[6,0],[6.5,0],[7,0],[7.5,0]],
    real_chopin_44: [[0,0],[1,-5],[1.5,3],[2,1],[2.5,1],[3,1],[4,1],[5.5,0],[6,0],[7,1]],
    real_chopin_45: [[0,0],[1,-4],[1.5,0],[2,0],[3,5],[4,0],[5,-1],[6,-1],[7,-3],[7.5,0]],
    real_chopin_46: [[0,0],[1,-2],[1.5,-6],[2,5],[2.5,-1],[3.5,-1],[4,-1],[4.5,-1],[5.5,-1],[6,0]],
    real_chopin_47: [[0,0],[0.5,3],[1.5,1],[2.5,4],[4,-2],[4.5,6],[5,-1],[5.5,-1],[6.5,-1],[7,-1]],
    real_chopin_48: [[0,0],[1,-1],[1.5,-6],[2,5],[2.5,-1],[3,-1],[4,-1],[4.5,-3],[5.5,-3],[6,2]],
    real_chopin_49: [[0,0],[1.5,-3],[2,0],[3,2],[3.5,5],[4,-2],[4.5,-3],[5,-4],[5.5,-3],[6,5]],
    real_chopin_50: [[0,0],[1.5,2],[1.75,-1],[2,-1],[3.5,-3],[4,1],[5,0],[6,0],[6.25,0]],
    real_chopin_51: [[0,0],[0.5,1],[1.5,0],[2.5,0],[2.75,0]],
    real_chopin_52: [[0,0],[0.5,2],[1,-6],[1.5,2],[2,2],[2.5,-1],[3,-4],[3.5,1],[5,-5],[6.5,1]],
    real_chopin_53: [[0,0],[1.5,3],[2,-3],[2.5,-1],[3,1],[4,0],[5.5,3],[6,-3],[6.5,-1],[7,1]],
    real_chopin_54: [[0,0],[0.5,3],[0.75,2],[1.5,-1],[2.5,1],[2.75,-2],[4,-3],[4.5,-2],[5,-1],[5.5,-1]],
    real_chopin_55: [[0,0],[0.5,-2],[2,-3],[2.5,-2],[3,-1],[3.5,-1]],
    real_chopin_56: [[0,0],[1,-4],[2,0],[3,1]],
    real_chopin_57: [[0,0],[1,0],[2,0],[2.25,0],[3,1],[4,0],[5,1],[6,0],[6.25,0],[7,0]],
    real_chopin_58: [[0,0],[1,0],[2,1],[3,0],[3.25,0],[4,0],[5,1],[6,0],[7,0],[7.25,0]],
    real_chopin_59: [[0,0],[1,0],[2,1],[3,0],[4,0],[4.25,0],[5,-1],[6,0],[6.25,0],[7,0]],
    real_chopin_60: [[0,0],[1,0],[2,0],[2.25,0],[3,0],[4,0],[4.25,1],[5,1],[6,1],[7,0]],
    real_chopin_61: [[0,0],[0.5,-5],[1,-2],[1.5,2],[3,-2],[3.5,2],[5,-2],[5.5,6],[7,-3],[7.5,3]],
    real_chopin_62: [[0,0],[0.5,2],[2,-2],[2.5,6],[4,-3],[4.5,3],[6,-3],[6.5,4]],
    real_chopin_63: [[0,0],[1.5,-3],[2,3],[3.5,-3],[4,4],[5.5,-1],[6,-2],[6.5,-2],[7,-2],[7.5,-3]],
    real_chopin_64: [[0,0],[1,0],[2,0],[3,0],[4,0],[5,1],[6,-1],[7,0]],
    real_chopin_65: [[0,0],[1,1],[2,-1],[3,0],[4,0],[5,0],[6,0],[7,1]],
    real_chopin_66: [[0,0],[1,0],[2,0],[3,1],[4,-1],[5,4],[6,-1],[7,0]],
    real_chopin_67: [[0,0],[1,4],[2,-1],[3,0],[4,0],[5,0],[6,0],[7,0]],
    real_chopin_68: [[0,0],[0.5,6],[1,-2],[1.25,-2],[1.5,-1],[1.75,-2],[2,2],[2.5,-1],[2.75,-1],[3,0]],
    real_chopin_69: [[0,0],[0.5,-2],[0.75,2],[1,-1],[1.5,-1],[2,0]],
    real_chopin_70: [[0,0],[1,-4],[1.25,2],[2,2],[3,-4],[3.25,2],[4,2],[5,-4],[5.25,2],[6,-2]],
    real_chopin_71: [[0,0],[1,0],[2,2],[3,-1],[4,0],[5,3],[6,-4],[7,0]],
    real_chopin_72: [[0,0],[1.5,3],[2.5,-4],[3.5,0],[4.5,2],[5,-1],[6,0]],
    real_chopin_73: [[0,0],[1,0],[2,-4],[3,1],[4,1]],
    real_chopin_74: [[0,0],[1,0],[2,-4],[3,1],[4,2],[5,-1]],
    real_chopin_75: [[0,0],[1,1],[2,-2],[3,5],[4,-1],[5,-1],[6,-1],[7,-2]],
    real_chopin_76: [[0,0],[0.5,6],[1.5,-3],[2.5,1],[3,-1],[3.5,-2],[4.5,0],[5.5,2],[6.5,0],[7.5,2]],
    real_chopin_77: [[0,0],[0.5,-2],[1.5,0],[2.5,2],[3.5,0],[4.5,2],[5.5,-1],[6.5,-3],[7.5,2]],
    real_chopin_78: [[0,0],[1,2],[2,-1],[3.5,-3],[4,2],[4.5,-2],[5.5,-1],[6,0],[7,1]],
    real_chopin_79: [[0,0],[0.5,-2],[1.5,-1],[2,0],[3,1],[4,0],[5,3],[6,-1],[6.5,-2],[7.5,-1]],
    real_christmas_80: [[0,0],[1.5,-6],[3,6],[4.5,-5],[6,5],[7.5,-5]],
    real_christmas_81: [[0,0],[1.5,-3],[3,3],[4.5,-3],[6,6],[7,0],[7.5,-2]],
    real_christmas_82: [[0,0],[1.5,1],[2.5,0],[3,-3],[3.25,0],[4.5,1],[5.5,0],[6,2],[7,-2],[7.5,0]],
    real_christmas_83: [[0,0],[1.5,1],[2.5,0],[3,2],[4,-2],[4.5,0],[6,-3],[7.5,3]],
    real_clementi_84: [[0,0],[1,-1],[2,-2],[3,-1],[4.5,1],[6,-2],[7,-2]],
    real_clementi_85: [[0,0],[1,0],[2,0],[3,-6],[3.5,3],[4,2],[4.5,2],[5,-1],[6,-2],[7,-2]],
    real_clementi_86: [[0,0],[0.5,2],[1,2],[1.5,-1],[2.5,-2],[3.5,-2],[4.5,1],[5.5,1],[6.5,-2],[7.5,-1]],
    real_clementi_87: [[0,0],[1,-2],[2,1],[3,1],[4,-2],[5,-1],[6,-2],[7,1]],
    real_clementi_88: [[0,0],[1.5,3],[3,4],[4.5,3]],
    real_clementi_89: [[0,0],[1,6],[1.5,-3],[2.5,-1],[3,4],[3.5,-3],[4.5,-1],[5,0],[5.5,-2],[6,3]],
    real_clementi_90: [[0,0],[1,-2],[2,3],[3,-2],[4,3],[5,-2],[5.5,0],[6,2]],
    real_clementi_91: [[0,0],[1,2],[1.5,-3],[2.5,3],[3,-1],[4,-1],[4.5,-1],[6,1],[7,3],[7.5,-1]],
    real_clementi_92: [[0,0],[0.5,4],[1.5,-4],[2,0],[2.5,2],[3.5,-2],[4,0],[4.5,3],[5.5,0],[6.5,0]],
    real_clementi_93: [[0,0],[0.5,-1],[1.5,-4],[2,0],[2.5,0],[3.5,-2],[4,0],[4.5,-1],[5.5,5],[6.5,0]],
    real_clementi_94: [[0,0],[1.5,-1],[2,1],[3.5,1],[4,1],[5.5,-1],[6,-1]],
    real_clementi_95: [[0,0],[1.5,1],[2,-1],[3.5,-1],[4,-1],[5.5,1],[6,1]],
    real_clementi_96: [[0,0],[1.5,-3],[2,3],[2.25,2],[2.5,-2],[3,2],[3.25,2],[3.5,-2],[4,2],[4.25,3]],
    real_clementi_97: [[0,0],[1,-3],[2,-2],[3,0],[4,0],[5,2],[6,0],[7,-3]],
    real_clementi_98: [[0,0],[0.5,-1],[0.75,1],[1,0],[2,0],[3,-2],[4,-1],[5,6],[6,-2],[7,-1]],
    real_clementi_99: [[0,0],[1,-2],[2,-1],[3,6],[4,-2],[5,-1],[6,-3],[7,-1]],
    real_clementi_100: [[0,0],[0.5,3],[0.75,2],[1.5,0],[1.75,-1],[2,-1],[2.25,1],[2.5,-1],[3.5,-3],[5,3]],
    real_clementi_101: [[0,0],[0.25,-1],[0.5,1],[0.75,-1],[2,-3],[3.5,3]],
    real_clementi_102: [[0,0],[0.5,-1],[1,0],[1.5,-3],[2,0],[2.5,-2],[3.5,4],[4.5,1],[5.5,-1],[6.5,1]],
    real_clementi_103: [[0,0],[0.5,-2],[1.5,4],[2.5,1],[3.5,-1],[4.5,1]],
    real_clementi_104: [[0,0],[0.5,-1],[1.5,5],[2.5,0],[3.5,-1],[4,-1],[4.5,-1],[5.5,0],[6.5,3],[7.5,-5]],
    real_clementi_105: [[0,0],[1,1],[1.5,1],[2,1],[3,0],[4,-1],[5,0],[6,-1],[7,3]],
    real_debussy_106: [[0,0],[1,-1],[2,-1],[3,-1],[4,-2],[5,0],[6,3],[7,-1]],
    real_debussy_107: [[0,0],[1,0],[2,0],[3,0],[4,2],[5,-2],[6,-2],[7,-2]],
    real_debussy_108: [[0,0],[1,-2],[2,-2],[3,-2],[4,4],[5,0],[6,0],[7,0]],
    real_debussy_109: [[0,0],[1,2],[2,0],[3,-3],[4,0],[5,1]],
    real_debussy_110: [[0,0],[1,1],[2,0],[3,-2],[4,0],[5,1]],
    real_debussy_111: [[0,0],[0.5,-2],[1,1],[1.5,1],[2,1],[2.5,-4],[3,1],[3.5,1],[4,1],[4.5,0]],
    real_debussy_112: [[0,0],[0.5,-1],[1,-2],[1.5,0],[2,0],[2.5,0],[3,0],[3.5,0],[4,0],[4.5,0]],
    real_grieg_113: [[0,0],[0.5,1],[0.75,1],[2,1],[3,1],[3.25,1],[3.5,0],[4,-1]],
    real_haydn_114: [[0,0],[0.5,2],[1,1],[2,1],[2.5,1],[3.5,0],[4,0],[5,-1],[5.5,-1],[6,-1]],
    real_haydn_115: [[0,0],[1,4],[1.5,0],[2.5,0],[3,0],[4,2],[4.5,0],[5.5,1],[6,0],[7,1]],
    real_haydn_116: [[0,0],[0.5,1],[1,0],[2.5,1],[3.5,0],[4,0],[5,0],[5.5,0],[6.5,2],[7,0]],
    real_haydn_117: [[0,0],[0.5,-4],[1,-1],[1.5,0],[2,0],[2.5,0],[3,0],[4,3],[4.25,1],[4.5,1]],
    real_haydn_118: [[0,0],[1.5,-1],[2,2],[3.5,-1],[4,2],[5.5,-1],[6,3],[7.5,-1]],
    real_haydn_119: [[0,0],[1.5,-1],[2,3],[3.5,-1],[4,4],[5.5,-1],[6.5,-1],[7.5,-1]],
    real_haydn_120: [[0,0],[1,-1],[1.25,5],[2,-5],[3,-1],[4,2],[4.25,2],[5,-1],[6,-2],[6.25,4]],
    real_haydn_121: [[0,0],[0.5,0],[1,-2],[1.5,-3],[1.75,2],[2,2],[2.25,3],[2.5,-3],[2.75,-2]],
    real_haydn_122: [[0,0],[1.5,1],[2.5,0],[3.5,-4],[4.5,-1],[5.5,0],[6.5,-2],[7.5,3]],
    real_haydn_123: [[0,0],[1,2],[1.25,2],[2,0],[3,0],[4,2],[4.25,1],[5,-3],[6,0],[7,0]],
    real_haydn_124: [[0,0],[1,2],[1.25,1],[2,-3],[3,0],[4,0],[5,-2],[6,-2],[6.25,-1],[7,0]],
    real_haydn_125: [[0,0],[1,0],[2,-2],[3,-2],[3.25,-1],[4,0],[5,1],[6,0],[7,1]],
    real_haydn_126: [[0,0],[1,0],[2,0],[2.25,-1],[3,0],[4,1],[4.25,-2],[5,0],[6,1],[7,0]],
    real_haydn_127: [[0,0],[1,-1],[1.25,1],[2,-1],[2.25,1],[3,0],[3.25,1],[4,0],[5,1],[6,-1]],
    real_haydn_128: [[0,0],[1,1],[1.5,-1],[1.75,1],[2,1],[2.5,-1],[2.75,-1],[3,-1],[4,-1],[5,-1]],
    real_haydn_129: [[0,0],[0.25,-1],[1,-1],[2,0],[3,0],[4,3],[4.5,-2],[5,3],[6,0],[7,0]],
    real_haydn_130: [[0,0],[1,3],[1.5,-2],[2,3],[3,0],[4,0],[5,-1],[5.5,-2],[6,-1]],
    real_haydn_131: [[0,0],[1,0],[2,1],[3,0],[3.25,0],[4,3],[5,-4],[6,0],[6.25,0],[7,3]],
    real_haydn_132: [[0,0],[1,3],[2,-4],[3,0],[3.25,0],[4,3],[5,-5],[6,0],[6.25,0],[7,0]],
    real_haydn_133: [[0,0],[1,3],[2,-5],[3,0],[3.25,0],[4,0],[5,1],[6,1],[7,0]],
    real_haydn_134: [[0,0],[1,0],[2,1],[3,1],[4,0],[5,1],[6,1],[6.25,-2],[7,0]],
    real_haydn_135: [[0,0],[1,-1],[1.5,4],[2,0],[3,-1],[3.5,2],[4,-4],[5,-1],[5.5,4],[6,0]],
    real_haydn_136: [[0,0],[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,-1],[2.25,-1]],
    real_haydn_137: [[0,0],[1,-5],[2,2],[2.25,-1],[3,-2],[4,0],[5,2],[5.25,-1],[6,-2],[7,-2]],
    real_haydn_138: [[0,0],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1],[2.5,-5],[3.5,-1],[4.5,-1]],
    real_haydn_139: [[0,0],[0.5,0],[1,-2],[1.5,0],[2,0],[2.5,0],[3.5,-1],[4.5,-1],[5.5,1]],
    real_haydn_140: [[0,0],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,1],[1.5,-1],[1.75,-1],[2,1],[2.25,-1]],
    real_haydn_141: [[0,0],[0.5,-5],[1.5,-1],[1.75,1],[2,-1],[2.25,1],[2.5,-1],[2.75,-1],[3,1],[3.25,1]],
    real_haydn_142: [[0,0],[1,0],[1.5,-1],[1.75,-1],[2,-1],[2.25,2],[2.5,-1],[2.75,-1],[3,-1],[3.25,1]],
    real_haydn_143: [[0,0],[1,2],[1.25,-1],[2,2],[2.25,-1],[3,5],[4,0],[5,-3],[6,-1]],
    real_haydn_144: [[0,0],[0.5,-1],[1,-1],[1.5,1],[2,-2],[2.5,-1],[2.75,1],[3,-1],[3.25,-1],[3.5,1]],
    real_haydn_145: [[0,0],[0.5,-5],[1.5,-2],[2.5,0],[3,3],[3.5,-1],[4,-2],[4.5,-1],[5,0],[5.5,-1]],
    real_haydn_146: [[0,0],[0.5,-4],[1.5,-1],[1.75,1],[2,-1],[2.25,1],[2.5,-1],[2.75,1],[3,-1],[3.25,1]],
    real_liszt_147: [[0,0],[0.5,0],[0.75,0],[1,0],[1.5,0],[1.75,0],[2,0],[2.5,0],[2.75,0],[3,0]],
    real_liszt_148: [[0,0],[1,1],[2,1],[3,-2]],
    real_liszt_149: [[0,0],[1,-1],[2,0],[3,-1],[4,-1],[5,-1]],
    real_liszt_150: [[0,0],[1,1],[2,1],[3,1],[4,1],[5,1],[6,0],[7,5]],
    real_liszt_151: [[0,0],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,-1],[2.25,1]],
    real_liszt_152: [[0,0],[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,-1],[2.25,1]],
    real_liszt_153: [[0,0],[0.5,0],[0.75,0],[1,0],[1.25,0],[1.5,0],[1.75,-1],[2,-1],[2.25,1],[2.5,0]],
    real_liszt_154: [[0,0],[0.25,1],[0.5,0],[0.75,0],[1,0],[1.25,0],[1.5,0],[1.75,0],[2,0]],
    real_mendelssohn_155: [[0,0],[1,-1],[2,-1],[3,-1],[4,5],[5,-4]],
    real_mendelssohn_156: [[0,0],[1,0],[2,1],[3,1],[4,2],[5,-1],[6,-1],[6.25,0]],
    real_mozart_157: [[0,0],[1,-3],[2,5],[2.5,0],[3,0],[3.25,0],[3.5,-1],[4,-2],[5,-2],[6,4]],
    real_mozart_158: [[0,0],[0.5,-2],[1,1],[2,0],[3,4],[4,-2],[4.5,-1],[5,-1],[6,0],[7,4]],
    real_mozart_159: [[0,0],[0.5,2],[0.75,2],[1,0],[1.25,-4],[1.5,2],[1.75,2],[2,0],[2.25,0],[3,-4]],
    real_mozart_160: [[0,0],[0.5,2],[0.75,2],[1,0],[1.25,0],[2,-4]],
    real_mozart_161: [[0,0],[0.5,0],[1,0],[2.5,-2],[4,-1],[4.5,1],[5,-1],[5.5,-1]],
    real_mozart_162: [[0,0],[0.5,-1],[1.5,1],[2,-1],[2.25,-1],[3.5,1],[5,-1],[5.5,1],[6,-1],[6.5,-1]],
    real_mozart_163: [[0,0],[1.5,1],[3,-1],[3.5,1],[4,-1],[4.5,-1]],
    real_mozart_164: [[0,0],[1,-2],[1.5,1],[2.5,1],[3,-2],[4,-2],[4.5,1],[5.5,1],[6,-2],[6.5,-1]],
    real_mozart_165: [[0,0],[0.5,-1],[2,2],[2.5,0],[3,0],[3.5,0],[5,-1],[5.5,2],[6,-4],[6.5,1]],
    real_mozart_166: [[0,0],[0.5,0],[2,-1],[2.5,2],[3,-4],[3.5,1],[5,4],[5.5,0],[6,0],[6.5,0]],
    real_mozart_167: [[0,0],[0.5,-1],[2,0],[2.5,0],[3,0],[3.5,0],[5,-1],[5.5,2],[6,-4],[6.5,1]],
    real_mozart_168: [[0,0],[0.5,3],[0.75,2],[1,-1],[1.5,0],[2.5,-1],[3.5,5],[4.5,-6],[5.5,1]],
    real_mozart_169: [[0,0],[1,-1],[2,5],[3,-6],[4,1]],
    real_mozart_170: [[0,0],[0.5,1],[1.5,0],[2,-2],[3,1],[3.5,1],[4.5,0],[5,0],[6,-1],[6.5,-1]],
    real_mozart_171: [[0,0],[0.5,3],[0.75,-3],[1,-2],[1.25,2],[1.5,-2],[1.75,0],[2,-1],[2.25,0],[3,-1]],
    real_mozart_172: [[0,0],[0.5,-2],[0.75,0],[1,-1],[1.25,0],[2,-1]],
    real_mozart_173: [[0,0],[0.5,-1],[2,-2],[2.5,-1],[3,5],[3.5,-1],[5,-2],[5.5,-1],[6,4],[6.5,0]],
    real_mozart_174: [[0,0],[1,2],[1.25,-1],[2,-1]],
    real_mozart_175: [[0,0],[1,0],[2,4],[3,-4],[4,4],[4.5,-1],[5,-2],[5.5,0],[6,-1],[7,0]],
    real_mozart_176: [[0,0],[0.5,-2],[1,1],[2,-2],[3,1],[4,-2],[5,-1],[6,2],[6.5,-2],[7,5]],
    real_mozart_177: [[0,0],[0.5,0],[1,-2],[1.5,0],[2.5,1],[3.5,-3],[4.5,-1],[5.5,-1],[6,-2],[6.5,5]],
    real_mozart_178: [[0,0],[0.5,-1],[2,2],[2.5,-2],[4,2],[4.5,-2],[6,2],[6.5,-2],[7,2],[7.5,-2]],
    real_mozart_179: [[0,0],[0.5,-2],[2,2],[2.5,-2],[3,2],[3.5,-2],[4,2],[4.5,-2],[5.5,0],[6.5,0]],
    real_mozart_180: [[0,0],[0.5,0],[0.75,0],[1,-1],[1.25,1],[1.5,0],[2,-4],[3,1],[3.5,0],[4,-1]],
    real_mozart_181: [[0,0],[0.5,-1],[1,-1],[1.5,-1],[2,0],[2.5,-1],[3,0],[4,0],[5,0],[6,0]],
    real_mozart_182: [[0,0],[0.5,-2],[2,0],[2.5,-1],[3,-1],[3.5,-1],[4,5],[5,-2],[5.25,2]],
    real_mozart_183: [[0,0],[1,-2],[2,0],[3,-1],[4,-1],[5,-2],[6,0],[7,-1],[7.5,0]],
    real_mozart_184: [[0,0],[1,-2],[2,0],[3,-1],[3.5,0],[4,-1],[4.5,-1],[6,0],[6.5,2],[7,0]],
    real_mozart_185: [[0,0],[0.5,1],[1,1],[1.5,2],[2,-2],[3,-1],[3.5,1],[4,0],[5,-2],[5.5,4]],
    real_mozart_186: [[0,0],[1,0],[1.5,5],[2,0],[2.5,0],[3,-6],[4.5,6],[5,-5],[6.5,5],[7,-5]],
    real_mozart_187: [[0,0],[1,-1],[2,2],[3,-1],[4,-1],[5,-1],[6,-2],[7,1],[7.5,4]],
    real_mozart_188: [[0,0],[1,-1],[1.5,-3],[2,1],[2.5,1],[3,1],[4,-1],[5,2],[6,-1],[7,-1]],
    real_mozart_189: [[0,0],[0.5,1],[1.5,-1],[2.5,2],[3.5,-1],[4.5,-1],[5.5,-1],[6.5,-2],[7.5,1]],
    real_mozart_190: [[0,0],[0.5,5],[1,0],[1.5,0],[2,0],[3,1],[3.5,2],[4.5,-4],[5,2],[6,-1]],
    real_mozart_191: [[0,0],[0.5,1],[2,-1],[2.25,-1],[2.5,-1],[2.75,-1],[3.5,0],[4.5,3],[5.5,2],[6.5,-6]],
    real_mozart_192: [[0,0],[1,0],[2,3],[3,2],[4,-6],[5.5,0],[6,1],[6.5,2],[7,-4],[7.5,3]],
    real_mozart_193: [[0,0],[1.5,-3],[2,3],[2.5,-1],[3,1],[3.5,1],[4,1],[5,0],[6,0],[7,1]],
    real_mozart_194: [[0,0],[0.5,1],[1,1],[2,0],[3,0],[4,1],[5,-2],[6.5,-4],[7,4],[7.5,-1]],
    real_mozart_195: [[0,0],[1.5,2],[2,-2],[2.25,-2],[3,-4],[4,-1],[4.25,2],[4.5,-1],[5,0],[6,-1]],
    real_mozart_196: [[0,0],[0.5,-2],[0.75,4],[1,0],[1.25,0],[1.5,-2],[1.75,-1],[2,1],[2.25,-2],[3,0]],
    real_mozart_197: [[0,0],[0.5,-2],[0.75,-1],[1,1],[1.25,-2],[2,0]],
    real_mozart_198: [[0,0],[0.5,-1],[1.5,4],[2,0],[2.5,-2],[3.5,1],[4,0],[4.5,-2],[5.5,1],[6.5,1]],
    real_mozart_199: [[0,0],[0.5,0],[1.5,1],[2,0],[2.5,-2],[3.5,1],[4,0],[4.5,-2],[5.5,1],[6.5,1]],
    real_mozart_200: [[0,0],[0.5,-2],[1.5,5],[2,0],[2.5,-2],[3.5,1],[4,0],[4.5,-2],[5.5,1],[6.5,1]],
    real_mozart_201: [[0,0],[0.5,1],[1,0],[2.5,3],[3.5,-2],[4.5,-1],[5.5,1],[6,-2],[6.5,1],[7,4]],
    real_mozart_202: [[0,0],[0.5,-2],[1,6],[1.5,-1],[2,0],[3,0],[4,2],[5.5,-1],[6.5,-1]],
    real_mozart_203: [[0,0],[1,0],[2,2],[3.5,-1],[4.5,-1]],
    real_mozart_204: [[0,0],[0.5,-2],[1,6],[2,-1],[3,0],[4,5],[5.5,-3],[6.5,-2]],
    real_mozart_205: [[0,0],[0.5,1],[0.75,1],[1,1],[2,1],[3,1],[4,-1],[5,-2],[6,1],[7,1]],
    real_mozart_206: [[0,0],[1,1],[2,-1],[3,-2],[4,1],[5,1],[6,-1],[7.5,0]],
    real_mozart_207: [[0,0],[1,1],[2,-1],[3.5,0],[4,4],[4.5,-5],[5.5,0],[6,4],[6.5,-5],[7.5,-2]],
    real_mozart_208: [[0,0],[0.5,-5],[1.5,0],[2,4],[2.5,-5],[3.5,-2],[4,5],[5,-5],[6,3],[7,1]],
    real_mozart_209: [[0,0],[0.5,-1],[1,0],[1.5,-1],[2,-1],[2.5,0],[3,0],[3.5,3],[4,0],[4.5,-4]],
    real_mozart_210: [[0,0],[1.5,1],[2.5,2],[3.5,-2]],
    real_mussorgsky_211: [[0,0],[0.5,0],[1,1],[1.5,1],[2,1],[3.5,1],[4,1],[5,2],[6,0]],
    real_mussorgsky_212: [[0,0],[1,-2],[2,1],[2.5,-1],[3.5,-1],[4,0]],
    real_rachmaninoff_213: [[0,0],[0.5,-4],[0.75,2],[1,-2],[1.25,-1],[1.5,-2],[1.75,1],[2,2],[2.25,-3],[2.5,-4]],
    real_schubert_214: [[0,0],[1,-2],[2,5],[3,-1],[4,-1],[5,-1],[6,-1],[7,-1],[7.5,1]],
    real_schubert_215: [[0,0],[0.5,-1],[1,-1],[2.5,1],[3,1],[3.5,0],[4,0],[5,5],[6,0],[7,-2]],
    real_schubert_216: [[0,0],[1,-1],[2,2],[3,-1],[4,-1],[5,-1],[6,-1],[7,2]],
    real_schubert_217: [[0,0],[0.5,-1],[1,-1],[2.5,1],[3,1],[3.5,1],[4,-1],[5,5],[6,0],[7,-2]],
    real_schubert_218: [[0,0],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1],[2,1],[2.25,3],[3,0]],
    real_schubert_219: [[0,0],[0.5,1],[0.75,1],[1,1],[1.25,3],[2,0]],
    real_schubert_220: [[0,0],[0.5,-1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1],[2,1],[2.25,1],[2.5,1]],
    real_schubert_221: [[0,0],[1,0],[2,0],[3,0],[4,0],[5,0],[6,6]],
    real_schubert_222: [[0,0],[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,-1],[2,1],[2.25,-1]],
    real_schubert_223: [[0,0],[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,-1],[2,1],[2.25,1]],
    real_schubert_224: [[0,0],[0.5,-2],[0.75,-2],[1,2],[1.5,-2],[1.75,-3],[2,3],[2.5,-3],[2.75,-2],[3,5]],
    real_schumann_225: [[0,0],[1,0],[1.5,0],[2,2],[2.25,-2],[3,2],[3.5,1],[4,1],[4.25,0],[5,3]],
    real_schumann_226: [[0,0],[1,1],[1.5,1],[1.75,1],[2,1],[2.25,2],[2.5,-1],[2.75,-1],[3,-1],[3.25,1]],
    real_schumann_227: [[0,0],[1.5,0],[2,0],[2.5,4],[3,0],[4,-4],[5.5,0],[6,0],[6.5,5],[7,-1]],
    real_schumann_228: [[0,0],[1,-4],[2.5,0],[3,0],[3.5,5],[4,-1],[5,3],[6.5,-3],[7,3],[7.5,1]],
    real_tchaikovsky_229: [[0,0],[1.5,-1],[2,-4],[2.5,1],[3,3],[4.5,-1],[5,-1],[6,0]],
    real_tchaikovsky_230: [[0,0],[1,-1],[1.25,1],[1.5,-1],[1.75,-1],[3,4],[4,1],[5,1],[6,1],[7,-1]],
    real_tchaikovsky_231: [[0,0],[1.5,4],[2.5,1],[3.5,1],[4.5,1],[5.5,-1],[6.5,0],[7,-1],[7.5,-1]],
    real_tchaikovsky_232: [[0,0],[1,-2],[2,-1],[3,-1],[4,0],[5,1],[6,-3],[7,5],[7.25,1],[7.5,1]],
    mdl_004: [[0.25,-2],[0.5,1],[0.75,-1],[1,-1],[1.25,1],[1.5,1],[1.75,-1],[2,0],[2.25,-2],[2.5,2]],
    mdl_006: [[1,0],[2,0],[3,-2],[4,1],[5,-1],[6,0],[6.5,3],[7.5,-1]],
    mdl_013: [[1,1],[2,-1],[3,-2],[4,3],[6,-1]],
    mdl_015: [[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,-1],[1.5,-1],[1.75,1],[2,-1]],
    mdl_016: [[0.25,-1],[1.75,-4],[2,1],[2.25,-1],[2.5,1],[2.75,-1],[3,0],[3.25,0]],
    mdl_017: [[0.5,-2],[1.5,1],[2,1],[2.5,-1],[3,-1],[3.5,1],[4,-1],[5,1],[5.5,1]],
    mdl_021: [[0.25,-2],[0.5,-2],[0.75,0],[1,-1],[1.25,-1],[1.5,1],[1.75,1],[2,-1],[2.25,-1],[2.5,2],[2.75,2],[3,-1]],
    mdl_022: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,-1],[1.5,0],[1.75,2]],
    mdl_023: [[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,0]],
    mdl_026: [[0.25,-1],[0.5,0],[0.75,-1],[1,1],[1.25,1],[1.5,-1],[1.75,1],[2,-1],[2.25,0],[2.5,-1],[3.5,1]],
    mdl_028: [[0.5,-1],[1,2],[1.5,-1],[2,-1],[3,0],[4,1],[5.5,-1],[6.5,-1],[7.5,1]],
    mdl_030: [[1.5,-1],[3.5,-4],[3.75,1],[4,1],[4.25,-1],[4.75,-1],[5.25,1],[5.75,1],[6.25,1],[6.75,1],[7.25,1],[7.5,-2]],
    mdl_032: [[0.25,1],[0.5,-1],[0.75,-1],[1,-1],[1.25,3],[2.25,0],[3.25,0],[4.25,-3],[5.25,3]],
    mdl_033: [[1,1],[2,-1],[3.5,0],[4.5,-1],[5.5,-1],[6.5,2],[7.5,-1]],
    mdl_034: [[1,0],[2,-1],[3,-1],[3.5,-1],[4,-1],[4.5,-1],[5,2],[6,-2],[6.5,2]],
    mdl_035: [[0.5,-1],[1,-1],[1.25,1],[1.5,1],[1.75,-1],[2,0],[2.25,-1],[2.75,2],[3.25,-2],[3.75,1]],
    mdl_036: [[0.5,-1],[1,-1],[1.5,-1],[2,-2],[3,5]],
    mdl_037: [[1,1],[1.5,-1],[2,-1],[2.5,2],[3,-1],[3.5,1],[4,1]],
    mdl_042: [[0.5,-2],[1,1],[1.5,1],[2,1],[2.5,-1],[3,-1],[3.5,1],[4,1]],
    mdl_044: [[0.25,0],[0.5,-1],[0.75,-1],[1,1],[1.25,1]],
    mdl_045: [[0.5,-1],[1,-1],[1.5,-1],[2.5,0],[3.5,-2],[4.5,2],[5.5,2],[5.75,1],[6.25,-2],[7.25,1],[7.5,1]],
    mdl_046: [[0.25,2],[0.75,-1],[1,-1],[1.25,1],[1.5,1],[1.75,1],[2,1],[2.25,1],[2.5,0],[2.75,-2]],
    mdl_047: [[1.5,0],[2.5,0],[3,0],[3.5,-1],[4,-1],[4.5,-1],[5,2],[5.5,-1],[6,-1],[7,1],[7.25,-1],[7.5,-2]],
    mdl_048: [[1,-3],[1.5,3],[2.5,-2],[2.75,-1],[3.25,1],[3.75,1],[4.25,1]],
    mdl_049: [[0.25,-1],[0.5,-2],[0.75,-2],[1,3],[1.25,1],[1.5,1],[1.75,-1]],
    mdl_050: [[0.5,0],[1,0],[2,1],[3,-2],[4,-2],[5,0],[6,3],[6.25,1],[6.5,-1],[6.75,-1],[7.25,-2]],
    mdl_052: [[0.5,-1],[1,-1],[1.5,2],[2.5,-1],[2.75,1]],
    mdl_055: [[1,-2],[2.5,-1],[4,4],[5.5,-1],[7,1],[7.5,-1]],
    mdl_058: [[0.5,-1],[1,-1],[1.5,1],[2,1],[2.5,-2],[3,-1],[4.5,1],[6,1],[6.5,1]],
    mdl_059: [[0.5,-1],[1,-1],[2,0],[3,1],[4,-1],[5,1],[6,-1],[7,-1]],
    mdl_061: [[1,-1],[2,-1],[3,1],[4,1],[5,1]],
    mdl_062: [[0.5,-2],[1.5,1],[2,1],[3,-3],[3.5,3],[4.5,0],[5,0],[5.5,-1],[6,1]],
    mdl_064: [[0.25,-1],[0.5,-1],[0.75,-1],[1,3],[1.25,0]],
    mdl_066: [[0.5,-1],[1,-1],[1.5,-1],[2,2],[2.5,-2],[3,1],[3.5,1],[4,1]],
    mdl_067: [[1,-1],[2,-1],[3,-1],[4,1],[5,1],[6,0]],
    mdl_068: [[1.5,-1],[3,1],[4.5,-4],[6,-1],[6.5,5]],
    mdl_069: [[0.5,-1],[1.5,-1],[1.75,-1],[2.75,-2],[3,0],[3.5,-1],[4.5,-2],[4.75,3]],
    mdl_072: [[0.25,-2],[0.5,0],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,2]],
    mdl_073: [[0.25,-2],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,2],[2,-2],[2.25,1]],
    mdl_076: [[0.5,-1],[1,-1],[1.5,-1],[2.5,1],[3.5,1],[5,-1],[6,-1],[6.25,-1],[6.75,-1]],
    mdl_077: [[0.25,0],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,1]],
    mdl_079: [[0.25,1],[0.5,0],[0.75,2],[1,0],[1.25,1],[1.5,-1],[1.75,-1],[2,1],[2.25,-1],[2.5,-1],[2.75,0]],
    mdl_080: [[0.5,-1],[1,-1],[1.5,-1],[2,1],[2.5,-1],[3,2],[4,3]],
    mdl_081: [[0.5,0],[1,1],[2.5,-1],[4,1],[5.5,-1],[6,1],[6.5,1],[7,-1],[7.5,-1]],
    mdl_084: [[0.25,-4],[0.75,2],[1.25,1],[1.75,1],[2.25,1]],
    mdl_085: [[0.5,-1],[1,-2],[1.5,1],[2,1],[2.5,1]],
    mdl_086: [[0.5,-1],[1,-1],[1.5,-1],[2,-1],[2.5,-1],[3,0]],
    mdl_087: [[0.25,-1],[0.5,-1],[0.75,1],[1,-2],[1.25,1],[1.5,2],[1.75,-1],[2,-1],[2.25,2]],
    mdl_088: [[0.25,-1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,-1],[2,-2],[2.5,2],[3.5,3]],
    mdl_094: [[0.25,-1],[0.5,-1],[0.75,1],[1,-1],[1.25,1]],
    mdl_095: [[0.25,1],[0.5,-1],[0.75,0],[1,1],[1.25,-1],[1.5,-1],[1.75,1],[2,0],[2.25,1]],
    mdl_097: [[0.25,-1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,1],[1.75,-1],[2,1],[2.25,-5],[2.5,5],[2.75,-3]],
    mdl_103: [[0.25,-1],[0.5,-1],[0.75,-1],[1,0],[1.25,1],[1.5,-1],[1.75,-2],[2,2],[2.25,2]],
    mdl_104: [[1.5,1],[3,-1],[4.5,-1],[6,0],[6.5,-8]],
    mdl_106: [[1,0],[2,-2],[3,0],[4.5,2],[4.75,1],[5,-2],[5.25,1],[5.5,-1],[5.75,1],[6,-7],[6.25,7],[6.75,1]],
    mdl_107: [[2,-1],[4,-1],[4.25,-1],[4.5,1],[4.75,-1],[5,-1],[5.25,-1],[5.5,2],[5.75,0]],
    mdl_108: [[0.25,-1],[0.5,-1],[0.75,2],[1,-2],[2,2],[2.5,-1],[3,1]],
    mdl_112: [[0.25,-2],[0.5,0],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,1]],
    mdl_113: [[0.5,-1],[1,-1],[1.5,-1],[2,1],[2.5,1],[3,1]],
    mdl_115: [[0.5,-1],[1,1],[2,0],[2.5,-3],[2.75,3],[3,-1],[3.25,0],[4.25,1]],
    mdl_118: [[0.5,-1],[1,-1],[2,1],[2.25,-1],[2.75,3],[3.75,0],[4.25,-3],[4.75,3]],
    mdl_120: [[0.25,-1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,1],[2.25,-1],[2.5,1]],
    mdl_122: [[0.5,-1],[1,1],[1.5,1],[2,-1],[2.5,1],[3.5,0],[4,0],[4.5,-1],[5,-1],[5.5,-1],[6,1],[6.5,1]],
    mdl_124: [[1.5,-3],[2.5,1],[2.75,-1],[3.25,-2],[4.75,3],[5.75,1],[6.75,1],[7.5,-1]],
    mdl_125: [[0.25,-1],[1.75,0],[2,0],[2.25,-1],[2.5,-2],[3.5,-1],[3.75,1],[4,-1],[5,0],[5.25,1],[5.5,1]],
    mdl_128: [[0.25,-1],[0.5,-1],[0.75,1],[1,-2],[1.25,2]],
    mdl_129: [[0.25,-1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,-1],[2.25,2],[2.5,-1],[2.75,1]],
    mdl_130: [[2,-3],[4,0],[4.5,2],[5,1],[5.5,1]],
    mdl_132: [[1.5,-1],[3,-1],[4,2],[5,-3],[5.5,-2],[6,2],[7,-2],[7.5,2]],
    mdl_134: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,-1],[1.5,1],[1.75,-1]],
    mdl_135: [[0.5,-1],[1,-1],[1.5,-1],[2,1],[2.5,-1],[3,0]],
    mdl_136: [[0.25,-1],[0.5,1],[0.75,0],[1.75,-1],[2.25,-2],[2.75,3]],
    mdl_137: [[0.25,-1],[0.5,-1],[0.75,1],[1,-1],[1.25,-1],[1.5,1],[1.75,1],[2,-2],[2.25,2]],
    mdl_140: [[1,-2],[2.5,2],[2.75,1],[3,-1],[3.25,-1],[3.5,1],[3.75,-1],[4,1]],
    mdl_141: [[1.5,1],[2,-1],[2.5,1],[2.75,1],[3,1],[3.25,-1],[3.5,1],[3.75,0],[4,-5],[4.25,5],[4.5,0]],
    mdl_147: [[1,0],[2,-3],[2.5,3],[3,-1],[3.5,1]],
    mdl_148: [[1.5,1],[2,1],[3,-3],[3.5,-1],[4,1],[4.5,1],[5,1],[5.5,1],[6,-1],[6.5,2],[7,-2],[7.5,-3]],
    mdl_152: [[1,0],[1.5,-1],[2,-1],[2.25,-1],[2.5,1],[3,1]],
    mdl_153: [[1,-2],[2.5,3],[2.75,-2],[3,1],[3.25,-1],[3.5,-1],[3.75,-1]],
    mdl_158: [[0.25,-2],[0.5,1],[0.75,1],[1,-2],[1.25,1],[1.5,1],[1.75,-1],[2,-1],[2.25,1],[2.5,-1],[4.5,1]],
    mdl_159: [[0.5,0],[1,1],[2.5,0],[3.5,-1],[4.5,-1],[6.5,-2],[7.5,-1]],
    mdl_162: [[0.5,-1],[1,-1],[2,-1],[2.25,2],[2.5,1]],
    mdl_164: [[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,1],[1.5,-1]],
    mdl_165: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,-1],[2.25,-3],[2.75,2],[3.75,1],[4.75,3],[5.25,0]],
    mdl_167: [[1,0],[1.5,0],[2,-1],[2.5,-1],[3,-1],[3.5,1],[4,1],[4.5,1]],
    mdl_168: [[0.25,1],[0.5,1],[0.75,-7],[1,3],[1.25,1],[2.25,1],[3.25,2]],
    mdl_169: [[0.5,-1],[1,-1],[1.5,-2],[2.5,-1],[3,-3],[3.5,0],[4,-1],[4.5,-2],[5,2],[6,-2],[7,2],[7.5,3]],
    mdl_170: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1],[1.75,1],[2,1],[2.25,-1],[2.5,1],[2.75,-2]],
    mdl_171: [[0.25,-1],[0.5,-2],[0.75,0],[1,0],[1.25,-1],[1.5,-1],[1.75,-1],[2.75,-1],[3.75,1],[4.25,6],[5.25,-2]],
    mdl_172: [[0.5,-1],[1.5,-1],[2,1],[2.5,-1],[3,2]],
    mdl_174: [[0.5,-1],[1,-1],[2,0],[2.5,1],[3,1]],
    mdl_175: [[1,-1],[2,-1],[3,0],[3.5,0],[4,2],[4.5,-1],[5,-1],[5.5,1]],
    mdl_178: [[2,0],[3.5,-1],[3.75,1],[4,-1],[4.25,-1],[4.5,1],[4.75,-1],[5,-1],[5.25,1],[5.5,0],[5.75,0]],
    mdl_179: [[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,-2],[1.5,2],[1.75,-1],[2,0],[3,1]],
    mdl_180: [[1.5,-1],[2.5,0],[3,0],[3.5,1],[4,-1],[4.5,-1],[5,1],[5.5,-1],[6,-1],[6.5,-2],[7.5,-1]],
    mdl_181: [[0.5,0],[1,1],[2.5,0],[3.5,0],[4,0],[4.5,0],[5,1],[5.5,0],[6,-1],[6.5,-1],[7,-1],[7.5,-1]],
    mdl_183: [[1.5,3],[1.75,-3],[2.25,1],[2.75,1],[3.25,-1],[4.25,0],[5.25,-2],[6.25,2],[7.25,2]],
    mdl_184: [[0.5,1],[1,-1],[1.5,0],[2,0],[2.5,0],[4,-2],[5.5,-1],[6,1],[6.5,-2],[7,-2],[7.5,-1]],
    mdl_185: [[1,-2],[1.25,-1],[1.75,1],[2.25,2],[2.75,-1],[3.25,-1],[4.25,0],[5.25,1]],
    mdl_187: [[1,1],[1.5,1],[2.5,-3],[3,3],[4,0],[4.5,-3],[4.75,0],[5,1],[5.25,-1]],
    mdl_188: [[0.5,-1],[1,-1],[2,0],[2.5,2],[3.5,-1],[3.75,1],[4,-1]],
    mdl_189: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1],[1.75,-1],[2,1],[2.25,-1],[2.5,-1],[3,5]],
    mdl_191: [[0.5,0],[1,0],[2,-1],[2.5,0],[3,1],[3.5,-1],[4,-2],[4.5,2],[5,1],[5.5,1],[6,1]],
    mdl_192: [[1,1],[1.5,-1],[2,-1],[2.25,-1],[2.5,3]],
    mdl_194: [[1,-2],[2.5,2],[2.75,1],[3,-2],[3.25,2],[3.5,-1],[3.75,-1],[4,1],[4.25,-1],[4.5,1],[4.75,1],[5,-1]],
    mdl_196: [[0.5,-1],[0.75,-1],[1,-1],[1.25,1],[1.5,-1],[1.75,0]],
    mdl_199: [[1.5,0],[3,-1],[4.5,0],[6,0],[7.5,1]],
    mdl_203: [[0.5,-3],[1,1],[1.5,1],[2,1],[3.5,-1],[4,1],[4.5,-1],[5,0],[5.5,1],[6,0]],
    mdl_204: [[1.5,0],[3,-1],[4.5,1],[5,-1],[6,-1],[6.25,-1],[7.25,-3],[7.5,1]],
    mdl_205: [[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,0],[1.5,0],[1.75,0],[2,-5],[2.25,5],[2.5,-5],[2.75,5]],
    mdl_208: [[0.5,-3],[1,0],[1.5,0],[2.5,-1],[3,1],[3.5,-2],[4,-1],[5,3],[5.5,1],[7,1]],
    mdl_209: [[0.5,-1],[1,-1],[1.5,-1],[2,-1],[2.5,2],[3,1],[3.5,1],[4,1]],
    mdl_210: [[0.5,-1],[1,-2],[1.5,1],[2,1],[2.5,1]],
    mdl_211: [[0.25,-2],[0.5,1],[0.75,1],[1,-1],[1.25,-1],[1.5,-1],[1.75,-1],[2,-1]],
    mdl_212: [[0.5,-1],[1,-1],[1.5,-1],[3,2],[3.5,-1],[4,-1],[4.5,1],[5,1],[5.5,1],[6,0]],
    mdl_213: [[1,2],[1.25,-1],[1.5,-1],[1.75,-1],[2,3],[2.25,-1],[2.5,0],[2.75,0],[3,1]],
    mdl_214: [[0.25,-2],[0.5,3],[1.5,-1],[2.5,-1],[3.5,-1],[4.5,3],[5.5,-3],[6.5,-2]],
    mdl_216: [[0.25,-1],[0.5,1],[0.75,-2],[1,-1],[1.25,2]],
    mdl_217: [[0.25,-1],[0.5,1],[0.75,-2],[1,0],[1.25,2]],
    mdl_218: [[0.5,-2],[1.5,1],[2,1],[3,-3],[3.5,3],[4.5,0],[5,-1],[5.5,-1],[6,-1],[7,2]],
    mdl_223: [[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,-1],[1.75,3],[2.75,0]],
    mdl_224: [[0.25,-2],[0.5,1],[0.75,1],[1,-1],[1.25,-1],[2.25,-3],[2.75,5]],
    mdl_225: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,2],[1.5,-1],[1.75,-1],[2,-2],[3,3],[3.25,1]],
    mdl_226: [[1,-1],[2,-2],[2.25,-1],[2.5,1],[2.75,-1],[3,-1],[3.5,1],[3.75,1],[4,-1],[4.25,2],[4.5,-2],[4.75,-2]],
    mdl_228: [[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,-1],[1.5,-1],[1.75,-1],[2,-1],[2.25,1],[2.5,-1],[2.75,4]],
    mdl_229: [[0.5,-1],[1,0],[1.5,0],[2,-2],[2.25,1],[2.5,1],[2.75,-1],[3,-1]],
    mdl_231: [[0.5,2],[1,-1],[1.5,-1],[1.75,0],[2,2],[2.25,-1],[2.5,-1],[2.75,0],[3,1],[3.25,-1]],
    mdl_232: [[0.5,-1],[1,-1],[1.5,-1],[2,2],[2.5,-2],[3,2],[3.5,0]],
    mdl_233: [[0.5,-1],[1,-1],[1.5,-1],[2,-1],[2.5,-1],[3,1],[3.5,1],[4,1],[4.5,1],[5,1]],
    mdl_234: [[0.25,-2],[0.5,-1],[0.75,-1],[1.25,-1],[1.75,1],[2.25,1],[2.75,1],[3.25,1]],
    mdl_235: [[0.5,-1],[1,-1],[1.5,1],[2,1],[2.5,-2],[3,2],[3.5,-2],[4,-1],[4.5,3]],
    mdl_236: [[0.5,-1],[1,-1],[1.5,-1],[2,-2],[2.5,4],[3,1]],
    mdl_237: [[0.5,-2],[0.75,1],[1,-1],[1.25,-1],[1.5,-1]],
    mdl_239: [[0.5,1],[1,-1],[1.5,-1],[2,-1],[2.5,2],[3,0]],
    mdl_240: [[0.5,-1],[1,-1],[1.5,-1],[2.5,0],[3,1],[3.5,1],[4,1],[4.5,-1],[5,-4],[5.5,5]],
    mdl_243: [[0.25,-1],[0.5,-1],[0.75,-1],[1.25,2],[1.75,-1],[2.25,-1],[2.75,-2],[3.25,0],[3.75,2],[4.25,3]],
    mdl_244: [[0.5,-2],[1.5,2],[2,-1],[2.5,-1],[3,2],[3.5,-2],[4,1],[4.5,1],[5,1],[5.5,-1],[6,-1],[6.5,1]],
    mdl_247: [[0.25,-1],[0.5,-1],[0.75,1],[1,-1],[1.25,-1]],
    mdl_248: [[0.5,-1],[1,-1],[1.5,-1],[2,-2],[3,-1],[3.5,3],[4,2],[4.5,-1],[5,-1],[5.5,2],[6,0]],
    mdl_249: [[1.5,-1],[1.75,-1],[2,1],[2.25,-1],[2.5,-1]],
    mdl_250: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,1],[1.5,-1],[1.75,-1],[2.75,-2],[3,-1],[3.5,5]],
    mdl_253: [[1.5,3],[1.75,-1],[2,0],[2.25,-1],[2.5,1],[2.75,-1],[3,2]],
    mdl_255: [[0.25,0],[0.5,-1],[0.75,-1],[1,-1],[1.25,-2],[1.5,2],[1.75,2],[2,-1],[2.25,-1],[2.5,2]],
    mdl_257: [[1.5,0],[2,-8],[3.5,3],[4,-2],[4.5,-2],[5,7],[5.5,-1],[6,1],[6.5,2],[7,1],[7.5,1]],
    mdl_260: [[0.5,-2],[0.75,1],[1,-1],[2.5,1],[2.75,1],[3,1],[3.25,-1],[3.75,-1],[4.25,2]],
    mdl_261: [[0.25,-2],[0.5,1],[0.75,-1],[1,-1],[1.25,-1],[1.75,1],[2,1],[2.25,1],[2.5,1],[2.75,-3],[3,3],[3.25,-3]],
    mdl_264: [[0.25,0],[0.5,-1],[1.5,1],[1.75,-2],[2.75,1],[3.25,1],[3.75,1]],
    mdl_265: [[0.25,1],[0.5,-1],[0.75,1],[1,1],[1.25,1],[1.5,-3]],
    mdl_266: [[0.5,1],[0.75,-2],[1,2],[1.25,-1],[1.5,0],[1.75,-1],[2,-2],[2.25,-2],[2.5,-1],[2.75,1]],
    mdl_269: [[0.5,0],[1,2],[1.5,-1],[2,1],[2.5,-2],[3,1]],
    mdl_273: [[1.5,0],[3,-3],[3.5,-5],[4.5,1],[5,2],[5.5,2],[6,1],[6.5,1],[7,-1]],
    mdl_274: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1],[1.75,-1],[2.75,0]],
    mdl_276: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,-1],[1.5,1],[1.75,-1]],
    mdl_277: [[0.5,-1],[1,-1],[1.5,2],[2,-1],[2.5,-1],[3,1],[3.5,1]],
    mdl_279: [[0.5,0],[1,1],[2.5,-1],[4,0],[4.5,0],[5.5,-1],[6,0],[6.5,0],[7.5,0]],
    mdl_280: [[0.25,1],[0.75,-8],[1,-6],[1.25,1],[1.5,1],[1.75,0],[3.25,3]],
    mdl_281: [[2,-1],[4,0],[4.25,-7],[4.5,7],[5,0],[6.5,0],[7.5,0]],
    mdl_283: [[0.5,-1],[1,2],[1.5,-1],[2,-1],[2.5,2]],
    mdl_284: [[0.5,-1],[1,2],[1.5,-2],[2,2],[2.5,-1],[3,-1],[4,1],[4.5,-1],[5,-1],[5.5,2]],
    mdl_286: [[0.25,-2],[0.5,1],[0.75,1],[1,-1],[1.25,1],[1.5,0]],
    mdl_287: [[0.25,-2],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[2.25,-1],[2.5,1],[2.75,1],[3,1]],
    mdl_289: [[0.5,-1],[1,-1],[1.5,-1],[2,-2],[2.5,2],[3.5,3],[4,-7],[4.25,1],[4.5,1],[4.75,0],[5,0]],
    mdl_292: [[0.5,-1],[1,-1],[1.5,1],[2,1],[2.5,0],[3,-2],[4,1],[4.5,1]],
    mdl_293: [[1,-3],[2,-1],[3,1],[4,2],[5.5,-1],[6.5,-1],[7.5,2]],
    mdl_298: [[1.5,-1],[2.5,-1],[4,-4],[4.5,6],[6,-1],[7,-1],[7.5,-1]],
    mdl_300: [[0.25,-1],[0.5,1],[0.75,-1],[1,0],[1.25,0],[1.75,-1],[2.25,1],[2.75,1]],
    mdl_301: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,1]],
    mdl_304: [[0.5,2],[1,-1],[1.5,-1],[2.5,1],[3,1],[4,-3],[4.5,-2],[5,-1],[5.5,0],[6.5,0],[7,-3],[7.5,-3]],
    mdl_306: [[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,1]],
    mdl_308: [[0.25,-1],[1.75,-4],[2,-1],[3,-1],[4,0],[5,6],[6,-1],[7,-1]],
    mdl_310: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,1],[1.5,1],[1.75,-1],[2,-1],[2.25,1],[2.5,1],[2.75,-1]],
    mdl_314: [[0.25,-1],[1.25,1],[1.5,-1],[1.75,-1],[2,1]],
    mdl_316: [[1.5,3],[2,-1],[2.5,0],[3.5,1],[4.5,4],[5,2],[6,0],[6.5,0],[7,1],[7.5,-1]],
    mdl_317: [[0.25,-1],[0.5,1],[0.75,-1],[1,0],[1.25,-1],[1.5,1],[1.75,1],[2,-1],[2.25,1]],
    mdl_318: [[0.5,-1],[1,-1],[1.5,0],[2,0],[3,-1],[3.5,1],[4,1],[4.5,1]],
    mdl_319: [[0.5,-1],[1,-2],[1.5,2],[2,1],[2.5,1],[3,1],[3.5,-1],[4,0]],
    mdl_320: [[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,1],[1.75,1],[2,-1],[2.25,-1],[2.5,1],[2.75,1]],
    mdl_322: [[1,-5],[1.25,-1],[1.5,-1],[1.75,1],[2,0],[3.5,3],[3.75,1],[4,-1],[4.25,2]],
    mdl_324: [[0.5,-1],[1,-1],[1.5,2],[2,-1],[2.5,-1],[3,-1],[3.25,0]],
    mdl_325: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,-1],[3,1]],
    mdl_328: [[0.5,0],[1,0],[2,-1],[2.5,0],[3,0],[4,0],[4.5,1],[5,1],[5.5,-1],[6,-1],[6.5,-2],[7.5,-1]],
    mdl_329: [[1,1],[2,-2],[3,1],[4,1],[5.5,-1],[7.5,0]],
    mdl_330: [[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,-1],[1.5,-1],[1.75,-1],[2,1],[2.25,1],[2.5,-3],[3.5,0],[4.5,-1]],
    mdl_335: [[0.5,-2],[1.5,0],[2.5,1],[3.5,1],[4.5,-1],[5.5,0],[6.5,-2],[7.5,1]],
    mdl_338: [[1.5,3],[2,4],[3.5,0],[4,-1],[4.5,1],[6,0],[6.5,-1],[7,-1],[7.5,2]],
    mdl_339: [[0.5,-4],[1,5],[1.5,-1],[2,-1],[3,0],[4,1],[5,1],[6,-1],[7.5,0]],
    mdl_340: [[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,1],[1.75,1],[2,1],[2.25,-1],[2.5,-1],[2.75,-1]],
    mdl_341: [[0.25,-2],[0.5,-2],[0.75,2],[1,0],[1.25,-1],[1.5,-1],[1.75,-1],[2.25,5],[3.25,0],[4.25,-1],[5.25,1],[6.25,1]],
    mdl_342: [[0.5,-1],[1,-1],[1.5,-1],[2,-2],[3,-1],[3.5,1],[4,2],[4.5,1],[5,-3]],
    mdl_343: [[0.5,-1],[1,-1],[1.5,1],[2.5,-3],[3,3]],
    mdl_345: [[0.25,-1],[0.5,1],[0.75,1],[1,1],[1.25,-1],[1.5,-1],[1.75,2],[2,1],[2.25,-1],[2.5,0],[3,5]],
    mdl_346: [[0.5,1],[1.5,1],[2,1],[3,-3],[3.5,1],[4,-1],[5,0],[5.5,1],[6,1],[6.5,1]],
    mdl_347: [[1.5,0],[3,-1],[4.5,1],[5,-1],[6,-1],[6.5,1]],
    mdl_348: [[0.5,-2],[1,-1],[1.5,-1],[2,-1],[2.5,2],[3,-2],[3.5,2],[4,1],[5,1],[5.5,1]],
    mdl_349: [[1,-2],[1.5,-1],[3,0],[4,1],[5.5,0],[6.5,1],[7.5,1]],
    mdl_351: [[0.5,-1],[1,-1],[1.5,-1],[2.5,1],[3.5,1],[4.5,-2],[5.5,1],[6.5,1],[7.5,1]],
    mdl_353: [[0.5,-1],[1.5,-2],[2,-2],[2.5,4],[3,-1],[4,1],[4.5,1],[5.5,-3],[6,1],[6.5,1],[7,1]],
    mdl_354: [[0.5,-2],[1.5,1],[2,1],[3,-3],[3.5,1],[4,1],[4.5,1],[5,-1],[5.5,-1],[6,1],[6.5,1],[7.5,-3]],
    mdl_356: [[0.25,2],[0.75,-1],[1,1],[1.25,1],[1.5,2]],
    mdl_357: [[0.25,-1],[0.5,0],[0.75,-5],[1,4],[1.25,1],[1.5,-1],[1.75,2],[2,-1],[2.25,-1],[2.5,-1],[2.75,1],[3,1]],
    mdl_358: [[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.5,-3],[2,3],[3.5,1],[5,-1],[5.5,-1],[6.5,0],[7.5,3]],
    mdl_359: [[1.5,0],[3,-1],[4.5,1],[6,-1],[7.5,-1]],
    mdl_360: [[0.25,0],[0.5,-1],[0.75,1],[1.75,1],[2.75,1],[3.75,-1],[4.75,-1],[5.75,0],[6.75,3]],
    mdl_365: [[0.5,-1],[1,-1],[1.5,-1],[2,1],[2.25,1],[2.5,-1]],
    mdl_366: [[0.5,-1],[1,-1],[1.5,-1],[2,1],[2.5,1],[3,1]],
    mdl_367: [[0.25,-1],[0.5,-1],[0.75,-2],[1,2],[1.25,-1],[1.5,1],[1.75,-1],[2,-2]],
    mdl_370: [[0.25,1],[0.5,-1],[0.75,-1],[1,1],[1.25,-2],[1.5,2],[1.75,-2]],
    mdl_371: [[0.25,-1],[0.5,1],[0.75,0],[1.25,-1],[1.75,-1],[2.25,-1],[2.75,2],[3.25,0]],
    mdl_373: [[1.5,0],[2.5,0],[3.5,-2],[4.5,1],[5.5,1],[6.5,1],[7.5,-1]],
    mdl_374: [[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,1],[1.5,-1],[1.75,-1],[2,-1],[3.5,3],[5,-1],[5.25,-1]],
    mdl_378: [[1.5,-1],[1.75,-1],[2,-1],[2.25,1],[2.5,-1],[2.75,1],[3,1],[3.25,-2],[3.5,1],[3.75,1],[4,1]],
    mdl_379: [[0.5,-1],[1,-1],[1.25,-1],[1.5,1],[1.75,-2],[2,2],[2.25,-2],[2.5,-1],[2.75,1],[3,-1],[3.25,-1]],
    mdl_384: [[0.5,1],[1.5,-1],[1.75,-1],[2.25,1],[2.5,-1],[2.75,2],[3,1],[3.25,-1],[3.5,0]],
    mdl_385: [[1,-3],[2,2],[3,0],[3.25,2],[3.5,1],[3.75,1],[4,-1],[4.25,-1],[4.5,1],[4.75,1]],
    mdl_386: [[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,1]],
    mdl_387: [[0.5,0],[1,1],[2.5,-1],[4,1],[5.5,-1],[6,-1],[7,2]],
    mdl_388: [[1.5,-1],[1.75,-1],[2,1],[2.25,1],[2.5,-1],[2.75,0],[3,1]],
    mdl_389: [[0.25,-1],[0.5,-1],[0.75,1],[1,1],[2.5,-1]],
    mdl_390: [[0.5,-4],[1,5],[1.5,-1],[2,-3],[2.5,4],[3,-1],[3.5,-1],[4,-1],[4.5,1],[5,1],[5.5,1]],
    mdl_391: [[0.5,0],[1,1],[2.5,-1],[4,1],[5.5,1],[5.75,-1],[6,-1],[6.25,1],[6.5,-1],[6.75,2],[7,-3]],
    mdl_392: [[0.25,-2],[0.5,-2],[0.75,0],[1,3],[1.25,-1],[1.75,-1],[2.75,0],[3.75,1],[4.75,0],[5.75,1],[6.75,1]],
    mdl_394: [[0.25,2],[0.5,3],[0.75,-1],[1,1],[1.25,1],[2.25,0]],
    mdl_395: [[0.5,2],[1,-1],[1.5,1],[2.5,-2],[3.5,1],[4.5,1],[5.5,-2],[6.5,1],[7.5,1]],
    mdl_396: [[0.25,0],[0.5,-1],[0.75,1],[1,-2],[1.25,1],[1.5,1],[1.75,-1],[2,1],[2.25,-1],[2.5,-1],[2.75,-1],[3,-1]],
    mdl_397: [[0.25,-1],[0.5,1],[1.5,-4],[2.5,0],[3.5,-1],[3.75,2],[4,-2],[4.25,2],[4.5,1],[4.75,-1],[5,1],[5.25,-2]],
    mdl_400: [[0.25,-1],[0.5,1],[0.75,0],[1.75,-1],[2.25,-2],[2.75,1],[3.25,1],[4.25,-2],[5.25,1],[6.25,0],[7.25,1]],
    mdl_401: [[0.5,-1],[1,-1],[2,1],[2.5,1],[3,-1],[3.5,-1],[4,-2]],
    mdl_402: [[0.5,-1],[1,-2],[1.5,2],[2,-1],[2.5,-1],[3,-2],[3.5,2],[4,1],[4.5,1]],
    mdl_405: [[0.5,-1],[1,-1],[1.5,-1],[2,-2],[3,-1],[3.5,-1],[3.75,1],[4,-1],[4.25,-1],[4.5,-1],[6,3],[7.5,1]],
    mdl_406: [[0.25,1],[0.5,-1],[0.75,-1],[1,1],[1.25,-2],[1.5,0],[1.75,1],[2,-2]],
    mdl_407: [[1,1],[1.5,-1],[2,-1],[2.5,-1],[4,0],[5,0],[5.5,0],[6,-2],[6.5,2],[7.5,3]],
    mdl_411: [[0.25,-1],[0.5,-1],[0.75,1],[1,-1],[1.25,-1],[1.5,1],[1.75,1]],
    mdl_415: [[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,1],[1.5,1]],
    mdl_416: [[0.5,-1],[1,-1],[1.5,-1],[2,1],[3.5,1],[3.75,-1]],
    mdl_417: [[0.5,-2],[1.5,2],[2,-1],[2.5,-1],[3,-2],[4,-1],[4.5,1],[5,2],[5.5,1],[6,1],[6.5,1]],
    mdl_418: [[1,-2],[2.5,-1],[3,-1],[3.5,1],[4,1],[4.5,1],[5,-2],[5.5,-2],[6,2],[6.5,2],[7,-2],[7.5,-3]],
    nn_000: [[0,-1],[0.5,1],[1,-1],[1.25,0],[1.5,1],[1.75,-1],[2,1],[2.25,-1],[2.5,1],[2.75,-1]],
    nn_001: [[0,0],[0.25,-4],[0.75,1],[1,1],[1.25,2],[2.25,-2],[3.25,0],[3.5,2]],
    nn_002: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1]],
    nn_003: [[0,-1],[0.25,-1],[0.5,2],[0.75,-2],[1,1],[1.25,1]],
    nn_004: [[0,1],[0.5,0],[1,-1],[1.5,1],[2,-1],[2.5,1],[3,1]],
    nn_005: [[0,1],[1,-1],[1.25,-2],[1.5,1],[1.75,5],[2,-1]],
    nn_006: [[0,1],[0.25,0],[0.75,0],[1.25,1],[1.5,-1],[1.75,0],[2,-1],[2.25,1],[2.75,1],[3,1]],
    nn_008: [[0,-1],[0.5,-1],[0.75,2],[1,-1],[1.5,-1]],
    nn_009: [[0,-1],[1,-1],[1.5,-1],[2,1],[2.5,-3],[4.5,5]],
    nn_013: [[0,-7],[0.25,1],[0.5,2],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1],[2,1],[2.25,1],[2.5,1],[2.75,1]],
    nn_014: [[0,1],[0.25,1],[0.5,0],[0.75,-1],[1,1]],
    nn_015: [[0,-1],[0.25,-2],[0.5,-1],[0.75,3],[1.25,1],[2.25,-1],[2.75,-5]],
    nn_016: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-3],[1,-1]],
    nn_017: [[0,2],[0.25,1],[0.5,1],[0.75,1],[1,0]],
    nn_018: [[0,-1],[1,-1],[2,1],[3,1],[4,-1],[5,1]],
    nn_019: [[0,-1],[0.25,-1],[0.5,1],[0.75,0],[1,-1]],
    nn_020: [[0,-1],[0.25,0],[0.5,1],[0.75,-3],[2.75,0],[3.75,-1],[4.75,-1],[5.75,5]],
    nn_021: [[0,-1],[0.5,-6],[1,0],[1.5,-1],[2,0],[2.5,1],[3,-1],[3.5,0],[4,3],[6,-3]],
    nn_023: [[0,4],[0.25,1],[0.75,-1],[1.75,0],[2,1]],
    nn_024: [[0,-3],[1,0],[2,1],[2.5,1],[3.5,-4],[5,0],[6,2],[7,2]],
    nn_026: [[0,1],[0.25,2],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,2],[2,1]],
    nn_027: [[0,1],[1.5,-2],[2,1],[2.5,1],[3,1]],
    nn_028: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,1]],
    nn_029: [[0,1],[1.5,0],[2.5,1],[3.5,1],[4.5,-1],[5.5,1]],
    nn_030: [[0,3],[0.5,-1],[2,-2],[3.5,2],[4.5,-2],[5.5,1],[6,1],[6.5,1],[7.5,-1]],
    nn_031: [[0,1],[0.5,-1],[1,1],[1.25,-1],[1.5,-1],[2,1],[2.5,1]],
    nn_032: [[0,-4],[0.5,4],[0.75,1],[1,0],[2,-1],[2.25,1]],
    nn_033: [[0,-1],[0.5,-1],[0.75,1],[1,-1],[1.5,-2],[1.75,0],[2,-1]],
    nn_034: [[0,1],[0.25,-2],[0.5,1],[0.75,-1],[1,1],[1.25,-3]],
    nn_035: [[0,2],[0.25,1],[0.5,1],[0.75,-1],[1,1],[1.25,1],[1.5,0]],
    nn_036: [[0,-2],[1.5,0],[1.75,1],[2,1],[2.25,2],[2.5,1],[2.75,2]],
    nn_037: [[0,3],[0.25,-3],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1],[1.75,-2]],
    nn_038: [[0,-1],[2,-1],[3.5,-1],[5,-2],[6.5,0]],
    nn_039: [[0,-2],[0.25,-2],[0.5,-2],[0.75,-2],[1,1],[1.25,1],[1.5,-1],[1.75,-1],[2,-1],[2.25,-2]],
    nn_040: [[0,1],[0.25,0],[0.5,1],[0.75,2],[1.25,-2]],
    nn_041: [[0,-1],[1,-1],[1.25,-2],[1.75,3],[3.25,0],[3.5,1],[4.5,1],[4.75,1],[5,1],[6.5,1],[7.5,1]],
    nn_043: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-3],[1,1],[1.25,0],[1.5,1],[1.75,1],[2,1],[2.25,-2],[2.75,1],[3,-2]],
    nn_044: [[0,3],[0.25,-1],[0.5,-1],[0.75,1],[1,-1],[1.25,-5],[1.5,5],[1.75,-2],[2,3],[2.25,-1],[2.5,1],[2.75,-1]],
    nn_045: [[0,1],[0.25,1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,-1]],
    nn_046: [[0,0],[0.25,1],[0.5,-1],[0.75,0],[1,1],[1.25,1],[1.5,-1]],
    nn_047: [[0,1],[0.25,-4],[0.5,4],[0.75,-1],[1,1]],
    nn_048: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1]],
    nn_049: [[0,2],[0.5,1],[1,-2],[1.5,1],[2,1]],
    nn_053: [[0,-1],[1.5,-1],[2.5,1],[3,1],[3.25,-1],[3.5,-4],[3.75,2],[4.75,1],[5,1],[5.25,1]],
    nn_054: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,0],[1.5,-1],[2.5,-1],[4,3],[4.25,0]],
    nn_055: [[0,1],[0.5,-1],[1,1],[1.5,-1],[2,-1],[2.5,1],[3,1],[3.5,1]],
    nn_056: [[0,-6],[0.25,-1],[1.25,7],[1.5,0],[3,-1],[3.25,0],[3.75,1]],
    nn_057: [[0,-1],[0.25,-1],[1.25,-2],[1.5,0],[2.5,0],[3.5,3],[4.5,-4]],
    nn_058: [[0,1],[0.25,-1],[1.25,0],[1.5,-1],[1.75,1]],
    nn_059: [[0,1],[0.25,-2],[0.5,1],[0.75,-2],[1,1],[1.25,-2],[1.5,1],[1.75,-2],[2,2],[2.25,1],[2.5,1],[2.75,1]],
    nn_061: [[0,-4],[1.5,-3],[2,-1],[2.5,1],[3,-2],[3.5,-1],[4,-1]],
    nn_063: [[0,-4],[0.25,3],[0.5,-1],[0.75,1],[1,1]],
    nn_064: [[0,1],[0.25,-8],[1.75,1],[2,1],[2.25,1],[2.5,1],[2.75,1],[3,1],[3.25,1],[3.5,1],[3.75,1]],
    nn_066: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,1]],
    nn_068: [[0,2],[0.5,-1],[1,1],[1.5,-1],[2,-1],[2.5,2]],
    nn_070: [[0,0],[1,-2],[2,2],[2.5,2],[3.5,-1],[4.5,-1],[5.5,1],[6.5,-1],[7.5,3]],
    nn_071: [[0,-1],[0.5,-1],[1,1],[2.5,-1],[3,1],[4.5,1],[5,0],[5.5,-1]],
    nn_072: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,-1],[1.5,2]],
    nn_075: [[0,1],[1.5,-1],[2.5,-1],[3.5,0],[4.5,1],[6,1],[7.5,-1]],
    nn_076: [[0,-2],[0.25,-1],[0.5,-1],[0.75,4],[1,0],[2.5,-1]],
    nn_078: [[0,-1],[0.5,-1],[1,-1],[1.5,-1],[2,-1],[2.5,0],[3,-1],[3.5,-7],[4,11],[4.5,1]],
    nn_079: [[0,-2],[0.25,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,0],[1.75,4],[2.25,2]],
    nn_080: [[0,1],[1.5,-2],[3.5,-1],[5,-1],[6.5,0]],
    nn_081: [[0,0],[0.25,2],[0.5,1],[0.75,2],[1,-1],[1.25,-1],[1.5,-3],[1.75,2]],
    nn_082: [[0,1],[0.25,-2],[0.75,-1],[1,1],[1.25,0],[1.5,3],[2,1],[2.25,1]],
    nn_083: [[0,-1],[0.25,-2],[0.5,-1],[0.75,-3],[1,-1],[1.25,-2],[1.5,-1],[1.75,-3]],
    nn_085: [[0,-2],[0.25,1],[0.75,-4],[1.25,2],[1.5,2],[1.75,1],[2.25,-1],[2.5,-1],[2.75,0]],
    nn_086: [[0,-8],[1.5,2],[1.75,1],[2,1],[2.25,1],[2.5,1],[2.75,1],[3,1],[3.25,1],[3.5,2],[3.75,1]],
    nn_087: [[0,-1],[0.25,0],[0.5,-1],[0.75,0],[1,-2],[1.25,1],[1.5,-1],[1.75,-1]],
    nn_089: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1]],
    nn_090: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1],[1.75,-1]],
    nn_092: [[0,2],[0.25,1],[0.5,-3],[0.75,2],[1,1],[1.25,1],[1.5,1]],
    nn_093: [[0,-2],[0.25,-1],[0.5,-2],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1]],
    nn_095: [[0,-1],[0.25,2],[0.5,1],[1,1],[1.5,-1]],
    nn_096: [[0,-1],[0.25,-2],[0.5,2],[1.5,-1],[1.75,-1],[2,-1],[2.25,1],[2.5,1],[2.75,1],[3,1]],
    nn_097: [[0,-1],[1,-1],[2,-1],[2.25,-2],[3.75,2],[5.75,2],[6,-1],[6.25,0],[6.5,1]],
    nn_098: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,1],[1.75,1],[2,1],[2.25,1],[2.5,1],[2.75,1]],
    nn_099: [[0,1],[0.25,1],[0.5,2],[0.75,-1],[1,2]],
    nn_100: [[0,-1],[0.5,-1],[1,-1],[1.5,-1],[2,1],[2.5,-1],[3,-1],[3.5,-1],[4,-1]],
    nn_101: [[0,-1],[1,0],[1.5,-1],[1.75,1],[2,1]],
    nn_102: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,1],[1.75,1]],
    nn_103: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,3],[1.5,2]],
    nn_106: [[0,-3],[0.25,0],[0.5,2],[0.75,-1],[1,1]],
    nn_107: [[0,2],[0.5,-1],[1,-1],[1.5,-1],[2,-1],[2.5,-1],[3,1],[3.5,-2]],
    nn_108: [[0,-1],[0.25,1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,5]],
    nn_109: [[0,2],[0.25,-1],[0.75,-4],[2.75,0],[3.75,-1],[5.75,3]],
    nn_110: [[0,-1],[0.25,1],[0.5,-2],[0.75,1],[1,1],[1.25,-3]],
    nn_112: [[0,-1],[1,-1],[2,2],[2.25,-3],[3.75,-1]],
    nn_113: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-2],[1.75,1],[2,-1],[2.25,-1],[2.5,-1],[2.75,-1]],
    nn_114: [[0,0],[0.25,-1],[0.5,-1],[0.75,1],[1,-2],[1.25,3],[1.5,-4]],
    nn_115: [[0,-1],[0.25,-1],[0.5,1],[0.75,-2],[1,1],[1.25,-2]],
    nn_116: [[0,1],[0.25,-2],[0.5,1],[0.75,-1],[1,1],[1.25,-2]],
    nn_118: [[0,1],[0.25,-2],[0.5,1],[0.75,-1],[1.25,2]],
    nn_120: [[0,-1],[0.5,1],[1,-2],[1.5,1],[2,1]],
    nn_121: [[0,11],[0.25,1],[1.25,-5],[1.75,1],[2.25,0],[2.5,0],[2.75,1],[3,2],[3.25,2]],
    nn_122: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,-4],[1.5,1],[1.75,0],[2,2],[2.25,2]],
    nn_123: [[0,3],[1,1],[1.5,-4],[2.5,4],[3,0],[3.5,-2],[4.5,-1],[5.5,0],[6.5,1],[7,2],[7.5,0]],
    nn_124: [[0,1],[1,-1],[1.5,-1],[2,1],[3,1],[3.25,1]],
    nn_125: [[0,1],[0.25,-3],[0.5,3],[0.75,-1],[1,1],[1.25,-1],[1.5,1]],
    nn_126: [[0,1],[0.25,-2],[0.5,1],[0.75,0],[1,-2],[1.25,1],[1.5,1],[1.75,1],[2,-3]],
    nn_127: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,0]],
    nn_128: [[0,0],[0.25,-4],[0.75,1],[1,1],[1.25,1],[1.5,-2]],
    nn_129: [[0,-2],[0.5,-1],[1,1],[1.5,-4],[2,7],[2.5,1],[3,1],[3.5,-5],[4,5],[4.5,0],[5,1]],
    nn_130: [[0,-1],[0.25,-1],[0.5,-2],[0.75,-1],[1,4],[1.5,-1],[2,0]],
    nn_131: [[0,-1],[1.5,-1],[2.5,-1],[4,0],[4.25,2]],
    nn_132: [[0,-1],[0.25,-1],[0.5,-2],[0.75,0],[1,-1],[1.25,-2],[1.5,-1],[1.75,-1],[2,0]],
    nn_133: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,2],[1.25,-1]],
    nn_136: [[0,-1],[0.25,-1],[0.5,1],[0.75,-3],[1,2],[1.25,-2]],
    nn_137: [[0,0],[1.5,1],[3.5,1],[5,3],[5.5,-4]],
    nn_138: [[0,2],[0.25,2],[0.5,-1],[0.75,1],[1,0]],
    nn_139: [[0,-2],[0.25,2],[0.5,0],[0.75,-1],[1.75,-1],[2.25,1]],
    nn_140: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,0]],
    nn_143: [[0,-1],[0.25,-1],[0.75,-1],[1,-1],[1.5,-1],[1.75,-1],[2,-1],[2.25,6],[2.5,-1]],
    nn_147: [[0,-2],[1,1],[1.5,-2],[3,1],[3.5,1],[4.5,1]],
    nn_148: [[0,-1],[1,-1],[1.5,-1],[2,1],[2.5,0],[4,2]],
    nn_149: [[0,1],[0.5,0],[1,-1],[2,-1],[3,1],[3.5,1]],
    nn_150: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1]],
    nn_151: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,2]],
    nn_155: [[0,1],[0.25,1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,1],[1.75,-1]],
    nn_156: [[0,-1],[0.5,-1],[1,-1],[1.5,1],[2,1],[3,1]],
    nn_157: [[0,3],[0.25,-2],[1.25,0],[1.75,0],[2.25,1],[2.75,1],[3.75,-3],[4.75,1],[5,2],[5.25,-4]],
    nn_158: [[0,-2],[0.25,1],[0.5,1],[1,1],[1.5,-1],[1.75,1]],
    nn_159: [[0,-1],[0.25,-1],[1.25,-1],[1.5,2],[2.5,-1],[2.75,0],[4.25,-1],[4.5,0],[5,2],[6,0]],
    nn_160: [[0,-1],[0.5,-1],[1,-1],[1.5,-1],[2,1],[2.5,1]],
    nn_162: [[0,-2],[0.25,-2],[0.5,-1],[0.75,-1],[1,-1]],
    nn_164: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1]],
    nn_165: [[0,2],[0.5,1],[2,1],[2.5,1],[3,0],[3.25,2]],
    nn_166: [[0,1],[0.25,-1],[0.5,1],[0.75,-3],[1,0],[1.25,1],[1.5,2]],
    nn_167: [[0,-2],[0.5,-4],[1,4],[2.5,1],[3,1],[3.5,1]],
    nn_168: [[0,-1],[0.25,-1],[0.5,1],[0.75,-2],[1,1],[1.25,1],[1.5,1]],
    nn_169: [[0,1],[0.25,1],[0.5,1],[0.75,0],[1.25,2],[1.5,2],[1.75,1]],
    nn_170: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-2],[1.25,0],[1.5,1],[1.75,1],[2,4],[2.25,0]],
    nn_172: [[0,-2],[1.5,1],[1.75,1],[2,0],[2.5,-2],[3.5,-1],[4.5,-2],[5.5,5],[7,0]],
    nn_173: [[0,1],[0.25,-2],[0.5,1],[0.75,-2],[1,1],[1.25,-3]],
    nn_177: [[0,0],[0.25,2],[0.75,1],[1.25,1],[1.75,-1]],
    nn_178: [[0,-1],[0.25,1],[0.5,-1],[0.75,-1],[1,1]],
    nn_179: [[0,1],[0.5,-1],[1.5,-2],[2.5,1],[3,1],[3.5,1],[4.5,-1],[5.5,-11],[6,10],[6.25,2]],
    nn_182: [[0,1],[0.5,-5],[0.75,4],[1,1],[1.25,1],[1.5,1]],
    nn_183: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,5],[1.25,-2],[2.25,1],[2.5,1]],
    nn_184: [[0,1],[0.5,-1],[1,2],[1.5,-1],[2,1]],
    nn_186: [[0,3],[0.5,1],[0.75,2],[1,0],[1.25,1]],
    nn_188: [[0,1],[0.25,-2],[0.5,1],[0.75,0],[1,1]],
    nn_190: [[0,-1],[0.25,-2],[0.5,1],[0.75,1],[1,1]],
    nn_193: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[2,0],[2.25,-1],[2.5,1]],
    nn_194: [[0,-1],[0.25,-1],[1.75,1],[2,-1],[2.25,-1],[2.5,1]],
    nn_195: [[0,-1],[0.5,-2],[1,-1],[1.5,0],[2,0],[2.5,1],[3,1]],
    nn_196: [[0,-2],[0.25,0],[0.5,0],[0.75,2],[1.25,1],[1.5,1],[1.75,1]],
    nn_198: [[0,-1],[0.25,1],[0.5,-2],[0.75,0],[1,-1],[1.25,-1],[1.5,-1],[1.75,2],[2,-1],[2.25,-2],[2.5,1]],
    nn_199: [[0,-1],[0.5,1],[1,1],[1.5,-1],[2.5,-1],[3,-1],[3.5,-1],[4,-1],[4.5,4]],
    nn_200: [[0,-2],[0.25,-2],[0.5,1],[0.75,1],[1,0],[1.25,2]],
    nn_201: [[0,-1],[1,-1],[1.5,2],[2.5,-1],[3.5,-1]],
    nn_203: [[0,1],[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,-1],[2.25,0]],
    nn_204: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1]],
    nn_206: [[0,-1],[0.25,0],[0.5,-1],[1.5,-1],[1.75,-1],[2,-1],[2.25,1]],
    nn_207: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,2],[1.25,6]],
    nn_208: [[0,-1],[0.25,-2],[0.5,3],[0.75,0],[1,-1],[1.25,1],[1.5,-1],[1.75,-1],[2,-1],[2.25,-3]],
    nn_209: [[0,1],[0.25,-1],[0.5,2],[0.75,-1],[1,1],[1.25,-2],[1.5,2]],
    nn_210: [[0,2],[1,-1],[3,-1],[4.5,1],[6.5,0]],
    nn_211: [[0,-1],[0.5,1],[1,-1],[1.5,-1],[2,1],[2.5,1],[3,0]],
    nn_212: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,0]],
    nn_213: [[0,-1],[2,-1],[3,-1],[4.5,3],[5.5,-1],[6.5,0],[7.5,1]],
    nn_214: [[0,2],[0.25,-1],[0.5,1],[0.75,1],[1,0]],
    nn_215: [[0,1],[0.25,-1],[0.5,0],[1,-3],[1.5,1]],
    nn_218: [[0,-1],[0.5,1],[1,-1],[1.5,1],[2.5,-1],[3,1],[3.25,-1]],
    nn_219: [[0,-1],[0.25,1],[0.5,-1],[1,1],[1.25,-1],[1.75,-2],[2.25,0]],
    nn_220: [[0,1],[0.25,3],[0.5,-3],[0.75,-1],[1,3],[1.25,1]],
    nn_221: [[0,-1],[0.5,-2],[1,1],[1.5,1],[2.5,-1],[3.5,1],[4.5,-5]],
    nn_222: [[0,1],[0.5,0],[1.5,1],[2,-1],[3,1]],
    nn_224: [[0,-2],[0.25,-1],[0.5,-2],[0.75,-1],[1,0],[1.25,-1],[1.75,5],[3.25,0]],
    nn_225: [[0,3],[0.25,-1],[0.5,-2],[1,1],[1.25,1],[1.5,1],[1.75,-3]],
    nn_226: [[0,1],[0.5,-2],[2,1],[2.25,1],[2.75,0],[4.25,-1],[4.75,1],[5,0]],
    nn_228: [[0,-1],[0.25,-4],[0.5,2],[0.75,1],[1,1],[1.25,1]],
    nn_229: [[0,-1],[1,0],[1.25,-1],[2.75,-1],[3.25,0],[4.75,1],[5.25,1],[5.75,1]],
    nn_231: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,1]],
    nn_232: [[0,-1],[0.25,-4],[2.25,5],[2.75,-1],[4.25,1]],
    nn_233: [[0,1],[0.5,-1],[1,1],[1.5,1],[2,-1],[3,-1],[3.5,1],[4,0],[5,0],[5.5,0],[6,1]],
    nn_234: [[0,-1],[0.25,1],[0.5,0],[1.5,-1],[1.75,-1],[2,1]],
    nn_235: [[0,-1],[1,-1],[2,0],[3,1],[4,1]],
    nn_238: [[0,-1],[1,1],[1.5,0],[3,1],[3.5,-1]],
    nn_239: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,1],[1.25,0]],
    nn_241: [[0,-4],[0.25,-1],[0.5,0],[0.75,1],[1,4],[1.25,-10],[2.25,10],[2.5,0]],
    nn_242: [[0,0],[0.5,1],[1,-1],[2,5],[3,0],[3.5,-2],[3.75,-3]],
    nn_243: [[0,-2],[0.25,1],[0.75,-1],[1.25,1],[1.5,-1],[1.75,-1],[2,1],[2.5,1],[3,1]],
    nn_244: [[0,0],[1,-1],[1.25,2],[1.5,0],[2,-1],[3,-1],[4,1]],
    nn_245: [[0,-1],[0.25,-1],[0.75,-1],[1,-1],[1.25,1]],
    nn_246: [[0,-1],[1,-5],[2.5,4],[3,-1],[3.5,-9],[4,2],[4.5,1],[5,4],[5.5,-5],[6.5,1],[7,1],[7.5,-1]],
    nn_247: [[0,3],[0.25,2],[0.5,1],[1,1],[1.25,-2],[1.75,1],[2,1],[2.5,1]],
    nn_248: [[0,-2],[0.5,1],[1,1],[1.5,1]],
    nn_249: [[0,0],[0.25,-1],[0.5,-11],[0.75,10],[1,-1]],
    nn_250: [[0,0],[0.25,-1],[0.5,-8],[0.75,8],[1,1]],
    nn_251: [[0,-1],[0.5,1],[1,-2],[1.5,1],[2,1],[2.5,-1]],
    nn_252: [[0,0],[0.25,-1],[0.5,-1],[0.75,-2],[1,1],[1.25,1],[1.5,1],[1.75,1]],
    nn_253: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,1],[1.75,-1],[2,1]],
    nn_254: [[0,-1],[0.5,-1],[1,-1],[1.5,2],[2,-1],[2.5,-1],[3,-1],[3.5,1],[5,-1],[6.5,-1],[7,-1]],
    nn_256: [[0,1],[0.5,-1],[0.75,-1],[1,1],[1.25,-1],[1.75,-1],[2.25,-1],[2.75,-2],[3.75,1],[4.25,4]],
    nn_258: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,0]],
    nn_260: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,1]],
    nn_264: [[0,-1],[0.5,1],[1,1],[1.5,-1],[2.5,0],[3,1],[3.5,1],[4,0]],
    nn_265: [[0,1],[2,1],[4,-1],[5.5,0],[7.5,-1]],
    nn_266: [[0,10],[0.25,1],[0.5,1],[0.75,1],[1.25,-13]],
    nn_267: [[0,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,-1],[1.75,1]],
    nn_268: [[0,-14],[0.25,14],[0.5,-1],[0.75,1],[1,-1],[1.25,1],[1.5,0]],
    nn_269: [[0,-1],[0.5,-1],[1,0],[1.5,1],[2.5,1]],
    nn_270: [[0,0],[1,-5],[2,4],[2.5,1],[3.5,0],[4,-1],[5,1],[6,0],[6.5,-1],[7.5,-1]],
    nn_271: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,0],[1.25,1]],
    nn_273: [[0,-1],[0.5,-1],[1,-2],[2,2],[3,1],[3.5,1],[3.75,0],[5.75,0]],
    nn_274: [[0,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1]],
    nn_276: [[0,0],[1.5,-1],[3,0],[4,-4],[5.5,-1],[6,1],[7.5,1]],
    nn_277: [[0,6],[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,1]],
    nn_278: [[0,-1],[0.5,-1],[1.5,0],[3,1],[3.5,1]],
    nn_279: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,-1]],
    nn_280: [[0,0],[1,1],[1.5,-2],[3,1],[3.5,0],[5,1],[6,1],[7,-1]],
    nn_281: [[0,-3],[0.25,-1],[0.75,1],[1.25,-2],[1.5,2],[1.75,0],[2,1],[2.25,1],[2.5,1]],
    nn_282: [[0,3],[1.5,-5],[3,5],[4,-1],[6,-1],[7,0]],
    nn_283: [[0,-3],[0.25,-1],[0.5,1],[0.75,-1],[1,-4]],
    nn_284: [[0,1],[0.25,-1],[0.75,1],[1,-1],[1.5,1],[1.75,-1],[2,1]],
    nn_286: [[0,0],[1,1],[1.25,1],[1.5,1],[1.75,0],[2,2],[2.25,1]],
    nn_287: [[0,1],[1,1],[1.5,-2],[2,1],[2.5,1],[3,1],[3.5,-3],[4,1],[4.5,-1],[5,3]],
    nn_288: [[0,-1],[0.25,0],[0.5,-1],[0.75,-1],[1,1],[1.25,1]],
    nn_290: [[0,-2],[0.25,-1],[0.5,1],[0.75,0],[1,1],[1.25,1]],
    nn_291: [[0,-2],[0.25,-1],[0.5,-2],[0.75,0],[1,2],[1.25,1]],
    nn_297: [[0,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,-1],[1.75,0]],
    nn_298: [[0,0],[0.25,-1],[0.5,-1],[0.75,1],[1.25,1]],
    nn_300: [[0,-2],[0.25,-1],[0.5,-1],[0.75,1],[1,0],[1.25,1],[1.5,1],[1.75,-1],[2,2],[2.25,-2]],
    nn_301: [[0,0],[1,1],[1.25,-1],[2.25,1],[2.5,2]],
    nn_303: [[0,-1],[0.25,0],[0.5,-2],[0.75,1],[1,1],[1.25,1]],
    nn_304: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1]],
    nn_305: [[0,1],[0.5,-1],[0.75,-1],[1,1],[1.25,-1],[1.5,-1],[1.75,-9]],
    nn_306: [[0,1],[0.5,1],[0.75,-3],[1.25,3],[1.5,0]],
    nn_307: [[0,-1],[0.25,-1],[0.5,-1],[0.75,0],[1,2]],
    nn_308: [[0,1],[0.5,2],[1,2],[1.25,0],[1.5,-1],[1.75,1]],
    nn_309: [[0,1],[0.25,2],[0.5,6],[0.75,1],[1.25,1],[1.5,1],[1.75,0]],
    nn_310: [[0,1],[0.25,-2],[0.5,-2],[0.75,1],[1,1],[1.25,1],[1.5,-7]],
    nn_312: [[0,1],[0.25,-5],[0.75,4],[1,-1],[1.5,1],[2,1]],
    nn_313: [[0,-2],[0.25,-2],[0.5,3],[0.75,0],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,-1],[2.25,1],[2.5,0],[2.75,-1]],
    nn_314: [[0,1],[0.25,1],[0.5,0],[0.75,-2],[1,1],[2,1]],
    nn_315: [[0,-1],[0.25,1],[0.5,-2],[0.75,1],[1,1],[1.25,1],[1.5,0]],
    nn_316: [[0,-1],[0.25,-1],[0.5,2],[0.75,1],[1,1],[1.25,1]],
    nn_318: [[0,0],[0.25,0],[0.5,0],[0.75,1],[1,1],[1.25,-2],[1.5,1],[1.75,-1],[2,-3],[2.25,2],[2.5,3]],
    nn_319: [[0,7],[0.5,1],[0.75,-1],[1,1],[1.25,1]],
    nn_320: [[0,-2],[0.25,2],[0.5,-2],[0.75,0],[1.25,1],[1.5,1]],
    nn_321: [[0,0],[0.5,2],[1,2],[1.5,-1],[2,-1],[2.5,1],[3,1]],
    nn_323: [[0,1],[0.25,1],[0.5,1],[0.75,2],[1,0],[1.25,1],[1.5,1]],
    nn_324: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-9],[1,7],[1.25,0],[1.5,0]],
    nn_325: [[0,-1],[0.5,1],[1,-2],[1.5,0],[2,-1],[2.5,1],[3,1],[3.5,1]],
    nn_326: [[0,1],[1.5,0],[2.5,1],[3.5,-1],[4.5,-1],[6,1]],
    nn_327: [[0,-1],[0.25,-1],[0.75,-1],[1.25,-8],[2.25,6],[2.5,0],[3.5,1],[3.75,1],[4,1],[4.25,1],[4.5,1]],
    nn_328: [[0,1],[0.5,0],[1,-2],[2.5,1],[3,1],[3.5,-1],[4,-1],[4.5,0],[6,1],[6.5,1],[7,-1],[7.5,-1]],
    nn_329: [[0,-1],[0.5,1],[1,-1],[1.5,1],[2,1]],
    nn_330: [[0,-1],[0.25,1],[0.75,-3],[1.25,2],[1.5,0],[2,1],[2.25,-1]],
    nn_333: [[0,0],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1]],
    nn_334: [[0,-1],[0.25,0],[0.5,-1],[0.75,-2],[1.25,0],[1.5,-2],[1.75,-1],[2,-1],[2.25,-1],[2.5,-1],[2.75,2]],
    nn_336: [[0,2],[0.5,-1],[1,-1],[1.5,1],[1.75,1],[2,1],[2.25,1],[2.5,1],[2.75,1]],
    nn_339: [[0,-1],[0.5,-1],[2,0],[3.5,1],[3.75,-1],[4,2]],
    nn_340: [[0,0],[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,1]],
    nn_341: [[0,-1],[0.5,-2],[1.5,3],[2,-1],[2.25,1]],
    nn_342: [[0,-1],[0.25,1],[1.25,-1],[1.5,-1],[1.75,1]],
    nn_343: [[0,-1],[0.25,-1],[0.5,-2],[0.75,0],[1,-1]],
    nn_344: [[0,0],[0.5,-2],[1.5,1],[2,1],[2.5,1],[3,-1],[3.5,-2],[5,1],[5.5,1],[6.5,-1],[7,1]],
    nn_345: [[0,1],[0.5,1],[1,-1],[2,-1],[2.5,1],[3,1],[3.5,1]],
    nn_347: [[0,-1],[0.5,-1],[1,1],[2,1],[2.5,-1]],
    nn_348: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1],[1.75,-1],[2,-1],[2.25,-1],[2.5,-1],[2.75,-1]],
    nn_349: [[0,-1],[1,1],[1.5,-1],[2,-1],[2.5,0]],
    nn_351: [[0,-1],[0.5,1],[1,1],[1.5,5],[1.75,0]],
    nn_352: [[0,1],[1,-2],[1.5,1],[2,-2],[2.5,1],[3,2]],
    nn_353: [[0,-1],[0.25,-1],[0.5,-1],[0.75,2],[1,1]],
    nn_356: [[0,1],[1.5,1],[2,-1],[2.25,1],[2.5,-1],[2.75,-1],[3.25,-2],[4.75,2],[5.25,-3]],
    nn_357: [[0,-1],[1,-1],[1.5,1],[2,-1],[3,-1],[3.5,-1],[4.5,-1],[5,-1],[5.5,3]],
    nn_359: [[0,0],[0.5,-1],[1,1],[1.25,-2],[1.75,1],[2,1],[2.25,-1],[3.25,1],[3.75,-2],[4.25,1],[4.75,1],[5.25,1]],
    nn_360: [[0,8],[0.25,1],[0.5,3],[0.75,1],[1,1]],
    nn_361: [[0,-1],[0.5,1],[1.5,-1],[1.75,1],[2,-1],[2.25,-1],[3.25,-1],[3.5,2],[4,-2],[4.25,-1],[4.5,1]],
    nn_362: [[0,2],[0.25,-2],[0.5,1],[0.75,1],[1,1]],
    nn_363: [[0,-2],[1,-3],[2.5,1],[3.5,1],[4,2],[4.5,1]],
    nn_364: [[0,1],[1,1],[2,0],[2.5,-1],[3,1],[3.25,1],[3.5,-1]],
    nn_365: [[0,-5],[0.25,-1],[0.5,1],[0.75,-1],[1,0],[1.25,6],[1.5,-3],[1.75,1],[2,-3]],
    nn_367: [[0,1],[0.5,3],[1,1],[1.5,-1],[2.5,-1],[4,1],[5,1],[6,1],[6.25,0]],
    nn_370: [[0,-1],[0.25,1],[0.5,-1],[0.75,-4],[1,-1],[1.25,-1],[1.5,-1],[1.75,6],[2,2]],
    nn_372: [[0,-1],[0.5,1],[1,-3],[1.5,1],[2,1],[2.5,1]],
    nn_373: [[0,-1],[0.5,-11],[1,11],[1.25,1],[2.25,-1]],
    nn_375: [[0,1],[1,1],[2,-1],[3.5,0],[4.5,-1],[5,2],[6,1],[7,-4]],
    nn_376: [[0,1],[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,-1],[1.5,-1],[1.75,1]],
    nn_377: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-2],[1,0]],
    nn_379: [[0,-1],[0.25,-2],[0.5,-1],[0.75,-1],[1,2],[1.25,3],[2.25,-1],[2.5,-1],[2.75,1]],
    nn_380: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,1]],
    nn_381: [[0,4],[0.25,5],[0.5,-1],[0.75,-8],[1.25,8],[1.5,-1],[1.75,1],[2,-1],[2.25,1]],
    nn_382: [[0,-1],[1.5,-1],[2,1],[2.5,0],[4,1]],
    nn_383: [[0,-1],[0.25,-2],[0.75,-1],[1,-1],[1.25,4]],
    nn_384: [[0,0],[0.5,-2],[1,-2],[1.5,3],[2.5,1],[3,-1],[3.5,1],[4,-1]],
    nn_385: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,1]],
    nn_386: [[0,0],[0.25,-1],[0.75,0],[1,-1],[1.25,1],[1.5,0],[1.75,-1],[2,1],[2.25,-1],[2.5,-1],[2.75,1],[3,2]],
    nn_387: [[0,2],[0.5,0],[1,-2],[2.5,0],[3.5,-1],[4,1],[4.5,-3],[6.5,-2],[6.75,5],[7,0]],
    nn_388: [[0,-2],[0.25,-1],[0.5,-1],[0.75,-1],[1,5]],
    nn_389: [[0,-2],[1.5,1],[2,1],[2.5,1],[3,-1],[3.5,-2]],
    nn_390: [[0,-1],[0.25,1],[0.5,-2],[0.75,-1],[1,-1]],
    nn_391: [[0,0],[0.5,1],[1.5,1],[2.5,2],[3.5,-1]],
    nn_392: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,11]],
    nn_395: [[0,-1],[0.25,1],[0.5,-2],[0.75,1],[1,1]],
    nn_396: [[0,3],[0.25,-5],[1.25,1],[1.5,2],[1.75,2],[2,-1],[2.25,0],[3.25,1]],
    nn_397: [[0,1],[0.25,1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,1],[1.75,-3]],
    nn_399: [[0,-1],[0.5,1],[1,1],[1.5,0],[1.75,-1]],
    nn_400: [[0,7],[0.5,-11],[1,11],[1.25,1],[1.5,-1],[1.75,0],[2,-6],[2.25,6],[2.5,0],[2.75,0],[3,1]],
    nn_402: [[0,-1],[0.25,1],[0.75,-1],[1.25,-1],[1.5,1]],
    nn_403: [[0,3],[1,1],[1.25,1],[1.5,2],[1.75,0],[2,3]],
    nn_404: [[0,-1],[0.25,-1],[0.5,-1],[0.75,2],[1,1]],
    nn_405: [[0,1],[0.5,-1],[1,1],[1.5,2],[1.75,1]],
    nn_407: [[0,2],[0.25,-1],[0.5,-3],[0.75,-1],[1,1],[1.25,-1],[1.5,-2]],
    nn_409: [[0,-1],[0.5,-1],[1.5,-1],[2.5,0],[4,-7],[5,7]],
    nn_410: [[0,1],[0.5,1],[1,1],[1.25,-5],[2.25,0],[2.5,2],[2.75,-2],[3.75,3],[4,-3],[4.5,0],[4.75,0],[5,5]],
    nn_411: [[0,-2],[0.5,2],[1.5,-1],[2,1],[2.5,-1],[3,1]],
    nn_412: [[0,-1],[0.25,1],[0.5,2],[0.75,1],[1,-1]],
    nn_413: [[0,0],[0.25,-1],[0.5,-2],[0.75,1],[1,1],[1.25,0],[1.5,1],[1.75,2]],
    nn_414: [[0,1],[0.5,-5],[1,3],[1.5,1],[3,1]],
    nn_415: [[0,0],[1,-1],[3,-1],[3.25,1],[3.5,-1],[3.75,1],[4,-1],[4.25,1],[4.5,-1],[4.75,1],[5,0],[5.25,1]],
    nn_416: [[0,-1],[1.5,1],[3,-1],[4.5,-1],[5,1],[6.5,1],[7.5,-1]],
    nn_417: [[0,-1],[1,-1],[2,-1],[2.25,-2],[3.25,1],[3.5,1],[3.75,1],[4,1],[4.25,1]],
    nn_418: [[0,1],[0.25,-1],[0.5,1],[0.75,-3],[1,-2],[1.5,-2],[1.75,-1],[2.25,0]],
    nn_419: [[0,-4],[0.25,4],[0.5,1],[0.75,-1],[1,1]],
    nn_422: [[0,7],[0.25,1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,-1],[1.75,-1],[2,1],[2.25,0],[2.5,1],[2.75,1]],
    nn_423: [[0,1],[0.5,1],[1,0],[1.5,-1],[2,0],[2.25,-1],[3.25,-1],[3.75,1],[4,1],[4.5,0],[5,1]],
    nn_424: [[0,-5],[0.25,-1],[0.5,1],[0.75,-1],[1,1]],
    nn_426: [[0,-1],[0.25,-3],[0.5,-1],[0.75,-2],[1,-1],[1.25,-2],[1.5,-1]],
    nn_427: [[0,1],[0.5,1],[1,1],[1.5,2],[2,1]],
    nn_430: [[0,-3],[0.25,-1],[0.5,-2],[0.75,2],[1,2],[1.25,-1],[1.5,-1],[1.75,2],[2,1],[2.25,1],[2.5,1]],
    nn_431: [[0,-1],[0.25,-1],[0.5,2],[0.75,-1],[1,-1],[1.25,1],[1.5,1]],
    nn_432: [[0,-2],[0.5,-1],[1,1],[1.25,-2],[1.75,1],[2,0],[2.25,2],[2.5,-1],[3,-1]],
    nn_433: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,1]],
    nn_434: [[0,-1],[0.25,-4],[0.5,5],[0.75,-1],[1,-1]],
    nn_435: [[0,-1],[0.5,-3],[2,3],[2.25,0],[2.5,1]],
    nn_436: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,-1],[1.75,-1]],
    nn_438: [[0,1],[0.5,1],[2.5,1],[3.5,-2],[5.5,-1],[6,3]],
    nn_439: [[0,2],[0.5,0],[1,-1],[2,-1],[3,-1],[4,-1],[4.5,4],[5,-4],[5.5,0],[6.5,-3]],
    nn_440: [[0,0],[0.25,-1],[0.5,-1],[1,1],[1.5,-1],[1.75,-1],[2,3]],
    nn_442: [[0,-2],[1,1],[1.5,1],[2.5,-1],[3,1]],
    nn_443: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,1],[1.75,-1],[2,1]],
    nn_444: [[0,-1],[0.25,-2],[0.5,-2],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1]],
    nn_445: [[0,-1],[0.5,-1],[1,-1],[1.5,-2],[3,0],[4.5,-1],[5,-1],[5.5,-2],[6,0],[6.5,-2],[7,1],[7.5,-2]],
    nn_446: [[0,0],[0.5,2],[1,1],[1.5,-1],[2,1],[2.25,1],[2.5,1]],
    nn_447: [[0,-1],[0.5,1],[0.75,1],[1,0],[1.25,1],[1.5,0],[1.75,1],[2,1],[2.25,1],[2.5,0]],
    nn_448: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,-2],[1.75,-2],[2,-1],[2.25,-1],[2.5,1],[2.75,1]],
    nn_449: [[0,-1],[0.25,0],[0.5,-1],[0.75,-3],[1,-1],[1.25,-2]],
    nn_450: [[0,1],[0.25,0],[1.25,-1],[1.5,-1],[1.75,-1],[2,-2],[2.25,-2],[2.5,-1],[2.75,-1],[3,-1]],
    nn_452: [[0,-1],[1.5,-1],[2,-1],[3,1],[3.5,0],[4.5,1],[5,1]],
    nn_453: [[0,-2],[0.5,1],[1,1],[1.5,-1],[3,1],[4,0]],
    nn_454: [[0,0],[0.5,-1],[1,-1],[1.5,-1],[2,-1],[2.5,-3]],
    nn_457: [[0,-1],[0.25,1],[0.5,-1],[0.75,-1],[1,-1],[1.25,1],[1.5,1],[2,1]],
    nn_458: [[0,-1],[0.25,1],[0.5,-1],[0.75,-1],[1,1]],
    nn_459: [[0,0],[1,3],[1.25,-1],[3.25,0],[3.75,3],[4.25,-2],[5.75,-1],[6,1],[6.25,2],[6.75,1]],
    nn_460: [[0,-3],[0.25,2],[1.25,0],[1.75,1],[2,1]],
    nn_461: [[0,0],[0.25,0],[0.5,1],[0.75,1],[1,-3],[1.25,0],[1.5,1],[2,1],[2.25,1],[2.5,1]],
    nn_462: [[0,-1],[1,-1],[2.5,1],[3,-2],[4,1],[4.5,1],[5,0]],
    nn_464: [[0,3],[0.25,-1],[0.5,-2],[0.75,0],[1,3],[1.25,1]],
    nn_465: [[0,0],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1]],
    nn_466: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,1],[1.75,1]],
    nn_467: [[0,0],[0.5,-1],[0.75,1],[1.25,-14],[1.75,13]],
    nn_469: [[0,-2],[0.5,0],[1,-3],[1.5,0],[1.75,2],[2.25,1],[2.75,-1],[3.25,-2],[3.75,2],[4.25,1],[4.75,-3],[5.25,0]],
    nn_470: [[0,1],[0.25,4],[0.5,-5],[0.75,1],[1,-1]],
    nn_471: [[0,3],[1,0],[2.5,-5],[3.5,1],[4,3],[5,-1]],
    nn_473: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,-1]],
    nn_475: [[0,-1],[1.5,2],[3,0],[4.5,1],[6,-1]],
    nn_476: [[0,-1],[0.5,1],[1,-2],[2,1],[2.25,-1],[2.75,1]],
    nn_477: [[0,-1],[0.5,-1],[1,0],[2,0],[2.5,1],[3.5,-1],[4,1]],
    nn_478: [[0,-1],[1,-1],[1.5,2],[2.5,-1],[4,-1]],
    nn_479: [[0,-2],[0.25,-2],[0.5,-1],[0.75,-1],[1,-1],[1.25,2],[1.5,-1],[1.75,-1],[2,-1],[2.25,-1],[2.5,1]],
    nn_480: [[0,-1],[0.25,-1],[0.5,2],[0.75,0],[1,9]],
    nn_481: [[0,-1],[0.25,1],[0.75,-1],[1,-8],[2,9]],
    nn_482: [[0,0],[0.5,-1],[1,-1],[2,1],[3,1],[4,-1],[5,-1],[6,1],[7,-1]],
    nn_483: [[0,1],[0.25,-3],[0.5,0],[0.75,-2],[1,-1],[1.25,-1],[1.5,-3]],
    nn_484: [[0,-1],[0.25,-6],[0.5,5],[0.75,-3],[1,-2],[1.25,-1],[1.5,0],[1.75,-1],[2,-2],[2.25,-1]],
    nn_485: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1],[2,1]],
    nn_486: [[0,0],[0.25,2],[0.5,0],[0.75,1],[1,1],[1.25,1],[1.5,-1],[1.75,1]],
    nn_487: [[0,-2],[0.25,1],[0.5,-1],[0.75,2],[1,1],[1.25,2]],
    nn_488: [[0,-3],[0.5,4],[0.75,1],[2.25,-1],[3.75,0],[5.25,1],[6.75,2]],
    nn_489: [[0,0],[1.5,-5],[2.5,1],[2.75,1],[3,1],[3.25,1],[3.5,1],[3.75,0]],
    nn_490: [[0,0],[0.25,-2],[0.75,1],[1.25,-2],[1.75,1]],
    nn_492: [[0,2],[0.5,-2],[1,-3],[1.5,5],[2,-1],[3.5,-1],[4,1],[4.5,-1],[5,-2],[6.5,1],[7,-1],[7.5,2]],
    nn_493: [[0,-3],[0.25,0],[0.5,2],[0.75,0],[1,-1],[1.25,0],[1.5,1],[1.75,1],[2,-1],[2.25,1]],
    nn_496: [[0,1],[1,-1],[1.5,3],[2,-3],[3.5,1],[4,-1],[4.5,1],[5,-1],[5.5,1],[6,-1],[6.5,1],[7.5,-1]],
    nn_497: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1]],
    nn_498: [[0,-1],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1],[2,1],[2.25,1]],
    nn_500: [[0,2],[0.25,-4],[0.5,1],[0.75,-6],[1,3],[1.25,1],[1.5,1],[1.75,-1]],
    nn_501: [[0,-1],[0.25,-2],[0.5,-1],[0.75,2],[1,2],[1.25,-1],[1.5,-1],[1.75,2],[2,-1]],
    nn_502: [[0,-1],[0.25,-1],[0.5,2],[0.75,-6],[1.25,2],[1.5,-1],[1.75,-2],[2,-1]],
    nn_503: [[0,0],[1,-2],[3,0],[3.5,1],[4.5,0],[5,1],[5.25,-1],[6.25,-2],[7.25,1],[7.5,1]],
    nn_504: [[0,-1],[0.25,-1],[0.5,2],[0.75,-1],[1,2],[1.25,-1]],
    nn_505: [[0,1],[0.25,-1],[0.5,-2],[0.75,3],[1,1]],
    nn_506: [[0,-1],[1,1],[2.5,-1],[3,-1],[3.5,-1],[4.5,-1],[5,-1],[5.5,0],[6,-1],[6.5,-2],[7,2],[7.5,-1]],
    nn_507: [[0,-3],[0.25,1],[0.5,-1],[0.75,1],[1,2],[1.25,2]],
    nn_508: [[0,2],[1.5,0],[1.75,-2],[2.75,1],[3,1],[3.25,1],[3.5,-2],[4,-1],[4.25,1],[4.5,1],[5.5,1],[5.75,1]],
    nn_509: [[0,-1],[0.5,0],[2,-1],[3,2],[3.5,-1],[4,1]],
    nn_510: [[0,-1],[1,1],[2.5,-1],[2.75,1],[4.25,-1],[5.25,0],[6.75,-3],[7.25,-1],[7.5,1]],
    nn_511: [[0,-1],[1.5,-1],[2,1],[2.5,1],[3,-1],[4.5,1]],
    nn_512: [[0,1],[0.25,-2],[0.5,1],[0.75,-2],[1,1],[1.25,-3]],
    nn_513: [[0,-1],[1.5,0],[2.5,-1],[3.5,1],[4.5,-2],[6,2]],
    nn_518: [[0,-3],[0.25,1],[0.5,1],[1,1],[1.25,-1]],
    nn_519: [[0,1],[0.5,-2],[1.5,-3],[3.5,0],[4.5,1],[5,3]],
    nn_520: [[0,1],[0.25,-3],[0.5,-1],[0.75,-1],[1,5]],
    nn_521: [[0,-2],[0.5,3],[2,1],[2.5,2],[3,1],[3.5,1],[4,1],[4.5,1],[5,1]],
    nn_522: [[0,1],[0.25,1],[0.5,-1],[0.75,1],[1,1],[1.25,1]],
    nn_524: [[0,-4],[1,2],[1.5,-1],[2,-1],[2.5,1],[3,2]],
    nn_526: [[0,0],[0.5,1],[1,-1],[1.5,-1],[3,1],[3.5,1]],
    nn_528: [[0,0],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,2],[1.75,-2]],
    nn_529: [[0,1],[0.25,1],[0.5,0],[0.75,-7],[1,5],[1.25,2]],
    nn_530: [[0,1],[1,-1],[2,2],[3,0],[3.5,-2],[4.5,-1],[5.5,1],[6,1],[6.5,1]],
    nn_534: [[0,1],[0.5,-5],[1,-1],[1.5,1],[1.75,1],[2,1],[2.25,1],[2.5,1],[2.75,1]],
    nn_535: [[0,-4],[0.5,4],[1,-1],[2,-1],[2.25,-1]],
    nn_538: [[0,1],[2,0],[2.5,-2],[4,0],[4.25,1],[5.75,-1],[6.75,1]],
    nn_540: [[0,1],[0.25,1],[0.5,1],[0.75,3],[1,2],[1.25,2]],
    nn_541: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-2],[1,2],[1.25,2]],
    nn_542: [[0,0],[0.25,3],[0.5,1],[0.75,-1],[1,-1],[1.25,1],[1.5,-3],[1.75,4],[2,1]],
    nn_544: [[0,2],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,3],[1.75,2]],
    nn_546: [[0,-4],[0.5,0],[1,4],[1.5,1],[2.5,-1]],
    nn_549: [[0,4],[0.5,1],[1,-1],[1.5,1],[2,-1],[2.5,1],[3.5,0],[4,2]],
    nn_552: [[0,-1],[0.5,-1],[1,-1],[1.5,2],[3,1],[3.5,-1],[4,-1],[4.5,-1],[5,1],[5.5,1],[6,1]],
    nn_553: [[0,0],[0.25,-1],[1.75,1],[2.25,-1],[2.5,1],[3.5,-2],[3.75,-2]],
    nn_554: [[0,-2],[0.25,-1],[1.25,0],[2.25,0],[2.5,2],[2.75,-1],[3.75,-1],[4,1],[5,0],[6,1],[6.25,1]],
    nn_555: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,1],[1.25,-1],[1.75,-2]],
    nn_557: [[0,-2],[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,1],[1.5,0],[1.75,1],[2,0],[2.25,1],[2.5,1],[2.75,0]],
    nn_558: [[0,5],[1,1],[2,-1],[3,-1],[4,-1],[4.5,1],[5,1],[5.5,1]],
    nn_559: [[0,-1],[0.5,-1],[1,1],[1.5,-1],[2.5,1],[3,1]],
    nn_560: [[0,-1],[0.25,1],[0.5,-1],[0.75,0],[1,1]],
    nn_561: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,1]],
    nn_562: [[0,-1],[0.5,-1],[1,1],[2,0],[2.5,-1],[3,1],[3.5,-1],[4.5,1],[5,1]],
    nn_563: [[0,0],[0.5,-1],[1,-1],[1.5,3],[3,-1]],
    nn_564: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.5,-1],[2,-1],[2.25,-1],[2.5,-1],[2.75,-1],[3,-1]],
    nn_566: [[0,-1],[1.5,-1],[2,-1],[2.5,3],[3,-1],[3.5,-1],[4,-1],[4.5,-1]],
    nn_567: [[0,-2],[0.25,-1],[0.5,-4],[0.75,6],[1.25,1],[1.5,1],[1.75,1]],
    nn_569: [[0,-3],[0.5,1],[0.75,-1],[1,1],[1.25,-5]],
    nn_570: [[0,1],[0.5,-1],[1,1],[1.5,-1],[2,0]],
    nn_571: [[0,-1],[0.5,1],[1,-2],[1.25,1],[1.5,-2],[2,1],[2.25,-3],[2.5,4],[2.75,1],[3,-1]],
    nn_573: [[0,-1],[0.25,2],[0.5,1],[1,0],[1.25,1],[1.75,1],[2,0],[2.25,1],[2.75,-1],[3,1],[3.25,1],[3.5,1]],
    nn_574: [[0,1],[0.5,-1],[1,2],[2.5,0],[3.5,-2],[5,0],[6.5,2],[7,-3]],
    nn_575: [[0,-1],[0.25,0],[1.75,1],[2,-1],[2.25,-1],[3.25,1],[4.25,1]],
    nn_576: [[0,-2],[0.25,2],[0.5,-3],[0.75,1],[1,1],[1.25,1]],
    nn_577: [[0,2],[0.25,-1],[0.5,-2],[0.75,2],[1,-1],[1.25,1],[1.5,1]],
    nn_578: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,-1],[1.25,-2],[1.5,1],[1.75,-2]],
    nn_579: [[0,-3],[1.5,1],[2,-1],[4,1],[4.5,-1],[6,0],[6.5,3],[7,-3]],
    nn_580: [[0,1],[1,-1],[1.5,-1],[2,-1],[2.5,0],[3,2]],
    nn_583: [[0,-1],[0.5,-1],[1,1],[1.25,-1],[1.5,1],[1.75,-1]],
    nn_584: [[0,-1],[1,-4],[2,5],[2.5,0],[3.5,-1]],
    nn_585: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,-7]],
    nn_586: [[0,0],[0.5,-2],[1,0],[1.25,1],[1.5,-1],[1.75,-1],[2,1],[2.25,1],[2.75,1],[3.25,1],[3.75,0]],
    nn_589: [[0,-2],[0.25,-1],[1.75,1],[2.25,2],[3.75,-1]],
    nn_591: [[0,-1],[0.25,-1],[0.5,-2],[0.75,1],[1,1],[1.25,0],[1.5,1],[1.75,1],[2,1]],
    nn_592: [[0,0],[1,-1],[1.5,1],[2,-1],[3,1],[3.5,1],[4,-3],[4.5,3]],
    nn_593: [[0,-1],[0.5,-1],[1.5,2],[2.5,-1],[2.75,-1],[3,-1],[3.25,1],[3.5,1],[3.75,-1]],
    nn_594: [[0,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,2]],
    nn_595: [[0,-1],[0.5,-1],[1,1],[1.5,-1],[2,1],[3,-1],[3.5,1],[4,-1],[5,1],[5.5,-1],[6.5,1],[7,1]],
    nn_596: [[0,-3],[0.5,1],[0.75,-2],[1.25,-1],[1.5,-1],[2,-2]],
    nn_597: [[0,-1],[1,1],[2,1],[3,-1],[4,-1],[5,1],[6,-1],[7,0]],
    nn_598: [[0,7],[0.25,-1],[0.75,1],[1.25,-1],[2.25,-7]],
    nn_599: [[0,3],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,3]],
    nn_600: [[0,0],[1.5,-1],[2,-1],[2.5,1],[4,-1],[6,-1],[6.5,-1]],
    nn_601: [[0,0],[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,1]],
    nn_602: [[0,2],[0.5,1],[1,0],[1.25,-1],[1.5,-1],[2,1]],
    nn_603: [[0,-3],[0.25,0],[0.5,2],[1,-2],[1.5,-1],[1.75,-1]],
    nn_604: [[0,0],[1.5,1],[1.75,2],[2.25,-1],[2.75,-1],[3,-1],[3.25,-1],[3.5,1],[3.75,1],[4.25,1]],
    nn_605: [[0,2],[1,1],[2,-1],[2.25,-1],[2.75,-1],[3,-2],[4,2],[5.5,0],[6.5,-1],[7,1]],
    nn_606: [[0,-1],[2,-1],[2.25,-1],[2.75,-2],[3.25,5]],
    nn_607: [[0,1],[0.25,-1],[0.5,1],[0.75,-5],[1,3],[1.25,-3]],
    nn_608: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,1]],
    nn_609: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,0],[1.25,-1],[1.5,1],[1.75,-1],[2,-1],[2.25,1]],
    nn_611: [[0,-1],[0.25,-1],[0.5,1],[0.75,0],[1,1]],
    nn_612: [[0,-1],[0.25,-1],[0.5,-2],[0.75,-1],[1,3],[1.5,1]],
    nn_615: [[0,-7],[0.5,1],[0.75,4],[1,3],[1.5,0],[1.75,0],[2.75,-1]],
    nn_617: [[0,-2],[0.25,-3],[0.5,-1],[0.75,-2],[1,0],[1.25,1],[1.5,-1],[1.75,-1],[2,8],[2.25,0]],
    nn_618: [[0,1],[1,1],[1.5,-1],[2,-1],[2.5,-1],[3,1],[3.5,1],[4,1]],
    nn_619: [[0,-1],[0.5,-1],[1,1],[1.5,-1],[2,1],[2.25,1],[2.75,1]],
    nn_620: [[0,-1],[0.25,-1],[0.5,1],[0.75,1],[1,0]],
    nn_621: [[0,-3],[0.25,-2],[0.5,-1],[0.75,-1],[1,-2],[1.25,-1]],
    nn_622: [[0,1],[1.5,3],[1.75,1],[2.25,-1],[2.5,-3],[2.75,0],[3,1],[3.25,2],[3.5,1],[3.75,-1]],
    nn_623: [[0,1],[0.25,-1],[0.5,-1],[0.75,-2],[1,1],[1.25,0],[1.5,1],[1.75,1],[2,-1],[2.25,-2],[2.5,1],[2.75,0]],
    nn_624: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,-4],[1.25,4]],
    nn_627: [[0,-2],[0.25,1],[0.5,1],[0.75,0],[1.25,0],[2.25,-1],[2.5,1],[2.75,1]],
    nn_630: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,0],[1.25,1],[1.5,1],[1.75,0]],
    nn_631: [[0,-1],[1,-4],[2.5,1],[2.75,1],[3,1],[3.25,1],[3.5,1]],
    nn_632: [[0,-3],[0.25,0],[0.5,1],[0.75,1],[1,-1],[1.25,1]],
    nn_633: [[0,-1],[1,1],[1.25,1],[1.75,1],[2.25,-1],[2.5,-1],[3,-1],[3.25,1],[3.75,1],[4.25,1],[4.75,0],[5.25,0]],
    nn_634: [[0,-9],[0.25,7],[0.5,1],[0.75,1],[1,-1],[1.25,1],[1.5,-7]],
    nn_635: [[0,0],[0.25,1],[0.5,1],[0.75,1],[1,1],[1.25,1],[1.5,1],[1.75,1],[2,1],[2.25,1]],
    nn_636: [[0,1],[0.25,-1],[0.75,-4],[1,4],[1.25,0],[1.5,-7],[1.75,-4],[2,-1],[2.25,12],[2.5,0]],
    nn_637: [[0,-1],[0.5,-1],[1,1],[1.5,-1],[2,-1],[2.5,-1],[3,-1],[3.5,-1],[4,6]],
    nn_638: [[0,0],[0.25,1],[0.5,1],[0.75,1],[1,2],[1.25,0],[1.5,-1],[1.75,-1],[2,2]],
    nn_640: [[0,-3],[1.5,3],[2.5,-1],[3.5,0],[4.5,-2],[5.5,-1]],
    nn_642: [[0,-1],[0.5,1],[1,-1],[1.5,0],[2,1],[2.5,-1],[3,1],[3.5,1],[4,0]],
    nn_643: [[0,-2],[0.25,1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-2],[1.75,-1],[2,-1],[2.25,-1],[2.5,-1],[2.75,-1]],
    nn_644: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,5],[1.5,-3],[2,2]],
    nn_645: [[0,1],[0.25,0],[0.5,1],[0.75,-1],[1,-1],[1.25,1],[1.5,1],[1.75,0],[2,1],[2.25,1],[2.5,0]],
    nn_647: [[0,-1],[1,-2],[1.5,2],[3,0],[4,1]],
    nn_648: [[0,-1],[1.5,1],[1.75,0],[3.25,0],[3.5,-1],[5,1],[5.25,-1],[6.25,-10],[6.5,10]],
    nn_649: [[0,1],[0.25,-4],[0.5,1],[1,3],[1.25,-1]],
    nn_651: [[0,-3],[1.5,0],[3,1],[4.5,3],[6,1],[7.5,-3]],
    nn_652: [[0,-5],[0.25,-1],[0.5,6],[0.75,-1],[1,1]],
    nn_653: [[0,1],[0.5,1],[0.75,-1],[1,1],[1.25,0],[1.5,-1],[1.75,1],[2,0],[2.25,-1],[2.5,1],[2.75,0]],
    nn_654: [[0,-1],[0.25,-1],[1.25,-1],[2.25,-2],[3.25,0],[3.5,-1],[4,-1],[4.25,-1],[4.5,-1],[5,-1],[5.25,0]],
    nn_655: [[0,0],[1,1],[1.25,0],[1.5,-1],[2,1],[2.25,-1],[2.5,-1],[2.75,-1],[3,1]],
    nn_656: [[0,-3],[0.25,-1],[0.5,-5],[0.75,12],[1,-1],[1.25,1]],
    nn_657: [[0,-2],[0.5,-1],[1,-2],[1.5,2],[2,1],[2.5,1],[3,1]],
    nn_659: [[0,0],[0.5,-1],[1,-1],[1.5,-1],[2,1],[2.5,0],[3,1],[3.25,1]],
    nn_660: [[0,0],[1,-2],[3,1],[4.5,-1],[6,-1]],
    nn_661: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,2],[1.75,-4],[2,-1],[2.25,2],[2.5,5]],
    nn_662: [[0,1],[1,-1],[1.5,-1],[2,1],[2.25,-1],[2.5,2],[2.75,-1],[3.75,-2],[4.75,1],[5,3],[6.5,0],[7,-2]],
    nn_663: [[0,1],[0.25,-9],[0.5,5],[0.75,1],[1,1],[1.25,1],[1.5,1]],
    nn_664: [[0,-1],[0.25,1],[0.5,2],[0.75,-3],[1.25,1]],
    nn_666: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,0],[1.5,2]],
    nn_667: [[0,-1],[0.5,1],[1.5,-2],[2,1],[3,1]],
    nn_669: [[0,-1],[0.25,-1],[0.5,1],[0.75,-2],[1,1]],
    nn_671: [[0,0],[0.25,-1],[1.25,1],[1.75,-1],[2,1],[2.25,0],[3.25,-2],[4.75,1],[5,-1],[5.25,1],[5.75,1]],
    nn_672: [[0,10],[0.25,-1],[0.5,1],[0.75,1],[1,1],[1.25,-1],[1.5,1],[1.75,-12],[2,0],[2.25,0],[2.5,0]],
    nn_673: [[0,-1],[0.5,-1],[1,-1],[1.5,-1],[2,-1],[2.5,4],[3.5,0]],
    nn_675: [[0,1],[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,1],[1.5,1]],
    nn_676: [[0,0],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1]],
    nn_678: [[0,-1],[0.5,1],[1,-1],[1.5,-1],[2,1],[2.5,1]],
    nn_680: [[0,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,-1]],
    nn_682: [[0,1],[0.25,0],[0.5,1],[0.75,1],[1,1]],
    nn_683: [[0,-2],[0.5,0],[1,-1],[3,1],[3.5,2]],
    nn_684: [[0,-1],[0.5,1],[2,-1],[2.5,2],[3,-1]],
    nn_687: [[0,-1],[1.5,0],[3.5,1],[5.5,-6],[6.5,7],[6.75,-7]],
    nn_689: [[0,-1],[0.5,-1],[1,-1],[1.5,0],[2,0],[2.5,-1],[3,-1],[3.5,1],[4.5,1]],
    nn_690: [[0,0],[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,1]],
    nn_693: [[0,-1],[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,1],[1.5,-1],[1.75,-1],[2,1],[2.25,-2],[2.5,-1]],
    nn_694: [[0,-1],[0.25,-1],[0.5,-1],[2,1],[2.25,1],[2.5,1]],
    nn_696: [[0,1],[0.5,1],[1,-2],[2,0],[3,1],[3.25,1],[3.5,1],[3.75,0]],
    nn_697: [[0,-4],[0.25,1],[0.75,1],[1,1],[1.25,1]],
    nn_699: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,-1]],
    nn_700: [[0,0],[0.25,-1],[1.25,-1],[1.5,-1],[1.75,0],[2,1],[2.25,1],[2.5,1]],
    nn_701: [[0,1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,1],[1.5,0],[1.75,2]],
    nn_702: [[0,-1],[0.5,1],[1,-2],[1.5,1],[2,-4],[3,2],[4,1],[5,1],[5.5,-1],[6,-1],[7,1]],
    nn_703: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1]],
    nn_705: [[0,-1],[0.5,-1],[1,1],[1.5,-1],[2.5,0],[3.5,1],[3.75,-2],[4,1],[4.25,2],[4.75,-1]],
    nn_706: [[0,1],[0.25,-1],[0.5,1],[0.75,-2],[1,1],[1.25,-3],[1.5,2],[1.75,-2]],
    nn_707: [[0,1],[0.25,1],[0.5,1],[0.75,1],[1,1]],
    nn_708: [[0,0],[0.25,2],[0.5,1],[1,-1],[2,1]],
    nn_710: [[0,-1],[0.25,-1],[0.5,-1],[1,-2],[2,0],[3,3],[3.5,-1],[4.5,1],[5.5,2]],
    nn_711: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,1]],
    nn_712: [[0,-2],[0.25,-2],[0.5,-1],[0.75,1],[1,2],[1.25,1],[1.5,1],[1.75,1]],
    nn_715: [[0,-1],[0.5,0],[1,1],[1.5,1],[2,3],[2.25,-9],[2.5,6]],
    nn_716: [[0,7],[0.25,0],[0.5,1],[0.75,-1],[1.75,-1],[2,-2],[2.25,2]],
    nn_718: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,1],[1.25,2]],
    nn_719: [[0,-3],[0.25,-1],[0.5,1],[0.75,1],[1,2],[1.25,-1]],
    nn_720: [[0,14],[0.25,-6],[0.5,1],[0.75,0],[1,-1],[1.25,-1]],
    nn_721: [[0,1],[0.25,1],[0.75,0],[1,-1],[1.25,-1],[1.5,1],[1.75,0],[2,3],[2.25,-4]],
    nn_723: [[0,-1],[0.5,-1],[1,-1],[1.5,-1],[2,2],[2.5,1]],
    nn_724: [[0,-1],[1,-1],[1.25,1],[1.5,-1],[1.75,1],[2,0],[2.25,-1],[2.5,-1],[2.75,1]],
    nn_725: [[0,-1],[1,1],[1.5,-1],[2.5,1],[2.75,-1],[3,1],[3.25,-1]],
    nn_726: [[0,3],[0.5,1],[1,1],[1.5,-9],[2,0]],
    nn_727: [[0,-1],[1.5,-1],[1.75,1],[2.25,1],[3.75,-1],[4.75,0],[5,1],[5.25,-4]],
    nn_728: [[0,0],[0.25,-1],[0.5,1],[0.75,-1],[1,-1]],
    nn_729: [[0,-1],[0.25,-1],[0.5,1],[0.75,1],[1,1],[1.25,1]],
    nn_730: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,-1],[1.25,1]],
    nn_731: [[0,-1],[0.25,-3],[0.5,1],[0.75,2],[1,1]],
    nn_732: [[0,0],[1,-1],[2,0],[3,-1],[3.5,-1],[4.5,6],[6,-1],[7,-1],[7.5,-1]],
    nn_733: [[0,7],[0.25,-3],[1.25,1],[1.5,1],[2,1]],
    nn_734: [[0,2],[0.25,1],[0.5,-1],[2.5,1],[2.75,-1],[3,1],[3.25,1],[3.5,-1],[3.75,0],[4,1],[4.25,-1],[4.5,0]],
    nn_735: [[0,1],[0.5,2],[0.75,1],[1,2],[1.25,1],[1.75,1]],
    nn_736: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-2],[1,0],[1.25,-2],[1.75,7]],
    nn_737: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1],[1.5,1],[1.75,-1],[2,1]],
    nn_738: [[0,-1],[0.5,1],[1,-1],[1.5,1],[2,0]],
    nn_739: [[0,1],[0.25,-2],[0.5,1],[0.75,-3],[1,3],[1.25,-1],[1.5,1]],
    nn_740: [[0,3],[0.25,1],[0.75,-1],[1.75,1],[2,-1],[2.25,1],[2.5,0],[3.5,-1],[5,1],[6,-12],[6.25,12]],
    nn_741: [[0,-2],[0.25,0],[0.5,-1],[0.75,-2],[1,-1],[1.25,-1],[1.5,4]],
    nn_743: [[0,-1],[0.5,1],[0.75,-1],[1.75,-4],[3.25,-1],[3.75,1]],
    nn_744: [[0,-3],[1.5,3],[2,-2],[3,1],[3.5,-1],[4,2],[4.5,-1],[5,-1],[6,1],[6.5,1],[7,0]],
    nn_745: [[0,1],[0.25,-2],[0.5,-3],[0.75,-1],[1,-1],[1.25,1],[1.5,-1],[1.75,0],[2,-2],[2.25,1],[2.5,-1]],
    nn_746: [[0,-1],[1.5,-1],[2,-1],[3.5,2],[4,-1],[6,2]],
    nn_747: [[0,1],[0.25,1],[0.5,-1],[0.75,-2],[2.25,-1],[4.25,2],[4.5,2],[4.75,2],[5,-1],[5.25,-1],[5.5,2],[5.75,-1]],
    nn_749: [[0,-3],[0.25,-1],[0.5,-5],[0.75,4],[1,3],[1.25,-1],[1.5,-1],[1.75,-1],[2,-1]],
    nn_750: [[0,-1],[1,-1],[2,-2],[3,3],[4,1],[5,-1],[6,-1],[7,1]],
    nn_751: [[0,-1],[0.5,1],[2,-1],[2.5,-2],[3,3],[3.5,-3]],
    nn_753: [[0,1],[1.5,0],[2,0],[2.25,1],[2.5,2],[2.75,1],[3.75,1],[4,1]],
    nn_754: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,-1]],
    nn_755: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,-1]],
    nn_756: [[0,-3],[0.25,1],[0.5,1],[0.75,1],[1,2]],
    nn_757: [[0,-1],[0.25,-2],[0.5,-1],[0.75,1],[1,3],[1.25,2]],
    nn_758: [[0,-2],[0.5,-1],[1,0],[1.5,3],[2,-2],[3.5,-1],[4,-1],[4.5,1],[5,1],[5.5,0]],
    nn_759: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,1]],
    nn_761: [[0,-1],[0.25,-1],[0.5,1],[0.75,1],[1,-2]],
    nn_762: [[0,-1],[1,1],[1.5,-1],[2,-1],[2.5,1],[3,0]],
    nn_763: [[0,-1],[0.25,-1],[0.5,0],[0.75,-1],[1,1],[1.25,0],[1.5,2]],
    nn_764: [[0,-1],[1,-4],[2.5,1],[2.75,3],[4.25,0],[4.75,1],[6.25,0]],
    nn_765: [[0,-1],[2,-1],[3,0],[3.5,-2],[5,1],[5.5,1]],
    nn_766: [[0,0],[1.5,2],[1.75,1],[3.25,1],[5.25,-1],[6.75,-1],[7.5,1]],
    nn_767: [[0,-1],[0.25,0],[0.5,-1],[0.75,2],[1,-2],[3,1]],
    nn_768: [[0,1],[0.25,0],[0.75,0],[2.75,1],[4.25,-1],[4.75,-1],[5.75,2],[7.25,-1],[7.5,1]],
    nn_770: [[0,1],[0.25,-1],[0.5,2],[1,0],[1.25,-3]],
    nn_771: [[0,-2],[0.25,-1],[0.5,-2],[0.75,-1],[1,-1],[1.25,-2],[1.5,-1],[1.75,1],[2,1],[2.25,3]],
    nn_773: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-2],[2,-2],[2.25,-2],[2.5,12]],
    nn_775: [[0,-1],[1,1],[3,0],[3.5,-2],[5.5,1]],
    nn_776: [[0,1],[0.25,-5],[0.75,-1],[1,3],[1.25,2],[1.5,1],[1.75,-1]],
    nn_777: [[0,-1],[0.25,-1],[0.5,1],[0.75,2],[1,-1]],
    nn_778: [[0,2],[0.25,-4],[0.5,2],[0.75,1],[2.75,-4],[3.25,1],[3.5,-1],[4,-1],[4.25,1]],
    nn_779: [[0,0],[0.25,-1],[0.75,-2],[1.25,4],[2.25,-1],[3.25,-1]],
    nn_780: [[0,0],[0.25,-3],[0.5,1],[0.75,-3],[1,0],[1.25,-2],[1.5,-1],[1.75,-1],[2,-1],[2.25,-1]],
    nn_783: [[0,-1],[2,1],[2.5,-1],[4.5,0],[5.5,1],[7.5,2]],
    nn_784: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,2],[1.25,-1]],
    nn_785: [[0,-2],[0.25,2],[1.75,-1],[2.25,-1],[2.5,1]],
    nn_786: [[0,-1],[0.25,-1],[0.75,-9],[2.25,1],[2.5,1],[2.75,1],[3,2],[3.25,0],[3.5,6],[3.75,0],[4,1]],
    nn_787: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1],[1.75,-1],[2,-1],[2.25,-1],[2.5,-1]],
    nn_788: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-2],[1,2],[1.25,1],[2.25,1],[2.5,1]],
    nn_789: [[0,-1],[0.25,-1],[0.75,1],[1,0],[1.5,-6],[2,-1],[2.25,-4]],
    nn_790: [[0,-1],[0.5,-1],[1.5,0],[2,0],[3,-1],[4,-2],[5,1],[5.5,-1],[6.5,3],[7.5,0]],
    nn_791: [[0,0],[0.5,0],[1.5,2],[2.5,-2],[4.5,1],[4.75,3],[6.25,1]],
    nn_792: [[0,-3],[1.5,1],[2,1],[2.5,-1],[3.5,1],[4,-4],[5,4]],
    nn_793: [[0,1],[0.5,-1],[1,1],[1.5,-1],[2.5,1],[2.75,-1],[3,-1],[3.5,0],[4,2]],
    nn_795: [[0,1],[0.5,-1],[1,1],[1.25,-1],[1.75,1],[2,1],[2.5,1]],
    nn_796: [[0,-1],[0.25,-2],[0.5,-1],[0.75,-1],[1,-2],[1.25,-1],[1.5,-1]],
    nn_797: [[0,9],[0.5,1],[2.5,0],[3,1],[3.5,1],[4,-3],[5,3],[6,0],[7,-2]],
    nn_798: [[0,-1],[1,1],[2.5,-1],[4,1],[5.5,1]],
    nn_800: [[0,2],[1,1],[2,-3],[3,2],[4,0],[5,0],[6,1],[7,-1]],
    nn_801: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,-2]],
    nn_802: [[0,-1],[0.5,0],[1,0],[2.5,1],[3,-1],[3.5,1],[4.5,-1],[5,1],[5.5,-5]],
    nn_803: [[0,1],[0.5,1],[1,1],[1.5,-2],[2,-1],[3.5,3],[4,-2],[5.5,1],[6,1],[6.5,1]],
    nn_804: [[0,1],[0.5,1],[1,1],[1.5,0],[2,1]],
    nn_805: [[0,0],[0.25,1],[0.5,1],[0.75,-1],[1,1],[1.25,2],[1.5,-12]],
    nn_808: [[0,-1],[0.25,-1],[0.5,2],[0.75,1],[1,1],[1.25,1]],
    nn_809: [[0,1],[1,-4],[2,4],[2.5,-1],[4,1]],
    nn_811: [[0,-1],[1,-1],[1.5,0],[2,-1],[2.5,-1]],
    nn_812: [[0,1],[0.25,0],[0.5,2],[0.75,2],[1,1],[1.25,2],[1.5,0],[2,1],[2.25,3]],
    nn_816: [[0,-2],[0.25,-2],[0.5,0],[0.75,-1],[1,1],[1.25,-1],[1.5,-1],[1.75,-1]],
    nn_817: [[0,-1],[0.25,-2],[0.5,-2],[0.75,-2],[1,-1],[1.25,-2],[1.5,-1],[1.75,-1]],
    nn_819: [[0,8],[0.25,1],[0.5,1],[0.75,0],[1,-10]],
    nn_821: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1.25,1],[1.75,1]],
    nn_822: [[0,-1],[0.25,0],[0.5,-2],[0.75,1],[1,1],[1.25,1]],
    nn_823: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1],[1.75,-1]],
    nn_824: [[0,1],[0.25,-1],[0.5,1],[0.75,1],[1,1],[1.25,-1]],
    nn_825: [[0,-2],[0.25,-1],[0.5,-3],[0.75,-1],[1,-1],[1.5,1],[1.75,1],[2,-6],[2.25,7]],
    nn_826: [[0,-2],[1.5,2],[2,-1],[2.5,1],[3,0]],
    nn_827: [[0,-1],[0.5,1],[1.5,-1],[2.5,-1],[3,1],[3.5,-1],[4.5,1],[5,1]],
    nn_829: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,-2],[1.5,1],[1.75,1],[2,-1],[2.25,1],[2.5,-1]],
    nn_830: [[0,1],[1,-1],[1.5,1],[2.5,0],[3.5,-1],[3.75,0],[4.75,1],[5.25,-1]],
    nn_831: [[0,-1],[0.25,1],[0.5,2],[1.5,2],[2,0]],
    nn_832: [[0,1],[0.25,1],[0.5,1],[0.75,0],[1,-1]],
    nn_833: [[0,-9],[0.25,10],[0.5,-1],[0.75,-1],[1,-1],[1.25,1],[1.5,-3],[1.75,2]],
    nn_834: [[0,-1],[1,1],[1.5,-2],[2,0],[2.5,-1],[2.75,0],[3.25,1],[3.5,1],[4.5,1]],
    nn_835: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,1],[1.5,1],[1.75,1],[2,1],[2.25,1]],
    nn_836: [[0,1],[0.25,-7],[1.75,1],[2,5],[2.25,-1],[2.5,2]],
    nn_837: [[0,0],[0.5,0],[1.5,3],[2.5,-1],[4.5,-2],[6,-1],[7,1]],
    nn_838: [[0,-1],[0.25,1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1]],
    nn_839: [[0,-1],[1,-1],[1.25,-1],[1.75,-1],[2.25,-1],[2.75,4],[3.75,-1],[4.25,1],[5.25,0]],
    nn_840: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,2]],
    nn_841: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-1],[1.5,-1],[1.75,-1],[2,-1],[2.25,-1],[2.5,-1]],
    nn_842: [[0,-1],[0.25,1],[0.5,0],[0.75,-1],[1.25,1],[1.75,0],[2,-1]],
    nn_844: [[0,-1],[0.25,1],[0.5,-1],[0.75,1],[1,-1],[1.25,-1],[1.5,1],[1.75,0]],
    nn_845: [[0,1],[0.25,1],[1.25,1],[2.25,0],[2.5,-3],[2.75,-1]],
    nn_846: [[0,1],[0.5,0],[1.5,-1],[2.5,-1],[3,1],[4,-1],[4.5,-1],[5,1],[6.5,-1],[7,1]],
    nn_848: [[0,-1],[0.25,-1],[0.5,-1],[0.75,-1],[1,-1],[1.25,-5]],
    nn_849: [[0,5],[0.25,-1],[0.5,1],[0.75,1],[1.25,-1],[1.5,-1],[1.75,0],[2.25,1],[2.5,1]],
    nn_850: [[0,1],[1.5,-2],[3,0],[4.5,1],[5,1],[6.5,-1]],
    nn_851: [[0,0],[0.5,-1],[1,-1],[1.5,-1],[2,1],[2.5,1],[3,1],[3.5,-1],[5,-4],[6.5,5],[7,-1]],
    nn_853: [[0,1],[0.25,-5],[0.5,0],[0.75,0],[1,-1],[1.25,1],[1.5,-2],[1.75,1],[2,-1],[2.25,-1],[2.5,-1],[2.75,2]],
    nn_854: [[0,-1],[0.25,-7],[0.5,6],[0.75,1],[1,1]],
    nn_855: [[0,-2],[1,0],[2,1],[3,1],[3.25,-1],[3.5,1],[3.75,-1]],
    nn_856: [[0,-1],[1,1],[2,0],[4,0],[5,-4],[6.5,2],[7,1]],
    nn_860: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,0],[2.5,-1]],
    nn_861: [[0,-1],[0.25,1],[0.5,-1],[0.75,-1],[1,2]],
    nn_862: [[0,1],[0.5,-1],[1,-1],[1.5,0],[2,-1],[3.5,1],[4,1],[4.5,1]],
    nn_863: [[0,-4],[1.5,2],[3,2],[4,0],[6,-1],[7.5,1]],
    nn_864: [[0,1],[0.25,-1],[0.5,1],[0.75,-2],[1,0]],
    nn_865: [[0,1],[0.25,-1],[0.5,1],[0.75,-1],[1,1],[1.25,-1]],
    nn_866: [[0,3],[0.5,-2],[0.75,0],[1.75,-1],[2.75,2],[3.25,-1],[3.75,1],[4.75,0],[5,0],[5.25,-3],[5.5,3]],
    nn_867: [[0,-1],[0.25,-1],[0.5,8],[0.75,-9],[1,-1],[1.25,1],[1.5,-4],[1.75,0],[2,13]],
    nn_869: [[0,-2],[0.5,-1],[1,-2],[1.5,-3],[2,-2],[2.5,-2],[3,0],[3.5,0],[4,-1],[4.5,0],[5,1]],
    nn_870: [[0,-1],[0.25,-1],[0.5,-1],[0.75,2],[1,-1],[1.25,-1],[1.5,-2]],
    nn_871: [[0,-1],[0.5,1],[0.75,-1],[1,-1],[2,0],[2.5,-1],[3.5,0]],
    nn_872: [[0,1],[0.5,-2],[1,1],[1.5,0],[2,1],[2.5,-1],[3,2]],
    nn_873: [[0,0],[0.25,1],[0.5,0],[0.75,1],[1,-1],[1.25,-1],[1.5,-1],[1.75,2],[2,1],[2.25,0]],
    nn_874: [[0,1],[0.5,-1],[1,1],[1.5,-1],[2,1],[2.5,1],[3,1]],
    nn_875: [[0,-3],[0.25,1],[0.5,-1],[0.75,-2],[1,-1],[1.25,-7]],
    nn_876: [[0,1],[0.25,-1],[0.5,1],[0.75,-2],[1,1],[1.25,1]],
    nn_877: [[0,-1],[0.25,-2],[0.5,1],[0.75,1],[1,1]],
    nn_878: [[0,1],[0.25,0],[0.5,1],[1.5,1]],
    nn_879: [[0,-1],[0.25,-1],[0.5,-1],[0.75,1],[1,1],[1.25,1]],
    nn_881: [[0,-1],[0.25,1],[0.5,-1],[0.75,-1],[1,1],[1.25,1]],
    nn_883: [[0,4],[0.5,-2],[1,0],[1.5,-1],[3,-1],[3.5,5]],
    nn_886: [[0,1],[1,1],[2,-1],[3,-1],[4,1],[5,-2],[6,-2],[7,4]],
    nn_888: [[0,-1],[0.25,-3],[1.25,-9],[1.5,3],[2,2],[2.25,1],[2.5,-1],[2.75,2],[3,1],[3.5,1],[3.75,1],[4,2]],
    nn_889: [[0,0],[0.25,-1],[0.5,-1],[0.75,-1],[1,3]],
    nn_890: [[0,-1],[0.25,-1],[1.25,-1],[2.75,-4],[4.25,2],[4.5,-2],[5.5,7],[5.75,0],[6.75,0],[7.5,-1]],
    nn_892: [[0,1],[0.25,-1],[0.5,1],[0.75,1],[1,-2],[1.5,1]],
    nn_893: [[0,-1],[1,0],[2,1],[2.5,-1],[3.5,0],[4.5,1],[5,-1],[5.25,-1],[5.5,2],[6,-1],[6.5,0]],
    nn_894: [[0,1],[0.25,-3],[0.5,-1],[0.75,1],[1,-1],[1.25,-3],[1.5,5],[1.75,-5]],
    nn_895: [[0,1],[0.5,-1],[0.75,-6],[1,5],[1.25,-1],[2.25,1],[2.75,2],[3.25,1],[3.75,0],[4.75,-1]],
    nn_896: [[0,-1],[0.25,-1],[0.5,-2],[0.75,-1],[1,-2],[1.25,-1],[1.5,-1],[1.75,-1]],
    nn_897: [[0,0],[0.5,1],[1,1],[1.5,1],[2,1]],
    nn_898: [[0,-3],[0.25,1],[0.5,0],[0.75,1],[1,-2],[1.25,-1],[1.5,2],[1.75,2]],
    nn_899: [[0,1],[0.25,1],[0.5,-1],[1,1],[1.25,-1],[1.5,1]],
  };

  /* 动机元信息：key → [中文名, 家族] */
  var MOTIF_META = {
    arch:['拱形','结构'], rise:['上行','结构'], fall:['下行','结构'], wave:['波浪','结构'],
    lilt:['摇曳','结构'], lull:['摇篮','结构'], march:['进行','结构'], play:['嬉游','结构'],
    classical:['分解和弦','结构'], ode:['颂歌','结构'], court:['宫廷','结构'], round:['循环','结构'],
    hover:['盘旋','结构'], sigh:['叹息','结构'], leap:['跳进','结构'], spiral:['螺旋','结构'],
    ripple:['涟漪','结构'], run:['跑动','结构'], bells:['钟鸣','结构'], question:['疑问','结构'],
    pendulum:['摆荡','结构'], drive:['推动','结构'], drift:['漂移','结构'], chime:['风铃','结构'],
    minuet:['小步舞曲','巴洛克'], spring:['春','巴洛克'], canon:['卡农','巴洛克'], airBach:['咏叹调','巴洛克'],
    badinerie:['嬉戏曲','巴洛克'], preludeC:['C大调前奏','巴洛克'], sarabande:['萨拉班德','巴洛克'],
    watermusic:['水上音乐','巴洛克'], hallelujah:['哈利路亚','巴洛克'], winter:['冬','巴洛克'],
    fugue:['赋格','巴洛克'], gigue:['吉格','巴洛克'], bourree:['布列','巴洛克'], allemande:['阿勒曼德','巴洛克'],
    chaconne:['恰空','巴洛克'], gavotte:['加沃特','巴洛克'], passacaglia:['帕萨卡利亚','巴洛克'],
    toccata:['托卡塔','巴洛克'], siciliano:['西西里','巴洛克'], solfeggietto:['急板练习','巴洛克'],
    concertoGrosso:['大协奏','巴洛克'], trio:['三重奏','巴洛克'], canzon:['坎佐纳','巴洛克'],
    turkish:['土耳其','古典'], elise:['致爱丽丝','古典'], moonlight:['月光','古典'], eineKleine:['小夜曲','古典'],
    twinkle:['小星星','古典'], surprise:['惊愕','古典'], emperor:['皇帝','古典'], symphony5:['命运','古典'],
    pastoral:['田园','古典'], pathetique:['悲怆','古典'], minuetG:['G大调小步舞','古典'], concerto21:['第21钢琴协奏','古典'],
    hornCall:['圆号','古典'], queenNight:['夜后','古典'], laCiDarem:['唐璜','古典'], sullAria:['费加罗','古典'],
    rondo:['回旋','古典'], sonatina:['小奏鸣','古典'], divertimento:['嬉游曲','古典'], fluteQuartet:['长笛四重','古典'],
    clarinetConcerto:['单簧管协奏','古典'], fidelio:['费德里奥','古典'], dieZauber:['魔笛','古典'],
    chopin:['肖邦夜曲','浪漫'], rain:['雨滴','浪漫'], swan:['天鹅','浪漫'], nutcrack:['胡桃夹子','浪漫'],
    brahms:['摇篮曲','浪漫'], schubert:['舒伯特','浪漫'], serenade:['小夜曲','浪漫'], aveMaria:['圣母颂','浪漫'],
    trout:['鳟鱼','浪漫'], traumerei:['梦幻曲','浪漫'], wildHorseman:['野骑士','浪漫'], happyFarmer:['快乐的农夫','浪漫'],
    liebestraum:['爱之梦','浪漫'], consolation:['安慰曲','浪漫'], wedding:['婚礼','浪漫'], springSong:['春之歌','浪漫'],
    humoresque:['幽默曲','浪漫'], newWorld:['新大陆','浪漫'], morning:['晨曲','浪漫'], mountainKing:['山魔','浪漫'],
    solveig:['索尔维格','浪漫'], barcarolle:['船歌','浪漫'], blueDanube:['蓝色多瑙河','浪漫'], radetzky:['拉德茨基','浪漫'],
    cancan:['康康','浪漫'], meditation:['泰伊丝冥想','浪漫'], pavaneFaure:['帕凡','浪漫'], sicilienne:['西西里舞曲','浪漫'],
    bolero:['波莱罗','浪漫'], hungarian:['匈牙利舞','浪漫'], polonaise:['波兰舞','浪漫'], waltzChopin:['圆舞曲','浪漫'],
    etudeTristesse:['离别曲','浪漫'], revolutionary:['革命','浪漫'], berceuse:['摇篮','浪漫'], mazurka:['玛祖卡','浪漫'],
    fantaisie:['即兴幻想','浪漫'], paganini:['帕格尼尼','浪漫'], romeo:['罗密欧','浪漫'], flowersWaltz:['花之圆舞','浪漫'],
    sugarPlum:['糖梅仙子','浪漫'], pianoConcertoTchaik:['第一钢琴协奏','浪漫'], polovtsian:['波罗维茨','浪漫'],
    promenade:['图画展览会','浪漫'], scheherazade:['天方夜谭','浪漫'], bumblebee:['野蜂飞舞','浪漫'],
    adagioBruch:['布鲁赫慢板','浪漫'], intermezzo:['间奏曲','浪漫'], brindisi:['饮酒歌','浪漫'],
    barberSeville:['塞维利亚理发','浪漫'], williamTell:['威廉退尔','浪漫'], gazza:['鹊贼','浪漫'], torero:['斗牛士','浪漫'],
    intermezzoCarmen:['卡门间奏','浪漫'], danceMacabre:['骷髅之舞','浪漫'], aquarium:['水族馆','浪漫'], elephant:['大象','浪漫'],
    slavonic:['斯拉夫舞','浪漫'], anitra:['安妮特拉','浪漫'], minuetBach:['巴赫小步舞','巴洛克'],
    k545:['K545','古典'], turkishMarch:['土耳其进行曲','古典'], lullabyBrahms:['勃拉姆斯摇篮','浪漫'],
    melancolie:['忧郁','浪漫'], nocturne:['夜曲','浪漫'], waltzFlowers:['花之圆舞曲','浪漫'],
    clair:['月光','印象'], gymnopedie:['吉诺佩蒂','印象'], gnossienne:['玄秘曲','印象'], arabesque:['阿拉伯风格','印象'],
    golliwog:['木偶步态','印象'], laFille:['亚麻色头发','印象'], voiles:['帆','印象'], jardins:['雨中花园','印象'],
    cathedrale:['沉没教堂','印象'], reverie:['梦幻','印象'], ravelPavane:['帕凡','印象'], boleroRavel:['波莱罗','印象'],
    jeuxDEau:['水之嬉','印象'], maMere:['鹅妈妈','印象'], tombeau:['库普兰之墓','印象'], miroirs:['镜','印象'], valseRavel:['圆舞曲','印象'],
    sakura:['樱花','东方'], jasmine:['茉莉花','东方'], springRiver:['春江花月夜','东方'], plum:['梅花三弄','东方'],
    kojo:['荒城之月','东方'], akatombo:['红蜻蜓','东方'], furusato:['故乡','东方'], takeda:['竹田子守歌','东方'],
    arirang:['阿里郎','东方'], doraji:['桔梗谣','东方'], erquan:['二泉映月','东方'], yangguan:['阳关三叠','东方'],
    highMountain:['高山流水','东方'], fisherboat:['渔舟唱晚','东方'], purpleBamboo:['紫竹调','东方'],
    goldenSnake:['金蛇狂舞','东方'], horseRace:['赛马','东方'], colorfulClouds:['彩云追月','东方'],
    moonPalace:['汉宫秋月','东方'], fengyang:['凤阳花鼓','东方'], xiaobaicai:['小白菜','东方'], liuyang:['浏阳河','东方'],
    kangding:['康定情歌','东方'], riverWater:['小河淌水','东方'], gada:['嘎达梅林','东方'], mujige:['牧歌','东方'],
    alamuhan:['阿拉木汗','东方'], wangchunfeng:['望春风','东方'], yuyehua:['雨夜花','东方'], diudiu:['丢丢铜','东方'],
    tianheihei:['天黑黑','东方'],
    irish:['爱尔兰民谣','世界'], habanera:['哈巴涅拉','世界'], danny:['伦敦德里小调','世界'], greensleeves:['绿袖子','世界'],
    auldLang:['友谊地久天长','世界'], amazingGrace:['奇异恩典','世界'], ohSusanna:['哦苏珊娜','世界'],
    campTown:['坎普镇','世界'], yankee:['扬基歌','世界'], frereJacques:['雅克兄弟','世界'], auClair:['月光下','世界'],
    surLePont:['桥上舞','世界'], marseillaise:['马赛曲','世界'], santaLucia:['圣塔露琪亚','世界'],
    osoleMio:['我的太阳','世界'], funiculi:['缆车','世界'], tarantella:['塔兰泰拉','世界'], bellaCiao:['啊朋友再见','世界'],
    kalinka:['卡林卡','世界'], troika:['三套车','世界'], volga:['伏尔加船夫','世界'], korobeiniki:['货郎','世界'],
    czardas:['查尔达什','世界'], laPaloma:['鸽子','世界'], cumparsita:['一步之遥','世界'], asturias:['阿斯图里亚斯','世界'],
    malaguena:['马拉加','世界'], granada:['格拉纳达','世界'], havaNagila:['哈瓦那吉拉','世界'], lorelei:['罗蕾莱','世界'],
    stilleNacht:['平安夜','世界'], jingleBells:['铃儿响叮当','世界'], homeRange:['牧场之家','世界'], redRiver:['红河谷','世界'],
    myBonnie:['我的邦妮','世界'], skyBoat:['天空之船','世界'], scotlandBrave:['苏格兰勇士','世界'],
    irishWasherwoman:['爱尔兰洗衣妇','世界'], swallowtail:['燕尾蝶','世界'], planxty:['奥卡罗兰','世界'], sanza:['桑扎','世界'],
    mapleLeaf:['枫叶拉格','拉格'], entertainer:['演艺人','拉格'], easyWinners:['轻松赢家','拉格'], stride:['跨步','拉格'],
    blues12:['十二小节蓝调','拉格'], boogie:['布吉','拉格'], cakewalk:['蛋糕步','拉格'], ragStride:['拉格跨步','拉格'],
    aveMariaGounod:['圣母颂','圣咏'], nimrod:['宁录','圣咏'], pomp:['威风凛凛','圣咏'], finlandia:['芬兰颂','圣咏'],
    moldau:['沃尔塔瓦','圣咏'], lark:['云雀','圣咏'], venus:['金星','圣咏'], jupiter:['木星','圣咏'], chorale:['众赞歌','圣咏'],
    amen:['阿门','圣咏'], gloria:['荣耀颂','圣咏'], teDeum:['感恩颂','圣咏'], weddingWagner:['婚礼合唱','圣咏'],
    requiemFaure:['安魂曲','圣咏'], inParadisum:['在天堂','圣咏'], organToccata:['管风琴托卡塔','圣咏'], lux:['光芒','圣咏'],
    brandenburg:['勃兰登堡','巴洛克'],
    airG:['G弦之歌','巴洛克'],
    largoHandel:['亨德尔广板','巴洛克'],
    littlePrelude:['小前奏曲','巴洛克'],
    handelSarabande:['亨德尔萨拉班德','巴洛克'],
    gigueSuite:['组曲吉格','巴洛克'],
    k331:['土耳其主题','古典'],
    springSonata:['春天奏鸣曲','古典'],
    haydnSerenade:['海顿小夜曲','古典'],
    aveVerum:['圣体颂','古典'],
    requiemMozart:['安魂曲','古典'],
    clementi:['克莱门蒂小奏鸣','古典'],
    beethovenMinuet:['贝多芬小步舞','古典'],
    gluckMelody:['格鲁克旋律','古典'],
    laCampanella:['钟','浪漫'],
    vocalise:['练声曲','浪漫'],
    ogrande:['我亲爱的爸爸','浪漫'],
    liebestod:['爱之死','浪漫'],
    tornaSurriento:['重归苏莲托','浪漫'],
    ketzer:['轻骑兵序曲','浪漫'],
    offenbach:['船歌','浪漫'],
    sousa:['星条旗进行曲','浪漫'],
    tannhauser:['唐豪瑟进行曲','浪漫'],
    anitraDance:['安妮特拉舞曲','浪漫'],
    faune:['牧神午后','印象'],
    desir:['欲望','印象'],
    butterfly:['梁祝','东方'],
    fisherSong:['渔光曲','东方'],
    bubugao:['步步高','东方'],
    xiyangyang:['喜洋洋','东方'],
    yaoDance:['瑶族舞曲','东方'],
    xiangjiang:['春到湘江','东方'],
    mumin:['牧民新歌','东方'],
    typhoon:['战台风','东方'],
    generalOrder:['将军令','东方'],
    satoNoAki:['里之秋','东方'],
    nanatsuNoKo:['七つの子','东方'],
    katyusha:['喀秋莎','世界'],
    laCucaracha:['蟑螂','世界'],
    grenadier:['掷弹兵','世界'],
    sakuraSakura:['樱花变奏','世界'],
    tiritomba:['提里托姆巴','世界'],
    erdbeer:['草莓山','世界'],
    pineappleRag:['凤梨拉格','拉格'],
    swipesy:['斯瓦普西','拉格'],
    gregorian:['格里高利圣咏','圣咏'],
    adoroTe:['我虔诚朝拜','圣咏'],
    sanctus:['圣哉经','圣咏'],
    real_albeniz_0:['阿尔贝尼斯实录','实录'],
    real_albeniz_1:['阿尔贝尼斯实录','实录'],
    real_albeniz_2:['阿尔贝尼斯实录','实录'],
    real_albeniz_3:['阿尔贝尼斯实录','实录'],
    real_albeniz_4:['阿尔贝尼斯实录','实录'],
    real_albeniz_5:['阿尔贝尼斯实录','实录'],
    real_albeniz_6:['阿尔贝尼斯实录','实录'],
    real_albeniz_7:['阿尔贝尼斯实录','实录'],
    real_albeniz_8:['阿尔贝尼斯实录','实录'],
    real_albeniz_9:['阿尔贝尼斯实录','实录'],
    real_bach_10:['巴赫实录','实录'],
    real_bach_11:['巴赫实录','实录'],
    real_bach_12:['巴赫实录','实录'],
    real_bach_13:['巴赫实录','实录'],
    real_bach_14:['巴赫实录','实录'],
    real_bach_15:['巴赫实录','实录'],
    real_beethoven_16:['贝多芬实录','实录'],
    real_beethoven_17:['贝多芬实录','实录'],
    real_beethoven_18:['贝多芬实录','实录'],
    real_beethoven_19:['贝多芬实录','实录'],
    real_beethoven_20:['贝多芬实录','实录'],
    real_beethoven_21:['贝多芬实录','实录'],
    real_beethoven_22:['贝多芬实录','实录'],
    real_beethoven_23:['贝多芬实录','实录'],
    real_beethoven_24:['贝多芬实录','实录'],
    real_beethoven_25:['贝多芬实录','实录'],
    real_beethoven_26:['贝多芬实录','实录'],
    real_beethoven_27:['贝多芬实录','实录'],
    real_beethoven_28:['贝多芬实录','实录'],
    real_beethoven_29:['贝多芬实录','实录'],
    real_beethoven_30:['贝多芬实录','实录'],
    real_beethoven_31:['贝多芬实录','实录'],
    real_beethoven_32:['贝多芬实录','实录'],
    real_beethoven_33:['贝多芬实录','实录'],
    real_beethoven_34:['贝多芬实录','实录'],
    real_burgmueller_35:['布格缪勒实录','实录'],
    real_burgmueller_36:['布格缪勒实录','实录'],
    real_burgmueller_37:['布格缪勒实录','实录'],
    real_burgmueller_38:['布格缪勒实录','实录'],
    real_burgmueller_39:['布格缪勒实录','实录'],
    real_burgmueller_40:['布格缪勒实录','实录'],
    real_burgmueller_41:['布格缪勒实录','实录'],
    real_chopin_42:['肖邦实录','实录'],
    real_chopin_43:['肖邦实录','实录'],
    real_chopin_44:['肖邦实录','实录'],
    real_chopin_45:['肖邦实录','实录'],
    real_chopin_46:['肖邦实录','实录'],
    real_chopin_47:['肖邦实录','实录'],
    real_chopin_48:['肖邦实录','实录'],
    real_chopin_49:['肖邦实录','实录'],
    real_chopin_50:['肖邦实录','实录'],
    real_chopin_51:['肖邦实录','实录'],
    real_chopin_52:['肖邦实录','实录'],
    real_chopin_53:['肖邦实录','实录'],
    real_chopin_54:['肖邦实录','实录'],
    real_chopin_55:['肖邦实录','实录'],
    real_chopin_56:['肖邦实录','实录'],
    real_chopin_57:['肖邦实录','实录'],
    real_chopin_58:['肖邦实录','实录'],
    real_chopin_59:['肖邦实录','实录'],
    real_chopin_60:['肖邦实录','实录'],
    real_chopin_61:['肖邦实录','实录'],
    real_chopin_62:['肖邦实录','实录'],
    real_chopin_63:['肖邦实录','实录'],
    real_chopin_64:['肖邦实录','实录'],
    real_chopin_65:['肖邦实录','实录'],
    real_chopin_66:['肖邦实录','实录'],
    real_chopin_67:['肖邦实录','实录'],
    real_chopin_68:['肖邦实录','实录'],
    real_chopin_69:['肖邦实录','实录'],
    real_chopin_70:['肖邦实录','实录'],
    real_chopin_71:['肖邦实录','实录'],
    real_chopin_72:['肖邦实录','实录'],
    real_chopin_73:['肖邦实录','实录'],
    real_chopin_74:['肖邦实录','实录'],
    real_chopin_75:['肖邦实录','实录'],
    real_chopin_76:['肖邦实录','实录'],
    real_chopin_77:['肖邦实录','实录'],
    real_chopin_78:['肖邦实录','实录'],
    real_chopin_79:['肖邦实录','实录'],
    real_christmas_80:['圣诞实录','实录'],
    real_christmas_81:['圣诞实录','实录'],
    real_christmas_82:['圣诞实录','实录'],
    real_christmas_83:['圣诞实录','实录'],
    real_clementi_84:['克莱门蒂实录','实录'],
    real_clementi_85:['克莱门蒂实录','实录'],
    real_clementi_86:['克莱门蒂实录','实录'],
    real_clementi_87:['克莱门蒂实录','实录'],
    real_clementi_88:['克莱门蒂实录','实录'],
    real_clementi_89:['克莱门蒂实录','实录'],
    real_clementi_90:['克莱门蒂实录','实录'],
    real_clementi_91:['克莱门蒂实录','实录'],
    real_clementi_92:['克莱门蒂实录','实录'],
    real_clementi_93:['克莱门蒂实录','实录'],
    real_clementi_94:['克莱门蒂实录','实录'],
    real_clementi_95:['克莱门蒂实录','实录'],
    real_clementi_96:['克莱门蒂实录','实录'],
    real_clementi_97:['克莱门蒂实录','实录'],
    real_clementi_98:['克莱门蒂实录','实录'],
    real_clementi_99:['克莱门蒂实录','实录'],
    real_clementi_100:['克莱门蒂实录','实录'],
    real_clementi_101:['克莱门蒂实录','实录'],
    real_clementi_102:['克莱门蒂实录','实录'],
    real_clementi_103:['克莱门蒂实录','实录'],
    real_clementi_104:['克莱门蒂实录','实录'],
    real_clementi_105:['克莱门蒂实录','实录'],
    real_debussy_106:['德彪西实录','实录'],
    real_debussy_107:['德彪西实录','实录'],
    real_debussy_108:['德彪西实录','实录'],
    real_debussy_109:['德彪西实录','实录'],
    real_debussy_110:['德彪西实录','实录'],
    real_debussy_111:['德彪西实录','实录'],
    real_debussy_112:['德彪西实录','实录'],
    real_grieg_113:['格里格实录','实录'],
    real_haydn_114:['海顿实录','实录'],
    real_haydn_115:['海顿实录','实录'],
    real_haydn_116:['海顿实录','实录'],
    real_haydn_117:['海顿实录','实录'],
    real_haydn_118:['海顿实录','实录'],
    real_haydn_119:['海顿实录','实录'],
    real_haydn_120:['海顿实录','实录'],
    real_haydn_121:['海顿实录','实录'],
    real_haydn_122:['海顿实录','实录'],
    real_haydn_123:['海顿实录','实录'],
    real_haydn_124:['海顿实录','实录'],
    real_haydn_125:['海顿实录','实录'],
    real_haydn_126:['海顿实录','实录'],
    real_haydn_127:['海顿实录','实录'],
    real_haydn_128:['海顿实录','实录'],
    real_haydn_129:['海顿实录','实录'],
    real_haydn_130:['海顿实录','实录'],
    real_haydn_131:['海顿实录','实录'],
    real_haydn_132:['海顿实录','实录'],
    real_haydn_133:['海顿实录','实录'],
    real_haydn_134:['海顿实录','实录'],
    real_haydn_135:['海顿实录','实录'],
    real_haydn_136:['海顿实录','实录'],
    real_haydn_137:['海顿实录','实录'],
    real_haydn_138:['海顿实录','实录'],
    real_haydn_139:['海顿实录','实录'],
    real_haydn_140:['海顿实录','实录'],
    real_haydn_141:['海顿实录','实录'],
    real_haydn_142:['海顿实录','实录'],
    real_haydn_143:['海顿实录','实录'],
    real_haydn_144:['海顿实录','实录'],
    real_haydn_145:['海顿实录','实录'],
    real_haydn_146:['海顿实录','实录'],
    real_liszt_147:['李斯特实录','实录'],
    real_liszt_148:['李斯特实录','实录'],
    real_liszt_149:['李斯特实录','实录'],
    real_liszt_150:['李斯特实录','实录'],
    real_liszt_151:['李斯特实录','实录'],
    real_liszt_152:['李斯特实录','实录'],
    real_liszt_153:['李斯特实录','实录'],
    real_liszt_154:['李斯特实录','实录'],
    real_mendelssohn_155:['门德尔松实录','实录'],
    real_mendelssohn_156:['门德尔松实录','实录'],
    real_mozart_157:['莫扎特实录','实录'],
    real_mozart_158:['莫扎特实录','实录'],
    real_mozart_159:['莫扎特实录','实录'],
    real_mozart_160:['莫扎特实录','实录'],
    real_mozart_161:['莫扎特实录','实录'],
    real_mozart_162:['莫扎特实录','实录'],
    real_mozart_163:['莫扎特实录','实录'],
    real_mozart_164:['莫扎特实录','实录'],
    real_mozart_165:['莫扎特实录','实录'],
    real_mozart_166:['莫扎特实录','实录'],
    real_mozart_167:['莫扎特实录','实录'],
    real_mozart_168:['莫扎特实录','实录'],
    real_mozart_169:['莫扎特实录','实录'],
    real_mozart_170:['莫扎特实录','实录'],
    real_mozart_171:['莫扎特实录','实录'],
    real_mozart_172:['莫扎特实录','实录'],
    real_mozart_173:['莫扎特实录','实录'],
    real_mozart_174:['莫扎特实录','实录'],
    real_mozart_175:['莫扎特实录','实录'],
    real_mozart_176:['莫扎特实录','实录'],
    real_mozart_177:['莫扎特实录','实录'],
    real_mozart_178:['莫扎特实录','实录'],
    real_mozart_179:['莫扎特实录','实录'],
    real_mozart_180:['莫扎特实录','实录'],
    real_mozart_181:['莫扎特实录','实录'],
    real_mozart_182:['莫扎特实录','实录'],
    real_mozart_183:['莫扎特实录','实录'],
    real_mozart_184:['莫扎特实录','实录'],
    real_mozart_185:['莫扎特实录','实录'],
    real_mozart_186:['莫扎特实录','实录'],
    real_mozart_187:['莫扎特实录','实录'],
    real_mozart_188:['莫扎特实录','实录'],
    real_mozart_189:['莫扎特实录','实录'],
    real_mozart_190:['莫扎特实录','实录'],
    real_mozart_191:['莫扎特实录','实录'],
    real_mozart_192:['莫扎特实录','实录'],
    real_mozart_193:['莫扎特实录','实录'],
    real_mozart_194:['莫扎特实录','实录'],
    real_mozart_195:['莫扎特实录','实录'],
    real_mozart_196:['莫扎特实录','实录'],
    real_mozart_197:['莫扎特实录','实录'],
    real_mozart_198:['莫扎特实录','实录'],
    real_mozart_199:['莫扎特实录','实录'],
    real_mozart_200:['莫扎特实录','实录'],
    real_mozart_201:['莫扎特实录','实录'],
    real_mozart_202:['莫扎特实录','实录'],
    real_mozart_203:['莫扎特实录','实录'],
    real_mozart_204:['莫扎特实录','实录'],
    real_mozart_205:['莫扎特实录','实录'],
    real_mozart_206:['莫扎特实录','实录'],
    real_mozart_207:['莫扎特实录','实录'],
    real_mozart_208:['莫扎特实录','实录'],
    real_mozart_209:['莫扎特实录','实录'],
    real_mozart_210:['莫扎特实录','实录'],
    real_mussorgsky_211:['穆索尔斯基实录','实录'],
    real_mussorgsky_212:['穆索尔斯基实录','实录'],
    real_rachmaninoff_213:['拉赫玛尼诺夫实录','实录'],
    real_schubert_214:['舒伯特实录','实录'],
    real_schubert_215:['舒伯特实录','实录'],
    real_schubert_216:['舒伯特实录','实录'],
    real_schubert_217:['舒伯特实录','实录'],
    real_schubert_218:['舒伯特实录','实录'],
    real_schubert_219:['舒伯特实录','实录'],
    real_schubert_220:['舒伯特实录','实录'],
    real_schubert_221:['舒伯特实录','实录'],
    real_schubert_222:['舒伯特实录','实录'],
    real_schubert_223:['舒伯特实录','实录'],
    real_schubert_224:['舒伯特实录','实录'],
    real_schumann_225:['舒曼实录','实录'],
    real_schumann_226:['舒曼实录','实录'],
    real_schumann_227:['舒曼实录','实录'],
    real_schumann_228:['舒曼实录','实录'],
    real_tchaikovsky_229:['柴可夫斯基实录','实录'],
    real_tchaikovsky_230:['柴可夫斯基实录','实录'],
    real_tchaikovsky_231:['柴可夫斯基实录','实录'],
    real_tchaikovsky_232:['柴可夫斯基实录','实录'],
    mdl_004:['训练','训练'],
    mdl_006:['训练','训练'],
    mdl_013:['训练','训练'],
    mdl_015:['训练','训练'],
    mdl_016:['训练','训练'],
    mdl_017:['训练','训练'],
    mdl_021:['训练','训练'],
    mdl_022:['训练','训练'],
    mdl_023:['训练','训练'],
    mdl_026:['训练','训练'],
    mdl_028:['训练','训练'],
    mdl_030:['训练','训练'],
    mdl_032:['训练','训练'],
    mdl_033:['训练','训练'],
    mdl_034:['训练','训练'],
    mdl_035:['训练','训练'],
    mdl_036:['训练','训练'],
    mdl_037:['训练','训练'],
    mdl_042:['训练','训练'],
    mdl_044:['训练','训练'],
    mdl_045:['训练','训练'],
    mdl_046:['训练','训练'],
    mdl_047:['训练','训练'],
    mdl_048:['训练','训练'],
    mdl_049:['训练','训练'],
    mdl_050:['训练','训练'],
    mdl_052:['训练','训练'],
    mdl_055:['训练','训练'],
    mdl_058:['训练','训练'],
    mdl_059:['训练','训练'],
    mdl_061:['训练','训练'],
    mdl_062:['训练','训练'],
    mdl_064:['训练','训练'],
    mdl_066:['训练','训练'],
    mdl_067:['训练','训练'],
    mdl_068:['训练','训练'],
    mdl_069:['训练','训练'],
    mdl_072:['训练','训练'],
    mdl_073:['训练','训练'],
    mdl_076:['训练','训练'],
    mdl_077:['训练','训练'],
    mdl_079:['训练','训练'],
    mdl_080:['训练','训练'],
    mdl_081:['训练','训练'],
    mdl_084:['训练','训练'],
    mdl_085:['训练','训练'],
    mdl_086:['训练','训练'],
    mdl_087:['训练','训练'],
    mdl_088:['训练','训练'],
    mdl_094:['训练','训练'],
    mdl_095:['训练','训练'],
    mdl_097:['训练','训练'],
    mdl_103:['训练','训练'],
    mdl_104:['训练','训练'],
    mdl_106:['训练','训练'],
    mdl_107:['训练','训练'],
    mdl_108:['训练','训练'],
    mdl_112:['训练','训练'],
    mdl_113:['训练','训练'],
    mdl_115:['训练','训练'],
    mdl_118:['训练','训练'],
    mdl_120:['训练','训练'],
    mdl_122:['训练','训练'],
    mdl_124:['训练','训练'],
    mdl_125:['训练','训练'],
    mdl_128:['训练','训练'],
    mdl_129:['训练','训练'],
    mdl_130:['训练','训练'],
    mdl_132:['训练','训练'],
    mdl_134:['训练','训练'],
    mdl_135:['训练','训练'],
    mdl_136:['训练','训练'],
    mdl_137:['训练','训练'],
    mdl_140:['训练','训练'],
    mdl_141:['训练','训练'],
    mdl_147:['训练','训练'],
    mdl_148:['训练','训练'],
    mdl_152:['训练','训练'],
    mdl_153:['训练','训练'],
    mdl_158:['训练','训练'],
    mdl_159:['训练','训练'],
    mdl_162:['训练','训练'],
    mdl_164:['训练','训练'],
    mdl_165:['训练','训练'],
    mdl_167:['训练','训练'],
    mdl_168:['训练','训练'],
    mdl_169:['训练','训练'],
    mdl_170:['训练','训练'],
    mdl_171:['训练','训练'],
    mdl_172:['训练','训练'],
    mdl_174:['训练','训练'],
    mdl_175:['训练','训练'],
    mdl_178:['训练','训练'],
    mdl_179:['训练','训练'],
    mdl_180:['训练','训练'],
    mdl_181:['训练','训练'],
    mdl_183:['训练','训练'],
    mdl_184:['训练','训练'],
    mdl_185:['训练','训练'],
    mdl_187:['训练','训练'],
    mdl_188:['训练','训练'],
    mdl_189:['训练','训练'],
    mdl_191:['训练','训练'],
    mdl_192:['训练','训练'],
    mdl_194:['训练','训练'],
    mdl_196:['训练','训练'],
    mdl_199:['训练','训练'],
    mdl_203:['训练','训练'],
    mdl_204:['训练','训练'],
    mdl_205:['训练','训练'],
    mdl_208:['训练','训练'],
    mdl_209:['训练','训练'],
    mdl_210:['训练','训练'],
    mdl_211:['训练','训练'],
    mdl_212:['训练','训练'],
    mdl_213:['训练','训练'],
    mdl_214:['训练','训练'],
    mdl_216:['训练','训练'],
    mdl_217:['训练','训练'],
    mdl_218:['训练','训练'],
    mdl_223:['训练','训练'],
    mdl_224:['训练','训练'],
    mdl_225:['训练','训练'],
    mdl_226:['训练','训练'],
    mdl_228:['训练','训练'],
    mdl_229:['训练','训练'],
    mdl_231:['训练','训练'],
    mdl_232:['训练','训练'],
    mdl_233:['训练','训练'],
    mdl_234:['训练','训练'],
    mdl_235:['训练','训练'],
    mdl_236:['训练','训练'],
    mdl_237:['训练','训练'],
    mdl_239:['训练','训练'],
    mdl_240:['训练','训练'],
    mdl_243:['训练','训练'],
    mdl_244:['训练','训练'],
    mdl_247:['训练','训练'],
    mdl_248:['训练','训练'],
    mdl_249:['训练','训练'],
    mdl_250:['训练','训练'],
    mdl_253:['训练','训练'],
    mdl_255:['训练','训练'],
    mdl_257:['训练','训练'],
    mdl_260:['训练','训练'],
    mdl_261:['训练','训练'],
    mdl_264:['训练','训练'],
    mdl_265:['训练','训练'],
    mdl_266:['训练','训练'],
    mdl_269:['训练','训练'],
    mdl_273:['训练','训练'],
    mdl_274:['训练','训练'],
    mdl_276:['训练','训练'],
    mdl_277:['训练','训练'],
    mdl_279:['训练','训练'],
    mdl_280:['训练','训练'],
    mdl_281:['训练','训练'],
    mdl_283:['训练','训练'],
    mdl_284:['训练','训练'],
    mdl_286:['训练','训练'],
    mdl_287:['训练','训练'],
    mdl_289:['训练','训练'],
    mdl_292:['训练','训练'],
    mdl_293:['训练','训练'],
    mdl_298:['训练','训练'],
    mdl_300:['训练','训练'],
    mdl_301:['训练','训练'],
    mdl_304:['训练','训练'],
    mdl_306:['训练','训练'],
    mdl_308:['训练','训练'],
    mdl_310:['训练','训练'],
    mdl_314:['训练','训练'],
    mdl_316:['训练','训练'],
    mdl_317:['训练','训练'],
    mdl_318:['训练','训练'],
    mdl_319:['训练','训练'],
    mdl_320:['训练','训练'],
    mdl_322:['训练','训练'],
    mdl_324:['训练','训练'],
    mdl_325:['训练','训练'],
    mdl_328:['训练','训练'],
    mdl_329:['训练','训练'],
    mdl_330:['训练','训练'],
    mdl_335:['训练','训练'],
    mdl_338:['训练','训练'],
    mdl_339:['训练','训练'],
    mdl_340:['训练','训练'],
    mdl_341:['训练','训练'],
    mdl_342:['训练','训练'],
    mdl_343:['训练','训练'],
    mdl_345:['训练','训练'],
    mdl_346:['训练','训练'],
    mdl_347:['训练','训练'],
    mdl_348:['训练','训练'],
    mdl_349:['训练','训练'],
    mdl_351:['训练','训练'],
    mdl_353:['训练','训练'],
    mdl_354:['训练','训练'],
    mdl_356:['训练','训练'],
    mdl_357:['训练','训练'],
    mdl_358:['训练','训练'],
    mdl_359:['训练','训练'],
    mdl_360:['训练','训练'],
    mdl_365:['训练','训练'],
    mdl_366:['训练','训练'],
    mdl_367:['训练','训练'],
    mdl_370:['训练','训练'],
    mdl_371:['训练','训练'],
    mdl_373:['训练','训练'],
    mdl_374:['训练','训练'],
    mdl_378:['训练','训练'],
    mdl_379:['训练','训练'],
    mdl_384:['训练','训练'],
    mdl_385:['训练','训练'],
    mdl_386:['训练','训练'],
    mdl_387:['训练','训练'],
    mdl_388:['训练','训练'],
    mdl_389:['训练','训练'],
    mdl_390:['训练','训练'],
    mdl_391:['训练','训练'],
    mdl_392:['训练','训练'],
    mdl_394:['训练','训练'],
    mdl_395:['训练','训练'],
    mdl_396:['训练','训练'],
    mdl_397:['训练','训练'],
    mdl_400:['训练','训练'],
    mdl_401:['训练','训练'],
    mdl_402:['训练','训练'],
    mdl_405:['训练','训练'],
    mdl_406:['训练','训练'],
    mdl_407:['训练','训练'],
    mdl_411:['训练','训练'],
    mdl_415:['训练','训练'],
    mdl_416:['训练','训练'],
    mdl_417:['训练','训练'],
    mdl_418:['训练','训练'],
    nn_000:['神经网络','神经网络'],
    nn_001:['神经网络','神经网络'],
    nn_002:['神经网络','神经网络'],
    nn_003:['神经网络','神经网络'],
    nn_004:['神经网络','神经网络'],
    nn_005:['神经网络','神经网络'],
    nn_006:['神经网络','神经网络'],
    nn_008:['神经网络','神经网络'],
    nn_009:['神经网络','神经网络'],
    nn_013:['神经网络','神经网络'],
    nn_014:['神经网络','神经网络'],
    nn_015:['神经网络','神经网络'],
    nn_016:['神经网络','神经网络'],
    nn_017:['神经网络','神经网络'],
    nn_018:['神经网络','神经网络'],
    nn_019:['神经网络','神经网络'],
    nn_020:['神经网络','神经网络'],
    nn_021:['神经网络','神经网络'],
    nn_023:['神经网络','神经网络'],
    nn_024:['神经网络','神经网络'],
    nn_026:['神经网络','神经网络'],
    nn_027:['神经网络','神经网络'],
    nn_028:['神经网络','神经网络'],
    nn_029:['神经网络','神经网络'],
    nn_030:['神经网络','神经网络'],
    nn_031:['神经网络','神经网络'],
    nn_032:['神经网络','神经网络'],
    nn_033:['神经网络','神经网络'],
    nn_034:['神经网络','神经网络'],
    nn_035:['神经网络','神经网络'],
    nn_036:['神经网络','神经网络'],
    nn_037:['神经网络','神经网络'],
    nn_038:['神经网络','神经网络'],
    nn_039:['神经网络','神经网络'],
    nn_040:['神经网络','神经网络'],
    nn_041:['神经网络','神经网络'],
    nn_043:['神经网络','神经网络'],
    nn_044:['神经网络','神经网络'],
    nn_045:['神经网络','神经网络'],
    nn_046:['神经网络','神经网络'],
    nn_047:['神经网络','神经网络'],
    nn_048:['神经网络','神经网络'],
    nn_049:['神经网络','神经网络'],
    nn_053:['神经网络','神经网络'],
    nn_054:['神经网络','神经网络'],
    nn_055:['神经网络','神经网络'],
    nn_056:['神经网络','神经网络'],
    nn_057:['神经网络','神经网络'],
    nn_058:['神经网络','神经网络'],
    nn_059:['神经网络','神经网络'],
    nn_061:['神经网络','神经网络'],
    nn_063:['神经网络','神经网络'],
    nn_064:['神经网络','神经网络'],
    nn_066:['神经网络','神经网络'],
    nn_068:['神经网络','神经网络'],
    nn_070:['神经网络','神经网络'],
    nn_071:['神经网络','神经网络'],
    nn_072:['神经网络','神经网络'],
    nn_075:['神经网络','神经网络'],
    nn_076:['神经网络','神经网络'],
    nn_078:['神经网络','神经网络'],
    nn_079:['神经网络','神经网络'],
    nn_080:['神经网络','神经网络'],
    nn_081:['神经网络','神经网络'],
    nn_082:['神经网络','神经网络'],
    nn_083:['神经网络','神经网络'],
    nn_085:['神经网络','神经网络'],
    nn_086:['神经网络','神经网络'],
    nn_087:['神经网络','神经网络'],
    nn_089:['神经网络','神经网络'],
    nn_090:['神经网络','神经网络'],
    nn_092:['神经网络','神经网络'],
    nn_093:['神经网络','神经网络'],
    nn_095:['神经网络','神经网络'],
    nn_096:['神经网络','神经网络'],
    nn_097:['神经网络','神经网络'],
    nn_098:['神经网络','神经网络'],
    nn_099:['神经网络','神经网络'],
    nn_100:['神经网络','神经网络'],
    nn_101:['神经网络','神经网络'],
    nn_102:['神经网络','神经网络'],
    nn_103:['神经网络','神经网络'],
    nn_106:['神经网络','神经网络'],
    nn_107:['神经网络','神经网络'],
    nn_108:['神经网络','神经网络'],
    nn_109:['神经网络','神经网络'],
    nn_110:['神经网络','神经网络'],
    nn_112:['神经网络','神经网络'],
    nn_113:['神经网络','神经网络'],
    nn_114:['神经网络','神经网络'],
    nn_115:['神经网络','神经网络'],
    nn_116:['神经网络','神经网络'],
    nn_118:['神经网络','神经网络'],
    nn_120:['神经网络','神经网络'],
    nn_121:['神经网络','神经网络'],
    nn_122:['神经网络','神经网络'],
    nn_123:['神经网络','神经网络'],
    nn_124:['神经网络','神经网络'],
    nn_125:['神经网络','神经网络'],
    nn_126:['神经网络','神经网络'],
    nn_127:['神经网络','神经网络'],
    nn_128:['神经网络','神经网络'],
    nn_129:['神经网络','神经网络'],
    nn_130:['神经网络','神经网络'],
    nn_131:['神经网络','神经网络'],
    nn_132:['神经网络','神经网络'],
    nn_133:['神经网络','神经网络'],
    nn_136:['神经网络','神经网络'],
    nn_137:['神经网络','神经网络'],
    nn_138:['神经网络','神经网络'],
    nn_139:['神经网络','神经网络'],
    nn_140:['神经网络','神经网络'],
    nn_143:['神经网络','神经网络'],
    nn_147:['神经网络','神经网络'],
    nn_148:['神经网络','神经网络'],
    nn_149:['神经网络','神经网络'],
    nn_150:['神经网络','神经网络'],
    nn_151:['神经网络','神经网络'],
    nn_155:['神经网络','神经网络'],
    nn_156:['神经网络','神经网络'],
    nn_157:['神经网络','神经网络'],
    nn_158:['神经网络','神经网络'],
    nn_159:['神经网络','神经网络'],
    nn_160:['神经网络','神经网络'],
    nn_162:['神经网络','神经网络'],
    nn_164:['神经网络','神经网络'],
    nn_165:['神经网络','神经网络'],
    nn_166:['神经网络','神经网络'],
    nn_167:['神经网络','神经网络'],
    nn_168:['神经网络','神经网络'],
    nn_169:['神经网络','神经网络'],
    nn_170:['神经网络','神经网络'],
    nn_172:['神经网络','神经网络'],
    nn_173:['神经网络','神经网络'],
    nn_177:['神经网络','神经网络'],
    nn_178:['神经网络','神经网络'],
    nn_179:['神经网络','神经网络'],
    nn_182:['神经网络','神经网络'],
    nn_183:['神经网络','神经网络'],
    nn_184:['神经网络','神经网络'],
    nn_186:['神经网络','神经网络'],
    nn_188:['神经网络','神经网络'],
    nn_190:['神经网络','神经网络'],
    nn_193:['神经网络','神经网络'],
    nn_194:['神经网络','神经网络'],
    nn_195:['神经网络','神经网络'],
    nn_196:['神经网络','神经网络'],
    nn_198:['神经网络','神经网络'],
    nn_199:['神经网络','神经网络'],
    nn_200:['神经网络','神经网络'],
    nn_201:['神经网络','神经网络'],
    nn_203:['神经网络','神经网络'],
    nn_204:['神经网络','神经网络'],
    nn_206:['神经网络','神经网络'],
    nn_207:['神经网络','神经网络'],
    nn_208:['神经网络','神经网络'],
    nn_209:['神经网络','神经网络'],
    nn_210:['神经网络','神经网络'],
    nn_211:['神经网络','神经网络'],
    nn_212:['神经网络','神经网络'],
    nn_213:['神经网络','神经网络'],
    nn_214:['神经网络','神经网络'],
    nn_215:['神经网络','神经网络'],
    nn_218:['神经网络','神经网络'],
    nn_219:['神经网络','神经网络'],
    nn_220:['神经网络','神经网络'],
    nn_221:['神经网络','神经网络'],
    nn_222:['神经网络','神经网络'],
    nn_224:['神经网络','神经网络'],
    nn_225:['神经网络','神经网络'],
    nn_226:['神经网络','神经网络'],
    nn_228:['神经网络','神经网络'],
    nn_229:['神经网络','神经网络'],
    nn_231:['神经网络','神经网络'],
    nn_232:['神经网络','神经网络'],
    nn_233:['神经网络','神经网络'],
    nn_234:['神经网络','神经网络'],
    nn_235:['神经网络','神经网络'],
    nn_238:['神经网络','神经网络'],
    nn_239:['神经网络','神经网络'],
    nn_241:['神经网络','神经网络'],
    nn_242:['神经网络','神经网络'],
    nn_243:['神经网络','神经网络'],
    nn_244:['神经网络','神经网络'],
    nn_245:['神经网络','神经网络'],
    nn_246:['神经网络','神经网络'],
    nn_247:['神经网络','神经网络'],
    nn_248:['神经网络','神经网络'],
    nn_249:['神经网络','神经网络'],
    nn_250:['神经网络','神经网络'],
    nn_251:['神经网络','神经网络'],
    nn_252:['神经网络','神经网络'],
    nn_253:['神经网络','神经网络'],
    nn_254:['神经网络','神经网络'],
    nn_256:['神经网络','神经网络'],
    nn_258:['神经网络','神经网络'],
    nn_260:['神经网络','神经网络'],
    nn_264:['神经网络','神经网络'],
    nn_265:['神经网络','神经网络'],
    nn_266:['神经网络','神经网络'],
    nn_267:['神经网络','神经网络'],
    nn_268:['神经网络','神经网络'],
    nn_269:['神经网络','神经网络'],
    nn_270:['神经网络','神经网络'],
    nn_271:['神经网络','神经网络'],
    nn_273:['神经网络','神经网络'],
    nn_274:['神经网络','神经网络'],
    nn_276:['神经网络','神经网络'],
    nn_277:['神经网络','神经网络'],
    nn_278:['神经网络','神经网络'],
    nn_279:['神经网络','神经网络'],
    nn_280:['神经网络','神经网络'],
    nn_281:['神经网络','神经网络'],
    nn_282:['神经网络','神经网络'],
    nn_283:['神经网络','神经网络'],
    nn_284:['神经网络','神经网络'],
    nn_286:['神经网络','神经网络'],
    nn_287:['神经网络','神经网络'],
    nn_288:['神经网络','神经网络'],
    nn_290:['神经网络','神经网络'],
    nn_291:['神经网络','神经网络'],
    nn_297:['神经网络','神经网络'],
    nn_298:['神经网络','神经网络'],
    nn_300:['神经网络','神经网络'],
    nn_301:['神经网络','神经网络'],
    nn_303:['神经网络','神经网络'],
    nn_304:['神经网络','神经网络'],
    nn_305:['神经网络','神经网络'],
    nn_306:['神经网络','神经网络'],
    nn_307:['神经网络','神经网络'],
    nn_308:['神经网络','神经网络'],
    nn_309:['神经网络','神经网络'],
    nn_310:['神经网络','神经网络'],
    nn_312:['神经网络','神经网络'],
    nn_313:['神经网络','神经网络'],
    nn_314:['神经网络','神经网络'],
    nn_315:['神经网络','神经网络'],
    nn_316:['神经网络','神经网络'],
    nn_318:['神经网络','神经网络'],
    nn_319:['神经网络','神经网络'],
    nn_320:['神经网络','神经网络'],
    nn_321:['神经网络','神经网络'],
    nn_323:['神经网络','神经网络'],
    nn_324:['神经网络','神经网络'],
    nn_325:['神经网络','神经网络'],
    nn_326:['神经网络','神经网络'],
    nn_327:['神经网络','神经网络'],
    nn_328:['神经网络','神经网络'],
    nn_329:['神经网络','神经网络'],
    nn_330:['神经网络','神经网络'],
    nn_333:['神经网络','神经网络'],
    nn_334:['神经网络','神经网络'],
    nn_336:['神经网络','神经网络'],
    nn_339:['神经网络','神经网络'],
    nn_340:['神经网络','神经网络'],
    nn_341:['神经网络','神经网络'],
    nn_342:['神经网络','神经网络'],
    nn_343:['神经网络','神经网络'],
    nn_344:['神经网络','神经网络'],
    nn_345:['神经网络','神经网络'],
    nn_347:['神经网络','神经网络'],
    nn_348:['神经网络','神经网络'],
    nn_349:['神经网络','神经网络'],
    nn_351:['神经网络','神经网络'],
    nn_352:['神经网络','神经网络'],
    nn_353:['神经网络','神经网络'],
    nn_356:['神经网络','神经网络'],
    nn_357:['神经网络','神经网络'],
    nn_359:['神经网络','神经网络'],
    nn_360:['神经网络','神经网络'],
    nn_361:['神经网络','神经网络'],
    nn_362:['神经网络','神经网络'],
    nn_363:['神经网络','神经网络'],
    nn_364:['神经网络','神经网络'],
    nn_365:['神经网络','神经网络'],
    nn_367:['神经网络','神经网络'],
    nn_370:['神经网络','神经网络'],
    nn_372:['神经网络','神经网络'],
    nn_373:['神经网络','神经网络'],
    nn_375:['神经网络','神经网络'],
    nn_376:['神经网络','神经网络'],
    nn_377:['神经网络','神经网络'],
    nn_379:['神经网络','神经网络'],
    nn_380:['神经网络','神经网络'],
    nn_381:['神经网络','神经网络'],
    nn_382:['神经网络','神经网络'],
    nn_383:['神经网络','神经网络'],
    nn_384:['神经网络','神经网络'],
    nn_385:['神经网络','神经网络'],
    nn_386:['神经网络','神经网络'],
    nn_387:['神经网络','神经网络'],
    nn_388:['神经网络','神经网络'],
    nn_389:['神经网络','神经网络'],
    nn_390:['神经网络','神经网络'],
    nn_391:['神经网络','神经网络'],
    nn_392:['神经网络','神经网络'],
    nn_395:['神经网络','神经网络'],
    nn_396:['神经网络','神经网络'],
    nn_397:['神经网络','神经网络'],
    nn_399:['神经网络','神经网络'],
    nn_400:['神经网络','神经网络'],
    nn_402:['神经网络','神经网络'],
    nn_403:['神经网络','神经网络'],
    nn_404:['神经网络','神经网络'],
    nn_405:['神经网络','神经网络'],
    nn_407:['神经网络','神经网络'],
    nn_409:['神经网络','神经网络'],
    nn_410:['神经网络','神经网络'],
    nn_411:['神经网络','神经网络'],
    nn_412:['神经网络','神经网络'],
    nn_413:['神经网络','神经网络'],
    nn_414:['神经网络','神经网络'],
    nn_415:['神经网络','神经网络'],
    nn_416:['神经网络','神经网络'],
    nn_417:['神经网络','神经网络'],
    nn_418:['神经网络','神经网络'],
    nn_419:['神经网络','神经网络'],
    nn_422:['神经网络','神经网络'],
    nn_423:['神经网络','神经网络'],
    nn_424:['神经网络','神经网络'],
    nn_426:['神经网络','神经网络'],
    nn_427:['神经网络','神经网络'],
    nn_430:['神经网络','神经网络'],
    nn_431:['神经网络','神经网络'],
    nn_432:['神经网络','神经网络'],
    nn_433:['神经网络','神经网络'],
    nn_434:['神经网络','神经网络'],
    nn_435:['神经网络','神经网络'],
    nn_436:['神经网络','神经网络'],
    nn_438:['神经网络','神经网络'],
    nn_439:['神经网络','神经网络'],
    nn_440:['神经网络','神经网络'],
    nn_442:['神经网络','神经网络'],
    nn_443:['神经网络','神经网络'],
    nn_444:['神经网络','神经网络'],
    nn_445:['神经网络','神经网络'],
    nn_446:['神经网络','神经网络'],
    nn_447:['神经网络','神经网络'],
    nn_448:['神经网络','神经网络'],
    nn_449:['神经网络','神经网络'],
    nn_450:['神经网络','神经网络'],
    nn_452:['神经网络','神经网络'],
    nn_453:['神经网络','神经网络'],
    nn_454:['神经网络','神经网络'],
    nn_457:['神经网络','神经网络'],
    nn_458:['神经网络','神经网络'],
    nn_459:['神经网络','神经网络'],
    nn_460:['神经网络','神经网络'],
    nn_461:['神经网络','神经网络'],
    nn_462:['神经网络','神经网络'],
    nn_464:['神经网络','神经网络'],
    nn_465:['神经网络','神经网络'],
    nn_466:['神经网络','神经网络'],
    nn_467:['神经网络','神经网络'],
    nn_469:['神经网络','神经网络'],
    nn_470:['神经网络','神经网络'],
    nn_471:['神经网络','神经网络'],
    nn_473:['神经网络','神经网络'],
    nn_475:['神经网络','神经网络'],
    nn_476:['神经网络','神经网络'],
    nn_477:['神经网络','神经网络'],
    nn_478:['神经网络','神经网络'],
    nn_479:['神经网络','神经网络'],
    nn_480:['神经网络','神经网络'],
    nn_481:['神经网络','神经网络'],
    nn_482:['神经网络','神经网络'],
    nn_483:['神经网络','神经网络'],
    nn_484:['神经网络','神经网络'],
    nn_485:['神经网络','神经网络'],
    nn_486:['神经网络','神经网络'],
    nn_487:['神经网络','神经网络'],
    nn_488:['神经网络','神经网络'],
    nn_489:['神经网络','神经网络'],
    nn_490:['神经网络','神经网络'],
    nn_492:['神经网络','神经网络'],
    nn_493:['神经网络','神经网络'],
    nn_496:['神经网络','神经网络'],
    nn_497:['神经网络','神经网络'],
    nn_498:['神经网络','神经网络'],
    nn_500:['神经网络','神经网络'],
    nn_501:['神经网络','神经网络'],
    nn_502:['神经网络','神经网络'],
    nn_503:['神经网络','神经网络'],
    nn_504:['神经网络','神经网络'],
    nn_505:['神经网络','神经网络'],
    nn_506:['神经网络','神经网络'],
    nn_507:['神经网络','神经网络'],
    nn_508:['神经网络','神经网络'],
    nn_509:['神经网络','神经网络'],
    nn_510:['神经网络','神经网络'],
    nn_511:['神经网络','神经网络'],
    nn_512:['神经网络','神经网络'],
    nn_513:['神经网络','神经网络'],
    nn_518:['神经网络','神经网络'],
    nn_519:['神经网络','神经网络'],
    nn_520:['神经网络','神经网络'],
    nn_521:['神经网络','神经网络'],
    nn_522:['神经网络','神经网络'],
    nn_524:['神经网络','神经网络'],
    nn_526:['神经网络','神经网络'],
    nn_528:['神经网络','神经网络'],
    nn_529:['神经网络','神经网络'],
    nn_530:['神经网络','神经网络'],
    nn_534:['神经网络','神经网络'],
    nn_535:['神经网络','神经网络'],
    nn_538:['神经网络','神经网络'],
    nn_540:['神经网络','神经网络'],
    nn_541:['神经网络','神经网络'],
    nn_542:['神经网络','神经网络'],
    nn_544:['神经网络','神经网络'],
    nn_546:['神经网络','神经网络'],
    nn_549:['神经网络','神经网络'],
    nn_552:['神经网络','神经网络'],
    nn_553:['神经网络','神经网络'],
    nn_554:['神经网络','神经网络'],
    nn_555:['神经网络','神经网络'],
    nn_557:['神经网络','神经网络'],
    nn_558:['神经网络','神经网络'],
    nn_559:['神经网络','神经网络'],
    nn_560:['神经网络','神经网络'],
    nn_561:['神经网络','神经网络'],
    nn_562:['神经网络','神经网络'],
    nn_563:['神经网络','神经网络'],
    nn_564:['神经网络','神经网络'],
    nn_566:['神经网络','神经网络'],
    nn_567:['神经网络','神经网络'],
    nn_569:['神经网络','神经网络'],
    nn_570:['神经网络','神经网络'],
    nn_571:['神经网络','神经网络'],
    nn_573:['神经网络','神经网络'],
    nn_574:['神经网络','神经网络'],
    nn_575:['神经网络','神经网络'],
    nn_576:['神经网络','神经网络'],
    nn_577:['神经网络','神经网络'],
    nn_578:['神经网络','神经网络'],
    nn_579:['神经网络','神经网络'],
    nn_580:['神经网络','神经网络'],
    nn_583:['神经网络','神经网络'],
    nn_584:['神经网络','神经网络'],
    nn_585:['神经网络','神经网络'],
    nn_586:['神经网络','神经网络'],
    nn_589:['神经网络','神经网络'],
    nn_591:['神经网络','神经网络'],
    nn_592:['神经网络','神经网络'],
    nn_593:['神经网络','神经网络'],
    nn_594:['神经网络','神经网络'],
    nn_595:['神经网络','神经网络'],
    nn_596:['神经网络','神经网络'],
    nn_597:['神经网络','神经网络'],
    nn_598:['神经网络','神经网络'],
    nn_599:['神经网络','神经网络'],
    nn_600:['神经网络','神经网络'],
    nn_601:['神经网络','神经网络'],
    nn_602:['神经网络','神经网络'],
    nn_603:['神经网络','神经网络'],
    nn_604:['神经网络','神经网络'],
    nn_605:['神经网络','神经网络'],
    nn_606:['神经网络','神经网络'],
    nn_607:['神经网络','神经网络'],
    nn_608:['神经网络','神经网络'],
    nn_609:['神经网络','神经网络'],
    nn_611:['神经网络','神经网络'],
    nn_612:['神经网络','神经网络'],
    nn_615:['神经网络','神经网络'],
    nn_617:['神经网络','神经网络'],
    nn_618:['神经网络','神经网络'],
    nn_619:['神经网络','神经网络'],
    nn_620:['神经网络','神经网络'],
    nn_621:['神经网络','神经网络'],
    nn_622:['神经网络','神经网络'],
    nn_623:['神经网络','神经网络'],
    nn_624:['神经网络','神经网络'],
    nn_627:['神经网络','神经网络'],
    nn_630:['神经网络','神经网络'],
    nn_631:['神经网络','神经网络'],
    nn_632:['神经网络','神经网络'],
    nn_633:['神经网络','神经网络'],
    nn_634:['神经网络','神经网络'],
    nn_635:['神经网络','神经网络'],
    nn_636:['神经网络','神经网络'],
    nn_637:['神经网络','神经网络'],
    nn_638:['神经网络','神经网络'],
    nn_640:['神经网络','神经网络'],
    nn_642:['神经网络','神经网络'],
    nn_643:['神经网络','神经网络'],
    nn_644:['神经网络','神经网络'],
    nn_645:['神经网络','神经网络'],
    nn_647:['神经网络','神经网络'],
    nn_648:['神经网络','神经网络'],
    nn_649:['神经网络','神经网络'],
    nn_651:['神经网络','神经网络'],
    nn_652:['神经网络','神经网络'],
    nn_653:['神经网络','神经网络'],
    nn_654:['神经网络','神经网络'],
    nn_655:['神经网络','神经网络'],
    nn_656:['神经网络','神经网络'],
    nn_657:['神经网络','神经网络'],
    nn_659:['神经网络','神经网络'],
    nn_660:['神经网络','神经网络'],
    nn_661:['神经网络','神经网络'],
    nn_662:['神经网络','神经网络'],
    nn_663:['神经网络','神经网络'],
    nn_664:['神经网络','神经网络'],
    nn_666:['神经网络','神经网络'],
    nn_667:['神经网络','神经网络'],
    nn_669:['神经网络','神经网络'],
    nn_671:['神经网络','神经网络'],
    nn_672:['神经网络','神经网络'],
    nn_673:['神经网络','神经网络'],
    nn_675:['神经网络','神经网络'],
    nn_676:['神经网络','神经网络'],
    nn_678:['神经网络','神经网络'],
    nn_680:['神经网络','神经网络'],
    nn_682:['神经网络','神经网络'],
    nn_683:['神经网络','神经网络'],
    nn_684:['神经网络','神经网络'],
    nn_687:['神经网络','神经网络'],
    nn_689:['神经网络','神经网络'],
    nn_690:['神经网络','神经网络'],
    nn_693:['神经网络','神经网络'],
    nn_694:['神经网络','神经网络'],
    nn_696:['神经网络','神经网络'],
    nn_697:['神经网络','神经网络'],
    nn_699:['神经网络','神经网络'],
    nn_700:['神经网络','神经网络'],
    nn_701:['神经网络','神经网络'],
    nn_702:['神经网络','神经网络'],
    nn_703:['神经网络','神经网络'],
    nn_705:['神经网络','神经网络'],
    nn_706:['神经网络','神经网络'],
    nn_707:['神经网络','神经网络'],
    nn_708:['神经网络','神经网络'],
    nn_710:['神经网络','神经网络'],
    nn_711:['神经网络','神经网络'],
    nn_712:['神经网络','神经网络'],
    nn_715:['神经网络','神经网络'],
    nn_716:['神经网络','神经网络'],
    nn_718:['神经网络','神经网络'],
    nn_719:['神经网络','神经网络'],
    nn_720:['神经网络','神经网络'],
    nn_721:['神经网络','神经网络'],
    nn_723:['神经网络','神经网络'],
    nn_724:['神经网络','神经网络'],
    nn_725:['神经网络','神经网络'],
    nn_726:['神经网络','神经网络'],
    nn_727:['神经网络','神经网络'],
    nn_728:['神经网络','神经网络'],
    nn_729:['神经网络','神经网络'],
    nn_730:['神经网络','神经网络'],
    nn_731:['神经网络','神经网络'],
    nn_732:['神经网络','神经网络'],
    nn_733:['神经网络','神经网络'],
    nn_734:['神经网络','神经网络'],
    nn_735:['神经网络','神经网络'],
    nn_736:['神经网络','神经网络'],
    nn_737:['神经网络','神经网络'],
    nn_738:['神经网络','神经网络'],
    nn_739:['神经网络','神经网络'],
    nn_740:['神经网络','神经网络'],
    nn_741:['神经网络','神经网络'],
    nn_743:['神经网络','神经网络'],
    nn_744:['神经网络','神经网络'],
    nn_745:['神经网络','神经网络'],
    nn_746:['神经网络','神经网络'],
    nn_747:['神经网络','神经网络'],
    nn_749:['神经网络','神经网络'],
    nn_750:['神经网络','神经网络'],
    nn_751:['神经网络','神经网络'],
    nn_753:['神经网络','神经网络'],
    nn_754:['神经网络','神经网络'],
    nn_755:['神经网络','神经网络'],
    nn_756:['神经网络','神经网络'],
    nn_757:['神经网络','神经网络'],
    nn_758:['神经网络','神经网络'],
    nn_759:['神经网络','神经网络'],
    nn_761:['神经网络','神经网络'],
    nn_762:['神经网络','神经网络'],
    nn_763:['神经网络','神经网络'],
    nn_764:['神经网络','神经网络'],
    nn_765:['神经网络','神经网络'],
    nn_766:['神经网络','神经网络'],
    nn_767:['神经网络','神经网络'],
    nn_768:['神经网络','神经网络'],
    nn_770:['神经网络','神经网络'],
    nn_771:['神经网络','神经网络'],
    nn_773:['神经网络','神经网络'],
    nn_775:['神经网络','神经网络'],
    nn_776:['神经网络','神经网络'],
    nn_777:['神经网络','神经网络'],
    nn_778:['神经网络','神经网络'],
    nn_779:['神经网络','神经网络'],
    nn_780:['神经网络','神经网络'],
    nn_783:['神经网络','神经网络'],
    nn_784:['神经网络','神经网络'],
    nn_785:['神经网络','神经网络'],
    nn_786:['神经网络','神经网络'],
    nn_787:['神经网络','神经网络'],
    nn_788:['神经网络','神经网络'],
    nn_789:['神经网络','神经网络'],
    nn_790:['神经网络','神经网络'],
    nn_791:['神经网络','神经网络'],
    nn_792:['神经网络','神经网络'],
    nn_793:['神经网络','神经网络'],
    nn_795:['神经网络','神经网络'],
    nn_796:['神经网络','神经网络'],
    nn_797:['神经网络','神经网络'],
    nn_798:['神经网络','神经网络'],
    nn_800:['神经网络','神经网络'],
    nn_801:['神经网络','神经网络'],
    nn_802:['神经网络','神经网络'],
    nn_803:['神经网络','神经网络'],
    nn_804:['神经网络','神经网络'],
    nn_805:['神经网络','神经网络'],
    nn_808:['神经网络','神经网络'],
    nn_809:['神经网络','神经网络'],
    nn_811:['神经网络','神经网络'],
    nn_812:['神经网络','神经网络'],
    nn_816:['神经网络','神经网络'],
    nn_817:['神经网络','神经网络'],
    nn_819:['神经网络','神经网络'],
    nn_821:['神经网络','神经网络'],
    nn_822:['神经网络','神经网络'],
    nn_823:['神经网络','神经网络'],
    nn_824:['神经网络','神经网络'],
    nn_825:['神经网络','神经网络'],
    nn_826:['神经网络','神经网络'],
    nn_827:['神经网络','神经网络'],
    nn_829:['神经网络','神经网络'],
    nn_830:['神经网络','神经网络'],
    nn_831:['神经网络','神经网络'],
    nn_832:['神经网络','神经网络'],
    nn_833:['神经网络','神经网络'],
    nn_834:['神经网络','神经网络'],
    nn_835:['神经网络','神经网络'],
    nn_836:['神经网络','神经网络'],
    nn_837:['神经网络','神经网络'],
    nn_838:['神经网络','神经网络'],
    nn_839:['神经网络','神经网络'],
    nn_840:['神经网络','神经网络'],
    nn_841:['神经网络','神经网络'],
    nn_842:['神经网络','神经网络'],
    nn_844:['神经网络','神经网络'],
    nn_845:['神经网络','神经网络'],
    nn_846:['神经网络','神经网络'],
    nn_848:['神经网络','神经网络'],
    nn_849:['神经网络','神经网络'],
    nn_850:['神经网络','神经网络'],
    nn_851:['神经网络','神经网络'],
    nn_853:['神经网络','神经网络'],
    nn_854:['神经网络','神经网络'],
    nn_855:['神经网络','神经网络'],
    nn_856:['神经网络','神经网络'],
    nn_860:['神经网络','神经网络'],
    nn_861:['神经网络','神经网络'],
    nn_862:['神经网络','神经网络'],
    nn_863:['神经网络','神经网络'],
    nn_864:['神经网络','神经网络'],
    nn_865:['神经网络','神经网络'],
    nn_866:['神经网络','神经网络'],
    nn_867:['神经网络','神经网络'],
    nn_869:['神经网络','神经网络'],
    nn_870:['神经网络','神经网络'],
    nn_871:['神经网络','神经网络'],
    nn_872:['神经网络','神经网络'],
    nn_873:['神经网络','神经网络'],
    nn_874:['神经网络','神经网络'],
    nn_875:['神经网络','神经网络'],
    nn_876:['神经网络','神经网络'],
    nn_877:['神经网络','神经网络'],
    nn_878:['神经网络','神经网络'],
    nn_879:['神经网络','神经网络'],
    nn_881:['神经网络','神经网络'],
    nn_883:['神经网络','神经网络'],
    nn_886:['神经网络','神经网络'],
    nn_888:['神经网络','神经网络'],
    nn_889:['神经网络','神经网络'],
    nn_890:['神经网络','神经网络'],
    nn_892:['神经网络','神经网络'],
    nn_893:['神经网络','神经网络'],
    nn_894:['神经网络','神经网络'],
    nn_895:['神经网络','神经网络'],
    nn_896:['神经网络','神经网络'],
    nn_897:['神经网络','神经网络'],
    nn_898:['神经网络','神经网络'],
    nn_899:['神经网络','神经网络'],
  };

  var MOTIF_FAMILIES = {
    '结构': ['arch','rise','fall','wave','lilt','lull','march','play','classical','ode','court','round','hover','sigh','leap','spiral','ripple','run','bells','question','pendulum','drive','drift','chime'],
    '巴洛克': ['minuet','spring','canon','airBach','badinerie','preludeC','sarabande','watermusic','hallelujah','winter','fugue','gigue','bourree','allemande','chaconne','gavotte','passacaglia','toccata','siciliano','solfeggietto','concertoGrosso','trio','canzon','minuetBach', 'brandenburg', 'airG', 'largoHandel', 'littlePrelude', 'handelSarabande', 'gigueSuite'],
    '古典': ['turkish','elise','moonlight','eineKleine','twinkle','surprise','emperor','symphony5','pastoral','pathetique','minuetG','concerto21','hornCall','queenNight','laCiDarem','sullAria','rondo','sonatina','divertimento','fluteQuartet','clarinetConcerto','fidelio','dieZauber','k545','turkishMarch', 'k331', 'springSonata', 'haydnSerenade', 'aveVerum', 'requiemMozart', 'clementi', 'beethovenMinuet', 'gluckMelody'],
    '浪漫': ['chopin','rain','swan','nutcrack','brahms','schubert','serenade','aveMaria','trout','traumerei','wildHorseman','happyFarmer','liebestraum','consolation','wedding','springSong','humoresque','newWorld','morning','mountainKing','solveig','barcarolle','blueDanube','radetzky','cancan','meditation','pavaneFaure','sicilienne','bolero','hungarian','polonaise','waltzChopin','etudeTristesse','revolutionary','berceuse','mazurka','fantaisie','paganini','romeo','flowersWaltz','sugarPlum','pianoConcertoTchaik','polovtsian','promenade','scheherazade','bumblebee','adagioBruch','intermezzo','brindisi','barberSeville','williamTell','gazza','torero','intermezzoCarmen','danceMacabre','aquarium','elephant','slavonic','anitra','lullabyBrahms','melancolie','nocturne','waltzFlowers', 'laCampanella', 'vocalise', 'ogrande', 'liebestod', 'tornaSurriento', 'ketzer', 'offenbach', 'sousa', 'tannhauser', 'anitraDance'],
    '印象': ['clair','gymnopedie','gnossienne','arabesque','golliwog','laFille','voiles','jardins','cathedrale','reverie','ravelPavane','boleroRavel','jeuxDEau','maMere','tombeau','miroirs','valseRavel', 'faune', 'desir'],
    '东方': ['sakura','jasmine','springRiver','plum','kojo','akatombo','furusato','takeda','arirang','doraji','erquan','yangguan','highMountain','fisherboat','purpleBamboo','goldenSnake','horseRace','colorfulClouds','moonPalace','fengyang','xiaobaicai','liuyang','kangding','riverWater','gada','mujige','alamuhan','wangchunfeng','yuyehua','diudiu','tianheihei', 'butterfly', 'fisherSong', 'bubugao', 'xiyangyang', 'yaoDance', 'xiangjiang', 'mumin', 'typhoon', 'generalOrder', 'satoNoAki', 'nanatsuNoKo'],
    '世界': ['irish','habanera','danny','greensleeves','auldLang','amazingGrace','ohSusanna','campTown','yankee','frereJacques','auClair','surLePont','marseillaise','santaLucia','osoleMio','funiculi','tarantella','bellaCiao','kalinka','troika','volga','korobeiniki','czardas','laPaloma','cumparsita','asturias','malaguena','granada','havaNagila','lorelei','stilleNacht','jingleBells','homeRange','redRiver','myBonnie','skyBoat','scotlandBrave','irishWasherwoman','swallowtail','planxty','sanza', 'katyusha', 'laCucaracha', 'grenadier', 'sakuraSakura', 'tiritomba', 'erdbeer'],
    '拉格': ['mapleLeaf','entertainer','easyWinners','stride','blues12','boogie','cakewalk','ragStride', 'pineappleRag', 'swipesy'],
    '圣咏': ['aveMariaGounod','nimrod','pomp','finlandia','moldau','lark','venus','jupiter','chorale','amen','gloria','teDeum','weddingWagner','requiemFaure','inParadisum','organToccata','lux', 'gregorian', 'adoroTe', 'sanctus'],
    '实录': ['real_albeniz_0', 'real_albeniz_1', 'real_albeniz_2', 'real_albeniz_3', 'real_albeniz_4', 'real_albeniz_5', 'real_albeniz_6', 'real_albeniz_7', 'real_albeniz_8', 'real_albeniz_9', 'real_bach_10', 'real_bach_11', 'real_bach_12', 'real_bach_13', 'real_bach_14', 'real_bach_15', 'real_beethoven_16', 'real_beethoven_17', 'real_beethoven_18', 'real_beethoven_19', 'real_beethoven_20', 'real_beethoven_21', 'real_beethoven_22', 'real_beethoven_23', 'real_beethoven_24', 'real_beethoven_25', 'real_beethoven_26', 'real_beethoven_27', 'real_beethoven_28', 'real_beethoven_29', 'real_beethoven_30', 'real_beethoven_31', 'real_beethoven_32', 'real_beethoven_33', 'real_beethoven_34', 'real_burgmueller_35', 'real_burgmueller_36', 'real_burgmueller_37', 'real_burgmueller_38', 'real_burgmueller_39', 'real_burgmueller_40', 'real_burgmueller_41', 'real_chopin_42', 'real_chopin_43', 'real_chopin_44', 'real_chopin_45', 'real_chopin_46', 'real_chopin_47', 'real_chopin_48', 'real_chopin_49', 'real_chopin_50', 'real_chopin_51', 'real_chopin_52', 'real_chopin_53', 'real_chopin_54', 'real_chopin_55', 'real_chopin_56', 'real_chopin_57', 'real_chopin_58', 'real_chopin_59', 'real_chopin_60', 'real_chopin_61', 'real_chopin_62', 'real_chopin_63', 'real_chopin_64', 'real_chopin_65', 'real_chopin_66', 'real_chopin_67', 'real_chopin_68', 'real_chopin_69', 'real_chopin_70', 'real_chopin_71', 'real_chopin_72', 'real_chopin_73', 'real_chopin_74', 'real_chopin_75', 'real_chopin_76', 'real_chopin_77', 'real_chopin_78', 'real_chopin_79', 'real_christmas_80', 'real_christmas_81', 'real_christmas_82', 'real_christmas_83', 'real_clementi_84', 'real_clementi_85', 'real_clementi_86', 'real_clementi_87', 'real_clementi_88', 'real_clementi_89', 'real_clementi_90', 'real_clementi_91', 'real_clementi_92', 'real_clementi_93', 'real_clementi_94', 'real_clementi_95', 'real_clementi_96', 'real_clementi_97', 'real_clementi_98', 'real_clementi_99', 'real_clementi_100', 'real_clementi_101', 'real_clementi_102', 'real_clementi_103', 'real_clementi_104', 'real_clementi_105', 'real_debussy_106', 'real_debussy_107', 'real_debussy_108', 'real_debussy_109', 'real_debussy_110', 'real_debussy_111', 'real_debussy_112', 'real_grieg_113', 'real_haydn_114', 'real_haydn_115', 'real_haydn_116', 'real_haydn_117', 'real_haydn_118', 'real_haydn_119', 'real_haydn_120', 'real_haydn_121', 'real_haydn_122', 'real_haydn_123', 'real_haydn_124', 'real_haydn_125', 'real_haydn_126', 'real_haydn_127', 'real_haydn_128', 'real_haydn_129', 'real_haydn_130', 'real_haydn_131', 'real_haydn_132', 'real_haydn_133', 'real_haydn_134', 'real_haydn_135', 'real_haydn_136', 'real_haydn_137', 'real_haydn_138', 'real_haydn_139', 'real_haydn_140', 'real_haydn_141', 'real_haydn_142', 'real_haydn_143', 'real_haydn_144', 'real_haydn_145', 'real_haydn_146', 'real_liszt_147', 'real_liszt_148', 'real_liszt_149', 'real_liszt_150', 'real_liszt_151', 'real_liszt_152', 'real_liszt_153', 'real_liszt_154', 'real_mendelssohn_155', 'real_mendelssohn_156', 'real_mozart_157', 'real_mozart_158', 'real_mozart_159', 'real_mozart_160', 'real_mozart_161', 'real_mozart_162', 'real_mozart_163', 'real_mozart_164', 'real_mozart_165', 'real_mozart_166', 'real_mozart_167', 'real_mozart_168', 'real_mozart_169', 'real_mozart_170', 'real_mozart_171', 'real_mozart_172', 'real_mozart_173', 'real_mozart_174', 'real_mozart_175', 'real_mozart_176', 'real_mozart_177', 'real_mozart_178', 'real_mozart_179', 'real_mozart_180', 'real_mozart_181', 'real_mozart_182', 'real_mozart_183', 'real_mozart_184', 'real_mozart_185', 'real_mozart_186', 'real_mozart_187', 'real_mozart_188', 'real_mozart_189', 'real_mozart_190', 'real_mozart_191', 'real_mozart_192', 'real_mozart_193', 'real_mozart_194', 'real_mozart_195', 'real_mozart_196', 'real_mozart_197', 'real_mozart_198', 'real_mozart_199', 'real_mozart_200', 'real_mozart_201', 'real_mozart_202', 'real_mozart_203', 'real_mozart_204', 'real_mozart_205', 'real_mozart_206', 'real_mozart_207', 'real_mozart_208', 'real_mozart_209', 'real_mozart_210', 'real_mussorgsky_211', 'real_mussorgsky_212', 'real_rachmaninoff_213', 'real_schubert_214', 'real_schubert_215', 'real_schubert_216', 'real_schubert_217', 'real_schubert_218', 'real_schubert_219', 'real_schubert_220', 'real_schubert_221', 'real_schubert_222', 'real_schubert_223', 'real_schubert_224', 'real_schumann_225', 'real_schumann_226', 'real_schumann_227', 'real_schumann_228', 'real_tchaikovsky_229', 'real_tchaikovsky_230', 'real_tchaikovsky_231', 'real_tchaikovsky_232'],
    '训练': ['mdl_004', 'mdl_006', 'mdl_013', 'mdl_015', 'mdl_016', 'mdl_017', 'mdl_021', 'mdl_022', 'mdl_023', 'mdl_026', 'mdl_028', 'mdl_030', 'mdl_032', 'mdl_033', 'mdl_034', 'mdl_035', 'mdl_036', 'mdl_037', 'mdl_042', 'mdl_044', 'mdl_045', 'mdl_046', 'mdl_047', 'mdl_048', 'mdl_049', 'mdl_050', 'mdl_052', 'mdl_055', 'mdl_058', 'mdl_059', 'mdl_061', 'mdl_062', 'mdl_064', 'mdl_066', 'mdl_067', 'mdl_068', 'mdl_069', 'mdl_072', 'mdl_073', 'mdl_076', 'mdl_077', 'mdl_079', 'mdl_080', 'mdl_081', 'mdl_084', 'mdl_085', 'mdl_086', 'mdl_087', 'mdl_088', 'mdl_094', 'mdl_095', 'mdl_097', 'mdl_103', 'mdl_104', 'mdl_106', 'mdl_107', 'mdl_108', 'mdl_112', 'mdl_113', 'mdl_115', 'mdl_118', 'mdl_120', 'mdl_122', 'mdl_124', 'mdl_125', 'mdl_128', 'mdl_129', 'mdl_130', 'mdl_132', 'mdl_134', 'mdl_135', 'mdl_136', 'mdl_137', 'mdl_140', 'mdl_141', 'mdl_147', 'mdl_148', 'mdl_152', 'mdl_153', 'mdl_158', 'mdl_159', 'mdl_162', 'mdl_164', 'mdl_165', 'mdl_167', 'mdl_168', 'mdl_169', 'mdl_170', 'mdl_171', 'mdl_172', 'mdl_174', 'mdl_175', 'mdl_178', 'mdl_179', 'mdl_180', 'mdl_181', 'mdl_183', 'mdl_184', 'mdl_185', 'mdl_187', 'mdl_188', 'mdl_189', 'mdl_191', 'mdl_192', 'mdl_194', 'mdl_196', 'mdl_199', 'mdl_203', 'mdl_204', 'mdl_205', 'mdl_208', 'mdl_209', 'mdl_210', 'mdl_211', 'mdl_212', 'mdl_213', 'mdl_214', 'mdl_216', 'mdl_217', 'mdl_218', 'mdl_223', 'mdl_224', 'mdl_225', 'mdl_226', 'mdl_228', 'mdl_229', 'mdl_231', 'mdl_232', 'mdl_233', 'mdl_234', 'mdl_235', 'mdl_236', 'mdl_237', 'mdl_239', 'mdl_240', 'mdl_243', 'mdl_244', 'mdl_247', 'mdl_248', 'mdl_249', 'mdl_250', 'mdl_253', 'mdl_255', 'mdl_257', 'mdl_260', 'mdl_261', 'mdl_264', 'mdl_265', 'mdl_266', 'mdl_269', 'mdl_273', 'mdl_274', 'mdl_276', 'mdl_277', 'mdl_279', 'mdl_280', 'mdl_281', 'mdl_283', 'mdl_284', 'mdl_286', 'mdl_287', 'mdl_289', 'mdl_292', 'mdl_293', 'mdl_298', 'mdl_300', 'mdl_301', 'mdl_304', 'mdl_306', 'mdl_308', 'mdl_310', 'mdl_314', 'mdl_316', 'mdl_317', 'mdl_318', 'mdl_319', 'mdl_320', 'mdl_322', 'mdl_324', 'mdl_325', 'mdl_328', 'mdl_329', 'mdl_330', 'mdl_335', 'mdl_338', 'mdl_339', 'mdl_340', 'mdl_341', 'mdl_342', 'mdl_343', 'mdl_345', 'mdl_346', 'mdl_347', 'mdl_348', 'mdl_349', 'mdl_351', 'mdl_353', 'mdl_354', 'mdl_356', 'mdl_357', 'mdl_358', 'mdl_359', 'mdl_360', 'mdl_365', 'mdl_366', 'mdl_367', 'mdl_370', 'mdl_371', 'mdl_373', 'mdl_374', 'mdl_378', 'mdl_379', 'mdl_384', 'mdl_385', 'mdl_386', 'mdl_387', 'mdl_388', 'mdl_389', 'mdl_390', 'mdl_391', 'mdl_392', 'mdl_394', 'mdl_395', 'mdl_396', 'mdl_397', 'mdl_400', 'mdl_401', 'mdl_402', 'mdl_405', 'mdl_406', 'mdl_407', 'mdl_411', 'mdl_415', 'mdl_416', 'mdl_417', 'mdl_418'],
    '神经网络': ['nn_000','nn_001','nn_002','nn_003','nn_004','nn_005','nn_006','nn_008','nn_009','nn_013','nn_014','nn_015','nn_016','nn_017','nn_018','nn_019','nn_020','nn_021','nn_023','nn_024','nn_026','nn_027','nn_028','nn_029','nn_030','nn_031','nn_032','nn_033','nn_034','nn_035','nn_036','nn_037','nn_038','nn_039','nn_040','nn_041','nn_043','nn_044','nn_045','nn_046','nn_047','nn_048','nn_049','nn_053','nn_054','nn_055','nn_056','nn_057','nn_058','nn_059','nn_061','nn_063','nn_064','nn_066','nn_068','nn_070','nn_071','nn_072','nn_075','nn_076','nn_078','nn_079','nn_080','nn_081','nn_082','nn_083','nn_085','nn_086','nn_087','nn_089','nn_090','nn_092','nn_093','nn_095','nn_096','nn_097','nn_098','nn_099','nn_100','nn_101','nn_102','nn_103','nn_106','nn_107','nn_108','nn_109','nn_110','nn_112','nn_113','nn_114','nn_115','nn_116','nn_118','nn_120','nn_121','nn_122','nn_123','nn_124','nn_125','nn_126','nn_127','nn_128','nn_129','nn_130','nn_131','nn_132','nn_133','nn_136','nn_137','nn_138','nn_139','nn_140','nn_143','nn_147','nn_148','nn_149','nn_150','nn_151','nn_155','nn_156','nn_157','nn_158','nn_159','nn_160','nn_162','nn_164','nn_165','nn_166','nn_167','nn_168','nn_169','nn_170','nn_172','nn_173','nn_177','nn_178','nn_179','nn_182','nn_183','nn_184','nn_186','nn_188','nn_190','nn_193','nn_194','nn_195','nn_196','nn_198','nn_199','nn_200','nn_201','nn_203','nn_204','nn_206','nn_207','nn_208','nn_209','nn_210','nn_211','nn_212','nn_213','nn_214','nn_215','nn_218','nn_219','nn_220','nn_221','nn_222','nn_224','nn_225','nn_226','nn_228','nn_229','nn_231','nn_232','nn_233','nn_234','nn_235','nn_238','nn_239','nn_241','nn_242','nn_243','nn_244','nn_245','nn_246','nn_247','nn_248','nn_249','nn_250','nn_251','nn_252','nn_253','nn_254','nn_256','nn_258','nn_260','nn_264','nn_265','nn_266','nn_267','nn_268','nn_269','nn_270','nn_271','nn_273','nn_274','nn_276','nn_277','nn_278','nn_279','nn_280','nn_281','nn_282','nn_283','nn_284','nn_286','nn_287','nn_288','nn_290','nn_291','nn_297','nn_298','nn_300','nn_301','nn_303','nn_304','nn_305','nn_306','nn_307','nn_308','nn_309','nn_310','nn_312','nn_313','nn_314','nn_315','nn_316','nn_318','nn_319','nn_320','nn_321','nn_323','nn_324','nn_325','nn_326','nn_327','nn_328','nn_329','nn_330','nn_333','nn_334','nn_336','nn_339','nn_340','nn_341','nn_342','nn_343','nn_344','nn_345','nn_347','nn_348','nn_349','nn_351','nn_352','nn_353','nn_356','nn_357','nn_359','nn_360','nn_361','nn_362','nn_363','nn_364','nn_365','nn_367','nn_370','nn_372','nn_373','nn_375','nn_376','nn_377','nn_379','nn_380','nn_381','nn_382','nn_383','nn_384','nn_385','nn_386','nn_387','nn_388','nn_389','nn_390','nn_391','nn_392','nn_395','nn_396','nn_397','nn_399','nn_400','nn_402','nn_403','nn_404','nn_405','nn_407','nn_409','nn_410','nn_411','nn_412','nn_413','nn_414','nn_415','nn_416','nn_417','nn_418','nn_419','nn_422','nn_423','nn_424','nn_426','nn_427','nn_430','nn_431','nn_432','nn_433','nn_434','nn_435','nn_436','nn_438','nn_439','nn_440','nn_442','nn_443','nn_444','nn_445','nn_446','nn_447','nn_448','nn_449','nn_450','nn_452','nn_453','nn_454','nn_457','nn_458','nn_459','nn_460','nn_461','nn_462','nn_464','nn_465','nn_466','nn_467','nn_469','nn_470','nn_471','nn_473','nn_475','nn_476','nn_477','nn_478','nn_479','nn_480','nn_481','nn_482','nn_483','nn_484','nn_485','nn_486','nn_487','nn_488','nn_489','nn_490','nn_492','nn_493','nn_496','nn_497','nn_498','nn_500','nn_501','nn_502','nn_503','nn_504','nn_505','nn_506','nn_507','nn_508','nn_509','nn_510','nn_511','nn_512','nn_513','nn_518','nn_519','nn_520','nn_521','nn_522','nn_524','nn_526','nn_528','nn_529','nn_530','nn_534','nn_535','nn_538','nn_540','nn_541','nn_542','nn_544','nn_546','nn_549','nn_552','nn_553','nn_554','nn_555','nn_557','nn_558','nn_559','nn_560','nn_561','nn_562','nn_563','nn_564','nn_566','nn_567','nn_569','nn_570','nn_571','nn_573','nn_574','nn_575','nn_576','nn_577','nn_578','nn_579','nn_580','nn_583','nn_584','nn_585','nn_586','nn_589','nn_591','nn_592','nn_593','nn_594','nn_595','nn_596','nn_597','nn_598','nn_599','nn_600','nn_601','nn_602','nn_603','nn_604','nn_605','nn_606','nn_607','nn_608','nn_609','nn_611','nn_612','nn_615','nn_617','nn_618','nn_619','nn_620','nn_621','nn_622','nn_623','nn_624','nn_627','nn_630','nn_631','nn_632','nn_633','nn_634','nn_635','nn_636','nn_637','nn_638','nn_640','nn_642','nn_643','nn_644','nn_645','nn_647','nn_648','nn_649','nn_651','nn_652','nn_653','nn_654','nn_655','nn_656','nn_657','nn_659','nn_660','nn_661','nn_662','nn_663','nn_664','nn_666','nn_667','nn_669','nn_671','nn_672','nn_673','nn_675','nn_676','nn_678','nn_680','nn_682','nn_683','nn_684','nn_687','nn_689','nn_690','nn_693','nn_694','nn_696','nn_697','nn_699','nn_700','nn_701','nn_702','nn_703','nn_705','nn_706','nn_707','nn_708','nn_710','nn_711','nn_712','nn_715','nn_716','nn_718','nn_719','nn_720','nn_721','nn_723','nn_724','nn_725','nn_726','nn_727','nn_728','nn_729','nn_730','nn_731','nn_732','nn_733','nn_734','nn_735','nn_736','nn_737','nn_738','nn_739','nn_740','nn_741','nn_743','nn_744','nn_745','nn_746','nn_747','nn_749','nn_750','nn_751','nn_753','nn_754','nn_755','nn_756','nn_757','nn_758','nn_759','nn_761','nn_762','nn_763','nn_764','nn_765','nn_766','nn_767','nn_768','nn_770','nn_771','nn_773','nn_775','nn_776','nn_777','nn_778','nn_779','nn_780','nn_783','nn_784','nn_785','nn_786','nn_787','nn_788','nn_789','nn_790','nn_791','nn_792','nn_793','nn_795','nn_796','nn_797','nn_798','nn_800','nn_801','nn_802','nn_803','nn_804','nn_805','nn_808','nn_809','nn_811','nn_812','nn_816','nn_817','nn_819','nn_821','nn_822','nn_823','nn_824','nn_825','nn_826','nn_827','nn_829','nn_830','nn_831','nn_832','nn_833','nn_834','nn_835','nn_836','nn_837','nn_838','nn_839','nn_840','nn_841','nn_842','nn_844','nn_845','nn_846','nn_848','nn_849','nn_850','nn_851','nn_853','nn_854','nn_855','nn_856','nn_860','nn_861','nn_862','nn_863','nn_864','nn_865','nn_866','nn_867','nn_869','nn_870','nn_871','nn_872','nn_873','nn_874','nn_875','nn_876','nn_877','nn_878','nn_879','nn_881','nn_883','nn_886','nn_888','nn_889','nn_890','nn_892','nn_893','nn_894','nn_895','nn_896','nn_897','nn_898','nn_899']
  };

  function motifFamily(key) {
    var m = MOTIF_META[key];
    return m ? m[1] : '结构';
  }
  function motifName(key) {
    var m = MOTIF_META[key];
    return m ? m[0] : key;
  }
  function randomMotifKey(rnd) {
    var fams = Object.keys(MOTIF_FAMILIES);
    var list = MOTIF_FAMILIES[fams[Math.floor(rnd() * fams.length)]];
    return list[Math.floor(rnd() * list.length)];
  }
  /* 取一对动机：优先跨家族对比，避免整首曲子素材出自同一类 */
  function pickMotifPair(pool, rnd) {
    if (!pool || !pool.length) pool = ['arch', 'wave'];
    var a = pool[Math.floor(rnd() * pool.length)];
    if (typeof motifBias === 'function' && learn.n > 4) {
      var tot2 = 0, i2;
      for (i2 = 0; i2 < pool.length; i2++) if (MOTIFS[pool[i2]]) tot2 += motifBias(pool[i2]);
      if (tot2 > 0) {
        var r2 = rnd() * tot2;
        for (i2 = 0; i2 < pool.length; i2++) {
          if (!MOTIFS[pool[i2]]) continue;
          r2 -= motifBias(pool[i2]);
          if (r2 <= 0) { a = pool[i2]; break; }
        }
      }
    }
    if (!MOTIFS[a]) a = 'arch';
    var fa = motifFamily(a), diff = [], same = [];
    for (var i = 0; i < pool.length; i++) {
      var k = pool[i];
      if (!MOTIFS[k] || k === a) continue;
      if (motifFamily(k) !== fa) diff.push(k); else same.push(k);
    }
    var cand = diff.length ? diff : same;
    var b = cand.length ? cand[Math.floor(rnd() * cand.length)] : a;
    if (b === a) b = randomMotifKey(rnd);
    return [a, b];
  }

  function aliasStyleId(id) {
    if (id === 'deep') return 'night';
    if (id === 'dawn') return 'neon';
    return id;
  }
  function applyStyleVibe(st) {
    if (!st) return;
    var v = st.visual || {};
    if (v.hex) {
      var root = document.documentElement;
      root.style.setProperty('--accent', v.hex);
      root.style.setProperty('--accent-2', v.hex);
      root.style.setProperty('--accent-soft', hexToRgba(v.hex, 0.10));
      root.style.setProperty('--accent-line', hexToRgba(v.hex, 0.34));
      root.style.setProperty('--accent-glow', hexToRgba(v.hex, 0.55));
      if (v.hue != null) state.themeHue = v.hue;
    }
    var g = st.game || {};
    if (g.insts && g.insts.length) {
      state.instrument = g.insts[0];
      state.instOverride = g.insts[0];
      try { localStorage.setItem('cz_inst', g.insts[0]); } catch (e) {}
    }
    if (g.scale) { state.gsScale = g.scale; try { localStorage.setItem('cz_gsscale', g.scale); } catch (e) {} }
    toast('🎼 风格：' + st.icon + ' ' + st.name, 2000);
  }
  /* ===== 风格微调：把生成参数暴露出来，用户可自行调 ===== */
  var TWEAK_KEYS = ['bpm', 'liveliness', 'groove', 'arpChance', 'legato', 'swing', 'wave', 'waveCycles', 'percLayer', 'velScale', 'techAmt'];
  var TWEAK_SPECS = [
    { key: 'bpm', label: '速度 BPM', min: 50, max: 180, step: 1, fmt: function (v) { return Math.round(v) + ' BPM'; },
      hint: '调快：更紧凑、有推动力，但句子会变碎、长音变少；调慢：更舒展，但过慢容易拖沓。' },
    { key: 'liveliness', label: '灵动度', min: 0.6, max: 2.0, step: 0.05, fmt: function (v) { return v.toFixed(2); },
      hint: '调大：切分、弱拍装饰、跳进更多，更"活"；过大：音符变碎、像抢拍。' },
    { key: 'groove', label: '律动层', min: 0, max: 1.2, step: 0.05, fmt: function (v) { return v.toFixed(2); },
      hint: '调大：节奏织体更明显、更有律动；过大：盖过旋律、显吵；为 0：没有节奏骨架，更空灵。' },
    { key: 'arpChance', label: '琶音密度', min: 0, max: 0.9, step: 0.05, fmt: function (v) { return v.toFixed(2); },
      hint: '调大：分解和弦更多、更流动；过大：音符糊成一片、抢主旋律。' },
    { key: 'legato', label: '连奏（越大越黏）', min: 0.9, max: 1.15, step: 0.01, fmt: function (v) { return v.toFixed(2); },
      hint: '调大：音与音连起来、更歌唱；过大：糊成一团、听不清颗粒；调小：更断、更有颗粒感。' },
    { key: 'swing', label: '摇摆', min: 0, max: 0.12, step: 0.01, fmt: function (v) { return v.toFixed(2); },
      hint: '调大：后半拍被拖后、有摇摆律动；过大：节奏不稳、像跛脚。' },
    { key: 'wave', label: '起伏幅度', min: 0, max: 1.6, step: 0.05, fmt: function (v) { return v.toFixed(2); },
      hint: '调大：段落之间力度对比更强、有呼吸；过大：忽大忽小、失去连贯。' },
    { key: 'waveCycles', label: '起伏次数', min: 1, max: 6, step: 1, fmt: function (v) { return Math.round(v); },
      hint: '调大：起伏更频繁、变化快；调小：一条长线条、更平稳。配合「起伏幅度」才有效果。' },
    { key: 'percLayer', label: '打击层', min: 0, max: 1, step: 1, fmt: function (v) { return v >= 1 ? '开' : '关'; },
      hint: '开：有节奏骨架、更律动；关：纯旋律更空灵，适合冥想/疗愈。' },
    { key: 'techAmt', label: '技法密度（轮指/吐音/揉弦…）', min: 0, max: 1, step: 0.05, 'default': 0.5, fmt: function (v) { return v.toFixed(2); },
      hint: '调大：轮指、扫弦、吐音、滑音、揉弦更多，手上功夫更明显；过大：技法盖过旋律、显碎；为 0：只有干净的平铺单音。' },
    { key: 'velScale', label: '力度整体', min: 0.7, max: 1.1, step: 0.02, fmt: function (v) { return v.toFixed(2); },
      hint: '调大：整体更响更有冲击；过大：容易削顶发闷；调小：更轻更远，过小会听不清。' }
  ];
  var STYLE_BASE = {};
  (function () {
    for (var i = 0; i < STYLES.length; i++) {
      var st = STYLES[i], base = {};
      for (var k = 0; k < TWEAK_KEYS.length; k++) base[TWEAK_KEYS[k]] = st[TWEAK_KEYS[k]];
      base.bpmRange = st.bpmRange ? st.bpmRange.slice() : null;
      STYLE_BASE[st.id] = base;
    }
  })();
  /* ===== 自建风格：与预设分开，存 localStorage ===== */
  var customStyles = [];
  try { customStyles = JSON.parse(localStorage.getItem('cz_custom_styles') || '[]') || []; } catch (e) { customStyles = []; }
  function saveCustomStyles() {
    try { localStorage.setItem('cz_custom_styles', JSON.stringify(customStyles)); } catch (e) {}
  }
  function buildCustomStyle(def) {
    var base = null;
    for (var i = 0; i < STYLES.length; i++) if (STYLES[i].id === def.base && !STYLES[i].custom) { base = STYLES[i]; break; }
    if (!base) return null;
    var clone = JSON.parse(JSON.stringify(base));
    clone.id = def.id;
    clone.name = def.name;
    clone.icon = '🧩';
    clone.custom = true;
    clone.baseId = def.base;
    var baseBpm = STYLE_BASE[def.base] ? STYLE_BASE[def.base].bpm : base.bpm;
    var tw = def.tweaks || {};
    for (var k in tw) if (TWEAK_KEYS.indexOf(k) >= 0) clone[k] = tw[k];
    if (tw.bpm != null) {
      clone.bpm = tw.bpm;
      clone.bpmRange = [Math.round(tw.bpm * 0.945), Math.round(tw.bpm * 1.055)];
    }
    return clone;
  }
  function registerCustomStyle(def) {
    var st = buildCustomStyle(def);
    if (!st) return null;
    for (var i = STYLES.length - 1; i >= 0; i--) if (STYLES[i].id === def.id) STYLES.splice(i, 1);
    STYLES.push(st);
    return st;
  }
  function customDef(id) {
    for (var i = 0; i < customStyles.length; i++) if (customStyles[i].id === id) return customStyles[i];
    return null;
  }
  function createCustomStyle(baseId, name, tweaks) {
    var def = {
      id: 'cus_' + Math.floor(Math.random() * 1e9).toString(36),
      name: name || '自建风格',
      base: baseId || 'aurora',
      tweaks: tweaks || {},
      created: Date.now()
    };
    customStyles.push(def);
    saveCustomStyles();
    registerCustomStyle(def);
    return def;
  }
  function deleteCustomStyle(id) {
    customStyles = customStyles.filter(function (d) { return d.id !== id; });
    saveCustomStyles();
    for (var i = STYLES.length - 1; i >= 0; i--) if (STYLES[i].id === id && STYLES[i].custom) STYLES.splice(i, 1);
    if (state.genStyle === id) state.genStyle = 'auto';
    if (styleTweaks[id]) { delete styleTweaks[id]; saveStyleTweaks(); }
  }
  function customStylesList() { return customStyles.slice(); }
  (function () {
    customStyles.forEach(function (d) { registerCustomStyle(d); });
  })();

  /* 天籁：自建风格回落到它的预设基底 */
  function origBaseId(id) {
    var st = styleById(id);
    return (st && st.custom && st.baseId) ? st.baseId : id;
  }

  var styleTweaks = {};
  try { styleTweaks = JSON.parse(localStorage.getItem('cz_style_tweaks') || '{}') || {}; } catch (e) { styleTweaks = {}; }
  function saveStyleTweaks() {
    try { localStorage.setItem('cz_style_tweaks', JSON.stringify(styleTweaks)); } catch (e) {}
  }
  function applyStyleTweaks() {
    for (var sid in styleTweaks) {
      var st = styleById(sid), tw = styleTweaks[sid];
      if (!st || !tw) continue;
      for (var k in tw) {
        if (TWEAK_KEYS.indexOf(k) >= 0) st[k] = tw[k];
      }
      /* BPM 单独处理：同时收窄速度区间，避免生成时被原来的范围拉回去 */
      if (typeof tw.bpm === 'number') {
        st.bpm = tw.bpm;
        st.bpmRange = [Math.round(tw.bpm * 0.945), Math.round(tw.bpm * 1.055)];
      }
    }
  }
  function setStyleTweak(sid, key, value) {
    var cdef = customDef(sid);
    if (cdef) {
      /* 自建风格：直接改定义并重建，保证重启后还在 */
      cdef.tweaks = cdef.tweaks || {};
      cdef.tweaks[key] = value;
      if (key === 'bpm') cdef.tweaks.bpm = value;
      saveCustomStyles();
      registerCustomStyle(cdef);
      return;
    }
    if (!styleTweaks[sid]) styleTweaks[sid] = {};
    styleTweaks[sid][key] = value;
    if (key === 'bpm') styleTweaks[sid].bpmRange = [Math.round(value * 0.945), Math.round(value * 1.055)];
    saveStyleTweaks();
    applyStyleTweaks();
  }
  function resetStyleTweaks(sid) {
    delete styleTweaks[sid];
    saveStyleTweaks();
    var st = styleById(sid), base = STYLE_BASE[sid];
    if (st && base) for (var k in base) { if (base[k] !== null && base[k] !== undefined) st[k] = (k === 'bpmRange' ? base[k].slice() : base[k]); }
  }

  function renderTweakPanel() {
    var sel = $('twStyle'), box = $('twSliders');
    if (!sel || !box) return;
    /* 每次重建：预设 / 自建 分组 */
    var keep = sel.value;
    sel.innerHTML = '';
    var gPre = document.createElement('optgroup'); gPre.label = '预设风格';
    var gCus = document.createElement('optgroup'); gCus.label = '🧩 自建风格';
    STYLES.forEach(function (st) {
      var o = document.createElement('option');
      o.value = st.id; o.textContent = st.icon + ' ' + st.name;
      (st.custom ? gCus : gPre).appendChild(o);
    });
    sel.appendChild(gPre);
    if (gCus.children.length) sel.appendChild(gCus);
    if (keep && sel.querySelector('option[value="' + keep + '"]')) sel.value = keep;
    var sid = sel.value || STYLES[0].id;
    var st = styleById(sid);
    box.innerHTML = '';
    TWEAK_SPECS.forEach(function (sp) {
      var cur = st[sp.key];
      if (cur == null) cur = (sp['default'] != null ? sp['default'] : sp.min);
      var wrap = document.createElement('div'); wrap.className = 'tw-item';
      var lab = document.createElement('div'); lab.className = 'tw-lab';
      lab.innerHTML = '<span>' + sp.label + '</span><b>' + sp.fmt(cur) + '</b>';
      var input = document.createElement('input');
      input.type = 'range';
      input.min = sp.min; input.max = sp.max; input.step = sp.step;
      input.value = cur;
      input.addEventListener('input', function () {
        var v = parseFloat(input.value);
        setStyleTweak(sid, sp.key, v);
        lab.querySelector('b').textContent = sp.fmt(v);
      });
      wrap.appendChild(lab); wrap.appendChild(input);
      if (sp.hint) {
        var hint = document.createElement('div');
        hint.className = 'tw-hint';
        hint.textContent = sp.hint;
        wrap.appendChild(hint);
      }
      box.appendChild(wrap);
    });
  }
  function openTweakPanel() {
    var pnl = $('twPanel');
    if (!pnl) return;
    var sel = $('twStyle');
    if (sel) {
      var cur = (state.genStyle && state.genStyle !== 'auto') ? state.genStyle : 'aurora';
      if (styleById(cur)) sel.value = cur;
    }
    pnl.hidden = false;
    renderTweakPanel();
  }
  (function bindTweak() {
    var pnl = $('twPanel');
    if (!pnl) return;
    $('twClose').addEventListener('click', function () { pnl.hidden = true; });
    var sel = $('twStyle');
    if (sel) sel.addEventListener('change', renderTweakPanel);
    $('twSaveAs').addEventListener('click', function () {
      var sid = sel.value || STYLES[0].id;
      var st = styleById(sid);
      var name = ($('twName').value || '').trim() || (st.name + '·自建');
      var tw = {};
      TWEAK_KEYS.forEach(function (k) { if (st[k] != null) tw[k] = st[k]; });
      var def = createCustomStyle(st.custom ? st.baseId : sid, name, tw);
      renderTweakPanel();
      sel.value = def.id;
      renderTweakPanel();
      toast('🧩 已创建自建风格：<b>' + esc(def.name) + '</b>（在「生成风格」里可选）', 3000);
    });
    $('twDelete').addEventListener('click', function () {
      var sid = sel.value || '';
      if (!customDef(sid)) { toast('当前选中的不是自建风格', 2000); return; }
      var nm = styleById(sid).name;
      deleteCustomStyle(sid);
      sel.value = 'aurora';
      renderTweakPanel();
      toast('🗑 已删除自建风格「' + esc(nm) + '」', 2200);
    });
    $('twReset').addEventListener('click', function () {
      var sid = sel.value || STYLES[0].id;
      resetStyleTweaks(sid);
      renderTweakPanel();
      toast('已恢复「' + styleById(sid).name + '」默认参数', 2200);
    });
    $('twPlay').addEventListener('click', function () {
      var sid = sel.value || STYLES[0].id;
      state.genStyle = sid;
      pnl.hidden = true;
      restartSeq();
    });
    window.__twOpen = openTweakPanel;
  })();

  function styleById(id) {
    id = aliasStyleId(id);
    for (var i = 0; i < STYLES.length; i++) if (STYLES[i].id === id) return STYLES[i];
    return STYLES[0];
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function genTitle(rnd, style) {
    var key = style && style.custom ? (style.baseId || 'aurora') : ((style && style.id) || 'aurora');
    var b = TITLE_BANKS[key] || TITLE_BANKS.aurora;
    return makeTitle(b.a[Math.floor(rnd() * b.a.length)], b.b[Math.floor(rnd() * b.b.length)], b.c[Math.floor(rnd() * b.c.length)]);
  }
  function pickStyleId() {
    var g = state.genStyle;
    if (g && g !== 'auto' && styleById(g).id === g) return g;
    return STYLES[Math.floor(Math.random() * STYLES.length)].id;
  }

  /* 律动进化型：16 小节，鼓/低音/闪光/旋律逐段加入 */
  function composeEvolving(style, rnd, root, inst) {
    var scale = SCALES[style.scale] || SCALES.major;
    var sl = scale.length;
    var melody = [], chords = [], drums = [], sparkles = [], bassline = [], arp = [];
    var prog = PROGS['律动'][Math.floor(rnd() * PROGS['律动'].length)];
    var contour = CONTOURS[Math.floor(rnd() * CONTOURS.length)];
    var secPerBar = 240 / (style.bpm || 88);
    var targetSec = 76 + Math.floor(rnd() * 30);
    var totalBars = Math.max(24, Math.min(56, Math.round(targetSec / secPerBar)));
    totalBars += totalBars % 4;
    var introPhases = Math.ceil((style.introBeats || 0) / 16);
    totalBars += introPhases * 4;
    var phases = totalBars / 4;
    var phasePats = [[0, 3, 6], [0, 1.5, 4, 6, 10], [0, 1.5, 2.5, 4, 6, 9, 12], [0, 1.5, 2.5, 4, 5.5, 6, 8, 9.5, 12, 14]];
    var evolMotifPool = (style.motifs || ['wave', 'rise', 'lilt', 'classical']).slice();
    if (rnd() < 0.6) evolMotifPool.push(randomMotifKey(rnd));
    var evPair = pickMotifPair(evolMotifPool, rnd);
    var evA = MOTIFS[evPair[0]] || MOTIFS.wave;
    var evB = MOTIFS[evPair[1]] || MOTIFS.rise;


    for (var ph = 0; ph < phases; ph++) {
      var base = ph * 16;
      var isIntro = ph < introPhases;
      var isOutro = !isIntro && ph >= phases - 1;
      var layer = isIntro ? 0 : (ph < phases - 2 ? 1 : 2);
      var env = isIntro ? 0.5 : (isOutro ? 0.35 : 1);
      var deg = prog[ph % prog.length];
      var chord = [];
      for (var off = 0; off < 3; off++) {
        var di = deg + off * 2;
        chord.push(root + scale[di % sl] + 12 * Math.floor(di / sl));
      }
      chords.push({ t: base, midis: [chord[0] + 12, chord[1] + 12, chord[2] + 12, chord[0] + 24], vel: 0.56 * env });
      var nd2 = prog[(ph + 1) % prog.length];
      var nch2 = [];
      for (var no2 = 0; no2 < 3; no2++) {
        var ndi2 = nd2 + no2 * 2;
        nch2.push(root + scale[ndi2 % sl] + 12 * Math.floor(ndi2 / sl));
      }
      chords.push({ t: base + 8, midis: [nch2[0] + 12, nch2[1] + 12, nch2[2] + 12, nch2[0] + 24], vel: 0.46 * env });

      var bassMidi = root - 12 + scale[deg % sl];
      if (isIntro) {
        bassline.push({ t: base, midi: bassMidi, vel: 0.5 });
        bassline.push({ t: base + 8, midi: bassMidi, vel: 0.32 });
      } else if (!isOutro) {
        for (var bt = 0; bt < 16; bt++) {
          bassline.push({ t: base + bt, midi: bassMidi + (bt % 4 === 2 ? 7 : 0), vel: (bt % 2 ? 0.2 : 0.32) * env });
        }
      }
      if (style.bright && (isIntro ? ph % 1 === 0 : true)) {
        sparkles.push({ t: base + 4 + rnd() * 8, midi: chord[2] + 24, vel: (isIntro ? 0.04 : 0.06) * env });
      }

      if (!isIntro && !isOutro) {
        var useB = ph >= Math.floor(phases / 2);
        var motif = useB ? evB : evA;
        /* 每段做一种变形：原样 / 倒影 / 移位 / 节奏位移，避免逐段照抄 */
        var varMode = ph % 4;
        var invertE = varMode === 1;
        var seqE = varMode === 2 ? 1 : 0;
        var shiftE = varMode === 3 ? 0.25 : 0;
        for (var repE = 0; repE < 2; repE++) {
          var degW = deg + (repE ? seqE : 0);
          for (var miE = 0; miE < motif.length; miE++) {
            degW += motif[miE][1] * (invertE ? -1 : 1);
            var strongE = (motif[miE][0] * 2) % 2 === 0;
            if (strongE) {
              var bestE = deg, bestDE = 99;
              for (var cE = 0; cE < 3; cE++) {
                var candE = deg + cE * 2;
                if (Math.abs(degW - candE) < bestDE) { bestDE = Math.abs(degW - candE); bestE = candE; }
              }
              degW = bestE;
            }
            while (degW > deg + 9) degW -= sl;
            while (degW < deg - 7) degW += sl;
            var midiE = root + scale[((degW % sl) + sl) % sl] + 12 * Math.floor(degW / sl) + 24;
            if (midiE < root + 12) midiE += 12;
            if (midiE > root + 36) midiE -= 12;
            var velE = (0.42 + layer * 0.08 + (strongE ? 0.1 : 0)) * env * (repE ? 0.85 : 1);
            var whenE = base + repE * 8 + motif[miE][0] + shiftE + (rnd() - 0.5) * 0.015;
            if (whenE >= base + 15.5) continue;
            melody.push({ t: whenE, midi: midiE, vel: velE });
            /* 弱拍点缀：轻的跳进音，制造律动与弹跳 */
            if (rnd() < 0.3) {
              melody.push({ t: whenE + 0.25, midi: midiE + (rnd() < 0.5 ? scale[1] : -scale[1]), vel: velE * 0.4, short: true });
            }
            if (rnd() < 0.18) melody.push({ t: whenE + 0.5, midi: midiE + (rnd() < 0.5 ? 12 : 0), vel: velE * 0.3, short: true });
          }
        }
        if (ph === phases - 2) melody.push({ t: base + 15, midi: root + 24, vel: 0.4 * env });
      } else if (isOutro) {
        melody.push({ t: base + 4, midi: chord[0] + 24, vel: 0.16 });
      }

      if (layer >= 2 && !isIntro && !isOutro) {
        [0, 2, 4, 6, 8, 10, 12, 14].forEach(function (bt2) { drums.push({ kind: 'kick', t: base + bt2, vel: (bt2 % 4 === 0 ? 0.5 : 0.34) * env }); });
        for (var h3 = 0; h3 < 16; h3++) drums.push({ kind: 'hat', t: base + h3 + (h3 % 2 ? 0 : 0.5), vel: (h3 % 4 === 0 ? 0.1 : 0.07) * env });
      } else if (layer >= 1 && !isIntro && !isOutro) {
        for (var h1 = 0; h1 < 16; h1 += 4) drums.push({ kind: 'hat', t: base + h1, vel: 0.07 * env });
      }
    }
    if (style.sparkle && style.sparkle !== 1) {
      for (var sp2 = 0; sp2 < sparkles.length; sp2++) sparkles[sp2].vel *= style.sparkle;
    }
    melody = applyIdioms(melody, chords, inst, rnd);
    if (style.wave) {
      var tb2 = Math.max(1, phases * 16);
      var wc2 = style.waveCycles || 2;
      var wave2 = function (arr, amp) {
        for (var w2 = 0; w2 < arr.length; w2++) {
          var ev2 = arr[w2];
          var ph2 = (ev2.t % tb2) / tb2;
          ev2.vel *= 1 - amp * 0.5 + amp * 0.5 * (0.5 + 0.5 * Math.sin(2 * Math.PI * ph2 * wc2 - Math.PI / 2));
        }
      };
      wave2(melody, style.wave);
      wave2(chords, style.wave * 0.85);
      wave2(arp, style.wave);
      wave2(bassline, style.wave * 0.9);
      wave2(sparkles, style.wave * 0.6);
    }
    drums.length = 0;
    var softK2 = style.velScale || 1;
    [melody, chords, drums, sparkles, bassline].forEach(function (arr) {
      for (var vi2 = 0; vi2 < arr.length; vi2++) if (arr[vi2] && arr[vi2].vel) arr[vi2].vel = Math.max(0.02, Math.min(0.95, arr[vi2].vel * softK2));
    });
    var percEv2 = addGrooveLayer(style, rnd, scale, root, sl, melody, phases * 4, introPhases * 4);
    if (percEv2) {
      for (var q2 = 0; q2 < percEv2.notes.length; q2++) arp.push({ t: percEv2.notes[q2].t, midi: percEv2.notes[q2].midi, vel: percEv2.notes[q2].vel, perc: true });
      arp = arp.filter(function (a4) { return a4.perc || Math.random() < 0.45; });
    }
    melody = shapeMelody(melody, scale, root, 24);
    melody = applyExpression(melody, phases, style.bpm || 88);
    melody = withDurations(melody, style);
    melody = articulate(melody, { inst: inst, rnd: rnd, scale: scale, root: root, OCT: 24, bpm: style.bpm, style: style });
    melody = withDurations(melody, style);
    if (rnd() < (style.arpChance || 0.3) * (style.liveliness || 1)) {
      for (var ae = 0; ae < chords.length; ae++) {
        var ce2 = chords[ae];
        if (ce2.t < introPhases * 16) continue;
        for (var ak2 = 0; ak2 < 4; ak2++) {
          arp.push({ t: ce2.t + ak2 * 0.5 + (rnd() - 0.5) * 0.02, midi: ce2.midis[ak2 % ce2.midis.length] + (rnd() < 0.3 ? 12 : 0), vel: 0.06 + rnd() * 0.05 });
        }
      }
    }
    return { bars: totalBars, melody: melody, chords: chords, drums: drums, sparkles: sparkles, bassline: bassline, arp: arp, counter: [], percInst: percEv2 ? percEv2.inst : null, legato: style.legato || 0, doubleInst: style.legato ? 'violin' : null, chordInst: style.legato ? 'violin' : 'harp', motifNames: [motifName(evPair[0]), motifName(evPair[1])], motifKeys: [evPair[0], evPair[1]] };
  }

  var INST_PROFILES = {
    flute: { char: 'sustain' }, clarinet: { char: 'sustain' },
    bell: { char: 'sustain' }, bianzhong: { char: 'sustain' }, synth: { char: 'sustain' }, ep: { char: 'soft' },
    musicbox: { char: 'pluck' }, piano: { char: 'pluck' }, marimba: { char: 'pluck' }, handpan: { char: 'percussive' },
    violin: { char: 'sustain' }, harp: { char: 'pluck' }, piccolo: { char: 'sustain' },
    sax: { char: 'sustain' }, trumpet: { char: 'sustain' }, guitar: { char: 'pluck' },
    bass: { char: 'pluck' }, recorder: { char: 'sustain' }, panflute: { char: 'sustain' },

    guzheng: { char: 'pluck' }, pipa: { char: 'pluck' },
    handpan: { char: 'perc' }
  };

  var INST_OVERTONES = {
    guzheng: 0.85, pipa: 0.9, bell: 0.7, bianzhong: 0.75, piano: 0.6, marimba: 0.55, musicbox: 0.5,
    flute: 0.3, clarinet: 0.4, ep: 0.45, handpan: 0.6, synth: 0.5,
    handpan: 0.5
  };
  var VIS_STYLE = {
    aurora: { rot: 0.045, zoom: 0.05, pulse: 0.85, point: 0.85, hue: 0.2, wave: 1.1, gap: 220 },
    night:  { rot: 0.055, zoom: 0.06, pulse: 0.95, point: 0.9, hue: 0.28, wave: 1.0, gap: 190 },
    neon:   { rot: 0.085, zoom: 0.075, pulse: 1.08, point: 0.95, hue: 0.5, wave: 1.25, gap: 140 },
    pulse:  { rot: 0.075, zoom: 0.07, pulse: 1.05, point: 0.95, hue: 0.45, wave: 1.3, gap: 150 },
    grow:   { rot: 0.065, zoom: 0.065, pulse: 1.0, point: 0.9, hue: 0.4, wave: 1.2, gap: 160 }
  };

  var ORIG_STYLE_PARAMS = {
    aurora: { scale: [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24], bpm: 60, density: 0.22, drums: 'lite', inst: 'flute', comp: 'marimba', leads: ['flute', 'harp', 'musicbox', 'clarinet'] },
    grow:   { scale: [0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 19, 21], bpm: 76, density: 0.34, drums: 'groove', inst: 'flute', comp: 'bell', leads: ['flute', 'harp', 'marimba', 'bell'] },
    abyss:  { scale: [0, 3, 5, 7, 10, 12, 15, 17, 19, 22, 24], bpm: 48, density: 0.26, drums: 'lite', inst: 'clarinet', comp: 'handpan', leads: ['clarinet', 'handpan', 'piano', 'bianzhong'] },
    night:  { scale: [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24], bpm: 112, density: 0.5, drums: 'lite', inst: 'musicbox', comp: 'marimba', leads: ['musicbox', 'marimba', 'piccolo', 'ep'] },
    pulse:  { scale: [0, 2, 3, 5, 7, 9, 10, 12, 14, 15, 17, 19], bpm: 84, density: 0.3, drums: 'lite', inst: 'clarinet', comp: 'handpan', leads: ['clarinet', 'handpan', 'flute', 'piano'] },
    zen:    { scale: [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24], bpm: 40, density: 0.12, drums: 'none', inst: 'handpan', comp: 'bell', leads: ['handpan', 'harp', 'flute', 'clarinet'] },
    neon:   { scale: [0, 2, 3, 5, 7, 9, 10, 12, 14, 15, 17, 19], bpm: 100, density: 0.38, drums: 'groove', inst: 'synth', comp: 'marimba', leads: ['synth', 'marimba', 'piccolo', 'ep'] }
  };
  function resolveStyleId() {
    if (state.genStyle && state.genStyle !== 'auto') {
      var want = aliasStyleId(state.genStyle);
      for (var i = 0; i < STYLES.length; i++) if (STYLES[i].id === want) return want;
    }
    return STYLES[Math.floor(Math.random() * STYLES.length)].id;
  }

  /* 最初的即兴生成器（固定成曲）：风格化五声/调式 + 逐段演化 */
  var ORN_BY_INST = {
    sax: ['scoop', 'fall', 'turn', 'bend'],
    trumpet: ['scoop', 'fall', 'turn'],
    guitar: ['grace', 'bend', 'run', 'repeat'],
    bass: ['grace', 'repeat', 'ghost'],
    recorder: ['scoop', 'fall', 'turn'],
    panflute: ['scoop', 'fall', 'ghost'],
    guzheng: ['grace', 'bend', 'run', 'repeat', 'fall', 'ghost'],
    pipa: ['grace', 'bend', 'run', 'repeat', 'ghost'],
    harp: ['run', 'grace'],
    violin: ['scoop', 'fall', 'bend', 'repeat'],
    flute: ['scoop', 'fall', 'turn', 'ghost'],
    clarinet: ['scoop', 'fall', 'turn'],
    piccolo: ['scoop', 'fall'],
    handpan: ['repeat', 'turn'],
    marimba: ['run', 'turn', 'repeat'],
    bell: ['repeat', 'ghost'],
    bianzhong: ['repeat', 'ghost'],
    piano: ['grace', 'run'],
    ep: ['grace', 'ghost'],
    synth: ['grace', 'fall'],
    musicbox: ['grace', 'repeat']
  };
  function ornamentize(melody, t, midi, vel, inst, rnd) {
    var list = ORN_BY_INST[inst];
    if (!list || rnd() > 0.10) return;
    var pick = list[Math.floor(rnd() * list.length)];
    if (pick === 'grace') melody.push({ t: t - 0.07, midi: midi - 2, vel: vel * 0.5 });
    else if (pick === 'bend') {
      melody.push({ t: t - 0.07, midi: midi - 1, vel: vel * 0.45 });
      melody.push({ t: t - 0.035, midi: midi, vel: vel * 0.3 });
    } else if (pick === 'scoop') melody.push({ t: t - 0.08, midi: midi - 3, vel: vel * 0.4 });
    else if (pick === 'fall') melody.push({ t: t + 0.09, midi: midi - 2, vel: vel * 0.38 });
    else if (pick === 'turn') {
      melody.push({ t: t + 0.07, midi: midi + 2, vel: vel * 0.32 });
      melody.push({ t: t + 0.14, midi: midi, vel: vel * 0.26 });
    } else if (pick === 'run') {
      for (var i2 = 1; i2 <= 2; i2++) melody.push({ t: t - 0.06 * i2, midi: midi - i2 * 2, vel: vel * 0.34 });
    } else if (pick === 'repeat') melody.push({ t: t + 0.055, midi: midi, vel: vel * 0.4 });
    else if (pick === 'ghost') melody.push({ t: t + 0.01, midi: midi, vel: vel * 0.18 });
  }

  function composeOriginalPiece(opts) {
    opts = opts || {};
    var sid0 = aliasStyleId(opts.styleId);
    var sid = (opts.styleId && ORIG_STYLE_PARAMS[sid0]) ? sid0 : 'aurora';
    var sp = ORIG_STYLE_PARAMS[sid];
    var bpm = opts.bpm || sp.bpm;
    var seed = (opts.seed == null ? 1234567 : opts.seed) >>> 0;
    var rnd = mulberry32(seed);
    var shifts = [-5, -3, 0, 2, 3, 5];
    var rootShift = (opts.rootShift != null) ? opts.rootShift : shifts[Math.floor(rnd() * shifts.length)];
    var scaleArr = sp.scale;
    var cycles = 16;
    /* 先选主奏乐器（考虑乐器特点），再决定编配 */
    var leadPool = sp.leads || [sp.inst];
    var ORCH_SET = { violin: 1, harp: 1, flute: 1, clarinet: 1, piccolo: 1, sax: 1, trumpet: 1, recorder: 1, panflute: 1, bell: 1, bianzhong: 1 };
    var leanPool = leadPool.filter(function (x) { return !ORCH_SET[x]; });
    var inst = opts.instrument || (leanPool.length ? leanPool[Math.floor(rnd() * leanPool.length)] : 'piano');
    var prof = INST_PROFILES[inst] || { char: 'sustain' };
    var arrange = rnd();
    var hasDrums = opts.heal ? false : (arrange < 0.62);   /* 疗愈曲不出鼓 */
    var hasPad = false;                          // 彻底不要背景管弦铺底
    var drumLead = opts.heal ? false : (prof.char === 'perc' ? true : (sid === 'pulse' ? rnd() < 0.7 : rnd() < 0.15));
    var compKind = 'none';
    var densityBase = sp.density + (prof.char === 'pluck' ? 0.06 : (prof.char === 'sustain' ? -0.04 : 0.02));
    var melody = [], chords = [], drums = [], sparkles = [], bassline = [], arp = [], counter = [];
    var GROW_STEPS = [[0, 16], [0, 8, 16, 24], [0, 4, 8, 12, 16, 20, 24, 28], [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30]];
    var GROW_TR = [0, 2, -2, 5];
    for (var cy = 0; cy < cycles; cy++) {
      var stage = Math.min(3, Math.floor(cy / 4));
      var tr = rootShift + (cy % 4 === 2 ? 2 : 0);
      if (sid === 'grow') tr = rootShift + GROW_TR[stage] + (cy % 4 === 2 ? 2 : 0);
      var arc = 0.85 + 0.3 * Math.sin(Math.PI * (cy + 0.5) / cycles);
      var density = cy === cycles - 1 ? densityBase * 0.5 : (densityBase + 0.12 * Math.min(1, cy / 8));
      if (sid === 'grow') density *= [0.5, 0.8, 1.05, 1.15][stage];
      var epic = sid === 'pulse' ? (0.68 + 0.5 * Math.min(1, cy / 12)) : 1;
      for (var i = 0; i < 32; i++) {
        var t = (cy * 32 + i) * 0.25;
        if (hasDrums) {
          if (sid === 'pulse') {
            if (i === 0) drums.push({ kind: 'kick', t: t, vel: 1 });
            if (i === 12 || i === 28) drums.push({ kind: 'kick', t: t, vel: 0.9 });
            if (i === 16) drums.push({ kind: 'fdrum', t: t, midi: 36 + tr, vel: 0.95 });
            if (i === 24 && rnd() < 0.75) drums.push({ kind: 'fdrum', t: t, midi: 43 + tr, vel: 0.6 });
            if (cy >= 10 && i >= 24 && i % 2 === 0) {
              drums.push({ kind: 'tabla', t: t, midi: 48 + scaleArr[Math.floor(rnd() * scaleArr.length)] + tr, vel: 0.5 * epic });
            }
          } else if (sid === 'grow') {
            if (stage >= 2 && i % 8 === 0) drums.push({ kind: 'kick', t: t, vel: 0.88 });
            if (stage >= 2 && i % 4 === 2) drums.push({ kind: 'tabla', t: t, midi: 45 + scaleArr[Math.floor(rnd() * scaleArr.length)] + tr, vel: 0.34 });
            if (stage >= 3 && i % 2 === 1 && rnd() < 0.7) drums.push({ kind: 'tabla', t: t, midi: 52 + tr, vel: 0.2 });
          } else {
            var kickMain = sp.drums === 'strong' ? (i % 8 === 0 || i % 8 === 4) : (i === 0 || i === 12);
            if (kickMain) drums.push({ kind: 'kick', t: t, vel: 0.95 });
            if (i === 6 || i === 22) drums.push({ kind: 'kick', t: t + (rnd() - 0.5) * 0.012, vel: sp.drums === 'sparse' ? 0.28 : 0.42 });
          }
        }
        if (i % 16 === 0) bassline.push({ t: t, midi: 45 + tr, vel: 0.75 });
        if (sid === 'pulse' && i % 8 === 0) bassline.push({ t: t + 0.5, midi: 45 + tr, vel: 0.45 * epic });
        if (hasPad && i % 32 === 0) chords.push({ t: t, midis: [48 + tr, 55 + tr, 60 + tr], vel: 0.8 });

        if (sid === 'pulse') {
          if (drumLead && i % 4 === 0) {
            var pdm = 48 + scaleArr[Math.floor(rnd() * scaleArr.length)] + tr;
            drums.push({ kind: 'tabla', t: t, midi: pdm, vel: (i % 8 === 0 ? 0.85 : 0.5) * epic });
            if (i % 8 === 0 && rnd() < 0.4) drums.push({ kind: 'fdrum', t: t + 0.02, midi: 36 + tr, vel: 0.7 * epic });
          } else if (!drumLead && i % 8 === 0 && rnd() < 0.88) {
            var pm = 48 + scaleArr[Math.floor(rnd() * scaleArr.length)] + tr;
            melody.push({ t: t, midi: pm, vel: 0.8 * epic * arc });
            ornamentize(melody, t, pm, 0.8 * epic * arc, inst, rnd);
            melody.push({ t: t + 0.02, midi: pm - 12, vel: 0.45 * epic });
            if (rnd() < 0.3) melody.push({ t: t + 0.25, midi: pm + 7, vel: 0.35 * epic });
          }
        } else if (sid === 'grow') {
          if (!drumLead) {
            var steps = GROW_STEPS[stage];
            if (steps.indexOf(i) >= 0 && rnd() < density) {
              var gm = 60 + scaleArr[Math.floor(rnd() * scaleArr.length)] + tr;
              melody.push({ t: t, midi: gm, vel: (0.55 + stage * 0.1 + rnd() * 0.1) * arc });
              ornamentize(melody, t, gm, 0.6 * arc, inst, rnd);
              if (stage >= 1 && i % 4 === 0) arp.push({ t: t + 0.375, midi: gm + 12, vel: 0.14 });
              if (stage >= 2 && i % 8 === 0) arp.push({ t: t + 0.25, midi: gm + 7, vel: 0.12 });
              if (stage >= 3 && rnd() < 0.4) arp.push({ t: t + 0.125, midi: gm + 19, vel: 0.1 });
            }
          }
        } else {
          if (drumLead) {
            if (i % 4 === 0 && (i % 8 !== 6 || rnd() < 0.6)) {
              var dm = 48 + scaleArr[Math.floor(rnd() * scaleArr.length)] + tr;
              drums.push({ kind: sid === 'pulse' ? 'tabla' : 'fdrum', t: t, midi: dm, vel: i % 8 === 0 ? 0.8 : 0.45 + rnd() * 0.2 });
            }
          }
          if (!hasPad && !drumLead && compKind === 'arp' && i % 4 === 0) {
            arp.push({ t: t, midi: 60 + scaleArr[Math.floor((i / 4) % scaleArr.length)] + tr, vel: 0.2 });
          }
          if (compKind === 'bell' && i % 8 === 4) {
            sparkles.push({ t: t, midi: 72 + scaleArr[Math.floor(rnd() * scaleArr.length)] + tr, vel: 0.18 });
          }
          if (i % 2 === 0 && rnd() < (drumLead ? density * 0.3 : density)) {
            var midi = 60 + scaleArr[Math.floor(rnd() * scaleArr.length)] + tr;
            if (rnd() < 0.18) midi += 12;
            melody.push({ t: t, midi: midi, vel: (0.62 + rnd() * 0.2) * arc });
            ornamentize(melody, t, midi, 0.7 * arc, inst, rnd);
            if (rnd() < 0.1) sparkles.push({ t: t + 0.125, midi: midi + 12, vel: 0.16 });
          }
        }
      }
    }
    drums.length = 0; drumLead = false;
    return {
      id: 'orig-' + sid + '-' + seed.toString(36),
      name: opts.name || '即兴',
      styleId: sid, mood: styleById(sid).mood || '优美', bpm: bpm,
      root: 48 + rootShift, scaleName: styleById(sid).scale, instrument: inst,
      seed: seed, bars: cycles * 2, created: opts.created || Date.now(),
      wet: 0.5, engine: 'original', mode: hasDrums || drumLead ? 'ensemble' : 'duo', drumLead: false,
      melody: melody, chords: chords, drums: drums, sparkles: sparkles, bassline: bassline,
      arp: arp, counter: counter, arpInst: sp.comp, counterInst: sp.comp, sparkInst: 'bell'
    };
  }

  /* 作曲：8 小节 / 4 个和弦段落；三种气质（空灵 / 优美 / 震撼） */
  /* 旋律塑形：去掉机械同音重复，保证高点落在后半段，句尾收音 */
  function shapeMelody(mel, scale, root, OCT) {
    if (!mel.length) return mel;
    var s2 = mel.slice().sort(function (a, b) { return a.t - b.t; });
    var step = scale[1] || 2;
    var i, prev = null;
    for (i = 0; i < s2.length; i++) {
      var n = s2[i];
      if (prev && n.midi === prev.midi && !n.grace && !n.tech) {
        var gap = n.t - prev.t;
        if (gap < 0.85) {
          /* 相邻同音：换到邻音，避免"哒哒哒" */
          var up = (i % 2 === 0);
          n.midi += up ? step : -step;
        }
      }
      prev = n;
    }
    /* 收束：末音落到主音，避免悬空 */
    var lastN = s2[s2.length - 1];
    if (lastN && !lastN.tech) {
      var tonicPc = ((root % 12) + 12) % 12;
      var cur = ((lastN.midi % 12) + 12) % 12;
      var diff = ((tonicPc - cur) % 12 + 12) % 12;
      if (diff > 6) diff -= 12;
      if (diff !== 0) lastN.midi += diff;
    }
    /* 高点后置：如果最高音太靠前，降八度并抬高后半段的音 */
    if (s2.length >= 8) {
      var hi = 0, hiIdx = 0;
      for (i = 0; i < s2.length; i++) if (s2[i].midi > hi) { hi = s2[i].midi; hiIdx = i; }
      if (hiIdx < s2.length * 0.4) {
        if (hi - 12 > root + (OCT || 24) - 12) s2[hiIdx].midi = hi - 12;
        var tgt = s2[Math.min(s2.length - 1, Math.floor(s2.length * 0.72))];
        if (tgt) tgt.midi = Math.min(root + (OCT || 24) + 19, Math.max(tgt.midi, hi - 2));
      }
    }
    return s2;
  }

  /* 段落起伏：不是从头到尾一个音量一个音区，要有 A/B 对比、副旋律、渐强与收尾 */
  /* 吹奏/拉弦：一个音可以很短也可以很长，急时一秒五个音以上，慢时五秒以上 */
  var SUSTAIN_FAM = { flute: 1, clarinet: 1, violin: 1, panflute: 1, piccolo: 1, recorder: 1, sax: 1, trumpet: 1 };
  function articulate(mel, ctx) {
    if (!mel || mel.length < 8) return mel;
    var inst = ctx.inst, rnd = ctx.rnd, scale = ctx.scale || [0, 2, 4, 5, 7, 9, 11];
    var sl = scale.length, isSus = !!SUSTAIN_FAM[inst];
    if (!isSus) return mel;
    var beat = 60 / Math.max(40, ctx.bpm || 90);
    var m = mel.slice().sort(function (a, b) { return a.t - b.t; });

    /* --- 长音：在段落交界处把一个音拉长到 3–7 秒，并清掉覆盖范围内的音 --- */
    var longCount = 0, maxLong = Math.max(2, Math.round(m.length / 40));
    for (var li = 4; li < m.length - 4 && longCount < maxLong; li++) {
      var ln = m[li];
      if (ln.tech) continue;
      if ((ln.t % 8) > 0.4 && (ln.t % 4) > 0.3) continue;      /* 只在乐句头附近 */
      if (rnd() > 0.55) continue;
      var wantSec = 3 + rnd() * 4;                              /* 3–7 秒 */
      var lenBeats = Math.min(12, wantSec / beat);
      /* 清掉会被长音盖住的后续音 */
      for (var lj = li + 1; lj < m.length; lj++) {
        if (m[lj].t >= ln.t + lenBeats - 0.25) break;
        m[lj].t = -1;
      }
      ln.dur = lenBeats;
      ln.long = true;
      ln.vel *= 0.92;
      longCount++;
    }
    m = m.filter(function (x) { return x.t >= 0; });

    /* --- 快句：急的段落里塞 16 分音符跑句，一秒五个音以上 --- */
    var fastChance = 0.05 + 0.08 * ((ctx.style && ctx.style.liveliness) || 1);
    var extra = [];
    for (var fi = 0; fi < m.length; fi++) {
      var fn = m[fi];
      if (fn.long || rnd() > fastChance) continue;
      if ((fn.t % 8) > 6.5) continue;
      var up = rnd() < 0.55;
      for (var rn = 1; rn <= 2; rn++) {
        var stepDeg = (scale.indexOf(((fn.midi - ctx.root) % 12 + 12) % 12) + (up ? rn : -rn));
        var pcDeg = ((stepDeg % sl) + sl) % sl;
        var octOff = Math.floor(stepDeg / sl);
        extra.push({ t: fn.t + rn * 0.16, midi: ctx.root + scale[pcDeg] + 12 * octOff + (ctx.OCT || 24), vel: fn.vel * (0.58 - rn * 0.14) });
      }
    }
    if (extra.length) m = m.concat(extra).sort(function (a, b) { return a.t - b.t; });

    /* 长音优先，其它音不要与长音重叠太多 */
    return m;
  }

  function shapeArrangement(P, sections, rnd, style, root, scale, OCT) {
    if (!sections || sections < 4) return;
    var archs = [
      [0.60, 0.74, 0.90, 1.08, 1.24, 1.14, 0.94, 0.72],           /* 拱形，高潮在 2/3 */
      [0.84, 0.96, 1.04, 1.14, 1.02, 0.94, 1.16, 1.26, 0.82],      /* 双峰 */
      [0.58, 0.70, 0.84, 0.98, 1.12, 1.24, 1.32, 1.18, 0.90]       /* 持续渐强 */
    ];
    var arch = archs[Math.floor(rnd() * archs.length)];
    function energyAt(sec) {
      var idx = Math.min(arch.length - 1, Math.floor(sec * arch.length / sections));
      return arch[idx];
    }
    var B0 = Math.floor(sections * 0.42), B1 = Math.max(B0 + 1, Math.floor(sections * 0.72));

    /* 2) 旋律：力度跟随能量；弱段减少装饰音；B 段抬高音区形成对比 */
    var kept = [];
    for (var i = 0; i < P.melody.length; i++) {
      var n = P.melody[i];
      var sec = Math.floor(n.t / 8);
      var e = energyAt(sec);
      if (e < 0.86 && n.tech && rnd() < 0.55) continue;
      if (e < 0.80 && !n.tech && rnd() < 0.16) continue;
      n.vel *= (0.72 + 0.5 * e);
      if (sec >= B0 && sec < B1 && !n.tech && rnd() < 0.32) {
        if (n.midi < root + (OCT || 24) + 5) n.midi += 12;        /* B 段换音区（少量，避免乱跳） */
      }
      kept.push(n);
    }
    P.melody = kept;

    /* 3) B 段加一条长音副旋律（和声骨干），制造层次 */
    if (P.chords && P.chords.length) {
      var added = 0;
      for (var c = 0; c < P.chords.length && added < 8; c++) {
        var ch = P.chords[c];
        var csec = Math.floor(ch.t / 8);
        if (csec < B0 || csec >= B1) continue;
        if (c % 2 !== 0 || rnd() < 0.35) continue;               /* 隔一个和弦、少量点缀 */
        var ms = ch.midis || [];
        if (ms.length < 2) continue;
        P.counter = P.counter || [];
        P.counter.push({ t: ch.t, midi: ms[1] - 12, vel: 0.17, dur: 3.6 });
        added++;
      }
    }

    /* 灵动弹跳：切分移位 + 弱拍装饰 + 短促重音，让节奏不死板 */
    var live = style.liveliness || 1;
    if (live > 1.15) {
      var syncRate = Math.min(0.3, (live - 1) * 0.45);
      var movers = [];
      for (var LI = 0; LI < P.melody.length; LI++) {
        var ln = P.melody[LI];
        if (ln.tech || rnd() > syncRate) continue;
        /* 把部分正拍音挪到弱拍，制造切分 */
        ln.t += (rnd() < 0.5 ? 0.25 : 0.5);
        ln.vel *= 0.94;
        movers.push(ln);
        /* 弱拍补一个轻的跳进音，形成"灵"的弹跳感 */
        if (rnd() < 0.55) {
          var delta = (rnd() < 0.5 ? 2 : -2) * (rnd() < 0.5 ? 1 : 2);
          P.melody.push({ t: ln.t + 0.25, midi: ln.midi + delta, vel: ln.vel * 0.42, short: true });
        }
      }
      P.melody.sort(function (a, b) { return a.t - b.t; });
    }

    /* 4) 渐弱收尾：最后两段时值拉伸 1.12 倍，并补终止和弦 */
    var codaT = Math.max(0, (sections - 2) * 8);
    function stretch(arr) {
      for (var k = 0; k < arr.length; k++) {
        var ev = arr[k];
        if (ev.t >= codaT) ev.t = codaT + (ev.t - codaT) * 1.14;
      }
    }
    stretch(P.melody); stretch(P.chords || []); stretch(P.arp || []); stretch(P.bassline || []);
    if (P.chords && P.chords.length) {
      var lastCh = P.chords[P.chords.length - 1];
      var endT = Math.max(codaT + 8, lastCh.t + 4);
      var endMs = lastCh.midis || [];
      P.chords.push({ t: endT, midis: endMs.map(function (m) { return m + 12; }), vel: 0.5 });
      if (P.melody.length) {
        var lastNote = P.melody[P.melody.length - 1];
        P.melody.push({ t: endT + 0.4, midi: root + scale[0] + (OCT || 24), vel: 0.42, dur: 2.2 });
      }
    }
  }

  /* 散-慢-中-快-散：按段落伸缩时间，像真人在弹而不是节拍器 */
  function warpTime(events, sections, shape) {
    if (!events || !events.length || !shape || !shape.length) return { events: events, total: 0 };
    var cur = 0, map = [];
    for (var i = 0; i < sections; i++) {
      var f = shape[Math.min(shape.length - 1, Math.floor(i * shape.length / Math.max(1, sections)))];
      map.push({ start: i * 8, f: f, out: cur });
      cur += 8 * f;
    }
    for (var e = 0; e < events.length; e++) {
      var ev = events[e];
      var sec = Math.floor(ev.t / 8);
      if (sec < 0) sec = 0;
      if (sec >= map.length) sec = map.length - 1;
      var m2 = map[sec];
      ev.t = m2.out + (ev.t - m2.start) * m2.f;
    }
    return { events: events, total: cur };
  }

  /* 表情处理：呼吸式力度弧线 + 句尾拖一点 + 收束渐弱 */
  function applyExpression(mel, sections, bpm) {
    if (!mel.length) return mel;
    var span = Math.max(8, (sections || 4) * 8 / Math.max(1, Math.ceil((sections || 4) / 2)));
    for (var i = 0; i < mel.length; i++) {
      var n = mel[i];
      var pos = (n.t % span) / span;
      /* 每个乐句：起句轻 → 中段饱满 → 句尾收 */
      var arch = 0.82 + 0.34 * Math.sin(Math.PI * Math.min(1, Math.max(0, pos)));
      n.vel = Math.max(0.03, Math.min(0.95, n.vel * arch));
      if (pos > 0.86) n.t += 0.018 + 0.03 * (pos - 0.86) / 0.14;   /* 句尾拉伸一点，像换气 */
    }
    if (mel.length > 3) {
      var tailN = Math.max(2, Math.round(mel.length * 0.08));
      for (var j = mel.length - tailN; j < mel.length; j++) mel[j].vel *= 0.55 + 0.45 * (1 - (j - (mel.length - tailN)) / tailN);
    }
    return mel;
  }
  /* 生成后打分：判断这一版是否"像话"，用于多候选择优 */
  function scorePiece(pc) {
    var mel = (pc.melody || []).slice().sort(function (a, b) { return a.t - b.t; });
    if (mel.length < 24) return -50;
    var score = 60;
    var steps = 0, leaps = 0, big = 0, reps = 0, t0 = mel[0].t, tEnd = mel[mel.length - 1].t;
    var lo = 1e9, hi = -1e9;
    for (var i = 0; i < mel.length; i++) {
      var n = mel[i];
      lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi);
      if (i === 0) continue;
      var d = Math.abs(n.midi - mel[i - 1].midi);
      var gap = n.t - mel[i - 1].t;
      if (gap > 1.4) continue;
      if (d === 0) reps++;
      else if (d <= 2) steps++;
      else if (d >= 5) { leaps++; if (d > 12) big++; }
    }
    var tot = Math.max(1, steps + leaps + reps);
    score += (steps / tot - 0.55) * 46;          /* 级进为主 */
    score -= big * 1.6;                           /* 超过八度的跳进扣分 */
    score -= (reps / tot) * 22;                   /* 机械同音扣分 */
    /* 高点位置：理想在 60-80% 处 */
    var hiIdx = 0;
    for (var k = 0; k < mel.length; k++) if (mel[k].midi >= hi) hiIdx = k;
    var hp = hiIdx / mel.length;
    score += 18 - Math.abs(hp - 0.68) * 44;
    /* 终止音 */
    var tonic = ((pc.root % 12) + 12) % 12;
    var last = mel[mel.length - 1];
    if (last && ((last.midi % 12) + 12) % 12 === tonic) score += 12;
    /* 音域合理 */
    var rng = hi - lo;
    if (rng < 12) score -= 10;
    if (rng > 30) score -= (rng - 30) * 1.2;
    /* 节奏多样 */
    var durs = {};
    for (var m2 = 1; m2 < mel.length; m2++) {
      var g2 = mel[m2].t - mel[m2 - 1].t;
      if (g2 > 0.05) durs[Math.round(g2 * 8) / 8] = 1;
    }
    var dv = Object.keys(durs).length;
    score += Math.min(12, dv * 1.6);
    /* 时长与密度 */
    var beats = tEnd - t0;
    if (beats < 24) score -= 12;
    var density = mel.length / Math.max(1, beats);
    if (density < 0.5) score -= 8;
    if (density > 2.6) score -= (density - 2.6) * 8;
    return score;
  }

  /* 给旋律补上时值：连奏乐器两个音之间留一点重叠，管弦乐才不断句 */
  function withDurations(mel, style) {
    var lg = (style && style.legato) || 1;
    var s2 = mel.slice().sort(function (a, b) { return a.t - b.t; });
    for (var i = 0; i < s2.length; i++) {
      if (s2[i].long) {                 /* 长音：保留长度，不再按邻音间距覆盖 */
        s2[i].dur = Math.max(s2[i].dur || 2.6, 2.6);
        continue;
      }
      var nx = s2[i + 1];
      var d = nx ? (nx.t - s2[i].t) : 0.7;
      var cap = d * Math.min(1.25, lg);
      s2[i].dur = Math.max(0.10, Math.min(2.2, cap));
    }
    return s2;
  }
  /* 打击乐织体：用有颗粒的乐器做律动底层，不加鼓 */
  var PERC_POOL = ['marimba', 'handpan', 'bell', 'bianzhong', 'musicbox', 'pipa', 'guzheng'];
  function addGrooveLayer(style, rnd, scale, root, sl, melody, sections, introEnd, avoidInsts) {
    var gAmt = style.groove || 0;
    if (!gAmt) return null;
    /* 打击层不跟主奏/伴奏撞音色：先从没用过的打击音色里挑 */
    var percCands = PERC_POOL.filter(function (x) { return (avoidInsts || []).indexOf(x) < 0; });
    if (!percCands.length) percCands = PERC_POOL;
    var inst = percCands[Math.floor(rnd() * percCands.length)];
    var degs = [0, 0, 2, 0, 1, 0, 2, 3];
    var out = [];
    for (var sec = 0; sec < sections; sec++) {
      var base = sec * 8;
      if (base < introEnd) continue;
      var inten = (sec >= sections - 3) ? 0.55 : 1;
      for (var b = 0; b < 8; b += 0.5) {
        var onBeat = (b % 1 === 0);
        var step16 = (b * 2) % 2 === 0;
        var hit;
        if (onBeat) hit = (b % 2 === 0) ? 0.9 : 0.55;
        else hit = (Math.floor(b) % 2 === 0) ? 0.34 : 0.46;     /* 反拍更轻 */
        if (!onBeat && !step16 && rnd() < 0.4) continue;
        if (rnd() > (onBeat ? 0.98 : 0.55 + 0.35 * gAmt)) continue;
        var dg = degs[(Math.floor(b * 2) + sec) % degs.length];
        var midi = root + scale[dg % sl] + (onBeat && b % 4 === 0 ? 12 : 24);
        out.push({ t: base + b, midi: midi, vel: hit * gAmt * inten * (0.85 + rnd() * 0.3) });
      }
      /* 每两小节一个切分重音 */
      if (sec % 2 === 0) out.push({ t: base + 3.5, midi: root + scale[2 % sl] + 24, vel: 0.5 * gAmt });
      if (sec % 4 === 2) out.push({ t: base + 6.5, midi: root + scale[1 % sl] + 24, vel: 0.44 * gAmt });
    }
    return { inst: inst, notes: out };
  }

  function composePieceOne(opts) {
    opts = opts || {};
    var style = opts.styleId ? styleById(opts.styleId) : STYLES[Math.floor(Math.random() * STYLES.length)];
    var seed = (opts.seed == null ? Math.floor(Math.random() * 4294967295) : opts.seed) >>> 0;
    var rnd = mulberry32(seed);
    /* 选曲参数用独立随机流：回放时就算补传 bpm/root/乐器，旋律内容也完全一致 */
    var rndSel = mulberry32((seed ^ 0x9E3779B9) >>> 0);
    var autoName = genTitle(rndSel, style);
    var bpmDraw = style.bpmRange ? style.bpmRange[0] + Math.round(rndSel() * (style.bpmRange[1] - style.bpmRange[0])) : style.bpm;
    var bpm = clampBpm(style, opts.bpm || bpmDraw);
    var rootDraw = (style.mood === '空灵' ? 45 : 43) + Math.floor(rndSel() * 5);
    var TRS = [-5, -2, 0, 2, 3, 5];
    var trsDraw = TRS[Math.floor(rndSel() * TRS.length)];
    var root = opts.root == null ? rootDraw + trsDraw : opts.root;
    var pool = style.instPool || ['flute', 'harp', 'clarinet', 'marimba', 'bell', 'ep', 'piano', 'guzheng', 'handpan', 'musicbox'];
    var SUST_SET = { flute: 1, clarinet: 1, violin: 1, panflute: 1, recorder: 1, piccolo: 1, ep: 1, synth: 1 };
    var leadPick = pool[Math.floor(rndSel() * pool.length)];
    if (style.legato && rndSel() < 0.6) {
      var susPool = pool.filter(function (x) { return SUST_SET[x]; });
      if (susPool.length) leadPick = susPool[Math.floor(rndSel() * susPool.length)];
    }
    var lead = opts.instrument || leadPick;
    var others = pool.filter(function (x) { return x !== lead; });
    var compPick = others.length ? others[Math.floor(rndSel() * others.length)] : lead;
    var compInst = (opts.comp && opts.comp !== lead) ? opts.comp : compPick;
    var sparkInst = compInst;
    var arrProf = INST_ARRANGE[lead] || null;
    var soloDraw = (style.soloChance || 0.3);
    if (arrProf) soloDraw = Math.max(soloDraw, arrProf.soloChance || 0);
    var solo = rndSel() < soloDraw;
    var mode = solo ? 'solo' : (rndSel() < 0.5 ? 'duo' : 'ensemble');
    var inst = lead;
    var scalePool = [style.scale].concat(style.altScales || []);
    var scaleName = scalePool[Math.floor(rndSel() * scalePool.length)];
    var scale = SCALES[scaleName] || SCALES.penta;
    var sl = scale.length;
    var bars = 8, melody = [], chords = [], drums = [], sparkles = [], bassline = [], arp = [], counter = [];

    if (style.evolving) {
      var ev = composeEvolving(style, rnd, root, inst);
      return {
        id: 't' + seed.toString(36) + '-' + style.id,
        tuning: 'A4=432Hz', tag: '天籁', engine: 'piece432',
        mode: (rndSel() < 0.35 ? 'solo' : (rndSel() < 0.55 ? 'duo' : 'ensemble')), arpInst: compInst, counterInst: compInst, sparkInst: sparkInst,
        name: opts.name || autoName,
        styleId: style.id, mood: style.mood, bpm: bpm, root: root, scaleName: style.scale,
        instrument: inst, seed: seed, bars: ev.bars, created: opts.created || Date.now(),
        percInst: ev.percInst, legato: ev.legato, doubleInst: ev.doubleInst, chordInst: ev.chordInst, gain: style.gain || 1,
        wet: style.wet, melody: ev.melody, chords: ev.chords, drums: ev.drums, sparkles: ev.sparkles, bassline: ev.bassline, arp: ev.arp, counter: ev.counter, motifNames: ev.motifNames
      };
    }
    var octJit = rndSel() < 0.4 ? (rndSel() < 0.5 ? 12 : -12) : 0;
    var OCT = Math.max(12, Math.min(36, (OCT || 24) + octJit));
    var LIVE = (style.liveliness || 1) * (0.8 + rndSel() * 0.5);
    var school = SCHOOLS[style.school] || SCHOOLS.mozart;
    var prog = school.prog[Math.floor(rnd() * school.prog.length)];
    if (prog && prog.length > 2 && rnd() < 0.32) {
      var rot = 1 + Math.floor(rnd() * (prog.length - 1));
      prog = prog.slice(rot).concat(prog.slice(0, rot));   /* 和声循环换个起点 */
    }
    var patPool = style.pats || school.pats;
    var pat = patPool[Math.floor(rnd() * patPool.length)].slice();
    if (pat.length > 3 && rnd() < 0.30) {
      var pj = 1 + Math.floor(rnd() * (pat.length - 2));
      pat[pj] = Math.max(0, pat[pj] + (rnd() < 0.5 ? -0.25 : 0.25));
      pat.sort(function (a2, b2) { return a2 - b2; });
    }
    var contour = CONTOURS[Math.floor(rnd() * CONTOURS.length)];

    /* ===== 结构：按风格定制前奏长度 → 主题进入 → 逐层叠加 → 渐弱收尾 ===== */
    var secPerBar = 240 / bpm;
    var targetSec = 78 + Math.floor(rnd() * 30);
    var introBeats = style.introBeats || 0;        // 前奏拍数（0 = 直接进入）
    var introSections = Math.ceil(introBeats / 8);
    introSections = Math.max(1, Math.min(3, introSections + Math.floor(rnd() * 3) - 1));   /* 前奏随曲浮动，但最长 3 段（约 12 秒内进旋律） */
    var bodyBars = Math.max(12, Math.min(40, Math.round(targetSec / secPerBar)));
    bodyBars += bodyBars % 2;
    var totalBars = bodyBars + introSections * 2;
    var sections = totalBars / 2;
    var introEnd = introSections * 8;
    var introTex = style.introTex || 0;
    var midStart = introEnd + 16;
    var outroStart = Math.max(midStart + 8, (sections - 2) * 8);
    bars = totalBars;
    var lastMelSec = Math.max(introSections, Math.ceil(outroStart / 8) - 1);
    var melCount = Math.max(1, lastMelSec - introSections + 1);

    /* 和声不再整曲循环同一进行：级进移动，每 8 小节回主音 */
    var harmony = [];
    var hdeg = 0;
    for (var hi = 0; hi < sections; hi++) {
      harmony.push(hdeg);
      if (hi % 4 === 3) { hdeg = 0; continue; }
      var moves = [-2, -1, 1, 2, 3];
      hdeg = ((hdeg + moves[Math.floor(rnd() * moves.length)]) % sl + sl) % sl;
    }
    var INTENS = [0.62, 0.84, 1.0, 0.74];
    var motifPool = (style.motifs || ['arch', 'wave', 'lilt', 'classical']).slice();
    /* 全库随机补 26 条：每首抽到的主题素材都不同，不再只在风格那几首里转 */
    var ALL_MOTIF_KEYS = Object.keys(MOTIFS);
    for (var mpx = 0; mpx < 26; mpx++) motifPool.push(ALL_MOTIF_KEYS[Math.floor(rnd() * ALL_MOTIF_KEYS.length)]);
    var pair, mCKey;
    if (opts.motifKeys && opts.motifKeys.length >= 2 && MOTIFS[opts.motifKeys[0]] && MOTIFS[opts.motifKeys[1]]) {
      pair = [opts.motifKeys[0], opts.motifKeys[1]];
      mCKey = (opts.motifKeys[2] && MOTIFS[opts.motifKeys[2]]) ? opts.motifKeys[2] : pair[1];
    } else {
      if (rnd() < 0.6) motifPool.push(randomMotifKey(rnd));
      pair = pickMotifPair(motifPool, rnd);
      mCKey = motifPool[Math.floor(rnd() * motifPool.length)];
      if (mCKey === pair[0] || mCKey === pair[1]) mCKey = randomMotifKey(rnd);
    }
    function varyMotif(src, rnd2) {
      var line = [], i2;
      for (i2 = 0; i2 < src.length; i2++) line.push([src[i2][0], src[i2][1]]);
      var opT = rnd2();
      if (opT < 0.30 && line.length > 2) {          /* 整体移位一个级进 */
        var sh = rnd2() < 0.5 ? 1 : -1;
        for (i2 = 0; i2 < line.length; i2++) line[i2][1] += sh;
      } else if (opT < 0.48 && line.length > 4) {   /* 抽掉一个中段音 */
        var de = 1 + Math.floor(rnd2() * (line.length - 2));
        line.splice(de, 1);
      } else if (opT < 0.62 && line.length > 3) {   /* 改成从第二音起句（换起音） */
        line.push([line[0][0] + 0.5, line.shift()[1]]);
      }
      if (rnd2() < 0.22 && line.length > 3) {       /* 偶尔倒影起段 */
        var half = Math.floor(line.length / 2);
        for (i2 = 0; i2 < half; i2++) line[i2][1] = -line[i2][1];
      }
      return line;
    }
    var mA = varyMotif(MOTIFS[pair[0]] || MOTIFS.arch, rnd);
    var mB = varyMotif(MOTIFS[pair[1]] || MOTIFS.wave, rnd);
    var mC = varyMotif(MOTIFS[mCKey] || mB, rnd);
    var prevEndDeg = null;
    var vaBassMode = Math.floor(rnd() * 3);   /* 0 持续音 / 1 走动 / 2 根五八度 */
    var MEL_DISP = rnd() < 0.30 ? (rnd() < 0.5 ? 0.25 : 0.5) * (rnd() < 0.5 ? 1 : -1) : 0;
    var DOUBLE_POOL = ['violin', 'clarinet', 'flute', 'panflute'];
    var doubleInst = style.legato ? DOUBLE_POOL[Math.floor(rndSel() * DOUBLE_POOL.length)] : null;
    var chordBedInst = style.legato ? (style.mood === '震撼' ? 'clarinet' : 'violin') : null;

    for (var ci = 0; ci < sections; ci++) {
      var base = ci * 8;
      var isIntro = base < introEnd;
      var isOutro = base >= outroStart;
      var layer = isOutro ? 1 : 2;
      var env = isIntro ? 0.55 : (isOutro ? Math.max(0.22, 1 - (base - outroStart) / ((sections * 8) - outroStart)) : 1);
      var phrase = Math.floor(ci / 2);
      var variant = phrase % 4;
      var inten = INTENS[variant];
      var deg = harmony[ci];
      var chord = [];
      for (var off = 0; off < 3; off++) {
        var di = deg + off * 2;
        chord.push(root + scale[di % sl] + 12 * Math.floor(di / sl));
      }

      /* 层 1：和声铺底（前奏最突出，全程都在） */
      var sus4 = scale[(((deg + 3) % sl) + sl) % sl];
      var ninth = scale[(((deg + 1) % sl) + sl) % sl];
      var padTop = school.wide ? 24 : 12;
      if (!(variant === 3 && phrase > 1 && rnd() < 0.35)) {
        chords.push({
          t: base,
          midis: (rnd() < 0.35 ? [chord[2] + 12, chord[0] + 12, root + sus4 + 12] : [chord[0] + 12, chord[2] + 12, root + sus4 + 12]),
          vel: 0.52 * env * (0.85 + 0.15 * inten)
        });
        var nd = harmony[(ci + 1) % sections];
        var nchord = [];
        for (var noff = 0; noff < 3; noff++) {
          var ndi = nd + noff * 2;
          nchord.push(root + scale[ndi % sl] + 12 * Math.floor(ndi / sl));
        }
        chords.push({
          t: base + 4,
          midis: [nchord[0] + 12, nchord[2] + 12, root + scale[(((nd + 3) % sl) + sl) % sl] + 12],
          vel: 0.44 * env * (0.85 + 0.15 * inten)
        });
      }

      /* 层 2：低音 —— 每首随机一种走法：持续音 / 根五八度 / 级进走动 */
      var bassMidi = root - 12 + scale[deg % sl];
      var BASS_MOVE = (typeof vaBassMode === 'number') ? vaBassMode : 0;
      if (BASS_MOVE === 1 && layer >= 1) {
        /* 走动低音：根音 → 三度/四度 → 五度 → 回到根 */
        var bwalk = [0, 2, 4, 2];
        for (var bw = 0; bw < 4; bw++) {
          var bdeg = deg + bwalk[bw];
          bassline.push({ t: base + bw * 2, midi: root - 12 + scale[((bdeg % sl) + sl) % sl], vel: (bw === 0 ? 0.30 : 0.18) * env });
        }
      } else if (BASS_MOVE === 2 && layer >= 1) {
        bassline.push({ t: base, midi: bassMidi, vel: 0.30 * env });
        if (!isIntro) bassline.push({ t: base + 3, midi: bassMidi + 7, vel: 0.16 * env });
        bassline.push({ t: base + 4, midi: bassMidi + 12, vel: 0.18 * env });
      } else if (school.ostinato && layer >= 2) {
        for (var bo = 0; bo < 8; bo += 2) bassline.push({ t: base + bo, midi: bassMidi + (bo % 4 ? 7 : 0), vel: (bo % 4 ? 0.13 : 0.22) * env });
      } else {
        bassline.push({ t: base, midi: bassMidi, vel: (isIntro ? 0.34 : 0.28) * env });
        if (!isIntro) {
          var bNext = variant === 2 ? bassMidi + 12 : (phrase % 2 === 0 ? bassMidi + 7 : bassMidi + 5);
          bassline.push({ t: base + 4, midi: bNext, vel: 0.33 * env });
          if (variant === 1) bassline.push({ t: base + 6, midi: bassMidi + 3, vel: 0.24 * env });
          if (layer >= 1) bassline.push({ t: base + 2, midi: bassMidi, vel: 0.18 * env });
        }
      }

      /* 层 3：色彩点缀（前奏只有零星单音） */
      if (style.bright) {
        var sparkN = isIntro ? (ci % 2 === 0 ? 1 : 0) : 1;
        for (var spk = 0; spk < sparkN; spk++) {
          sparkles.push({ t: base + 2 + rnd() * 4, midi: chord[2] + 24, vel: (0.05 + rnd() * 0.05) * env });
        }
      }
      if (isIntro) {
        if (introTex === 1) {
          for (var it1 = 0; it1 < 3; it1++) {
            sparkles.push({ t: base + 1 + it1 * 2 + rnd(), midi: chord[it1 % 3] + 24, vel: 0.06 + rnd() * 0.05 });
          }
        } else if (introTex === 2) {
          for (var it2 = 0; it2 < 8; it2 += 2) {
            arp.push({ t: base + it2, midi: chord[it2 % 3] + 12, vel: it2 % 4 ? 0.08 : 0.12 });
          }
        } else if (introTex === 3 && mode === 'ensemble') {
          drums.push({ kind: 'kick', t: base, vel: 0.3 }, { kind: 'kick', t: base + 4, vel: 0.22 });
          drums.push({ kind: 'hat', t: base + 2, vel: 0.06 });
        }
      }
      if (mode === 'solo' && isIntro) {
        for (var si2 = 0; si2 < 8; si2 += 2) {
          arp.push({ t: base + si2, midi: chord[si2 % 3] + 12, vel: (si2 % 4 ? 0.11 : 0.16) * env });
        }
        melody.push({ t: base + 2, midi: chord[1] + OCT, vel: 0.24 * env, intro: true });
      }

      /* 层 4：主旋律 —— 经典动机主题 + 变奏（A / 倒影 / 移位 / B / 展开 / 收束） */
      if (!isIntro && !isOutro) {
        var restSection = variant === 3 && rnd() < 0.22;
        if (!restSection) {
          var melIdx = ci - introSections;
          var role;
          if (melIdx >= melCount - 1) role = 'cad';
          else {
            var FORM = ['A', 'A1', 'B', 'A2', 'C', 'B1', 'A3', 'A1', 'B2'];
            role = FORM[melIdx % FORM.length];
          }
          var mline, invert = false, seq = 0, octShift = 0;
          if (role === 'A') { mline = mA; }
          else if (role === 'A1') { mline = mA; invert = rnd() < 0.68; }
          else if (role === 'A2') { mline = mA; octShift = rnd() < 0.42 ? 12 : 0; seq = rnd() < 0.5 ? 1 : 0; }
          else if (role === 'A3') { mline = mA; seq = -1; }
          else if (role === 'B') { mline = mB; }
          else if (role === 'B1') { mline = mB; invert = rnd() < 0.6; octShift = rnd() < 0.35 ? -12 : 0; }
          else if (role === 'B2') { mline = mB; octShift = rnd() < 0.5 ? 12 : 0; seq = rnd() < 0.5 ? 1 : 0; }
          else if (role === 'C') { mline = mC; }
          else { mline = mA.slice(Math.max(0, mA.length - 6)); }
          var degW = deg + seq;
          if (prevEndDeg != null && role !== 'cad' && rnd() < 0.65) degW = prevEndDeg + seq;
          for (var mi2 = 0; mi2 < mline.length; mi2++) {
            var mpos = mline[mi2][0];
            degW += mline[mi2][1] * (invert ? -1 : 1);
            var strong = (mpos * 2) % 2 === 0;
            if (strong) {
              var bestT = deg, bestD = 99;
              for (var ct = 0; ct < 3; ct++) {
                var candT = deg + ct * 2;
                if (Math.abs(degW - candT) < bestD) { bestD = Math.abs(degW - candT); bestT = candT; }
              }
              degW = bestT;
            }
            /* 八度折叠：长跑句/琶音句超过一个八度就回折，避免一路顶到音域上限 */
            while (degW > deg + 9) degW -= sl;
            while (degW < deg - 7) degW += sl;
            var midiM = root + scale[((degW % sl) + sl) % sl] + 12 * Math.floor(degW / sl) + OCT + octShift;
            var velM = (0.5 + (strong ? 0.14 : 0) + rnd() * 0.08) * env * inten * (0.92 + rnd() * 0.16);
            var whenM = base + mpos + MEL_DISP + (rnd() - 0.5) * 0.02;
            /* 前半句（疑问）停在 2 度或 5 度，末句落主音，形成标准呼应 */
            var isLastNote = (mi2 === mline.length - 1);
            if (isLastNote && role !== 'cad') {
              var openDeg = (rnd() < 0.5 ? 1 : 4);
              midiM = root + scale[openDeg % sl] + 12 * Math.floor(openDeg / sl) + OCT;
            }
            melody.push({ t: whenM, midi: midiM, vel: velM });
            if (LIVE > 1.05 && strong && rnd() < 0.12) melody.push({ t: whenM + 0.01, midi: midiM + 12, vel: velM * 0.38 });
            if (rnd() < 0.10 + 0.22 * LIVE) melody.push({ t: whenM + 0.28, midi: midiM + (scale[1] || 2), vel: velM * 0.45 });
            if (role === 'cad' && mi2 === mline.length - 1) {
              melody.push({ t: base + 7.2, midi: root + scale[0] + OCT, vel: 0.5 * env });
            } else if (school.grace && (mi2 === 0 || mi2 === mline.length - 1) && rnd() < 0.3) {
              melody.push({ t: whenM - 0.08, midi: midiM + (scale[1] || 2), vel: velM * 0.35, grace: true });
            }
          }
          prevEndDeg = degW;
          if (ci === introSections) melody.push({ t: base + 7.4, midi: chord[1] + OCT, vel: 0.42 * env });
        }
      }
      if (mode === 'solo' && !isIntro) {
        for (var sa = 0; sa < 8; sa++) arp.push({ t: base + sa, midi: chord[sa % 3] + 12, vel: (sa % 2 ? 0.08 : 0.12) * env });
      }

      /* 层 5：对位 / 相位 / 分解和弦（中段才加入） */
      if (!isIntro && !isOutro && layer >= 1 && (variant !== 3 || layer === 2)) {
        if (school.alberti) {
          var alb = [chord[0], chord[1], chord[2], chord[1]];
          if (rnd() < 0.5) alb = [chord[0], chord[2], chord[1], chord[2]];   /* 两种分解型 */
          if (rnd() < 0.35) alb = alb.slice(1).concat(alb[0]);
          var acc = rnd() < 0.5 ? 1 : 0;                                     /* 重音落在 1 或 2 */
          for (var ab = 0; ab < 8; ab++) arp.push({ t: base + ab, midi: alb[ab % 4], vel: ((ab + acc) % 2 ? 0.08 : 0.12) * env });
        } else if (!school.counter) {
          var balb = [chord[0], chord[2], chord[1]];
          if (rnd() < 0.4) balb = [chord[0], chord[1], chord[2]];
          var step2 = rnd() < 0.35 ? 12 : 0;
          for (var ba = 0; ba < 8; ba += 2) arp.push({ t: base + ba, midi: balb[ba % 3] + 12 + step2, vel: 0.09 * env });
        }
        if (school.counter && (variant === 1 || variant === 2)) {
          for (var cpi = 0; cpi < pat.length; cpi += 2) {
            var ccv = contour[cpi % contour.length];
            var cidx = Math.max(0, Math.min(2, ccv));
            counter.push({ t: base + pat[cpi] + 0.02, midi: chord[(cidx + 2) % 3] + OCT - 12, vel: 0.22 * env });
          }
        }
        if (school.phase) {
          for (var phI = 0; phI < arp.length; phI++) {
            if (arp[phI].t >= base) counter.push({ t: arp[phI].t + 0.375, midi: arp[phI].midi + 12, vel: arp[phI].vel * 0.5 });
          }
        }
      }

      /* 层 6：轻柔打击（仅全编制、中段后，前奏与收尾都没有） */
      if (mode === 'duo' && layer >= 1 && !isIntro && !isOutro) {
        drums.push({ kind: 'hat', t: base + 2, vel: 0.05 * env }, { kind: 'hat', t: base + 6, vel: 0.05 * env });
      }
      if (mode === 'ensemble' && layer === 1 && !isIntro && !isOutro) {
        drums.push({ kind: 'hat', t: base + 2, vel: 0.06 * env }, { kind: 'hat', t: base + 6, vel: 0.06 * env });
      }
      if (mode === 'ensemble' && layer >= 2 && !isIntro && !isOutro && variant !== 3) {
        if (style.drums === 'epic') {
          [0, 4].forEach(function (bt) { drums.push({ kind: 'kick', t: base + bt, vel: 0.45 * env }); });
          drums.push({ kind: 'hat', t: base + 2, vel: 0.08 * env }, { kind: 'hat', t: base + 6, vel: 0.07 * env });
        } else if (style.drums === 'soft') {
          drums.push({ kind: 'kick', t: base, vel: 0.4 * env }, { kind: 'kick', t: base + 4, vel: 0.28 * env });
          drums.push({ kind: 'hat', t: base + 2, vel: 0.06 * env });
        } else {
          drums.push({ kind: 'kick', t: base, vel: 0.32 * env });
        }
      }
      if (isOutro) {
        melody.push({ t: base + 2, midi: chord[0] + OCT, vel: 0.2 * env });
      }
    }
    /* 琶音/点缀层：让活泼的风格更有流动感 */
    if (rnd() < (style.arpChance || 0.3) * LIVE) {
      for (var ai2 = 0; ai2 < chords.length; ai2++) {
        var ce = chords[ai2];
        if (ce.t < introEnd) continue;
        for (var ak = 0; ak < 4; ak++) {
          var am = ce.midis[ak % ce.midis.length] + (rnd() < 0.3 ? 12 : 0);
          arp.push({ t: ce.t + ak * 0.5 + (rnd() - 0.5) * 0.02, midi: am, vel: (0.07 + rnd() * 0.06) * (ce.vel || 0.4) * 1.6 * LIVE });
        }
      }
    }
    /* 打击乐织体层（律动风格）：颗粒乐器打底，替代鼓 */
    var percLayer = addGrooveLayer(style, rnd, scale, root, sl, melody, sections, introEnd);
    if (percLayer) {
      for (var pl2 = 0; pl2 < percLayer.notes.length; pl2++) {
        var pn2 = percLayer.notes[pl2];
        arp.push({ t: pn2.t, midi: pn2.midi, vel: pn2.vel, perc: true });
      }
      /* 打击层已在打点，琶音减半留出空间 */
      arp = arp.filter(function (a3) { return a3.perc || Math.random() < 0.5; });
    }
    if (arr && arr.shape) {
      var warped = warpTime(melody, sections, arr.shape);
      melody = warped.events;
      warpTime(chords, sections, arr.shape);
      warpTime(arp, sections, arr.shape);
      warpTime(bassline, sections, arr.shape);
      warpTime(sparkles, sections, arr.shape);
      warpTime(counter, sections, arr.shape);
      if (warped.total > 0) bars = Math.max(8, Math.round(warped.total / 4));
    }
    melody = shapeMelody(melody, scale, root, OCT);
    melody = applyExpression(melody, sections, bpm);
    melody = withDurations(melody, style);
    /* 风格化处理：微光闪烁、摇摆、波浪起伏 */
    if (style.sparkle && style.sparkle !== 1) {
      for (var spx = 0; spx < sparkles.length; spx++) sparkles[spx].vel *= style.sparkle;
    }
    melody = applyIdioms(melody, chords, inst, rnd);
    melody = articulate(melody, { inst: inst, rnd: rnd, scale: scale, root: root, OCT: OCT, bpm: bpm, style: style });
    melody = withDurations(melody, style);
    /* 长音标记：让播放端真正拉长（含采样循环） */
    for (var lgI = 0; lgI < melody.length; lgI++) {
      if (melody[lgI].long) melody[lgI].dur = Math.max(melody[lgI].dur || 0, 2.2);
    }
    shapeArrangement({ melody: melody, chords: chords, arp: arp, bassline: bassline, counter: counter, sparkles: sparkles }, sections, rnd, style, root, scale, OCT);
    /* 乐器专属编配：琵琶/古筝这类独奏乐器，减少伴奏堆叠、加扫弦与轮指 */
    var arr = INST_ARRANGE[inst] || null;
    if (arr) {
      if (arr.padCut > 1) chords = chords.filter(function (c3, i3) { return i3 % arr.padCut === 0; });
      if (arr.arpCut > 1) arp = arp.filter(function (a5, i5) { return i5 % arr.arpCut === 0; });
      if (arr.counterCut > 1) counter = counter.filter(function (c5, i5) { return i5 % arr.counterCut === 0; });
      if (arr.bassCut > 1) bassline = bassline.filter(function (b3, i3) { return i3 % arr.bassCut === 0; });
      /* 扫弦：在每段的强拍上用和弦音一次性扫出去 */
      if (arr.strum > 0 && chords.length) {
        for (var sc3 = 0; sc3 < chords.length; sc3++) {
          var ch3 = chords[sc3];
          if (!ch3 || !ch3.midis || ch3.midis.length < 2) continue;
          if (ch3.t % (arr.strumAt || 8) > 0.6) continue;
          if (rnd() > arr.strum) continue;
          var ms3 = ch3.midis.slice(0, 4);
          for (var mq = 0; mq < ms3.length; mq++) {
            melody.push({ t: ch3.t + mq * 0.022, midi: (ms3[mq] < root + OCT ? ms3[mq] + 12 : ms3[mq]), vel: (ch3.vel || 0.5) * (0.85 - mq * 0.08), tech: 'strum' });
          }
        }
      }
      /* 轮指：把长音补成一串快速同音（琵琶最有辨识度的技法） */
      if (arr.tremBoost > 0) {
        var baseMel = melody.slice().sort(function (a6, b6) { return a6.t - b6.t; });
        for (var ti3 = 0; ti3 < baseMel.length; ti3++) {
          var nb3 = baseMel[ti3], nn3 = baseMel[ti3 + 1];
          var gap3 = nn3 ? (nn3.t - nb3.t) : 0.9;
          if (nb3.tech === 'strum' || !(nb3.vel > 0.28)) continue;
          if (gap3 < 0.72) continue;
          if (rnd() > arr.tremBoost) continue;
          var reps3 = Math.min(5, Math.max(2, Math.floor(gap3 / 0.085)));
          for (var rp3 = 1; rp3 <= reps3; rp3++) {
            melody.push({ t: nb3.t + rp3 * 0.075, midi: nb3.midi, vel: nb3.vel * (0.5 + 0.3 * rnd()), tech: 'trem' });
          }
        }
      }
    }
    if (style.swing) {
      for (var swx = 0; swx < melody.length; swx++) if (swx % 2 === 1) melody[swx].t += style.swing;
    }
    if (style.wave) {
      var totalBeats = Math.max(1, sections * 8);
      var wavCycles = style.waveCycles || 2;
      var applyWave = function (arr, amp) {
        for (var wi = 0; wi < arr.length; wi++) {
          var ev = arr[wi];
          var ph = (ev.t % totalBeats) / totalBeats;
          var wf = 1 - amp * 0.5 + amp * 0.5 * (0.5 + 0.5 * Math.sin(2 * Math.PI * ph * wavCycles - Math.PI / 2));
          ev.vel *= wf;
        }
      };
      applyWave(melody, style.wave);
      applyWave(chords, style.wave * 0.85);
      applyWave(arp, style.wave);
      applyWave(bassline, style.wave * 0.9);
      applyWave(sparkles, style.wave * 0.6);
    }
    drums.length = 0;
    var softK = style.velScale || 1;
    [melody, chords, drums, sparkles, bassline, arp, counter].forEach(function (arr) {
      for (var vi = 0; vi < arr.length; vi++) if (arr[vi] && arr[vi].vel) arr[vi].vel = Math.max(0.02, Math.min(0.95, arr[vi].vel * softK));
    });
    if (mode === 'solo') {
      chords.length = 0;
      drums.length = 0;
      sparkles.length = 0;
      counter.length = 0;
    } else if (mode === 'duo') {
      drums = drums.filter(function (d) { return d.kind === 'hat'; });
    }
    return {
      id: 't' + seed.toString(36) + '-' + style.id,
      tuning: 'A4=432Hz', tag: '天籁', engine: 'piece432',
      mode: mode, arpInst: mode === 'solo' ? inst : compInst, counterInst: compInst, sparkInst: sparkInst,
      name: opts.name || autoName,
      styleId: style.id, mood: style.mood, bpm: bpm, root: root, scaleName: scaleName,
      instrument: inst, seed: seed, bars: bars, created: opts.created || Date.now(),
      motifNames: [motifName(pair[0]), motifName(pair[1]), motifName(mCKey)],
      motifKeys: [pair[0], pair[1], mCKey],
      gain: style.gain || 1,
      percInst: percLayer ? percLayer.inst : null,
      legato: style.legato || 0, doubleInst: doubleInst, chordInst: chordBedInst || 'harp',
      wet: style.wet, melody: melody, chords: chords, drums: drums, sparkles: sparkles, bassline: bassline, arp: arp, counter: counter
    };
  }

  /* ===== 自适应学习：偏好权重 + 动机权重，随使用自我迭代 ===== */
  var LEARN_KEY = 'cz_learn_v3';
  var LEARN_DIM = 24;
  var learn = { n: 0, w: [], motif: {}, stylePref: {}, likes: 0, dislikes: 0, streak: 0, recent: [], lastStyle: null };
  (function initLearn() {
    /* 偏好权重要求彻底删除：清掉历史盲测/学习存档，之后从零开始 */
    try {
      ['cz_learn_v3', 'cz_learn_v2', 'cz_learn', 'cz_ab_v1', 'cz_ab_v2', 'cz_ab_archive', 'cz_ab_seen', 'cz_motif_bias', 'cz_motif_recent']
        .forEach(function (k) { localStorage.removeItem(k); });
      var kill = [];
      for (var kk in localStorage) { if (/^cz_(ab|learn|pref|motif_bias)/.test(kk)) kill.push(kk); }
      kill.forEach(function (k) { localStorage.removeItem(k); });
    } catch (e0) {}
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem(LEARN_KEY) || 'null'); } catch (e) { raw = null; }
    if (raw && raw.w && raw.w.length === LEARN_DIM) {
      learn.n = raw.n || 0; learn.w = raw.w.map(function (x) { return Math.max(-2.5, Math.min(2.5, x || 0)); });
      learn.motif = {};
      var rawM = raw.motif || {};
      for (var mk6 in rawM) {
        var mv = Math.max(-1.5, Math.min(1.5, rawM[mk6] || 0));
        if (Math.abs(mv) >= 0.05) learn.motif[mk6] = mv;
      }
      learn.stylePref = raw.stylePref || {}; learn.likes = raw.likes || 0; learn.dislikes = raw.dislikes || 0;
      learn.streak = raw.streak || 0; learn.recent = raw.recent || []; learn.lastStyle = raw.lastStyle || null;
    } else {
      learn.w = [];
      for (var i = 0; i < LEARN_DIM; i++) learn.w.push(0);
    }
  })();
  function saveLearn() {
    try { localStorage.setItem(LEARN_KEY, JSON.stringify(learn)); } catch (e) {}
  }
  /* 把一首曲子变成 16 维特征，用来判断"用户的口味" */
  function featuresOf(pc) {
    var mel = (pc.melody || []).slice().sort(function (a, b) { return a.t - b.t; });
    var steps = 0, leaps = 0, reps = 0, lo = 1e9, hi = -1e9;
    for (var i = 0; i < mel.length; i++) {
      var n = mel[i];
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
      if (i === 0) continue;
      var d = Math.abs(n.midi - mel[i - 1].midi);
      if (n.t - mel[i - 1].t > 1.4) continue;
      if (d === 0) reps++; else if (d <= 2) steps++; else if (d >= 5) leaps++;
    }
    var tot = Math.max(1, steps + leaps + reps);
    var t0 = mel.length ? mel[0].t : 0;
    var tEnd = mel.length ? mel[mel.length - 1].t : 1;
    var span = Math.max(1, tEnd - t0);
    var density = mel.length / span;
    var hiIdx = 0, hiv = -1e9;
    for (var k = 0; k < mel.length; k++) if (mel[k].midi > hiv) { hiv = mel[k].midi; hiIdx = k; }
    var climax = mel.length ? hiIdx / mel.length : 0.5;
    var perc = 0;
    (pc.arp || []).forEach(function (a) { if (a.perc) perc++; });
    var f = [
      steps / tot,                       /* 级进比重 */
      Math.min(1, leaps / tot * 1.5),    /* 跳进比重 */
      Math.min(1, reps / tot * 2),       /* 同音比重 */
      climax,                            /* 高点位置 */
      Math.min(1, density / 3),          /* 音符密度 */
      Math.min(1, (hi - lo) / 36),       /* 音域 */
      Math.min(1, (pc.bpm || 90) / 160), /* 速度 */
      Math.min(1, mel.length / 400),     /* 音符数 */
      pc.legato ? 0.6 : 0.2,             /* 连奏倾向 */
      Math.min(1, perc / Math.max(1, span)), /* 打击密度 */
      0, 0, 0, 0, 0,                     /* 风格 one-hot */
      1                                  /* 偏置 */
    ];
    var st = ['aurora', 'night', 'neon', 'pulse', 'grow'].indexOf(pc.styleId);
    if (st >= 0) f[10 + st] = 1;
    /* v3 新增：技法密度 / 合奏件数 / 主奏乐器族 —— 乐器写法差别大了，要学进去 */
    var techN = 0;
    mel.forEach(function (n) { if (n.tech) techN++; });
    var insts = 1;
    if ((pc.chords || []).length) insts++;
    if ((pc.arp || []).some(function (a) { return !a.perc; })) insts++;
    if ((pc.sparkles || []).length) insts++;
    if ((pc.arp || []).some(function (a) { return !!a.perc; })) insts++;
    if ((pc.counter || []).length) insts++;
    f.push(Math.min(1, techN / Math.max(1, mel.length) * 3));   /* 16 技法密度 */
    f.push(Math.min(1, Math.max(0, (insts - 1) / 4)));          /* 17 合奏件数 */
    var famIdx = -1;
    try { famIdx = INST_CATS.map(function (c) { return c.id; }).indexOf(instCat(pc.instrument)); } catch (e) {}
    for (var fi = 0; fi < 6; fi++) f.push(famIdx === fi ? 1 : 0);
    return f;
  }
  function learnPred(f) {
    var z = 0;
    for (var i = 0; i < LEARN_DIM; i++) z += (learn.w[i] || 0) * f[i];
    if (z > 12) z = 12; if (z < -12) z = -12;
    return 1 / (1 + Math.exp(-z));
  }
  function learnScore(pc) {
    if (learn.n < 2) return 0.5;
    return learnPred(featuresOf(pc));
  }
  function learnFeedback(pc, reward) {
    if (!pc) return;
    /* 记录连击与近况：连续不喜欢要能及时兜底，而不是把模型带偏 */
    learn.recent.push(reward > 0 ? 1 : -1);
    if (learn.recent.length > 40) learn.recent.shift();
    learn.streak = reward > 0 ? 0 : (learn.streak + 1);
    var stId = pc.styleId || 'aurora';
    var sp = learn.stylePref[stId] || (learn.stylePref[stId] = { like: 0, dislike: 0 });
    if (reward > 0) sp.like++; else if (reward < -0.05) sp.dislike++;
    learn.lastStyle = stId;
    /* 连续 5 次不喜欢：判定"口味没被理解"，软重置回中性，重新探索 */
    if (learn.streak >= 5) {
      for (var w2 = 0; w2 < LEARN_DIM; w2++) learn.w[w2] *= 0.25;
      for (var mk3 in learn.motif) learn.motif[mk3] *= 0.3;
      learn.streak = 0;
      toast('👎 连续不喜欢：已把偏好回退到中性，换风格继续探索', 2600);
    }
    var f = featuresOf(pc);
    var pred = learnPred(f);
    var lr = 0.16;
    for (var i = 0; i < LEARN_DIM; i++) {
      learn.w[i] += lr * (reward - pred) * f[i] * (i === LEARN_DIM - 1 ? 0.25 : 1);
      learn.w[i] *= 0.9992;                    /* 轻微遗忘，避免个别维度饱和带走偏 */
      if (learn.w[i] > 2.5) learn.w[i] = 2.5;
      if (learn.w[i] < -2.5) learn.w[i] = -2.5;
    }
    learn.n++;
    if (reward > 0) {
      learn.likes++;
      var keys = pc.motifKeys || [];
      for (var k = 0; k < keys.length; k++) {
        learn.motif[keys[k]] = Math.min(4, (learn.motif[keys[k]] || 0) + 0.5);
      }
    } else {
      learn.dislikes++;
      var kb = pc.motifKeys || [];
      for (var k2 = 0; k2 < kb.length; k2++) {
        learn.motif[kb[k2]] = Math.max(-1.5, (learn.motif[kb[k2]] || 0) - 0.22);
      }
    }
    /* 慢衰减，避免早期偏好锁死 */
    for (var mk in learn.motif) {
      learn.motif[mk] *= 0.992;
      if (Math.abs(learn.motif[mk]) < 0.02) delete learn.motif[mk];
    }
    saveLearn();
    renderLearnBar();
  }
  function motifBias(key) {
    return 1;   /* 旧盲测偏好已清空，动机不再被历史权重倾斜 */
  }
  function learnBlend() {
    return 0;   /* 盲测偏好权重已全线清零：选曲只按音乐性打分 */
  }
  /* 连续踩时优先换风格；被踩最多的风格降权 */
  function styleScoreForRotation(id) {
    var sp = learn.stylePref[id];
    if (!sp) return 1;
    return Math.max(0.08, (sp.like + 1.2) / (sp.dislike + 1.2));
  }

  /* 生成多版候选，按乐感打分择优；生成慢一点没关系，质量优先 */
  /* 混音平衡：以前旋律 vel≈0.3，而马林巴琶音 700+ 音、vel≈0.5，
     听感上"旋律被伴奏盖住"，每首都像同一段琶音。这里统一重新配比。 */
  function mixRebalance(pc) {
    (pc.melody || []).forEach(function (n) { n.vel = Math.min(1, (n.vel || 0.5) * 1.75); });
    (pc.chords || []).forEach(function (n) { n.vel = (n.vel || 0.4) * 0.65; });
    (pc.counter || []).forEach(function (n) { n.vel = (n.vel || 0.3) * 0.8; });
    (pc.arp || []).forEach(function (n) { n.vel = (n.vel || 0.1) * 0.42; });
    (pc.sparkles || []).forEach(function (n) { n.vel = (n.vel || 0.2) * 0.55; });
    (pc.drums || []).forEach(function (n) { n.vel = (n.vel || 0.5) * 0.8; });
    if (pc.arp && pc.arp.length > 380) pc.arp = pc.arp.filter(function (n, i) { return i % 2 === 0; });
    if (pc.sparkles && pc.sparkles.length > 240) pc.sparkles = pc.sparkles.filter(function (n, i) { return i % 2 === 0; });
    return pc;
  }

  /* ================= 无模板生成：不用风格节奏型/和声模板/固定曲式 =================
     整首由真实动机（决定旋律走向）随机拼接+变形而成；和声、低音、点缀都从旋律本身推出来。 */

  /* ================= 主题即兴：在经典和声与主题轮廓上生成新旋律 ================= */
  function composeSkeletonPiece(opts) {
    opts = opts || {};
    var seed = (opts.seed == null ? Math.floor(Math.random() * 4294967295) : opts.seed) >>> 0;
    var rnd = (function (a) {
      return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        var t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    })(seed);
    var style = null;
    try { style = styleById(opts.styleId || 'aurora'); } catch (e) {}

    var skel = null;
    if (opts.skeleton) {
      for (var si = 0; si < SKELETONS.length; si++) if (SKELETONS[si].n === opts.skeleton) skel = SKELETONS[si];
    }
    if (!skel) skel = SKELETONS[Math.floor(rnd() * SKELETONS.length)];

    var bpm = Math.max(60, Math.min(150, Math.round(skel.bpm * (0.94 + rnd() * 0.12))));
    var trans = [0, 0, 0, 2, -2, 5, 7][Math.floor(rnd() * 7)];   /* 整体移调（常用近关系） */
    var rootPc = ((skel.root + trans) % 12 + 12) % 12;
    var isMinor = skel.mode === 'minor';
    var scale = isMinor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
    var ALL_INST = ['piano', 'flute', 'harp', 'ep', 'musicbox', 'clarinet', 'guzheng', 'pipa', 'marimba', 'violin', 'bell', 'panflute', 'handpan', 'synth', 'recorder', 'piccolo'];
    var lead = ALL_INST[Math.floor(rnd() * ALL_INST.length)];
    var comp = ALL_INST[Math.floor(rnd() * ALL_INST.length)];
    var soloMode = rnd() < 0.5;
    var mode = soloMode ? 'solo' : 'duo';
    var inst2 = soloMode ? null : ALL_INST[Math.floor(rnd() * ALL_INST.length)];

    var melody = [], chords = [], bassline = [], arp = [], counter = [], sparkles = [], drums = [];
    var prog = skel.prog;
    var theme = skel.theme;
    var baseOct = 12 * (4 + Math.floor(rnd() * 2));   /* 主音八度 */
    function chordMidis(idx, octShift) {
      var c = prog[((idx % prog.length) + prog.length) % prog.length];
      var pc = ((c[0] + trans) % 12 + 12) % 12;
      var minor = !!c[1];
      var third = minor ? 3 : 4;
      return [rootPc, pc, (pc + third) % 12, (pc + 7) % 12].map(function (x, i) {
        return baseOct + octShift + ((x - rootPc) % 12 + 12) % 12 + (i === 0 ? 0 : 0);
      });
    }
    function snapToChord(midi, idx) {
      var c = prog[((idx % prog.length) + prog.length) % prog.length];
      var pc = ((c[0] + trans) % 12 + 12) % 12;
      var minor = !!c[1];
      var tones = [pc, (pc + (minor ? 3 : 4)) % 12, (pc + 7) % 12];
      var best = midi, bd = 99;
      for (var oct = -1; oct <= 1; oct++) {
        for (var t = 0; t < 3; t++) {
          var cand = Math.round((midi + oct * 12) / 12) * 12 + tones[t];
          var d = Math.abs(cand - midi);
          if (d < bd) { bd = d; best = cand; }
        }
      }
      return best;
    }
    /* 把主题铺到乐句里（可变形） */
    function placeTheme(phraseStart, bars, invert, octShift, density) {
      for (var rep = 0; rep < 2; rep++) {
        var repStart = phraseStart + rep * 2 * 4;
        for (var i = 0; i < theme.length; i++) {
          if (i > 0 && rnd() > density) continue;
          var beat = repStart + theme[i][0];
          var iv = theme[i][1] * (invert ? -1 : 1);
          var midi = baseOct + iv + octShift + (rep === 1 && rnd() < 0.35 ? 12 : 0);
          var barIdx = Math.floor((beat - phraseStart) / 4);
          midi = snapToChord(midi, phraseStart / 4 + barIdx);
          melody.push({ t: +beat.toFixed(3), midi: Math.max(45, Math.min(96, midi)), vel: 0.58 + rnd() * 0.12, dur: 0.4 + rnd() * 0.4 });
        }
      }
    }
    var totalBars = 44;
    for (var bar = 0; bar < totalBars; bar++) {
      var tBar = bar * 4;
      var cs = chordMidis(bar);
      chords.push({ t: tBar, midis: [cs[1] + 12, cs[2] + 12, cs[3] + 12], vel: 0.22 + rnd() * 0.06 });
      bassline.push({ t: tBar, midi: Math.max(28, cs[0] - 12), vel: 0.2 + rnd() * 0.06 });
      if (bar % 4 === 2) bassline.push({ t: tBar + 2, midi: Math.max(28, cs[1] - 12), vel: 0.14 + rnd() * 0.04 });
    }
    /* 结构：A(0-7) A'(8-15) B(16-27) A''(28-35) 尾(36-43) */
    placeTheme(0, 4, false, 0, 1);
    placeTheme(4 * 4, 4, rnd() < 0.5, 0, 0.85);
    placeTheme(8 * 4, 4, rnd() < 0.5, 0, 0.9);
    placeTheme(12 * 4, 4, false, 12, 0.85);
    placeTheme(28 * 4, 4, false, 12, 0.9);
    placeTheme(32 * 4, 4, false, 12, 0.8);
    for (var b2 = 16; b2 < 28; b2++) {
      var cs2 = chordMidis(b2);
      for (var k = 0; k < 2; k++) {
        var tt = b2 * 4 + k * 2;
        var mid = cs2[(k + 1) % 3] + 12;
        melody.push({ t: tt, midi: Math.max(45, Math.min(96, mid)), vel: 0.5 + rnd() * 0.12, dur: 0.8 });
      }
      for (var a2 = 0; a2 < 4; a2++) arp.push({ t: b2 * 4 + a2, midi: cs2[a2 % 3] + 12, vel: 0.07 + rnd() * 0.04 });
    }
    /* 尾句收束到主音 */
    for (var e = 0; e < 8; e++) {
      melody.push({ t: 36 * 4 + e * 3, midi: baseOct + 12 - (e % 2 ? 12 : 0), vel: 0.4 + rnd() * 0.08, dur: 1.6 });
    }
    /* 数据兜底：主题音程可能很大，统一清洗 */
    function clean(arr, lo, hi) {
      var out2 = [];
      for (var ci = 0; ci < arr.length; ci++) {
        var n = arr[ci];
        if (!n || !isFinite(n.midi) || !isFinite(n.t)) continue;
        n.midi = Math.max(lo, Math.min(hi, Math.round(n.midi)));
        out2.push(n);
      }
      return out2;
    }
    melody = clean(melody, 45, 96);
    chords = chords.filter(function (c) { return c && isFinite(c.t) && (c.midis || []).length; }).map(function (c) {
      return { t: c.t, midis: c.midis.filter(function (m) { return isFinite(m); }).map(function (m) { return Math.max(33, Math.min(86, Math.round(m))); }), vel: c.vel };
    });
    bassline = clean(bassline, 28, 52);
    arp = clean(arp, 55, 98);
    sparkles = clean(sparkles, 60, 100);
    if (melody.length < 40) {
      if (opts._retry == null) opts._retry = 0;
      if (opts._retry < 4) { opts._retry++; return composeSkeletonPiece(opts); }
    }
    melody.sort(function (a, b) { return a.t - b.t; });
    return {
      id: 'k' + seed.toString(36) + '-' + skel.n.slice(0, 8),
      tuning: 'A4=432Hz', tag: '天籁', engine: 'skeleton',
      mode: mode, arpInst: inst2 || lead, counterInst: inst2 || lead, sparkInst: lead,
      name: (function () {
        if (opts.name) return opts.name;
        try { return autoName; } catch (e) { return '即兴曲 ' + (seed % 1000); }
      })(),
      styleId: style ? style.id : 'aurora', mood: style ? style.mood : '',
      bpm: bpm, root: rootPc, scaleName: isMinor ? 'minor' : 'major', instrument: lead, seed: seed,
      bars: totalBars, created: opts.created || Date.now(),
      percInst: null, legato: 1, doubleInst: null, chordInst: comp,
      gain: 1, wet: 0.45,
      melody: melody, chords: chords, drums: drums, sparkles: sparkles,
      bassline: bassline, arp: arp, counter: counter,
      motifNames: ['主题', '对位'], motifKeys: [],

    };
  }

  function composeFreePiece(opts) {
    opts = opts || {};
    var seed = (opts.seed == null ? Math.floor(Math.random() * 4294967295) : opts.seed) >>> 0;
    var rnd = (function (a) {
      return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        var t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    })(seed);
    var style = null;
    try { style = styleById(opts.styleId || 'aurora'); } catch (e) {}   /* 只做标签，不参与生成 */

    var bpm = 76 + Math.floor(rnd() * 70);
    var SCALE_NAMES = ['penta', 'major', 'minorPenta', 'dorian', 'minor'];
    var scaleName = SCALE_NAMES[Math.floor(rnd() * SCALE_NAMES.length)];
    var scale = SCALES[scaleName] || SCALES.penta;
    var sl = scale.length;
    var root = 38 + Math.floor(rnd() * 10);
    var ALL_INST = ['piano', 'flute', 'harp', 'ep', 'musicbox', 'clarinet', 'guzheng', 'pipa', 'marimba', 'violin', 'bell', 'panflute', 'handpan', 'synth', 'recorder', 'piccolo'];
    var lead = ALL_INST[Math.floor(rnd() * ALL_INST.length)];
    var comp = ALL_INST[Math.floor(rnd() * ALL_INST.length)];
    var soloMode = rnd() < 0.55;
    var mode = soloMode ? 'solo' : 'duo';
    var inst2 = soloMode ? null : ALL_INST[Math.floor(rnd() * ALL_INST.length)];

    var ALL_KEYS = Object.keys(MOTIFS);
    function grabMotif(maxLen) {
      for (var tries = 0; tries < 40; tries++) {
        var k = ALL_KEYS[Math.floor(rnd() * ALL_KEYS.length)];
        var ev = (MOTIFS[k] || []).slice(0, maxLen || 8);
        if (ev.length >= 4) return { key: k, ev: ev };
      }
      return { key: 'arch', ev: MOTIFS.arch.slice(0, 8) };
    }
    var themeA = grabMotif(8);
    var themeB = grabMotif(6);

    var melody = [], chords = [], bassline = [], arp = [], counter = [], sparkles = [], drums = [];
    var barBeats = 4;

    /* 简单的功能性和声框架（音乐理论，不是风格模板）：每首随机一套 4 小节循环 */
    var PROGS = [[0, 3, 4, 0], [0, 5, 3, 4], [0, 4, 5, 3], [0, 2, 5, 4], [0, 3, 5, 4], [0, 1, 4, 5]];
    var prog = PROGS[Math.floor(rnd() * PROGS.length)];
    var progB = PROGS[Math.floor(rnd() * PROGS.length)];
    var transA = Math.floor(rnd() * 3) - 1;      /* 主题整体移位（级进） */
    var invertA = rnd() < 0.4;

    function midiOfDeg(d) { return root + 12 + scale[((d % sl) + sl) % sl] + 12 * Math.floor(d / sl); }
    function chordAt(deg) {
      var r0 = scale[((deg % sl) + sl) % sl];
      var t3 = scale[(((deg + 2) % sl) + sl) % sl];
      var t5 = scale[(((deg + 4) % sl) + sl) % sl];
      return [root + 12 + r0, root + 12 + (t3 > r0 ? t3 : t3 + sl), root + 12 + (t5 > r0 ? t5 : t5 + sl)];
    }
    function pushChord(t0, degs, vel) {
      var cs = chordAt(degs);
      chords.push({ t: +t0.toFixed(3), midis: cs, vel: vel });
      bassline.push({ t: +t0.toFixed(3), midi: Math.max(28, cs[0] - 12), vel: 0.22 + rnd() * 0.06 });
    }
    /* 用一个动机在一个小节里铺旋律；chordDeg 决定落点吸附，保证协和 */
    function placeCell(motif, t0, bars, trans, invert, octShift, chordDegs, cadence) {
      var ev = motif.ev;
      var cur = chordDegs[0] + (octShift || 0);
      /* 每个小节放一次主题（轮廓相同 → 有主题感），小节之间做小变化 */
      for (var bar = 0; bar < bars; bar++) {
        var barT = t0 + bar * barBeats;
        var thisTrans = trans + (bar > 0 && rnd() < 0.35 ? (rnd() < 0.5 ? 1 : -1) : 0);
        var thisInvert = bar > 0 && invert ? rnd() < 0.5 : invert;
        var density = (bar === 0 || bar === bars - 1) ? 1 : (rnd() < 0.7 ? 1 : 0.7);
        var cd = chordDegs[bar % chordDegs.length];
        for (var i = 0; i < ev.length; i++) {
          if (i > 0 && rnd() > density && i < ev.length - 1) continue;
          var pos = Math.min(barBeats - 0.55, ev[i][0] * 0.5 + (rnd() - 0.5) * 0.06);
          if (i > 0) cur += (thisInvert ? -1 : 1) * ev[i][1];
          if (i === 0) cur += thisTrans;
          var strong = (i === 0) || (Math.round(pos * 2) % 4 === 0);
          if (strong) {
            var best = cur, bestD = 99;
            for (var c = -2; c <= 4; c++) {
              var cand = cd + c, dd = Math.abs(cand - cur);
              if (dd < bestD) { bestD = dd; best = cand; }
            }
            cur = best;
          }
          melody.push({ t: +(barT + pos).toFixed(3), midi: Math.max(45, Math.min(96, midiOfDeg(cur))), vel: 0.58 + rnd() * 0.12, dur: 0.35 + rnd() * 0.4 });
        }
        /* 小节尾收束音 */
        if (bar === bars - 1 || cadence && bar % 2 === 1) {
          melody.push({ t: +(barT + barBeats - 0.6).toFixed(3), midi: Math.max(45, Math.min(96, midiOfDeg(chordDegs[0]))), vel: 0.5 + rnd() * 0.1, dur: 0.7 });
        }
      }
    }

    var t = 0;
    /* 结构：前奏 2 小节 → A 4 → A' 4 → B 4 → A'' 4 → 尾 2  = 20 小节 */
    var plan = [
      { type: 'intro', bars: 2 },
      { type: 'A', bars: 4 },
      { type: 'A1', bars: 4 },
      { type: 'B', bars: 4 },
      { type: 'A2', bars: 4 },
      { type: 'coda', bars: 2 }
    ];
    for (var pi = 0; pi < plan.length; pi++) {
      var ph = plan[pi];
      var bars = ph.bars;
      var pDegs = [];
      for (var b = 0; b < bars; b++) pDegs.push((ph.type === 'B' ? progB : prog)[b % 4]);
      /* 每小节的和声与低音 */
      for (var bb = 0; bb < bars; bb++) pushChord(t + bb * barBeats, pDegs[bb], ph.type === 'intro' ? 0.16 : 0.2);
      if (ph.type === 'intro') {
        /* 前奏只留和声，最多一个很轻的引子音 */
        melody.push({ t: +(t + bars * barBeats - 2).toFixed(3), midi: midiOfDeg(pDegs[0]) + 12, vel: 0.3, dur: 0.8 });
      } else if (ph.type === 'A') {
        placeCell(themeA, t, bars, transA, invertA, 0, pDegs, true);
      } else if (ph.type === 'A1') {
        placeCell(themeA, t, bars, transA + 1, !invertA, 0, pDegs, false);
        placeCell(themeA, t + bars * barBeats / 2, bars / 2, transA, invertA, 0, pDegs.slice(2), true);
      } else if (ph.type === 'B') {
        placeCell(themeB, t, bars, Math.floor(rnd() * 3), rnd() < 0.5, 0, pDegs, false);
        /* B 段加一层很轻的分解和弦，和 A 段拉开对比 */
        for (var ab = 0; ab < bars * 4; ab++) {
          var cd2 = pDegs[Math.floor(ab / 4)];
          var cs2 = chordAt(cd2);
          arp.push({ t: +(t + ab).toFixed(3), midi: cs2[ab % 3] + 12, vel: 0.07 + rnd() * 0.04 });
        }
      } else if (ph.type === 'A2') {
        placeCell(themeA, t, bars, transA, invertA, 12, pDegs, true);
      } else {
        placeCell(themeA, t, bars, 0, false, 0, pDegs, true);
      }
      t += bars * barBeats;
    }

    /* 音域整理 */
    var med = melody.length ? melody.map(function (n) { return n.midi; }).sort(function (a, b) { return a - b; })[Math.floor(melody.length / 2)] : 72;
    var shiftOct = Math.round((74 - med) / 12) * 12;
    melody.forEach(function (n) { n.midi = Math.max(45, Math.min(96, n.midi + shiftOct)); });
    chords.forEach(function (c) { c.midis = c.midis.map(function (m) { return Math.max(33, Math.min(86, m + shiftOct)); }); });
    bassline.forEach(function (n) { n.midi = Math.max(28, Math.min(50, n.midi + shiftOct)); });
    arp.forEach(function (n) { n.midi = Math.max(55, Math.min(98, n.midi + shiftOct)); });
    melody.sort(function (a, b) { return a.t - b.t; });

    return {
      id: 't' + seed.toString(36) + '-' + (style ? style.id : 'free'),
      tuning: 'A4=432Hz', tag: '天籁', engine: 'theme',
      mode: mode, arpInst: inst2 || lead, counterInst: inst2 || lead, sparkInst: lead,
      name: (function () {
        if (opts.name) return opts.name;
        try { return autoName; } catch (e) { return '主题曲 ' + (seed % 1000); }
      })(),
      styleId: style ? style.id : 'aurora', mood: style ? style.mood : '',
      bpm: bpm, root: root, scaleName: scaleName, instrument: lead, seed: seed,
      bars: 20, created: opts.created || Date.now(),
      percInst: null, legato: 1, doubleInst: null, chordInst: comp,
      gain: 1, wet: 0.42 + rnd() * 0.2,
      melody: melody, chords: chords, drums: drums, sparkles: sparkles,
      bassline: bassline, arp: arp, counter: counter,
      motifNames: [themeA.key, themeB.key], motifKeys: [themeA.key, themeB.key],
      themeForm: true
    };
  }

  function composePiece(opts) {
    opts = opts || {};
    if (opts.searched) return composePieceOne(opts);
    var baseSeed = (opts.seed == null ? Math.floor(Math.random() * 4294967295) : opts.seed) >>> 0;
    var K = opts.candidates || 24;
    var cands = [], bases = [], sleeps = [];
    for (var ci2 = 0; ci2 < K; ci2++) {
      var candSeed = (baseSeed + ci2 * 2246822519) >>> 0;
      var o2 = {};
      for (var k2 in opts) o2[k2] = opts[k2];
      o2.seed = candSeed;
      o2.searched = true;
      delete o2.motifKeys;
      var pc2;
      try { pc2 = (window.__czSkelMode === false ? composeFreePiece(o2) : composeSkeletonPiece(o2)); } catch (e) { continue; }
      if ((pc2.melody || []).length < 60) continue;   /* 残曲不要：以前会出现"只有低音"的曲子 */
      mixRebalance(pc2);
      cands.push(pc2);
      bases.push(scorePiece(pc2));
      sleeps.push(learnScore(pc2));
    }
    if (!cands.length) { try { return composeSkeletonPiece(opts); } catch (e) { return composeFreePiece(opts); } }
    /* 学习分在候选内归一化：只看"这一批里相对更喜欢哪个"，不因权重绝对值饱和而失效 */
    var lmin = Math.min.apply(null, sleeps), lmax = Math.max.apply(null, sleeps);
    var lspan = Math.max(0.02, lmax - lmin);
    /* 乐器数量优先：风格倾向独奏时，只在 solo/duo 候选里选，避免"一上来四五件乐器" */
    var styleSoloPref = 0;
    try { var stPref = styleById(opts.styleId || ''); styleSoloPref = stPref ? (stPref.soloChance || 0) : 0; } catch (ePref) {}
    var allowed = null;
    if (styleSoloPref >= 0.2) {
      var simpleIdx = [];
      for (var siPref = 0; siPref < cands.length; siPref++) if (cands[siPref].mode !== 'ensemble') simpleIdx.push(siPref);
      if (simpleIdx.length >= 6) allowed = simpleIdx;
    }
    var best = null, bestScore = -1e9;
    for (var c2 = 0; c2 < cands.length; c2++) {
      if (allowed && allowed.indexOf(c2) < 0) continue;
      var rel = ((sleeps[c2] - lmin) / lspan) * 2 - 1;
      var sc2 = bases[c2] + rel * learnBlend();
      var keys2 = cands[c2].motifKeys;
      if (keys2 && learn.n > 4) {
        for (var mk2 = 0; mk2 < keys2.length; mk2++) sc2 += (motifBias(keys2[mk2]) - 1) * 6;
      }
      if (sc2 > bestScore) { bestScore = sc2; best = cands[c2]; }
    }
    best.searched = true;
    best.score = Math.round(bestScore);
    best.name = opts.name || best.name;
    return best;
  }

  try {
    window.__czMusic = {
      MOTIFS: MOTIFS, MOTIF_META: MOTIF_META, MOTIF_FAMILIES: MOTIF_FAMILIES,
      STYLES: STYLES, SCALES: SCALES, INST_CATS: INST_CATS, INST_IDIOM: INST_IDIOM, instCat: instCat, idiomOf: idiomOf, composePiece: composePiece, composeEvolving: composeEvolving, free: function (o) { return composeFreePiece(o); }, skel: function (o) { return composeSkeletonPiece(o); }, SKELETONS: SKELETONS,
      motifName: motifName, motifFamily: motifFamily,
      saveLibraryPiece: saveLibraryPiece, pieceFromSaved: pieceFromSaved, renderLibrary: renderLibrary,
      getLibrary: function () { return library; },
      getOrig: function () { return orig; },
      learn: learn, learnFeedback: learnFeedback, learnScore: learnScore, featuresOf: featuresOf,
      saveLearn: saveLearn, learnBlend: learnBlend, styleScoreForRotation: styleScoreForRotation, resetLearn: function () { learn.n = 0; learn.likes = 0; learn.dislikes = 0; learn.motif = {}; for (var i = 0; i < LEARN_DIM; i++) learn.w[i] = 0; saveLearn(); renderLearnBar(); }
    };
  } catch (e) {}

  var player = { on: false, timer: 0, loopStart: 0, dur: 0, piece: null };

  function buildSeqEvents(p) {
    var ev = [];
    (p.melody || []).forEach(function (n) { ev.push({ t: n.t, kind: 'melody', midi: n.midi, vel: n.vel, cents: n.cents, dur: n.dur, tech: n.tech, to: n.to }); });
    (p.sparkles || []).forEach(function (sp) { ev.push({ t: sp.t, kind: 'sparkle', midi: sp.midi, vel: sp.vel }); });
    (p.chords || []).forEach(function (ch) { ev.push({ t: ch.t, kind: 'pad', midis: ch.midis, vel: ch.vel }); });
    (p.bassline || []).forEach(function (b) { ev.push({ t: b.t, kind: 'bass', midi: b.midi, vel: b.vel }); });
    (p.arp || []).forEach(function (a2) { ev.push({ t: a2.t, kind: a2.perc ? 'perc' : 'arp', midi: a2.midi, vel: a2.vel, cents: a2.cents, dur: a2.dur }); });
    (p.counter || []).forEach(function (c2) { ev.push({ t: c2.t, kind: 'counter', midi: c2.midi, vel: c2.vel, cents: c2.cents, dur: c2.dur }); });
    (p.drums || []).forEach(function (d) { ev.push({ t: d.t, kind: d.kind, vel: d.vel, midi: d.midi }); });
    ev.sort(function (a, b) { return a.t - b.t; });
    return ev;
  }

  var schedCount = 0;   /* 已排期的音符数：盲听时用来判断有没有真的在响 */
  window.__czDbg = {
    sched: function () { return schedCount; },
    player: function () { return player; },
    ctx: function () { try { return Audio.ctx().state; } catch (e) { return 'none'; } },
    now: function () { try { return Audio.now(); } catch (e) { return -1; } }
  };
  function scheduleEvent(ev, when, p, bus) {
    schedCount++;
    var liveInst = state.instOverride || p.instrument;
    if (ev.kind === 'melody') {
      var mw = p.wet == null ? 0.45 : p.wet;
      if (ev.tech === 'roll') {
        /* 轮指：一个长音里滚 5 下，力度五声循环 */
        var rn = 5, rstep = 0.075;
        for (var ri = 0; ri < rn; ri++) {
          Audio.note(ev.midi, { when: when + ri * rstep, vel: ev.vel * (ri === 0 ? 1 : (ri % 2 ? 0.55 : 0.42)), wet: mw + 0.1, inst: liveInst, bus: bus, short: true });
        }
        return;
      }
      if (ev.tech === 'bend' && ev.to != null) {
        Audio.note(ev.midi, { when: when, vel: ev.vel, wet: mw + 0.1, inst: liveInst, bus: bus, cents: ev.cents, glideTo: ev.to, glideDur: 0.16 });
        return;
      }
      if (ev.tech === 'vib') {
        Audio.note(ev.midi, { when: when, vel: ev.vel, wet: mw + 0.08, inst: liveInst, bus: bus, cents: ev.cents, vibDepth: 22, vibRate: 6, dur: Math.max(0.4, ev.dur || 0.6) });
        return;
      }
      if (ev.tech === 'tongue') {
        Audio.note(ev.midi, { when: when, vel: ev.vel, wet: mw + 0.1, inst: liveInst, bus: bus, cents: ev.cents, short: true, breath: 1 });
        return;
      }
      if (ev.tech === 'slide' && ev.to != null) {
        Audio.note(ev.midi, { when: when, vel: ev.vel, wet: mw + 0.12, inst: liveInst, bus: bus, cents: ev.cents, glideTo: ev.to, glideDur: 0.18 });
        return;
      }
      if (ev.tech === 'vib') {
        Audio.note(ev.midi, { when: when, vel: ev.vel, wet: mw + 0.1, inst: liveInst, bus: bus, cents: ev.cents, vibDepth: 16, vibRate: 5.2, dur: Math.max(0.6, ev.dur || 0.8) });
        return;
      }
      if (ev.tech === 'strum') {
        Audio.note(ev.midi, { when: when + 0.012, vel: ev.vel, wet: mw + 0.12, inst: liveInst, bus: bus, short: true });
        return;
      }
      Audio.note(ev.midi, { when: when, vel: ev.vel, wet: p.wet == null ? 0.45 : p.wet, inst: liveInst, bus: bus, cents: ev.cents, dur: ev.dur });
      if (p.legato && p.doubleInst && p.mode !== 'solo') {
        Audio.note(ev.midi, { when: when + 0.008, vel: ev.vel * 0.26, wet: 0.7, inst: p.doubleInst, bus: bus, dur: (ev.dur || 0.5) * 1.08, cents: ev.cents });
      }
      if (typeof Game !== 'undefined') Game.schedule(ev.midi, when);
      if (p.mode !== 'solo') Audio.note(ev.midi + 12, { when: when + 0.16, vel: ev.vel * 0.13, wet: 0.8, inst: p.sparkInst || 'bell', bus: bus });
      visQueue.push({ t: when, kind: 'note', midi: ev.midi });
      visQueue.push({ t: when, kind: 'harmonic', amt: INST_OVERTONES[p.instrument] || 0.45 });
    } else if (ev.kind === 'sparkle') {
      Audio.note(ev.midi, { when: when, vel: ev.vel, wet: 0.8, inst: p.sparkInst || 'bell', bus: bus });
    } else if (ev.kind === 'pad') {
      (ev.midis || []).forEach(function (pm) {
        Audio.note(pm, { when: when, vel: (ev.vel || 0.4) * 0.5, wet: 0.75, inst: p.chordInst || 'harp', bus: bus });
      });
      visQueue.push({ t: when, kind: 'chord', midi: ev.midis[0] });
      visQueue.push({ t: when, kind: 'harmonic', amt: 0.25 });
    } else if (ev.kind === 'bass') {
      Audio.bass(when, ev.midi, ev.vel, bus);
    } else if (ev.kind === 'arp') {
      Audio.note(ev.midi + 12, { when: when, vel: ev.vel, wet: 0.5, inst: p.arpInst || liveInst, bus: bus, cents: ev.cents });
      if (typeof Game !== 'undefined') Game.schedule(ev.midi, when);
      if (typeof Game !== 'undefined') Game.schedule(ev.midi, when);
      visQueue.push({ t: when, kind: 'note', midi: ev.midi });
      visQueue.push({ t: when, kind: 'harmonic', amt: (INST_OVERTONES[p.arpInst] || 0.4) * 0.6 });
    } else if (ev.kind === 'perc') {
      Audio.note(ev.midi, { when: when, vel: ev.vel, wet: 0.34, inst: p.percInst || 'marimba', bus: bus, short: true });
      visQueue.push({ t: when, kind: 'beat', amt: ev.vel * 0.5 });
    } else if (ev.kind === 'counter') {
      Audio.note(ev.midi, { when: when, vel: ev.vel, wet: 0.6, inst: p.counterInst || liveInst, bus: bus, cents: ev.cents, dur: ev.dur });
    } else if (ev.kind === 'tabla' || ev.kind === 'fdrum') {
      Audio.note(ev.midi, { when: when, vel: ev.vel, wet: 0.35, inst: ev.kind === 'tabla' ? 'marimba' : 'handpan', bus: bus });
      visQueue.push({ t: when, kind: 'note', midi: ev.midi });
    } else if (ev.kind === 'kick') {
      Audio.kick(when, ev.vel, bus);
      visQueue.push({ t: when, kind: 'beat', amt: ev.vel });
    } else if (ev.kind === 'hat') {
      Audio.hat(when, ev.vel, bus);
    }
  }

  var SCHED_AHEAD = 0.9;
  function pumpSeq() {
    var p = player.piece;
    if (!player.on || !p || !player.events) return;
    var now = Audio.now();
    if (player.bus && player.dur > 0) {
      /* 循环接缝保持满音量；只在停止时由 stopSeq 做淡出 */
      var remain = (player.loopStart + player.dur) - now;
      if (remain < 0.05) { try { player.bus.gain.setTargetAtTime(1, now, 0.05); } catch (e) {} }
    }
    var spb = 60 / p.bpm;
    var loopDur = p.bars * 4 * spb;
    var guard = 0;
    while (guard++ < 240) {
      if (player.idx >= player.events.length) {
        player.idx = 0;
        player.loopStart += loopDur;
      }
      var ev = player.events[player.idx];
      var when = player.loopStart + ev.t * spb;
      if (when > now + SCHED_AHEAD) break;
      player.idx++;
      if (when < now - 0.12) continue;
      scheduleEvent(ev, when, p, player.bus);
    }
  }

  function playPiece(piece) {
    stopSeq();
    stopAllAudio('seq');
    Audio.ensure();
    if (piece.medClass && WAVES[piece.medClass]) {
      var wv = WAVES[piece.medClass];
      if (typeof Alpha !== 'undefined') Alpha.play(wv.beat);
      state.currentPiece = piece;
      showNowTitle(piece);
      toast('🎧 ' + wv.name + '双耳节拍 ' + wv.beat + 'Hz · 建议戴耳机', 3200);
      return;
    }
    if (typeof Alpha !== 'undefined') Alpha.stop();
    if (piece.medFreq) setFreq(piece.medFreq);
    player.piece = piece;
    state.currentPiece = piece;
    if (piece.medFreq) setFreq(piece.medFreq);
    state.mood = piece.mood || '优美';
    state.seqOn = true;
    autoBtn.textContent = '⏹ 停演';
    autoBtn.classList.add('on');
    var c = Audio.ctx();
    player.bus = Audio.bus();
    player.bus.gain.value = (piece.gain || 1) * 1.0;
    player.dur = piece.bars * 4 * (60 / piece.bpm);
    player.events = buildSeqEvents(piece);
    player.idx = 0;
    player.loopStart = c.currentTime + 0.12;
    player.startedAt = Date.now();
    player.on = true;
    pumpSeq();
    player.timer = setInterval(pumpSeq, 100);
    showNowTitle(piece);
    if (bpmTag) { bpmTag.hidden = false; bpmTag.textContent = piece.bpm + ' BPM'; }
  }

  /* ===== 最初的「天籁」即兴生成器：120 BPM 五声音阶 ===== */
  var PENTA = [60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84];
  var ORIG_BPM = 120;
  var TRANSPOSES = [0, 2, 3, 5, -3, -5];
  var orig = { on: false, timer: 0, next: 0, step: 0, transpose: 0, bus: null };

  function ornamentizeLive(inst, t, midi, vel, bus) {
    var list = ORN_BY_INST[inst];
    if (!list || Math.random() > 0.08) return;
    function hit(dt, dm, v) {
      Audio.note(midi + dm, { when: t + dt, vel: v, wet: 0.45, inst: inst, bus: bus });
      visQueue.push({ t: t + dt, kind: 'note', midi: midi + dm });
    }
    var pick = list[Math.floor(Math.random() * list.length)];
    if (pick === 'grace') hit(-0.07, -2, vel * 0.5);
    else if (pick === 'bend') { hit(-0.07, -1, vel * 0.45); hit(-0.035, 0, vel * 0.3); }
    else if (pick === 'scoop') hit(-0.08, -3, vel * 0.4);
    else if (pick === 'fall') hit(0.09, -2, vel * 0.38);
    else if (pick === 'turn') { hit(0.07, 2, vel * 0.32); hit(0.14, 0, vel * 0.26); }
    else if (pick === 'run') { for (var i3 = 1; i3 <= 2; i3++) hit(-0.06 * i3, -i3 * 2, vel * 0.34); }
    else if (pick === 'repeat') hit(0.055, 0, vel * 0.4);
    else if (pick === 'ghost') hit(0.01, 0, vel * 0.18);
  }

  /* ===== 乐器专属编配：独奏曲不是"旋律+和弦铺底+琶音"，要按乐器本身写法 ===== */
  var INST_ARRANGE = {
    pipa: {
      name: '琵琶',
      soloChance: 0.55,        /* 更多独奏，少伴奏堆叠 */
      padCut: 3,               /* 和声铺底只留 1/3 */
      arpCut: 2,               /* 琶音减半 */
      counterCut: 4,           /* 对位只留点缀 */
      bassCut: 2,
      strum: 0.55,             /* 扫弦概率 */
      tremBoost: 0.26,         /* 长音轮指概率 */
      strumAt: 8,              /* 每 8 拍一个扫弦乐句 */
      rubato: 0.045,
      shape: [1.22, 1.1, 1.0, 0.88, 0.94, 1.18]
    },
    guzheng: {
      name: '古筝',
      soloChance: 0.45,
      padCut: 2,
      arpCut: 2,
      counterCut: 4,
      bassCut: 3,
      strum: 0.3,
      tremBoost: 0.2,
      strumAt: 8,
      rubato: 0.03,
      shape: [1.16, 1.06, 1.0, 0.9, 1.1]
    },
    erhu: { name: '二胡', soloChance: 0.6, padCut: 3, arpCut: 3, counterCut: 4, bassCut: 3, strum: 0, tremBoost: 0.2, strumAt: 0, rubato: 0.05 }
  };

  /* ===== 乐器演奏法：不同乐器的加花、轮指、扫弦、滑音、揉弦、泛音 ===== */
  var INST_PERF = {
    piano:      { fam: 'keys',   trem: 0,    tremStep: 0.07, grace: 0.06, slide: 0.03, strum: 0.30, harm: 0.04, vib: 0,    short: '琶音/和弦/刮奏' },
    ep:         { fam: 'keys',   trem: 0,    tremStep: 0.07, grace: 0.06, slide: 0.03, strum: 0.26, harm: 0.04, vib: 0,    short: '电钢/延音/琶音' },
    synth:      { fam: 'keys',   trem: 0,    tremStep: 0.06, grace: 0.04, slide: 0.06, strum: 0.16, harm: 0.06, vib: 0,    short: '合成器/滑音/琶音' },
    musicbox:   { fam: 'struck', trem: 0.02, tremStep: 0.07, grace: 0.03, slide: 0,    strum: 0.12, harm: 0.08, vib: 0,    short: '八音盒/碎音' },
    bell:       { fam: 'struck', trem: 0.02, tremStep: 0.09, grace: 0.02, slide: 0,    strum: 0.10, harm: 0.10, vib: 0,    short: '单击/双击/滚奏' },
    bianzhong:  { fam: 'struck', trem: 0.02, tremStep: 0.10, grace: 0.02, slide: 0,    strum: 0.12, harm: 0.10, vib: 0,    short: '正鼓/侧鼓/滚奏' },
    handpan:    { fam: 'struck', trem: 0.04, tremStep: 0.08, grace: 0.03, slide: 0,    strum: 0.08, harm: 0.07, vib: 0,    short: '点音/滚奏/泛音' },
    marimba:    { fam: 'struck', trem: 0.03, tremStep: 0.07, grace: 0.04, slide: 0,    strum: 0.10, harm: 0.05, vib: 0,    short: '单击/滚奏/双音' },
    guzheng:    { fam: 'pluck',  trem: 0.12, tremStep: 0.07, grace: 0.10, slide: 0.10, strum: 0.30, harm: 0.07, vib: 0.08, short: '摇指/刮奏/按滑/揉弦' },
    pipa:       { fam: 'pluck',  trem: 0.14, tremStep: 0.07, grace: 0.10, slide: 0.11, strum: 0.28, harm: 0.06, vib: 0.09, short: '弹挑/轮指/扫弦/推拉/揉弦' },
    guitar:     { fam: 'pluck',  trem: 0.03, tremStep: 0.07, grace: 0.07, slide: 0.06, strum: 0.40, harm: 0.06, vib: 0.04, short: '分解/扫弦/推弦/滑音' },
    bass:       { fam: 'pluck',  trem: 0.02, tremStep: 0.08, grace: 0.03, slide: 0.04, strum: 0.12, harm: 0.03, vib: 0.02, short: '指弹/勾弦/滑音' },
    harp:       { fam: 'pluck',  trem: 0.05, tremStep: 0.07, grace: 0.08, slide: 0.03, strum: 0.35, harm: 0.07, vib: 0,    short: '琶音/刮奏/泛音' },
    violin:     { fam: 'bow',    trem: 0.04, tremStep: 0.07, grace: 0.12, slide: 0.15, strum: 0,    harm: 0.03, vib: 0.12, short: '连弓/揉弦/滑音/泛音' },
    flute:      { fam: 'wind',   trem: 0.02, tremStep: 0.08, grace: 0.12, slide: 0.12, strum: 0,    harm: 0.03, vib: 0.06, short: '连音/吐音/滑音/颤音' },
    clarinet:   { fam: 'wind',   trem: 0.02, tremStep: 0.08, grace: 0.10, slide: 0.10, strum: 0,    harm: 0.02, vib: 0.05, short: '连音/吐音/滑音' },
    piccolo:    { fam: 'wind',   trem: 0.02, tremStep: 0.07, grace: 0.12, slide: 0.10, strum: 0,    harm: 0.03, vib: 0.04, short: '吐音/颤音/滑音' },
    recorder:   { fam: 'wind',   trem: 0.02, tremStep: 0.08, grace: 0.10, slide: 0.08, strum: 0,    harm: 0.02, vib: 0.04, short: '连音/吐音/滑音' },
    panflute:   { fam: 'wind',   trem: 0.02, tremStep: 0.08, grace: 0.12, slide: 0.14, strum: 0,    harm: 0.02, vib: 0.05, short: '气息/滑音/颤音' }
  };
  /* 把通用旋律改写成该乐器真正会演奏的样子：轮指、扫弦、按滑、揉弦、泛音 */
  function applyIdioms(melody, chords, inst, rnd) {
    var pf = INST_PERF[inst];
    if (!pf) pf = INST_PERF.piano;
    var add = [];
    var notes = melody.slice().sort(function (a, b) { return a.t - b.t; });
    for (var i = 0; i < notes.length; i++) {
      var n = notes[i];
      if (!n || n.t < 0) continue;
      var nx = notes[i + 1];
      var gap = nx ? Math.max(0.06, nx.t - n.t) : 0.5;
      if (pf.trem && gap >= pf.tremStep * 3 && rnd() < pf.trem) {
        var reps = Math.min(4, Math.max(2, Math.floor(gap / pf.tremStep)));
        for (var r = 1; r <= reps; r++) {
          add.push({ t: n.t + r * pf.tremStep + (rnd() - 0.5) * 0.01, midi: n.midi, vel: n.vel * (0.45 + 0.35 * rnd()), tech: 'trem' });
        }
      }
      if (pf.grace && rnd() < pf.grace) add.push({ t: n.t - 0.055, midi: n.midi - 2, vel: n.vel * 0.38, tech: 'grace' });
      if (pf.slide && rnd() < pf.slide) {
        var dir = rnd() < 0.5 ? 1 : -1;
        add.push({ t: n.t - 0.08, midi: n.midi - 2 * dir, vel: n.vel * 0.3, tech: 'slide' });
        add.push({ t: n.t - 0.04, midi: n.midi - dir, vel: n.vel * 0.34, tech: 'slide' });
      }
      if (pf.harm && rnd() < pf.harm) add.push({ t: n.t + 0.004, midi: n.midi + 12, vel: n.vel * 0.22, tech: 'harm' });
      if (pf.vib && gap > 0.45 && rnd() < pf.vib) {
        add.push({ t: n.t + 0.14, midi: n.midi, vel: n.vel * 0.28, cents: 16, tech: 'vib' });
        add.push({ t: n.t + 0.15, midi: n.midi, vel: n.vel * 0.26, cents: -16, tech: 'vib' });
      }
    }
    if (pf.strum && chords && chords.length) {
      for (var c = 0; c < chords.length; c++) {
        var ch = chords[c];
        if (!ch || !ch.midis || !ch.midis.length) continue;
        if (rnd() > pf.strum * 0.5) continue;
        var ms = ch.midis.slice(0, 3);
        var down = rnd() < 0.7;
        for (var k = 0; k < ms.length; k++) {
          var idx2 = down ? k : (ms.length - 1 - k);
          add.push({ t: ch.t + idx2 * 0.028, midi: ms[idx2] + (rnd() < 0.3 ? 12 : 0), vel: (ch.vel || 0.4) * (0.55 - idx2 * 0.06), tech: 'strum' });
        }
      }
    }
    if (!add.length) return melody;
    var cap = Math.min(60, Math.max(14, Math.round(melody.length * 0.5)));
    if (add.length > cap) {
      add.sort(function () { return rnd() - 0.5; });
      add.length = cap;
    }
    var out = melody.concat(add);
    out.sort(function (a, b) { return a.t - b.t; });
    return out;
  }

  function buildLiveLine(orig, tr) {
    var sc = orig.scale || [0, 2, 4, 7, 9, 12];
    var phrase = orig.livePhrase || 0;
    var pair = orig.liveMotifs || [MOTIFS.arch, MOTIFS.wave];
    var m = (phrase % 4 === 3) ? pair[1] : pair[0];
    var invert = (phrase % 4 === 1);
    var deg = (orig.liveDeg == null ? 4 : orig.liveDeg);
    var line = [];
    for (var s = 0; s < 32; s++) line.push(null);
    for (var e = 0; e < m.length; e++) {
      deg = Math.max(0, Math.min(sc.length - 1, deg + m[e][1] * (invert ? -1 : 1)));
      var beat = Math.floor(m[e][0]);
      if (beat >= 0 && beat < 8) {
        var step = beat * 4;
        if (line[step] == null) line[step] = 60 + sc[deg] + tr;
      }
    }
    orig.liveDeg = deg;
    orig.livePhrase = phrase + 1;
    return line;
  }
  function origSchedule(i, t, bus) {
    var tr = orig.transpose;
    /* 摇摆：奇数步稍微拖后 */
    if (orig.swing && (i % 2 === 1)) t += orig.swing * (60 / (orig.bpm || 90)) / 4;
    var lp = INST_PERF[orig.inst] || null;
    /* 天籁即兴不使用鼓/打击，避免"破鼓声"与疗愈节拍混淆 */
    if (i % 16 === 0) Audio.bass(t, 45 + tr, 0.8, bus);
    /* 不安排打击型声部 */
    if (!orig.hasPad && orig.compKind === 'arp' && i % 4 === 0) {
      var csc = orig.scale || [0, 2, 4, 7, 9, 12];
      Audio.note(60 + csc[Math.floor((i / 4) % csc.length)] + tr, { when: t, vel: 0.2, wet: 0.5, inst: orig.compInst || 'marimba', bus: bus });
    }
    if (i % 32 === 0 || !orig.liveLine) orig.liveLine = buildLiveLine(orig, tr);
    if (!orig.drumLead && i % 2 === 0) {
      var sc = orig.scale || [0, 2, 4, 7, 9, 12];
      var leadInst = state.instOverride || orig.inst;
      var lineNote = orig.liveLine[i];
      var liveProb = Math.min(0.99, 0.82 + 0.10 * (orig.liveliness || 1.2));
      if (lineNote != null && Math.random() < liveProb) {
        Audio.note(lineNote, { when: t, vel: 0.75, wet: 0.45, inst: leadInst, bus: bus });
        ornamentizeLive(leadInst, t, lineNote, 0.7, bus);
        if (lp && lp.trem && Math.random() < lp.trem * 0.8) {
          for (var trn = 1; trn <= 2; trn++) Audio.note(lineNote, { when: t + trn * lp.tremStep, vel: 0.26 + Math.random() * 0.14, wet: 0.4, inst: leadInst, bus: bus, cents: (trn % 2 ? 9 : -9) });
        }
        if (lp && lp.strum && i % 16 === 0 && Math.random() < lp.strum) {
          var scS = orig.scale || [0, 2, 4, 7, 9, 12];
          for (var skS = 1; skS <= 3; skS++) Audio.note(lineNote + scS[skS] - scS[0], { when: t + skS * 0.03, vel: 0.22, wet: 0.45, inst: leadInst, bus: bus });
        }
        visQueue.push({ t: t, kind: 'note', midi: lineNote });
        visQueue.push({ t: t, kind: 'harmonic', amt: INST_OVERTONES[orig.inst] || 0.45 });
      } else if (i % 8 === 2 && Math.random() < (orig.density || 0.34) * 0.7) {
        var midi = 60 + sc[Math.floor(Math.random() * sc.length)] + tr;
        Audio.note(midi, { when: t, vel: 0.42, wet: 0.6, inst: leadInst, bus: bus });
        visQueue.push({ t: t, kind: 'note', midi: midi });
      }
    }

  }
  function origPump() {
    var c = Audio.ctx();
    if (!c || !orig.on) return;
    var stepDur = 60 / (orig.bpm || ORIG_BPM) / 4;
    var guard = 0;
    while (orig.next < c.currentTime + 0.25 && guard++ < 40) {
      origSchedule(orig.step, orig.next, orig.bus);
      orig.next += stepDur;
      orig.step = (orig.step + 1) % 32;
    }
  }
  function stopOriginalMusic() {
    orig.on = false;
    clearInterval(orig.timer);
    orig.timer = 0;
    if (orig.bus) {
      var bus = orig.bus;
      orig.bus = null;
      var cc = Audio.ctx();
      try {
        if (cc) {
          bus.gain.cancelScheduledValues(cc.currentTime);
          bus.gain.setValueAtTime(bus.gain.value, cc.currentTime);
          bus.gain.linearRampToValueAtTime(0, cc.currentTime + 0.05);
        }
      } catch (e) {}
      setTimeout(function () { try { bus.disconnect(); } catch (e) {} }, 120);
    }
    if (Audio.dampReverb) Audio.dampReverb(0.3);
  }
  function startOriginalMusic(styleId) {
    stopSeq();
    stopAllAudio('seq');
    Audio.ensure();
    var c = Audio.ctx();
    var sid = (styleId && (ORIG_STYLE_PARAMS[styleId] || origBaseId(styleId))) ? styleId : 'aurora';
    var sp = ORIG_STYLE_PARAMS[origBaseId(sid)] || ORIG_STYLE_PARAMS.aurora;
    orig.styleId = sid;
    orig.mood = styleById(sid).mood || '优美';
    orig.scale = sp.scale;
    /* 套用「风格微调」：天籁也要跟着用户调的参数走 */
    var tw0 = (function () {
      var cd = (typeof customDef === 'function') ? customDef(sid) : null;
      if (cd && cd.tweaks) return cd.tweaks;
      return (typeof styleTweaks !== 'undefined' && styleTweaks[sid]) ? styleTweaks[sid] : {};
    })();
    orig.density = sp.density;
    orig.drums = sp.drums;
    orig.bpm = (tw0.bpm != null) ? tw0.bpm : sp.bpm;
    orig.swing = tw0.swing || 0;
    orig.liveliness = tw0.liveliness != null ? tw0.liveliness : 1.2;
    orig.density = Math.max(0.08, Math.min(0.85,
      sp.density * ((tw0.liveliness != null ? tw0.liveliness : 1.2) / 1.2)));
    orig.compInst = sp.comp;
    var leadPool = sp.leads || [sp.inst];
    orig.inst = (state.instrument && state.instrument !== 'musicbox') ? state.instrument : leadPool[Math.floor(Math.random() * leadPool.length)];
    var lprof = INST_PROFILES[orig.inst] || { char: 'sustain' };
    orig.density = sp.density + (lprof.char === 'pluck' ? 0.06 : (lprof.char === 'sustain' ? -0.04 : 0.02));
    orig.hasDrums = false;
    orig.hasPad = false;
    orig.drumLead = false;
    orig.compKind = Math.random() < 0.5 ? 'arp' : 'none';
    orig.bus = Audio.bus();
    orig.bus.gain.value = 1;
    orig.transpose = TRANSPOSES[Math.floor(Math.random() * TRANSPOSES.length)];
    /* 天籁即兴也走动机库：每 8 拍换一条主题/变奏轮廓，不再随机游走音阶 */
    var liveSt = styleById(sid);
    var livePool = (liveSt.motifs || ['arch', 'wave']).slice();
    if (Math.random() < 0.6) livePool.push(randomMotifKey(Math.random));
    var livePair = pickMotifPair(livePool, Math.random);
    orig.liveMotifs = [MOTIFS[livePair[0]] || MOTIFS.arch, MOTIFS[livePair[1]] || MOTIFS.wave];
    orig.livePhrase = 0;
    orig.liveDeg = 4;
    orig.liveLine = null;
    orig.on = true;
    orig.step = 0;
    orig.next = c.currentTime + 0.1;
    state.seqOn = true;
    state.mood = styleById(sid).mood || '优美';
    state.currentPiece = { name: '天籁 · 即兴', styleId: sid, bpm: orig.bpm, tuning: 'A4=432Hz', tag: '天籁' };
    if (autoBtn) { autoBtn.textContent = '⏹ 停演'; autoBtn.classList.add('on'); }
    if (bpmTag) { bpmTag.hidden = false; bpmTag.textContent = sp.bpm + ' BPM'; }
    showNowTitle(state.currentPiece);
    origPump();
    clearInterval(orig.timer);
    orig.timer = setInterval(origPump, 40);
  }

  /* 天籁：以前走的是旧即兴引擎（不吃新风格参数，BPM 会跑偏）。
     现在改成"连续生成"：每首用 composePiece + 当前选定风格，放完自动接下一首。 */
  var liveSeq = { on: false, timer: 0 };
  function stopLiveSeq() {
    liveSeq.on = false;
    clearTimeout(liveSeq.timer);
    liveSeq.timer = 0;
  }
  function startLiveSeq() {
    stopLiveSeq();
    var sid = resolveStyleId();
    var pc = composePiece({ styleId: sid });
    state.genStyle = state.genStyle || 'auto';
    state.currentPiece = pc;
    playPiece(pc);                       /* 内部会 stopSeq，必须在之后再打开连续播放开关 */
    liveSeq.on = true;
    var spb = 60 / (pc.bpm || 90);
    var durSec = (pc.bars || 44) * 4 * spb;
    var wait = Math.max(18000, Math.round((durSec - 4) * 1000));
    liveSeq.timer = setTimeout(function () { if (liveSeq.on) startLiveSeq(); }, wait);
  }
  function startSeq() {
    startLiveSeq();
  }
  function stopSeq() {
    stopLiveSeq();
    stopOriginalMusic();
    if (typeof Alpha !== 'undefined') Alpha.stop();
    if (tta.on) stopTTA();
    player.on = false;
    clearInterval(player.timer);
    player.timer = 0;
    if (player.bus) {
      var bus2 = player.bus;
      player.bus = null;
      var cc2 = Audio.ctx();
      try {
        if (cc2) {
          bus2.gain.cancelScheduledValues(cc2.currentTime);
          bus2.gain.setValueAtTime(bus2.gain.value, cc2.currentTime);
          bus2.gain.linearRampToValueAtTime(0, cc2.currentTime + 0.05);
        }
      } catch (e) { try { bus2.gain.value = 0; } catch (e2) {} }
      setTimeout(function () { try { bus2.disconnect(); } catch (e) {} }, 120);
    }
    if (Audio.dampReverb) Audio.dampReverb(0.32);
    state.seqOn = false;
    state.presetOn = false;
    state.currentPiece = null;
    visQueue.length = 0;
    if (autoBtn) { autoBtn.textContent = '✨ 天籁'; autoBtn.classList.remove('on'); }
    hideNowTitle();
  }
  /* ================= 视觉画面层：谱面点阵 / 沙画流沙 ================= */
  var Matrix = (function () {
    var cv = document.getElementById('matrix');
    if (!cv) return { isOn: function () { return false; }, setMode: function () { return 0; }, current: function () { return 0; } };
    var g2 = cv.getContext('2d');
    var mode = 0;   /* 0=关 1=谱面点阵 2=沙画 */
    try { var _m = parseInt(localStorage.getItem('cz_matrix_mode') || '0', 10); if (_m === 1 || _m === 2) mode = _m; } catch (e) {}
    var dpr = 1, lastT2 = 0;
    var recent = [];
    var SAND = { chord: 0, onset: -99, amp: 0, bass: 0, energy: 0 };
    var baseNotes = window.__czNotes;
    window.__czNotes = function (midi, vel, delay) {
      if (baseNotes) { try { baseNotes(midi, vel, delay); } catch (e) {} }
      var t = performance.now() / 1000 + Math.min(0.35, delay || 0);
      recent.push({ midi: midi, vel: vel || 0.6, t: t });
      if (recent.length > 240) recent.shift();
      var pc = ((Math.round(midi) % 12) + 12) % 12;
      SAND.chord = (SAND.chord * 0.6 + pc * 0.4);
      SAND.onset = t;
      SAND.amp = Math.max(SAND.amp * 0.6, vel || 0.6);
      if (midi < 55) SAND.bass = Math.min(1, SAND.bass + (vel || 0.6) * 0.5);
      if (mode === 2) spawnBurst(pc, vel || 0.6);
    };
    function resize() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(window.innerWidth * dpr);
      cv.height = Math.round(window.innerHeight * dpr);
    }
    function hsl(h, s, l, a) { return 'hsla(' + Math.round((((h % 1) + 1) % 1) * 360) + ',' + Math.round(s * 100) + '%,' + Math.round(l * 100) + '%,' + a + ')'; }
    function hueOf(midi) { return ((((midi % 12) + 12) % 12) / 12 + 0.02) % 1; }

    /* ---------- 沙绘：预渲染发光沙粒（4 种形状 × 12 色相 × 3 尺寸） ---------- */
    var SPR = null;
    function buildSprites() {
      SPR = [];
      var shapes = 4, hues = 12, sizes = 3;
      for (var sh = 0; sh < shapes; sh++) {
        SPR[sh] = [];
        for (var h = 0; h < hues; h++) {
          SPR[sh][h] = [];
          for (var sz = 0; sz < sizes; sz++) {
            var px = [5, 9, 14][sz];
            var c = document.createElement('canvas');
            c.width = px * 2; c.height = px * 2;
            var g = c.getContext('2d');
            var hue = h / 12;
            g.translate(px, px);
            g.shadowColor = hsl(hue, 0.9, 0.6, 0.9);
            g.shadowBlur = px * 0.45;
            g.fillStyle = hsl(hue, 0.88, 0.70, 0.8);
            g.beginPath();
            if (sh === 0) {            /* 方 */
              g.rect(-px * 0.32, -px * 0.32, px * 0.64, px * 0.64);
            } else if (sh === 1) {     /* 菱形 */
              g.moveTo(0, -px * 0.5); g.lineTo(px * 0.36, 0); g.lineTo(0, px * 0.5); g.lineTo(-px * 0.36, 0);
            } else if (sh === 2) {     /* 圆 */
              g.arc(0, 0, px * 0.36, 0, 6.2832);
            } else {                   /* 三角 */
              g.moveTo(0, -px * 0.48); g.lineTo(px * 0.44, px * 0.34); g.lineTo(-px * 0.44, px * 0.34);
            }
            g.closePath();
            g.fill();
            SPR[sh][h][sz] = c;
          }
        }
      }
    }

    /* ---------- 沙粒 ---------- */
    var grains = [];
    function spawnY() { return cv.height / dpr - Math.max(120, window.innerHeight * 0.17); }
    function resetGrain(p, atBottom) {
      var W = window.innerWidth, H = window.innerHeight;
      p.x = Math.random() * W;
      p.y = (atBottom ? spawnY() : Math.random() * H);
      p.vy = -0.05 - Math.random() * 0.16;
      p.vx = (Math.random() - 0.5) * 0.08;
      p.shape = Math.random() < 0.42 ? (Math.random() < 0.5 ? 0 : 1) : (Math.random() < 0.55 ? 2 : 3);
      p.seed = Math.random();
      p.alpha = 0.18 + Math.random() * 0.5;
      p.baseHue = Math.random();
      p.hueIdx = Math.floor(Math.random() * 12);
      p.hueBlend = 0;
      p.spin = (Math.random() - 0.5) * 0.6;
    }
    function initGrains() {
      grains = [];
      var n = Math.round(Math.min(1300, Math.max(420, (window.innerWidth * window.innerHeight) / 330)));
      for (var i = 0; i < n; i++) { var p = {}; resetGrain(p, Math.random() < 0.75); grains.push(p); }
    }
    function spawnBurst(pc, vel) {
      var W = window.innerWidth;
      var n = 3 + Math.round(vel * 6);
      var x0 = ((pc + 0.5) / 12) * W;
      for (var i = 0; i < n && grains.length; i++) {
        var p = grains[Math.floor(Math.random() * grains.length)];
        p.x = x0 + (Math.random() - 0.5) * 42;
        p.y = spawnY() + Math.random() * 16;
        p.vy = -0.18 - Math.random() * 0.28 - vel * 0.16;
        p.vx = (Math.random() - 0.5) * 0.18;
        p.hueIdx = pc;
        p.hueBlend = 1;
        p.alpha = 0.5 + vel * 0.45;
        p.shape = Math.random() < 0.2 ? 1 : (Math.random() < 0.5 ? 0 : 2);
      }
    }

    function drawSand(now, dt) {
      var W = window.innerWidth, H = window.innerHeight;
      g2.setTransform(dpr, 0, 0, dpr, 0, 0);
      /* 用半透明黑擦一遍：留下拖尾（沙画的流痕） */
      g2.globalCompositeOperation = 'source-over';
      g2.fillStyle = 'rgba(3,5,9,0.22)';
      g2.fillRect(0, 0, W, H);
      /* 底部钢琴区透出的光 */
      var glow = g2.createLinearGradient(0, H, 0, H - H * 0.34);
      glow.addColorStop(0, 'rgba(20,60,80,0.10)');
      glow.addColorStop(1, 'rgba(20,60,80,0)');
      g2.fillStyle = glow;
      g2.fillRect(0, H - H * 0.34, W, H * 0.34);

      var sinceO = now - SAND.onset;
      SAND.amp *= Math.exp(-dt * 2.5);
      SAND.bass *= Math.exp(-dt * 1.6);
      var beat = sinceO >= 0 && sinceO < 0.5 ? Math.exp(-sinceO * 6) : 0;
      var chordHue = (SAND.chord / 12);
      var spawn = spawnY();
      var scale = dt * 60;

      for (var i = 0; i < grains.length; i++) {
        var p = grains[i];
        var a = p.x * 0.0035 + p.y * 0.0022 + now * 0.5 + p.seed * 6.283;
        /* 上升 + 沙流风场 */
        p.vx += (Math.sin(a) * 0.014 + Math.cos(a * 0.7 + p.seed * 4) * 0.010) * scale;
        p.vy += (-0.004 - SAND.bass * 0.012) * scale;
        p.vx *= Math.pow(0.992, scale);
        p.vy *= Math.pow(0.995, scale);
        /* 强拍：整片往上顶一下 */
        p.vy -= beat * 0.20 * scale;
        p.x += p.vx * scale;
        p.y += p.vy * scale;
        p.alpha = Math.max(0.10, Math.min(0.85, 0.12 + (p.y / H) * 0.62));
        if (p.hueBlend > 0) p.hueBlend = Math.max(0, p.hueBlend - dt * 1.6);
        if (p.y < -24 || p.x < -50 || p.x > W + 50) resetGrain(p, true);
        var mixHue = p.hueBlend > 0 ? (p.hueIdx / 12) : ((p.baseHue * 0.62 + chordHue * 0.38) % 1);
        var hIdx = Math.round(mixHue * 12) % 12;
        var szI = p.y > H * 0.66 ? 2 : (p.y > H * 0.34 ? 1 : 0);
        var spr = SPR[p.shape][hIdx][szI];
        var s = spr.width;
        g2.globalAlpha = Math.min(0.8, p.alpha * (p.hueBlend > 0 ? 0.95 : 0.6));
        g2.drawImage(spr, p.x - s / 2, p.y - s / 2, s, s);
      }
      g2.globalAlpha = 1;
      /* 和弦色相在底部一条呼吸光带，和钢琴键对齐 */
      g2.fillStyle = hsl(chordHue + 0.02, 0.8, 0.6, 0.03 + beat * 0.06);
      g2.fillRect(0, spawn - 6, W, 10);
    }

    function drawScore(now, dt) {
      var W = window.innerWidth, H = window.innerHeight;
      g2.setTransform(dpr, 0, 0, dpr, 0, 0);
      /* 半透明擦除：留下上升拖尾 */
      g2.globalCompositeOperation = 'source-over';
      g2.fillStyle = 'rgba(4,7,12,0.30)';
      g2.fillRect(0, 0, W, H);
      var padX = Math.max(16, W * 0.06), padB = Math.max(96, H * 0.16);
      var iw = W - padX * 2, baseY = H - padB, topY = Math.max(20, H * 0.06);
      function xOfPitch(midi) {
        var m = Math.max(30, Math.min(102, midi));
        return padX + (m - 30) / 72 * iw;
      }
      /* 音高参考线（每个八度一条竖线） */
      g2.lineWidth = 1;
      for (var oc = 3; oc <= 8; oc++) {
        var xo = xOfPitch(oc * 12);
        g2.strokeStyle = 'rgba(110,180,200,0.08)';
        g2.beginPath(); g2.moveTo(xo, topY); g2.lineTo(xo, baseY); g2.stroke();
      }
      /* 底部：琴键位置暗示 */
      g2.fillStyle = 'rgba(30,90,110,0.10)';
      g2.fillRect(padX - 8, baseY, iw + 16, 3);
      var speedUp = 0.075;            /* 每秒上升（屏高比例） */
      function yOfAge(age) { return baseY - age * H * speedUp; }
      var life = 5.2;
      function shapeAt(kind) { return kind === 'melody' ? 2 : (kind === 'pad' ? 0 : (kind === 'sparkle' ? 1 : 3)); }
      function drawGrain(x, y, hue, size, alpha, shape, blur) {
        var c = hsl(hue, 0.88, 0.66, alpha);
        g2.shadowColor = c;
        g2.shadowBlur = blur || 0;
        g2.fillStyle = c;
        g2.beginPath();
        if (shape === 0) { g2.rect(x - size / 2, y - size / 2, size, size); }
        else if (shape === 1) { g2.moveTo(x, y - size * 0.62); g2.lineTo(x + size * 0.5, y); g2.lineTo(x, y + size * 0.62); g2.lineTo(x - size * 0.5, y); }
        else if (shape === 2) { g2.arc(x, y, size * 0.52, 0, 6.2832); }
        else { g2.moveTo(x, y - size * 0.6); g2.lineTo(x + size * 0.55, y + size * 0.42); g2.lineTo(x - size * 0.55, y + size * 0.42); }
        g2.closePath();
        g2.fill();
        g2.shadowBlur = 0;
      }
      if (!player.on || !player.piece) {
        /* 待机：沙粒从键盘区缓缓升起 */
        for (var k = 0; k < recent.length; k++) {
          var rr = recent[k], age = now - rr.t;
          if (age < 0 || age > 4.5) continue;
          var a2 = Math.pow(1 - age / 4.5, 1.5);
          var x2 = xOfPitch(rr.midi);
          var y2 = yOfAge(age);
          var sz2 = (5 + (rr.vel || 0.6) * 7) * (1.15 - 0.45 * (age / life));
          drawGrain(x2, y2, hueOf(rr.midi), sz2, a2 * 0.8, shapeAt(null), age < 0.2 ? 8 : 0);
        }
        g2.fillStyle = 'rgba(140,240,255,.5)';
        g2.fillRect(padX - 8, baseY - 1, iw + 16, 2);
        return;
      }
      var pb = player.piece;
      var spb = 60 / (pb.bpm || 90);
      var beatNow = (Audio.now() - player.loopStart) / spb;
      var evs = player.events || [];
      var drawn = 0;
      for (var i = 0; i < evs.length; i++) {
        var ev = evs[i];
        if (ev.kind === 'kick' || ev.kind === 'hat') continue;
        var age2 = (beatNow - ev.t) * spb;      /* 这个音过去多久（秒） */
        if (age2 < -1.4 || age2 > life) continue;
        if (drawn++ > 340) break;
        var future = age2 < 0;
        var past = Math.max(0, age2);
        var a = future ? 0.10 : Math.pow(1 - past / life, 1.25);
        var X = xOfPitch(ev.midi), Y = future ? baseY - 2 : yOfAge(past);
        var shape = shapeAt(ev.kind);
        var base = ev.kind === 'melody' ? 1.25 : (ev.kind === 'pad' ? 1.0 : 0.8);
        var sz = (4.8 + (ev.vel || 0.5) * 10) * base * (1.2 - 0.45 * (past / life));
        drawGrain(X, Y, hueOf(ev.midi), sz, a * 0.88, shape, (!future && past < 0.2) ? 10 : 0);
      }
      /* 底部光带：和弦色，随强拍呼吸 */
      var sinceO = now - SAND.onset;
      var beat = sinceO >= 0 && sinceO < 0.45 ? Math.exp(-sinceO * 7) : 0;
      var chordHue = (SAND.chord / 12 + 0.02) % 1;
      g2.fillStyle = hsl(chordHue, 0.85, 0.62, 0.10 + beat * 0.22);
      g2.fillRect(padX - 8, baseY - 3, iw + 16, 6);
    }

    function draw() {
      requestAnimationFrame(draw);
      if (mode === 0) return;
      var now = performance.now() / 1000;
      var dt = Math.min(0.1, now - (lastT2 || now)); lastT2 = now;
      if (!grains.length && mode === 2) initGrains();
      if (mode === 2) drawSand(now, dt);
      else drawScore(now, dt);
    }
    function apply() {
      document.body.classList.toggle('matrix-mode', mode > 0);
      if (mode > 0) resize();
    }
    window.addEventListener('resize', function () { if (mode > 0) resize(); });
    if (mode === 2) { try { buildSprites(); initGrains(); } catch (e) {} }
    requestAnimationFrame(draw);
    apply();
    return {
      isOn: function () { return mode > 0; },
      current: function () { return mode; },
      setMode: function (m) {
        mode = (m === 1 || m === 2) ? m : 0;
        try { localStorage.setItem('cz_matrix_mode', String(mode)); } catch (e) {}
        if (mode === 2 && !grains.length) { buildSprites(); initGrains(); }
        apply();
        return mode;
      }
    };
  })();
  window.__czMatrix = Matrix;
  try { if (Matrix.current && Matrix.current() > 0) Matrix.setMode(0); } catch (e) {}

  /* ===== 曲名：按风格主题自由组合生成，不再用固定词表 ===== */
  var NAME_WORDS = {
    aurora: {
      img: ['极光', '霞光', '流云', '晨雾', '雪原', '星光', '天光', '云海', '月华', '风铃'],
      mood: ['轻盈', '透明', '舒展', '微光', '静谧', '漂浮', '空阔', '柔和', '清澈', '遥远']
    },
    night: {
      img: ['夜航', '归途', '车窗', '灯火', '街角', '晚风', '雨夜', '月台', '余温', '晚安'],
      mood: ['温柔', '牵挂', '心安', '微暖', '轻叹', '想念', '靠近', '低语', '沉默', '守候']
    },
    neon: {
      img: ['霓虹', '车流', '街区', '天桥', '脉冲', '电子', '光斑', '夜店', '广告牌', '信号'],
      mood: ['跳动', '明亮', '鲜活', '向前', '闪烁', '轻快', '拥挤', '奔跑', '加速', '热络']
    },
    pulse: {
      img: ['惊涛', '穹顶', '渊海', '雷云', '巨浪', '深谷', '潮涌', '暗涌', '风暴', '山脊'],
      mood: ['壮阔', '沉厚', '激荡', '敬畏', '汹涌', '内敛', '磅礴', '低鸣', '震颤', '回响']
    },
    grow: {
      img: ['潮汐', '溪流', '新叶', '年轮', '春潮', '水光', '青苔', '晨露', '波纹', '萤火'],
      mood: ['生长', '循环', '复苏', '舒展', '渐丰', '轻盈', '清澈', '向上', '柔和', '更新']
    }
  };
  var NAME_SHARED = ['海', '森林', '月光', '风', '雨', '雪', '山谷', '原野', '湖面', '天空', '石头', '草木'];
  var NAME_TAIL = ['', '', '', '曲', '谣', '小歌', '夜曲', '间奏'];
  var NAME_TPL = ['{i}', '{m}{i}', '{i}的{m}', '{i}与{s}', '{m}的{s}', '{s}·{m}', '{i}{t}', '{m}{t}'];

  function pickName(styleId) {
    var used = [];
    try { used = JSON.parse(localStorage.getItem('cz_used_names') || '[]') || []; } catch (e) { used = []; }
    var libNames = (typeof library !== 'undefined' ? library : []).map(function (x) { return x.name; });
    var sid = styleId || (state && state.genStyle && state.genStyle !== 'auto' ? state.genStyle : 'aurora');
    if (!styleById(sid)) sid = 'aurora';
    var name = '', tries = 0;
    do {
      name = genTitleFromStyle(sid);
      tries++;
    } while (tries < 40 && (used.indexOf(name) >= 0 || libNames.indexOf(name) >= 0));
    if (tries >= 40) name = name + ' ' + (100 + Math.floor(Math.random() * 900));
    used.push(name);
    try { localStorage.setItem('cz_used_names', JSON.stringify(used.slice(-400))); } catch (e) {}
    return name;
  }
  function learnImplicit() {
    var p = state.currentPiece;
    if (!p || p.medFreq || !player.startedAt) return;
    if (p._liked || p._hated) return;
    var secs = (Date.now() - player.startedAt) / 1000;
    var total = player.dur || 60;
    if (secs > total * 0.6) learnFeedback(p, 0.7);        /* 听完了 */
    else if (secs > total * 0.25) learnFeedback(p, 0.25);
    else if (secs < 5) learnFeedback(p, -0.35);            /* 一听就换 */
  }
  function restartSeq() {
    learnImplicit();
    stopSeq();
    var sid;
    var recentNeg = learn.recent.length >= 6 && learn.recent.slice(-6).every(function (r) { return r < 0; });
    if ((learn.streak >= 2 || recentNeg) && !(state.genStyle && state.genStyle !== 'auto')) {
      /* 连续不喜欢：避开刚听的风格，按偏好权重抽新风格 */
      var poolS = STYLES.filter(function (x) { return x.id !== learn.lastStyle; });
      var totS = 0, iS;
      for (iS = 0; iS < poolS.length; iS++) totS += styleScoreForRotation(poolS[iS].id);
      var rS = Math.random() * totS;
      sid = poolS[0].id;
      for (iS = 0; iS < poolS.length; iS++) {
        rS -= styleScoreForRotation(poolS[iS].id);
        if (rS <= 0) { sid = poolS[iS].id; break; }
      }
    } else {
      sid = resolveStyleId();
    }
    var seed = ((Date.now() * 2654435761) >>> 0);
    var title = pickName(sid);
    var userInst = (state.instrument && state.instrument !== 'musicbox') ? state.instrument : null;
    var p = composePiece({ seed: seed, styleId: sid, name: title, instrument: userInst });
    p.tuning = 'A4=432Hz';
    p.tag = '天籁';
    p.engine = 'piece432';
    state.currentPiece = p;
    playPiece(p);
    saveLibraryPiece(p);
    var st = styleById(sid);
    toast('🎲 ' + esc(title) + '（' + st.icon + ' ' + st.name + '，' + p.bpm + ' BPM · A4=432Hz）已存入曲库', 3800);
  }

  /* ---------- 浮动曲名（可拖动） ---------- */
  var nowTitle = $('nowTitle');
  var titlePos = null;
  try { titlePos = JSON.parse(localStorage.getItem('cz_title_pos') || 'null'); } catch (e) {}
  function placeTitle() {
    if (!nowTitle) return;
    if (titlePos && typeof titlePos.left === 'number') {
      nowTitle.style.left = titlePos.left + 'px';
      nowTitle.style.top = titlePos.top + 'px';
      nowTitle.style.transform = 'translate(-50%,-50%)';
    } else {
      nowTitle.style.left = '50%';
      nowTitle.style.top = '20%';
      nowTitle.style.transform = 'translate(-50%,-50%)';
    }
    placeLearnBar();
  }
  function placeLearnBar() {
    if (!learnBar || !nowTitle || learnBar.hidden) return;
    var r = nowTitle.getBoundingClientRect();
    var top = r.bottom + 4;
    var left = r.left + r.width / 2;
    if (top > window.innerHeight - 150) top = r.top - 30;
    learnBar.style.top = Math.max(56, top) + 'px';
    learnBar.style.left = Math.max(72, Math.min(window.innerWidth - 72, left)) + 'px';
  }
  var learnBar = $('learnBar'), learnInfo = $('learnInfo');
  if (nowTitle) nowTitle.addEventListener('click', function (e) {
    var act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
    if (act) {
      e.preventDefault();
      e.stopPropagation();
      var p0 = state.currentPiece;
      if (!p0) return;
      if (act === 'like') { p0._liked = true; p0._hated = false; learnFeedback(p0, 1); }
      else { p0._hated = true; p0._liked = false; learnFeedback(p0, -1); }
      var lk = nowTitle.querySelector('.nt-like'), ht = nowTitle.querySelector('.nt-hate');
      if (lk) lk.classList.toggle('on', !!p0._liked);
      if (ht) ht.classList.toggle('on', !!p0._hated);
      toast(act === 'like' ? '👍 记住了' : '👎 下次少出这种', 1500);
      renderLearnBar();
      return;
    }
    if (!learnBar || learnBar.hidden) return;
    learnBar.classList.add('act');
    placeLearnBar();
    clearTimeout(learnBar._t);
    learnBar._t = setTimeout(function () { learnBar.classList.remove('act'); }, 4200);
  });
  window.addEventListener('resize', placeLearnBar);
  function renderLearnBar() {
    if (!learnBar) return;
    var tip;
    if (learn.n < 2) tip = '点 👍 / 👎 教我';
    else if (learn.streak >= 2) tip = '连踩 ' + learn.streak + ' · 换风格中';
    else tip = '已学 ' + learn.n + ' 首 · 👍' + learn.likes + ' 👎' + learn.dislikes;
    if (learnInfo) learnInfo.textContent = tip;
    var liked = state.currentPiece && state.currentPiece._liked;
    var hated = state.currentPiece && state.currentPiece._hated;
    var lb = $('learnLike'), hb = $('learnHate');
    if (lb) lb.classList.toggle('on', !!liked);
    if (hb) hb.classList.toggle('on', !!hated);
  }
  function showNowTitle(piece) {
    if (!nowTitle) return;
    var liked0 = piece._liked, hated0 = piece._hated;
    nowTitle.innerHTML = '♪ <b>' + esc(piece.name) + '</b> · ' + styleById(piece.styleId).name
      + '<span class="nt-act"><span class="nt-like' + (liked0 ? ' on' : '') + '" data-act="like">👍</span>'
      + '<span class="nt-hate' + (hated0 ? ' on' : '') + '" data-act="hate">👎</span></span>';
    nowTitle.hidden = false;
    placeTitle();
    if (learnBar) {
    learnBar.hidden = true;
      renderLearnBar();
      /* 浮动点赞条默认不出现：只在点开曲名菜单时才有 👍/👎，避免遮挡画面 */
    }
  }
  function hideNowTitle() { if (nowTitle) nowTitle.hidden = true; if (learnBar) learnBar.hidden = true; hideTitleMenu(); }
  (function bindLearnUI() {
    var lb = $('learnLike'), hb = $('learnHate');
    if (lb) lb.addEventListener('click', function () {
      var p = state.currentPiece;
      if (!p) return;
      p._liked = true; p._hated = false;
      learnFeedback(p, 1);
      toast('👍 记住了：这类更接近你想要的', 1800);
    });
    if (hb) hb.addEventListener('click', function () {
      var p = state.currentPiece;
      if (!p) return;
      p._hated = true; p._liked = false;
      learnFeedback(p, -1);
      toast('👎 记住了：下次少出这种', 1800);
    });
  })();


  /* ============ 盲听 A/B：两段不给名字，选更对味的，用于偏好学习 ============ */
  var AB_KEY = 'cz_ab_v1', AB_SECS = 14;
  var abData = [];
  try { var rawAB = JSON.parse(localStorage.getItem(AB_KEY) || '[]'); if (Array.isArray(rawAB)) abData = rawAB; } catch (e4) {}
  var AB_MODE_KEY = 'cz_ab_mode';
  var ab = { a: null, b: null, playing: null, timer: 0, watch: 0, revealed: false, gen: 0, mode: 'style' };
  try { var _abm = localStorage.getItem(AB_MODE_KEY); if (_abm === 'detail' || _abm === 'style') ab.mode = _abm; } catch (e0) {}
  function abSave() { try { localStorage.setItem(AB_KEY, JSON.stringify(abData.slice(0, 500))); } catch (e) {} }
  function abInstList(pc) {
    var cand = [pc.instrument];
    if ((pc.chords || []).length) cand.push(pc.chordInst);
    if ((pc.arp || []).some(function (x) { return !x.perc; })) cand.push(pc.arpInst);
    if ((pc.sparkles || []).length) cand.push(pc.sparkInst);
    if ((pc.arp || []).some(function (x) { return !!x.perc; })) cand.push(pc.percInst);
    if ((pc.counter || []).length) cand.push(pc.counterInst);
    var out = [];
    cand.forEach(function (x) { if (x && out.indexOf(x) < 0) out.push(x); });
    return out;
  }
  function abDesc(pc) {
    if (!pc) return '';
    var st = styleById(pc.styleId);
    var ins = '';
    try { ins = instName(pc.instrument) + (pc.idiom ? '·' + pc.idiom : ''); } catch (e) { ins = pc.instrument || ''; }
    return (st ? st.icon + ' ' + st.name : pc.styleId) + ' · ' + ins + ' · ' + abInstList(pc).length + ' 件 · ' + pc.bpm + ' BPM';
  }
  function abStatsLine() {
    if (!abData.length) return '还没有数据：评几组就能开始学习';
    var aw = 0, bw = 0, tie = 0, ensSum = 0, win = {};
    abData.forEach(function (r) {
      ensSum += (r.a.insts || 0) + (r.b.insts || 0);
      if (r.pick === 'a') { aw++; win[r.a.style] = (win[r.a.style] || 0) + 1; }
      else if (r.pick === 'b') { bw++; win[r.b.style] = (win[r.b.style] || 0) + 1; }
      else tie++;
    });
    var top = '', best = 0;
    Object.keys(win).forEach(function (k) { if (win[k] > best) { best = win[k]; top = k; } });
    return '已评 ' + abData.length + ' 组 · A 胜 ' + aw + ' / B 胜 ' + bw + ' / 平 ' + tie +
      ' · 平均 ' + (ensSum / (abData.length * 2)).toFixed(1) + ' 件乐器' +
      (top ? ' · 最常赢：' + scoreStyleName(top) : '');
  }
  function scoreStyleName(id) { var st = styleById(id); return st ? st.name : id; }
  /* 从已评数据里读"口味画像"：风格胜率、偏好件数、打击倾向，以及还差多少数据 */
  function abTasteLine() {
    var dec = abData.filter(function (x) { return x.pick === 'a' || x.pick === 'b'; });
    if (dec.length < 6) return '口味画像：再评 ' + Math.max(0, 6 - dec.length) + ' 组就能看出来了';
    var styleN = {}, styleW = {}, instN = {}, instW = {};
    var percSum = 0;
    dec.forEach(function (x) {
      var win = x.pick === 'a' ? x.a : x.b;
      var lose = x.pick === 'a' ? x.b : x.a;
      styleN[x.a.style] = (styleN[x.a.style] || 0) + 1;
      styleN[x.b.style] = (styleN[x.b.style] || 0) + 1;
      styleW[win.style] = (styleW[win.style] || 0) + 1;
      instN[x.a.insts] = (instN[x.a.insts] || 0) + 1;
      instN[x.b.insts] = (instN[x.b.insts] || 0) + 1;
      instW[win.insts] = (instW[win.insts] || 0) + 1;
      var fa = win.feat || [], fb = lose.feat || [];
      percSum += (fa[9] || 0) - (fb[9] || 0);
    });
    var rank = Object.keys(styleN).map(function (k) {
      return { k: k, r: ((styleW[k] || 0) + 1.2) / (styleN[k] + 2.4) };
    }).sort(function (p1, p2) { return p2.r - p1.r; });
    var top = rank.slice(0, 2).map(function (o) { return scoreStyleName(o.k) + ' ' + Math.round((styleW[o.k] || 0) / styleN[o.k] * 100) + '%'; });
    var bestInst = 0, bestR = -1;
    Object.keys(instN).forEach(function (k) {
      var r = ((instW[k] || 0) + 1) / (instN[k] + 2);
      if (r > bestR) { bestR = r; bestInst = +k; }
    });
    var percAvg = percSum / dec.length;
    var percTip = percAvg > 0.04 ? '打击偏多' : (percAvg < -0.04 ? '打击偏少' : '打击中性');
    var need = Math.max(0, 300 - dec.length);
    return '口味画像：常赢 ' + top.join(' / ') + ' · 偏好 ' + bestInst + ' 件 · ' + percTip +
      (need > 0 ? ' · 再评 ' + need + ' 组（有效对比）适合训偏好模型' : ' · 数据量已达训练线');
  }
  function abUpdate() {
    var c = document.getElementById('abCount');
    if (c) c.textContent = abData.length + ' 组';
    var tip = document.getElementById('abTip');
    if (tip && ab.playing) {
      tip.innerHTML = '<b>' + (ab.playing === 'a' ? 'A' : 'B') + ' 播放中…</b>（约 ' + AB_SECS + ' 秒，可点 ■ 停）';
      var box = document.getElementById('abStats'); if (box) box.innerHTML = abStatsLine() + '<br>' + abTasteLine();
      var pa0 = document.getElementById('abPlayA'), pb0 = document.getElementById('abPlayB');
      if (pa0) pa0.classList.toggle('on', ab.playing === 'a');
      if (pb0) pb0.classList.toggle('on', ab.playing === 'b');
      return;
    }
    if (tip) tip.innerHTML = ab.revealed
      ? '<b>A</b>：' + abDesc(ab.a) + '<br><b>B</b>：' + abDesc(ab.b)
      : '两组随机生成的音乐，风格 / 配器都不同。先听 A 再听 B，选更对味的那个；名字先不告诉你。';
    var pa = document.getElementById('abPlayA'), pb = document.getElementById('abPlayB');
    if (pa) pa.classList.toggle('on', ab.playing === 'a');
    if (pb) pb.classList.toggle('on', ab.playing === 'b');
    var st = document.getElementById('abStats');
    if (st) st.innerHTML = abStatsLine() + '<br>' + abTasteLine();
    var next = document.getElementById('abNext');
    if (next) next.textContent = ab.revealed ? '↻ 下一组' : '↻ 换一组';
  }
  function abStop() {
    clearTimeout(ab.timer); ab.timer = 0; clearTimeout(ab.watch); ab.watch = 0; ab.playing = null;
    try { stopSeq(); } catch (e) {}
    abUpdate();
  }
  function abPlay(which) {
    var pc = which === 'a' ? ab.a : ab.b;
    if (!pc) return;
    try { Audio.ensure(); } catch (e) {}
    try { playPiece(pc); } catch (e2) { toast('播放失败：' + e2.message, 2400); return; }
    try { hideNowTitle(); } catch (e3) {}
    /* 跳过前奏（前 4 小节）：A/B 里直接听主题，不会"哼一下就没了" */
    try {
      var spb2 = 60 / (pc.bpm || 90), skipBeats = Math.min(16, (pc.bars || 16) * 2);
      if (player.events && player.events.length) {
        var si3 = 0;
        while (si3 < player.events.length && player.events[si3].t < skipBeats) si3++;
        player.idx = si3;
        player.loopStart = Audio.now() - skipBeats * spb2;
        if (player.bus) player.bus.gain.value = (pc.gain || 1) * 1.0;
      }
    } catch (e4) {}
    ab.playing = which;
    var before = schedCount;
    clearTimeout(ab.timer);
    ab.timer = setTimeout(function () { abStop(); }, AB_SECS * 1000);
    clearTimeout(ab.watch);
    ab.watch = setTimeout(function () {
      if (ab.playing !== which) return;
      if (schedCount === before) {
        try { toast('没发出声音：请把媒体音量调大，或先点一下画面再试', 3200); } catch (e) {}
        abStop();
      }
    }, 1400);
    abUpdate();
  }
  function abNew() {
    abStop();
    ab.revealed = false;
    var styles = ['aurora', 'night', 'neon', 'pulse', 'grow'];
    var sa = styles[Math.floor(Math.random() * styles.length)];
    if (ab.mode === 'detail') {
      /* 细节对比：同一个风格、同一件主奏乐器，只比旋律与编排 */
      ab.a = composePiece({ styleId: sa, seed: (Math.random() * 4294967295) >>> 0 });
      for (var di = 0; di < 5; di++) {
        ab.b = composePiece({ styleId: sa, instrument: ab.a.instrument, seed: (Math.random() * 4294967295) >>> 0 });
        var kb = ab.b.motifKeys || [], ka = ab.a.motifKeys || [];
        var sh = kb.filter(function (k) { return ka.indexOf(k) >= 0; }).length;
        if (sh === 0 && (ab.b.melody || []).length >= 100) break;
      }
      abUpdate();
      return;
    }
    /* 出好分的题：一定换风格、音阶不同、速度差开、动机不重合 */
    var sb = styles[Math.floor(Math.random() * (styles.length - 1))];
    if (sb === sa) sb = styles[(styles.indexOf(sa) + 1) % styles.length];
    ab.a = composePiece({ styleId: sa, seed: (Math.random() * 4294967295) >>> 0 });
    var keysA = ab.a.motifKeys || [];
    for (var gi = 0; gi < 4 && (ab.a.melody || []).length < 100; gi++) ab.a = composePiece({ styleId: sa, seed: (Math.random() * 4294967295) >>> 0 });
    for (var gj = 0; gj < 6; gj++) {
      ab.b = composePiece({ styleId: sb, seed: (Math.random() * 4294967295) >>> 0 });
      var keysB = ab.b.motifKeys || [];
      var shared = keysB.filter(function (k) { return keysA.indexOf(k) >= 0; }).length;
      var scaleDiff = ab.a.scaleName !== ab.b.scaleName;
      var tempoDiff = Math.abs((ab.a.bpm || 0) - (ab.b.bpm || 0)) >= 10;
      if (shared === 0 && (scaleDiff || tempoDiff) && (ab.b.melody || []).length >= 100) break;
    }
    abUpdate();
  }
  function abLearn(w, l, tie) {
    if (!w || !l) return;
    var fw = featuresOf(w), fl = featuresOf(l), d = [];
    for (var i = 0; i < LEARN_DIM; i++) d.push(fw[i] - fl[i]);
    var pred = learnPred(d), target = tie ? 0.5 : 1, lr = 0.14;
    for (var j = 0; j < LEARN_DIM; j++) {
      learn.w[j] += lr * (target - pred) * d[j];
      learn.w[j] *= 0.9992;
      if (learn.w[j] > 2.5) learn.w[j] = 2.5;
      if (learn.w[j] < -2.5) learn.w[j] = -2.5;
    }
    if (!tie) {
      var sp = learn.stylePref[w.styleId] || (learn.stylePref[w.styleId] = { like: 0, dislike: 0 });
      sp.like++;
      /* 盲听比的是配器/风格差异，动机只做很轻的加减，避免旋律越学越单一 */
      var kw = w.motifKeys || [], kl = l.motifKeys || [];
      for (var a1 = 0; a1 < kw.length; a1++) learn.motif[kw[a1]] = Math.min(1.2, (learn.motif[kw[a1]] || 0) + 0.08);
      for (var a2 = 0; a2 < kl.length; a2++) learn.motif[kl[a2]] = Math.max(-1.2, (learn.motif[kl[a2]] || 0) - 0.04);
    }
    /* 每轮都让动机权重轻微回中，防止少数动机垄断 */
    for (var mk5 in learn.motif) {
      learn.motif[mk5] *= 0.994;
      if (Math.abs(learn.motif[mk5]) < 0.02) delete learn.motif[mk5];
    }
    learn.n++;
    saveLearn();
    try { renderLearnBar(); } catch (e) {}
  }
  function abPick(choice) {
    if (!ab.a || !ab.b || ab.revealed) return;
    abStop();
    if (choice === 'a') abLearn(ab.a, ab.b, false);
    else if (choice === 'b') abLearn(ab.b, ab.a, false);
    else abLearn(ab.a, ab.b, true);
    var rec = {
      t: Date.now(), g: 3, mode: ab.mode, pick: choice,
      a: { style: ab.a.styleId, bpm: ab.a.bpm, insts: abInstList(ab.a).length, motifs: ab.a.motifKeys || [], feat: featuresOf(ab.a) },
      b: { style: ab.b.styleId, bpm: ab.b.bpm, insts: abInstList(ab.b).length, motifs: ab.b.motifKeys || [], feat: featuresOf(ab.b) }
    };
    abData.unshift(rec);
    if (abData.length > 500) abData.length = 500;
    abSave();
    var keep = document.getElementById('abKeep');
    if (keep && keep.checked) {
      var win = choice === 'a' ? ab.a : (choice === 'b' ? ab.b : null);
      if (win) { try { saveLibraryPiece(win); toast('⭐ 已存进曲库：' + win.name, 1800); } catch (e) {} }
    }
    ab.revealed = true;
    abUpdate();
    if (!(keep && keep.checked)) toast(choice === 'tie' ? '已记录：差不多' : '已记录：' + (choice === 'a' ? 'A' : 'B') + ' 更好', 1600);
  }
  window.__abOpen = function () {
    var p = document.getElementById('abPanel');
    if (!p) return;
    p.hidden = false; p.classList.add('on');
    if (!ab.a || !ab.b) abNew(); else abUpdate();
  };
  (function bindAB() {
    var p = document.getElementById('abPanel');
    if (!p) return;
    var close = document.getElementById('abClose'); if (close) close.addEventListener('click', function () { abStop(); p.hidden = true; p.classList.remove('on'); });
    var pa = document.getElementById('abPlayA'); if (pa) pa.addEventListener('click', function () { abPlay('a'); });
    var pb = document.getElementById('abPlayB'); if (pb) pb.addEventListener('click', function () { abPlay('b'); });
    var st = document.getElementById('abStopBtn'); if (st) st.addEventListener('click', abStop);
    var qa = document.getElementById('abPickA'); if (qa) qa.addEventListener('click', function () { abPick('a'); });
    var qt = document.getElementById('abPickTie'); if (qt) qt.addEventListener('click', function () { abPick('tie'); });
    var qb = document.getElementById('abPickB'); if (qb) qb.addEventListener('click', function () { abPick('b'); });
    var nx = document.getElementById('abNext'); if (nx) nx.addEventListener('click', abNew);
    var modeBtn = document.getElementById('abMode');
    function syncModeBtn() {
      if (!modeBtn) return;
      modeBtn.textContent = ab.mode === 'detail' ? '🎼 对比：细节（同风格同乐器）' : '🎼 对比：风格（不同风格）';
    }
    syncModeBtn();
    if (modeBtn) modeBtn.addEventListener('click', function () {
      ab.mode = ab.mode === 'detail' ? 'style' : 'detail';
      try { localStorage.setItem(AB_MODE_KEY, ab.mode); } catch (e) {}
      syncModeBtn();
      toast(ab.mode === 'detail' ? '细节对比：同风格、同乐器，比较旋律编排' : '风格对比：两首不同风格', 2200);
      abNew();
    });
    var archBtn = document.getElementById('abArchive');
    if (archBtn) archBtn.addEventListener('click', function () {
      if (!abData.length) { toast('没有可归档的数据', 1600); return; }
      try {
        var old = JSON.parse(localStorage.getItem('cz_ab_archive') || '[]');
        if (!Array.isArray(old)) old = [];
        old = old.concat(abData).slice(-3000);
        localStorage.setItem('cz_ab_archive', JSON.stringify(old));
        localStorage.setItem('cz_ab_v1', '[]');
      } catch (e) {}
      var n = abData.length;
      abData = [];
      abUpdate();
      toast('🗂 已归档 ' + n + ' 组旧数据，盲听重新开始', 2600);
    });
    var ex = document.getElementById('abExport'); if (ex) ex.addEventListener('click', function () {
      try {
        var d = new Date(), pad = function (n) { return n < 10 ? '0' + n : '' + n; };
        var nm = '盲听偏好-' + (d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.json';
        downloadFile(nm, new Blob([JSON.stringify({ rounds: abData, learn: learn }, null, 1)], { type: 'application/json' }));
        toast('⤓ 已导出 ' + abData.length + ' 组偏好数据', 2200);
      } catch (e) { toast('导出失败：' + e.message, 2600); }
    });
    var rs = document.getElementById('abReset'); if (rs) rs.addEventListener('click', function () {
      abData = []; abSave(); abUpdate(); toast('已清空盲听记录', 1800);
    });
    p.addEventListener('click', function (e) { if (e.target === p) { abStop(); p.hidden = true; p.classList.remove('on'); } });
  })();

  /* ---------- 歌名浮窗菜单 ---------- */
  var titleMenu = $('titleMenu');
  function hideTitleMenu() {
    if (titleMenu) { titleMenu.hidden = true; titleMenu.innerHTML = ''; }
  }
  function libraryItemForCurrent() {
    var p = state.currentPiece;
    if (!p || !p.id) return null;
    for (var i = 0; i < library.length; i++) if (library[i].id === p.id) return library[i];
    return null;
  }
  function snapshotCurrent() {
    if (!state.currentPiece) return null;
    var sid = state.currentPiece.styleId || 'aurora';
    var sp = ORIG_STYLE_PARAMS[sid] || ORIG_STYLE_PARAMS.aurora;
    return composeOriginalPiece({
      seed: ((Date.now() * 2654435761) >>> 0),
      styleId: sid,
      bpm: state.currentPiece.bpm || sp.bpm,
      name: pickName(sid),
      instrument: state.instrument || sp.inst
    });
  }
  function saveCurrentToLibrary() {
    var item = libraryItemForCurrent();
    if (item) return item;
    var p = snapshotCurrent();
    if (!p) return null;
    saveLibraryPiece(p);
    if (state.currentPiece && !state.currentPiece.id) state.currentPiece.id = p.id;
    for (var i = 0; i < library.length; i++) if (library[i].id === p.id) return library[i];
    return null;
  }
  /* 透明度：曲名 / 菜单，默认 50% */
  var titleOpacity = 0.5, menuOpacity = 0.5;
  try {
    var tv = localStorage.getItem('cz_title_op'); if (tv !== null) titleOpacity = Math.max(0.15, Math.min(1, parseFloat(tv)));
    var mv = localStorage.getItem('cz_menu_op'); if (mv !== null) menuOpacity = Math.max(0.15, Math.min(1, parseFloat(mv)));
  } catch (e) {}
  function applyOpacity() {
    document.documentElement.style.setProperty('--title-op', titleOpacity);
    document.documentElement.style.setProperty('--menu-op', menuOpacity);
  }
  applyOpacity();

  /* 菜单拖动 */
  var menuDrag = null;
  function bindMenuDrag() {
    if (!titleMenu) return;
    titleMenu.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button,input,select,label')) return;
      var r = titleMenu.getBoundingClientRect();
      menuDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      titleMenu.style.transition = 'none';
      try { titleMenu.setPointerCapture(e.pointerId); } catch (err) {}
    });
    titleMenu.addEventListener('pointermove', function (e) {
      if (!menuDrag) return;
      e.preventDefault();
      var x = Math.max(6, Math.min(window.innerWidth - 60, e.clientX - menuDrag.dx));
      var y = Math.max(6, Math.min(window.innerHeight - 60, e.clientY - menuDrag.dy));
      titleMenu.style.left = x + 'px';
      titleMenu.style.top = y + 'px';
    });
    titleMenu.addEventListener('pointerup', function () {
      if (!menuDrag) return;
      menuDrag = null;
      titleMenu.style.transition = '';
      try {
        localStorage.setItem('cz_menu_pos', JSON.stringify({
          left: parseFloat(titleMenu.style.left) || 0,
          top: parseFloat(titleMenu.style.top) || 0
        }));
      } catch (e) {}
    });
  }

  function toggleTitleMenu() {
    if (!titleMenu || !nowTitle || nowTitle.hidden) return;
    if (!titleMenu.hidden) { hideTitleMenu(); return; }
    var r = nowTitle.getBoundingClientRect();
    titleMenu.innerHTML = '';
    titleMenu.hidden = false;

    function addBtn(label, fn, cls) {
      var b = document.createElement('button');
      b.className = 'tm-btn' + (cls ? ' ' + cls : '');
      b.textContent = label;
      b.addEventListener('click', function (e) { e.stopPropagation(); fn(); });
      return b;
    }

    /* 右上角固定：精选 / 回收站 */
    var topRow = document.createElement('div');
    topRow.className = 'tm-top';
    topRow.appendChild(addBtn('⭐ 精选', function () { hideTitleMenu(); libFilter = 'preset'; closeSheet(); openLibrary(); }));
    topRow.appendChild(addBtn('🗑 回收站', function () { hideTitleMenu(); libFilter = 'trash'; closeSheet(); openLibrary(); }));
    titleMenu.appendChild(topRow);

    /* 曲库（冥想曲只是同一个曲库的筛选） */
    var libGrid = document.createElement('div');
    libGrid.className = 'tm-grid';
    libGrid.appendChild(addBtn('📚 曲库', function () { hideTitleMenu(); closeSheet(); libFilter = 'all'; openLibrary(); }));
    libGrid.appendChild(addBtn('🧘 冥想曲', function () { hideTitleMenu(); closeSheet(); libFilter = 'med'; openLibrary(); }));
    titleMenu.appendChild(libGrid);

    /* 保存 / 创作 */
    var opRow = document.createElement('div');
    opRow.className = 'tm-row';
    opRow.appendChild(addBtn('💾 保存', function () {
      var item = saveCurrentToLibrary();
      toast(item ? ('💾 已保存「' + esc(item.name) + '」') : '保存失败', 2200);
      hideTitleMenu();
    }));
    opRow.appendChild(addBtn('🎛 创作', function () { hideTitleMenu(); openSheet(); sheetGo('create'); }));
    var instOpen = false;
    var instRow = document.createElement('div');
    instRow.className = 'tm-row tm-inst';
    instRow.hidden = true;
    var instBtn = addBtn('🎹 乐器 ▾', function () {
      instOpen = !instOpen;
      instRow.hidden = !instOpen;
      instBtn.textContent = instOpen ? '🎹 收起 ▴' : '🎹 乐器 ▾';
    });
    opRow.appendChild(instBtn);
    titleMenu.appendChild(opRow);

    INSTRUMENTS.forEach(function (ins) {
      var b = document.createElement('button');
      b.className = 'tm-chip' + (state.instrument === ins.id ? ' on' : '');
      b.textContent = ins.name;
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        state.instrument = ins.id;
        if (typeof orig !== 'undefined' && orig.on) orig.inst = ins.id;
        toast('🎹 已换成 ' + ins.name, 1800);
        hideTitleMenu();
      });
      instRow.appendChild(b);
    });
    titleMenu.appendChild(instRow);

    /* 透明度滑块 */
    var opBox = document.createElement('div');
    opBox.className = 'tm-op';
    function opSlider(label, val, onInput) {
      var wrap = document.createElement('label');
      wrap.appendChild(document.createTextNode(label));
      var inp = document.createElement('input');
      inp.type = 'range'; inp.min = 15; inp.max = 100; inp.value = Math.round(val * 100);
      var num = document.createElement('b'); num.textContent = Math.round(val * 100) + '%';
      inp.addEventListener('input', function () {
        var v = parseFloat(inp.value) / 100;
        num.textContent = Math.round(v * 100) + '%';
        onInput(v);
      });
      wrap.appendChild(inp); wrap.appendChild(num);
      return wrap;
    }
    opBox.appendChild(opSlider('曲名透明度', titleOpacity, function (v) {
      titleOpacity = v; applyOpacity();
      try { localStorage.setItem('cz_title_op', String(v)); } catch (e) {}
    }));
    opBox.appendChild(opSlider('菜单透明度', menuOpacity, function (v) {
      menuOpacity = v; applyOpacity();
      try { localStorage.setItem('cz_menu_op', String(v)); } catch (e) {}
    }));
    titleMenu.appendChild(opBox);

    /* 位置：优先用上次拖动位置，否则贴在曲名下方并自动收进屏幕 */
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem('cz_menu_pos') || 'null'); } catch (e) {}
    var mw = Math.min(window.innerWidth - 16, 320 + 24);
    var left = saved ? saved.left : Math.max(8, Math.min(window.innerWidth - mw - 8, r.left));
    var top = saved ? saved.top : Math.min(window.innerHeight - 180, r.bottom + 10);
    titleMenu.style.left = left + 'px';
    titleMenu.style.top = top + 'px';
    bindMenuDrag();
  }

  document.addEventListener('pointerdown', function (e) {
    if (titleMenu && !titleMenu.hidden && e.target !== nowTitle && !titleMenu.contains(e.target)) hideTitleMenu();
  }, true);
  (function titleDrag() {
    if (!nowTitle) return;
    var drag = null, moved = false;
    nowTitle.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var r = nowTitle.getBoundingClientRect();
      drag = { dx: e.clientX - (r.left + r.width / 2), dy: e.clientY - (r.top + r.height / 2), x0: e.clientX, y0: e.clientY };
      moved = false;
      try { nowTitle.setPointerCapture(e.pointerId); } catch (err) {}
    });
    nowTitle.addEventListener('pointermove', function (e) {
      if (!drag) return;
      if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) > 6) moved = true;
      var x = clamp(e.clientX - drag.dx, 60, window.innerWidth - 60);
      var y = clamp(e.clientY - drag.dy, 40, window.innerHeight - 140);
      nowTitle.style.left = x + 'px';
      nowTitle.style.top = y + 'px';
      nowTitle.style.transform = 'translate(-50%,-50%)';
      titlePos = { left: x, top: y };
      placeLearnBar();
    });
    nowTitle.addEventListener('pointerup', function () {
      if (!drag) return;
      var isTap = !moved;
      drag = null;
      try { localStorage.setItem('cz_title_pos', JSON.stringify(titlePos)); } catch (err) {}
      if (isTap) { toggleTitleMenu(); }
    });
  })();

  /* ---------- 曲库 ---------- */
  var LIB_KEY = 'cz_lib_v1';
  var library = [];
  function esc(t) {
    return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function loadLibrary() {
    try { library = JSON.parse(localStorage.getItem(LIB_KEY) || '[]') || []; } catch (e) { library = []; }
    if (!Array.isArray(library)) library = [];
  }
  function saveLibrary() {
    try { localStorage.setItem(LIB_KEY, JSON.stringify(library.slice(0, 60))); } catch (e) {}
  }
  var TRASH_KEY = 'cz_trash_v1';
  var trash = [];
  function loadTrash() {
    try { trash = JSON.parse(localStorage.getItem(TRASH_KEY) || '[]') || []; } catch (e) { trash = []; }
    if (!Array.isArray(trash)) trash = [];
  }
  function saveTrash() {
    try { localStorage.setItem(TRASH_KEY, JSON.stringify(trash.slice(0, 100))); } catch (e) {}
  }
  function trashPiece(it) {
    var copy = {
      id: it.id, name: it.name, styleId: it.styleId, bpm: it.bpm, root: it.root,
      scaleName: it.scaleName, instrument: it.instrument, seed: it.seed, created: it.created,
      bars: it.bars, preset: !!it.preset, engine: it.engine || '', motifNames: it.motifNames || [], motifKeys: it.motifKeys || [], deletedAt: Date.now()
    };
    trash.unshift(copy);
    trash = trash.slice(0, 100);
    saveTrash();
  }
  function saveLibraryPiece(piece) {
    for (var i = 0; i < library.length; i++) if (library[i].id === piece.id) return;
    library.unshift({
      id: piece.id, name: piece.name, styleId: piece.styleId, bpm: piece.bpm,
      root: piece.root, scaleName: piece.scaleName, instrument: piece.instrument,
      seed: piece.seed, created: piece.created, bars: piece.bars, engine: piece.engine || '', searched: !!piece.searched,
      cat: instCat(piece.instrument), idiom: piece.idiom || '', motifNames: piece.motifNames || [], motifKeys: piece.motifKeys || [],
      tuning: piece.tuning || (piece.medFreq ? '' : 'A4=432Hz'), tag: piece.tag || (piece.medFreq ? '冥想' : ''),
      /* 把"听到的那一版"整首存下来：播放/导出不再重新算，算法改动也不会让旧曲变样 */
      data: {
        bpm: piece.bpm, root: piece.root, scaleName: piece.scaleName, styleId: piece.styleId,
        instrument: piece.instrument, chordInst: piece.chordInst, arpInst: piece.arpInst,
        counterInst: piece.counterInst, sparkInst: piece.sparkInst, percInst: piece.percInst,
        doubleInst: piece.doubleInst, legato: piece.legato, wet: piece.wet, mode: piece.mode,
        melody: piece.melody || [], chords: piece.chords || [], arp: piece.arp || [],
        counter: piece.counter || [], sparkles: piece.sparkles || [], drums: piece.drums || [],
        bassline: piece.bassline || [], motifNames: piece.motifNames || [], motifKeys: piece.motifKeys || []
      }
    });
    library = library.slice(0, 60);
    saveLibrary();
    renderLibrary();
  }
  /* 旧版本内置的预设曲目：统一清掉，曲库只留用户自己生成的作品 */
  function seedPresets() {
    var removed = 0;
    for (var i = library.length - 1; i >= 0; i--) {
      var it = library[i];
      if (!it) continue;
      if (OLD_PRESET_SEEDS.indexOf(it.seed) >= 0) { library.splice(i, 1); removed++; }
    }
    if (removed) saveLibrary();
    try { localStorage.removeItem('cz_presets_v9'); localStorage.removeItem('cz_medpresets_v2'); } catch (e) {}
  }
  function pieceFromSaved(item) {
    if (item && item.data && (item.data.melody || []).length) {
      var d0 = item.data;
      return {
        id: item.id, name: item.name, styleId: d0.styleId || item.styleId, bpm: d0.bpm || item.bpm,
        root: d0.root || item.root, scaleName: d0.scaleName || item.scaleName,
        instrument: d0.instrument || item.instrument, chordInst: d0.chordInst,
        arpInst: d0.arpInst, counterInst: d0.counterInst, sparkInst: d0.sparkInst,
        percInst: d0.percInst, doubleInst: d0.doubleInst, legato: d0.legato, wet: d0.wet,
        mode: d0.mode, melody: d0.melody, chords: d0.chords, arp: d0.arp,
        counter: d0.counter, sparkles: d0.sparkles, drums: d0.drums, bassline: d0.bassline,
        motifNames: d0.motifNames || [], motifKeys: d0.motifKeys || [],
        created: item.created, tag: item.tag, tuning: item.tuning
      };
    }
    var pc;
    if (item.engine === 'original') pc = composeOriginalPiece(item); else pc = composePiece({ seed: item.seed, styleId: item.styleId, bpm: item.bpm, root: item.root, instrument: item.instrument, name: item.name, created: item.created, searched: item.searched !== false, motifKeys: item.motifKeys });
    if (item.medFreq) pc.medFreq = item.medFreq;
    if (item.medClass) pc.medClass = item.medClass;
    if (item.tag) pc.tag = item.tag;
    return pc;
    return composePiece({
      seed: item.seed, styleId: item.styleId, bpm: item.bpm,
      root: item.root, instrument: item.instrument, name: item.name, created: item.created
    });
  }

  var libFilter = 'all', libQuery = '', editingId = null;
  function fmtDate(ts) {
    var d = new Date(ts || Date.now());
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function renderLibFilters() {
    var box = $('libFilters');
    if (!box) return;
    box.innerHTML = '';
    var cats = INST_CATS.map(function (c) { return { id: 'cat:' + c.id, name: c.name, icon: c.icon }; });
    var all = [{ id: 'all', name: '全部', icon: '♪' }, { id: 'med', name: '冥想', icon: '🧘' }, { id: 'preset', name: '内置曲库', icon: '⭐' }]
      .concat(cats)
      .concat([{ id: 'trash', name: '回收站', icon: '🗑️' }])
      .concat(STYLES);
    all.forEach(function (st) {
      var b = document.createElement('button');
      b.className = 'lib-btn' + (libFilter === st.id ? ' primary' : '');
      b.textContent = (st.icon ? st.icon + ' ' : '') + st.name;
      b.addEventListener('click', function () { libFilter = st.id; renderLibrary(); });
      box.appendChild(b);
    });
  }
  function renderLibrary() {
    renderLibFilters();
    var list = $('libList');
    if (!list) return;
    var q = (libQuery || '').trim().toLowerCase();
    if (libFilter === 'preset') {
      list.innerHTML = '';
      var wrap = document.createElement('div');
      wrap.className = 'preset-wrap';
      list.appendChild(wrap);
      wrap.innerHTML = '<div class="lib-empty">正在解压内置曲库…</div>';
      window.__czPresets.load(function (arr) {
        wrap.innerHTML = '';
        var rnd = document.createElement('button');
        rnd.className = 'lib-btn primary';
        rnd.textContent = '🎲 随机播放一首（' + arr.length + ' 首）';
        rnd.style.margin = '8px 0';
        rnd.addEventListener('click', function () { window.__czPresets.random(); });
        wrap.appendChild(rnd);
        var cats = {}, order = [];
        for (var i = 0; i < arr.length; i++) {
          var c = arr[i].cat || '其他';
          if (!cats[c]) { cats[c] = []; order.push(c); }
          cats[c].push({ it: arr[i], i: i });
        }
        order.sort();
        order.forEach(function (c) {
          var det = document.createElement('details');
          det.className = 'preset-cat';
          var sum = document.createElement('summary');
          sum.textContent = c + '（' + cats[c].length + '）';
          det.appendChild(sum);
          cats[c].forEach(function (o) {
            var b = document.createElement('button');
            b.className = 'preset-item';
            b.textContent = o.it.n.split('/').pop().replace(/\.mid$/i, '');
            b.addEventListener('click', function () { window.__czPresets.playIdx(o.i); });
            det.appendChild(b);
          });
          wrap.appendChild(det);
        });
      });
      return;
    }
    if (libFilter === 'trash') {
      var tr = trash.filter(function (it) {
        if (!q) return true;
        return (it.name + ' ' + styleById(it.styleId).name).toLowerCase().indexOf(q) >= 0;
      });
      list.innerHTML = '';
      if (trash.length) {
        var clr = document.createElement('button');
        clr.className = 'lib-btn danger';
        clr.textContent = '清空回收站';
        clr.style.marginBottom = '6px';
        clr.addEventListener('click', function () {
          trash = [];
          saveTrash();
          renderLibrary();
          toast('回收站已清空', 2200);
        });
        list.appendChild(clr);
      }
      if (!tr.length) {
        list.innerHTML = '<div class="lib-empty">回收站是空的</div>';
        return;
      }
      tr.forEach(function (it) {
        var st = styleById(it.styleId);
        var row = document.createElement('div');
        row.className = 'lib-item';
        var t = document.createElement('div');
        t.className = 't';
        t.innerHTML = '<div class="nm">' + esc(it.name) + '</div>' +
          '<div class="meta">' + st.icon + ' ' + st.name + ' · ' + fmtDate(it.deletedAt) + ' 删除</div>';
        var restore = document.createElement('button');
        restore.className = 'lib-btn primary';
        restore.textContent = '↩';
        restore.title = '恢复';
        restore.addEventListener('click', function () {
          library.unshift(it);
          trash = trash.filter(function (x) { return x.id !== it.id; });
          saveLibrary();
          saveTrash();
          renderLibrary();
          toast('已恢复「' + esc(it.name) + '」', 2200);
        });
        var purge = document.createElement('button');
        purge.className = 'lib-btn danger';
        purge.textContent = '✕';
        purge.title = '彻底删除';
        purge.addEventListener('click', function () {
          trash = trash.filter(function (x) { return x.id !== it.id; });
          saveTrash();
          renderLibrary();
          toast('已彻底删除「' + esc(it.name) + '」', 2200);
        });
        row.appendChild(t);
        row.appendChild(restore);
        row.appendChild(purge);
        list.appendChild(row);
      });
      return;
    }
    var items = library.filter(function (it) {
      if (libFilter === 'med') return !!(it.medFreq || it.medClass);
      if (it.medFreq || it.medClass) return false;
      if (libFilter === 'preset') return !!it.preset;
      if (libFilter.indexOf('cat:') === 0) return instCat(it.instrument) === libFilter.slice(4);
      if (libFilter !== 'all' && it.styleId !== libFilter) return false;
      if (!q) return true;
      return (it.name + ' ' + styleById(it.styleId).name + ' ' + styleById(it.styleId).id).toLowerCase().indexOf(q) >= 0;
    });
    list.innerHTML = '';
    if (!items.length) {
      list.innerHTML = '<div class="lib-empty">还没有作品：点「🎲 换一首」或工作台 →「🎨 生成风格」生成第一首</div>';
      return;
    }
    items.forEach(function (it) {
      var st = styleById(it.styleId);
      var row = document.createElement('div');
      row.className = 'lib-item' + (it.preset ? ' preset' : '');
      var t = document.createElement('div');
      t.className = 't';
      t.innerHTML = '<div class="nm">' + (it.preset ? '⭐ ' : '') + esc(it.name) + '</div>' +
        '<div class="meta">' + instCatIcon(instCat(it.instrument)) + ' ' + instCatName(instCat(it.instrument)) + ' · ' + instName(it.instrument) + (it.idiom ? ' · ' + it.idiom : '') + ' · ' + st.icon + ' ' + st.name + ' · ' + it.bpm + ' BPM · ' + (it.medFreq ? ('疗愈 ' + it.medFreq + 'Hz') : 'A4=432Hz') + ' · ' + (it.tag === '冥想' ? '冥想 · ' : '') + (it.motifNames && it.motifNames.length ? ('灵感 ' + it.motifNames.join('×') + ' · ') : '') + fmtDate(it.created) + '</div>';
      var play = document.createElement('button');
      play.className = 'lib-btn primary';
      play.textContent = '▶';
      play.addEventListener('click', function () {
        state.currentPiece = pieceFromSaved(it);
        playPiece(state.currentPiece);
        toast('▶ 播放：<b>' + esc(it.name) + '</b>', 2500);
      });
      var edit = document.createElement('button');
      edit.className = 'lib-btn';
      edit.textContent = '✎';
      edit.addEventListener('click', function () { openEdit(it); });
      var star = document.createElement('button');
      star.className = 'lib-btn' + (it.preset ? ' primary' : '');
      star.textContent = it.preset ? '⭐' : '☆';
      star.title = '设为精选';
      star.addEventListener('click', function () {
        it.preset = !it.preset;
        saveLibrary();
        renderLibrary();
        toast(it.preset ? '⭐ 已加入精选' : '已取消精选', 1800);
      });
      var exp = document.createElement('button');
      exp.className = 'lib-btn';
      exp.textContent = '⤓';
      exp.title = '导出 MIDI';
      exp.addEventListener('click', function () { exportPieceMidi(it); });
      var del = document.createElement('button');
      del.className = 'lib-btn danger';
      del.textContent = '🗑';
      del.title = '移入回收站';
      del.addEventListener('click', function () {
        library = library.filter(function (x) { return x.id !== it.id; });
        saveLibrary();
        trashPiece(it);
        renderLibrary();
        if (state.currentPiece && state.currentPiece.id === it.id) { stopSeq(); state.currentPiece = null; }
        toast('已移入回收站「' + esc(it.name) + '」', 2400);
      });
      row.appendChild(t);
      row.appendChild(play);
      row.appendChild(edit);
      row.appendChild(star);
      row.appendChild(exp);
      row.appendChild(del);
      list.appendChild(row);
    });
  }
  function openEdit(item) {
    editingId = item.id;
    if ($('editName')) $('editName').value = item.name;
    var stSel = $('editStyle');
    if (stSel && !stSel.options.length) {
      STYLES.forEach(function (st) {
        var o = document.createElement('option');
        o.value = st.id; o.textContent = st.icon + ' ' + st.name;
        stSel.appendChild(o);
      });
    }
    if (stSel) stSel.value = item.styleId;
    var inSel = $('editInst');
    if (inSel && !inSel.options.length && typeof INSTRUMENTS !== 'undefined') {
      INSTRUMENTS.forEach(function (ins) {
        var o = document.createElement('option');
        o.value = ins.id; o.textContent = ins.name;
        inSel.appendChild(o);
      });
    }
    if (inSel) inSel.value = item.instrument;
    if ($('editBpm')) $('editBpm').value = item.bpm;
    if ($('libEdit')) $('libEdit').classList.add('on');
  }
  /* 曲库弹层可拖动：只从标题栏拖，指针捕获，松手即停 */
  (function bindPanelDrag() {
    ['lib'].forEach(function (pid) {
      var host = document.getElementById(pid);
      if (!host) return;
      var panel = host.querySelector('.lib-panel');
      if (!panel) return;
      var head = panel.querySelector('.lib-head') || panel;
      var drag = null;
      head.style.touchAction = 'none';
      head.style.cursor = 'grab';
      head.addEventListener('pointerdown', function (e) {
        if (e.target.closest('button,input,select')) return;
        var r = panel.getBoundingClientRect();
        drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, id: e.pointerId };
        try { head.setPointerCapture(e.pointerId); } catch (err) {}
        head.style.cursor = 'grabbing';
      });
      head.addEventListener('pointermove', function (e) {
        if (!drag || e.pointerId !== drag.id) return;
        e.preventDefault();
        var x = Math.max(4, Math.min(window.innerWidth - 80, e.clientX - drag.dx));
        var y = Math.max(4, Math.min(window.innerHeight - 60, e.clientY - drag.dy));
        host.style.alignItems = 'flex-start';
        host.style.justifyContent = 'flex-start';
        panel.style.position = 'fixed';
        panel.style.margin = '0';
        panel.style.left = x + 'px';
        panel.style.top = y + 'px';
      });
      function endDrag() {
        drag = null;
        head.style.cursor = 'grab';
      }
      head.addEventListener('pointerup', endDrag);
      head.addEventListener('pointercancel', endDrag);
      head.addEventListener('lostpointercapture', endDrag);
    });
  })();

  function openLibrary() {
    loadLibrary();
    loadTrash();
    renderLibrary();
    if ($('lib')) $('lib').classList.add('on');
  }
  function closeLibrary() {
    if ($('lib')) $('lib').classList.remove('on');
    if ($('libEdit')) $('libEdit').classList.remove('on');
    editingId = null;
  }
  if ($('libClose')) $('libClose').addEventListener('click', closeLibrary);
  if ($('libExport')) $('libExport').addEventListener('click', function () {
    try {
      if (typeof stopAllAudio === 'function') stopAllAudio();
    } catch (e) {}
    var payload = { time: new Date().toISOString(), count: library.length, pieces: library };
    downloadFile('曲库-' + library.length + '首-' + Date.now() + '.json', new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' }));
    toast('⤓ 已导出曲库（' + library.length + ' 首），保存到手机的 Download 里', 3000);
  });
  if ($('lib')) $('lib').addEventListener('click', function (e) { if (e.target === $('lib')) closeLibrary(); });
  if ($('libSearch')) $('libSearch').addEventListener('input', function () { libQuery = this.value; renderLibrary(); });
  if ($('editCancel')) $('editCancel').addEventListener('click', function () {
    editingId = null;
    if ($('libEdit')) $('libEdit').classList.remove('on');
  });
  if ($('editSave')) $('editSave').addEventListener('click', function () {
    var it = library.filter(function (x) { return x.id === editingId; })[0];
    if (!it) return;
    it.name = ($('editName') && $('editName').value.trim()) || it.name;
    if ($('editStyle')) it.styleId = $('editStyle').value;
    it.bpm = clamp(parseInt($('editBpm') && $('editBpm').value, 10) || it.bpm, 50, 180);
    if ($('editInst')) it.instrument = $('editInst').value;
    saveLibrary();
    renderLibrary();
    if ($('libEdit')) $('libEdit').classList.remove('on');
    editingId = null;
    if (state.currentPiece && state.currentPiece.id === it.id) {
      state.currentPiece = pieceFromSaved(it);
      if (player.on) playPiece(state.currentPiece);
      showNowTitle(state.currentPiece);
    }
    toast('已保存修改', 2200);
  });
  if ($('editDel')) $('editDel').addEventListener('click', function () {
    if (!editingId) return;
    var target = library.filter(function (x) { return x.id === editingId; })[0];
    library = library.filter(function (x) { return x.id !== editingId; });
    saveLibrary();
    if (target) trashPiece(target);
    renderLibrary();
    if ($('libEdit')) $('libEdit').classList.remove('on');
    if (state.currentPiece && state.currentPiece.id === editingId) { stopSeq(); state.currentPiece = null; }
    editingId = null;
    toast('已移入回收站', 2200);
  });

  /* ============================================================
   * 音频输入源：外音监听 / 本地音乐 / 天籁演算
   * ============================================================ */
  var micStream = null, analyser = null, audioData = null;
  var musicEl = null, musicNode = null, musicURL = null, musicSrc = null;
  var micBtn = $('micBtn'), autoBtn = $('autoBtn'), musicBtn = $('musicBtn');
  var musicFile = $('musicFile'), bpmTag = $('bpmTag');
  var sysBtn = $('sysBtn'), aiLine = $('aiLine');

  var audioTime = null, pitchBuf = null;
  function newAnalyser(c) {
    var an = c.createAnalyser();
    an.fftSize = 32768;                    /* 宽频：次声 ~1.5Hz 分辨率，上限到奈奎斯特 */
    an.smoothingTimeConstant = 0.5;
    audioTime = new Float32Array(an.fftSize);
    pitchBuf = new Float32Array(1024);
    return an;
  }

  function bandEnergy(arr, binHz, lo, hi) {
    var i0 = Math.max(1, Math.floor(lo / binHz));
    var i1 = Math.min(arr.length - 1, Math.ceil(hi / binHz));
    var sum = 0, n = 0, i;
    for (i = i0; i <= i1; i++) { sum += arr[i]; n++; }
    return n ? sum / n / 255 : 0;
  }

  /* ---------- 音高检测 / AI 声音识别 / 哼唱量化 ---------- */
  function detectPitch(buf, sr) {
    var n = buf.length, i, sum = 0;
    for (i = 0; i < n; i++) sum += buf[i];
    var mean = sum / n, energy = 0;
    for (i = 0; i < n; i++) energy += (buf[i] - mean) * (buf[i] - mean);
    if (energy < 1e-6) return { hz: 0, conf: 0 };
    var minLag = 2;                       /* 不设上限，一直到奈奎斯特 */
    var maxLag = Math.min(n - 2, Math.floor(sr / 12));   /* 下限也放开，低到 ~12Hz */
    var acf = new Float32Array(maxLag + 2);
    var best = 0, bestLag = 0, lag, c, e1, e2, a, b;
    for (lag = minLag; lag <= maxLag; lag++) {
      c = 0; e1 = 0; e2 = 0;
      for (i = 0; i + lag < n; i++) {
        a = buf[i] - mean; b = buf[i + lag] - mean;
        c += a * b; e1 += a * a; e2 += b * b;
      }
      var norm = c / (Math.sqrt(e1 * e2) + 1e-9);
      acf[lag] = norm;
      if (norm > best) { best = norm; bestLag = lag; }
    }
    if (!bestLag || best < 0.42) return { hz: 0, conf: best };
    /* 取第一个足够高的局部峰（= 最短周期 = 真实基频），避免锁到 2 倍/3 倍周期 */
    var pick = bestLag;
    for (lag = minLag + 1; lag < maxLag; lag++) {
      if (acf[lag] >= acf[lag - 1] && acf[lag] >= acf[lag + 1] && acf[lag] >= best * 0.88) { pick = lag; break; }
    }
    /* 抛物线插值：修正整数 lag 带来的高频误差 */
    var y0 = acf[pick - 1] || 0, y1 = acf[pick], y2 = acf[pick + 1] || 0;
    var den = y0 - 2 * y1 + y2;
    var frac = Math.abs(den) > 1e-9 ? 0.5 * (y0 - y2) / den : 0;
    if (frac > 0.5) frac = 0.5; if (frac < -0.5) frac = -0.5;
    var hz = sr / (pick + frac);
    /* 上下限都不设：检测到什么就是什么 */
    return { hz: hz, conf: best };
  }

  var NOTE_NAMES_FULL = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function freqToNoteName(hz) {
    if (!(hz > 0)) return '';
    var midi = Math.round(69 + 12 * Math.log2(hz / 432));
    return NOTE_NAMES_FULL[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  }

  function quantizePenta(midi) {
    var oct = Math.floor(midi / 12), pc = ((midi % 12) + 12) % 12;
    var cand = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21];
    var best = cand[0], bestD = 99;
    for (var i = 0; i < cand.length; i++) {
      var d = Math.abs(cand[i] - pc);
      if (d < bestD) { bestD = d; best = cand[i]; }
    }
    return oct * 12 + best;
  }

  function classifySound(f) {
    if (f.rms < 0.006) return { label: '静音', conf: 0.9 };
    if (f.rms < 0.02) return { label: '轻微环境声', conf: 0.62 };
    if (f.flatness > 0.5) return { label: '环境噪声', conf: 0.78 };
    var harmonic = f.pitchConf > 0.55;
    if (!harmonic && f.flux > 0.05 && f.bassRatio > 0.35) return { label: '鼓点 / 打击乐', conf: 0.72 };
    if (harmonic && f.pitchHz > 65 && f.pitchHz < 320 && f.zcr < 0.2 && f.centroid < 2500) {
      return { label: '人声', conf: 0.74 + Math.max(0, Math.min(0.2, f.pitchConf - 0.55)) };
    }
    if (harmonic && f.centroid < 4000) return { label: '音乐', conf: 0.7 + Math.max(0, Math.min(0.2, f.pitchConf - 0.55)) };
    return { label: '声音', conf: 0.6 };
  }

  function downloadFile(name, blob) {
    try {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { URL.revokeObjectURL(a.href); a.remove(); } catch (e) {} }, 2000);
    } catch (e) { toast('保存失败：' + e.message); }
  }

  /* 哼唱旋律 → MIDI */
  function midiBlobFor(tracks, bpm) {
    var tpb = 480;
    var secPerTick = 60 / (bpm || 120) / tpb;
    var tempo = Math.round(60000000 / (bpm || 120));
    var header = [0x4D, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, (tpb >> 8) & 255, tpb & 255];
    function vlq(v) {
      var out = [v & 0x7F];
      v >>= 7;
      while (v > 0) { out.unshift((v & 0x7F) | 0x80); v >>= 7; }
      return out;
    }
    var chunks = [];
    tracks.forEach(function (tr, ti) {
      var evs = [];
      if (ti === 0) evs.push({ tick: 0, data: [0xFF, 0x51, 0x03, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255] });
      if (tr.program != null) evs.push({ tick: 0, data: [0xC0 | (tr.channel || 0), tr.program] });
      (tr.notes || []).forEach(function (n) {
        var on = Math.max(0, Math.round(n.t / secPerTick));
        var off = Math.max(on + 10, Math.round((n.t + Math.max(0.05, n.dur || 0.25)) / secPerTick));
        evs.push({ tick: on, data: [0x90 | (tr.channel || 0), n.midi & 127, Math.max(1, Math.min(127, Math.round((n.vel || 0.8) * 110)))] });
        evs.push({ tick: off, data: [0x80 | (tr.channel || 0), n.midi & 127, 0] });
      });
      evs.sort(function (a, b) { return a.tick - b.tick; });
      var body = [], last = 0;
      evs.forEach(function (e) {
        body = body.concat(vlq(e.tick - last));
        last = e.tick;
        body = body.concat(e.data);
      });
      body = body.concat([0x00, 0xFF, 0x2F, 0x00]);
      chunks = chunks.concat([
        0x4D, 0x54, 0x72, 0x6B,
        (body.length >>> 24) & 255, (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255
      ], body);
    });
    return new Blob([new Uint8Array(header.concat(chunks))], { type: 'audio/midi' });
  }

  /* ===== 简谱：解析数字谱并用指定乐器演奏 ===== */
  var JP_KEY_OFFSET = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, '降B': 10 };
  function parseJianpu(text, tonicPc) {
    var notes = [], t = 0;
    var tokens = String(text || '')
      .replace(/[|｜]/g, ' ')
      .replace(/／/g, '/')
      .split(/\s+/)
      .filter(Boolean);
    var baseMidi = 60 + (tonicPc || 0);       /* 1 = 中央 C 所在八度 */
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (tk === '-') { t += 1; continue; }
      var m = tk.match(/^([#b]?)([0-7])([']*)(\/+)?$/);
      if (!m) {
        /* 支持 "1'2'" 这种连写 */
        var parts = tk.match(/[#b]?[0-7][']*\/+?/g);
        if (parts && parts.length > 1) { tokens.splice.apply(tokens, [i, 1].concat(parts)); i--; continue; }
        continue;
      }
      var acc = m[1], deg = +m[2], oct = m[3] || '', slashes = m[4] || '';
      var dur = 1;
      if (slashes === '/') dur = 0.5;
      else if (slashes === '//') dur = 0.25;
      if (deg === 0) { t += dur; continue; }
      var SCALE = [0, 2, 4, 5, 7, 9, 11];
      var midi = baseMidi + SCALE[deg - 1] + (acc === '#' ? 1 : acc === 'b' ? -1 : 0);
      midi += (oct.match(/'/g) || []).length * 12 - (oct.match(/,/g) || []).length * 12;
      notes.push({ t: t, midi: midi, dur: dur, vel: 0.78 });
      t += dur;
    }
    /* 自动补时值：按下一音间隔留一点重叠，末尾给 0.6 拍 */
    for (var j = 0; j < notes.length; j++) {
      var nx = notes[j + 1];
      var gap = nx ? (nx.t - notes[j].t) : 1;
      notes[j].dur = Math.max(0.12, Math.min(2.5, gap * 1.02));
    }
    return { notes: notes, beats: t };
  }
  var jpState = { playing: false, timer: 0, bus: null };
  function jpStop() {
    jpState.playing = false;
    clearInterval(jpState.timer);
    if (jpState.bus) { try { jpState.bus.disconnect(); } catch (e) {} jpState.bus = null; }
    stopAllAudio('seq');
  }
  function jpPlay() {
    var parsed = parseJianpu($('jpText').value, JP_KEY_OFFSET[$('jpKey').value] || 0);
    if (!parsed.notes.length) { toast('没读到音符：试试 1 2 3 5 | 6 5 3 -', 2600); return; }
    jpStop();
    Audio.ensure();
    var c = Audio.ctx();
    var bpm = +($('jpBpm').value || 96);
    var inst = $('jpInst').value || 'pipa';
    var beat = 60 / bpm;
    jpState.bus = Audio.bus();
    jpState.bus.gain.value = 1;
    jpState.playing = true;
    var t0 = c.currentTime + 0.14;
    parsed.notes.forEach(function (n) {
      Audio.note(n.midi, { when: t0 + n.t * beat, vel: n.vel, inst: inst, wet: 0.55, bus: jpState.bus, dur: n.dur * beat });
      visQueue.push({ t: t0 + n.t * beat, kind: 'note', midi: n.midi });
    });
    var total = parsed.beats * beat;
    $('jpInfo').textContent = '正在演奏：' + parsed.notes.length + ' 个音 · ' + bpm + ' BPM · 约 ' + Math.round(total) + ' 秒';
    jpState.timer = setTimeout(function () { $('jpInfo').textContent = '演奏结束。可导出 WAV 或改谱再放。'; jpState.playing = false; }, (total + 0.6) * 1000);
    toast('🎵 简谱演奏中（' + inst + '）', 2200);
  }
  function jpExportWav() {
    var parsed = parseJianpu($('jpText').value, JP_KEY_OFFSET[$('jpKey').value] || 0);
    if (!parsed.notes.length) { toast('没读到音符', 2200); return; }
    var bpm = +($('jpBpm').value || 96);
    var inst = $('jpInst').value || 'pipa';
    var piece = {
      bpm: bpm, instrument: inst, melody: parsed.notes, chords: [], arp: [], bassline: [],
      styleId: 'pipa', root: 60, wet: 0.55
    };
    $('jpInfo').textContent = '正在渲染 WAV…';
    window.__czRender.wav(piece, 120).then(function (r) {
      if (!r || r.error) { $('jpInfo').textContent = '渲染失败：' + (r && r.error); return; }
      var b64 = window.__czRender.toBase64(r.wav);
      var ba = atob(b64);
      var arr = new Uint8Array(ba.length);
      for (var i = 0; i < ba.length; i++) arr[i] = ba.charCodeAt(i);
      downloadFile('简谱演奏-' + inst + '.wav', new Blob([arr], { type: 'audio/wav' }));
      $('jpInfo').textContent = '已导出 WAV（' + Math.round(r.seconds) + ' 秒）';
      toast('💾 已导出简谱 WAV', 2600);
    });
  }
  function jpDemo() {
    $('jpText').value = "3 5 6 1' 2' - - - | 2' 1' 6 5 6 - - - | 5 6 1' 6 5 3 5 - | 3 2 1 - - - - |";
    $('jpInfo').textContent = '示例已填入：茉莉花风格短句，点播放试听';
  }
  (function bindJp() {
    var open = function () { var p2 = $('jpPanel'); if (p2) p2.hidden = false; };
    var close = function () { var p2 = $('jpPanel'); if (p2) p2.hidden = true; jpStop(); };
    if ($('jpClose')) $('jpClose').addEventListener('click', close);
    if ($('jpPlay')) $('jpPlay').addEventListener('click', jpPlay);
    if ($('jpStop')) $('jpStop').addEventListener('click', jpStop);
    if ($('jpWav')) $('jpWav').addEventListener('click', jpExportWav);
    if ($('jpDemo')) $('jpDemo').addEventListener('click', jpDemo);
    window.__jpOpen = open;
  })();

  /* ===== 离线渲染：把一曲合成成 WAV，便于试听与客观检查 ===== */
  function encodeWavFloat(buf, sr) {
    var n = buf.length, ch = 1;
    var bytes = new Int16Array(n);
    var data = buf.getChannelData(0);
    for (var i = 0; i < n; i++) {
      var v = Math.max(-1, Math.min(1, data[i]));
      bytes[i] = v < 0 ? v * 0x8000 : v * 0x7FFF;
    }
    var header = new ArrayBuffer(44);
    var dv = new DataView(header);
    function w(off, val) { dv.setUint32(off, val, true); }
    dv.setUint32(0, 0x46464952, true);        /* RIFF */
    w(4, 36 + bytes.length * 2);
    dv.setUint32(8, 0x45564157, true);        /* WAVE */
    dv.setUint32(12, 0x20746d66, true);       /* fmt  */
    w(16, 16); w(20, 1); w(22, ch); w(24, sr);
    w(28, sr * 2); w(32, 2); w(34, 16);
    dv.setUint32(36, 0x61746164, true);       /* data */
    w(40, bytes.length * 2);
    var out = new Uint8Array(44 + bytes.length * 2);
    out.set(new Uint8Array(header), 0);
    for (var j = 0; j < n; j++) {
      var s16 = bytes[j];
      out[44 + j * 2] = s16 & 255;
      out[45 + j * 2] = (s16 >> 8) & 255;
    }
    return out;
  }
  /* 用真实采样 + 简单包络离线合成，不依赖声卡 */
  function renderPieceWav(piece, maxSec) {
    return new Promise(function (resolve) {
      try {
        var bpm = piece.bpm || 110;
        var beat = 60 / bpm;
        var mel = (piece.melody || []).slice().sort(function (a, b) { return a.t - b.t; });
        var lastT = mel.length ? mel[mel.length - 1].t : 8;
        var totalSec = Math.min(maxSec || 70, Math.max(14, (lastT + 2) * beat));
        var sr = 32000;
        var OC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        var oc = new OC(1, Math.round(sr * totalSec), sr);
        var master = oc.createGain();
        master.gain.value = 0.85;
        /* 混响：生成噪声衰减脉冲，给声音空间感，不再干巴巴 */
        var dryG = oc.createGain(); dryG.gain.value = 0.72;
        var wetG = oc.createGain(); wetG.gain.value = 0.55;
        var irLen = Math.round(sr * 1.5);
        var ir = oc.createBuffer(1, irLen, sr);
        var ird = ir.getChannelData(0);
        for (var ii = 0; ii < irLen; ii++) {
          var x2 = ii / irLen;
          ird[ii] = (Math.random() * 2 - 1) * Math.pow(1 - x2, 2.4) * 0.42;
        }
        var conv = oc.createConvolver();
        conv.buffer = ir;
        master.connect(dryG); dryG.connect(oc.destination);
        master.connect(conv); conv.connect(wetG); wetG.connect(oc.destination);
        var inst = piece.instrument || 'piano';
        var sKey = (typeof SAMPLE_ALIAS !== 'undefined' && SAMPLE_ALIAS[inst]) || inst;
        var cache = null;
        try { cache = window.__cz.audio.getSamples(sKey); } catch (e) { cache = null; }
        function pickZoneLocal(zones, f) {
          var best = null, bd = 1e9;
          for (var i = 0; i < zones.length; i++) {
            var z = zones[i]; if (!z) continue;
            var d = Math.abs(Math.log(f / z.hz) / Math.LN2);
            if (d < bd) { bd = d; best = z; }
          }
          return best;
        }
        var PLUCK_FAM = { pipa: 1, guzheng: 1, guitar: 1, bass: 1, harp: 1 };
        var BOW_FAM = { violin: 1, flute: 1, clarinet: 1, piccolo: 1, recorder: 1, panflute: 1 };
        function noteAt(midi, when, vel, dur) {
          if (when < 0 || when > totalSec) return;
          var f = 432 * Math.pow(2, (midi - 69) / 12);
          if (cache && cache.length) {
            var z = pickZoneLocal(cache, f);
            if (z) {
              var src = oc.createBufferSource();
              src.buffer = z.buf;
              var rate = f / z.hz;
              if (rate > 0.3 && rate < 4) {
                src.playbackRate.value = rate;
                var g = oc.createGain();
                var lvl = Math.min(0.95, 0.5 * vel * 3.4);
                var isPluck = !!PLUCK_FAM[inst];
                var isBow = !!BOW_FAM[inst];
                var natural = z.buf.duration / rate;
                /* 弹拨类：短促衰减，绝不拖成长音；吹拉类才允许铺满时值 */
                var hold;
                if (isPluck) hold = Math.min(0.85, Math.max(0.26, (dur || 0.4) * 0.95));
                else if (isBow) hold = Math.min(1.8, Math.max(0.3, dur || 0.6));
                else hold = Math.min(0.9, Math.max(0.22, dur || 0.5));
                if (isPluck) hold = Math.min(hold, natural * 1.0);
                g.gain.setValueAtTime(0.0001, when);
                g.gain.linearRampToValueAtTime(lvl, when + 0.006);
                if (isPluck) {
                  g.gain.exponentialRampToValueAtTime(lvl * 0.42, when + hold * 0.5);
                  g.gain.exponentialRampToValueAtTime(0.0002, when + hold);
                } else {
                  g.gain.setValueAtTime(lvl * 0.96, when + Math.max(0.03, hold - 0.14));
                  g.gain.exponentialRampToValueAtTime(0.0002, when + hold);
                }
                src.connect(g); g.connect(master);
                src.start(when); src.stop(when + hold + 0.03);
                return;
              }
            }
          }
          /* 没有采样时用正弦垫音 */
          var o = oc.createOscillator(); o.type = 'triangle';
          o.frequency.value = f;
          var g2 = oc.createGain();
          g2.gain.setValueAtTime(0.0001, when);
          g2.gain.linearRampToValueAtTime(0.22 * vel, when + 0.02);
          g2.gain.exponentialRampToValueAtTime(0.0002, when + Math.max(0.2, dur || 0.6));
          o.connect(g2); g2.connect(master);
          o.start(when); o.stop(when + Math.max(0.25, (dur || 0.6) + 0.05));
        }
        mel.forEach(function (n) {
          noteAt(n.midi, n.t * beat, n.vel || 0.7, (n.dur || 0.4) * beat);
        });
        var iAmPluck = !!PLUCK_FAM[inst];
        (piece.chords || []).forEach(function (ch, ci) {
          if (iAmPluck && (ci % 3 !== 0)) return;              /* 弹拨乐器只保留少量和声点 */
          (ch.midis || []).slice(0, 3).forEach(function (m) {
            noteAt(m, ch.t * beat, (ch.vel || 0.4) * (iAmPluck ? 0.42 : 0.6), iAmPluck ? 0.22 * beat : 0.9 * beat);
          });
        });
        (piece.arp || []).slice(0, 400).forEach(function (a) {
          noteAt(a.midi, a.t * beat, (a.vel || 0.3) * 0.7, iAmPluck ? 0.16 * beat : 0.3 * beat);
        });
        (piece.bassline || []).forEach(function (b) {
          noteAt(b.midi, b.t * beat, (b.vel || 0.4) * 0.8, 0.8 * beat);
        });
        oc.startRendering().then(function (ab) {
          /* 归一化到合适响度，方便直接试听 */
          try {
            var d = ab.getChannelData(0), mx = 0;
            for (var i2 = 0; i2 < d.length; i2++) { var a2 = d[i2] < 0 ? -d[i2] : d[i2]; if (a2 > mx) mx = a2; }
            if (mx > 0.0001) {
              var k2 = 0.62 / mx;
              for (var j2 = 0; j2 < d.length; j2++) d[j2] *= k2;
            }
          } catch (e2) {}
          resolve({ wav: encodeWavFloat(ab, sr), seconds: totalSec, sr: sr });
        }).catch(function (e) { resolve({ error: e.message }); });
      } catch (e) { resolve({ error: e.message }); }
    });
  }
  try {
    window.__czRender = {
      jianpu: function (text, tonicPc, bpm, inst) {
        var parsed = parseJianpu(text, tonicPc || 0);
        var piece = { bpm: bpm || 96, instrument: inst || 'pipa', melody: parsed.notes, chords: [], arp: [], bassline: [], styleId: 'jp', root: 60, wet: 0.55 };
        return { piece: piece, beats: parsed.beats, notes: parsed.notes.length };
      },
      wav: renderPieceWav,
      midi: function (item) { return exportPieceMidi(item); },
      toBase64: function (u8) {
        var bin = '';
        for (var i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
        return btoa(bin);
      }
    };
  } catch (e) {}

  var INST_PROGRAM = { musicbox: 10, piano: 0, ep: 4, flute: 73, clarinet: 71, marimba: 12, bell: 9, handpan: 114, synth: 81, guzheng: 107, pipa: 105, bianzhong: 14, violin: 40, viola: 41, cello: 42, oboe: 68, bassoon: 70, horn: 60, celesta: 8, tubular: 14, harpsichord: 6, kalimba: 108, ocarina: 79, shakuhachi: 77, xun: 75, sheng: 109, morin: 110, mandolin: 105, steeldrum: 114, theremin: 81, harp: 46, piccolo: 72, sax: 65, trumpet: 56, guitar: 25, bass: 33, recorder: 74, panflute: 75 };

  function exportPieceMidi(item) {
    var p = pieceFromSaved(item);
    var melody = (p.melody || []).map(function (n) { return { t: n.t, midi: n.midi, dur: 0.5, vel: n.vel }; });
    var bass = (p.bassline || []).map(function (n) { return { t: n.t, midi: n.midi, dur: 0.8, vel: n.vel }; });
    var chords = [];
    (p.chords || []).forEach(function (ch) {
      (ch.midis || []).forEach(function (m) { chords.push({ t: ch.t, midi: m, dur: 1.8, vel: 0.5 }); });
    });
    var drums = [];
    (p.drums || []).forEach(function (d) {
      drums.push({ t: d.t, midi: d.kind === 'kick' ? 36 : 42, dur: 0.2, vel: d.vel || 0.6 });
    });
    var arp = (p.arp || []).filter(function (n) { return !n.perc; }).map(function (n) { return { t: n.t, midi: n.midi, dur: 0.35, vel: n.vel }; });
    var perc = (p.arp || []).filter(function (n) { return !!n.perc; }).map(function (n) { return { t: n.t, midi: n.midi, dur: 0.2, vel: n.vel }; });
    var counter = (p.counter || []).map(function (n) { return { t: n.t, midi: n.midi, dur: 0.5, vel: n.vel }; });
    var sparkles = (p.sparkles || []).map(function (n) { return { t: n.t, midi: n.midi, dur: 0.4, vel: n.vel }; });
    var tracks = [
      { channel: 0, program: INST_PROGRAM[p.instrument] || 0, notes: melody },
      { channel: 1, program: 32, notes: bass },
      { channel: 2, program: 48, notes: chords }
    ];
    if (arp.length) tracks.push({ channel: 3, program: 46, notes: arp });
    if (counter.length) tracks.push({ channel: 4, program: 41, notes: counter });
    if (sparkles.length) tracks.push({ channel: 5, program: 9, notes: sparkles });
    if (perc.length) tracks.push({ channel: 6, program: 12, notes: perc });
    if (drums.length) tracks.push({ channel: 9, program: null, notes: drums });
    downloadFile((item.name || '曲目') + '.mid', midiBlobFor(tracks, p.bpm || 120));
    toast('💾 已导出：' + esc(item.name) + '.mid', 3000);
  }

  function saveHumMidi() {
    if (!state.humNotes.length) { toast('还没有录到哼唱：先点「🎤 哼唱」，对着麦克风哼几句', 5000); return; }
    var notes = state.humNotes.slice();
    var t0 = notes[0].t;
    var bpm = 100, tpb = 480, secPerTick = 60 / bpm / tpb;
    var evs = [];
    evs.push({ tick: 0, data: [0xFF, 0x51, 0x03, 0x09, 0x27, 0xC0] });
    notes.forEach(function (nt) {
      var on = Math.max(0, Math.round((nt.t - t0) / secPerTick));
      var dur = Math.max(0.12, nt.dur || 0.25);
      var off = on + Math.max(60, Math.round(dur / secPerTick));
      evs.push({ tick: on, data: [0x90, nt.midi & 127, 96] });
      evs.push({ tick: off, data: [0x80, nt.midi & 127, 0] });
    });
    evs.sort(function (a, b) { return a.tick - b.tick; });
    function vlq(v) {
      var out = [v & 0x7F];
      v >>= 7;
      while (v > 0) { out.unshift((v & 0x7F) | 0x80); v >>= 7; }
      return out;
    }
    var track = [], last = 0;
    evs.forEach(function (e) {
      track = track.concat(vlq(e.tick - last));
      last = e.tick;
      track = track.concat(e.data);
    });
    track = track.concat([0x00, 0xFF, 0x2F, 0x00]);
    var header = [0x4D, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, (tpb >> 8) & 255, tpb & 255];
    var th = [0x4D, 0x54, 0x72, 0x6B, (track.length >>> 24) & 255, (track.length >>> 16) & 255, (track.length >>> 8) & 255, track.length & 255];
    var bytes = new Uint8Array(header.concat(th, track));
    downloadFile('哼唱旋律.mid', new Blob([bytes], { type: 'audio/midi' }));
    toast('💾 已保存 MIDI（共 ' + notes.length + ' 个音）', 4000);
  }

  /* 天籁录制 → WAV */
  var rec = { active: false, node: null, silent: null, chunks: [], sr: 44100, timer: 0, secs: 15 };
  function syncRecBtns() {
    var all = document.querySelectorAll('.rec-toggle');
    for (var i = 0; i < all.length; i++) {
      all[i].classList.toggle('on', rec.active);
      all[i].textContent = rec.active ? '⏹ 停止并保存' : '⏺ 录音';
    }
    var durs = document.querySelectorAll('.rec-dur');
    for (var j = 0; j < durs.length; j++) {
      durs[j].classList.toggle('on', (+durs[j].getAttribute('data-secs')) === state.recSecs);
    }
  }
  function startRec(secs) {
    var c = Audio.ensure();
    if (rec.active) { stopRec(); return; }
    if (!state.seqOn) toggleSeq();
    secs = secs == null ? state.recSecs : secs;
    var tap;
    try { tap = c.createScriptProcessor(4096, 2, 2); } catch (e) { toast('当前浏览器不支持录音'); return; }
    rec.sr = c.sampleRate;
    rec.chunks = [];
    rec.active = true;
    rec.secs = secs || 0;
    tap.onaudioprocess = function (ev) {
      if (!rec.active) return;
      var l = new Float32Array(ev.inputBuffer.getChannelData(0));
      var r = ev.inputBuffer.numberOfChannels > 1 ? new Float32Array(ev.inputBuffer.getChannelData(1)) : l;
      rec.chunks.push(l, r);
    };
    try { Audio.master().connect(tap); } catch (e) {}
    rec.silent = c.createGain();
    rec.silent.gain.value = 0;
    tap.connect(rec.silent);
    rec.silent.connect(c.destination);
    rec.node = tap;
    syncRecBtns();
    clearTimeout(rec.timer);
    rec.timer = 0;
    if (rec.secs > 0) {
      toast('⏺ 正在录制「天籁」' + rec.secs + ' 秒，结束会自动保存 WAV', 3000);
      rec.timer = setTimeout(stopRec, rec.secs * 1000);
    } else {
      toast('⏺ 手动录音中：再点一次「⏹ 停止并保存」结束', 6000);
    }
  }
  function stopRec() {
    if (!rec.active) return;
    rec.active = false;
    clearTimeout(rec.timer);
    try { Audio.master().disconnect(rec.node); } catch (e) {}
    try { if (rec.node) rec.node.disconnect(); if (rec.silent) rec.silent.disconnect(); } catch (e) {}
    syncRecBtns();
    var frames = Math.floor(rec.chunks.length / 2);
    if (!frames) { toast('没有录到声音'); return; }
    var n = frames * 2;
    var bytes = new Uint8Array(44 + n * 2);
    var dv = new DataView(bytes.buffer);
    function ws(o, str) { for (var i = 0; i < str.length; i++) bytes[o + i] = str.charCodeAt(i); }
    ws(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
    dv.setUint32(24, rec.sr, true); dv.setUint32(28, rec.sr * 2 * 2, true);
    dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); ws(36, 'data');
    dv.setUint32(40, n * 2, true);
    var off = 44;
    for (var i = 0; i < frames; i++) {
      var l = rec.chunks[i * 2], r = rec.chunks[i * 2 + 1];
      for (var ch = 0; ch < 2; ch++) {
        var v = ch === 0 ? l[i] : r[i];
        v = Math.max(-1, Math.min(1, v));
        dv.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
        off += 2;
      }
    }
    var realSecs = Math.max(1, Math.round(frames / rec.sr));
    downloadFile('天籁-' + realSecs + 's.wav', new Blob([bytes], { type: 'audio/wav' }));
    toast('💾 已保存 WAV（' + realSecs + ' 秒）', 4000);
  }

  function micErrorHint(err) {
    var name = (err && err.name) || '';
    var msg = (err && err.message) || '';
    if (/security origin|insecure|not allowed/i.test(msg)) {
      return '当前页面处在受限的预览/沙盒环境，浏览器禁止调用麦克风。<br>请把文件存到手机，用系统浏览器打开。';
    }
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return '麦克风权限被拒绝。<br>请在浏览器权限里允许麦克风，并确认是 https 或本地文件。';
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return '没有检测到可用的麦克风设备。';
    if (name === 'NotReadableError') return '麦克风被其它应用占用，请关闭后重试。';
    return '麦克风开启失败：' + (name || msg) + '<br>提示：微信 / 内置浏览器通常不支持，请用系统浏览器。';
  }

  function startMic(useAec) {
    stopAllAudio('mic');
    if (window.self !== window.top) {
      toast('⚠️ 页面正被嵌套在预览/沙盒里，浏览器会拒绝麦克风。<br>请把 .html 存到手机，用系统浏览器打开。', 8000);
      return Promise.resolve(false);
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('⚠️ 当前浏览器不支持麦克风。<br>请换用系统自带的 Chrome / Safari，或改用 🎵 放首歌。', 6000);
      return Promise.resolve(false);
    }
    if (!window.isSecureContext) {
      toast('⚠️ 当前不是安全环境（需要 https 或本地文件），浏览器会拒绝麦克风。<br>可先用 🎵 放首歌。', 6000);
      return Promise.resolve(false);
    }
    var c = Audio.ensure();
    var audioOpts = useAec
      ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true, sampleRate: 48000, channelCount: 1 }
      : { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000, channelCount: 1 };
    return navigator.mediaDevices.getUserMedia({ audio: audioOpts }).then(function (stream) {
      var an = newAnalyser(c);
      var sink = c.createGain();
      sink.gain.value = 0;                 // 麦克风不发声，只保证分析节点被处理
      sink.connect(Audio.player());
      micStream = stream;
      c.createMediaStreamSource(stream).connect(an);
      an.connect(sink);
      analyser = an;
      audioData = new Uint8Array(an.frequencyBinCount);
      state.micOn = true;
      state.gainPeak = 0.08;
      state.bassHist.length = 0;
      state.beatTimes.length = 0;
      state.silent = 0;
      state.silentHinted = false;
      state.manualFreq = state.freq;
      state.audioHz = 0;
      state.lastFreqPush = 0;
      micBtn.classList.add('on');
      micBtn.textContent = '🔴 收音中';
      if (bpmTag) bpmTag.hidden = false;
      return true;
    }).then(null, function (err) {
      console.warn('[mic]', err);
      toast('❌ ' + micErrorHint(err), 7000);
      return false;
    });
  }

  function stopMic() {
    if (micStream) {
      try { micStream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) {}
      micStream = null;
    }
    state.micOn = false;
    state.level = 0;
    state.bpm = 0;
    analyser = null;
    audioData = null;
    setFreq(state.manualFreq || 432);
    if (bpmTag) bpmTag.hidden = true;
    micBtn.classList.remove('on');
    micBtn.textContent = '🎤 外音';
  }

  function stopMusic() {
    if (musicSrc) { try { musicSrc.stop(); } catch (e) {} try { musicSrc.disconnect(); } catch (e) {} musicSrc = null; }
    if (musicEl) { try { musicEl.pause(); } catch (e) {} }
    if (musicURL) { try { URL.revokeObjectURL(musicURL); } catch (e) {} musicURL = null; }
    if (musicNode) { try { musicNode.disconnect(); } catch (e) {} musicNode = null; }
    musicEl = null;
    state.musicOn = false;
    state.level = 0;
    state.bpm = 0;
    analyser = null;
    audioData = null;
    setFreq(state.manualFreq || 432);
    if (bpmTag) bpmTag.hidden = true;
    musicBtn.classList.remove('on');
    musicBtn.textContent = '🎵 放首歌';
  }

  var TUNE_RATIO = 432 / 440;                 /* A4 440 -> 432 的默认换算比 */

  /* 线性重采样（改变音高与时长） */
  function resamplePcm(pcm, ratio) {
    var n = Math.max(1, Math.round(pcm.length / ratio));
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var x = i * ratio, i0 = Math.floor(x), f = x - i0;
      var a = pcm[i0] || 0, b = pcm[i0 + 1] || a;
      out[i] = a + (b - a) * f;
    }
    return out;
  }

  /* WSOLA 时间伸缩（保持音高） */
  function wsolaStretch(src, sr, k) {
    var win = 2048, hop = 1024;
    var outLen = Math.round(src.length * k);
    var out = new Float32Array(outLen);
    var wf = new Float32Array(win);
    for (var i = 0; i < win; i++) wf[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / win);
    var inHop = hop / k;
    var inPos = 0, outPos = 0;
    var prevTail = new Float32Array(hop);
    var havePrev = false;
    var search = 96, stride = 4;
    while (outPos + win <= outLen && inPos + win < src.length - search) {
      var base = Math.round(inPos);
      var best = base;
      if (havePrev) {
        var bestScore = -1e18;
        for (var d = -search; d <= search; d += stride) {
          var cand = base + d;
          if (cand < 0 || cand + win >= src.length) continue;
          var sc = 0, n1 = 0, n2 = 0;
          for (var j = 0; j < hop; j += 4) {
            var a = src[cand + j], b2 = prevTail[j];
            sc += a * b2; n1 += a * a; n2 += b2 * b2;
          }
          var norm = sc / (Math.sqrt(n1 * n2) + 1e-9);
          if (norm > bestScore) { bestScore = norm; best = cand; }
        }
      }
      for (var w2 = 0; w2 < win; w2++) out[outPos + w2] += src[best + w2] * wf[w2];
      for (var t2 = 0; t2 < hop; t2++) prevTail[t2] = out[outPos + hop + t2];
      havePrev = true;
      inPos += inHop;
      outPos += hop;
    }
    return out;
  }

  /* 保速校准：WSOLA 压缩 -> 重采样，音高乘 ratio、时长不变 */
  function tune432KeepTempo(buf, c, ratio) {
    var sr = buf.sampleRate;
    var r = Math.max(0.85, Math.min(1.18, ratio || TUNE_RATIO));
    var src = buf.getChannelData(0);
    var stretched = wsolaStretch(src, sr, r);
    var out = resamplePcm(stretched, r);
    var peak = 0;
    for (var k2 = 0; k2 < out.length; k2++) { var v2 = out[k2] < 0 ? -out[k2] : out[k2]; if (v2 > peak) peak = v2; }
    if (peak > 0.98) { var g = 0.98 / peak; for (var m2 = 0; m2 < out.length; m2++) out[m2] *= g; }
    var nb = c.createBuffer(1, Math.max(1, out.length), sr);
    nb.getChannelData(0).set(out.subarray(0, nb.length));
    return nb;
  }

  /* 检测整首歌的实际音准（A4 参考频率），用来判断"本来是不是 432" */
  function estimateTuningA4(buf) {
    var sr = buf.sampleRate, ch = buf.getChannelData(0);
    var minLag = Math.floor(sr / 1200), maxLag = Math.floor(sr / 70);
    var frame = 4096, hop = Math.floor(sr * 0.22);
    var cents = [];
    var startPos = Math.min(Math.floor(sr * 4), Math.max(0, ch.length - frame - 1));
    for (var pos = startPos; pos + frame < ch.length && cents.length < 60; pos += hop) {
      var rms = 0, i;
      for (i = 0; i < frame; i += 4) rms += ch[pos + i] * ch[pos + i];
      rms = Math.sqrt(rms / (frame / 4));
      if (rms < 0.012) continue;
      var acf = new Float32Array(maxLag + 2);
      var best = -1, bestLag = 0;
      for (var lag = minLag; lag <= maxLag; lag++) {
        var c0 = 0, e1 = 0, e2 = 0;
        for (i = 0; i + lag < frame; i += 4) {
          var a = ch[pos + i], b = ch[pos + i + lag];
          c0 += a * b; e1 += a * a; e2 += b * b;
        }
        var nrm = c0 / (Math.sqrt(e1 * e2) + 1e-9);
        acf[lag] = nrm;
        if (nrm > best) { best = nrm; bestLag = lag; }
      }
      if (best < 0.55 || !bestLag) continue;
      /* 抛物线插值，拿到亚采样精度的周期 */
      var y0 = acf[bestLag - 1] || 0, y1 = best, y2 = acf[bestLag + 1] || 0;
      var den = y0 - 2 * y1 + y2;
      var fr = Math.abs(den) > 1e-9 ? 0.5 * (y0 - y2) / den : 0;
      if (fr > 0.5) fr = 0.5; if (fr < -0.5) fr = -0.5;
      var f0 = sr / (bestLag + fr);
      if (f0 < 70 || f0 > 1200) continue;
      var midi = 69 + 12 * Math.log2(f0 / 440);
      var dev = (midi - Math.round(midi)) * 100;      /* 音分 */
      if (Math.abs(dev) > 60) continue;                /* 半音附近的不靠谱帧丢掉 */
      cents.push(dev);
    }
    if (cents.length < 6) return { ok: false, a4: 440, frames: cents.length };
    cents.sort(function (a, b) { return a - b; });
    var med = cents[Math.floor(cents.length / 2)];
    return { ok: true, a4: 440 * Math.pow(2, med / 1200), cents: med, frames: cents.length };
  }

  function musicStateInit() {
    state.musicOn = true;
    state.gainPeak = 0.08;
    state.bassHist.length = 0;
    state.beatTimes.length = 0;
    state.silent = 0;
    state.silentHinted = false;
    state.manualFreq = state.freq;
    state.audioHz = 0;
    state.lastFreqPush = 0;
    musicBtn.classList.add('on');
    musicBtn.textContent = '⏹ 停播';
    if (bpmTag) bpmTag.hidden = false;
  }

  /* 元素播放（可选变速） */
  function playMusicElement(file, rate, note) {
    stopAllAudio('music');
    var c = Audio.ensure();
    stopMusic();
    var el = document.createElement('audio');
    el.loop = true;
    el.volume = 0.85;
    musicURL = URL.createObjectURL(file);
    el.src = musicURL;
    if (rate && Math.abs(rate - 1) > 1e-4) {
      try { el.defaultPlaybackRate = rate; el.playbackRate = rate; } catch (e) {}
    }
    var an = newAnalyser(c);
    try {
      musicNode = c.createMediaElementSource(el);
      musicNode.connect(an);
      an.connect(Audio.player());
      analyser = an;
      audioData = new Uint8Array(an.frequencyBinCount);
    } catch (e) {
      console.warn('[music]', e);
      musicEl = el;
      state.musicOn = true;
      musicBtn.classList.add('on');
      musicBtn.textContent = '⏹ 停播';
      try { el.play(); } catch (err) {}
      toast('⚠️ 这个浏览器无法分析音乐频谱，只能单纯播放', 5000);
      return;
    }
    musicEl = el;
    musicStateInit();
    var pr = null;
    try { pr = el.play(); } catch (err) {}
    if (pr && pr['catch']) {
      pr['catch'](function () {
        toast('点一下画面开始播放', 4200);
        var once = function () {
          try { el.play(); } catch (e) {}
          window.removeEventListener('pointerdown', once);
        };
        window.addEventListener('pointerdown', once);
      });
    }
    toast('🎵 正在播放：' + String(file.name || '本地音乐').slice(0, 36) + (note ? '<br>' + note : '<br>波纹跟着频谱舞动'), 4200);
  }

  /* 缓冲区播放（保速校准后） */
  function playMusicBuffer(nb, c, note) {
    var an = newAnalyser(c);
    var src = c.createBufferSource();
    src.buffer = nb;
    src.loop = true;
    src.connect(an);
    an.connect(Audio.player());
    analyser = an;
    audioData = new Uint8Array(an.frequencyBinCount);
    musicSrc = src;
    musicStateInit();
    try { src.start(0); } catch (e) {}
    toast('🎵 已按 432Hz 校准（保速，时长不变）' + (note ? '<br>' + note : ''), 2800);
  }

  function startMusic(file) {
    var nm = (file && file.name || '').toLowerCase();
    if (/\.(mid|midi)$/.test(nm)) { playMidiFile(file); return; }
    var ext = (nm.match(/\.([a-z0-9]+)$/) || [])[1] || '';
    if (ext && ['.mp3', 'mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'weba', 'webm'].indexOf(ext) < 0) {
      toast('这种格式浏览器放不了：.' + ext + '<br>请用 MP3 / WAV / OGG / M4A / FLAC / WebM，MIDI 现在可以直接放', 4200);
      return;
    }
    if (state.tune432 === 'off') { playMusicElement(file, 1, ''); return; }
    var c = Audio.ensure();
    var mode = state.tune432;
    toast('🎵 正在检测这首歌的音准…', 2200);
    (file.arrayBuffer ? file.arrayBuffer() : Promise.reject(new Error('no arrayBuffer')))
      .then(function (ab) { return c.decodeAudioData(ab.slice(0)); })
      .then(function (buf) {
        var est = estimateTuningA4(buf);
        var a4 = est.ok ? est.a4 : 440;
        var diff = Math.abs(a4 - 432);
        if (!est.ok) {
          /* 纯打击乐/噪声/无明显音高：没有可校准的基准，不转换 */
          playMusicElement(file, 1, '没有检测到明确音准（可能是打击乐/噪声），未转换');
          return;
        }
        /* 本来就接近 432Hz：不转换，直接播放 */
        if (est.ok && diff <= 2.2) {
          if (mode === 'keep') playMusicBuffer(buf, c, '检测到已经约 432Hz（A4≈' + a4.toFixed(1) + '），未转换');
          else playMusicElement(file, 1, '检测到这首歌本来就是约 432Hz（A4≈' + a4.toFixed(1) + '），未转换');
          return;
        }
        var ratio = Math.max(0.85, Math.min(1.18, 432 / a4));
        console.log('[tune432] est', est.ok, a4.toFixed(2), 'diff', diff.toFixed(2), 'ratio', ratio.toFixed(4), 'mode', mode);
        if (mode === 'rate') {
          playMusicElement(file, ratio, '已从 A4≈' + a4.toFixed(1) + 'Hz 变速校准到 432Hz（速度变化 ' + ((ratio - 1) * 100).toFixed(1) + '%）');
        } else {
          var nb = tune432KeepTempo(buf, c, ratio);
          playMusicBuffer(nb, c, '已从 A4≈' + a4.toFixed(1) + 'Hz 校准到 432Hz');
        }
      })
      .catch(function (e) {
        console.warn('[tune432]', e);
        toast('⚠️ 音准检测失败，按普通方式播放', 3000);
        playMusicElement(file, mode === 'rate' ? TUNE_RATIO : 1, '');
      });
  }

  /* ============ 本地 MIDI 文件播放（浏览器不能直接放 .mid，这里用内置音色合成） ============ */
  var midiPlay = { on: false, events: [], bus: null, timer: 0, idx: 0, t0: 0, active: [] };
  function stopMidi() {
    if (!midiPlay.on) return;
    midiPlay.on = false;
    clearInterval(midiPlay.timer); midiPlay.timer = 0;
    if (midiPlay.bus) {
      var c = Audio.ctx();
      try {
        midiPlay.bus.gain.cancelScheduledValues(c.currentTime);
        midiPlay.bus.gain.setValueAtTime(midiPlay.bus.gain.value, c.currentTime);
        midiPlay.bus.gain.linearRampToValueAtTime(0, c.currentTime + 0.08);
      } catch (e) {}
      var b0 = midiPlay.bus;
      setTimeout(function () { try { b0.disconnect(); } catch (e) {} }, 200);
      midiPlay.bus = null;
    }
    midiPlay.events = []; midiPlay.active = [];
    state.musicOn = false;
  }
  function readVarInt(a, p) {
    var v = 0;
    while (p.i < a.length) { var b = a[p.i++]; v = (v << 7) | (b & 0x7F); if (!(b & 0x80)) return v; }
    return v;
  }
  function parseMidiSMF(a) {
    if (a.length < 14 || String.fromCharCode(a[0], a[1], a[2], a[3]) !== 'MThd') return null;
    var p = { i: 8 };
    var fmt = (a[p.i] << 8) | a[p.i + 1]; p.i += 2;
    var ntr = (a[p.i] << 8) | a[p.i + 1]; p.i += 2;
    var div = (a[p.i] << 8) | a[p.i + 1]; p.i += 2;
    if (div & 0x8000) div = 480;                   /* SMPTE 时基不支持，按 480 处理 */
    var events = [], tempo = 500000, absBeat = 0, maxBeat = 0;
    for (var tr = 0; tr < ntr && p.i + 8 <= a.length; tr++) {
      if (String.fromCharCode(a[p.i], a[p.i + 1], a[p.i + 2], a[p.i + 3]) !== 'MTrk') break;
      var len = (a[p.i + 4] << 24) | (a[p.i + 5] << 16) | (a[p.i + 6] << 8) | a[p.i + 7];
      var end = p.i + 8 + len;
      p.i += 8;
      var tick = 0, running = 0, opened = {};
      while (p.i < end) {
        var d = readVarInt(a, p);
        tick += d;
        var st = a[p.i];
        if (st === 0xFF) {
          var typ = a[p.i + 1]; p.i += 2;
          var mlen = readVarInt(a, p);
          if (typ === 0x51 && mlen === 3) {
            tempo = (a[p.i] << 16) | (a[p.i + 1] << 8) | a[p.i + 2];
            if (!tempo) tempo = 500000;
          }
          p.i += mlen;
          continue;
        }
        if (st === 0xF0 || st === 0xF7) { p.i++; var ml = readVarInt(a, p); p.i += ml; continue; }
        var status;
        if (st & 0x80) { status = st; p.i++; running = st; } else { status = running; }
        var type = status & 0xF0, ch = status & 0x0F;
        if (type === 0xC0 || type === 0xD0) { p.i += 1; continue; }
        var p1 = a[p.i], p2 = a[p.i + 1]; p.i += 2;
        var secPerBeat = tempo / 1e6;
        var tSec = tick / div * secPerBeat;
        if (type === 0x90 && p2 > 0) {
          if (ch !== 9) {                              /* 鼓轨（ch10）不用旋律音色弹 */
            opened[p1] = { t: tSec, vel: p2 / 127 };
          }
        } else if (type === 0x80 || (type === 0x90 && p2 === 0)) {
          var o = opened[p1];
          if (o) {
            events.push({ midi: p1, t: o.t, dur: Math.max(0.08, tSec - o.t), vel: o.vel });
            delete opened[p1];
            if (tSec > maxBeat) maxBeat = tSec;
          }
        }
      }
      p.i = end;
    }
    events.sort(function (a2, b2) { return a2.t - b2.t; });
    return { events: events, dur: maxBeat, name: ntr + ' 轨 · ' + events.length + ' 个音' };
  }
  function playMidiParsed(parsed, label) {
    if (!parsed || !parsed.events.length) { toast('这个 MIDI 里没有可播放的音符', 3000); return; }
    stopAllAudio('seq');
    stopMidi();
    var c = Audio.ensure();
    midiPlay.bus = Audio.bus();
    midiPlay.bus.gain.value = 1.0;
    midiPlay.events = parsed.events;
    midiPlay.idx = 0;
    midiPlay.on = true;
    midiPlay.t0 = c.currentTime + 0.25;
    state.musicOn = true;
    toast('🎼 用「' + instName(state.instrument) + '」演奏：' + label, 3200);
    midiPump();
    midiPlay.timer = setInterval(midiPump, 180);
  }

  /* ============ 内置曲库：解压 + 分类浏览 + 随机播放 ============ */
  var Presets = (function () {
    var list = null, loading = false, lastIdx = -1;
    function b64ToU8(b64) {
      var bin = atob(b64), n = bin.length, u8 = new Uint8Array(n);
      for (var i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    }
    function load(cb) {
      if (!MIDI_PACK_B64 || MIDI_PACK_B64.length < 64) {
        toast('网页轻量版未内置曲库：用「放歌 → 选文件夹」播放你的 MIDI/音频', 3200);
        return;
      }
      if (list) { if (cb) cb(list); return; }
      if (loading) { setTimeout(function () { load(cb); }, 300); return; }
      loading = true;
      try {
        var u8 = b64ToU8(MIDI_PACK_B64);
        var ds = new DecompressionStream('gzip');
        var stream = new Blob([u8]).stream().pipeThrough(ds);
        new Response(stream).arrayBuffer().then(function (ab) {
          var buf = new Uint8Array(ab), pos = 0, out = [];
          for (var i = 0; i < MIDI_PACK_INDEX.length; i++) {
            var rec = MIDI_PACK_INDEX[i];
            var nl = (buf[pos] | (buf[pos + 1] << 8)); pos += 2;
            var name = '';
            try { name = new TextDecoder('utf-8').decode(buf.subarray(pos, pos + nl)); } catch (e0) { for (var k = 0; k < nl; k++) name += String.fromCharCode(buf[pos + k]); }
            pos += nl;
            var dl = (buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16) | (buf[pos + 3] << 24)) >>> 0; pos += 4;
            out.push({ n: name, cat: rec.cat, data: buf.subarray(pos, pos + dl) });
            pos += dl;
          }
          list = out; loading = false;
          if (cb) cb(list);
        }).catch(function (e) { loading = false; toast('曲库解压失败：' + e.message, 3000); });
      } catch (e) { loading = false; toast('曲库解压失败：' + e.message, 3000); }
    }
    function playIdx(i) {
      load(function (arr) {
        if (!arr.length) return;
        var it = arr[((i % arr.length) + arr.length) % arr.length];
        var parsed = parseMidiSMF(it.data);
        state.presetOn = true;
        state.presetName = it.n;
        playMidiParsed(parsed, it.n.replace(/\.mid$/i, '').split('/').pop());
      });
    }
    function random() {
      load(function (arr) {
        if (!arr.length) return;
        var i = Math.floor(Math.random() * arr.length);
        if (arr.length > 1 && i === lastIdx) i = (i + 1) % arr.length;
        lastIdx = i;
        playIdx(i);
      });
    }
    return { load: load, playIdx: playIdx, random: random, count: function () { return (list && list.length) || MIDI_PACK_INDEX.length; } };
  })();
  try { window.__czPresets = Presets; } catch (e) {}

  function playMidiFile(file) {
    (file.arrayBuffer ? file.arrayBuffer() : Promise.reject(new Error('无法读取文件')))
      .then(function (ab) {
        var parsed = parseMidiSMF(new Uint8Array(ab));
        if (!parsed || !parsed.events.length) { toast('这个 MIDI 里没有可播放的音符', 3000); return; }
        stopAllAudio('seq');
        stopMidi();
        playMidiParsed(parsed, parsed.name);
      })
      .catch(function (e) { toast('MIDI 解析失败：' + e.message, 3200); });
  }
  function midiPump() {
    if (!midiPlay.on) return;
    var c = Audio.ctx();
    if (!c) return;
    var now = c.currentTime;
    var horizon = now + 1.0;
    var evs = midiPlay.events;
    while (midiPlay.idx < evs.length && midiPlay.t0 + evs[midiPlay.idx].t < horizon) {
      var ev = evs[midiPlay.idx++];
      Audio.note(ev.midi, {
        when: midiPlay.t0 + ev.t, vel: 0.25 + ev.vel * 0.75, inst: state.instrument,
        bus: midiPlay.bus, dur: ev.dur, wet: 0.5
      });
      midiPlay.active.push({ midi: ev.midi, t: midiPlay.t0 + ev.t, end: midiPlay.t0 + ev.t + ev.dur });
    }
    /* 用当前正在响的音驱动画面 */
    while (midiPlay.active.length && midiPlay.active[0].end < now - 0.2) midiPlay.active.shift();
    if (midiPlay.active.length) {
      var a0 = midiPlay.active[0];
      setFreq(midiToFreq(a0.midi));
      state.waveAmp = Math.min(1.2, state.waveAmp + 0.02);
    }
    if (midiPlay.idx >= evs.length && (!midiPlay.active.length || midiPlay.active[midiPlay.active.length - 1].end < now - 0.4)) {
      stopMidi();
      try {
        if (state.presetOn) { setTimeout(function () { if (state.presetOn) Presets.random(); }, 600); }
        else if (window.__czPlaylist && window.__czPlaylist.isActive()) { window.__czPlaylist.onEnded(); }
        else toast('🎼 MIDI 播放完毕', 2200);
      } catch (e) { toast('🎼 MIDI 播放完毕', 2200); }
    }
  }

  function stopAllAudio(except) {
    if (except !== 'midi') { try { stopMidi(); } catch (e) {} }
    if (except !== 'tta' && typeof tta !== 'undefined' && tta.on) { try { stopTTA(); } catch (e) {} }
    if (except !== 'seq') { try { stopSeq(); } catch (e) {} }
    if (except !== 'music') {
      if (state.musicOn || musicEl || musicNode) { try { stopMusic(); } catch (e) {} }
    }
    if (except !== 'sys' && state.sysOn) {
      var keepInternal = sysTap && (except === 'seq' || except === 'music' || except === 'tta');
      if (!keepInternal) { try { stopSys(); } catch (e) {} }
    }
    if (except !== 'mic') {
      if (state.humOn) { try { stopHum(); } catch (e) {} }
      else if (state.micOn) { try { stopMic(); } catch (e) {} }
    }
  }

  var sysStream = null;
  var sysTap = null;
  function stopSys() {
    if (sysStream) {
      try { sysStream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      sysStream = null;
    }
    if (sysTap) {
      try { Audio.master().disconnect(sysTap.dest); } catch (e) {}
      try { sysTap.src.disconnect(); } catch (e) {}
      try { sysTap.sink.disconnect(); } catch (e) {}
      try { sysTap.dest.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      sysTap = null;
    }
    state.sysOn = false;
    analyser = null;
    audioData = null;
    if (sysBtn) sysBtn.classList.remove('on');
    if (aiLine) aiLine.textContent = '';
  }

  function sysFallback(reason) {
    Audio.ensure();
    var c = Audio.ctx();
    var dest = c.createMediaStreamDestination();
    try { Audio.master().connect(dest); } catch (e) {}
    var an = newAnalyser(c);
    var src = c.createMediaStreamSource(dest.stream);
    src.connect(an);
    var sink = c.createGain();
    sink.gain.value = 0;
    sink.connect(Audio.player());
    an.connect(sink);
    analyser = an;
    audioData = new Uint8Array(an.frequencyBinCount);
    sysTap = { dest: dest, src: src, sink: sink, an: an };
    state.sysOn = true;
    state.gainPeak = 0.08;
    state.bassHist.length = 0;
    state.beatTimes.length = 0;
    if (sysBtn) sysBtn.classList.add('on');
    toast('🎧 直接抓系统声音不可用（' + reason + '）。<br>已切换为「页面内部声音」：播放 🎵 放歌 或 ✨ 天籁，画面就会跟着舞动。', 7500);
  }

  function startSys() {
    stopAllAudio('sys');
    if (state.humOn) stopHum();
    if (state.micOn) stopMic();
    if (state.musicOn) stopMusic();
    if (state.seqOn) toggleSeq();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      sysFallback('这个浏览器没有屏幕/标签页音频采集接口');
      return;
    }
    var constraints = {
      video: { width: { max: 320 }, height: { max: 180 }, frameRate: { max: 5 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include'
    };
    navigator.mediaDevices.getDisplayMedia(constraints).then(function (stream) {
      var at = stream.getAudioTracks();
      if (!at.length) {
        stream.getTracks().forEach(function (t) { t.stop(); });
        sysFallback('共享时没有勾选「分享音频」，或当前平台不支持');
        return;
      }
      stream.getVideoTracks().forEach(function (t) { t.stop(); });
      var c = Audio.ensure();
      var an = newAnalyser(c);
      c.createMediaStreamSource(stream).connect(an);
      var sink = c.createGain();
      sink.gain.value = 0;
      sink.connect(Audio.player());
      an.connect(sink);
      analyser = an;
      audioData = new Uint8Array(an.frequencyBinCount);
      sysStream = stream;
      at[0].addEventListener('ended', function () { stopSys(); });
      state.sysOn = true;
      state.gainPeak = 0.08;
      state.bassHist.length = 0;
      state.beatTimes.length = 0;
      if (sysBtn) sysBtn.classList.add('on');
      toast('🎧 正在分析系统声音（不经过麦克风）', 3500);
    }).catch(function (err) {
      console.warn('[sys]', err);
      var name = (err && err.name) || '';
      if (name === 'NotAllowedError') {
        toast('你取消了共享，或浏览器拒绝了系统声权限。<br>请再点一次「系统声」，在弹出的窗口里选择带「分享音频」的标签页/屏幕。', 7000);
        return;
      }
      sysFallback(name || '获取失败');
    });
  }

  function toggleSys() {
    if (state.sysOn) { stopSys(); toast('系统声已关闭'); return; }
    startSys();
  }

  function syncHumBtns() {
    var all = document.querySelectorAll('.hum-toggle');
    for (var i = 0; i < all.length; i++) all[i].classList.toggle('on', state.humOn);
  }

  function stopHum() {
    if (!state.humOn) return;
    state.humOn = false;
    var last = state.humNotes[state.humNotes.length - 1];
    if (last) last.dur = Math.max(0.15, last.dur);
    state.humLastMidi = 0;
    stopMic();
    micBtn.classList.remove('on');
    micBtn.textContent = '🎤 外音';
    syncHumBtns();
    if (aiLine) aiLine.textContent = '';
  }

  function startHum() {
    if (state.humOn) return;
    if (state.musicOn) stopMusic();
    if (state.sysOn) stopSys();
    if (state.seqOn) toggleSeq();
    startMic(true).then(function (ok) {
      if (!ok) return;
      state.humOn = true;
      state.humNotes = [];
      state.humLastMidi = 0;
      state.humLastChange = 0;
      state.humLastActive = 0;
      state.humCandidate = 0;
      state.humCandidateSince = 0;
      micBtn.textContent = '🎤 哼唱中';
      micBtn.classList.add('on');
      syncHumBtns();
      toast('🎤 哼唱模式：对着麦克风哼一段旋律，会自动配乐并记录成 MIDI', 6000);
    });
  }

  function toggleHum() { if (state.humOn) stopHum(); else startHum(); }

  sysBtn.addEventListener('click', toggleSys);

  function toggleMic() {
    if (state.humOn) { stopHum(); return; }
    if (state.micOn) { stopMic(); toast('麦克风已关闭'); return; }
    if (state.sysOn) stopSys();
    if (state.seqOn) toggleSeq();
    if (state.musicOn) stopMusic();
    startMic().then(function (ok) {
      if (ok) toast('🎤 已开始收音<br>外放音乐，波纹会跟着低音节拍呼吸', 5200);
    });
  }

  function toggleSeq() {
    if (state.seqOn) { stopSeq(); return; }
    if (state.humOn) stopHum();
    if (state.sysOn && !sysTap) stopSys();
    if (state.micOn) stopMic();
    if (state.musicOn) stopMusic();
    /* 天籁：从内置曲库随机播一首（不再是生成） */
    try {
      state.presetOn = true;
      Presets.random();
      autoBtn.textContent = '⏹ 停演';
      autoBtn.classList.add('on');
      state.seqOn = true;
    } catch (e) { startSeq(); }
  }

  micBtn.addEventListener('click', toggleMic);
  autoBtn.addEventListener('click', toggleSeq);
  musicBtn.addEventListener('click', function () {
    if (state.musicOn) { stopMusic(); toast('已停止播放'); return; }
    if (state.humOn) stopHum();
    if (state.sysOn && !sysTap) stopSys();
    if (state.seqOn) toggleSeq();
    if (state.micOn) stopMic();
    var pm = $('musicPickMenu');
    if (pm) pm.hidden = false;
  });
  musicFile.addEventListener('change', function (e) {
    var f = e.target.files && e.target.files[0];
    if (f) startMusic(f);
    e.target.value = '';
  });

  /* ============ 播放列表：支持选文件夹、上一首/下一首/暂停/循环模式 ============ */
  var Playlist = (function () {
    var bar = $('musicBar'), titleEl = $('mbTitle'), btnPrev = $('mbPrev'), btnPlay = $('mbPlay'),
        btnNext = $('mbNext'), btnMode = $('mbMode'), btnClose = $('mbClose');
    var list = [], idx = -1, mode = 'seq';   /* seq 顺序 / one 单曲 / shuffle 随机 */
    var paused = false;
    var SUPPORTED = /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|weba|webm|mid|midi)$/i;
    function isMidi(f) { return /\.(mid|midi)$/i.test(f.name || ''); }
    function modeIcon() { return mode === 'one' ? '🔂' : (mode === 'shuffle' ? '🔀' : '🔁'); }
    function sync() {
      if (!bar) return;
      bar.hidden = !list.length;
      if (titleEl) titleEl.textContent = (idx >= 0 && list[idx]) ? ((idx + 1) + '/' + list.length + ' · ' + list[idx].name.replace(/\.[^.]+$/, '')) : '未播放';
      try {
        if (!bar.dataset.laid && !localStorage.getItem('cz_musicbar_pos')) {
          var bb = document.getElementById('bottom-bar');
          var bh = bb ? bb.getBoundingClientRect().height : 150;
          bar.style.bottom = Math.round(bh + 14) + 'px';
          bar.dataset.laid = '1';
        }
      } catch (e) {}
      if (btnPlay) btnPlay.textContent = paused ? '▶' : '⏸';
      if (btnMode) btnMode.textContent = modeIcon();
      if (btnMode) btnMode.classList.toggle('on', mode !== 'seq');
    }
    function playAt(i) {
      if (!list.length) return;
      idx = ((i % list.length) + list.length) % list.length;
      paused = false;
      var f = list[idx];
      try { stopAllAudio(); } catch (e) {}
      try { startMusic(f); } catch (e) { toast('这首放不了：' + f.name, 2500); }
      sync();
    }
    function next() {
      if (!list.length) return;
      if (mode === 'one') { playAt(idx); return; }
      if (mode === 'shuffle') { playAt(Math.floor(Math.random() * list.length)); return; }
      playAt(idx + 1);
    }
    function prev() {
      if (!list.length) return;
      if (mode === 'shuffle') { playAt(Math.floor(Math.random() * list.length)); return; }
      playAt(idx - 1);
    }
    function togglePause() {
      paused = !paused;
      try {
        if (typeof midiPlay !== 'undefined' && midiPlay.on) {
          if (paused) { clearInterval(midiPlay.timer); midiPlay.timer = 0; if (midiPlay.bus) midiPlay.bus.gain.value = 0; }
          else { midiPlay.bus.gain.value = 1; midiPlay.timer = setInterval(midiPump, 180); }
        } else if (musicEl) {
          if (paused) musicEl.pause(); else musicEl.play().catch(function () {});
        }
      } catch (e) {}
      sync();
    }
    function setFiles(files) {
      var arr = [];
      for (var i = 0; i < files.length; i++) if (SUPPORTED.test(files[i].name)) arr.push(files[i]);
      if (!arr.length) { toast('这个文件夹里没有可播放的音频/MIDI', 3000); return; }
      arr.sort(function (a, b) { return a.name.localeCompare(b.name, 'zh'); });
      list = arr; idx = -1;
      toast('📁 已加入 ' + list.length + ' 首到播放列表', 2500);
      playAt(0);
    }
    if (btnPrev) btnPrev.addEventListener('click', prev);
    if (btnNext) btnNext.addEventListener('click', next);
    if (btnPlay) btnPlay.addEventListener('click', togglePause);
    if (btnMode) btnMode.addEventListener('click', function () {
      mode = mode === 'seq' ? 'one' : (mode === 'one' ? 'shuffle' : 'seq');
      toast(mode === 'seq' ? '顺序播放' : (mode === 'one' ? '单曲循环' : '随机播放'), 1400);
      sync();
    });
    if (btnClose) btnClose.addEventListener('click', function () {
      try { stopAllAudio(); } catch (e) {}
      list = []; idx = -1; paused = false; sync();
      toast('已关闭播放列表', 1200);
    });
    return {
      setFiles: setFiles,
      next: next, prev: prev, togglePause: togglePause,
      isActive: function () { return list.length > 0; },
      onEnded: function () { if (list.length) next(); }
    };
  })();
  try { window.__czPlaylist = Playlist; } catch (e) {}

  /* 播放条：可拖动、透明度可调、位置与透明度记忆 */
  (function initMusicBar() {
    var bar = document.getElementById('musicBar');
    if (!bar) return;
    try {
      var saved = JSON.parse(localStorage.getItem('cz_musicbar_pos') || 'null');
      if (saved && isFinite(saved.x) && isFinite(saved.y)) {
        bar.style.left = saved.x + 'px'; bar.style.top = saved.y + 'px';
        bar.style.right = 'auto'; bar.style.bottom = 'auto';
      }
      var al = parseFloat(localStorage.getItem('cz_musicbar_alpha') || '1');
      if (isFinite(al) && al >= 0.25) bar.style.opacity = al;
    } catch (e0) {}
    var dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    function place(ev) {
      var nx = Math.max(4, Math.min(window.innerWidth - bar.offsetWidth - 4, ox + ev.clientX - sx));
      var ny = Math.max(4, Math.min(window.innerHeight - bar.offsetHeight - 4, oy + ev.clientY - sy));
      bar.style.left = nx + 'px'; bar.style.top = ny + 'px';
      bar.style.right = 'auto'; bar.style.bottom = 'auto';
    }
    bar.addEventListener('pointerdown', function (ev) {
      if (ev.target && ev.target.tagName === 'BUTTON') return;
      dragging = true;
      var r = bar.getBoundingClientRect();
      sx = ev.clientX; sy = ev.clientY; ox = r.left; oy = r.top;
      bar.style.left = ox + 'px'; bar.style.top = oy + 'px';
      bar.style.right = 'auto'; bar.style.bottom = 'auto';
      try { bar.setPointerCapture(ev.pointerId); } catch (e) {}
    });
    bar.addEventListener('pointermove', function (ev) { if (dragging) place(ev); });
    function endDrag() {
      if (!dragging) return;
      dragging = false;
      try {
        localStorage.setItem('cz_musicbar_pos', JSON.stringify({ x: parseFloat(bar.style.left) || 10, y: parseFloat(bar.style.top) || 10 }));
      } catch (e) {}
    }
    bar.addEventListener('pointerup', endDrag);
    bar.addEventListener('pointercancel', endDrag);
    var ALPHAS = [1, 0.85, 0.7, 0.55, 0.4];
    var ai = 0;
    var curA = parseFloat(bar.style.opacity || '1') || 1;
    for (var k = 0; k < ALPHAS.length; k++) if (Math.abs(ALPHAS[k] - curA) < 0.01) ai = k;
    var titleEl2 = document.querySelector('.mb-title');
    if (titleEl2) titleEl2.addEventListener('dblclick', function () {
      try { localStorage.removeItem('cz_musicbar_pos'); } catch (e) {}
      bar.style.top = ''; bar.style.left = '';
      bar.style.right = '10px'; bar.style.bottom = '';
      delete bar.dataset.laid;
      var bb2 = document.getElementById('bottom-bar');
      var bh2 = bb2 ? bb2.getBoundingClientRect().height : 150;
      bar.style.bottom = Math.round(bh2 + 14) + 'px';
      toast('播放条已回到默认位置（双击标题可复位）', 1600);
    });
    var btnA = document.getElementById('mbAlpha');
    if (btnA) btnA.addEventListener('click', function () {
      ai = (ai + 1) % ALPHAS.length;
      bar.style.opacity = ALPHAS[ai];
      try { localStorage.setItem('cz_musicbar_alpha', String(ALPHAS[ai])); } catch (e) {}
      toast('播放条透明度 ' + Math.round(ALPHAS[ai] * 100) + '%', 1200);
    });
  })();

  /* 播放结束联动：音频走 ended，MIDI 在 midiPump 结束时回调 */
  try {
    if (typeof musicEl !== 'undefined' && musicEl) {
      musicEl.addEventListener('ended', function () { Playlist.onEnded(); });
    }
  } catch (e) {}
  var musicDir = $('musicDir'), musicPickMenu = $('musicPickMenu');
  if ($('mpFile')) $('mpFile').addEventListener('click', function () {
    musicPickMenu.hidden = true; try { musicFile.click(); } catch (e) {}
  });
  if ($('mpDir')) $('mpDir').addEventListener('click', function () {
    musicPickMenu.hidden = true; try { musicDir.click(); } catch (e) {}
  });
  if ($('mpCancel')) $('mpCancel').addEventListener('click', function () { musicPickMenu.hidden = true; });
  if (musicDir) musicDir.addEventListener('change', function (e) {
    if (e.target.files && e.target.files.length) Playlist.setFiles(e.target.files);
    e.target.value = '';
  });


  /* ============================================================
   * 频率 / 模式
   * ============================================================ */
  var freqInput = $('freqInput'), freqSlider = $('freqSlider'), modeTag = $('modeTag');
  var chips = Array.prototype.slice.call(document.querySelectorAll('.chip'));

  function sliderToFreq(v) {
    if (v <= 0) return 0;
    if (v >= 1000) return 1000000;                // 最右端 = 无上限
    return Math.pow(10, (v / 1000) * 6) - 1;
  }
  function freqToSlider(f) {
    if (!(f > 0)) return 0;
    if (f >= 1000000) return 1000;
    return clamp(Math.log10(f + 1) / 6 * 1000, 0, 1000);
  }

  function setFreq(f, opts) {
    opts = opts || {};
    f = parseFloat(f);
    if (!isFinite(f) || f < 0) f = 0;
    f = clamp(Math.round(f), 0, 1000000);
    state.freq = f;

    if (opts.input !== false) freqInput.value = (f >= 1000000 ? '∞' : f);
    if (opts.slider !== false) freqSlider.value = freqToSlider(f);

    var pos = freqToModePos(f);
    var i0 = clamp(Math.floor(pos), 0, MODES.length - 1);
    var i1 = Math.min(MODES.length - 1, i0 + 1);
    var frac = pos - i0;
    if (i0 !== state.modeA || i1 !== state.modeB || Math.abs(frac - state.modeFrac) > 0.015) {
      state.modeA = i0;
      state.modeB = i1;
      state.modeFrac = frac;
      state.m = MODES[i0].m;
      state.n = MODES[i0].n;
      state.modeDirty = true;
      modeTag.textContent = 'm' + MODES[i0].m + ' · n' + MODES[i0].n;
    }
    state.hueTarget = hueForFreq(f);

    for (var i = 0; i < chips.length; i++) {
      chips[i].classList.toggle('on', +chips[i].dataset.freq === f);
    }
  }

  var SAFE_SOUND_MIN = 40, SAFE_SOUND_MAX = 8000, lastPreviewT = 0;
  function previewFreqSound(f) {
    f = +f;
    if (!isFinite(f) || f <= 0) {
      if (f >= 1000000) toast('∞ 不播放声音', 1800);
      return;
    }
    if (f < SAFE_SOUND_MIN || f > SAFE_SOUND_MAX) {
      toast('为避免过低/过高频率的不适，' + Math.round(f) + 'Hz 只显示、不发声（试听范围 ' + SAFE_SOUND_MIN + '–' + SAFE_SOUND_MAX + 'Hz）', 3200);
      return;
    }
    var nowMs = performance.now();
    if (nowMs - lastPreviewT < 90) return;
    lastPreviewT = nowMs;
    Audio.ensure();
    var midi = Math.round(69 + 12 * Math.log2(f / 432));
    midi = Math.max(21, Math.min(108, midi));
    Audio.note(midi, { vel: 0.75, when: 0, wet: 0.4, inst: state.instrument || 'musicbox' });
    state.beatEnv = Math.min(1.6, state.beatEnv + 0.35);
    state.wave = 0;
    state.waveAmp = Math.min(1.3, state.waveAmp + 0.35);
  }

  freqInput.addEventListener('change', function () {
    var raw = String(freqInput.value || '').trim();
    var v;
    if (raw === '∞' || raw === 'inf' || raw === 'Infinity') v = 1000000;
    else v = parseFloat(raw);
    if (isNaN(v) || v < 0) v = 0;
    setFreq(v);
    previewFreqSound(v);
  });
  freqInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') freqInput.blur(); });
  freqSlider.addEventListener('input', function () {
    setFreq(sliderToFreq(+freqSlider.value), { slider: false });
  });
  freqSlider.addEventListener('change', function () {
    previewFreqSound(sliderToFreq(+freqSlider.value));
  });
  function createMedMusicForFreq(freq) {
    var shift = Math.round(12 * Math.log2(freq / 432));
    var insts = ['flute', 'harp', 'piano', 'bell', 'handpan', 'musicbox', 'violin', 'guzheng', 'ep', 'clarinet'];
    var styles = ['aurora', 'night', 'grow'];
    var name = (typeof pickName === 'function' ? pickName(styles[freq % 3]) : '疗愈') + ' · ' + freq;
    var pc = composeOriginalPiece({
      seed: ((Date.now() ^ (freq * 131)) >>> 0),
      styleId: styles[freq % 3],
      bpm: 82 + Math.round(Math.random() * 10),   /* 疗愈主题：80–92 BPM */
      name: name,
      instrument: insts[freq % insts.length],
      rootShift: shift,
      heal: true
    });
    pc.medFreq = freq;
    pc.tag = '冥想';
    try {
      library.push({
        id: pc.id, name: pc.name, styleId: pc.styleId, bpm: pc.bpm,
        root: pc.root, scaleName: pc.scaleName, instrument: pc.instrument,
        seed: pc.seed, created: pc.created, bars: pc.bars, preset: false, engine: pc.engine || '',
        medFreq: freq, tag: '冥想'
      });
      saveLibrary();
    } catch (e) {}
    playPiece(pc);
    toast('🧘 已生成 ' + freq + 'Hz 疗愈音乐：<b>' + esc(pc.name) + '</b>', 2600);
  }

  chips.forEach(function (ch) {
    ch.addEventListener('click', function () {
      var f = +ch.dataset.freq;
      setFreq(f);
      if (f >= 40 && f <= 2000) createMedMusicForFreq(f);
      else previewFreqSound(f);
    });
  });

  function createWaveMusic(id) {
    var wv = WAVES[id];
    if (!wv) return;
    var name = (typeof pickName === 'function' ? pickName('aurora') : '脑波') + ' · ' + wv.name;
    var pc = composeOriginalPiece({
      seed: ((Date.now() ^ (wv.beat * 977)) >>> 0),
      styleId: 'aurora',
      bpm: 56,
      name: name,
      instrument: 'handpan',
      rootShift: -5
    });
    pc.medClass = id;
    pc.tag = wv.name;
    pc.waveBeat = wv.beat;
    try {
      library.push({
        id: pc.id, name: pc.name, styleId: pc.styleId, bpm: pc.bpm,
        root: pc.root, scaleName: pc.scaleName, instrument: pc.instrument,
        seed: pc.seed, created: pc.created, bars: pc.bars, preset: false, engine: pc.engine || '',
        medClass: id, tag: wv.name, waveBeat: wv.beat
      });
      saveLibrary();
    } catch (e) {}
    playPiece(pc);
    toast('🎧 已生成 ' + wv.name + '（' + wv.range + '）', 2600);
  }
  (function () {
    var wcs = document.querySelectorAll('.wave-chip');
    for (var i = 0; i < wcs.length; i++) {
      (function (b) {
        b.addEventListener('click', function () {
          if (window.Brain) Brain.toggle(b.dataset.wave);
        });
      })(wcs[i]);
    }
  })();

  /* ============================================================
   * 钢琴键盘
   * ============================================================ */
  var pianoDrawer = $('piano-drawer'), pianoInner = $('pianoInner'), pianoBtn = $('pianoBtn');
  function flashKey(node, ms) {
    if (!node) return;
    node.classList.add('active');
    clearTimeout(node._t);
    node._t = setTimeout(function () { node.classList.remove('active'); }, ms);
  }

  function pressKey(midi, vel, opts) {
    opts = opts || {};
    if (typeof Game !== 'undefined') Game.keyPress(midi);
    setFreq(midiToFreq(midi));
    /* 按键演奏：管乐/弓弦给默认时值，否则采样衰减后就没有"长音" */
    var pInst = opts.inst || state.instrument;
    var sustainInst = { flute: 1, clarinet: 1, panflute: 1, piccolo: 1, recorder: 1, sax: 1, trumpet: 1, violin: 1, viola: 1, cello: 1, oboe: 1, bassoon: 1, horn: 1, ocarina: 1, shakuhachi: 1, xun: 1, sheng: 1, morin: 1, theremin: 1, synth: 1, ep: 1 };
    var pressDur = (opts.dur != null) ? opts.dur : (sustainInst[pInst] ? 1.6 : 0);
    Audio.note(midi, { vel: vel == null ? 0.95 : vel, when: 0, cents: opts.cents, inst: opts.inst, short: opts.short, wet: opts.wet, glideTo: opts.glideTo, glideDur: opts.glideDur, vibDepth: opts.vibDepth, vibRate: opts.vibRate, breath: opts.breath, dur: pressDur });
    state.beatEnv = Math.min(1.6, state.beatEnv + 0.5);
    state.wave = 0;
    state.waveAmp = Math.min(1.3, state.waveAmp + 0.7);
    flashKey(keyEls[midi], 280);
  }

  var RANGES = { '13': [60, 72], '25': [48, 72], '49': [36, 84], '88': [21, 108] };
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var WHITE_PC = [0, 2, 4, 5, 7, 9, 11];
  var keyEls = {};

  function isWhiteKey(midi) { return WHITE_PC.indexOf(((midi % 12) + 12) % 12) >= 0; }

  /* 发声整体升八度的乐器：键盘上的音高标记要跟着声音走，否则标 C4 听到 C5 */
  var KEY_OCT = { flute: 12, piccolo: 12 };
  function buildPiano(rangeKey) {
    var range = RANGES[rangeKey] || RANGES['13'];
    var notes = [];
    for (var m = range[0]; m <= range[1]; m++) notes.push(m);
    var whites = notes.filter(isWhiteKey).length;
    var scrollMode = whites > 18;
    var kw = rangeKey === '88' ? 24 : 30;

    pianoInner.innerHTML = '';
    pianoInner.className = 'piano-inner' + (scrollMode ? ' scroll' : '');
    /* 放得下就不要横向滚动，否则手指横滑会变成拖动键盘（滑键失效） */
    try { pianoDrawer.classList.toggle('nopan', !scrollMode); } catch (e) {}
    if (scrollMode) pianoInner.style.setProperty('--kw', kw + 'px');
    keyEls = {};

    var ww = 100 / whites;              /* 一个白键的宽度（%） */
    var bw = ww * 0.6;                  /* 黑键约 0.6 个白键宽，才像钢琴 */
    var octShift = KEY_OCT[state.instrument] || 0;
    var whiteIdx = 0;
    notes.forEach(function (midi) {
      var el = document.createElement('div');
      var white = isWhiteKey(midi);
      el.className = 'key ' + (white ? 'white' : 'black');
      el.dataset.midi = midi;
      var pc = midi % 12;
      var octave = Math.floor((midi + octShift) / 12) - 1;
      if (white) {
        /* 只在 A 键上标音高（A1/A2/A3…，432Hz 的基准音），其余键留白 */
        if (pc === 9) el.textContent = 'A' + octave;
        whiteIdx++;
      } else if (scrollMode) {
        el.style.left = (whiteIdx * kw - kw * 0.31) + 'px';
      } else {
        el.style.width = bw.toFixed(3) + '%';
        el.style.left = (whiteIdx * ww - bw / 2).toFixed(3) + '%';
      }
      el.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        e.stopPropagation();
        pressKey(midi);
      });
      keyEls[midi] = el;
      pianoInner.appendChild(el);
    });
    state.keyRange = rangeKey;
    try { localStorage.setItem('cz_keys', rangeKey); } catch (e) {}
  }

  var keyDrag = null;
  pianoInner.addEventListener('pointerdown', function (e) {
    keyDrag = { lastMidi: null };
    var el = e.target && e.target.closest ? e.target.closest('.key') : null;
    if (el && el.dataset.midi) keyDrag.lastMidi = +el.dataset.midi;
    if (pianoDrawer.classList.contains('nopan')) {
      try { e.preventDefault(); } catch (e2) {}
      try { pianoInner.setPointerCapture(e.pointerId); } catch (e3) {}
    }
  }, true);
  window.addEventListener('pointermove', function (e) {
    if (!keyDrag) return;
    var el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || !el.closest) return;
    var k = el.closest('.key');
    if (!k || !k.dataset.midi || !pianoInner.contains(k)) return;
    var midi = +k.dataset.midi;
    if (midi !== keyDrag.lastMidi) { keyDrag.lastMidi = midi; pressKey(midi); }
  });
  window.addEventListener('pointerup', function () { keyDrag = null; });
  window.addEventListener('pointercancel', function () { keyDrag = null; });

  pianoBtn.addEventListener('click', function () {
    var open = pianoDrawer.classList.toggle('open');
    document.body.classList.toggle('piano-open', open);
    pianoBtn.textContent = open ? '⬇ 收起' : '🎹 键盘';
    pianoBtn.classList.toggle('primary', open);
    pianoBtn.classList.toggle('on', open);
    if (open) buildPiano(state.keyRange || '13');
  });

  /* ============================================================
   * 配色 · 琴键数二级面板
   * ============================================================ */
  var THEMES = [
    { id: 'cyan',   name: '极光青', accent: '#00e5ff', accent2: '#b6fbff', hue: 0.55, bg: [0.000, 0.010, 0.014] },
    { id: 'violet', name: '紫霞',   accent: '#b388ff', accent2: '#eadcff', hue: 0.75, bg: [0.008, 0.004, 0.014] },
    { id: 'amber',  name: '熔金',   accent: '#ffb74d', accent2: '#ffe6b8', hue: 0.09, bg: [0.014, 0.008, 0.000] },
    { id: 'rose',   name: '樱粉',   accent: '#ff6fa5', accent2: '#ffd2e3', hue: 0.95, bg: [0.014, 0.004, 0.008] },
    { id: 'jade',   name: '翡翠',   accent: '#36f1a1', accent2: '#c9ffe9', hue: 0.42, bg: [0.000, 0.012, 0.006] }
  ];
  var SEASONS = {
    spring: { name: '春', h0: 0.30, h1: 0.13, sat: 0.58, light: 0.56, css: 'linear-gradient(90deg,#7ee8a2,#ffd98a)' },
    summer: { name: '夏', h0: 0.46, h1: 0.52, sat: 0.80, light: 0.56, css: 'linear-gradient(90deg,#35e0c0,#7fd8ff)' },
    autumn: { name: '秋', h0: 0.10, h1: 0.04, sat: 0.90, light: 0.54, css: 'linear-gradient(90deg,#ffd166,#ff7b3d)' },
    winter: { name: '冬', h0: 0.54, h1: 0.60, sat: 0.52, light: 0.50, css: 'linear-gradient(90deg,#8fc7e8,#a9dbe8)' }
  };
  function lerpHue(a, b, t) {
    var d = ((b - a + 0.5) % 1 + 1) % 1 - 0.5;
    return ((a + d * t) % 1 + 1) % 1;
  }
  function applySeason(id) {
    state.season = SEASONS[id] ? id : 'cycle';
    try { localStorage.setItem('cz_season', state.season); } catch (e) {}
    toast('🎨 配色：' + (id === 'cycle' ? '四季轮换' : (SEASONS[id] ? SEASONS[id].name + '季' : '四季轮换')), 1600);
  }
  var theme = THEMES[0];

  function hexToRgba(hex, a) {
    var h = String(hex).replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function applyTheme(id, save) {
    var t = THEMES.filter(function (x) { return x.id === id; })[0] || THEMES[0];
    theme = t;
    state.themeId = t.id;
    state.themeHue = t.hue;
    state.hueTarget = hueForFreq(state.freq);
    var root = document.documentElement;
    root.style.setProperty('--accent', t.accent);
    root.style.setProperty('--accent-2', t.accent2);
    root.style.setProperty('--accent-soft', hexToRgba(t.accent, 0.10));
    root.style.setProperty('--accent-line', hexToRgba(t.accent, 0.34));
    root.style.setProperty('--accent-glow', hexToRgba(t.accent, 0.55));
    if (typeof gl !== 'undefined' && gl) gl.clearColor(0, 0, 0, 1);
    var btns = document.querySelectorAll('.swatch');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('on', btns[i].getAttribute('data-theme') === t.id);
    }
    if (save) { try { localStorage.setItem('cz_theme', t.id); } catch (e) {} }
  }

  var INSTRUMENTS = [
    { id: 'musicbox', name: '🎼 音匣' },
    { id: 'piano', name: '🎹 钢琴' },
    { id: 'ep', name: '🎛️ 电钢' },
    { id: 'flute', name: '🌬️ 长笛' },
    { id: 'bell', name: '🔔 钟琴' },
    { id: 'handpan', name: '🥁 手碟' },
    { id: 'celesta', name: '🔔 钢片琴' },
    { id: 'tubular', name: '🔔 管钟' },
    { id: 'harpsichord', name: '🎹 古钢琴' },
    { id: 'kalimba', name: '🪘 卡林巴' },
    { id: 'ocarina', name: '🪈 陶笛' },
    { id: 'shakuhachi', name: '🪈 尺八' },
    { id: 'xun', name: '🪈 埙' },
    { id: 'sheng', name: '🪈 笙' },
    { id: 'morin', name: '🎻 马头琴' },
    { id: 'mandolin', name: '🪕 曼陀林' },
    { id: 'steeldrum', name: '🥁 钢鼓' },
    { id: 'theremin', name: '🌌 特雷门琴' },
    { id: 'marimba', name: '🎶 马林巴' },
    { id: 'clarinet', name: '🪈 单簧管' },
    { id: 'guzheng', name: '⚡ 古筝' },
    { id: 'pipa', name: '⚡ 琵琶' },
    { id: 'bianzhong', name: '🔔 编钟' },
    { id: 'harp', name: '🎼 竖琴' },
    { id: 'piccolo', name: '🎵 短笛' },
    { id: 'guitar', name: '🎸 吉他' },
    { id: 'bass', name: '🎸 贝斯' },
    { id: 'lyre', name: '🪶 里拉琴' },
    { id: 'flowzither', name: '🐉 流筝' },
    { id: 'recorder', name: '🪈 竖笛' },
    { id: 'panflute', name: '🪈 排箫' },
    { id: 'oboe', name: '🪈 双簧管' },
    { id: 'bassoon', name: '🪈 巴松' },
    { id: 'violin', name: '🎻 小提琴' },
    { id: 'viola', name: '🎻 中提琴' },
    { id: 'cello', name: '🎻 大提琴' },
    { id: 'sax', name: '🎷 萨克斯' },
    { id: 'trumpet', name: '🎺 小号' },
    { id: 'horn', name: '📯 圆号' },
    { id: 'synth', name: '🌌 合成器' }
  ];
  function markInstBtns(id) {
    var all = document.querySelectorAll('.inst-btn');
    for (var i = 0; i < all.length; i++) {
      all[i].classList.toggle('on', all[i].getAttribute('data-inst') === id);
    }
  }
  function selectInstrument(id) {
    state.instrument = id;
    state.instOverride = id;
    markInstBtns(id);
    try { localStorage.setItem('cz_inst', id); } catch (e) {}
    /* 键盘开着时换乐器，音高标记要跟着换（长笛/短笛整体升八度） */
    if (pianoDrawer && pianoDrawer.classList.contains('open')) buildPiano(state.keyRange || '13');
  }

  /* ---------- 三级菜单（设置） ---------- */
  var sheetNav = ['root'];
  function playHum() {
    if (!state.humNotes.length) { toast('还没有哼唱：先点「🎤 哼唱」哼几句', 4000); return; }
    Audio.ensure();
    var c = Audio.ctx();
    var t0 = c.currentTime + 0.12;
    var notes = state.humNotes.slice();
    var rel = notes[0].t;
    notes.forEach(function (n) {
      var when = t0 + Math.max(0, n.t - rel);
      Audio.note(n.midi, { when: when, vel: 0.85, wet: 0.4 });
      visQueue.push({ t: when, kind: 'note', midi: n.midi });
    });
    toast('▶ 回放哼唱（' + notes.length + ' 个音）', 2600);
  }
  function mkSub(parent, label, cls, fn) {
    var b = document.createElement('button');
    b.className = 'size-btn ' + (cls || '');
    b.textContent = label;
    b.addEventListener('click', fn);
    parent.appendChild(b);
    return b;
  }
  function mkItem(icon, label, value, fn) {
    var b = document.createElement('button');
    b.className = 'sheet-item';
    b.innerHTML = '<span>' + icon + ' ' + label + '</span><span class="v">' + (value || '') + ' ›</span>';
    b.addEventListener('click', fn);
    return b;
  }
  function sheetGo(id) { sheetNav.push(id); renderSheet(); }
  function sheetBack() { if (sheetNav.length > 1) { sheetNav.pop(); renderSheet(); } }
  function sourceLabel() {
    if (state.humOn) return '哼唱';
    if (state.micOn) return '外音';
    if (state.sysOn) return '系统声';
    if (state.musicOn) return '放歌';
    if (state.seqOn) return '天籁';
    return '未开启';
  }
  function instName(id) {
    for (var i = 0; i < INSTRUMENTS.length; i++) if (INSTRUMENTS[i].id === id) return INSTRUMENTS[i].name;
    return id;
  }
  function renderSheet() {
    var id = sheetNav[sheetNav.length - 1] || 'root';
    var titleEl = $('sheetTitle');
    if (titleEl) {
      titleEl.textContent = { root: '设置', sources: '音源', look: '外观', instruments: '音色', create: '创作', recdur: '录音时长', hum: '哼唱', genstyle: '生成风格' }[id] || '设置';
    }
    var backEl = $('sheetBack');
    if (backEl) backEl.hidden = sheetNav.length <= 1;
    var body = $('sheetBody');
    if (!body) return;
    body.innerHTML = '';

    if (id === 'root') {
      body.appendChild(mkItem('🎧', '音源', sourceLabel(), function () { sheetGo('sources'); }));
      body.appendChild(mkItem('🎹', '音色', instName(state.instrument), function () { sheetGo('instruments'); }));
      body.appendChild(mkItem('🎨', '外观', '配色 · 琴键', function () { sheetGo('look'); }));
      body.appendChild(mkItem('🎛', '创作', state.seqOn ? '播放中' : '生成 / 录音 / 曲库 / 哼唱', function () { sheetGo('create'); }));
    } else if (id === 'sources') {
      var box = document.createElement('div');
      box.className = 'sheet-sub';
      body.appendChild(box);
      mkSub(box, (state.micOn && !state.humOn) ? '🎤 外音 · 开' : '🎤 外音', (state.micOn && !state.humOn) ? 'on' : '', function () { toggleMic(); renderSheet(); });
      mkSub(box, state.sysOn ? '🎧 系统声 · 开' : '🎧 系统声', state.sysOn ? 'on' : '', function () { toggleSys(); renderSheet(); });
      mkSub(box, state.musicOn ? '🎵 停播' : '🎵 放歌', state.musicOn ? 'on' : '', function () { var mb = $('musicBtn'); if (mb) mb.click(); renderSheet(); });
      /* 整体音量 + 脑波音量 */
      var volWrap = document.createElement('div');
      volWrap.className = 'sheet-sub';
      function volSlider(label, val, onInput) {
        var row = document.createElement('label');
        row.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:11.5px;color:#cfd8e3;padding:4px 2px';
        row.appendChild(document.createTextNode(label));
        var inp = document.createElement('input');
        inp.type = 'range'; inp.min = 0; inp.max = 100; inp.value = Math.round(val * 100);
        inp.style.cssText = 'flex:1;accent-color:#ffd682;height:18px';
        var num = document.createElement('b');
        num.style.cssText = 'color:#ffe9b0;min-width:34px;text-align:right';
        num.textContent = Math.round(val * 100) + '%';
        inp.addEventListener('input', function () {
          var v = parseFloat(inp.value) / 100;
          num.textContent = Math.round(v * 100) + '%';
          onInput(v);
        });
        row.appendChild(inp); row.appendChild(num);
        return row;
      }
      volWrap.appendChild(volSlider('🔊 整体音量', state.masterVol, function (v) { setMasterVolume(v); }));
      volWrap.appendChild(volSlider('🧠 脑波音量', state.brainVol, function (v) { Brain.setVolume(v); }));
      box.appendChild(volWrap);
      mkSub(box, '🔇 整体静音：' + (state.masterMuted ? '开' : '关'), state.masterMuted ? 'on' : '', function () {
        toggleMasterMute();
        renderSheet();
      });
      mkSub(box, '🧠 脑波：' + (Brain.current() ? (WAVES[Brain.current()] || {}).name : '关'), Brain.current() ? 'on' : '', function () {
        if (Brain.current()) Brain.stop(); else Brain.toggle('alpha');
        renderSheet();
      });
      mkSub(box, '🪕 中国音色：' + (state.chineseTone ? '开' : '关'), state.chineseTone ? 'on' : '', function () {
        state.chineseTone = !state.chineseTone;
        try { localStorage.setItem('cz_chinese_tone', state.chineseTone ? '1' : '0'); } catch (e) {}
        renderSheet();
        toast(state.chineseTone ? '🪕 琵琶/古筝改用中国合成音色' : '🪕 琵琶/古筝改回采样音色', 2600);
      });
      mkSub(box, '🎯 432Hz 校准：' + ({ off: '关', rate: '变速', keep: '保速' }[state.tune432] || '关'), state.tune432 !== 'off' ? 'on' : '', function () {
        state.tune432 = state.tune432 === 'off' ? 'rate' : (state.tune432 === 'rate' ? 'keep' : 'off');
        try { localStorage.setItem('cz_tune432', state.tune432); } catch (e) {}
        if (state.musicOn) { stopMusic(); }
        renderSheet();
        toast(state.tune432 === 'off' ? '🎯 432Hz 校准已关闭' : (state.tune432 === 'rate'
          ? '🎯 变速校准：音高降到 432Hz，速度慢 1.8%（重新放歌生效）'
          : '🎯 保速校准：音高降到 432Hz，速度不变（重新放歌生效，处理需几秒）'), 3600);
      });
      mkSub(box, state.seqOn ? '✨ 停演' : '✨ 天籁', state.seqOn ? 'on' : '', function () { toggleSeq(); renderSheet(); });
      mkSub(box, state.humOn ? '🎤 哼唱 · 开' : '🎤 哼唱', state.humOn ? 'on' : '', function () { toggleHum(); renderSheet(); });
      var note = document.createElement('div');
      note.className = 'sheet-note';
      note.textContent = '「系统声」只在电脑 Chrome/Edge 共享音频时可用，手机浏览器一般不支持。';
      body.appendChild(note);
    } else if (id === 'look') {
      var row1 = document.createElement('div');
      row1.className = 'sheet-sub';
      THEMES.forEach(function (t) {
        var b = document.createElement('button');
        b.className = 'swatch' + (state.themeId === t.id ? ' on' : '');
        b.setAttribute('data-theme', t.id);
        b.title = t.name;
        b.style.background = 'radial-gradient(circle at 35% 30%,' + t.accent2 + ',' + t.accent + ' 72%)';
        b.addEventListener('click', function () { applyTheme(t.id, true); renderSheet(); });
        row1.appendChild(b);
      });
      body.appendChild(row1);
      var row2 = document.createElement('div');
      row2.className = 'sheet-sub';
      ['13', '25', '49', '88'].forEach(function (k) {
        mkSub(row2, k + ' 键', state.keyRange === k ? 'on' : '', function () { selectKeys(k); renderSheet(); });
      });
      body.appendChild(row2);

      var pnote = document.createElement('div');
      pnote.className = 'sheet-note';
      pnote.textContent = '点阵与形态（让每颗粒子听懂音乐）';
      body.appendChild(pnote);
      var rowP = document.createElement('div');
      rowP.className = 'sheet-sub';
      mkSub(rowP, state.musicDots ? '听音乐：开' : '听音乐：关', state.musicDots ? 'on' : '', function () {
        state.musicDots = !state.musicDots;
        try { localStorage.setItem('cz_music_dots', state.musicDots ? '1' : '0'); } catch (e) {}
        toast(state.musicDots ? '点阵会跟着和弦一起亮、一起变色' : '点阵回到自由闪烁', 2000);
        renderSheet();
      });
      body.appendChild(rowP);
      var rowM = document.createElement('div');
      rowM.className = 'sheet-sub';
      body.appendChild(rowM);
      var rowB = document.createElement('div');
      rowB.className = 'sheet-sub';
      rowB.style.alignItems = 'center';
      var labB = document.createElement('span');
      labB.style.cssText = 'font-size:12px;color:var(--muted);margin-right:8px;white-space:nowrap';
      labB.textContent = '亮度 ' + (state.bright || 1.5).toFixed(2);
      var rgB = document.createElement('input');
      rgB.type = 'range'; rgB.min = '0.7'; rgB.max = '2.2'; rgB.step = '0.05';
      rgB.value = String(state.bright || 1.5);
      rgB.style.cssText = 'flex:1;accent-color:var(--accent)';
      rgB.addEventListener('input', function () {
        state.bright = parseFloat(rgB.value);
        labB.textContent = '亮度 ' + state.bright.toFixed(2);
        try { localStorage.setItem('cz_bright', String(state.bright)); } catch (e) {}
      });
      rowB.appendChild(labB); rowB.appendChild(rgB);
      body.appendChild(rowB);
      var rowS = document.createElement('div');
      rowS.className = 'sheet-sub';
      [0, 3, 4, 5, 6, 8, 12].forEach(function (n) {
        mkSub(rowS, n ? n + ' 边形' : '圆形', state.polySides === n ? 'on' : '', function () {
          state.polySides = n;
          try { localStorage.setItem('cz_poly_sides', String(n)); } catch (e) {}
          renderSheet();
        });
      });
      body.appendChild(rowS);

      var note = document.createElement('div');
      note.className = 'sheet-note';
      note.textContent = '四季配色';
      body.appendChild(note);
      var row3 = document.createElement('div');
      row3.className = 'sheet-sub';
      [{ id: 'cycle', name: '四季轮换', css: 'linear-gradient(90deg,#7ee8a2,#35e0c0,#ffd166,#bfe6ff)' }].concat(
        Object.keys(SEASONS).map(function (k) { return { id: k, name: SEASONS[k].name, css: SEASONS[k].css }; })
      ).forEach(function (o) {
        var b = document.createElement('button');
        b.className = 'size-btn' + (state.season === o.id ? ' on' : '');
        b.textContent = o.name;
        b.style.backgroundImage = o.css;
        b.style.color = o.id === 'winter' ? '#123' : '#111';
        b.style.textShadow = 'none';
        b.addEventListener('click', function () { applySeason(o.id); renderSheet(); });
        row3.appendChild(b);
      });
      body.appendChild(row3);

      var bgnote = document.createElement('div');
      bgnote.className = 'sheet-note';
      bgnote.textContent = '大背景';
      body.appendChild(bgnote);
      var rowbg = document.createElement('div');
      rowbg.className = 'sheet-sub';
      [{ id: 'season', name: '四季渐变' }, { id: 'image', name: '自设图片' }, { id: 'black', name: '纯黑' }].forEach(function (o) {
        var b = document.createElement('button');
        b.className = 'size-btn' + (state.bgMode === o.id ? ' on' : '');
        b.textContent = o.name;
        b.addEventListener('click', function () {
          if (o.id === 'image') {
            var fi = document.getElementById('bgImageInput');
            if (fi) fi.click();
            return;
          }
          state.bgMode = o.id;
          try { localStorage.setItem('cz_bgmode', o.id); } catch (e) {}
          renderSheet();
        });
        rowbg.appendChild(b);
      });
      var delbg = document.createElement('button');
      delbg.className = 'size-btn';
      delbg.textContent = '清除图片';
      delbg.addEventListener('click', function () {
        state.bgMode = 'black'; bgTex = null;
        document.body.classList.remove('light-mode');
        try { localStorage.removeItem('cz_bgmode'); localStorage.removeItem('cz_bgimage'); } catch (e) {}
        renderSheet();
      });
      rowbg.appendChild(delbg);
      body.appendChild(rowbg);
    } else if (id === 'instruments') {
      var rowi = document.createElement('div');
      rowi.className = 'sheet-sub';
      INSTRUMENTS.forEach(function (ins) {
        var b = document.createElement('button');
        b.className = 'size-btn inst-btn' + (state.instrument === ins.id ? ' on' : '');
        b.setAttribute('data-inst', ins.id);
        b.textContent = ins.name;
        b.addEventListener('click', function () { selectInstrument(ins.id); renderSheet(); });
        rowi.appendChild(b);
      });
      body.appendChild(rowi);
    } else if (id === 'create') {
      /* 侧边栏式布局：左分区，右内容 */
      var cw = document.createElement('div');
      cw.className = 'cw-wrap';
      var rail = document.createElement('div');
      rail.className = 'cw-rail';
      var cwBody = document.createElement('div');
      cwBody.className = 'cw-body';
      cw.appendChild(rail); cw.appendChild(cwBody);
      body.appendChild(cw);

      var CW_SECS = [
        { id: 'gen', label: '✨ 生成' },
        { id: 'lib', label: '📚 曲库' },
        { id: 'play', label: '🎼 演奏' },
        { id: 'rec', label: '⏺ 录音' }
      ];
      var cwCur = 'gen';
      var humOpen = false;

      function cwItem(icon, title, sub, fn) {
        var el = mkItem(icon, title, sub, fn);
        el.style.width = '100%';
        return el;
      }
      function cwPair(a, b) {
        var g = document.createElement('div');
        g.className = 'cw-pair';
        g.appendChild(a); g.appendChild(b);
        return g;
      }
      function renderCwBody() {
        cwBody.innerHTML = '';
        if (cwCur === 'gen') {
          cwBody.appendChild(cwItem('🎲', '换一首', '生成并存入曲库', function () { restartSeq(); }));
          cwBody.appendChild(cwPair(
            cwItem('🎨', '生成风格', state.genStyle === 'auto' ? '自动随机' : styleById(state.genStyle).name, function () { sheetGo('genstyle'); }),
            cwItem('🎚', '风格微调', '速度 / 灵动度 / 律动…', function () { closeSheet(); if (window.__twOpen) window.__twOpen(); })
          ));
        } else if (cwCur === 'lib') {
          cwBody.appendChild(cwPair(
            cwItem('📚', '曲库', (library.length || 0) + ' 首', function () { closeSheet(); libFilter = 'all'; openLibrary(); }),
            cwItem('🧘', '冥想曲', '曲库里的冥想作品', function () { closeSheet(); libFilter = 'med'; openLibrary(); })
          ));
        } else if (cwCur === 'play') {
          cwBody.appendChild(cwItem('🎼', '简谱演奏', '输入数字谱，用琵琶/古筝演奏', function () { closeSheet(); if (window.__jpOpen) window.__jpOpen(); }));
          cwBody.appendChild(cwItem('🎤', state.humOn ? '哼唱 · 开' : '哼唱录音', humOpen ? '收起' : '点开操作', function () {
            humOpen = !humOpen;
            renderCwBody();
          }));
          var hs = document.createElement('div');
          hs.className = 'cw-sub';
          hs.hidden = !humOpen;
          hs.appendChild(cwItem('🎙', state.humOn ? '关闭收音' : '开启收音', state.humOn ? '正在收音' : '', function () { toggleHum(); renderCwBody(); }));
          hs.appendChild(cwItem('▶', '回放哼唱', state.humNotes.length ? state.humNotes.length + ' 个音' : '还没有', function () { playHum(); }));
          hs.appendChild(cwItem('💾', '保存哼唱 MIDI', '', function () { saveHumMidi(); }));
          hs.appendChild(cwItem('🗑', '清除哼唱', '', function () {
            state.humNotes = []; state.humLastMidi = 0; renderCwBody(); toast('已清除哼唱', 1800);
          }));
          cwBody.appendChild(hs);
        } else if (cwCur === 'rec') {
          cwBody.appendChild(cwItem(rec.active ? '⏹' : '⏺', rec.active ? '停止并保存' : '录音',
            rec.active ? '录制中' : (state.recSecs ? state.recSecs + ' 秒' : '手动'), function () {
              if (rec.active) { stopRec(); } else { startRec(state.recSecs); }
              renderCwBody();
            }));
          cwBody.appendChild(cwItem('⏱', '录音时长', state.recSecs ? state.recSecs + ' 秒' : '手动', function () { sheetGo('recdur'); }));
          cwBody.appendChild(cwItem('🎼', 'TTA 编曲', '需要 TTA 服务', function () { humTTAGenerate(); }));
        }
      }
      CW_SECS.forEach(function (sec) {
        var b = document.createElement('button');
        b.textContent = sec.label;
        b.className = cwCur === sec.id ? 'on' : '';
        b.addEventListener('click', function () {
          cwCur = sec.id;
          Array.prototype.forEach.call(rail.children, function (x) { x.className = ''; });
          b.className = 'on';
          renderCwBody();
        });
        rail.appendChild(b);
      });
      renderCwBody();
    } else if (id === 'genstyle') {
      var rowg = document.createElement('div');
      rowg.className = 'sheet-sub';
      mkSub(rowg, '自动随机', state.genStyle === 'auto' ? 'on' : '', function () {
        state.genStyle = 'auto';
        renderSheet();
      });
      STYLES.forEach(function (st) {
        if (st.custom) return;
        mkSub(rowg, st.icon + ' ' + st.name, state.genStyle === st.id ? 'on' : '', function () {
          state.genStyle = st.id;
          applyStyleVibe(st);
          renderSheet();
        });
      });
      body.appendChild(rowg);

      /* 自建风格（与预设分开） */
      var cusList = customStylesList();
      if (cusList.length) {
        var noteC = document.createElement('div');
        noteC.className = 'sheet-note';
        noteC.textContent = '🧩 自建风格';
        body.appendChild(noteC);
        var rowC = document.createElement('div');
        rowC.className = 'sheet-sub';
        cusList.forEach(function (def) {
          var st = styleById(def.id);
          var wrap = document.createElement('div');
          wrap.style.cssText = 'display:flex;align-items:center;gap:6px';
          var main = mkSub(wrap, '🧩 ' + def.name, state.genStyle === def.id ? 'on' : '', function () {
            state.genStyle = def.id;
            applyStyleVibe(st);
            renderSheet();
          });
          var del = document.createElement('button');
          del.textContent = '🗑';
          del.style.cssText = 'border:1px solid var(--stroke);background:rgba(255,255,255,.05);color:var(--muted);border-radius:8px;padding:6px 9px;font-size:12px';
          del.addEventListener('click', function (e) {
            e.stopPropagation();
            deleteCustomStyle(def.id);
            renderSheet();
            toast('已删除自建风格「' + esc(def.name) + '」', 2000);
          });
          wrap.appendChild(del);
          rowC.appendChild(wrap);
        });
        body.appendChild(rowC);
      } else {
        var noteC2 = document.createElement('div');
        noteC2.className = 'sheet-note';
        noteC2.textContent = '🧩 还没有自建风格：去「风格微调」里调好参数后点「另存为自建风格」。';
        body.appendChild(noteC2);
      }
      var ng0 = document.createElement('div');
      ng0.className = 'sheet-note';
      ng0.textContent = '统一氛围：和谐 · 生命力 · 进化 · 爱（全部灵感取自大自然）。';
      body.appendChild(ng0);
      var ng = document.createElement('div');
      ng.className = 'sheet-note';
      var curStyle = (state.genStyle && state.genStyle !== 'auto') ? styleById(state.genStyle) : null;
      ng.textContent = curStyle
        ? (curStyle.desc + ' · A4=432Hz')
        : '自动随机 · A4=432Hz';
      body.appendChild(ng);
    } else if (id === 'recdur') {
      var rowd = document.createElement('div');
      rowd.className = 'sheet-sub';
      [[15, '15 秒'], [30, '30 秒'], [60, '60 秒'], [0, '手动']].forEach(function (d) {
        mkSub(rowd, d[1], state.recSecs === d[0] ? 'on' : '', function () {
          state.recSecs = d[0];
          try { localStorage.setItem('cz_recsecs', String(d[0])); } catch (e) {}
          renderSheet();
        });
      });
      body.appendChild(rowd);
      var note2 = document.createElement('div');
      note2.className = 'sheet-note';
      note2.textContent = '手动模式下，再点一次「录音」才会停止并保存。';
      body.appendChild(note2);
    } else if (id === 'hum') {
      var info = document.createElement('div');
      info.className = 'sheet-note';
      info.textContent = state.humNotes.length ? ('已录 ' + state.humNotes.length + ' 个音，可以先回放听听，满意再保存 MIDI。') : '还没有录音：先点「🎤 哼唱」哼几句。';
      body.appendChild(info);
      var rowh = document.createElement('div');
      rowh.className = 'sheet-sub';
      mkSub(rowh, state.humOn ? '🎤 哼唱 · 开' : '🎤 哼唱', state.humOn ? 'on' : '', function () { toggleHum(); renderSheet(); });
      mkSub(rowh, '▶ 回放', '', function () { playHum(); });
      mkSub(rowh, rec.active ? '⏹ 停止并保存' : '⏺ 录音', rec.active ? 'on' : '', function () {
        if (rec.active) stopRec(); else startRec(state.recSecs);
        renderSheet();
      });
      mkSub(rowh, '⏱ 录音时长', '', function () { sheetGo('recdur'); });
      mkSub(rowh, '🎼 TTA 编曲', '', function () { humTTAGenerate(); });
      mkSub(rowh, '💾 保存 MIDI', '', function () { saveHumMidi(); });
      mkSub(rowh, '🗑 清除', '', function () {
        state.humNotes = [];
        state.humLastMidi = 0;
        renderSheet();
        toast('已清除哼唱', 2000);
      });
      body.appendChild(rowh);
    }
  }
  function openSheet() { sheetNav = ['root']; renderSheet(); if ($('sheet')) $('sheet').classList.add('on'); }
  function closeSheet() { if ($('sheet')) $('sheet').classList.remove('on'); }

  function markSizeBtns(k) {
    var all = document.querySelectorAll('.size-btn');
    for (var i = 0; i < all.length; i++) all[i].classList.toggle('on', all[i].getAttribute('data-keys') === k);
  }
  function selectKeys(k) {
    if (!RANGES[k]) return;
    buildPiano(k);
    markSizeBtns(k);
  }

  /* ===== 双层结构：极简主屏 + 工作台 ===== */
  var uiSimple = true;
  try { var um = localStorage.getItem('cz_ui_mode'); if (um === 'full') uiSimple = false; } catch (e) {}
  function applyUiMode() {
    document.body.classList.toggle('simple-ui', uiSimple);
    var btn = $('wbMode');
    if (btn) btn.textContent = uiSimple ? '切换到完整界面' : '切回极简界面';
    /* 音色按钮：极简放在工作台前；完整界面挂到顶栏最右（右上角） */
    var ipb = $('instPickBtn');
    var wbb = $('wbBtn');
    var bar = document.querySelector('#top-bar .bar');
    if (ipb) {
      if (uiSimple && wbb && wbb.parentNode) wbb.parentNode.insertBefore(ipb, wbb);
      else if (bar) bar.appendChild(ipb);
    }
    if (window.__syncInstBtn) setTimeout(window.__syncInstBtn, 0);
  }
  function setUiMode(simple) {
    uiSimple = !!simple;
    try { localStorage.setItem('cz_ui_mode', uiSimple ? 'simple' : 'full'); } catch (e) {}
    applyUiMode();
    toast(uiSimple ? '已切到极简界面（工作台仍可进）' : '已切到完整界面', 2000);
  }

  /* 极简模式的音色选择器（弹出网格，替代原来的小下拉） */
  (function () {
    var pnl = $('instPick'), grid = $('ipGrid'), btn = $('instPickBtn');
    if (!pnl || !grid || !btn) return;
    function syncBtn() {
      var n = instName(state.instrument || 'piano');
      var simple = document.body.classList.contains('simple-ui');
      btn.textContent = simple ? n : '🎼';
      btn.title = '音色：' + n;
    }
    function renderGrid() {
      grid.innerHTML = '';
      function addInst(ins) {
        var b = document.createElement('button');
        b.textContent = ins.name;
        b.className = (state.instrument === ins.id) ? 'on' : '';
        b.addEventListener('click', function () {
          if (typeof selectInstrument === 'function') selectInstrument(ins.id);
          else {
            state.instrument = ins.id;
            if (typeof orig !== 'undefined' && orig.on) orig.inst = ins.id;
          }
          syncBtn(); renderGrid();
          toast('🎹 已换成 ' + ins.name, 1500);
          setTimeout(function () { pnl.hidden = true; }, 160);
        });
        grid.appendChild(b);
      }
      INST_CATS.forEach(function (cat) {
        var sec = document.createElement('div');
        sec.className = 'ip-sec';
        sec.textContent = cat.icon + ' ' + cat.name;
        grid.appendChild(sec);
        cat.insts.forEach(function (id) {
          for (var i = 0; i < INSTRUMENTS.length; i++) if (INSTRUMENTS[i].id === id) { addInst(INSTRUMENTS[i]); return; }
        });
      });
      /* 兜底：没归类的音色也列出来 */
      INSTRUMENTS.forEach(function (ins) { if (!INST_CAT_MAP[ins.id]) addInst(ins); });
    }
    btn.addEventListener('click', function () {
      renderGrid();
      pnl.hidden = false;
    });
    $('ipClose').addEventListener('click', function () { pnl.hidden = true; });
    pnl.addEventListener('click', function (e) { if (e.target === pnl) pnl.hidden = true; });
    syncBtn();
    window.__syncInstBtn = syncBtn;
  })();

  /* 工作台 */
  (function () {
    var pnl = $('wbPanel');
    if (!pnl) return;
    function close() { pnl.hidden = true; }
    $('wbClose').addEventListener('click', close);
    pnl.addEventListener('click', function (e) { if (e.target === pnl) close(); });
    Array.prototype.forEach.call(pnl.querySelectorAll('[data-wb]'), function (b) {
      b.addEventListener('click', function () {
        var act = b.getAttribute('data-wb');
        close();
        if (act === 'new') { restartSeq(); }
        else if (act === 'style') { openSheet(); sheetGo('genstyle'); }
        else if (act === 'tweak') { if (window.__twOpen) window.__twOpen(); }
        else if (act === 'lib') { openLibrary(); }
        else if (act === 'medlib') { libFilter = 'med'; openLibrary(); }
        else if (act === 'game') { if ($('gameBtn')) $('gameBtn').click(); }
        else if (act === 'med') { if ($('medBtn')) $('medBtn').click(); }
        else if (act === 'jp') { if (window.__jpOpen) window.__jpOpen(); }
        else if (act === 'piano') { if ($('pianoBtn')) $('pianoBtn').click(); }
        else if (act === 'ab') { if (window.__abOpen) window.__abOpen(); }
        else if (act === 'look') { openSheet(); sheetGo('look'); }
        else if (act === 'full') { openSheet(); }
        else if (act === 'help') { var h = $('help'); if (h) h.classList.add('on'); }
      });
    });
    Array.prototype.forEach.call(pnl.querySelectorAll('.wb-waves [data-wave]'), function (b) {
      b.addEventListener('click', function () {
        if (window.Brain) Brain.toggle(b.getAttribute('data-wave'));
        setTimeout(syncWbWaves, 120);
      });
    });
    $('wbMode').addEventListener('click', function () { setUiMode(!uiSimple); });
    $('wbBtn').addEventListener('click', function () {
      pnl.hidden = false;
      syncWbWaves();
    });
    function syncWbWaves() {
      var cur = window.Brain ? Brain.current() : null;
      Array.prototype.forEach.call(pnl.querySelectorAll('.wb-waves [data-wave]'), function (b) {
        b.classList.toggle('on', b.getAttribute('data-wave') === cur);
      });
    }
    window.__wbSyncWaves = syncWbWaves;
  })();
  applyUiMode();

  $('styleBtn').addEventListener('click', openSheet);
  if ($('sheetBack')) $('sheetBack').addEventListener('click', sheetBack);
  if ($('sheetClose')) $('sheetClose').addEventListener('click', closeSheet);
  if ($('sheet')) {
    $('sheet').addEventListener('click', function (e) {
      if (e.target === $('sheet')) closeSheet();
    });
  }


  /* 电脑键盘也能弹 */
  var KEYCODE = { KeyA: 60, KeyW: 61, KeyS: 62, KeyE: 63, KeyD: 64, KeyF: 65, KeyT: 66, KeyG: 67, KeyY: 68, KeyH: 69, KeyU: 70, KeyJ: 71, KeyK: 72 };
  window.addEventListener('keydown', function (e) {
    if (e.repeat) return;
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    var midi = KEYCODE[e.code];
    if (midi != null) { e.preventDefault(); pressKey(midi); }
  });

  /* ============================================================
   * 交互：旋转 / 缩放 / 轻点隐藏
   * ============================================================ */
  var pointers = new Map();
  var pinchDist = 0, dragDist = 0, dragStart = 0;

  canvas.addEventListener('pointerdown', function (e) {
    canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragDist = 0;
    dragStart = performance.now();
    if (pointers.size === 2) {
      var p = [];
      pointers.forEach(function (v) { p.push(v); });
      pinchDist = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
    }
    lastInteract = performance.now();
  });

  canvas.addEventListener('pointermove', function (e) {
    if (!pointers.has(e.pointerId)) return;
    var prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    lastInteract = performance.now();

    if (pointers.size === 1) {
      var dx = e.clientX - prev.x, dy = e.clientY - prev.y;
      dragDist += Math.abs(dx) + Math.abs(dy);
      cam.tTheta -= dx * 0.0055;
      cam.tPhi = clamp(cam.tPhi + dy * 0.0045, 0.1, 1.4);
    } else if (pointers.size === 2) {
      var p = [];
      pointers.forEach(function (v) { p.push(v); });
      var d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      if (pinchDist > 0) { cam.tDist = clamp(cam.tDist * (pinchDist / d), 10, 120); cam.userZoom = true; }
      pinchDist = d;
      dragDist += 20;
    }
  });

  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (pointers.size === 0) {
      var isTap = dragDist < 9 && performance.now() - dragStart < 380;
      if (isTap) togglePin();
    }
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    cam.tDist = clamp(cam.tDist * Math.exp(e.deltaY * 0.0012), 10, 120);
    cam.userZoom = true;
    lastInteract = performance.now();
  }, { passive: false });

  /* ============================================================
   * 界面显隐
   * ============================================================ */
  var uiTimer = 0, pinned = false;
  var meterFill = $('meterFill');
  function showUI(auto) {
    document.body.classList.remove('ui-hidden');
    clearTimeout(uiTimer);
    if (auto !== false && !pinned) {
      uiTimer = setTimeout(function () {
        if (!pinned) document.body.classList.add('ui-hidden');
      }, 4500);
    }
  }
  function togglePin() {
    pinned = !pinned;
    if (pinned) showUI(false);
    else showUI(true);
    toast(pinned ? '面板已固定 · 再轻点画面恢复' : '面板将自动隐藏', 1800);
  }
  showUI(true);

  var hintEl = $('hint');
  setTimeout(function () { hintEl.classList.add('gone'); }, 6500);

  /* ============================================================
   * 说明面板
   * ============================================================ */
  var help = $('help');
  $('helpBtn').addEventListener('click', function () { help.classList.add('on'); });
  $('helpClose').addEventListener('click', function () { help.classList.remove('on'); });
  help.addEventListener('click', function (e) { if (e.target === help) help.classList.remove('on'); });
  window.addEventListener('keydown', function (e) { if (e.key === 'Escape') help.classList.remove('on'); });

  /* ============================================================
   * 兼容性 · 性能自适应 · 分享
   * ============================================================ */
  var fullBtn = $('fullBtn');
  var fsEl = document.documentElement;
  var reqFS = fsEl.requestFullscreen || fsEl.webkitRequestFullscreen || fsEl.mozRequestFullScreen;
  if (!reqFS) {
    fullBtn.style.display = 'none';
  } else {
    fullBtn.addEventListener('click', function () {
      try {
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          var ex = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen;
          ex.call(document);
        } else {
          var pr = reqFS.call(fsEl);
          if (pr && pr['catch']) pr['catch'](function () { toast('这个浏览器不支持全屏'); });
        }
      } catch (e) {
        toast('这个浏览器不支持全屏');
      }
    });
  }

  /* 帧率掉下去时自动减负：先关辉光，再降分辨率 */
  var quality = 2, fpsAcc = 0, fpsN = 0, lowFps = 0;
  function adaptQuality(dt) {
    fpsAcc += dt; fpsN++;
    if (fpsAcc < 1.2) return;
    var fps = fpsN / fpsAcc;
    fpsAcc = 0; fpsN = 0;
    if (fps < 42) {
      lowFps++;
      if (lowFps >= 2 && quality > 0) {
        lowFps = 0;
        quality--;
        if (quality === 1) HALO = false;
        else if (quality === 0) { dprCap = 1.4; resize(); }
      }
    } else {
      lowFps = 0;
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    var c = Audio.ctx();
    if (c && c.state === 'suspended') { try { c.resume(); } catch (e) {} }
  });

  $('shareBtn').addEventListener('click', function () {
    var url = location.href;
    if (location.protocol === 'file:' || location.protocol === 'data:') {
      toast('本地文件不能直接变成分享链接。<br>把 .html 上传到 GitHub Pages / Netlify Drop 拿到 https 链接，就能分享到微信打开了。', 9000);
      return;
    }
    if (navigator.share) {
      var pr = navigator.share({ title: '432Hz 音流学 · 万物共振', text: '会跟着音乐共振的克拉尼图形', url: url });
      if (pr && pr['catch']) pr['catch'](function () {});
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () {
        toast('链接已复制，粘贴到微信即可');
      }, function () { toast(url, 9000); });
      return;
    }
    toast(url, 9000);
  });

  /* ============================================================
   * 渲染循环
   * ============================================================ */
  var rgb = [0, 0.9, 1];
  var lastT = 0;

  function tick(dt) {
    if (!GL_OK) return;
    state.time += dt;
    var t = state.time;

    if (state.modeDirty) {
      state.modeDirty = false;
      setMode(state.modeA, state.modeB, state.modeFrac);
    }
    if (state.transMix < 1) {
      var mixSpeed = (state.micOn || state.musicOn) ? dt * 7.0 : dt * 3.2;
      state.transMix = Math.min(1, state.transMix + mixSpeed);
    }

    /* ---- 音频分析：麦克风 / 本地音乐 ---- */
    var live = (state.micOn || state.musicOn || state.sysOn) && analyser && audioData;
    if (live) {
      var liveCtx = Audio.ctx();
      if (liveCtx && liveCtx.state === 'suspended') { try { liveCtx.resume(); } catch (e) {} }
      analyser.getByteFrequencyData(audioData);
      if (analyser.getFloatTimeDomainData && audioTime) analyser.getFloatTimeDomainData(audioTime);
      var ac = Audio.ctx();
      var binHz = (ac ? ac.sampleRate : 44100) / analyser.fftSize;
      var bass = bandEnergy(audioData, binHz, 40, 250);
      var mid = bandEnergy(audioData, binHz, 250, 2000);
      var high = bandEnergy(audioData, binHz, 2000, 9000);
      var pi0 = Math.max(1, Math.floor(40 / binHz));
      var pi1 = Math.min(audioData.length - 1, Math.ceil(250 / binHz));
      var peak = 0, pi;
      for (pi = pi0; pi <= pi1; pi++) { var pv = audioData[pi] / 255; if (pv > peak) peak = pv; }
      var bassEnergy = Math.max(peak * 0.85, bass);
      var raw = bassEnergy * 0.95 + mid * 0.3 + high * 0.12;

      /* 自动增益：小声外放也能跟上，大声不爆 */
      state.gainPeak = Math.max(raw, state.gainPeak * Math.exp(-dt * 0.4), 0.02);
      var gain = clamp(0.9 / state.gainPeak, 0.8, 25);
      var lvl = clamp(raw * gain, 0, 1.3);
      state.level += (lvl - state.level) * Math.min(1, dt * 16);

      /* 节拍检测：低频能量突增（onset）+ BPM 估算 */
      var flux = Math.max(0, bassEnergy - state.prevBass);
      state.prevBass = bassEnergy;
      state.fluxHist.push(flux);
      if (state.fluxHist.length > 32) state.fluxHist.shift();
      var avgFlux = 0, bi;
      for (bi = 0; bi < state.fluxHist.length; bi++) avgFlux += state.fluxHist[bi];
      avgFlux /= state.fluxHist.length;
      var nowMs = performance.now();
      if (flux > Math.max(0.012, avgFlux * 1.55) && flux > 0.03 && nowMs - state.lastBeat > 185) {
        state.lastBeat = nowMs;
        state.beatEnv = Math.min(1.7, state.beatEnv + 0.9);
        state.wave = 0;
        state.waveAmp = Math.min(1.3, state.waveAmp + 1.0);
        state.beatTimes.push(nowMs);
        if (state.beatTimes.length > 9) state.beatTimes.shift();
        if (state.beatTimes.length >= 4) {
          var sumGap = 0, nGap = 0, gi;
          for (gi = 1; gi < state.beatTimes.length; gi++) {
            var gp = state.beatTimes[gi] - state.beatTimes[gi - 1];
            if (gp > 260 && gp < 1400) { sumGap += gp; nGap++; }
          }
          if (nGap) {
            var est = 60000 / (sumGap / nGap);
            if (est > 55 && est < 200) state.bpm = state.bpm ? state.bpm * 0.65 + est * 0.35 : est;
          }
        }
      }

      /* 声音 → 频率：频谱质心（按能量加权）换算成 Hz，平滑后直接驱动图形 */
      var cenNum = 0, cenDen = 0, kk;
      for (kk = 1; kk < audioData.length; kk++) {
        var mm = audioData[kk];
        if (mm <= 1) continue;
        cenNum += kk * mm;
        cenDen += mm;
      }
      if (cenDen > 0) {
        var cenHz = (cenNum / cenDen) * binHz * 1.15;
        cenHz = clamp(cenHz, 0, 1000000);
        var nyq = (ac ? ac.sampleRate : 44100) / 2;
        /* 宽频扫描：全局最强峰 + 次声段(1–25Hz) + 高频段(5kHz 以上) 同时统计 */
        var peakAll = 0, peakAllBin = 1, peakLow = 0, peakLowBin = 0, peakHigh = 0, peakHighBin = 0;
        for (var pb = 1; pb < audioData.length - 1; pb++) {
          var mv = audioData[pb];
          var fpb = pb * binHz;
          if (mv > peakAll) { peakAll = mv; peakAllBin = pb; }
          if (fpb < 25 && mv > peakLow) { peakLow = mv; peakLowBin = pb; }
          if (fpb > 5000 && mv > peakHigh) { peakHigh = mv; peakHighBin = pb; }
        }
        function interpHz(bin) {
          if (!bin) return 0;
          var a0 = audioData[bin - 1] || 0, a1 = audioData[bin], a2 = audioData[bin + 1] || 0;
          var dnm = a0 - 2 * a1 + a2;
          var dl = Math.abs(dnm) > 1e-6 ? 0.5 * (a0 - a2) / dnm : 0;
          if (dl > 0.5) dl = 0.5; if (dl < -0.5) dl = -0.5;
          return Math.max(0, (bin + dl) * binHz);
        }
        var pitchOk = state.pitchConf > 0.45 && state.pitchHz > 0;
        var hzPeak = interpHz(peakAllBin);
        var hzLow = interpHz(peakLowBin);
        var hzHigh = interpHz(peakHighBin);
        var hz;
        if (peakLow > 0 && peakLow >= peakAll * 0.85 && hzLow > 0 && hzLow < 25) {
          hz = hzLow;                                  /* 次声主导（鲸歌/次声源） */
        } else if (peakHigh > 0 && peakHigh >= peakAll * 0.9 && hzHigh > 1000) {
          hz = hzHigh;                                 /* 高频/超声成分主导（蝙蝠等） */
        } else if (pitchOk && state.pitchHz < 1200) {
          hz = state.pitchHz;                           /* 乐音基频 */
        } else if (peakAll > 12) {
          hz = hzPeak;                                  /* 全频带最强峰（含 >7kHz） */
        } else {
          hz = cenHz;
        }
        hz = clamp(hz, 0, nyq);
        if (!state.audioHz) state.audioHz = hz;
        var follow = pitchOk ? Math.min(1, dt * 9) : Math.min(1, dt * 4);
        state.audioHz += (hz - state.audioHz) * follow;
        var nowF = performance.now();
        if (!state.humOn && nowF - state.lastFreqPush > 110 && Math.abs(state.audioHz - state.freq) > Math.max(0.6, state.freq * 0.02)) {
          state.lastFreqPush = nowF;
          setFreq(state.audioHz);
        }
      }

      /* 高频占比 → 色相偏移（声音越亮，颜色越暖） */
      var highRatio = clamp(((mid * 0.6 + high * 0.6) / (bass + 0.002)) * 0.35, 0, 1);
      state.centroid += (highRatio - state.centroid) * Math.min(1, dt * 3.5);

      /* ---- AI 声音识别 + 哼唱转音符（约 9Hz 更新，省性能） ---- */
      var featNow = performance.now();
      if (featNow - state.lastAiT > 105) {
        state.lastAiT = featNow;
        var rms = 0, zc = 0, ti;
        if (audioTime) {
          for (ti = 0; ti < audioTime.length; ti++) {
            var tv = audioTime[ti];
            rms += tv * tv;
            if (ti > 0 && ((tv >= 0) !== (audioTime[ti - 1] >= 0))) zc++;
          }
          rms = Math.sqrt(rms / audioTime.length);
          var zcr = zc / audioTime.length;
          var dsN = Math.min(pitchBuf.length, audioTime.length >> 1), di;
          for (di = 0; di < dsN; di++) pitchBuf[di] = audioTime[di * 2] || 0;
          var p = detectPitch(pitchBuf, (ac ? ac.sampleRate : 44100) / 2);
          if (p.conf > 0.35 && p.hz > 55 && p.hz < 1200) {
            state.pitchHz = state.pitchHz ? state.pitchHz * 0.62 + p.hz * 0.38 : p.hz;
            state.pitchConf = state.pitchConf * 0.6 + p.conf * 0.4;
          } else {
            state.pitchHz *= 0.9;
            state.pitchConf *= 0.82;
          }
          state.rms = rms;

          /* 频谱质心与平坦度 */
          var cenN = 0, cenD = 0, logS = 0, linS = 0, cnt = 0, qi;
          for (qi = 1; qi < audioData.length; qi++) {
            var mg = audioData[qi];
            cenN += qi * mg;
            cenD += mg;
            if (mg > 0) { logS += Math.log(mg); linS += mg; cnt++; }
          }
          var centroidHz = cenD > 0 ? (cenN / cenD) * binHz : 0;
          var flatness = (cnt > 5 && linS > 0) ? Math.exp(logS / cnt) / (linS / cnt) : 0;
          var cls = classifySound({
            rms: rms, zcr: zcr, centroid: centroidHz, flatness: flatness,
            flux: flux, bassRatio: bassEnergy / (rms + 0.001), pitchHz: state.pitchHz, pitchConf: state.pitchConf
          });
          state.aiLabel = cls.label;
          state.aiConf = cls.conf;

          /* 哼唱 → 五声音阶配乐（稳定 180ms 才记一个音，避免抖动刷屏） */
          if (state.humOn) {
            var humStable = state.pitchConf > 0.55 && state.pitchHz > 65 && state.pitchHz < 800;
            if (humStable) {
              state.humLastActive = featNow;
              var hMidi = Math.round(69 + 12 * Math.log2(state.pitchHz / 432));
              var q = quantizePenta(hMidi);
              if (state.humLastMidi) {
                var dSem = Math.abs(q - state.humLastMidi);
                if (dSem === 0 || dSem === 12 || dSem === 19 || dSem === 24) q = state.humLastMidi;
              }
              if (q !== state.humCandidate) {
                state.humCandidate = q;
                state.humCandidateSince = featNow;
              } else if (q !== state.humLastMidi && featNow - state.humCandidateSince > 180 && featNow - state.humLastChange > 240) {
                var prev = state.humNotes[state.humNotes.length - 1];
                if (prev) prev.dur = Math.max(0.2, (featNow - state.humLastStart) / 1000);
                state.humLastMidi = q;
                state.humLastStart = featNow;
                state.humLastChange = featNow;
                state.humCandidateSince = featNow;
                state.humNotes.push({ midi: q, t: featNow / 1000, dur: 0.3 });
                if (state.humNotes.length > 120) state.humNotes.shift();
                Audio.note(q, { vel: 0.85, when: 0 });
                setFreq(midiToFreq(q));
                state.beatEnv = Math.min(1.6, state.beatEnv + 0.42);
                state.wave = 0;
                state.waveAmp = Math.min(1.3, state.waveAmp + 0.6);
                flashKey(keyEls[q], 260);
              } else if (q === state.humLastMidi) {
                var curNote = state.humNotes[state.humNotes.length - 1];
                if (curNote) curNote.dur = Math.max(0.2, (featNow - state.humLastStart) / 1000);
              }
            } else if (state.humLastMidi && featNow - state.humLastActive > 300) {
              var lastNote = state.humNotes[state.humNotes.length - 1];
              if (lastNote) lastNote.dur = Math.max(0.2, (featNow - state.humLastStart) / 1000);
              state.humLastMidi = 0;
              state.humCandidate = 0;
            }
          }

          if (aiLine) {
            if (state.humOn) {
              aiLine.innerHTML = '🎤 哼唱：<b>' + (state.humLastMidi ? freqToNoteName(midiToFreq(state.humLastMidi)) : '—') + '</b> · 已录 ' + state.humNotes.length + ' 个音';
            } else {
              aiLine.innerHTML = '';       /* 不再做"音乐/噪声"分类显示 */
            }
          }
        }
      }

      /* 长时间没信号就提示一次 */
      if (raw < 0.006) state.silent += dt; else state.silent = 0;
      if (state.silent > 3.2 && !state.silentHinted) {
        state.silentHinted = true;
        toast('没有检测到音频信号：<br>外音请把手机音量调大、别戴耳机；或改用 🎵 放首歌', 7000);
      }
    } else {
      if (aiLine && aiLine.textContent) aiLine.textContent = '';
      state.pitchConf *= 0.8;
      state.level *= Math.exp(-dt * 6);
      state.centroid *= Math.exp(-dt * 2);
      if (state.bassHist.length) state.bassHist.length = 0;
      if (state.beatTimes.length) state.beatTimes.length = 0;
      state.bpm = state.seqOn ? 120 : 0;
      if (state.seqOn) state.level = Math.max(state.level, state.beatEnv * 0.7);
    }
    state.beatEnv *= Math.exp(-dt * 2.7);
    if (meterFill) meterFill.style.width = (clamp(state.level, 0, 1) * 100).toFixed(0) + '%';
    if (bpmTag) {
      if (state.seqOn) {
        bpmTag.hidden = false;
        bpmTag.textContent = ((state.currentPiece && state.currentPiece.bpm) || 120) + ' BPM';
      }
      else if (state.micOn || state.musicOn || state.sysOn) {
        bpmTag.hidden = false;
        bpmTag.textContent = state.bpm ? Math.round(state.bpm) + ' BPM' : '— BPM';
      } else { bpmTag.hidden = true; }
    }

    /* 视觉事件队列（按音频时钟对齐） */
    var curStyle = 'aurora';
    if (state.seqOn) {
      if (state.currentPiece && state.currentPiece.styleId) curStyle = state.currentPiece.styleId;
      else if (typeof orig !== 'undefined' && orig.styleId) curStyle = orig.styleId;
    }
    var vs = VIS_STYLE[curStyle] || VIS_STYLE.aurora;
    var c = Audio.ctx();
    var nowT = c ? c.currentTime : 0;
    while (visQueue.length && visQueue[0].t <= nowT + 0.02) {
      var ev = visQueue.shift();
      if (ev.kind === 'beat') {
        if (typeof Game !== 'undefined') Game.beat(performance.now());
        state.beatEnv = Math.min(1.9, state.beatEnv + ev.amt * 1.6);
        state.wave = 0;
        state.waveAmp = Math.min(1.5, state.waveAmp + 1.15 * ev.amt + 0.35);
      } else if (ev.kind === 'chord') {
        var nowCh = performance.now();
        if (nowCh - (state.lastVisFreq || 0) >= 140) {
          state.lastVisFreq = nowCh;
          setFreq(ev.freq || midiToFreq(ev.midi));
        }
        state.beatEnv = Math.min(1.9, state.beatEnv + 0.5);
        state.wave = 0;
        state.waveAmp = Math.min(1.5, state.waveAmp + 0.45);
      } else if (ev.kind === 'harmonic') {
        state.harmonicEnv = Math.min(1.4, state.harmonicEnv + (ev.amt || 0.4) * 0.45);
      } else if (ev.kind === 'note') {
        var nowVis = performance.now();
        var gap = state.seqOn ? vs.gap : 0;
        if (nowVis - (state.lastVisFreq || 0) >= gap) {
          state.lastVisFreq = nowVis;
          setFreq(ev.freq || midiToFreq(ev.midi));
        }
        state.beatEnv = Math.min(1.9, state.beatEnv + (state.mood === '空灵' ? 0.34 : 0.45));
        state.wave = 0;
        state.waveAmp = Math.min(1.5, state.waveAmp + 0.22);
        flashKey(keyEls[ev.midi], 420);
      }
    }

    state.harmonicEnv *= Math.exp(-dt * 2.0);
    var ambient = state.seqOn ? (0.44 + 0.07 * Math.sin(t * 0.65)) : 0;
    state.energy = Math.max(state.beatEnv * 0.95, state.level * 0.95, ambient);
    var visMood = state.seqOn ? (state.mood || '优美') : '优美';
    var moodGain = visMood === '空灵' ? 0.92 : (visMood === '震撼' ? 1.22 : (visMood === '律动' ? 1.04 : 1.0));
    var vEnergyRaw = Math.min(1.5, state.energy * moodGain) * (1 + 0.07 * Math.sin(t * 0.85)) * (1 + 0.2 * state.harmonicEnv);
    if (state.medOn) {
      var medBr = state.medBreath == null ? 0.5 : state.medBreath;
      state.medBreathS = (state.medBreathS == null) ? medBr : state.medBreathS + (medBr - state.medBreathS) * Math.min(1, dt * 2.2);
      vEnergyRaw *= (0.35 + 0.75 * state.medBreathS);
    }
    vEnergyRaw = Math.max(0, vEnergyRaw);
    state.smoothEnergy += (vEnergyRaw - state.smoothEnergy) * Math.min(1, dt * 3.0);
    var vEnergy = state.smoothEnergy;
    var zoom = 1 - vs.zoom * vEnergy + 0.008 * Math.sin(t * 0.5);

    /* ---- 色调 ---- */
    var hd = state.hueTarget - state.hue;
    if (hd > 0.5) hd -= 1;
    if (hd < -0.5) hd += 1;
    state.hue += hd * Math.min(1, dt * (2.2 + vs.hue));
    state.hue = ((state.hue % 1) + 1) % 1;
    state.colEnv = (state.colEnv == null) ? Math.min(1, vEnergy) : state.colEnv + (Math.min(1, vEnergy) - state.colEnv) * Math.min(1, dt * 0.8);
    var colEnv = state.colEnv;
    var colHue = state.hue + state.energy * 0.02 + state.centroid * 0.05;
    var colSat = 0.95, colLight = 0.58;
    if (state.season === 'cycle') {
      var ORDER = ['spring', 'summer', 'autumn', 'winter'];
      /* 平静呼吸节律：一次呼吸约 6.5 秒，吸气 40% 稍快、呼气 60% 更缓 */
      var per = 6.5;
      var tt = (performance.now() / 1000) % (per * 4);
      var i0 = Math.floor(tt / per) % 4;
      var ph = (tt % per) / per;
      var A = SEASONS[ORDER[i0]], B = SEASONS[ORDER[(i0 + 1) % 4]];
      var bp = ph < 0.4 ? (ph / 0.4) : ((ph - 0.4) / 0.6);
      var eased = bp * bp * (3 - 2 * bp);
      var mx = ph < 0.4 ? eased * 0.55 : 0.55 + eased * 0.45;
      var se = colEnv;
      var hA = A.h0 + (A.h1 - A.h0) * (0.28 + 0.72 * se);
      var hB = B.h0 + (B.h1 - B.h0) * (0.28 + 0.72 * se);
      colHue = lerpHue(hA, hB, mx);
      colSat = A.sat + (B.sat - A.sat) * mx;
      colLight = A.light + (B.light - A.light) * mx + 0.05 * se;
      /* 过渡中点压暗降饱和：避开品红/纯白这类不自然色 */
      var dip = Math.sin(Math.PI * mx);
      colSat *= (1 - 0.6 * dip);
      colLight *= (1 - 0.32 * dip);
      state.hue = colHue;
    } else if (SEASONS[state.season]) {
      var SS = SEASONS[state.season];
      var se2 = Math.min(1, Math.max(0, vEnergy));
      colHue = SS.h0 + (SS.h1 - SS.h0) * (0.28 + 0.72 * se2);
      colSat = SS.sat;
      colLight = Math.min(0.62, SS.light + 0.05 * se2);
      state.hue = colHue;
    }
    colSat = Math.min(0.95, Math.max(0.25, colSat));
    colLight = Math.min(0.64, Math.max(0.34, colLight));
    var col = hslToRgb(colHue, colSat, colLight);
    if (!state.lastBgT || t - state.lastBgT > 0.12) {
      state.lastBgT = t;
      var rs2 = document.documentElement.style;
      rs2.setProperty('--bg1', 'rgb(' + Math.round(col[0] * 255 * 0.30) + ',' + Math.round(col[1] * 255 * 0.30) + ',' + Math.round(col[2] * 255 * 0.30) + ')');
      rs2.setProperty('--bg0', 'rgb(' + Math.round(col[0] * 255 * 0.085) + ',' + Math.round(col[1] * 255 * 0.085) + ',' + Math.round(col[2] * 255 * 0.085) + ')');
    }
    rgb[0] = col[0]; rgb[1] = col[1]; rgb[2] = col[2];

    /* 让钢琴键/面板颜色跟随音流图案的实时色相 */
    if (!state.lastPatT || t - state.lastPatT > 0.09) {
      state.lastPatT = t;
      var pc = hslToRgb(state.hue, 0.9, 0.62);
      var pr = Math.round(pc[0] * 255), pg = Math.round(pc[1] * 255), pb = Math.round(pc[2] * 255);
      var rstyle = document.documentElement.style;
      rstyle.setProperty('--pat', 'rgb(' + pr + ',' + pg + ',' + pb + ')');
      rstyle.setProperty('--pat-soft', 'rgba(' + pr + ',' + pg + ',' + pb + ',0.20)');
      rstyle.setProperty('--pat-line', 'rgba(' + pr + ',' + pg + ',' + pb + ',0.38)');
      rstyle.setProperty('--pat-glow', 'rgba(' + pr + ',' + pg + ',' + pb + ',0.55)');
    }

    /* ---- 相机（按气质放慢/加快） ---- */
    var mood = state.seqOn ? (state.mood || '优美') : '优美';
    var autoSpeed = vs.rot * (state.medOn ? (0.55 + 0.45 * (1 - (state.medBreathS || 0.5))) : 1);
    if (performance.now() - lastInteract > 2800) cam.tTheta += dt * autoSpeed;
    var ks = 1 - Math.exp(-dt * 7);
    cam.theta += (cam.tTheta - cam.theta) * ks;
    cam.phi += (cam.tPhi - cam.phi) * ks;
    cam.dist += (cam.tDist - cam.dist) * ks;

    var dist = cam.dist * zoom;
    if (DEBUG) { window.__dz = dist; window.__zo = zoom; }
    var sp = Math.sin(cam.phi), cp = Math.cos(cam.phi);
    eye[0] = dist * sp * Math.sin(cam.theta);
    eye[1] = dist * cp;
    eye[2] = dist * sp * Math.cos(cam.theta);
    lookAt(matView, eye, [0, 0, 0], [0, 1, 0]);

    /* ---- 绘制 ---- */
    if (state.waveAmp > 0.01) {
      state.wave += dt * 2.0;
      state.waveAmp *= Math.exp(-dt * (3.4 / vs.wave));
      if (state.wave > 1.45) state.waveAmp = 0;
    }
    var pulse = 0.88 + (1.75 * vs.pulse) * vEnergy + 0.06 * Math.sin(t * 1.2);
    var sharp = 16.5 - 6.0 * vs.point * vEnergy - 1.2 * state.harmonicEnv;

    gl.clearColor(0, 0, 0, 1);
    if (DEBUG === '2') gl.clearColor(0.9, 0.05, 0.05, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (DEBUG === '2') return;
    state.bgR = (state.bgR == null) ? col[0] : state.bgR + (col[0] - state.bgR) * Math.min(1, dt * 1.2);
    state.bgG = (state.bgG == null) ? col[1] : state.bgG + (col[1] - state.bgG) * Math.min(1, dt * 1.2);
    state.bgB = (state.bgB == null) ? col[2] : state.bgB + (col[2] - state.bgB) * Math.min(1, dt * 1.2);
    drawBackground([state.bgR, state.bgG, state.bgB], t, canvas.width / Math.max(1, canvas.height));
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(prog);
    bindParticleAttrs();
    gl.uniformMatrix4fv(U.uProj, false, matProj);
    gl.uniformMatrix4fv(U.uView, false, matView);
    gl.uniform1f(U.uMix, state.transMix);
    gl.uniform1f(U.uSharp, sharp);
    gl.uniform1f(U.uDpr, dpr);
    /* ---- 点阵听音乐：和弦/起音 → 颜色与脉动；多边形边数 ---- */
    var nw = performance.now() / 1000;
    var dtN = Math.min(0.1, Math.max(0.001, nw - (NOTE.lastT || nw)));
    NOTE.lastT = nw;
    for (var ci2 = 0; ci2 < 12; ci2++) NOTE.chroma[ci2] *= Math.exp(-dtN * 1.5);
    var sumC = 0, topPc = 0, topV = 0;
    for (ci2 = 0; ci2 < 12; ci2++) { sumC += NOTE.chroma[ci2]; if (NOTE.chroma[ci2] > topV) { topV = NOTE.chroma[ci2]; topPc = ci2; } }
    var musicOn = state.musicDots ? 1 : 0;
    var targetM = Math.min(1, sumC / 1.8);
    NOTE.music += (targetM - NOTE.music) * Math.min(1, dtN * 5);
    NOTE.amp *= Math.exp(-dtN * 2.2);
    if (musicOn) {
      /* 取最强的 3 个音级做圆周平均色相，避免和弦切换时颜色跳变 */
      var pcW = [], pcIdx2 = [];
      for (ci2 = 0; ci2 < 12; ci2++) pcW.push(NOTE.chroma[ci2]);
      for (ci2 = 0; ci2 < 3; ci2++) {
        var bi = 0, bv = -1;
        for (var pi3 = 0; pi3 < 12; pi3++) if (pcW[pi3] > bv) { bv = pcW[pi3]; bi = pi3; }
        if (bv <= 0) break;
        pcIdx2.push(bi); pcW[bi] = -1;
        if (bv < 0.15) break;
      }
      var sx = 0, sy = 0;
      for (ci2 = 0; ci2 < pcIdx2.length; ci2++) { var aa2 = pcIdx2[ci2] / 12 * Math.PI * 2; sx += Math.cos(aa2); sy += Math.sin(aa2); }
      var avgPc = (Math.atan2(sy, sx) / (Math.PI * 2) + 1) % 1;
      var cc2 = hsl2rgb(avgPc + 0.02, 0.8, 0.62);
      gl.uniform4f(U.uChordA, NOTE.chroma[0], NOTE.chroma[1], NOTE.chroma[2], NOTE.chroma[3]);
      gl.uniform4f(U.uChordB, NOTE.chroma[4], NOTE.chroma[5], NOTE.chroma[6], NOTE.chroma[7]);
      gl.uniform4f(U.uChordC, NOTE.chroma[8], NOTE.chroma[9], NOTE.chroma[10], NOTE.chroma[11]);
      gl.uniform1f(U.uOnset, nw - NOTE.onsetT);
      gl.uniform1f(U.uOnsetAmp, Math.min(1, NOTE.amp));
      gl.uniform3f(U.uChordCol, cc2[0], cc2[1], cc2[2]);
    } else {
      gl.uniform4f(U.uChordA, 0, 0, 0, 0);
      gl.uniform4f(U.uChordB, 0, 0, 0, 0);
      gl.uniform4f(U.uChordC, 0, 0, 0, 0);
      gl.uniform1f(U.uOnset, -9);
      gl.uniform1f(U.uOnsetAmp, 0);
      gl.uniform3f(U.uChordCol, rgb[0], rgb[1], rgb[2]);
    }
    gl.uniform1f(U.uSides, state.polySides || 0);
    gl.uniform1f(U.uPoly, (state.polySides || 0) >= 3 ? 1 : 0);
    gl.uniform1f(U.uMusic, musicOn * Math.max(0.3, NOTE.music));
    gl.uniform1f(U.uBright, state.bright || 1.5);

    gl.uniform1f(U.uPulse, pulse);
    gl.uniform1f(U.uR, R_WORLD);
    gl.uniform1f(U.uTime, t % 1000);
    gl.uniform1f(U.uWave, state.waveAmp > 0.01 ? state.wave : -1);
    gl.uniform1f(U.uWaveAmp, state.waveAmp);
    gl.uniform1f(U.uDbg, DEBUG ? (parseFloat(DEBUG) || 0) : 0);
    gl.uniform3f(U.uColor, rgb[0], rgb[1], rgb[2]);

    if (HALO) {
      gl.uniform1f(U.uPx, POINT_SIZE * 2.4 * vs.point);
      gl.uniform1f(U.uGain, 0.062 * vs.point);
      gl.drawArrays(gl.POINTS, 0, COUNT);
    }
    gl.uniform1f(U.uPx, POINT_SIZE * (0.85 + 0.5 * vEnergy) * vs.point * (state.medOn ? (0.9 + 0.25 * (state.medBreathS || 0.5)) : 1));
    gl.uniform1f(U.uGain, 1.02);
    gl.drawArrays(gl.POINTS, 0, COUNT);

    if (DEBUG && dbgFrames % 20 === 0) {
      try {
        var rbuf = new Uint8Array(4), mx = 0, sx, sy;
        for (sx = 1; sx <= 5; sx++) {
          for (sy = 1; sy <= 5; sy++) {
            gl.readPixels(Math.floor(canvas.width * sx / 6), Math.floor(canvas.height * sy / 6), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rbuf);
            mx = Math.max(mx, rbuf[0], rbuf[1], rbuf[2]);
          }
        }
        dbgPix = 'px' + mx;
      } catch (e) { dbgPix = 'pxERR'; }
    }
  }

  function frame(now) {
    requestAnimationFrame(frame);
    if (!lastT) lastT = now;
    var dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    if (dt > 0) adaptQuality(dt);
    dbgFrames++;
    if (window.__czMatrix && window.__czMatrix.isOn()) { state.time += dt; }
    else tick(dt);
  }

  canvas.addEventListener('webglcontextlost', function (e) {
    e.preventDefault();
    if (window.__czMatrix && window.__czMatrix.isOn()) return;   /* 点阵模式下不需要这条提示 */
    toast('图形上下文丢失，请刷新页面', 6000);
  });

  /* ============================================================
   * 启动
   * ============================================================ */
  /* Netlify 免费版会注入 "Powered by Netlify" 角标：按它的实际位置动态抬高底部控制条，避免挡住按键 */
  function syncNetlifyBadge() {
    if (!document.body) return;
    var shown = false;
    var frame = document.getElementById('nl-badge-frame');
    var h = 0;
    if (frame) {
      var r = frame.getBoundingClientRect();
      if (r && r.height > 10 && r.height < 200 && r.width > 10) {
        h = Math.ceil(r.height) + 14;
        shown = true;
      }
    }
    if (!shown && document.querySelector('script[data-netlify-site-id]')) { h = 84; shown = true; }
    document.body.classList.toggle('nf-hud', shown);
    h = Math.max(0, Math.min(180, h));
    document.documentElement.style.setProperty('--nf', h + 'px');
  }
  syncNetlifyBadge();
  [200, 600, 1500, 3000, 5000].forEach(function (t) { setTimeout(syncNetlifyBadge, t); });
  try {
    new MutationObserver(syncNetlifyBadge).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}
  window.addEventListener('resize', syncNetlifyBadge);
  window.addEventListener('orientationchange', function () { setTimeout(syncNetlifyBadge, 150); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncNetlifyBadge);
    window.visualViewport.addEventListener('scroll', syncNetlifyBadge);
  }

  /* 调试浮层：?debug=1 时显示 */
  var dbgEl = $('dbg');
  var DEBUG = ((location.search.match(/[?&]debug=([^&]+)/) || [])[1] || '');
  var dbgLost = false, dbgFrames = 0, dbgErr = 0, dbgPix = 'px?', dbgMsg = '';
  window.addEventListener('error', function (e) {
    dbgMsg = String((e && e.message) || 'err').slice(0, 56);
  });
  canvas.addEventListener('webglcontextlost', function () { dbgLost = true; });
  function mat4MulVec(m, v) {
    return [
      m[0]*v[0]+m[4]*v[1]+m[8]*v[2]+m[12]*v[3],
      m[1]*v[0]+m[5]*v[1]+m[9]*v[2]+m[13]*v[3],
      m[2]*v[0]+m[6]*v[1]+m[10]*v[2]+m[14]*v[3],
      m[3]*v[0]+m[7]*v[1]+m[11]*v[2]+m[15]*v[3]
    ];
  }
  function dbgNdc(x, y, z) {
    var v = mat4MulVec(matView, [x, y, z, 1]);
    var c = mat4MulVec(matProj, v);
    if (!c[3]) return 'inf';
    return (c[0]/c[3]).toFixed(2) + ',' + (c[1]/c[3]).toFixed(2);
  }
  function dbgUpdate() {
    if (!DEBUG || !dbgEl) return;
    dbgEl.style.display = 'block';
    try { dbgErr = gl.getError(); } catch (e) { dbgErr = -999; }
    var isGL2 = (typeof WebGL2RenderingContext !== 'undefined') && (gl instanceof WebGL2RenderingContext);
    var lines = [
      'gl' + (isGL2 ? 2 : 1) + ' err' + dbgErr + ' lost' + (dbgLost ? 1 : 0),
      'px ' + dbgPix + ' ' + canvas.width + 'x' + canvas.height,
      'mix ' + state.transMix.toFixed(2) + ' f' + dbgFrames,
      'e ' + state.energy + ' lvl ' + state.level,
      'beat ' + state.beatEnv + ' mix2 ' + state.transMix,
      'P11 ' + matProj[11] + ' V14 ' + matView[14],
      'eye0 ' + eye[0] + ' eye1 ' + eye[1] + ' eye2 ' + eye[2],
      'dist ' + cam.dist + ' zoom ' + window.__zo,
      'd2 ' + window.__dz + ' tD ' + cam.tDist + ' tP ' + cam.tPhi,
      'phi ' + cam.phi + ' th ' + cam.theta,
      'm' + state.m + 'n' + state.n + ' hz' + Math.round(state.freq),
      'msg ' + dbgMsg
    ];
    dbgEl.innerHTML = lines.map(function (x) { return '<div>' + x + '</div>'; }).join('');
  }
  setInterval(dbgUpdate, 800);

  /* 调试钩子：便于自动化测试（不影响正常使用） */
  window.__cz = { state: state, audio: Audio, analyser: function () { return analyser; }, detectPitch: detectPitch, tune432KeepTempo: tune432KeepTempo, resamplePcm: resamplePcm, TUNE_RATIO: TUNE_RATIO, estimateTuningA4: estimateTuningA4, musicInfo: function () { return { hasEl: !!musicEl, rate: musicEl ? musicEl.playbackRate : null, hasSrc: !!musicSrc, tune: state.tune432 }; }, debug: { cur: curArr, prev: prevArr, lutCache: lutCache, lutIdx: lutIdx }, compose: composePiece, free: function(o){ return composeFreePiece(o); }, styles: STYLES, musicPrompt: buildMusicPrompt, tta: TTA_CONFIG, player: player, visQueue: visQueue };

  resize();
  cam.theta = cam.tTheta;
  cam.phi = cam.tPhi;
  cam.dist = cam.tDist;
  try {
    loadLibrary();
    loadTrash();
    seedPresets();
    renderLibrary();
    var savedTheme = localStorage.getItem('cz_theme') || 'cyan';
    var savedSeason = localStorage.getItem('cz_season') || 'cycle';
    if (savedSeason === 'auto') savedSeason = 'cycle';
    if (SEASONS[savedSeason] || savedSeason === 'cycle') state.season = savedSeason;
    var savedBg = localStorage.getItem('cz_bgmode') || 'black';
    state.bgMode = (savedBg === 'image' || savedBg === 'black' || savedBg === 'season') ? savedBg : 'black';
    document.body.classList.remove('light-mode');
    if (state.bgMode === 'image') {
      var savedImg = localStorage.getItem('cz_bgimage');
      if (savedImg) {
        var bim = new Image();
        bim.onload = function () { setBgImage(bim); };
        bim.src = savedImg;
      }
    }
    var savedKeys = localStorage.getItem('cz_keys') || '13';
    var savedInst = localStorage.getItem('cz_inst');
    var instOk = false;
    for (var ii2 = 0; ii2 < INSTRUMENTS.length; ii2++) if (INSTRUMENTS[ii2].id === savedInst) instOk = true;
    if (savedInst && instOk) { state.instrument = savedInst; markInstBtns(savedInst); }
    else { state.instrument = 'piano'; markInstBtns('piano'); }
    var savedRec = localStorage.getItem('cz_recsecs');
    if (savedRec !== null) state.recSecs = parseInt(savedRec, 10) || 0;
    applyStyleTweaks();
    var smv = localStorage.getItem('cz_master_vol'); if (smv !== null) state.masterVol = Math.max(0, Math.min(1, parseFloat(smv)));
    state.masterMuted = localStorage.getItem('cz_master_mute') === '1';
    var sbv = localStorage.getItem('cz_brain_vol'); if (sbv !== null) state.brainVol = Math.max(0.02, Math.min(1, parseFloat(sbv)));
    setTimeout(function(){ if (window.__czVol) window.__czVol.apply(); }, 300);
    var savedCn = localStorage.getItem('cz_chinese_tone');
    if (savedCn !== null) state.chineseTone = savedCn !== '0';
    var savedTune = localStorage.getItem('cz_tune432');
    if (savedTune === 'off' || savedTune === 'rate' || savedTune === 'keep') state.tune432 = savedTune;
    applyTheme(savedTheme, false);
    buildPiano(RANGES[savedKeys] ? savedKeys : '13');
    var szAll = document.querySelectorAll('.size-btn');
    for (var si = 0; si < szAll.length; si++) {
      szAll[si].classList.toggle('on', szAll[si].getAttribute('data-keys') === state.keyRange);
    }
  } catch (e) {
    applyTheme('cyan', false);
    buildPiano('13');
  }

  (function () {
    var q = location.search;
    var mt = q.match(/[?&]theme=([a-z]+)/);
    if (mt) applyTheme(mt[1], false);
    var mk = q.match(/[?&]keys=(\d+)/);
    if (mk) selectKeys(mk[1]);
    if (/[?&]panel=1/.test(q)) sheet.classList.add('on');
  })();

  /* ---- 自设背景图片 ---- */
  (function () {
    var fi = document.getElementById('bgImageInput');
    if (!fi) return;
    fi.addEventListener('change', function () {
      var f = fi.files && fi.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = function () {
        var img = new Image();
        img.onload = function () {
          var maxw = 1440;
          var w = img.width, h = img.height;
          if (w > maxw) { h = Math.round(h * maxw / w); w = maxw; }
          var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          var cx = cv.getContext('2d'); cx.drawImage(img, 0, 0, w, h);
          var data = cv.toDataURL('image/jpeg', 0.82);
          try { localStorage.setItem('cz_bgimage', data); } catch (e) { try { localStorage.setItem('cz_bgimage', cv.toDataURL('image/jpeg', 0.6)); } catch (e2) {} }
          var timg = new Image();
          timg.onload = function () { setBgImage(timg); };
          timg.src = data;
          state.bgMode = 'image';
          try { localStorage.setItem('cz_bgmode', 'image'); } catch (e) {}
          toast('已设为背景图片', 1800);
        };
        img.src = fr.result;
      };
      fr.readAsDataURL(f);
    });
  })();

  var WAVES = {
    delta: { name: 'δ 波', beat: 2,  range: '0.5–4Hz', desc: '深睡修复' },
    theta: { name: 'θ 波', beat: 6,  range: '4–8Hz',  desc: '浅睡冥想' },
    alpha: { name: 'α 波', beat: 10, range: '8–13Hz', desc: '放松平静' },
    beta:  { name: 'β 波', beat: 18, range: '13–30Hz', desc: '专注清醒' },
    gamma: { name: 'γ 波', beat: 40, range: '30–100Hz', desc: '灵感高峰' }
  };
  /* ================= α 波（双耳节拍） ================= */
  var Alpha = (function () {
    var nodes = null;
    function stop() {
      if (!nodes) return;
      try {
        var c = Audio.ctx();
        nodes.g.gain.cancelScheduledValues(c.currentTime);
        nodes.g.gain.setTargetAtTime(0.0001, c.currentTime, 0.4);
        nodes.oscs.forEach(function (o) { try { o.stop(c.currentTime + 1.2); } catch (e) {} });
      } catch (e) {}
      nodes = null;
    }
    function play(beatHz) {
      stop();
      Audio.ensure();
      var c = Audio.ctx(), t = c.currentTime;
      var carrier = 200 + Math.round(Math.random() * 100);
      var lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400; lp.Q.value = 0.5;
      var g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.16, t + 2.5);
      g.connect(Audio.master());
      lp.connect(g);
      var L = c.createOscillator(); L.type = 'sine'; L.frequency.value = carrier;
      var R = c.createOscillator(); R.type = 'sine'; R.frequency.value = carrier + beatHz;
      var pL = c.createStereoPanner(); pL.pan.value = -1;
      var pR = c.createStereoPanner(); pR.pan.value = 1;
      var gL = c.createGain(); gL.gain.value = 0.5;
      var gR = c.createGain(); gR.gain.value = 0.5;
      L.connect(gL); gL.connect(pL); pL.connect(lp);
      R.connect(gR); gR.connect(pR); pR.connect(lp);
      L.start(); R.start();
      nodes = { g: g, oscs: [L, R] };
      return carrier;
    }
    return { play: play, stop: stop };
  })();

  /* ================= 脑波音乐（独立开关 / 独立音量） ================= */
  var Brain = (function () {
    var nodes = null, cur = null, outGain = null;
    function syncChips() {
      var wcs = document.querySelectorAll('.wave-chip');
      for (var i = 0; i < wcs.length; i++) wcs[i].classList.toggle('on', !!(cur && wcs[i].dataset.wave === cur));
    }
    function stop() {
      if (!nodes) { cur = null; syncChips(); return; }
      try {
        var c = Audio.ctx();
        outGain.gain.cancelScheduledValues(c.currentTime);
        outGain.gain.setTargetAtTime(0.0001, c.currentTime, 0.25);
        nodes.oscs.forEach(function (o) { try { o.stop(c.currentTime + 0.8); } catch (e) {} });
      } catch (e) {}
      nodes = null; cur = null; outGain = null;
      syncChips();
    }
    function play(id) {
      var wv = WAVES[id];
      if (!wv) return;
      stop();
      Audio.ensure();
      var c = Audio.ctx(), t = c.currentTime;
      outGain = c.createGain();
      outGain.gain.setValueAtTime(0.0001, t);
      outGain.gain.linearRampToValueAtTime(Math.max(0.02, state.brainVol), t + 1.6);
      outGain.connect(Audio.master());
      var lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1500; lp.Q.value = 0.5;
      lp.connect(outGain);
      var carrier = 190 + Math.round(Math.random() * 80);
      var L = c.createOscillator(); L.type = 'sine'; L.frequency.value = carrier;
      var R = c.createOscillator(); R.type = 'sine'; R.frequency.value = carrier + wv.beat;
      var pL = c.createStereoPanner(); pL.pan.value = -1;
      var pR = c.createStereoPanner(); pR.pan.value = 1;
      var gL = c.createGain(); gL.gain.value = 0.5;
      var gR = c.createGain(); gR.gain.value = 0.5;
      L.connect(gL); gL.connect(pL); pL.connect(lp);
      R.connect(gR); gR.connect(pR); pR.connect(lp);
      L.start(); R.start();
      nodes = { oscs: [L, R] };
      cur = id;
      syncChips();
      toast('🧠 ' + wv.name + ' · ' + wv.range + '（' + wv.desc + '）独立播放中', 2600);
    }
    function toggle(id) { if (cur === id) stop(); else play(id); }
    function setVolume(v) {
      state.brainVol = v;
      try { localStorage.setItem('cz_brain_vol', String(v)); } catch (e) {}
      if (outGain) { try { outGain.gain.value = v; } catch (e) {} }
    }
    return { toggle: toggle, stop: stop, setVolume: setVolume, current: function () { return cur; } };
  })();
  window.Brain = Brain;

  /* 整体音量 */
  function applyMasterVolume() {
    var v = state.masterMuted ? 0 : state.masterVol;
    try { Audio.master().gain.value = v; } catch (e) {}
  }
  function setMasterVolume(v) {
    state.masterVol = Math.max(0, Math.min(1, v));
    state.masterMuted = false;
    try { localStorage.setItem('cz_master_vol', String(state.masterVol)); } catch (e) {}
    applyMasterVolume();
  }
  function toggleMasterMute() {
    state.masterMuted = !state.masterMuted;
    try { localStorage.setItem('cz_master_mute', state.masterMuted ? '1' : '0'); } catch (e) {}
    applyMasterVolume();
    toast(state.masterMuted ? '🔇 整体静音' : '🔊 整体音量已恢复', 1600);
  }
  window.__czVol = { set: setMasterVolume, mute: toggleMasterMute, apply: applyMasterVolume };

  /* ================= 音游（律动冥想） ================= */

  /* ================= WebGL 3D 乐器渲染 ================= */
  var G3D = (function () {
    var canvas = null, gl = null, prog = null, loc = {}, objs = [], raf = 0, hostEl = null, texCache = {};
    var userRotY = 0, userRotX = 0;
    function M() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
    function mul(a, b) {
      var o = new Float32Array(16);
      for (var r = 0; r < 4; r++) for (var c = 0; c < 4; c++) {
        var s = 0; for (var k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
      return o;
    }
    function persp(fov, asp, n, f) {
      var t = 1 / Math.tan(fov / 2);
      return new Float32Array([t / asp, 0, 0, 0, 0, t, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0]);
    }
    function lookAt(eye, ctr, up) {
      var zx = eye[0] - ctr[0], zy = eye[1] - ctr[1], zz = eye[2] - ctr[2];
      var zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
      var xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
      var xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
      var yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
      return new Float32Array([xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
        -(xx * eye[0] + xy * eye[1] + xz * eye[2]), -(yx * eye[0] + yy * eye[1] + yz * eye[2]), -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1]);
    }
    function T(x, y, z) { var m = M(); m[12] = x; m[13] = y; m[14] = z; return m; }
    function S(x, y, z) { var m = M(); m[0] = x; m[5] = y; m[10] = z; return m; }
    function Ry(a) { var c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]); }
    function Rz(a) { var c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
    function Rx(a) { var c = Math.cos(a), s = Math.sin(a); return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); }
    function model(x, y, z, sx, sy, sz, ry, rz, rx) {
      var m = T(x, y, z);
      m = mul(m, Ry(ry || 0));
      m = mul(m, Rz(rz || 0));
      m = mul(m, Rx(rx || 0));
      m = mul(m, S(sx, sy, sz));
      return m;
    }
    var meshCache = {};
    function mkBox(w, h, d) {
      var key = 'b' + w + '|' + h + '|' + d;
      if (meshCache[key]) return meshCache[key];
      var hw = w / 2, hh = h / 2, hd = d / 2, v = [], idx = [];
      var faces = [
        [[-hw, -hh, hd], [hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd], 0, 0, 1],
        [[hw, -hh, -hd], [-hw, -hh, -hd], [-hw, hh, -hd], [hw, hh, -hd], 0, 0, -1],
        [[hw, -hh, hd], [hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd], 1, 0, 0],
        [[-hw, -hh, -hd], [-hw, -hh, hd], [-hw, hh, hd], [-hw, hh, -hd], -1, 0, 0],
        [[-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd], [-hw, hh, -hd], 0, 1, 0],
        [[-hw, -hh, -hd], [hw, -hh, -hd], [hw, -hh, hd], [-hw, -hh, hd], 0, -1, 0]
      ];
      faces.forEach(function (f) {
        var b = v.length / 8;
        for (var i = 0; i < 4; i++) {
          v.push(f[i][0], f[i][1], f[i][2], f[4], f[5], f[6], i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0);
        }
        idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
      });
      var m = { v: new Float32Array(v), i: new Uint16Array(idx) };
      meshCache[key] = m; return m;
    }
    function mkCyl(r1, r2, h, seg) {
      var key = 'c' + r1 + '|' + r2 + '|' + h + '|' + seg;
      if (meshCache[key]) return meshCache[key];
      var v = [], idx = [], hy = h / 2;
      for (var i = 0; i <= seg; i++) {
        var a = i / seg * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        v.push(r1 * ca, -hy, r1 * sa, ca, 0, sa, i / seg, 0);
        v.push(r2 * ca, hy, r2 * sa, ca, 0, sa, i / seg, 1);
      }
      for (var j = 0; j < seg; j++) { var b = j * 2; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
      var m = { v: new Float32Array(v), i: new Uint16Array(idx) };
      meshCache[key] = m; return m;
    }
    function mkLathe(pts, seg) {
      var key = 'l' + seg + '|' + pts.length;
      for (var pi = 0; pi < pts.length; pi++) key += pts[pi][0].toFixed(2) + ',' + pts[pi][1].toFixed(2) + ';';
      if (meshCache[key]) return meshCache[key];
      var v = [], idx = [];
      for (var p = 0; p < pts.length; p++) {
        for (var i = 0; i <= seg; i++) {
          var a = i / seg * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
          v.push(pts[p][0] * ca, pts[p][1], pts[p][0] * sa, ca, 0.4, sa, i / seg, p / (pts.length - 1));
        }
      }
      for (var p2 = 0; p2 < pts.length - 1; p2++) {
        for (var i2 = 0; i2 < seg; i2++) {
          var b = p2 * (seg + 1) + i2, c = (p2 + 1) * (seg + 1) + i2;
          idx.push(b, c, b + 1, b + 1, c, c + 1);
        }
      }
      var m = { v: new Float32Array(v), i: new Uint16Array(idx) };
      meshCache[key] = m; return m;
    }
    function mkSphere(r, seg, rings) {
      var pts = [];
      for (var i = 0; i <= rings; i++) {
        var phi = -Math.PI / 2 + Math.PI * i / rings;
        pts.push([Math.cos(phi) * r, Math.sin(phi) * r]);
      }
      return mkLathe(pts, seg);
    }
    function texCanvas(kind) {
      var cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
      var x = cv.getContext('2d');
      if (kind === 'wood') {
        var g = x.createLinearGradient(0, 0, 256, 0);
        g.addColorStop(0, '#7d4f25'); g.addColorStop(0.45, '#b57a3d'); g.addColorStop(1, '#74461d');
        x.fillStyle = g; x.fillRect(0, 0, 256, 256);
        for (var i2 = 0; i2 < 140; i2++) {
          x.strokeStyle = 'rgba(' + (36 + Math.random() * 46) + ',' + (20 + Math.random() * 26) + ',8,' + (0.06 + Math.random() * 0.2) + ')';
          x.lineWidth = 0.5 + Math.random() * 2.2;
          x.beginPath();
          var yy = Math.random() * 256;
          x.moveTo(0, yy);
          for (var xx = 0; xx <= 256; xx += 24) x.lineTo(xx, yy + Math.sin(xx / 34 + i2 * 0.7) * 3.4);
          x.stroke();
        }
        for (var p2 = 0; p2 < 700; p2++) {
          x.fillStyle = 'rgba(30,16,6,' + (0.05 + Math.random() * 0.16) + ')';
          x.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random(), 1 + Math.random() * 2);
        }
        for (var k2 = 0; k2 < 3; k2++) {
          var kx = 50 + Math.random() * 160, ky = 50 + Math.random() * 160;
          var kg = x.createRadialGradient(kx, ky, 1, kx, ky, 12 + Math.random() * 12);
          kg.addColorStop(0, 'rgba(40,20,8,.55)'); kg.addColorStop(1, 'rgba(40,20,8,0)');
          x.fillStyle = kg; x.beginPath(); x.arc(kx, ky, 24, 0, Math.PI * 2); x.fill();
        }
      } else if (kind === 'metal') {
        var gm = x.createLinearGradient(0, 0, 0, 256);
        gm.addColorStop(0, '#efe2c2'); gm.addColorStop(0.4, '#c8ac76'); gm.addColorStop(0.75, '#a58c5c'); gm.addColorStop(1, '#7f6b45');
        x.fillStyle = gm; x.fillRect(0, 0, 256, 256);
        for (var i3 = 0; i3 < 340; i3++) {
          x.strokeStyle = 'rgba(255,255,255,' + (Math.random() * 0.14) + ')';
          x.lineWidth = 0.5;
          var y3 = Math.random() * 256;
          x.beginPath(); x.moveTo(0, y3); x.lineTo(256, y3 + (Math.random() - 0.5) * 5); x.stroke();
        }
        for (var s3 = 0; s3 < 40; s3++) {
          x.strokeStyle = 'rgba(60,48,28,' + (0.05 + Math.random() * 0.12) + ')';
          x.lineWidth = 0.7;
          var x3 = Math.random() * 256, y4 = Math.random() * 256;
          x.beginPath(); x.moveTo(x3, y4); x.lineTo(x3 + (Math.random() - 0.5) * 40, y4 + (Math.random() - 0.5) * 8); x.stroke();
        }
        var mg = x.createRadialGradient(96, 70, 6, 128, 128, 180);
        mg.addColorStop(0, 'rgba(255,250,230,.20)'); mg.addColorStop(1, 'rgba(255,250,230,0)');
        x.fillStyle = mg; x.fillRect(0, 0, 256, 256);
      } else if (kind === 'lacquer') {
        var gl2 = x.createRadialGradient(84, 64, 8, 128, 128, 180);
        gl2.addColorStop(0, '#5a3420'); gl2.addColorStop(0.55, '#2b150c'); gl2.addColorStop(1, '#150a05');
        x.fillStyle = gl2; x.fillRect(0, 0, 256, 256);
        for (var i4 = 0; i4 < 80; i4++) {
          x.strokeStyle = 'rgba(255,176,90,' + (Math.random() * 0.07) + ')';
          x.lineWidth = 0.8; x.beginPath();
          x.moveTo(Math.random() * 256, Math.random() * 256);
          x.lineTo(Math.random() * 256, Math.random() * 256); x.stroke();
        }
        var lg = x.createLinearGradient(0, 0, 256, 256);
        lg.addColorStop(0, 'rgba(255,235,200,.10)'); lg.addColorStop(0.45, 'rgba(255,235,200,0)');
        x.fillStyle = lg; x.fillRect(0, 0, 256, 256);
      } else if (kind === 'gold') {
        var gg = x.createLinearGradient(0, 0, 256, 256);
        gg.addColorStop(0, '#fff2c4'); gg.addColorStop(0.35, '#e8c268'); gg.addColorStop(0.7, '#c99a3f'); gg.addColorStop(1, '#8a6220');
        x.fillStyle = gg; x.fillRect(0, 0, 256, 256);
        for (var gi = 0; gi < 180; gi++) {
          x.strokeStyle = 'rgba(255,250,220,' + (Math.random() * 0.18) + ')';
          x.lineWidth = 0.8;
          var gy = Math.random() * 256;
          x.beginPath(); x.moveTo(0, gy); x.lineTo(256, gy + (Math.random() - 0.5) * 14); x.stroke();
        }
        for (var gi2 = 0; gi2 < 30; gi2++) {
          x.strokeStyle = 'rgba(90,60,10,' + (0.06 + Math.random() * 0.12) + ')';
          x.lineWidth = 1.2; x.beginPath();
          x.moveTo(Math.random() * 256, 0); x.lineTo(Math.random() * 256, 256); x.stroke();
        }
      } else if (kind === 'bronze') {
        var bg2 = x.createRadialGradient(96, 80, 10, 128, 128, 190);
        bg2.addColorStop(0, '#8a6a45'); bg2.addColorStop(0.45, '#5d4630'); bg2.addColorStop(1, '#33251a');
        x.fillStyle = bg2; x.fillRect(0, 0, 256, 256);
        for (var bi2 = 0; bi2 < 1400; bi2++) {
          x.fillStyle = 'rgba(' + (180 + Math.random() * 60) + ',' + (150 + Math.random() * 50) + ',110,' + (Math.random() * 0.10) + ')';
          x.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 2, 1 + Math.random() * 2);
        }
        for (var bi3 = 0; bi3 < 24; bi3++) {
          x.strokeStyle = 'rgba(30,20,10,' + (0.08 + Math.random() * 0.12) + ')';
          x.lineWidth = 0.8; x.beginPath();
          x.arc(Math.random() * 256, Math.random() * 256, 10 + Math.random() * 40, 0, Math.PI * 2); x.stroke();
        }
      } else {
        x.fillStyle = '#2c3138'; x.fillRect(0, 0, 256, 256);
        for (var d4 = 0; d4 < 200; d4++) {
          x.fillStyle = 'rgba(255,255,255,' + (Math.random() * 0.04) + ')';
          x.fillRect(Math.random() * 256, Math.random() * 256, 1, 1);
        }
      }
      return cv;
    }
    function getTex(kind) {
      if (texCache[kind]) return texCache[kind];
      var t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texCanvas(kind));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      texCache[kind] = t;
      return t;
    }
    function compile(vs, fs) {
      function sh(type, src) {
        var sh2 = gl.createShader(type); gl.shaderSource(sh2, src); gl.compileShader(sh2);
        if (!gl.getShaderParameter(sh2, gl.COMPILE_STATUS)) { console.warn('shader', gl.getShaderInfoLog(sh2)); return null; }
        return sh2;
      }
      var v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs);
      if (!v || !f) return null;
      var p = gl.createProgram(); gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn('link', gl.getProgramInfoLog(p)); return null; }
      return p;
    }
    function buildObjects(type) {
      objs = [];
      var root = M();
      if (type === 'zither') root = Rx(-0.5);
      else if (type === 'handpan') root = mul(T(0, -0.15, 0), Rx(-1.0));
      else if (type === 'marimba') root = Rx(-0.55);
      else if (type === 'musicbox') root = mul(T(0, -0.1, 0), Rx(-0.22));
      else if (type === 'piano') root = mul(T(0, -0.1, 0), Rx(-0.34));
      else if (type === 'lyre') root = mul(T(0, -0.05, 0), Rx(-0.12));
      else if (type === 'zither3') root = mul(T(0, -0.05, 0), Rx(-0.42));
      var WOOD = 'wood', METAL = 'metal', LAC = 'lacquer';
      var wt = [1.0, 0.93, 0.82], mt = [1.0, 1.0, 1.0], lt = [1.0, 0.9, 0.85];
      var dark = [0.45, 0.4, 0.35];
      function add(mesh, tex, tint, x, y, z, sx, sy, sz, ry, rz) {
        var m = model(x || 0, y || 0, z || 0, sx == null ? 1 : sx, sy == null ? 1 : sy, sz == null ? 1 : sz, ry || 0, rz || 0, 0);
        objs.push({ mesh: mesh, tex: tex, tint: tint, model: mul(root, m) });
      }
      function disc(r, flat) {
        return mkLathe([[0.001, r], [r * 0.7, r * 0.75], [r, 0]], 20);
      }
      if (type === 'zither') {
        add(mkBox(3.4, 0.34, 0.92), WOOD, wt, 0, 0.17, 0);
        add(mkBox(3.42, 0.06, 0.94), WOOD, [1.06, 1.0, 0.9], 0, 0.37, 0);
        add(mkBox(0.22, 0.1, 0.94), LAC, lt, -1.66, 0.36, 0);
        add(mkBox(0.22, 0.1, 0.94), LAC, lt, 1.66, 0.36, 0);
        for (var i = 0; i < 21; i++) {
          var bx = -1.45 + i * 0.145;
          var bz = (i % 2 === 0) ? 0.1 : -0.1;
          add(mkBox(0.045, 0.13, 0.62), WOOD, [0.85, 0.72, 0.55], bx, 0.45, bz);
          add(mkBox(0.01, 0.01, 0.86), METAL, mt, bx, 0.52, 0);
        }
        add(mkLathe([[0.001, 0.11], [0.08, 0.1], [0.11, 0.0]], 20), LAC, dark, 1.25, 0.41, 0);
        for (var zl = 0; zl < 3; zl++) add(mkBox(0.05, 0.02, 0.9), LAC, lt, -1.2 + zl * 0.02, 0.05, 0);
      } else if (type === 'lute') {
        add(mkSphere(0.8, 28, 16), WOOD, wt, 0, -0.28, 0, 1, 1.12, 0.36);
        add(mkSphere(0.78, 28, 16), LAC, [1.25, 1.1, 1.0], 0, -0.28, 0.03, 1, 1.12, 0.3);
        add(mkBox(0.17, 1.1, 0.13), LAC, lt, 0, 0.85, 0);
        add(mkBox(0.26, 0.12, 0.1), LAC, lt, 0, 1.45, 0);
        add(mkSphere(0.09, 12, 8), LAC, lt, 0, 1.53, 0);
        add(mkSphere(0.15, 16, 10), LAC, dark, 0, -0.2, 0.24, 1, 1, 0.08);
        for (var pf = 0; pf < 9; pf++) add(mkBox(0.19, 0.02, 0.05), METAL, mt, 0, 0.32 + pf * 0.12, 0.06);
        for (var pp = 0; pp < 4; pp++) {
          add(mkBox(0.012, 1.9, 0.012), METAL, mt, -0.09 + pp * 0.06, 0.2, 0.19);
          add(mkCyl(0.02, 0.02, 0.12, 8), METAL, mt, -0.18 - (pp % 2) * 0.06, 1.5, 0, 1, 1, 1, 0, Math.PI / 2);
        }
      } else if (type === 'harp') {
        var GOLD = 'gold', goldT = [1.25, 1.02, 0.62];
        add(mkBox(2.0, 0.24, 0.72), GOLD, goldT, 0, -0.92, 0);
        add(mkCyl(0.42, 0.42, 0.16, 28), GOLD, goldT, 0.3, -0.74, 0);
        add(mkCyl(0.1, 0.1, 1.95, 18), GOLD, goldT, -0.86, 0.05, 0);
        add(mkCyl(0.13, 0.13, 0.08, 18), GOLD, goldT, -0.86, -0.35, 0);
        add(mkCyl(0.13, 0.13, 0.08, 18), GOLD, goldT, -0.86, 0.3, 0);
        add(mkSphere(0.16, 18, 12), GOLD, goldT, -0.86, 1.06, 0);
        for (var hn = 0; hn < 9; hn++) {
          var tt = hn / 8;
          var nx = -0.78 + tt * 1.55;
          var ny = 1.02 + Math.sin(tt * 1.35) * 0.42 - tt * tt * 0.1;
          add(mkBox(0.26, 0.16, 0.2), GOLD, goldT, nx, ny, 0, 1, 1, 1, 0, 0.9 - tt * 1.7);
          add(mkCyl(0.03, 0.03, 0.12, 10), GOLD, [1.35, 1.15, 0.85], nx, ny + 0.1, 0.06, 1, 1, 1, 0, 0.9 - tt * 1.7);
        }
        add(mkBox(1.62, 0.6, 0.09), GOLD, [1.45, 1.2, 0.8], 0.45, -0.2, 0.09, 1, 1, 1, 0, -0.12);
        add(mkBox(1.7, 0.16, 0.12), GOLD, goldT, 0.45, -0.5, 0.06, 1, 1, 1, 0, -0.12);
        for (var hs2 = 0; hs2 < 24; hs2++) {
          var hx2 = -0.42 + hs2 * 0.072;
          var topY2 = 1.0 - (hs2 / 24) * 0.55;
          var botY2 = -0.45 + (hs2 / 24) * 0.22;
          var len2 = topY2 - botY2;
          add(mkCyl(0.006, 0.006, len2, 6), METAL, [1.15, 1.15, 1.2], hx2, (topY2 + botY2) / 2, 0.1);
        }
        add(mkBox(0.14, 0.05, 0.05), GOLD, goldT, -0.2, -0.98, 0.3);
        add(mkBox(0.14, 0.05, 0.05), GOLD, goldT, 0, -0.98, 0.3);
        add(mkBox(0.14, 0.05, 0.05), GOLD, goldT, 0.2, -0.98, 0.3);
      } else if (type === 'violin') {
        add(mkSphere(0.42, 24, 14), WOOD, wt, 0, 0.42, 0, 1, 1.2, 0.42);
        add(mkSphere(0.52, 24, 14), WOOD, wt, 0, -0.38, 0, 1, 1.02, 0.44);
        add(mkBox(0.13, 1.2, 0.1), LAC, lt, 0, 1.0, -0.02);
        add(mkBox(0.21, 0.09, 0.1), LAC, lt, 0, 1.55, -0.02);
        add(mkSphere(0.1, 12, 8), LAC, lt, 0, 1.64, -0.02);
        add(mkBox(0.16, 0.05, 0.16), WOOD, [0.75, 0.62, 0.45], 0, 0.06, 0.24);
        add(mkBox(0.1, 0.4, 0.06), WOOD, [0.75, 0.62, 0.45], 0, -0.35, 0.24);
        add(mkBox(0.03, 0.16, 0.02), LAC, dark, -0.15, 0.16, 0.26, 1, 1, 1, 0, 0.4);
        add(mkBox(0.03, 0.16, 0.02), LAC, dark, 0.15, 0.16, 0.26, 1, 1, 1, 0, -0.4);
        for (var vi = 0; vi < 4; vi++) {
          add(mkBox(0.01, 1.9, 0.01), METAL, mt, -0.06 + vi * 0.04, 0.55, 0.18);
          add(mkCyl(0.018, 0.018, 0.12, 8), METAL, mt, -0.12 - (vi % 2) * 0.07, 1.5, 0, 1, 1, 1, 0, Math.PI / 2);
        }
      } else if (type === 'handpan') {
        var BR = 'bronze', brT = [1.0, 0.9, 0.76];
        var hpPts = [[0.02, 0.2], [0.5, 0.18], [0.86, 0.08], [1.02, -0.06], [0.96, -0.2], [0.55, -0.27], [0.02, -0.27]];
        add(mkLathe(hpPts, 44), BR, brT, 0, 0, 0);
        add(mkCyl(1.02, 1.02, 0.07, 44), BR, [0.8, 0.72, 0.6], 0, -0.05, 0);
        add(mkLathe([[0.001, 0.12], [0.16, 0.1], [0.32, 0.02], [0.36, -0.04]], 28), BR, [1.1, 1.0, 0.86], 0, 0.04, 0);
        add(mkSphere(0.36, 26, 14), BR, [1.05, 0.96, 0.82], 0, 0.0, 0, 1, 0.55, 1);
        var angs2 = [-90, -45, 0, 45, 90, 135, 180, 225];
        for (var ha2 = 0; ha2 < 8; ha2++) {
          var ra3 = angs2[ha2] * Math.PI / 180;
          add(mkSphere(0.15, 16, 10), BR, [1.0, 0.92, 0.78], Math.cos(ra3) * 0.6, 0.045, Math.sin(ra3) * 0.6, 1, 0.42, 1);
          add(mkCyl(0.04, 0.04, 0.05, 10), BR, [0.7, 0.62, 0.5], Math.cos(ra3) * 0.6, 0.11, Math.sin(ra3) * 0.6);
        }
        add(mkCyl(0.05, 0.05, 0.06, 12), BR, [0.6, 0.52, 0.42], 0.82, 0.02, 0);
      } else if (type === 'marimba') {
        var palette = [
          [1.75, 0.68, 0.62], [1.8, 0.98, 0.6], [1.7, 1.45, 0.65],
          [0.82, 1.5, 0.85], [0.65, 1.4, 1.25], [0.75, 1.05, 1.65],
          [1.2, 0.85, 1.5], [1.7, 0.78, 0.85], [1.75, 1.1, 0.7], [1.6, 1.35, 0.75]
        ];
        for (var mr = 0; mr < 2; mr++) add(mkBox(3.25, 0.08, 0.1), WOOD, [0.72, 0.56, 0.4], 0, 0.26, mr === 0 ? -0.62 : 0.62);
        for (var mi = 0; mi < 10; mi++) {
          var len = 1.5 + (mi % 5) * 0.14;
          add(mkBox(0.26, 0.1, len), 'lacquer', palette[mi], -1.32 + mi * 0.29, 0.24, 0);
          add(mkSphere(0.022, 8, 6), METAL, mt, -1.32 + mi * 0.29, 0.31, -0.52);
          add(mkSphere(0.022, 8, 6), METAL, mt, -1.32 + mi * 0.29, 0.31, 0.52);
        }
        for (var mt2 = 0; mt2 < 10; mt2++) add(mkCyl(0.09, 0.09, 0.62, 12), METAL, [0.8, 0.78, 0.72], -1.32 + mt2 * 0.29, -0.4, 0);
        add(mkBox(3.3, 0.08, 1.95), WOOD, [0.7, 0.58, 0.44], 0, -0.72, 0);
        for (var ml = 0; ml < 4; ml++) add(mkBox(0.1, 0.9, 0.1), WOOD, [0.6, 0.48, 0.34], -1.5 + ml * 1.0, -0.3, 0.9);
      } else if (type === 'musicbox') {
        add(mkBox(1.9, 0.55, 1.25), WOOD, wt, 0, -0.25, 0);
        add(mkBox(1.94, 0.08, 1.29), WOOD, [1.05, 1.0, 0.9], 0, 0.05, 0, 1, 1, 1, 0, 0);
        add(mkCyl(0.24, 0.24, 1.7, 22), METAL, mt, 0, 0.18, 0, 1, 1, 1, 0, Math.PI / 2);
        for (var pn = 0; pn < 14; pn++) add(mkBox(0.02, 0.05, 0.02), METAL, [0.85, 0.82, 0.72], -0.7 + pn * 0.105, 0.42, 0.16 + (pn % 3) * 0.05);
        for (var ti = 0; ti < 14; ti++) add(mkBox(0.045, 0.32, 0.035), METAL, mt, -0.68 + ti * 0.1, 0.35, 0.42);
        add(mkCyl(0.06, 0.06, 0.2, 12), METAL, mt, 0.9, 0.15, -0.35, 1, 1, 1, 0, Math.PI / 2);
        add(mkBox(0.16, 0.03, 0.05), METAL, mt, 1.02, 0.15, -0.35);
      } else if (type === 'piano') {
        var black = [0.24, 0.24, 0.26];
        var bodyTint = [0.26, 0.26, 0.29];
        add(mkBox(2.3, 0.32, 1.55), LAC, bodyTint, -0.1, 0, -0.15);
        add(mkCyl(0.78, 0.78, 0.32, 40), LAC, bodyTint, 0.88, 0, -0.2);
        add(mkBox(2.42, 0.05, 1.6), LAC, [0.4, 0.4, 0.44], -0.1, 0.18, -0.15);
        add(mkBox(2.2, 0.08, 0.52), LAC, [0.14, 0.14, 0.16], 0, -0.02, 0.95);
        var wk = 0, wcount = 52;
        for (var kw2 = 0; kw2 < wcount; kw2++) {
          var kx2 = -1.04 + kw2 * 0.0408;
          add(mkBox(0.038, 0.05, 0.44), 'lacquer', [1.5, 1.48, 1.42], kx2, 0.05, 1.0);
          var oct = kw2 % 7;
          if (oct === 0 || oct === 1 || oct === 3 || oct === 4 || oct === 5) {
            add(mkBox(0.024, 0.055, 0.28), LAC, black, kx2 + 0.0204, 0.09, 0.9);
          }
        }
        add(mkBox(2.2, 0.06, 0.06), LAC, [0.16, 0.16, 0.18], 0, 0.02, 1.24);
        add(mkBox(2.2, 0.05, 1.45), LAC, [0.3, 0.3, 0.33], 0.0, 0.55, -0.55, 1, 1, 1, 0, 0, 0);
        add(mkBox(2.25, 0.06, 1.5), LAC, [0.42, 0.42, 0.47], 0, 0.62, -0.62);
        add(mkCyl(0.03, 0.03, 0.75, 10), METAL, mt, 0.95, 0.42, -1.05, 1, 1, 1, 0, 0.5);
        add(mkCyl(0.09, 0.09, 1.05, 16), LAC, [0.3, 0.3, 0.33], -0.95, -0.62, 0.55);
        add(mkCyl(0.09, 0.09, 1.05, 16), LAC, [0.3, 0.3, 0.33], 0.9, -0.62, 0.5);
        add(mkCyl(0.09, 0.09, 1.05, 16), LAC, [0.3, 0.3, 0.33], 0.15, -0.62, -0.95);
        add(mkCyl(0.035, 0.035, 0.1, 10), METAL, mt, -0.12, -0.55, 0.8);
        add(mkCyl(0.035, 0.035, 0.1, 10), METAL, mt, 0, -0.55, 0.8);
        add(mkCyl(0.035, 0.035, 0.1, 10), METAL, mt, 0.12, -0.55, 0.8);
        add(mkBox(1.3, 0.42, 0.04), LAC, [0.2, 0.2, 0.22], 0, 0.48, -0.05, 1, 1, 1, 0, 0, 0);
      } else if (type === 'sax') {
        var gold = [1.15, 0.95, 0.55];
        add(mkCyl(0.1, 0.1, 1.1, 18), METAL, gold, 0, 0.45, 0);
        add(mkCyl(0.1, 0.1, 0.55, 18), METAL, gold, 0.22, -0.1, 0, 1, 1, 1, 0, 1.1);
        add(mkCyl(0.1, 0.14, 0.5, 18), METAL, gold, 0.42, -0.5, 0, 1, 1, 1, 0, 0.5);
        add(mkLathe([[0.14, 0.2], [0.2, 0.1], [0.3, 0.0], [0.34, -0.12]], 24), METAL, gold, 0.52, -0.72, 0);
        add(mkCyl(0.03, 0.03, 0.2, 10), METAL, gold, -0.06, 1.02, 0, 1, 1, 1, 0, 0.4);
        for (var sk = 0; sk < 7; sk++) add(mkSphere(0.045, 10, 8), METAL, [0.85, 0.8, 0.7], 0.09, 0.85 - sk * 0.14, 0.09);
      } else if (type === 'trumpet') {
        var brass = [1.2, 1.0, 0.6];
        add(mkCyl(0.09, 0.09, 1.5, 18), METAL, brass, 0, 0.2, 0, 1, 1, 1, 0, Math.PI / 2);
        add(mkLathe([[0.09, 0.0], [0.16, 0.06], [0.28, 0.16], [0.36, 0.28]], 24), METAL, brass, 0.78, 0.2, 0, 1, 1, 1, 0, -Math.PI / 2);
        add(mkCyl(0.055, 0.055, 0.22, 12), METAL, brass, -0.85, 0.2, 0, 1, 1, 1, 0, Math.PI / 2);
        for (var tv = 0; tv < 3; tv++) {
          add(mkCyl(0.045, 0.045, 0.28, 12), METAL, [0.9, 0.85, 0.75], -0.1 + tv * 0.14, 0.36, 0);
          add(mkCyl(0.03, 0.03, 0.12, 10), METAL, [0.8, 0.75, 0.65], -0.1 + tv * 0.14, 0.52, 0);
        }
      } else if (type === 'guitar') {
        add(mkSphere(0.62, 24, 14), WOOD, wt, 0, -0.42, 0, 1, 1.05, 0.32);
        add(mkSphere(0.5, 24, 14), WOOD, wt, 0, 0.18, 0, 1, 0.95, 0.3);
        add(mkSphere(0.17, 16, 10), LAC, dark, 0, 0.05, 0.17, 1, 1, 0.06);
        add(mkBox(0.14, 1.5, 0.1), WOOD, wt, 0, 1.05, 0);
        add(mkBox(0.22, 0.24, 0.08), LAC, [0.3, 0.28, 0.26], 0, 1.86, 0);
        add(mkBox(0.3, 0.06, 0.12), WOOD, [0.7, 0.58, 0.44], 0, -0.6, 0.2);
        for (var gs2 = 0; gs2 < 6; gs2++) add(mkBox(0.008, 1.55, 0.008), METAL, mt, -0.05 + gs2 * 0.02, 0.75, 0.14);
        add(mkBox(0.24, 0.05, 0.05), LAC, [0.35, 0.32, 0.3], 0, 1.1, 0.12);
      } else if (type === 'bass') {
        add(mkSphere(0.7, 24, 14), WOOD, wt, 0, -0.5, 0, 1, 1.06, 0.34);
        add(mkSphere(0.55, 24, 14), WOOD, wt, 0, 0.2, 0, 1, 0.95, 0.32);
        add(mkBox(0.16, 2.2, 0.12), WOOD, wt, 0, 1.5, 0);
        add(mkBox(0.28, 0.3, 0.1), LAC, [0.28, 0.26, 0.24], 0, 2.7, 0);
        add(mkBox(0.26, 0.09, 0.14), LAC, [0.22, 0.2, 0.2], 0, -0.2, 0.18);
        for (var bs2 = 0; bs2 < 4; bs2++) add(mkBox(0.012, 2.3, 0.012), METAL, mt, -0.05 + bs2 * 0.033, 1.6, 0.1);
      } else if (type === 'recorder') {
        add(mkCyl(0.13, 0.09, 2.6, 20), WOOD, [0.95, 0.86, 0.72], 0, 0.1, 0, 1, 1, 1, 0, Math.PI / 2);
        add(mkBox(0.24, 0.13, 0.13), WOOD, [0.85, 0.76, 0.62], -1.45, 0.1, 0);
        add(mkCyl(0.16, 0.16, 0.16, 18), WOOD, [0.9, 0.8, 0.66], 1.35, 0.1, 0, 1, 1, 1, 0, Math.PI / 2);
        for (var rh = 0; rh < 8; rh++) add(mkSphere(0.045, 10, 8), LAC, [0.25, 0.2, 0.16], -0.4 + rh * 0.19, 0.19, 0, 1, 0.12, 1);
      } else if (type === 'panflute') {
        var lengths = [2.0, 1.85, 1.7, 1.55, 1.42, 1.3, 1.18, 1.05];
        for (var pfp = 0; pfp < 8; pfp++) {
          add(mkCyl(0.085, 0.085, lengths[pfp], 16), WOOD, [1.0, 0.9, 0.74], -1.15 + pfp * 0.33, -0.15 + lengths[pfp] * 0.5 - 0.2, 0, 1, 1, 1, 0, Math.PI / 2);
          add(mkCyl(0.09, 0.09, 0.05, 16), WOOD, [0.8, 0.68, 0.52], -1.15 + pfp * 0.33, -0.6, 0, 1, 1, 1, 0, Math.PI / 2);
        }
        add(mkBox(2.7, 0.08, 0.12), LAC, [0.3, 0.26, 0.22], 0, 0.35, 0);
        add(mkBox(2.7, 0.08, 0.12), LAC, [0.3, 0.26, 0.22], 0, -0.35, 0);
      } else if (type === 'lyre') {
        var LY_GOLD = [1.3, 1.08, 0.66], LY_STR = [0.86, 0.96, 1.2];
        add(mkBox(1.15, 0.18, 0.36), LAC, [0.55, 0.4, 0.22], 0, -0.88, 0);
        add(mkLathe([[0.02, 0.09], [0.2, 0.08], [0.34, 0.02], [0.36, -0.06]], 24), 'gold', LY_GOLD, 0, -0.86, 0);
        for (var la = 0; la < 2; la++) {
          var sgn = la === 0 ? -1 : 1;
          for (var ls = 0; ls < 6; ls++) {
            var lyy = -0.7 + ls * 0.32;
            var lxx = sgn * (0.34 + Math.sin(ls / 5 * 1.1) * 0.3);
            add(mkCyl(0.05, 0.05, 0.36, 12), 'gold', LY_GOLD, lxx, lyy, 0, 1, 1, 1, 0, sgn * (0.55 - ls * 0.16));
          }
          add(mkSphere(0.09, 12, 8), 'gold', [1.4, 1.2, 0.8], sgn * 0.58, 1.02, 0);
        }
        add(mkCyl(0.055, 0.055, 1.25, 14), 'gold', LY_GOLD, 0, 1.02, 0, 1, 1, 1, 0, Math.PI / 2);
        for (var lst = 0; lst < 21; lst++) {
          var lx = -0.52 + lst * 0.052;
          var lyTop = 0.98 - Math.abs(lx) * 0.22;
          add(mkCyl(0.006, 0.006, lyTop + 0.72, 6), METAL, LY_STR, lx, (lyTop - 0.72) / 2, 0.02);
        }
        add(mkBox(0.9, 0.05, 0.12), 'gold', [1.1, 0.92, 0.6], 0, -0.72, 0.12);
        for (var lp = 0; lp < 5; lp++) add(mkSphere(0.035, 10, 8), 'gold', [1.5, 1.3, 0.9], -0.3 + lp * 0.15, -0.74, 0.14);
      } else if (type === 'zither3') {
        var ZT = [1.15, 0.88, 1.4], ZT_STR = [0.92, 0.94, 1.2];
        add(mkBox(3.0, 0.26, 0.86), LAC, ZT, 0, 0.12, 0);
        add(mkBox(3.02, 0.06, 0.88), LAC, [1.25, 1.0, 1.5], 0, 0.3, 0);
        add(mkBox(0.24, 0.12, 0.88), 'gold', [1.2, 1.0, 0.66], -1.5, 0.3, 0);
        add(mkBox(0.24, 0.12, 0.88), 'gold', [1.2, 1.0, 0.66], 1.5, 0.3, 0);
        for (var zs = 0; zs < 21; zs++) {
          var zx = -1.3 + zs * 0.13;
          add(mkCyl(0.006, 0.006, 0.8, 6), METAL, ZT_STR, zx, 0.38, 0);
          if (zs % 2 === 0) add(mkBox(0.05, 0.1, 0.5), 'gold', [1.15, 0.95, 0.7], zx, 0.4, 0);
        }
        add(mkSphere(0.28, 20, 12), LAC, [0.9, 0.7, 1.2], -0.6, 0.5, 0.1, 1, 0.35, 1);
        add(mkSphere(0.2, 16, 10), LAC, [1.1, 0.85, 1.35], 0.75, 0.55, -0.1, 1, 0.3, 1);
        for (var zp = 0; zp < 8; zp++) {
          var za = zp / 8 * Math.PI * 2;
          add(mkSphere(0.05, 10, 6), LAC, [1.3, 0.95, 1.5], Math.cos(za) * 1.7, 0.55 + Math.sin(za) * 0.25, Math.sin(za) * 0.5, 1, 0.35, 1);
        }
      } else if (type === 'bells') {
        add(mkBox(3.0, 0.14, 0.34), WOOD, wt, 0, 1.15, 0);
        add(mkBox(0.1, 0.14, 0.34), LAC, lt, -1.5, 1.28, 0);
        add(mkBox(0.1, 0.14, 0.34), LAC, lt, 1.5, 1.28, 0);
        for (var bi = 0; bi < 8; bi++) {
          var bxx = -1.2 + bi * 0.34;
          add(mkCyl(0.018, 0.018, 0.28, 8), METAL, mt, bxx, 0.95, 0);
          add(mkLathe([[0.02, 0.24], [0.11, 0.22], [0.18, 0.1], [0.21, -0.06], [0.16, -0.16], [0.02, -0.16]], 24), METAL, mt, bxx, 0.6, 0);
          add(mkSphere(0.05, 12, 8), METAL, [0.7, 0.68, 0.62], bxx, 0.42, 0);
          add(mkLathe([[0.02, 0.03], [0.16, 0.02], [0.21, -0.02]], 20), METAL, [0.92, 0.88, 0.78], bxx, 0.82, 0);
        }
      } else if (type === 'flute') {
        var SIL = [1.18, 1.2, 1.25];
        add(mkCyl(0.115, 0.115, 2.9, 24), METAL, SIL, 0, 0.05, 0, 1, 1, 1, 0, Math.PI / 2);
        add(mkCyl(0.13, 0.13, 0.1, 24), METAL, SIL, -0.95, 0.05, 0, 1, 1, 1, 0, Math.PI / 2);
        add(mkCyl(0.13, 0.13, 0.1, 24), METAL, SIL, 0.95, 0.05, 0, 1, 1, 1, 0, Math.PI / 2);
        add(mkBox(0.42, 0.05, 0.24), METAL, SIL, -1.15, 0.17, 0, 1, 1, 1, 0, 0);
        add(mkBox(0.16, 0.06, 0.16), LAC, [0.2, 0.2, 0.22], -1.25, 0.2, 0);
        add(mkCyl(0.14, 0.14, 0.16, 24), METAL, SIL, 1.5, 0.05, 0, 1, 1, 1, 0, Math.PI / 2);
        add(mkCyl(0.05, 0.05, 0.06, 10), METAL, SIL, 1.6, 0.05, 0);
        for (var fk = 0; fk < 12; fk++) {
          var fx = -0.75 + fk * 0.16;
          add(mkCyl(0.06, 0.06, 0.045, 12), METAL, SIL, fx, 0.16, 0, 1, 1, 1, 0, 0);
          add(mkCyl(0.05, 0.05, 0.06, 10), LAC, [0.25, 0.27, 0.3], fx, 0.2, 0);
          add(mkBox(0.02, 0.02, 0.26), METAL, [0.9, 0.92, 0.95], fx + 0.05, 0.17, 0.1);
        }
        add(mkCyl(0.018, 0.018, 2.2, 8), METAL, [0.95, 0.97, 1.0], -0.1, 0.2, 0.14, 1, 1, 1, 0, Math.PI / 2);
      } else if (type === 'flute') {
        markup += '<defs><linearGradient id="sil" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f8fb"/><stop offset=".45" stop-color="#c7d2da"/><stop offset="1" stop-color="#7d8b96"/></linearGradient></defs>';
        markup += '<rect x="16" y="92" width="288" height="20" rx="10" fill="url(#sil)" stroke="#5d6a74" stroke-width="1.5"/>';
        markup += '<rect x="10" y="88" width="16" height="28" rx="6" fill="#9fb0bc" stroke="#5d6a74" stroke-width="1.2"/>';
        markup += '<rect x="294" y="88" width="16" height="28" rx="6" fill="#9fb0bc" stroke="#5d6a74" stroke-width="1.2"/>';
        markup += '<rect x="46" y="80" width="58" height="12" rx="6" fill="#cfdae2" stroke="#5d6a74" stroke-width="1.2"/>';
        markup += '<ellipse cx="76" cy="86" rx="12" ry="5" fill="#4a565e"/>';
        for (i = 0; i < 12; i++) { x = 118 + i * 13; markup += '<circle cx="' + x + '" cy="102" r="7" fill="#e8f0f5" stroke="#6b7a85" stroke-width="1.6"/><circle cx="' + x + '" cy="102" r="3" fill="#39444c"/>'; }
        markup += '<rect x="150" y="96" width="120" height="3" rx="1.5" fill="#8fa0ab"/>';
      } else if (type === 'sax') {
        markup += '<defs><linearGradient id="gld2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffeeb8"/><stop offset=".5" stop-color="#d8ad4e"/><stop offset="1" stop-color="#8a6220"/></linearGradient></defs>';
        markup += '<path d="M150 34 Q150 18 168 18 L186 18 Q204 18 204 36 L204 108 Q204 150 236 158 Q262 164 262 138" fill="none" stroke="url(#gld2)" stroke-width="20" stroke-linecap="round"/>';
        markup += '<path d="M262 138 Q262 118 244 112" fill="none" stroke="url(#gld2)" stroke-width="16" stroke-linecap="round"/>';
        markup += '<ellipse cx="246" cy="110" rx="26" ry="18" fill="#f0d27f" stroke="#8a6220" stroke-width="2"/>';
        markup += '<rect x="190" y="14" width="18" height="34" rx="8" fill="#c9a24a" stroke="#6b4a12" stroke-width="1.5"/>';
        for (i = 0; i < 7; i++) { y = 56 + i * 12; markup += '<circle cx="204" cy="' + y + '" r="6" fill="#f7e6ad" stroke="#8a6220" stroke-width="1.2"/>'; }
      } else if (type === 'trumpet') {
        markup += '<defs><linearGradient id="brs" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff0bd"/><stop offset=".5" stop-color="#dfb055"/><stop offset="1" stop-color="#8a6220"/></linearGradient></defs>';
        markup += '<rect x="30" y="96" width="200" height="24" rx="12" fill="url(#brs)" stroke="#6b4a12" stroke-width="1.5"/>';
        markup += '<path d="M230 88 L300 62 L300 154 L230 128 Z" fill="url(#brs)" stroke="#6b4a12" stroke-width="1.5"/>';
        markup += '<rect x="18" y="90" width="22" height="36" rx="8" fill="#c9a24a" stroke="#6b4a12" stroke-width="1.2"/>';
        for (i = 0; i < 3; i++) { x = 120 + i * 26; markup += '<rect x="' + x + '" y="70" width="14" height="30" rx="4" fill="#e8c268" stroke="#6b4a12" stroke-width="1.2"/><circle cx="' + (x + 7) + '" cy="68" r="7" fill="#f7e6ad" stroke="#6b4a12" stroke-width="1.2"/>'; }
      } else if (type === 'guitar') {
        markup += '<defs><radialGradient id="gbody" cx=".4" cy=".35"><stop offset="0" stop-color="#e8b87a"/><stop offset=".7" stop-color="#a86a33"/><stop offset="1" stop-color="#5d3a17"/></radialGradient></defs>';
        markup += '<ellipse cx="160" cy="130" rx="62" ry="48" fill="url(#gbody)" stroke="#3a2512" stroke-width="2"/>';
        markup += '<ellipse cx="160" cy="86" rx="48" ry="34" fill="url(#gbody)" stroke="#3a2512" stroke-width="2"/>';
        markup += '<circle cx="160" cy="102" r="14" fill="#2a1a0d" stroke="#6b4a25" stroke-width="2"/>';
        markup += '<rect x="152" y="16" width="16" height="76" rx="4" fill="#6b4423" stroke="#3a2512" stroke-width="1.5"/>';
        markup += '<rect x="146" y="8" width="28" height="20" rx="4" fill="#3a2512"/>';
        markup += '<rect x="138" y="150" width="44" height="8" rx="4" fill="#3a2512"/>';
        for (i = 0; i < 6; i++) { x = 148 + i * 5; markup += '<line x1="' + x + '" y1="20" x2="' + x + '" y2="152" stroke="#f3e2bf" stroke-width="1"/>'; }
      } else if (type === 'bass') {
        markup += '<defs><radialGradient id="bbody" cx=".4" cy=".35"><stop offset="0" stop-color="#d6a468"/><stop offset=".7" stop-color="#8a5326"/><stop offset="1" stop-color="#4a2c10"/></radialGradient></defs>';
        markup += '<ellipse cx="160" cy="132" rx="70" ry="52" fill="url(#bbody)" stroke="#3a2512" stroke-width="2"/>';
        markup += '<ellipse cx="160" cy="82" rx="52" ry="36" fill="url(#bbody)" stroke="#3a2512" stroke-width="2"/>';
        markup += '<rect x="150" y="10" width="20" height="80" rx="5" fill="#5d3a17" stroke="#3a2512" stroke-width="1.5"/>';
        markup += '<rect x="144" y="4" width="32" height="18" rx="4" fill="#2a1a0d"/>';
        markup += '<rect x="132" y="146" width="56" height="10" rx="5" fill="#2a1a0d"/>';
        for (i = 0; i < 4; i++) { x = 148 + i * 8; markup += '<line x1="' + x + '" y1="16" x2="' + x + '" y2="148" stroke="#f3e2bf" stroke-width="1.4"/>'; }
      } else if (type === 'recorder') {
        markup += '<defs><linearGradient id="recw" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e8cfa8"/><stop offset=".5" stop-color="#b07a43"/><stop offset="1" stop-color="#6b4423"/></linearGradient></defs>';
        markup += '<rect x="26" y="86" width="264" height="30" rx="15" fill="url(#recw)" stroke="#3a2512" stroke-width="2"/>';
        markup += '<rect x="14" y="90" width="26" height="22" rx="8" fill="#8a5f33" stroke="#3a2512" stroke-width="1.5"/>';
        markup += '<rect x="286" y="84" width="22" height="34" rx="10" fill="#8a5f33" stroke="#3a2512" stroke-width="1.5"/>';
        markup += '<rect x="60" y="82" width="36" height="12" rx="6" fill="#3a2512"/>';
        for (i = 0; i < 8; i++) { x = 112 + i * 20; markup += '<circle cx="' + x + '" cy="101" r="6" fill="#2a1a0d" stroke="#8a5f33" stroke-width="1.5"/>'; }
      } else if (type === 'panflute') {
        markup += '<defs><linearGradient id="panw" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0dcb4"/><stop offset=".5" stop-color="#c39a63"/><stop offset="1" stop-color="#7a5326"/></linearGradient></defs>';
        for (i = 0; i < 8; i++) {
          h = 96 + (i % 4) * 8;
          x = 44 + i * 30;
          markup += '<rect x="' + x + '" y="' + (176 - h) + '" width="24" height="' + h + '" rx="10" fill="url(#panw)" stroke="#5d3d1e" stroke-width="1.6"/>';
          markup += '<ellipse cx="' + (x + 12) + '" cy="' + (176 - h + 6) + '" rx="8" ry="4" fill="#3a2512"/>';
        }
        markup += '<rect x="36" y="82" width="252" height="9" rx="4" fill="#5d3d1e"/>';
        markup += '<rect x="36" y="132" width="252" height="9" rx="4" fill="#5d3d1e"/>';
      } else if (type === 'winds') {        add(mkCyl(0.16, 0.16, 3.1, 26), METAL, mt, 0, 0.05, 0, 1, 1, 1, 0, Math.PI / 2);
        add(mkCyl(0.18, 0.18, 0.18, 20), METAL, [0.9, 0.88, 0.8], -1.6, 0.05, 0, 1, 1, 1, 0, Math.PI / 2);
        add(mkCyl(0.2, 0.2, 0.22, 20), METAL, [0.8, 0.78, 0.7], 1.6, 0.05, 0, 1, 1, 1, 0, Math.PI / 2);
        for (var wi = 0; wi < 7; wi++) {
          var wx = -0.95 + wi * 0.32;
          add(mkSphere(0.075, 14, 8), LAC, [0.32, 0.34, 0.35], wx, 0.21, 0, 1, 0.12, 1);
          add(mkBox(0.09, 0.05, 0.12), METAL, mt, wx, 0.27, 0.06);
        }
      }
    }

    var VS = 'attribute vec3 aPos;attribute vec3 aNrm;attribute vec2 aUV;uniform mat4 uMVP;uniform mat4 uModel;varying vec3 vN;varying vec2 vUV;varying vec3 vP;void main(){vN=mat3(uModel[0].xyz,uModel[1].xyz,uModel[2].xyz)*aNrm;vP=(uModel*vec4(aPos,1.0)).xyz;vUV=aUV;gl_Position=uMVP*vec4(aPos,1.0);}';
    var FS = 'precision mediump float;varying vec3 vN;varying vec2 vUV;varying vec3 vP;uniform sampler2D uTex;uniform vec3 uTint;uniform float uShine;uniform vec3 uLight;void main(){vec3 N=normalize(vN);vec3 L=normalize(uLight);float d=max(dot(N,L),0.0);vec3 V=normalize(vec3(0.0,0.0,6.0)-vP);vec3 H=normalize(L+V);float sp=pow(max(dot(N,H),0.0),uShine);vec3 base=texture2D(uTex,vUV).rgb*uTint;vec3 col=base*(0.26+0.86*d)+vec3(0.9,0.86,0.8)*sp*0.45;float rim=pow(1.0-max(dot(N,V),0.0),3.0);col+=vec3(0.55,0.6,0.7)*rim*0.35;gl_FragColor=vec4(col,1.0);}';
    function resize() {
      if (!canvas) return;
      var w = hostEl.clientWidth || 320, h = hostEl.clientHeight || 200;
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
    }
    function render(ts) {
      if (!gl || !canvas) return;
      raf = requestAnimationFrame(render);
      resize();
      var asp = canvas.width / Math.max(1, canvas.height);
      gl.clearColor(0.024, 0.035, 0.05, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      var view = lookAt([0, 0.55, 6.1], [0, 0.28, 0], [0, 1, 0]);
      var proj = persp(0.66, asp, 0.1, 60);
      var spin = Math.sin(ts * 0.00025) * 0.16 + userRotY;
      var bob = Math.sin(ts * 0.0006) * 0.03;
      gl.useProgram(prog);
      gl.uniform3f(loc.light, -0.45, 0.85, 0.65);
      for (var i = 0; i < objs.length; i++) {
        var o = objs[i];
        var mdl = mul(mul(mul(Rx(userRotX), Ry(spin)), T(0, bob, 0)), o.model);
        var mvp = mul(proj, mul(view, mdl));
        gl.uniformMatrix4fv(loc.mvp, false, mvp);
        gl.uniformMatrix4fv(loc.model, false, mdl);
        gl.uniform3fv(loc.tint, o.tint);
        gl.uniform1f(loc.shine, o.tex === 'metal' ? 42 : 16);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, getTex(o.tex));
        gl.uniform1i(loc.tex, 0);
        var b = o.mesh;
        if (!b.buf) {
          b.buf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, b.buf);
          gl.bufferData(gl.ARRAY_BUFFER, b.v, gl.STATIC_DRAW);
        } else gl.bindBuffer(gl.ARRAY_BUFFER, b.buf);
        gl.enableVertexAttribArray(loc.pos); gl.vertexAttribPointer(loc.pos, 3, gl.FLOAT, false, 32, 0);
        gl.enableVertexAttribArray(loc.nrm); gl.vertexAttribPointer(loc.nrm, 3, gl.FLOAT, false, 32, 12);
        gl.enableVertexAttribArray(loc.uv); gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 32, 24);
        if (!b.ibuf) {
          b.ibuf = gl.createBuffer();
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b.ibuf);
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, b.i, gl.STATIC_DRAW);
        } else gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b.ibuf);
        gl.drawElements(gl.TRIANGLES, b.i.length, gl.UNSIGNED_SHORT, 0);
      }
    }
    function rotate(dx, dy) {
      userRotY += dx * 0.008;
      userRotX = Math.max(-0.7, Math.min(0.7, userRotX + dy * 0.006));
    }
    function resetRot() { userRotY = 0; userRotX = 0; }
    function mount(host, type) {
      stop();
      resetRot();
      hostEl = host;
      canvas = document.createElement('canvas');
      canvas.className = 'gs-canvas';
      host.appendChild(canvas);
      gl = canvas.getContext('webgl', { antialias: true, alpha: false, premultipliedAlpha: false }) || canvas.getContext('experimental-webgl');
      if (!gl) { canvas.remove(); canvas = null; hostEl = null; return false; }
      prog = compile(VS, FS);
      if (!prog) { canvas.remove(); canvas = null; gl = null; return false; }
      loc.pos = gl.getAttribLocation(prog, 'aPos');
      loc.nrm = gl.getAttribLocation(prog, 'aNrm');
      loc.uv = gl.getAttribLocation(prog, 'aUV');
      loc.mvp = gl.getUniformLocation(prog, 'uMVP');
      loc.model = gl.getUniformLocation(prog, 'uModel');
      loc.tint = gl.getUniformLocation(prog, 'uTint');
      loc.shine = gl.getUniformLocation(prog, 'uShine');
      loc.light = gl.getUniformLocation(prog, 'uLight');
      loc.tex = gl.getUniformLocation(prog, 'uTex');
      try { buildObjects(type); texCache = {}; render(0); } catch (e) { stop(); return false; }
      return true;
    }
    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (canvas) { canvas.remove(); canvas = null; }
      if (gl) { try { gl.getExtension('WEBGL_lose_context').loseContext(); } catch (e) {} }
      gl = null; prog = null; objs = []; hostEl = null; texCache = {};
    }
    return { mount: mount, stop: stop, rotate: rotate, resetRot: resetRot, _build: function (t) { buildObjects(t); return objs.length; } };
  })();
  if (typeof window !== 'undefined') window.__G3D = G3D;

  var Game = (function () {
    var on = false, el = {}, drag = null, lastIdx = -1, lastT = 0, gridMode = false;
    var SCALE = [60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86];
    var GAME_SCALES = {
      penta: { name: '五声', notes: [60, 62, 64, 67, 69, 72, 74, 76, 79, 81] },
      major: { name: '大调', notes: [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79] },
      minor: { name: '小调', notes: [60, 62, 63, 65, 67, 68, 70, 72, 74, 75, 77, 79] },
      whole: { name: '全音', notes: [60, 62, 64, 66, 68, 70, 72, 74, 76, 78, 80, 82] },
      chromatic: { name: '十二音', notes: [60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71] }
    };
    function currentScaleNotes() {
      var sc = GAME_SCALES[state.gsScale] || GAME_SCALES.penta;
      return sc.notes;
    }
    function gsScaleLabel() {
      var sc = GAME_SCALES[state.gsScale] || GAME_SCALES.penta;
      return '🎼 ' + sc.name;
    }
    var HANDPAN = [60, 62, 64, 67, 69, 72, 74, 76];
    var FAM = {
      piano: 'keys', ep: 'keys', synth: 'keys', musicbox: 'musicbox', marimba: 'marimba',
      guzheng: 'zither', pipa: 'lute', harp: 'harp', violin: 'violin',
      bell: 'bells', bianzhong: 'bells', flute: 'flute', clarinet: 'winds', piccolo: 'winds',
      handpan: 'handpan',
      sax: 'sax', trumpet: 'trumpet', guitar: 'guitar', bass: 'bass', recorder: 'recorder', panflute: 'panflute',
      lyre: 'lyre', flowzither: 'flowzither'
    };
    /* 每件乐器可弹的技法与手势说明 */
    var TECH = {
      pipa:      { fam: 'strings', swipe: '扫弦', roll: '轮指', hint: '轻点=弹挑 · 横扫=扫弦/拂 · 长按=轮指 · 上下推=推拉 · 快晃=揉弦', techs: ['弹', '挑', '轮指', '扫弦', '拂', '推拉', '揉弦', '泛音'] },
      guzheng:   { fam: 'strings', swipe: '刮奏', roll: '摇指', hint: '轻点=托劈 · 横扫=刮奏 · 长按=摇指 · 上下推=按滑 · 快晃=揉弦', techs: ['托', '劈', '摇指', '刮奏', '按滑', '揉弦', '泛音'] },
      guitar:    { fam: 'strings', swipe: '扫弦', roll: '轮扫', hint: '轻点=拨弦 · 横扫=扫弦 · 长按=轮扫 · 上下推=推弦 · 快晃=揉弦', techs: ['分解', '扫弦', '轮扫', '推弦', '滑音', '泛音'] },
      bass:      { fam: 'strings', swipe: '勾弦', roll: '轮指', hint: '轻点=指弹 · 横扫=勾弦 · 长按=轮指 · 上下推=滑音', techs: ['指弹', '勾弦', '轮指', '滑音', '闷音'] },
      harp:      { fam: 'strings', swipe: '刮奏', roll: '琶音', hint: '轻点=拨弦 · 横扫=刮奏 · 长按=琶音 · 快晃=揉弦', techs: ['拨弦', '刮奏', '琶音', '泛音'] },
      violin:    { fam: 'strings', swipe: '滑音', roll: '长弓', hint: '轻点=连弓 · 长按=长弓/颤音 · 上下拖=滑音 · 快晃=揉弦', techs: ['连弓', '分弓', '长弓', '滑音', '揉弦', '泛音'] },
      flute:     { fam: 'winds', hint: '轻点=吐音 · 长按=长音 · 横扫=滑音 · 快晃=颤音', techs: ['吐音', '连音', '滑音', '颤音', '气声'] },
      clarinet:  { fam: 'winds', hint: '轻点=吐音 · 长按=长音 · 横扫=滑音 · 快晃=颤音', techs: ['吐音', '连音', '滑音', '颤音'] },
      piccolo:   { fam: 'winds', hint: '轻点=吐音 · 长按=长音 · 横扫=滑音 · 快晃=颤音', techs: ['吐音', '连音', '滑音', '颤音'] },
      recorder:  { fam: 'winds', hint: '轻点=吐音 · 长按=长音 · 横扫=滑音 · 快晃=颤音', techs: ['吐音', '连音', '滑音', '颤音'] },
      panflute:  { fam: 'winds', hint: '轻点=吐音 · 长按=长音 · 横扫=滑音 · 快晃=颤音', techs: ['吐音', '连音', '滑音', '颤音'] },
      bell:      { fam: 'struck', hint: '轻点=单击 · 连点=双击 · 横扫=滚奏 · 轻按=闷音', techs: ['单击', '双击', '滚奏', '闷音', '泛音'] },
      bianzhong: { fam: 'struck', hint: '轻点=正鼓 · 连点=双击 · 横扫=滚奏', techs: ['正鼓', '侧鼓', '双击', '滚奏', '泛音'] },
      handpan:   { fam: 'struck', hint: '轻点=点音 · 连点=双击 · 横扫=滚奏', techs: ['点音', '双击', '滚奏', '泛音'] },
      marimba:   { fam: 'struck', hint: '轻点=单击 · 连点=双击 · 横扫=滚奏', techs: ['单击', '双击', '滚奏', '双音'] },
      musicbox:  { fam: 'struck', hint: '轻点=单击 · 连点=双击 · 横扫=碎音', techs: ['单击', '双击', '碎音'] },
      piano:     { fam: 'keys', hint: '轻点=单音 · 横扫=刮奏 · 长按=延音 · 快晃=颤音', techs: ['单音', '和弦', '琶音', '刮奏', '延音'] },
      ep:        { fam: 'keys', hint: '轻点=单音 · 横扫=刮奏 · 长按=延音 · 快晃=颤音', techs: ['单音', '和弦', '琶音', '延音'] },
      synth:     { fam: 'keys', hint: '轻点=单音 · 横扫=滑音 · 长按=延音', techs: ['单音', '滑音', '琶音', '延音'] }
    };
    /* 发声时有八度偏移的乐器：长笛/短笛整体升八度 */
    var GAME_OCT = { flute: 12, piccolo: 12 };
    function soundingName(inst, midi) { return nameOf(midi + (GAME_OCT[inst] || 0)); }
    function techHTML(inst, notes) {
      var prof = TECH[inst] || TECH.piano;
      var fam = prof.fam;
      var h = '<div class="tech-layer">';
      var i, n, x;
      /* 标签按"实际听到的音高"显示：部分乐器有八度偏移，避免谱面与声音对不上 */
      function labelOf(midi) { return soundingName(inst, midi); }
      if (fam === 'struck') {
        /* 打击类也改成竖条（取消原来 3x3 圆圈，标签会重叠、按不准） */
        n = Math.min(8, notes.length);
        for (i = 0; i < n; i++) {
          x = n > 1 ? 10 + i * (80 / (n - 1)) : 50;
          h += '<button type="button" class="tech-pipe" data-midi="' + notes[i] + '" style="left:' + x.toFixed(1) + '%"><i></i><span>' + labelOf(notes[i]) + '</span></button>';
        }
      } else if (fam === 'strings') {
        n = Math.min(7, notes.length);
        for (i = 0; i < n; i++) {
          x = n > 1 ? 12 + i * (76 / (n - 1)) : 50;
          h += '<button type="button" class="tech-str" data-midi="' + notes[i] + '" style="left:' + x.toFixed(1) + '%"><i></i><span>' + labelOf(notes[i]) + '</span></button>';
        }
      } else if (fam === 'winds') {
        n = Math.min(8, notes.length);
        for (i = 0; i < n; i++) {
          x = n > 1 ? 10 + i * (80 / (n - 1)) : 50;
          h += '<button type="button" class="tech-pipe" data-midi="' + notes[i] + '" style="left:' + x.toFixed(1) + '%"><i></i><span>' + labelOf(notes[i]) + '</span></button>';
        }
      } else {
        n = Math.min(12, notes.length);
        for (i = 0; i < n; i++) {
          x = i * (100 / n);
          h += '<button type="button" class="tech-key" data-midi="' + notes[i] + '" style="left:' + x.toFixed(1) + '%"><i></i><span>' + labelOf(notes[i]) + '</span></button>';
        }
      }
      h += '<div class="tech-float"></div><div class="tech-hint">' + (prof.hint || '') + '</div></div>';
      return h;
    }

    function techPlay(midi, vel, name, cents, short, wet, breath) {
      pressKey(midi, Math.max(0.15, Math.min(0.98, vel)), { cents: cents, inst: state.instrument, short: short, wet: wet, breath: breath });
      if (el.note) el.note.textContent = name ? name : '';   /* 不再飘出音高文字 */
      var layer = el.surface.querySelector('.tech-layer');
      if (layer) {
        var f = layer.querySelector('.tech-float');
        if (f && name) { f.textContent = name; f.classList.add('on'); clearTimeout(f._t); f._t = setTimeout(function () { f.classList.remove('on'); }, 430); }
      }
    }
    var techStopAll = null;
    var techTimers = [];          /* 所有滚奏/轮指/延音定时器，统一登记，避免漏停 */
    var techDown = false;         /* 是否还有按住的指针 */
    var techWatch = null;
    function techStartWatch() {
      if (techWatch) return;
      techWatch = setInterval(function () {
        if (!techDown && techTimers.length) techClearTimers();
      }, 600);
    }
    function techClearTimers() {
      for (var i = 0; i < techTimers.length; i++) {
        try { clearInterval(techTimers[i]); } catch (e) {}
        try { clearTimeout(techTimers[i]); } catch (e) {}
      }
      techTimers.length = 0;
    }
    function bindTech(inst) {
      var layer = el.surface.querySelector('.tech-layer');
      if (!layer || layer.dataset.bound) return;
      layer.dataset.bound = '1';
      var prof = TECH[inst] || TECH.piano;
      var fam = prof.fam;
      var ptr = null, gen = 0, lastIdx = -1, lastT = 0, lastX = 0, lastY = 0, rev = 0, lastDir = 0;
      var curEl = null;                      /* 当前高亮的按键 */
      function techRipple(clientX, clientY) {
        var r = layer.getBoundingClientRect();
        var d = document.createElement('div');
        d.className = 'gs-ripple';
        d.style.left = (clientX - r.left) + 'px';
        d.style.top = (clientY - r.top) + 'px';
        layer.appendChild(d);
        setTimeout(function () { try { d.remove(); } catch (e) {} }, 620);
      }
      function at(e) {
        var n = document.elementFromPoint(e.clientX, e.clientY);
        var it = n && n.closest ? n.closest('.tech-str,.tech-pipe,.tech-pad,.tech-key') : null;
        return it && layer.contains(it) ? it : null;
      }
      function midiOf(it) { return it ? +it.dataset.midi : null; }
      /* 滑音兜底：手指在两条键之间/略微出界时，按横向最近的键发声，避免滑到一半"没声了" */
      function nearestZone(e) {
        var zs = layer.querySelectorAll('.tech-str,.tech-pipe,.tech-key,.tech-pad');
        var lr = layer.getBoundingClientRect();
        if (e.clientY < lr.top - lr.height * 0.35 || e.clientY > lr.bottom + lr.height * 0.35) return null;
        var best = null, bd = 1e9;
        for (var i = 0; i < zs.length; i++) {
          var r = zs[i].getBoundingClientRect();
          var cx = r.left + r.width / 2;
          var d = Math.abs(e.clientX - cx);
          if (d < bd) { bd = d; best = zs[i]; }
        }
        return best;
      }
      function later(fn, ms) {
        var myGen = gen;
        var id = setTimeout(function () {
          if (myGen !== gen) return;            /* 已松手/已换键：丢弃这次回调 */
          fn();
        }, ms);
        techTimers.push(id);
        return id;
      }
      function press(it, e) {
        var midi = midiOf(it); if (midi == null) return;
        var r = it.getBoundingClientRect();
        var vel = 0.5 + Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) * 0.45;
        techPlay(midi, vel, fam === 'winds' ? '吐音' : (fam === 'struck' ? '单击' : '弹'), 0, fam === 'winds', fam === 'winds' ? 0.65 : undefined, fam === 'winds' ? 1 : undefined);
        it.classList.add('on');
        later(function () { it.classList.remove('on'); }, 170);
      }
      function stopHold() {
        gen++;                                   /* 让所有排队回调失效 */
        techClearTimers();
        ptr && (ptr.hold = false);
      }
      function startHold(it) {
        var midi = midiOf(it); if (midi == null || !ptr) return;
        stopHold();
        ptr.hold = true;
        var name = fam === 'strings' ? (prof.roll || '轮指') : (fam === 'winds' ? '连音' : '滚奏');
        var step = fam === 'winds' ? 430 : Math.max(85, fam === 'struck' ? 100 : 72);
        var myGen = gen;
        var rollN = 0;
        var id = setInterval(function () {
          if (myGen !== gen || !ptr) { try { clearInterval(id); } catch (e) {} return; }
          rollN++;
          /* 轮指五指的轻重循环：每 5 下重音，中间微抖，听起来才像"轮" */
          var acc = (rollN % 5 === 1) ? 0.46 : (0.24 + (rollN % 3) * 0.05);
          if (fam === 'winds') {
            /* 管乐长按：一个长音接一个长音，带轻微颤音和换气感 */
            techPlay(midi, 0.42, name, 0, false, 0.7, rollN % 3 === 0 ? 0.55 : undefined);
          } else {
            techPlay(midi, acc, name, 0, true, 0.7);
          }
        }, step);
        techTimers.push(id);
      }
      function armHold(it, ms) {
        if (!ptr) return;
        var myGen = gen;
        techTimers.push(setTimeout(function () {
          if (myGen !== gen || !ptr) return;
          startHold(it);
        }, ms));
      }
      function bend(it, dir) {
        var midi = midiOf(it); if (midi == null) return;
        if (fam === 'strings' || fam === 'winds') {
          /* 推拉/滑音：一个音上把音高连续推到目标，而不是两个断开的音 */
          pressKey(midi, 0.5, { inst: state.instrument, glideTo: midi + dir * 2, glideDur: 0.2, wet: 0.6 });
        } else {
          techPlay(midi, 0.55, '揉', 0, true, 0.8);
          later(function () { techPlay(midi + dir, 0.44, fam === 'winds' ? '滑音' : '推拉', dir * 16, true, 0.8); }, 70);
        }
      }
      function vibrato(it) {
        var midi = midiOf(it); if (midi == null) return;
        if (fam === 'strings' || fam === 'winds') {
          /* 揉弦/颤音：一个音上叠音高 LFO，滑音时也不会断 */
          pressKey(midi, 0.48, { inst: state.instrument, vibDepth: fam === 'winds' ? 18 : 28, vibRate: fam === 'winds' ? 5.5 : 6.5, wet: 0.6 });
        } else {
          techPlay(midi, 0.46, '揉', 0, true, 0.75);
          later(function () { techPlay(midi, 0.4, '揉', -18, true, 0.75); }, 90);
        }
      }
      layer.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        var it = at(e); if (!it) return;
        var midi = midiOf(it);
        var now = performance.now();
        var dbl = (now - lastT < 260 && lastIdx === midi);
        stopHold();
        techDown = true;
        techStartWatch();
        ptr = { idx: midi, y: e.clientY, hold: false };
        lastX = e.clientX; lastY = e.clientY; rev = 0; lastDir = 0;
        lastIdx = midi; lastT = now;
        if (dbl) techPlay(midi, 0.9, fam === 'struck' ? '双击' : '双弹', 0, true);
        else press(it, e);
        it.classList.add('on');
        curEl = it;
        techRipple(e.clientX, e.clientY);
        armHold(it, 300);
        try { layer.setPointerCapture(e.pointerId); } catch (err) {}
      });
      layer.addEventListener('pointermove', function (e) {
        if (!ptr) return;
        var now = performance.now();
        var dx = e.clientX - lastX, dy = e.clientY - lastY;
        if (Math.abs(dx) + Math.abs(dy) > 6 && now - lastT > 26) {
          var dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : -1) : (dy > 0 ? 2 : -2);
          if (lastDir && dir !== lastDir) {
            rev++;
            if (rev >= 3 && now - lastT < 520) { vibrato(at(e)); rev = 0; }
          }
          lastDir = dir;
        }
        lastX = e.clientX; lastY = e.clientY; lastT = now;
        var it = at(e) || nearestZone(e);
        if (!it) return;
        var m = midiOf(it);
        if (m != null && m !== ptr.idx) {
          var name = fam === 'strings' ? (prof.swipe || '扫弦') : (fam === 'winds' ? '滑音' : '滚奏');
          /* 滑到哪条就亮哪条 */
          if (curEl && curEl !== it) curEl.classList.remove('on');
          it.classList.add('on');
          curEl = it;
          techRipple(e.clientX, e.clientY);
          if (fam === 'strings' && ptr.idx != null && Math.abs(m - ptr.idx) <= 14) {
            /* 琵琶/古筝/吉他等：上一格到这一格之间做一个连续滑音 */
            pressKey(ptr.idx, 0.5, { inst: state.instrument, glideTo: m, glideDur: 0.11, wet: 0.6 });
          } else {
            techPlay(m, 0.42, name, 0, false, 0.7);
          }
          var wasHolding = ptr.hold;
          ptr.idx = m;
          stopHold();
          ptr.hold = false;
          if (wasHolding) armHold(it, 90); else armHold(it, 320);
        } else if (Math.abs(e.clientY - ptr.y) > 28) {
          bend(it, e.clientY > ptr.y ? 1 : -1);
          ptr.y = e.clientY;
        }
      });
      function end() {
        var had = !!ptr;
        ptr = null;
        techDown = false;
        if (curEl) { try { curEl.classList.remove('on'); } catch (e) {} curEl = null; }
        if (had || techTimers.length) stopHold();
        var live = el.surface.querySelectorAll('.tech-str.on,.tech-pipe.on,.tech-pad.on,.tech-key.on');
        for (var i = 0; i < live.length; i++) live[i].classList.remove('on');
      }
      layer.addEventListener('pointerup', end);
      layer.addEventListener('pointercancel', end);
      layer.addEventListener('pointerleave', function (e) { if (e.pointerType !== 'mouse') end(); });
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      window.addEventListener('blur', end);
      document.addEventListener('visibilitychange', function () { if (document.hidden) end(); });
      techStopAll = function () { end(); };
    }

    // ART:START
    var SURFACE_ART = {
      guzheng: 'art/guzheng.webp',
      pipa: 'art/pipa.webp',
      harp: 'art/harp.webp',
      violin: 'art/violin.webp',
      handpan: 'art/handpan.webp',
      marimba: 'art/marimba.webp',
      musicbox: 'art/musicbox.webp',
      bell: 'art/bell.webp',
      bianzhong: 'art/bianzhong.webp',
      flute: 'art/flute.webp',
      clarinet: 'art/clarinet.webp',
      piccolo: 'art/piccolo.webp',
      recorder: 'art/recorder.webp',
      panflute: 'art/panflute.webp',
      guitar: 'art/guitar.webp',
      bass: 'art/bass.webp',
      piano: 'art/piano.webp',
      ep: 'art/ep.webp',
      synth: 'art/synth.webp'
    };
    var ART_ALIAS = { flute: 'winds', sax: 'winds', trumpet: 'winds', recorder: 'winds', panflute: 'winds', guitar: 'lute', bass: 'lute' };
    // ART:END
    var NAMEF = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    function nameOf(midi) { return NAMEF[midi % 12] + (Math.floor(midi / 12) - 1); }
    function wrap(inner) {
      return '<svg viewBox="0 0 320 200" preserveAspectRatio="xMidYMid meet">' +
        '<defs>' +
        '<filter id="ds" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="7" stdDeviation="6" flood-color="#000" flood-opacity=".55"/></filter>' +
        '<radialGradient id="spec" cx=".35" cy=".2" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".30"/><stop offset=".45" stop-color="#fff" stop-opacity=".06"/><stop offset="1" stop-color="#000" stop-opacity=".18"/></radialGradient>' +
        '</defs>' +
        '<ellipse cx="160" cy="186" rx="128" ry="12" fill="#000" opacity=".38"/>' +
        '<g filter="url(#ds)">' + inner + '</g>' +
        '<ellipse cx="118" cy="72" rx="96" ry="44" fill="url(#spec)" opacity=".42" pointer-events="none"/>' +
        '</svg>';
    }
    function dftCoeff(pts, N) {
      var M = pts.length, k, i;
      var a0x = 0, a0y = 0;
      for (i = 0; i < M; i++) { a0x += pts[i][0]; a0y += pts[i][1]; }
      a0x /= M; a0y /= M;
      var cx = [], sx = [], cy = [], sy = [];
      for (k = 0; k <= N; k++) { cx.push(0); sx.push(0); cy.push(0); sy.push(0); }
      for (k = 1; k <= N; k++) {
        var ax = 0, bx = 0, ay = 0, by = 0;
        for (i = 0; i < M; i++) {
          var th = 2 * Math.PI * k * i / M;
          var co = Math.cos(th), si = Math.sin(th);
          ax += pts[i][0] * co; bx += pts[i][0] * si;
          ay += pts[i][1] * co; by += pts[i][1] * si;
        }
        cx[k] = 2 * ax / M; sx[k] = 2 * bx / M;
        cy[k] = 2 * ay / M; sy[k] = 2 * by / M;
      }
      return { a0x: a0x, a0y: a0y, cx: cx, sx: sx, cy: cy, sy: sy, N: N };
    }
    function fourierClosedPath(pts, N, steps) {
      var c = dftCoeff(pts, N);
      var d = '';
      for (var i = 0; i <= steps; i++) {
        var t = i / steps, x = c.a0x, y = c.a0y;
        for (var k = 1; k <= N; k++) {
          var th = 2 * Math.PI * k * t;
          x += c.cx[k] * Math.cos(th) + c.sx[k] * Math.sin(th);
          y += c.cy[k] * Math.cos(th) + c.sy[k] * Math.sin(th);
        }
        d += (i === 0 ? 'M' : 'L') + x.toFixed(2) + ' ' + y.toFixed(2);
      }
      return d + 'Z';
    }
    function fourierWigglePath(ctrl, N, amp, phase) {
      var c = dftCoeff(ctrl, N);
      var steps = 140, d = '';
      for (var i = 0; i <= steps; i++) {
        var t = i / steps, x = c.a0x, y = c.a0y;
        for (var k = 1; k <= N; k++) {
          var th = 2 * Math.PI * k * t;
          x += c.cx[k] * Math.cos(th) + c.sx[k] * Math.sin(th);
          y += c.cy[k] * Math.cos(th) + c.sy[k] * Math.sin(th);
        }
        d += (i === 0 ? 'M' : 'L') + (x + Math.sin(t * Math.PI * 2 + phase) * amp).toFixed(2) + ' ' + (y + Math.cos(t * Math.PI * 2 + phase) * amp * 0.6).toFixed(2);
      }
      return d + 'Z';
    }
    var fourierStopAnim = null;
    function startFourier(cv, ctl, N, hue) {
      if (fourierStopAnim) { fourierStopAnim(); fourierStopAnim = null; }
      if (!cv || !ctl || ctl.length < 6) return;
      var ctx2 = cv.getContext('2d');
      if (!ctx2) return;
      var c = dftCoeff(ctl, N);
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      var alive = true, trail = [], start = performance.now();
      function radius(k) { return Math.hypot(c.cx[k], c.sx[k]); }
      function phaseOf(k) { return Math.atan2(c.sx[k], c.cx[k]); }
      function penAt(p) {
        var x = c.a0x, y = c.a0y;
        for (var k = 1; k <= N; k++) {
          var th = 2 * Math.PI * k * p + phaseOf(k);
          x += radius(k) * Math.cos(th);
          y += radius(k) * Math.sin(th);
        }
        return [x, y];
      }
      function frame(now) {
        if (!alive) return;
        var w = cv.clientWidth || 300, h = cv.clientHeight || 160;
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
          cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
        }
        ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx2.clearRect(0, 0, w, h);
        var scl = Math.min(w / 320, h / 200);
        var ox = (w - 320 * scl) / 2, oy = (h - 200 * scl) / 2;
        function P(x, y) { return [ox + x * scl, oy + y * scl]; }
        var p = ((now - start) / 4200) % 1.45;
        var prog = Math.min(1, p);
        var x = c.a0x, y = c.a0y;
        var oxc = P(x, y);
        ctx2.lineWidth = 1;
        for (var k = 1; k <= N; k++) {
          var r = radius(k) * scl;
          if (r < 0.35) continue;
          var th = 2 * Math.PI * k * prog + phaseOf(k);
          var nx = x + radius(k) * Math.cos(th), ny = y + radius(k) * Math.sin(th);
          var a2 = P(x, y), b2 = P(nx, ny);
          ctx2.strokeStyle = 'rgba(206,190,255,.10)';
          ctx2.beginPath(); ctx2.arc(a2[0], a2[1], r, 0, Math.PI * 2); ctx2.stroke();
          ctx2.strokeStyle = 'rgba(240,230,255,.22)';
          ctx2.beginPath(); ctx2.moveTo(a2[0], a2[1]); ctx2.lineTo(b2[0], b2[1]); ctx2.stroke();
          x = nx; y = ny;
        }
        var pen = P(x, y);
        trail.push(pen);
        if (trail.length > 2400) trail.shift();
        if (p < 1) { if (Math.random() < 0.02) trail = [pen]; }
        if (prog < 1 && trail.length > 2) {
          ctx2.beginPath();
          ctx2.moveTo(trail[0][0], trail[0][1]);
          for (var ti = 1; ti < trail.length; ti++) ctx2.lineTo(trail[ti][0], trail[ti][1]);
          ctx2.strokeStyle = 'rgba(240,223,174,.9)';
          ctx2.lineWidth = 1.6;
          ctx2.shadowColor = 'rgba(240,223,174,.8)';
          ctx2.shadowBlur = 8;
          ctx2.stroke();
          ctx2.shadowBlur = 0;
        } else if (prog >= 1) {
          ctx2.beginPath();
          ctx2.moveTo(trail[0][0], trail[0][1]);
          for (var tj = 1; tj < trail.length; tj++) ctx2.lineTo(trail[tj][0], trail[tj][1]);
          ctx2.strokeStyle = 'rgba(240,223,174,.55)';
          ctx2.lineWidth = 1.4;
          ctx2.stroke();
        }
        ctx2.beginPath();
        ctx2.arc(pen[0], pen[1], 2.6, 0, Math.PI * 2);
        ctx2.fillStyle = '#fff3c9';
        ctx2.shadowColor = 'rgba(255,240,200,.95)';
        ctx2.shadowBlur = 12;
        ctx2.fill();
        ctx2.shadowBlur = 0;
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
      fourierStopAnim = function () { alive = false; };
    }
    function lyreArtSVG(type) {
      var isLyre = type !== 'zither';
      var svg = '<svg viewBox="0 0 320 240" preserveAspectRatio="xMidYMid meet">';
      svg += '<defs>';
      svg += '<linearGradient id="lgold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fffaea"/><stop offset=".3" stop-color="#f6dfa6"/><stop offset=".62" stop-color="#d7ae61"/><stop offset="1" stop-color="#8a6528"/></linearGradient>';
      svg += '<linearGradient id="lgoldH" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#9a7330"/><stop offset=".28" stop-color="#f6e2ae"/><stop offset=".52" stop-color="#fff8e6"/><stop offset=".78" stop-color="#dfb56a"/><stop offset="1" stop-color="#8a6528"/></linearGradient>';
      svg += '<linearGradient id="lboard" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff4dc"/><stop offset=".45" stop-color="#e9cd9b"/><stop offset="1" stop-color="#a87b40"/></linearGradient>';
      svg += '<linearGradient id="lviol" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3eaff"/><stop offset=".32" stop-color="#cdb8ff"/><stop offset=".7" stop-color="#9b80e2"/><stop offset="1" stop-color="#57418f"/></linearGradient>';
      svg += '<radialGradient id="lwarm" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#ffeec2" stop-opacity=".55"/><stop offset="1" stop-color="#ffeec2" stop-opacity="0"/></radialGradient>';
      svg += '<radialGradient id="lspot2" cx=".5" cy=".42" r=".55"><stop offset="0" stop-color="#d9c8ff" stop-opacity=".4"/><stop offset="1" stop-color="#d9c8ff" stop-opacity="0"/></radialGradient>';
      svg += '<radialGradient id="lmist" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#e9dcff" stop-opacity=".55"/><stop offset="1" stop-color="#e9dcff" stop-opacity="0"/></radialGradient>';
      svg += '</defs>';
      var r2 = function (v) { return Math.round(v * 10) / 10; };
      var curl = function (cx, cy, sc, sw, op, stroke) {
        var d = '';
        for (var k = 0; k <= 22; k++) {
          var a = k / 22 * Math.PI * 2.2;
          var rad = (0.4 + k * 0.22) * sc;
          d += (k ? 'L' : 'M') + r2(cx + Math.cos(a) * rad) + ' ' + r2(cy + Math.sin(a) * rad);
        }
        return '<path d="' + d + '" fill="none" stroke="' + (stroke || 'url(#lgold)') + '" stroke-width="' + sw + '" stroke-linecap="round" opacity="' + (op == null ? .85 : op) + '"/>';
      };
      var cloud = function (cx, cy, sc, op) {
        var s = sc, o = (op == null ? .8 : op);
        var g = '<g opacity="' + o + '">';
        g += '<path d="M' + r2(cx - 18 * s) + ' ' + r2(cy + 4 * s) + ' q' + r2(2 * s) + ' ' + r2(-9 * s) + ' ' + r2(10 * s) + ' ' + r2(-7 * s) + ' q' + r2(4 * s) + ' ' + r2(-8 * s) + ' ' + r2(13 * s) + ' ' + r2(-3 * s) + ' q' + r2(9 * s) + ' ' + r2(-1 * s) + ' ' + r2(9 * s) + ' ' + r2(5 * s) + ' q' + r2(7 * s) + ' ' + r2(1 * s) + ' ' + r2(4 * s) + ' ' + r2(6 * s) + '" fill="none" stroke="url(#lgold)" stroke-width="' + r2(1.6 * s) + '" stroke-linecap="round"/>';
        g += '<path d="M' + r2(cx - 22 * s) + ' ' + r2(cy + 8 * s) + ' q' + r2(22 * s) + ' ' + r2(6 * s) + ' ' + r2(44 * s) + ' 0" fill="none" stroke="url(#lgold)" stroke-width="' + r2(1 * s) + '" opacity=".55" stroke-linecap="round"/>';
        return g + '</g>';
      };
      var rosette = function (cx, cy, rr) {
        var g = '<circle cx="' + cx + '" cy="' + cy + '" r="' + rr + '" fill="url(#lwarm)"/>';
        g += '<circle cx="' + cx + '" cy="' + cy + '" r="' + rr + '" fill="none" stroke="#8a6a2c" stroke-width=".9" opacity=".8"/>';
        g += '<circle cx="' + cx + '" cy="' + cy + '" r="' + r2(rr * .6) + '" fill="none" stroke="#a1803c" stroke-width=".6" opacity=".7"/>';
        for (var p = 0; p < 8; p++) {
          var pa = p / 8 * Math.PI * 2;
          var px = r2(cx + Math.cos(pa) * rr * .78), py = r2(cy + Math.sin(pa) * rr * .78);
          g += '<ellipse cx="' + px + '" cy="' + py + '" rx="' + r2(rr * .22) + '" ry="' + r2(rr * .09) + '" fill="#f7e3b4" opacity=".85" transform="rotate(' + (p * 45) + ' ' + px + ' ' + py + ')"/>';
        }
        g += '<circle cx="' + cx + '" cy="' + cy + '" r="1.6" fill="#fff6d6"/>';
        return g;
      };
      var petal = function (x, y, rx, ry, rot, op, dur) {
        return '<ellipse class="petal" cx="' + x + '" cy="' + y + '" rx="' + rx + '" ry="' + ry + '" fill="#ffe9b0" opacity="' + op + '" transform="rotate(' + rot + ' ' + x + ' ' + y + ')" style="animation-duration:' + dur + 's"/>';
      };
      if (isLyre) {
        svg += '<g transform="translate(-19.2 -15.1) scale(1.12)">';
        svg += '<ellipse cx="160" cy="218" rx="86" ry="7" fill="#000" opacity=".4"/>';
        svg += '<ellipse cx="160" cy="80" rx="86" ry="54" fill="url(#lwarm)" opacity=".5"/>';
        svg += '<g class="scrollGlow">';
        svg += '<path d="M168 46 C192 50 208 62 212 80" fill="none" stroke="url(#lgold)" stroke-width="1.7" stroke-linecap="round" opacity=".9"/>';
        svg += '<path d="M170 50 C198 58 214 72 216 92" fill="none" stroke="url(#lgold)" stroke-width="1.4" stroke-linecap="round" opacity=".8"/>';
        svg += '<path d="M166 54 C188 66 198 82 194 98" fill="none" stroke="url(#lgold)" stroke-width="1.2" stroke-linecap="round" opacity=".65"/>';
        svg += curl(212, 84, 3.2, 1.4) + curl(216, 96, 2.8, 1.3, .8) + curl(194, 100, 2.4, 1.2, .7);
        svg += '</g>';
        svg += '<path d="M136 202 C126 176 122 140 128 108 C132 86 138 72 146 62" fill="none" stroke="#7c5a20" stroke-width="8.6" stroke-linecap="round" opacity=".45"/>';
        svg += '<path d="M184 202 C194 176 198 140 192 108 C188 86 182 72 174 62" fill="none" stroke="#7c5a20" stroke-width="8.6" stroke-linecap="round" opacity=".45"/>';
        svg += '<path d="M136 202 C126 176 122 140 128 108 C132 86 138 72 146 62" fill="none" stroke="url(#lgold)" stroke-width="6.4" stroke-linecap="round"/>';
        svg += '<path d="M184 202 C194 176 198 140 192 108 C188 86 182 72 174 62" fill="none" stroke="url(#lgold)" stroke-width="6.4" stroke-linecap="round"/>';
        svg += '<path d="M136 202 C126 176 122 140 128 108 C132 86 138 72 146 62" fill="none" stroke="#fff6d8" stroke-width="1.4" stroke-linecap="round" opacity=".5"/>';
        svg += '<path d="M184 202 C194 176 198 140 192 108 C188 86 182 72 174 62" fill="none" stroke="#fff6d8" stroke-width="1.4" stroke-linecap="round" opacity=".5"/>';
        svg += '<path d="M146 62 Q160 46 174 62" fill="none" stroke="#7c5a20" stroke-width="9.4" stroke-linecap="round" opacity=".45"/>';
        svg += '<path d="M146 62 Q160 46 174 62" fill="none" stroke="url(#lgold)" stroke-width="7.4" stroke-linecap="round"/>';
        for (var si = 0; si < 21; si++) {
          var st = si / 20;
          var x1 = 148 + st * 24, y1 = 63 - 3 * Math.sin(Math.PI * st);
          var x2 = 140 + st * 40;
          svg += '<path class="strline" d="M' + r2(x1) + ' ' + r2(y1) + ' L' + r2(x2) + ' 201" fill="none" stroke="#f7faff" stroke-width=".7" opacity=".7"/>';
        }
        svg += '<path d="M128 202 Q126 213 136 219 Q148 225 160 225 Q172 225 184 219 Q194 213 192 202 Z" fill="url(#lboard)" stroke="#7c5a20" stroke-width="1"/>';
        svg += '<path d="M132 204 Q160 213 188 204" fill="none" stroke="#f4dfab" stroke-width="1.2" opacity=".7"/>';
        svg += '<rect x="145" y="198" width="30" height="5" rx="2.5" fill="url(#lgold)" stroke="#7c5a20" stroke-width=".7"/>';
        svg += '<path d="M138 199 C129 175 125 141 130 110 C134 90 140 76 147 66" fill="none" stroke="#6f4f1c" stroke-width="1.3" opacity=".3"/>';
        svg += '<path d="M182 199 C191 175 195 141 190 110 C186 90 180 76 173 66" fill="none" stroke="#6f4f1c" stroke-width="1.3" opacity=".3"/>';
        svg += rosette(160, 214, 5.2);
        svg += '<g opacity=".5">' + cloud(136, 216, .42, .5) + cloud(184, 216, .42, .5) + '</g>';
        svg += '<g stroke="#6f4f1c" stroke-width=".7">';
        svg += '<path d="M150 40 C150 45 154 49 159 50 C165 51 170 48 171 42 C171 36 166 31 160 31 C155 31 150 34 150 40 Z" fill="url(#lgold)"/>';
        svg += '<path d="M147 39 C145 34 142 32 138 33 C142 36 144 38 145 41 Z" fill="url(#lgold)"/>';
        svg += '<circle cx="144" cy="36.5" r="4.6" fill="url(#lgold)"/>';
        svg += '<path d="M139.6 35.2 L132 37 L139.4 39.6 Z" fill="#f4d79a"/>';
        svg += '<circle cx="143.2" cy="35" r=".9" fill="#3a2512"/>';
        svg += '<path d="M161 42 C168 40 175 43 177 49 C171 47 165 47 160 49 Z" fill="#f7e3b4" opacity=".9"/>';
        svg += '<path d="M163 47 C169 46 173 48 175 52" fill="none" stroke="#7c5a20" stroke-width=".6" opacity=".7"/>';
        svg += '<path d="M167 44 C176 44 183 48 186 54" fill="none" stroke="#f7e3b4" stroke-width="1.4" stroke-linecap="round" opacity=".9"/>';
        svg += '<path d="M168 48 C176 49 181 54 183 59" fill="none" stroke="#f7e3b4" stroke-width="1.2" stroke-linecap="round" opacity=".8"/>';
        svg += '<path d="M169 52 C175 54 179 58 180 63" fill="none" stroke="#f7e3b4" stroke-width="1" stroke-linecap="round" opacity=".7"/>';
        svg += '</g>';
        svg += '<path d="M151 31 C159 22 171 20 180 24" fill="none" stroke="url(#lgold)" stroke-width="1.6" stroke-linecap="round"/>' + curl(180, 24, 2.6, 1.3, .9);
        svg += '<path d="M153 34 C163 26 177 26 187 32" fill="none" stroke="url(#lgold)" stroke-width="1.5" stroke-linecap="round"/>' + curl(187, 32, 2.2, 1.2, .82);
        svg += '<path d="M149 29 C153 20 161 16 169 17" fill="none" stroke="url(#lgold)" stroke-width="1.4" stroke-linecap="round"/>' + curl(169, 17, 2, 1.1, .75);
        svg += '<path d="M156 51 L156 57 M163 51 L163 57" stroke="#8a6528" stroke-width="1.4" stroke-linecap="round"/>';
        svg += '<path d="M153 57 L156 58 L159 57 M160 57 L163 58 L166 57" fill="none" stroke="#8a6528" stroke-width="1" stroke-linecap="round"/>';
        svg += cloud(96, 200, .62, .72) + cloud(224, 200, .62, .72);
        svg += cloud(76, 62, .45, .3) + cloud(244, 62, .45, .3);
        svg += petal(104, 148, 2.2, .9, 25, .4, 9) + petal(216, 140, 1.9, .85, -20, .35, 11);
        svg += '</g>';
      } else {
        svg += '<ellipse cx="160" cy="208" rx="152" ry="9" fill="#000" opacity=".4"/>';
        svg += '<path d="M24 200 Q92 194 160 200 T296 200" fill="none" stroke="#cbb8ff" stroke-width="1.1" opacity=".22"/>';
        svg += '<path d="M40 212 Q110 206 160 212 T280 212" fill="none" stroke="#cbb8ff" stroke-width="1" opacity=".15"/>';
        svg += '<ellipse cx="160" cy="92" rx="150" ry="36" fill="url(#lwarm)" opacity=".4"/>';
        svg += '<path d="M24 124 Q160 110 296 124 L296 176 Q160 192 24 176 Z" fill="url(#lviol)" stroke="#4a3560" stroke-width="1.6"/>';
        svg += '<path d="M32 128 Q160 116 288 128 L288 140 Q160 128 32 140 Z" fill="#f0e6ff" opacity=".15"/>';
        svg += '<path d="M24 124 Q160 110 296 124" fill="none" stroke="url(#lgoldH)" stroke-width="2.4" opacity=".9"/>';
        svg += '<path d="M24 176 Q160 192 296 176" fill="none" stroke="url(#lgoldH)" stroke-width="1.8" opacity=".65"/>';
        svg += '<path d="M14 120 Q12 120 12 126 L12 174 Q12 180 14 180 L34 180 L34 120 Z" fill="url(#lgold)" stroke="#6f4f1c" stroke-width="1"/>';
        svg += '<path d="M306 120 Q308 120 308 126 L308 174 Q308 180 306 180 L286 180 L286 120 Z" fill="url(#lgold)" stroke="#6f4f1c" stroke-width="1"/>';
        svg += '<circle cx="25" cy="136" r="1.4" fill="#6f4f1c" opacity=".7"/><circle cx="25" cy="150" r="1.4" fill="#6f4f1c" opacity=".7"/><circle cx="25" cy="164" r="1.4" fill="#6f4f1c" opacity=".7"/>';
        svg += '<circle cx="295" cy="136" r="1.4" fill="#6f4f1c" opacity=".7"/><circle cx="295" cy="150" r="1.4" fill="#6f4f1c" opacity=".7"/><circle cx="295" cy="164" r="1.4" fill="#6f4f1c" opacity=".7"/>';
        svg += '<g opacity=".42">' + cloud(112, 150, .4, .6) + cloud(206, 166, .34, .5) + '</g>';
        svg += '<g opacity=".45" fill="none" stroke="#f7e6bb" stroke-width=".9"><path d="M196 156 q4 -5 8 0 q-4 5 -8 0 Z"/><path d="M204 156 q4 -5 8 0 q-4 5 -8 0 Z"/><path d="M200 151 q4 -5 8 0" opacity=".6"/><path d="M200 161 q4 5 8 0" opacity=".6"/></g>';
        for (var zi = 0; zi < 13; zi++) {
          var zy = 129 + zi * 3.6;
          svg += '<path class="strline" d="M36 ' + r2(zy) + ' L284 ' + r2(zy) + '" fill="none" stroke="#f5f8ff" stroke-width=".75" opacity="' + (0.6 - zi * 0.016) + '"/>';
        }
        for (var bi = 0; bi < 11; bi++) {
          var bx = 100 + bi * 12.5;
          svg += '<path d="M' + r2(bx - 3.4) + ' 155 Q' + bx + ' 146 ' + r2(bx + 3.4) + ' 155" fill="none" stroke="#f7e6bb" stroke-width="1.6" stroke-linecap="round" opacity=".9"/>';
        }
        svg += rosette(252, 150, 6);
        svg += '<g class="scrollGlow" stroke="#6f4f1c" stroke-width=".7">';
        svg += '<path d="M52 96 C68 84 86 84 100 94 C114 104 132 104 146 94 C160 84 178 84 192 94 C206 104 222 102 234 94" fill="none" stroke="#8a6528" stroke-width="6" stroke-linecap="round" opacity=".55"/>';
        svg += '<path d="M52 96 C68 84 86 84 100 94 C114 104 132 104 146 94 C160 84 178 84 192 94 C206 104 222 102 234 94" fill="none" stroke="url(#lgold)" stroke-width="5.2" stroke-linecap="round"/>';
        svg += '<path d="M52 96 C68 84 86 84 100 94 C114 104 132 104 146 94 C160 84 178 84 192 94 C206 104 222 102 234 94" fill="none" stroke="#fff6d8" stroke-width="1.3" stroke-linecap="round" opacity=".45"/>';
        svg += '<path d="M104 101 l1 4 M122 104 l1 4 M140 101 l1 4 M158 102 l1 4 M176 101 l1 4 M194 102 l1 4 M212 100 l1 4" stroke="#f7e6bb" stroke-width="1" opacity=".7"/>';
        svg += '<path d="M56 100 C58 92 54 84 46 82 C38 80 30 84 28 90 C26 94 28 98 33 100 L40 102 C47 104 53 103 56 100 Z" fill="url(#lgoldH)"/>';
        svg += '<path d="M28 90 L14 87 L14 92 L27 94 Z" fill="url(#lgoldH)"/>';
        svg += '<path d="M27 97 L15 98 L16 102 L30 101 Z" fill="url(#lgoldH)"/>';
        svg += '<path d="M20 94 l1.6 2.4 l1.6 -2.4 Z" fill="#f7e6bb"/><path d="M25 97.5 l1.5 2.2 l1.5 -2.2 Z" fill="#f7e6bb"/>';
        svg += '<path d="M18 95.5 C23 96 28 96.5 31 96" fill="none" stroke="#a8763a" stroke-width="1.4" stroke-linecap="round" opacity=".6"/>';
        svg += '<circle cx="16" cy="90" r=".7" fill="#3a2512" stroke="none"/>';
        svg += '<circle cx="38" cy="88" r="1.7" fill="#3a2512" stroke="none"/><circle cx="37.6" cy="87.5" r=".5" fill="#fff9e8" stroke="none"/>';
        svg += '<path d="M34 85 C37 82 42 82 45 85" fill="none" stroke="#6f4f1c" stroke-width=".8" opacity=".8"/>';
        svg += '<path d="M44 84 C42 74 48 66 58 63" fill="none" stroke="url(#lgold)" stroke-width="2.2" stroke-linecap="round"/>';
        svg += '<path d="M49 82 C50 72 58 67 67 66" fill="none" stroke="url(#lgold)" stroke-width="1.9" stroke-linecap="round"/>';
        svg += '<path d="M52 88 L61 85 M55 92 L64 90 M57 97 L66 96" fill="none" stroke="url(#lgold)" stroke-width="1.4" stroke-linecap="round" opacity=".85"/>';
        svg += '<path d="M30 100 C18 106 8 100 10 90 C14 93 18 94 23 93" fill="none" stroke="url(#lgold)" stroke-width="1.7" stroke-linecap="round"/>';
        svg += '<path d="M32 90 C20 84 16 76 24 70 C24 77 28 81 34 84" fill="none" stroke="url(#lgold)" stroke-width="1.5" stroke-linecap="round" opacity=".9"/>';
        svg += curl(10, 90, 2.4, 1.2, .85) + curl(24, 70, 2, 1.1, .75);
        svg += '<path d="M128 100 C124 108 125 114 130 117" fill="none" stroke="url(#lgold)" stroke-width="2.4" stroke-linecap="round"/>';
        svg += '<path d="M130 117 L123 122 M130 117 L130 124 M130 117 L137 121" fill="none" stroke="url(#lgold)" stroke-width="1.4" stroke-linecap="round"/>';
        svg += '<path d="M196 100 C192 108 193 114 198 117" fill="none" stroke="url(#lgold)" stroke-width="2.4" stroke-linecap="round"/>';
        svg += '<path d="M198 117 L191 122 M198 117 L198 124 M198 117 L205 121" fill="none" stroke="url(#lgold)" stroke-width="1.4" stroke-linecap="round"/>';
        svg += '<path d="M234 94 C246 87 255 93 253 103 C251 112 240 114 236 107" fill="none" stroke="url(#lgold)" stroke-width="2" stroke-linecap="round"/>';
        svg += '<path d="M243 96 l4 -6 M247 100 l6 -3" stroke="url(#lgold)" stroke-width="1.3" stroke-linecap="round" opacity=".85"/>';
        svg += curl(236, 107, 2.8, 1.3);
        svg += '<circle cx="88" cy="118" r="7" fill="url(#lwarm)" stroke="none"/><circle cx="88" cy="118" r="3.4" fill="#ffe9b0" opacity=".95" stroke="none"/><circle cx="88" cy="118" r="3.4" fill="none" stroke="url(#lgold)" stroke-width=".8"/>';
        svg += '<circle cx="88" cy="118" r="5.6" fill="none" stroke="#f7e6bb" stroke-width=".6" opacity=".5"/>';
        svg += '</g>';
        svg += '<ellipse cx="160" cy="116" rx="152" ry="17" fill="url(#lmist)" opacity=".8"/>';
        svg += '<g opacity=".45">' + cloud(64, 112, .5, .6) + cloud(258, 114, .5, .6) + '</g>';
        svg += cloud(92, 62, .68, .72) + cloud(252, 60, .68, .72);
        svg += petal(88, 138, 2, .9, 20, .35, 10) + petal(230, 134, 1.9, .8, -25, .32, 12);
      }
      return svg + '</svg>';
    }

    function zonesHTML(notes, labels, extraCls) {
      var h = '<div class="shot-keys ' + (extraCls || '') + '">';
      for (var zi = 0; zi < notes.length; zi++) {
        h += '<button type="button" class="shot-key" data-midi="' + notes[zi] + '" data-idx="' + zi + '"><i></i>' + (labels ? '<span>' + labels[zi] + '</span>' : '') + '</button>';
      }
      return h + '</div>';
    }
    function flashZone(root, idx) {
      if (!root || idx == null || idx < 0) return;
      var zs = root.querySelectorAll('.shot-key');
      var z = zs[idx];
      if (!z) return;
      z.classList.add('on');
      setTimeout(function () { z.classList.remove('on'); }, 220);
    }
    function floatNoteText(host, x, y, text) {
      if (!host) return;
      var d = document.createElement('div');
      d.className = 'gs-float-note';
      d.textContent = text;
      d.style.left = x + 'px';
      d.style.top = y + 'px';
      host.appendChild(d);
      setTimeout(function () { d.remove(); }, 820);
    }
    var LYRE_ART = {
      lyre: 'art/lyre.webp',
      flowzither: 'art/flowzither.webp'
    };
    function buildLyre(type) {
      var LYRE_NAMES = ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'];
      var LYRE_SEMI = [0, 2, 4, 5, 7, 9, 11];
      var plate = type === 'lyre' ? '凤 鸣 诗 琴' : (type === 'flowzither' ? '龙 吟 镜 琴' : '音 阶 演 奏');
      var html = '<div class="lyre-stage ' + (type === 'lyre' ? 'lyre-a' : 'lyre-b') + '">';
      html += '<div class="lyre-halo"></div>';
      var shot = (typeof LYRE_ART !== 'undefined') ? LYRE_ART[type] : null;
      if (shot) {
        var zoneNotes = [], zoneLabels = [];
        for (var zz = 0; zz < 21; zz++) { var zr = Math.floor(zz / 7), zc = zz % 7; zoneNotes.push(60 + zr * 12 + LYRE_SEMI[zc]); zoneLabels.push(LYRE_NAMES[zc]); }
        html += '<div class="lyre-art lyre-art-shot"><div class="lyre-shot lyre-shot-' + type + '"><img class="shot-bg" src="' + shot + '" alt=""><img class="shot-main" src="' + shot + '" alt="">' + zonesHTML(zoneNotes, zoneLabels, 'gs-keys grid7') + '</div></div>';
      } else {
        var artSvg = type === 'grid' ? '' : lyreArtSVG(type === 'flowzither' ? 'zither' : 'lyre');
        html += '<div class="lyre-art"><div class="lyre-shape">' + artSvg + '</div></div>';
      }
      html += '<div class="lyre-sep"></div>';
      html += '<div class="lyre-strings">';
      for (var i = 0; i < 21; i++) {
        var row = Math.floor(i / 7), col = i % 7;
        var midi = 60 + row * 12 + LYRE_SEMI[col];
        html += '<button class="lyre-str" data-midi="' + midi + '"><span>' + LYRE_NAMES[col] + '</span></button>';
      }
      html += '</div>';
      html += '<div class="lyre-plate">' + plate + '</div>';
      html += '</div>';
      el.surface.innerHTML = html;
      el.surface.dataset.type = type;
      el.surface.dataset.count = '21';
      if (fourierStopAnim) { fourierStopAnim(); fourierStopAnim = null; }
      if (false) {
        var ctl2;
        if (type === 'flowzither') {
          ctl2 = [];
          for (var ci2 = 0; ci2 < 18; ci2++) {
            var cang = ci2 / 18 * Math.PI * 2;
            var cmod = 1 + 0.06 * Math.sin(cang * 3) + 0.03 * Math.cos(cang * 5);
            ctl2.push([160 + Math.cos(cang) * 138 * cmod, 104 + Math.sin(cang) * 40 * cmod]);
          }
        } else {
          ctl2 = [[150, 190], [110, 188], [86, 178], [70, 150], [60, 110], [54, 70], [52, 48], [60, 40], [74, 46], [86, 74], [98, 110], [112, 148], [130, 172], [160, 180], [190, 172], [208, 148], [222, 110], [234, 74], [246, 46], [260, 40], [268, 48], [266, 70], [260, 110], [250, 150], [234, 178], [210, 188], [170, 190]];
        }
        startFourier(cv2, ctl2, 64);
      } else if (fourierStopAnim) { fourierStopAnim(); fourierStopAnim = null; }
      var held = false, lastMidi = -1, holdMidi = -1, holdT = 0, holdIv = 0;
      function strike(node) {
        var m = +node.dataset.midi;
        if (m === lastMidi) return;
        lastMidi = m;
        node.classList.add('on');
        setTimeout(function () { node.classList.remove('on'); }, 200);
        pressKey(m, 0.62 + Math.random() * 0.3);
        el.note.textContent = '♪ ' + nameOf(m);
        holdMidi = m;
        clearTimeout(holdT); clearInterval(holdIv);
        holdT = setTimeout(function () {
          holdIv = setInterval(function () {
            if (!held || holdMidi < 0) return;
            pressKey(holdMidi, 0.24 + Math.random() * 0.12);
          }, 560);
        }, 480);
      }
      function releaseHold() {
        held = false; lastMidi = -1; holdMidi = -1;
        clearTimeout(holdT); clearInterval(holdIv);
      }
      el.surface.addEventListener('pointerdown', function (e) {
        var k = e.target && e.target.closest ? e.target.closest('.lyre-str') : null;
        if (!k) return;
        held = true; lastMidi = -1; strike(k);
      });
      el.surface.addEventListener('pointermove', function (e) {
        if (!held) return;
        var n2 = document.elementFromPoint(e.clientX, e.clientY);
        var k = n2 && n2.closest ? n2.closest('.lyre-str') : null;
        if (k) strike(k);
      });
      window.addEventListener('pointerup', releaseHold);
      window.addEventListener('pointercancel', releaseHold);
      bindShotKeys();
    }
    function bindShotKeys() {
      var sk = el.surface.querySelector('.shot-keys');
      if (!sk || sk.dataset.bound) return;
      sk.dataset.bound = '1';
      var lastT = 0;
      function play(e) {
        var zs = sk.querySelectorAll('.shot-key');
        if (!zs.length) return;
        var r = sk.getBoundingClientRect();
        var rx = (e.clientX - r.left) / r.width, ry = (e.clientY - r.top) / r.height;
        if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return;
        var now = performance.now();
        if (now - lastT < 55) return;
        lastT = now;
        var idx = Math.floor(ry * 3) * 7 + Math.floor(rx * 7);
        if (idx < 0) idx = 0;
        if (idx > 20) idx = 20;
        var z = zs[idx];
        if (!z) return;
        var m = +z.dataset.midi;
        pressKey(m, 0.66 + Math.random() * 0.3);
        el.note.textContent = '♪ ' + nameOf(m);
        flashZone(sk.parentNode, idx);
        var sr = el.surface.getBoundingClientRect();
        ripple(e.clientX - sr.left, e.clientY - sr.top);
        floatNoteText(el.surface, e.clientX - sr.left, e.clientY - sr.top, '♪ ' + nameOf(m));
        var strip = el.surface.querySelectorAll('.lyre-str');
        if (strip[idx]) {
          strip[idx].classList.add('on');
          setTimeout(function () { strip[idx].classList.remove('on'); }, 200);
        }
      }
      sk.addEventListener('pointerdown', function (e) { e.preventDefault(); play(e); });
      sk.addEventListener('pointermove', function (e) { if (e.buttons === 1 || e.pressure > 0) play(e); });
    }
    function buildSurface(type) {
      if (typeof G3D !== 'undefined') G3D.stop();
      el.surface.innerHTML = '';
      if (type === 'lyre' || type === 'flowzither') {
        buildLyre(type);
        return;
      }
      var artType = ART_ALIAS[type] || type;
      var artImg = SURFACE_ART[state.instrument] || SURFACE_ART[artType] || SURFACE_ART[type];
      if (artImg) {
        var sNotes = noteArr(type);
        var sLabels = [];
        for (var li = 0; li < sNotes.length; li++) sLabels.push(nameOf(sNotes[li]));
        el.surface.innerHTML = '<img class="gs-photo-bg" src="' + artImg + '" alt=""><div class="gs-photo-glow"></div><div class="gs-photo"><img src="' + artImg + '" alt="">' + techHTML(state.instrument, sNotes) + '</div>';
        el.surface.dataset.count = noteArr(type).length;
        el.surface.dataset.type = type;
        bindTech(state.instrument);
        return;
      }
      var i, x, y, w, h, markup = '';
      if (type === 'zither') {
        markup += '<defs><linearGradient id="wood" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#cda06a"/><stop offset=".5" stop-color="#8a5f33"/><stop offset="1" stop-color="#5d3d1e"/></linearGradient></defs>';
        markup += '<rect x="10" y="62" width="300" height="86" rx="18" fill="url(#wood)" stroke="#3a2512" stroke-width="2"/>';
        for (i = 0; i < 21; i++) { x = 24 + i * (272 / 20); markup += '<line x1="' + x + '" y1="68" x2="' + x + '" y2="146" stroke="#f6d9a0" stroke-width="1.2" opacity=".85"/>'; }
        markup += '<rect x="10" y="142" width="300" height="12" rx="6" fill="#3a2512" opacity=".75"/>';
      } else if (type === 'lute') {
        markup += '<defs><radialGradient id="lw" cx=".4" cy=".35"><stop offset="0" stop-color="#e0b57f"/><stop offset="1" stop-color="#6b4423"/></radialGradient></defs>';
        markup += '<path d="M160 22 L192 62 L232 122 Q242 176 160 180 Q78 176 88 122 L128 62 Z" fill="url(#lw)" stroke="#3a2512" stroke-width="2"/>';
        for (i = 0; i < 4; i++) { x = 140 + i * 14; markup += '<line x1="' + x + '" y1="32" x2="' + x + '" y2="172" stroke="#f7e7c8" stroke-width="1.4"/>'; }
        markup += '<rect x="150" y="8" width="20" height="26" rx="4" fill="#3a2512"/>';
      } else if (type === 'harp') {
        markup += '<defs><linearGradient id="hframe" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0d9a8"/><stop offset=".45" stop-color="#c9a06a"/><stop offset="1" stop-color="#6b4423"/></linearGradient>';
        markup += '<linearGradient id="hstr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff6dc"/><stop offset="1" stop-color="#d8c08a"/></linearGradient></defs>';
        markup += '<path d="M52 184 L52 40 Q52 20 74 20 L286 20 L286 184" fill="none" stroke="url(#hframe)" stroke-width="12" stroke-linejoin="round"/>';
        markup += '<path d="M64 176 L270 176 L270 150 Q170 166 64 150 Z" fill="#7a5326" opacity=".85"/>';
        markup += '<path d="M96 24 Q60 90 66 160" fill="none" stroke="#e8cf9c" stroke-width="5" opacity=".9"/>';
        for (i = 0; i < 16; i++) {
          x = 78 + i * 12.5;
          var topY = 26 + Math.abs(8 - i) * 1.2;
          markup += '<line x1="' + x + '" y1="' + topY + '" x2="' + x + '" y2="168" stroke="url(#hstr)" stroke-width="1.15" opacity=".92"/>';
        }
        for (i = 0; i < 8; i++) markup += '<circle cx="' + (80 + i * 25) + '" cy="176" r="3" fill="#e8cf9c" opacity=".8"/>';
      } else if (type === 'violin') {
        markup += '<ellipse cx="150" cy="122" rx="56" ry="42" fill="#b5722f" stroke="#3a2512" stroke-width="2"/>';
        markup += '<ellipse cx="150" cy="72" rx="38" ry="28" fill="#b5722f" stroke="#3a2512" stroke-width="2"/>';
        markup += '<rect x="146" y="18" width="8" height="72" rx="4" fill="#2a1a0d"/>';
        for (i = 0; i < 4; i++) { x = 138 + i * 8; markup += '<line x1="' + x + '" y1="30" x2="' + x + '" y2="162" stroke="#f3e2bf" stroke-width="1.1"/>'; }
      } else if (type === 'handpan') {
        markup += '<defs><radialGradient id="hp" cx=".4" cy=".35"><stop offset="0" stop-color="#efeadc"/><stop offset=".65" stop-color="#b0a58e"/><stop offset="1" stop-color="#6d6454"/></radialGradient></defs>';
        markup += '<circle cx="160" cy="100" r="88" fill="url(#hp)" stroke="#5a5245" stroke-width="2"/>';
        var ang = [-90, -45, 0, 45, 90, 135, 180, 225];
        for (i = 0; i < 8; i++) {
          var ra = ang[i] * Math.PI / 180;
          x = 160 + Math.cos(ra) * 52; y = 100 + Math.sin(ra) * 52;
          markup += '<circle cx="' + x + '" cy="' + y + '" r="16" fill="#e6dfcd" stroke="#7a7060" stroke-width="1.5"/>';
        }
        markup += '<circle cx="160" cy="100" r="10" fill="#d8cfba"/>';
      } else if (type === 'marimba') {
        for (i = 0; i < 10; i++) { w = 300 / 10; x = 10 + i * w; h = 80 + (i % 5) * 14; markup += '<rect x="' + (x + 3) + '" y="' + (190 - h) + '" width="' + (w - 6) + '" height="' + h + '" rx="6" fill="#b07a43" stroke="#5d3b1a" stroke-width="1.5"/>'; }
        markup += '<rect x="8" y="188" width="304" height="8" rx="4" fill="#3a2512"/>';
      } else if (type === 'musicbox') {
        markup += '<rect x="30" y="102" width="260" height="70" rx="12" fill="#8a5f33" stroke="#3a2512" stroke-width="2"/>';
        markup += '<circle cx="70" cy="137" r="24" fill="#d9b26a" stroke="#6b4423" stroke-width="2"/>';
        for (i = 0; i < 12; i++) { x = 110 + i * 14; markup += '<line x1="' + x + '" y1="78" x2="' + x + '" y2="104" stroke="#c9d3da" stroke-width="2.2"/>'; }
      } else if (type === 'bells') {
        markup += '<rect x="24" y="52" width="280" height="10" rx="5" fill="#5a3d1c"/>';
        for (i = 0; i < 8; i++) {
          x = 45 + i * 32;
          markup += '<line x1="' + x + '" y1="62" x2="' + x + '" y2="80" stroke="#7a5320" stroke-width="2"/>';
          markup += '<circle cx="' + x + '" cy="100" r="20" fill="#e2be72" stroke="#7a5320" stroke-width="2"/>';
        }
      } else if (type === 'winds') {
        markup += '<rect x="20" y="86" width="280" height="34" rx="17" fill="#3b4a52" stroke="#1a252b" stroke-width="2"/>';
        for (i = 0; i < 7; i++) { x = 45 + i * 38; markup += '<circle cx="' + x + '" cy="103" r="10" fill="#121a1f" stroke="#8fa7b3" stroke-width="1.5"/>'; }
      }
      el.surface.innerHTML = wrap(markup);
      el.surface.dataset.count = type === 'handpan' ? HANDPAN.length : SCALE.length;
      el.surface.dataset.type = type;
    }
    function noteArr(type) { return type === 'handpan' ? HANDPAN : currentScaleNotes(); }
    function ripple(x, y) {
      var d = document.createElement('div');
      d.className = 'gs-ripple';
      d.style.left = x + 'px'; d.style.top = y + 'px';
      el.surface.appendChild(d);
      setTimeout(function () { d.remove(); }, 600);
    }
    function hitAt(e) {
      if (!on) return;
      if (el.surface.querySelector('.tech-layer')) return;   /* 有演奏热区时不再按位置猜音 */
      var type = el.surface.dataset.type || 'zither';
      if (type === 'lyre' || type === 'flowzither' || type === 'grid') return;
      var r = el.surface.getBoundingClientRect();
      var rx = (e.clientX - r.left) / r.width;
      var ry = (e.clientY - r.top) / r.height;
      var arr = noteArr(type);
      var n = arr.length;
      var idx = Math.min(n - 1, Math.max(0, Math.floor(rx * n)));
      var now = performance.now();
      if (idx === lastIdx && now - lastT < 70) return;
      lastIdx = idx; lastT = now;
      var vel = 0.55 + Math.max(0, Math.min(1, 1 - ry)) * 0.4;
      pressKey(arr[idx], vel);
      el.note.textContent = '♪ ' + nameOf(arr[idx]);
      ripple(e.clientX - r.left, e.clientY - r.top);
      flashZone(el.surface, idx);
      floatNoteText(el.surface, e.clientX - r.left, e.clientY - r.top, '♪ ' + nameOf(arr[idx]));
    }
    function buildKeys(rangeKey) {
      var range = RANGES[rangeKey] || RANGES['88'];
      el.piano.innerHTML = '';
      el.piano.hidden = false;
      el.piano.className = 'gs-piano gs-piano' + (rangeKey || '88');
      var whiteW = 22, whiteIdx = 0;
      var whitesN = 0;
      for (var wm = range[0]; wm <= range[1]; wm++) if ([0, 2, 4, 5, 7, 9, 11].indexOf(wm % 12) >= 0) whitesN++;
      whiteW = whitesN > 40 ? 22 : (whitesN > 20 ? 24 : (whitesN > 10 ? 30 : 40));
      function bind(node, n) {
        node.dataset.midi = n;
        node.addEventListener('pointerdown', function (e) { e.preventDefault(); e.stopPropagation(); node.classList.add('on'); setTimeout(function () { node.classList.remove('on'); }, 160); pressKey(n); });
      }
      for (var m = range[0]; m <= range[1]; m++) {
        var isW = [0, 2, 4, 5, 7, 9, 11].indexOf(m % 12) >= 0;
        var b = document.createElement('div');
        if (isW) {
          b.className = 'gp-white';
          b.textContent = (m % 12 === 0) ? ('C' + (Math.floor(m / 12) - 1)) : NAMEF[m % 12];
          b.style.width = whiteW + 'px';
          b.style.minWidth = whiteW + 'px';
          bind(b, m);
          el.piano.appendChild(b);
          whiteIdx++;
        } else {
          b.className = 'gp-black';
          b.style.left = (whiteIdx * whiteW - 7) + 'px';
          b.style.width = '15px';
          bind(b, m);
          el.piano.appendChild(b);
        }
      }
    }
    function showSlider(mode) {
      var sl = document.getElementById('gsSlider');
      if (!sl) return;
      sl.classList.toggle('on', !!mode);
      sl.classList.toggle('bow', mode === 'bow');
    }
    function bindSlider() {
      var sl = document.getElementById('gsSlider');
      var knob = document.getElementById('gsKnob');
      if (!sl || sl.dataset.bound) return;
      sl.dataset.bound = '1';
      var dragging = false, lastPlayT = 0;
      function move(e) {
        var r = sl.getBoundingClientRect();
        var rx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        knob.style.left = (rx * 100) + '%';
        var now = performance.now();
        if (now - lastPlayT < 55) return;
        lastPlayT = now;
        var midi = Math.round(52 + rx * 30);
        pressKey(midi, 0.7);
        el.note.textContent = '♪ ' + nameOf(midi);
      }
      sl.addEventListener('pointerdown', function (e) { dragging = true; try { sl.setPointerCapture(e.pointerId); } catch (err) {} move(e); });
      sl.addEventListener('pointermove', function (e) { if (dragging) move(e); });
      sl.addEventListener('pointerup', function () { dragging = false; });
      sl.addEventListener('pointercancel', function () { dragging = false; });
    }
    function build() {
      if (typeof techStopAll === 'function') techStopAll();
      var fam = FAM[state.instrument] || 'keys';
      var scBtn0 = document.getElementById('gsScale');
      if (scBtn0) {
        scBtn0.style.display = (fam === 'lyre' || fam === 'flowzither' || fam === 'handpan' || gridMode) ? 'none' : '';
        scBtn0.textContent = gsScaleLabel();
      }
      var inst = INSTRUMENTS.filter(function (x) { return x.id === state.instrument; })[0] || { name: state.instrument };
      var tp = TECH[state.instrument];
      el.title.textContent = inst.name + ' · ' + (tp ? tp.techs.slice(0, 3).join('/') : '自由演奏');
      el.note.textContent = '';
      if (typeof G3D !== 'undefined') G3D.stop();
      if (fourierStopAnim) { fourierStopAnim(); fourierStopAnim = null; }
      bindSlider();
      if (gridMode) {
        document.getElementById('gsStageWrap').classList.remove('piano-mode');
        el.piano.hidden = true;
        el.surface.hidden = false;
        showSlider(false);
        buildLyre('grid');
        markActive();
        return;
      }
      if (fam === 'keys') {
        var kArt = SURFACE_ART[state.instrument];
        var kN = currentScaleNotes(), kL = [];
        for (var ki = 0; ki < kN.length; ki++) kL.push(nameOf(kN[ki]));
        document.getElementById('gsStageWrap').classList.remove('piano-mode');
        el.piano.hidden = true;
        el.piano.innerHTML = '';
        el.surface.hidden = false;
        if (kArt) {
          el.surface.innerHTML = '<img class="gs-photo-bg" src="' + kArt + '" alt=""><div class="gs-photo-glow"></div><div class="gs-photo"><img src="' + kArt + '" alt="">' + techHTML(state.instrument, kN) + '</div>';
          bindTech(state.instrument);
        } else {
          el.surface.innerHTML = '';
        }
        el.surface.dataset.type = state.instrument;
        el.surface.dataset.count = kN.length;
        showSlider(false);
        markActive();
        return;
      }
      document.getElementById('gsStageWrap').classList.remove('piano-mode');
      el.piano.hidden = true;
      el.piano.className = 'gs-piano';
      el.surface.hidden = false;
      buildSurface(fam);
      showSlider(fam === 'violin' ? 'bow' : (fam === 'zither' || fam === 'harp' ? 'plain' : false));
      markActive();
    }
    function markActive() {
      if (!el.body) return;
      var btns = el.body.querySelectorAll('.gs-inst-btn');
      for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('on', btns[i].dataset.inst === state.instrument);
      var hint = el.body.querySelector('.gs-tech-hint');
      var tp = TECH[state.instrument];
      var nm = '';
      for (var k = 0; k < INSTRUMENTS.length; k++) if (INSTRUMENTS[k].id === state.instrument) { nm = INSTRUMENTS[k].name; break; }
      if (hint) hint.innerHTML = tp ? ('<b>' + nm + '</b><br>' + tp.hint + '<br>技法：' + tp.techs.join(' / ')) : '';
    }
    function buildPanel() {
      if (!el.body) return;
      el.body.innerHTML = '';
      INSTRUMENTS.forEach(function (ins) {
        var b = document.createElement('button');
        b.className = 'gs-inst-btn';
        b.dataset.inst = ins.id;
        b.textContent = ins.name;
        b.addEventListener('click', function () {
          selectInstrument(ins.id);
          build();
          markActive();
        });
        el.body.appendChild(b);
      });
      var hit = document.createElement('div');
      hit.className = 'gs-tech-hint';
      el.body.appendChild(hit);
      markActive();
    }
    function toggle() {
      on = !on;
      if (!on && typeof techStopAll === 'function') techStopAll();
      if (!on && typeof G3D !== 'undefined') G3D.stop();
      el.stage.hidden = !on;
      document.body.classList.toggle('game-active', on);
      document.getElementById('gameBtn').classList.toggle('on', on);
      if (on) { build(); }
    }
    function init() {
      el.stage = document.getElementById('gameStage');
      el.surface = document.getElementById('gsSurface');
      try {
        el.surface.addEventListener('contextmenu', function (e) { e.preventDefault(); });
        el.stage.addEventListener('contextmenu', function (e) {
          var t = e.target;
          if (t && t.closest && t.closest('#gsSurface,#gsPiano,.lyre-stage')) e.preventDefault();
        });
        document.addEventListener('contextmenu', function (e) {
          if (!on) return;
          var t = e.target;
          if (t && t.closest && t.closest('#gameStage')) e.preventDefault();
        });
      } catch (e) {}
      el.piano = document.getElementById('gsPiano');
      el.title = document.getElementById('gsTitle');
      el.note = document.getElementById('gsNoteName');
      var rotMode = false, rotDrag = null;
      var gridBtn = document.getElementById('gsGrid');
      if (gridBtn) gridBtn.addEventListener('click', function () {
        gridMode = !gridMode;
        gridBtn.classList.toggle('on', gridMode);
        build();
      });
      var scaleBtn = document.getElementById('gsScale');
      var gsScaleOrder = ['penta', 'major', 'minor', 'whole', 'chromatic'];
      if (scaleBtn) scaleBtn.addEventListener('click', function () {
        var i = gsScaleOrder.indexOf(state.gsScale);
        state.gsScale = gsScaleOrder[(i + 1) % gsScaleOrder.length];
        try { localStorage.setItem('cz_gsscale', state.gsScale); } catch (e) {}
        scaleBtn.textContent = gsScaleLabel();
        toast('音阶：' + (GAME_SCALES[state.gsScale] || GAME_SCALES.penta).name, 1600);
        build();
      });
      try { var gsc0 = localStorage.getItem('cz_gsscale'); if (gsc0 && GAME_SCALES[gsc0]) state.gsScale = gsc0; } catch (e) {}
      var rotBtn = document.getElementById('gsRotate');
      if (rotBtn) rotBtn.addEventListener('click', function () {
        rotMode = !rotMode;
        rotBtn.classList.toggle('on', rotMode);
        if (rotMode && typeof G3D !== 'undefined') G3D.resetRot();
      });
      el.panel = document.getElementById('gsPanel');
      el.panelHead = document.getElementById('gsPanelHead');
      el.body = document.getElementById('gsPanelBody');
      buildPanel();
      document.getElementById('gsPanelToggle').addEventListener('click', function () {
        el.panel.classList.toggle('collapsed');
        document.getElementById('gsPanelToggle').textContent = el.panel.classList.contains('collapsed') ? '▸' : '▾';
      });
      var pdrag = null;
      el.panelHead.addEventListener('pointerdown', function (e) {
        if (e.target && e.target.tagName === 'BUTTON') return;
        pdrag = { sx: e.clientX, sy: e.clientY, ox: el.panel.offsetLeft, oy: el.panel.offsetTop };
        try { el.panelHead.setPointerCapture(e.pointerId); } catch (err) {}
      });
      window.addEventListener('pointermove', function (e) {
        if (!pdrag) return;
        var st = el.stage.getBoundingClientRect();
        var x = Math.max(6, Math.min(st.width - el.panel.offsetWidth - 6, pdrag.ox + (e.clientX - pdrag.sx)));
        var y = Math.max(6, Math.min(st.height - el.panel.offsetHeight - 6, pdrag.oy + (e.clientY - pdrag.sy)));
        el.panel.style.left = x + 'px';
        el.panel.style.top = y + 'px';
      });
      window.addEventListener('pointerup', function () { pdrag = null; });
      var gdrag = null;
      el.piano.addEventListener('pointerdown', function (e) {
        gdrag = { last: null };
        var k = e.target && e.target.closest ? e.target.closest('.gp-white,.gp-black') : null;
        if (k && k.dataset.midi) gdrag.last = +k.dataset.midi;
      }, true);
      window.addEventListener('pointermove', function (e) {
        if (!gdrag) return;
        var node = document.elementFromPoint(e.clientX, e.clientY);
        if (!node || !node.closest) return;
        var k = node.closest('.gp-white,.gp-black');
        if (!k || !k.dataset.midi || !el.piano.contains(k)) return;
        var midi = +k.dataset.midi;
        if (midi !== gdrag.last) { gdrag.last = midi; pressKey(midi); }
      });
      window.addEventListener('pointerup', function () { gdrag = null; });
      document.getElementById('gameBtn').addEventListener('click', toggle);
      document.getElementById('gsClose').addEventListener('click', function () { if (on) toggle(); });
      var pipaBase = null, lastBend = 0;
      el.surface.addEventListener('pointerdown', function (e) {
        if (e.target && e.target.closest && e.target.closest('.tech-layer')) return;
        if (el.surface.querySelector('.tech-layer')) return;
        if (rotMode) { rotDrag = { x: e.clientX, y: e.clientY }; return; }
        drag = true; lastIdx = -1; lastBend = 0; pipaBase = null;
        if (el.surface.dataset.type === 'lute') {
          var r0 = el.surface.getBoundingClientRect();
          var arr0 = noteArr('lute');
          var i0 = Math.min(arr0.length - 1, Math.max(0, Math.floor(((e.clientX - r0.left) / r0.width) * arr0.length)));
          pipaBase = { x: e.clientX, midi: arr0[i0] };
        }
        hitAt(e);
      });
      el.surface.addEventListener('pointermove', function (e) {
        if (e.target && e.target.closest && e.target.closest('.tech-layer')) return;
        if (el.surface.querySelector('.tech-layer')) return;
        if (rotMode && rotDrag && typeof G3D !== 'undefined') {
          G3D.rotate(e.clientX - rotDrag.x, e.clientY - rotDrag.y);
          rotDrag = { x: e.clientX, y: e.clientY };
          return;
        }
        if (!drag) return;
        if (el.surface.dataset.type === 'lute' && pipaBase) {
          var now2 = performance.now();
          var bend = Math.max(-3, Math.min(3, Math.round((e.clientX - pipaBase.x) / 14)));
          if (bend !== lastBend && now2 - lastT > 65) {
            lastBend = bend; lastT = now2;
            pressKey(pipaBase.midi + bend, 0.68);
            el.note.textContent = '♪ 推弦 ' + (bend > 0 ? '+' : '') + bend;
          }
          return;
        }
        hitAt(e);
      });
      window.addEventListener('pointerup', function () { drag = null; });
      window.addEventListener('pointercancel', function () { drag = null; });
    }
    return { init: init, build: build, beat: function () {}, schedule: function () {}, note: function () {}, keyPress: function () {}, on: function () { return on; } };
  })();
  Game.init();

  /* ================= 冥想模式 ================= */
  var Med = (function () {
    var PATS = {
      '46':   { name: '4 吸 · 6 呼', in: 4, hold: 0, out: 6, hold2: 0 },
      '478':  { name: '4-7-8',       in: 4, hold: 7, out: 8, hold2: 0 },
      '55':   { name: '5 吸 · 5 呼', in: 5, hold: 0, out: 5, hold2: 0 },
      'box':  { name: '箱式 4-4-4-4', in: 4, hold: 4, out: 4, hold2: 4 }
    };
    var cfg = (function () {
      var d = { pattern: '46', freq: 432, mins: 5, drone: false, sounds: { rain: false, sea: false, wind: false, fire: false }, guided: true, voice: false, endFade: true };
      try {
        var raw = JSON.parse(localStorage.getItem('cz_med_cfg') || 'null');
        if (raw) { for (var k in raw) if (raw[k] !== undefined) d[k] = raw[k]; }
      } catch (e) {}
      return d;
    })();
    function saveCfg() { try { localStorage.setItem('cz_med_cfg', JSON.stringify(cfg)); } catch (e) {} }
    function logSession(mins) {
      try {
        var d = new Date(), key = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
        var lg = JSON.parse(localStorage.getItem('cz_med_log') || '{}') || {};
        lg[key] = (lg[key] || 0) + mins;
        localStorage.setItem('cz_med_log', JSON.stringify(lg));
      } catch (e) {}
    }
    function todayMins() {
      try {
        var d = new Date(), key = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
        var lg = JSON.parse(localStorage.getItem('cz_med_log') || '{}') || {};
        return lg[key] || 0;
      } catch (e) { return 0; }
    }
    var on = false, started = false, paused = false, remaining = 300, phase = 'in', phT = 0, lastNow = 0, lastTickTime = 0;
    var nodes = null, rafId = null;
    var el = {}, orb, txt, timeEl;

    function $(id) { return document.getElementById(id); }
    function mmss(x) { x = Math.max(0, Math.round(x)); return ('0' + Math.floor(x / 60)).slice(-2) + ':' + ('0' + (x % 60)).slice(-2); }
    function noiseBuf(c, brown) {
      var b = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
      var d = b.getChannelData(0);
      var last = 0;
      for (var i = 0; i < d.length; i++) {
        var w = Math.random() * 2 - 1;
        if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
        else d[i] = w;
      }
      return b;
    }
    function stopAudio() {
      if (nodes) {
        try { nodes.gain.gain.cancelScheduledValues(Audio.ctx().currentTime); } catch (e) {}
        var kill = function (o) { if (o && o.stop) { try { o.stop(); } catch (e) {} } };
        ['rain', 'sea', 'wind', 'fire'].forEach(function (k) {
          var n = nodes[k];
          if (!n) return;
          kill(n.src); kill(n.src2); kill(n.lfo); kill(n.lfo2);
        });
        if (nodes.chimeTimer) clearInterval(nodes.chimeTimer);
        if (nodes.fireCrackle) clearInterval(nodes.fireCrackle);
        if (nodes.rainTicks) clearInterval(nodes.rainTicks);
        if (nodes.seaCrash) clearInterval(nodes.seaCrash);
        try { nodes.gain.disconnect(); } catch (e) {}
        nodes = null;
      }
    }
    function startAudio() {
      stopAudio();
      Audio.ensure();
      var c = Audio.ctx(), now = c.currentTime;
      var nb = noiseBuf(c);
      nodes = { gain: c.createGain() };
      nodes.gain.gain.setValueAtTime(0.0001, now);
      nodes.gain.gain.linearRampToValueAtTime(0.3, now + 2);
      nodes.gain.connect(Audio.master());



      if (cfg.sounds.rain) {
        var rb = c.createBufferSource(); rb.buffer = noiseBuf(c, true); rb.loop = true;
        var rl = c.createBiquadFilter(); rl.type = 'lowpass'; rl.frequency.value = 1500;
        var rg = c.createGain(); rg.gain.value = 0.3;
        rb.connect(rl); rl.connect(rg); rg.connect(nodes.gain); rb.start();
        var rh = c.createBufferSource(); rh.buffer = nb; rh.loop = true;
        var rhp = c.createBiquadFilter(); rhp.type = 'highpass'; rhp.frequency.value = 4000;
        var rhg = c.createGain(); rhg.gain.value = 0.06;
        rh.connect(rhp); rhp.connect(rhg); rhg.connect(nodes.gain); rh.start();
        nodes.rain = { src: rb, g: rg, src2: rh };
        nodes.rainTicks = setInterval(function () {
          if (!on || !cfg.sounds.rain) return;
          if (Math.random() < 0.55) return;
          var sn = c.createBufferSource(); sn.buffer = nb;
          var sb = c.createBiquadFilter(); sb.type = 'bandpass'; sb.frequency.value = 3000 + Math.random() * 4000; sb.Q.value = 1.2;
          var gg = c.createGain();
          gg.gain.setValueAtTime(0.0001, c.currentTime);
          gg.gain.linearRampToValueAtTime(0.05 * Math.random() + 0.015, c.currentTime + 0.004);
          gg.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.05);
          sn.connect(sb); sb.connect(gg); gg.connect(nodes.gain); sn.start(); sn.stop(c.currentTime + 0.06);
        }, 90);
      }
      if (cfg.sounds.sea) {
        var se = c.createBufferSource(); se.buffer = noiseBuf(c, true); se.loop = true;
        var sl = c.createBiquadFilter(); sl.type = 'lowpass'; sl.frequency.value = 900;
        var sg = c.createGain(); sg.gain.value = 0.32;
        var slf = c.createOscillator(); slf.frequency.value = 0.07;
        var slg = c.createGain(); slg.gain.value = 0.13;
        slf.connect(slg); slg.connect(sg.gain);
        se.connect(sl); sl.connect(sg); sg.connect(nodes.gain); se.start(); slf.start();
        nodes.sea = { src: se, g: sg, lfo: slf };
        nodes.seaCrash = setInterval(function () {
          if (!on || !cfg.sounds.sea) return;
          var sn = c.createBufferSource(); sn.buffer = noiseBuf(c, true);
          var sb = c.createBiquadFilter(); sb.type = 'lowpass'; sb.frequency.value = 2000;
          var gg = c.createGain();
          gg.gain.setValueAtTime(0.0001, c.currentTime);
          gg.gain.linearRampToValueAtTime(0.12, c.currentTime + 0.6);
          gg.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 2.4);
          sn.connect(sb); sb.connect(gg); gg.connect(nodes.gain); sn.start(); sn.stop(c.currentTime + 2.5);
        }, 7000);
      }
      if (cfg.sounds.wind) {
        var w = c.createBufferSource(); w.buffer = noiseBuf(c, true); w.loop = true;
        var wb = c.createBiquadFilter(); wb.type = 'bandpass'; wb.frequency.value = 620; wb.Q.value = 0.9;
        var wg = c.createGain(); wg.gain.value = 0.3;
        var wlf = c.createOscillator(); wlf.frequency.value = 0.1;
        var wlg = c.createGain(); wlg.gain.value = 260;
        wlf.connect(wlg); wlg.connect(wb.frequency);
        var wgf = c.createOscillator(); wgf.frequency.value = 0.05;
        var wgg = c.createGain(); wgg.gain.value = 0.12;
        wgf.connect(wgg); wgg.connect(wg.gain);
        w.connect(wb); wb.connect(wg); wg.connect(nodes.gain); w.start(); wlf.start(); wgf.start();
        nodes.wind = { src: w, g: wg, lfo: wlf, lfo2: wgf };
        nodes.chimeTimer = setInterval(function () {
          if (!on || !cfg.sounds.wind) return;
          var ns = [432, 540, 648, 720, 864];
          var f2 = ns[Math.floor(Math.random() * ns.length)] * (Math.random() < 0.5 ? 1 : 1.5);
          Audio.note(Math.round(69 + 12 * Math.log2(f2 / 432)), { vel: 0.1, wet: 0.8, inst: 'bell' });
        }, 2800);
      }
      if (cfg.sounds.fire) {
        var fi = c.createBufferSource(); fi.buffer = noiseBuf(c, true); fi.loop = true;
        var fl = c.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = 480;
        var fg = c.createGain(); fg.gain.value = 0.3;
        var flf = c.createOscillator(); flf.frequency.value = 0.15;
        var flg = c.createGain(); flg.gain.value = 0.08;
        flf.connect(flg); flg.connect(fg.gain);
        fi.connect(fl); fl.connect(fg); fg.connect(nodes.gain); fi.start(); flf.start();
        nodes.fire = { src: fi, g: fg, lfo: flf };
        nodes.fireCrackle = setInterval(function () {
          if (!on || !cfg.sounds.fire) return;
          var sn = c.createBufferSource(); sn.buffer = nb;
          var fb = c.createBiquadFilter(); fb.type = 'bandpass'; fb.frequency.value = 1800 + Math.random() * 2600; fb.Q.value = 1;
          var gg = c.createGain();
          gg.gain.setValueAtTime(0.0001, c.currentTime);
          gg.gain.linearRampToValueAtTime(0.08 * Math.random(), c.currentTime + 0.006);
          gg.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.09);
          sn.connect(fb); fb.connect(gg); gg.connect(nodes.gain); sn.start(); sn.stop(c.currentTime + 0.1);
        }, 300);
      }
    }
    function setPhase(p) {
      phase = p;
      var t = { 'in': '吸气…', 'hold': '屏息…', 'out': '呼气…', 'hold2': '屏息…' }[p] || '';
      if (txt) txt.textContent = cfg.guided ? t : '';
      if (cfg.voice && window.speechSynthesis) {
        try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(t.replace('…', ''))); } catch (e) {}
      }
    }
    function frame(now) {
      if (!on) return;
      rafId = requestAnimationFrame(frame);
      var pat = PATS[cfg.pattern] || PATS['46'];
      if (paused) { lastNow = now; return; }
      var cyc = pat.in + pat.hold + pat.out + pat.hold2;
      if (lastNow) phT += (now - lastNow) / 1000;
      lastNow = now;
      var seg = phase === 'in' ? pat.in : phase === 'hold' ? pat.hold : phase === 'out' ? pat.out : pat.hold2;
      if (phT >= seg) { phT = 0; setPhase(phase === 'in' ? (pat.hold ? 'hold' : 'out') : phase === 'hold' ? 'out' : phase === 'out' ? (pat.hold2 ? 'hold2' : 'in') : 'in'); seg = phase === 'in' ? pat.in : phase === 'hold' ? pat.hold : phase === 'out' ? pat.out : pat.hold2; }
      var prog = seg > 0 ? phT / seg : 1;
      var scale = 1;
      if (phase === 'in') scale = 0.62 + 0.38 * prog;
      else if (phase === 'out') scale = 1 - 0.38 * prog;
      else scale = (phase === 'hold' ? 1 : 0.62);
      if (orb) orb.style.transform = 'scale(' + scale + ')';
      if (el.ring) el.ring.style.setProperty('--p', prog.toFixed(3));
      if (el.sub) {
        var nm = { 'in': '吸气', 'hold': '屏息', 'out': '呼气', 'hold2': '屏息' }[phase] || '';
        el.sub.textContent = nm + ' ' + Math.max(0, Math.ceil(seg - phT)) + 's · ' + (PATS[cfg.pattern] || PATS['46']).name;
      }
      state.medBreath = phase === 'in' ? prog : phase === 'out' ? (1 - prog) : (phase === 'hold' ? 1 : 0);
    }

    function tick() {
      if (!started || paused) return;
      var now = performance.now();
      var d = (now - lastTickTime) / 1000;
      lastTickTime = now;
      remaining -= d;
      if (timeEl) timeEl.textContent = mmss(remaining);
      if (remaining <= 0) finish();
    }
    function finish() {
      started = false;
      Audio.note(Math.round(69 + 12 * Math.log2(528 / 432)), { vel: 0.6, wet: 0.7, inst: 'bell' });
      if (cfg.endFade && nodes) {
        nodes.gain.gain.cancelScheduledValues(Audio.ctx().currentTime);
        nodes.gain.gain.setTargetAtTime(0.0001, Audio.ctx().currentTime, 1.2);
        setTimeout(stop, 4000);
      } else {
        setTimeout(stop, 1500);
      }
      if (txt) txt.textContent = '本次冥想完成';
      if (orb) orb.style.transform = 'scale(0.62)';
      timeEl && (timeEl.textContent = '00:00');
      logSession(cfg.mins);
      if (el.stop) el.stop.hidden = true;
      if (el.quick) el.quick.hidden = false;
      if (el.ring) el.ring.style.setProperty('--p', 1);
      toast('🧘 完成 ' + cfg.mins + ' 分钟 · 今日累计 ' + todayMins() + ' 分钟', 3200);
    }
    function start() {
      stopAllAudio('med');
      stopMic(); stopHum();
      orb.style.display = 'block'; txt.style.display = 'block';
      if (el.quick) el.quick.hidden = true;
      if (el.stop) el.stop.hidden = false;
      if (el.ring) el.ring.style.setProperty('--p', 0);
      started = true; paused = false;
      remaining = cfg.mins * 60;
      lastTickTime = performance.now();
      lastNow = 0; phT = 0; setPhase('in');
      startAudio();
      clearInterval(timerId);
      timerId = setInterval(tick, 500);
      if (timeEl) timeEl.textContent = mmss(remaining);
      el.play.textContent = paused ? '▶ 继续' : '⏸ 暂停';
    }
    var timerId = null;
    function stop() {
      on = false; started = false; paused = false;
      if (el.quick) el.quick.hidden = false;
      if (el.stop) el.stop.hidden = true;
      stopDrone();
      clearInterval(timerId);
      if (rafId) cancelAnimationFrame(rafId); rafId = null;
      stopAudio();
      state.medOn = false;
      document.body.classList.remove('med-active');
      el.ui.hidden = true;
    }
    function togglePanel() { el.panel.hidden = !el.panel.hidden; if (!el.panel.hidden) buildPanel(); }
    function optRow(title, key, opts, cb) {
      var h = document.createElement('div'); h.className = 'med-h'; h.textContent = title; el.panel.appendChild(h);
      var row = document.createElement('div'); row.className = 'med-opt';
      opts.forEach(function (o) {
        var b = document.createElement('button');
        b.textContent = o.label;
        b.className = (key === 'pattern' ? cfg.pattern === o.id : key === 'freq' ? cfg.freq === o.id : key === 'mins' ? cfg.mins === o.id : cfg[key] === o.id) ? 'on' : '';
        b.addEventListener('click', function () { cb(o.id, b); saveCfg(); buildPanel(); });
        row.appendChild(b);
      });
      el.panel.appendChild(row);
    }
    function buildPanel() {
      el.panel.innerHTML = '';
      var head = document.createElement('div'); head.className = 'med-panel-head';
      var ttl = document.createElement('span'); ttl.textContent = '冥想设置';
      var close = document.createElement('button'); close.textContent = '收起';
      close.addEventListener('click', function () { el.panel.hidden = true; });
      head.appendChild(ttl); head.appendChild(close);
      el.panel.appendChild(head);
      var sum = document.createElement('div');
      sum.className = 'med-summary';
      sum.textContent = '今日已冥想 ' + todayMins() + ' 分钟 · 当前 ' + (PATS[cfg.pattern] || PATS['46']).name + ' · ' + cfg.mins + ' 分钟';
      el.panel.appendChild(sum);
      (function () {
        var h = document.createElement('div'); h.className = 'med-h'; h.textContent = '脑波（独立播放）'; el.panel.appendChild(h);
        var row = document.createElement('div'); row.className = 'med-opt';
        [{ id: 'theta', label: 'θ 波 · 浅睡冥想' }, { id: 'alpha', label: 'α 波 · 放松平静' }].forEach(function (o) {
          var b = document.createElement('button');
          b.textContent = o.label;
          b.className = (window.Brain && Brain.current() === o.id) ? 'on' : '';
          b.addEventListener('click', function () {
            if (window.Brain) Brain.toggle(o.id);
            setTimeout(buildPanel, 120);
          });
          row.appendChild(b);
        });
        var off = document.createElement('button');
        off.textContent = '关';
        off.addEventListener('click', function () { if (window.Brain) Brain.stop(); setTimeout(buildPanel, 120); });
        row.appendChild(off);
        el.panel.appendChild(row);
      })();
      var pick = document.createElement('button');
      pick.className = 'med-big';
      pick.textContent = '📚 选曲 · 冥想音乐';
      pick.addEventListener('click', function () { el.panel.hidden = true; libFilter = 'med'; openLibrary(); });
      el.panel.appendChild(pick);
      optRow('呼吸节奏', 'pattern', Object.keys(PATS).map(function (k) { return { id: k, label: PATS[k].name }; }), function (id) { cfg.pattern = id; });
      optRow('疗愈频率', 'freq', [174, 285, 396, 417, 432, 528, 639, 741, 852].map(function (f) { return { id: f, label: f }; }), function (id) {
        if (cfg.drone && cfg.freq === id) { stopDrone(); }
        else { playDrone(id); }
        buildPanel();
      });

      optRow('时长（分钟）', 'mins', [5, 10, 20, 30].map(function (m) { return { id: m, label: m }; }), function (id) { cfg.mins = id; });
      (function () {
        var h = document.createElement('div'); h.className = 'med-h'; h.textContent = '自然音'; el.panel.appendChild(h);
        var row = document.createElement('div'); row.className = 'med-opt';
        [{ id: 'rain', label: '雨' }, { id: 'sea', label: '海浪' }, { id: 'wind', label: '风铃' }, { id: 'fire', label: '篝火' }].forEach(function (o) {
          var b = document.createElement('button');
          b.textContent = o.label;
          b.className = cfg.sounds[o.id] ? 'on' : '';
          b.addEventListener('click', function () { cfg.sounds[o.id] = !cfg.sounds[o.id]; if (started) { stopAudio(); startAudio(); } buildPanel(); });
          row.appendChild(b);
        });
        el.panel.appendChild(row);
      })();
      optRow('文字引导', 'guided', [{ id: true, label: '开' }, { id: false, label: '关' }], function (id) { cfg.guided = id; });
      optRow('语音引导', 'voice', [{ id: true, label: '开' }, { id: false, label: '关' }], function (id) { cfg.voice = id; });
      optRow('结束方式', 'endFade', [{ id: false, label: '钟声即止' }, { id: true, label: '钟声 + 渐弱' }], function (id) { cfg.endFade = id; });
    }
    var droneNodes = null;
    var DR_FAM = { flute: ['sine', 0.3], clarinet: ['sine', 0.35], violin: ['sawtooth', 0.22], synth: ['sawtooth', 0.28], ep: ['triangle', 0.3], piano: ['triangle', 0.22], harp: ['triangle', 0.28], guzheng: ['triangle', 0.24], pipa: ['sawtooth', 0.22], marimba: ['sine', 0.35], musicbox: ['sine', 0.4], bell: ['sine', 0.4], bianzhong: ['sine', 0.4], handpan: ['sine', 0.35], piccolo: ['sine', 0.3] };
    function playDrone(freq) {
      stopDrone();
      Audio.ensure();
      var c = Audio.ctx(), now = c.currentTime;
      cfg.freq = freq; cfg.drone = true;
      var fam = DR_FAM[state.instrument] || ['sine', 0.3];
      var g = c.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.16, now + 1.4);
      g.connect(Audio.master());
      var lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400;
      var oscs = [];
      [[1, 1, fam[0]], [2, fam[1] * 0.5, 'sine'], [3, 0.12, 'sine']].forEach(function (p) {
        var o = c.createOscillator();
        o.type = p[2];
        o.frequency.value = freq * p[0];
        var og = c.createGain(); og.gain.value = p[1];
        o.connect(og); og.connect(lp); o.start(); oscs.push(o);
      });
      lp.connect(g);
      var vib = c.createOscillator(); vib.type = 'sine'; vib.frequency.value = 0.6;
      var vg = c.createGain(); vg.gain.value = 0.8;
      vib.connect(vg); vg.connect(oscs[0].frequency); vib.start();
      droneNodes = { g: g, oscs: oscs, lp: lp, vib: vib };
      setFreq(freq);
    }
    function stopDrone() {
      cfg.drone = false;
      if (!droneNodes) return;
      try {
        var now = Audio.ctx().currentTime;
        droneNodes.g.gain.cancelScheduledValues(now);
        droneNodes.g.gain.setTargetAtTime(0.0001, now, 0.4);
        var kill = function (n) { try { n.stop(now + 1.0); } catch (e) {} };
        droneNodes.oscs.forEach(kill);
        kill(droneNodes.vib);
      } catch (e) {}
      droneNodes = null;
    }
    function init() {
      el.ui = $('medUI'); el.play = $('medPlay'); el.set = $('medSet'); el.panel = $('medPanel');
      el.ring = $('medRing'); el.sub = $('medSub'); el.quick = $('medQuick'); el.stop = $('medStop');
      orb = $('medOrb'); txt = $('medText'); timeEl = $('medTime');
      function placePanel() {
        var saved = null;
        try { saved = JSON.parse(localStorage.getItem('cz_med_pos') || 'null'); } catch (e) {}
        if (saved && saved.x != null) {
          el.ui.style.left = saved.x + 'px';
          el.ui.style.top = saved.y + 'px';
        } else {
          el.ui.style.left = Math.max(8, Math.round((window.innerWidth - el.ui.offsetWidth) / 2)) + 'px';
          el.ui.style.top = Math.max(8, window.innerHeight - el.ui.offsetHeight - 150) + 'px';
        }
      }
      var dragState = null;
      el.ui.addEventListener('pointerdown', function (e) {
        if (e.target && e.target.closest && e.target.closest('button,input,select,textarea,.med-ctrl,.med-stage')) return;
        /* 只有从顶部条（含时间/关闭）才开始拖，避免调滑块时整块乱飘 */
        if (!(e.target && e.target.closest && e.target.closest('.med-top'))) return;
        dragState = { sx: e.clientX, sy: e.clientY, ox: el.ui.offsetLeft, oy: el.ui.offsetTop, moved: false };
        try { el.ui.setPointerCapture(e.pointerId); } catch (err) {}
      });
      el.ui.addEventListener('pointermove', function (e) {
        if (!dragState) return;
        var dx = e.clientX - dragState.sx, dy = e.clientY - dragState.sy;
        if (Math.abs(dx) + Math.abs(dy) > 4) dragState.moved = true;
        if (!dragState.moved) return;
        var w = el.ui.offsetWidth, h = el.ui.offsetHeight;
        var x = Math.max(8, Math.min(window.innerWidth - w - 8, dragState.ox + dx));
        var y = Math.max(8, Math.min(window.innerHeight - h - 8, dragState.oy + dy));
        el.ui.style.left = x + 'px'; el.ui.style.top = y + 'px';
      });
      el.ui.addEventListener('pointercancel', function () { dragState = null; });
      el.ui.addEventListener('lostpointercapture', function () { dragState = null; });
      el.ui.addEventListener('pointerup', function () {
        if (dragState && dragState.moved) {
          try { localStorage.setItem('cz_med_pos', JSON.stringify({ x: parseInt(el.ui.style.left, 10), y: parseInt(el.ui.style.top, 10) })); } catch (e) {}
        }
        dragState = null;
      });
      $('medBtn').addEventListener('click', function () {
        on = true; state.medOn = true;
        document.body.classList.add('med-active');
        el.ui.hidden = false;
        el.panel.hidden = true;
        timeEl.textContent = mmss(cfg.mins * 60);
        orb.style.display = 'none'; txt.style.display = 'none';
        placePanel();
        if (!rafId) rafId = requestAnimationFrame(frame);
      });
      $('medClose').addEventListener('click', stop);
      el.play.addEventListener('click', function () {
        if (!started) { start(); return; }
        paused = !paused;
        el.play.textContent = paused ? '▶ 继续' : '⏸ 暂停';
        /* 暂停时把背景音压下去，继续时恢复 */
        if (nodes) {
          try {
            var c = Audio.ctx(), now = c.currentTime;
            nodes.gain.gain.cancelScheduledValues(now);
            nodes.gain.gain.setTargetAtTime(paused ? 0.0001 : 0.3, now, paused ? 0.2 : 1.0);
          } catch (e) {}
        }
        if (txt) txt.textContent = paused ? '已暂停' : '';
        if (!paused) setPhase(phase);
        lastNow = 0;
      });
      el.set.addEventListener('click', togglePanel);
      if (el.stop) el.stop.addEventListener('click', function () {
        if (started) {
          var done = Math.max(0, Math.round((cfg.mins * 60 - remaining) / 60));
          if (done > 0) logSession(done);
          toast('🧘 本次 ' + done + ' 分钟 · 今日累计 ' + todayMins() + ' 分钟', 3000);
        }
        stop();
      });
      if (el.quick) {
        Array.prototype.forEach.call(el.quick.children, function (b) {
          b.addEventListener('click', function () {
            cfg.mins = parseInt(b.getAttribute('data-min'), 10) || 5;
            saveCfg();
            syncQuick();
            if (timeEl) timeEl.textContent = mmss(cfg.mins * 60);
          });
        });
      }
      function syncQuick() {
        if (!el.quick) return;
        Array.prototype.forEach.call(el.quick.children, function (b) {
          b.classList.toggle('on', parseInt(b.getAttribute('data-min'), 10) === cfg.mins);
        });
      }
      syncQuick();
      if (el.sub) el.sub.textContent = (PATS[cfg.pattern] || PATS['46']).name;
      if (timeEl) timeEl.textContent = mmss(cfg.mins * 60);
      window.__medSyncQuick = syncQuick;
    }
    return { init: init, get on() { return on; } };
  })();
  Med.init();

  setFreq(432);
  /* 支持 ?f=345 / ?f=∞ / ?f=0 指定初始频率 */
  (function () {
    var raw = (location.search.match(/[?&]f=([^&]+)/) || [])[1];
    if (!raw) return;
    var q = raw;
    try { q = decodeURIComponent(raw); } catch (e) {}
    var v;
    if (q === '∞' || q === 'inf' || q === 'Infinity') v = 1000000;
    else v = parseFloat(q);
    if (!isNaN(v)) setFreq(v);
  })();
  state.transMix = 0;
  requestAnimationFrame(frame);

  /* 首次触摸解锁音频（iOS Safari 需要手势内 resume） */
  window.addEventListener('pointerdown', function unlock() {
    try { Audio.ensure(); } catch (e) {}
    window.removeEventListener('pointerdown', unlock);
  }, { once: true });
  window.addEventListener('touchstart', function unlockTouch() {
    try { Audio.ensure(); } catch (e) {}
    window.removeEventListener('touchstart', unlockTouch);
  }, { once: true, passive: true });
})();

  /* 启动遮罩：加载完隐藏；超时给出可操作提示 */
  (function () {
    var boot = document.getElementById('boot');
    if (!boot) return;
    var hint = document.getElementById('bootHint');
    var t0 = Date.now();
    var timer = setInterval(function () {
      if (window.__cz && window.__cz.audio) {
        clearInterval(timer);
        boot.classList.add('hide');
        setTimeout(function () { try { boot.remove(); } catch (e) {} }, 500);
        return;
      }
      if (Date.now() - t0 > 12000) {
        clearInterval(timer);
        if (hint) hint.textContent = '加载超过 12 秒：可能是网络慢或缓存旧版本。可下拉刷新；或直接用手机里的本地文件打开。';
      }
    }, 250);
  })();

