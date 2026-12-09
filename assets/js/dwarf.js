(() => {
  'use strict';

  const canvas = document.getElementById('dwarf-canvas');
  const ctx = canvas.getContext('2d', { alpha: false });

  function hexToAbgr32(hex) {
    if (typeof hex !== 'string') return null;
    const raw = hex.trim().replace(/^#/, '');
    const normalized = raw.length === 3
      ? raw.split('').map((c) => c + c).join('')
      : raw;
    if (!/^[0-9a-fA-F]{6}$/.test(normalized)) return null;
    const r = parseInt(normalized.slice(0, 2), 16);
    const g = parseInt(normalized.slice(2, 4), 16);
    const b = parseInt(normalized.slice(4, 6), 16);
    return ((0xFF << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }

  function readPalette() {
    const styles = getComputedStyle(document.documentElement);
    return {
      black: 0xFF000000,
      white: hexToAbgr32(styles.getPropertyValue('--sd-dark-foreground')) ?? 0xFFF5F5F5,
      red: hexToAbgr32(styles.getPropertyValue('--sd-accent')) ?? 0xFF3C4CE7,
    };
  }

  // 8x8 Bayer ordered dithering matrix
  const BAYER8 = new Float32Array([
     0, 32,  8, 40,  2, 34, 10, 42,
    48, 16, 56, 24, 50, 18, 58, 26,
    12, 44,  4, 36, 14, 46,  6, 38,
    60, 28, 52, 20, 62, 30, 54, 22,
     3, 35, 11, 43,  1, 33,  9, 41,
    51, 19, 59, 27, 49, 17, 57, 25,
    15, 47,  7, 39, 13, 45,  5, 37,
    63, 31, 55, 23, 61, 29, 53, 21,
  ].map(v => (v + 0.5) / 64));

  // Deterministic 2D value noise for background clouds & subtle texture
  function hash2(x, y) {
    let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  }

  function smoothstep(t) {
    return t * t * (3 - 2 * t);
  }

  function valueNoise(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = smoothstep(x - xi);
    const yf = smoothstep(y - yi);
    const v00 = hash2(xi, yi);
    const v10 = hash2(xi + 1, yi);
    const v01 = hash2(xi, yi + 1);
    const v11 = hash2(xi + 1, yi + 1);
    const a = v00 + (v10 - v00) * xf;
    const b = v01 + (v11 - v01) * xf;
    return a + (b - a) * yf;
  }

  function fbm(x, y) {
    return (
      valueNoise(x, y) * 0.55 +
      valueNoise(x * 2.03 + 11.3, y * 2.03 + 7.1) * 0.30 +
      valueNoise(x * 4.07 + 23.7, y * 4.07 + 19.4) * 0.15
    );
  }

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  // Light direction (from top-left-front)
  const lx = -0.45, ly = -0.55, lz = 0.70;

  function render() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Runtime pixel density matched to viewport
    const scale = Math.max(2, Math.min(3, Math.round(Math.min(vw, vh) / 300)));
    const W = Math.max(120, Math.ceil(vw / scale));
    const H = Math.max(120, Math.ceil(vh / scale));

    canvas.width = W;
    canvas.height = H;
    ctx.imageSmoothingEnabled = false;

    const lum = new Float32Array(W * H);
    const hue = new Uint8Array(W * H); // 0 = white, 1 = red (#E74C3C)

    function setPixel(x, y, v, isRed = 0) {
      if (x < 0 || x >= W || y < 0 || y >= H) return;
      const idx = y * W + x;
      lum[idx] = clamp01(v);
      hue[idx] = isRed;
    }

    // Zoomed-in dwarf coordinate system filling the viewport height
    // On wide desktop screens, offset slightly right so top-left logo & bottom-left overlay sit cleanly
    const isWide = vw > 720;
    const cx = Math.round(W * (isWide ? 0.57 : 0.50));
    const u = H / 185; // 185 logical units = full zoomed-in portrait height
    const topY = Math.round(H * 0.05);

    const sx = (dx) => cx + dx * u;
    const sy = (dy) => topY + dy * u;

    // 1. Full-page atmospheric dithered night sky & subtle clouds
    for (let y = 0; y < H; y++) {
      const row = y * W;
      const ny = y / H;
      for (let x = 0; x < W; x++) {
        const n = fbm(x / (42 * u), y / (28 * u));
        let v = 0;
        if (n > 0.55) {
          const edge = Math.min(1, (n - 0.55) / 0.22);
          v = (edge < 0.4 ? 0.16 * (edge / 0.4) : 0.06 + (1 - edge) * 0.10) * (1 - ny * 0.45);
        }
        lum[row + x] = v;
      }
    }

    // Sparse crisp stars in the dark sky
    const starCount = Math.floor((W * H) / 1100);
    for (let i = 0; i < starCount; i++) {
      const stx = Math.floor(hash2(i, 17) * W);
      const sty = Math.floor(hash2(i, 29) * H * 0.72);
      setPixel(stx, sty, 0.5 + hash2(i, 43) * 0.5, 0);
    }

    // Helper: 3D-shaded ellipsoid in dwarf-local coordinates
    function drawEllipsoid(dx, dy, rx, ry, baseLum, isRed = 0, rim = 0.18, outline = false) {
      const ecx = sx(dx);
      const ecy = sy(dy);
      const erx = rx * u;
      const ery = ry * u;

      const x0 = Math.max(0, Math.floor(ecx - erx - 1));
      const x1 = Math.min(W - 1, Math.ceil(ecx + erx + 1));
      const y0 = Math.max(0, Math.floor(ecy - ery - 1));
      const y1 = Math.min(H - 1, Math.ceil(ecy + ery + 1));

      for (let y = y0; y <= y1; y++) {
        const ny = (y - ecy) / ery;
        for (let x = x0; x <= x1; x++) {
          const nx = (x - ecx) / erx;
          const r2 = nx * nx + ny * ny;
          if (r2 > 1.0) continue;

          if (outline && r2 > 0.87) {
            setPixel(x, y, 0.04, isRed);
            continue;
          }

          const nz = Math.sqrt(Math.max(0, 1 - r2));
          const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
          const rimGlow = Math.pow(1 - nz, 2.2) * rim;
          const v = baseLum * (0.18 + 0.82 * diff) + rimGlow;
          setPixel(x, y, v, isRed);
        }
      }
    }

    // 2. Cozy broad shoulders & tunic extending past the bottom edge
    drawEllipsoid(0, 174, 72, 56, 0.34, 0, 0.20);
    drawEllipsoid(-56, 176, 26, 32, 0.28, 0, 0.18);
    drawEllipsoid(56, 176, 26, 32, 0.28, 0, 0.18);

    // 3. Face peeking out under the hat brim
    drawEllipsoid(0, 96, 40, 30, 0.72, 0, 0.10);

    // 4. Big, dense, billowy beard (zoomed-in fluffy tufts)
    const beardTufts = [
      [0,   144, 44, 34, 0.88],
      [-32, 128, 28, 26, 0.82],
      [32,  128, 28, 26, 0.82],
      [-22, 156, 28, 24, 0.84],
      [22,  156, 28, 24, 0.84],
      [0,   164, 30, 24, 0.90],
      [-42, 146, 20, 20, 0.76],
      [42,  146, 20, 20, 0.76],
    ];
    for (const [bx, by, brx, bry, bl] of beardTufts) {
      drawEllipsoid(bx, by, brx, bry, bl, 0, 0.12);
    }

    // Plump mustache puffs
    drawEllipsoid(-17, 118, 20, 10.5, 0.95, 0, 0.12);
    drawEllipsoid(17,  118, 20, 10.5, 0.95, 0, 0.12);

    // 5. Cute glossy eyes with bright specular catchlights
    drawEllipsoid(-18, 93, 5.8, 6.8, 0.03, 0, 0);
    drawEllipsoid(18,  93, 5.8, 6.8, 0.03, 0, 0);
    drawEllipsoid(-20, 90.5, 1.8, 1.8, 1.0, 0, 0);
    drawEllipsoid(16,  90.5, 1.8, 1.8, 1.0, 0, 0);

    // 6. Big round button nose
    drawEllipsoid(0, 106, 14.5, 12.2, 0.92, 0, 0.10, true);

    // 7. Tall curved red pointed hat (#E74C3C)
    const tipY = sy(4);
    const baseY = sy(78);
    const baseRx = 52 * u;

    for (let y = Math.max(0, Math.floor(tipY)); y <= Math.min(H - 1, Math.ceil(baseY)); y++) {
      const t = clamp01((y - tipY) / (baseY - tipY));
      const curveX = cx + Math.pow(1 - t, 2.15) * 20 * u;
      const halfW = Math.max(1.2, Math.pow(t, 0.92) * baseRx);

      const x0 = Math.max(0, Math.floor(curveX - halfW));
      const x1 = Math.min(W - 1, Math.ceil(curveX + halfW));

      for (let x = x0; x <= x1; x++) {
        const nx = (x - curveX) / halfW;
        if (Math.abs(nx) > 1) continue;
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx));
        const ny = -0.35;
        const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
        const fold = Math.sin(t * Math.PI * 3.2 + nx * 1.4) * 0.06;
        setPixel(x, y, 0.22 + 0.78 * diff + fold, 1);
      }
    }

    // Thick rolled hat brim
    const brimCy = sy(77);
    const brimRx = 57 * u;
    const brimRy = 9.5 * u;
    for (let y = Math.max(0, Math.floor(brimCy - brimRy - 5 * u)); y <= Math.min(H - 1, Math.ceil(brimCy + brimRy)); y++) {
      const x0 = Math.max(0, Math.floor(cx - brimRx));
      const x1 = Math.min(W - 1, Math.ceil(cx + brimRx));
      for (let x = x0; x <= x1; x++) {
        const nx = (x - cx) / brimRx;
        if (Math.abs(nx) > 1) continue;
        const arch = -Math.cos(nx * Math.PI * 0.5) * 5 * u;
        const dy = (y - (brimCy + arch)) / brimRy;
        if (Math.abs(dy) > 1) continue;
        const nz = Math.sqrt(Math.max(0, 1 - dy * dy));
        const diff = Math.max(0, nx * lx * 0.6 + dy * ly + nz * lz);
        setPixel(x, y, 0.25 + 0.75 * diff, 1);
      }
    }

    // 8. 1-Bit Ordered Bayer 8x8 Dithering Pass
    const imgData = ctx.createImageData(W, H);
    const px32 = new Uint32Array(imgData.data.buffer);

    const palette = readPalette();
    const BLACK = palette.black;
    const WHITE = palette.white;
    const RED   = palette.red;

    for (let y = 0; y < H; y++) {
      const row = y * W;
      const bRow = (y & 7) << 3;
      for (let x = 0; x < W; x++) {
        const idx = row + x;
        const threshold = BAYER8[bRow | (x & 7)];
        if (lum[idx] > threshold) {
          px32[idx] = hue[idx] ? RED : WHITE;
        } else {
          px32[idx] = BLACK;
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }

  window.addEventListener('resize', render);
  render();
})();
