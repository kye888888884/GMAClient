import type { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";

type AutocompleteSize = {
  width: number;
  height: number;
};

const STORAGE_KEY = "gm_autocomplete_popup_size";
const DEFAULT_SIZE: AutocompleteSize = { width: 420, height: 240 };
const MIN_SIZE: AutocompleteSize = { width: 260, height: 120 };

function readSize(): AutocompleteSize {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SIZE };
    const parsed = JSON.parse(raw) as Partial<AutocompleteSize>;
    const storedWidth = Number(parsed.width);
    const storedHeight = Number(parsed.height);
    return {
      width: clampWidth(storedWidth > 0 ? storedWidth : DEFAULT_SIZE.width),
      height: clampHeight(storedHeight > 0 ? storedHeight : DEFAULT_SIZE.height)
    };
  } catch {
    return { ...DEFAULT_SIZE };
  }
}

function clampWidth(width: number) {
  const maxWidth = Math.min(760, Math.max(MIN_SIZE.width, window.innerWidth - 32));
  if (!Number.isFinite(width) || width <= 0) return DEFAULT_SIZE.width;
  return Math.min(maxWidth, Math.max(MIN_SIZE.width, Math.round(width)));
}

function clampHeight(height: number) {
  const maxHeight = Math.min(480, Math.max(MIN_SIZE.height, window.innerHeight - 64));
  if (!Number.isFinite(height) || height <= 0) return DEFAULT_SIZE.height;
  return Math.min(maxHeight, Math.max(MIN_SIZE.height, Math.round(height)));
}

function saveSize(size: AutocompleteSize) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      width: clampWidth(size.width),
      height: clampHeight(size.height)
    }));
  } catch {}
}

export function applyAutocompletePopupSize(width: number, height: number, persist = false) {
  const safeWidth = clampWidth(width);
  const safeHeight = clampHeight(height);
  document.documentElement.style.setProperty("--cm-ac-width", `${safeWidth}px`);
  document.documentElement.style.setProperty("--cm-ac-height", `${safeHeight}px`);
  if (persist) {
    saveSize({ width: safeWidth, height: safeHeight });
  }
  return { width: safeWidth, height: safeHeight };
}

// Single shared observer across all mounted CodeMirror editors so DOM mutations
// never fan out O(editors * nodes) querySelectorAll scans across document.body.
const activeViews = new Set<EditorView>();
const tooltipGrips = new WeakMap<HTMLElement, HTMLElement>();
let sharedObserver: MutationObserver | null = null;
let sharedResizeBound = false;
let isResizing = false;

function requestAllMeasures() {
  window.requestAnimationFrame(() => {
    for (const view of activeViews) {
      if (view.dom.isConnected) view.requestMeasure();
    }
  });
}

