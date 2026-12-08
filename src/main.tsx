import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {StudioErrorBoundary} from './components/StudioErrorBoundary.tsx';
import {autoHealEngine} from './utils/autoHealEngine.ts';
import './index.css';

autoHealEngine.install();

if (import.meta.env.DEV && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) => {
      regs.forEach((reg) => {
        reg.unregister().catch(() => {});
      });
    })
    .catch(() => {});
}

createRoot(document.getElementById('root')!).render(
  <StudioErrorBoundary>
    <App />
  </StudioErrorBoundary>,
);
