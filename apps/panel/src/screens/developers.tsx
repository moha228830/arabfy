// The developers area (spec 18.12): API keys and webhooks. The owner's alone, as the server is the judge of.
import type { ReactElement } from 'react';
import { usePanel, useStore } from '../ui/context.tsx';
import { PageHead } from '../ui/parts.tsx';
import { KeysSection } from './developers-keys.tsx';
import { WebhooksSection } from './developers-webhooks.tsx';

export function DevelopersScreen(): ReactElement {
  const { tr } = usePanel();
  const store = useStore();
  return (
    <>
      <PageHead title={tr('dev.title')} />
      {store.role === 'owner' ? (
        <>
          <p className="hint">{tr('dev.hint')}</p>
          <KeysSection />
          <WebhooksSection />
        </>
      ) : (
        <p className="notice">{tr('dev.owner_only')}</p>
      )}
    </>
  );
}
