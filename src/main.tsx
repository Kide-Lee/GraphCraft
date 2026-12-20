import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './loom/App';
import { applyTheme, resolveInitialTheme } from './loom/theme';
import './styles.css';
import './workspace.css';

applyTheme(resolveInitialTheme());
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
