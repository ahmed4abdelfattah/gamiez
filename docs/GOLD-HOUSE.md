# دار الدهب · Gold House

The proposed online build uses Firebase for identity, six-digit rooms, lobby, presence and the verified board. PostgreSQL handles every online move. See [architecture, limits and release gates](VERIFIED-GAMES.md). The build requires the new backend before rollout.

## اللعب

- افتح دار الدهب واختار التدريب أو ادخل بجوجل أو كضيف. التدريب محفوظ على الجهاز وبيشتغل أوفلاين.
- شارك الكود أو لينك الدعوة. الطاولة من لاعبين لستة. أي ماتش فيه بوتات تدريب، ومش بيدخل الترتيب الموثّق.
- كل ضيف يضغط «أنا جاهز» بعد مراجعة التشكيل. التأكيد صالح ٣ دقايق. تغيير الوضع أو المقاعد أو إعادة اللعب محتاج تأكيد جديد. ضغط الموزّع على «وزّع الكروت» هو تأكيده.
- لو القعدة اتمسحت واتأكد الخادم من الحذف، الماتش اللي مخلصش بيتلغي من غير ترتيب. انقطاع الشبكة وحده مش حذف. أي نتيجة نهائية قبل إلغاء الماتش محفوظة.
- الموزّع يبدأ التوزيع من اليمين. كل دور له ٣٥ ثانية، والرد على التحدي له ٢٠ ثانية. لو الوقت خلص هترمي أول كارت، أو تنهي الحركة الاختيارية، أو تتنازل في التحدي.
- في المحترف، الرد على الدهب بكارت دهب أو باتنين من السلعة المطلوبة أو الفضة. بعد الرد بنرجع لكارت واحد. التعويض بيبدأ بصاحب الدور، وبعده المدافعين بترتيب التحديات.
- لما الرزمة تخلص، اللي إيده فاضية بيخرج من الدوران. أعلى ثروة بتكسب، ولو اتعادلوا بيتحسب الفوز لكل المتصدرين.
- لو خرجت في نص اللعب ارجع بنفس الحساب. للضيف لازم نفس بيانات المتصفح ونفس الموقع. مسح بيانات المتصفح أو تغيير الموقع ممكن يغيّر هوية الضيف.
- الترتيب الموثّق منفصل عن ترتيب الألعاب القديمة. ممكن يتأخر ظهوره لو الاتصال بفايربيز انقطع.

The local engine and the dormant Firebase Functions directory are unchanged. No Firebase Functions are needed. The previous room adapter supplies lobby controls and supports a separately tested legacy rollback build. Never switch rules engines during a match.
