export * from './types.js';
export * from './geometry.js';
export * from './graph.js';
export { PassiveTreeEngine } from './PassiveTreeEngine.js';

import { PassiveTreeEngine } from './PassiveTreeEngine.js';
import type { PassiveTreeController } from './types.js';

export function createPassiveTreeController(): PassiveTreeController {
  return new PassiveTreeEngine();
}
