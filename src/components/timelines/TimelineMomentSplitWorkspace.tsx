import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent } from "react";
import { FileCode2, GripVertical, PictureInPicture2, X } from "lucide-react";
import { GmGmlEditor } from "../GmGmlEditor";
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
} from "../objects/eventSplitLayout";

export type TimelineMomentEntry = {
  moment: number;
  code: string;
  description?: string;
};

export type DraggingTimelineMoment = {
  timelineName: string;
  moment: number;
  description?: string;
  source: "list" | "pane";
};

type TimelineMomentPaneProps = {
  timelineName: string;
  entry: TimelineMomentEntry;
  isActivePane: boolean;
  isDirty: boolean;
  showPaneChrome: boolean;
  canClose: boolean;
  isNewlyAdded: boolean;
  lintRefreshKey: number;
  warnings: Array<{ line?: number; message: string }>;
  scripts: Array<{ name: string; detail: string }>;
  onActivate: () => void;
  onChangeCode: (moment: number, nextCode: string) => void;
  onSave: () => void;
  onFloat: () => void;
  onClose: () => void;
  onDragStartPane: (dragEvent: ReactDragEvent<HTMLElement>) => void;
  onDragEndPane: () => void;
};

const EMPTY_WARNINGS: Array<{ line?: number; message: string }> = [];

