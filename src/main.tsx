import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Unregister any leftover dev-mode Service Worker so /api/iptv/* always hits the Express server directly
if (import.meta.env.DEV && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) => {
      for (const reg of regs) {
        reg.unregister().catch(() => undefined);
      }
    })
    .catch(() => undefined);
}

createRoot(document.getElementById('root')!).render(<App />);
