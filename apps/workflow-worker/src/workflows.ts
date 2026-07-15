import { proxyActivities } from '@temporalio/workflow';
import type * as activities from './activities';

/**
 * Activity proxy with a retry policy. All external work goes through activities
 * so the workflow itself stays deterministic and replayable (spec §27.2).
 */
const { recordPingHandled } = proxyActivities<typeof activities>({
  startToCloseTimeout: '30 seconds',
  retry: { maximumAttempts: 5, initialInterval: '1 second', backoffCoefficient: 2 },
});

/**
 * The Phase 0 reference workflow: durable, retryable, and safe across worker
 * restarts. It stands in for the Phase 1 `coverLoad` workflow (validate →
 * candidates → outreach → negotiate → reserve → book → track), proving the
 * engine and conventions end to end.
 */
export async function pingWorkflow(input: {
  pingId: string;
}): Promise<{ pingId: string; handledAt: string }> {
  return recordPingHandled({ pingId: input.pingId });
}
