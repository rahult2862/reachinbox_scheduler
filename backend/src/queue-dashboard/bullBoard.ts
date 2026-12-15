import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import type { Queue } from 'bullmq';
import { Router } from 'express';
import type { QueueDashboardInstance, QueueDashboardOptions } from './types';

const DEFAULT_BASE_PATH = '/admin/queues';
const DEFAULT_BOARD_TITLE = 'ReachInbox Queue Dashboard';

/**
 * Creates an authenticated Bull Board Express router mounted at basePath (default /admin/queues).
 */
export function createQueueDashboard(options: QueueDashboardOptions): QueueDashboardInstance {
  if (typeof options.authenticate !== 'function') {
    throw new Error('QueueDashboardOptions.authenticate middleware is required.');
  }

  const basePath = options.basePath ?? DEFAULT_BASE_PATH;
  const readOnlyMode = options.readOnlyMode ?? false;
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(basePath);

  const toAdapter = (queue: Queue) => new BullMQAdapter(queue, { readOnlyMode });

  const { setQueues, addQueue } = createBullBoard({
    queues: options.queues.map(toAdapter),
    serverAdapter,
    options: {
      uiConfig: {
        boardTitle: options.boardTitle ?? DEFAULT_BOARD_TITLE,
      },
    },
  });

  const router = Router();
  // Enforce authentication before Bull Board UI, static assets, and JSON endpoints.
  router.use(options.authenticate);
  router.use(serverAdapter.getRouter());

  return {
    basePath,
    router,
    setQueues(queues: Queue[]) {
      setQueues(queues.map(toAdapter));
    },
    addQueue(queue: Queue) {
      addQueue(toAdapter(queue));
    },
  };
}
