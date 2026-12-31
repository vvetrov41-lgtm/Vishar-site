/** Off unless a build turns it on. Kept apart so an OFF build loads no screen. */
export function nextActionQueueEnabled(): boolean {
  return import.meta.env.VITE_CRM_NEXT_ACTION_QUEUE_ENABLED === 'true';
}
