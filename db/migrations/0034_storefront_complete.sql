-- Storefront gaps found by the audit (item 5): a new store has the two pages its theme's footer links to,
-- «من نحن» (/pages/about) and «الشحن والتوصيل» (/pages/shipping), live and in both languages, so no link of a fresh store
-- is a 404. They say only what is true of every store; the merchant edits or archives them like any page.
-- The stores made before this migration get them too, unless they already have a page of that handle.

CREATE OR REPLACE FUNCTION default_store_pages(p_store uuid, p_at timestamptz) RETURNS void
LANGUAGE sql
AS $$
  INSERT INTO public.content_pages (store_id, id, handle, status, title_ar, title_en, body_ar, body_en, template, created_at, updated_at)
  VALUES
    (p_store, gen_random_uuid(), 'about', 'active', 'من نحن', 'About us',
     'أهلًا بك في متجرنا. نسعد بخدمتك ونعمل على أن تصلك طلباتك كما تحب. إن كان لديك سؤال عن منتج أو عن طلب فتواصل معنا عبر وسائل الاتصال الموجودة أسفل الصفحة.',
     'Welcome to our store. We are glad to serve you and want your order to reach you just as you like it. If you have a question about a product or an order, get in touch through the contact details at the bottom of the page.',
     'page', p_at, p_at),
    (p_store, gen_random_uuid(), 'shipping', 'active', 'الشحن والتوصيل', 'Shipping and delivery',
     'نوصّل طلباتك إلى منطقة التوصيل التي تختارها عند إتمام الطلب، وتظهر لك رسوم التوصيل قبل أن تؤكّد الطلب. للاستفسار عن طلب قائم تواصل معنا.',
     'We deliver to the delivery zone you choose at checkout, and the delivery fee is shown before you confirm your order. To ask about an existing order, get in touch with us.',
     'page', p_at, p_at)
  ON CONFLICT (store_id, handle) DO NOTHING
$$;

-- Called by create_store (and below) only, as the owner: no application role can run it for a store of its choosing.
REVOKE ALL ON FUNCTION default_store_pages(uuid, timestamptz) FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;

CREATE OR REPLACE FUNCTION create_store(
  p_id uuid, p_name text, p_subdomain text, p_currency text, p_locale text,
  p_owner uuid, p_location_id uuid, p_location_name text, p_at timestamptz
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.store_assert_context(p_id, p_at);
  IF char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'stores.name: a store has a name of 1 to 80 characters' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.stores (id, name, subdomain, currency, default_locale, owner_account_id, created_at, status_changed_at)
    VALUES (p_id, btrim(p_name), p_subdomain, p_currency, p_locale, p_owner, p_at, p_at);
  INSERT INTO public.store_members (store_id, account_id, role, created_at)
    VALUES (p_id, p_owner, 'owner', p_at);
  INSERT INTO public.locations (store_id, id, name, is_default, created_at)
    VALUES (p_id, p_location_id, p_location_name, true, p_at);
  INSERT INTO public.store_profile (store_id, name_ar, name_en, currency, locales, primary_locale, email, updated_at)
    VALUES (
      p_id,
      public.store_profile_name_ar(p_name),
      public.store_profile_name_en(p_name),
      p_currency,
      ARRAY['ar', 'en'],
      p_locale,
      (SELECT a.email FROM public.accounts a WHERE a.id = p_owner),
      p_at
    );
  PERFORM public.default_store_pages(p_id, p_at);
END
$$;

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
