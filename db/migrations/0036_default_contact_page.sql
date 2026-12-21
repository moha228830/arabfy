-- The contact page (audit): the themes have a `page.contact` template and the footer links to it, but a store had no
-- page of that handle, so /pages/contact was a 404. A new store gets «تواصل معنا» (/pages/contact) beside «من نحن» and
-- «الشحن والتوصيل», live, in both languages, with the template that shows the contact form. The stores made before get
-- it too, unless they already have a page of that handle (their own is left as it is).

CREATE OR REPLACE FUNCTION default_store_pages(p_store uuid, p_at timestamptz) RETURNS void
LANGUAGE sql
AS $$
  INSERT INTO public.content_pages (store_id, id, handle, status, title_ar, title_en, body_ar, body_en, template, created_at, updated_at)
  VALUES
    (p_store, gen_random_uuid(), 'about', 'active', 'من نحن', 'About us',
     'أهلًا بك في متجرنا. نسعد بخدمتك ونعمل على أن تصلك طلباتك كما تحب. إن كان لديك سؤال عن منتج أو عن طلب فتواصل معنا عبر وسائل الاتصال الموجودة أسفل الصفحة.',
     'Welcome to our store. We are glad to serve you and want your order to reach you just as you like it. If you have a question about a product or an order, get in touch through the contact details at the bottom of the page.',
     'page', p_at, p_at),
    (p_store, gen_random_uuid(), 'contact', 'active', 'تواصل معنا', 'Contact us',
     'يسعدنا أن نسمع منك. اكتب لنا سؤالك أو ملاحظتك في النموذج أدناه، وسنردّ عليك في أقرب وقت.',
     'We would love to hear from you. Write your question or comment in the form below and we will get back to you as soon as we can.',
     'page.contact', p_at, p_at),
    (p_store, gen_random_uuid(), 'shipping', 'active', 'الشحن والتوصيل', 'Shipping and delivery',
     'نوصّل طلباتك إلى منطقة التوصيل التي تختارها عند إتمام الطلب، وتظهر لك رسوم التوصيل قبل أن تؤكّد الطلب. للاستفسار عن طلب قائم تواصل معنا.',
     'We deliver to the delivery zone you choose at checkout, and the delivery fee is shown before you confirm your order. To ask about an existing order, get in touch with us.',
     'page', p_at, p_at)
  ON CONFLICT (store_id, handle) DO NOTHING
$$;

REVOKE ALL ON FUNCTION default_store_pages(uuid, timestamptz) FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;

-- The stores that exist: a store at a time, because the table's row level security names the store the transaction is for.
DO $$
DECLARE
  made record;
BEGIN
  FOR made IN SELECT s.id FROM public.stores s WHERE s.status <> 'deleted' LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    PERFORM public.default_store_pages(made.id, now());
  END LOOP;
  PERFORM set_config('app.store_id', '', true);
END
$$;
