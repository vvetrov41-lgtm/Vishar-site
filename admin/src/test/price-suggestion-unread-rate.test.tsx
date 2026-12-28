// A booking price is pre-filled from the project's agreed rate. When that rate
// cannot be read, the artist's general rate must not be filled in its place,
// and the failure must not stick for the rest of the visit.
import { beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { clearSessionPricingCache } from '../components/SessionPriceSuggestion';
import { CLIENT_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

const RATES = {
  artist_id: VLADIMIR_ARTIST_ID, configured: true, currency: 'GBP', hourly_rate: 100,
  full_day_rate: 700, full_day_hours: 7, session_deposit_amount: 250, updated_at: null,
};

async function openSevenHours(options: Record<string, unknown> = {}) {
  renderWithSession(<App />, { role: 'owner', path: `/clients/${CLIENT_ID}`, artistPricing: RATES, ...options });
  await screen.findByRole('button', { name: 'Find free times' });
  fireEvent.click(screen.getByRole('button', { name: '7 h' }));
  return screen.getByLabelText(/Session price/) as HTMLInputElement;
}

describe('price suggestion when the project rate is unread', () => {
  beforeEach(() => clearSessionPricingCache());

  it('fills nothing from the artist rate, then uses the project rate on the next visit', async () => {
    const price = await openSevenHours({ failTable: 'projects_finance' });
    // Let the artist's rates arrive before judging the empty field.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(price.value).toBe('');

    cleanup(); // leaving the screen; the in-memory rate cache survives
    const again = await openSevenHours();
    await waitFor(() => expect(again.value).toBe('980.00'));
  });
});
