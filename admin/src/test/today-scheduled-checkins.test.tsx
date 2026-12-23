import {act,fireEvent,render,screen,within} from '@testing-library/react';
import {describe,it,expect,vi} from 'vitest';
import {TodayScheduledCheckins} from '../components/TodayScheduledCheckins';
import type {CheckinDueReader,CheckinDueResult,CheckinDueItem} from '../lib/scheduled-checkin-cancellation';
import type {CheckinHostFactory,CheckinControllerState} from '../lib/scheduled-checkin-controller';
const id=(n:number)=>`c1589000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const actorId=id(21),a={id:id(2),display_name:'Artist A'},b={id:id(3),display_name:'Artist B'};
const item:CheckinDueItem={actorId,artistId:a.id,sessionId:id(6),jobId:id(11),outcome:'discovered',scheduledAt:'2026-12-12T10:00:00Z',channel:'unresolved',state:'scheduled'};
const ticket={state:'ready',epoch:5,confirmationId:id(88),scheduledAt:item.scheduledAt,admission:{...item,revision:'a'.repeat(64),generation:1,admissionChallenge:id(81),validUntil:999999}} as const;
function fixture(){
 const host={discover:vi.fn(async()=>item),recover:vi.fn(async():Promise<CheckinControllerState>=>ticket),confirm:vi.fn(async():Promise<CheckinControllerState>=>({state:'cancelled'})),dispose:vi.fn(),invalidate:vi.fn()};
 const factory=vi.fn<CheckinHostFactory>(()=>host);
 const reader=vi.fn<CheckinDueReader>(async(_actor,artist)=>artist===a.id?{outcome:'due',items:[item],hasMore:false}:{outcome:'due',items:[],hasMore:false});
 const props={actorId,artists:[a,b],reader,factory,language:'en' as const,clientNamesBySession:new Map([[item.sessionId,'Synthetic client']])};
 return {host,factory,reader,props};
}
describe('Today due checkins',()=>{
 it('loads both explicit artist scopes and does not recover on mount',async()=>{
  const f=fixture();render(<TodayScheduledCheckins {...f.props}/>);
  await screen.findByText('Synthetic client');
  expect(f.reader.mock.calls).toEqual([[actorId,a.id],[actorId,b.id]]);
  expect(f.factory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Manage message'}));
  const card=await screen.findByRole('region',{name:'Automatic wellbeing check'});
  expect(f.factory.mock.calls[0][0]).toEqual({actorId,artistId:a.id,sessionId:item.sessionId});
  expect(f.host.recover).not.toHaveBeenCalled();
  fireEvent.click(within(card).getByRole('button',{name:'Cancel message'}));
  fireEvent.click(await within(card).findByRole('button',{name:'Confirm message cancellation'}));
  await within(card).findByText('Cancelled',{exact:true});
  expect(f.host.confirm).toHaveBeenCalledExactlyOnceWith(ticket);
  expect(screen.queryByText(/Scheduled · channel/)).not.toBeInTheDocument();
 });
 it('does not infer an empty successful list from an inaccessible artist',async()=>{
  const f=fixture();f.reader.mockResolvedValue({outcome:'unavailable'});
  render(<TodayScheduledCheckins {...f.props}/>);
  expect(await screen.findByText('Some message statuses are unavailable')).toBeInTheDocument();
  expect(f.factory).not.toHaveBeenCalled();
 });
 it('discards a stale result after selected artist changes',async()=>{
  const f=fixture();let resolve!:(value:CheckinDueResult)=>void;
  f.reader.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  const {rerender}=render(<TodayScheduledCheckins {...f.props} artists={[a]}/>);
  rerender(<TodayScheduledCheckins {...f.props} artists={[b]}/>);
  await act(async()=>resolve({outcome:'due',items:[item],hasMore:false}));
  expect(screen.queryByText('Synthetic client')).not.toBeInTheDocument();
  expect(f.factory).not.toHaveBeenCalled();
 });
 it('does not allow a replaced job from the exact-session read to arm the old row',async()=>{
  const f=fixture();f.host.discover.mockResolvedValue({...item,jobId:id(99)});
  render(<TodayScheduledCheckins {...f.props}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Manage message'}));
  await screen.findByText('Status unavailable');
  expect(screen.queryByRole('button',{name:'Cancel message'})).not.toBeInTheDocument();
  expect(f.host.recover).not.toHaveBeenCalled();
 });
 it('publishes healthy artist while another read is still pending, then shows partial failure',async()=>{
  const f=fixture();let resolve!:(value:CheckinDueResult)=>void;
  f.reader.mockImplementation((_actor,artist)=>artist===a.id?Promise.resolve({outcome:'due',items:[item],hasMore:false}):new Promise(r=>{resolve=r;}));
  render(<TodayScheduledCheckins {...f.props}/>);
  await screen.findByText('Synthetic client');
  expect(screen.getByText('Loading message statuses…')).toBeInTheDocument();
  expect(f.factory).not.toHaveBeenCalled();
  await act(async()=>resolve({outcome:'unavailable'}));
  expect(screen.getByText('Synthetic client')).toBeInTheDocument();
  expect(screen.queryByText('Loading message statuses…')).not.toBeInTheDocument();
  expect(screen.getByText('Some message statuses are unavailable')).toBeInTheDocument();
 });
 it('refresh invalidates old results and publishes the fresh healthy artist without waiting',async()=>{
  const f=fixture();let old!:(value:CheckinDueResult)=>void;let fresh!:(value:CheckinDueResult)=>void;
  let reads=0;
  f.reader.mockImplementation((_actor,artist)=>artist===a.id?Promise.resolve({outcome:'due',items:[item],hasMore:false}):new Promise(r=>{if(++reads===1)old=r;else fresh=r;}));
  render(<TodayScheduledCheckins {...f.props}/>);
  await screen.findByText('Synthetic client');
  fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
  await screen.findByText('Synthetic client');
  await act(async()=>old({outcome:'unavailable'}));
  expect(screen.queryByText('Some message statuses are unavailable')).not.toBeInTheDocument();
  expect(screen.getByText('Loading message statuses…')).toBeInTheDocument();
  await act(async()=>fresh({outcome:'due',items:[],hasMore:false}));
  expect(screen.queryByText('Loading message statuses…')).not.toBeInTheDocument();
  expect(f.factory).not.toHaveBeenCalled();
 });

});
