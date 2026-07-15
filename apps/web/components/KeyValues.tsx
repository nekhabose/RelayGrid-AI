import type { ReactNode } from 'react';
import { titleize } from '@/lib/format';

/** Render a plain object's top-level fields as a definition list. Scalars show
 *  inline; nested objects/arrays render as compact JSON. Used by report/admin
 *  surfaces whose payloads are open-ended. */
function renderValue(value: unknown): ReactNode {
  if (value === null || value === undefined) return <span className="muted">—</span>;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  if (typeof value === 'string') return value;
  return <code className="mono">{JSON.stringify(value)}</code>;
}

export function KeyValues({ data }: { data: Record<string, unknown> }) {
  const entries = Object.entries(data);
  if (entries.length === 0) return <div className="empty">No data.</div>;
  return (
    <dl className="definition">
      {entries.map(([key, value]) => (
        <div key={key} style={{ display: 'contents' }}>
          <dt>{titleize(key)}</dt>
          <dd>{renderValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
