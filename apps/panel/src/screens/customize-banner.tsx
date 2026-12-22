// The notice bar the customizer puts above its work (a build in progress, a draft that moved), shared by the screen
// and the drawers that open over it.
import type { ReactElement } from 'react';

export function Banner({ title, body, children }: { readonly title: string; readonly body: string; readonly children?: ReactElement }): ReactElement {
  return (
    <div className="notice warn cz-banner" role="status">
      <div>
        <strong>{title}</strong>
        <div>{body}</div>
      </div>
      <div className="spacer" />
      {children}
    </div>
  );
}
