import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { QueryProvider } from './app/providers/query-provider.tsx'
import { ThemeProvider } from './app/providers/theme-provider.tsx'
import { ContextMenuProvider } from './components/shared/ContextMenu.tsx'
import { openExternalUrl } from './lib/tauri-client'

// Global handler: intercept external HTTP/HTTPS links and open them in the OS default browser
if (typeof window !== 'undefined') {
  document.addEventListener('click', (e) => {
    const anchor = (e.target as HTMLElement)?.closest('a');
    if (!anchor || !anchor.href) return;

    try {
      const url = new URL(anchor.href, window.location.href);
      // Strictly isolate internal SPA routes from external web links
      const isInternal =
        url.origin === window.location.origin ||
        url.hostname === 'tauri.localhost' ||
        url.hostname === 'localhost' ||
        url.protocol === 'tauri:' ||
        url.protocol === 'javascript:';

      if (!isInternal && (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:')) {
        e.preventDefault();
        openExternalUrl(anchor.href);
      }
    } catch {
      // Ignore URL parsing errors and allow standard navigation
    }
  });

  // The ContextMenuProvider now fully owns right-click behaviour app-wide.
  // We no longer need this fallback suppressor; the provider calls e.preventDefault() itself.
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryProvider>
        <ContextMenuProvider>
          <App />
        </ContextMenuProvider>
      </QueryProvider>
    </ThemeProvider>
  </StrictMode>,
)