const TimelineMomentPane = memo(function TimelineMomentPane({
  timelineName,
  entry,
  isActivePane,
  isDirty,
  showPaneChrome,
  canClose,
  isNewlyAdded,
  lintRefreshKey,
  warnings,
  scripts,
  onActivate,
  onChangeCode,
  onSave,
  onFloat,
  onClose,
  onDragStartPane,
  onDragEndPane
}: TimelineMomentPaneProps) {
  const relativePath = `timelines/${timelineName}/moment_${entry.moment}.gml`;

  const resources = useMemo(() => ({
    scripts,
    relativePath
  }), [scripts, relativePath]);

  const externalDiagnostics = useMemo(
    () => warnings.map(({ line, message }) => ({ line, column: 1, severity: "warning" as const, message })),
    [warnings]
  );

  const handleChange = useCallback((nextCode: string) => {
    onChangeCode(entry.moment, nextCode);
  }, [entry.moment, onChangeCode]);

  return (
    <div
      data-timeline-pane-moment={String(entry.moment)}
      onMouseDownCapture={onActivate}
      onFocusCapture={onActivate}
      className={`relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#1D1D1D] ${
        showPaneChrome
          ? isActivePane
            ? "ring-1 ring-inset ring-[#36A364]/70"
            : "ring-1 ring-inset ring-[#141414]"
          : ""
      } ${isNewlyAdded ? "gm-event-split-pane-enter" : ""}`}
    >
      {showPaneChrome && (
        <header
          draggable
          onDragStart={onDragStartPane}
          onDragEnd={onDragEndPane}
          title="드래그하여 다른 위치로 분할하거나 바깥으로 끌어 플로팅"
          className={`flex h-8 shrink-0 cursor-grab items-center gap-1.5 border-b px-2 active:cursor-grabbing ${
            isActivePane
              ? "border-[#2D5E41] bg-[#24322A] text-[#EFEFEF]"
              : "border-[#141414] bg-[#262626] text-[#C8C8C8]"
          }`}
        >
          <GripVertical size={12} className="shrink-0 text-[#7E7E7E]" aria-hidden="true" />
          <FileCode2 size={13} className="shrink-0 text-[#C4B58E]" />
          <span className="shrink-0 font-mono text-[11px] font-bold">moment_{entry.moment}.gml</span>
          {entry.description && (
            <span className="truncate text-[10px] text-[#9A9A9A]">{entry.description}</span>
          )}
          {isDirty && (
            <span className="shrink-0 text-[12px] leading-none text-[#E7C36A]" title="저장되지 않은 변경사항">
              *
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <button
              type="button"
              onMouseDown={(mouseEvent) => mouseEvent.stopPropagation()}
              onClick={(clickEvent) => {
                clickEvent.stopPropagation();
                onFloat();
              }}
              className="grid h-6 w-6 place-items-center rounded-[3px] text-[#A9A9A9] hover:bg-[#35483D] hover:text-[#B9F0CC]"
              title="플로팅 창으로 띄우기"
              aria-label={`moment_${entry.moment} 플로팅 창으로 띄우기`}
            >
              <PictureInPicture2 size={12} />
            </button>
            {canClose && (
              <button
                type="button"
                onMouseDown={(mouseEvent) => mouseEvent.stopPropagation()}
                onClick={(clickEvent) => {
                  clickEvent.stopPropagation();
                  onClose();
                }}
                className="grid h-6 w-6 place-items-center rounded-[3px] text-[#A9A9A9] hover:bg-[#4A3030] hover:text-[#FFD0D0]"
                title="분할 창 닫기"
                aria-label={`moment_${entry.moment} 창 닫기`}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </header>
      )}
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <GmGmlEditor
          minHeightClassName="min-h-0"
          value={entry.code}
          fileName={`moment_${entry.moment}.gml`}
          relativePath={relativePath}
          onChange={handleChange}
          onSave={onSave}
          resources={resources}
          lintRefreshKey={lintRefreshKey}
          externalDiagnostics={externalDiagnostics}
        />
      </div>
    </div>
  );
});

type TimelineMomentSplitWorkspaceProps = {
  timelineName: string;
  momentsByKey: Map<string, TimelineMomentEntry>;
  savedCodes: Map<number, string>;
  layout: EventSplitLayout;
  selectedMoment: number | null;
  draggingMoment: DraggingTimelineMoment | null;
  lintRefreshKey: number;
  warningsByMoment: Map<number, Array<{ line?: number; message: string }>>;
  scripts: Array<{ name: string; detail: string }>;
  onActivateMoment: (moment: number) => void;
  onChangeCode: (moment: number, nextCode: string) => void;
  onSave: () => void;
  onFloatMoment: (moment: number) => void;
  onClosePane: (moment: number) => void;
  onLayoutChange: (nextLayout: EventSplitLayout) => void;
  onDropMoment: (moment: number, nextLayout: EventSplitLayout) => void;
  onStartPaneDrag: (entry: TimelineMomentEntry, dragEvent: ReactDragEvent<HTMLElement>) => void;
  onEndMomentDrag: () => void;
};

type ActiveSplitterDrag =
  | { kind: "row"; startY: number; startWeights: number[]; totalHeight: number }
  | { kind: "col"; rowIndex: number; leftColIndex: number; startX: number; startWeights: number[]; totalWidth: number };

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

export default function TimelineMomentSplitWorkspace({
  timelineName,
  momentsByKey,
  savedCodes,
  layout,
  selectedMoment,
  draggingMoment,
  lintRefreshKey,
  warningsByMoment,
  scripts,
  onActivateMoment,
  onChangeCode,
  onSave,
  onFloatMoment,
  onClosePane,
  onLayoutChange,
  onDropMoment,
  onStartPaneDrag,
  onEndMomentDrag
}: TimelineMomentSplitWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const [preview, setPreview] = useState<DropResolution | null>(null);
  const [newlyAddedKey, setNewlyAddedKey] = useState<string | null>(null);
  const [draggingSplitterKey, setDraggingSplitterKey] = useState<string | null>(null);
  const splitterDragRef = useRef<ActiveSplitterDrag | null>(null);
  const prevBodyStyleRef = useRef<{ userSelect: string; cursor: string } | null>(null);
  const newPaneTimerRef = useRef<number | undefined>(undefined);

  const openKeys = flattenLayout(layout);
  const showPaneChrome = openKeys.length > 1;
  const rowWeights = normalizeWeights(layout.rowWeights, layout.rows.length);

  useEffect(() => {
    if (!draggingMoment) setPreview(null);
  }, [draggingMoment]);

  useEffect(() => () => {
    window.clearTimeout(newPaneTimerRef.current);
  }, []);

  const cleanupSplitter = useCallback(() => {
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
        onLayoutChange({
          ...currentLayout,
          rowWeights: resizeRowWeights(
            currentDrag.startWeights,
            currentDrag.totalHeight,
            currentDrag.startY,
            nativeEvent.clientY
          )
        });
      } else {
        const nextCols = resizeColWeights(
          currentDrag.startWeights,
          currentDrag.leftColIndex,
          currentDrag.totalWidth,
          currentDrag.startX,
          nativeEvent.clientX
        );
        onLayoutChange({
          ...currentLayout,
          colWeights: currentLayout.colWeights.map((weights, index) =>
            index === currentDrag.rowIndex ? nextCols : weights
          )
        });
      }
    };

    const handleFinish = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleFinish);
      window.removeEventListener("pointercancel", handleFinish);
      window.removeEventListener("blur", handleFinish);
      cleanupSplitter();
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleFinish);
    window.addEventListener("pointercancel", handleFinish);
    window.addEventListener("blur", handleFinish);
  }, [cleanupSplitter, onLayoutChange]);

  const computeDropResolution = useCallback((clientX: number, clientY: number): DropResolution | null => {
    const container = containerRef.current;
    if (!container || !draggingMoment || draggingMoment.timelineName !== timelineName) return null;
    const containerRect = container.getBoundingClientRect();
    if (containerRect.width <= 0 || containerRect.height <= 0) return null;

    const y = clientY - containerRect.top;
    const edgeBand = Math.min(28, containerRect.height * 0.14);
    const relativeX = Math.max(0, Math.min(1, (clientX - containerRect.left) / containerRect.width));
    const dragKey = String(draggingMoment.moment);

    let target: DropTarget;
    if (layout.rows.length === 0) {
      target = { scope: "workspace", direction: "bottom" };
    } else if (y <= edgeBand) {
      target = { scope: "workspace", direction: "top" };
    } else if (y >= containerRect.height - edgeBand) {
      target = { scope: "workspace", direction: "bottom" };
    } else {
      const paneNodes = Array.from(container.querySelectorAll<HTMLElement>("[data-timeline-pane-moment]"));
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
      const key = matchedNode?.dataset.timelinePaneMoment;
      const pos = key ? findPanePosition(layout, key) : null;
      if (!matchedRect || !pos) {
        target = { scope: "workspace", direction: y < containerRect.height * 0.5 ? "top" : "bottom" };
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

    return resolveEventDrop(layout, dragKey, target);
  }, [draggingMoment, layout, timelineName]);

  const handleDragOver = (dragEvent: ReactDragEvent<HTMLDivElement>) => {
    if (!draggingMoment || draggingMoment.timelineName !== timelineName) return;
    dragEvent.preventDefault();
    const isMove = Boolean(findPanePosition(layout, String(draggingMoment.moment)));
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
    if (!draggingMoment || draggingMoment.timelineName !== timelineName) return;
    dragEvent.preventDefault();
    const resolution = computeDropResolution(dragEvent.clientX, dragEvent.clientY);
    setPreview(null);
    onEndMomentDrag();
    if (!resolution || !resolution.allowed || !resolution.changed) return;
    const key = String(draggingMoment.moment);
    setNewlyAddedKey(key);
    window.clearTimeout(newPaneTimerRef.current);
    newPaneTimerRef.current = window.setTimeout(() => {
      setNewlyAddedKey((current) => (current === key ? null : current));
    }, 240);
    onDropMoment(draggingMoment.moment, resolution.nextLayout);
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
      data-code-drop-zone="timeline-split"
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
                aria-label="상하 모멘트 코드 영역 크기 조절"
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
              ref={(element) => { rowRefs.current[rowIndex] = element; }}
              className="flex min-h-0 min-w-0 overflow-hidden"
              style={{ flex: `${rowWeights[rowIndex]} 1 0%` }}
            >
              {row.map((key, colIndex) => {
                const entry = momentsByKey.get(key);
                if (!entry) return null;
                const splitterKey = `col-${rowIndex}-${colIndex - 1}`;
                const isDirty = savedCodes.get(entry.moment) !== entry.code;
                return (
                  <Fragment key={key}>
                    {colIndex > 0 && (
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label="좌우 모멘트 코드 영역 크기 조절"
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
                      <TimelineMomentPane
                        timelineName={timelineName}
                        entry={entry}
                        isActivePane={selectedMoment === entry.moment}
                        isDirty={isDirty}
                        showPaneChrome={showPaneChrome}
                        canClose={openKeys.length > 1}
                        isNewlyAdded={newlyAddedKey === key}
                        lintRefreshKey={lintRefreshKey}
                        warnings={warningsByMoment.get(entry.moment) ?? EMPTY_WARNINGS}
                        scripts={scripts}
                        onActivate={() => onActivateMoment(entry.moment)}
                        onChangeCode={onChangeCode}
                        onSave={onSave}
                        onFloat={() => onFloatMoment(entry.moment)}
                        onClose={() => onClosePane(entry.moment)}
                        onDragStartPane={(dragEvent) => onStartPaneDrag(entry, dragEvent)}
                        onDragEndPane={onEndMomentDrag}
                      />
                    </div>
                  </Fragment>
                );
              })}
            </div>
          </Fragment>
        );
      })}

      {preview && draggingMoment && (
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
            <FileCode2 size={13} className="shrink-0 text-[#C4B58E]" />
            <span className="font-mono">moment_{draggingMoment.moment}</span>
            <span className="opacity-70">·</span>
            <span className="shrink-0">{preview.placementLabel}</span>
          </span>
        </div>
      )}
    </div>
  );
}
