import { useSyncExternalStore } from "react";

export type FloatingCodeTarget =
  | {
      kind: "object-event";
      objectName: string;
      fileName: string;
      label: string;
      eventType: number;
      eventNum: number;
      collisionObjectName?: string | null;
    }
  | {
      kind: "script";
      scriptName: string;
    }
  | {
      kind: "shader";
      shaderName: string;
      stage: "fsh" | "vsh";
    }
  | {
      kind: "timeline-moment";
      timelineName: string;
      moment: number;
    }
  | {
      kind: "extension-file";
      extensionName: string;
      fileName: string;
    }
  | {
      kind: "room-creation";
      roomName: string;
      roomKind: "room" | "instance";
      instanceName?: string;
    };

export type FloatingWindowRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type FloatingCodeWindowState = {
  id: string;
  target: FloatingCodeTarget;
  rect: FloatingWindowRect;
  minimized: boolean;
  maximized: boolean;
  zIndex: number;
  dirty: boolean;
  pulseToken: number;
  revision: number;
};

export type FloatingCodeDragState = {
  target: FloatingCodeTarget;
  source: "event-list" | "object-pane" | "header";
  title: string;
  subtitle?: string;
  onDroppedOutside?: () => void;
};

export const FLOATING_MIN_WIDTH = 360;
export const FLOATING_MIN_HEIGHT = 240;
export const FLOATING_DEFAULT_SIZE = { width: 680, height: 480 };
const BASE_Z_INDEX = 9200;

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

export function getFloatingCodeId(target: FloatingCodeTarget): string {
  switch (target.kind) {
    case "object-event":
      return `object-event:${target.objectName}:${target.fileName}`;
    case "script":
      return `script:${target.scriptName}`;
    case "shader":
      return `shader:${target.shaderName}`;
    case "timeline-moment":
      return `timeline-moment:${target.timelineName}:${target.moment}`;
    case "extension-file":
      return `extension-file:${target.extensionName}:${target.fileName}`;
    case "room-creation":
      return target.roomKind === "room"
        ? `room-creation:${target.roomName}:__room__`
        : `room-creation:${target.roomName}:${target.instanceName || ""}`;
  }
}

export function getFloatingCodeTitle(target: FloatingCodeTarget): {
  title: string;
  badge: string;
  subtitle?: string;
} {
  switch (target.kind) {
    case "object-event":
      return {
        badge: "OBJECT",
        title: `${target.objectName} / ${target.label}`,
        subtitle: target.fileName
      };
    case "script":
      return {
        badge: "SCRIPT",
        title: target.scriptName,
        subtitle: `${target.scriptName}.gml`
      };
    case "shader":
      return {
        badge: "SHADER",
        title: target.shaderName,
        subtitle: `.${target.stage}`
      };
    case "timeline-moment":
      return {
        badge: "TIMELINE",
        title: `${target.timelineName} / moment_${target.moment}.gml`,
        subtitle: `Step ${target.moment}`
      };
    case "extension-file":
      return {
        badge: "EXT",
        title: `${target.extensionName} / ${target.fileName}`
      };
    case "room-creation":
      return target.roomKind === "room"
        ? {
            badge: "ROOM",
            title: `${target.roomName} / RoomCreationCode.gml`
          }
        : {
            badge: "INSTANCE",
            title: `${target.roomName} / ${target.instanceName || "instance"}`,
            subtitle: `InstanceCreationCode_${target.instanceName || ""}.gml`
          };
  }
}

export const WINDOW_RESIZE_HANDLES: Array<[string, string]> = [
  ["n", "inset-x-3 top-0 h-1.5 cursor-ns-resize"],
  ["s", "inset-x-3 bottom-0 h-1.5 cursor-ns-resize"],
  ["w", "inset-y-3 left-0 w-1.5 cursor-ew-resize"],
  ["e", "inset-y-3 right-0 w-1.5 cursor-ew-resize"],
  ["nw", "left-0 top-0 h-3 w-3 cursor-nwse-resize"],
  ["ne", "right-0 top-0 h-3 w-3 cursor-nesw-resize"],
  ["sw", "bottom-0 left-0 h-3 w-3 cursor-nesw-resize"],
  ["se", "bottom-0 right-0 grid h-4 w-4 place-items-center cursor-nwse-resize"]
];

export function fitFloatingCodeWindow(
  rect: FloatingWindowRect,
  viewport: { width: number; height: number }
): FloatingWindowRect {
  const safeVw = Math.max(320, viewport.width);
  const safeVh = Math.max(240, viewport.height);
  const width = clamp(rect.width, Math.min(FLOATING_MIN_WIDTH, safeVw - 16), safeVw - 16);
  const height = clamp(rect.height, Math.min(FLOATING_MIN_HEIGHT, safeVh - 16), safeVh - 16);
  return {
    x: clamp(rect.x, 0, Math.max(0, safeVw - width)),
    y: clamp(rect.y, 0, Math.max(0, safeVh - height)),
    width,
    height
  };
}

export function resizeFloatingCodeWindow(
  rect: FloatingWindowRect,
  edge: string,
  dx: number,
  dy: number,
  viewport: { width: number; height: number }
): FloatingWindowRect {
  const start = fitFloatingCodeWindow(rect, viewport);
  const minWidth = Math.min(FLOATING_MIN_WIDTH, viewport.width - 16);
  const minHeight = Math.min(FLOATING_MIN_HEIGHT, viewport.height - 16);
  let { x, y, width, height } = start;

  if (edge.includes("w")) {
    x = clamp(start.x + dx, 0, start.x + width - minWidth);
    width += start.x - x;
  } else if (edge.includes("e")) {
    width = clamp(width + dx, minWidth, viewport.width - x);
  }
  if (edge.includes("n")) {
    y = clamp(start.y + dy, 0, start.y + height - minHeight);
    height += start.y - y;
  } else if (edge.includes("s")) {
    height = clamp(height + dy, minHeight, viewport.height - y);
  }
  return { x, y, width, height };
}

