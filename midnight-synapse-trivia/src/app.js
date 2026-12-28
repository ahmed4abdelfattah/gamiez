/**
 * Midnight Synapse — Main Application Controller (Arabic RTL 3D Trivia)
 * Wires Home, Mode/Team Setup, 3D Category Wheel/Carousel, 3D Stage Intro,
 * Gameplay (4 card types + 3D flip + live scoreboard + timer ring),
 * Stage Recap, Sudden-Death Tie-Breaker, and 3D Final Podium.
 */

import {
  createMatchState,
  startStage,
  getActivePlayer,
  recordPlayerAnswer,
  finalizeStage,
  buildStageQuestions
} from './engine/game_state.js';
import { computeMatchStandings, playerMetrics } from './engine/scoring.js';
import { sfx, speechPlayer } from './engine/audio_sfx.js';
import { spawnFloatingPoints, launchConfetti3D } from './engine/tilt_and_fx.js';
import { mountCategorySelector, CATEGORY_ICONS } from './components/category_wheel.js';
import { renderQuestionCard } from './components/question_renderer.js';

const ARABIC_KEYS = ['أ', 'ب', 'ج', 'د'];
const TIMER_CIRCUMFERENCE = 2 * Math.PI * 24;
const HIGH_SCORE_KEY = 'ms_trivia_best_score_v1';

const appEl = document.getElementById('app');
const confettiCanvas = document.getElementById('confettiCanvas');

let DB = null;
const hubLink = `<a class="ms-icon-btn ms-hub" href="../index.html" aria-label="الرجوع إلى العابنا"><img src="../icon-192.png" width="34" height="34" alt=""></a>`;
try { sfx.setMuted(localStorage.getItem('nabd-muted') === '1'); } catch {}

function textVersion(q) {
  return {...q, card_type:'text', question_ar:q.text_prompt || q.question_ar, hint_ar:q.spoken_text || q.hint_ar};
}

let state = null;
let wheelViewMode = 'wheel';
let activeTimerId = null;
let activeCardCtrl = null;
let stopConfettiFn = null;
let stageIntroTimer = null;
let flipTimerId = null;
let remainingSec = 15;
let answerLocked = false;
let lastRenderedScore = { A: 0, B: 0, solo: 0 };

// Draft config on Home/Setup screens
const setupDraft = {
  questionsPerStage: 5,
  mode: 'team',
  turnMode: 'alternating',
  difficulty: 'medium',
  timerSeconds: 15,
  stagesCount: 2,
  fairnessNormalization: true,
  teamAName: 'فريق النجوم',
  teamAColor: '#38BDF8',
  teamBName: 'فريق الصاعقة',
  teamBColor: '#FB7185',
  teamAPlayers: ['أحمد', 'سارة'],
  teamBPlayers: ['عمر', 'ندى'],
  soloPlayers: ['أحمد', 'سارة']
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getBestScore() {
  try {
    return Number(localStorage.getItem(HIGH_SCORE_KEY) || 0) || 0;
  } catch {
    return 0;
  }
}

function saveBestScore(val) {
  try {
    if (val > getBestScore()) localStorage.setItem(HIGH_SCORE_KEY, String(Math.round(val)));
  } catch {}
}

function clearTimers() {
  if (activeTimerId) {
    clearInterval(activeTimerId);
    activeTimerId = null;
  }
  if (stageIntroTimer) {
    clearTimeout(stageIntroTimer);
    stageIntroTimer = null;
  }
  if (flipTimerId) {
    clearTimeout(flipTimerId);
    flipTimerId = null;
  }
  if (activeCardCtrl) {
    activeCardCtrl.cleanup();
    activeCardCtrl = null;
  }
  if (stopConfettiFn) {
    stopConfettiFn();
    stopConfettiFn = null;
  }
  speechPlayer.stop();
}

function animateCountUp(el, from, to, durMs = 480) {
  if (!el) return;
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / durMs);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = String(Math.round(from + (to - from) * eased));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function showStreakToast(text) {
  const el = document.createElement('div');
  el.className = 'ms-streak-toast';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1450);
}

function topBarHtml({ showBack = false, backAction = 'home' } = {}) {
  const best = getBestScore();
  return `
    <header class="ms-topbar">
      <div style="display:flex;align-items:center;gap:8px">
        ${hubLink}
        ${showBack ? `<button type="button" class="ms-icon-btn" id="msBackBtn" data-back="${backAction}" aria-label="رجوع">→</button>` : ''}
        <button type="button" class="ms-icon-btn" id="msMuteBtn" aria-label="كتم أو تشغيل الصوت">${sfx.muted ? '🔇' : '🔊'}</button>
      </div>
      <div class="ms-pill is-gold">
        <span aria-hidden="true">✦</span>
        <span>أعلى نتيجة: <b dir="ltr">${best}</b></span>
      </div>
    </header>
  `;
}

function bindTopBar() {
  const muteBtn = appEl.querySelector('#msMuteBtn');
  if (muteBtn) {
    muteBtn.addEventListener('click', () => {
      sfx.setMuted(!sfx.muted);
      try { localStorage.setItem('nabd-muted', sfx.muted ? '1' : '0'); } catch {}
      muteBtn.textContent = sfx.muted ? '🔇' : '🔊';
      if (!sfx.muted) sfx.playClick();
    });
  }
  appEl.querySelector('.ms-hub')?.addEventListener('click', event => {
    if (state && state.currentStageNumber && state.screen !== 'podium' &&
        !confirm('ترجع للّوبي؟ هتنتهي المسابقة الحالية.')) event.preventDefault();
  });
  const backBtn = appEl.querySelector('#msBackBtn');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      sfx.playClick();
      clearTimers();
      const target = backBtn.dataset.back;
      if (target === 'setup') {
        if (state?.currentStageNumber && !confirm('ترجع للإعدادات وتبدأ مسابقة جديدة؟')) return;
        renderSetup();
        window.scrollTo(0, 0);
      }
      else renderHome();
    });
  }
}

