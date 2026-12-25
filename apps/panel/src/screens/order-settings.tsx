// The settings of orders (spec 10.2), one record shown in two places: the orders screen takes how long a merchant has
// to confirm, the most of one item per order, automatic confirmation and the WhatsApp button; the payment screen takes
// the words of the manual payment. Each part saves the whole record, so what the other part shows is never lost.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { OrderSettings } from '../api/sales-schemas.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { orderSettingsBody, type OrderSettingsForm } from '../lib/sales-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export type SettingsPart = 'orders' | 'payment';

export function OrderSettingsSection({ part }: { readonly part: SettingsPart }): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const loader = useLoad<OrderSettings>(() => api.orders.settings(store.id), store.id);
  return <Loaded loader={loader}>{(settings) => <SettingsForm part={part} settings={settings} onSaved={loader.set} />}</Loaded>;
}

const formOf = (settings: OrderSettings): OrderSettingsForm => ({
  confirmTimeoutHours: String(settings.confirmTimeoutHours),
  lineQuantityCap: String(settings.lineQuantityCap),
  autoConfirm: settings.autoConfirm,
  manualPaymentInstructions: settings.manualPaymentInstructions,
  manualPaymentInstructionsEn: settings.manualPaymentInstructionsEn,
  whatsappButton: settings.whatsappButton,
  whatsappNumber: settings.whatsappNumber,
});

function SettingsForm({ part, settings, onSaved }: { readonly part: SettingsPart; readonly settings: OrderSettings; readonly onSaved: (settings: OrderSettings) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [form, setForm] = useState<OrderSettingsForm>(() => formOf(settings));
  const [errors, setErrors] = useState<Readonly<Partial<Record<'timeout' | 'cap' | 'instructions' | 'whatsapp', MessageKey>>>>({});
  const action = useAction();
  const change = (patch: Partial<OrderSettingsForm>): void => {
    setForm((was) => ({ ...was, ...patch }));
    setErrors({});
  };

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = orderSettingsBody(form);
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const saved = await action.run(() => api.orders.saveSettings(store.id, made.body));
    if (saved === undefined) return;
    notify(tr(part === 'orders' ? 'osettings.saved' : 'payment.manual.saved'));
    setForm(formOf(saved));
    onSaved(saved);
  }

  const say = (key: MessageKey | undefined): string | undefined => (key === undefined ? undefined : tr(key));
  const title = part === 'orders' ? 'osettings.title' : 'payment.manual.title';
  return (
    <form className="card" aria-label={tr(title)} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{tr(title)}</h2>
      {part === 'orders' ? (
        <>
          <p className="hint">{tr('osettings.hint')}</p>
          <div className="field-pair">
            <TextField label={tr('osettings.timeout')} value={form.confirmTimeoutHours} onChange={(confirmTimeoutHours) => change({ confirmTimeoutHours })} dir="ltr" inputMode="numeric" hint={tr('osettings.timeout.hint')} error={say(errors.timeout)} required />
            <TextField label={tr('osettings.cap')} value={form.lineQuantityCap} onChange={(lineQuantityCap) => change({ lineQuantityCap })} dir="ltr" inputMode="numeric" error={say(errors.cap)} required />
          </div>
          <CheckField label={tr('osettings.autoConfirm')} checked={form.autoConfirm} onChange={(autoConfirm) => change({ autoConfirm })} />
          <CheckField label={tr('osettings.whatsapp.button')} checked={form.whatsappButton} onChange={(whatsappButton) => change({ whatsappButton })} />
          <TextField label={tr('osettings.whatsapp.number')} value={form.whatsappNumber} onChange={(whatsappNumber) => change({ whatsappNumber })} dir="ltr" inputMode="text" error={say(errors.whatsapp)} />
        </>
      ) : (
        <>
          <TextField label={tr('osettings.instructions')} value={form.manualPaymentInstructions} onChange={(manualPaymentInstructions) => change({ manualPaymentInstructions })} hint={tr('osettings.instructions.hint')} error={say(errors.instructions)} dir="rtl" lang="ar" multiline />
          <TextField label={tr('osettings.instructions.en')} value={form.manualPaymentInstructionsEn} onChange={(manualPaymentInstructionsEn) => change({ manualPaymentInstructionsEn })} dir="ltr" lang="en" multiline />
        </>
      )}
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr(part === 'orders' ? 'osettings.save' : 'payment.manual.save')}
      </button>
    </form>
  );
}
