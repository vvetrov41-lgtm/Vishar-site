import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InboundReviewPanel } from '../components/InboundReviewPanel';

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
