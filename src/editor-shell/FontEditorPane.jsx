import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DeferredInput } from "../components/DeferredInput";
import { usePaneDocument, usePaneNotice } from "./usePaneDocument";
import { usePaneKeys } from "./usePaneKeys";
import { RefreshCw, Search, Trash2, Type, Upload } from "lucide-react";

const DEFAULT_SYSTEM_FONTS = [
  "Arial",
  "Arial Black",
  "Calibri",
  "Cambria",
  "Consolas",
  "Cascadia Code",
  "Courier New",
  "Georgia",
  "Malgun Gothic",
  "Segoe UI",
  "Tahoma",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana"
];

const RANGE_PRESETS = [
  { label: "ASCII", lower: 32, upper: 127 },
  { label: "숫자", lower: 48, upper: 57 },
  { label: "한글 완성형", lower: 44032, upper: 55203 },
  { label: "한글 자모", lower: 12593, upper: 12643 }
];

function SystemFontPreviewCard({ item, previewText, selected, onSelect }) {
  const cardRef = useRef(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const card = cardRef.current;
    if (!card || typeof IntersectionObserver === "undefined") return;
    // Retain only visible previews. A load finishing after a scroll, close
    // or tab switch must not add a detached preview to document.fonts.
    let face = null;
    let disposed = false;
    const release = () => {
      if (face) document.fonts.delete(face);
      face = null;
    };
    const observer = new IntersectionObserver(entries => {
      if (disposed) return;
      if (!entries.at(-1)?.isIntersecting) {
        release();
        setLoaded(false);
        return;
      }
      if (face) return;
      face = new FontFace(`sys-preview-${item.id}`,
        `url("/local/fonts/system-file/${encodeURIComponent(item.id)}")`);
      face.load().then(result => {
        if (result !== face) return;
        document.fonts.add(result);
        setLoaded(true);
      }).catch(() => {});
    }, { rootMargin: "120px" });
    observer.observe(card);
    return () => {
      disposed = true;
      observer.disconnect();
      release();
    };
  }, [item.id]);

  const fontFamily = loaded ? `"sys-preview-${item.id}", sans-serif` : "sans-serif";
  return (
    <button
      ref={cardRef}
      type="button"
      onClick={onSelect}
      className={`min-h-[112px] rounded-[4px] border p-3 text-left ${selected ? "border-[#36A364] bg-[#303B34]" : "border-[#3E3E3E] bg-[#282828] hover:bg-[#343434]"}`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`grid h-9 w-9 shrink-0 place-items-center rounded-[3px] border text-base ${selected ? "border-[#4B9D67] bg-[#294735] text-[#70D697]" : "border-[#454545] bg-[#303030] text-[#AAAAAA]"}`}
          style={{ fontFamily }}
        >
          Aa
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[11px] font-bold text-[#E5E5E5]" title={item.displayName}>
            {item.displayName}
          </div>
          <div className="mt-1 truncate text-[9px] text-[#999999]" title={item.fileName}>
            {item.fileName}
          </div>
          <div className="mt-1 flex items-center gap-1 text-[9px]">
            <span className={`rounded-[2px] px-1.5 py-0.5 ${item.source === "user" ? "border border-[#547D62] bg-[#294735] text-[#88CEA1]" : "border border-[#555555] bg-[#333333] text-[#AAAAAA]"}`}>
              {item.source === "user" ? "사용자" : "시스템"}
            </span>
            <span className="text-[#777777]">{item.ext.replace(".", "").toUpperCase()} · {item.sizeBytes < 1024 * 1024 ? `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB` : `${(item.sizeBytes / (1024 * 1024)).toFixed(1)} MB`}</span>
          </div>
        </div>
      </div>
      <div
        className="mt-2 overflow-hidden whitespace-nowrap text-[16px] leading-5 text-[#EFEFEF]"
        style={{
          fontFamily,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap"
        }}
        title={previewText}
      >
        {previewText || "가나다 ABC 123"}
      </div>
    </button>
  );
}

