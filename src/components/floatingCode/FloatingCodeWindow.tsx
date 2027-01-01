import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  Braces,
  Clock3,
  FileCode2,
  Maximize2,
  Minimize2,
  Minus,
  Puzzle,
  Save,
  Square,
  X
} from "lucide-react";
import GmObjectEventIcon from "../GmObjectEventIcon";
import { GmGmlEditor } from "../GmGmlEditor";
import { GmGlslEditor } from "../GmGlslEditor";
import { useCodeEditorSettings } from "../../utils/codeEditorSettings";
import { useAutoSaveResource } from "../../utils/useAutoSaveResource";
import { loadProjectSymbols } from "../../utils/gmlProjectSymbolsStore";
import {
  closeFloatingCodeWindow,
  fitFloatingCodeWindow,
  focusFloatingCodeWindow,
  getFloatingCodeTitle,
  publishFloatingCodeSaved,
  resizeFloatingCodeWindow,
  updateFloatingCodeWindow,
  type FloatingCodeTarget,
  type FloatingCodeWindowState,
  type FloatingWindowRect
} from "./floatingCodeStore";

const WINDOW_RESIZE_HANDLES: Array<[string, string]> = [
  ["n", "inset-x-3 top-0 h-1.5 cursor-ns-resize"],
  ["s", "inset-x-3 bottom-0 h-1.5 cursor-ns-resize"],
  ["w", "inset-y-3 left-0 w-1.5 cursor-ew-resize"],
  ["e", "inset-y-3 right-0 w-1.5 cursor-ew-resize"],
  ["nw", "left-0 top-0 h-3 w-3 cursor-nwse-resize"],
  ["ne", "right-0 top-0 h-3 w-3 cursor-nesw-resize"],
  ["sw", "bottom-0 left-0 h-3 w-3 cursor-nesw-resize"],
  ["se", "bottom-0 right-0 grid h-4 w-4 place-items-center cursor-nwse-resize"]
];

function targetFileInfo(target: FloatingCodeTarget): { fileName: string; relativePath: string; scriptName?: string } {
  switch (target.kind) {
    case "object-event":
      return {
        fileName: target.fileName,
        relativePath: `objects/${target.objectName}/${target.fileName}`,
        scriptName: target.objectName
      };
    case "script":
      return {
        fileName: `${target.scriptName}.gml`,
        relativePath: `scripts/${target.scriptName}/${target.scriptName}.gml`,
        scriptName: target.scriptName
      };
    case "shader":
      return {
        fileName: `${target.shaderName}.${target.stage}`,
        relativePath: `shaders/${target.shaderName}/${target.shaderName}.${target.stage}`
      };
    case "timeline-moment":
      return {
        fileName: `moment_${target.moment}.gml`,
        relativePath: `timelines/${target.timelineName}/moment_${target.moment}.gml`
      };
    case "extension-file":
      return {
        fileName: target.fileName,
        relativePath: `extensions/${target.extensionName}/${target.fileName}`
      };
    case "room-creation":
      return target.roomKind === "room"
        ? {
            fileName: "RoomCreationCode.gml",
            relativePath: `rooms/${target.roomName}/RoomCreationCode.gml`
          }
        : {
            fileName: `InstanceCreationCode_${target.instanceName || ""}.gml`,
            relativePath: `rooms/${target.roomName}/InstanceCreationCode_${target.instanceName || ""}.gml`
          };
  }
}

export function FloatingTargetIcon({ target, size = 14 }: { target: FloatingCodeTarget; size?: number }) {
  switch (target.kind) {
    case "object-event":
      return <GmObjectEventIcon eventType={target.eventType} size={size} />;
    case "script":
      return <FileCode2 size={size} className="shrink-0 text-[#BFC6DF]" />;
    case "shader":
      return <Braces size={size} className="shrink-0 text-[#86D3A6]" />;
    case "timeline-moment":
      return <Clock3 size={size} className="shrink-0 text-[#D7C48B]" />;
    case "extension-file":
      return <Puzzle size={size} className="shrink-0 text-[#B2A2E6]" />;
    case "room-creation":
      return <Square size={size} className="shrink-0 text-[#8EB7E6]" />;
  }
}

