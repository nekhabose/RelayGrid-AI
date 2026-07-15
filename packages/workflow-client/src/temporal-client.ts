import { Client, Connection } from '@temporalio/client';
import type {
  Logger,
  StartWorkflowOptions,
  WorkflowClient,
  WorkflowHandle,
} from '@relaygrid/contracts';
import { TASK_QUEUE } from './names';

/**
 * Temporal-backed implementation of the {@link WorkflowClient} port. Feature and
 * application code depend only on the port, so switching the API from the
 * in-memory client to this one is a single composition-root change (Workstream
 * G1.1). `workflowIdReusePolicy: REJECT_DUPLICATE` makes a replayed command that
 * reuses a deterministic workflow id idempotent — it never launches a second run,
 * matching {@link InMemoryWorkflowClient}'s semantics.
 */
export class TemporalWorkflowClient implements WorkflowClient {
  constructor(
    private readonly client: Client,
    private readonly taskQueue: string = TASK_QUEUE,
    private readonly logger?: Logger,
  ) {}

  async start(
    name: string,
    args: Record<string, unknown>,
    options: StartWorkflowOptions,
  ): Promise<WorkflowHandle> {
    try {
      await this.client.workflow.start(name, {
        taskQueue: this.taskQueue,
        workflowId: options.workflowId,
        args: [args],
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
      });
      this.logger?.info('temporal workflow started', {
        workflow: name,
        workflowId: options.workflowId,
        tenantId: options.tenantId,
      });
    } catch (err) {
      // A duplicate start for the same deterministic id is the idempotent no-op
      // we want — surface anything else.
      if (err instanceof Error && /already started|WorkflowExecutionAlreadyStarted/i.test(err.message)) {
        this.logger?.debug('temporal workflow already started (idempotent)', {
          workflow: name,
          workflowId: options.workflowId,
        });
      } else {
        throw err;
      }
    }
    return { workflowId: options.workflowId };
  }
}

/** Connect to a Temporal frontend and build a namespaced client. */
export async function createTemporalClient(options: {
  address: string;
  namespace: string;
}): Promise<Client> {
  const connection = await Connection.connect({ address: options.address });
  return new Client({ connection, namespace: options.namespace });
}
