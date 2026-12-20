/* YK TEMP MAIL — 3D arka plan: dönen ağ küresi, yörünge halkaları ve gelen "paketler".
   Saf Canvas2D + 3D projeksiyon; harici kütüphane yok. Sekme gizliyken durur. */
(() => {
  const cv = document.getElementById("scene"), ctx = cv.getContext("2d");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const small = Math.min(innerWidth, innerHeight) < 700 || (navigator.hardwareConcurrency || 4) <= 4;
  const N = small ? 130 : 240, LINK = small ? .42 : .38;
  let W = 0, H = 0, dpr = 1, cx = 0, cy = 0, R = 0;
  let rotY = 0, rotX = .35, tx = 0, ty = 0, mx = 0, my = 0, raf = 0, last = 0;
  const pts = [];
  for (let i = 0; i < N; i++) { // Fibonacci küresi
    const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), a = i * 2.399963;
    pts.push({ x: Math.cos(a) * r, y, z: Math.sin(a) * r, s: .6 + Math.random() * 1.1 });
  }
  const rings = [{ tilt: .5, r: 1.35, n: 90, sp: .25 }, { tilt: -.9, r: 1.6, n: 110, sp: -.18 }];
  const packets = [], waves = [];

  function fit() {
    dpr = Math.min(devicePixelRatio || 1, small ? 1.25 : 1.75);
    W = innerWidth; H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const wide = W > 900;
    cx = wide ? W * .74 : W * .5; cy = wide ? H * .42 : H * .3;
    R = Math.min(W, H) * (wide ? .36 : .32);
  }
  function proj(x, y, z, ry, rx) {
    let c = Math.cos(ry), s = Math.sin(ry), x1 = x * c + z * s, z1 = -x * s + z * c;
    c = Math.cos(rx); s = Math.sin(rx);
    const y1 = y * c - z1 * s, z2 = y * s + z1 * c, p = 2.6 / (2.6 + z2);
    return { x: cx + x1 * R * p, y: cy + y1 * R * p, z: z2, p };
  }
  function frame(t) {
    const dt = Math.min((t - last) / 1000 || .016, .05); last = t;
    tx += (mx - tx) * .05; ty += (my - ty) * .05;
    rotY += dt * .18; const ry = rotY + tx * .6, rx = rotX + ty * .35;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);

    const g = ctx.createRadialGradient(cx, cy, R * .2, cx, cy, R * 1.5);
    g.addColorStop(0, "rgba(45,226,230,.10)"); g.addColorStop(.6, "rgba(59,130,255,.05)"); g.addColorStop(1, "transparent");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

    const P = pts.map(p => proj(p.x, p.y, p.z, ry, rx));
    ctx.lineWidth = 1;
    for (let i = 0; i < N; i++) {
      const a = pts[i], pa = P[i];
      for (let j = i + 1; j < N; j++) {
        const b = pts[j], dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z, d = dx * dx + dy * dy + dz * dz;
        if (d < LINK * LINK) {
          const pb = P[j], front = (pa.z + pb.z) / 2;
          ctx.strokeStyle = `rgba(80,190,255,${Math.max(.03, (.34 - front * .2) * (1 - d / (LINK * LINK)))})`;
          ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
        }
      }
    }
    for (let i = 0; i < N; i++) {
      const p = P[i], a = Math.max(.15, .85 - p.z * .5);
      ctx.fillStyle = `rgba(${p.z < 0 ? "120,240,255" : "70,150,255"},${a})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, pts[i].s * p.p * 1.7, 0, 6.283); ctx.fill();
    }
    for (const r of rings) { // yörünge halkaları (pozitif z = ön)
      const ang0 = t * .0004 * r.sp * 4;
      for (let i = 0; i < r.n; i++) {
        const a = ang0 + (i / r.n) * 6.283, x = Math.cos(a) * r.r, z = Math.sin(a) * r.r;
        const p = proj(x, z * Math.sin(r.tilt), z * Math.cos(r.tilt), ry * .6, rx);
        ctx.fillStyle = `rgba(139,107,255,${Math.max(.08, .55 - p.z * .25)})`;
        ctx.fillRect(p.x, p.y, p.p * 1.8, p.p * 1.8);
      }
    }
    for (let i = packets.length - 1; i >= 0; i--) { // gelen mail paketleri
      const k = packets[i]; k.t += dt * .9;
      const e = 1 - Math.pow(1 - Math.min(k.t, 1), 3), tx2 = k.tx, ty2 = k.ty;
      const x = k.x0 + (tx2 - k.x0) * e, y = k.y0 + (ty2 - k.y0) * e - Math.sin(e * Math.PI) * 90;
      for (let s = 0; s < 8; s++) {
        const ee = Math.max(0, e - s * .03), xx = k.x0 + (tx2 - k.x0) * ee, yy = k.y0 + (ty2 - k.y0) * ee - Math.sin(ee * Math.PI) * 90;
        ctx.fillStyle = `rgba(52,245,160,${.5 - s * .06})`; ctx.beginPath(); ctx.arc(xx, yy, 5 - s * .5, 0, 6.283); ctx.fill();
      }
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(x, y, 4, 0, 6.283); ctx.fill();
      if (k.t >= 1) { waves.push({ x: tx2, y: ty2, t: 0 }); packets.splice(i, 1); }
    }
    for (let i = waves.length - 1; i >= 0; i--) {
      const w = waves[i]; w.t += dt * 1.2;
      ctx.strokeStyle = `rgba(52,245,160,${1 - w.t})`; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(w.x, w.y, w.t * 140, 0, 6.283); ctx.stroke();
      if (w.t >= 1) waves.splice(i, 1);
    }
    if (!reduce) raf = requestAnimationFrame(frame);
  }
  const start = () => { if (!raf && !reduce) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };

  addEventListener("resize", () => { fit(); if (reduce) frame(performance.now()); });
  addEventListener("pointermove", e => { mx = (e.clientX / W - .5) * 2; my = (e.clientY / H - .5) * 2; }, { passive: true });
  document.addEventListener("visibilitychange", () => document.hidden ? stop() : start());
  fit(); reduce ? frame(performance.now()) : start();

  // Dışarıya: yeni e-posta geldiğinde paket fırlat.
  window.YKScene = {
    pulse(target) {
      const e = target?.getBoundingClientRect?.();
      const tx2 = e ? e.left + e.width / 2 : W / 2, ty2 = e ? e.top + 40 : H / 3;
      packets.push({ x0: cx, y0: cy, tx: tx2, ty: ty2, t: 0 });
      if (reduce) waves.push({ x: tx2, y: ty2, t: .3 });
    },
  };
})();
