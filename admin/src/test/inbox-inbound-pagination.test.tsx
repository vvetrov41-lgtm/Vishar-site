// Real /inbox route through App, SessionProvider and the communications API.
// Only the database response is synthetic; no component or API mocks.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { renderWithSession, VLADIMIR_ARTIST_ID as A, KRISTINA_ARTIST_ID as B } from './fixtures';

const flag='VITE_MUSE_INBOUND_REVIEW_ENABLED';
const rpc='get_muse_inbound_review_snapshot';
const hash=(n:number)=>n.toString(16).padStart(64,'0');
const snapshot=(artist_id:string,channel:string,start:number,count:number,more:boolean)=>({
  artist_id,channel,complete:false,
  coverage:{gmail:'partial',whatsapp:'partial',instagram:'partial'},
  rows:Array.from({length:count},(_,i)=>({
    id:hash(start+i),artist_id,channel,decision_state:'pending_review',category:'uncertain',
  })),
  next_cursor:more?hash(start+count-1):null,
});
const args=(artist:string,channel:string,after:string|null)=>({
  p_artist_id:artist,p_channel:channel,p_after:after,
});
const region=()=>within(screen.getByRole('region',{name:'Inbound review pages'}));
const count=(n:number)=>region().findByText('Loaded candidates awaiting review: '+n);
const next=()=>region().getByRole('button',{name:'Next'});
const options={role:'booking_manager' as const,path:'/inbox',accessibleArtistIds:[A,B]};
async function selectArtist(artist:string){
  await screen.findByRole('option',{name:'Kristina Vishar'});
  fireEvent.change(screen.getByLabelText('Artist'),{target:{value:artist}});
}
beforeEach(()=>window.localStorage.clear());
afterEach(()=>{vi.unstubAllEnvs();window.localStorage.clear();});

