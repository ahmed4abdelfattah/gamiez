(() => {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (standalone) {
    document.querySelectorAll('[data-install]').forEach(el => el.hidden = true);
    const installed = document.getElementById('installed');
    if (installed) installed.hidden = false;
  }

  const banner = document.getElementById('connection');
  let cacheFailed = false;
  function update() {
    if (!banner) return;
    const offline = !navigator.onLine;
    const sdkFailed = !window.firebase?.auth || !window.firebase?.database;
    banner.hidden = !offline && !sdkFailed && !cacheFailed;
    if (banner.hidden) return;
    banner.innerHTML = offline
      ? 'الاتصال مقطوع. للعب على جهاز واحد اختار <a href="huroof.html">حروف وثواني</a> أو <a href="shefra.html">الشيفرة</a>'
      : sdkFailed ? 'تعذّر تحميل خدمات اللعب أونلاين.' : 'تعذّر حفظ الألعاب للاستخدام بدون إنترنت.';
    const retry = document.createElement('button');
    retry.textContent = 'إعادة المحاولة';
    retry.onclick = () => location.reload();
    banner.append(retry);
  }
  window.addEventListener('offline', update);
  window.addEventListener('online', update);
  window.addEventListener('pageshow', update);
  update();
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./sw.js').then(registration => {
      const worker = registration.installing;
      if (worker) worker.addEventListener('statechange', () => {
        if (worker.state === 'redundant' && !registration.active) {
          cacheFailed = true;
          update();
        }
      });
    }).catch(() => {
      cacheFailed = true;
      update();
    });
  }
})();
