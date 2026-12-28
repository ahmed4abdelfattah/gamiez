/**
 * Question Card Renderer — All 4 Card Types inside a 3D Flip Deck:
 *   1) text       — Crisp Arabic knowledge & mental math cards
 *   2) flag/photo — High-clarity 3D-tilt flag/landmark/cuisine cards with onError fallback
 *   3) brand      — Contrasting logo pedestal + industry hint
 *   4) character  — Egyptian cinema/TV portraits + work hint (no spoilers)
 *   5) audio      — Dual-engine audio player + 3D animated equalizer + replay counter
 */

import { attach3DTilt } from '../engine/tilt_and_fx.js';
import { speechPlayer, sfx } from '../engine/audio_sfx.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderQuestionCard({
  onUnavailable,
  hostEl,
  question,
  category,
  questionIndex,
  questionsTotal,
  remainingStackCount = 2
}) {
  const cardType = question.card_type || 'text';
  const showPeek1 = remainingStackCount >= 1;
  const showPeek2 = remainingStackCount >= 2;
  const cleanups = [];

  let mediaMarkup = '';
  if (cardType === 'flag') {
    mediaMarkup = `
      <div class="ms-media-box is-flag ms-tilt-media" data-tilt="1">
        <img src="${esc(question.media_url)}" alt="صورة السؤال" referrerpolicy="no-referrer" loading="eager">
      </div>
    `;
  } else if (cardType === 'photo') {
    mediaMarkup = `
      <div class="ms-media-box is-photo ms-tilt-media" data-tilt="1">
        <img src="${esc(question.media_url)}" alt="صورة السؤال" referrerpolicy="no-referrer" loading="eager">
      </div>
    `;
  } else if (cardType === 'brand') {
    const bg = (question.metadata && question.metadata.brand_bg) || '#0F172A';
    mediaMarkup = `
      <div class="ms-media-box is-brand ms-tilt-media" data-tilt="1" style="background:${esc(bg)}">
        <img src="${esc(question.media_url)}" alt="صورة السؤال" referrerpolicy="no-referrer" loading="eager">
      </div>
    `;
  } else if (cardType === 'character') {
    mediaMarkup = `
      <div class="ms-media-box is-character ms-tilt-media" data-tilt="1">
        <img src="${esc(question.media_url)}" alt="صورة السؤال" referrerpolicy="no-referrer" loading="eager">
      </div>
    `;
  } else if (cardType === 'audio') {
    mediaMarkup = `
      <div class="ms-audio-card">
        <span class="ms-pill is-emerald" style="font-size:11.5px;padding:3px 10px">${esc(question.lang_label_ar || question.lang_code || 'صوتي')}</span>
        <div class="ms-eq-bars" id="msEqBars" aria-hidden="true">
          <span class="ms-eq-bar"></span>
          <span class="ms-eq-bar"></span>
          <span class="ms-eq-bar"></span>
          <span class="ms-eq-bar"></span>
          <span class="ms-eq-bar"></span>
          <span class="ms-eq-bar"></span>
          <span class="ms-eq-bar"></span>
        </div>
        <div class="ms-audio-controls">
          <button type="button" class="ms-audio-play-btn" id="msAudioPlayBtn">
            <span aria-hidden="true">🔊</span>
            <span>شغّل الصوت</span>
          </button>
          <span class="ms-pill" id="msAudioReplayPill" style="font-size:11.5px;padding:4px 10px">مرات التشغيل: 0</span>
        </div>
      </div>
    `;
  }

  hostEl.innerHTML = `
    <div class="ms-card-stack-wrap">
      ${showPeek2 ? '<div class="ms-peek-card ms-peek-2" aria-hidden="true"></div>' : ''}
      ${showPeek1 ? '<div class="ms-peek-card ms-peek-1" aria-hidden="true"></div>' : ''}
      <div class="ms-flip-scene">
        <div class="ms-flip-card is-entering" id="msFlipCard">
          <div class="ms-card-face ms-card-front">
            <div class="ms-q-meta">
              <span class="ms-pill is-cyan" style="padding:3px 10px;font-size:11.5px">${esc(category.name_ar)}</span>
              <span class="ms-section-hint" style="font-variant-numeric:tabular-nums">سؤال ${questionIndex + 1} / ${questionsTotal}</span>
            </div>
            ${mediaMarkup}
            <h2 class="ms-q-text">${esc(question.question_ar)}</h2>
            ${question.hint_ar ? `<p class="ms-q-hint">💡 ${esc(question.hint_ar)}</p>` : ''}
          </div>
          <div class="ms-card-face ms-card-back" id="msCardBack">
            <span class="ms-pill" id="msBackVerdict">الإجابة الصحيحة</span>
            <div class="ms-back-ans-pill" id="msBackAnswer">${esc(question.options_ar[question.correct_index])}</div>
            <p class="ms-back-exp">${esc(question.explanation_ar)}</p>
            <div class="ms-meta-note" id="msBackPoints"></div>
          </div>
        </div>
      </div>
    </div>
  `;

  // Graceful fallback on broken image loads (zero broken-icon boxes!)
  hostEl.querySelectorAll('img').forEach((img) => {
    const fail = () => {
      if (img.isConnected) onUnavailable();
    };
    const timeout = setTimeout(fail, 4500);
    const loaded = () => clearTimeout(timeout);
    img.addEventListener('error', fail, {once:true});
    img.addEventListener('load', loaded, {once:true});
    if (img.complete) {
      loaded();
      if (!img.naturalWidth) queueMicrotask(fail);
    }
    cleanups.push(() => {
      loaded();
      img.removeEventListener('error', fail);
      img.removeEventListener('load', loaded);
    });
  });

  // Attach 3D tilt parallax & specular sheen on visual media cards
  hostEl.querySelectorAll('[data-tilt="1"]').forEach((el) => {
    cleanups.push(attach3DTilt(el, 10));
  });

  // Wire dual-engine audio player + replay counter
  if (cardType === 'audio') {
    const playBtn = hostEl.querySelector('#msAudioPlayBtn');
    const eq = hostEl.querySelector('#msEqBars');
    const replayPill = hostEl.querySelector('#msAudioReplayPill');
    let plays = 0;

    const triggerAudio = () => {
      plays += 1;
      if (replayPill) replayPill.textContent = `مرات التشغيل: ${plays}`;
      sfx.playClick();
      speechPlayer.play(question, ({ playing }) => {
        if (eq) eq.classList.toggle('is-playing', Boolean(playing));
      }).then(result => {
        if (!result.ok && playBtn.isConnected) onUnavailable();
      });
    };

    if (playBtn) {
      playBtn.addEventListener('click', triggerAudio);
    }
    cleanups.push(() => speechPlayer.stop());
  }

  return {
    flipToAnswer({ isCorrect, pointsBreakdown, isTimeout = false }) {
      const card = hostEl.querySelector('#msFlipCard');
      const verdict = hostEl.querySelector('#msBackVerdict');
      const ptsEl = hostEl.querySelector('#msBackPoints');
      if (verdict) {
        if (isTimeout) {
          verdict.className = 'ms-pill is-rose';
          verdict.textContent = '⏰ انتهى الوقت!';
        } else if (isCorrect) {
          verdict.className = 'ms-pill is-emerald';
          verdict.textContent = '✅ إجابة صحيحة!';
        } else {
          verdict.className = 'ms-pill is-rose';
          verdict.textContent = '❌ إجابة خاطئة';
        }
      }
      if (ptsEl && pointsBreakdown) {
        if (isCorrect) {
          const parts = [`أساسي +${pointsBreakdown.base}`];
          if (pointsBreakdown.speed > 0) parts.push(`سرعة +${pointsBreakdown.speed}`);
          if (pointsBreakdown.streak > 0) parts.push(`سلسلة +${pointsBreakdown.streak}`);
          ptsEl.textContent = `المجموع: +${pointsBreakdown.total} نقطة (${parts.join(' · ')})`;
        } else {
          ptsEl.textContent = '0 نقطة في هذه المحاولة';
        }
      }
      if (card) {
        card.classList.remove('is-entering');
        card.classList.add('is-flipped');
      }
    },
    exit(cb) {
      const card = hostEl.querySelector('#msFlipCard');
      if (card) {
        card.classList.remove('is-flipped', 'is-entering');
        card.classList.add('is-exiting');
      }
      const exitTimer = setTimeout(cb, 190);
      cleanups.push(() => clearTimeout(exitTimer));
    },
    cleanup() {
      cleanups.forEach((fn) => fn());
    }
  };
}
