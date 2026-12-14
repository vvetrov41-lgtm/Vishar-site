import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import fixtures from './rollback-status-fixtures.json';
let current: unknown;
vi.mock('../lib/session',()=>({useApi:()=>({getSessionBookingCardStatus:async()=>current})}));
const {BookingCardStatusLine}=await import('../components/BookingCardStatusLine');
async function line(name:keyof typeof fixtures){
 current=fixtures[name];
 const view=render(<BookingCardStatusLine sessionId="rollback-test"/>);
 const text=(await screen.findByText(/Booking card/)).textContent;
 view.unmount();
 return text;
}
describe('exact previous UI with actual migrated DB responses',()=>{
 it('renders the new manual kind without a false deposit claim',async()=>{
   const text=await line('active');
   expect(text).toMatch(/Booking card.*Email/);
   expect(text).not.toMatch(/deposit £|balance £|sent$/);
 });
 it('shows stopped manual confirmation as ineligible',async()=>{
   expect(await line('stopped')).toBe('Booking card: No paid deposit covers this session yet.');
 });
 it('renders ordinary paid card with unchanged financial amounts',async()=>{
   expect(await line('paid')).toMatch(/deposit £250.*balance £730/);
 });
 it('demonstrates the missing-card blocker in both late-payment states',async()=>{
   for(const name of ['lateUnknown','lateUnsent'] as const){
     expect(fixtures[name].card).toBeNull();
     expect(fixtures[name].deliveries).toHaveLength(0);
     expect(await line(name)).toMatch(/will be sent$/);
   }
 });
});
