import { useLayoutEffect, useMemo } from "react";
import { GripVertical, PictureInPicture2, Save, X } from "lucide-react";
import GmObjectEventIcon from "../GmObjectEventIcon";
import { GmGmlEditor } from "../GmGmlEditor";
import { useAutoSaveResource } from "../../utils/useAutoSaveResource";
import { checkGmlAutoSave } from "../../utils/gmlAutoSave";

export type ObjectEventItem = {
  fileName: string;
  label: string;
  category?: string;
  eventType: number;
  eventNum: number;
  collisionObjectName?: string | null;
};

export type ObjectEventBuffer = {
  code: string;
  originalCode: string;
  loading: boolean;
  saving: boolean;
  loaded: boolean;
  error?: string;
  saveError?: string;
};

// A draft can outlive its visible split pane. Keep its pending diagnostics,
// save timer and navigation guard mounted under the object, keyed by file.
type EventSaveProps = {
  active: boolean;
  objectName: string;
  fileName: string;
  buffer: ObjectEventBuffer;
  autoSaveEnabled: boolean;
  autoSaveIntervalSec: number;
  onSave: (fileName: string, silent: boolean) => Promise<boolean>;
  onError: (message: string) => void;
  registerFlush: (fileName: string, flush: ((mode?: "manual") => Promise<boolean>) | null, blocked?: string) => void;
};

export function ObjectEventSave({
  active, objectName, fileName, buffer, autoSaveEnabled, autoSaveIntervalSec, onSave, onError, registerFlush
}: EventSaveProps) {
  const { flush, blocked } = useAutoSaveResource({
    enabled: autoSaveEnabled,
    intervalSec: autoSaveIntervalSec,
    active,
    resourceKey: `${objectName}:${fileName}`,
    isDirty: buffer.loaded && !buffer.loading && buffer.code !== buffer.originalCode,
    revision: buffer.code,
    checkAutoSave: signal => checkGmlAutoSave(`objects/${objectName}/${fileName}`, buffer.code, signal),
    onError,
    save: () => onSave(fileName, true)
  });
  useLayoutEffect(() => {
    registerFlush(fileName, flush, blocked);
    return () => registerFlush(fileName, null);
  }, [fileName, flush, registerFlush, blocked]);
  return null;
}

type ObjectEventPaneProps = {
  objectName: string;
  event: ObjectEventItem;
  buffer: ObjectEventBuffer;
  isActivePane: boolean;
  canClose: boolean;
  showPaneChrome: boolean;
  autoSaveEnabled: boolean;
  lintRefreshKey: number;
  isNewlyAdded: boolean;
  objects: Array<{ name: string; detail: string }>;
  sprites: Array<{ name: string; detail: string }>;
  onActivate: () => void;
  onChange: (nextCode: string) => void;
  onSave: () => Promise<boolean>;
  onFloat: () => void;
  onClose: () => void;
  onDragStartPane: (dragEvent: React.DragEvent<HTMLElement>) => void;
  onDragEndPane: () => void;
};

export default function ObjectEventPane({
  objectName,
  event,
  buffer,
  isActivePane,
  canClose,
  showPaneChrome,
  autoSaveEnabled,
  lintRefreshKey,
  isNewlyAdded,
  objects,
  sprites,
  onActivate,
  onChange,
  onSave,
  onFloat,
  onClose,
  onDragStartPane,
  onDragEndPane
}: ObjectEventPaneProps) {
  const dirty = buffer.loaded && buffer.code !== buffer.originalCode;
  const relativePath = `objects/${objectName}/${event.fileName}`;

  const resources = useMemo(() => ({
    objects,
    scripts: [],
    sprites,
    scriptName: objectName,
    relativePath
  }), [objects, sprites, objectName, relativePath]);

  const objectAiContext = useMemo(() => ({
    objectName,
    eventFileName: event.fileName,
    eventLabel: event.label,
    eventType: event.eventType,
    eventNum: event.eventNum,
    collisionObjectName: event.collisionObjectName || undefined
  }), [objectName, event.fileName, event.label, event.eventType, event.eventNum, event.collisionObjectName]);

  return (
    <div
      data-event-pane-file={event.fileName}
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
          <GmObjectEventIcon eventType={event.eventType} size={13} />
          <span className="truncate text-[11px] font-semibold">{event.label}</span>
          <span className="hidden truncate text-[10px] text-[#8E8E8E] sm:inline">({event.fileName})</span>
          {dirty && (
            <span className="shrink-0 text-[12px] leading-none text-[#E7C36A]" title="저장되지 않은 변경사항">
              *
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {!autoSaveEnabled && dirty && (
              <button
                type="button"
                disabled={buffer.saving}
                onMouseDown={(mouseEvent) => mouseEvent.stopPropagation()}
                onClick={(clickEvent) => {
                  clickEvent.stopPropagation();
                  void onSave();
                }}
                className="grid h-6 w-6 place-items-center rounded-[3px] text-[#C9C9C9] hover:bg-[#355A44] hover:text-[#D9F7E4] disabled:opacity-50"
                title="이 이벤트 저장 (Ctrl+S)"
                aria-label={`${event.label} 저장`}
              >
                <Save size={12} />
              </button>
            )}
            <button
              type="button"
              onMouseDown={(mouseEvent) => mouseEvent.stopPropagation()}
              onClick={(clickEvent) => {
                clickEvent.stopPropagation();
                onFloat();
              }}
              className="grid h-6 w-6 place-items-center rounded-[3px] text-[#A9A9A9] hover:bg-[#35483D] hover:text-[#B9F0CC]"
              title="플로팅 창으로 띄우기"
              aria-label={`${event.label} 플로팅 창으로 띄우기`}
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
                aria-label={`${event.label} 창 닫기`}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </header>
      )}
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {buffer.error && !buffer.loading && !buffer.loaded ? (
          <div className="grid h-full w-full place-items-center p-4 text-center text-[11px] text-[#FF9C9C]">
            {buffer.error}
          </div>
        ) : (
          <GmGmlEditor
            minHeightClassName="min-h-0"
            loading={buffer.loading || !buffer.loaded}
            value={buffer.code}
            fileName={event.fileName}
            relativePath={relativePath}
            scriptName={objectName}
            lintRefreshKey={lintRefreshKey}
            objectAiContext={objectAiContext}
            onChange={onChange}
            onSave={() => { void onSave(); }}
            resources={resources}
          />
        )}
      </div>
    </div>
  );
}
