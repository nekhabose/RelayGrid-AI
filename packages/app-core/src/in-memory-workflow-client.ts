import type {
  Logger,
  StartWorkflowOptions,
  WorkflowClient,
  WorkflowHandle,
} from '@relaygrid/contracts';

export interface StartedWorkflow {
  name: string;
  args: Record<string, unknown>;
  options: StartWorkflowOptions;
}

/**
 * In-memory workflow client — the Phase 0 default. It records started workflows
 * (so the reference flow and tests can assert exactly one was launched) without
 * requiring a Temporal server. The production TemporalWorkflowClient implements
 * the same port; feature code is identical either way.
 *
 * `start` is keyed by workflowId, so a replayed command that reuses the same
 * deterministic workflowId does not launch a duplicate run — matching Temporal's
 * "workflow id reuse" semantics.
 */
export class InMemoryWorkflowClient implements WorkflowClient {
  private readonly started = new Map<string, StartedWorkflow>();

  constructor(private readonly logger?: Logger) {}

  async start(
    name: string,
    args: Record<string, unknown>,
    options: StartWorkflowOptions,
  ): Promise<WorkflowHandle> {
    if (!this.started.has(options.workflowId)) {
      this.started.set(options.workflowId, { name, args, options });
      this.logger?.info('workflow started', {
        workflow: name,
        workflowId: options.workflowId,
        tenantId: options.tenantId,
      });
    }
    return { workflowId: options.workflowId };
  }

  all(): StartedWorkflow[] {
    return [...this.started.values()];
  }

  count(): number {
    return this.started.size;
  }
}
