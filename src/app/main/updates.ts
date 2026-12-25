import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { open, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256File } from '../../core/hash.ts';
import type { UpdateAction, UpdateState } from '../bridge.ts';
import { isNewer, readRelease, REPO } from './release.ts';
import type { Release, Target } from './release.ts';

const ODD = 'GitHub ответил что-то непонятное. Попробуйте позже.';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LATER = 3 * DAY;
const ANSWER_WITHIN = 15_000;
const MAX_ANSWER = 1_000_000;
/** A download that brings nothing for this long is given up. */
const STALLED = 60_000;

/** Kept in the settings file. */
export interface Memo { /** No automatic check before this moment. */ next?: number; skipped?: string; later?: { version: string; until: number } }
export interface UpdateHost {
  version: string;
  target: Target;
  /** Where a download is kept until it is installed. */
  dir: string;
  /** Null: the real GitHub; then `fetch` must refuse anything but https, redirects included. */
  server: string | null;
  fetch(url: string, init: RequestInit): Promise<Response>;
  consent(): boolean;
  memo(): Memo;
  remember(memo: Memo): void;
  tell(state: UpdateState): void;
  openExternal(url: string): Promise<void>;
  /** Gives the checked file to the system's installer; from then on it is installed when the app closes. */
  prepare(file: string, release: Release): Promise<void>;
  /** Closes the document as usual and restarts; false when the user decided to stay. */
  restart(): Promise<boolean>;
  now?(): number;
  /** Shortened by tests. */
  answerWithin?: number;
  stalled?: number;
}
/** Its message is meant for the user. */
export class Failure extends Error {}
const OFFLINE = 'Не получилось связаться с GitHub. Проверьте, есть ли интернет.';
const LIMIT = 'GitHub просит подождать: с вашего подключения к нему слишком много обращений. Попробуйте через час.';

/** The file is not what we have published. */
export class Forged extends Error {}
export const needsNewer = (version: string, needs: string, current: string): string => `Версии ${version} нужна macOS ${needs} или новее, на этом компьютере она не запустится. Оставайтесь на версии ${current}: она продолжит работать.`;

/** Learns about new versions and brings them; see docs/design/updates.md. Makes no request before the user agrees or asks. */
export class Updates {
  private readonly h: UpdateHost;
  private state: UpdateState;
  private release: Release | null = null;
  private checking: Promise<void> | null = null;
  private stop: AbortController | null = null;
  private prepared = false;

  constructor(host: UpdateHost) {
    this.h = host;
    this.state = { phase: 'none', shown: false, version: '', notes: [], way: host.target.way, done: 0, all: 0, steps: '', error: null };
  }
  current(): UpdateState { return this.state; }
  private set(change: Partial<UpdateState>): void { this.state = { ...this.state, ...change }; this.h.tell(this.state); }
  private now(): number { return this.h.now?.() ?? Date.now(); }
  private note(change: Memo): void { this.h.remember({ ...this.h.memo(), ...change }); }

  /** Called now and then; decides itself whether it is time. Never throws and never says anything about a failure. */
  async tick(): Promise<void> {
    if (!this.h.consent()) return;
    const { next = 0, later: off } = this.h.memo();
    // downloaded and put off: time to remind
    if (this.state.phase === 'ready' && off?.version === this.state.version && !this.putOff()) this.set({ shown: true });
    if (this.state.phase !== 'none' && this.state.phase !== 'available') return;
    const now = this.now();
    // a moment further away than any we set means that the clock was wrong
    if (now < next && next <= now + DAY) return;
    try { await this.check(); } catch (e) { console.error('updates:', (e as Error).message); return; }
    if (this.release && this.state.phase === 'available' && !this.putOff()) this.set({ shown: true });
  }
  private putOff(): boolean {
    const { skipped, later } = this.h.memo();
    const v = this.state.version;
    return v === skipped || (later?.version === v && this.now() < later.until && later.until <= this.now() + LATER);
  }

