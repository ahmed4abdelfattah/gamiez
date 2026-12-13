# إعداد وتأمين Firebase Realtime Database لمنصة ألعابنا

تعتمد المنصة بالكامل على **Firebase Realtime Database** عبر محرك [`FirebaseRealtimeEngine`](../js/firebase-realtime-engine.js) والغلاف الموحد [`js/firebase-core.js`](../js/firebase-core.js) وإعدادات الاتصال في [`js/firebase-config.js`](../js/firebase-config.js)، دون أي خادم خلفي (Static / Vercel Hosting).

---

## 1. هيكل قاعدة البيانات (`/rooms/{roomCode}`)

```
rooms/
  {roomCode}/
    meta/                    # roomCode, gameType, phase, round, hostSessionId, createdAt, updatedAt, settings
    timer/                   # phaseId, startedAt (serverTimestamp), durationMs, endsAt, pausedRemainingMs, status
    players/
      {playerSessionId}/     # name, avatar, color, isHost, isConnected, lastSeen, score, status, turnOrder, joinedAt
    publicState/             # الحالة المشتركة للغرفة (اللوحة، الأدوار المكشوفة، السجل، ترتيب الدور)
    privateState/
      {playerSessionId}/     # الأسرار الشخصية للاعب فقط (الدور السري، السؤال، الأوراق، الرصاصة، شات المافيا)
    actions/
      {actionId}/            # actionId, idempotencyKey, type, playerSessionId, round, phase, payload, timestamp
    hostState/               # لقطة مشفّرة لحالة المحرك تُستخدم لنقل إدارة الغرفة تلقائياً عند فصل المضيف
```

حالات الاتصال الأربع المدعومة في واجهة المنصة (`getConnectionHealth()`):
- `connected`: **متصل ومزامن**
- `weak`: **الاتصال ضعيف — جاري المزامنة**
- `reconnecting`: **جاري إعادة الاتصال بالغرفة...**
- `offline`: **غير متصل بالإنترنت**

---

## 2. شرح قواعد الأمان (`database.rules.json`)

تم تصميم [`database.rules.json`](../database.rules.json) بصيغة JSON صارمة جاهزة للنشر عبر Firebase CLI أو لوحة التحكم:

1. **إغلاق الجذر بالكامل (`.read: false`, `.write: false` على `/` و `/rooms`)**:
   - يمنع استعراض كل الغرف النشطة أو حذفها جماعياً (تمت إزالة دالة المسح الشامل القديمة من `village.html`).
2. **عزل الأسرار الشخصية (`/rooms/$roomCode/privateState/$playerSessionId`)**:
   - يمنع قراءة مجلد `privateState` بالكامل.
   - لا يقرأ عقدة `privateState/$playerSessionId` إلا صاحبها (`auth.uid === $playerSessionId`) أو المضيف الحالي.
   - لا يكتب فيها إلا المضيف الحالي.
3. **حماية حالة المضيف والمؤقت والبيانات العامة (`meta`, `timer`, `publicState`, `hostState`)**:
   - الكتابة حصرية للمضيف المسجل في `meta/hostSessionId`.
   - التحقق الصارم (`.validate`) من أنواع البيانات: عدم قبول نقاط سالبة (`score >= 0`)، التحقق من قيم `gameType` الـ 13، التحقق من حالات `timer.status` (`idle | running | paused | ended`) و`player.status`.
4. **نقل المضيف الآمن (`meta/hostSessionId`)**:
   - يُسمح للاعب موجود بالفعل في الغرفة أن يتولى الإدارة عبر `transaction()` ذرية **فقط** إذا كان المضيف السابق مسجلاً كمنفصل (`isConnected === false`) أو انتهت مهلة نبضته (`lastSeen`).
5. **أوامر اللاعبين ومنع التكرار (`actions/$actionId`)**:
   - كل لاعب يكتب أوامره بمعرّفه فقط (`newData.child('playerSessionId').val() === auth.uid`) مع مطابقة `actionId === $actionId` و`idempotencyKey === $actionId` لمنع التزوير أو تكرار الأصوات.

### ما تستطيع القواعد فرضه وما تتطلبه البيئة الخالية من الخادم (بدون Cloud Functions)
- **ما تفرضه القواعد مباشرةً:** عزل `privateState` كل لاعب، منع قراءة أسرار الآخرين عبر شبكة المتصفح، منع تلاعب الضيوف بالنقاط أو المؤقت أو المرحلة، منع تزوير `playerSessionId` في الـ `actions`.
- **حدود التصميم بدون Cloud Functions / Admin SDK:**
  - لأن المنصة ثابتة بالكامل (Static Frontend) بدون خادم Cloud Functions، يتولى جهاز **المضيف الحالي** تشغيل محرك اللعبة (توزيع الأدوار/الكروت وكتابة `privateState` و`hostState`). هذا يعني أن عميل المضيف يطّلع تقنياً على حالة الغرفة، بينما الضيوف معزولون تماماً عن أسرار بعضهم البعض وعن `hostState`.
  - لفرض قواعد `auth != null` الحقيقية على الخادم، **يجب تفعيل تسجيل الدخول بجوجل (Google Authentication)** وإضافة مفاتيح تطبيق الويب في `js/firebase-config.js`. تسجيل الدخول إجباري للعب الأونلاين — لا يوجد لعب ضيوف مجهول.

---

## 3. تسجيل الدخول بجوجل ولوحة الشرف

