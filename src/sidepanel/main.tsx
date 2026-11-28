import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

function PlaceholderApp() {
  return (
    <main className="flex h-full items-center justify-center p-4 text-sm text-zinc-300">
      Atelier 3D Studio — Initializing
    </main>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <PlaceholderApp />
    </StrictMode>,
  );
}
