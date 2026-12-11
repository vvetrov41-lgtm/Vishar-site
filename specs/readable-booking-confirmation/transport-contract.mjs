// Isolated candidate: not imported by any running Worker.
const VLADIMIR='a1111111-1111-4111-8111-111111111111';
const counts=new Map([
  ['booking_card_tattoo_cash_single_v5',1],
  ['booking_card_tattoo_cash_pair_v5',2],
  ...Array.from({length:10},(_,i)=>['booking_card_tattoo_cash_group_'+(i+3)+'_v5',i+3]),
]);
export const readableCount=name=>counts.get(name)??null;
// Reject misspelled/new versions instead of treating them as legacy cards.
export const isReadableFamily=name=>typeof name==='string'&&/^booking_card_tattoo_cash_(single|pair|group)/.test(name);
export function readableBody(name,parameters){
  const n=readableCount(name);
  if(n===null||!Array.isArray(parameters)||parameters.length!==n+4
    ||parameters.some(x=>typeof x!=='string'||!x.trim()||x.length>1024||/[\r\n\t]| {5}/.test(x)))return null;
  return [
    'Hi '+parameters[0]+',','',
    n>1?'Your tattoo sessions are confirmed for:':'Your tattoo session is confirmed for:',
    '',...parameters.slice(1,n+1).map((x,i)=>'• '+(n>2?'Session '+(i+1)+': ':'')+x),
    '', 'Payment details:', 'Total cost: '+parameters[n+1],
    'Deposit received: '+parameters[n+2],'Remaining balance: '+parameters[n+3],
    '', 'Cash payment is preferred, if convenient for you.',
    '', 'See you then! If you have any questions, just message me here.',
  ].join('\n');
}
export function readableAllowed(name,language,artistId,parameters){
  if(language!=='en_GB'||artistId!==VLADIMIR)return false;
  const body=readableBody(name,parameters);
  return body!==null&&new TextEncoder().encode(body).length<=1024;
}
