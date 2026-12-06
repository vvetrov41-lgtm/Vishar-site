const URL='https://outbox-wake.vishartattoo.com/internal/outbox/wake';
const RPCS=new Set([
  'gpt_schedule_appointment','gpt_schedule_appointment_with_price','gpt_reschedule_appointment',
  'gpt_cancel_appointment','gpt_set_appointment_status','gpt_set_appointment_price',
  'gpt_schedule_project_session','gpt_set_project_session_status','gpt_update_project_deposit',
  'gpt_confirm_project_deposit_manually','gpt_record_manual_payment','gpt_record_invoice_payment',
  'gpt_record_session_receipt','gpt_record_consultation_booked_outcome',
  'gpt_send_whatsapp_message','gpt_send_communication_reply'
]);
export function wakeAfterBookingRpc(rpc,token,env,ctx,fetchImpl=fetch){
  if(!RPCS.has(rpc)||env?.VISHAR_ENVIRONMENT!=='production'
    ||env?.SUPABASE_URL!=='https://vfjexhfdbrjmuxfdvbdx.supabase.co'
    ||typeof ctx?.waitUntil!=='function'||typeof token!=='string'||!token)return;
  ctx.waitUntil(Promise.resolve().then(()=>fetchImpl(URL,{method:'POST',headers:{authorization:`Bearer ${token}`},redirect:'manual'}))
    .then(response=>{if(!response.ok)console.warn('booking wake unavailable');})
    .catch(()=>console.warn('booking wake unavailable')));
}

// An approved manual email already passed the owner/artist authorization RPC.
// Kick the existing durable email drain via the private service binding. Do not
// send directly or retry the approval: DB claims and provider send-intent
// guards own delivery. The periodic drain remains the fallback.
export function wakeAfterApprovedEmail(route,result,env,ctx){
  if(route?.rpc!=='gpt_approve_email_draft'||result?.status!=='approved'
    ||typeof route.payload?.p_email_message_id!=='string'
    ||result.email_message_id!==route.payload.p_email_message_id
    ||env?.VISHAR_ENVIRONMENT!=='production'
    ||env?.SUPABASE_URL!=='https://vfjexhfdbrjmuxfdvbdx.supabase.co'
    ||typeof ctx?.waitUntil!=='function')return;
  if(typeof env.GMAIL_SERVICE?.drainApprovedEmailOutbox!=='function'){
    console.warn('approved email wake binding unavailable');
    return;
  }
  ctx.waitUntil(Promise.resolve().then(()=>env.GMAIL_SERVICE.drainApprovedEmailOutbox())
    .then(summary=>{
      if(!summary||!Number.isInteger(summary.processed)||summary.processed<0)
        console.warn('approved email wake summary invalid');
    })
    .catch(()=>console.warn('approved email wake unavailable')));
}