/* ──────────────── 1. HOME SCREEN ──────────────── */
function renderHome() {
  clearTimers();
  state = null;
  window.scrollTo(0, 0);
  appEl.classList.remove('is-play-mode');

  appEl.innerHTML = `
    <section class="ms-screen">
      ${topBarHtml({ showBack: false })}

      <div class="ms-hero">
        <div class="ms-emblem" aria-hidden="true">
          <svg width="38" height="38" viewBox="0 0 38 38" fill="none">
            <path d="M5 19H11L15 8L21 30L26 14L29 19H33" stroke="#38BDF8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="15" cy="8" r="2.6" fill="#FBBF24"/>
            <circle cx="21" cy="30" r="2.6" fill="#34D399"/>
          </svg>
        </div>
        <h1 class="ms-title">نبض المعرفة</h1>
        <p class="ms-subtitle">١٨ فئة • ٦٠ سؤال في كل فئة</p>
      </div>

      <a class="ms-btn-3d is-gold" style="text-decoration:none" href="../trivia.html">العب أونلاين • أفراد أو فرق</a>
      <div class="ms-section-head">
        <h2>على جهاز واحد</h2>
        <span class="ms-section-hint">${DB.questions.length} سؤال جاهز</span>
      </div>

      <div class="ms-grid-2">
        <button type="button" class="ms-select-card${setupDraft.mode === 'team' ? ' is-selected' : ''}" data-mode="team">
          ${setupDraft.mode === 'team' ? '<span class="ms-check-dot">✓</span>' : ''}
          <span class="ms-card-ico" aria-hidden="true">⚔️</span>
          <b>تحدي فريقين</b>
          <small>كوّنوا فريقين وشوفوا مين هيكسب</small>
        </button>

        <button type="button" class="ms-select-card${setupDraft.mode === 'solo' ? ' is-selected' : ''}" data-mode="solo">
          ${setupDraft.mode === 'solo' ? '<span class="ms-check-dot">✓</span>' : ''}
          <span class="ms-card-ico" style="background:rgba(251,191,36,0.14)" aria-hidden="true">🏆</span>
          <b>كل واحد لنفسه</b>
          <small>من ٢ لـ٨ لاعبين على نفس الجهاز</small>
        </button>
      </div>

      <div class="ms-section-head">
        <h2>وقت الإجابة</h2>
        <span class="ms-section-hint">لكل سؤال</span>
      </div>

      <div class="ms-segmented" role="group" aria-label="مستوى الصعوبة">
        <button type="button" class="ms-seg-btn${setupDraft.difficulty === 'easy' ? ' is-active' : ''}" data-diff="easy" data-sec="20">سهل (20 ث)</button>
        <button type="button" class="ms-seg-btn${setupDraft.difficulty === 'medium' ? ' is-active' : ''}" data-diff="medium" data-sec="15">متوسط (15 ث)</button>
        <button type="button" class="ms-seg-btn${setupDraft.difficulty === 'hard' ? ' is-active' : ''}" data-diff="hard" data-sec="12">عبقري (12 ث)</button>
      </div>

      <div class="ms-action-stack">
        <button type="button" class="ms-btn-3d is-gold" id="msGoSetupBtn">جهّز اللاعبين ←</button>
      </div>
      <details class="ms-guide ms-panel">
        <summary>إزاي نلعب؟</summary>
        <p>اكتبوا الأسماء واختاروا من مرحلة لأربع مراحل. لفّوا العجلة أو اختاروا الفئة بنفسكم.</p>
        <p>في التبادل، كل سؤال للاعب واحد. في الوضع المتزامن، مرّروا الموبايل عشان كل واحد يجاوب نفس السؤال قبل ظهور الحل.</p>
        <p>الإجابة الصح بتكسب نقاط، والسرعة والإجابات الصح المتتالية بتزوّدها. النتيجة محفوظة على الجهاز بس.</p>
        <div class="ms-topics">${DB.categories.map(c =>
          `<span class="ms-pill">${CATEGORY_ICONS[c.icon_key] || '✨'} ${esc(c.name_ar)}</span>`
        ).join('')}</div>
      </details>
    </section>
  `;

  bindTopBar();

  appEl.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sfx.playClick();
      setupDraft.mode = btn.dataset.mode;
      renderHome();
    });
  });

  appEl.querySelectorAll('[data-diff]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sfx.playClick();
      setupDraft.difficulty = btn.dataset.diff;
      setupDraft.timerSeconds = Number(btn.dataset.sec);
      renderHome();
    });
  });

  appEl.querySelector('#msGoSetupBtn').addEventListener('click', () => {
    sfx.playClick();
    renderSetup();
    window.scrollTo(0, 0);
  });
}

