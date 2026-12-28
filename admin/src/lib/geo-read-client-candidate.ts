// Unmounted client prototype: existing authenticated CRM RPC only; no service key,
// route, property discovery, upload, or registration. Future public wrapper is not granted yet.
export const CLASSES = ['branded', 'ambiguous', 'generic'] as const;
export const METRICS = ['retrieval_source', 'our_address', 'name_in_result_titles'] as const;
type ClassName = typeof CLASSES[number];
type MetricName = typeof METRICS[number];
type Count = { yes: number | null; of: number };
export type GeoScope = Readonly<{ artistId: string; property: string; project: string; domains: readonly string[]; since: string; until: string }>;
export type GeoRow = Readonly<{
  runId: string; observed: string; start: string; end: string; revision: number;
  source: 'websearch'; engine: 'claude-websearch'; region: string; locale: string;
  mode: 'standard' | 'extended'; cohort: string;
  coverage: { listed: number; attempted: number; answered: number; status: 'complete' | 'partial' };
  classes: Record<ClassName, { asked: number; answered: number; results: Record<MetricName, Count> }>;
}>;
export type GeoPage = Readonly<{ generation: string; rows: readonly GeoRow[]; next: string | null }>;
export type GeoReadArgs = {p_artist:string;p_property:string;p_since:string;p_until:string;p_after:string|null;p_limit:number};
export type GeoRpc = (name: 'marketing_geo_read_candidate', args: GeoReadArgs) => PromiseLike<{ data: unknown; error: unknown }>;
type Obj = Record<string, unknown>;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const RUN = /^\d{4}-\d{2}-\d{2}\.[0-9a-f]{32}(?:\.r[1-9]\d{0,3})?$/;
const GEN = /^(?:0|[1-9]\d{0,18})$/;
const match = (v: unknown, r: RegExp): v is string => typeof v === 'string' && r.test(v);
const exact = (v: unknown, keys: readonly string[]): v is Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const n = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
const day = (v: unknown): v is string => match(v,/^\d{4}-\d{2}-\d{2}$/) && Number.isFinite(Date.parse(v))
  && new Date(v).toISOString().slice(0,10)===v;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function need(ok: unknown): asserts ok { if (!ok) throw new Error('invalid_geo_readback'); }

