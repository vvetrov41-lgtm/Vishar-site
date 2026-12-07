// Real CRM screens rendered from the test fixtures for check-mobile-layout.mjs.
// Never built or deployed: it exists only for the layout check.
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { LanguageProvider } from '../src/lib/i18n';
import { RouterProvider } from '../src/lib/router';
import { SessionProvider } from '../src/lib/session';
import { SurfaceProvider } from '../src/lib/surface';
import { CONVERSATION_ID, CONVERSATION_MESSAGES, UNANSWERED_CONVERSATION_ID, createFakeClient, statisticsResult, INVOICE_ID, VLADIMIR_ARTIST_ID, CLIENT_ID, PROJECT_ID } from '../src/test/fixtures';
import '../src/styles.css';
import '../src/booking-controls.css';
import '../src/mobile-overflow.css';

// The busiest realistic first screen: every "Needs attention" item at once.
const statistics = statisticsResult(true) as any;
statistics.from = '2026-10-05T23:00:00Z';
statistics.artists[0].current.consultations_awaiting_outcome = 2;

const client = createFakeClient({ role: 'owner', statistics, invoices: [{
  id: INVOICE_ID, artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID, project_id: PROJECT_ID,
  invoice_number: 'INV-2026-00001', status: 'partially_paid', currency: 'GBP',
  issue_date: '2026-09-01', due_date: '2026-09-30', created_at: '2026-09-01T10:00:00Z',
  subtotal: 1000, discount_amount: 0, total: 1000, amount_paid: 200, amount_credited: 100,
  amount_outstanding: 700, is_overdue: false,
}] } as never);
const screen = new URLSearchParams(window.location.search).get('screen');

// A wide client photo with a caption, then the text reply: the thumbnail must
// stay inside its bubble and the newest message above the composer.
if (screen === 'photo-conversation') {
  const wide = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#6b7280"/></svg>');
  (client as any).storage = { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: wide }, error: null }) }) };
  const first = CONVERSATION_MESSAGES[0];
  (CONVERSATION_MESSAGES as any[]).unshift({
    ...first, id: 'b1111111-1111-4111-8111-111111111111', message_type: 'image', attachments: [{ type: 'image' }],
    body: 'Something like this, but on the forearm', media_state: 'stored', created_at: '2026-08-18T09:00:00Z',
    media_path: `artists/${VLADIMIR_ARTIST_ID}/messages/b1111111-1111-4111-8111-111111111111.jpg`,
  });
}
const initialPath = screen === 'clients' ? '/clients?q=Fixture'
  : screen === 'enquiries' ? '/enquiries?view=list&q=ENQ-2026-0001'
  : screen === 'money' || screen === 'settings' || screen === 'invoices' ? `/${screen}`
  : screen === 'calendar' ? '/appointments'
  : screen === 'inbox' ? '/inbox'
  // An unknown sender: the decision panels load after the messages.
  : screen === 'conversation' ? `/inbox/${CONVERSATION_ID}`
  // One message: the composer must still sit above the tab bar.
  : screen === 'short-conversation' ? `/inbox/${UNANSWERED_CONVERSATION_ID}`
  : screen === 'photo-conversation' ? `/inbox/${UNANSWERED_CONVERSATION_ID}`
  : '/statistics';
createRoot(document.getElementById('root')!).render(
  <LanguageProvider>
    <SurfaceProvider surface="internal">
      <SessionProvider client={client}>
        <RouterProvider initialPath={initialPath}>
          <App />
        </RouterProvider>
      </SessionProvider>
    </SurfaceProvider>
  </LanguageProvider>,
);
