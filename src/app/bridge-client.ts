import type { Bridge } from './bridge.ts';
export { docUrl } from './bridge.ts';

declare global { interface Window { rodoslov: Bridge } }
export const bridge: Bridge = window.rodoslov;