export function scopeKey(scope: GeoScope): string {
  return JSON.stringify([scope.artistId,scope.property,scope.project,scope.domains,scope.since,scope.until]);
}
function validateScope(s: GeoScope, now: Date) {
  need(match(s.artistId,UUID) && match(s.property,ID) && match(s.project,ID) && !s.project.toLowerCase().startsWith('audit-')
    && Array.isArray(s.domains) && s.domains.length>0 && s.domains.length<=20
    && s.domains.every(d=>match(d,HOST)&&d.length<=253&&!d.startsWith('www.'))
    && same(s.domains,[...new Set(s.domains)].sort())
    && day(s.since)&&day(s.until)&&s.since<=s.until && Date.parse(s.until)-Date.parse(s.since)<=92*86400000
    && s.until<now.toISOString().slice(0,10) && new Date(s.since).getUTCDay()===1 && new Date(s.until).getUTCDay()===0);
}
export type GeoProperty=Readonly<{artistId:string;property:string;project:string;domains:readonly string[]}>;
export function readGeoProperties(data:unknown,artistId:string):GeoProperty[]{
  need(match(artistId,UUID)&&Array.isArray(data)&&data.length<=100);
  const rows=data.map(r=>{
    need(exact(r,['artist_id','property','project','domains'])&&r.artist_id===artistId
      &&match(r.property,ID)&&match(r.project,ID)&&!r.project.toLowerCase().startsWith('audit-')
      &&Array.isArray(r.domains)&&r.domains.length>0&&r.domains.length<=20
      &&r.domains.every(d=>match(d,HOST)&&d.length<=253&&!d.startsWith('www.'))
      &&same(r.domains,[...new Set(r.domains)].sort()));
    return {artistId,property:r.property,project:r.project,domains:r.domains as string[]};
  });
  need(new Set(rows.map(r=>r.property)).size===rows.length);
  return rows;
}
function row(e: unknown,s:GeoScope):GeoRow {
  need(exact(e,['artist_id','property','profile','source','surface','period','record','replaced_by'])
    && e.artist_id===s.artistId && e.property===s.property && e.profile===s.project
    && e.source==='websearch'&& e.surface==='retrieval'&&e.replaced_by===null);
  const p=e.period, r=e.record;
  need(exact(p,['start','end','timezone','days'])&&day(p.start)&&day(p.end)
    && p.timezone==='UTC'&&p.days===7&&new Date(p.start).getUTCDay()===1&&Date.parse(p.end)-Date.parse(p.start)===6*86400000
    && p.start>=s.since&&p.end<=s.until);
  need(exact(r,['run_id','revision','supersedes','observed','collector','engine','region','locale','mode','cohort_kind','cohort','domains','evidence','coverage','classes','digest'])
    && match(r.run_id,RUN)&&day(r.observed)&&r.observed>=p.start&&r.observed<=p.end&&r.observed>=s.since&&r.observed<=s.until
    && r.collector==='claude-code'&&r.engine==='claude-websearch'&&r.cohort_kind==='fixed'
    && match(r.region,ID)&&match(r.locale,ID)&&(r.mode==='standard'||r.mode==='extended')
    && match(r.cohort,/^c-[a-f0-9]{32}$/)&&match(r.evidence,/^e-[a-f0-9]{32}$/)&&match(r.digest,/^[a-f0-9]{64}$/)
    && same(r.domains,s.domains)&&n(r.revision,1000)&&r.revision>=1);
  const prefix=r.observed+'.'+r.evidence.slice(2);
  need(r.run_id===prefix+(r.revision>1?'.r'+r.revision:'')
    && r.supersedes===(r.revision===1?null:prefix+(r.revision>2?'.r'+(r.revision-1):'')));
  need(exact(r.classes,CLASSES)&&exact(r.coverage,['listed','attempted','answered','status']));
  const c=r.coverage; need(n(c.listed,3000)&&n(c.attempted,c.listed)&&n(c.answered,c.attempted)
    && c.status===(c.answered===c.listed?'complete':'partial'));
  let listed=0,answered=0;
  const classes={} as GeoRow['classes'];
  for(const name of CLASSES){
    const b=r.classes[name]; need(exact(b,['asked','answered','results'])&&n(b.asked,1000)&&n(b.answered,b.asked)&&exact(b.results,METRICS));
    const results={} as Record<MetricName,Count>;
    for(const metric of METRICS){
      const v=b.results[metric]; need(exact(v,['yes','of'])&&n(v.of,b.answered)
        &&(v.of===0?v.yes===null:n(v.yes,v.of)));
      results[metric]={yes:v.yes as number|null,of:v.of};
    }
    const source=results.retrieval_source, address=results.our_address;
    need(source.of===address.of&&(source.yes===null||(address.yes!==null&&source.yes<=address.yes)));
    listed+=b.asked;answered+=b.answered;
    classes[name]={asked:b.asked,answered:b.answered,results};
  }
  need(listed===c.listed&&answered===c.answered);
  // Whitelist a display projection, omit digest/evidence and domains from rows.
  return {runId:r.run_id,observed:r.observed,start:p.start,end:p.end,revision:r.revision,source:'websearch',engine:'claude-websearch',
    region:r.region,locale:r.locale,mode:r.mode,cohort:r.cohort,coverage:{listed:c.listed,attempted:c.attempted,answered:c.answered,status:c.status as 'complete'|'partial'},classes};
}

export async function readGeoPage(rpc: GeoRpc,s:GeoScope,after:string|null=null,now=new Date()):Promise<GeoPage>{
  validateScope(s,now);
  need(after===null||match(after,RUN));
  // Exact RPC is candidate-only; actual wrapper/grant reserved to protected release.
  const {data,error}=await rpc('marketing_geo_read_candidate',{p_artist:s.artistId,p_property:s.property,p_since:s.since,p_until:s.until,p_after:after,p_limit:50});
  if(error)throw new Error('geo_read_unavailable');
  need(exact(data,['property','project','artist_id','generation','entries','next_cursor'])&&data.property===s.property&&data.project===s.project&&data.artist_id===s.artistId
    &&match(data.generation,GEN)&&BigInt(data.generation)<=9223372036854775807n&&Array.isArray(data.entries)&&data.entries.length<=50);
  const rows=data.entries.map(e=>row(e,s));
  let previous=after;
  for(const item of rows){need(previous===null||item.runId>previous);previous=item.runId;}
  need(data.next_cursor===null||(rows.length===50&&data.next_cursor===previous));
  return {generation:data.generation,rows,next:data.next_cursor as string|null};
}

// Never concatenate pages from different generations, nor keep partial old data.
// Caller explicitly restarts page one; there is no automatic retry.
export type GeoAppend = {status:'ready';page:GeoPage}|{status:'restart_required'};
export function appendGeoPage(current:GeoPage,next:GeoPage):GeoAppend{
  if(current.generation!==next.generation)return {status:'restart_required'};
  need(current.next!==null&&next.rows.length>0&&next.rows[0].runId>current.next);
  return {status:'ready',page:{generation:current.generation,rows:[...current.rows,...next.rows],next:next.next}};
}
