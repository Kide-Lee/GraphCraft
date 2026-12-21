import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './loom/App';
import { applyTheme, resolveInitialTheme } from './loom/theme';
// 设计变量必须最先加载：@layer 的声明顺序只认第一次出现。
import './styles/tokens.css';
import './styles.css';
import './workspace.css';

applyTheme(resolveInitialTheme());
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
