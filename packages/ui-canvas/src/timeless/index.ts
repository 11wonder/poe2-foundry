export * from './types.js';
export { TimelessCanvasEngine } from './TimelessCanvasEngine.js';
export {
  TimelessSweepClient,
  type TimelessSweepClientOptions,
} from './TimelessSweepClient.js';

import { TimelessCanvasEngine } from './TimelessCanvasEngine.js';
import type { TimelessPickerController } from './types.js';

export function createTimelessPickerController(): TimelessPickerController {
  return new TimelessCanvasEngine();
}
