// Internal, fixed vocabulary only. Unknown payloads degrade to neutral v1.
const routes = {
  new_enquiry:['enquiry'], reply_needed:['enquiry','conversation'],
  action_needed:['client','notifications'], attendance_confirmed:['session'],
  reschedule_requested:['session'], appointment_cancelled:['session'],
  follow_up:['notifications'], integration_attention:['notifications'],
  test:['notifications'], update:['notifications'],
};
const uuid=x=>typeof x==='string'&&x.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
export function checkedPushContent(p){
  if(!p||typeof p!=='object'||Array.isArray(p)||p.v!==2||!['en','ru'].includes(p.lang)||
    typeof p.kind!=='string'||!Object.hasOwn(routes,p.kind)||!routes[p.kind].includes(p.route))return {v:1};
  const needsEntity=p.route!=='notifications';
  const keys=needsEntity?['v','kind','route','lang','entity']:['v','kind','route','lang'];
  if(Object.keys(p).length!==keys.length||!keys.every(k=>Object.hasOwn(p,k))||
    (needsEntity&&!uuid(p.entity)))return {v:1};
  return {v:2,kind:p.kind,route:p.route,lang:p.lang,...(needsEntity?{entity:p.entity}:{})};
}
