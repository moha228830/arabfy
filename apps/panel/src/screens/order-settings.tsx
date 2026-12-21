// The settings of orders (spec 10.2): how long a merchant has to confirm, the most of one item per order, automatic
// confirmation, the words of the manual payment, and the WhatsApp button of the store.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { OrderSettings } from '../api/sales-schemas.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { orderSettingsBody, type OrderSettingsForm } from '../lib/sales-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function OrderSettingsSection(): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const loader = useLoad<OrderSettings>(() => api.orders.settings(store.id), store.id);
  return <Loaded loader={loader}>{(settings) => <SettingsForm settings={settings} onSaved={loader.set} />}</Loaded>;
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

function SettingsForm({ settings, onSaved }: { readonly settings: OrderSettings; readonly onSaved: (settings: OrderSettings) => void }): ReactElement {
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
    notify(tr('osettings.saved'));
    setForm(formOf(saved));
    onSaved(saved);
  }

  const say = (key: MessageKey | undefined): string | undefined => (key === undefined ? undefined : tr(key));
  return (
    <form className="card" aria-label={tr('osettings.title')} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{tr('osettings.title')}</h2>
      <p className="hint">{tr('osettings.hint')}</p>
      <div className="field-pair">
        <TextField label={tr('osettings.timeout')} value={form.confirmTimeoutHours} onChange={(confirmTimeoutHours) => change({ confirmTimeoutHours })} dir="ltr" inputMode="numeric" hint={tr('osettings.timeout.hint')} error={say(errors.timeout)} required />
        <TextField label={tr('osettings.cap')} value={form.lineQuantityCap} onChange={(lineQuantityCap) => change({ lineQuantityCap })} dir="ltr" inputMode="numeric" error={say(errors.cap)} required />
      </div>
      <CheckField label={tr('osettings.autoConfirm')} checked={form.autoConfirm} onChange={(autoConfirm) => change({ autoConfirm })} />
      <TextField label={tr('osettings.instructions')} value={form.manualPaymentInstructions} onChange={(manualPaymentInstructions) => change({ manualPaymentInstructions })} hint={tr('osettings.instructions.hint')} error={say(errors.instructions)} dir="rtl" lang="ar" multiline />
      <TextField label={tr('osettings.instructions.en')} value={form.manualPaymentInstructionsEn} onChange={(manualPaymentInstructionsEn) => change({ manualPaymentInstructionsEn })} dir="ltr" lang="en" multiline />
      <CheckField label={tr('osettings.whatsapp.button')} checked={form.whatsappButton} onChange={(whatsappButton) => change({ whatsappButton })} />
      <TextField label={tr('osettings.whatsapp.number')} value={form.whatsappNumber} onChange={(whatsappNumber) => change({ whatsappNumber })} dir="ltr" inputMode="text" error={say(errors.whatsapp)} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('osettings.save')}
      </button>
    </form>
  );
}
