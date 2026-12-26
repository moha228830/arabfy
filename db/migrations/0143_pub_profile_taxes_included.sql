-- Spec 18.8 and 11.x: a theme may print «شامل الضريبة» when the prices of the store hold the tax. The render role reads no table, so the one
-- fact it may know (the store is registered for tax AND its prices include it) is a column of the profile view, added at the end.
-- Redefines pub_stores_profile from its newest definition (0032) with one more column; the grants of 0003 stay on the view.
CREATE OR REPLACE VIEW pub_stores_profile WITH (security_barrier = true) AS
SELECT p.store_id, p.name_ar, p.name_en, p.currency, p.locales, p.primary_locale, p.email, p.phone, p.whatsapp,
       p.description_ar, p.description_en, p.logo_media_id,
       (SELECT m.content_type FROM media_objects m WHERE m.store_id = p.store_id AND m.id = p.logo_media_id) AS logo_content_type,
       coalesce((SELECT t.registered AND t.prices_include_tax FROM store_tax_settings t WHERE t.store_id = p.store_id), false) AS taxes_included
FROM store_profile p;

-- A page now reads the store's tax settings (through the profile view), so a change to them moves the pages' revision like any other (0018).
CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON store_tax_settings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON store_tax_settings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION store_revision_bump();
