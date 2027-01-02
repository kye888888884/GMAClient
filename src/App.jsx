import { useResourceEditor } from "./editor-shell/ResourceEditorContext";
import { GmaOpenContext } from "./editor-shell/GmaOpenContext";
import ResourceQuickOpen from "./editor-shell/ResourceQuickOpen";
import { projectEntries } from "./editor-shell/resourceSearch";
import { registry, gmaTabs, parseGmaLink } from "./editor-shell/registry";
import Workspace from "./components/ProjectHub";
import { publishAgentChange } from "./utils/agentChanges";
import { beforeChange, flushWorkspace, useSaveStatus } from "./utils/useAutoSaveResource";
import { hasEditingFocus } from "./utils/editorKeys";
import { backgroundJson, monitorGame, pollVisible, subscribeProject } from "./utils/localConnections";
import { initialAssetUrl } from "./utils/assetUrl";
import { TabActivity } from "./utils/tabActivity";
import { useStableHandlers } from "./utils/useStableHandlers";
import { memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lazyPanel } from "./components/lazyPanel";
import {
  AudioLines,
  Box,
  Boxes,
  Braces,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Hammer,
  Image,
  Layers,
  Package,
  Settings,
  Wrench,
  Bot,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Square,
  Terminal,
  Loader2,
  AlertTriangle,
  Copy,
  X,
  Eraser,
  FileCode2,
  Type,
  Route,
  Activity,
  Grid3X3,
  Clock3,
  Puzzle,
  Sparkles,
  FolderOpen
} from "lucide-react";
import GamePlanPanel from "./components/GamePlanPanel";
import CodeEditorSettingsPanel from "./components/CodeEditorSettingsPanel";
import ColorThemePicker from "./components/ColorThemePicker";
import { saveTheme, savedTheme } from "./utils/colorThemes";
import Axis3DSettings from "./components/Axis3DSettings";
import GeminiSettings from "./components/GeminiSettings";
import { saveGeminiSettings } from "./auth/gemini";
import { useAuth } from "./auth/AuthContext";
import { centralUrl } from "./auth/remote";
import AuthHeader from "./components/AuthHeader";
import AvoidanceLink from "./components/AvoidanceLink";
import TextureGroupsModal from "./components/TextureGroupsModal";
import FloatingCodeHost from "./components/floatingCode/FloatingCodeHost";
import { formatGmFileLabel } from "./utils/gmFileLabel";

const OUTPUT_DEFAULT_HEIGHT = 220;
const OUTPUT_MIN_HEIGHT = 100;
const OUTPUT_MAIN_MIN_HEIGHT = 140;

function getOutputMaxHeight(containerHeight) {
  const available = Number.isFinite(containerHeight) && containerHeight > 0
    ? containerHeight
    : Math.max(0, window.innerHeight - 48);
  return Math.max(OUTPUT_MIN_HEIGHT, available - OUTPUT_MAIN_MIN_HEIGHT);
}

function clampOutputHeight(height, maxHeight = getOutputMaxHeight()) {
  const numeric = Number(height);
  if (!Number.isFinite(numeric)) return OUTPUT_DEFAULT_HEIGHT;
  return Math.round(Math.max(OUTPUT_MIN_HEIGHT, Math.min(maxHeight, numeric)));
}

const PixelArtTab = lazyPanel(() => import("./components/PixelArtTab"), "픽셀 아트");
const SpritesTab = lazyPanel(() => import("./components/SpritesTab"), "스프라이트");
const ShadersTab = lazyPanel(() => import("./components/ShadersTab"), "셰이더");
const ScriptsTab = lazyPanel(() => import("./components/ScriptsTab"), "스크립트");
const ObjectsTab = lazyPanel(() => import("./components/ObjectsTab"), "오브젝트");
const SoundsTab = lazyPanel(() => import("./components/SoundsTab"), "사운드");
const FontsTab = lazyPanel(() => import("./components/FontsTab"), "폰트");
const PathsTab = lazyPanel(() => import("./components/PathsTab"), "패스");
const AnimCurvesTab = lazyPanel(() => import("./components/AnimCurvesTab"), "애니메이션 커브");
const RoomsTab = lazyPanel(() => import("./components/RoomsTab"), "룸");
const TilesetsTab = lazyPanel(() => import("./components/TilesetsTab"), "타일셋");
const TimelinesTab = lazyPanel(() => import("./components/TimelinesTab"), "타임라인");
const ExtensionsTab = lazyPanel(() => import("./components/ExtensionsTab"), "익스텐션");
const ParticleSystemsTab = lazyPanel(() => import("./components/ParticleSystemsTab"), "파티클");
const SequencesTab = lazyPanel(() => import("./components/SequencesTab"), "시퀀스");
const Models3DTab = lazyPanel(() => import("./components/Models3DTab"), "3D 모델");
const IncludedFilesTab = lazyPanel(() => import("./components/IncludedFilesTab"), "포함된 파일");
const AgentTab = lazyPanel(() => import("./components/AgentTab"), "프로젝트 에이전트");
const PackageManagerModal = lazyPanel(() => import("./components/PackageManagerModal"), "패키지 매니저");
const WindowsBuildModal = lazyPanel(() => import("./components/WindowsBuildModal"), "Windows 빌드");
const LivePreview = import.meta.env.GMA_LIVE ? lazyPanel(() => import("./live/LivePreview"), "라이브 미리보기") : null;

// Defer the first mount, then retain each tab's draft, selection and undo history.
// Only the old and new tabs receive a changed active prop on navigation.
function WorkspaceSaveStatus() {
  const status = useSaveStatus();
  if (status === "idle") return null;
  return <button type="button" className="gm-save-status" data-state={status}
    aria-live="polite" title="지금 저장 (Ctrl+S)" onClick={() => void flushWorkspace("manual")}>
    {{ dirty: "수정됨", saving: "저장 중...", saved: "저장됨", error: "저장 실패 · 재시도" }[status]}
  </button>;
}

const WorkspaceTab = memo(function WorkspaceTab({ component: Component, active, ...props }) {
  const [visited, setVisited] = useState(active);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  if (!visited && !active) return null;
  return (
    <TabActivity.Provider value={active}>
      <Suspense fallback={<div className="grid h-full place-items-center text-xs text-[#999]">불러오는 중...</div>}>
        <Component {...props} active={active}/>
      </Suspense>
    </TabActivity.Provider>
  );
});


// Temporarily hidden; keep PixelArtTab intact for a future re-enable.
const PIXEL_ART_TAB_ENABLED = false;