describe('routed Inbox inbound review pagination',()=>{
  it('keeps the real Inbox unchanged with the flag absent or disabled',async()=>{
    vi.stubEnv(flag,undefined);
    const {rpcCalls}=renderWithSession(<App/>,options);
    await screen.findByText('Can we move Friday?');
    await selectArtist(A);
    await waitFor(()=>expect(screen.getByLabelText('Artist')).toHaveValue(A));
    expect(screen.queryByRole('region',{name:'Inbound review pages'})).not.toBeInTheDocument();
    expect(rpcCalls.filter(call=>call.name===rpc)).toEqual([]);
  });

  it('traverses 133 references through the routed RPC, retries and refreshes from page one',async()=>{
    vi.stubEnv(flag,'true');
    let failSecond=true;
    const {rpcCalls}=renderWithSession(<App/>,{
      ...options,rpcHandlers:{[rpc]:(input)=>{
        expect(input).toEqual(args(A,'gmail',input?.p_after as string|null));
        const after=input?.p_after;
        if(after===hash(66)&&failSecond){
          failSecond=false;
          return {data:null,error:{code:'57014',message:'synthetic timeout'}};
        }
        if(after===null)return {data:snapshot(A,'gmail',1,66,true),error:null};
        if(after===hash(66))return {data:snapshot(A,'gmail',67,66,true),error:null};
        if(after===hash(132))return {data:snapshot(A,'gmail',133,1,false),error:null};
        throw Error('Unexpected cursor');
      }},
    });
    await screen.findByText('Can we move Friday?');
    expect(screen.queryByRole('region',{name:'Inbound review pages'})).not.toBeInTheDocument();
    expect(rpcCalls.filter(call=>call.name===rpc)).toEqual([]);
    await selectArtist(A);
    await screen.findByRole('region',{name:'Inbound review pages'});
    await count(66);
    expect(region().getByText(/Page 1\./)).toBeInTheDocument();
    fireEvent.click(next());
    await region().findByText(/Inbound review is unavailable/);
    expect(next()).toBeDisabled();
    expect(region().queryByText('No messages awaiting review')).not.toBeInTheDocument();
    fireEvent.click(region().getByRole('button',{name:'Retry'}));
    await count(66);
    expect(region().getByText(/Page 2\./)).toBeInTheDocument();
    fireEvent.click(next());
    await count(1);
    expect(region().getByText(/Page 3\./)).toBeInTheDocument();
    expect(next()).toBeDisabled();
    expect(rpcCalls.filter(call=>call.name===rpc).map(call=>call.args)).toEqual([
      args(A,'gmail',null),args(A,'gmail',hash(66)),args(A,'gmail',hash(66)),args(A,'gmail',hash(132)),
    ]);
    fireEvent.click(region().getByRole('button',{name:'Previous'}));
    await count(66);
    expect(region().getByText(/Page 2\./)).toBeInTheDocument();
    fireEvent.click(region().getByRole('button',{name:'Refresh'}));
    await count(66);
    expect(region().getByText(/Page 1\./)).toBeInTheDocument();
    expect(rpcCalls.filter(call=>call.name===rpc).map(call=>call.args).slice(-2)).toEqual([
      args(A,'gmail',hash(66)),args(A,'gmail',null),
    ]);
    // The normal Inbox remains independent; this panel never creates anything.
    expect(screen.getByText('Can we move Friday?')).toBeInTheDocument();
    expect(rpcCalls.some(call=>/^(create_enquiry_from_communication|create_client_from_communication|create_manual_enquiry|queue_communication_message)$/.test(call.name))).toBe(false);
  });

  it('returns to the previous page while the next page is still loading',async()=>{
    vi.stubEnv(flag,'true');
    let resolveNext:(value:{data:unknown;error:null})=>void=()=>{};
    const {rpcCalls}=renderWithSession(<App/>,{
      ...options,rpcHandlers:{[rpc]:(input)=>{
        if(input?.p_artist_id!==A||input.p_channel!=='gmail')throw Error('Unexpected scope');
        if(input.p_after===null)return {data:snapshot(A,'gmail',1,66,true),error:null};
        if(input.p_after===hash(66))
          return new Promise<{data:unknown;error:null}>(resolve=>{resolveNext=resolve});
        throw Error('Unexpected cursor');
      }},
    });
    await selectArtist(A);
    await screen.findByRole('region',{name:'Inbound review pages'});
    await count(66);
    const previous=()=>region().getByRole('button',{name:'Previous'});
    expect(previous()).toBeDisabled();
    fireEvent.click(next());
    await waitFor(()=>expect(rpcCalls.filter(call=>call.name===rpc).at(-1)?.args).toEqual(args(A,'gmail',hash(66))));
    expect(region().getByText(/Page 2\\./)).toBeInTheDocument();
    expect(region().getByRole('status')).toHaveTextContent('Loading inbound review');
    expect(next()).toBeDisabled();
    expect(previous()).toBeEnabled();
    fireEvent.click(previous());
    await count(66);
    expect(region().getByText(/Page 1\\./)).toBeInTheDocument();
    await act(async()=>resolveNext({data:snapshot(A,'gmail',67,1,false),error:null}));
    expect(region().getByText('Loaded candidates awaiting review: 66')).toBeInTheDocument();
    expect(region().queryByText('Loaded candidates awaiting review: 1')).not.toBeInTheDocument();
    expect(previous()).toBeDisabled();
    expect(next()).toBeEnabled();
    expect(rpcCalls.filter(call=>call.name===rpc).map(call=>call.args)).toEqual([
      args(A,'gmail',null),args(A,'gmail',hash(66)),args(A,'gmail',null),
    ]);
  });

  it('shows persisted shadow categories on page two without applying or hiding them',async()=>{
    vi.stubEnv(flag,'true');
    const tail=snapshot(A,'gmail',67,4,false);
    tail.rows[0]={...tail.rows[0],decision_state:'shadow_suggestion',category:'new_enquiry'};
    tail.rows[1]={...tail.rows[1],decision_state:'shadow_suggestion',category:'personal'};
    const {rpcCalls}=renderWithSession(<App/>,{
      ...options,rpcHandlers:{[rpc]:(input)=>{
        if(input?.p_artist_id!==A||input.p_channel!=='gmail')throw Error('Unexpected scope');
        if(input.p_after===null)return {data:snapshot(A,'gmail',1,66,true),error:null};
        if(input.p_after===hash(66))return {data:tail,error:null};
        throw Error('Unexpected cursor');
      }},
    });
    await selectArtist(A);
    await screen.findByRole('region',{name:'Inbound review pages'});
    await count(66);
    expect(region().queryByText('New enquiry: 1')).not.toBeInTheDocument();
    fireEvent.click(next());
    await count(2);
    expect(region().getByText('New enquiry: 1')).toBeInTheDocument();
    expect(region().getByText('Personal: 1')).toBeInTheDocument();
    expect(region().getByText('Suggested categories (not applied)')).toBeInTheDocument();
    expect(region().getByText(/Some channels are not verified/)).toBeInTheDocument();
    expect(region().getByText(/Page 2\./)).toBeInTheDocument();
    expect(next()).toBeDisabled();
    expect(rpcCalls.filter(call=>call.name===rpc).map(call=>call.args)).toEqual([
      args(A,'gmail',null),args(A,'gmail',hash(66)),
    ]);
    expect(rpcCalls.some(call=>/^(create_enquiry_from_communication|create_client_from_communication|create_manual_enquiry|queue_communication_message)$/.test(call.name))).toBe(false);
    fireEvent.click(region().getByRole('button',{name:'Refresh'}));
    await count(66);
    expect(region().queryByText('Personal: 1')).not.toBeInTheDocument();
  });

  it('discards a late old-artist page and restarts channel/artist cursors at null',async()=>{
    vi.stubEnv(flag,'true');
    let resolveOld:(value:{data:unknown;error:null})=>void=()=>{};
    const {rpcCalls}=renderWithSession(<App/>,{
      ...options,rpcHandlers:{[rpc]:(input)=>{
        if(input?.p_artist_id===A&&input.p_channel==='gmail'&&input.p_after===null)
          return {data:snapshot(A,'gmail',1,66,true),error:null};
        if(input?.p_artist_id===A&&input.p_channel==='gmail'&&input.p_after===hash(66))
          return new Promise<{data:unknown;error:null}>(resolve=>{resolveOld=resolve});
        if(input?.p_artist_id===B&&input.p_channel==='gmail'&&input.p_after===null)
          return {data:snapshot(B,'gmail',1,2,false),error:null};
        if(input?.p_artist_id===B&&input.p_channel==='whatsapp'&&input.p_after===null)
          return {data:snapshot(B,'whatsapp',1,3,false),error:null};
        throw Error('Unexpected scope');
      }},
    });
    await selectArtist(A);
    await screen.findByRole('region',{name:'Inbound review pages'});
    await count(66);
    fireEvent.click(next());
    await waitFor(()=>expect(rpcCalls.filter(call=>call.name===rpc).at(-1)?.args).toEqual(args(A,'gmail',hash(66))));
    await selectArtist(B);
    await count(2);
    expect(region().getByText(/Page 1\./)).toBeInTheDocument();
    await act(async()=>resolveOld({data:snapshot(A,'gmail',67,66,true),error:null}));
    expect(region().getByText('Loaded candidates awaiting review: 2')).toBeInTheDocument();
    expect(region().queryByText('Loaded candidates awaiting review: 66')).not.toBeInTheDocument();
    fireEvent.change(region().getByRole('combobox',{name:'Channel'}),{target:{value:'whatsapp'}});
    await count(3);
    expect(rpcCalls.filter(call=>call.name===rpc).map(call=>call.args)).toEqual([
      args(A,'gmail',null),args(A,'gmail',hash(66)),args(B,'gmail',null),args(B,'whatsapp',null),
    ]);
    await selectArtist('');
    expect(screen.queryByRole('region',{name:'Inbound review pages'})).not.toBeInTheDocument();
    expect(rpcCalls.filter(call=>call.name===rpc)).toHaveLength(4);
  });
});
