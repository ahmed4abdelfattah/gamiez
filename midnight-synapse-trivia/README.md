# نبض المعرفة — Midnight Synapse 3D Arabic Trivia & Party Game

لعبة مسابقات وتحديات جماعية عربية (**RTL**) بتصميم **Midnight Synapse** الداكن، مع تأثيرات **3D** مسرّعة بـ GPU (60fps)، ونظام حساب نقاط شامل للّعب **الفردي (Solo / FFA)** و**معركة الفريقين (Team A vs Team B)**، وقاعدة بيانات متعددة الوسائط تضم **18 كتالوجاً (14 أساسية + 4 إضافية) و180 سؤالاً عربياً جاهزاً**.

## التشغيل الفوري (Offline / Local)

```bash
cd midnight-synapse-trivia
npm run dev
```

ثم افتح المتصفح على: `http://127.0.0.1:5173`

> لا يتطلب المشروع أي حزم خارجية (`dependencies`) للتشغيل المحلي الفوري (Node.js ≥ 18).

## أوامر التحقق وقاعدة البيانات

| الأمر | الوصف |
| :--- | :--- |
| `npm run validate` | التحقق الكامل من `data/questions_db.json` (الفئات الـ 18، 180 سؤالاً، عدم تكرار الخيارات، دقة معادلات الحساب الذهني، صحة الروابط). |
| `npm run seed` | التحقق + توليد ملف `data/seed.sql` الجاهز للاستيراد في PostgreSQL / Supabase. |
| `npm run verify-media` | اختبار جميع روابط الصور والصوت عبر طلبات HTTP `HEAD`/`GET` للتأكد من عدم وجود روابط معطلة. |
| `npm test` | تشغيل اختبارات محرك النقاط، تطبيع العدالة، كسر التعادل، `Team MVP`، والمولّد الحسابي. |
| `TMDB_API_KEY=xxx npm run fetch-tmdb` | (اختياري) ترقية صور الممثلين المصريين من Wikimedia Commons إلى بوسترات/صور TMDB الرسمية (`--apply` لحفظ التغييرات). |

## الترحيل إلى PostgreSQL / Supabase

1. نفّذ مخطط الجداول والعروض (Views) عبر [`schema.sql`](./schema.sql).
2. ولّد ملف البذر SQL:
   ```bash
   npm run seed
   ```
3. نفّذ [`data/seed.sql`](./data/seed.sql) في قاعدة البيانات:
   ```bash
   psql "$DATABASE_URL" -f schema.sql
   psql "$DATABASE_URL" -f data/seed.sql
   ```

## هيكل المشروع

```text
midnight-synapse-trivia/
├── index.html                  # الواجهة الرئيسية (Arabic RTL, Cairo font, viewport-fit=cover)
├── package.json                # سكريبتات التشغيل والتحقق والبذر
├── schema.sql                  # مخطط PostgreSQL / Supabase الكامل مع Views
├── styles/
│   ├── tokens.css              # ألوان Midnight Synapse، الخطوط، الظلال الكحلية
│   ├── animations-3d.css       # حركات 3D (60fps GPU) ودعم prefers-reduced-motion
│   └── app.css                 # التنسيق المتجاوب (390×844 حتى Desktop)
├── src/
│   ├── app.js                  # متحكم الشاشات (Home, Setup, 3D Wheel, Play, Recap, Tie-Breaker, Podium)
│   ├── engine/
│   │   ├── scoring.js          # محرك النقاط الفردية والفرق + العدالة + MVP
│   │   ├── mental_math_gen.js  # مولّد معادلات حساب ذهني ديناميكي
│   │   ├── audio_sfx.js        # مؤثرات Web Audio + مشغل صوتي مزدوج (audio_url + Web Speech API)
│   │   ├── tilt_and_fx.js      # ميلان 3D ولمعان + انفجارات نقاط طائرة + كونفيتي 3D
│   │   └── game_state.js       # آلة حالة قابلة للتسلسل (JSON) وجاهزة للغرف
│   └── components/
│       ├── category_wheel.js   # عجلة الحظ 3D المائلة وكاروسيل أسطواني 3D
│       └── question_renderer.js# عرض أنواع البطاقات (نص، علم، صورة، براند، شخصية، صوت)
├── data/
│   ├── questions_db.json       # قاعدة بيانات الأسئلة الـ 180 المجهزة بروابط حقيقية موثقة
│   └── seed.sql                # يُولَّد تلقائياً عبر npm run seed
├── scripts/
│   ├── dev_server.js           # خادم محلي صفري التبعيات
│   ├── seed_and_validate.js    # مدقق قاعدة البيانات ومولد seed.sql
│   ├── verify_media.js         # مدقق روابط الوسائط عبر HTTP
│   └── fetch_tmdb_portraits.js # مساعد اختياري للترقية عبر TMDB API
└── tests/
    └── scoring_and_data.test.mjs # اختبارات الوحدة والتكامل
```

## نظام النقاط (Solo & 2-Team Battle)

- **إجابة صحيحة:** `+100` نقطة أساسية (`0` للخطأ أو انتهاء الوقت).
- **مكافأة السرعة:** حتى `+50` نقطة تتناسب خطياً مع الثواني المتبقية.
- **مكافأة السلسلة المتتالية (Streak):** `×2: +20`، `×3: +40`، `×4+: +60` (مع دوران الكريستالة ثلاثي الأبعاد عند `×3 / ×5 / ×10`).
- **مكافأة المرحلة المثالية:** `+100` نقطة عند الإجابة على `5/5` بشكل صحيح.
- **مكافأة الفوز بالمرحلة (فرق):** `+50` نقطة للفريق الفائز بكل مرحلة من 5 أسئلة.
- **تطبيع عدالة الفرق غير المتساوية:** عند تفعيل الخيار، تُحسب نقاط الفريق كـ `round((raw / teamSize) * maxTeamSize)`.
- **كسر التعادل الحاسم (Sudden-Death):** يظهر تلقائياً عند تساوي الفريقين أو المتصدرين في النتيجة النهائية.
