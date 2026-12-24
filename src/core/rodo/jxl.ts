/** JPEG ↔ JPEG XL without touching the picture: libjxl compiled to WebAssembly, see tools/jxl. */
interface Exports {
  memory: WebAssembly.Memory;
  malloc(n: number): number;
  free(p: number): void;
  result(): number;
  pack(p: number, n: number, effort: number): number;
  unpack(p: number, n: number): number;
  _initialize?(): void;
}
export interface Jxl {
  /** null when this JPEG cannot be packed so that it comes back byte for byte. */
  pack(jpeg: Uint8Array, effort: number): Uint8Array | null;
  /** The original JPEG; null when the picture was not made from one or is damaged. */
  unpack(jxl: Uint8Array): Uint8Array | null;
}

export function makeJxl(mod: WebAssembly.Module): Jxl {
  let x: Exports | null = null;
  const fresh = (): Exports => {
    // the library asks for a clock and a place to print; it gets neither
    const nothing = Object.fromEntries(WebAssembly.Module.imports(mod).map((i) => [i.name, (): number => 0]));
    nothing.proc_exit = (): number => { throw new Error('jxl: exit'); };
    const made = new WebAssembly.Instance(mod, { env: nothing, wasi_snapshot_preview1: nothing }).exports as unknown as Exports;
    made._initialize?.();
    return made;
  };
  const run = (data: Uint8Array, fn: (e: Exports, p: number) => number): Uint8Array | null => {
    // memory never shrinks, so after a huge scan start afresh
    if (x && x.memory.buffer.byteLength > 600_000_000) x = null;
    const e = (x ??= fresh());
    try {
      const p = e.malloc(data.length);
      if (p === 0) throw new Error('jxl: no memory');
      new Uint8Array(e.memory.buffer).set(data, p >>> 0);
      const n = fn(e, p);
      const at = e.result() >>> 0;
      const out = n > 0 ? new Uint8Array(e.memory.buffer).slice(at, at + n) : null;
      e.free(p);
      return out;
    } catch {
      // a trap leaves the memory in an unknown state
      x = null;
      return null;
    }
  };
  return {
    pack: (jpeg, effort) => run(jpeg, (e, p) => e.pack(p, jpeg.length, effort)),
    unpack: (jxl) => run(jxl, (e, p) => e.unpack(p, jxl.length)),
  };
}
