// A store that asks for two-step sign-in and an account that has not set it up (spec 18.13): said plainly, with the way
// to set it up, and nothing else of the store.
import type { ReactElement } from 'react';
import { hashOf } from '../lib/router.ts';
import { usePanel } from '../ui/context.tsx';
import { Empty, PageHead } from '../ui/parts.tsx';

export function StoreLocked({ name }: { readonly name: string }): ReactElement {
  const { tr } = usePanel();
  return (
    <>
      <PageHead title={name} />
      <Empty title={tr('lock.title')} hint={tr('lock.body')}>
        <p>
          <a className="btn primary" href={hashOf({ screen: 'security' })}>
            {tr('lock.link')}
          </a>
        </p>
      </Empty>
    </>
  );
}