/* ──────────────── 2. MODE & TEAM SETUP ──────────────── */
function renderSetup() {
  state = null;
  clearTimers();
  appEl.classList.remove('is-play-mode');

  const isTeam = setupDraft.mode === 'team';

  appEl.innerHTML = `
    <section class="ms-screen">
      ${topBarHtml({ showBack: true, backAction: 'home' })}

      <div style="margin-bottom:14px">
        <h1 class="ms-title" style="font-size:24px">${isTeam ? 'جهّز الفريقين' : 'إعداد اللاعبين (فردي)'}</h1>
        <p class="ms-subtitle" style="margin:0;text-align:right">اختاروا الأسماء وعدد المراحل والأسئلة</p>
      </div>

      ${
        isTeam
          ? `
        <div class="ms-grid-2 ms-teams" style="margin-bottom:14px">
          <div class="ms-team-box" style="border-color:${esc(setupDraft.teamAColor)}66">
            <div class="ms-team-header">
              <input type="color" class="ms-color-swatch" id="msTeamAColor" value="${esc(setupDraft.teamAColor)}" aria-label="لون الفريق أ">
              <input type="text" class="ms-input" id="msTeamAName" value="${esc(setupDraft.teamAName)}" maxlength="20" aria-label="اسم الفريق أ">
            </div>
            <div id="msTeamAList" style="display:flex;flex-direction:column;gap:6px">
              ${setupDraft.teamAPlayers
                .map(
                  (nm, i) => `
                  <div class="ms-player-chip-row">
                    <input type="text" class="ms-input" data-team-p="A" data-idx="${i}" value="${esc(nm)}" maxlength="18" placeholder="لاعب ${i + 1}">
                    ${setupDraft.teamAPlayers.length > 1 ? `<button type="button" class="ms-mini-btn is-danger" data-del-p="A" data-idx="${i}" aria-label="حذف">✕</button>` : ''}
                  </div>
                `
                )
                .join('')}
            </div>
            ${setupDraft.teamAPlayers.length < 4 ? `<button type="button" class="ms-mini-btn" id="msAddTeamA">+ لاعب للفريق أ</button>` : ''}
          </div>

          <div class="ms-team-box" style="border-color:${esc(setupDraft.teamBColor)}66">
            <div class="ms-team-header">
              <input type="color" class="ms-color-swatch" id="msTeamBColor" value="${esc(setupDraft.teamBColor)}" aria-label="لون الفريق ب">
              <input type="text" class="ms-input" id="msTeamBName" value="${esc(setupDraft.teamBName)}" maxlength="20" aria-label="اسم الفريق ب">
            </div>
            <div id="msTeamBList" style="display:flex;flex-direction:column;gap:6px">
              ${setupDraft.teamBPlayers
                .map(
                  (nm, i) => `
                  <div class="ms-player-chip-row">
                    <input type="text" class="ms-input" data-team-p="B" data-idx="${i}" value="${esc(nm)}" maxlength="18" placeholder="لاعب ${i + 1}">
                    ${setupDraft.teamBPlayers.length > 1 ? `<button type="button" class="ms-mini-btn is-danger" data-del-p="B" data-idx="${i}" aria-label="حذف">✕</button>` : ''}
                  </div>
                `
                )
                .join('')}
            </div>
            ${setupDraft.teamBPlayers.length < 4 ? `<button type="button" class="ms-mini-btn" id="msAddTeamB">+ لاعب للفريق ب</button>` : ''}
          </div>
        </div>
      `
          : `
        <div class="ms-panel">
          <div id="msSoloList" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;margin-bottom:10px">
            ${setupDraft.soloPlayers
              .map(
                (nm, i) => `
                <div class="ms-player-chip-row">
                  <input type="text" class="ms-input" data-solo-p="${i}" value="${esc(nm)}" maxlength="18" placeholder="لاعب ${i + 1}">
                  ${setupDraft.soloPlayers.length > 2 ? `<button type="button" class="ms-mini-btn is-danger" data-del-solo="${i}" aria-label="حذف">✕</button>` : ''}
                </div>
              `
              )
              .join('')}
          </div>
          ${setupDraft.soloPlayers.length < 8 ? `<button type="button" class="ms-mini-btn" id="msAddSolo" style="width:100%">+ إضافة لاعب (حتى 8 لاعبين)</button>` : ''}
        </div>
      `
      }

      <div class="ms-panel">
        <label class="ms-toggle-row">
          <b>عدد الأسئلة لكل مرحلة</b>
          <select id="msQuestionsPerStage" class="ms-input" style="width:90px">
            ${Array.from({length:60},(_,i)=>`<option${setupDraft.questionsPerStage===i+1?' selected':''}>${i+1}</option>`).join('')}
          </select>
        </label>
        <div class="ms-toggle-row">
          <div>
            <b style="font-size:14px">عدد المراحل</b>
            <div style="font-size:12px;color:var(--text-secondary)">كل مرحلة من فئة تختاروها</div>
          </div>
          <div class="ms-segmented" style="width:168px;min-height:44px">
            ${[1, 2, 3, 4].map((n) => `<button type="button" class="ms-seg-btn${setupDraft.stagesCount === n ? ' is-active' : ''}" data-stages="${n}" style="min-height:36px">${n}</button>`).join('')}
          </div>
        </div>

        <div class="ms-toggle-row">
          <div>
            <b style="font-size:14px">نظام الدور</b>
            <div style="font-size:12px;color:var(--text-secondary)">تبادل الأدوار أو الكل يجاوب نفس السؤال بالتناوب السريع</div>
          </div>
          <div class="ms-segmented" style="width:168px;min-height:44px">
            <button type="button" class="ms-seg-btn${setupDraft.turnMode === 'alternating' ? ' is-active' : ''}" data-turn="alternating" style="min-height:36px;font-size:11.5px">تبادل</button>
            <button type="button" class="ms-seg-btn${setupDraft.turnMode === 'simultaneous' ? ' is-active' : ''}" data-turn="simultaneous" style="min-height:36px;font-size:11.5px">متزامن</button>
          </div>
        </div>

        ${
          isTeam
            ? `
          <div class="ms-toggle-row">
            <div>
              <b style="font-size:14px">عدالة الفرق غير المتساوية</b>
              <div style="font-size:12px;color:var(--text-secondary)">بنحسب متوسط نقاط الفريق الأصغر ونضربه في عدد لاعبي الفريق الأكبر</div>
            </div>
            <label class="ms-switch">
              <input type="checkbox" id="msFairnessToggle"${setupDraft.fairnessNormalization ? ' checked' : ''}>
              <span class="ms-switch-slider"></span>
            </label>
          </div>
        `
            : ''
        }
      </div>

      <div class="ms-action-stack">
        <button type="button" class="ms-btn-3d" id="msLaunchWheelBtn">
          <span>اختار فئة الأسئلة</span>
          <span aria-hidden="true">🎡</span>
        </button>
      </div>
    </section>
  `;

  bindTopBar();

  appEl.querySelector('#msQuestionsPerStage').onchange = e => { setupDraft.questionsPerStage = Number(e.target.value); };
  const syncTeamInputs = () => {
    const aName = appEl.querySelector('#msTeamAName');
    const bName = appEl.querySelector('#msTeamBName');
    const aCol = appEl.querySelector('#msTeamAColor');
    const bCol = appEl.querySelector('#msTeamBColor');
    if (aName) setupDraft.teamAName = aName.value;
    if (bName) setupDraft.teamBName = bName.value;
    if (aCol) setupDraft.teamAColor = aCol.value;
    if (bCol) setupDraft.teamBColor = bCol.value;
    appEl.querySelectorAll('[data-team-p]').forEach((inp) => {
      const t = inp.dataset.teamP;
      const i = Number(inp.dataset.idx);
      if (t === 'A') setupDraft.teamAPlayers[i] = inp.value;
      else setupDraft.teamBPlayers[i] = inp.value;
    });
    appEl.querySelectorAll('[data-solo-p]').forEach((inp) => {
      setupDraft.soloPlayers[Number(inp.dataset.soloP)] = inp.value;
    });
  };

  appEl.querySelectorAll('input[type="text"], input[type="color"]').forEach((inp) => {
    inp.addEventListener('input', syncTeamInputs);
  });

  appEl.querySelectorAll('[data-stages]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncTeamInputs();
      sfx.playClick();
      setupDraft.stagesCount = Number(btn.dataset.stages);
      renderSetup();
    });
  });

  appEl.querySelectorAll('[data-turn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncTeamInputs();
      sfx.playClick();
      setupDraft.turnMode = btn.dataset.turn;
      renderSetup();
    });
  });

  const fairChk = appEl.querySelector('#msFairnessToggle');
  if (fairChk) {
    fairChk.addEventListener('change', () => {
      setupDraft.fairnessNormalization = fairChk.checked;
    });
  }

  const addA = appEl.querySelector('#msAddTeamA');
  if (addA) {
    addA.addEventListener('click', () => {
      syncTeamInputs();
      setupDraft.teamAPlayers.push(`لاعب ${setupDraft.teamAPlayers.length + 1}`);
      renderSetup();
    });
  }
  const addB = appEl.querySelector('#msAddTeamB');
  if (addB) {
    addB.addEventListener('click', () => {
      syncTeamInputs();
      setupDraft.teamBPlayers.push(`لاعب ${setupDraft.teamBPlayers.length + 1}`);
      renderSetup();
    });
  }
  const addSolo = appEl.querySelector('#msAddSolo');
  if (addSolo) {
    addSolo.addEventListener('click', () => {
      syncTeamInputs();
      setupDraft.soloPlayers.push(`لاعب ${setupDraft.soloPlayers.length + 1}`);
      renderSetup();
    });
  }

  appEl.querySelectorAll('[data-del-p]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncTeamInputs();
      const idx = Number(btn.dataset.idx);
      if (btn.dataset.delP === 'A') setupDraft.teamAPlayers.splice(idx, 1);
      else setupDraft.teamBPlayers.splice(idx, 1);
      renderSetup();
    });
  });

  appEl.querySelectorAll('[data-del-solo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncTeamInputs();
      setupDraft.soloPlayers.splice(Number(btn.dataset.delSolo), 1);
      renderSetup();
    });
  });

  appEl.querySelector('#msLaunchWheelBtn').addEventListener('click', () => {
    syncTeamInputs();
    sfx.playClick();

    let players;
    if (isTeam) {
      const teamA = setupDraft.teamAPlayers.map((n, i) => ({
        id: `a_${i + 1}`,
        name: (n || '').trim() || `نجم ${i + 1}`,
        avatar: ['⚡', '🚀', '🌟', '🎯'][i % 4],
        teamSlot: 'A'
      }));
      const teamB = setupDraft.teamBPlayers.map((n, i) => ({
        id: `b_${i + 1}`,
        name: (n || '').trim() || `صاعقة ${i + 1}`,
        avatar: ['🔥', '💎', '👑', '🧠'][i % 4],
        teamSlot: 'B'
      }));
      players = [];
      const maxLen = Math.max(teamA.length, teamB.length);
      for (let i = 0; i < maxLen; i++) {
        if (i < teamA.length) players.push(teamA[i]);
        if (i < teamB.length) players.push(teamB[i]);
      }
    } else {
      players = setupDraft.soloPlayers.map((n, i) => ({
        id: `s_${i + 1}`,
        name: (n || '').trim() || `لاعب ${i + 1}`,
        avatar: ['🧠', '⚡', '🚀', '🔥', '💎', '🎯', '🌟', '👑'][i % 8]
      }));
    }

    state = createMatchState({
      mode: setupDraft.mode,
      turnMode: setupDraft.turnMode,
      stagesCount: setupDraft.stagesCount,
      questionsPerStage: setupDraft.questionsPerStage,
      timerSeconds: setupDraft.timerSeconds,
      fairnessNormalization: setupDraft.fairnessNormalization,
      difficulty: setupDraft.difficulty,
      teams: {
        A: { name: setupDraft.teamAName.trim() || 'فريق النجوم', color: setupDraft.teamAColor },
        B: { name: setupDraft.teamBName.trim() || 'فريق الصاعقة', color: setupDraft.teamBColor }
      },
      players
    });
    lastRenderedScore = { A: 0, B: 0, solo: 0 };
    renderWheel();
  });
}

