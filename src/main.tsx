import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './loom/App';
import { createGraphCraftRuntime } from './application/runtime/graphCraftRuntime';
import { applyTheme, resolveInitialTheme } from './loom/theme';
// 设计变量必须最先加载：@layer 的声明顺序只认第一次出现。
import './styles/tokens.css';
import './styles.css';
import './workspace.css';

async function bootstrap(): Promise<void> {
  applyTheme(resolveInitialTheme());
  const runtime = await createGraphCraftRuntime();
  const stored = runtime.ctx.graphcraftProjectStore.load();
  if (stored) runtime.ctx.graphcraftEditorSession.reset(stored.snapshot, stored.view, stored.projectPath);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App runtime={runtime} />
    </StrictMode>,
  );
}

void bootstrap();
