/**
 * Interactive 3D-Tilted Spinning Category Wheel & 3D Cylindrical Carousel
 * Supports inertia spin deceleration, slice-crossing audio ticks, used-category
 * dimming, and direct catalog tap selection across all 18 categories.
 */

import { sfx } from '../engine/audio_sfx.js';

export const CATEGORY_ICONS = {
  film: '🎬',
  atom: '⚛️',
  ball: '⚽',
  compass: '🧭',
  crescent: '🌙',
  pyramid: '🔺',
  translate: '🔤',
  calc: '🧮',
  flag: '🏳️',
  camera: '📸',
  diamond: '💎',
  mask: '🎭',
  tv: '📺',
  wave: '🔊',
  dish: '🍽️',
  quote: '💬',
  cpu: '💻',
  mic: '🎙️',
  spark: '✨'
};

const SLICE_PALETTE = [
  '#1D4ED8', '#0E7490', '#047857', '#B45309', '#BE123C', '#6D28D9',
  '#0369A1', '#0F766E', '#A16207', '#9F1239', '#4338CA', '#15803D',
  '#0284C7', '#C2410C', '#7E22CE', '#0D9488', '#4F46E5', '#CA8A04'
];

function buildWheelSvg(categories, usedSet) {
  const n = categories.length;
  const r = 150;
  const cx = 160;
  const cy = 160;
  const sliceDeg = 360 / n;
  const parts = [`<svg viewBox="0 0 320 320" class="ms-wheel-svg" id="msWheelSvg" aria-label="عجلة اختيار الفئات">`];

  for (let i = 0; i < n; i++) {
    const c = categories[i];
    const startRad = ((i * sliceDeg - 90) * Math.PI) / 180;
    const endRad = (((i + 1) * sliceDeg - 90) * Math.PI) / 180;
    const x1 = cx + r * Math.cos(startRad);
    const y1 = cy + r * Math.sin(startRad);
    const x2 = cx + r * Math.cos(endRad);
    const y2 = cy + r * Math.sin(endRad);
    const midDeg = i * sliceDeg + sliceDeg / 2 - 90;
    const midRad = (midDeg * Math.PI) / 180;
    const tx = cx + r * 0.72 * Math.cos(midRad);
    const ty = cy + r * 0.72 * Math.sin(midRad);
    const used = usedSet.has(c.slug);
    const fill = used ? '#1E293B' : SLICE_PALETTE[i % SLICE_PALETTE.length];
    const icon = CATEGORY_ICONS[c.icon_key] || '✨';

    parts.push(
      `<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${fill}" stroke="#0B1120" stroke-width="2" opacity="${used ? 0.45 : 1}"/>`,
      `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="16" transform="rotate(${(midDeg + 90).toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)})">${icon}</text>`
    );
  }
  parts.push('</svg>');
  return parts.join('');
}

