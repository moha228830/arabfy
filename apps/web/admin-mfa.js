// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { activateDialog, deactivateDialog } from './dialog-stack.js';

const binary = (value) =>
  Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.codePointAt(0));
const encoded = (value) =>
  btoa(String.fromCodePoint(...new Uint8Array(value)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
function browserOptions(options, register) {
  const result = { ...options, challenge: binary(options.challenge) };
  if (register) {
    result.user = { ...options.user, id: binary(options.user.id) };
    result.excludeCredentials = options.excludeCredentials?.map((key) => ({
      ...key,
      id: binary(key.id),
    }));
  } else
    result.allowCredentials = options.allowCredentials?.map((key) => ({
      ...key,
      id: binary(key.id),
    }));
  return result;
}
function credentialJson(credential, register) {
  const response = credential.response;
  return {
    id: credential.id,
    rawId: encoded(credential.rawId),
    type: credential.type,
    clientExtensionResults: credential.getClientExtensionResults(),
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    response: register
      ? {
          clientDataJSON: encoded(response.clientDataJSON),
          attestationObject: encoded(response.attestationObject),
          transports: response.getTransports?.() ?? [],
        }
      : {
          clientDataJSON: encoded(response.clientDataJSON),
          authenticatorData: encoded(response.authenticatorData),
          signature: encoded(response.signature),
          userHandle: response.userHandle === null ? null : encoded(response.userHandle),
        },
  };
}
/** One explicit user gesture and one prompt for concurrent administrative reads.
 * Privileged mutations are never replayed automatically after a step-up. */
export function createAdminMfa({ api, currentToken }) {
  let pending;
  let pendingToken;
  let enrollmentPermit;
  let enrollmentOwner;
  return async function ensure(token, mode = 'session') {
    const enrollBackup = mode === true,
      authorizeEnrollment = mode === 'enroll';
    if (token !== currentToken()) throw new Error('تغيّرت الجلسة؛ أعد تسجيل الدخول');
    if (pending && pendingToken === token) return pending;
    pendingToken = token;
    const flight = (async () => {
      if (!window.isSecureContext || !window.PublicKeyCredential)
        throw new Error('التحقق الأمني يحتاج متصفحًا يدعم مفاتيح الأمان واتصال HTTPS');
      const status = await api('/api/super/mfa/status');
      // The owner turned the key proof off (NOBEL_SUPER_PASSWORD_ONLY): nothing to ask, unless a key is being added on purpose.
      if (status.required === false && !enrollBackup && !authorizeEnrollment) return;
      if (status.verified && !enrollBackup && !authorizeEnrollment) return;
      if (enrollBackup && !status.verified)
        throw new Error('تحقّق بمفتاحك الحالي قبل إضافة مفتاح احتياطي');
      if (enrollBackup && status.keyCount >= 5)
        throw new Error('وصلت إلى الحد الأقصى: خمسة مفاتيح');
      let register = enrollBackup || !status.enrolled;
      let credentialId;
      await new Promise((resolve, reject) => {
        const overlay = document.createElement('div');
        overlay.className = 'overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        const sheet = document.createElement('div');
        sheet.className = 'sheet';
        const title = document.createElement('h2');
        title.id = 'admin-mfa-title';
        title.textContent = register
          ? 'إعداد حماية الإدارة'
          : authorizeEnrollment
          ? 'تأكيد إضافة مفتاح احتياطي'
          : 'التحقق من المشرف';
        overlay.setAttribute('aria-labelledby', title.id);
        const detail = document.createElement('p');
        detail.textContent = register
          ? enrollBackup
            ? 'استخدم مفتاحًا آخر مستقلًا، وأكّد هويتك على الجهاز. احتفظ به للوصول إذا فقدت مفتاحك الأساسي.'
            : 'التسجيل الأول يحتاج تصريحًا مؤقتًا من المشغّل. بعدها اختر مفتاح أمان أو passkey، وأكّد هويتك على الجهاز.'
          : authorizeEnrollment
          ? 'تحقّق بمفتاحك الحالي للسماح بإضافة مفتاح احتياطي. تابع الإضافة مباشرة بعد التحقق.'
          : 'استخدم مفتاح الأمان أو passkey المسجّل لهذا الحساب. يبقى التحقق صالحًا لخمس دقائق كحد أقصى.';
        const permit = document.createElement('input');
        permit.type = 'password';
        permit.autocomplete = 'off';
        permit.maxLength = 43;
        permit.placeholder = 'تصريح التسجيل المؤقت';
        permit.setAttribute('aria-label', 'تصريح التسجيل المؤقت');
        const message = document.createElement('p');
        message.setAttribute('role', 'status');
        const confirm = document.createElement('button');
        confirm.type = 'button';
        confirm.textContent = register ? 'تسجيل مفتاح الأمان' : 'التحقق بمفتاح الأمان';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'إلغاء';
        const controller = new AbortController();
        let closed = false;
        const finish = (error) => {
          if (closed) return;
          closed = true;
          controller.abort();
          permit.value = '';
          deactivateDialog(overlay);
          overlay.remove();
          if (error) reject(error);
          else resolve();
        };
        cancel.addEventListener('click', () => {
          finish(new Error('أُلغي التحقق الأمني'));
        });
        const verify = async () => {
          confirm.disabled = true;
          message.textContent = 'أكّد التحقق على جهازك…';
          try {
            if (token !== currentToken()) throw new Error('تغيّرت الجلسة؛ أعد تسجيل الدخول');
            const kind = register ? 'register' : 'authenticate';
            const request = await api(`/api/super/mfa/${kind}/options`, {
              method: 'POST',
              body: {
                permit: register && !enrollBackup ? permit.value.trim() : undefined,
                credentialId,
                enrollmentPermit:
                  register && enrollBackup && enrollmentOwner === token
                    ? enrollmentPermit
                    : undefined,
                purpose: authorizeEnrollment ? 'enroll' : 'session',
              },
            });
            permit.value = '';
            if (register && enrollBackup) {
              enrollmentPermit = undefined;
              enrollmentOwner = undefined;
            }
            const publicKey = browserOptions(request.options, register);
            const credential = register
              ? await navigator.credentials.create({ publicKey, signal: controller.signal })
              : await navigator.credentials.get({ publicKey, signal: controller.signal });
            if (!credential || token !== currentToken())
              throw new Error('تغيّرت الجلسة أو أُلغي التحقق');
            const verified = await api(`/api/super/mfa/${kind}/verify`, {
              method: 'POST',
              body: {
                challengeId: request.challengeId,
                response: credentialJson(credential, register),
              },
            });
            if (token !== currentToken()) throw new Error('تغيّرت الجلسة؛ أعد تسجيل الدخول');
            if (authorizeEnrollment) {
              enrollmentPermit = verified.enrollmentPermit;
              enrollmentOwner = token;
            }
            if (register) {
              register = false;
              credentialId = credential.id;
              permit.remove();
              title.textContent = 'إثبات مفتاح الأمان المسجّل';
              detail.textContent =
                'سُجّل المفتاح. تحقّق به الآن لإثبات امتلاكك له قبل منح صلاحيات الإدارة.';
              confirm.textContent = 'التحقق بمفتاح الأمان';
              message.textContent = '';
              confirm.disabled = false;
              return;
            }
            finish();
          } catch (error) {
            if (closed) return;
            message.textContent =
              error.name === 'NotAllowedError'
                ? 'أُلغي الطلب أو انتهت مهلته. حاول مجددًا؛ وللتسجيل الأول اطلب تصريحًا جديدًا من المشغّل.'
                : error.message ?? 'تعذّر التحقق الأمني';
            confirm.disabled = false;
          }
        };
        confirm.addEventListener('click', () => {
          void verify();
        });
        sheet.append(title, detail);
        if (register && !enrollBackup) sheet.append(permit);
        sheet.append(message, confirm, cancel);
        overlay.append(sheet);
        document.body.append(overlay);
        activateDialog(overlay, () => {
          finish(new Error('أُلغي التحقق الأمني'));
        });
      });
    })();
    pending = flight;
    try {
      await flight;
    } finally {
      if (pending === flight) {
        pending = undefined;
        pendingToken = undefined;
      }
    }
  };
}
