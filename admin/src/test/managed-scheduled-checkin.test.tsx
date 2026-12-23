import {act,fireEvent,render,screen} from '@testing-library/react';
import {describe,it,expect,vi} from 'vitest';
import {ManagedScheduledCheckin} from '../components/ManagedScheduledCheckin';
import type {CheckinHostFactory,CheckinControllerState} from '../lib/scheduled-checkin-controller';
import type {CheckinDiscovery} from '../lib/scheduled-checkin-cancellation';
const id=(n:number)=>`c1589000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const scope={actorId:id(21),artistId:id(2),sessionId:id(6)};
const found={...scope,jobId:id(11),outcome:'discovered',scheduledAt:'2026-12-12T10:00:00Z',channel:'unresolved',state:'scheduled'} as const;
const ticket={state:'ready',epoch:5,confirmationId:id(88),scheduledAt:found.scheduledAt,admission:{...scope,jobId:found.jobId,revision:'a'.repeat(64),generation:1,admissionChallenge:id(81),validUntil:999999}} as const;
function fixture(discovery:CheckinDiscovery=found){
 let invalidate=()=>{};
 const host={discover:vi.fn(async():Promise<CheckinDiscovery>=>discovery),recover:vi.fn(async():Promise<CheckinControllerState>=>ticket),confirm:vi.fn(async():Promise<CheckinControllerState>=>({state:'cancelled'})),dispose:vi.fn(),invalidate:()=>invalidate()};
 const factory:CheckinHostFactory=(_scope,onInvalidated)=>{invalidate=onInvalidated;return host;};
 return {host,factory,invalidated:()=>invalidate()};
}
describe('managed checkin card',()=>{
 it('reads only on mount and requires a second explicit confirmation with exact ticket',async()=>{
  const f=fixture();render(<ManagedScheduledCheckin scope={scope} factory={f.factory} language="en"/>);
  const button=await screen.findByRole('button',{name:'Cancel message'});
  expect(f.host.recover).not.toHaveBeenCalled();
  fireEvent.click(button);
  const confirm=await screen.findByRole('button',{name:'Confirm message cancellation'});
  expect(f.host.confirm).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  expect(await screen.findByText('Cancelled',{exact:true})).toBeInTheDocument();
  expect(f.host.confirm).toHaveBeenCalledExactlyOnceWith(ticket);
 });
 it('unknown or denied discovery is never an automatic cancel',async()=>{
  const f=fixture({outcome:'unavailable'});render(<ManagedScheduledCheckin scope={scope} factory={f.factory} language="en"/>);
  expect(await screen.findByText('Status unavailable')).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Cancel message'})).not.toBeInTheDocument();
  expect(f.host.recover).not.toHaveBeenCalled();
 });
 it('clears old confirmation on scope change or lifecycle invalidation',async()=>{
  const f=fixture();const {rerender}=render(<ManagedScheduledCheckin scope={scope} factory={f.factory} language="en"/>);
  fireEvent.click(await screen.findByRole('button',{name:'Cancel message'}));
  await screen.findByRole('button',{name:'Confirm message cancellation'});
  act(()=>f.invalidated());
  expect(screen.queryByRole('button',{name:'Confirm message cancellation'})).not.toBeInTheDocument();
  await act(async()=>{rerender(<ManagedScheduledCheckin scope={{...scope,sessionId:id(99)}} factory={f.factory} language="en"/>);});
  expect(f.host.dispose).toHaveBeenCalled();
  expect(f.host.confirm).not.toHaveBeenCalled();
 });
 it('late recovery cannot rearm after invalidation',async()=>{
  const f=fixture();let resolve!:(v:CheckinControllerState)=>void;
  f.host.recover.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  render(<ManagedScheduledCheckin scope={scope} factory={f.factory} language="en"/>);
  fireEvent.click(await screen.findByRole('button',{name:'Cancel message'}));
  act(()=>f.invalidated());
  await act(async()=>resolve(ticket));
  expect(screen.queryByRole('button',{name:'Confirm message cancellation'})).not.toBeInTheDocument();
  expect(screen.getByText('Status unavailable')).toBeInTheDocument();
 });
});
