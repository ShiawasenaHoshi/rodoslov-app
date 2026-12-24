import { createRoot } from 'react-dom/client';
import { bridge } from '../bridge-client.ts';
import { App } from './app.tsx';
import { isMac } from './os.ts';
import { AppProvider } from './store.tsx';
import './styles.css';

document.documentElement.dataset.os = isMac ? 'mac' : 'other';
const info = await bridge.info().catch((e: unknown) => {
  // an empty window would say nothing
  document.getElementById('root')!.textContent = `Родослов не смог запуститься. ${e instanceof Error ? e.message : String(e)}`;
  throw e;
});
let initial = null;
let problem: string | null = null;
try {
  initial = await bridge.current();
  if (!initial && info.settings.reopen !== false && info.recent[0]) initial = await bridge.open(info.recent[0]);
} catch (e) { problem = e instanceof Error ? e.message : String(e); }
createRoot(document.getElementById('root')!).render(<AppProvider settings={info.settings} initial={initial}><App recent={info.recent} problem={problem} /></AppProvider>);
