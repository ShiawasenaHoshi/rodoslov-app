export const isMac = navigator.platform.startsWith('Mac');

/** «⇧⌘S» on a Mac, «Ctrl+Shift+S» elsewhere. */
export const keys = (mac: string): string => (isMac ? mac : `${mac.includes('⌘') ? 'Ctrl+' : ''}${mac.includes('⇧') ? 'Shift+' : ''}${mac.replace(/[⌘⇧]/g, '')}`);

export const fileName = (path: string): string => path.split(isMac ? '/' : /[\\/]/).at(-1)!;
export const folderName = (path: string): string => path.slice(0, Math.max(0, path.length - fileName(path).length - 1));
