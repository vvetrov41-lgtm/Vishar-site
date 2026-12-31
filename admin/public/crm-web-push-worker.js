// Unmounted service worker candidate. No offline cache, fetch listener,
// private data, or variable route. App must mount only after protected review.
self.addEventListener('push',event=>{
  // Payload deliberately ignored: unknown/malformed data cannot alter copy/route.
  event.waitUntil(self.registration.showNotification('Vishar CRM',{
    body:'There is an update. Open CRM to review it.',
    tag:'crm-review',renotify:false,
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(self.clients.openWindow(new URL('/',self.location.origin).href));
});
