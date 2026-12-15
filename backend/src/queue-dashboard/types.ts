import type { Queue } from 'bullmq';
import type { RequestHandler, Router } from 'express';

/**
 * Configuration for mounting the authenticated Bull Board dashboard.
 */
export interface QueueDashboardOptions {
  basePath?: string;
  queues: Queue[];
  authenticate: RequestHandler;
  readOnlyMode?: boolean;
  boardTitle?: string;
}

/**
 * Exposed handle for mounting and dynamically updating the Bull Board queues.
 */
export interface QueueDashboardInstance {
  basePath: string;
  router: Router;
  setQueues(queues: Queue[]): void;
  addQueue(queue: Queue): void;
}
