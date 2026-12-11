await test('readable booking candidates match Worker proposal and SQL preview; exact arities only', async()=>{
  const {readFileSync}=await import('node:fs');
  const {__testing:proposal}=await import('../workers/lib/whatsapp-reviewed-proposals.js');
  const rows=readFileSync(process.env.VISHAR_READABLE_PREVIEWS,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.length,24);
  for(const {payload,scenario} of rows){
    const params=payload.body_parameters;
    const templateName=payload.template_name;
    const def=proposal.definition({artist_id:route().artist_id,kind:templateName.replace('booking_card_tattoo','booking_tattoo'),template_name:templateName,template_language:'en_GB',arrival_guide_url:'https://vishartattoo.com/arrival/0123456789abcdef0123456789abcdef/',preparation_guide_url:'https://vishartattoo.com/faq/'});
    const {readableBody}=await import('../workers/lib/readable-booking-contract.mjs');
    assert.equal(readableBody(templateName,params),payload.rendered_text,scenario);
    assert.equal(def.components[0].text.replace(/\{\{(\d+)\}\}/g,(_,i)=>params[Number(i)-1]),payload.rendered_text,scenario);
    const message={to:'447700900001',templateName,language:'en_GB',bodyParameters:params,location:null,quickReplies:[]};
    const accepted=makeFetch();
    assert.equal((await sendWhatsappTemplate(env,route(),message,accepted.fetchImpl)).delivered,true,scenario);
    assert.deepEqual(accepted.graphCalls[0].body.template.components,[{type:'body',parameters:params.map(text=>({type:'text',text}))}],scenario);
    for(const [r,m] of [
      [route(),{...message,bodyParameters:params.slice(0,-1)}],
      [route(),{...message,bodyParameters:[...params,'extra']}],
      [route(),{...message,bodyParameters:['A\nB',...params.slice(1)]}],
      [route(),{...message,bodyParameters:['A\tB',...params.slice(1)]}],
      [route(),{...message,bodyParameters:['A     B',...params.slice(1)]}],
      [route(),{...message,bodyParameters:['A'.repeat(1024),...params.slice(1)]}],
      [route(),{...message,language:'en_US'}],
      [route({artist_id:'a2222222-2222-4222-8222-222222222222',integration_key:KRISTINA_KEY}),message],
      [route(),{...message,templateName:'booking_card_tattoo_cash_group_13_v5'}],
      [route(),{...message,templateName:'booking_card_tattoo_cash_group_12_v6'}],
      [route(),{...message,templateName:'booking_card_tattoo_v1',bodyParameters:Array(11).fill('a')}],
    ]){
      const rejected=makeFetch();
      assert.equal((await sendWhatsappTemplate(env,r,m,rejected.fetchImpl)).delivered,false,scenario);
      assert.equal(rejected.graphCalls.length,0,scenario);
    }
  }
  console.log('24 SQL previews accepted by mocked transport; 264 invalid variants rejected without provider calls.');
});

await test('readable booking drain preserves approval, artist and durable send gates',async()=>{
  const params=['Alex',...Array.from({length:12},(_,i)=>(i+1)+' Feb 2030, 10:00–17:00'),'£10,800','£2,400','£8,400 (£700 per session)'];
  const payload={is_booking_card:true,booking_card_id:'8b111111-1111-4111-8111-111111111111',communication_message_id:claimedJob().whatsapp_message_id,artist_id:route().artist_id,template_name:'booking_card_tattoo_cash_group_12_v5',template_language:'en_GB',body_parameters:params,location_name:'Synthetic Studio',location_address:'1 Synthetic Street, London',location_latitude:51.5,location_longitude:-0.1,confirm_payload:'booking_action:'+'a'.repeat(64),reschedule_payload:'booking_action:'+'b'.repeat(64),delivery_allowed:true};
  for(const [changes,sendIntent,expected] of [
    [{},{proceed:true},'succeeded'],
    [{delivery_allowed:false},{proceed:true},'failed'],
    [{body_parameters:params.slice(0,-1)},{proceed:true},'failed'],
    [{template_name:'booking_card_tattoo_cash_group_13_v5'},{proceed:true},'failed'],
    [{artist_id:kristinaJob.artist_id},{proceed:true},'failed'],
    [{},{proceed:false},'failed'],
  ]){
    const mock=makeFetch({bookingPayloadsByOutbox:{[VLADIMIR_OUTBOX]:[{...payload,...changes}]},sendIntent});
    const result=await drainWhatsappOutboxById(env,{outboxId:VLADIMIR_OUTBOX,fetchImpl:mock.fetchImpl});
    assert.equal(result.outcome,expected);
    assert.equal(mock.graphCalls.length,expected==='succeeded'?1:0);
    if(expected==='succeeded')assert.equal(mock.graphCalls[0].body.template.components[0].parameters.length,16);
    else if(sendIntent.proceed)assert.equal(mock.rpcCalls.some(x=>x.name==='service_begin_communication_send'),false);
  }
  const foreign={...payload,artist_id:kristinaJob.artist_id,communication_message_id:kristinaJob.whatsapp_message_id};
  const mock=makeFetch({claim:[kristinaJob],resolvedRoute:[route({artist_id:kristinaJob.artist_id,outbox_id:KRISTINA_OUTBOX,integration_key:KRISTINA_KEY})],bookingPayloadsByOutbox:{[KRISTINA_OUTBOX]:[foreign]}});
  const result=await drainWhatsappOutboxById(env,{outboxId:KRISTINA_OUTBOX,fetchImpl:mock.fetchImpl});
  assert.equal(result.outcome,'failed');
  assert.equal(mock.graphCalls.length,0);
  assert.equal(mock.rpcCalls.some(x=>x.name==='service_begin_communication_send'),false);
  console.log('7 drain scenarios: one admitted only with simulated authoritative gate; all denied cases sent nothing.');
});