function defaultRect(
  count: number,
  viewport: { width: number; height: number },
  dropPoint?: { x: number; y: number }
): FloatingWindowRect {
  const width = Math.min(FLOATING_DEFAULT_SIZE.width, Math.max(FLOATING_MIN_WIDTH, viewport.width - 64));
  const height = Math.min(FLOATING_DEFAULT_SIZE.height, Math.max(FLOATING_MIN_HEIGHT, viewport.height - 96));
  if (dropPoint && Number.isFinite(dropPoint.x) && Number.isFinite(dropPoint.y)) {
    return fitFloatingCodeWindow(
      {
        x: Math.round(dropPoint.x - width * 0.5),
        y: Math.round(dropPoint.y - 24),
        width,
        height
      },
      viewport
    );
  }
  const cascade = (count % 8) * 28;
  return fitFloatingCodeWindow(
    {
      x: Math.round((viewport.width - width) * 0.5 + cascade - 56),
      y: Math.round((viewport.height - height) * 0.5 + cascade - 56),
      width,
      height
    },
    viewport
  );
}

let windows: FloatingCodeWindowState[] = [];
let nextZIndex = BASE_Z_INDEX;
export function raiseFloatingWindow(current?: number) {
  return current === nextZIndex ? current : ++nextZIndex;
}
let dragState: FloatingCodeDragState | null = null;
const listeners = new Set<() => void>();
const dragListeners = new Set<() => void>();
const saveListeners = new Set<(info: { target: FloatingCodeTarget; id: string; source: "floating" | "docked" }) => void>();

function emit() {
  for (const listener of listeners) listener();
}

function emitDrag() {
  for (const listener of dragListeners) listener();
}

function currentViewport() {
  if (typeof window === "undefined") return { width: 1280, height: 800 };
  return { width: window.innerWidth, height: window.innerHeight };
}

export function openFloatingCodeWindow(
  target: FloatingCodeTarget,
  options?: { dropPoint?: { x: number; y: number }; viewport?: { width: number; height: number } }
): string {
  const id = getFloatingCodeId(target);
  const existing = windows.find((item) => item.id === id);
  const zIndex = raiseFloatingWindow();
  if (existing) {
    windows = windows.map((item) =>
      item.id === id
        ? {
            ...item,
            target: target.kind === "shader" ? target : item.target,
            minimized: false,
            zIndex,
            pulseToken: item.pulseToken + 1
          }
        : item
    );
    emit();
    return id;
  }
  const viewport = options?.viewport ?? currentViewport();
  const rect = defaultRect(windows.length, viewport, options?.dropPoint);
  windows = [
    ...windows,
    {
      id,
      target,
      rect,
      minimized: false,
      maximized: false,
      zIndex,
      dirty: false,
      pulseToken: 1,
      revision: 0
    }
  ];
  emit();
  return id;
}

export function focusFloatingCodeWindow(id: string) {
  const existing = windows.find((item) => item.id === id);
  if (!existing) return;
  if (existing.zIndex === nextZIndex && !existing.minimized) return;
  const zIndex = raiseFloatingWindow();
  windows = windows.map((item) =>
    item.id === id ? { ...item, minimized: false, zIndex } : item
  );
  emit();
}

export function updateFloatingCodeWindow(
  id: string,
  patch: Partial<Pick<FloatingCodeWindowState, "rect" | "minimized" | "maximized" | "dirty" | "target" | "revision">>
) {
  let changed = false;
  windows = windows.map((item) => {
    if (item.id !== id) return item;
    changed = true;
    return { ...item, ...patch };
  });
  if (changed) emit();
}

export function closeFloatingCodeWindow(id: string) {
  const next = windows.filter((item) => item.id !== id);
  if (next.length === windows.length) return;
  windows = next;
  emit();
}

export function setFloatingCodeDrag(next: FloatingCodeDragState | null) {
  dragState = next;
  emitDrag();
}

export function getFloatingCodeDrag(): FloatingCodeDragState | null {
  return dragState;
}

export function useFloatingCodeWindows(): FloatingCodeWindowState[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => windows
  );
}

export function useFloatingCodeDrag(): FloatingCodeDragState | null {
  return useSyncExternalStore(
    (listener) => {
      dragListeners.add(listener);
      return () => { dragListeners.delete(listener); };
    },
    () => dragState
  );
}

export function publishFloatingCodeSaved(target: FloatingCodeTarget, source: "floating" | "docked") {
  const id = getFloatingCodeId(target);
  if (source === "docked") {
    const existing = windows.find((item) => item.id === id);
    if (existing && !existing.dirty) {
      windows = windows.map((item) =>
        item.id === id ? { ...item, revision: item.revision + 1 } : item
      );
      emit();
    }
  }
  for (const listener of saveListeners) {
    listener({ target, id, source });
  }
}

export function subscribeFloatingCodeSaved(
  listener: (info: { target: FloatingCodeTarget; id: string; source: "floating" | "docked" }) => void
): () => void {
  saveListeners.add(listener);
  return () => { saveListeners.delete(listener); };
}

export function resetFloatingCodeStoreForTest() {
  windows = [];
  nextZIndex = BASE_Z_INDEX;
  dragState = null;
}