function mergeRanges(ranges) {
  const valid = ranges
    .map((range) => ({
      lower: Number(range.lower),
      upper: Number(range.upper)
    }))
    .filter((range) => Number.isInteger(range.lower) && Number.isInteger(range.upper) &&
      range.lower >= 0 && range.upper >= range.lower && range.upper <= 0x10FFFF)
    .sort((a, b) => a.lower - b.lower || a.upper - b.upper);
  const merged = [];
  for (const range of valid) {
    const previous = merged[merged.length - 1];
    if (previous && range.lower <= previous.upper + 1) {
      previous.upper = Math.max(previous.upper, range.upper);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function draftSignature(draft) {
  if (!draft) return "";
  return JSON.stringify({
    fontName: draft.fontName,
    size: draft.size,
    bold: draft.bold,
    italic: draft.italic,
    antiAlias: draft.antiAlias,
    usesSDF: draft.usesSDF,
    sdfSpread: draft.sdfSpread,
    includeTTF: draft.includeTTF,
    sampleText: draft.sampleText,
    ranges: draft.ranges
  });
}

// The top layer keeps the picker above both hosts without losing shell focus.
function SystemFontDialog({ children, onClose }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label="PC 설치 폰트 가져오기"
    className="m-auto rounded bg-transparent p-0 text-[#ddd] backdrop:bg-black/60"
    onCancel={event => { event.preventDefault(); onClose(); }}>{children}</dialog>;
}

export default function FontEditorPane(props) {
  const { resourceName: selectedName, isActive: active, hostMode } = props;
  const { notice, showNotice } = usePaneNotice(props);
  const [detail, setDetail] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [systemModalOpen, setSystemModalOpen] = useState(false);
  const [systemFontItems, setSystemFontItems] = useState([]);
  const [systemFontLoading, setSystemFontLoading] = useState(false);
  const [systemFontSearch, setSystemFontSearch] = useState("");
  const [systemFontPreviewText, setSystemFontPreviewText] = useState("가나다 ABC 123");
  const [systemFontUserFirst, setSystemFontUserFirst] = useState(true);
  const [selectedSystemFontId, setSelectedSystemFontId] = useState("");
  const [importingSystemFont, setImportingSystemFont] = useState(false);
  const [rangeLower, setRangeLower] = useState("32");
  const [rangeUpper, setRangeUpper] = useState("127");
  const [previewBackground, setPreviewBackground] = useState("dark");
  const [previewColor, setPreviewColor] = useState("#DCDCDC");
  const [systemFonts, setSystemFonts] = useState(DEFAULT_SYSTEM_FONTS);
  const fileInputRef = useRef(null);
  const fontListId = useId();
  usePaneKeys(props);
  const { draft, setDraft, setBaseline, autoSaveStatus, saveNow, publish, write, loading: detailLoading, error } =
    usePaneDocument({ ...props, showNotice }, "fonts", draftSignature, data => {
      setDetail(data);
      return {
        fontName: String(data.fontName ?? "Arial"),
        size: Number(data.size ?? 16),
        bold: data.bold === true,
        italic: data.italic === true,
        antiAlias: Number(data.antiAlias ?? data.AntiAlias ?? 1),
        usesSDF: data.usesSDF === true,
        sdfSpread: Number(data.sdfSpread ?? 8),
        includeTTF: data.includeTTF === true,
        sampleText: typeof data.sampleText === "string" ? data.sampleText : "",
        ranges: mergeRanges(Array.isArray(data.ranges) ? data.ranges : [])
      };
    });

  useEffect(() => {
    fetch("/local/system-fonts", { cache: "no-store" })
      .then(async (response) => response.ok ? response.json() : null)
      .then((data) => {
        if (Array.isArray(data?.fonts)) setSystemFonts([...new Set([...DEFAULT_SYSTEM_FONTS, ...data.fonts])]);
      })
      .catch(() => {});
  }, []);

  const uploadFont = async (file) => {
    if (!selectedName || !file) return;
    const ext = file.name.toLocaleLowerCase();
    if (!ext.endsWith(".ttf") && !ext.endsWith(".otf")) {
      showNotice("TTF 또는 OTF 파일만 업로드할 수 있습니다.");
      return;
    }
    if (!await saveNow()) {
      return;
    }
    setUploading(true);
    try {
      const response = await write(`/local/fonts/${encodeURIComponent(selectedName)}/ttf`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-File-Name": file.name
        },
        body: await file.arrayBuffer(),
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "폰트 파일을 업로드하지 못했습니다.");
      setDetail((current) => current ? {
        ...current,
        includeTTF: true,
        TTFName: `fonts/${selectedName}/${data.fileName}`,
        ttfUrl: data.ttfUrl,
        ttfFile: {
          exists: true,
          fileName: data.fileName,
          sizeBytes: data.sizeBytes,
          ext: data.fileName.toLocaleLowerCase().endsWith(".otf") ? ".otf" : ".ttf",
          mimeType: data.mimeType
        }
      } : current);
      setBaseline(draftSignature({ ...draft, includeTTF: true }));
      setDraft((current) => {
        if (!current) return current;
        const next = { ...current, includeTTF: true };
        return next;
      });
      publish();
      showNotice("TTF/OTF 파일을 업로드했습니다.");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "폰트 파일을 업로드하지 못했습니다.");
    } finally {
      setUploading(false);
    }
  };

  const loadSystemFonts = useCallback(async (refresh = false) => {
    setSystemFontLoading(true);
    try {
      const response = await fetch(`/local/fonts/system-list${refresh ? "?refresh=1" : ""}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "시스템 폰트 목록을 불러오지 못했습니다.");
      const items = Array.isArray(data.items) ? data.items : [];
      setSystemFontItems(items);
      setSelectedSystemFontId((current) =>
        items.some((item) => item.id === current) ? current : ""
      );
      if (!items.length) showNotice("스캔된 시스템 폰트가 없습니다.");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "시스템 폰트 목록을 불러오지 못했습니다.");
    } finally {
      setSystemFontLoading(false);
    }
  }, [showNotice]);

  const openSystemFontModal = () => {
    setSystemFontSearch("");
    setSystemFontPreviewText("가나다 ABC 123");
    setSelectedSystemFontId("");
    setSystemModalOpen(true);
    void loadSystemFonts(false);
  };

  const importSystemFont = async () => {
    if (!selectedName || !selectedSystemFontId || importingSystemFont) return;
    if (!await saveNow()) {
      return;
    }
    setImportingSystemFont(true);
    try {
      const response = await write(`/local/fonts/${encodeURIComponent(selectedName)}/import-system`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fontId: selectedSystemFontId }),
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "시스템 폰트를 가져오지 못했습니다.");
      const nextFontName = String(data.fontName || data.font?.fontName || "Arial");
      setBaseline(draftSignature({ ...draft, fontName: nextFontName, includeTTF: true }));
      setDraft((current) => {
        if (!current) return current;
        const next = {
          ...current,
          fontName: nextFontName,
          includeTTF: true
        };
        return next;
      });
      setDetail((current) => current ? {
        ...current,
        fontName: nextFontName,
        includeTTF: true,
        TTFName: `fonts/${selectedName}/${data.fileName}`,
        ttfUrl: data.ttfUrl,
        ttfFile: {
          exists: true,
          fileName: data.fileName,
          sizeBytes: data.sizeBytes,
          ext: data.fileName.toLocaleLowerCase().endsWith(".otf") ? ".otf" : ".ttf",
          mimeType: data.mimeType
        }
      } : current);
      publish();
      setSystemModalOpen(false);
      showNotice(`"${nextFontName}" 폰트를 프로젝트 리소스로 가져왔습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "시스템 폰트를 가져오지 못했습니다.");
    } finally {
      setImportingSystemFont(false);
    }
  };

  const setDraftField = (field, value) => {
    setDraft((current) => {
      if (!current) return current;
      const next = { ...current, [field]: value };
      return next;
    });
  };

  const addPreset = (preset) => {
    setDraft((current) => {
      if (!current) return current;
      const next = {
        ...current,
        ranges: mergeRanges([...(current.ranges || []), { lower: preset.lower, upper: preset.upper }])
      };
      return next;
    });
  };

  const addRange = () => {
    const lower = Number(rangeLower);
    const upper = Number(rangeUpper);
    if (!Number.isInteger(lower) || !Number.isInteger(upper) || lower < 0 || upper < lower || upper > 0x10FFFF) {
      showNotice("유효한 Unicode 범위를 입력하세요.");
      return;
    }
    setDraft((current) => {
      if (!current) return current;
      const next = {
        ...current,
        ranges: mergeRanges([...(current.ranges || []), { lower, upper }])
      };
      return next;
    });
  };

  const removeRange = (index) => {
    setDraft((current) => {
      if (!current) return current;
      const next = {
        ...current,
        ranges: (current.ranges || []).filter((_range, rangeIndex) => rangeIndex !== index)
      };
      return next;
    });
  };

  const filteredSystemFontItems = useMemo(() => {
    const query = systemFontSearch.trim().toLocaleLowerCase();
    const filtered = systemFontItems.filter((item) =>
      !query ||
      item.displayName.toLocaleLowerCase().includes(query) ||
      item.fileName.toLocaleLowerCase().includes(query) ||
      String(item.familyName || "").toLocaleLowerCase().includes(query)
    );
    return [...filtered].sort((a, b) => {
      if (systemFontUserFirst && a.source !== b.source) return a.source === "user" ? -1 : 1;
      return a.displayName.localeCompare(b.displayName, undefined, { numeric: true, sensitivity: "base" })
        || a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: "base" });
    });
  }, [systemFontItems, systemFontSearch, systemFontUserFirst]);

  const previewFontFamily = detail?.ttfUrl
    ? `GMAssistantPreview_${fontListId}`
    : (draft?.fontName || "Arial");
  const previewAntiAlias = Number(draft?.antiAlias ?? 1);
  const previewBackgroundClass = previewBackground === "light"
    ? "bg-[#F2F2F2]"
    : previewBackground === "checker"
      ? "bg-[#BFC0C2]"
      : "bg-[#1D1D1D]";
  const previewStyle = previewBackground === "checker"
    ? {
        color: previewColor,
        backgroundImage: "linear-gradient(45deg,#8E8E8E 25%,transparent 25%),linear-gradient(-45deg,#8E8E8E 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#8E8E8E 75%),linear-gradient(-45deg,transparent 75%,#8E8E8E 75%)",
        backgroundSize: "16px 16px",
        backgroundPosition: "0 0,0 8px,8px -8px,-8px 0"
      }
    : { color: previewColor };

  useEffect(() => {
    if (!detail?.ttfUrl) return;
    const style = document.createElement("style");
    document.head.appendChild(style);
    const ext = String(detail.ttfFile?.ext || "").toLocaleLowerCase();
    style.textContent = `@font-face { font-family: "${previewFontFamily}"; src: url("${detail.ttfUrl}") format("${ext === ".otf" ? "opentype" : "truetype"}"); font-display: swap; }`;
    return () => style.remove();
  }, [detail?.ttfUrl, detail?.ttfFile?.ext, previewFontFamily]);

  return (
    <>
    <section tabIndex={-1} data-host={hostMode} className="resource-pane font-pane flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {notice && <div role="status" className="pane-notice">{notice}</div>}
      {error ? <div role="alert" className="m-auto text-xs text-red-300">{error}</div> : draft ? (
          <>
            <header className="flex h-12 shrink-0 items-center gap-3 border-b border-[#141414] bg-[#292929] px-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-bold text-[#EFEFEF]">{selectedName}</div>
                <div className="mt-0.5 truncate text-[9px] text-[#8E8E8E]">
                  {detailLoading ? "정보 불러오는 중..." : `${draft.fontName} · ${Number(draft.size)} pt${detail?.ttfFile?.exists ? ` · ${detail.ttfFile.fileName}` : ""}`}
                </div>
              </div>
              {autoSaveStatus === "dirty" && (
                <span className="rounded-[2px] border border-[#A67C32] bg-[#4B4027] px-2 py-1 text-[9px] font-bold text-[#F1C66D]">
                  수정됨
                </span>
              )}
              {autoSaveStatus === "saving" && (
                <span className="rounded-[2px] border border-[#4B7188] bg-[#2A4352] px-2 py-1 text-[9px] font-bold text-[#87C8EA]">
                  저장 중...
                </span>
              )}
              {autoSaveStatus === "saved" && (
                <span className="rounded-[2px] border border-[#4B694F] bg-[#2E3B31] px-2 py-1 text-[9px] font-bold text-[#91C69B]">
                  저장됨
                </span>
              )}
              {autoSaveStatus === "error" && (
                <div className="flex items-center gap-2">
                  <span className="rounded-[2px] border border-[#8A5050] bg-[#4B3030] px-2 py-1 text-[9px] font-bold text-[#F0A8A8]">
                    저장 실패
                  </span>
                  <button
                    type="button"
                    onClick={() => void saveNow()}
                    className="secondary-button h-7 min-h-7 shrink-0 px-2 text-[9px]"
                  >
                    재시도
                  </button>
                </div>
              )}
            </header>

            <div className="font-body grid min-h-0 flex-1 grid-rows-[minmax(0,42%)_minmax(0,58%)] overflow-hidden">
              <div className="flex min-h-0 flex-col border-b border-[#141414]">
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[#343434] bg-[#252525] px-3">
                  <span className="text-[10px] font-bold text-[#CFCFCF]">실시간 미리보기</span>
                  <div className="ml-auto flex items-center gap-1 rounded-[3px] border border-[#424242] bg-[#202020] p-0.5">
                    {[
                      ["dark", "다크"],
                      ["light", "라이트"],
                      ["checker", "체커"]
                    ].map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setPreviewBackground(value)}
                        className={`h-7 rounded-[2px] px-2 text-[9px] ${previewBackground === value ? "bg-[#3D3D3D] text-[#EFEFEF]" : "text-[#9E9E9E] hover:text-[#DCDCDC]"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <label className="flex h-8 items-center gap-1.5 rounded-[3px] border border-[#424242] bg-[#303030] px-2 text-[9px] text-[#AFAFAF]">
                    글자색
                    <input
                      type="color"
                      value={previewColor}
                      onChange={(event) => setPreviewColor(event.target.value)}
                      className="h-5 w-7 cursor-pointer border-0 bg-transparent p-0"
                    />
                  </label>
                </div>
                <div className={`relative min-h-0 flex-1 ${previewBackgroundClass}`}>
                  <textarea
                    value={draft.sampleText}
                    onChange={(event) => setDraftField("sampleText", event.target.value)}
                    spellCheck={false}
                    className="h-full w-full resize-none border-0 bg-transparent px-5 py-4 font-normal leading-relaxed outline-none"
                    style={{
                      ...previewStyle,
                      fontFamily: previewFontFamily,
                      fontSize: `${Math.max(6, draft.size)}px`,
                      fontWeight: draft.bold ? 700 : 400,
                      fontStyle: draft.italic ? "italic" : "normal",
                      WebkitFontSmoothing: previewAntiAlias === 0 ? "none" : previewAntiAlias === 2 ? "antialiased" : "subpixel-antialiased",
                      textRendering: previewAntiAlias === 0 ? "optimizeSpeed" : "auto"
                    }}
                  />
                </div>
              </div>

              <div className="min-h-0 overflow-y-auto bg-[#272727] p-3">
                <div className="font-properties grid gap-3">
                  <section>
                    <div className="mb-2 flex items-center gap-2">
                      <span className="text-[10px] font-bold text-[#CFCFCF]">속성</span>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="field-label">
                        글꼴 이름
                        <input
                          list={fontListId}
                          className="field mt-1 h-8 text-[10px]"
                          value={draft.fontName}
                          onChange={(event) => setDraftField("fontName", event.target.value)}
                        />
                        <datalist id={fontListId}>
                          {systemFonts.map((fontName) => <option key={fontName} value={fontName} />)}
                        </datalist>
                      </label>

                      <label className="field-label min-w-0">
                        크기 <span className="text-[#777777]">(pt / px)</span>
                        <div className="font-size-row mt-1">
                          <input
                            type="range"
                            min="6"
                            max="96"
                            step="1"
                            value={Math.min(96, Math.max(6, Number(draft.size)))}
                            onChange={(event) => setDraftField("size", Number(event.target.value))}
                            className="font-size-range"
                          />
                          <DeferredInput
                            numeric
                            min="1"
                            max="1000"
                            step="1"
                            value={draft.size}
                            onCommit={(rawValue) => setDraftField("size", Number(rawValue))}
                            className="field font-size-number text-right text-[10px]"
                          />
                        </div>
                      </label>

                      <label className="field-label">
                        Anti-Aliasing
                        <select
                          className="field mt-1 h-[36px] text-[10px] leading-[1.4]"
                          style={{
                            height: "36px",
                            boxSizing: "border-box",
                            padding: "6px 28px 6px 10px",
                            lineHeight: "1.4"
                          }}
                          value={draft.antiAlias}
                          onChange={(event) => setDraftField("antiAlias", Number(event.target.value))}
                        >
                          <option value="0">0: 끄기</option>
                          <option value="1">1: 켜기</option>
                          <option value="2">2: 높음</option>
                        </select>
                      </label>

                      <div className="field-label flex items-end gap-4 pb-1">
                        <label className="inline-flex items-center gap-2">
                          <input type="checkbox" checked={draft.bold} onChange={(event) => setDraftField("bold", event.target.checked)} />
                          Bold
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input type="checkbox" checked={draft.italic} onChange={(event) => setDraftField("italic", event.target.checked)} />
                          Italic
                        </label>
                      </div>

                      <label className="field-label inline-flex items-center gap-2 self-end pb-1">
                        <input type="checkbox" checked={draft.usesSDF} onChange={(event) => setDraftField("usesSDF", event.target.checked)} />
                        SDF 사용
                      </label>

                      <label className="field-label">
                        SDF Spread
                        <div className="mt-1 flex items-center gap-2">
                          <input
                            type="range"
                            min="0"
                            max="64"
                            step="1"
                            value={draft.sdfSpread}
                            onChange={(event) => setDraftField("sdfSpread", Number(event.target.value))}
                            className="min-w-0 flex-1"
                          />
                          <span className="w-8 text-right font-mono text-[10px] text-[#CFCFCF]">{draft.sdfSpread}</span>
                        </div>
                      </label>

                      <div className="field-label sm:col-span-2">
                        TTF 포함
                        <div className="mt-1 flex items-center gap-2">
                          <label className="inline-flex h-8 items-center gap-2">
                            <input type="checkbox" checked={draft.includeTTF} onChange={(event) => setDraftField("includeTTF", event.target.checked)} />
                            includeTTF
                          </label>
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept=".ttf,.otf"
                            className="hidden"
                            onChange={(event) => {
                              const file = event.target.files?.[0];
                              event.target.value = "";
                              if (file) void uploadFont(file);
                            }}
                          />
                          <button
                            type="button"
                            disabled={uploading}
                            onClick={() => fileInputRef.current?.click()}
                            className="secondary-button h-8 min-h-8 px-2"
                          >
                            <Upload size={12} /> {uploading ? "업로드 중..." : "TTF/OTF 업로드"}
                          </button>
                          <button
                            type="button"
                            onClick={openSystemFontModal}
                            className="secondary-button h-8 min-h-8 px-2"
                          >
                            <Type size={12} /> PC 설치 폰트에서 가져오기
                          </button>
                          {detail?.ttfFile?.exists && (
                            <span className="min-w-0 truncate text-[9px] text-[#9E9E9E]" title={detail.ttfFile.fileName}>
                              {detail.ttfFile.fileName}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </section>

                  <section>
                    <div className="mb-2 flex items-center gap-2">
                      <span className="text-[10px] font-bold text-[#CFCFCF]">문자 범위</span>
                      <span className="ml-auto text-[9px] text-[#777777]">{draft.ranges?.length || 0}개 범위</span>
                    </div>
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {RANGE_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => addPreset(preset)}
                          className="h-7 rounded-[3px] border border-[#454545] bg-[#303030] px-2 text-[9px] text-[#CFCFCF] hover:border-[#56B67B] hover:text-[#A6E3B9]"
                        >
                          {preset.label}
                          {preset.label === "ASCII" && " (32~127)"}
                          {preset.label === "숫자" && " (48~57)"}
                        </button>
                      ))}
                    </div>

                    <div className="mb-2 flex min-w-0 items-center gap-2">
                      <DeferredInput
                        numeric
                        min="0"
                        max="1114111"
                        value={rangeLower}
                        onCommit={(rawValue) => setRangeLower(rawValue)}
                        className="field h-9 min-w-0 flex-1 text-[10px]"
                        placeholder="lower"
                      />
                      <span className="text-[10px] text-[#777777]">~</span>
                      <DeferredInput
                        numeric
                        min="0"
                        max="1114111"
                        value={rangeUpper}
                        onCommit={(rawValue) => setRangeUpper(rawValue)}
                        className="field h-9 min-w-0 flex-1 text-[10px]"
                        placeholder="upper"
                      />
                      <button
                        type="button"
                        onClick={addRange}
                        className="secondary-button h-9 min-h-9 shrink-0 whitespace-nowrap px-[14px] text-[9px]"
                      >
                        + 추가
                      </button>
                    </div>

                    <div className="max-h-[150px] space-y-1 overflow-y-auto rounded-[3px] border border-[#3A3A3A] bg-[#222222] p-1.5">
                      {draft.ranges?.length ? draft.ranges.map((range, index) => (
                        <div key={`${range.lower}-${range.upper}-${index}`} className="flex h-8 items-center gap-2 rounded-[2px] border border-[#3A3A3A] bg-[#2B2B2B] px-2">
                          <span className="min-w-0 flex-1 font-mono text-[10px] text-[#CFCFCF]">
                            {range.lower} ~ {range.upper} <span className="text-[#777777]">({range.upper - range.lower + 1}자)</span>
                          </span>
                          <button
                            type="button"
                            title="범위 삭제"
                            onClick={() => removeRange(index)}
                            className="grid h-6 w-6 place-items-center rounded-[2px] text-[#777777] hover:bg-[#563232] hover:text-[#FF9C9C]"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      )) : (
                        <p className="py-3 text-center text-[9px] text-[#777777]">등록된 문자 범위가 없습니다.</p>
                      )}
                    </div>
                  </section>
                </div>
              </div>
            </div>
          </>
        ) : <p className="m-auto text-xs">불러오는 중…</p>}
    </section>
      {active && systemModalOpen && (
        <SystemFontDialog onClose={() => { if (!importingSystemFont) setSystemModalOpen(false); }}>
          <div className="flex h-[620px] max-h-[82vh] w-[640px] max-w-[92vw] flex-col rounded-[4px] border border-[#505050] bg-[#2B2B2B] shadow-2xl">
            <div className="flex h-12 shrink-0 items-center border-b border-[#171717] px-4">
              <span className="text-[12px] font-bold text-[#E5E5E5]">PC 설치 폰트 가져오기</span>
              <button
                type="button"
                onClick={() => void loadSystemFonts(true)}
                disabled={systemFontLoading}
                className="secondary-button ml-auto h-8 min-h-8 px-2"
              >
                <RefreshCw size={12} className={systemFontLoading ? "animate-spin" : ""} /> 새로고침
              </button>
            </div>
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[#343434] px-4">
              <div className="relative min-w-0 flex-1">
                <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[#777777]" />
                <input
                  autoFocus
                  value={systemFontSearch}
                  onChange={(event) => setSystemFontSearch(event.target.value)}
                  placeholder="폰트명 또는 파일명 검색"
                  className="field h-8 w-full !pl-7 text-[10px]"
                />
              </div>
              <input
                value={systemFontPreviewText}
                onChange={(event) => setSystemFontPreviewText(event.target.value)}
                placeholder="미리보기 문구"
                aria-label="폰트 미리보기 문구"
                className="field h-8 w-[180px] shrink-0 text-[10px]"
              />
              <label className="flex h-8 shrink-0 items-center gap-2 rounded-[3px] border border-[#424242] bg-[#303030] px-2 text-[9px] text-[#CFCFCF]">
                <input
                  type="checkbox"
                  checked={systemFontUserFirst}
                  onChange={(event) => setSystemFontUserFirst(event.target.checked)}
                />
                사용자 설치 폰트 우선
              </label>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {systemFontLoading ? (
                <p className="py-10 text-center text-[10px] text-[#9E9E9E]">시스템 폰트 스캔 중...</p>
              ) : filteredSystemFontItems.length ? (
                <div className="grid grid-cols-2 gap-2">
                  {filteredSystemFontItems.map((item) => (
                    <SystemFontPreviewCard
                      key={item.id}
                      item={item}
                      previewText={systemFontPreviewText}
                      selected={selectedSystemFontId === item.id}
                      onSelect={() => setSelectedSystemFontId(item.id)}
                    />
                  ))}
                </div>
              ) : (
                <p className="py-10 text-center text-[10px] text-[#777777]">
                  {systemFontSearch ? "검색 결과가 없습니다." : "스캔된 폰트가 없습니다."}
                </p>
              )}
            </div>
            <div className="flex h-12 shrink-0 items-center border-t border-[#171717] px-4">
              <span className="text-[9px] text-[#A67C32]">※ 게임 배포 시 선택한 폰트의 라이선스를 확인해 주세요.</span>
              <div className="ml-auto flex items-center gap-2">
                <button type="button" onClick={() => setSystemModalOpen(false)} className="secondary-button h-8 min-h-8 px-3">
                  취소
                </button>
                <button
                  type="button"
                  disabled={!selectedSystemFontId || importingSystemFont}
                  onClick={() => void importSystemFont()}
                  className="secondary-button h-8 min-h-8 px-3 disabled:opacity-50"
                >
                  {importingSystemFont ? "가져오는 중..." : "리소스로 가져오기"}
                </button>
              </div>
            </div>
          </div>
        </SystemFontDialog>
      )}
    </>
  );
}
