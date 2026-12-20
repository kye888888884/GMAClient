import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { useStableHandlers } from "../utils/useStableHandlers";
import { memo, useMemo, useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Clock3, Copy, FileCode2, Plus, RefreshCw, Save, Trash2, WandSparkles } from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { GmGmlEditor } from "./GmGmlEditor";
import PanelResizeHandle from "./PanelResizeHandle";
import GmTimelineAiPanel from "./GmTimelineAiPanel";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { useCodeEditorSettings } from "../utils/codeEditorSettings";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { analyzeTimelineOrder, createTimelineSymbolCache } from "../utils/timelineAnalyzer";

const readTimelineFolderContents = (path) => readFolderContents("timeline", path);

function timelineDescription(code) {
  const firstLine = String(code || "").split(/\r?\n/, 1)[0]?.trim() || "";
  if (firstLine.startsWith("/// @description")) return firstLine.slice("/// @description".length).trim();
  if (firstLine.startsWith("///")) return firstLine.slice(3).trim();
  return "";
}

function withTimelineDescription(code, description) {
  const source = String(code || "");
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const firstLine = String(lines[0] || "").trim();
  const nextDescription = String(description || "").trim();
  const hasDescriptionComment = firstLine.startsWith("///");

  if (hasDescriptionComment) {
    if (!nextDescription) {
      return lines.slice(1).join(newline);
    }
    lines[0] = `/// @description ${nextDescription}`;
    return lines.join(newline);
  }

  if (!nextDescription) return source;
  return `/// @description ${nextDescription}${newline}${source}`;
}

function savedCodes(moments) {
  return new Map(moments.map(({ moment, code }) => [moment, code]));
}

function matchesSaved(moments, saved) {
  return moments.length === saved.size && moments.every(({ moment, code }) => saved.get(moment) === code);
}

const emptyWarnings = [];
const TimelineEditor = memo(GmGmlEditor);

const MomentRow = memo(function MomentRow({ moment, selected, numberDraft, description, warnings, actions }) {
  const { selectMoment, setMomentDrafts, setDescriptionDrafts, commitMomentNumber, commitDescription,
    cancelMomentNumberDraft, cancelDescriptionDraft } = actions;
  return (
  <div
    className={`flex min-w-0 items-center gap-1.5 border-b border-[#303030] px-2 py-1.5 text-[11px] ${selected ? "bg-[#385342] text-[#E5F3EA]" : "text-[#CCCCCC] hover:bg-[#343434]"}`}
  >
    <input
      aria-label={`모멘트 ${moment} 번호`}
      type="text"
      inputMode="numeric"
      className="h-7 w-16 shrink-0 rounded-[3px] border border-[#4A4A4A] bg-[#202020] px-1.5 font-mono text-[11px] font-bold text-[#EFEFEF] focus:border-[#7BAE8D] focus:outline-none"
      value={numberDraft}
      onFocus={() => selectMoment(moment)}
      onClick={() => selectMoment(moment)}
      onChange={(event) => setMomentDrafts((current) => ({ ...current, [moment]: event.target.value }))}
      onBlur={(event) => commitMomentNumber(moment, event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancelMomentNumberDraft(moment);
        }
      }}
    />
    {warnings.length > 0 && (
      <span title={warnings.map((warning) => warning.message).join("\n")} className="grid h-6 w-5 shrink-0 place-items-center text-[#E4C86C]" aria-label={`${warnings.length}개 시간순 경고`}>
        <AlertTriangle size={13} />
      </span>
    )}
    <input
      aria-label={`모멘트 ${moment} 설명`}
      type="text"
      className="h-7 min-w-0 flex-1 rounded-[3px] border border-[#4A4A4A] bg-[#202020] px-1.5 text-[11px] text-[#EFEFEF] placeholder:text-[#777777] focus:border-[#7BAE8D] focus:outline-none"
      placeholder="설명 없음"
      value={description}
      onFocus={() => selectMoment(moment)}
      onClick={() => selectMoment(moment)}
      onChange={(event) => setDescriptionDrafts((current) => ({ ...current, [moment]: event.target.value }))}
      onBlur={(event) => commitDescription(moment, event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancelDescriptionDraft(moment);
        }
      }}
    />
  </div>
  );
});

