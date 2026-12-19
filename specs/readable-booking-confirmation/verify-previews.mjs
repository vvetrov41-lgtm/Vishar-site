import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {__testing} from '../../workers/lib/whatsapp-reviewed-proposals.js';

const input=process.argv[2];
assert.ok(input,'Provide JSONL from the isolated candidate harness');
const rows=readFileSync(input,'utf8').trim().split('\n').map(x=>JSON.parse(x));
assert.equal(rows.length,24);
assert.equal(new Set(rows.map(x=>x.scenario)).size,24);
for(const {scenario,payload} of rows){
  const template=__testing.definition({
    artist_id:'a1111111-1111-4111-8111-111111111111',
    arrival_guide_url:'https://vishartattoo.com/arrival/0123456789abcdef0123456789abcdef/',
    preparation_guide_url:'https://vishartattoo.com/faq/',
    template_language:'en_GB',
    template_name:payload.template_name,
    kind:payload.template_name.replace('booking_card_tattoo','booking_tattoo'),
  });
  const body=template.components[0].text;
  assert.equal(body.match(/\{\{\d+\}\}/g).length,payload.body_parameters.length,scenario);
  const rendered=body.replace(/\{\{(\d+)\}\}/g,(_,n)=>payload.body_parameters[Number(n)-1]);
  assert.equal(rendered,payload.rendered_text,scenario);
  assert.ok(Buffer.byteLength(rendered,'utf8')<=1024,scenario);
  assert.ok(payload.body_parameters.every(x=>typeof x==='string'&&x.trim()&&!/[\r\n\t]| {5}/.test(x)),scenario);
}
console.log('24 PostgreSQL-produced previews match actual Worker definitions byte-for-byte.');