const tabs = [
  { id: "sprites", label: "스프라이트", icon: Image },
  { id: "tilesets", label: "타일셋", icon: Grid3X3 },
  { id: "models3d", label: "3D 모델", icon: Boxes },
  { id: "sounds", label: "사운드", icon: AudioLines },
  { id: "fonts", label: "폰트", icon: Type },
  { id: "divider-1", divider: true },
  { id: "animcurves", label: "애니메이션 커브", icon: Activity },
  { id: "paths", label: "패스", icon: Route },
  { id: "particles", label: "파티클", icon: Sparkles },
  { id: "sequences", label: "시퀀스", icon: Activity },
  { id: "divider-2", divider: true },
  { id: "shaders", label: "셰이더", icon: Braces },
  { id: "scripts", label: "스크립트", icon: FileCode2 },
  { id: "timelines", label: "타임라인", icon: Clock3 },
  { id: "objects", label: "오브젝트", icon: Box },
  { id: "divider-3", divider: true },
  { id: "rooms", label: "룸", icon: Square },
  { id: "included-files", label: "포함된 파일", icon: FolderOpen },
  { id: "extensions", label: "익스텐션", icon: Puzzle },
  { id: "divider-4", divider: true },
  { id: "agent", label: "프로젝트 에이전트", icon: Bot }
];

async function extractErrorAttachments(tail) {
  const attachments = new Set();

  const objectPattern = /gml_Object_([a-zA-Z0-9_]+)_([a-zA-Z]+_[0-9]+)/g;
  for (const match of tail.matchAll(objectPattern)) {
    attachments.add(`objects/${match[1]}/${match[2].replace(/^(.*)_/, "$1_")}.gml`);
  }

  const scriptNames = new Set();
  for (const match of tail.matchAll(/gml_Script_([a-zA-Z0-9_]+)/g)) {
    scriptNames.add(match[1]);
  }
  if (!scriptNames.size) return [...attachments];

  try {
    const projectResponse = await fetch("/api/local/project");
    if (!projectResponse.ok) return [...attachments];
    const projectData = await projectResponse.json();
    const scriptResources = projectData.projectMap?.resources?.scripts || [];
    await Promise.all(scriptResources.map(async (resource) => {
      const gmlPath = String(resource.path || "").replace(/\.yy$/i, ".gml");
      if (!gmlPath) return;
      const fileResponse = await fetch(`/api/local/files?path=${encodeURIComponent(gmlPath)}`);
      if (!fileResponse.ok) return;
      const fileData = await fileResponse.json();
      const source = String(fileData.content || "");
      for (const scriptName of scriptNames) {
        if (resource.name === scriptName
          || new RegExp(`\\bfunction\\s+${scriptName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\(`).test(source)) {
          attachments.add(gmlPath);
        }
      }
    }));
  } catch {
    // Keep object attachments even if project script indexing fails.
  }
  return [...attachments];
}

export default function App() {
  return <Workspace>{(workspace, switchProject) =>
    <Editor workspace={workspace} switchProject={switchProject} />
  }</Workspace>;
}

