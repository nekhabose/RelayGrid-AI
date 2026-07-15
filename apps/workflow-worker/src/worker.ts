import { NativeConnection, Worker } from '@temporalio/worker';
import { createLogger } from '@relaygrid/observability';
import * as activities from './activities';

/**
 * Temporal worker bootstrap. Registers the reference workflow + activities on
 * the core task queue. Requires a running Temporal server (`docker compose up`);
 * survives restarts because workflow state lives in Temporal, not in this
 * process (spec §4.5 durable execution, §33.1 workflow durability).
 */
async function run(): Promise<void> {
  const logger = createLogger({ base: { service: 'relaygrid-workflow-worker' } });
  const address = process.env.TEMPORAL_ADDRESS ?? 'localhost:7233';
  const namespace = process.env.TEMPORAL_NAMESPACE ?? 'default';
  const taskQueue = process.env.TEMPORAL_TASK_QUEUE ?? 'relaygrid-core';

  const connection = await NativeConnection.connect({ address });
  const worker = await Worker.create({
    connection,
    namespace,
    taskQueue,
    workflowsPath: require.resolve('./workflows'),
    activities,
  });

  logger.info('workflow worker started', { address, namespace, taskQueue });
  await worker.run();
}

run().catch((err) => {
  console.error('workflow worker failed', err);
  process.exit(1);
});
