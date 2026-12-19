// Moved from the customer's page into the operator's portal (#221): the same screen and sentences, on `/api/super/*`.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, act, toast, money, registerTab } from './super-kit.js';

/**
 * Which product a purchase was for, on the operator's repair screen.
 *
 * Three products share one purchase row, and an operator granting one by hand
 * has to know which — «فعّلها» on a points top-up and on a hosting year are
 * different acts with different consequences.
 */
const KIND_SAID = Object.assign(Object.create(null), {
  hosting: 'استضافة',
  'points-plan': 'باقة رصيد',
  'points-topup': 'شحن رصيد',
  'domain-registration': 'تسجيل دومين',
  'domain-renewal': 'تجديد دومين',
  'domain-restoration': 'استعادة دومين',
  'server-order': 'خادم خاص',
  'server-renewal': 'تجديد خادم',
  launch: 'فاتورة إطلاق مجمّعة',
});

async function render(sheet) {
  sheet.append(
    Object.assign(document.createElement('h2'), { textContent: 'مدفوعات لم تُفعَّل' }),
    Object.assign(document.createElement('p'), {
      textContent: 'عمليّاتٌ اكتمل دفعُها ولم تُطبَّق باقتُها — اضغط «فعّلها» لتطبيقها الآن؛ '
        + 'وما تعذّر تطبيقه فأعِد مبلغه لصاحبه من لوحة بوّابة الدفع ثمّ سجّل ذلك. '
        + 'ودفعاتٌ لم يطابق مبلغُها طلبَها فلم يبدأ شيء — راجِع كلًّا منها في لوحة بوّابة الدفع: '
        + 'إن وصل كاملًا فأكمِل الطلب، وإلّا فأعِد المبلغ لصاحبه ثمّ سجّل ذلك.',
    }),
  );
  const list = document.createElement('div');
  list.style.cssText = 'display:grid;gap:.5rem';
  sheet.append(list);

  const draw = async () => {
    list.replaceChildren(
      Object.assign(document.createElement('div'), { textContent: 'يُقرأ…' }),
    );
    const answer = await api('/api/super/payments/stuck').catch((error) => ({ error: error.message }));
    list.replaceChildren();
    if (answer.error) {
      list.append(
        Object.assign(document.createElement('div'), {
          textContent: answer.error,
          style: 'color:var(--danger)',
        }),
      );
      return;
    }
    const rows = answer.purchases ?? [];
    if (rows.length === 0) {
      // The ordinary state, and worth saying rather than showing an empty box
      // that reads like a screen that failed to load.
      list.append(
        Object.assign(document.createElement('div'), {
          textContent: 'لا شيء عالق — كلّ ما دُفع فُعِّل.',
          style: 'opacity:.7',
        }),
      );
      return;
    }
    for (const row of rows) {
      const card = document.createElement('div');
      card.style.cssText =
        'border:1px solid var(--line);border-radius:.5rem;padding:.6rem .7rem;display:grid;gap:.35rem';
      /**
       * Translated here, before any text is built — the same shape the
       * domains panel uses, and for the same reason this page bans engine
       * identifiers inside a sink: a kind the server grows tomorrow must not
       * arrive on an operator's screen as `points-topup`.
       *
       * `Object.create(null)` under it, so a kind of `constructor` reaches no
       * prototype and blanks nothing.
       */
      const kindSaid = KIND_SAID[row.kind] ?? 'شراء';
      const whose = row.projectId ?? row.ownerId;
      card.append(
        Object.assign(document.createElement('div'), {
          /**
           * What was actually paid, and what it was for.
           *
           * This read `row.payable`, which is a field on a **coupon quote**
           * and not on a purchase — so every stuck payment on this screen
           * showed as «٠ دولار», on the one screen whose whole job is telling
           * an operator how much somebody paid before they grant it by hand.
           * The row's own field is `amount`.
           *
           * And `projectId` is absent on a points purchase, which belongs to
           * an account rather than to a shop. Falling through to the buyer is
           * not a nicety: the alternative on that row is the literal word
           * «undefined» in front of the person deciding whether to hand out a
           * plan.
           */
          textContent: `${whose} · ${kindSaid} ${row.planId} · ${money(row.amount ?? 0)}`,
          style: 'font-weight:700',
        }),
        Object.assign(document.createElement('div'), {
          /**
           * What the gateway's answer was read as, beside what was asked —
           * a reading, not the money: the operator checks the transaction
           * itself on the gateway's screen before deciding.
           */
          textContent: row.owes === 'review'
            // The gateway's own amount when it was converted; else the order's, which is what was charged.
            ? `قُرئ من ردّ البوّابة ${String(row.receivedAmount ?? '؟')} والمطلوب ${String(row.gatewayAmount ?? row.amount ?? '؟')} ${row.gatewayCurrency ?? row.currency ?? ''}`
              + ` · رقم العمليّة ${row.paymentId ?? 'غير معروف'} — راجِع العمليّة في لوحة البوّابة`
            // Accepted after review and not applied (yet — or refused by what it was for): said, so it is not read as new.
            : (row.detail ?? 'دُفعت ولم تُفعَّل') + (row.acceptedAt ? ' · قُبلت بعد مراجعة مبلغها ولم تُطبَّق' : ''),
          style: 'font-size:.82rem;opacity:.75',
        }),
      );
      /**
       * A part of a launch's one invoice: its money is a share of that
       * invoice's payment, and only that share goes back — never the whole
       * payment, whose other parts were delivered.
       */
      if (typeof row.parentId === 'string') {
        card.append(Object.assign(document.createElement('div'), {
          textContent: `جزءٌ من فاتورة إطلاقٍ مجمّعة (${row.parentId}) · رقم العمليّة ${row.paymentId ?? 'غير معروف'} — `
            + `عند الإعادة أعِد ${String(row.gatewayAmount ?? row.amount ?? '؟')} ${row.gatewayCurrency ?? row.currency ?? ''} فقط، لا المبلغ كلّه`,
          style: 'font-size:.82rem;font-weight:600',
        }));
      }
      /**
       * Money held, decided by the one looking at the gateway's own record:
       * under review, the whole amount is there — complete the order; money
       * that went back through the gateway's screen — record it. Two presses
       * each, because neither can be taken back. On a paid row only once its
       * grant was watched failing (`grantFailedAt`): before that it may be a
       * grant still running — and the platform voids it at what it bought
       * before it records anything, so the two cannot both land.
       */
      const decide = (label, armedLabel, decision, said, className, registrarChecked) => {
        const button = Object.assign(document.createElement('button'), { className, textContent: label });
        let armed = false;
        button.onclick = async () => {
          if (!armed) {
            armed = true;
            button.textContent = armedLabel;
            setTimeout(() => {
              armed = false;
              if (!button.disabled) button.textContent = label;
            }, 6000);
            return;
          }
          button.disabled = true;
          button.textContent = 'يُسجَّل…';
          const done = await act(() =>
            api('/api/super/payments/stuck', { method: 'POST', body: { purchaseId: row.id, decision, registrarChecked } }),
          );
          if (done) toast(said);
          await draw();
        };
        return button;
      };
      /**
       * Paid in full with a code: there is no money to return — the press
       * cancels it and gives its code's use back. ⚠️ «أعدتُ المبلغ» recorded a
       * refund of nothing, and the merchant read «أعدنا إليك دفعتك كاملةً»
       * (review, 2026-09-26).
       */
      /**
       * Money goes back in two presses, in this order. First «أقفِلها
       * للإعادة»: the platform voids it at what it bought — refused, and
       * said why, if it was applied or is at a registrar — so nothing can
       * apply it any more. Only then does this card ask for the refund at
       * the gateway, and «أعدتُ المبلغ» records it. ⚠️ The other way round,
       * the operator refunded first and a void that then answered «applied»
       * left the money gone and the product delivered (audit, 2026-09-30).
       */
      const locked = Boolean(row.returnLockedAt);
      const refunded = () => row.paymentId === 'coupon'
        ? decide('ألغِها — لم يُدفع عليها شيء', 'اضغط مرّةً أخرى — ألغِها', 'refunded', 'أُلغيت، ورُدّ استعمال الكود.', 'bordered')
        : locked
          ? decide('أعدتُ المبلغ', 'اضغط مرّةً أخرى — أعدتُه فعلًا', 'refunded', 'سُجّلت إعادة المبلغ.', 'bordered')
          : decide('أقفِلها للإعادة', 'اضغط مرّةً أخرى — لا يُطبَّق منها شيء بعد الآن', 'lock', 'أُقفلت — أعِد المبلغ الآن من لوحة البوّابة، ثمّ اضغط «أعدتُ المبلغ».', 'bordered');
      if (locked && row.paymentId !== 'coupon') {
        card.append(Object.assign(document.createElement('div'), {
          textContent: 'أُقفلت للإعادة: لا يُطبَّق منها شيء بعد الآن. أعِد المبلغ من لوحة البوّابة، ثمّ اضغط «أعدتُ المبلغ».',
          style: 'font-size:.82rem;font-weight:600',
        }));
      }
      /**
       * A domain whose order stopped for a person over a call the registrar
       * never answered with a refusal: «أعدتُ المبلغ» is refused there, and
       * this is the way back — the administrator's own word, named, that the
       * registrar's panel shows nothing standing. The server takes it only
       * while the order is stopped.
       */
      const domainRow = typeof row.kind === 'string' && row.kind.startsWith('domain-');
      // A code worth all of it: the same word, said as the cancellation it is.
      const checkedRefund = () => row.paymentId === 'coupon'
        ? decide('تحقّقتُ من لوحة المسجّل — ألغِها', 'اضغط مرّةً أخرى — لا تسجيل ولا تجديد قائم لدى المسجّل', 'refunded', 'أُلغيت، ورُدّ استعمال الكود.', 'bordered', true)
        : decide('تحقّقتُ من لوحة المسجّل — أقفِلها', 'اضغط مرّةً أخرى — لا تسجيل ولا تجديد قائم لدى المسجّل', 'lock', 'أُقفلت — أعِد المبلغ الآن من لوحة البوّابة، ثمّ اضغط «أعدتُ المبلغ».', 'bordered', true);
      /**
       * A server held past its deadline by this very payment is let go by a
       * refund: said before the press, to the one deciding.
       */
      if (row.kind === 'server-renewal' && (row.owes === 'review' || row.grantFailedAt)) {
        card.append(Object.assign(document.createElement('div'), {
          textContent: 'تجديد خادم: إن أعدتَ المبلغ وقد فات موعد تجديده أُلغي الخادم — فورًا إن انتهت مدّته — ومعه كلّ ما عليه.',
          style: 'font-size:.82rem;color:var(--danger)',
        }));
      }
      const actions = document.createElement('div');
      actions.className = 'row';
      card.append(actions);
      list.append(card);
      if (row.owes === 'review') {
        // Locked for return: its money may be on its way back — never completed after that.
        if (!locked) {
          actions.append(decide('وصل كاملًا — أكمِل الطلب', 'اضغط مرّةً أخرى — تحقّقتُ أنّه وصل كاملًا', 'accept', 'أُكمل الطلب.', 'primary'));
        }
        actions.append(refunded());
        continue;
      }
      const go = Object.assign(document.createElement('button'), {
        className: 'primary',
        textContent: 'فعّلها',
      });
      go.onclick = async () => {
        go.disabled = true;
        go.textContent = 'يُفعَّل…';
        const done = await act(() =>
          api('/api/super/payments/stuck', { method: 'POST', body: { purchaseId: row.id } }),
        );
        // Redrawn from the platform either way: a repair that succeeded
        // removes the row, and one that failed must not leave a button
        // claiming otherwise.
        if (done) toast('فُعِّلت.');
        await draw();
      };
      // Stopped after it was applied: completed where its order is, or returned — never «فعّلها» (the server refuses it too).
      // Locked for return: voided at what it bought, so «فعّلها» could only fail.
      if (!row.reopenedAt && !locked) actions.append(go);
      // Its exit when it cannot be applied — only after a failure was watched, never over a grant still running.
      if (row.grantFailedAt) actions.append(refunded());
      if (row.grantFailedAt && domainRow && !locked) {
        actions.append(checkedRefund());
        card.append(Object.assign(document.createElement('div'), {
          textContent: 'دومين: إن رُفض «أقفِلها للإعادة» لأنّ طلبه عند المسجّل، فافتح لوحة المسجّل — وألغِ الطلب هناك إن كان معلّقًا — ثمّ استعمل «تحقّقتُ من لوحة المسجّل».',
          style: 'font-size:.82rem;opacity:.75',
        }));
      }
    }
  };
  await draw();
}

registerTab('payments', 'المشتريات العالقة', render);
