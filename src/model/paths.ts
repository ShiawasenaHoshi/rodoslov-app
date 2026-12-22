/** Stored document paths that macOS takes for one file: case, slash direction and «й» written as one or two characters. */
export const pathKey = (p: string): string => p.replaceAll('\\', '/').normalize('NFC').toLowerCase();
