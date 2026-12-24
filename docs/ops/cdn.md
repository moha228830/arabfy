# شبكة التوزيع (Cloudflare) أمام المتاجر

الأصل (الخادم) يقول ما يُحفظ، والشبكة تنفّذ. الاتفاق بينهما (SCL-2، SCL-11، القسم 18.1 من المواصفة):

- صفحة المتجر العامة: `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=300`، **بلا `Vary`**. نسخة واحدة لكل عنوان يراها كل الزوّار.
- أي طلب يحمل كوكي شخص (السلة `__Host-cart`، الجلسة `__Host-session`، رمز الجلسة `__Host-csrf`، الدفع `__Host-checkout`) يأخذ `private, no-store`.
- ما لا يخصّ شخصًا (الملفات الثابتة بنسخة الثيم) يُحفظ سنة: `public, max-age=31536000, immutable`.

## لماذا القاعدة في الشبكة ضرورية

حذفنا `Vary: cookie` لأنه يجعل كل زائر بكوكي مختلف يأخذ نسخة مخزّنة مستقلة، فيضيع الحفظ المشترك. بدونه لا تعرف الشبكة أن الطلب الذي يحمل كوكي السلة قد يختلف عن العام. والأصل يردّ `private, no-store` على هذا الطلب فلا تحفظه الشبكة، لكن الطلب نفسه قد يُجاب **من نسخة عامة محفوظة** قبل أن يصل إلى الأصل. لذلك يجب أن تتجاوز الشبكة حفظها عند وجود هذه الكوكيات.

## القاعدتان (Rules → Cache Rules)، بهذا الترتيب

### 1) تجاوز الحفظ عند كوكي شخص

- الاسم: `stores: bypass for personal cookies`
- التعبير:

```
(http.host contains ".<نطاق المتاجر>") and (
  http.cookie contains "__Host-cart="
  or http.cookie contains "__Host-session="
  or http.cookie contains "__Host-csrf="
  or http.cookie contains "__Host-checkout="
)
```

- الإجراء: **Bypass cache**.

### 2) حفظ صفحات المتاجر العامة

- الاسم: `stores: cache public pages`
- التعبير: `(http.host contains ".<نطاق المتاجر>") and (http.request.method eq "GET")`
- الإجراء: **Eligible for cache**، و**Edge TTL = Use cache-control header if present, bypass cache if not**، و**Browser TTL = Respect origin**.

استبدل `<نطاق المتاجر>` بقيمة `STORES_DOMAIN` (انظر `docs/ops/env.md`). لا تضف قيمة `Cache Key` تتضمّن الكوكي: ستعيد ما حذفناه.

## ما تتحقق منه بعد أي تغيير في القواعد

```
curl -sI https://<متجر>.<نطاق المتاجر>/ | grep -i -E 'cache-control|vary|cf-cache-status'
curl -sI -H 'Cookie: __Host-cart=x' https://<متجر>.<نطاق المتاجر>/ | grep -i -E 'cache-control|cf-cache-status'
```

- الأول: `s-maxage=60` ولا يوجد `vary`، والطلب الثاني عليه `cf-cache-status: HIT`.
- الثاني: `private, no-store` و`cf-cache-status: BYPASS` أو `DYNAMIC`، ولا يصير `HIT` أبدًا.

## الحدّ الزمني

بعد تغيير منتج أو نشر ثيم أو إغلاق متجر تظهر النتيجة على كل نسخة من التطبيق خلال 5 ثوانٍ (SCL-10). الشبكة تضيف عمر `s-maxage` (60 ثانية) و`stale-while-revalidate` فوق ذلك، لذا ما يراه الزائر قد يتأخر حتى دقيقة. للإظهار الفوري بعد نشر مهم، امسح الحفظ من لوحة Cloudflare (Purge by hostname).
