export interface TimelessMountOptions {
  dpr?: number;
  onSocketSelect?: (socketId: number) => void;
  onNodeHover?: (nodeId: number | null, clientX: number, clientY: number) => void;
}

export interface TimelessCanvasState {
  selectedSocketId: number | null;
  jewelRadius: number;
  highlightedNodeIds: number[];
  conqueredNodeIds: number[];
  desecratedOverrideIds: number[];
}

export interface TimelessPickerController {
  mount(canvas: HTMLCanvasElement, opts?: TimelessMountOptions): void;
  updateState(state: Partial<TimelessCanvasState>): void;
  focusSocket(socketId: number): void;
  resetView(): void;
  destroy(): void;
}

export function createTimelessPickerController(): TimelessPickerController {
  let mountedCanvas: HTMLCanvasElement | null = null;
  let state: TimelessCanvasState = {
    selectedSocketId: null,
    jewelRadius: 1200,
    highlightedNodeIds: [],
    conqueredNodeIds: [],
    desecratedOverrideIds: [],
  };

  return {
    mount(canvas, _opts) {
      mountedCanvas = canvas;
    },
    updateState(next) {
      state = { ...state, ...next };
      void mountedCanvas;
    },
    focusSocket(_socketId) {
      void mountedCanvas;
    },
    resetView() {
      void mountedCanvas;
    },
    destroy() {
      mountedCanvas = null;
    },
  };
}
