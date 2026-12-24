import { chmodSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server } from 'node:net';

export interface Answer { ok: boolean; text: string }
const MAX_REQUEST = 1_000_000;

/** One line of JSON in, one line out, then the caller hangs up. The socket file is open to its owner only; a Windows pipe lets others read at most, and without writing there is nothing to read. */
export function listenForAssistant(path: string, handle: (tool: string, args: unknown, gone: AbortSignal, client: string) => Promise<Answer>): Server {
  // the app is a single instance, so a socket left here is from a crash
  const pipe = process.platform === 'win32';
  if (!pipe) rmSync(path, { force: true });
  const server = createServer((s) => {
    let got = '';
    let taken = false;
    const gone = new AbortController();
    s.on('close', () => gone.abort());
    s.setEncoding('utf8');
    s.on('error', () => s.destroy());
    s.on('data', (d: string) => {
      if (taken) return;
      got += d;
      if (got.length > MAX_REQUEST) { s.destroy(); return; }
      const end = got.indexOf('\n');
      if (end < 0) return;
      taken = true;
      const reply = (a: Answer): void => { if (!s.destroyed) s.end(`${JSON.stringify(a)}\n`); };
      try {
        const { tool, args, client } = JSON.parse(got.slice(0, end)) as { tool: unknown; args: unknown; client?: unknown };
        void handle(String(tool), args, gone.signal, typeof client === 'string' ? client.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) : '').then(reply);
      } catch { reply({ ok: false, text: 'Непонятный запрос.' }); }
    });
  });
  server.on('error', (e) => console.error('assistant socket:', e.message));
  if (pipe) { server.listen(path); return server; }
  const mask = process.umask(0o177);
  try { server.listen(path, () => { try { chmodSync(path, 0o600); } catch { /* already closed */ } }); } finally { process.umask(mask); }
  return server;
}
