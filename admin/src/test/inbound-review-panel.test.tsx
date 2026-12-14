import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InboundReviewPanel, PagedInboundReviewPanel } from '../components/InboundReviewPanel';

afterEach(cleanup);
const snapshot=(artist_id:string)=>({artist_id,complete:true,coverage:{gmail:'fresh',whatsapp:'fresh',instagram:'fresh'},
 rows:[{id:'m1',artist_id,channel:'gmail',decision_state:'shadow_suggestion',category:'potential_client'}]});
describe('InboundReviewPanel',()=>{
 it('loads only the selected artist; a late old-artist reply never replaces the new artist',async()=>{
  let resolveOld:(v:unknown)=>void=()=>{};
  const read=vi.fn((artist:string)=>artist==='a'?new Promise<unknown>(resolve=>{resolveOld=resolve}):Promise.resolve(snapshot('b')));
  const {rerender}=render(<InboundReviewPanel artistId="a" operatorId="owner" language="en" read={read}/>);
  await waitFor(()=>expect(read).toHaveBeenCalledWith('a'));
  rerender(<InboundReviewPanel artistId="b" operatorId="owner" language="en" read={read}/>);
  await screen.findByText('Potential client: 1');
  await act(async()=>{resolveOld(snapshot('a'));});
  expect(screen.getByText('Potential client: 1')).toBeInTheDocument();
  expect(screen.queryByText(/unavailable/)).not.toBeInTheDocument();
 });
 it('unavailable API stays a visible warning, with retry',async()=>{
  const read=vi.fn<(artist:string)=>Promise<unknown>>().mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce(snapshot('a'));
  render(<InboundReviewPanel artistId="a" operatorId="owner" language="en" read={read}/>);
  await screen.findByText(/Inbound review is unavailable/);
  fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  await screen.findByText('Potential client: 1');
  expect(read).toHaveBeenCalledTimes(2);
 });
 it('switching operator immediately clears previous summary',async()=>{
  const read=vi.fn<(artist:string)=>Promise<unknown>>().mockResolvedValueOnce(snapshot('a')).mockImplementation(()=>new Promise(()=>{}));
  const {rerender}=render(<InboundReviewPanel artistId="a" operatorId="one" language="en" read={read}/>);
  await screen.findByText('Potential client: 1');
  rerender(<InboundReviewPanel artistId="a" operatorId="two" language="en" read={read}/>);
  expect(screen.queryByText('Potential client: 1')).not.toBeInTheDocument();
 });
});

const hash=(n:number)=>n.toString(16).padStart(64,'0');
const pageSnapshot=(artist_id:string,channel:string,start:number,count:number,next:boolean)=>({
 artist_id,channel,complete:false,coverage:{gmail:'partial',whatsapp:'partial',instagram:'partial'},
 rows:Array.from({length:count},(_,i)=>({id:hash(start+i),artist_id,channel,decision_state:'pending_review',category:'uncertain'})),
 next_cursor:next?hash(start+count-1):null,
});
describe('PagedInboundReviewPanel',()=>{
 it('reaches the 133rd candidate through bounded pages and refreshes from the first page',async()=>{
  const readPage=vi.fn(async(artist:string,channel:string,after:string|null)=>{
   if(channel!=='gmail')return pageSnapshot(artist,channel,1,0,false);
   const start=after?parseInt(after,16)+1:1;
   return pageSnapshot(artist,channel,start,Math.min(66,134-start),start+66<=133);
  });
  render(<PagedInboundReviewPanel artistId="a" operatorId="one" language="en" readPage={readPage}/>);
  await screen.findByText('Loaded candidates awaiting review: 66');
  fireEvent.click(screen.getByRole('button',{name:'Next'}));
  await waitFor(()=>expect(readPage).toHaveBeenLastCalledWith('a','gmail',hash(66)));
  await screen.findByText('Loaded candidates awaiting review: 66');
  fireEvent.click(screen.getByRole('button',{name:'Next'}));
  await screen.findByText('Loaded candidates awaiting review: 1');
  expect(readPage.mock.calls).toEqual([['a','gmail',null],['a','gmail',hash(66)],['a','gmail',hash(132)]]);
  expect(screen.getByRole('button',{name:'Next'})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'Previous'}));
  await screen.findByText('Loaded candidates awaiting review: 66');
  expect(readPage).toHaveBeenLastCalledWith('a','gmail',hash(66));
  fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
  await screen.findByText('Loaded candidates awaiting review: 66');
  expect(readPage).toHaveBeenLastCalledWith('a','gmail',null);
  fireEvent.change(screen.getByRole('combobox',{name:'Channel'}),{target:{value:'whatsapp'}});
  await screen.findByText('Loaded candidates awaiting review: 0');
  expect(readPage).toHaveBeenLastCalledWith('a','whatsapp',null);
  expect(screen.queryByText('No messages awaiting review')).not.toBeInTheDocument();
 });
 it('discards late previous-scope reads and refuses an invalid continuation',async()=>{
  let resolveOld:(value:unknown)=>void=()=>{};
  const readPage=vi.fn((artist:string,channel:string,_after:string|null)=>artist==='a'?
    new Promise<unknown>(resolve=>{resolveOld=resolve}):
    Promise.resolve({...pageSnapshot(artist,channel,1,1,false),next_cursor:hash(1)}));
  const {rerender}=render(<PagedInboundReviewPanel artistId="a" operatorId="one" language="en" readPage={readPage}/>);
  await waitFor(()=>expect(readPage).toHaveBeenCalledWith('a','gmail',null));
  rerender(<PagedInboundReviewPanel artistId="b" operatorId="two" language="en" readPage={readPage}/>);
  await screen.findByText(/Inbound review is unavailable/);
  await act(async()=>resolveOld(pageSnapshot('a','gmail',1,66,true)));
  expect(screen.queryByText('Loaded candidates awaiting review: 66')).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Next'})).toBeDisabled();
 });
});
