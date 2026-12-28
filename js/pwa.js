(() => {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  function markInstalled() {
    document.querySelectorAll('[data-install]').forEach(el => el.hidden = true);
    const installed = document.getElementById('installed');
    if (installed) {
      installed.hidden = false;
      if (!standalone) installed.textContent = 'تم التثبيت! افتح العابنا من الشاشة الرئيسية.';
    }
  }

  if (standalone) markInstalled();
  window.addEventListener('appinstalled', markInstalled);

  const promptButton = document.getElementById('prompt');
  if (promptButton && !standalone) {
    const devices = document.querySelectorAll('.devices button');
    function selectDevice(id) {
      for (const button of devices) {
        const target = button.getAttribute('aria-controls');
        button.setAttribute('aria-pressed', String(target === id));
        document.getElementById(target).hidden = target !== id;
      }
    }
    for (const button of devices) {
      button.onclick = () => selectDevice(button.getAttribute('aria-controls'));
    }
    const android = /Android/i.test(navigator.userAgent);
    if (android) {
      selectDevice('android');
      // Chrome grants one prompt per event. Keep the menu instructions available.
      window.addEventListener('beforeinstallprompt', event => {
        event.preventDefault();
        const status = document.getElementById('install-status');
        promptButton.hidden = false;
        promptButton.onclick = async () => {
          promptButton.hidden = true;
          promptButton.onclick = null;
          try {
            await event.prompt();
            const choice = await event.userChoice;
            status.textContent = choice.outcome === 'accepted'
              ? 'جاري التثبيت…' : 'تقدر تثبّت اللعبة بعدين من قائمة Chrome.';
          } catch {
            status.textContent = 'جرّب التثبيت من قائمة Chrome بالخطوات دي.';
          }
        };
      });
    }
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
      ? 'الاتصال مقطوع. للعب على جهاز واحد اختار <a href="huroof.html">حروف وثواني</a> أو <a href="gold.html">دار الدهب</a> أو <a href="midnight-synapse-trivia/index.html">تعفن دماغي</a>'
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
    // A new worker activates immediately; reload once so the update shows now.
    // Skip the reload on first install (no previous controller).
    if (navigator.serviceWorker.controller) {
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!reloading) { reloading = true; location.reload(); }
      });
    }
    navigator.serviceWorker.register(new URL('../sw.js', document.currentScript.src)).then(registration => {
      registration.update().catch(() => {});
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