function Editor({ workspace, switchProject }) {
  const [stale, setStale] = useState(false);
  const [catalog, setCatalog] = useState(null);
  const quickEntries = useCallback(() => catalog && projectEntries(catalog), [catalog]);
  const [liveWindow, setLiveWindow] = useState("closed");
  const modelFlush = useRef(null);
  const roomFlush = useRef(null);
  const editors = useResourceEditor();
  const [request, setRequest] = useState(() => parseGmaLink(new URL(location.href)));
  const complete = useCallback(target => {
    const url = new URL(location.href);
    const link = parseGmaLink(url);
    if (link && link.type === target.type && link.name === target.name) {
      url.searchParams.delete("tab");
      url.searchParams.delete("open");
      url.searchParams.delete("subTarget");
      history.replaceState(history.state, "", url);
    }
    setRequest(current => current === target ? null : current);
  }, []);
  const [activeTab, activateTab] = useState(() => {
    if (request) return gmaTabs[request.type];
    const saved = localStorage.getItem("gm_studio_activeTab")
      || localStorage.getItem("activeTab")
      || localStorage.getItem("gm_active_tab");
    return tabs.some(tab => tab.id === saved) ? saved : "sprites";
  });
  useEffect(() => {
    if (request && gmaTabs[request.type] !== activeTab) complete(request);
  }, [request, activeTab, complete]);
  const [openObjectRequest, setOpenObjectRequest] = useState(null);
  const [openModelRequest, setOpenModelRequest] = useState(null);
  async function setActiveTab(next) {
    if (await beforeChange() && activeTab !== next) activateTab(next);
  }
  useEffect(() => {
    async function onOpenResource(event) {
      const { tab, name } = event.detail || {};
      if (!tab || !name) return;
      if (!(await beforeChange())) return;
      const req = { name, nonce: Date.now() + Math.random() };
      if (event.detail.fromShell) {
        const type = Object.keys(gmaTabs).find(key => gmaTabs[key] === tab);
        if (!type || !await editors.minimize()) return;
        setRequest({ type, name, subTarget: event.detail.subTarget });
        activateTab(tab);
      } else if (tab === "objects") {
        setOpenObjectRequest(req);
        activateTab("objects");
      } else if (tab === "models3d") {
        setOpenModelRequest(req);
        activateTab("models3d");
      }
    }
    window.addEventListener("gma-open-resource", onOpenResource);
    return () => window.removeEventListener("gma-open-resource", onOpenResource);
  }, [editors]);
  const { authenticated, loading: checkingLogin } = useAuth();
  const [serverUrl, setServerUrl] = useState(() =>
    initialAssetUrl(localStorage.getItem("gm_asset_serverUrl"), centralUrl)
  );
  const [apiKey, setApiKey] = useState(() => localStorage.getItem("gm_asset_apiKey") || "");
  const [showSettings, setShowSettings] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [showTextureGroups, setShowTextureGroups] = useState(false);
  const [showPackageManager, setShowPackageManager] = useState(false);
  const [showWindowsBuild, setShowWindowsBuild] = useState(false);
  const toolsMenuRef = useRef(null);
  useEffect(() => {
    if (!showToolsMenu) return;
    function onPointerDown(event) {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(event.target)) {
        setShowToolsMenu(false);
      }
    }
    function onKeyDown(event) {
      if (event.key === "Escape") setShowToolsMenu(false);
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showToolsMenu]);
  const toolMenuItems = [
    {
      id: "texture-groups",
      label: "Texture Groups",
      icon: Layers,
      action: () => setShowTextureGroups(true)
    },
    {
      id: "package-manager",
      label: "Package Manager",
      icon: Package,
      action: async () => {
        if (await beforeChange()) setShowPackageManager(true);
      }
    }
  ];
  const planModeKey = "gm_plan_only_" + workspace.workspaceId;
  const [planOnly, setPlanOnly] = useState(() => {
    try { return sessionStorage.getItem(planModeKey) === "true"; } catch { return false; }
  });
  useEffect(() => {
    try { sessionStorage.setItem(planModeKey, String(planOnly)); } catch { /* ignore */ }
  }, [planModeKey, planOnly]);
  const [planRevision, setPlanRevision] = useState("");
  const [syncStatus, setSyncStatus] = useState("Synchronizing...");
  const [recentFile, setRecentFile] = useState("");
  const [gmCliStatus, setGmCliStatus] = useState(null);
  const [leftOpen, setLeftOpen] = useState(() => {
    try { return localStorage.getItem("gm_studio_leftOpen") !== "false"; } catch { return true; }
  });
  const [rightOpen, setRightOpen] = useState(() => {
    try { return (localStorage.getItem("gm_studio_planOpen") ?? String(window.innerWidth >= 1180)) !== "false"; } catch { return window.innerWidth >= 1180; }
  });
  const [gameStatus, setGameStatus] = useState({ status: "idle", lastExitCode: null, pid: null });
  const [gameLogs, setGameLogs] = useState([]);
  const [cleaning, setCleaning] = useState(false);
  const [cleanToast, setCleanToast] = useState(null);
  const [cleanToastClosing, setCleanToastClosing] = useState(false);
  const cleanToastTimerRef = useRef(null);
  const cleanToastFadeTimerRef = useRef(null);
  const [outputOpen, setOutputOpen] = useState(() => {
    try { return (localStorage.getItem("gm_studio_outputOpen") ?? String(window.innerHeight > 860)) !== "false"; } catch { return window.innerHeight > 860; }
  });
  const [outputHeight, setOutputHeight] = useState(() => {
    try {
      const saved = localStorage.getItem("gm_studio_outputHeight");
      return saved === null ? OUTPUT_DEFAULT_HEIGHT : clampOutputHeight(saved);
    } catch {
      return OUTPUT_DEFAULT_HEIGHT;
    }
  });
  const [outputMaxHeight, setOutputMaxHeight] = useState(() => getOutputMaxHeight());
  const [resizingOutput, setResizingOutput] = useState(false);
  const [agentPrompt, setAgentPrompt] = useState("");
  const [agentInitialAttachedPaths, setAgentInitialAttachedPaths] = useState([]);
  const [showErrorModal, setShowErrorModal] = useState(false);
  const [dismissedErrorKey, setDismissedErrorKey] = useState("");
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  useEffect(() => {
    function save(event) {
      if (hasEditingFocus(event) || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s" ||
        event.shiftKey || event.altKey || document.querySelector("dialog[open],[aria-modal=true]")) return;
      event.preventDefault();
      void flushWorkspace("manual");
    }
    window.addEventListener("keydown", save);
    return () => window.removeEventListener("keydown", save);
  }, []);
  const outputEndRef = useRef(null);
  const outputContainerRef = useRef(null);
  const workspaceColumnRef = useRef(null);
  const outputResizeCleanupRef = useRef(null);
  const isAtBottomRef = useRef(true);
  const previousLogsRef = useRef([]);

  const baseUrl = serverUrl.trim().replace(/\/+$/, "");
  const modalOpen = showSettings || showErrorModal || showTextureGroups || showPackageManager || showWindowsBuild;
  useEffect(() => {
    editors.setSpriteOptions({ baseUrl, apiKey, modalOpen });
    return () => editors.setSpriteOptions(null);
  }, [editors, baseUrl, apiKey, modalOpen]);

  useEffect(() => { try { localStorage.setItem("gm_studio_leftOpen", String(leftOpen)); } catch {} }, [leftOpen]);
  useEffect(() => { try { localStorage.setItem("gm_studio_planOpen", String(rightOpen)); } catch {} }, [rightOpen]);
  useEffect(() => { try { localStorage.setItem("gm_studio_outputOpen", String(outputOpen)); } catch {} }, [outputOpen]);
  useEffect(() => {
    try {
      localStorage.setItem("gm_studio_outputHeight", String(outputHeight));
    } catch { /* Storage may be disabled. */ }
  }, [outputHeight]);
  useEffect(() => { try { localStorage.setItem("gm_studio_activeTab", activeTab); } catch {} }, [activeTab]);

  useEffect(() => {
    const updateMaxHeight = () => {
      const containerHeight = workspaceColumnRef.current?.clientHeight ?? 0;
      setOutputMaxHeight(getOutputMaxHeight(containerHeight));
    };
    updateMaxHeight();
    const observer = typeof ResizeObserver === "function" && workspaceColumnRef.current
      ? new ResizeObserver(updateMaxHeight)
      : null;
    if (observer && workspaceColumnRef.current) observer.observe(workspaceColumnRef.current);
    window.addEventListener("resize", updateMaxHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateMaxHeight);
    };
  }, []);

  useEffect(() => () => outputResizeCleanupRef.current?.(), []);

  const effectiveOutputHeight = clampOutputHeight(outputHeight, outputMaxHeight);

  function startOutputResize(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    outputResizeCleanupRef.current?.();
    const startY = event.clientY;
    const containerHeight = workspaceColumnRef.current?.clientHeight ?? 0;
    const maxHeight = getOutputMaxHeight(containerHeight);
    const startHeight = clampOutputHeight(outputHeight, maxHeight);
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      handle.setPointerCapture?.(pointerId);
    } catch { /* Ignore if pointer capture is unsupported. */ }
    setResizingOutput(true);
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      try {
        if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      } catch { /* Ignore release errors. */ }
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      setResizingOutput(false);
      outputResizeCleanupRef.current = null;
    };

    const onMove = (moveEvent) => {
      const nextHeight = clampOutputHeight(startHeight + (startY - moveEvent.clientY), maxHeight);
      setOutputHeight(nextHeight);
    };

    const onEnd = () => {
      cleanup();
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    };

    outputResizeCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function handleOutputResizeKeyDown(event) {
    const step = event.shiftKey ? 50 : 20;
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setOutputHeight((current) => clampOutputHeight(clampOutputHeight(current, outputMaxHeight) + step, outputMaxHeight));
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setOutputHeight((current) => clampOutputHeight(clampOutputHeight(current, outputMaxHeight) - step, outputMaxHeight));
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    } else if (event.key === "Home") {
      event.preventDefault();
      setOutputHeight(OUTPUT_MIN_HEIGHT);
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    } else if (event.key === "End") {
      event.preventDefault();
      setOutputHeight(outputMaxHeight);
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    }
  }

  function resetOutputHeight() {
    setOutputHeight(clampOutputHeight(OUTPUT_DEFAULT_HEIGHT, outputMaxHeight));
    window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
  }

  async function saveSettings(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const theme = form.get("colorTheme");
    if (theme !== savedTheme().id) {
      saveTheme(theme);
      // Changing only the local palette must not write project or connection settings.
      if (!event.currentTarget.dataset.settingsChanged) {
        setShowSettings(false);
        return;
      }
    }
    if (!checkingLogin) saveGeminiSettings(form, authenticated);
    const url = String(form.get("serverUrl")).trim().replace(/\/+$/, "");
    const key = String(form.get("apiKey")).trim();
    const upAxis = form.get("upAxis3d");
    setServerUrl(url);
    setApiKey(key);
    try {
      localStorage.setItem("gm_asset_serverUrl", url);
      localStorage.setItem("gm_asset_apiKey", key);
    } catch { /* Storage may be disabled or full. */ }
    if (upAxis === "+Z" || upAxis === "-Y") {
      try {
        const res = await fetch("/local/models3d/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ upAxis })
        });
        if (res.ok) {
          window.dispatchEvent(new CustomEvent("gma-up-axis-changed", { detail: { upAxis } }));
        }
      } catch {
        // Ignore if project settings endpoint is unavailable.
      }
    }
    setShowSettings(false);
  }

  async function startPlanning() {
    if (activeTab !== "agent" && !await beforeChange()) return;
    activateTab("agent");
    setPlanOnly(true);
    if (window.innerWidth < 1180) setRightOpen(false);
  }

  useEffect(() => pollVisible(async signal => {
    const status = await backgroundJson("/api/local/gm-cli/status", signal);
    if (!signal.aborted) setGmCliStatus(status);
  }, 0, 65000), []);

  useEffect(() => subscribeProject(state => {
    if (state.workspaceId !== workspace.workspaceId) { setStale(true); return; }
    if (state.projectMap?.resources) setCatalog(state.projectMap.resources);
    publishAgentChange(state);
    if (state.planRevision) setPlanRevision(state.planRevision);
    else if (state.agentChange?.id) setPlanRevision(state.agentChange.id);
    setSyncStatus(state.status === "synchronized" ? "동기화됨" : state.status);
    setRecentFile(state.recentlyModified?.[0] || "");
  }, () => setSyncStatus("동기화 대기 중")), []);

  useEffect(() => monitorGame(setGameStatus, next => {
    const previous = previousLogsRef.current;
    if (next.length === previous.length && next.every((line, i) => line === previous[i])) return;
    previousLogsRef.current = next;
    setGameLogs(next);
    if (isAtBottomRef.current) {
      window.requestAnimationFrame(() => {
        outputContainerRef.current?.scrollTo({
          top: outputContainerRef.current.scrollHeight,
          behavior: "smooth"
        });
      });
    }
  }), []);

  function getErrorKey(error) {
    if (!error) return "";
    return `${error.timestamp || ""}|${error.summary || ""}|${error.rawTrace || ""}|${error.exitCode ?? ""}`;
  }

  useEffect(() => {
    const error = gameStatus?.lastError;
    if (!error) return;
    const key = getErrorKey(error);
    if (key === dismissedErrorKey) {
      setShowErrorModal(false);
      return;
    }
    setOutputOpen(true);
    setShowErrorModal(true);
  }, [gameStatus?.lastError, dismissedErrorKey]);

  function closeCleanToast() {
    if (cleanToastTimerRef.current) window.clearTimeout(cleanToastTimerRef.current);
    if (cleanToastFadeTimerRef.current) window.clearTimeout(cleanToastFadeTimerRef.current);
    setCleanToastClosing(true);
    cleanToastFadeTimerRef.current = window.setTimeout(() => {
      setCleanToast(null);
      setCleanToastClosing(false);
    }, 180);
  }

  function showCleanToast(toast) {
    if (cleanToastTimerRef.current) window.clearTimeout(cleanToastTimerRef.current);
    if (cleanToastFadeTimerRef.current) window.clearTimeout(cleanToastFadeTimerRef.current);
    setCleanToastClosing(false);
    setCleanToast(toast);
    cleanToastTimerRef.current = window.setTimeout(() => {
      setCleanToastClosing(true);
      cleanToastFadeTimerRef.current = window.setTimeout(() => {
        setCleanToast(null);
        setCleanToastClosing(false);
      }, 180);
    }, 3500);
  }

  useEffect(() => () => {
    if (cleanToastTimerRef.current) window.clearTimeout(cleanToastTimerRef.current);
    if (cleanToastFadeTimerRef.current) window.clearTimeout(cleanToastFadeTimerRef.current);
  }, []);

  async function runGame(cleanFirst = false) {
    setDismissedErrorKey("");
    setShowErrorModal(false);
    setOutputOpen(true);
    setGameStatus((current) => ({ ...current, status: "building" }));
    try {
      const response = await fetch("/api/local/game/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cleanFirst })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "게임 실행에 실패했습니다.");
      setGameStatus(data);
    } catch (error) {
      setGameStatus((current) => ({ ...current, status: "error", lastExitCode: null }));
      setGameLogs((current) => [...current, `[${new Date().toISOString()}] [stderr] ${error.message}`]);
    }
  }

  async function cleanBuildCache() {
    if (cleaning || gameStatus.status === "running" || gameStatus.status === "building" || gameStatus.status === "cleaning") return;
    setCleaning(true);
    try {
      const response = await fetch("/api/local/clean", { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "빌드 캐시 정리에 실패했습니다.");
      showCleanToast({
        type: "success",
        message: "✓ 캐시 정리 완료 (다음 실행 시 런타임을 다시 준비합니다)"
      });
      setGameStatus((current) => ({ ...current, status: "idle" }));
      setGameLogs((current) => [
        ...current,
        `[${new Date().toISOString()}] [stdout] 캐시 정리 완료 (다음 실행 시 런타임을 다시 준비합니다)`
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "빌드 캐시 정리에 실패했습니다.";
      showCleanToast({ type: "error", message: `✗ 빌드 캐시 정리 실패: ${message}` });
      setGameLogs((current) => [...current, `[${new Date().toISOString()}] [stderr] ${message}`]);
    } finally {
      setCleaning(false);
    }
  }

  function dismissErrorModal() {
    const key = getErrorKey(gameStatus?.lastError);
    if (key) setDismissedErrorKey(key);
    setShowErrorModal(false);
  }

  useEffect(() => {
    if (!showErrorModal) return;
    function handleEscape(event) {
      if (event.key === "Escape") dismissErrorModal();
    }
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [showErrorModal, gameStatus?.lastError]);

  async function stopGame() {
    try {
      const response = await fetch("/api/local/game/stop", { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "게임 중지에 실패했습니다.");
      setGameStatus(data);
    } catch (error) {
      setGameLogs((current) => [...current, `[${new Date().toISOString()}] [stderr] ${error.message}`]);
    }
  }

  async function sendLogToAgent() {
    const lastError = gameStatus?.lastError;
    const tail = lastError?.rawTrace || gameLogs.slice(-120).join("\n");
    const attachedPaths = await extractErrorAttachments(tail);
    setAgentPrompt(`다음 GameMaker 실행/빌드 오류의 원인을 분석하고 즉시 수정 패치를 생성해줘.\n\n[GameMaker Error]\n${tail}`);
    setAgentInitialAttachedPaths(attachedPaths);
    setActiveTab("agent");
    setShowErrorModal(false);
  }

  function handleOutputScroll() {
    const container = outputContainerRef.current;
    if (!container) return;
    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight <= 24;
    isAtBottomRef.current = atBottom;
    setShowScrollBottom(!atBottom);
  }

  function scrollOutputToBottom() {
    const container = outputContainerRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
    isAtBottomRef.current = true;
    setShowScrollBottom(false);
  }

  function attachSpriteToAgent(sprite) {
    const collision = sprite.collision;
    const context = [
      "다음 로컬 GameMaker 스프라이트를 현재 작업에 참고해줘.",
      "",
      `[Sprite: ${sprite.name}]`,
      `Folder: ${sprite.folder}`,
      `Size: ${sprite.width} × ${sprite.height}`,
      `Frames: ${sprite.frameCount}`,
      `Playback: ${sprite.playbackSpeed} ${sprite.playbackSpeedType === 1 ? "Frames/Game Frame" : "FPS"}`,
      `Origin: ${sprite.origin.x}, ${sprite.origin.y} (preset ${sprite.origin.preset}: ${sprite.origin.presetName})`,
      `Collision: bboxMode=${collision.bboxMode}, collisionKind=${collision.collisionKind}, left=${collision.left}, top=${collision.top}, right=${collision.right}, bottom=${collision.bottom}, tolerance=${collision.tolerance}`
    ].join("\n");
    setAgentPrompt(context);
    setAgentInitialAttachedPaths([`sprites/${sprite.name}/${sprite.name}.yy`]);
    setActiveTab("agent");
  }

  async function quickOpen(ref) {
    // GMA-only navigation already calls beforeChange in onOpenResource.
    if (registry[ref.type].presentation === "floating" && !await beforeChange()) return;
    return editors.openResource(ref);
  }

  async function openSpriteEditor(sprite) {
    if (!sprite?.name || !await beforeChange()) return;
    return editors.openResource({ type: "sprite", name: sprite.name });
  }

  const spriteActions = useStableHandlers({ attachSpriteToAgent, openSpriteEditor });
  const openConnectionSettings = useCallback(() => setShowSettings(true), []);
  const closePlanPanel = useCallback(() => setRightOpen(false), []);
  const openContext = useMemo(() => ({ request, complete }), [request, complete]);
  const activeTabMeta = tabs.find((tab) => tab.id === activeTab) || tabs[0];

  return (
    <div className="h-screen overflow-hidden bg-[#1B1B1B] text-[#DCDCDC] flex flex-col">
      {stale && <div role="alert" className="bg-[#563e22] p-2 text-center text-sm">
        다른 창에서 프로젝트를 전환했거나 브리지가 다시 시작되어 저장을 중지했습니다. 초안을 복사한 뒤
        <button className="ml-2 underline" onClick={() => window.location.reload()}>현재 프로젝트 열기</button>
      </div>}
      <header className="whitespace-nowrap shrink-0 border-b border-[#141414] bg-[#222222] px-2 py-1 flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1 max-sm:w-full max-sm:justify-between">
          <div className="flex shrink-0 items-center gap-1">
            <div className="hidden md:flex h-7 w-7 shrink-0 items-center justify-center">
              <img
                src="/GMAssistant_icon.svg"
                alt="GMAssistant"
                className="h-5 w-5"
              />
            </div>
            <button
              type="button"
              disabled={stale}
              onClick={switchProject}
              title={`${workspace.activeProject.name} (클릭하여 프로젝트 전환)\n${workspace.activeProject.yypPath}`}
              className="flex h-7 max-w-[clamp(96px,15vw,240px)] items-center rounded-[3px] px-1.5 text-[12px] font-semibold leading-none text-[#E6E6E6] hover:bg-[#333333] hover:text-[#5CD68D] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#5CD68D] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="truncate">{workspace.activeProject.name}</span>
            </button>
            <ResourceQuickOpen getEntries={quickEntries} onOpen={quickOpen} disabled={stale || modalOpen}
              className="grid h-7 w-7 place-items-center rounded-[3px] text-[#BEBEBE] hover:bg-[#383838] hover:text-[#5CD68D]"/>
          </div>
          {gameStatus.status === "building" || gameStatus.status === "cleaning" ? (
            <button type="button" disabled aria-label={gameStatus.status === "cleaning" ? "정리 중" : "빌드 중"} className="flex h-7 items-center gap-1 rounded-[3px] border border-[#424242] bg-[#333333] px-2 text-[11px] leading-none text-[#9E9E9E]">
              <Loader2 size={12} className="animate-spin" /><span className="hidden md:inline">{gameStatus.status === "cleaning" ? "정리 중..." : "빌드 중..."}</span>
            </button>
          ) : gameStatus.status === "running" ? (
            <button type="button" onClick={stopGame} aria-label="중지" title="중지" className="flex h-7 items-center gap-1 rounded-[3px] border border-[#763535] bg-[#A84343] px-2 text-[11px] font-bold leading-none text-white hover:bg-[#BE4141]">
              <Square size={11} fill="currentColor" /><span className="hidden md:inline">중지</span>
            </button>
          ) : (
            <button type="button" onClick={(event) => runGame(event.shiftKey)} disabled={gmCliStatus?.available === false || gmCliStatus?.yypPath == null || cleaning || gameStatus.status === "cleaning" || gameStatus.status === "running" || gameStatus.status === "building"} aria-label="게임 실행" title="게임 실행 (Shift+클릭 시 Clean 후 실행)" className="flex h-7 items-center gap-1 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-2 text-[11px] font-bold leading-none text-white hover:bg-[#36A364] disabled:cursor-not-allowed disabled:opacity-50">
              <Play size={12} fill="currentColor" /><span className="hidden md:inline">게임 실행</span>
            </button>
          )}
          <button
            type="button"
            onClick={async () => { if (await beforeChange()) setShowWindowsBuild(true); }}
            disabled={gmCliStatus?.available === false || gmCliStatus?.yypPath == null}
            aria-label="빌드"
            title="Windows 빌드 (ZIP / NSIS 설치 파일 생성)"
            className={`flex h-7 items-center gap-1 rounded-[3px] border px-2 text-[11px] leading-none disabled:cursor-not-allowed disabled:opacity-50 ${
              gameStatus.status === "building" && gameStatus.mode === "package"
                ? "border-[#36A364] bg-[#20352A] text-[#9DE0B8]"
                : "border-[#424242] bg-[#333333] text-[#DCDCDC] hover:bg-[#3D3D3D]"
            }`}
          >
            {gameStatus.status === "building" && gameStatus.mode === "package"
              ? <Loader2 size={12} className="animate-spin text-[#5CD68D]" />
              : <Hammer size={12} className="text-[#5CD68D]" />}
            <span className="hidden md:inline">빌드</span>
          </button>
          <button
            type="button"
            aria-label="Clean" onClick={cleanBuildCache}
            disabled={cleaning || gameStatus.status === "running" || gameStatus.status === "building" || gameStatus.status === "cleaning"}
            title="빌드 및 런타임 캐시 전체 초기화 (다음 실행 시 런타임 재다운로드 필요)"
            className="flex h-7 items-center gap-1 rounded-[3px] border border-[#424242] bg-[#333333] px-2 text-[11px] leading-none text-[#DCDCDC] hover:bg-[#3D3D3D] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cleaning || gameStatus.status === "cleaning" ? (
              <><Loader2 size={12} className="animate-spin" /><span className="hidden lg:inline">정리 중...</span></>
            ) : (
              <><Eraser size={12} /><span className="hidden lg:inline">Clean</span></>
            )}
          </button>
          <button type="button" aria-label="Output" title="Output" onClick={() => setOutputOpen((open) => !open)} className={`relative flex h-7 items-center gap-1 rounded-[3px] border px-2 text-[11px] leading-none ${outputOpen ? "border-[#36A364] bg-[#333333] text-[#DCDCDC]" : "border-[#424242] bg-[#333333] text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-[#DCDCDC]"}`}>
            <Terminal size={12} /><span className="hidden lg:inline">Output</span>
            {gameStatus.status === "error" && <span className="h-1.5 w-1.5 rounded-full bg-[#BE4141]" />}
          </button>
        </div>
        <div className="hidden min-w-0 flex-1 items-center justify-center lg:flex">
          <div className="flex h-7 max-w-[420px] items-center gap-1.5 truncate rounded-[3px] border border-[#424242] bg-[#282828] px-2 text-[11px] leading-none">
            <span className="hidden 2xl:inline font-bold text-[#5CD68D]">CREATORS</span>
            <span className="hidden 2xl:inline text-[#6E6E6E]">·</span>
            <span className="truncate text-[#DCDCDC]">{activeTabMeta.label}</span>
            <WorkspaceSaveStatus/>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 max-sm:ml-auto">
          {LivePreview && /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && <button
            type="button" aria-label="라이브 미리보기" aria-pressed={liveWindow === "open"} disabled={stale}
            title="선택한 프로젝트 라이브 미리보기 (베타)"
            onClick={async () => {
              if (liveWindow === "open") setLiveWindow("closed");
              else if (liveWindow === "minimized" || await beforeChange()) setLiveWindow("open");
            }}
            className="flex h-7 items-center gap-1 rounded-[3px] border border-[#416551] bg-[#26372e] px-2 text-[11px] text-[#a4deb8] hover:bg-[#304d3d] aria-pressed:bg-[#356a4a] aria-pressed:text-white">
            <Activity size={14}/><span className="hidden md:inline">라이브</span><small className="text-[9px] font-semibold">BETA</small>
          </button>}
          <AvoidanceLink />
          <AuthHeader />
          <div ref={toolsMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setShowToolsMenu((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={showToolsMenu}
              aria-label="Tools"
              title="Tools"
              className={`flex h-7 items-center gap-1 rounded-[3px] border px-2 text-[11px] leading-none ${showToolsMenu ? "border-[#5CD68D] bg-[#333333] text-[#83DFA7]" : "border-[#424242] bg-[#333333] text-[#DCDCDC] hover:bg-[#3D3D3D]"}`}
            >
              <Wrench size={12} /><span className="hidden md:inline">Tools</span><ChevronDown size={11} />
            </button>
            {showToolsMenu && (
              <div
                role="menu"
                className="absolute right-0 top-full z-50 mt-1 min-w-[176px] rounded-[4px] border border-[#424242] bg-[#282828] py-1 shadow-xl"
              >
                {toolMenuItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowToolsMenu(false);
                        item.action();
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] text-[#DCDCDC] hover:bg-[#383838] hover:text-white"
                    >
                      <Icon size={13} className="text-[#5CD68D]" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <button type="button" onClick={() => setRightOpen(open => !open)} aria-expanded={rightOpen}
            aria-label="기획" title={rightOpen ? "기획 패널 접기" : "기획 패널 펼치기"}
            className="flex h-7 items-center gap-1 rounded-[3px] border border-[#424242] bg-[#333] px-2 text-[11px] leading-none hover:bg-[#3D3D3D] aria-expanded:border-[#407b56] aria-expanded:text-[#83dfa7]">
                {rightOpen ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}<span className="hidden md:inline">기획</span>
          </button>
          <button onClick={() => setShowSettings(true)} className="grid h-7 w-7 place-items-center rounded-[3px] border border-[#424242] bg-[#333333] text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-[#DCDCDC]" title="Settings">
            <Settings size={14} />
          </button>
        </div>
      </header>

      <div ref={workspaceColumnRef} className="flex min-h-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1">
        <aside className={`flex shrink-0 flex-col overflow-hidden border-r border-[#141414] bg-[#282828] transition-all duration-200 ${leftOpen ? "w-[210px] p-2" : "w-14 p-2"}`}>
          {leftOpen ? (
            <div className="mb-2 flex h-9 items-center justify-between px-1">
              <p className="text-[10px] font-bold tracking-[0.16em] text-[#6E6E6E]">CREATORS</p>
              <button
                type="button"
                onClick={() => setLeftOpen(false)}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#383838] hover:text-[#DCDCDC]"
                title="CREATORS 패널 접기"
              >
                <PanelLeftClose size={16} />
              </button>
            </div>
          ) : (
            <div className="mb-2 flex h-9 items-center justify-center">
              <button
                type="button"
                onClick={() => setLeftOpen(true)}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#383838] hover:text-[#DCDCDC]"
                title="CREATORS 패널 펼치기"
              >
                <PanelLeftOpen size={16} />
              </button>
            </div>
          )}
          <nav className="min-h-0 space-y-1 overflow-y-auto">
            {tabs.map((tab) => {
              if (tab.divider) {
                return <div key={tab.id} role="separator" aria-orientation="horizontal" className={leftOpen ? "mx-2 my-2 border-t border-[#383838]" : "mx-1 my-2 border-t border-[#383838]"} />;
              }
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button key={tab.id} title={tab.label} onClick={() => setActiveTab(tab.id)} className={`relative flex h-10 w-full items-center rounded-[3px] text-sm transition ${leftOpen ? "gap-3 px-3 text-left" : "justify-center"} ${active ? "border-l-2 border-[#36A364] bg-[#333333] text-[#DCDCDC]" : "border-l-2 border-transparent text-[#9E9E9E] hover:bg-[#333333] hover:text-[#DCDCDC]"}`}>
                  <Icon size={17} />
                  {leftOpen && <span className="flex-1">{tab.label}</span>}
                  {leftOpen && active && <ChevronRight size={14} />}
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="min-h-0 min-w-0 flex-1 overflow-hidden border-l border-[#141414] bg-[#1B1B1B] p-3">
          <GmaOpenContext.Provider value={openContext}>
            <div className={activeTab === "sprites" ? "h-full" : "hidden h-full"}>
              <WorkspaceTab component={SpritesTab} {...spriteActions} active={activeTab === "sprites"} />
            </div>
            <div className={activeTab === "scripts" ? "h-full" : "hidden h-full"}><WorkspaceTab component={ScriptsTab} active={activeTab === "scripts"} /></div>
            <div className={activeTab === "objects" ? "h-full" : "hidden h-full"}><WorkspaceTab component={ObjectsTab} active={activeTab === "objects"} openRequest={openObjectRequest} /></div>
            <div className={activeTab === "shaders" ? "h-full" : "hidden h-full"}><WorkspaceTab component={ShadersTab} active={activeTab === "shaders"} /></div>
            <div className={activeTab === "sounds" ? "h-full" : "hidden h-full"}><WorkspaceTab component={SoundsTab} active={activeTab === "sounds"} /></div>
            <div className={activeTab === "fonts" ? "h-full" : "hidden h-full"}><WorkspaceTab component={FontsTab} active={activeTab === "fonts"} /></div>
            <div className={activeTab === "included-files" ? "h-full" : "hidden h-full"}><WorkspaceTab component={IncludedFilesTab} active={activeTab === "included-files"} /></div>
            <div className={activeTab === "paths" ? "h-full" : "hidden h-full"}><WorkspaceTab component={PathsTab} active={activeTab === "paths"} /></div>
            <div className={activeTab === "animcurves" ? "h-full" : "hidden h-full"}><WorkspaceTab component={AnimCurvesTab} active={activeTab === "animcurves"} /></div>
            <div className={activeTab === "tilesets" ? "h-full" : "hidden h-full"}><WorkspaceTab component={TilesetsTab} active={activeTab === "tilesets"} /></div>
            <div className={activeTab === "timelines" ? "h-full" : "hidden h-full"}><WorkspaceTab component={TimelinesTab} active={activeTab === "timelines"} /></div>
            <div className={activeTab === "extensions" ? "h-full w-full min-w-0 overflow-hidden" : "hidden h-full w-full min-w-0"}><WorkspaceTab component={ExtensionsTab} active={activeTab === "extensions"} /></div>
            <div className={activeTab === "particles" ? "h-full w-full min-w-0 overflow-hidden" : "hidden h-full w-full min-w-0"}><WorkspaceTab component={ParticleSystemsTab} active={activeTab === "particles"} /></div>
            <div className={activeTab === "sequences" ? "h-full w-full min-w-0 overflow-hidden" : "hidden h-full w-full min-w-0"}><WorkspaceTab component={SequencesTab} active={activeTab === "sequences"} /></div>
            <div className={activeTab === "models3d" ? "h-full w-full min-w-0 overflow-hidden" : "hidden h-full w-full min-w-0"}><WorkspaceTab component={Models3DTab} active={activeTab === "models3d"} flushRef={modelFlush} openRequest={openModelRequest} /></div>
            <div className={activeTab === "rooms" ? "h-full" : "hidden h-full"}><WorkspaceTab component={RoomsTab} active={activeTab === "rooms"} flushRef={roomFlush} /></div>
            {PIXEL_ART_TAB_ENABLED && <div className={activeTab === "pixel" ? "h-full" : "hidden h-full"}><WorkspaceTab component={PixelArtTab} active={activeTab === "pixel"} baseUrl={baseUrl} apiKey={apiKey} {...spriteActions} /></div>}
            <div className={activeTab === "agent" ? "h-full" : "hidden h-full"}><WorkspaceTab component={AgentTab} planOnly={planOnly} setPlanOnly={setPlanOnly} planRevision={planRevision} active={activeTab === "agent"} initialPrompt={agentPrompt} initialAttachedPaths={agentInitialAttachedPaths} onConnectionSettings={openConnectionSettings} /></div>
          </GmaOpenContext.Provider>
        </main>

          {rightOpen && <GamePlanPanel project={workspace.activeProject.name} revision={planRevision} onPlan={startPlanning} onClose={closePlanPanel} />}
        </div>

        {outputOpen && (
          <>
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="horizontal"
              aria-label="Output 창 높이 조절"
              aria-valuemin={OUTPUT_MIN_HEIGHT}
              aria-valuemax={outputMaxHeight}
              aria-valuenow={effectiveOutputHeight}
              data-dragging={resizingOutput ? "true" : "false"}
              className="gm-event-splitter-row"
              title="드래그하여 Output 높이 조절 (더블클릭: 기본 높이)"
              onPointerDown={startOutputResize}
              onKeyDown={handleOutputResizeKeyDown}
              onDoubleClick={resetOutputHeight}
            />
            <section
              style={{ height: `${effectiveOutputHeight}px` }}
              className="flex shrink-0 flex-col bg-[#222222]"
            >
              <div className="flex h-9 shrink-0 items-center border-b border-[#141414] px-3">
                <Terminal size={14} className="mr-2 text-[#9E9E9E]" />
                <h2 className="text-xs font-bold text-[#DCDCDC]">Output</h2>
                {gameStatus.status === "error" && (
                  <button type="button" onClick={sendLogToAgent} className="ml-3 rounded-[2px] border border-[#763535] bg-[#BE4141]/20 px-2 py-1 text-[10px] font-bold text-[#E6A0A0] hover:bg-[#BE4141]/30">
                    에러를 Agent에게 보내기
                  </button>
                )}
                <span className="ml-auto font-mono text-[10px] text-[#6E6E6E]">
                  {gameStatus.status}{gameStatus.lastExitCode !== null ? ` · exit ${gameStatus.lastExitCode}` : ""}
                </span>
                <button type="button" onClick={() => setOutputOpen(false)} className="ml-2 rounded-[2px] px-2 py-1 text-[10px] text-[#9E9E9E] hover:bg-[#333333] hover:text-[#DCDCDC]">
                  접기
                </button>
              </div>
              <div
                ref={outputContainerRef}
                onScroll={handleOutputScroll}
                className="relative min-h-0 flex-1 overflow-y-auto bg-[#1E1E1E] px-3 py-2 font-mono text-[11px] leading-5 text-[#DCDCDC]"
              >
                {gameLogs.length === 0 ? (
                  <p className="text-[#6E6E6E]">게임 빌드 및 실행 로그가 여기에 표시됩니다.</p>
                ) : gameLogs.map((line, index) => {
                  const isErrorLine = /\[stderr\]|compile\s+errors?|compilation\s+failed|\b(?:fatal|failed|exception)\b|push\s*::|at gml_/i.test(line)
                    || (/\berror\b/i.test(line) && !/\b0\s+error(?:\(s\)|s)?\b/i.test(line));
                  return (
                    <div key={`${index}-${line}`} className={isErrorLine ? "text-[#F28B82] bg-[#3A2222]/60" : ""}>{line}</div>
                  );
                })}
                <div ref={outputEndRef} />
                {showScrollBottom && (
                  <button
                    type="button"
                    onClick={scrollOutputToBottom}
                    className="sticky bottom-1 ml-auto mr-1 flex items-center gap-1 rounded-[3px] border border-[#555555] bg-[#2A2A2A] px-2 py-1 text-[10px] text-[#DCDCDC] shadow"
                  >
                    ↓ 맨 아래로
                  </button>
                )}
              </div>
            </section>
          </>
        )}
      </div>

      {showErrorModal && gameStatus?.lastError && (
        <div
          className="fixed inset-0 z-[60] grid place-items-center bg-[#101010]/75 p-4"
          role="dialog"
          aria-modal="true"
          onClick={dismissErrorModal}
        >
          <section
            className="flex max-h-[75vh] w-full max-w-3xl flex-col overflow-hidden rounded-[4px] border border-[#7A3535] bg-[#282828] shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-center gap-2 border-b border-[#513131] bg-[#3A2222] px-4 py-3">
              <AlertTriangle size={16} className="text-[#F28B82]" />
              <h2 className="flex-1 text-sm font-bold text-[#F8CCCC]">GameMaker Code Error</h2>
              <button type="button" onClick={() => { navigator.clipboard.writeText(gameStatus.lastError.rawTrace); }} className="flex items-center gap-1 rounded-[3px] border border-[#7A3535] px-2 py-1 text-[11px] text-[#F2B8B8] hover:bg-[#553030]">
                <Copy size={12} /> 복사
              </button>
              <button type="button" onClick={dismissErrorModal} className="grid h-7 w-7 place-items-center rounded-[3px] text-[#F2B8B8] hover:bg-[#553030]" title="닫기">
                <X size={15} />
              </button>
            </header>
            <div className="overflow-y-auto p-4">
              <div className="rounded-[3px] border border-[#7A3535] bg-[#3A2222]/60 px-3 py-2 text-sm font-bold text-[#F28B82]">
                {gameStatus.lastError.summary}
              </div>
              {/\bgml_(?:Object|Script)_([A-Za-z0-9_]+)/i.test(gameStatus.lastError.rawTrace) && (
                <div className="mt-3 text-[11px] text-[#C9A6A6]">
                  문제 위치: {(() => {
                    const symbol = gameStatus.lastError.rawTrace.match(/\bgml_Object_([A-Za-z0-9_]+)/i)?.[1];
                    if (!symbol) return gameStatus.lastError.rawTrace.match(/\bgml_(?:Object|Script)_([A-Za-z0-9_]+)/i)?.[0];
                    const eventMatch = symbol.match(/^(.+?)_(Create|Destroy|CleanUp|PreCreate|Alarm|Step|Collision|Draw|Other|Mouse|Keyboard|KeyPress|KeyRelease|Gesture)_(.+)$/i);
                    if (eventMatch) return formatGmFileLabel(`objects/${eventMatch[1]}/${eventMatch[2]}_${eventMatch[3]}.gml`);
                    return symbol;
                  })()}
                </div>
              )}
              <pre className="mt-3 max-h-[45vh] overflow-auto whitespace-pre-wrap rounded-[3px] border border-[#424242] bg-[#1E1E1E] p-3 font-mono text-[11px] leading-5 text-[#E6A0A0]">
                {gameStatus.lastError.rawTrace}
              </pre>
              <button type="button" onClick={sendLogToAgent} className="primary-button mt-3">
                <Bot size={15} /> 이 에러를 Project Agent로 보내기
              </button>
            </div>
          </section>
        </div>
      )}

      {cleanToast && (
        <div
          role="status"
          className={`fixed bottom-4 right-4 z-[100] flex max-w-[420px] items-center gap-3 rounded-[4px] border px-4 py-3 text-xs shadow-2xl transition-opacity duration-[180ms] ${
            cleanToast.type === "error"
              ? "border-[#A84B4B] bg-[#3A2424] text-[#F1A6A6]"
              : "border-[#36A364] bg-[#20352A] text-[#9DE0B8]"
          } ${cleanToastClosing ? "opacity-0" : "opacity-100"}`}
        >
          <span className="flex-1">{cleanToast.message}</span>
          <button
            type="button"
            onClick={closeCleanToast}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-[3px] text-current hover:bg-white/10"
            title="닫기"
            aria-label="토스트 닫기"
          >
            <X size={14} />
          </button>
        </div>
      )}


      <TextureGroupsModal
        open={showTextureGroups}
        onClose={() => setShowTextureGroups(false)}
      />

      {showPackageManager && (
        <Suspense fallback={null}>
          <PackageManagerModal
            open={showPackageManager}
            onClose={() => setShowPackageManager(false)}
          />
        </Suspense>
      )}

      {showWindowsBuild && (
        <Suspense fallback={null}>
          <WindowsBuildModal
            open={showWindowsBuild}
            onClose={() => setShowWindowsBuild(false)}
            gameStatus={gameStatus}
            gmCliAvailable={gmCliStatus?.available}
            onBuildStarted={() => {
              setDismissedErrorKey("");
              setShowErrorModal(false);
            }}
            onStatusChange={(next) => { if (next?.status) setGameStatus(next); }}
            onOpenOutput={() => setOutputOpen(true)}
          />
        </Suspense>
      )}

      <FloatingCodeHost />
      {liveWindow !== "closed" && !stale && LivePreview && <Suspense fallback={null}>
        <LivePreview workspace={workspace} minimized={liveWindow === "minimized"} setWindow={setLiveWindow}
          modalOpen={modalOpen} />
      </Suspense>}

      {showSettings && (
        <div className="fixed inset-0 z-50 grid place-items-center p-4" style={{ background: "var(--ui-backdrop, #141414cc)" }}>
          <form onSubmit={saveSettings} onChange={event => {
            if (event.target.name !== "colorTheme") event.currentTarget.dataset.settingsChanged = "true";
          }} className="max-h-[94dvh] w-full max-w-[760px] overflow-y-auto rounded-[4px] border border-[#424242] bg-[#282828] p-5">
            <ColorThemePicker />
            <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold"><CircleDot size={17} /> Connection settings</h2>
            <label className="mb-3 block text-xs font-bold text-[#9E9E9E]">SERVER_URL
              <input className="field mt-2" name="serverUrl" defaultValue={serverUrl} type="url" required />
            </label>
            <label className="block text-xs font-bold text-[#9E9E9E]">API KEY (별도 서버 전용)
              <input className="field mt-2" name="apiKey" type="password" defaultValue={apiKey} />
            </label>
            <GeminiSettings authenticated={authenticated} loading={checkingLogin} />
            <Axis3DSettings />
            <CodeEditorSettingsPanel />
            <div className="sticky -bottom-5 z-10 -mx-5 -mb-5 mt-4 flex justify-end gap-2 border-t border-[#424242] bg-[#282828] px-5 py-3">
              <button type="button" onClick={() => setShowSettings(false)} className="secondary-button">Cancel</button>
              <button type="submit" className="primary-button">Save settings</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
