// MCP server over stdio. Holds no data: every call goes to the Rodoslov window through a private socket.
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { defaultUserData, socketFor, updating } from '../assistant/socket-path.ts';
import { INSTRUCTIONS, jsonSchema, TOOLS } from '../assistant/tools.ts';

const SOCKET = process.env.RODOSLOV_SOCKET ?? socketFor(defaultUserData());
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dial = (): Promise<Socket | null> => new Promise((ok) => { const s = connect(SOCKET); s.once('connect', () => ok(s)); s.once('error', () => ok(null)); });

async function reach(): Promise<Socket> {
  let s = await dial();
  // starting the app while it is being replaced would stop the replacement
  while (!s && updating(SOCKET)) { await sleep(300); s = await dial(); }
  if (s) return s;
  // this process runs on the app's own executable; on a Mac the bundle is three levels up
  const bundle = /^(.*\.app)\/Contents\/MacOS\//.exec(process.execPath)?.[1];
  const exe = process.platform !== 'darwin' && !/^(node|electron)(\.exe)?$/i.test(basename(process.execPath));
  if (exe || (bundle && !bundle.includes('/node_modules/'))) {
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
    const child = exe ? spawn(process.execPath, [], { env, stdio: 'ignore', detached: true }) : spawn('/usr/bin/open', ['-g', bundle!], { env, stdio: 'ignore' });
    child.on('error', () => {}).unref();
    for (let i = 0; i < 60 && !s; i++) { await sleep(300); s = await dial(); }
  }
  if (!s) throw new Error('Родослов не отвечает: он закрыт, или помощник в нём выключен. Откройте программу и проверьте Настройки → Помощник.');
  return s;
}
/** One connection per call: nothing to restore after the app was closed and opened again. */
async function ask(tool: string, args: unknown, stop: AbortSignal): Promise<{ ok: boolean; text: string }> {
  const s = await reach();
  // hanging up also takes the question to the user off the screen
  stop.addEventListener('abort', () => s.destroy());
  if (stop.aborted) s.destroy();
  return new Promise((ok, fail) => {
    let got = '';
    s.setEncoding('utf8');
    s.on('data', (d: string) => { got += d; if (got.endsWith('\n')) { s.end(); ok(JSON.parse(got) as { ok: boolean; text: string }); } });
    s.on('error', fail);
    s.on('close', () => fail(new Error('Родослов закрылся, не ответив. Проверьте в его окне, внесена ли правка.')));
    s.write(`${JSON.stringify({ tool, args, client })}\n`);
  });
}

/** What the program on the other side calls itself: its edits are signed with it. */
/** Programs name themselves «claude-ai» or «gemini-cli-mcp-client»; a name is only a label, that it is an AI is known from the way in. */
const KNOWN: readonly (readonly [RegExp, string])[] = [[/^claude[-_ ]?code/i, 'Claude Code'], [/^(claude|anthropic)/i, 'Claude'], [/^gemini/i, 'Gemini'], [/^(chatgpt|openai|codex)/i, 'ChatGPT'], [/^cursor/i, 'Cursor']];
const clientName = (said: string): string => KNOWN.find(([re]) => re.test(said))?.[1] ?? (process.env.RODOSLOV_CLIENT || said.replace(/\s+/g, ' ').trim().slice(0, 60));
let client = clientName('');
const send = (m: object): void => { process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); };
const calls = new Map<string | number, AbortController>();
interface Message { id?: string | number; method?: string; params?: Record<string, unknown> }
async function handle({ id, method, params = {} }: Message): Promise<void> {
  if (method === 'notifications/cancelled') calls.get(params.requestId as string | number)?.abort();
  // notifications and answers need no reply
  if (id === undefined || method === undefined) return;
  if (method === 'initialize') {
    const info = params.clientInfo as { name?: unknown; title?: unknown } | undefined;
    client = clientName(String(info?.title ?? info?.name ?? ''));
    const asked = String(params.protocolVersion);
    send({ id, result: { protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'rodoslov', title: 'Родослов', version: '1.0.0' }, instructions: INSTRUCTIONS } });
  } else if (method === 'ping') send({ id, result: {} });
  else if (method === 'tools/list') {
    send({ id, result: { tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: jsonSchema(t.schema), annotations: { title: t.title, readOnlyHint: t.kind === 'read', destructiveHint: t.kind === 'delete', openWorldHint: false } })) } });
  } else if (method === 'tools/call') {
    const stop = new AbortController();
    calls.set(id, stop);
    const r = await ask(String(params.name), params.arguments ?? {}, stop.signal).catch((e: Error) => ({ ok: false, text: e.message }));
    calls.delete(id);
    if (!stop.signal.aborted) send({ id, result: { content: [{ type: 'text', text: r.text }], isError: !r.ok } });
  } else send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
}
const pending = new Set<Promise<void>>();
createInterface({ input: process.stdin }).on('line', (line) => {
  let m: Message;
  try { m = JSON.parse(line) as Message; } catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  if (typeof m !== 'object' || m === null || Array.isArray(m)) { send({ id: null, error: { code: -32600, message: 'Invalid Request' } }); return; }
  const p = handle(m).finally(() => pending.delete(p));
  pending.add(p);
}).on('close', () => { void Promise.allSettled(pending).then(() => process.exit(0)); });
