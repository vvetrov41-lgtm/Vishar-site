// Fixed, private-content-free push copy. No cache/fetch listener or raw routes.
const copy={
  new_enquiry:['New enquiry','Новая заявка',['enquiry']],
  reply_needed:['A client is waiting for a reply','Клиент ждёт ответа',['enquiry','conversation']],
  action_needed:['Action needed','Требуется ваше внимание',['client','notifications']],
  attendance_confirmed:['Appointment confirmed by client','Клиент подтвердил визит',['session']],
  reschedule_requested:['Reschedule requested','Клиент просит перенести запись',['session']],
  appointment_cancelled:['Appointment cancelled by client','Клиент отменил запись',['session']],
  follow_up:['Follow-up due','Пора связаться с клиентом',['notifications']],
  integration_attention:['Integration needs attention','Интеграция требует внимания',['notifications']],
  test:['Test notification','Тестовое уведомление',['notifications']],
  update:['CRM update','Обновление CRM',['notifications']],
};
const paths={enquiry:'/enquiries/',conversation:'/inbox/',client:'/clients/',session:'/appointments/'};
const uuid=x=>typeof x==='string'&&x.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
function checked(p){
  if(!p||typeof p!=='object'||Array.isArray(p)||p.v!==2||!['en','ru'].includes(p.lang)||
    typeof p.kind!=='string'||!Object.hasOwn(copy,p.kind)||!copy[p.kind][2].includes(p.route))return null;
  const needsEntity=p.route!=='notifications';
  const keys=needsEntity?['v','kind','route','lang','entity']:['v','kind','route','lang'];
  if(Object.keys(p).length!==keys.length||!keys.every(k=>Object.hasOwn(p,k))||
    (needsEntity&&!uuid(p.entity)))return null;
  return p;
}
self.addEventListener('push',event=>{
  let p=null;
  try{p=checked(event.data?.json());}catch{/* malformed/legacy fallback */}
  event.waitUntil(self.registration.showNotification(p?copy[p.kind][p.lang==='ru'?1:0]:'Vishar CRM',{
    body:p?(p.lang==='ru'?'Откройте CRM для подробностей.':'Open CRM for details.'):'There is an update. Open CRM to review it.',
    tag:'crm-review',renotify:false,
    data:p||{v:1},
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  // Revalidate stored notification data; route never comes from a raw URL.
  const p=checked(event.notification.data);
  const path=p&&p.route!=='notifications'?paths[p.route]+p.entity:'/notifications';
  event.waitUntil(self.clients.openWindow(new URL('/#'+path,self.location.origin).href));
});
