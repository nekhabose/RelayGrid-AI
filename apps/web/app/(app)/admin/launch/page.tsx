import { PageHeader, Card, Chip, Stat, EmptyState } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { apiGetOrNull } from '@/lib/server-api';

export const dynamic = 'force-dynamic';

interface Criterion {
  key: string;
  description: string;
  category: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}
interface Readiness {
  decision: 'go' | 'conditional_go' | 'no_go';
  blockers: string[];
  warnings: string[];
  passed: number;
  total: number;
  criteria: Criterion[];
}
interface Rollout {
  id: string;
  strategy: string;
  fromVersion: string;
  toVersion: string;
  status: string;
  createdAt: string;
  steps: Array<{ stage: string; decision: string }>;
}

const decisionTone: Record<string, 'success' | 'warn' | 'danger'> = { go: 'success', conditional_go: 'warn', no_go: 'danger' };
const critTone: Record<string, 'success' | 'warn' | 'danger'> = { pass: 'success', warn: 'warn', fail: 'danger' };

/**
 * Launch readiness surface (Phase G5). The operator's production go/no-go: the
 * deterministic decision over live posture (durable persistence, verified identity, DR
 * readiness, observability, a tested rollback path, the pilot backfill, and the SLA) plus
 * the progressive-delivery rollout ledger. `launch:read`-gated, reusing the same grant the
 * API enforces. The API is the sole authority; this is the human view of the gate.
 */
export default async function LaunchPage() {
  const session = await pageSession();
  if (!canDo(session, 'launch:read')) return <Forbidden permission="launch:read" />;

  const readiness = await apiGetOrNull<Readiness>('/v1/enterprise/launch/readiness');
  const rollouts = canDo(session, 'deploy:manage')
    ? (await apiGetOrNull<Rollout[]>('/v1/enterprise/launch/rollouts')) ?? []
    : [];

  return (
    <div className="stack">
      <PageHeader
        title="Launch readiness"
        subtitle="Production go/no-go over live posture + the progressive-delivery rollout ledger (Phase G5)."
      />

      <Card
        title="Go / no-go"
        actions={
          readiness ? (
            <Chip tone={decisionTone[readiness.decision] ?? 'neutral'}>{readiness.decision.replace('_', ' ').toUpperCase()}</Chip>
          ) : undefined
        }
      >
        {readiness ? (
          <>
            <div className="grid cols-4">
              <Stat value={`${readiness.passed}/${readiness.total}`} label="criteria passing" />
              <Stat value={readiness.blockers.length} label="blockers" />
              <Stat value={readiness.warnings.length} label="warnings" />
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Criterion</th>
                    <th>Category</th>
                    <th>Status</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {readiness.criteria.map((c) => (
                    <tr key={c.key}>
                      <td>{c.description}</td>
                      <td>{c.category}</td>
                      <td>
                        <Chip tone={critTone[c.status] ?? 'neutral'}>{c.status}</Chip>
                      </td>
                      <td>{c.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <EmptyState>Launch readiness is unavailable.</EmptyState>
        )}
      </Card>

      {canDo(session, 'deploy:manage') && (
        <Card title="Progressive-delivery rollouts">
          {rollouts.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Strategy</th>
                    <th>From → To</th>
                    <th>Status</th>
                    <th>Steps</th>
                    <th>Started</th>
                  </tr>
                </thead>
                <tbody>
                  {rollouts.map((r) => (
                    <tr key={r.id}>
                      <td>{r.strategy}</td>
                      <td>
                        {r.fromVersion} → {r.toVersion}
                      </td>
                      <td>
                        <Chip tone={r.status === 'promoted' ? 'success' : r.status === 'rolled_back' ? 'danger' : 'warn'}>{r.status}</Chip>
                      </td>
                      <td>{r.steps.map((s) => s.decision).join(', ') || '—'}</td>
                      <td>{new Date(r.createdAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState>No rollouts recorded yet. Start a canary to prove the rollback path.</EmptyState>
          )}
        </Card>
      )}
    </div>
  );
}
