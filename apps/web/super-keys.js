// The operator's security keys (#221): what is enrolled, proving the current one, and adding a backup. Moved from the customer's
// «رموز الاستعادة» dialog, where the backup button sat in the administrator's half. The ceremony itself is `admin-mfa.js`.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, toast, head, button, panel, said, registerTab } from './super-kit.js';
// oxlint-disable-next-line import/extensions
import { UI_LOCALE } from './dom.js';

async function render(sheet) {
  const status = await api('/api/super/mfa/status');
  const prove = button('التحقّق بمفتاحك الآن', 'primary');
  const backup = button('إضافة مفتاح أمان احتياطي');
  const line = said(`مفاتيح مسجّلة: ${Number(status.keyCount ?? 0).toLocaleString(UI_LOCALE)} من ٥ · ${status.verified ? 'التحقّق قائم في هذه الجلسة' : 'لم يُتحقَّق بعد في هذه الجلسة'}`);
  prove.onclick = async () => {
    prove.disabled = true;
    try {
      await window.SuperPortal.key('session');
      toast('تمّ التحقّق.');
      await render(sheet);
    } catch (error) { toast(error.message ?? 'تعذّر التحقّق'); } finally { prove.disabled = false; }
  };
  backup.onclick = async () => {
    backup.disabled = true;
    try {
      await window.SuperPortal.key('session');
      await window.SuperPortal.key('enroll');
      await window.SuperPortal.key(true);
      toast('سُجّل المفتاح الاحتياطي؛ احتفظ به في مكان مستقل.');
      await render(sheet);
    } catch (error) { toast(error.message ?? 'تعذّر تسجيل المفتاح الاحتياطي'); } finally { backup.disabled = false; }
  };
  sheet.replaceChildren(head('مفاتيح الأمان', 'كلُّ إجراءٍ في البوّابة يُطلب فيه مفتاح الأمان. احتفظ بمفتاحٍ احتياطيٍّ في مكانٍ مستقلّ.'), line, panel(prove, backup));
}

registerTab('keys', 'مفاتيح الأمان', render);