/* ──────────────── 3. 3D CATEGORY WHEEL / CAROUSEL ──────────────── */
function renderWheel() {
  window.scrollTo(0, 0);
  clearTimers();
  appEl.classList.remove('is-play-mode');
  state.screen = 'wheel';

  const nextStageNum = state.currentStageNumber + 1;
  appEl.innerHTML = `
    <section class="ms-screen">
      ${topBarHtml({ showBack: true, backAction: 'setup' })}
      <div style="text-align:center;margin-bottom:12px">
        <span class="ms-pill is-cyan" style="margin-bottom:6px">المرحلة ${nextStageNum} من ${state.stagesCount}</span>
        <h1 class="ms-title" style="font-size:23px">اختار فئة المرحلة</h1>
        <p class="ms-subtitle">${navigator.onLine ? 'لفّ العجلة أو اختار فئة من القائمة' : 'من غير إنترنت • الصور والصوت ليهم بديل مكتوب'}</p>
      </div>
      <div id="msWheelMount"></div>
    </section>
  `;

  bindTopBar();
  mountCategorySelector({
    container: appEl.querySelector('#msWheelMount'),
    categories: DB.categories,
    usedCategories: state.usedCategories,
    viewMode: wheelViewMode,
    onToggleView: (mode) => {
      wheelViewMode = mode;
      renderWheel();
    },
    onPick: (slug) => {
      if (!DB.categories.some(c => c.slug === slug)) {
        renderWheel();
        return;
      }
      startStage(state, DB, slug);
      if (!navigator.onLine) state.stageQuestions = state.stageQuestions.map(textVersion);
      renderStageIntro();
    }
  });
}

/* ──────────────── 4. 3D STAGE INTRO BANNER ──────────────── */
function renderStageIntro() {
  window.scrollTo(0, 0);
  clearTimers();
  sfx.playStageIntro();
  appEl.classList.add('is-play-mode');
  const cat = state.selectedCategory;

  appEl.innerHTML = `
    <section class="ms-screen ms-stage-banner" style="justify-content:center;min-height:80dvh;display:flex;flex-direction:column;align-items:center">
      <div class="ms-panel ms-stage-banner-card" style="width:100%;max-width:440px;padding:34px 24px;border-color:${esc(cat.accent_color || '#38BDF8')}88;box-shadow:var(--shadow-cta-glow)">
        <span class="ms-pill is-gold" style="margin-bottom:14px">المرحلة ${state.currentStageNumber} - ${state.questionsPerStage} أسئلة</span>
        <div style="font-size:56px;margin:8px 0" aria-hidden="true">${CATEGORY_ICONS[cat.icon_key] || '✨'}</div>
        <h1 class="ms-title" style="font-size:28px;margin-bottom:6px">${esc(cat.name_ar)}</h1>
        <p class="ms-subtitle" style="margin-bottom:24px">${esc(cat.description_ar || '')}</p>
        <button type="button" class="ms-btn-3d" id="msBeginQuestionsBtn" style="width:100%">
          <span>ابدأ الأسئلة الآن</span>
          <span aria-hidden="true">🚀</span>
        </button>
      </div>
    </section>
  `;

  const go = () => {
    clearTimers();
    state.screen = 'play';
    renderGameplay();
  };
  appEl.querySelector('#msBeginQuestionsBtn').addEventListener('click', go);
  stageIntroTimer = setTimeout(go, 1900);
}

