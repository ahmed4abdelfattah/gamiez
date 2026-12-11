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
  - لفرض قواعد `auth != null` الحقيقية على الخادم، **يجب تفعيل Firebase Anonymous Authentication** وإضافة مفاتيح تطبيق الويب في `js/firebase-config.js`.

---

## 3. خطوات التفعيل والنشر في Firebase Console & CLI

1. **إنشاء / فتح المشروع في Firebase Console**:
   - افتح [Firebase Console](https://console.firebase.google.com/) واختر المشروع المرتبط بقاعدة البيانات `https://village-gamez-default-rtdb.firebaseio.com`.
2. **تفعيل Anonymous Authentication**:
   - من القائمة الجانبية: **Build → Authentication → Sign-in method**.
   - فعّل مزوّد **Anonymous** واضغط **Save**.
3. **ربط مفاتيح Web App في [`js/firebase-config.js`](../js/firebase-config.js)**:
   - من **Project Settings (⚙️) → General → Your apps → Web App**:
   - انسخ قيم `apiKey` و`authDomain` و`projectId` و`appId` وضعها داخل `BASE_CONFIG` في [`js/firebase-config.js`](../js/firebase-config.js).
   - *(ملاحظة: عندما تكون `apiKey` غير فارغة، يقوم `GamiezFirebase.init()` تلقائياً بتسجيل الدخول عبر `signInAnonymously()` وربط `playerSessionId` بـ `user.uid` الحقيقي).*
4. **نشر قواعد الأمان (`database.rules.json`)**:
   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use --add   # اختر مشروعك
   firebase deploy --only database
   ```
   أو انسخ محتوى [`database.rules.json`](../database.rules.json) مباشرة إلى **Realtime Database → Rules → Publish** في لوحة التحكم.
