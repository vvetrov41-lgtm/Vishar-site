import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { BookingCardStatus } from '../lib/session-pricing';
import { bookingCardChannelLabel } from '../lib/session-pricing';

let current: Partial<BookingCardStatus> = {};
let currentLanguage: 'en' | 'ru' = 'en';
let statusLoader: (sessionId: string) => Promise<BookingCardStatus> = async () => ({
  ...base(),
  ...current,
});

const defaultApi = {
  getSessionBookingCardStatus: (sessionId: string) => statusLoader(sessionId),
};
let activeApi = defaultApi;

vi.mock('../lib/session', () => ({
  useApi: () => activeApi,
}));

vi.mock('../lib/i18n', () => ({
  useLanguage: () => ({
    language: currentLanguage,
    locale: currentLanguage === 'ru' ? 'ru-RU' : 'en-GB',
  }),
}));

beforeEach(() => {
  current = {};
  currentLanguage = 'en';
  activeApi = defaultApi;
  statusLoader = async () => ({ ...base(), ...current });
});

const { BookingCardStatusLine } = await import('../components/BookingCardStatusLine');

function base(): BookingCardStatus {
  return {
    session_id: 'session-1',
    eligible: true,
    reason: 'ready',
    card_kind: 'consultation_booked',
    currency: 'GBP',
    session_price: null,
    deposit_paid: null,
    remaining_balance: null,
    deposit_source: null,
    email_enabled: true,
    whatsapp_enabled: true,
    channels_enabled: true,
    in_rollout_window: true,
    rollout_starts_at: null,
    card: null,
    channel: 'whatsapp',
    channel_outcome: 'selected',
    channel_evidence_source: 'whatsapp_message',
    channel_evidence_at: '2026-09-20T10:00:00Z',
    channel_decided_at: null,
    deliveries: [],
  };
}

async function line(status: Partial<BookingCardStatus>) {
  current = status;
  const view = render(<BookingCardStatusLine sessionId="session-1" />);
  const text = await screen.findByText(/Booking card/);
  const content = text.textContent;
  view.unmount();
  return content;
}