/* ──────────────── 5. GAMEPLAY SCREEN (3D DECK + HUD + TIMER) ──────────────── */
function renderGameplay() {
  window.scrollTo(0, 0);
  clearTimers();
  appEl.classList.add('is-play-mode');
  answerLocked = false;

  const isTieBreaker = state.screen === 'tie_breaker';
  const question = isTieBreaker ? state.tieBreakerQuestion : state.stageQuestions[state.questionIndex];
  const cat = isTieBreaker || question.category_slug !== state.selectedCategory.slug
    ? DB.categories.find((c) => c.slug === question.category_slug) || state.selectedCategory
    : state.selectedCategory;
  const activePlayer = isTieBreaker && state.mode === 'solo'
    ? state.players.find(p => p.id === state.finalists[state.tieBreakerStep])
    : getActivePlayer(state);
  const totalQ = isTieBreaker ? 1 : state.stageQuestions.length;
  const curIdx = isTieBreaker ? 0 : state.questionIndex;
  const remainingStack = Math.max(0, totalQ - curIdx - 1);
  remainingSec = state.timerSeconds;

  const teamBarHtml =
    state.mode === 'team'
      ? `
      <div class="ms-live-teams">
        <div class="ms-team-score-pill${activePlayer.teamSlot === 'A' ? ' is-turn' : ''}" id="msTeamAPill" style="color:${esc(state.teams.A.color)};border-color:${esc(state.teams.A.color)}66">
          <span class="ms-team-score-name" style="color:var(--text-primary)">${esc(state.teams.A.name)}</span>
          <span class="ms-team-score-num" id="liveTeamAScore">${lastRenderedScore.A}</span>
        </div>
        <span class="ms-vs-badge">VS</span>
        <div class="ms-team-score-pill${activePlayer.teamSlot === 'B' ? ' is-turn' : ''}" id="msTeamBPill" style="color:${esc(state.teams.B.color)};border-color:${esc(state.teams.B.color)}66">
          <span class="ms-team-score-name" style="color:var(--text-primary)">${esc(state.teams.B.name)}</span>
          <span class="ms-team-score-num" id="liveTeamBScore">${lastRenderedScore.B}</span>
        </div>
      </div>
    `
      : '';

  const turnColor =
    state.mode === 'team' && activePlayer.teamSlot ? state.teams[activePlayer.teamSlot].color : '#38BDF8';

  appEl.innerHTML = `
    <section class="ms-screen">
      ${teamBarHtml}

      <div class="ms-hud">
        <div class="ms-hud-right">
          <button type="button" class="ms-icon-btn" id="msExitGameBtn" aria-label="إنهاء المسابقة">✕</button>
          <div class="ms-pill" id="msPlayerScorePill">
            <span aria-hidden="true">${esc(activePlayer.avatar)}</span>
            <span id="liveSoloScore">${activePlayer.totalPoints}</span>
            <small style="color:var(--text-secondary);font-size:10.5px">نقطة</small>
          </div>
        </div>

        <div class="ms-timer-ring" id="msTimerRing" aria-label="المؤقت">
          <svg viewBox="0 0 56 56">
            <circle class="ms-timer-track" cx="28" cy="28" r="24"></circle>
            <circle class="ms-timer-progress" id="msTimerProgress" cx="28" cy="28" r="24"
              stroke-dasharray="${TIMER_CIRCUMFERENCE.toFixed(2)}"
              stroke-dashoffset="0"></circle>
          </svg>
          <span class="ms-timer-num" id="msTimerNum">${remainingSec}</span>
        </div>

        <div class="ms-hud-left">
          <div class="ms-pill${activePlayer.currentStreak >= 2 ? ' is-gold' : ''}" id="msStreakPill">
            <span class="ms-streak-crystal" id="msStreakCrystal" aria-hidden="true">✦</span>
            <span dir="ltr">×${activePlayer.currentStreak}</span>
          </div>
        </div>
      </div>

      ${
        isTieBreaker
          ? `<div class="ms-turn-banner"><span class="ms-pill is-gold">⚡ سؤال كسر التعادل الحاسم — الدور: ${esc(activePlayer.name)}</span></div>`
          : `
        <div class="ms-step-bar" style="grid-template-columns:repeat(${totalQ},minmax(0,1fr));gap:${totalQ>24?1:4}px" aria-label="تقدم المرحلة">
          ${Array.from({ length: totalQ }, (_, i) => `<div class="ms-step-seg${i < curIdx ? ' is-done' : i === curIdx ? ' is-active' : ''}"></div>`).join('')}
        </div>
        <div class="ms-turn-banner">
          <span class="ms-pill" style="border-color:${esc(turnColor)}88">
            <span>دور:</span>
            <b style="color:${esc(turnColor)}">${esc(activePlayer.name)}</b>
            ${state.mode === 'team' ? `<small style="color:var(--text-secondary)">(${esc(state.teams[activePlayer.teamSlot].name)})</small>` : ''}
            ${state.turnMode === 'simultaneous' ? `<small style="color:var(--cyan)">• ${state.simultaneousQueueIdx + 1}/${state.players.length}</small>` : ''}
          </span>
        </div>
      `
      }

      <div id="msQuestionHost"></div>

      <div class="ms-options-grid" id="msOptionsGrid">
        ${question.options_ar
          .map(
            (opt, i) => `
            <button type="button" class="ms-opt ms-opt-enter" data-opt-idx="${i}" style="animation-delay:${90 + i * 30}ms">
              <span class="ms-opt-key">${ARABIC_KEYS[i]}</span>
              <span class="ms-opt-label">${esc(opt)}</span>
              <span class="ms-opt-status" aria-hidden="true"></span>
            </button>
          `
          )
          .join('')}
      </div>

      <div id="msPostAnswerBar" style="margin-top:14px;display:none">
        <button type="button" class="ms-btn-3d" id="msNextBtn" style="width:100%;min-height:54px">
          <span>${isTieBreaker ? (state.tieBreakerStep === 0 ? 'دور الطرف الثاني في كسر التعادل ←' : 'إعلان الفائز النهائي ←') : state.questionIndex + 1 < state.stageQuestions.length ? 'السؤال التالي ←' : 'عرض نتائج المرحلة ←'}</span>
        </button>
      </div>
    </section>
  `;

  if (state.mode === 'team') {
    const aEl = appEl.querySelector('#liveTeamAScore');
    const bEl = appEl.querySelector('#liveTeamBScore');
    if (!state.simultaneousQueueIdx && lastRenderedScore.A !== state.teams.A.cumulativeScore) {
      animateCountUp(aEl, lastRenderedScore.A, state.teams.A.cumulativeScore, 420);
      lastRenderedScore.A = state.teams.A.cumulativeScore;
    }
    if (!state.simultaneousQueueIdx && lastRenderedScore.B !== state.teams.B.cumulativeScore) {
      animateCountUp(bEl, lastRenderedScore.B, state.teams.B.cumulativeScore, 420);
      lastRenderedScore.B = state.teams.B.cumulativeScore;
    }
  }

  appEl.querySelector('#msExitGameBtn').addEventListener('click', () => {
    if (!confirm('تنهي المسابقة وترجع لاختيار طريقة اللعب؟')) return;
    sfx.playClick();
    clearTimers();
    renderHome();
  });

  activeCardCtrl = renderQuestionCard({
    hostEl: appEl.querySelector('#msQuestionHost'),
    question,
    category: cat,
    questionIndex: curIdx,
    questionsTotal: totalQ,
    remainingStackCount: Math.min(2, remainingStack),
    onUnavailable() {
      if (answerLocked || !appEl.querySelector('#msQuestionHost')) return;
      if (isTieBreaker) state.tieBreakerQuestion = textVersion(question);
      else state.stageQuestions[state.questionIndex] = textVersion(question);
      renderGameplay();
      showStreakToast('الوسائط مش متاحة، كمّل بنص السؤال');
    }
  });

  // Start Countdown Timer Ring
  const totalSec = state.timerSeconds;
  const startedAt = performance.now();
  const ringEl = appEl.querySelector('#msTimerRing');
  const progEl = appEl.querySelector('#msTimerProgress');
  const numEl = appEl.querySelector('#msTimerNum');
  let lastWholeSec = totalSec;

  const updateTimerUi = () => {
    const elapsedSec = (performance.now() - startedAt) / 1000;
    remainingSec = Math.max(0, totalSec - elapsedSec);
    const ratio = remainingSec / totalSec;
    if (progEl) progEl.style.strokeDashoffset = String(TIMER_CIRCUMFERENCE * (1 - ratio));
    const ceilSec = Math.ceil(remainingSec);
    if (numEl) numEl.textContent = String(ceilSec);
    if (ringEl) {
      ringEl.classList.toggle('is-warn', ratio <= 0.4 && ratio > 0.2);
      ringEl.classList.toggle('is-crit', ratio <= 0.2);
    }
    if (ceilSec < lastWholeSec && ceilSec > 0 && ceilSec <= 5) {
      lastWholeSec = ceilSec;
      sfx.playTick(ceilSec <= 3);
    }
    if (remainingSec <= 0 && !answerLocked) {
      handleAnswer(-1, true);
    }
  };

  activeTimerId = setInterval(updateTimerUi, 100);
  updateTimerUi();

  const handleAnswer = (selectedIdx, isTimeout = false) => {
    if (answerLocked) return;
    remainingSec = Math.max(0, totalSec - (performance.now() - startedAt) / 1000);
    if (!remainingSec) { isTimeout = true; selectedIdx = -1; }
    answerLocked = true;
    clearInterval(activeTimerId);
    activeTimerId = null;

    const isCorrect = !isTimeout && selectedIdx === question.correct_index;

    // Simultaneous mode: hold feedback until every player submits for this question
    if (!isTieBreaker && state.turnMode === 'simultaneous') {
      const res = recordPlayerAnswer(state, {
        playerId: activePlayer.id,
        selectedIndex: selectedIdx,
        isCorrect,
        remainingSec,
        totalSec
      });
      state.simultaneousResponses.push(res);
      sfx.playClick();

      if (state.simultaneousQueueIdx + 1 < state.players.length) {
        state.simultaneousQueueIdx += 1;
        renderGameplay();
        return;
      }
      // Last player answered — reveal question back & summary!
      state.simultaneousQueueIdx = 0;
      const correctCount = state.simultaneousResponses.filter(r => r.isCorrect).length;
      const lastRes = state.simultaneousResponses[state.simultaneousResponses.length - 1];
      state.simultaneousResponses = [];
      if (state.mode === 'team') {
        const aEl = appEl.querySelector('#liveTeamAScore');
        const bEl = appEl.querySelector('#liveTeamBScore');
        if (!state.simultaneousQueueIdx && lastRenderedScore.A !== state.teams.A.cumulativeScore) {
          animateCountUp(aEl, lastRenderedScore.A, state.teams.A.cumulativeScore, 460);
          lastRenderedScore.A = state.teams.A.cumulativeScore;
        }
        if (!state.simultaneousQueueIdx && lastRenderedScore.B !== state.teams.B.cumulativeScore) {
          animateCountUp(bEl, lastRenderedScore.B, state.teams.B.cumulativeScore, 460);
          lastRenderedScore.B = state.teams.B.cumulativeScore;
        }
      }
      const soloScoreEl = appEl.querySelector('#liveSoloScore');
      if (soloScoreEl) soloScoreEl.textContent = String(activePlayer.totalPoints);
      activeCardCtrl.flipToAnswer({ isCorrect: lastRes.isCorrect, pointsBreakdown: null });
      appEl.querySelector('#msBackVerdict').textContent = `إجابات صح: ${correctCount} من ${state.players.length}`;
      appEl.querySelectorAll('.ms-opt').forEach((btn, i) => {
        btn.disabled = true;
        if (i === question.correct_index) btn.classList.add('is-correct');
        else btn.classList.add('is-dim');
      });
      appEl.querySelector('#msPostAnswerBar').style.display = 'block';
      appEl.querySelector('#msNextBtn').addEventListener('click', advanceAfterQuestion, { once: true });
      return;
    }

    // Standard alternating mode or tie-breaker
    const outcome = recordPlayerAnswer(state, {
      playerId: activePlayer.id,
      selectedIndex: selectedIdx,
      isCorrect,
      remainingSec,
      totalSec
    });

    if (isTieBreaker) {
      state.tieBreakerResults.push({
        slot: activePlayer.teamSlot || activePlayer.id,
        playerName: activePlayer.name,
        isCorrect,
        responseMs: outcome.responseMs
      });
    }

    const optButtons = appEl.querySelectorAll('.ms-opt');
    optButtons.forEach((btn, i) => {
      btn.disabled = true;
      const st = btn.querySelector('.ms-opt-status');
      if (i === selectedIdx && isCorrect) {
        btn.classList.add('is-correct');
        if (st) st.textContent = '✓';
      } else if (i === selectedIdx && !isCorrect) {
        btn.classList.add('is-wrong');
        if (st) st.textContent = '✕';
      } else if (i === question.correct_index && !isCorrect) {
        btn.classList.add('is-reveal');
        if (st) st.textContent = '✓';
      } else {
        btn.classList.add('is-dim');
      }
    });

    const targetHud =
      state.mode === 'team'
        ? appEl.querySelector(activePlayer.teamSlot === 'A' ? '#msTeamAPill' : '#msTeamBPill')
        : appEl.querySelector('#msPlayerScorePill');

    if (isCorrect) {
      sfx.playCorrect();
      const clickedBtn = optButtons[selectedIdx];
      spawnFloatingPoints({
        originEl: clickedBtn,
        targetEl: targetHud,
        text: `+${outcome.total}`,
        subText: outcome.speed > 0 ? `+${outcome.speed} سرعة` : 'إجابة صحيحة',
        variant: outcome.milestone ? 'gold' : 'correct'
      });

      const crystal = appEl.querySelector('#msStreakCrystal');
      if (outcome.milestone && crystal) {
        sfx.playStreak();
        crystal.classList.add('is-milestone');
        showStreakToast(`🔥 سلسلة متتالية ×${outcome.milestone}!`);
      }

      if (state.mode === 'team') {
        const scoreEl = appEl.querySelector(activePlayer.teamSlot === 'A' ? '#liveTeamAScore' : '#liveTeamBScore');
        const newTotal = state.teams[activePlayer.teamSlot].cumulativeScore;
        animateCountUp(scoreEl, lastRenderedScore[activePlayer.teamSlot], newTotal, 460);
        lastRenderedScore[activePlayer.teamSlot] = newTotal;
      }
      const soloScoreEl = appEl.querySelector('#liveSoloScore');
      if (soloScoreEl) soloScoreEl.textContent = String(activePlayer.totalPoints);
    } else {
      sfx.playWrong();
    }

    // Flip 3D card smoothly to reveal explanation & point breakdown
    flipTimerId = setTimeout(() => {
      flipTimerId = null;
      if (activeCardCtrl) {
        activeCardCtrl.flipToAnswer({ isCorrect, pointsBreakdown: outcome, isTimeout });
      }
    }, 340);

    const postBar = appEl.querySelector('#msPostAnswerBar');
    if (postBar) postBar.style.display = 'block';
    const nextBtn = appEl.querySelector('#msNextBtn');
    if (nextBtn) nextBtn.addEventListener('click', advanceAfterQuestion, { once: true });
  };

  appEl.querySelectorAll('.ms-opt').forEach((btn) => {
    btn.addEventListener('click', () => handleAnswer(Number(btn.dataset.optIdx), false));
  });
}