تسجيل الدخول **إجباري للعب الأونلاين** (قرار صاحب المنصة): من يحاول إنشاء غرفة أو دخولها
دون تسجيل تظهر له نافذة «الدخول بجوجل». أوضاع اللعب على جهاز واحد تعمل دون تسجيل ولا تُسجّل نتائج.
الهوية في كل مكان هي `auth.uid` الخاص بحساب جوجل (`playerSessionId` في الغرف = `uid`).

هيكل بيانات اللاعبين والإحصائيات:

```
users/{uid}/
  profile/                 # name, photo, provider, updatedAt (من حساب جوجل)
  stats/{gameId}/          # played, wins لكل لعبة
  totals/                  # played, wins على مستوى كل الألعاب
  recorded/{marker}/       # علامات منع العد المزدوج (تُقلَّم لآخر 200)
leaderboard/
  overall/{uid}/           # name, photo, wins, played — عقدة تجميعية للوحة الشرف
  {gameId}/{uid}/          # نفس الشكل لكل لعبة
```

- كل لاعب يكتب في عقدته هو فقط (`auth.uid === $uid` في القواعد)؛ القراءة للمسجلين.
- تسجيل النتيجة يتم مرة واحدة بالضبط عبر `transaction` على `users/{uid}` مع علامة
  `recorded/{roomCode}_{matchKey}` — التحديث أو الريماتش أو تبديل المضيف أو فتح تبويبين لا يضاعف العد.
- لوحة الشرف (`leaderboard.html`) تعرض أفضل 10 في كل لعبة وأفضل 10 إجمالاً عبر الوقت،
  الترتيب بعدد مرات الفوز، وعند التساوي بنسبة الفوز ثم الأقل لعباً. الاستعلام مفهرس
  (`orderByChild('wins')` + `.indexOn`) ولا يُحمّل شجرة `users` كاملة.
- **حد معروف:** الإحصائيات تُكتب من متصفح اللاعب، فالقواعد تمنع العبث بحسابات الآخرين
  لكن لاعباً تقنياً يستطيع تضخيم أرقامه هو. المنع الكامل يحتاج Cloud Functions (خطة مدفوعة).

---

## 4. خطوات التفعيل والنشر في Firebase Console & CLI (على صاحب المشروع)

> ✅ **الحالة (2026-12-13):** خطوات الكونسول منجزة — مزوّد Google مفعّل،
> `ahmed4abdelfattah.github.io` مضاف للنطاقات المصرح بها، وقيم تطبيق الويب الحقيقية
> موجودة في `js/firebase-config.js`. المتبقي: اختبار تسجيل الدخول على اللايف بعد الرفع،
> ثم نشر القواعد المحدّثة. لا تنشر قواعد جديدة قبل التأكد أن تسجيل الدخول يعمل.
>
> ⚠️ **ملحوظة مزوّدات:** مزوّدا **Anonymous** و**Email/Password** مفعّلان أيضاً في الكونسول
> (وضع سابق تُرك كما هو بقرار صاحب المشروع). العميل يعرض الدخول بجوجل فقط، والقواعد
> تشترط `auth.token.firebase.sign_in_provider === 'google.com'` فلا يستطيع توكن مجهول
> الوصول للغرف أو الإحصائيات حتى قبل تعطيل Anonymous من الكونسول. يُنصح بتعطيله لاحقاً.

1. **فتح المشروع في Firebase Console**:
   - افتح [Firebase Console](https://console.firebase.google.com/) واختر المشروع المرتبط بقاعدة البيانات `https://village-gamez-default-rtdb.firebaseio.com`.
2. **تفعيل تسجيل الدخول بجوجل**:
   - من القائمة الجانبية: **Build → Authentication → Sign-in method**.
   - فعّل مزوّد **Google** واضغط **Save**. (اترك **Anonymous** مقفلاً — اللعب الأونلاين بحساب جوجل فقط.)
3. **إضافة نطاق الموقع للنطاقات المصرح بها**:
   - **Authentication → Settings → Authorized domains → Add domain**.
   - أضف: `ahmed4abdelfattah.github.io` (بدون هذه الخطوة يرفض جوجل تسجيل الدخول من الموقع).
4. **ربط مفاتيح Web App في [`js/firebase-config.js`](../js/firebase-config.js)**:
   - من **Project Settings (⚙️) → General → Your apps → Web App** (سجّل تطبيق ويب أولاً إن لم يوجد):
   - انسخ قيم `apiKey` و`authDomain` و`projectId` و`appId` وضعها مكان قيم `REPLACE_WITH_*` في [`js/firebase-config.js`](../js/firebase-config.js).
   - *(هذه القيم معرّفات عامة لتطبيق الويب وليست أسراراً — مكانها الطبيعي هذا الملف.)*
5. **اختبار تسجيل الدخول قبل أي نشر**: افتح الموقع، سجّل دخولك بجوجل من الصفحة الرئيسية،
   وتأكد أن اسمك وصورتك ظهرا، ثم أنشئ غرفة أونلاين في أي لعبة.
6. **نشر قواعد الأمان المحدّثة (`database.rules.json`)** — بعد نجاح الخطوة 5 فقط:
   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use --add   # اختر مشروعك
   firebase deploy --only database
   ```
   أو انسخ محتوى [`database.rules.json`](../database.rules.json) مباشرة إلى **Realtime Database → Rules → Publish** في لوحة التحكم.
   القواعد المحدّثة تضيف عقدتي `users/` و`leaderboard/` فوق قواعد الغرف الحالية دون إضعافها.
7. **تحقق أخير**: طلب REST دون تسجيل دخول على جذر القاعدة وعلى `/rooms` يجب أن يرجع `401`،
   واللعب بحسابين جوجل (إنشاء غرفة + انضمام + إنهاء قعدة) يجب أن يعمل وتظهر النتيجة في لوحة الشرف.
