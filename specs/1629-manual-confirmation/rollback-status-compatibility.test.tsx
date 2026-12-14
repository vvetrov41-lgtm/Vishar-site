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
 it('shows one queued paid replacement for the known unsent case',async()=>{
   expect(fixtures.lateUnsent.card).not.toBeNull();
   expect(fixtures.lateUnsent.deliveries).toHaveLength(1);
   expect(await line('lateUnsent')).toMatch(/deposit £250.*balance £730.*Email: queued/);
 });
 it('does not claim an uncertain historical delivery was sent or will send',async()=>{
   expect(fixtures.lateUnknown.card).not.toBeNull();
   expect(fixtures.lateUnknown.deliveries[0].skip_reason).toBe('prior_manual_confirmation_uncertain');
   const text=await line('lateUnknown');
   expect(text).toMatch(/Email: (skipped|previous delivery needs checking)$/);
   expect(text).not.toMatch(/will be sent|Email: sent/);
 });
});