function advanceAfterQuestion() {
  sfx.playClick();
  if (state.screen === 'tie_breaker') {
    if (state.tieBreakerStep === 0) {
      const prevId = state.tieBreakerQuestion && state.tieBreakerQuestion.id;
      const unusedPool = DB.questions.filter(
        (q) => q.card_type === 'text' && q.id !== prevId && !state.usedQuestionIds.includes(q.id)
      );
      const fallbackPool = DB.questions.filter((q) => q.card_type === 'text' && q.id !== prevId);
      const pool = unusedPool.length ? unusedPool : fallbackPool;
      if (pool.length) {
        state.tieBreakerQuestion = pool[Math.floor(Math.random() * pool.length)];
      }
      state.tieBreakerStep = 1;
      renderGameplay();
    } else {
      const [r1, r2] = state.tieBreakerResults;
      if (r1.isCorrect && !r2.isCorrect) state.tieBreakerWinner = r1.slot;
      else if (!r1.isCorrect && r2.isCorrect) state.tieBreakerWinner = r2.slot;
      else state.tieBreakerWinner = r1.responseMs <= r2.responseMs ? r1.slot : r2.slot;
      renderPodium();
    }
    return;
  }

  state.activePlayerTurnIndex = (state.activePlayerTurnIndex + 1) % state.players.length;
  if (state.questionIndex + 1 < state.stageQuestions.length) {
    state.questionIndex += 1;
    if (activeCardCtrl) {
      activeCardCtrl.exit(() => renderGameplay());
    } else {
      renderGameplay();
    }
  } else {
    finalizeStage(state);
    lastRenderedScore.A = state.teams.A.cumulativeScore;
    lastRenderedScore.B = state.teams.B.cumulativeScore;
    renderStageRecap();
  }
}