// Rows display numbers, descriptions and warnings. Code is read from the
// current snapshot by the handlers, never from a memoized row.
const MomentList = memo(function MomentList({ moments, selectedMoment, actions, momentDrafts, descriptionDrafts, warningsByMoment }) {
  return moments.map(({ moment, description }) => (
    <MomentRow key={moment} moment={moment} selected={selectedMoment === moment} actions={actions}
      numberDraft={momentDrafts[moment] ?? String(moment)}
      description={descriptionDrafts[moment] ?? description ?? ""}
      warnings={warningsByMoment.get(moment) ?? emptyWarnings}/>
  ));
}, (a, b) => a.selectedMoment === b.selectedMoment && a.actions === b.actions &&
  a.momentDrafts === b.momentDrafts && a.descriptionDrafts === b.descriptionDrafts &&
  a.warningsByMoment === b.warningsByMoment && a.moments.length === b.moments.length &&
  a.moments.every((entry, i) => entry.moment === b.moments[i].moment && entry.description === b.moments[i].description));

const renderItemIcon = () => <Clock3 size={16} aria-hidden="true" className="shrink-0 text-[#C4B58E]" />;
const renderItemMeta = (item) => <span className="rounded-[2px] border border-[#555] px-1 text-[9px] text-[#AAA]">{item.momentCount ?? 0}</span>;

