/**
 * Pure display formatters (Workstream G3.1). No framework imports so they are
 * unit-testable in the node vitest environment.
 */

/** Money is carried as integer USD cents across the domain; render as $X,XXX.YY. */
export function usdCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || Number.isNaN(cents)) return '—';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

/** Domain Money is `{ currency, cents }` (integer cents); also accept raw numbers. */
export function money(value: unknown): string {
  if (value == null) return '—';
  if (typeof value === 'number') return usdCents(Math.round(value * 100));
  if (typeof value === 'object' && value !== null && 'cents' in value) {
    const c = (value as { cents: unknown }).cents;
    if (typeof c === 'number') return usdCents(c);
  }
  return String(value);
}

/** Turn a snake_case / kebab-case status into Title Case for chips. */
export function titleize(value: string | null | undefined): string {
  if (!value) return '—';
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Compact, locale-stable timestamp. Falsy → em dash. */
export function timestamp(value: string | number | null | undefined): string {
  if (value == null || value === '') return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z');
}

/** Relative "3m ago" / "2h ago" for activity feeds. */
export function relativeTime(value: string | number | null | undefined, now = Date.now()): string {
  if (value == null || value === '') return '—';
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return String(value);
  const diff = Math.max(0, now - then);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Semantic tone for a status chip, so CSS can colour it consistently. */
export type Tone = 'neutral' | 'info' | 'success' | 'warn' | 'danger';

export function statusTone(status: string | null | undefined): Tone {
  if (!status) return 'neutral';
  const s = status.toLowerCase();
  if (['booked', 'confirmed', 'delivered', 'pod_received', 'resolved', 'clear', 'compliant', 'active', 'sent', 'proceed', 'accept'].some((k) => s.includes(k)))
    return 'success';
  if (['open', 'pending', 'needs_info', 'countered', 'matching', 'sourcing', 'negotiating', 'await', 'requires_human_review', 'acknowledged', 'require_confirmation'].some((k) => s.includes(k)))
    return 'warn';
  if (['block', 'blocked', 'failed', 'cancelled', 'escalated', 'not_ready', 'breach', 'quarantine', 'dead', 'expired', 'error'].some((k) => s.includes(k)))
    return 'danger';
  if (['dispatched', 'in_transit', 'en_route', 'arrived', 'loading', 'unloading', 'picked_up', 'rematching'].some((k) => s.includes(k)))
    return 'info';
  return 'neutral';
}
