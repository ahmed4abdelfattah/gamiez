/** Suggestions form («الإقتراحات») — writes one record to RTDB
 *  suggestions/{pushId}. Rules: signed-in (Google or anonymous) may only
 *  CREATE a validated record; only the admin can read/delete (God Mode).
 *  Anti-spam basics: length limits here + in rules, 60s client cooldown. */
(function (global) {
  'use strict';
  var CATEGORIES = ['general', 'bug', 'new-game', 'village', 'huroof', 'muamara',
    'marsad', 'atrash', 'dmaghna-wahda', 'kelma', 'khalia', 'aila', 'eqlib7',
    'liarsbar', 'domino', 'phase10', 'gold', 'moon', 'phase20', 'trivia'];
  var LIMITS = { name: 40, messageMin: 3, messageMax: 1000, contact: 80 };
  var COOLDOWN_MS = 60000;
  var LAST_KEY = 'gz-suggestion-last';

  function clean(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }

  function validate(input) {
    var v = {
      name: clean(input && input.name, LIMITS.name),
      category: clean(input && input.category, 32) || 'general',
      message: clean(input && input.message, LIMITS.messageMax),
      contact: clean(input && input.contact, LIMITS.contact)
    };
    if (CATEGORIES.indexOf(v.category) < 0) return { error: 'اختار تصنيف صحيح.' };
    if (v.message.length < LIMITS.messageMin) return { error: 'اكتب اقتراحك الأول (٣ حروف على الأقل).' };
    return { value: v };
  }

  function cooldownLeft(nowMs, lastMs) {
    return Math.max(0, COOLDOWN_MS - (nowMs - (lastMs || 0)));
  }

  var Pure = { CATEGORIES: CATEGORIES, LIMITS: LIMITS, COOLDOWN_MS: COOLDOWN_MS,
    validate: validate, cooldownLeft: cooldownLeft };
  if (typeof module !== 'undefined' && module.exports) module.exports = Pure;
  global.GamiezSuggestions = Pure;
  if (typeof document === 'undefined') return;

  function $(id) { return document.getElementById(id); }
  function setStatus(msg, isError) {
    var el = $('sug-status');
    el.textContent = msg || '';
    el.className = 'sug-status' + (isError ? ' error' : msg ? ' ok' : '');
  }

  document.addEventListener('DOMContentLoaded', function () {
    var form = $('sug-form');
    if (!form) return;
    // Prefill name from the signed-in profile when available.
    if (global.GamiezAuth) {
      global.GamiezAuth.whenReady().then(function () {
        var n = global.GamiezAuth.displayName && global.GamiezAuth.displayName();
        if (n && !$('sug-name').value) $('sug-name').value = String(n).slice(0, LIMITS.name);
      }).catch(function () {});
    }
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var btn = $('sug-submit');
      var res = validate({
        name: $('sug-name').value, category: $('sug-category').value,
        message: $('sug-message').value, contact: $('sug-contact').value
      });
      if (res.error) { setStatus(res.error, true); return; }
      var last = 0;
      try { last = Number(localStorage.getItem(LAST_KEY)) || 0; } catch (e) {}
      var left = cooldownLeft(Date.now(), last);
      if (left > 0) {
        setStatus('استنى ' + Math.ceil(left / 1000) + ' ثانية قبل ما تبعت اقتراح تاني.', true);
        return;
      }
      btn.disabled = true;
      setStatus('جاري الإرسال…');
      var auth = global.firebase.auth();
      var ready = auth.currentUser ? Promise.resolve(auth.currentUser)
        : auth.signInAnonymously().then(function (r) { return r.user; });
      ready.then(function (user) {
        var provider = (user.providerData && user.providerData[0] &&
          user.providerData[0].providerId) || 'anonymous';
        return global.firebase.database().ref('suggestions').push({
          name: res.value.name, category: res.value.category,
          message: res.value.message, contact: res.value.contact,
          uid: user.uid, provider: provider, createdAt: Date.now()
        });
      }).then(function () {
        try { localStorage.setItem(LAST_KEY, String(Date.now())); } catch (e) {}
        form.reset();
        setStatus('وصل اقتراحك ✅ شكرًا ليك!');
      }).catch(function (e) {
        setStatus('معرفناش نبعت الاقتراح، جرّب تاني. (' +
          String((e && (e.code || e.message)) || e) + ')', true);
      }).then(function () { btn.disabled = false; });
    });
  });
})(typeof window !== 'undefined' ? window : globalThis);
