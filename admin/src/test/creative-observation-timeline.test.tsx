import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CreativeObservationTimeline } from '../components/CreativeObservationTimeline';
import { parseCreativeObservationReport } from '../lib/creative-observation-report';
import type { CreativeObservationReport, CreativeObservationScope } from '../lib/creative-observation-report';

const scope: CreativeObservationScope = { account_id: 'act_101', ad_id: '201', timezone: 'Asia/Tokyo', since: '2026-12-01', until: '2026-12-01' };
const fixture: CreativeObservationReport = {
  version: 1, ...scope, status: 'observations_present', history_complete: false, truncated: false,
  observations: [
    { source:'approved_operation_readback',event_type:'creative_readback',at:'2026-11-30T15:00:01.000Z',
      attempt_started_at:'2026-11-30T15:00:00.000Z',detail:'pair',old_creative_id:'301',new_creative_id:'302',
      first_observed_at:'2026-12-02T00:00:00.000Z',last_observed_at:'2026-12-02T00:00:00.000Z' },
    { source:'meta_activity',event_type:'update_ad_creative',at:'2026-11-30T15:00:00.000Z',
      attempt_started_at:null,detail:'unrecognized',old_creative_id:null,new_creative_id:null,
      first_observed_at:'2026-12-02T00:00:00.000Z',last_observed_at:'2026-12-02T00:00:00.000Z' },
  ],
};
const props = { artistId:'fixture-artist', scope, label:(_ru:string,en:string)=>en,locale:'en-GB' };
const open = () => fireEvent.click(screen.getByRole('button',{name:'Show history'}));
describe('creative observation report contract', () => {
  it('accepts distinct sources and account-local midnight, rejects mismatched scope or completeness', () => {
    expect(parseCreativeObservationReport(fixture,scope)).toEqual(fixture);
    for(const patch of [{account_id:'act_102'},{ad_id:'202'},{timezone:'UTC'},{since:'2026-11-30'},{history_complete:true},{spend_minor:100},{truncated:true},{status:'no_observations'}]){
      expect(parseCreativeObservationReport({...fixture,...patch},scope)).toBeNull();
    }
    for(const patch of [{at:'2026-11-30T14:59:59.999Z'},{at:'2026-12-01T15:00:00.000Z'},{new_creative_id:'301'},{detail:'pair',new_creative_id:null},{artist_id:'other'}]){
      expect(parseCreativeObservationReport({...fixture,observations:[{...fixture.observations[0],...patch}]},scope)).toBeNull();
    }
  });
  it('rejects repeated wire identities without collapsing distinct same-time changes', () => {
    const event = fixture.observations[0];
    for (const repeat of [event, {...event,last_observed_at:'2026-12-02T00:00:01.000Z'}]) {
      expect(parseCreativeObservationReport({...fixture,observations:[event,repeat]}, scope)).toBeNull();
    }
    const distinct = {...fixture,observations:[event,{...event,new_creative_id:'303'}]};
    expect(parseCreativeObservationReport(distinct, scope)).toEqual(distinct);
  });
});
describe('creative observation timeline', () => {
  it('does not render repeated identities as separate observations', async () => {
    const event = fixture.observations[0];
    const load = vi.fn().mockResolvedValue({...fixture,observations:[event,{...event}]});
    render(<CreativeObservationTimeline {...props} load={load} />);
    open();
    const region = screen.getByRole('region',{name:'Creative history 201'});
    expect(await within(region).findByText('Creative history is unavailable for this ad.')).toBeInTheDocument();
    expect(within(region).queryAllByRole('listitem')).toHaveLength(0);
  });
  it('loads only on demand and labels observed evidence without assigning spend', async () => {
    const load=vi.fn().mockResolvedValue(fixture);
    render(<CreativeObservationTimeline {...props} load={load} />);
    expect(load).not.toHaveBeenCalled();
    open();
    const region=screen.getByRole('region',{name:'Creative history 201'});
    expect(await within(region).findByText('Creative ID readback')).toBeInTheDocument();
    expect(within(region).getByText('Creative change')).toBeInTheDocument();
    expect(within(region).getByText('Meta activity')).toBeInTheDocument();
    expect(within(region).getByText('Approved operation readback')).toBeInTheDocument();
    expect(within(region).getByText('Readback time does not establish delivery start.')).toBeInTheDocument();
    expect(within(region).getByText('Creative ID not established')).toBeInTheDocument();
    expect(load).toHaveBeenCalledWith(props.artistId,scope);
    fireEvent.click(screen.getByRole('button',{name:'Hide history'}));
    expect(screen.queryByText('Creative ID readback')).not.toBeInTheDocument();
  });
  it('distinguishes no observations, unavailability and truncation', async () => {
    const load=vi.fn().mockResolvedValue({...fixture,status:'no_observations',observations:[]});
    const { unmount }=render(<CreativeObservationTimeline {...props} load={load} />);
    open();
    expect(await screen.findByText('No recorded observations')).toBeInTheDocument();
    expect(screen.getByText('The creative may have changed. History completeness is not established.')).toBeInTheDocument();
    unmount();
    const rejected=vi.fn().mockResolvedValue({...fixture,account_id:'act_999'});
    const second=render(<CreativeObservationTimeline {...props} load={rejected} />);
    open();
    expect(await screen.findByText('Creative history is unavailable for this ad.')).toBeInTheDocument();
    expect(screen.queryByText('Creative ID readback')).not.toBeInTheDocument();
    second.unmount();
    const observations=Array.from({length:100},(_,i)=>({...fixture.observations[1],at:new Date(Date.parse('2026-11-30T15:02:00.000Z')-i*1000).toISOString()}));
    render(<CreativeObservationTimeline {...props} load={vi.fn().mockResolvedValue({...fixture,observations,truncated:true})} />);
    open();
    expect(await screen.findByText('At most 100 recent observations are shown. Select a shorter period.')).toBeInTheDocument();
  });
  it('discards in-flight results when artist or ad selection changes',async()=>{
    let finish:(v:unknown)=>void=()=>{};
    const load=vi.fn().mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    const { rerender }=render(<CreativeObservationTimeline {...props} load={load}/>);
    open();
    expect(screen.getByText('Loading history…')).toBeInTheDocument();
    rerender(<CreativeObservationTimeline {...props} artistId="other-artist" scope={{...scope,ad_id:'202'}} load={load}/>);
    await act(async()=>{finish(fixture);});
    expect(screen.getByRole('button',{name:'Show history'})).toBeInTheDocument();
    expect(screen.queryByText('Creative ID readback')).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });
});
