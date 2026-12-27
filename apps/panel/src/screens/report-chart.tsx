// The chart of a report (spec 18.10): a bar for each row of the table, drawn in SVG from the same numbers; a negative number
// hangs under the line. The words are in the table; each bar says its own on hover.
import type { ReactElement } from 'react';

export interface Bar {
  readonly label: string;
  readonly value: string;
  readonly shown: string;
}

const WIDTH = 600;
const HEIGHT = 160;

export function ReportChart({ bars, title }: { readonly bars: readonly Bar[]; readonly title: string }): ReactElement | null {
  if (bars.length === 0) return null;
  // Positions on the screen only: the amounts themselves stay exact strings.
  const values = bars.map((b) => Number(b.value));
  const top = Math.max(0, ...values);
  const bottom = Math.min(0, ...values);
  const span = top - bottom || 1;
  const zero = (top / span) * HEIGHT;
  const step = WIDTH / bars.length;
  return (
    <svg className="report-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={title} preserveAspectRatio="none" width="100%" height={HEIGHT} direction="ltr">
      {bars.map((bar, index) => {
        const value = values[index] ?? 0;
        const height = (Math.abs(value) / span) * HEIGHT;
        return (
          <rect key={`${bar.label}-${index}`} x={index * step + step * 0.15} width={step * 0.7} y={value >= 0 ? zero - height : zero} height={height} fill="currentColor">
            <title>{`${bar.label}: ${bar.shown}`}</title>
          </rect>
        );
      })}
      <line x1="0" x2={WIDTH} y1={zero} y2={zero} stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}
