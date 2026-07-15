import Link from 'next/link';
import { PageHeader } from './ui';

/** Rendered when the signed-in roles lack the permission a surface requires. */
export function Forbidden({ permission }: { permission?: string }) {
  return (
    <div className="content">
      <PageHeader title="Not authorized" subtitle="Your role does not grant access to this surface." />
      <div className="card">
        <p className="muted">
          This view requires the <span className="mono">{permission ?? 'required'}</span> permission. Switch to a
          persona that holds it, or ask an administrator to grant your role access.
        </p>
        <Link className="btn" href="/">
          Back to your home
        </Link>
      </div>
    </div>
  );
}
