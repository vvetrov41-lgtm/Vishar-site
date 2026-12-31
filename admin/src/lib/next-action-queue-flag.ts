import type { NavItem } from './permissions';
import type { CrmSurface } from './surface';

/** This read-only pilot is admitted by the internal build only, default OFF. */
export function nextActionQueueEnabled(): boolean {
  return import.meta.env.VITE_CRM_SURFACE === 'internal'
    && import.meta.env.VITE_CRM_NEXT_ACTION_QUEUE_ENABLED === 'true';
}

/** The Today permission is the same capability the route requires. */
export function withNextActionQueueNav(items: NavItem[], surface: CrmSurface): NavItem[] {
  if (surface !== 'internal' || !nextActionQueueEnabled()) return items;
  const today = items.findIndex((item) => item.path === '/' && item.capability === 'viewEnquiries');
  if (today === -1) return items;
  return [
    ...items.slice(0, today + 1),
    { path: '/next-actions', label: 'nav.nextActions', capability: 'viewEnquiries' },
    ...items.slice(today + 1),
  ];
}
