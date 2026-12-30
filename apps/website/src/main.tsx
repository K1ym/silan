import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/syne/500.css';
import '@fontsource/syne/600.css';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/cormorant-garamond';
import '@fontsource-variable/cormorant-garamond/wght-italic.css';
import '@fontsource-variable/noto-serif-sc';
import '@fontsource-variable/jetbrains-mono';
import './styles/silan.css';
import { App } from './App';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