/* ──────────────── 6. STAGE RECAP SCOREBOARD ──────────────── */
function renderStageRecap() {
  window.scrollTo(0, 0);
  clearTimers();
  appEl.classList.remove('is-play-mode');
  const sum = state.lastStageSummary;
  const isFinalStage = state.currentStageNumber >= state.stagesCount;

  if (state.mode === 'team') {
    const tot = Math.max(1, state.teams.A.cumulativeScore + state.teams.B.cumulativeScore);
    const pctA = Math.round((state.teams.A.cumulativeScore / tot) * 100);
    const pctB = 100 - pctA;
    const winLabel =
      sum.winnerSlot === 'A'
        ? `🏆 فاز بالمرحلة: ${esc(state.teams.A.name)} (+50 نقطة)`
        : sum.winnerSlot === 'B'
          ? `🏆 فاز بالمرحلة: ${esc(state.teams.B.name)} (+50 نقطة)`
          : '🤝 تعادل في هذه المرحلة!';

    appEl.innerHTML = `
      <section class="ms-screen">
        ${topBarHtml({ showBack: false })}
        <div style="text-align:center;margin-bottom:14px">
          <span class="ms-pill is-gold">ملخص المرحلة ${sum.stageNumber} — ${esc(sum.categoryNameAr)}</span>
          <h1 class="ms-title" style="font-size:24px;margin-top:8px">${winLabel}</h1>
        </div>

        <div class="ms-panel ms-results-hero">
          <div class="ms-grid-2" style="text-align:center">
            <div>
              <small style="color:var(--text-secondary)">${esc(state.teams.A.name)}</small>
              <div class="ms-final-score" style="color:${esc(state.teams.A.color)}">${state.teams.A.cumulativeScore}</div>
              <small class="ms-pill is-cyan" style="margin-top:4px">المرحلة: +${sum.teamAFinalStage}</small>
            </div>
            <div>
              <small style="color:var(--text-secondary)">${esc(state.teams.B.name)}</small>
              <div class="ms-final-score" style="color:${esc(state.teams.B.color)}">${state.teams.B.cumulativeScore}</div>
              <small class="ms-pill is-rose" style="margin-top:4px">المرحلة: +${sum.teamBFinalStage}</small>
            </div>
          </div>

          <div class="ms-tug-bar" aria-label="نسبة تقدم الفريقين">
            <div class="ms-tug-seg" style="width:${pctA}%;background:${esc(state.teams.A.color)}"></div>
            <div class="ms-tug-seg" style="width:${pctB}%;background:${esc(state.teams.B.color)}"></div>
          </div>

          ${
            sum.fairnessApplied
              ? `<div class="ms-pill is-gold" style="width:100%;justify-content:center;font-size:12px">⚖️ تم تفعيل موازنة النقاط (${sum.countA} ضد ${sum.countB}): خام (${sum.teamARaw}–${sum.teamBRaw}) → بعد الموازنة (${sum.teamANormalized}–${sum.teamBNormalized})</div>`
              : ''
          }
          ${sum.teamAPerfect || sum.teamBPerfect ? `<div class="ms-meta-note" style="color:var(--emerald)">🌟 تم منح +100 مكافأة المرحلة المثالية!</div>` : ''}
        </div>

        <div class="ms-panel">
          <h2 style="margin:0 0 10px;font-size:15px">سجل المراحل</h2>
          <div style="display:flex;flex-direction:column;gap:8px">
            ${state.stageHistory
              .map(
                (h) => `
                <div class="ms-history-row">
                  <span><b>م${h.stageNumber}:</b> ${esc(h.categoryNameAr)}</span>
                  <span dir="ltr" style="font-weight:800;font-variant-numeric:tabular-nums">
                    <span style="color:${esc(state.teams.A.color)}">${h.teamAFinalStage}</span> — <span style="color:${esc(state.teams.B.color)}">${h.teamBFinalStage}</span>
                  </span>
                </div>
              `
              )
              .join('')}
          </div>
        </div>

        <div class="ms-action-stack">
          <button type="button" class="ms-btn-3d" id="msRecapNextBtn">
            <span>${isFinalStage ? 'اعرض النتيجة النهائية' : `المرحلة التالية (${state.currentStageNumber + 1}/${state.stagesCount})`}</span>
            <span aria-hidden="true">${isFinalStage ? '🏆' : '🎡'}</span>
          </button>
        </div>
      </section>
    `;
  } else {
    const standings = computeMatchStandings(state).ranking;
    appEl.innerHTML = `
      <section class="ms-screen">
        ${topBarHtml({ showBack: false })}
        <div style="text-align:center;margin-bottom:14px">
          <span class="ms-pill is-gold">ملخص المرحلة ${sum.stageNumber} — ${esc(sum.categoryNameAr)}</span>
          <h1 class="ms-title" style="font-size:24px;margin-top:8px">ترتيب اللاعبين الآن</h1>
        </div>
        <div class="ms-panel ms-results-hero">
          <div class="ms-rank-list">
            ${standings
              .map(
                (p, i) => `
                <div class="ms-rank-item">
                  <div style="display:flex;align-items:center;gap:8px">
                    <b style="color:var(--gold)">#${i + 1}</b>
                    <span>${esc(p.avatar)}</span>
                    <b>${esc(p.name)}</b>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px">
                    <span class="ms-pill is-emerald" style="font-size:11px;padding:2px 8px">${p.accuracyPct}%</span>
                    <b dir="ltr" style="font-variant-numeric:tabular-nums">${p.totalPoints}</b>
                  </div>
                </div>
              `
              )
              .join('')}
          </div>
        </div>
        <div class="ms-action-stack">
          <button type="button" class="ms-btn-3d" id="msRecapNextBtn">
            <span>${isFinalStage ? 'اعرض النتيجة النهائية' : `المرحلة التالية (${state.currentStageNumber + 1}/${state.stagesCount})`}</span>
            <span aria-hidden="true">${isFinalStage ? '🏆' : '🎡'}</span>
          </button>
        </div>
      </section>
    `;
  }

  bindTopBar();
  appEl.querySelector('#msRecapNextBtn').addEventListener('click', () => {
    sfx.playClick();
    if (!isFinalStage) {
      renderWheel();
      return;
    }
    const standings = computeMatchStandings(state);
    if (standings.isTie && state.players.length >= 2) {
      // Trigger Sudden-Death Tie-Breaker!
      const pool = DB.questions.filter((q) => q.card_type === 'text' && !state.usedQuestionIds.includes(q.id));
      state.tieBreakerQuestion =
        pool[Math.floor(Math.random() * pool.length)] || buildStageQuestions(state, DB, 'geography', 1)[0];
      state.finalists = standings.ranking.slice(0, 2).map(p => p.id);
      state.tieBreakerStep = 0;
      state.tieBreakerResults = [];
      state.screen = 'tie_breaker';
      renderGameplay();
    } else {
      renderPodium();
    }
  });
}