export function mountCategorySelector({ container, categories, usedCategories, viewMode = 'wheel', onPick, onToggleView }) {
  const usedSet = new Set(usedCategories || []);
  let available = categories.filter((c) => !usedSet.has(c.slug));
  if (available.length === 0) available = categories.slice();

  let pickedSlug = available[0].slug;
  let spinning = false;
  let currentRotDeg = 0;
  let carouselIdx = Math.max(0, categories.findIndex((c) => c.slug === pickedSlug));

  const renderChips = () =>
    categories
      .map((c) => {
        const ico = CATEGORY_ICONS[c.icon_key] || '✨';
        const used = usedSet.has(c.slug);
        const picked = c.slug === pickedSlug;
        return `
          <button type="button" class="ms-cat-chip${picked ? ' is-picked' : ''}${used ? ' is-used' : ''}" data-cat-slug="${c.slug}">
            <span aria-hidden="true">${ico}</span>
            <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c.name_ar}</span>
            ${c.is_bonus ? '<span class="ms-bonus-tag">إضافي</span>' : ''}
          </button>
        `;
      })
      .join('');

  const ringRadius = Math.max(245, Math.round((192 / 2) / Math.tan(Math.PI / Math.max(6, Math.min(12, categories.length)))));
  const carouselStep = 360 / categories.length;

  const renderCarouselItems = () =>
    categories
      .map((c, idx) => {
        const angle = idx * carouselStep;
        const used = usedSet.has(c.slug);
        const active = idx === carouselIdx;
        return `
          <button type="button" class="ms-carousel-item${active ? ' is-active' : ''}${used ? ' is-used' : ''}"
            data-carousel-idx="${idx}"
            style="transform: rotateY(${angle}deg) translateZ(${ringRadius}px)">
            <span style="font-size:30px" aria-hidden="true">${CATEGORY_ICONS[c.icon_key] || '✨'}</span>
            <b style="font-size:13.5px;line-height:1.3">${c.name_ar}</b>
            <small style="font-size:11px;color:var(--text-secondary)">${c.card_type === 'audio' ? 'صوتي' : c.card_type === 'text' ? 'معرفة' : 'بصري'}</small>
          </button>
        `;
      })
      .join('');

  container.innerHTML = `
    <div class="ms-segmented" style="margin-bottom:14px">
      <button type="button" class="ms-seg-btn${viewMode === 'wheel' ? ' is-active' : ''}" data-view="wheel">🎡 عجلة الحظ 3D</button>
      <button type="button" class="ms-seg-btn${viewMode === 'carousel' ? ' is-active' : ''}" data-view="carousel">🎠 كاروسيل 3D</button>
    </div>

    <div class="ms-wheel-stage">
      ${
        viewMode === 'wheel'
          ? `
            <div class="ms-wheel-wrap">
              <div class="ms-wheel-pointer" aria-hidden="true"></div>
              ${buildWheelSvg(categories, usedSet)}
              <button type="button" class="ms-wheel-center-btn" id="msSpinBtn">لف!</button>
            </div>
          `
          : `
            <div class="ms-carousel-viewport">
              <div class="ms-carousel-ring" id="msCarouselRing" style="transform: rotateY(${-carouselIdx * carouselStep}deg)">
                ${renderCarouselItems()}
              </div>
            </div>
            <div style="display:flex;gap:10px">
              <button type="button" class="ms-mini-btn" id="msCarPrev">→ السابق</button>
              <button type="button" class="ms-mini-btn" id="msCarRand">🎲 عشوائي</button>
              <button type="button" class="ms-mini-btn" id="msCarNext">التالي ←</button>
            </div>
          `
      }

      <div class="ms-panel" style="width:100%;margin-bottom:0;text-align:center;padding:14px" id="msPickedBox"></div>

      <button type="button" class="ms-btn-3d" id="msStartStageBtn" style="width:100%;min-height:56px">
        <span>ابدأ المرحلة بهذه الفئة</span>
        <span aria-hidden="true">⚡</span>
      </button>

      <div class="ms-section-head" style="width:100%;margin-top:8px">
        <h2>أو اختر الفئة مباشرة (18 كتالوج)</h2>
        <span class="ms-section-hint">14 أساسية + 4 إضافية</span>
      </div>
      <div class="ms-cat-chips-grid" id="msCatChips">${renderChips()}</div>
    </div>
  `;

  const updatePickedUI = () => {
    const c = categories.find((x) => x.slug === pickedSlug) || categories[0];
    const box = container.querySelector('#msPickedBox');
    if (box) {
      const ico = CATEGORY_ICONS[c.icon_key] || '✨';
      box.innerHTML = `
        <div style="display:inline-flex;align-items:center;gap:8px;justify-content:center;margin-bottom:4px">
          <span style="font-size:24px" aria-hidden="true">${ico}</span>
          <b style="font-size:18px">${c.name_ar}</b>
          ${c.is_bonus ? '<span class="ms-pill is-gold" style="padding:2px 8px;font-size:10.5px">إضافية</span>' : ''}
        </div>
        <div style="font-size:12.5px;color:var(--text-secondary)">${c.description_ar || ''}</div>
      `;
    }
    container.querySelectorAll('[data-cat-slug]').forEach((el) => {
      el.classList.toggle('is-picked', el.dataset.catSlug === pickedSlug);
    });
    const ring = container.querySelector('#msCarouselRing');
    if (ring) {
      ring.style.transform = `rotateY(${-carouselIdx * carouselStep}deg)`;
      ring.querySelectorAll('.ms-carousel-item').forEach((el, i) => {
        el.classList.toggle('is-active', i === carouselIdx);
      });
    }
  };

  updatePickedUI();

  container.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sfx.playClick();
      onToggleView(btn.dataset.view);
    });
  });

  container.querySelectorAll('[data-cat-slug]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (spinning) return;
      sfx.playClick();
      pickedSlug = btn.dataset.catSlug;
      carouselIdx = Math.max(0, categories.findIndex((c) => c.slug === pickedSlug));
      updatePickedUI();
    });
  });

  const spinBtn = container.querySelector('#msSpinBtn');
  if (spinBtn) {
    spinBtn.addEventListener('click', () => {
      if (spinning) return;
      spinning = true;
      const targetCat = available[Math.floor(Math.random() * available.length)];
      const targetIdx = categories.findIndex((c) => c.slug === targetCat.slug);
      const sliceDeg = 360 / categories.length;
      const targetMidAngle = targetIdx * sliceDeg + sliceDeg / 2;
      const desiredMod = (360 - targetMidAngle + 360) % 360;
      const baseSpins = 360 * 5;
      const curMod = ((currentRotDeg % 360) + 360) % 360;
      const delta = ((desiredMod - curMod + 360) % 360) + baseSpins;
      currentRotDeg += delta;

      const svg = container.querySelector('#msWheelSvg');
      if (svg) svg.style.transform = `rotate(${currentRotDeg}deg)`;

      // Tick audio deceleration ticks
      let ticks = 0;
      const tickIv = setInterval(() => {
        if (!container.isConnected) {
          clearInterval(tickIv);
          return;
        }
        ticks++;
        sfx.playWheelTick();
        if (ticks >= 14) clearInterval(tickIv);
      }, 180);

      setTimeout(() => {
        clearInterval(tickIv);
        if (!container.isConnected) return;
        spinning = false;
        pickedSlug = targetCat.slug;
        carouselIdx = targetIdx;
        sfx.playStageIntro();
        updatePickedUI();
      }, 3650);
    });
  }

  const stepCarousel = (delta) => {
    sfx.playWheelTick();
    carouselIdx = (carouselIdx + delta + categories.length) % categories.length;
    pickedSlug = categories[carouselIdx].slug;
    updatePickedUI();
  };

  const prevBtn = container.querySelector('#msCarPrev');
  const nextBtn = container.querySelector('#msCarNext');
  const randBtn = container.querySelector('#msCarRand');
  if (prevBtn) prevBtn.addEventListener('click', () => stepCarousel(-1));
  if (nextBtn) nextBtn.addEventListener('click', () => stepCarousel(1));
  if (randBtn) {
    randBtn.addEventListener('click', () => {
      const targetCat = available[Math.floor(Math.random() * available.length)];
      carouselIdx = categories.findIndex((c) => c.slug === targetCat.slug);
      pickedSlug = targetCat.slug;
      sfx.playStageIntro();
      updatePickedUI();
    });
  }

  container.querySelectorAll('[data-carousel-idx]').forEach((item) => {
    item.addEventListener('click', () => {
      carouselIdx = Number(item.dataset.carouselIdx);
      pickedSlug = categories[carouselIdx].slug;
      sfx.playClick();
      updatePickedUI();
    });
  });

  const startBtn = container.querySelector('#msStartStageBtn');
  if (startBtn) {
    startBtn.addEventListener('click', () => {
      if (spinning) return;
      sfx.playClick();
      onPick(pickedSlug);
    });
  }
}
