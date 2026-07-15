/**
 * Canonical workflow + task-queue names shared by the workflow starter (the API
 * composition root) and the worker that serves them (spec §27.3). Keeping them in
 * one place stops the client and the worker from drifting apart on a string.
 */
export const TASK_QUEUE = 'relaygrid-core';

export const WORKFLOWS = {
  ping: 'pingWorkflow',
  coverLoad: 'coverLoadWorkflow',
  trackShipment: 'trackShipmentWorkflow',
  trackingException: 'trackingExceptionWorkflow',
  appointmentScheduling: 'appointmentSchedulingWorkflow',
  recoverLoad: 'recoverLoadWorkflow',
} as const;

export type WorkflowName = (typeof WORKFLOWS)[keyof typeof WORKFLOWS];
