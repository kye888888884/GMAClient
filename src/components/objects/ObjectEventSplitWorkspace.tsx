import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent } from "react";
import GmObjectEventIcon from "../GmObjectEventIcon";
import ObjectEventPane from "./ObjectEventPane";
import type { ObjectEventBuffer, ObjectEventItem } from "./ObjectEventPane";
import {
  findPanePosition,
  flattenLayout,
  normalizeWeights,
  resizeColWeights,
  resizeRowWeights,
  resolveEventDrop,
  type DropResolution,
  type DropTarget,
  type EventSplitLayout
} from "./eventSplitLayout";

export type DraggingObjectEvent = {
  objectName: string;
  fileName: string;
  label: string;
  eventType: number;
  source: "list" | "pane";
};

type ObjectEventSplitWorkspaceProps = {
  active: boolean;
  objectName: string;
  eventsByFileName: Map<string, ObjectEventItem>;
  layout: EventSplitLayout;
  buffers: Record<string, ObjectEventBuffer>;
  activeEventFileName: string | null;
  draggingEvent: DraggingObjectEvent | null;
  autoSaveEnabled: boolean;
  autoSaveIntervalSec: number;
  lintRefreshKey: number;
  objects: Array<{ name: string; detail: string }>;
  sprites: Array<{ name: string; detail: string }>;
  onActivatePane: (fileName: string) => void;
  onChangeCode: (fileName: string, nextCode: string) => void;
  onSaveEvent: (fileName: string, silent?: boolean) => Promise<boolean>;
  onFloatPane: (fileName: string) => void;
  onClosePane: (fileName: string) => void;
  onLayoutChange: (nextLayout: EventSplitLayout) => void;
  onDropEvent: (fileName: string, nextLayout: EventSplitLayout) => void;
  onStartPaneDrag: (event: ObjectEventItem, dragEvent: ReactDragEvent<HTMLElement>) => void;
  onEndEventDrag: () => void;
  onError: (message: string) => void;
  registerFlush: (fileName: string, flush: (() => Promise<boolean>) | null) => void;
};

type ActiveSplitterDrag =
  | {
      kind: "row";
      startY: number;
      startWeights: number[];
      totalHeight: number;
    }
  | {
      kind: "col";
      rowIndex: number;
      leftColIndex: number;
      startX: number;
      startWeights: number[];
      totalWidth: number;
    };

function samePreview(left: DropResolution | null, right: DropResolution | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.allowed === right.allowed &&
    left.direction === right.direction &&
    left.placementLabel === right.placementLabel &&
    left.changed === right.changed &&
    Math.abs(left.previewRect.left - right.previewRect.left) < 0.2 &&
    Math.abs(left.previewRect.top - right.previewRect.top) < 0.2 &&
    Math.abs(left.previewRect.width - right.previewRect.width) < 0.2 &&
    Math.abs(left.previewRect.height - right.previewRect.height) < 0.2
  );
}

const EMPTY_BUFFER: ObjectEventBuffer = {
  code: "",
  originalCode: "",
  loading: true,
  saving: false,
  loaded: false
};

