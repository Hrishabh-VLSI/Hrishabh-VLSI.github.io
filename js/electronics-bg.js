(function () {
  const canvas = document.getElementById('electronics-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isTouchOnly = window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  const SCROLL_PARALLAX = 0.52;
  const PROBE_RADIUS = 235;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let boardHeight = 0;
  let lastBuiltWidth = 0;

  // Board entities
  let traces = [];
  let vias = [];
  let ics = [];
  let passives = [];
  let glyphs = [];
  let pulses = [];
  let ripples = [];
  let heroDie = null;

  // Pointer state (in viewport coordinates)
  const pointer = {
    x: -9999,
    y: -9999,
    vx: 0,
    vy: 0,
    speed: 0,
    active: false,
    lastSpawnTime: 0
  };

  // Deterministic PRNG so board layout stays clean and stable
  function createRng(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  // Convert orthogonal waypoints into 45-degree chamfered PCB trace vertices
  function buildChamferedPath(pts, chamfer = 12) {
    if (pts.length < 2) return pts;
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const next = pts[i + 1];
      const dx1 = curr.x - prev.x;
      const dy1 = curr.y - prev.y;
      const len1 = Math.hypot(dx1, dy1);
      const dx2 = next.x - curr.x;
      const dy2 = next.y - curr.y;
      const len2 = Math.hypot(dx2, dy2);

      if (len1 < 1 || len2 < 1) {
        out.push(curr);
        continue;
      }

      const c = Math.min(chamfer, len1 * 0.4, len2 * 0.4);
      out.push({
        x: curr.x - (dx1 / len1) * c,
        y: curr.y - (dy1 / len1) * c
      });
      out.push({
        x: curr.x + (dx2 / len2) * c,
        y: curr.y + (dy2 / len2) * c
      });
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  function addTrace(rawPoints, options = {}) {
    const pts = options.chamfer === 0 ? rawPoints : buildChamferedPath(rawPoints, options.chamfer || 12);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let totalLen = 0;
    const segLengths = [];

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      if (i > 0) {
        const len = Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
        segLengths.push(len);
        totalLen += len;
      }
    }

    if (totalLen < 4) return null;

    const trace = {
      pts,
      segLengths,
      totalLen,
      minX,
      maxX,
      minY,
      maxY,
      width: options.width || 1.25,
      glow: 0,
      isBus: !!options.isBus
    };
    traces.push(trace);
    return trace;
  }

  function pointOnTrace(trace, t) {
    const target = clamp(t, 0, 1) * trace.totalLen;
    let acc = 0;
    for (let i = 0; i < trace.segLengths.length; i++) {
      const segLen = trace.segLengths[i];
      if (acc + segLen >= target || i === trace.segLengths.length - 1) {
        const ratio = segLen > 0 ? (target - acc) / segLen : 0;
        const a = trace.pts[i];
        const b = trace.pts[i + 1];
        return {
          x: a.x + (b.x - a.x) * ratio,
          y: a.y + (b.y - a.y) * ratio
        };
      }
      acc += segLen;
    }
    return trace.pts[0];
  }

  function distToSegmentSq(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
    let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    t = clamp(t, 0, 1);
    const projX = ax + t * dx;
    const projY = ay + t * dy;
    return (px - projX) * (px - projX) + (py - projY) * (py - projY);
  }

  function minDistToTrace(trace, px, py) {
    let minSq = Infinity;
    for (let i = 0; i < trace.pts.length - 1; i++) {
      const a = trace.pts[i];
      const b = trace.pts[i + 1];
      const dSq = distToSegmentSq(px, py, a.x, a.y, b.x, b.y);
      if (dSq < minSq) minSq = dSq;
    }
    return Math.sqrt(minSq);
  }

  function addVia(x, y, radius = 3.2, isGold = false) {
    vias.push({ x, y, radius, isGold, glow: 0 });
  }

  function createIC(cx, cy, w, h, label, sublabel, pinsH, pinsV, rng) {
    const ic = {
      cx,
      cy,
      w,
      h,
      label,
      sublabel,
      pins: [],
      glow: 0
    };

    const halfW = w / 2;
    const halfH = h / 2;
    const leadLen = 11;

    // Top & bottom pins
    for (let i = 0; i < pinsH; i++) {
      const px = cx - halfW + ((i + 1) / (pinsH + 1)) * w;
      ic.pins.push({ x1: px, y1: cy - halfH, x2: px, y2: cy - halfH - leadLen, dir: 'up', glow: 0 });
      ic.pins.push({ x1: px, y1: cy + halfH, x2: px, y2: cy + halfH + leadLen, dir: 'down', glow: 0 });
    }
    // Left & right pins
    for (let i = 0; i < pinsV; i++) {
      const py = cy - halfH + ((i + 1) / (pinsV + 1)) * h;
      ic.pins.push({ x1: cx - halfW, y1: py, x2: cx - halfW - leadLen, y2: py, dir: 'left', glow: 0 });
      ic.pins.push({ x1: cx + halfW, y1: py, x2: cx + halfW + leadLen, y2: py, dir: 'right', glow: 0 });
    }

    // Route traces out from selected pins
    ic.pins.forEach((pin, idx) => {
      if (rng() > 0.68) return;
      const run1 = 26 + rng() * 65;
      const jog = (rng() - 0.5) * 140;
      const run2 = 40 + rng() * 110;
      let pts;
      if (pin.dir === 'up') {
        pts = [
          { x: pin.x2, y: pin.y2 },
          { x: pin.x2, y: pin.y2 - run1 },
          { x: pin.x2 + jog, y: pin.y2 - run1 },
          { x: pin.x2 + jog, y: pin.y2 - run1 - run2 }
        ];
      } else if (pin.dir === 'down') {
        pts = [
          { x: pin.x2, y: pin.y2 },
          { x: pin.x2, y: pin.y2 + run1 },
          { x: pin.x2 + jog, y: pin.y2 + run1 },
          { x: pin.x2 + jog, y: pin.y2 + run1 + run2 }
        ];
      } else if (pin.dir === 'left') {
        pts = [
          { x: pin.x2, y: pin.y2 },
          { x: pin.x2 - run1, y: pin.y2 },
          { x: pin.x2 - run1, y: pin.y2 + jog },
          { x: pin.x2 - run1 - run2, y: pin.y2 + jog }
        ];
      } else {
        pts = [
          { x: pin.x2, y: pin.y2 },
          { x: pin.x2 + run1, y: pin.y2 },
          { x: pin.x2 + run1, y: pin.y2 + jog },
          { x: pin.x2 + run1 + run2, y: pin.y2 + jog }
        ];
      }
      addTrace(pts, { width: 1.2 });
      const end = pts[pts.length - 1];
      addVia(end.x, end.y, 2.8, idx % 5 === 0);
    });

    ics.push(ic);
    return ic;
  }

  function syncCanvasSize() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
  }

  function buildBoard() {
    syncCanvasSize();

    const docHeight = Math.max(document.documentElement.scrollHeight, height * 2.5);
    boardHeight = height + (docHeight - height) * SCROLL_PARALLAX + 400;

    traces = [];
    vias = [];
    ics = [];
    passives = [];
    glyphs = [];
    pulses = [];

    const rng = createRng(Math.floor(width * 31 + 1337));

    // 1. Hero Silicon Die & QFP Package anchored to .hero-right center
    const heroRightEl = document.querySelector('.hero-right');
    const heroRect = heroRightEl ? heroRightEl.getBoundingClientRect() : { left: width * 0.25, top: 0, width: width * 0.75, height };
    const isMobile = width <= 768;
    const heroTopInDoc = heroRect.top + window.scrollY;
    const heroCenterX = heroRect.left + heroRect.width * (isMobile ? 0.5 : 0.58);
    const heroCenterY = heroTopInDoc + heroRect.height * 0.5;
    const pkgHalf = clamp(Math.min(heroRect.width, heroRect.height) * 0.23, 82, 148);
    const pinsPerSide = isMobile ? 7 : 10;
    const leadOut = isMobile ? 16 : 22;

    heroDie = {
      cx: heroCenterX,
      cy: heroCenterY,
      pkgHalf,
      dieHalf: pkgHalf * 0.57,
      arrayHalf: pkgHalf * 0.39,
      pinsPerSide,
      leadOut,
      pins: [],
      activeRow: 3,
      activeCol: 4,
      glow: 0
    };

    // Build Hero IC pins, bond wires, and fanout PCB traces
    const sides = ['top', 'right', 'bottom', 'left'];
    sides.forEach((side) => {
      for (let i = 0; i < pinsPerSide; i++) {
        const frac = (i + 1) / (pinsPerSide + 1);
        const offset = (frac - 0.5) * (pkgHalf * 1.72);
        const dieOffset = (frac - 0.5) * (heroDie.dieHalf * 1.66);
        let x1, y1, x2, y2, dx, dy;

        if (side === 'top') {
          x1 = heroCenterX + offset; y1 = heroCenterY - pkgHalf;
          x2 = x1; y2 = y1 - leadOut;
          dx = heroCenterX + dieOffset; dy = heroCenterY - heroDie.dieHalf;
        } else if (side === 'bottom') {
          x1 = heroCenterX + offset; y1 = heroCenterY + pkgHalf;
          x2 = x1; y2 = y1 + leadOut;
          dx = heroCenterX + dieOffset; dy = heroCenterY + heroDie.dieHalf;
        } else if (side === 'left') {
          x1 = heroCenterX - pkgHalf; y1 = heroCenterY + offset;
          x2 = x1 - leadOut; y2 = y1;
          dx = heroCenterX - heroDie.dieHalf; dy = heroCenterY + dieOffset;
        } else {
          x1 = heroCenterX + pkgHalf; y1 = heroCenterY + offset;
          x2 = x1 + leadOut; y2 = y1;
          dx = heroCenterX + heroDie.dieHalf; dy = heroCenterY + dieOffset;
        }

        heroDie.pins.push({ x1, y1, x2, y2, dx, dy, side, index: i, glow: 0 });

        // Fanout PCB traces from every Hero IC pin
        const spread = (i - (pinsPerSide - 1) / 2) * (isMobile ? 16 : 24);
        const seg1 = 36 + Math.abs(i - (pinsPerSide - 1) / 2) * 14 + rng() * 35;
        const seg2 = 90 + rng() * 240;
        let pts;

        if (side === 'top') {
          pts = [
            { x: x2, y: y2 },
            { x: x2, y: y2 - seg1 },
            { x: x2 + spread * 1.6, y: y2 - seg1 - Math.abs(spread) * 0.6 },
            { x: x2 + spread * 1.6, y: -20 }
          ];
        } else if (side === 'bottom') {
          const downReach = (i % 3 === 0) ? 260 + rng() * 260 : 80 + rng() * 140;
          pts = [
            { x: x2, y: y2 },
            { x: x2, y: y2 + seg1 },
            { x: x2 + spread * 1.4, y: y2 + seg1 + Math.abs(spread) * 0.5 },
            { x: x2 + spread * 1.4, y: y2 + seg1 + downReach }
          ];
        } else if (side === 'left') {
          const leftEnd = Math.max(-20, x2 - seg1 - seg2);
          pts = [
            { x: x2, y: y2 },
            { x: x2 - seg1, y: y2 },
            { x: x2 - seg1 - Math.abs(spread) * 0.5, y: y2 + spread * 1.1 },
            { x: leftEnd, y: y2 + spread * 1.1 }
          ];
        } else {
          const rightEnd = Math.min(width + 20, x2 + seg1 + seg2);
          pts = [
            { x: x2, y: y2 },
            { x: x2 + seg1, y: y2 },
            { x: x2 + seg1 + Math.abs(spread) * 0.5, y: y2 + spread * 1.2 },
            { x: rightEnd, y: y2 + spread * 1.2 }
          ];
        }
        addTrace(pts, { width: 1.35, isBus: true });
        const endPt = pts[pts.length - 1];
        if (endPt.x > 10 && endPt.x < width - 10 && endPt.y > 10) {
          addVia(endPt.x, endPt.y, 3.1, i % 3 === 0);
        }
      }
    });

    // 2. Secondary VLSI / Electronics IC packages across the rest of the page
    const chipSpecs = [
      { label: '5G-LDPC', sub: '3GPP V19.2', w: 96, h: 66, ph: 6, pv: 4 },
      { label: 'Q5.10-SQRT', sub: '200MHz ASIC', w: 104, h: 72, ph: 7, pv: 4 },
      { label: '8B-CPU', sub: 'RTL CORE', w: 88, h: 88, ph: 6, pv: 6 },
      { label: 'RF-LNA', sub: 'CMOS RFIC', w: 84, h: 60, ph: 5, pv: 3 },
      { label: 'ASYNC-FIFO', sub: 'GRAY-2FF', w: 98, h: 64, ph: 6, pv: 4 },
      { label: 'PLL-CLK', sub: 'LOCK 65NM', w: 82, h: 58, ph: 5, pv: 3 },
      { label: 'DAC-12B', sub: 'ANALOG IO', w: 90, h: 62, ph: 6, pv: 4 }
    ];

    const startY = heroCenterY + pkgHalf + 210;
    const zoneStep = Math.max(240, (boardHeight - startY - 140) / chipSpecs.length);

    chipSpecs.forEach((spec, idx) => {
      const y = startY + idx * zoneStep + (rng() - 0.5) * 40;
      if (y > boardHeight - 90) return;
      // Alternate left-edge, right-edge, and mid-gap lanes so chips peek cleanly around cards
      const lane = idx % 3;
      let x;
      if (lane === 0) x = width * (0.08 + rng() * 0.10);
      else if (lane === 1) x = width * (0.82 + rng() * 0.10);
      else x = width * (0.34 + rng() * 0.32);

      createIC(x, y, spec.w, spec.h, spec.label, spec.sub, spec.ph, spec.pv, rng);
    });

    // 3. Long multi-lane PCB data buses & backbone traces spanning the full page
    const numBuses = isMobile ? 6 : 11;
    for (let b = 0; b < numBuses; b++) {
      const lanes = 2 + Math.floor(rng() * 2);
      const spacing = 8;
      const baseX = width * (0.05 + (b / numBuses) * 0.90) + (rng() - 0.5) * 30;
      let curY = rng() * 140;
      const waypoints = [{ x: baseX, y: curY }];

      while (curY < boardHeight - 100) {
        const stepY = 130 + rng() * 220;
        const nextY = Math.min(boardHeight + 30, curY + stepY);
        const shiftX = (rng() - 0.5) * (isMobile ? 90 : 180);
        const nextX = clamp(waypoints[waypoints.length - 1].x + shiftX, 24, width - 24);
        const midY = curY + stepY * (0.35 + rng() * 0.3);

        waypoints.push({ x: waypoints[waypoints.length - 1].x, y: midY });
        waypoints.push({ x: nextX, y: midY });
        waypoints.push({ x: nextX, y: nextY });
        curY = nextY;
      }

      for (let l = 0; l < lanes; l++) {
        const offset = (l - (lanes - 1) / 2) * spacing;
        const shifted = waypoints.map((pt) => ({ x: pt.x + offset, y: pt.y }));
        addTrace(shifted, { width: 1.15, chamfer: 14, isBus: true });
        if (l === 0 && shifted.length > 4) {
          const vPt = shifted[2 + Math.floor(rng() * (shifted.length - 3))];
          addVia(vPt.x, vPt.y, 3.0, rng() > 0.7);
        }
      }
    }

    // Horizontal cross-board interconnects
    const numHoriz = Math.floor(boardHeight / 175);
    for (let h = 0; h < numHoriz; h++) {
      const y = 90 + h * 175 + (rng() - 0.5) * 70;
      const x1 = rng() * width * 0.35;
      const x2 = x1 + width * (0.28 + rng() * 0.45);
      const jogY = y + (rng() - 0.5) * 90;
      const midX = (x1 + x2) * (0.4 + rng() * 0.2);
      const pts = [
        { x: x1, y },
        { x: midX, y },
        { x: midX, y: jogY },
        { x: Math.min(width - 16, x2), y: jogY }
      ];
      addTrace(pts, { width: 1.1, chamfer: 12 });
      addVia(x1, y, 2.8, false);
      addVia(Math.min(width - 16, x2), jogY, 2.8, rng() > 0.75);
    }

    // 4. Discrete SMD electronic components (Resistors, Capacitors, Oscillators)
    const numPassives = isMobile ? 28 : 54;
    const passiveTypes = ['resistor', 'capacitor', 'capacitor', 'crystal', 'ecap'];
    for (let p = 0; p < numPassives; p++) {
      const px = 28 + rng() * (width - 56);
      const py = 36 + rng() * (boardHeight - 72);
      // Avoid overlapping directly on top of Hero IC body
      if (Math.hypot(px - heroCenterX, py - heroCenterY) < pkgHalf + 38) continue;
      const type = passiveTypes[Math.floor(rng() * passiveTypes.length)];
      const angle = rng() > 0.5 ? 0 : Math.PI / 2;
      passives.push({
        x: px,
        y: py,
        type,
        angle,
        glow: 0,
        label: type === 'crystal' ? '200M' : (type === 'resistor' ? '10K' : '')
      });
    }

    // 5. Schematic silkscreen micro-glyphs (MOSFET, Inverter, Ground)
    const numGlyphs = isMobile ? 14 : 28;
    const glyphTypes = ['nmos', 'inv', 'gnd', 'nand'];
    for (let g = 0; g < numGlyphs; g++) {
      const gx = 40 + rng() * (width - 80);
      const gy = 50 + rng() * (boardHeight - 100);
      if (Math.hypot(gx - heroCenterX, gy - heroCenterY) < pkgHalf + 45) continue;
      glyphs.push({
        x: gx,
        y: gy,
        type: glyphTypes[Math.floor(rng() * glyphTypes.length)],
        glow: 0
      });
    }

    // 6. Seed ambient signal pulses
    const ambientCount = prefersReducedMotion ? 0 : (isMobile ? 14 : 24);
    for (let i = 0; i < ambientCount; i++) {
      spawnPulse(null, true);
    }
  }

  function spawnPulse(nearTrace, ambient = false) {
    if (traces.length === 0) return;
    const trace = nearTrace || traces[Math.floor(Math.random() * traces.length)];
    const dir = Math.random() > 0.5 ? 1 : -1;
    pulses.push({
      trace,
      t: dir > 0 ? 0 : 1,
      dir,
      speed: (ambient ? 125 : 220) + Math.random() * 140,
      ambient,
      alpha: ambient ? 0.72 : 1,
      size: ambient ? 2.1 : 2.8,
      isGold: !ambient && Math.random() > 0.82
    });
  }

  function drawGrid(scrollOffset) {
    const minor = 32;
    const major = 128;
    const offsetY = -(scrollOffset % minor);
    const majorOffsetY = -(scrollOffset % major);

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.032)';
    ctx.beginPath();
    for (let x = 0; x <= width; x += minor) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    for (let y = offsetY; y <= height; y += minor) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();

    // Major alignment crosshairs (+) like IC layout canvas
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.085)';
    ctx.beginPath();
    for (let x = 0; x <= width; x += major) {
      for (let y = majorOffsetY; y <= height; y += major) {
        ctx.moveTo(x - 4, y + 0.5);
        ctx.lineTo(x + 4, y + 0.5);
        ctx.moveTo(x + 0.5, y - 4);
        ctx.lineTo(x + 0.5, y + 4);
      }
    }
    ctx.stroke();
  }

  function drawHeroDie(boardPointerX, boardPointerY, timeSec) {
    if (!heroDie) return;
    const { cx, cy, pkgHalf, dieHalf, arrayHalf, pins } = heroDie;

    // Proximity glow
    const dist = Math.hypot(boardPointerX - cx, boardPointerY - cy);
    const targetGlow = pointer.active ? clamp(1 - dist / (pkgHalf + 60), 0, 1) : 0;
    heroDie.glow += (targetGlow - heroDie.glow) * 0.14;

    // Outer package shadow & body
    ctx.save();
    const r = 10;
    ctx.fillStyle = '#070b10';
    ctx.strokeStyle = `rgba(0, 229, 255, ${0.24 + heroDie.glow * 0.45})`;
    ctx.lineWidth = 1.5;

    ctx.beginPath();
    // Chamfered top-left corner for Pin-1 orientation
    ctx.moveTo(cx - pkgHalf + 18, cy - pkgHalf);
    ctx.lineTo(cx + pkgHalf - r, cy - pkgHalf);
    ctx.quadraticCurveTo(cx + pkgHalf, cy - pkgHalf, cx + pkgHalf, cy - pkgHalf + r);
    ctx.lineTo(cx + pkgHalf, cy + pkgHalf - r);
    ctx.quadraticCurveTo(cx + pkgHalf, cy + pkgHalf, cx + pkgHalf - r, cy + pkgHalf);
    ctx.lineTo(cx - pkgHalf + r, cy + pkgHalf);
    ctx.quadraticCurveTo(cx - pkgHalf, cy + pkgHalf, cx - pkgHalf, cy + pkgHalf - r);
    ctx.lineTo(cx - pkgHalf, cy - pkgHalf + 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Pin-1 indicator dot
    ctx.fillStyle = `rgba(0, 229, 255, ${0.55 + heroDie.glow * 0.45})`;
    ctx.beginPath();
    ctx.arc(cx - pkgHalf + 16, cy - pkgHalf + 16, 3.2, 0, Math.PI * 2);
    ctx.fill();

    // Package pins + gold bond wires
    pins.forEach((pin) => {
      const pDist = Math.hypot(boardPointerX - pin.x2, boardPointerY - pin.y2);
      const pTarget = pointer.active ? clamp(1 - pDist / (PROBE_RADIUS * 0.85), 0, 1) : 0;
      pin.glow += (pTarget - pin.glow) * 0.18;
      const g = Math.max(pin.glow, heroDie.glow * 0.35);

      // Metallic gull-wing pin
      ctx.strokeStyle = `rgba(0, 229, 255, ${0.28 + g * 0.72})`;
      ctx.lineWidth = 2.2 + g * 1.0;
      ctx.beginPath();
      ctx.moveTo(pin.x1, pin.y1);
      ctx.lineTo(pin.x2, pin.y2);
      ctx.stroke();

      // Solder pad tip
      ctx.fillStyle = `rgba(0, 229, 255, ${0.35 + g * 0.65})`;
      ctx.beginPath();
      ctx.arc(pin.x2, pin.y2, 2.3 + g * 0.8, 0, Math.PI * 2);
      ctx.fill();

      // Gold bond wire from package shelf to silicon die pad
      const shelfX = cx + (pin.x1 - cx) * 0.78;
      const shelfY = cy + (pin.y1 - cy) * 0.78;
      ctx.strokeStyle = g > 0.25
        ? `rgba(0, 229, 255, ${0.35 + g * 0.65})`
        : `rgba(245, 196, 81, ${0.24 + heroDie.glow * 0.25})`;
      ctx.lineWidth = 0.85 + g * 0.7;
      ctx.beginPath();
      ctx.moveTo(shelfX, shelfY);
      ctx.lineTo(pin.dx, pin.dy);
      ctx.stroke();

      // Die perimeter bond pad
      ctx.fillStyle = `rgba(245, 196, 81, ${0.42 + g * 0.58})`;
      ctx.fillRect(pin.dx - 1.5, pin.dy - 1.5, 3, 3);
    });

    // Inner silicon die substrate & seal ring
    ctx.fillStyle = 'rgba(4, 14, 20, 0.96)';
    ctx.strokeStyle = `rgba(0, 229, 255, ${0.38 + heroDie.glow * 0.52})`;
    ctx.lineWidth = 1.2;
    ctx.fillRect(cx - dieHalf, cy - dieHalf, dieHalf * 2, dieHalf * 2);
    ctx.strokeRect(cx - dieHalf, cy - dieHalf, dieHalf * 2, dieHalf * 2);

    // Determine active Wordline (row) & Bitline (col) inside 8x8 SRAM array
    const gridN = 8;
    const cellSize = (arrayHalf * 2) / gridN;
    const arrLeft = cx - arrayHalf;
    const arrTop = cy - arrayHalf;

    const inGrid = pointer.active &&
      boardPointerX >= arrLeft && boardPointerX <= arrLeft + arrayHalf * 2 &&
      boardPointerY >= arrTop && boardPointerY <= arrTop + arrayHalf * 2;

    if (inGrid) {
      heroDie.activeCol = clamp(Math.floor((boardPointerX - arrLeft) / cellSize), 0, gridN - 1);
      heroDie.activeRow = clamp(Math.floor((boardPointerY - arrTop) / cellSize), 0, gridN - 1);
    } else if (!prefersReducedMotion) {
      // Gentle autonomous memory refresh cycle when pointer is outside the cell grid
      const tick = Math.floor(timeSec * 2.2);
      heroDie.activeRow = tick % gridN;
      heroDie.activeCol = Math.floor(tick / gridN) % gridN;
    }

    // Draw Row Decoder strip (left of array) & Sense Amp strip (bottom of array)
    ctx.fillStyle = 'rgba(0, 229, 255, 0.12)';
    ctx.fillRect(arrLeft - 10, arrTop, 6, arrayHalf * 2);
    ctx.fillRect(arrLeft, arrTop + arrayHalf * 2 + 4, arrayHalf * 2, 6);

    // Draw 8x8 SRAM Bitcells
    for (let row = 0; row < gridN; row++) {
      for (let col = 0; col < gridN; col++) {
        const x = arrLeft + col * cellSize;
        const y = arrTop + row * cellSize;
        const isRow = row === heroDie.activeRow;
        const isCol = col === heroDie.activeCol;
        const isTarget = isRow && isCol;

        let alpha = 0.08 + ((row + col) % 2) * 0.03;
        if (isRow || isCol) alpha = 0.24 + heroDie.glow * 0.22;
        if (isTarget) alpha = 0.72 + heroDie.glow * 0.28;

        ctx.fillStyle = `rgba(0, 229, 255, ${alpha})`;
        ctx.fillRect(x + 1.5, y + 1.5, cellSize - 3, cellSize - 3);

        if (isTarget) {
          ctx.strokeStyle = '#b8fbff';
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 1, y + 1, cellSize - 2, cellSize - 2);
        }
      }
    }

    // Highlight active Wordline & Bitline tracks inside die
    const wlY = arrTop + (heroDie.activeRow + 0.5) * cellSize;
    const blX = arrLeft + (heroDie.activeCol + 0.5) * cellSize;
    ctx.strokeStyle = `rgba(0, 229, 255, ${0.42 + heroDie.glow * 0.48})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(arrLeft - 10, wlY);
    ctx.lineTo(arrLeft + arrayHalf * 2, wlY);
    ctx.moveTo(blX, arrTop);
    ctx.lineTo(blX, arrTop + arrayHalf * 2 + 10);
    ctx.stroke();
    ctx.restore();
  }

  function drawSecondaryICs(boardPointerX, boardPointerY, viewTop, viewBottom) {
    for (let i = 0; i < ics.length; i++) {
      const ic = ics[i];
      if (ic.cy + ic.h < viewTop - 40 || ic.cy - ic.h > viewBottom + 40) continue;

      const dist = Math.hypot(boardPointerX - ic.cx, boardPointerY - ic.cy);
      const targetGlow = pointer.active ? clamp(1 - dist / PROBE_RADIUS, 0, 1) : 0;
      ic.glow += (targetGlow - ic.glow) * 0.14;

      const left = ic.cx - ic.w / 2;
      const top = ic.cy - ic.h / 2;

      // Pins
      for (let p = 0; p < ic.pins.length; p++) {
        const pin = ic.pins[p];
        ctx.strokeStyle = `rgba(0, 229, 255, ${0.20 + ic.glow * 0.65})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(pin.x1, pin.y1);
        ctx.lineTo(pin.x2, pin.y2);
        ctx.stroke();
      }

      // Package body
      ctx.fillStyle = '#080c10';
      ctx.strokeStyle = `rgba(0, 229, 255, ${0.22 + ic.glow * 0.58})`;
      ctx.lineWidth = 1.25;
      ctx.fillRect(left, top, ic.w, ic.h);
      ctx.strokeRect(left, top, ic.w, ic.h);

      // Pin-1 dot
      ctx.fillStyle = `rgba(0, 229, 255, ${0.4 + ic.glow * 0.6})`;
      ctx.beginPath();
      ctx.arc(left + 7, top + 7, 2, 0, Math.PI * 2);
      ctx.fill();

      // Subtle internal die outline (no text)
      const inset = 12;
      ctx.strokeStyle = `rgba(0, 229, 255, ${0.12 + ic.glow * 0.35})`;
      ctx.lineWidth = 0.8;
      ctx.strokeRect(left + inset, top + inset, ic.w - inset * 2, ic.h - inset * 2);
    }
  }

  function drawPassivesAndGlyphs(boardPointerX, boardPointerY, viewTop, viewBottom) {
    // SMD Passives
    for (let i = 0; i < passives.length; i++) {
      const p = passives[i];
      if (p.y < viewTop - 30 || p.y > viewBottom + 30) continue;

      const dist = Math.hypot(boardPointerX - p.x, boardPointerY - p.y);
      const target = pointer.active ? clamp(1 - dist / (PROBE_RADIUS * 0.85), 0, 1) : 0;
      p.glow += (target - p.glow) * 0.16;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);

      if (p.type === 'resistor' || p.type === 'capacitor') {
        const w = 16, h = 8;
        // End-cap solder pads
        ctx.fillStyle = `rgba(0, 229, 255, ${0.24 + p.glow * 0.56})`;
        ctx.fillRect(-w / 2, -h / 2, 3.5, h);
        ctx.fillRect(w / 2 - 3.5, -h / 2, 3.5, h);
        // Component body
        ctx.fillStyle = p.type === 'resistor'
          ? `rgba(14, 24, 34, ${0.85 + p.glow * 0.15})`
          : `rgba(88, 66, 36, ${0.55 + p.glow * 0.35})`;
        ctx.fillRect(-w / 2 + 3.5, -h / 2 + 0.5, w - 7, h - 1);
        ctx.strokeStyle = `rgba(0, 229, 255, ${0.18 + p.glow * 0.45})`;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
      } else if (p.type === 'crystal') {
        const w = 22, h = 11;
        ctx.fillStyle = 'rgba(12, 18, 24, 0.9)';
        ctx.strokeStyle = `rgba(0, 229, 255, ${0.26 + p.glow * 0.58})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(-w / 2, -h / 2, w, h, 5) : ctx.rect(-w / 2, -h / 2, w, h);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = `rgba(0, 229, 255, ${0.22 + p.glow * 0.42})`;
        ctx.lineWidth = 0.7;
        ctx.strokeRect(-w / 2 + 4, -h / 2 + 3, w - 8, h - 6);
      } else if (p.type === 'ecap') {
        ctx.fillStyle = 'rgba(10, 15, 22, 0.9)';
        ctx.strokeStyle = `rgba(0, 229, 255, ${0.24 + p.glow * 0.56})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(0, 0, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-2.5, 0);
        ctx.lineTo(2.5, 0);
        ctx.moveTo(0, -2.5);
        ctx.lineTo(0, 2.5);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Schematic micro-glyphs
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i];
      if (g.y < viewTop - 30 || g.y > viewBottom + 30) continue;

      const dist = Math.hypot(boardPointerX - g.x, boardPointerY - g.y);
      const target = pointer.active ? clamp(1 - dist / (PROBE_RADIUS * 0.9), 0, 1) : 0;
      g.glow += (target - g.glow) * 0.14;

      ctx.save();
      ctx.translate(g.x, g.y);
      ctx.strokeStyle = `rgba(0, 229, 255, ${0.09 + g.glow * 0.42})`;
      ctx.lineWidth = 1;
      ctx.beginPath();

      if (g.type === 'nmos') {
        // MOSFET symbol
        ctx.moveTo(-10, 0); ctx.lineTo(-4, 0);
        ctx.moveTo(-4, -7); ctx.lineTo(-4, 7);
        ctx.moveTo(-1, -8); ctx.lineTo(-1, -4);
        ctx.moveTo(-1, -2); ctx.lineTo(-1, 2);
        ctx.moveTo(-1, 4); ctx.lineTo(-1, 8);
        ctx.moveTo(-1, -6); ctx.lineTo(7, -6); ctx.lineTo(7, -11);
        ctx.moveTo(-1, 6); ctx.lineTo(7, 6); ctx.lineTo(7, 11);
      } else if (g.type === 'inv') {
        // Inverter gate
        ctx.moveTo(-12, 0); ctx.lineTo(-6, 0);
        ctx.moveTo(-6, -7); ctx.lineTo(6, 0); ctx.lineTo(-6, 7); ctx.closePath();
        ctx.moveTo(10, 0); ctx.lineTo(15, 0);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(8, 0, 2, 0, Math.PI * 2);
      } else if (g.type === 'nand') {
        // NAND gate
        ctx.moveTo(-12, -4); ctx.lineTo(-6, -4);
        ctx.moveTo(-12, 4); ctx.lineTo(-6, 4);
        ctx.moveTo(-6, -8); ctx.lineTo(0, -8);
        ctx.arc(0, 0, 8, -Math.PI / 2, Math.PI / 2);
        ctx.lineTo(-6, 8); ctx.closePath();
        ctx.moveTo(12, 0); ctx.lineTo(16, 0);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(10, 0, 2, 0, Math.PI * 2);
      } else {
        // Ground symbol
        ctx.moveTo(0, -8); ctx.lineTo(0, 0);
        ctx.moveTo(-8, 0); ctx.lineTo(8, 0);
        ctx.moveTo(-5, 4); ctx.lineTo(5, 4);
        ctx.moveTo(-2, 8); ctx.lineTo(2, 8);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  let lastTime = performance.now();

  function frame(now) {
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    const timeSec = now * 0.001;

    const scrollOffset = window.scrollY * SCROLL_PARALLAX;
    const viewTop = scrollOffset - 60;
    const viewBottom = scrollOffset + height + 60;
    const boardPointerX = pointer.x;
    const boardPointerY = pointer.y + scrollOffset;

    // Clear frame
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);

    // Draw subtle silicon/PCB grid
    drawGrid(scrollOffset);

    // Inductive cursor probe radial illumination
    if (pointer.active) {
      const grad = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, PROBE_RADIUS);
      grad.addColorStop(0, 'rgba(0, 229, 255, 0.13)');
      grad.addColorStop(0.45, 'rgba(0, 229, 255, 0.045)');
      grad.addColorStop(1, 'rgba(0, 229, 255, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(pointer.x, pointer.y, PROBE_RADIUS, 0, Math.PI * 2);
      ctx.fill();
    }

    // Translate into scrolled PCB board space
    ctx.save();
    ctx.translate(0, -scrollOffset);

    // Update & draw click EMP ripples
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      rp.radius += rp.speed * dt;
      rp.alpha = clamp(1 - rp.radius / rp.maxRadius, 0, 1);
      if (rp.alpha <= 0) {
        ripples.splice(i, 1);
        continue;
      }
      ctx.strokeStyle = `rgba(0, 229, 255, ${rp.alpha * 0.55})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Draw schematic silkscreen & passives
    drawPassivesAndGlyphs(boardPointerX, boardPointerY, viewTop, viewBottom);

    // Draw PCB Traces and compute proximity / ripple glow
    let closestTrace = null;
    let closestDist = Infinity;

    for (let i = 0; i < traces.length; i++) {
      const tr = traces[i];
      if (tr.maxY < viewTop || tr.minY > viewBottom) continue;

      let targetGlow = 0;
      if (pointer.active &&
          boardPointerX >= tr.minX - PROBE_RADIUS && boardPointerX <= tr.maxX + PROBE_RADIUS &&
          boardPointerY >= tr.minY - PROBE_RADIUS && boardPointerY <= tr.maxY + PROBE_RADIUS) {
        const d = minDistToTrace(tr, boardPointerX, boardPointerY);
        if (d < PROBE_RADIUS) {
          targetGlow = Math.pow(1 - d / PROBE_RADIUS, 1.45);
          if (d < closestDist) {
            closestDist = d;
            closestTrace = tr;
          }
        }
      }

      // Ripple boost
      for (let r = 0; r < ripples.length; r++) {
        const rp = ripples[r];
        if (rp.x >= tr.minX - rp.radius - 20 && rp.x <= tr.maxX + rp.radius + 20 &&
            rp.y >= tr.minY - rp.radius - 20 && rp.y <= tr.maxY + rp.radius + 20) {
          const d = minDistToTrace(tr, rp.x, rp.y);
          if (Math.abs(d - rp.radius) < 34) {
            targetGlow = Math.max(targetGlow, rp.alpha * 0.9);
          }
        }
      }

      tr.glow += (targetGlow - tr.glow) * 0.16;

      const baseAlpha = tr.isBus ? 0.11 : 0.08;
      ctx.strokeStyle = `rgba(0, 229, 255, ${baseAlpha + tr.glow * 0.65})`;
      ctx.lineWidth = tr.width + tr.glow * 1.1;
      ctx.beginPath();
      ctx.moveTo(tr.pts[0].x, tr.pts[0].y);
      for (let k = 1; k < tr.pts.length; k++) {
        ctx.lineTo(tr.pts[k].x, tr.pts[k].y);
      }
      ctx.stroke();
    }

    // Spawn mouse-driven signal pulses when pointer moves
    if (!prefersReducedMotion && pointer.active && closestTrace && closestDist < 120) {
      if (pointer.speed > 2.5 && now - pointer.lastSpawnTime > 45 && pulses.length < 70) {
        spawnPulse(closestTrace, false);
        pointer.lastSpawnTime = now;
      }
    }

    // Draw Vias
    for (let i = 0; i < vias.length; i++) {
      const v = vias[i];
      if (v.y < viewTop || v.y > viewBottom) continue;

      const dist = Math.hypot(boardPointerX - v.x, boardPointerY - v.y);
      const target = pointer.active ? clamp(1 - dist / (PROBE_RADIUS * 0.9), 0, 1) : 0;
      v.glow += (target - v.glow) * 0.18;

      ctx.strokeStyle = v.isGold
        ? `rgba(245, 196, 81, ${0.32 + v.glow * 0.62})`
        : `rgba(0, 229, 255, ${0.24 + v.glow * 0.72})`;
      ctx.lineWidth = 1.2 + v.glow * 0.8;
      ctx.fillStyle = '#03070a';
      ctx.beginPath();
      ctx.arc(v.x, v.y, v.radius + v.glow * 0.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Update & draw travelling signal pulses (underneath IC packages)
    if (!prefersReducedMotion) {
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        p.t += (p.dir * p.speed * dt) / p.trace.totalLen;

        if (p.t > 1 || p.t < 0) {
          if (p.ambient) {
            pulses.splice(i, 1);
            spawnPulse(null, true);
          } else {
            pulses.splice(i, 1);
          }
          continue;
        }

        const pos = pointOnTrace(p.trace, p.t);
        if (pos.y < viewTop || pos.y > viewBottom) continue;

        // Subtle trailing tail
        const tailPos = pointOnTrace(p.trace, clamp(p.t - p.dir * (18 / p.trace.totalLen), 0, 1));
        const color = p.isGold ? '245, 196, 81' : '0, 229, 255';

        ctx.strokeStyle = `rgba(${color}, ${p.alpha * 0.65})`;
        ctx.lineWidth = p.size * 0.95;
        ctx.beginPath();
        ctx.moveTo(tailPos.x, tailPos.y);
        ctx.lineTo(pos.x, pos.y);
        ctx.stroke();

        // Glowing signal head
        ctx.fillStyle = `rgba(210, 252, 255, ${p.alpha})`;
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Draw Secondary ICs & Hero Silicon Die on top of traces & data pulses
    drawSecondaryICs(boardPointerX, boardPointerY, viewTop, viewBottom);
    drawHeroDie(boardPointerX, boardPointerY, timeSec);

    ctx.restore();

    // Decay pointer speed smoothly
    pointer.speed *= 0.85;

    requestAnimationFrame(frame);
  }

  // Event Listeners (window-level so interaction works everywhere, even over cards;
  // disabled on touch screens so scrolling/tapping doesn't trigger hover glow or ripples)
  window.addEventListener('pointermove', (e) => {
    if (isTouchOnly || e.pointerType === 'touch') {
      pointer.active = false;
      return;
    }
    const dx = e.clientX - pointer.x;
    const dy = e.clientY - pointer.y;
    pointer.speed = pointer.active ? Math.hypot(dx, dy) : 0;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.active = true;
  }, { passive: true });

  window.addEventListener('pointerdown', (e) => {
    if (isTouchOnly || e.pointerType === 'touch') {
      pointer.active = false;
      return;
    }
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.active = true;
    if (prefersReducedMotion) return;

    const scrollOffset = window.scrollY * SCROLL_PARALLAX;
    ripples.push({
      x: e.clientX,
      y: e.clientY + scrollOffset,
      radius: 8,
      maxRadius: 360,
      speed: 520,
      alpha: 1
    });

    // Emit burst of pulses on nearby traces
    let burst = 0;
    for (let i = 0; i < traces.length && burst < 5; i++) {
      const tr = traces[i];
      if (e.clientX >= tr.minX - 150 && e.clientX <= tr.maxX + 150 &&
          e.clientY + scrollOffset >= tr.minY - 150 && e.clientY + scrollOffset <= tr.maxY + 150) {
        if (minDistToTrace(tr, e.clientX, e.clientY + scrollOffset) < 150) {
          spawnPulse(tr, false);
          burst++;
        }
      }
    }
  }, { passive: true });

  document.addEventListener('mouseleave', () => {
    pointer.active = false;
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    // Immediately keep canvas buffer aligned with viewport (prevents mobile URL-bar black gap)
    syncCanvasSize();

    // Only rebuild the PCB layout if width changed (orientation/window resize),
    // never on vertical-only mobile address bar collapse while scrolling.
    if (Math.abs(window.innerWidth - lastBuiltWidth) > 2) {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        lastBuiltWidth = window.innerWidth;
        buildBoard();
      }, 120);
    }
  });

  // Initial setup
  lastBuiltWidth = window.innerWidth;
  buildBoard();
  requestAnimationFrame(frame);
})();
