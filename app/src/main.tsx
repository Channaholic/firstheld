import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initPwa } from './pwa';
import { App } from './ui/App';
import './ui/styles.css';

const root = document.getElementById('root')!;

// Never run inside someone else's frame (clickjacking); static hosting cannot send frame headers.
if (window.top !== window.self) {
  root.textContent = 'Firstheld cannot be opened inside another page.';
} else {
  initPwa();
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
