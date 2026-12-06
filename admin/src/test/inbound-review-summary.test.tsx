import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { InboundReviewSummary } from '../components/InboundReviewSummary';

afterEach(cleanup);
const snap = (rows:unknown[]=[],coverage:unknown={gmail:'fresh',whatsapp:'fresh',instagram:'fresh'}) =>
  ({artist_id:'artist-a',complete:true,rows,coverage});
const row = (category:string,decision_state='shadow_suggestion',id=category,artist_id='artist-a') =>
  ({id,artist_id,category,channel:'gmail',decision_state});
describe('InboundReviewSummary',()=>{
  it('confirms empty only when all channels are verified',()=>{
    const {rerender}=render(<InboundReviewSummary snapshot={snap()} artistId="artist-a" language="en"/>);
    expect(screen.getByText('No messages awaiting review')).toBeInTheDocument();
    rerender(<InboundReviewSummary snapshot={snap([],{gmail:'partial',whatsapp:'fresh',instagram:'fresh'})} artistId="artist-a" language="en"/>);
    expect(screen.queryByText('No messages awaiting review')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('queue may be incomplete');
  });
  it('shows suggestions without suppressing non-client categories and pending items',()=>{
    render(<InboundReviewSummary snapshot={snap([row('potential_client'),row('personal'),row('marketing_spam'),row('uncertain','pending_review')])} artistId="artist-a" language="en"/>);
    expect(screen.getByText('Potential client: 1')).toBeInTheDocument();
    expect(screen.getByText('Personal: 1')).toBeInTheDocument();
    expect(screen.getByText('Marketing or spam: 1')).toBeInTheDocument();
    expect(screen.getByText('Awaiting classification or manual review: 1')).toBeInTheDocument();
  });
  it('scope switch immediately removes prior artist summary',()=>{
    const {rerender}=render(<InboundReviewSummary snapshot={snap([row('potential_client')])} artistId="artist-a" language="en"/>);
    rerender(<InboundReviewSummary snapshot={snap([row('potential_client')])} artistId="artist-b" language="en"/>);
    expect(screen.queryByText('Potential client: 1')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('unavailable');
  });
  it('mixed artist rows reject the projection and Russian copy is available',()=>{
    render(<InboundReviewSummary snapshot={snap([row('potential_client'),row('personal','shadow_suggestion','other','artist-b')])} artistId="artist-a" language="ru"/>);
    expect(screen.getByRole('status')).toHaveTextContent('Очередь входящих недоступна');
    expect(screen.queryByText('Потенциальный клиент: 1')).not.toBeInTheDocument();
  });
});