describe('booking card status line', () => {
  it('names the one channel the card goes to', async () => {
    expect(await line({})).toBe('Booking card · WhatsApp · will be sent');
    expect(await line({ channel: 'email', channel_evidence_source: 'gmail_thread' }))
      .toBe('Booking card · Email · will be sent');
  });

  it('says plainly when there is no conversation to send it in', async () => {
    expect(await line({ channel: null, channel_outcome: 'no_conversation_channel' }))
      .toBe('Booking card: no conversation channel yet');
  });

  it('does not fall back from an Instagram conversation', async () => {
    const text = await line({ channel: 'instagram', channel_outcome: 'conversation_channel_unsupported' });
    expect(text).toBe("Booking card: the latest conversation is on Instagram, where cards can't be sent yet");
    expect(text).not.toMatch(/Email|WhatsApp/);
  });

  it('names Instagram and explains a closed messaging window without falling back', async () => {
    expect(await line({ channel: 'instagram', channel_evidence_source: 'instagram_message' }))
      .toBe('Booking card · Instagram · will be sent');
    const closed = await line({ channel: 'instagram', channel_outcome: 'messaging_window_closed' });
    expect(closed).toBe('Booking card: the Instagram messaging window is closed; the card goes when the client writes again');
    expect(closed).not.toMatch(/Email|WhatsApp/);
    expect(await line({
      channel: 'instagram',
      deliveries: [{
        channel: 'instagram', status: 'sent', skip_reason: null,
        queued_at: null, sent_at: '2026-09-20T10:05:00Z', failed_at: null,
      }],
    })).toBe('Booking card · Instagram · Instagram: sent');
  });

  it('shows the delivery state of the single channel', async () => {
    expect(await line({
      deliveries: [{
        channel: 'whatsapp', status: 'sent', skip_reason: null,
        queued_at: null, sent_at: '2026-09-20T10:05:00Z', failed_at: null,
      }],
    })).toBe('Booking card · WhatsApp · WhatsApp: sent');
  });

  it('distinguishes manual booking and prior uncertain delivery from success', async () => {
    expect(await line({
      card_kind: 'tattoo_manual_confirmed', currency: 'GBP', session_price: 980,
      deposit_paid: 0, remaining_balance: 980, channel: 'email',
    })).toMatch(/no deposit recorded, session price £980/);
    expect(await line({
      card_kind: 'tattoo_deposit_paid', channel: null, channel_outcome: null,
      deliveries: [{channel:'email',status:'skipped',skip_reason:'prior_manual_confirmation_uncertain',
        queued_at:null,sent_at:null,failed_at:null}],
    })).toBe('Booking card · Email: previous delivery needs checking');
    expect(await line({
      card_kind: 'tattoo_deposit_paid', channel: null, channel_outcome: null,
      deliveries: [{channel:'instagram',status:'skipped',skip_reason:'prior_manual_confirmation_sent',
        queued_at:null,sent_at:null,failed_at:null}],
    })).toBe('Booking card · Instagram: confirmation already sent');
  });

  it('keeps eligibility reasons ahead of the channel', async () => {
    expect(await line({
      eligible: false,
      reason: 'session_price_missing',
      channel: null,
      channel_outcome: 'no_conversation_channel',
    })).toMatch(/^Booking card: No session price yet/);
  });

  it('shows an honest error in EN and RU when status loading fails', async () => {
    statusLoader = async () => { throw new Error('network_failure'); };
    const enView = render(<BookingCardStatusLine sessionId="session-err-en" />);
    const enEl = await screen.findByText('Booking card: could not check status');
    expect(enEl.getAttribute('data-state')).toBe('error');
    enView.unmount();

    currentLanguage = 'ru';
    const ruView = render(<BookingCardStatusLine sessionId="session-err-ru" />);
    const ruEl = await screen.findByText('Карточка записи: не удалось проверить статус');
    expect(ruEl.getAttribute('data-state')).toBe('error');
    ruView.unmount();
  });

  it('hides stale status immediately when sessionId, refreshKey or api changes', async () => {
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => { resolve = r; });
      return { promise, resolve };
    }

    // 1. Switch sessionId: stale WhatsApp status disappears before new fetch settles.
    const d1 = deferred<BookingCardStatus>();
    statusLoader = (id) => (id === 'session-1'
      ? Promise.resolve({ ...base(), channel: 'whatsapp' })
      : d1.promise);

    const view = render(<BookingCardStatusLine sessionId="session-1" refreshKey="k1" />);
    expect(await screen.findByText('Booking card · WhatsApp · will be sent')).toBeTruthy();

    view.rerender(<BookingCardStatusLine sessionId="session-2" refreshKey="k1" />);
    expect(screen.queryByText(/WhatsApp/)).toBeNull();
    d1.resolve({ ...base(), session_id: 'session-2', channel: 'email', channel_evidence_source: 'gmail_thread' });
    expect(await screen.findByText('Booking card · Email · will be sent')).toBeTruthy();

    // 2. Switch refreshKey: stale Email status disappears before new fetch settles.
    const d2 = deferred<BookingCardStatus>();
    statusLoader = () => d2.promise;
    view.rerender(<BookingCardStatusLine sessionId="session-2" refreshKey="k2" />);
    expect(screen.queryByText(/Email/)).toBeNull();
    d2.resolve({ ...base(), session_id: 'session-2', channel: 'instagram', channel_evidence_source: 'instagram_message' });
    expect(await screen.findByText('Booking card · Instagram · will be sent')).toBeTruthy();

    // 3. Switch api instance: stale Instagram status disappears before new fetch settles.
    const d3 = deferred<BookingCardStatus>();
    activeApi = { getSessionBookingCardStatus: () => d3.promise };
    view.rerender(<BookingCardStatusLine sessionId="session-2" refreshKey="k2" />);
    expect(screen.queryByText(/Instagram/)).toBeNull();
    d3.resolve({ ...base(), session_id: 'session-2', channel: 'whatsapp' });
    expect(await screen.findByText('Booking card · WhatsApp · will be sent')).toBeTruthy();

    view.unmount();
  });

  it('never flashes old A or lets late B overwrite new A during A -> B -> A', async () => {
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => { resolve = r; });
      return { promise, resolve };
    }

    const bDeferred = deferred<BookingCardStatus>();
    const aRetryDeferred = deferred<BookingCardStatus>();
    let aCalls = 0;

    statusLoader = (id) => {
      if (id === 'session-A') {
        aCalls += 1;
        return aCalls === 1
          ? Promise.resolve({ ...base(), session_id: 'session-A', channel: 'whatsapp' })
          : aRetryDeferred.promise;
      }
      return bDeferred.promise;
    };

    const view = render(<BookingCardStatusLine sessionId="session-A" refreshKey="k1" />);
    expect(await screen.findByText('Booking card · WhatsApp · will be sent')).toBeTruthy();

    // Navigate A -> B (B is still pending)
    view.rerender(<BookingCardStatusLine sessionId="session-B" refreshKey="k1" />);
    expect(screen.queryByText(/WhatsApp/)).toBeNull();

    // Navigate back B -> A before B resolves: old A MUST NOT reappear.
    view.rerender(<BookingCardStatusLine sessionId="session-A" refreshKey="k1" />);
    expect(screen.queryByText(/WhatsApp/)).toBeNull();

    // Late B resolves after returning to A: must be ignored.
    bDeferred.resolve({ ...base(), session_id: 'session-B', channel: 'email', channel_evidence_source: 'gmail_thread' });
    await Promise.resolve();
    expect(screen.queryByText(/Email/)).toBeNull();
    expect(screen.queryByText(/WhatsApp/)).toBeNull();

    // Only the new A generation may render.
    aRetryDeferred.resolve({ ...base(), session_id: 'session-A', channel: 'instagram', channel_evidence_source: 'instagram_message' });
    expect(await screen.findByText('Booking card · Instagram · will be sent')).toBeTruthy();
    expect(screen.queryByText(/Email/)).toBeNull();

    view.unmount();
  });
});

describe('booking card channel labels', () => {
  it('covers every blocked outcome in both languages', () => {
    expect(bookingCardChannelLabel('selected', 'email', 'en')).toBe('');
    expect(bookingCardChannelLabel('no_conversation_channel', null, 'ru')).toBe('пока нет канала переписки');
    expect(bookingCardChannelLabel('conversation_channel_disabled', 'whatsapp', 'en'))
      .toBe('card sending to WhatsApp is off');
    expect(bookingCardChannelLabel('conversation_channel_unreachable', 'email', 'ru'))
      .toBe('клиент недоступен в Email');
    expect(bookingCardChannelLabel('delivery_unavailable', 'whatsapp', 'en'))
      .toBe('the WhatsApp card could not be prepared');
  });
});
