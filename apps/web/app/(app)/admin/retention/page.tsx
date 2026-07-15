import { PageHeader, Card } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { apiGetOrNull } from '@/lib/server-api';
import { KeyValues } from '@/components/KeyValues';

export const dynamic = 'force-dynamic';

/**
 * Data-retention & erasure surface (Phase G4 — compliance program, §32). Shows
 * the configured retention window and documents the right-to-erasure control.
 * `compliance:erase`-gated. Erasure itself is executed via
 * `POST /v1/enterprise/compliance/erasure` (audited, irreversible).
 */
export default async function RetentionPage() {
  const session = await pageSession();
  if (!canDo(session, 'compliance:erase')) return <Forbidden permission="compliance:erase" />;

  const policy = await apiGetOrNull<{ dataRetentionDays: number }>('/v1/enterprise/compliance/retention-policy');
  const years = policy ? Math.round((policy.dataRetentionDays / 365) * 10) / 10 : null;

  return (
    <div className="stack">
      <PageHeader
        title="Data retention & erasure"
        subtitle="Retention window and GDPR/CCPA right-to-erasure controls (spec §32)."
      />
      <Card title="Retention policy">
        {policy ? (
          <KeyValues data={{ dataRetentionDays: policy.dataRetentionDays, approxYears: years }} />
        ) : (
          <div className="empty">Retention policy unavailable.</div>
        )}
      </Card>
      <Card title="Right to erasure">
        <p className="muted">
          Erasing a subject irreversibly redacts their personal data (name, phone, email, precise location) while
          preserving non-PII operational references. The erasure action is written to the immutable audit log — the
          record of what was erased, by whom, and why outlives the data it removes.
        </p>
        <p className="muted">
          Execute via <code className="mono">POST /v1/enterprise/compliance/erasure</code> with{' '}
          <code className="mono">{'{ subjectType: "driver", subjectId }'}</code>.
        </p>
      </Card>
    </div>
  );
}