function getBadgeTone(kind: FloatingCodeTarget["kind"]): string {
  switch (kind) {
    case "object-event":
      return "border-[#3E7A56] bg-[#213B2D] text-[#9BE3B6]";
    case "script":
      return "border-[#4E5A78] bg-[#262C3B] text-[#C5D2F2]";
    case "shader":
      return "border-[#3C7A68] bg-[#1F3831] text-[#8DE0C4]";
    case "timeline-moment":
      return "border-[#7A683D] bg-[#362E1F] text-[#E8D299]";
    case "extension-file":
      return "border-[#635085] bg-[#2D243C] text-[#D1BEF0]";
    case "room-creation":
      return "border-[#48688C] bg-[#202E3E] text-[#A8CCF2]";
  }
}

type FloatingCodeWindowProps = {
  state: FloatingCodeWindowState;
};

export default function FloatingCodeWindow({ state }: FloatingCodeWindowProps) {
  const { id, target, rect, maximized, zIndex, pulseToken, revision } = state;
  const codeEditorSettings = useCodeEditorSettings();
  const titleInfo = getFloatingCodeTitle(target);
  const fileInfo = targetFileInfo(target);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [code, setCode] = useState("");
  const [originalCode, setOriginalCode] = useState("");
  const [vsh, setVsh] = useState("");
  const [originalVsh, setOriginalVsh] = useState("");
  const [fsh, setFsh] = useState("");
  const [originalFsh, setOriginalFsh] = useState("");
  const [pulsing, setPulsing] = useState(false);
  const [lintRefreshKey, setLintRefreshKey] = useState(0);

  const latestCodeRef = useRef(code);
  const latestVshRef = useRef(vsh);
  const latestFshRef = useRef(fsh);
  const targetRef = useRef(target);
  latestCodeRef.current = code;
  latestVshRef.current = vsh;
  latestFshRef.current = fsh;
  targetRef.current = target;

  const isShader = target.kind === "shader";
  const dirty = !loading && (
    isShader
      ? vsh !== originalVsh || fsh !== originalFsh
      : code !== originalCode
  );

  useEffect(() => {
    updateFloatingCodeWindow(id, { dirty });
  }, [id, dirty]);

  useEffect(() => {
    if (pulseToken <= 1) return;
    setPulsing(true);
    const timer = window.setTimeout(() => setPulsing(false), 320);
    return () => window.clearTimeout(timer);
  }, [pulseToken]);

  const loadSource = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setError("");
    const currentTarget = targetRef.current;
    try {
      if (currentTarget.kind === "object-event") {
        const res = await fetch(
          `/local/objects/${encodeURIComponent(currentTarget.objectName)}/event?fileName=${encodeURIComponent(currentTarget.fileName)}`,
          { cache: "no-store", signal }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "이벤트 코드를 불러오지 못했습니다.");
        if (!signal.aborted) {
          const text = data.code || "";
          setCode(text);
          setOriginalCode(text);
        }
      } else if (currentTarget.kind === "script") {
        const res = await fetch(
          `/local/scripts/detail?name=${encodeURIComponent(currentTarget.scriptName)}`,
          { cache: "no-store", signal }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "스크립트 코드를 불러오지 못했습니다.");
        if (!signal.aborted) {
          const text = data.code || "";
          setCode(text);
          setOriginalCode(text);
        }
      } else if (currentTarget.kind === "shader") {
        const res = await fetch(
          `/local/shaders/detail?name=${encodeURIComponent(currentTarget.shaderName)}`,
          { cache: "no-store", signal }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "셰이더 코드를 불러오지 못했습니다.");
        if (!signal.aborted) {
          const nextVsh = data.vsh || "";
          const nextFsh = data.fsh || "";
          setVsh(nextVsh);
          setOriginalVsh(nextVsh);
          setFsh(nextFsh);
          setOriginalFsh(nextFsh);
        }
      } else if (currentTarget.kind === "timeline-moment") {
        const res = await fetch(
          `/local/timelines/${encodeURIComponent(currentTarget.timelineName)}`,
          { cache: "no-store", signal }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "타임라인 코드를 불러오지 못했습니다.");
        const match = (data.moments || []).find((entry: { moment: number; code?: string }) => Number(entry.moment) === currentTarget.moment);
        if (!match) throw new Error(`모멘트 ${currentTarget.moment}번을 찾을 수 없습니다.`);
        if (!signal.aborted) {
          const text = typeof match.code === "string" ? match.code : "";
          setCode(text);
          setOriginalCode(text);
        }
      } else if (currentTarget.kind === "extension-file") {
        const res = await fetch(
          `/local/extensions/${encodeURIComponent(currentTarget.extensionName)}/files/${encodeURIComponent(currentTarget.fileName)}/content`,
          { cache: "no-store", signal }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "익스텐션 파일 내용을 불러오지 못했습니다.");
        if (!signal.aborted) {
          const text = data.content || "";
          setCode(text);
          setOriginalCode(text);
        }
      } else if (currentTarget.kind === "room-creation") {
        const url = currentTarget.roomKind === "room"
          ? `/local/rooms/${encodeURIComponent(currentTarget.roomName)}/creation-code`
          : `/local/rooms/${encodeURIComponent(currentTarget.roomName)}/instances/${encodeURIComponent(currentTarget.instanceName || "")}/creation-code`;
        const res = await fetch(url, { cache: "no-store", signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Creation Code를 불러오지 못했습니다.");
        if (!signal.aborted) {
          const text = data.code || "";
          setCode(text);
          setOriginalCode(text);
        }
      }
    } catch (err) {
      if (!signal.aborted) {
        setError(err instanceof Error ? err.message : "코드를 불러오지 못했습니다.");
      }
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadSource(controller.signal);
    return () => controller.abort();
  }, [id, revision, loadSource]);

  const saveSource = useCallback(async () => {
    const currentTarget = targetRef.current;
    setSaving(true);
    setSaveError("");
    try {
      if (currentTarget.kind === "object-event") {
        const snapshot = latestCodeRef.current;
        const res = await fetch(`/local/objects/${encodeURIComponent(currentTarget.objectName)}/event/save`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileName: currentTarget.fileName, code: snapshot, expected: originalCode })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "이벤트 코드를 저장하지 못했습니다.");
        setOriginalCode(snapshot);
        setLintRefreshKey((v) => v + 1);
        void loadProjectSymbols("updated");
      } else if (currentTarget.kind === "script") {
        const snapshot = latestCodeRef.current;
        const res = await fetch("/local/scripts/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: currentTarget.scriptName, code: snapshot, expected: originalCode })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "스크립트를 저장하지 못했습니다.");
        setOriginalCode(snapshot);
        setLintRefreshKey((v) => v + 1);
        void loadProjectSymbols("updated");
      } else if (currentTarget.kind === "shader") {
        const snapVsh = latestVshRef.current;
        const snapFsh = latestFshRef.current;
        const res = await fetch("/local/shaders/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: currentTarget.shaderName, vsh: snapVsh, fsh: snapFsh, expectedVsh: originalVsh, expectedFsh: originalFsh })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "셰이더를 저장하지 못했습니다.");
        setOriginalVsh(snapVsh);
        setOriginalFsh(snapFsh);
      } else if (currentTarget.kind === "timeline-moment") {
        const snapshot = latestCodeRef.current;
        const getRes = await fetch(`/local/timelines/${encodeURIComponent(currentTarget.timelineName)}`, { cache: "no-store" });
        const getData = await getRes.json();
        if (!getRes.ok) throw new Error(getData.error || "타임라인을 읽지 못했습니다.");
        const existingMoments = Array.isArray(getData.moments) ? getData.moments : [];
        let found = false;
        const nextMoments = existingMoments.map((entry: { moment: number; code?: string }) => {
          if (Number(entry.moment) === currentTarget.moment) {
            found = true;
            return { moment: Number(entry.moment), code: snapshot };
          }
          return { moment: Number(entry.moment), code: typeof entry.code === "string" ? entry.code : "" };
        });
        if (!found) nextMoments.push({ moment: currentTarget.moment, code: snapshot });
        nextMoments.sort((a: { moment: number }, b: { moment: number }) => a.moment - b.moment);
        const putRes = await fetch(`/local/timelines/${encodeURIComponent(currentTarget.timelineName)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ moments: nextMoments })
        });
        const putData = await putRes.json();
        if (!putRes.ok) throw new Error(putData.error || "타임라인을 저장하지 못했습니다.");
        setOriginalCode(snapshot);
        setLintRefreshKey((v) => v + 1);
      } else if (currentTarget.kind === "extension-file") {
        const snapshot = latestCodeRef.current;
        const res = await fetch(
          `/local/extensions/${encodeURIComponent(currentTarget.extensionName)}/files/${encodeURIComponent(currentTarget.fileName)}/content`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: snapshot })
          }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "익스텐션 파일을 저장하지 못했습니다.");
        setOriginalCode(snapshot);
        setLintRefreshKey((v) => v + 1);
      } else if (currentTarget.kind === "room-creation") {
        const snapshot = latestCodeRef.current;
        const url = currentTarget.roomKind === "room"
          ? `/local/rooms/${encodeURIComponent(currentTarget.roomName)}/creation-code`
          : `/local/rooms/${encodeURIComponent(currentTarget.roomName)}/instances/${encodeURIComponent(currentTarget.instanceName || "")}/creation-code`;
        const res = await fetch(url, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: snapshot, expected: originalCode })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Creation Code를 저장하지 못했습니다.");
        setOriginalCode(snapshot);
        setLintRefreshKey((v) => v + 1);
      }
      publishFloatingCodeSaved(currentTarget, "floating");
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "저장 실패";
      setSaveError(msg);
      throw err;
    } finally {
      setSaving(false);
    }
  }, [originalCode, originalVsh, originalFsh]);

  const revisionKey = isShader ? `${vsh}\0${fsh}` : code;
  const { flush } = useAutoSaveResource({
    enabled: codeEditorSettings.autoSave,
    intervalSec: codeEditorSettings.autoSaveIntervalSec,
    active: true,
    resourceKey: `floating:${id}`,
    isDirty: dirty,
    revision: revisionKey,
    onError: (msg) => setSaveError(msg),
    save: saveSource,
    keepaliveSave: () => {
      const currentTarget = targetRef.current;
      if (currentTarget.kind === "object-event") {
        const payload = JSON.stringify({ fileName: currentTarget.fileName, code: latestCodeRef.current, expected: originalCode });
        navigator.sendBeacon?.(
          `/local/objects/${encodeURIComponent(currentTarget.objectName)}/event/save`,
          new Blob([payload], { type: "application/json" })
        );
      } else if (currentTarget.kind === "script") {
        const payload = JSON.stringify({ name: currentTarget.scriptName, code: latestCodeRef.current, expected: originalCode });
        navigator.sendBeacon?.("/local/scripts/save", new Blob([payload], { type: "application/json" }));
      } else if (currentTarget.kind === "shader") {
        const payload = JSON.stringify({
          name: currentTarget.shaderName,
          vsh: latestVshRef.current,
          fsh: latestFshRef.current, expectedVsh: originalVsh, expectedFsh: originalFsh
        });
        navigator.sendBeacon?.("/local/shaders/save", new Blob([payload], { type: "application/json" }));
      }
    }
  });

  const handleClose = async () => {
    if (dirty && !await flush()) return;
    closeFloatingCodeWindow(id);
  };

  const startDragMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || maximized) return;
    const hit = event.target as HTMLElement | null;
    if (hit?.closest("button")) return;
    event.preventDefault();
    focusFloatingCodeWindow(id);
    const startX = event.clientX;
    const startY = event.clientY;
    const startRect: FloatingWindowRect = { ...rect };
    const previousSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";

    const handleMove = (nativeEvent: PointerEvent) => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const next = fitFloatingCodeWindow(
        {
          ...startRect,
          x: startRect.x + (nativeEvent.clientX - startX),
          y: startRect.y + (nativeEvent.clientY - startY)
        },
        viewport
      );
      updateFloatingCodeWindow(id, { rect: next });
    };
    const handleEnd = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
      window.removeEventListener("blur", handleEnd);
      document.body.style.userSelect = previousSelect;
      document.body.style.cursor = previousCursor;
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);
    window.addEventListener("blur", handleEnd);
  };

  const startResize = (edge: string, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || maximized) return;
    event.preventDefault();
    event.stopPropagation();
    focusFloatingCodeWindow(id);
    const startX = event.clientX;
    const startY = event.clientY;
    const startRect: FloatingWindowRect = { ...rect };
    const previousSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    const handleMove = (nativeEvent: PointerEvent) => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const next = resizeFloatingCodeWindow(
        startRect,
        edge,
        nativeEvent.clientX - startX,
        nativeEvent.clientY - startY,
        viewport
      );
      updateFloatingCodeWindow(id, { rect: next });
    };
    const handleEnd = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
      window.removeEventListener("blur", handleEnd);
      document.body.style.userSelect = previousSelect;
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);
    window.addEventListener("blur", handleEnd);
  };

  const toggleMaximize = () => {
    updateFloatingCodeWindow(id, { maximized: !maximized });
    window.requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize")));
  };

  const windowStyle = maximized
    ? { left: 8, top: 8, width: "calc(100vw - 16px)", height: "calc(100vh - 16px)", zIndex }
    : { left: rect.x, top: rect.y, width: rect.width, height: rect.height, zIndex };

  return (
    <section
      data-floating-code-window={id}
      onPointerDownCapture={() => focusFloatingCodeWindow(id)}
      style={windowStyle}
      className={`gm-floating-code-window fixed flex flex-col overflow-hidden rounded-[6px] border bg-[#232323] shadow-2xl ${
        pulsing ? "border-[#5CD68D] ring-2 ring-[#36A364]/60" : "border-[#4E4E4E]"
      }`}
    >
      <header
        onPointerDown={startDragMove}
        onDoubleClick={toggleMaximize}
        className="flex h-10 shrink-0 cursor-grab select-none items-center gap-2 border-b border-[#141414] bg-[#2B2B2B] px-2.5 active:cursor-grabbing"
      >
        <span className={`shrink-0 rounded-[3px] border px-1.5 py-0.5 text-[9px] font-bold tracking-[0.04em] ${getBadgeTone(target.kind)}`}>
          {titleInfo.badge}
        </span>
        <FloatingTargetIcon target={target} size={14} />
        <div className="flex min-w-0 items-center gap-1.5">
          <h2 className="truncate text-[12px] font-bold text-[#EFEFEF]">{titleInfo.title}</h2>
          {titleInfo.subtitle && !isShader && (
            <span className="hidden truncate text-[10px] text-[#969696] sm:inline">({titleInfo.subtitle})</span>
          )}
          {dirty && (
            <span className="shrink-0 text-[13px] leading-none text-[#E7C36A]" title="저장되지 않은 변경사항">
              *
            </span>
          )}
        </div>

        {isShader && (
          <div className="ml-1 flex shrink-0 items-center rounded-[3px] border border-[#454545] bg-[#1E1E1E] p-0.5">
            {(["fsh", "vsh"] as const).map((stage) => (
              <button
                key={stage}
                type="button"
                onClick={() => updateFloatingCodeWindow(id, { target: { ...target, stage } })}
                className={`h-5 rounded-[2px] px-1.5 text-[9px] font-semibold ${
                  target.stage === stage ? "bg-[#36A364] text-[#0E1E15]" : "text-[#A8A8A8] hover:text-[#EFEFEF]"
                }`}
              >
                .{stage}
              </button>
            ))}
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {saveError && (
            <span className="max-w-[140px] truncate text-[10px] text-[#FF9C9C]" title={saveError}>
              저장 실패
            </span>
          )}
          <button
            type="button"
            disabled={saving || !dirty || loading}
            onClick={() => { void flush(); }}
            className="grid h-7 w-7 place-items-center rounded-[3px] text-[#CFCFCF] hover:bg-[#355A44] hover:text-[#DCF7E6] disabled:opacity-35"
            title="저장 (Ctrl+S)"
            aria-label="저장"
          >
            <Save size={13} />
          </button>
          <button
            type="button"
            onClick={() => updateFloatingCodeWindow(id, { minimized: true })}
            className="grid h-7 w-7 place-items-center rounded-[3px] text-[#BFBFBF] hover:bg-[#3D3D3D] hover:text-white"
            title="최소화"
            aria-label="최소화"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            onClick={toggleMaximize}
            className="grid h-7 w-7 place-items-center rounded-[3px] text-[#BFBFBF] hover:bg-[#3D3D3D] hover:text-white"
            title={maximized ? "이전 크기로 복원" : "최대화"}
            aria-label={maximized ? "복원" : "최대화"}
          >
            {maximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
          <button
            type="button"
            onClick={() => { void handleClose(); }}
            className="grid h-7 w-7 place-items-center rounded-[3px] text-[#BFBFBF] hover:bg-[#7A3030] hover:text-white"
            title="닫기 (변경사항 자동 저장)"
            aria-label="닫기"
          >
            <X size={14} />
          </button>
        </div>
      </header>

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[#1D1D1D]">
        {error ? (
          <div className="grid h-full w-full place-items-center p-4 text-center text-[11px] text-[#FF9C9C]">
            <div>
              <p className="mb-2">{error}</p>
              <button
                type="button"
                onClick={() => {
                  const controller = new AbortController();
                  void loadSource(controller.signal);
                }}
                className="secondary-button !h-7 !min-h-7 !px-3 text-[10px]"
              >
                다시 시도
              </button>
            </div>
          </div>
        ) : isShader ? (
          <GmGlslEditor
            value={target.stage === "fsh" ? fsh : vsh}
            stage={target.stage}
            fileName={target.shaderName}
            onChange={(nextValue) => {
              if (target.stage === "fsh") setFsh(nextValue);
              else setVsh(nextValue);
            }}
            onSave={() => { void flush(); }}
          />
        ) : (
          <GmGmlEditor
            minHeightClassName="min-h-0"
            loading={loading}
            value={code}
            fileName={fileInfo.fileName}
            relativePath={fileInfo.relativePath}
            scriptName={fileInfo.scriptName}
            lintRefreshKey={lintRefreshKey}
            objectAiContext={
              target.kind === "object-event"
                ? {
                    objectName: target.objectName,
                    eventFileName: target.fileName,
                    eventLabel: target.label,
                    eventType: target.eventType,
                    eventNum: target.eventNum,
                    collisionObjectName: target.collisionObjectName || undefined
                  }
                : null
            }
            onChange={setCode}
            onSave={() => { void flush(); }}
          />
        )}
      </div>

      {!maximized && WINDOW_RESIZE_HANDLES.map(([edge, className]) => (
        <div
          key={edge}
          onPointerDown={(event) => startResize(edge, event)}
          className={`absolute z-20 touch-none ${className}`}
          aria-hidden="true"
        >
          {edge === "se" && (
            <span className="h-2.5 w-2.5 border-b-2 border-r-2 border-[#7A7A7A]/70" />
          )}
        </div>
      ))}
    </section>
  );
}
