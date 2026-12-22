import Workspace from "./components/ProjectHub";
import { publishAgentChange } from "./utils/agentChanges";
import { beforeChange, flushWorkspace, useSaveStatus } from "./utils/useAutoSaveResource";
import { hasEditingFocus } from "./utils/editorKeys";
import { backgroundJson, monitorGame, pollVisible, subscribeProject } from "./utils/localConnections";
import { initialAssetUrl } from "./utils/assetUrl";
import { TabActivity } from "./utils/tabActivity";
import { useStableHandlers } from "./utils/useStableHandlers";
import { memo, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { lazyPanel } from "./components/lazyPanel";
import {
  AudioLines,
  Box,
  Boxes,
  Braces,
  ChevronRight,
  CircleDot,
  Image,
  Settings,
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
import JobQueuePanel from "./components/JobQueuePanel";
import CodeEditorSettingsPanel from "./components/CodeEditorSettingsPanel";
import GeminiSettings from "./components/GeminiSettings";
import { saveGeminiSettings } from "./auth/gemini";
import { useAuth } from "./auth/AuthContext";
import { assetRequest, centralUrl } from "./auth/remote";
import AuthHeader from "./components/AuthHeader";
import { formatGmFileLabel } from "./utils/gmFileLabel";

const PixelArtTab = lazyPanel(() => import("./components/PixelArtTab"), "픽셀 아트");
const SpritesTab = lazyPanel(() => import("./components/SpritesTab"), "Sprites");
const ShadersTab = lazyPanel(() => import("./components/ShadersTab"), "쉐이더");
const ScriptsTab = lazyPanel(() => import("./components/ScriptsTab"), "Scripts");
const ObjectsTab = lazyPanel(() => import("./components/ObjectsTab"), "오브젝트");
const SoundsTab = lazyPanel(() => import("./components/SoundsTab"), "사운드");
const FontsTab = lazyPanel(() => import("./components/FontsTab"), "Fonts");
const PathsTab = lazyPanel(() => import("./components/PathsTab"), "Paths");
const AnimCurvesTab = lazyPanel(() => import("./components/AnimCurvesTab"), "Anim Curves");
const RoomsTab = lazyPanel(() => import("./components/RoomsTab"), "Rooms");
const TilesetsTab = lazyPanel(() => import("./components/TilesetsTab"), "Tilesets");
const TimelinesTab = lazyPanel(() => import("./components/TimelinesTab"), "타임라인");
const ExtensionsTab = lazyPanel(() => import("./components/ExtensionsTab"), "익스텐션");
const ParticleSystemsTab = lazyPanel(() => import("./components/ParticleSystemsTab"), "Particle Systems");
const SequencesTab = lazyPanel(() => import("./components/SequencesTab"), "Sequences");
const Models3DTab = lazyPanel(() => import("./components/Models3DTab"), "3D Models");
const IncludedFilesTab = lazyPanel(() => import("./components/IncludedFilesTab"), "Included Files");
const AgentTab = lazyPanel(() => import("./components/AgentTab"), "Project Agent");
const SpriteEditorWindow = lazyPanel(() => import("./components/SpriteEditorWindow"), "스프라이트 편집기");

// Defer the first mount, then retain each tab's draft, selection and undo history.
// Only the old and new tabs receive a changed active prop on navigation.
function WorkspaceSaveStatus() {
  const status = useSaveStatus();
  if (status === "idle") return null;
  return <button type="button" className="gm-save-status" data-state={status}
    aria-live="polite" title="지금 저장 (Ctrl+S)" onClick={() => void flushWorkspace()}>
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
  { id: "sprites", label: "Sprites", icon: Image },
  { id: "objects", label: "오브젝트", icon: Box },
  { id: "scripts", label: "Scripts", icon: FileCode2 },
  { id: "shaders", label: "쉐이더", icon: Braces },
  { id: "sounds", label: "사운드", icon: AudioLines },
  { id: "fonts", label: "Fonts", icon: Type },
  { id: "included-files", label: "Included Files", icon: FolderOpen },
  { id: "paths", label: "Paths", icon: Route },
  { id: "animcurves", label: "Anim Curves", icon: Activity },
  { id: "tilesets", label: "Tilesets", icon: Grid3X3 },
  { id: "timelines", label: "타임라인", icon: Clock3 },
  { id: "extensions", label: "익스텐션", icon: Puzzle },
  { id: "particles", label: "Particle Systems", icon: Sparkles },
  { id: "sequences", label: "Sequences", icon: Activity },
  { id: "models3d", label: "3D Models", icon: Boxes },
  { id: "rooms", label: "Rooms", icon: Square },
  { id: "agent", label: "Project Agent", icon: Bot }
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
  const modelFlush = useRef(null);
  const roomFlush = useRef(null);
  const [activeTab, activateTab] = useState(() => {
    const saved = localStorage.getItem("gm_studio_activeTab")
      || localStorage.getItem("activeTab")
      || localStorage.getItem("gm_active_tab");
    return tabs.some(tab => tab.id === saved) ? saved : "sprites";
  });
  async function setActiveTab(next) {
    if (await beforeChange() && activeTab !== next) activateTab(next);
  }
  const { authenticated, loading: checkingLogin } = useAuth();
  const [serverUrl, setServerUrl] = useState(() =>
    initialAssetUrl(localStorage.getItem("gm_asset_serverUrl"), centralUrl)
  );
  const [apiKey, setApiKey] = useState(() => localStorage.getItem("gm_asset_apiKey") || "");
  const [showSettings, setShowSettings] = useState(false);
  const [online, setOnline] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [jobs, setJobs] = useState([]);
  const [syncStatus, setSyncStatus] = useState("Synchronizing...");
  const [recentFile, setRecentFile] = useState("");
  const [gmCliStatus, setGmCliStatus] = useState(null);
  const [leftOpen, setLeftOpen] = useState(() => localStorage.getItem("gm_studio_leftOpen") !== "false");
  const [rightOpen, setRightOpen] = useState(() => (localStorage.getItem("gm_studio_rightOpen") ?? String(window.innerWidth > 1440)) !== "false");
  const [gameStatus, setGameStatus] = useState({ status: "idle", lastExitCode: null, pid: null });
  const [gameLogs, setGameLogs] = useState([]);
  const [cleaning, setCleaning] = useState(false);
  const [cleanToast, setCleanToast] = useState(null);
  const [cleanToastClosing, setCleanToastClosing] = useState(false);
  const cleanToastTimerRef = useRef(null);
  const cleanToastFadeTimerRef = useRef(null);
  const [outputOpen, setOutputOpen] = useState(() => (localStorage.getItem("gm_studio_outputOpen") ?? String(window.innerHeight > 860)) !== "false");
  const [agentPrompt, setAgentPrompt] = useState("");
  const [agentInitialAttachedPaths, setAgentInitialAttachedPaths] = useState([]);
  const [showErrorModal, setShowErrorModal] = useState(false);
  const [dismissedErrorKey, setDismissedErrorKey] = useState("");
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [spriteEditorRequest, setSpriteEditorRequest] = useState(null);
  useEffect(() => {
    function save(event) {
      if (spriteEditorRequest && spriteFocusRef.current === "editor") return;
      if (hasEditingFocus(event) || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s" ||
        event.shiftKey || event.altKey || document.querySelector("dialog[open],[aria-modal=true]")) return;
      event.preventDefault();
      void flushWorkspace();
    }
    window.addEventListener("keydown", save);
    return () => window.removeEventListener("keydown", save);
  }, [spriteEditorRequest]);
  const spriteFocusRef = useRef("inspector");
  const closeSpriteEditor = useCallback(() => setSpriteEditorRequest(null), []);
  const outputEndRef = useRef(null);
  const outputContainerRef = useRef(null);
  const isAtBottomRef = useRef(true);
  const previousLogsRef = useRef([]);

  const baseUrl = serverUrl.trim().replace(/\/+$/, "");
  const canPoll = !rejected && (baseUrl === centralUrl ? authenticated : Boolean(apiKey && apiKey !== "dev-api-key" && baseUrl));

  useEffect(() => localStorage.setItem("gm_studio_leftOpen", String(leftOpen)), [leftOpen]);
  useEffect(() => localStorage.setItem("gm_studio_rightOpen", String(rightOpen)), [rightOpen]);
  useEffect(() => localStorage.setItem("gm_studio_outputOpen", String(outputOpen)), [outputOpen]);
  useEffect(() => localStorage.setItem("gm_studio_activeTab", activeTab), [activeTab]);

  function saveSettings(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!checkingLogin) saveGeminiSettings(form, authenticated);
    const url = String(form.get("serverUrl")).trim().replace(/\/+$/, "");
    const key = String(form.get("apiKey")).trim();
    setServerUrl(url);
    setApiKey(key);
    localStorage.setItem("gm_asset_serverUrl", url);
    localStorage.setItem("gm_asset_apiKey", key);
    setRejected(false);
    setShowSettings(false);
  }

  async function refresh(signal) {
    if (!canPoll) return;
    try {
      const response = await assetRequest(baseUrl, apiKey, "/api/jobs", { signal, priority: "low" });
      if (!response.ok) throw Object.assign(new Error("작업 목록 조회 실패"), { status: response.status });
      const data = await response.json();
      if (signal?.aborted) return;
      setOnline(true);
      setJobs(Array.isArray(data.jobs) ? data.jobs : []);
    } catch (error) {
      if (signal?.aborted) return;
      setOnline(false);
      if (error.status === 401) {
        setJobs([]);
        if (baseUrl !== centralUrl) setRejected(true);
      }
      if (signal) throw error;
    }
  }

  useEffect(() => {
    if (!canPoll) {
      setOnline(false);
      setJobs([]);
      return;
    }
    return pollVisible(refresh, 1000);
  }, [canPoll, baseUrl, apiKey]);

  useEffect(() => pollVisible(async signal => {
    const status = await backgroundJson("/api/local/gm-cli/status", signal);
    if (!signal.aborted) setGmCliStatus(status);
  }, 0, 65000), []);

  useEffect(() => subscribeProject(state => {
    if (state.workspaceId !== workspace.workspaceId) { setStale(true); return; }
    publishAgentChange(state);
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

  async function openSpriteEditor(sprite) {
    if (!sprite?.name || !await beforeChange()) return;
    spriteFocusRef.current = "editor";
    setSpriteEditorRequest({
      id: `${Date.now()}-${sprite.name}`,
      name: sprite.name,
      width: sprite.width,
      height: sprite.height,
      frameCount: sprite.frameCount,
      mtime: sprite.mtime
    });
  }

  const spriteActions = useStableHandlers({ attachSpriteToAgent, openSpriteEditor });
  const { refreshJobs } = useStableHandlers({ refreshJobs: () => refresh() });
  const activeTabMeta = tabs.find((tab) => tab.id === activeTab) || tabs[0];
  const activityCount = jobs.filter((job) => job.status === "done" || job.status === "running" || job.status === "queued" || job.status === "processing").length;

  return (
    <div className="h-screen overflow-hidden bg-[#1B1B1B] text-[#DCDCDC] flex flex-col">
      {stale && <div role="alert" className="bg-[#563e22] p-2 text-center text-sm">
        다른 창에서 프로젝트를 전환했거나 브리지가 다시 시작되어 저장을 중지했습니다. 초안을 복사한 뒤
        <button className="ml-2 underline" onClick={() => window.location.reload()}>현재 프로젝트 열기</button>
      </div>}
      <header className="overflow-x-auto whitespace-nowrap h-[72px] shrink-0 border-b border-[#141414] bg-[#222222] px-4 flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex shrink-0 items-center justify-center gap-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center bg-transparent border border-transparent shadow-none">
              <img
                src="/GMAssistant_icon.svg"
                alt="GMAssistant"
                className="h-8 w-8"
              />
            </div>
            <div className="grid gap-1">
              <h1 className="max-w-[clamp(110px,13vw,240px)] truncate text-sm font-semibold leading-tight text-[#E6E6E6]"
                title={workspace.activeProject.yypPath}>{workspace.activeProject.name}</h1>
              <button type="button" disabled={stale} onClick={switchProject}
                className="text-left text-xs text-[#5CD68D] hover:underline focus-visible:underline">프로젝트 전환</button>
            </div>
          </div>
          {gameStatus.status === "building" || gameStatus.status === "cleaning" ? (
            <button type="button" disabled className="flex h-9 items-center gap-2 rounded-[3px] border border-[#424242] bg-[#333333] px-3 text-xs text-[#9E9E9E]">
              <Loader2 size={14} className="animate-spin" /> {gameStatus.status === "cleaning" ? "정리 중..." : "빌드 중..."}
            </button>
          ) : gameStatus.status === "running" ? (
            <button type="button" onClick={stopGame} className="flex h-9 items-center gap-2 rounded-[3px] border border-[#763535] bg-[#A84343] px-3 text-xs font-bold text-white hover:bg-[#BE4141]">
              <Square size={13} fill="currentColor" /> 중지
            </button>
          ) : (
            <button type="button" onClick={(event) => runGame(event.shiftKey)} disabled={gmCliStatus?.available === false || gmCliStatus?.yypPath == null || cleaning || gameStatus.status === "cleaning" || gameStatus.status === "running" || gameStatus.status === "building"} title="Shift+클릭: Clean 후 실행" className="flex h-9 items-center gap-2 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-3 text-xs font-bold text-white hover:bg-[#36A364] disabled:cursor-not-allowed disabled:opacity-50">
              <Play size={14} fill="currentColor" /> 게임 실행
            </button>
          )}
          <button
            type="button"
            onClick={cleanBuildCache}
            disabled={cleaning || gameStatus.status === "running" || gameStatus.status === "building" || gameStatus.status === "cleaning"}
            title="빌드 및 런타임 캐시 전체 초기화 (다음 실행 시 런타임 재다운로드 필요)"
            className="flex h-9 items-center gap-2 rounded-[3px] border border-[#424242] bg-[#333333] px-3 text-xs text-[#DCDCDC] hover:bg-[#3D3D3D] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cleaning || gameStatus.status === "cleaning" ? (
              <><Loader2 size={14} className="animate-spin" /> 정리 중...</>
            ) : (
              <><Eraser size={14} /> Clean</>
            )}
          </button>
          <button type="button" onClick={() => setOutputOpen((open) => !open)} className={`relative flex h-9 items-center gap-2 rounded-[3px] border px-3 text-xs ${outputOpen ? "border-[#36A364] bg-[#333333] text-[#DCDCDC]" : "border-[#424242] bg-[#333333] text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-[#DCDCDC]"}`}>
            <Terminal size={14} /> Output
            {gameStatus.status === "error" && <span className="h-1.5 w-1.5 rounded-full bg-[#BE4141]" />}
          </button>
          <div className="hidden xl:block max-w-[9vw] 2xl:max-w-[20vw] truncate rounded-[2px] border border-[#424242] bg-[#2B2B2B] px-3 py-1.5 text-xs text-[#9E9E9E]">
            <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[#36A364]" />
            {syncStatus}{recentFile ? ` · ${formatGmFileLabel(recentFile)}` : ""}
          </div>
        </div>
        <div className="hidden min-w-0 flex-1 items-center justify-center lg:flex">
          <div className="flex max-w-[420px] items-center gap-2 truncate rounded-[3px] border border-[#424242] bg-[#282828] px-3 py-2 text-xs">
            <span className="hidden 2xl:inline font-bold text-[#5CD68D]">CREATORS</span>
            <span className="hidden 2xl:inline text-[#6E6E6E]">·</span>
            <span className="truncate text-[#DCDCDC]">{activeTabMeta.label}</span>
            <WorkspaceSaveStatus/>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <AuthHeader />
          <div className="hidden 2xl:block rounded-[2px] border border-[#424242] bg-[#2B2B2B] px-3 py-1.5 text-xs text-[#9E9E9E]">
            <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[#36A364]" />
            gm-cli {gmCliStatus?.available ? `ready · ${gmCliStatus.version}` : "unavailable"}
          </div>
          <div className="flex items-center gap-2 rounded-[2px] border border-[#424242] bg-[#2B2B2B] px-3 py-1.5 text-xs text-[#9E9E9E]">
            <span className={`h-1.5 w-1.5 rounded-full ${!canPoll ? "bg-[#aaa]" : online ? "bg-[#36A364]" : "bg-[#BE4141]"}`} />
            {!canPoll ? checkingLogin ? "연결 확인 중" : baseUrl === centralUrl ? "작업 목록 · 로그인 필요" : "API 키 확인 필요" : online ? "Server online" : "Server offline"}
          </div>
          <button
            type="button"
            onClick={() => setRightOpen((open) => !open)}
            className="relative grid h-9 w-9 place-items-center rounded-[3px] border border-[#424242] bg-[#333333] text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-[#DCDCDC]"
            title={rightOpen ? "ACTIVITY 패널 접기" : "ACTIVITY 패널 펼치기"}
          >
            {rightOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
            {!rightOpen && activityCount > 0 && (
              <span className="absolute -right-1 -top-1 grid min-w-4 place-items-center rounded-[2px] bg-[#2D8A56] px-1 text-[9px] font-bold text-white">{activityCount}</span>
            )}
          </button>
          <button onClick={() => setShowSettings(true)} className="grid h-9 w-9 place-items-center rounded-[3px] border border-[#424242] bg-[#333333] text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-[#DCDCDC]" title="Settings">
            <Settings size={17} />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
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

        <main onPointerDownCapture={() => { spriteFocusRef.current = "inspector"; }} className="min-h-0 min-w-0 flex-1 overflow-hidden border-l border-[#141414] bg-[#1B1B1B] p-3">
          <div className={activeTab === "sprites" ? "h-full" : "hidden h-full"}
            onPointerDownCapture={() => { spriteFocusRef.current = "inspector"; }}
            onFocusCapture={() => { spriteFocusRef.current = "inspector"; }}>
            <WorkspaceTab component={SpritesTab} {...spriteActions} active={activeTab === "sprites"} />
          </div>
          <div className={activeTab === "scripts" ? "h-full" : "hidden h-full"}><WorkspaceTab component={ScriptsTab} active={activeTab === "scripts"} /></div>
          <div className={activeTab === "objects" ? "h-full" : "hidden h-full"}><WorkspaceTab component={ObjectsTab} active={activeTab === "objects"} /></div>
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
          <div className={activeTab === "models3d" ? "h-full w-full min-w-0 overflow-hidden" : "hidden h-full w-full min-w-0"}><WorkspaceTab component={Models3DTab} active={activeTab === "models3d"} flushRef={modelFlush} /></div>
          <div className={activeTab === "rooms" ? "h-full" : "hidden h-full"}><WorkspaceTab component={RoomsTab} active={activeTab === "rooms"} flushRef={roomFlush} /></div>
          {PIXEL_ART_TAB_ENABLED && <div className={activeTab === "pixel" ? "h-full" : "hidden h-full"}><WorkspaceTab component={PixelArtTab} active={activeTab === "pixel"} baseUrl={baseUrl} apiKey={apiKey} refreshJobs={refreshJobs} {...spriteActions} /></div>}
          <div className={activeTab === "agent" ? "h-full" : "hidden h-full"}><WorkspaceTab component={AgentTab} active={activeTab === "agent"} initialPrompt={agentPrompt} initialAttachedPaths={agentInitialAttachedPaths} onConnectionSettings={() => setShowSettings(true)} /></div>
        </main>

        <JobQueuePanel jobs={jobs} baseUrl={baseUrl} open={rightOpen} />
        </div>

        {outputOpen && (
          <section className="h-[220px] shrink-0 border-t border-[#141414] bg-[#222222]">
            <div className="flex h-9 items-center border-b border-[#141414] px-3">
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
              className="relative h-[181px] overflow-y-auto bg-[#1E1E1E] px-3 py-2 font-mono text-[11px] leading-5 text-[#DCDCDC]"
            >
              {gameLogs.length === 0 ? (
                <p className="text-[#6E6E6E]">게임 빌드 및 실행 로그가 여기에 표시됩니다.</p>
              ) : gameLogs.map((line, index) => (
                <div key={`${index}-${line}`} className={/\[stderr\]|error|fatal|failed|exception|compile|push\s*::|at gml_/i.test(line) ? "text-[#F28B82] bg-[#3A2222]/60" : ""}>{line}</div>
              ))}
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

      {spriteEditorRequest && (
        <Suspense fallback={null}>
          <SpriteEditorWindow
            baseUrl={baseUrl}
            apiKey={apiKey}
            openRequest={spriteEditorRequest}
            onCloseRequest={closeSpriteEditor}
            focusAreaRef={spriteFocusRef}
            modalOpen={showSettings || showErrorModal}
          />
        </Suspense>
      )}

      {showSettings && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-[#141414]/80 p-4">
          <form onSubmit={saveSettings} className="max-h-[94dvh] w-full max-w-[760px] overflow-y-auto rounded-[4px] border border-[#424242] bg-[#282828] p-5">
            <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold"><CircleDot size={17} /> Connection settings</h2>
            <label className="mb-3 block text-xs font-bold text-[#9E9E9E]">SERVER_URL
              <input className="field mt-2" name="serverUrl" defaultValue={serverUrl} type="url" required />
            </label>
            <label className="block text-xs font-bold text-[#9E9E9E]">API KEY (별도 서버 전용)
              <input className="field mt-2" name="apiKey" type="password" defaultValue={apiKey} />
            </label>
            <GeminiSettings authenticated={authenticated} loading={checkingLogin} />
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