/* ──────────────── 7. 3D FINAL PODIUM & TEAM MVP ──────────────── */
function renderPodium() {
  window.scrollTo(0, 0);
  clearTimers();
  sfx.playVictory();
  appEl.classList.remove('is-play-mode');
  state.screen = 'podium';

  const standings = computeMatchStandings(state);
  const topScore =
    state.mode === 'team'
      ? Math.max(state.teams.A.cumulativeScore, state.teams.B.cumulativeScore)
      : (standings.winnerPlayer && standings.winnerPlayer.totalPoints) || 0;
  saveBestScore(topScore);

  // The two tie-break questions decide the winner even when speed bonuses differ.
  if (state.mode === 'solo' && state.tieBreakerWinner) {
    standings.ranking.sort((a,b) => Number(b.id === state.tieBreakerWinner) - Number(a.id === state.tieBreakerWinner));
  }
  const mvp = state.mode === 'solo' ? standings.ranking[0] : standings.matchMvp || playerMetrics(state.players[0]);
  const accCirc = 2 * Math.PI * 41;
  const accOffset = accCirc * (1 - (mvp.accuracyPct || 0) / 100);

  let headline = '';
  let subline = '';
  if (state.mode === 'team') {
    const winSlot = state.tieBreakerWinner || (standings.winnerSlot !== 'tie' ? standings.winnerSlot : standings.fastestTeamSlot);
    const winTeam = winSlot === 'B' ? state.teams.B : state.teams.A;
    headline = `🏆 بطل التحدي: ${esc(winTeam.name)}`;
    subline = state.tieBreakerWinner ? 'حُسم الفوز بسؤال كسر التعادل الحاسم!' : `النتيجة النهائية: ${state.teams.A.cumulativeScore} — ${state.teams.B.cumulativeScore}`;
  } else {
    headline = `🏆 بطل الجولة: ${esc(mvp.name)}`;
    subline = `${mvp.totalPoints} نقطة • دقة ${mvp.accuracyPct}%`;
  }

  const p1 = standings.ranking[0];
  const p2 = standings.ranking[1];
  const p3 = standings.ranking[2];

  appEl.innerHTML = `
    <section class="ms-screen">
      ${topBarHtml({ showBack: false })}

      <div style="text-align:center;margin-bottom:10px">
        <div class="ms-trophy-3d" style="font-size:56px" aria-hidden="true">🏆</div>
        <h1 class="ms-title" style="font-size:26px;margin-top:4px">${headline}</h1>
        <p class="ms-subtitle">${subline}</p>
      </div>

      <div class="ms-podium">
        <div class="ms-podium-col rank-2">
          <div class="ms-podium-rank">🥈</div>
          <div style="font-size:22px">${p2 ? esc(p2.avatar) : '—'}</div>
          <div class="ms-podium-name">${p2 ? esc(p2.name) : '—'}</div>
          <div class="ms-podium-pts">${p2 ? p2.totalPoints : 0}</div>
        </div>
        <div class="ms-podium-col rank-1">
          <div class="ms-podium-rank">🥇</div>
          <div style="font-size:28px">${p1 ? esc(p1.avatar) : '—'}</div>
          <div class="ms-podium-name">${p1 ? esc(p1.name) : '—'}</div>
          <div class="ms-podium-pts">${p1 ? p1.totalPoints : 0}</div>
        </div>
        <div class="ms-podium-col rank-3">
          <div class="ms-podium-rank">🥉</div>
          <div style="font-size:20px">${p3 ? esc(p3.avatar) : '—'}</div>
          <div class="ms-podium-name">${p3 ? esc(p3.name) : '—'}</div>
          <div class="ms-podium-pts">${p3 ? p3.totalPoints : 0}</div>
        </div>
      </div>

      <div class="ms-panel ms-results-hero">
        <div class="ms-hero-split">
          <div>
            <small style="color:var(--text-secondary)">النتيجة النهائية • أعلى مساهمة (MVP)</small>
            <div class="ms-final-score" id="msFinalScoreNum">0</div>
            <span class="ms-pill is-gold" style="margin-top:6px">👑 MVP: ${esc(mvp.name)}</span>
          </div>
          <div class="ms-acc-ring" aria-label="نسبة الدقة">
            <svg viewBox="0 0 98 98">
              <circle cx="49" cy="49" r="41" fill="none" stroke="var(--border-slate)" stroke-width="8"></circle>
              <circle id="msAccCircle" cx="49" cy="49" r="41" fill="none" stroke="var(--emerald)" stroke-width="8" stroke-linecap="round"
                stroke-dasharray="${accCirc.toFixed(2)}" stroke-dashoffset="${accCirc.toFixed(2)}"
                style="transition:stroke-dashoffset 650ms var(--ease-spring)"></circle>
            </svg>
            <span class="ms-acc-val">${mvp.accuracyPct}%</span>
            <span class="ms-acc-lbl">الدقة</span>
          </div>
        </div>

        <div class="ms-stats-3">
          <div class="ms-stat-mini">
            <b style="color:var(--emerald)">${mvp.correctCount}/${mvp.answeredCount}</b>
            <small>إجابات صحيحة</small>
          </div>
          <div class="ms-stat-mini">
            <b style="color:var(--cyan)" dir="ltr">${mvp.avgResponseSec}s</b>
            <small>متوسط السرعة</small>
          </div>
          <div class="ms-stat-mini">
            <b style="color:var(--gold)" dir="ltr">×${mvp.bestStreak}</b>
            <small>أعلى سلسلة</small>
          </div>
        </div>

        ${
          state.mode === 'team'
            ? `
          <div class="ms-grid-2" style="margin-top:12px">
            <div class="ms-history-row" style="border-color:${esc(state.teams.A.color)}66">
              <span>MVP ${esc(state.teams.A.name)}</span>
              <b>${standings.teamA.mvp ? esc(standings.teamA.mvp.name) : '—'}</b>
            </div>
            <div class="ms-history-row" style="border-color:${esc(state.teams.B.color)}66">
              <span>MVP ${esc(state.teams.B.name)}</span>
              <b>${standings.teamB.mvp ? esc(standings.teamB.mvp.name) : '—'}</b>
            </div>
          </div>
        `
            : ''
        }
      </div>

      <div class="ms-action-stack ms-action-row-desktop">
        <button type="button" class="ms-btn-3d" id="msPlayAgainBtn">
          <span>العب مجدداً</span>
          <span aria-hidden="true">🔄</span>
        </button>
        <button type="button" class="ms-btn-3d is-secondary" id="msChangeCatBtn">
          <span>تغيير الفئة / الرئيسية</span>
          <span aria-hidden="true">🏠</span>
        </button>
      </div>
    </section>
  `;

  bindTopBar();
  animateCountUp(appEl.querySelector('#msFinalScoreNum'), 0, topScore, 620);
  requestAnimationFrame(() => {
    const c = appEl.querySelector('#msAccCircle');
    if (c) c.style.strokeDashoffset = accOffset.toFixed(2);
  });
  stopConfettiFn = launchConfetti3D(confettiCanvas, 4500);

  appEl.querySelector('#msPlayAgainBtn').addEventListener('click', () => {
    sfx.playClick();
    renderSetup();
    window.scrollTo(0, 0);
  });
  appEl.querySelector('#msChangeCatBtn').addEventListener('click', () => {
    sfx.playClick();
    renderHome();
  });
}

async function boot() {
  appEl.replaceChildren();
  const loading = setTimeout(() => { appEl.textContent = 'بنجهّز الأسئلة…'; }, 700);
  try {
    const res = await fetch('./data/questions_db.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    DB = await res.json();
    if (!DB?.categories?.length || !DB?.questions?.length) throw Error('empty');
    renderHome();
  } catch (err) {
    appEl.innerHTML = `
      <div class="ms-panel" style="margin:auto;max-width:440px;text-align:center">
        <h2 style="color:var(--rose)">تعذّر تحميل قاعدة الأسئلة</h2>
        <p>اتأكد من الاتصال وحاول تاني.</p>
        <button type="button" class="ms-btn-3d" id="msRetry">حاول تاني</button>
        <p><a href="../index.html" style="color:var(--gold)">ارجع إلى العابنا</a></p>
      </div>
    `;
    appEl.querySelector('#msRetry').onclick = boot;
  } finally {
    clearTimeout(loading);
  }
}

for (const event of ['online', 'offline']) {
  window.addEventListener(event, () => {
    if (appEl.querySelector('#msWheelMount')) renderWheel();
    else if (appEl.querySelector('#msGoSetupBtn')) renderHome();
  });
}
boot();
