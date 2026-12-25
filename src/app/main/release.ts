import type { NoteLine } from '../bridge.ts';

export const REPO = 'ShiawasenaHoshi/rodoslov-app';
export type Way = 'install' | 'browser';
/** What a release must carry for this computer, and what the app does with it. */
export interface Target { way: Way; file(version: string): string; /** macOS of this computer. */ system?: string; /** What the user does with the file the browser has downloaded. */ steps(file: string): string }
export interface Release { version: string; file: string; size: number; sha256: string | null; notes: NoteLine[] }

type Parts = [number, number, number];
const parts = (v: string): Parts | null => { const m = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(v); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

/** Whether macOS `has` is at least `needs`; both like 13, 13.6 or 13.6.1. */
export function macFits(has: string, needs: string): boolean {
  const [x, y] = [has, needs].map((v) => v.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return true;
}
/** A Mac file that needs a macOS newer than 13 says so in its name: Rodoslov-1.2.3-macos15-arm64-mac.zip. Versions 0.3.0 and older do not find it and stay as they are. */
const macNeeds = (name: string, plainName: string): string | null => { const m = /-macos(\d{2})-arm64/.exec(name); return m && name.replace(m[0], '-arm64') === plainName ? m[1]! : null; };

/** `writable`: the app lies where it can be replaced. */
export function targetFor(platform: string, opts: { writable: boolean; appImage: boolean; system?: string }): Target {
  const mac = opts.system ? { system: opts.system } : {};
  if (platform === 'darwin' && opts.writable) return { ...mac, way: 'install', file: (v) => `Rodoslov-${v}-arm64-mac.zip`, steps: () => '' };
  if (platform === 'darwin') return { ...mac, way: 'browser', file: (v) => `Rodoslov-${v}-arm64.dmg`, steps: (f) => `Когда ${f} скачается, закройте Родослов, откройте этот файл и перетащите «Родослов» в «Программы» с заменой.` };
  if (platform === 'win32') return { way: 'browser', file: (v) => `Rodoslov-Setup-${v}-x64.exe`, steps: (f) => `Когда ${f} скачается, закройте Родослов и запустите этот файл. Если Windows предупредит, нажмите «Подробнее», затем «Выполнить в любом случае».` };
  if (opts.appImage) return { way: 'browser', file: (v) => `Rodoslov-${v}-x86_64.AppImage`, steps: (f) => `Когда ${f} скачается, закройте Родослов, разрешите запуск в свойствах этого файла и дальше открывайте его вместо старого.` };
  return { way: 'browser', file: (v) => `Rodoslov-${v}-amd64.deb`, steps: (f) => `Когда ${f} скачается, закройте Родослов и установите этот файл: откройте его двойным щелчком или выполните в папке загрузок sudo apt install ./${f}` };
}

const plain = (s: string): string => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 500);
/** The text is untrusted: it becomes a few kinds of plain lines and never markup. Installation instructions are left out. */
export function notesOf(body: string): NoteLine[] {
  const out: NoteLine[] = [];
  for (const raw of body.slice(0, 20_000).split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(#+\s*|\*\*)(Mac|Windows|Linux|Как поставить)/.test(line)) break;
    if (!line || /^([-*_])\1{2,}$/.test(line)) continue;
    const head = /^#+\s+(.+)$/.exec(line)?.[1] ?? /^\*\*([^*]+)\*\*:?$/.exec(line)?.[1];
    const item = /^[-*+]\s+(.+)$/.exec(line)?.[1];
    const text = plain(head ?? item ?? line);
    if (text) out.push({ kind: head ? 'head' : item ? 'item' : 'text', text });
    if (out.length === 60) break;
  }
  return out;
}

/** What GitHub says about the latest release, or why there is nothing to offer; throws on an answer that makes no sense. */
export function readRelease(json: unknown, current: string, target: Target): Release | 'none' | 'incomplete' | { version: string; needs: string } {
  const r = json as { tag_name?: unknown; draft?: unknown; prerelease?: unknown; body?: unknown; assets?: unknown } | null;
  if (typeof r !== 'object' || r === null || typeof r.tag_name !== 'string' || !Array.isArray(r.assets)) throw new Error('not a release');
  const version = r.tag_name.startsWith('v') ? r.tag_name.slice(1) : '';
  if (!parts(version)) throw new Error('not a version');
  if (r.draft === true || r.prerelease === true || !isNewer(version, current)) return 'none';
  const plainName = target.file(version);
  const assets = r.assets as ({ name?: unknown; state?: unknown; size?: unknown; digest?: unknown } | null)[];
  let a = assets.find((x) => x?.name === plainName);
  let file = plainName;
  if (!a && target.system) {
    a = assets.find((x) => typeof x?.name === 'string' && macNeeds(x.name, plainName) !== null);
    if (a) {
      file = a.name as string;
      const needs = macNeeds(file, plainName)!;
      if (!macFits(target.system, needs)) return { version, needs };
    }
  }
  const size = a?.size;
  if (a?.state !== 'uploaded' || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > 2 ** 30) return 'incomplete';
  const sha256 = typeof a.digest === 'string' ? (/^sha256:([0-9a-f]{64})$/.exec(a.digest)?.[1] ?? null) : null;
  if (target.way === 'install' && !sha256) return 'incomplete';
  return { version, file, size, sha256, notes: notesOf(typeof r.body === 'string' ? r.body : '') };
}
