/**
 * Readiness aggregation (Phase G4 — spec §33.3). The gap audit found
 * `/health/ready` returned a hardcoded `{ repository: 'ok', ... }`. This
 * aggregator holds real probes registered at the composition root — e.g. a
 * `SELECT 1` against the Postgres pool — and reports `ready` only if every probe
 * passes, so a load balancer can actually drain an instance whose database is
 * unreachable. Each probe is time-bounded and failure-isolated: a probe that
 * throws or times out reports `down`, never hangs the health check.
 */
export type ProbeResult = 'ok' | 'down';

export interface HealthProbe {
  name: string;
  check: () => Promise<boolean>;
}

export class HealthAggregator {
  private readonly probes: HealthProbe[] = [];

  constructor(private readonly timeoutMs = 2000) {}

  register(name: string, check: () => Promise<boolean>): this {
    this.probes.push({ name, check });
    return this;
  }

  async ready(): Promise<{ status: 'ready' | 'degraded'; checks: Record<string, ProbeResult> }> {
    const checks: Record<string, ProbeResult> = {};
    await Promise.all(
      this.probes.map(async (p) => {
        checks[p.name] = (await this.runProbe(p)) ? 'ok' : 'down';
      }),
    );
    const status = Object.values(checks).every((v) => v === 'ok') ? 'ready' : 'degraded';
    return { status, checks };
  }

  private async runProbe(probe: HealthProbe): Promise<boolean> {
    try {
      const result = await Promise.race([
        probe.check(),
        new Promise<boolean>((_, reject) =>
          setTimeout(() => reject(new Error('probe timeout')), this.timeoutMs),
        ),
      ]);
      return result === true;
    } catch {
      return false;
    }
  }
}
