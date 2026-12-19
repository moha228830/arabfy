// Issuing recovery codes for somebody else's account (#221): the operator's half of the customer's «رموز الاستعادة» dialog.
// One of these codes sets a new password on that merchant's shop, so the consequence is said before the press, and the act goes
// through the super guard and is written to the audit log with both names. The customer's own sheet stays on their page.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, act, toast, field, head, button, panel, registerTab } from './super-kit.js';

async function render(sheet) {
  sheet.replaceChildren(head('استعادة حساب', 'إصدار رموزٍ لحسابٍ آخر. من يحمل الرمز يستطيع تعيين كلمة مرور ذلك الحساب، ويُسجَّل الإجراء باسمك وباسم الحساب. الرموز القديمة تُلغى كلُّها.'));
  const shown = document.createElement('pre');
  shown.hidden = true;
  shown.dir = 'ltr';
  shown.style.cssText = 'margin:.8rem 0 0;padding:.7rem;border:1px solid var(--line);border-radius:.5rem;letter-spacing:.1em;line-height:1.9;text-align:center;overflow-x:auto';
  const email = field('بريد الحساب', 'email');
  email.dir = 'ltr';
  const issue = button('أصدر رموزًا لهذا الحساب', 'primary');
  issue.onclick = async () => {
    if (email.value.trim() === '') {
      toast('اكتب بريد الحساب المراد إصدار رموز له.');
      return;
    }
    issue.disabled = true;
    const answer = await act(() => api('/api/super/accounts/recovery', { method: 'POST', body: { email: email.value.trim() } }));
    issue.disabled = false;
    if (answer && answer.recoveryCodes) {
      shown.textContent = answer.recoveryCodes.join('\n');
      shown.hidden = false;
      // Said again where the codes are: what is on screen now is all there is.
      toast('احفظ هذه الرموز الآن — لن تظهر مرّةً أخرى.', 6000);
    }
  };
  sheet.append(panel(email, issue), shown);
}

registerTab('accounts', 'استرداد الحساب', render);
