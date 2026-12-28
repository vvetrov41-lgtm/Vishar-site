// The real App over synthetic fixtures, for the UX preview only. Never built or
// deployed. `?path=/clients` chooses the first screen.
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { LanguageProvider } from '../src/lib/i18n';
import { RouterProvider } from '../src/lib/router';
import { SessionProvider } from '../src/lib/session';
import { SurfaceProvider } from '../src/lib/surface';
import { createFakeClient } from '../src/test/fixtures';
import { previewOptions } from './fixtures';
import '../src/styles.css';
import '../src/booking-controls.css';
import '../src/mobile-overflow.css';

const path = new URLSearchParams(window.location.search).get('path') ?? '/';
createRoot(document.getElementById('root')!).render(
  <LanguageProvider>
    <SurfaceProvider surface="internal">
      <SessionProvider client={createFakeClient(previewOptions)}>
        <RouterProvider initialPath={path}>
          <App />
        </RouterProvider>
      </SessionProvider>
    </SurfaceProvider>
  </LanguageProvider>,
);