export default function TimelinesTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [detailLoading, setDetailLoading] = useState(false);
  const [moments, setMoments] = useState([]);
  const [selectedMoment, setSelectedMoment] = useState(null);
  const [code, setCode] = useState("");
  const [addMoment, setAddMoment] = useState("0");
  const [momentDrafts, setMomentDrafts] = useState({});
  const [descriptionDrafts, setDescriptionDrafts] = useState({});
  const [saving, setSaving] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [lintRefreshKey, setLintRefreshKey] = useState(0);
  const [orderWarnings, setOrderWarnings] = useState([]);
  const [aiPanelWidth, setAiPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_timeline_ai_panel_width"));
      return Number.isFinite(saved) ? Math.min(560, Math.max(260, saved)) : 380;
    } catch {
      return 380;
    }
  });
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [inspectorWidth, setInspectorWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_timeline_inspector_width"));
      return Number.isFinite(saved) ? Math.min(360, Math.max(240, saved)) : 270;
    } catch {
      return 270;
    }
  });
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_timeline_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });
  const explorerRef = useRef(null);
  const layoutRef = useRef(null);
  const codeEditorRef = useRef(null);
  const requestRef = useRef(null);
  const noticeTimer = useRef(null);
  const selectedNameRef = useRef("");
  const momentsRef = useRef([]);
  const savedCodesRef = useRef(new Map());
  const savingRef = useRef(false);
  const timelineSymbolCacheRef = useRef(createTimelineSymbolCache());
  const codeEditorSettings = useCodeEditorSettings();
  const selected = items.find((item) => item.name === selectedName);

  selectedNameRef.current = selectedName;
  momentsRef.current = moments;
  const dirty = !matchesSaved(moments, savedCodesRef.current);

  useEffect(() => {
    if (!active || !selectedName || detailLoading) return;
    // Finish before the editor's 300ms lint debounce. Do not force a new
    // parser request on every keystroke.
    const timer = window.setTimeout(() => {
      const warnings = analyzeTimelineOrder(moments, timelineSymbolCacheRef.current);
      setOrderWarnings(previous => previous.length === warnings.length && warnings.every((w, i) =>
        w.moment === previous[i].moment && w.line === previous[i].line && w.message === previous[i].message
      ) ? previous : warnings);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [active, selectedName, detailLoading, moments]);

  const warningsByMoment = useMemo(() => {
    const grouped = new Map();
    for (const warning of orderWarnings) {
      if (!grouped.has(warning.moment)) grouped.set(warning.moment, []);
      grouped.get(warning.moment).push(warning);
    }
    return grouped;
  }, [orderWarnings]);

  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const reload = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/timelines", undefined, request.signal);
      if (request === requestRef.current) {
        setItems(resourceItems(data.items));
        setFolders(data.folders || data.virtualFolders || []);
        setSelectedName((current) => data.items?.some((item) => item.name === current) ? current : "");
      }
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) {
      reload();
      void loadProjectSymbols();
    }
  }, [active, reload]);

  const agentRevision = useAgentResource("timelines", selectedName, reload,
    () => dirty || saving, showNotice);

  useEffect(() => () => {
    requestRef.current?.abort();
    requestRef.current = null;
    window.clearTimeout(noticeTimer.current);
  }, []);

  useEffect(() => {
    if (!selectedName) {
      setMoments([]);
      setSelectedMoment(null);
      setCode("");
      setMomentDrafts({});
      setDescriptionDrafts({});
      timelineSymbolCacheRef.current = createTimelineSymbolCache();
      savedCodesRef.current = savedCodes([]);
      return;
    }
    const controller = new AbortController();
    setOrderWarnings([]);
    setDetailLoading(true);
    setSelectedMoment(null);
    setCode("");
    setMomentDrafts({});
    setDescriptionDrafts({});
    fetch(`/local/timelines/${encodeURIComponent(selectedName)}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "타임라인 상세 정보를 불러오지 못했습니다.");
        if (!controller.signal.aborted) {
          const nextMoments = (data.moments || []).map((entry) => ({
            moment: Number(entry.moment),
            code: typeof entry.code === "string" ? entry.code : "",
            description: typeof entry.description === "string" ? entry.description : timelineDescription(entry.code)
          }));
          timelineSymbolCacheRef.current = createTimelineSymbolCache();
          setMoments(nextMoments);
          momentsRef.current = nextMoments;
          setMomentDrafts(Object.fromEntries(nextMoments.map((entry) => [entry.moment, String(entry.moment)])));
          setDescriptionDrafts(Object.fromEntries(nextMoments.map((entry) => [entry.moment, entry.description])));
          savedCodesRef.current = savedCodes(nextMoments);
          if (nextMoments.length) {
            setSelectedMoment(nextMoments[0].moment);
            setCode(nextMoments[0].code);
            setAddMoment(String((nextMoments[nextMoments.length - 1]?.moment ?? -1) + 1));
          } else {
            setSelectedMoment(null);
            setCode("");
            setAddMoment("0");
          }
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setMoments([]);
          momentsRef.current = [];
          setSelectedMoment(null);
          setCode("");
          showNotice(error.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => { controller.abort(); };
  }, [selectedName, showNotice, agentRevision]);

  const saveMoments = useCallback(async ({ silent = true } = {}) => {
    const name = selectedNameRef.current;
    if (!name || savingRef.current) return;
    const snapshot = momentsRef.current.map((entry) => ({ moment: entry.moment, code: entry.code }));
    if (matchesSaved(snapshot, savedCodesRef.current)) {
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const response = await fetch(`/local/timelines/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ moments: snapshot })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "타임라인 모멘트를 저장하지 못했습니다.");
      savedCodesRef.current = savedCodes(snapshot);
      if (!silent) showNotice(`"${name}" 타임라인을 저장했습니다.`);
    } catch (error) {
      if (!silent) showNotice(error.message);
      throw error;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [showNotice]);

  const { flush: flushMoments, status: timelineStatus } = useAutoSaveResource({
    resourceKey: selectedName, revision: moments, active, isDirty: dirty && !detailLoading,
    enabled: codeEditorSettings.autoSave, intervalSec: codeEditorSettings.autoSaveIntervalSec,
    save: saveMoments, onError: showNotice
  });

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (!dirty || !selectedNameRef.current) return;
      const payload = JSON.stringify({ moments: momentsRef.current.map((entry) => ({ moment: entry.moment, code: entry.code })) });
      void fetch(`/local/timelines/${encodeURIComponent(selectedNameRef.current)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true
      }).catch(() => {});
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [dirty]);

  const switchTimeline = async (name) => {
    if (name === selectedName) return true;
    setSelectedName(name);
    return true;
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_timeline_explorer_width", String(width)); } catch {}
  };

  const changeInspectorWidth = (width) => {
    setInspectorWidth(width);
    try { localStorage.setItem("gm_timeline_inspector_width", String(width)); } catch {}
  };

  const changeAiPanelWidth = (width) => {
    setAiPanelWidth(width);
    try { localStorage.setItem("gm_timeline_ai_panel_width", String(width)); } catch {}
  };

  const nameError = create ? resourceNameError(create.name, items, "타임라인") : "";

  const createTimeline = async (event) => {
    event.preventDefault();
    if (creating || !create?.name || nameError) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/timelines", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      setSelectedName(data.timeline.name);
      explorerRef.current?.expandFolderPath(create.folderPath);
      void loadProjectSymbols(true);
      showNotice(`"${data.timeline.name}" 타임라인을 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateTimeline = async (item, newName) => {
    const data = await explorerRequest("/local/timelines/duplicate", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.timeline.name);
    void loadProjectSymbols(true);
    showNotice(`"${data.timeline.name}" 타임라인을 복제했습니다.`);
  };

  const renameTimeline = async (item, newName) => {
    const data = await explorerRequest("/local/timelines/rename", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.timeline.name);
    void loadProjectSymbols(true);
    showNotice(`"${item.name}"을(를) "${data.timeline.name}"으로 이름 변경했습니다.`);
  };

  const deleteTimeline = async (item) => {
    const response = await fetch(`/local/timelines/${encodeURIComponent(item.name)}`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "타임라인을 삭제하지 못했습니다.");
    await reload();
    if (selectedName === item.name) setSelectedName("");
    void loadProjectSymbols(true);
    showNotice(`"${item.name}" 타임라인을 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("timeline", path, deleteContents);
    await reload();
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) await reload();
    return result;
  };

  const selectMoment = (moment) => {
    if (moment === selectedMoment) return;
    const next = moments.find((entry) => entry.moment === moment);
    if (!next) return;
    setSelectedMoment(moment);
    setCode(next.code);
  };

  const updateMomentCode = (nextCode) => {
    const index = moments.findIndex(entry => entry.moment === selectedMoment);
    if (index < 0 || moments[index].code === nextCode) return;
    const description = timelineDescription(nextCode);
    const next = moments.slice();
    next[index] = { ...moments[index], code: nextCode, description };
    momentsRef.current = next;
    setCode(nextCode);
    setMoments(next);
    if (description !== moments[index].description) {
      setDescriptionDrafts(current => ({ ...current, [selectedMoment]: description }));
    }
  };

  const addMomentHandler = () => {
    const number = Number(addMoment);
    if (!Number.isInteger(number) || number < 0) {
      showNotice("모멘트 번호는 0 이상의 정수여야 합니다.");
      return;
    }
    if (moments.some((entry) => entry.moment === number)) {
      showNotice(`모멘트 ${number}번이 이미 존재합니다.`);
      return;
    }
    const next = [...moments, { moment: number, code: "", description: "" }]
      .sort((a, b) => a.moment - b.moment);
    momentsRef.current = next;
    setMoments(next);
    setSelectedMoment(number);
    setCode("");
    setAddMoment(String(number + 1));
  };

  const removeSelectedMoment = () => {
    if (selectedMoment === null) return;
    const next = moments.filter((entry) => entry.moment !== selectedMoment)
      .sort((a, b) => a.moment - b.moment);
    momentsRef.current = next;
    setMoments(next);
    setMomentDrafts((current) => {
      const nextDrafts = { ...current };
      delete nextDrafts[selectedMoment];
      return nextDrafts;
    });
    setDescriptionDrafts((current) => {
      const nextDrafts = { ...current };
      delete nextDrafts[selectedMoment];
      return nextDrafts;
    });
    const fallback = next.length ? next[0].moment : null;
    setSelectedMoment(fallback);
    setCode(fallback === null ? "" : (next.find((entry) => entry.moment === fallback)?.code ?? ""));
  };

  const commitMomentNumber = (entry, rawDraft) => {
    const raw = String(rawDraft ?? "").trim();
    const number = raw === "" ? Number.NaN : Number(raw);
    if (!Number.isInteger(number) || number < 0) {
      setMomentDrafts((current) => ({ ...current, [entry.moment]: String(entry.moment) }));
      showNotice("모멘트 번호는 0 이상의 정수여야 합니다.");
      return;
    }
    if (moments.some((moment) => moment.moment === number && moment.moment !== entry.moment)) {
      setMomentDrafts((current) => ({ ...current, [entry.moment]: String(entry.moment) }));
      showNotice(`모멘트 ${number}번이 이미 존재합니다.`);
      return;
    }
    if (number === entry.moment) {
      setMomentDrafts((current) => ({ ...current, [entry.moment]: String(entry.moment) }));
      return;
    }
    const next = moments
      .map((moment) => moment.moment === entry.moment ? { ...moment, moment: number } : moment)
      .sort((a, b) => a.moment - b.moment);
    momentsRef.current = next;
    setMoments(next);
    setSelectedMoment((current) => current === entry.moment ? number : current);
    setMomentDrafts((current) => {
      const nextDrafts = { ...current };
      delete nextDrafts[entry.moment];
      nextDrafts[number] = String(number);
      return nextDrafts;
    });
    setDescriptionDrafts((current) => {
      const nextDrafts = { ...current };
      if (Object.prototype.hasOwnProperty.call(nextDrafts, entry.moment)) {
        nextDrafts[number] = nextDrafts[entry.moment];
        delete nextDrafts[entry.moment];
      }
      return nextDrafts;
    });
  };

  const cancelMomentNumberDraft = (entry) => {
    setMomentDrafts((current) => ({ ...current, [entry.moment]: String(entry.moment) }));
  };

  const commitDescription = (entry, rawDraft) => {
    const nextDescription = String(rawDraft ?? "").trim();
    const currentDescription = timelineDescription(entry.code);
    if (nextDescription === currentDescription) {
      setDescriptionDrafts((current) => ({ ...current, [entry.moment]: nextDescription }));
      return;
    }
    const nextCode = withTimelineDescription(entry.code, nextDescription);
    const next = moments.map((moment) => moment.moment === entry.moment
      ? { ...moment, code: nextCode, description: nextDescription }
      : moment);
    momentsRef.current = next;
    setMoments(next);
    setDescriptionDrafts((current) => ({ ...current, [entry.moment]: nextDescription }));
    if (selectedMoment === entry.moment) setCode(nextCode);
  };

  const cancelDescriptionDraft = (entry) => {
    setDescriptionDrafts((current) => ({
      ...current,
      [entry.moment]: timelineDescription(entry.code)
    }));
  };

  const duplicateSelectedMoment = () => {
    if (selectedMoment === null) return;
    const source = moments.find((entry) => entry.moment === selectedMoment);
    if (!source) return;
    const defaultNumber = moments.reduce((max, entry) => Math.max(max, entry.moment), -1) + 1;
    const answer = window.prompt("복제할 새 모멘트 스텝 번호", String(defaultNumber));
    if (answer === null) return;
    const number = Number(answer);
    if (!Number.isInteger(number) || number < 0) {
      showNotice("모멘트 번호는 0 이상의 정수여야 합니다.");
      return;
    }
    if (moments.some((entry) => entry.moment === number)) {
      showNotice(`모멘트 ${number}번이 이미 존재합니다.`);
      return;
    }
    const next = [...moments, { ...source, moment: number }]
      .sort((a, b) => a.moment - b.moment);
    momentsRef.current = next;
    setMoments(next);
    setSelectedMoment(number);
    setCode(source.code);
    setMomentDrafts((current) => ({ ...current, [number]: String(number) }));
    setDescriptionDrafts((current) => ({ ...current, [number]: timelineDescription(source.code) }));
  };

  const reloadTimelineAfterAi = async (preferredMoment = selectedMoment) => {
    const name = selectedNameRef.current;
    if (!name) return;
    try {
      const response = await fetch(`/local/timelines/${encodeURIComponent(name)}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "타임라인을 다시 불러오지 못했습니다.");
      const nextMoments = (data.moments || []).map((entry) => ({
        moment: Number(entry.moment),
        code: typeof entry.code === "string" ? entry.code : "",
        description: typeof entry.description === "string" ? entry.description : timelineDescription(entry.code)
      }));
      timelineSymbolCacheRef.current = createTimelineSymbolCache();
      momentsRef.current = nextMoments;
      setMoments(nextMoments);
      setMomentDrafts(Object.fromEntries(nextMoments.map((entry) => [entry.moment, String(entry.moment)])));
      setDescriptionDrafts(Object.fromEntries(nextMoments.map((entry) => [entry.moment, entry.description])));
      savedCodesRef.current = savedCodes(nextMoments);
      const matched = nextMoments.find((entry) => entry.moment === preferredMoment);
      const fallback = matched || nextMoments[0] || null;
      setSelectedMoment(fallback?.moment ?? null);
      setCode(fallback?.code || "");
      setLintRefreshKey((current) => current + 1);
      await reload();
      void loadProjectSymbols(true);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    }
  };

  const syncAppliedTimelineAi = (_data, appliedChanges) => {
    const firstChange = appliedChanges.find((change) => change.action === "create" || change.action === "update")
      || appliedChanges.find((change) => change.action === "move")
      || appliedChanges.find((change) => change.action === "delete");
    const preferred = firstChange?.action === "move"
      ? firstChange.newMoment ?? selectedMoment
      : firstChange?.moment ?? selectedMoment;
    void reloadTimelineAfterAi(preferred);
  };

  const syncRolledBackTimelineAi = () => {
    void reloadTimelineAfterAi(selectedMoment);
  };

  const withMoment = fn => (number, value) => {
    const entry = momentsRef.current.find(item => item.moment === number);
    if (entry) fn(entry, value);
  };
  const actions = useStableHandlers({
    selectMoment, setMomentDrafts, setDescriptionDrafts, updateMomentCode,
    save: () => { void flushMoments(); },
    commitMomentNumber: withMoment(commitMomentNumber),
    cancelMomentNumberDraft: withMoment(cancelMomentNumberDraft),
    commitDescription: withMoment(commitDescription),
    cancelDescriptionDraft: withMoment(cancelDescriptionDraft)
  });
  const externalDiagnostics = useMemo(() => (warningsByMoment.get(selectedMoment) ?? emptyWarnings)
    .map(({ line, message }) => ({ line, column: 1, severity: "warning", message })), [warningsByMoment, selectedMoment]);
  const resourceCompletions = useMemo(() => ({
    scripts: items.map((item) => ({ name: item.name, detail: "timeline" })),
    relativePath: selectedName && selectedMoment !== null
      ? `timelines/${selectedName}/moment_${selectedMoment}.gml`
      : undefined
  }), [items, selectedName, selectedMoment]);

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm_timeline_explorer"
        resourceType="timeline"
        resourceLabel="타임라인"
        createActionLabel="새 타임라인"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => { void switchTimeline(item.name); }}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateTimeline}
        onRename={renameTimeline}
        onDelete={deleteTimeline}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readTimelineFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 타임라인이 없습니다. '+ 새 타임라인'으로 만들거나 '모든 폴더 보기'를 켜보세요."}
        loading={loading}
        toolbar={<button type="button" onClick={reload} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        listFooter={loading && <p role="status" className="p-3 text-center text-xs text-[#9E9E9E]">타임라인 불러오는 중...</p>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelLabel="타임라인 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        <div ref={layoutRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <section className="flex shrink-0 flex-col overflow-hidden border-l border-[#141414] bg-[#242424]" style={{ width: inspectorWidth }}>
            <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
              <Clock3 size={16} className="shrink-0 text-[#C4B58E]" />
              <div className="min-w-0">
                <h2 className="truncate text-[13px] font-bold text-[#EFEFEF]">{selectedName || "타임라인"}</h2>
                <p className="truncate text-[10px] text-[#9E9E9E]">{selected?.folderPath || "(루트)"}</p>
              </div>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {detailLoading ? (
                <div className="grid h-32 place-items-center text-[11px] text-[#9E9E9E]">타임라인 불러오는 중...</div>
              ) : selectedName ? (
                <>
                  <div className="flex min-w-0 items-center gap-1.5 border-b border-[#343434] bg-[#2B2B2B] px-2 py-1.5 text-[10px] font-bold text-[#BEBEBE]">
                    <span className="w-16 shrink-0">Moment</span>
                    <span className="min-w-0 flex-1">Description</span>
                  </div>
                  <MomentList moments={moments} selectedMoment={selectedMoment} actions={actions}
                    momentDrafts={momentDrafts} descriptionDrafts={descriptionDrafts} warningsByMoment={warningsByMoment}/>
                  {!moments.length && <div className="p-4 text-center text-[11px] text-[#9E9E9E]">모멘트가 없습니다.</div>}
                </>
              ) : (
                <div className="p-4 text-center text-[11px] text-[#9E9E9E]">타임라인을 선택하세요.</div>
              )}
            </div>
            {selectedName && (
              <div className="flex h-[80px] min-w-0 shrink-0 flex-col gap-1.5 overflow-hidden whitespace-nowrap border-t border-[#343434] bg-[#292929] px-2 py-1.5">
                <input
                  aria-label="모멘트 번호"
                  type="text"
                  inputMode="numeric"
                  className="field h-7 w-full min-w-0 shrink-0 px-1.5 text-[11px]"
                  value={addMoment}
                  onChange={(event) => setAddMoment(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addMomentHandler();
                    }
                  }}
                />
                <div className="flex min-w-0 flex-1 gap-1.5 overflow-hidden">
                  <button type="button" onClick={addMomentHandler} className="secondary-button h-8 !min-h-8 min-w-0 flex-1 whitespace-nowrap !px-1 text-[10px]"><Plus size={12} /> Add</button>
                  <button type="button" onClick={removeSelectedMoment} disabled={selectedMoment === null} className="secondary-button h-8 !min-h-8 min-w-0 flex-1 whitespace-nowrap !px-1 text-[10px]"><Trash2 size={12} /> Remove</button>
                  <button type="button" onClick={duplicateSelectedMoment} disabled={selectedMoment === null} className="secondary-button h-8 !min-h-8 min-w-0 flex-1 whitespace-nowrap !px-1 text-[10px]"><Copy size={12} /> 복제</button>
                </div>
              </div>
            )}
          </section>
          <PanelResizeHandle
            width={inspectorWidth}
            defaultWidth={270}
            minWidth={240}
            maxWidth={360}
            direction="left"
            label="타임라인 모멘트 인스펙터 너비 조절"
            onWidthChange={changeInspectorWidth}
            onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
          />
          <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-l border-[#141414] bg-[#202020]">
            {selectedName && selectedMoment !== null ? (
              <>
                <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
                  <FileCode2 size={16} className="shrink-0 text-[#BFC6DF]" />
                  <div className="min-w-0">
                    <h2 className="truncate text-[13px] font-bold text-[#EFEFEF]">moment_{selectedMoment}.gml</h2>
                    <p className="text-[10px] text-[#9E9E9E]">
                      {timelineStatus === "error" ? "저장 실패" : saving ? "저장 중..." : dirty ? "수정됨" : "저장됨"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { void flushMoments(); }}
                    disabled={saving || !dirty}
                    className="primary-button ml-auto !h-8 !min-h-8 !px-3 text-[10px]"
                    title="Ctrl+S"
                  >
                    <Save size={13} /> {saving ? "저장 중" : "저장 (Ctrl+S)"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiPanelOpen((open) => !open)}
                    aria-pressed={aiPanelOpen}
                    className={`h-8 shrink-0 rounded-[3px] border px-2.5 text-[10px] ${aiPanelOpen ? "border-[#36A364] bg-[#244D39] text-[#A6E3B9]" : "border-[#454545] bg-[#303030] text-[#CFCFCF] hover:border-[#56B67B] hover:text-[#A6E3B9]"}`}
                  >
                    <WandSparkles size={12} className="mr-1 inline" /> AI
                  </button>
                </header>
                <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
                  <div className="flex min-w-0 flex-1" style={{ minWidth: aiPanelOpen ? 400 : undefined }}>
                    <TimelineEditor
                      ref={codeEditorRef}
                      value={code}
                      fileName={`moment_${selectedMoment}.gml`}
                      relativePath={`timelines/${selectedName}/moment_${selectedMoment}.gml`}
                      onChange={actions.updateMomentCode}
                      onSave={actions.save}
                      resources={resourceCompletions}
                      lintRefreshKey={lintRefreshKey}
                      externalDiagnostics={externalDiagnostics}
                    />
                  </div>
                  {aiPanelOpen && (
                    <PanelResizeHandle
                      width={aiPanelWidth}
                      defaultWidth={380}
                      minWidth={260}
                      maxWidth={() => {
                        const available = (layoutRef.current?.clientWidth ?? 0) - 240 - 400 - 6;
                        return Math.min(560, Math.max(260, available));
                      }}
                      direction="right"
                      label="타임라인 AI 에이전트 패널 너비 조절"
                      onWidthChange={changeAiPanelWidth}
                      onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
                    />
                  )}
                  {aiPanelOpen && (
                    <GmTimelineAiPanel
                      open={aiPanelOpen}
                      onClose={() => setAiPanelOpen(false)}
                      timelineName={selectedName}
                      moments={moments}
                      activeMoment={selectedMoment}
                      width={aiPanelWidth}
                      onApplied={syncAppliedTimelineAi}
                      onRolledBack={syncRolledBackTimelineAi}
                      showNotice={showNotice}
                    />
                  )}
                </div>
              </>
            ) : (
              <div className="grid h-full place-items-center p-8 text-center">
                <div className="max-w-[420px] text-[12px] leading-6 text-[#9E9E9E]">
                  좌측에서 모멘트를 추가(Add)하거나 선택하세요.
                </div>
              </div>
            )}
          </section>
        </div>
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog
          title="새 타임라인"
          action="생성"
          busy={creating}
          disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)}
          onSubmit={createTimeline}
        >
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">타임라인 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="timeline_" value={create.name}
                onChange={(event) => setCreate({ ...create, name: event.target.value })} />
              {nameError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{nameError}</div>}
            </label>
            <label className="block">
              <span className="field-label mb-1.5">폴더</span>
              <select className="field h-9" value={create.folderPath} onChange={(event) => setCreate({ ...create, folderPath: event.target.value })}>
                {create.options.map((path) => <option key={path} value={path}>{path || "(루트)"}</option>)}
              </select>
            </label>
          </div>
        </ResourceExplorerDialog>
      )}

      {notice && <div role="status" className="fixed bottom-4 right-4 z-[10060] rounded-[3px] border border-[#36A364] bg-[#252525] px-3 py-2 text-[11px] text-[#DCDCDC] shadow-lg">{notice}</div>}
    </div>
  );
}
