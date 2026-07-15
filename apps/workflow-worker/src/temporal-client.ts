import { Client, Connection } from '@temporalio/client';
import type {
  Logger,
  StartWorkflowOptions,
  WorkflowClient,
  WorkflowHandle,
} from '@relaygrid/contracts';

/**
 * Temporal-backed implementation of the WorkflowClient port. Feature/application
 * code depends only on the port, so switching the API from the in-memory client
 * to this one is a composition-root change. `workflowIdReusePolicy` makes reused
 * ids idempotent, matching the in-memory client's semantics.
 */
export class TemporalWorkflowClient implements WorkflowClient {
  constructor(
    private readonly client: Client,
    private readonly taskQueue: string,
    private readonly logger?: Logger,
  ) {}

  async start(
    name: string,
    args: Record<string, unknown>,
    options: StartWorkflowOptions,
  ): Promise<WorkflowHandle> {
    await this.client.workflow.start(name, {
      taskQueue: this.taskQueue,
      workflowId: options.workflowId,
      args: [args],
      workflowIdReusePolicy: 'REJECT_DUPLICATE',
    });
    this.logger?.info('temporal workflow started', {
      workflow: name,
      workflowId: options.workflowId,
    });
    return { workflowId: options.workflowId };
  }
}

export async function createTemporalClient(options: {
  address: string;
  namespace: string;
}): Promise<Client> {
  const connection = await Connection.connect({ address: options.address });
  return new Client({ connection, namespace: options.namespace });
}