  private check(): Promise<void> { return (this.checking ??= this.look().finally(() => { this.checking = null; })); }
  private incomplete = false;
  /** The latest version, when it needs a newer macOS than this one. */
  private tooNew: { version: string; needs: string } | null = null;
  private async look(): Promise<void> {
    let rest = HOUR;
    try {
      const signal = AbortSignal.timeout(this.h.answerWithin ?? ANSWER_WITHIN);
      const r = await this.h.fetch(`${this.h.server ?? 'https://api.github.com'}/repos/${REPO}/releases/latest`, { signal, credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } })
        .catch(() => { throw new Failure(OFFLINE); });
      if (r.status === 403 || r.status === 429) { rest = DAY; throw new Failure(LIMIT); }
      if (!r.ok) throw new Failure('GitHub сейчас не может ответить. Попробуйте позже.');
      let json: unknown;
      let found: ReturnType<typeof readRelease>;
      const text = await textOf(r).catch((e: unknown) => { throw e instanceof Failure ? e : new Failure(OFFLINE); });
      try { json = JSON.parse(text); found = readRelease(json, this.h.version, this.h.target); } catch { throw new Failure(ODD); }
      rest = DAY;
      // a download started meanwhile goes on with the release it belongs to
      if (this.state.phase !== 'none' && this.state.phase !== 'available') return;
      this.incomplete = found === 'incomplete';
      this.tooNew = typeof found === 'object' && 'needs' in found ? found : null;
      this.release = typeof found === 'object' && 'file' in found ? found : null;
      if (this.release) this.set({ phase: 'available', version: this.release.version, notes: this.release.notes, error: null });
      else this.set({ phase: 'none', shown: false, error: null });
    } finally { this.note({ next: this.now() + rest }); }
  }

  /** What the user pressed. Returns a line to show, if there is anything to say; throws in words for the user. */
  async act(action: UpdateAction): Promise<string | null> {
    const { phase } = this.state;
    switch (action) {
      case 'check':
        // no new question to GitHub while there is something to finish
        if (phase === 'none' || phase === 'available') await this.check();
        if (this.state.phase !== 'none') { this.set({ shown: true }); return null; }
        if (this.tooNew) return needsNewer(this.tooNew.version, this.tooNew.needs, this.h.version);
        return this.incomplete ? 'Новая версия вот-вот выйдет: файл для вашего компьютера ещё не готов. Загляните позже.' : `У вас последняя версия, ${this.h.version}.`;
      case 'later':
        if (phase === 'available' || phase === 'ready') this.note({ later: { version: this.state.version, until: this.now() + LATER } });
        this.set({ shown: false, ...(phase === 'opened' ? { phase: 'available' } : {}) });
        return null;
      case 'skip': this.note({ skipped: this.state.version }); this.set({ shown: false }); return null;
      case 'cancel': this.stop?.abort(); return null;
      case 'update':
        if (phase !== 'available' || !this.release) return null;
        if (this.h.target.way === 'install') await this.download(this.release);
        else {
          const { version, file } = this.release;
          // at once, so that a second press does not open it twice
          this.set({ phase: 'opened', steps: this.h.target.steps(file) });
          try { await this.h.openExternal(this.address(this.release)); } catch (e) { this.set({ phase: 'available' }); throw e; }
          this.note({ later: { version, until: this.now() + LATER } });
        }
        return null;
      case 'install': await this.install(); return null;
      default: throw new Error('Недопустимый вызов');
    }
  }

  /** Made of what we know, never of what the answer says. */
  private address(r: Release): string { return `${this.h.server ?? 'https://github.com'}/${REPO}/releases/download/v${r.version}/${r.file}`; }

  private async download(r: Release): Promise<void> {
    const file = join(this.h.dir, r.file);
    const part = `${file}.part`;
    const stop = new AbortController();
    this.stop = stop;
    this.set({ phase: 'downloading', done: 0, all: r.size, error: null });
    let timer: NodeJS.Timeout | undefined;
    try {
      // brought earlier and put off
      if (!(existsSync(file) && (await sha256File(file)) === r.sha256)) {
        this.clean();
        mkdirSync(this.h.dir, { recursive: true });
        const alive = (): void => { clearTimeout(timer); timer = setTimeout(() => stop.abort(new Failure('Загрузка остановилась. Проверьте интернет и попробуйте ещё раз.')), this.h.stalled ?? STALLED); };
        alive();
        const got = await this.h.fetch(this.address(r), { signal: stop.signal, credentials: 'omit', cache: 'no-store' });
        if (!got.ok || !got.body) throw new Failure('GitHub не отдал файл. Попробуйте позже.');
        const hash = createHash('sha256');
        const out = await open(part, 'w');
        let done = 0;
        let told = 0;
        try {
          for await (const chunk of got.body as unknown as AsyncIterable<Uint8Array>) {
            alive();
            done += chunk.length;
            if (done > r.size) break;
            hash.update(chunk);
            await out.writeFile(chunk);
            if (Date.now() - told > 200) { told = Date.now(); this.set({ done }); }
          }
        } finally { await out.close(); }
        stop.signal.throwIfAborted();
        if (done !== r.size || hash.digest('hex') !== r.sha256) throw new Failure('Файл скачался с ошибкой или подменён, поэтому я его удалил. Попробуйте ещё раз.');
        await rename(part, file);
      }
      stop.signal.throwIfAborted();
      this.set({ phase: 'ready', done: r.size });
    } catch (e) {
      await rm(part, { force: true }).catch(() => {});
      const why: unknown = stop.signal.aborted ? stop.signal.reason : e;
      const full = (e as NodeJS.ErrnoException).code === 'ENOSPC';
      const cancelled = stop.signal.aborted && !(why instanceof Failure);
      this.set({ phase: 'available', done: 0, error: cancelled ? null : why instanceof Failure ? why.message : full ? 'На диске не хватает места для новой версии.' : 'Не получилось скачать. Проверьте интернет и попробуйте ещё раз.' });
    } finally { clearTimeout(timer); this.stop = null; }
  }

  private async install(): Promise<void> {
    const r = this.release;
    const { phase } = this.state;
    if (!r || (phase !== 'ready' && phase !== 'onquit')) return;
    this.set({ phase: 'installing', error: null });
    if (!this.prepared) {
      const file = join(this.h.dir, r.file);
      try {
        // it may have lain here for days
        if (!existsSync(file) || (await stat(file)).size !== r.size || (await sha256File(file)) !== r.sha256) throw new Forged('the file has changed');
        await this.h.prepare(file, r);
        this.prepared = true;
      } catch (e) {
        console.error('updates:', (e as Error).message);
        // the file is good unless proved otherwise, and need not be downloaded again
        const forged = e instanceof Forged;
        if (forged || e instanceof Failure) this.clean();
        this.set({ phase: 'available', error: forged ? 'Новая версия не прошла проверку, поэтому ничего не установлено. Попробуйте ещё раз позже.'
          : e instanceof Failure ? e.message : 'Не получилось установить новую версию. Проверьте, хватает ли места на диске, и попробуйте ещё раз.' });
        return;
      }
    }
    try { if (!(await this.h.restart())) this.set({ phase: 'onquit' }); } catch (e) { console.error('updates:', (e as Error).message); this.set({ phase: 'onquit' }); }
  }

  private clean(): void { try { rmSync(this.h.dir, { recursive: true, force: true }); } catch (e) { console.error('updates:', (e as Error).message); } }
  /** At the start: a download that is installed by now, or was cut off, goes away. */
  tidy(): void {
    if (!existsSync(this.h.dir)) return;
    const waits = readdirSync(this.h.dir).some((f) => { const v = /^Rodoslov-(\d+\.\d+\.\d+)-.*\.zip$/.exec(f)?.[1]; return v !== undefined && isNewer(v, this.h.version); });
    if (!waits) this.clean();
  }
}

async function textOf(r: Response): Promise<string> {
  const got: Uint8Array[] = [];
  let n = 0;
  for await (const c of (r.body ?? []) as unknown as AsyncIterable<Uint8Array>) { n += c.length; if (n > MAX_ANSWER) throw new Failure(ODD); got.push(c); }
  return Buffer.concat(got).toString('utf8');
}
