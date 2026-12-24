/** Stored document paths that macOS takes for one file: case, slash direction and «й» written as one or two characters. */
export const pathKey = (p: string): string => cleanPath(p).normalize('NFC').toLowerCase();

/** The same place written the shortest way: "/" between names, no "." and no step back. What leads outside keeps its leading "..". */
export function cleanPath(p: string): string {
  const s = p.replaceAll('\\', '/');
  const out: string[] = [];
  for (const part of s.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' && out.length > 0 && out.at(-1) !== '..') out.pop(); else out.push(part);
  }
  return (s.startsWith('/') ? '/' : '') + out.join('/');
}
/** Whether a stored path names something inside the files folder. */
export const staysInside = (p: string): boolean => { const c = cleanPath(p); return c !== '' && !c.startsWith('/') && c.split('/')[0] !== '..' && !c.includes('\0'); };
