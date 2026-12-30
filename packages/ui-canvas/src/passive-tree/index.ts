export interface PassiveTreeMountOptions {
  atlasImageUrl?: string;
  dpr?: number;
  onNodeClick?: (nodeId: number, event: { shiftKey: boolean; altKey: boolean; button: number }) => void;
  onNodeHover?: (nodeId: number | null, clientX: number, clientY: number) => void;
  onViewportChange?: (viewport: { x: number; y: number; zoom: number }) => void;
}

export interface PassiveTreeCanvasState {
  graphLoaded: boolean;
  allocatedIds: number[];
  weaponSet1Ids: number[];
  weaponSet2Ids: number[];
  weaponSet3Ids: number[];
  previewPathIds: number[];
  searchHitIds: number[];
  anointOnlyIds: number[];
  selectedSocketId?: number | null;
  highlightNodeId?: number | null;
}

export interface PassiveTreeController {
  mount(canvas: HTMLCanvasElement, opts?: PassiveTreeMountOptions): void;
  updateState(state: Partial<PassiveTreeCanvasState>): void;
  focusNode(nodeId: number, zoom?: number): void;
  resetView(): void;
  destroy(): void;
}

export function createPassiveTreeController(): PassiveTreeController {
  let mountedCanvas: HTMLCanvasElement | null = null;
  let state: PassiveTreeCanvasState = {
    graphLoaded: false,
    allocatedIds: [],
    weaponSet1Ids: [],
    weaponSet2Ids: [],
    weaponSet3Ids: [],
    previewPathIds: [],
    searchHitIds: [],
    anointOnlyIds: [],
  };

  return {
    mount(canvas, _opts) {
      mountedCanvas = canvas;
    },
    updateState(next) {
      state = { ...state, ...next };
      void mountedCanvas;
    },
    focusNode(_nodeId, _zoom) {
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
