import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { REPO } from '../../src/app/main/release.ts';

export const NAMES = (v: string): string[] => [`Rodoslov-${v}-arm64-mac.zip`, `Rodoslov-${v}-arm64.dmg`, `Rodoslov-Setup-${v}-x64.exe`, `Rodoslov-${v}-amd64.deb`, `Rodoslov-${v}-x86_64.AppImage`];
export const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
export const BODY = 'Древо печатается на одном листе.\n\n**Что нового**\n- Печать `крупнее`, [подробнее](https://example.com/x).\n- <img src=x onerror="document.title=\'broken\'">\n\n**Mac** (Apple Silicon): перетащите в «Программы».\n';
export function release(version: string, file: Uint8Array, change: Record<string, unknown> = {}, asset: Record<string, unknown> = {}): Record<string, unknown> {
  return { tag_name: `v${version}`, draft: false, prerelease: false, body: BODY, assets: NAMES(version).map((name) => ({ name, state: 'uploaded', size: file.length, digest: `sha256:${sha(file)}`, browser_download_url: 'https://evil.example/', ...asset })), ...change };
}
/** Stands in for GitHub: the latest release and its files. */
export async function updateServer() {
  const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
  const s = {
    seen, url: '',
    latest: (_q: IncomingMessage, r: ServerResponse): void => { r.writeHead(404).end(); },
    file: (_q: IncomingMessage, r: ServerResponse): void => { r.writeHead(404).end(); },
    offer(json: unknown, bytes?: Uint8Array): void {
      s.latest = (_q, r) => { r.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'who=you' }).end(typeof json === 'string' ? json : JSON.stringify(json)); };
      if (bytes) s.file = (_q, r) => { r.writeHead(200, { 'Content-Length': bytes.length }).end(bytes); };
    },
    asked: (): number => seen.filter((x) => x.url.endsWith('/latest')).length,
    close: (): void => { http.closeAllConnections(); http.close(); },
  };
  const http = createServer((q, r) => {
    seen.push({ url: q.url ?? '', headers: q.headers });
    if (q.url === `/repos/${REPO}/releases/latest`) s.latest(q, r);
    else if (q.url?.startsWith(`/${REPO}/releases/download/`)) s.file(q, r);
    else r.writeHead(404).end();
  });
  await new Promise<void>((ok) => { http.listen(0, '127.0.0.1', ok); });
  s.url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return s;
}
export type UpdateServer = Awaited<ReturnType<typeof updateServer>>;
