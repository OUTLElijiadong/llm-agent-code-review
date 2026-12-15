(() => {
  'use strict';
  const frame = document.querySelector('.entry-art');
  const canvas = document.getElementById('welcome-particles');
  const ctx = canvas?.getContext('2d');
  if (!frame || !ctx) return;
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const PALETTE = [
    [99, 91, 255],
    [139, 92, 246],
    [56, 189, 248],
    [236, 72, 153],
    [255, 255, 255],
  ];
  const COUNT = 86;
  const motes = Array.from({ length: COUNT }, (_, i) => {
    const c = PALETTE[i % PALETTE.length];
    return {
      u: (i * 0.61803398875) % 1,
      v: (i * 0.38196601125 + (i % 7) * 0.09) % 1,
      r: i % 9 === 0 ? 3.2 : i % 3 === 0 ? 1.9 : 1.2,
      depth: 0.35 + (i % 5) * 0.18,
      speed: 0.012 + (i % 6) * 0.0045,
      drift: (i % 2 === 0 ? 1 : -1) * (0.005 + (i % 4) * 0.002),
      phase: i * 1.37,
      rgb: c,
      bokeh: i % 9 === 0,
    };
  });

  let raf = 0, width = 0, height = 0, time = 0, last = 0, visible = false;
  let focused = document.hasFocus();
  let tx = 0, ty = 0, cx = 0, cy = 0, pointerActive = false;

  function prefMode() {
    return document.documentElement.dataset.particles || 'vivid';
  }

  function paint(now = 0) {
    raf = 0;
    const mode = prefMode();
    const moving = focused && visible && !document.hidden && !quiet.matches && mode !== 'off';
    if (moving && mode === 'subtle' && now - last < 32) {
      raf = requestAnimationFrame(paint);
      return;
    }
    const dt = moving && last ? Math.min(50, now - last) / 1000 : 0;
    last = now;
    time += dt * (mode === 'subtle' ? 0.45 : 1);
    cx += (tx - cx) * 0.08;
    cy += (ty - cy) * 0.08;

    ctx.clearRect(0, 0, width, height);
    if (mode === 'off') return;

    const beamGrad = ctx.createLinearGradient(width * 0.12, height * 0.78, width * 0.92, height * 0.18);
    beamGrad.addColorStop(0, 'rgba(99, 91, 255, 0.0)');
    beamGrad.addColorStop(0.28, 'rgba(99, 91, 255, 0.17)');
    beamGrad.addColorStop(0.52, 'rgba(56, 189, 248, 0.16)');
    beamGrad.addColorStop(0.76, 'rgba(236, 72, 153, 0.14)');
    beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.save();
    ctx.translate(cx * 10, cy * 8);
    ctx.fillStyle = beamGrad;
    ctx.beginPath();
    ctx.moveTo(width * 0.05, height * 0.85);
    ctx.lineTo(width * 0.96, height * 0.08);
    ctx.lineTo(width * 0.98, height * 0.44);
    ctx.lineTo(width * 0.18, height * 0.95);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    const count = mode === 'subtle' ? 44 : COUNT;
    const pts = [];
    for (let i = 0; i < count; i++) {
      const m = motes[i];
      const u = (m.u + time * m.speed) % 1;
      const wave = Math.sin(time * 0.9 + m.phase) * 0.035;
      const v = (m.v + time * m.drift + wave + 1) % 1;
      let px = u * width + cx * 16 * m.depth;
      let py = v * height + cy * 12 * m.depth;
      if (pointerActive && mode === 'vivid') {
        const mx = (tx * 0.5 + 0.5) * width;
        const my = (ty * 0.5 + 0.5) * height;
        const dx = mx - px, dy = my - py;
        const dist = Math.hypot(dx, dy);
        if (dist < 150 && dist > 1) {
          const pull = (1 - dist / 150) * 14 * m.depth;
          px += (dx / dist) * pull;
          py += (dy / dist) * pull;
        }
      }
      const alpha = (m.bokeh ? 0.26 : 0.52) + 0.34 * (0.5 + 0.5 * Math.sin(time * 1.7 + m.phase));
      pts.push({ x: px, y: py, r: m.r, rgb: m.rgb, alpha, bokeh: m.bokeh });
    }

    if (mode === 'vivid') {
      ctx.lineWidth = 0.8;
      for (let i = 0; i < pts.length; i += 2) {
        const a = pts[i];
        for (let j = i + 1; j < Math.min(pts.length, i + 9); j++) {
          const b = pts[j];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < 86) {
            const lineAlpha = (1 - d / 86) * 0.2;
            ctx.strokeStyle = `rgba(${a.rgb[0]},${a.rgb[1]},${a.rgb[2]},${lineAlpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }
    }

    for (const p of pts) {
      const [r, g, b] = p.rgb;
      if (p.bokeh) {
        const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5.2);
        glow.addColorStop(0, `rgba(${r},${g},${b},${(p.alpha * 0.78).toFixed(3)})`);
        glow.addColorStop(0.5, `rgba(${r},${g},${b},${(p.alpha * 0.24).toFixed(3)})`);
        glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 5.2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(${r},${g},${b},${p.alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (moving) raf = requestAnimationFrame(paint);
  }

  function resize() {
    cancelAnimationFrame(raf);
    raf = 0;
    last = 0;
    const bounds = frame.getBoundingClientRect();
    width = bounds.width;
    height = bounds.height;
    if (!width || !height) return;
    const scale = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    paint();
  }

  function move(nx, ny, active) {
    tx = nx;
    ty = ny;
    pointerActive = active;
    frame.style.setProperty('--optic-x', (nx * 6).toFixed(2) + 'px');
    frame.style.setProperty('--optic-y', (ny * 4.5).toFixed(2) + 'px');

  }

  frame.addEventListener('pointermove', e => {
    if (!focused || prefMode() === 'off' || quiet.matches || e.pointerType === 'touch' || !width || !height) return;
    const b = frame.getBoundingClientRect();
    move(((e.clientX - b.left) / width) * 2 - 1, ((e.clientY - b.top) / height) * 2 - 1, true);
  }, { passive: true });
  frame.addEventListener('pointerleave', () => move(0, 0, false));
  let frameResizeRaf = 0;
  new ResizeObserver(() => {
    if (frameResizeRaf) cancelAnimationFrame(frameResizeRaf);
    frameResizeRaf = requestAnimationFrame(() => {
      frameResizeRaf = 0;
      resize();
    });
  }).observe(frame);
  new IntersectionObserver(entries => {
    visible = entries[0]?.isIntersecting ?? false;
    resize();
  }).observe(frame);
  window.addEventListener('blur', () => { focused = false; cancelAnimationFrame(raf); raf = 0; });
  window.addEventListener('focus', () => { focused = true; resize(); });
  quiet.addEventListener('change', () => { move(0, 0, false); resize(); });
  document.addEventListener('visibilitychange', resize);
  window.addEventListener('prism:ux-prefs-changed', () => { move(0, 0, false); resize(); });
})();
