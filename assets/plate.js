// Particle version of the logo plate. The dots follow the page while scrolling:
// logo in the hero -> device in the repairs list -> small dot -> pin on the map.
(() => {
  const root = document.documentElement;
  const hero = document.querySelector('.hero');
  const heroCopy = document.querySelector('.hero-copy');
  const heroAddress = document.querySelector('.hero-address');
  const plateSlot = document.querySelector('.plate-slot');
  const handle = document.querySelector('.plate-handle');
  const masthead = document.querySelector('.masthead');
  const repairs = document.querySelector('.repairs');
  const grid = document.querySelector('.repair-grid');
  const visual = document.querySelector('.repair-visual');
  const rail = document.querySelector('.repair-sticky');
  const deviceSlot = document.querySelector('.device-slot');
  const caption = document.querySelector('.device-caption');
  const request = document.querySelector('.request');
  const map = document.querySelector('.map-viewport');
  const marker = document.querySelector('.map-location');
  const footer = document.querySelector('.footer');
  const rows = [...document.querySelectorAll('[data-device]')];
  const names = rows.map(row => row.dataset.device);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia('(max-width: 690px)');
  const touch = matchMedia('(pointer: coarse)');

  const canvas = document.createElement('canvas');
  canvas.className = 'plate-canvas';

  // pre-rendered picture for when WebGL is missing or too slow
  function usePoster() {
    if (reduce.matches || root.classList.contains('poster-plate')) return;
    const image = new Image(700, 700);
    image.className = 'plate-poster';
    image.alt = '';
    image.src = 'assets/plate-poster.webp';
    image.decode().then(() => {
      plateSlot.append(image);
      root.classList.add('poster-plate');
    }).catch(() => {});
  }

  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, failIfMajorPerformanceCaveat: true });
  if (!gl) {
    usePoster();
    return;
  }
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = gl.getParameter(debugInfo ? debugInfo.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  const edge = document.querySelector('#brand-plate [data-edge]');
  if (/swiftshader|llvmpipe|software/i.test(gpu) || navigator.deviceMemory <= 2 || !edge.getTotalLength()) {
    usePoster();
    return;
  }

  const mobile = narrow.matches || touch.matches;
  const fastGpu = !mobile && /nvidia|geforce|radeon rx|apple m\d|intel arc/i.test(gpu);
  const particleCount = mobile ? 4200 : fastGpu ? 10800 : 6500;
  const maxDpr = mobile ? 1.5 : fastGpu ? 1.75 : 1.25;
  const colors = {
    blue: [13, 101, 145],
    brand: [16, 114, 159],
    navy: [46, 58, 99],
    copper: [173, 82, 39],
    lightCopper: [237, 175, 114],
    white: [255, 255, 255],
    circuit: [21, 88, 117],
  };
  const PREVIEW_MS = 400;

  const clamp = (x, min = 0, max = 1) => Math.min(max, Math.max(min, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => {
    const t = clamp((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  // exponential easing that doesn't depend on the frame rate
  const damp = (a, b, speed, dt) => b + (a - b) * Math.exp(-speed * dt);
  const idle = (fn, timeout) => window.requestIdleCallback ? requestIdleCallback(fn, { timeout }) : setTimeout(fn, 80);
  const noClip = [-4096, -4096, -4096, -4096];

  // Every dot has two states, a* (shape we come from) and b* (shape we go to).
  // pad: x, y, z, size; ink: rgba; meta: tap point x/y, exit or outline position, lane
  // modes: 1 logo intro, 2 logo -> device along the copper traces, 3 device -> device,
  // 4 last device -> small dot, 5 dot -> map pin
  const vertexSource = `#version 300 es
    in vec4 aPad;
    in vec4 aInk;
    in vec4 aMeta;
    in vec4 bPad;
    in vec4 bInk;
    in vec4 bMeta;
    uniform vec2 uView;
    uniform vec4 uOriginA; // x, y, scale, pitch
    uniform vec4 uOriginB;
    uniform vec2 uAnglesA; // yaw, roll
    uniform vec2 uAnglesB;
    uniform vec4 uScene; // progress, opacity, mode, light from the phone scroll
    uniform vec4 uPointer; // x, y, strength, push
    uniform vec4 uTrail;
    uniform vec4 uSizes; // size A, size B, pointer radius, dpr
    uniform vec4 uRoute; // bus x, lane gap, spread
    out vec4 vInk;
    out vec2 vPosition;
    out float vLamp;
    out float vGlint;
    out float vTrace;
    out vec2 vLightSide;

    float hash(float x) {
      return fract(sin(x * 12.9898 + 31.743) * 43758.5453);
    }

    vec3 projectPad(vec3 p, vec4 pose, vec2 angles) {
      float cy = cos(angles.x), sy = sin(angles.x);
      float cp = cos(pose.w), sp = sin(pose.w);
      float cr = cos(angles.y), sr = sin(angles.y);
      p = vec3(cy * p.x + sy * p.z, p.y, cy * p.z - sy * p.x);
      p = vec3(p.x, cp * p.y - sp * p.z, sp * p.y + cp * p.z);
      p.xy = vec2(cr * p.x - sr * p.y, sr * p.x + cr * p.y);
      float perspective = 1. / (1. - .36 * p.z);
      return vec3(pose.xy + p.xy * pose.z * perspective, p.z);
    }

    // where the traces leave the board, same list as exits in sampleBoard()
    vec2 boardExit(float group) {
      if (group < .5) return vec2(-.095, -.47);
      if (group < 1.5) return vec2(.038, -.47);
      if (group < 2.5) return vec2(.47, .002);
      if (group < 3.5) return vec2(.124, .47);
      return vec2(-.098, .47);
    }

    // path along the board trace, then down the vertical "bus" to the target
    vec2 traceRoute(vec2 from, vec2 tap, vec2 through, vec2 to, float t, float seed, float mode) {
      float lane = floor(seed * 3.) - 1.;
      float bus = uRoute.x + lane * uRoute.y;
      float signY = to.y > through.y ? 1. : -1.;
      float signX = bus > through.x ? 1. : -1.;
      float spread = (hash(seed + 13.8) - .5) * uRoute.z;
      float offsets = lane * uRoute.y * .92;
      float toX = mode == 2. ? uOriginB.x + uOriginB.z * .53 : uOriginB.x + uOriginB.z * .14;
      float toY = (mode == 5. ? uOriginB.y - uOriginB.z * .52 : uOriginB.y) + offsets;
      float bend = min(16., abs(toY - through.y) * .21);
      float funnel = clamp((t - .77) / .23, 0., 1.);
      if (funnel > 0.) {
        vec2 port = vec2(toX, toY);
        vec2 via = mix(port, to, .46) + vec2(0., (hash(seed + .8) - .5) * 13.);
        vec2 first = mix(port, via, funnel);
        return mix(first, mix(via, to, funnel), funnel);
      }
      vec2 p[8] = vec2[8](
        from, tap, through,
        vec2(bus - signX * bend, through.y + spread),
        vec2(bus, through.y + spread + signY * bend),
        vec2(bus, toY - signY * bend),
        vec2(bus - bend, toY),
        vec2(toX, toY)
      );
      float lengths[7];
      float total = 0.;
      for (int i = 0; i < 7; i++) {
        lengths[i] = length(p[i + 1] - p[i]);
        total += lengths[i];
      }
      float remaining = total * (t / .77);
      for (int i = 0; i < 7; i++) {
        if (remaining <= lengths[i] || i == 6) {
          vec2 segment = p[i + 1] - p[i];
          vec2 normal = vec2(-segment.y, segment.x) / max(lengths[i], 1.);
          return mix(p[i], p[i + 1], clamp(remaining / max(lengths[i], .001), 0., 1.))
            + normal * (hash(seed + 7.8) - .5) * 2.8 * sin(3.14159 * t);
        }
        remaining -= lengths[i];
      }
      return to;
    }

    vec3 forceAt(vec2 p, vec2 at, float radius) {
      vec2 delta = p - at;
      float dist = length(delta);
      vec2 dir = delta / max(dist, 1.5);
      float k = 1. - clamp(dist / radius, 0., 1.);
      return vec3((dir + .17 * vec2(-dir.y, dir.x)) * k * k, k * k);
    }

    void main() {
      float seed = hash(float(gl_VertexID) + .7);
      float phase = uScene.x;
      float mode = uScene.z;
      float t = phase;
      vec3 pA = projectPad(aPad.xyz, uOriginA, uAnglesA);
      vec3 pB = projectPad(bPad.xyz, uOriginB, uAnglesB);
      vec3 p = mix(pA, pB, t);
      vec4 ink = mix(aInk, bInk, t);
      float pointSize = mix(aPad.w * uSizes.x, bPad.w * uSizes.y, t);
      vTrace = 0.;

      if (mode == 1.) {
        float delay = length(aPad.xy - aMeta.xy) * .36 + seed * .12;
        t = 1. - pow(1. - clamp((phase - delay) / .74, 0., 1.), 3.);
        vec3 spawn = projectPad(vec3(aMeta.xy, .03), uOriginA, uAnglesA);
        p = mix(spawn, pA, t);
        ink = aInk;
        ink.a *= smoothstep(delay * .5, delay * .5 + .2, phase) * mix(.42, 1., t);
        ink.rgb = mix(ink.rgb, vec3(.81, .44, .23), (1. - t) * .6);
        pointSize = aPad.w * uSizes.x;
        vTrace = step(1.7, aMeta.w) * (1. - step(2.3, aMeta.w)); // lane 2 = copper traces
      } else if (mode == 2. || mode == 4. || mode == 5.) {
        vec2 from = pA.xy;
        bool leavesBoard = mode == 2.;
        vec2 exit = leavesBoard
          ? projectPad(vec3(boardExit(aMeta.z), .03), uOriginA, uAnglesA).xy
          : from + vec2(mode == 4. ? 20. : 10., mode == 4. ? -3. : 12.);
        float delay = seed * .36;
        if (leavesBoard) delay = mix(seed, clamp(length(aPad.xy - boardExit(aMeta.z)), 0., 1.), .35) * .36;
        t = smoothstep(0., 1., clamp((phase - delay) / .64, 0., 1.));
        vec2 tap = leavesBoard
          ? projectPad(vec3(aMeta.xy, .032), uOriginA, uAnglesA).xy
          : mix(from, exit, .55);
        p = vec3(traceRoute(from, tap, exit, pB.xy, t, seed, mode), mix(pA.z, pB.z, t));
        float enRoute = smoothstep(0., .14, t) * (1. - smoothstep(.82, .99, t));
        ink = mix(aInk, bInk, t);
        vec3 copper = mix(vec3(.58, .25, .12), vec3(.82, .45, .24), seed);
        ink = mix(ink, vec4(copper, .74 + seed * .24), enRoute);
        pointSize = mix(aPad.w * uSizes.x, bPad.w * uSizes.y, t);
        pointSize = mix(pointSize, 1.3 + seed * 1.44, enRoute);
        ink.a *= 1. - (smoothstep(.76, .84, t) - smoothstep(.88, .97, t)) * .57;
      } else if (mode == 3. && aMeta.w == 1.) {
        // detail lines fade out and in instead of morphing (same timing as snapshot() in JS)
        if (t < .5) {
          p = pA;
          ink = aInk;
          ink.a *= 1. - smoothstep(.02 + aMeta.z * .12, .21 + aMeta.z * .19, t);
          pointSize = aPad.w * uSizes.x;
        } else {
          p = pB;
          ink = bInk;
          ink.a *= smoothstep(.5 + bMeta.z * .35, .59 + bMeta.z * .4, t);
          pointSize = bPad.w * uSizes.y;
        }
      }

      vLamp = 0.;
      vGlint = 0.;
      vLightSide = vec2(-.22, -.22);
      if (uPointer.z > .003 || uScene.w > .003) {
        vec3 local = forceAt(p.xy, uPointer.xy, uSizes.z);
        vec3 wake = forceAt(p.xy, uTrail.xy, uSizes.z * .75) * uTrail.z;
        vec2 shift = (local.xy + wake.xy * .16) * uPointer.w * (.61 + .37 * seed);
        float lift = local.z * (.7 + .3 * seed) * uPointer.z;
        p.xy += shift * uPointer.z + vec2(.9, -2.2) * lift;
        p.z += lift * .09;
        vLamp = max(lift, wake.z * .22 * uPointer.z);
        vec2 q = p.xy - uOriginA.xy;
        vec2 cursor = (uPointer.xy - uOriginA.xy) / max(uOriginA.z, 1.);
        vec2 light = vec2(.79, .62);
        float position = clamp(dot(cursor, light), -.62, .62) * .51 + (uAnglesA.x + uOriginA.w) * .31;
        position = mix(position, -.29 + uScene.w * .69, min(1., uScene.w * 2.));
        float specular = (dot(q, light) / max(uOriginA.z, 1.) - position) * 7.6;
        vGlint = exp(-specular * specular) * max(uPointer.z, uScene.w * .64);
        vec2 toward = uPointer.xy - p.xy;
        vLightSide = clamp(toward / max(length(toward), 8.) * .28, vec2(-.28), vec2(.28));
      }

      if (mode == 1.) ink.a *= 1. + vLamp * vTrace * .44;
      vInk = vec4(ink.rgb, ink.a * uScene.y);
      vPosition = p.xy;
      gl_Position = vec4(p.x / uView.x * 2. - 1., 1. - p.y / uView.y * 2., 0., 1.);
      gl_PointSize = max(1., uSizes.w * pointSize * (1. + p.z * .17 + vLamp * .24));
    }
  `;

  const fragmentSource = `#version 300 es
    precision highp float;
    in vec4 vInk;
    in vec2 vPosition;
    in float vLamp;
    in float vGlint;
    in float vTrace;
    in vec2 vLightSide;
    uniform vec4 uClipA;
    uniform vec4 uClipB;
    uniform vec4 uBusClip;
    out vec4 pixel;

    float edge(vec4 r, vec2 p) {
      vec2 d = min(p - r.xy, r.zw - p);
      return min(d.x, d.y);
    }

    void main() {
      float visible = max(smoothstep(0., 12., edge(uClipA, vPosition)), smoothstep(0., 8., edge(uClipB, vPosition)));
      visible = max(visible, smoothstep(0., 4., edge(uBusClip, vPosition)));
      if (visible < .004 || vInk.a < .006) discard;
      vec2 pos = (gl_PointCoord - .5) * 2.;
      float rim = length(pos);
      float body = 1. - smoothstep(.63, .99, rim);
      if (body < .01) discard;
      float highlight = max(0., .39 - length(pos - vLightSide));
      vec3 color = vInk.rgb * (.99 + highlight * .16);
      color = mix(color, vec3(.68, .86, .91), vGlint * .17 + vLamp * .16);
      color = mix(color, vec3(1., .69, .34), vLamp * vTrace * .54);
      color += highlight * (.08 + vLamp * .19);
      pixel = vec4(color, min(1., vInk.a) * body * visible);
    }
  `;

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  }

  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    usePoster();
    return;
  }
  gl.useProgram(program);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);
  const uniforms = {};
  for (const name of ['View', 'OriginA', 'OriginB', 'AnglesA', 'AnglesB', 'Scene', 'Pointer', 'Trail', 'Sizes', 'Route', 'ClipA', 'ClipB', 'BusClip']) {
    uniforms[name] = gl.getUniformLocation(program, 'u' + name);
  }
  const attributes = ['aPad', 'aInk', 'aMeta', 'bPad', 'bInk', 'bMeta'].map(name => gl.getAttribLocation(program, name));
  gl.bindVertexArray(gl.createVertexArray());

  // seeded random (xorshift), so the dots land in the same places on every load
  function random(seed) {
    let state = seed >>> 0;
    return () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 4294967296;
    };
  }

  // points along SVG shapes, in -0.5..0.5 coordinates
  function outline(elements) {
    const points = [];
    for (const el of elements) {
      const length = el.getTotalLength();
      const count = Math.max(2, Math.ceil(length * 2.6));
      const cool = el.dataset.tone === 'blue';
      for (let i = 0; i < count; i++) {
        const { x, y } = el.getPointAtLength(length * i / count);
        points.push([x / 100 - .5, y / 100 - .5, cool]);
      }
    }
    return points;
  }

  const stride = 12; // floats per dot: pad, ink, meta
  function store(data, i, x, y, z, size, rgb, opacity, shade = 1, mx = 0, my = 0, rank = 0, lane = 0) {
    const n = i * stride;
    data[n] = x;
    data[n + 1] = y;
    data[n + 2] = z;
    data[n + 3] = size;
    data[n + 4] = rgb[0] * shade / 255;
    data[n + 5] = rgb[1] * shade / 255;
    data[n + 6] = rgb[2] * shade / 255;
    data[n + 7] = opacity;
    data[n + 8] = mx;
    data[n + 9] = my;
    data[n + 10] = rank;
    data[n + 11] = lane;
  }

  function sampleBoard(data) {
    const rnd = random(38143);
    const logo = document.getElementById('brand-plate');
    const border = outline([edge]);
    const traces = outline(logo.querySelectorAll('[data-trace] path, [data-trace] circle'));
    const ctx = document.createElement('canvas').getContext('2d');
    const letters = new Path2D();
    for (const path of logo.querySelectorAll('[data-letter]')) letters.addPath(new Path2D(path.getAttribute('d')));
    const exits = [[-.095, -.47], [.038, -.47], [.47, .002], [.124, .47], [-.098, .47]];
    const nearest = (points, x, y) => {
      let best = Infinity;
      let index = 0;
      points.forEach(([px, py], n) => {
        const d = (px - x) ** 2 + (py - y) ** 2;
        if (d < best) {
          best = d;
          index = n;
        }
      });
      return index;
    };
    const taps = traces.filter((_, n) => n % 19 === 0).concat(exits);
    function pad(i, x, y, z, size, color, alpha, shade, lane) {
      const [tx, ty] = taps[nearest(taps, x, y)];
      store(data, i, x, y, z, size, color, alpha, shade, tx, ty, nearest(exits, x, y), lane);
    }

    const edges = Math.round(particleCount * .14);
    const face = Math.round(particleCount * .78);
    const dotSize = mobile ? 5.8 : fastGpu ? 6.9 : 8.7;
    let i = 0;

    // orange rim, some dots in front and some behind the board
    for (; i < edges; i++) {
      const [x, y] = border[Math.floor(rnd() * border.length)];
      const front = rnd() > .5;
      pad(i, x + (rnd() - .5) * .012, y + (rnd() - .5) * .012, front ? rnd() * .03 : -.04 - rnd() * .1,
        dotSize * (.45 + rnd() * .25), front ? colors.lightCopper : colors.navy, .7 + rnd() * .3, .92 + rnd() * .12, front ? 2 : 0);
    }

    // blue face on a jittered grid, white where the letters are
    const cells = Math.ceil(Math.sqrt(face / .98)); // a few cells fall outside the rounded corners
    const points = [];
    for (let j = 0; j < cells * cells; j++) {
      const x = ((j % cells + .5 + (rnd() - .5) * .2) / cells - .5) * .94;
      const y = ((Math.floor(j / cells) + .5 + (rnd() - .5) * .2) / cells - .5) * .94;
      if (Math.hypot(Math.max(0, Math.abs(x) - .33), Math.max(0, Math.abs(y) - .33)) <= .14) points.push([x, y]);
    }
    for (; i < edges + face && points.length; i++) {
      const k = Math.floor(rnd() * points.length);
      const [x, y] = points[k];
      points[k] = points.at(-1);
      points.pop();
      const letter = ctx.isPointInPath(letters, (x + .5) * 100, (y + .5) * 100);
      const via = rnd() < .05;
      const size = dotSize * (letter ? 1 : via ? .67 : .94 + rnd() * .12);
      const shade = letter ? 1 : .91 - y * .12 + rnd() * .14;
      pad(i, x, y, .012 + rnd() * .01, size, letter ? colors.white : colors.blue, .96 + rnd() * .04, shade, letter ? 3 : 0);
    }

    // the rest go on the copper traces
    const start = i;
    for (; i < particleCount; i++) {
      const [x, y] = traces[Math.floor((i - start) / (particleCount - start) * traces.length)];
      pad(i, x + (rnd() - .5) * .005, y + (rnd() - .5) * .005, .018 + rnd() * .012,
        dotSize * (.44 + rnd() * .4), rnd() < .83 ? colors.lightCopper : colors.copper, .98, .92 + rnd() * .16, 2);
    }
  }

  const hullCount = Math.round(particleCount * .68);
  function sampleDevice(data, name) {
    const rnd = random(26351);
    const shape = document.getElementById('shape-' + name);
    const hull = outline([shape.querySelector('[data-hull]')]);
    const details = outline(shape.querySelectorAll('[data-detail]'));
    for (let i = 0; i < particleCount; i++) {
      const detail = i >= hullCount;
      const points = detail ? details : hull;
      const u = detail ? (i - hullCount + .5) / (particleCount - hullCount) : (i + .5) / hullCount;
      const k = clamp(Math.floor((u + (rnd() - .5) * .002) * points.length), 0, points.length - 1);
      const [x, y, cool] = points[k];
      const rear = rnd() < .15;
      const depth = rear ? -.03 - rnd() * .045 : .02 + rnd() * .025;
      const spread = rear ? .01 : .006;
      const color = rear ? colors.navy : detail && !cool ? colors.copper : colors.circuit;
      store(data, i, x + (rnd() - .5) * spread, y + (rnd() - .5) * spread, depth,
        2.3 * (.5 + rnd() * .55), color, rear ? .5 : .6 + rnd() * .25, .85 + rnd() * .2, 0, 0, u, detail ? 1 : 0);
    }
  }

  // ring of dots that the last device collapses into
  function sampleTerminal(data) {
    const rnd = random(2207);
    for (let i = 0; i < particleCount; i++) {
      const angle = rnd() * Math.PI * 2;
      const radius = .23 + rnd() * .2;
      store(data, i, Math.cos(angle) * radius, Math.sin(angle) * radius, 0,
        .8 + rnd() * 1.2, colors.copper, .35 + rnd() * .5, .85 + rnd() * .3);
    }
  }

  function samplePin(data) {
    const rnd = random(10907);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.lineWidth = 1.5;
    const path = new Path2D(document.querySelector('[data-pin-body]').getAttribute('d'));
    for (let i = 0; i < particleCount;) {
      const x = rnd() * 28;
      const y = rnd() * 36;
      const stroke = ctx.isPointInStroke(path, x, y);
      if (!stroke && !ctx.isPointInPath(path, x, y)) continue;
      const dot = Math.hypot(x - 14, y - 13.5) < 4.3;
      store(data, i++, (x - 14) / 36, (y - 35) / 36, 0, 1.35 + rnd() * 1.5,
        stroke || dot ? colors.white : colors.brand, .86 + rnd() * .14);
    }
  }

  const buffers = new Map();
  function upload(name, data) {
    const buffer = buffers.get(name)?.buffer ?? gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, name.startsWith('preview') ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    buffers.set(name, { buffer, data });
    return buffer;
  }

  function shapeBuffer(name) {
    if (buffers.has(name)) return buffers.get(name).buffer;
    const data = new Float32Array(particleCount * stride);
    if (name === 'board') sampleBoard(data);
    else if (name === 'terminal') sampleTerminal(data);
    else if (name === 'pin') samplePin(data);
    else sampleDevice(data, name);
    return upload(name, data);
  }

  const bound = ['', ''];
  function bindShape(slot, name) {
    if (bound[slot] === name) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, shapeBuffer(name));
    for (let i = 0; i < 3; i++) {
      const location = attributes[slot * 3 + i];
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 4, gl.FLOAT, false, stride * 4, i * 16);
    }
    bound[slot] = name;
  }

  // build the other shapes in idle time so the first scroll doesn't stutter
  const toPrepare = [...names, 'terminal', 'pin'];
  function prepare() {
    if (!enabled || !toPrepare.length) return;
    shapeBuffer(toPrepare.shift());
    idle(prepare, 1200);
  }

  // Bakes a half-finished device morph into its own buffer,
  // so a hover/click preview can start from what is on screen right now.
  function snapshot(pair, key = 'preview') {
    if (!pair || pair.t <= 0) return pair?.a ?? names[0];
    if (pair.t >= 1) return pair.b;
    shapeBuffer(pair.a);
    shapeBuffer(pair.b);
    const a = buffers.get(pair.a).data;
    const b = buffers.get(pair.b).data;
    const copy = new Float32Array(a.length);
    for (let i = 0; i < a.length; i += stride) {
      if (a[i + 11] === 1) {
        const source = pair.t < .5 ? a : b;
        const rank = source[i + 10];
        const opacity = pair.t < .5
          ? 1 - smooth(.02 + rank * .12, .21 + rank * .19, pair.t)
          : smooth(.5 + rank * .35, .59 + rank * .4, pair.t);
        copy.set(source.subarray(i, i + stride), i);
        copy[i + 7] *= opacity;
      } else {
        for (let j = 0; j < stride; j++) copy[i + j] = mix(a[i + j], b[i + j], pair.t);
      }
    }
    upload(key, copy);
    return key;
  }

  let view = { w: 1, h: 1, dpr: 1 };
  let layout;
  let scrollTop = scrollY;
  let smoothY = scrollTop; // eased scroll position the animation follows
  let lastTick = 0;
  let frame = 0;
  let measureFrame = 0;
  let lastScroll = -1000;
  let onScreen = true;
  let enabled = false;
  let contextLost = false;
  let painted = false;
  let mapOpen = !!map.querySelector('iframe');
  let activeRow = -1;
  let hoverZone = '';
  let pointerX = 0;
  let pointerY = 0;
  let lamp = 0; // pointer "light" on the dots, 0..1
  let lampX = 0;
  let lampY = 0;
  let trailX = 0;
  let trailY = 0;
  let yawLook = 0;
  let pitchLook = 0;
  let yawDrag = 0;
  let pitchDrag = 0;
  let yawVelocity = 0;
  let pitchVelocity = 0;
  let yawAim = 0;
  let pitchAim = 0;
  let grip = null;
  let tapUntil = 0;
  let introStart = 0;
  let introPlayed = false;
  let preview = null;
  let lastDevice = null;
  let guideSize = 0;
  const styleCache = new Map();

  function setStyle(el, property, value) {
    const text = value.toFixed(3);
    if (styleCache.get(property) === text) return;
    styleCache.set(property, text);
    el.style.setProperty(property, text);
  }

  function pageRect(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height };
  }

  function measure() {
    measureFrame = 0;
    if (!enabled) return;
    const w = innerWidth;
    const h = innerHeight;
    const dpr = Math.min(devicePixelRatio, maxDpr, Math.sqrt(3200000 / (w * h))); // max ~3.2 Mpx
    view = { w, h, dpr };
    const width = Math.round(w * dpr);
    const height = Math.round(h * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }

    const g = pageRect(grid);
    const r = pageRect(rail);
    const pad = pageRect(deviceSlot);
    const plate = pageRect(plateSlot);
    const board = pageRect(hero);
    const copy = pageRect(heroCopy);
    const address = pageRect(heroAddress);
    const mapRect = pageRect(map);
    const lane = pageRect(visual);
    const isNarrow = narrow.matches;
    const header = isNarrow ? 0 : masthead.offsetHeight;
    // same reading line as pickDevice() in script.js
    const readingLine = isNarrow ? Math.min(h * .56, r.h + 225) : Math.max(r.h * .9, h * .31);
    // scroll positions where each row sits on the reading line
    const cues = rows.map(row => {
      const rect = pageRect(row);
      return rect.y + rect.h / 2 - readingLine;
    });
    const last = cues.at(-1);
    const start = board.h * .11;
    layout = {
      w, h, header, isNarrow, plate, board, address, cues, mapRect, start,
      arrival: Math.max(start + h * .3, cues[0] - h * .15),
      dockStart: last + 76,
      dockEnd: Math.min(pageRect(request).y - h * .44, last + (isNarrow ? 230 : 275)),
      pinEntry: mapRect.y - h * .84,
      pinEnd: Math.min(mapRect.y + mapRect.h / 2 - h * .58, pageRect(footer).y - h + 12),
      left: isNarrow ? 0 : Math.min(pad.x - 12, copy.x + copy.w + 18),
      bus: isNarrow ? w - 12 : Math.min(w - 22, plate.x + plate.w + 16),
      rail: { top: g.y, bottom: isNarrow ? g.y + g.h : lane.y + lane.h, height: r.h, fixed: header + (isNarrow ? 0 : 24) },
      slot: { x: pad.x + pad.w / 2, dy: pad.y - r.y, h: pad.h, w: pad.w },
    };
    invalidate();
  }

  function queueMeasure() {
    if (!measureFrame && enabled && !document.hidden) measureFrame = requestAnimationFrame(measure);
  }

  // tells script.js which row to highlight
  function setActiveRow(index) {
    if (index === activeRow) return;
    activeRow = index;
    document.dispatchEvent(new CustomEvent('repair-focus', { detail: index }));
  }

  const pose = (x, y, scale, pitch = 0, yaw = 0, roll = 0, size = 1) => ({ x, y, scale, pitch, yaw, roll, size });

  // top of the sticky preview on screen at scroll position s
  function railTop(s) {
    return Math.min(layout.rail.bottom - s - layout.rail.height, Math.max(layout.rail.top - s, layout.rail.fixed));
  }

  function devicePose() {
    const { slot, h, isNarrow } = layout;
    const top = railTop(scrollTop) + slot.dy;
    const clipTop = Math.max(layout.header + (isNarrow ? 0 : 9), top);
    const available = clamp(top + slot.h - clipTop, 0, slot.h);
    const size = Math.min(available * (isNarrow ? .96 : .89), slot.w * .87, h * .58);
    return pose(slot.x, clipTop + available * .49, size, .045, -.079, -.053, clamp(size / 284, .89, 1.08));
  }

  function deviceAt(s) {
    const { cues } = layout;
    const index = Math.max(0, cues.findLastIndex(cue => s >= cue));
    const next = Math.min(cues.length - 1, index + 1);
    const gap = cues[next] - cues[index];
    const t = index === next ? 0 : smooth(cues[index] + gap * .2, cues[index] + gap * .65, s);
    return { a: names[index], b: names[next], t, index: t > .5 ? next : index };
  }

  function shownDevice(s, time) {
    const base = deviceAt(s);
    if (!preview) return base;
    const progress = smooth(0, PREVIEW_MS, time - preview.start);
    if (preview.index < 0 && progress >= 1) {
      preview = null;
      return base;
    }
    return { a: preview.from, b: preview.to, t: progress, index: preview.index >= 0 ? preview.index : base.index };
  }

  // What to draw at scroll position s. Returns null when nothing is visible.
  function scene(s, time, intro) {
    const { w, h, isNarrow, plate, board, left, header, address, arrival, dockStart, dockEnd, slot, mapRect } = layout;
    const stage = devicePose();
    const top = railTop(scrollTop);
    const deviceClip = [isNarrow ? 0 : left - 10, Math.max(header, top - 5), w + 4, top + slot.dy + slot.h - 4];
    const heroClip = isNarrow
      ? [0, Math.max(0, plate.y - scrollTop - 18), w + 4, address.y - scrollTop + 9]
      : [left - 10, header, w + 6, h + 8];
    const busClip = [layout.bus - (isNarrow ? 9 : 21), header, w + 6, h + 8];

    // hero: the logo, or the logo flying to the first device
    if (s < arrival || (preview?.index >= 0 && scrollTop < arrival)) {
      const travel = smooth(layout.start, arrival, s);
      const forced = preview?.index >= 0 ? smooth(0, PREVIEW_MS, time - preview.start) : 0;
      const p = Math.max(travel, forced);
      const target = preview?.index >= 0 ? preview.index : 0;
      const compact = smooth(board.h * .06, board.h * .49, s);
      const phoneRoll = isNarrow ? smooth(0, board.h * .23, s) : 0;
      const gain = 1 - smooth(.04, .48, p);
      const boardScale = plate.w * .8;
      const size = boardScale * (1 - .36 * compact);
      const rising = plate.y + plate.h / 2 - scrollTop * (isNarrow ? .88 : .68) + clamp(scrollTop - s, -24, 24);
      const A = pose(plate.x + plate.w / 2 + compact * (isNarrow ? 14 : 28),
        isNarrow ? rising : Math.max(header + size * .48 + 10, rising),
        size, .18 - compact * .74 + (pitchLook + pitchDrag) * gain,
        -.27 + phoneRoll * .34 + compact * .19 + (yawLook + yawDrag) * gain,
        -.145 + compact * .17, clamp(boardScale / 496, isNarrow ? .82 : .63, 1.12));
      setActiveRow(target);
      if (p < .001) {
        return { a: 'board', b: 'board', A, B: A, t: intro, mode: 1, alpha: 1, clip: heroClip, react: gain, light: phoneRoll };
      }
      return {
        a: 'board', b: names[target], A, B: stage, t: p, mode: 2, alpha: 1,
        guide: .4 * (1 - smooth(.67, .91, p)), caption: smooth(.61, .95, p),
        clip: heroClip, clip2: deviceClip, busClip, route: [layout.bus, isNarrow ? 2.5 : 6.2, isNarrow ? 12 : 31, 0],
      };
    }

    // repairs list: morph between devices
    if (s <= dockStart || (preview?.index >= 0 && top > -layout.rail.height * .66 && scrollTop < dockEnd + 24)) {
      const device = shownDevice(s, time);
      setActiveRow(device.index);
      lastDevice = device;
      return { ...device, A: stage, B: stage, mode: 3, alpha: 1, caption: 1, clip: deviceClip, react: hoverZone === 'device' ? .76 : 0 };
    }

    // after the list: shrink into a dot
    if (s < dockEnd) {
      const p = smooth(dockStart, dockEnd, s);
      setActiveRow(-1);
      const B = pose(stage.x + stage.scale * .46,
        clamp(stage.y + stage.scale * .3, Math.max(header + 16, top + 16), Math.max(header + 16, top + slot.h - 16)),
        28, 0, 0, 0, .82);
      return {
        a: 'drive', b: 'terminal', A: stage, B, t: p, mode: 4,
        clip: deviceClip, route: [B.x, 3, 12, 0], caption: 1 - smooth(.1, .62, p), alpha: 1 - smooth(.76, 1, p),
      };
    }

    // map: the dot drops in and becomes the pin
    if (s >= layout.pinEntry && s < layout.pinEnd && !mapOpen) {
      const pass = clamp((s - layout.pinEntry) / (layout.pinEnd - layout.pinEntry));
      const settle = smooth(.42, .83, pass);
      const mark = smooth(.85, .97, pass);
      const size = mix(isNarrow ? 100 : 132, 36, settle);
      const centerX = mapRect.x + mapRect.w / 2;
      const centerY = mapRect.y + mapRect.h / 2 - scrollTop;
      const leadX = centerX + Math.min(isNarrow ? mapRect.w * .24 : 156, mapRect.w * .27);
      const topY = mapRect.y - scrollTop;
      const pin = pose(centerX + (1 - settle) * 9, centerY - (1 - settle) * 6, size, 0, 0, 0, mix(.88, .56, settle));
      return {
        a: 'terminal', b: 'pin', A: pose(leadX, topY + 13, 17), B: pin, t: smooth(0, .73, pass), mode: 5,
        alpha: smooth(0, .12, pass) * (1 - mark), mark,
        clip: [mapRect.x - 1, Math.max(header, topY - 2), mapRect.x + mapRect.w + 1, topY + mapRect.h + 2],
        route: [leadX, isNarrow ? 4 : 6, 12, 0],
      };
    }
    return null;
  }

  function writePose(suffix, p) {
    gl.uniform4f(uniforms['Origin' + suffix], p.x, p.y, p.scale, p.pitch);
    gl.uniform2f(uniforms['Angles' + suffix], p.yaw, p.roll);
  }

  function render(s, time, intro) {
    const state = scene(s, time, intro);
    // the real map marker and the SVG plate fade in/out around the particles
    setStyle(marker, '--map-marker', s < layout.pinEnd && !mapOpen ? state?.mark ?? 0 : 1);
    setStyle(plateSlot, '--plate-svg', 1 - smooth(.4, .99, intro));
    const guide = state?.guide ?? (s < layout.arrival ? .4 : 0);
    setStyle(deviceSlot, '--device-guide', guide);
    if (guide > 0) {
      const size = Math.round(state?.mode === 2 ? state.B.scale : devicePose().scale);
      if (size !== guideSize) {
        deviceSlot.style.setProperty('--guide-size', size + 'px');
        guideSize = size;
      }
    }
    setStyle(caption, 'opacity', state?.caption ?? 0);

    if (!state || state.alpha < .005) {
      if (painted) gl.clear(gl.COLOR_BUFFER_BIT);
      painted = false;
      return;
    }
    painted = true;
    bindShape(0, state.a);
    bindShape(1, state.b);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(uniforms.View, view.w, view.h);
    writePose('A', state.A);
    writePose('B', state.B);
    gl.uniform4f(uniforms.Scene, state.t, state.alpha, state.mode, state.light ?? 0);
    const radius = state.mode === 3 ? (layout.isNarrow ? 62 : 97) : layout.isNarrow ? 67 : 114;
    gl.uniform4f(uniforms.Pointer, lampX, lampY, lamp * (state.react ?? 0), grip?.touch ? 0 : 12);
    gl.uniform4f(uniforms.Trail, trailX, trailY, Math.min(1, Math.hypot(lampX - trailX, lampY - trailY) / 20), 0);
    gl.uniform4f(uniforms.Sizes, state.A.size, state.B.size, radius, view.dpr);
    if (state.route) gl.uniform4fv(uniforms.Route, state.route);
    gl.uniform4fv(uniforms.ClipA, state.clip);
    gl.uniform4fv(uniforms.ClipB, state.clip2 ?? noClip);
    gl.uniform4fv(uniforms.BusClip, state.busClip ?? noClip);
    gl.drawArrays(gl.POINTS, 0, particleCount);
  }

  // drag tilt: follows the pointer while held, springs back after release
  function spring(dt, holding) {
    if (grip?.dragging || holding) {
      yawDrag = damp(yawDrag, yawAim, 23, dt);
      pitchDrag = damp(pitchDrag, pitchAim, 23, dt);
      yawVelocity = pitchVelocity = 0;
      return Math.abs(yawDrag - yawAim) + Math.abs(pitchDrag - pitchAim) > .002;
    }
    const steps = Math.ceil(dt / .014);
    const step = dt / steps;
    for (let i = 0; i < steps; i++) {
      yawVelocity += (-60 * yawDrag - 11 * yawVelocity) * step;
      pitchVelocity += (-60 * pitchDrag - 11 * pitchVelocity) * step;
      yawDrag += yawVelocity * step;
      pitchDrag += pitchVelocity * step;
    }
    if (Math.abs(yawDrag) + Math.abs(pitchDrag) + Math.abs(yawVelocity) + Math.abs(pitchVelocity) > .003) return true;
    yawDrag = pitchDrag = yawVelocity = pitchVelocity = 0;
    return false;
  }

  function tick(time) {
    frame = 0;
    if (!enabled || !layout || document.hidden) return;
    const dt = lastTick ? clamp((time - lastTick) / 1000, .001, .05) : 1 / 60;
    lastTick = time;
    smoothY = damp(smoothY, scrollTop, 6, dt);
    if (Math.abs(smoothY - scrollTop) < .45) smoothY = scrollTop;
    const intro = introStart ? clamp((time - introStart) / 1100) : 1;
    const tap = time < tapUntil;
    const tiltMoving = spring(dt, tap);
    const afterScroll = time - lastScroll > 100;

    // hover tilt of the logo in the hero
    const hoverHero = hoverZone === 'hero' && afterScroll && !grip?.dragging && !tap && scrollTop < layout.board.h * .24;
    const lampTarget = hoverHero || (hoverZone === 'device' && afterScroll) || grip?.touch && grip.dragging ? 1 : 0;
    const dx = pointerX - layout.plate.x - layout.plate.w / 2;
    const dy = pointerY - layout.plate.y + scrollTop - layout.plate.h / 2;
    const falloff = 1 - .66 * smooth(layout.w * .1, layout.w * .58, Math.hypot(dx, dy));
    const targetYaw = hoverHero ? clamp(dx / (layout.plate.w * .38), -1, 1) * .27 * falloff : 0;
    const targetPitch = hoverHero ? -clamp(dy / (layout.plate.h * .43), -1, 1) * .17 * falloff : 0;
    yawLook = damp(yawLook, targetYaw, 6, dt);
    pitchLook = damp(pitchLook, targetPitch, 6, dt);
    if (Math.abs(yawLook - targetYaw) < .001) yawLook = targetYaw;
    if (Math.abs(pitchLook - targetPitch) < .001) pitchLook = targetPitch;
    lamp = damp(lamp, lampTarget, lampTarget ? 17 : 23, dt);
    if (Math.abs(lamp - lampTarget) < .006) lamp = lampTarget;
    lampX = damp(lampX, pointerX, 22, dt);
    lampY = damp(lampY, pointerY, 22, dt);
    trailX = damp(trailX, lampX, 17, dt);
    trailY = damp(trailY, lampY, 17, dt);

    // in the list the animation may lag behind the scroll only a little
    const inList = scrollTop > layout.start && scrollTop < layout.dockEnd + 180;
    const catchUp = smooth(layout.start + layout.h * .12, layout.arrival, scrollTop);
    const lag = mix(layout.isNarrow ? 100 : 140, layout.isNarrow ? 30 : 50, catchUp);
    render(inList ? clamp(smoothY, scrollTop - lag, scrollTop + lag) : smoothY, time, intro);

    const pointerMoving = lamp > 0 && Math.abs(trailX - pointerX) + Math.abs(trailY - pointerY) > .4;
    const poseMoving = yawLook !== targetYaw || pitchLook !== targetPitch;
    const previewMoving = preview && time - preview.start < PREVIEW_MS + 50;
    if (onScreen && (smoothY !== scrollTop || intro < 1 || tiltMoving || tap || lamp !== lampTarget || pointerMoving ||
      poseMoving || previewMoving || (hoverZone && !afterScroll))) invalidate();
    else lastTick = 0;
  }

  function invalidate() {
    if (!frame && enabled && !document.hidden && (onScreen || painted)) frame = requestAnimationFrame(tick);
  }

  function onScroll() {
    const next = scrollY;
    if (Math.abs(next - scrollTop) > 1) {
      lastScroll = performance.now();
      if (next > 8) introStart = 0;
    }
    scrollTop = next;
    // after a big jump (anchor link) don't animate the whole way
    if (!onScreen || Math.abs(smoothY - scrollTop) > innerHeight * 1.6) smoothY = scrollTop;
    if (layout && enabled) handle.hidden = scrollTop > layout.board.h * .45;
    invalidate();
  }

  function trackPointer(event, zone) {
    if (!hoverZone || Math.hypot(event.clientX - lampX, event.clientY - lampY) > 200) {
      lampX = trailX = event.clientX;
      lampY = trailY = event.clientY;
    }
    pointerX = event.clientX;
    pointerY = event.clientY;
    hoverZone = zone;
    invalidate();
  }

  function clearHover() {
    hoverZone = '';
    invalidate();
  }

  hero.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch' && enabled) trackPointer(event, 'hero');
  }, { passive: true });
  hero.addEventListener('pointerleave', clearHover);

  repairs.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse' || !enabled || !layout || layout.isNarrow) return;
    const center = devicePose();
    const over = Math.abs(event.clientX - center.x) < layout.slot.w * .55 && Math.abs(event.clientY - center.y) < layout.slot.h * .6;
    trackPointer(event, over ? 'device' : '');
  }, { passive: true });
  repairs.addEventListener('pointerleave', clearHover);

  // the logo can be dragged around; a tap on a phone gives it a little turn
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return;
    grip = {
      id: event.pointerId, x: event.clientX, y: event.clientY, yaw: yawDrag, pitch: pitchDrag,
      touch: event.pointerType === 'touch', dragging: false,
    };
    if (!grip.touch) handle.setPointerCapture(event.pointerId);
  });

  handle.addEventListener('pointermove', event => {
    if (!grip || grip.id !== event.pointerId) return;
    const dx = event.clientX - grip.x;
    const dy = event.clientY - grip.y;
    // on touch only a sideways move counts as a drag, so the page can still scroll
    if (!grip.dragging && (grip.touch ? Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) : Math.hypot(dx, dy) > 4)) {
      grip.dragging = true;
      handle.setPointerCapture(event.pointerId);
    }
    if (!grip.dragging) return;
    yawAim = clamp(grip.yaw + dx * .009, -1.35, 1.35);
    pitchAim = clamp(grip.pitch - dy * .008, -.84, .84);
    if (grip.touch) trackPointer(event, 'touch');
    invalidate();
  });

  function release(event) {
    if (event.pointerId !== grip?.id) return;
    if (event.type === 'pointerup' && !grip.dragging && grip.touch) {
      yawAim = yawDrag > .25 ? -.45 : .5;
      pitchAim = -.12;
      tapUntil = performance.now() + 400;
    }
    if (grip.touch) hoverZone = '';
    grip = null;
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    invalidate();
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, release);

  // hover/click on a row in script.js
  document.addEventListener('repair-preview', event => {
    if (!enabled) return;
    const index = event.detail;
    if ((!preview && index < 0) || preview?.index === index) return;
    const from = snapshot(lastDevice);
    const to = index >= 0 ? names[index] : snapshot(layout ? deviceAt(smoothY) : null, 'preview-return');
    preview = { index, from, to, start: performance.now() };
    invalidate();
  });

  function setEnabled(next) {
    if (next && contextLost) return;
    enabled = next;
    root.classList.toggle('has-plate', enabled);
    handle.hidden = !enabled;
    canvas.hidden = !enabled;
    if (enabled) {
      scrollTop = smoothY = scrollY;
      document.querySelector('.device-static use').setAttribute('href', '#shape-laptop');
      measure();
      onScroll();
      // play the intro once per session and only at the top of the page
      if (!introPlayed && scrollTop < 8) {
        introPlayed = true;
        try {
          if (!sessionStorage.getItem('2c-plate-intro')) introStart = performance.now();
          sessionStorage.setItem('2c-plate-intro', '1');
        } catch {
          introStart = performance.now();
        }
      }
      idle(prepare, 750);
    } else {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(measureFrame);
      frame = measureFrame = lastTick = 0;
      introStart = 0;
      hoverZone = '';
      grip = preview = lastDevice = null;
      activeRow = -1;
      marker.style.removeProperty('--map-marker');
      plateSlot.style.removeProperty('--plate-svg');
      deviceSlot.style.removeProperty('--device-guide');
      caption.style.removeProperty('opacity');
      styleCache.clear();
      document.dispatchEvent(new Event('plate-fallback'));
    }
  }

  shapeBuffer('board');
  document.body.prepend(canvas);
  setEnabled(!reduce.matches);
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', queueMeasure, { passive: true });
  reduce.addEventListener('change', () => setEnabled(!reduce.matches));
  document.fonts.ready.then(queueMeasure);

  const resizeObserver = new ResizeObserver(queueMeasure);
  for (const el of [hero, grid, rail, map, request]) resizeObserver.observe(el);

  // stop drawing when none of the animated sections is on screen
  const visible = new Set();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    onScreen = visible.size > 0;
    if (onScreen && !painted) smoothY = scrollTop = scrollY;
    invalidate();
  }, { rootMargin: '100px 0px' });
  for (const el of [hero, repairs, map]) observer.observe(el);

  document.addEventListener('visibilitychange', () => {
    lastTick = 0;
    if (!document.hidden) {
      smoothY = scrollTop = scrollY;
      queueMeasure();
    }
  });

  // the interactive map (script.js) covers the static one, no pin animation then
  new MutationObserver(() => {
    mapOpen = !!map.querySelector('iframe');
    invalidate();
  }).observe(map, { childList: true });

  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    contextLost = true;
    setEnabled(false);
    usePoster();
  });
})();