function installTooltipGrip(tooltip: HTMLElement) {
  const doc = tooltip.ownerDocument;
  let grip = tooltipGrips.get(tooltip);
  if (!grip) {
    grip = doc.createElement("div");
    grip.className = "gm-autocomplete-resize-grip";
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-orientation", "horizontal");
    grip.setAttribute("aria-label", "자동완성 창 크기 조절");
    grip.title = "드래그하여 크기 조절 · 더블클릭으로 초기화";
    grip.tabIndex = 0;
    tooltip.appendChild(grip);
    tooltipGrips.set(tooltip, grip);
  }

  const updateGripPosition = () => {
    const isAbove = tooltip.classList.contains("cm-tooltip-above");
    grip!.classList.toggle("gm-autocomplete-resize-grip-above", isAbove);
    grip!.classList.toggle("gm-autocomplete-resize-grip-below", !isAbove);
  };
  updateGripPosition();

  if (grip.dataset.resizeBound === "true") return;
  grip.dataset.resizeBound = "true";

  let drag: {
    x: number;
    y: number;
    width: number;
    height: number;
    top: number;
    above: boolean;
    finalWidth: number;
    finalHeight: number;
    frame: number | null;
  } | null = null;

  const finishDrag = (event?: PointerEvent) => {
    if (!drag) return;
    if (event?.pointerId !== undefined) grip!.releasePointerCapture?.(event.pointerId);
    if (drag.frame !== null) {
      window.cancelAnimationFrame(drag.frame);
      drag.frame = null;
    }
    applyAutocompletePopupSize(drag.finalWidth, drag.finalHeight, true);
    drag = null;
    isResizing = false;
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    requestAllMeasures();
  };

  grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    isResizing = true;
    grip!.setPointerCapture?.(event.pointerId);
    updateGripPosition();
    const rect = tooltip.getBoundingClientRect();
    drag = {
      x: event.clientX,
      y: event.clientY,
      width: rect.width,
      height: rect.height,
      top: rect.top,
      above: tooltip.classList.contains("cm-tooltip-above"),
      finalWidth: rect.width,
      finalHeight: rect.height,
      frame: null
    };
  });
  grip.addEventListener("pointermove", (event) => {
    if (!drag) return;
    event.preventDefault();
    event.stopPropagation();
    const width = drag.width + event.clientX - drag.x;
    const height = drag.above
      ? drag.height - (event.clientY - drag.y)
      : drag.height + (event.clientY - drag.y);
    drag.finalWidth = width;
    drag.finalHeight = height;
    if (drag.frame !== null) window.cancelAnimationFrame(drag.frame);
    drag.frame = window.requestAnimationFrame(() => {
      if (!drag) return;
      const nextSize = applyAutocompletePopupSize(drag.finalWidth, drag.finalHeight, false);
      drag.finalWidth = nextSize.width;
      drag.finalHeight = nextSize.height;
      if (drag.above) {
        tooltip.style.top = `${drag.top + (drag.height - nextSize.height)}px`;
      }
      drag.frame = null;
    });
  });
  grip.addEventListener("pointerup", finishDrag);
  grip.addEventListener("pointercancel", finishDrag);
  grip.addEventListener("dblclick", (event) => {
    event.preventDefault();
    event.stopPropagation();
    isResizing = false;
    applyAutocompletePopupSize(DEFAULT_SIZE.width, DEFAULT_SIZE.height, true);
    tooltip.style.removeProperty("top");
    requestAllMeasures();
  });
  grip.addEventListener("keydown", (event) => {
    const currentSize = readSize();
    const step = event.shiftKey ? 32 : 8;
    let width = currentSize.width;
    let height = currentSize.height;
    if (event.key === "ArrowLeft") width -= step;
    else if (event.key === "ArrowRight") width += step;
    else if (event.key === "ArrowUp") height -= step;
    else if (event.key === "ArrowDown") height += step;
    else if (event.key === "Home") {
      event.preventDefault();
      applyAutocompletePopupSize(DEFAULT_SIZE.width, DEFAULT_SIZE.height, true);
      tooltip.style.removeProperty("top");
      requestAllMeasures();
      return;
    } else return;
    event.preventDefault();
    applyAutocompletePopupSize(width, height, true);
    requestAllMeasures();
  });
}

function scanAddedNode(node: Node) {
  if (!(node instanceof HTMLElement)) return;
  if (node.classList.contains("cm-tooltip-autocomplete")) {
    installTooltipGrip(node);
    return;
  }
  if (node.classList.contains("cm-tooltip") || node.classList.contains("cm-editor")) {
    for (const tooltip of Array.from(node.querySelectorAll<HTMLElement>(".cm-tooltip-autocomplete"))) {
      installTooltipGrip(tooltip);
    }
  }
}

function handleSharedWindowResize() {
  if (isResizing) return;
  const size = readSize();
  applyAutocompletePopupSize(size.width, size.height, false);
}

function attachSharedWatcher(doc: Document) {
  if (!sharedObserver && doc.body) {
    sharedObserver = new MutationObserver((records) => {
      if (isResizing) return;
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          scanAddedNode(node);
        }
      }
    });
    sharedObserver.observe(doc.body, { childList: true, subtree: true });
    for (const tooltip of Array.from(doc.querySelectorAll<HTMLElement>(".cm-tooltip-autocomplete"))) {
      installTooltipGrip(tooltip);
    }
  }
  if (!sharedResizeBound) {
    sharedResizeBound = true;
    window.addEventListener("resize", handleSharedWindowResize);
  }
}

function detachSharedWatcherIfUnused() {
  if (activeViews.size > 0) return;
  sharedObserver?.disconnect();
  sharedObserver = null;
  if (sharedResizeBound) {
    sharedResizeBound = false;
    window.removeEventListener("resize", handleSharedWindowResize);
  }
}

export function createAutocompleteResizeExtension(): Extension {
  return ViewPlugin.define((view) => {
    activeViews.add(view);
    const initialSize = readSize();
    applyAutocompletePopupSize(initialSize.width, initialSize.height, false);
    attachSharedWatcher(view.dom.ownerDocument);

    return {
      destroy() {
        activeViews.delete(view);
        detachSharedWatcherIfUnused();
      }
    };
  });
}
