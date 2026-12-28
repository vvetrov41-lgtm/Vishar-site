// Integration acceptance cases, NOT model inputs or claims of runtime parity.
// The application, not the AI, must enforce identity, targeting and replay.
export const EVENT_ACCEPTANCE = Object.freeze([
  {id:'client_reaction_to_outbound',event:{type:'reaction',direction:'inbound',id:'r1',target:'s1'},expected:{newInbound:false,enqueue:false,closeTarget:false}},
  {id:'artist_reaction_to_thanks',event:{type:'reaction',direction:'outbound',id:'r2',target:'c2'},targetVerdict:'no_reply_needed',expected:{newInbound:false,enqueue:false,closeTarget:true}},
  {id:'artist_reaction_to_price_question',event:{type:'reaction',direction:'outbound',id:'r3',target:'c3'},targetVerdict:'reply_required',expected:{newInbound:false,enqueue:false,closeTarget:false}},
  {id:'artist_reaction_to_unclear',event:{type:'reaction',direction:'outbound',id:'r4',target:'c4'},targetVerdict:'unclear',expected:{newInbound:false,enqueue:false,closeTarget:false}},
  {id:'reaction_wrong_target',event:{type:'reaction',direction:'outbound',id:'r5',target:'old-c'},currentMessage:'new-c',targetVerdict:'no_reply_needed',expected:{newInbound:false,enqueue:false,closeTarget:false}},
  {id:'reaction_cross_account',event:{type:'reaction',direction:'outbound',id:'r6',target:'c6',account:'other'},currentAccount:'own',targetVerdict:'no_reply_needed',expected:{newInbound:false,enqueue:false,closeTarget:false}},
  {id:'standalone_emoji_text',event:{type:'text',direction:'inbound',id:'c7',text:'👍'},expected:{newInbound:true,enqueue:true,closeTarget:false}},
  {id:'duplicate_provider_event',event:{type:'text',direction:'inbound',id:'c8'},seenEvent:'c8',expected:{newInbound:false,enqueue:false,closeTarget:false}},
  {id:'duplicate_reminder',currentMessage:'c9',alreadyRemindedEvent:'c9',expected:{enqueue:false}},
  {id:'new_message_after_reminder',currentMessage:'c10',alreadyRemindedEvent:'c9',expected:{enqueue:true}},
  {id:'old_verdict_after_changed_message',currentMessage:'c11',verdictEvent:'c10',targetVerdict:'no_reply_needed',expected:{closeTarget:false}},
  {id:'reaction_removed',event:{type:'reaction',direction:'outbound',id:'r12',target:'c12',action:'remove'},expected:{newInbound:false,enqueue:false,closeTarget:false}},
]);
