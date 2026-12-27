/**
 * 3D Tilt Parallax, Flying Score Bursts & Multi-Layered 3D Canvas Confetti
 * Locked exclusively to GPU-composited properties (transform, opacity) and
 * honors prefers-reduced-motion.
 */

export function prefersReducedMotion() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function attach3DTilt(el, maxDeg = 10) {
  if (!el || prefersReducedMotion()) return () => {};

  let raf = 0;
  let targetX = 0;
  let targetY = 0;
  let sx = 50;
  let sy = 50;

  const apply = () => {
    raf = 0;
    el.style.transform = `perspective(900px) rotateX(${targetX.toFixed(2)}deg) rotateY(${targetY.toFixed(2)}deg) translateZ(8px)`;
    el.style.setProperty('--sx', `${sx.toFixed(1)}%`);
    el.style.setProperty('--sy', `${sy.toFixed(1)}%`);
  };

  const onMove = (e) => {
    const pt = e.touches && e.touches[0] ? e.touches[0] : e;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = (pt.clientX - rect.left) / rect.width;
    const py = (pt.clientY - rect.top) / rect.height;
    targetY = (px - 0.5) * 2 * maxDeg;
    targetX = -(py - 0.5) * 2 * maxDeg;
    sx = Math.max(0, Math.min(100, px * 100));
    sy = Math.max(0, Math.min(100, py * 100));
    el.classList.add('is-tilting');
    if (!raf) raf = requestAnimationFrame(apply);
  };

  const reset = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    el.classList.remove('is-tilting');
    el.style.transform = '';
    el.style.setProperty('--sx', '50%');
    el.style.setProperty('--sy', '30%');
  };

  el.addEventListener('pointermove', onMove, { passive: true });
  el.addEventListener('pointerleave', reset, { passive: true });
  el.addEventListener('pointerup', reset, { passive: true });
  el.addEventListener('pointercancel', reset, { passive: true });

  return () => {
    reset();
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerleave', reset);
    el.removeEventListener('pointerup', reset);
    el.removeEventListener('pointercancel', reset);
  };
}

export function spawnFloatingPoints({ originEl, targetEl, text, subText = '', variant = 'correct' }) {
  if (typeof document === 'undefined' || !originEl) return;
  const oRect = originEl.getBoundingClientRect();
  const startX = oRect.left + oRect.width / 2;
  const startY = oRect.top + 8;

  const badge = document.createElement('div');
  badge.className = `ms-float-burst is-${variant}`;
  badge.style.left = `${startX}px`;
  badge.style.top = `${startY}px`;
  badge.innerHTML = `<span class="ms-float-main" dir="ltr">${text}</span>${subText ? `<span class="ms-float-sub">${subText}</span>` : ''}`;
  document.body.appendChild(badge);

  if (prefersReducedMotion()) {
    setTimeout(() => badge.remove(), 550);
    return;
  }

  // First phase: pop upward in 3D from selected answer button
  requestAnimationFrame(() => {
    badge.style.transform = 'translate3d(-50%, -44px, 32px) rotateX(0deg) scale(1.08)';
    badge.style.opacity = '1';
  });

  // Second phase: fly smoothly into live scoreboard HUD pill
  if (targetEl) {
    setTimeout(() => {
      const tRect = targetEl.getBoundingClientRect();
      const dx = tRect.left + tRect.width / 2 - startX;
      const dy = tRect.top + tRect.height / 2 - startY;
      badge.classList.add('is-flying');
      badge.style.transform = `translate3d(calc(-50% + ${dx}px), ${dy}px, 0px) scale(0.45)`;
      badge.style.opacity = '0';
      setTimeout(() => {
        targetEl.classList.add('is-score-bump');
        setTimeout(() => targetEl.classList.remove('is-score-bump'), 280);
      }, 360);
    }, 340);
    setTimeout(() => badge.remove(), 920);
  } else {
    setTimeout(() => {
      badge.style.opacity = '0';
      badge.style.transform = 'translate3d(-50%, -68px, 12px) scale(0.92)';
    }, 440);
    setTimeout(() => badge.remove(), 740);
  }
}

export function launchConfetti3D(canvasEl, durationMs = 4200) {
  if (!canvasEl || prefersReducedMotion()) return () => {};
  const ctx = canvasEl.getContext('2d');
  if (!ctx) return () => {};

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let w = canvasEl.clientWidth || window.innerWidth;
  let h = canvasEl.clientHeight || window.innerHeight;
  canvasEl.width = w * dpr;
  canvasEl.height = h * dpr;
  ctx.scale(dpr, dpr);

  const colors = ['#38BDF8', '#FBBF24', '#34D399', '#FB7185', '#F8FAFC', '#A78BFA'];
  const count = 95;
  const pieces = Array.from({ length: count }, (_, i) => ({
    x: w * (0.1 + Math.random() * 0.8),
    y: -20 - Math.random() * h * 0.4,
    vx: (Math.random() - 0.5) * 4.2,
    vy: 2.2 + Math.random() * 3.8,
    w: 7 + Math.random() * 7,
    h: 4 + Math.random() * 5,
    rx: Math.random() * Math.PI * 2,
    ry: Math.random() * Math.PI * 2,
    vrx: (Math.random() - 0.5) * 0.22,
    vry: (Math.random() - 0.5) * 0.16,
    color: colors[i % colors.length],
    depth: 0.65 + Math.random() * 0.55
  }));

  let raf = 0;
  const start = performance.now();

  const frame = (now) => {
    const elapsed = now - start;
    ctx.clearRect(0, 0, w, h);

    const fade = elapsed > durationMs - 800 ? Math.max(0, (durationMs - elapsed) / 800) : 1;
    let alive = 0;

    for (const p of pieces) {
      p.x += p.vx + Math.sin(elapsed * 0.004 + p.ry) * 0.6;
      p.y += p.vy * p.depth;
      p.rx += p.vrx;
      p.ry += p.vry;
      p.vy += 0.04;

      if (p.y < h + 30) alive++;
      const flipScaleX = Math.cos(p.ry);
      const flipScaleY = Math.sin(p.rx);

      ctx.save();
      ctx.globalAlpha = fade * (0.65 + 0.35 * p.depth);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rx * 0.45);
      ctx.scale(Math.max(0.18, Math.abs(flipScaleX)) * p.depth, Math.max(0.18, Math.abs(flipScaleY)) * p.depth);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }

    if (elapsed < durationMs && alive > 0) {
      raf = requestAnimationFrame(frame);
    } else {
      ctx.clearRect(0, 0, w, h);
    }
  };

  raf = requestAnimationFrame(frame);
  return () => {
    if (raf) cancelAnimationFrame(raf);
    ctx.clearRect(0, 0, w, h);
  };
}