export default function ObjectEventSplitWorkspace({
  active,
  objectName,
  eventsByFileName,
  layout,
  buffers,
  activeEventFileName,
  draggingEvent,
  autoSaveEnabled,
  autoSaveIntervalSec,
  lintRefreshKey,
  objects,
  sprites,
  onActivatePane,
  onChangeCode,
  onSaveEvent,
  onFloatPane,
  onClosePane,
  onLayoutChange,
  onDropEvent,
  onStartPaneDrag,
  onEndEventDrag,
  onError,
  registerFlush
}: ObjectEventSplitWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const [preview, setPreview] = useState<DropResolution | null>(null);
  const [newlyAddedFileName, setNewlyAddedFileName] = useState<string | null>(null);
  const [draggingSplitterKey, setDraggingSplitterKey] = useState<string | null>(null);
  const splitterDragRef = useRef<ActiveSplitterDrag | null>(null);
  const prevBodyStyleRef = useRef<{ userSelect: string; cursor: string } | null>(null);
  const newPaneTimerRef = useRef<number | undefined>(undefined);

  const openFileNames = flattenLayout(layout);
  const showPaneChrome = openFileNames.length > 1;
  const rowWeights = normalizeWeights(layout.rowWeights, layout.rows.length);

  useEffect(() => {
    if (!draggingEvent) setPreview(null);
  }, [draggingEvent]);

  useEffect(() => () => {
    window.clearTimeout(newPaneTimerRef.current);
  }, []);

  const cleanupSplitterListeners = useCallback(() => {
    splitterDragRef.current = null;
    setDraggingSplitterKey(null);
    if (prevBodyStyleRef.current) {
      document.body.style.userSelect = prevBodyStyleRef.current.userSelect;
      document.body.style.cursor = prevBodyStyleRef.current.cursor;
      prevBodyStyleRef.current = null;
    }
  }, []);

  const startSplitterDrag = useCallback((
    pointerEvent: ReactPointerEvent<HTMLDivElement>,
    key: string,
    dragState: ActiveSplitterDrag,
    cursor: "row-resize" | "col-resize"
  ) => {
    if (pointerEvent.button !== 0) return;
    pointerEvent.preventDefault();
    pointerEvent.stopPropagation();
    pointerEvent.currentTarget.setPointerCapture?.(pointerEvent.pointerId);

    splitterDragRef.current = dragState;
    setDraggingSplitterKey(key);
    prevBodyStyleRef.current = {
      userSelect: document.body.style.userSelect,
      cursor: document.body.style.cursor
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = cursor;

    const handleMove = (nativeEvent: PointerEvent) => {
      const currentDrag = splitterDragRef.current;
      if (!currentDrag) return;
      const currentLayout = layoutRef.current;
      if (currentDrag.kind === "row") {
        const nextRowWeights = resizeRowWeights(
          currentDrag.startWeights,
          currentDrag.totalHeight,
          currentDrag.startY,
          nativeEvent.clientY
        );
        onLayoutChange({
          ...currentLayout,
          rowWeights: nextRowWeights
        });
      } else {
        const nextCols = resizeColWeights(
          currentDrag.startWeights,
          currentDrag.leftColIndex,
          currentDrag.totalWidth,
          currentDrag.startX,
          nativeEvent.clientX
        );
        const nextColWeights = currentLayout.colWeights.map((weights, index) =>
          index === currentDrag.rowIndex ? nextCols : weights
        );
        onLayoutChange({
          ...currentLayout,
          colWeights: nextColWeights
        });
      }
    };

    const handleFinish = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleFinish);
      window.removeEventListener("pointercancel", handleFinish);
      window.removeEventListener("blur", handleFinish);
      cleanupSplitterListeners();
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleFinish);
    window.addEventListener("pointercancel", handleFinish);
    window.addEventListener("blur", handleFinish);
  }, [cleanupSplitterListeners, onLayoutChange]);

  const computeDropResolution = useCallback((clientX: number, clientY: number): DropResolution | null => {
    const container = containerRef.current;
    if (!container || !draggingEvent || draggingEvent.objectName !== objectName) return null;
    const containerRect = container.getBoundingClientRect();
    if (containerRect.width <= 0 || containerRect.height <= 0) return null;

    const y = clientY - containerRect.top;
    const edgeBand = Math.min(28, containerRect.height * 0.14);
    const relativeX = Math.max(0, Math.min(1, (clientX - containerRect.left) / containerRect.width));

    let target: DropTarget;
    if (layout.rows.length === 0) {
      target = { scope: "workspace", direction: "bottom" };
    } else if (y <= edgeBand) {
      target = { scope: "workspace", direction: "top" };
    } else if (y >= containerRect.height - edgeBand) {
      target = { scope: "workspace", direction: "bottom" };
    } else {
      const paneNodes = Array.from(container.querySelectorAll<HTMLElement>("[data-event-pane-file]"));
      let matchedNode: HTMLElement | null = null;
      let matchedRect: DOMRect | null = null;
      let nearestDistance = Infinity;

      for (const node of paneNodes) {
        const rect = node.getBoundingClientRect();
        if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
          matchedNode = node;
          matchedRect = rect;
          break;
        }
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const dist = (clientX - cx) ** 2 + (clientY - cy) ** 2;
        if (dist < nearestDistance) {
          nearestDistance = dist;
          matchedNode = node;
          matchedRect = rect;
        }
      }

      const fileName = matchedNode?.dataset.eventPaneFile;
      const pos = fileName ? findPanePosition(layout, fileName) : null;
      if (!matchedRect || !pos) {
        target = {
          scope: "workspace",
          direction: y < containerRect.height * 0.5 ? "top" : "bottom"
        };
      } else {
        const rx = Math.max(0, Math.min(1, (clientX - matchedRect.left) / Math.max(1, matchedRect.width)));
        const ry = Math.max(0, Math.min(1, (clientY - matchedRect.top) / Math.max(1, matchedRect.height)));
        const candidates: Array<{ dir: "top" | "bottom" | "left" | "right"; dist: number }> = [
          { dir: "left", dist: rx },
          { dir: "right", dist: 1 - rx },
          { dir: "top", dist: ry },
          { dir: "bottom", dist: 1 - ry }
        ];
        candidates.sort((a, b) => a.dist - b.dist);
        target = {
          scope: "pane",
          rowIndex: pos.rowIndex,
          colIndex: pos.colIndex,
          direction: candidates[0].dir,
          relativeX
        };
      }
    }

    return resolveEventDrop(layout, draggingEvent.fileName, target);
  }, [draggingEvent, layout, objectName]);

  const handleDragOver = (dragEvent: ReactDragEvent<HTMLDivElement>) => {
    if (!draggingEvent || draggingEvent.objectName !== objectName) return;
    dragEvent.preventDefault();
    const isMove = Boolean(findPanePosition(layout, draggingEvent.fileName));
    dragEvent.dataTransfer.dropEffect = isMove ? "move" : "copy";
    const nextPreview = computeDropResolution(dragEvent.clientX, dragEvent.clientY);
    setPreview((current) => (samePreview(current, nextPreview) ? current : nextPreview));
  };

  const handleDragLeave = (dragEvent: ReactDragEvent<HTMLDivElement>) => {
    if (!containerRef.current?.contains(dragEvent.relatedTarget as Node | null)) {
      setPreview(null);
    }
  };

  const handleDrop = (dragEvent: ReactDragEvent<HTMLDivElement>) => {
    if (!draggingEvent || draggingEvent.objectName !== objectName) return;
    dragEvent.preventDefault();
    const resolution = computeDropResolution(dragEvent.clientX, dragEvent.clientY);
    setPreview(null);
    onEndEventDrag();
    if (!resolution || !resolution.allowed || !resolution.changed) return;

    setNewlyAddedFileName(draggingEvent.fileName);
    window.clearTimeout(newPaneTimerRef.current);
    newPaneTimerRef.current = window.setTimeout(() => {
      setNewlyAddedFileName((current) => (current === draggingEvent.fileName ? null : current));
    }, 240);
    onDropEvent(draggingEvent.fileName, resolution.nextLayout);
  };

  const resetRowSplit = () => {
    if (layout.rows.length !== 2) return;
    onLayoutChange({ ...layout, rowWeights: [0.5, 0.5] });
    window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
  };

  const resetColSplit = (rowIndex: number) => {
    const count = layout.rows[rowIndex]?.length ?? 0;
    if (count < 2) return;
    const equal = Array.from({ length: count }, () => 1 / count);
    onLayoutChange({
      ...layout,
      colWeights: layout.colWeights.map((weights, index) => (index === rowIndex ? equal : weights))
    });
    window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
  };

  return (
    <div
      ref={containerRef}
      data-code-drop-zone="object-split"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#181818]"
    >
      {layout.rows.map((row, rowIndex) => {
        const colWeights = normalizeWeights(layout.colWeights[rowIndex] ?? [], row.length);
        return (
          <Fragment key={`row-${rowIndex}`}>
            {rowIndex > 0 && (
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="상하 이벤트 코드 영역 크기 조절"
                data-dragging={draggingSplitterKey === "row-0" ? "true" : "false"}
                className="gm-event-splitter-row"
                title="드래그하여 높이 조절 (더블클릭: 균등 분할)"
                onDoubleClick={resetRowSplit}
                onPointerDown={(pointerEvent) => {
                  const totalHeight = containerRef.current?.getBoundingClientRect().height ?? 0;
                  startSplitterDrag(
                    pointerEvent,
                    "row-0",
                    {
                      kind: "row",
                      startY: pointerEvent.clientY,
                      startWeights: rowWeights,
                      totalHeight: Math.max(1, totalHeight - 6)
                    },
                    "row-resize"
                  );
                }}
              />
            )}
            <div
              ref={(element) => {
                rowRefs.current[rowIndex] = element;
              }}
              className="flex min-h-0 min-w-0 overflow-hidden"
              style={{ flex: `${rowWeights[rowIndex]} 1 0%` }}
            >
              {row.map((fileName, colIndex) => {
                const event = eventsByFileName.get(fileName);
                if (!event) return null;
                const buffer = buffers[fileName] ?? EMPTY_BUFFER;
                const splitterKey = `col-${rowIndex}-${colIndex - 1}`;
                return (
                  <Fragment key={fileName}>
                    {colIndex > 0 && (
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label="좌우 이벤트 코드 영역 크기 조절"
                        data-dragging={draggingSplitterKey === splitterKey ? "true" : "false"}
                        className="gm-event-splitter-col"
                        title="드래그하여 너비 조절 (더블클릭: 균등 분할)"
                        onDoubleClick={() => resetColSplit(rowIndex)}
                        onPointerDown={(pointerEvent) => {
                          const rowWidth = rowRefs.current[rowIndex]?.getBoundingClientRect().width ?? 0;
                          const splitterPixels = Math.max(0, (row.length - 1) * 6);
                          startSplitterDrag(
                            pointerEvent,
                            splitterKey,
                            {
                              kind: "col",
                              rowIndex,
                              leftColIndex: colIndex - 1,
                              startX: pointerEvent.clientX,
                              startWeights: colWeights,
                              totalWidth: Math.max(1, rowWidth - splitterPixels)
                            },
                            "col-resize"
                          );
                        }}
                      />
                    )}
                    <div
                      className="flex min-h-0 min-w-0 overflow-hidden"
                      style={{ flex: `${colWeights[colIndex]} 1 0%` }}
                    >
                      <ObjectEventPane
                        active={active}
                        objectName={objectName}
                        event={event}
                        buffer={buffer}
                        isActivePane={activeEventFileName === fileName}
                        canClose={openFileNames.length > 1}
                        showPaneChrome={showPaneChrome}
                        autoSaveEnabled={autoSaveEnabled}
                        autoSaveIntervalSec={autoSaveIntervalSec}
                        lintRefreshKey={lintRefreshKey}
                        isNewlyAdded={newlyAddedFileName === fileName}
                        objects={objects}
                        sprites={sprites}
                        onActivate={() => onActivatePane(fileName)}
                        onChange={(nextCode) => onChangeCode(fileName, nextCode)}
                        onSave={(silent) => onSaveEvent(fileName, silent)}
                        onFloat={() => onFloatPane(fileName)}
                        onClose={() => onClosePane(fileName)}
                        onError={onError}
                        onDragStartPane={(dragEvent) => onStartPaneDrag(event, dragEvent)}
                        onDragEndPane={onEndEventDrag}
                        registerFlush={registerFlush}
                      />
                    </div>
                  </Fragment>
                );
              })}
            </div>
          </Fragment>
        );
      })}

      {preview && draggingEvent && (
        <div
          className="gm-event-drop-preview"
          data-allowed={preview.allowed ? "true" : "false"}
          style={{
            left: `calc(${preview.previewRect.left}% + 4px)`,
            top: `calc(${preview.previewRect.top}% + 4px)`,
            width: `calc(${preview.previewRect.width}% - 8px)`,
            height: `calc(${preview.previewRect.height}% - 8px)`
          }}
        >
          <span className="gm-event-drop-preview-badge">
            <GmObjectEventIcon eventType={draggingEvent.eventType} size={14} />
            <span className="truncate">{draggingEvent.label}</span>
            <span className="opacity-70">·</span>
            <span className="shrink-0">{preview.placementLabel}</span>
          </span>
        </div>
      )}
    </div>
  );
}
