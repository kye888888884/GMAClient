import { ResourceEditorProvider, useResourceEditor } from "../editor-shell/ResourceEditorContext";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Box, Check, Clock3, FolderOpen, FolderPlus, Search, X } from "lucide-react";
import { beforeChange, workspaceDirty } from "../utils/useAutoSaveResource";
import { publishAgentChange } from "../utils/agentChanges";
import { bindWorkspace, flushMetadata, watchWorkspace, workspaceRequest } from "../utils/workspace";
import "./projectHub.css";
import AvoidanceLink from "./AvoidanceLink";

const timeFormat = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

function FolderField({ label, value, onChange, placeholder, browse }) {
  return <label className="hub-field">
    {label}
    <span className="flex gap-2">
      <input required value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} spellCheck={false} />
      <button type="button" onClick={() => browse(onChange)}><Search size={14} />폴더 찾기</button>
    </span>
  </label>;
}

async function saveEditors() {
  if (!await beforeChange()) return false;
  await flushMetadata();
  return true;
}

export function ProjectHub({ initial, onCancel, studio = false, flush = saveEditors }) {
  const dialog = useRef(null);
  const [state, setState] = useState(initial);
  const [projectPath, setPath] = useState("");
  const [parentDir, setParent] = useState("");
  const [projectName, setName] = useState("");
  const [upAxis, setUpAxis] = useState("+Z");
  const [include3dRuntime, setRuntime] = useState(false);
  const [error, setError] = useState(initial.startupError);
  const [busy, setBusy] = useState("");
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    let live = true;
    workspaceRequest("status").then(data => { if (live) setState(data); })
      .catch(e => { if (live) setError(e.message); });
    return () => { live = false; node.close(); };
  }, []);

  async function run(message, task) {
    if (busy) return;
    setBusy(message);
    setError("");
    try { await task(); }
    catch (e) { setError(e.message); }
    finally { setBusy(""); }
  }
  function browse(setFolder) {
    return run("폴더 선택 중…", async () => {
      const result = await workspaceRequest("browse-folder", {});
      if (!result.cancelled) setFolder(result.path);
    });
  }
  function activate(action, body) {
    return run(action === "create" ? "프로젝트 생성 중…" : "프로젝트 여는 중…", async () => {
      if (!await flush()) throw new Error("변경사항을 저장하지 못했습니다. 편집기로 돌아가 저장 상태를 확인하세요.");
      await workspaceRequest(action, body);
      // Recreate workers, lazy editors and module-level resource caches together.
      try { localStorage.setItem("gm_studio_activeTab", "sprites"); } catch {}
      window.location.reload();
    });
  }
  const open = path => activate("open", { projectPath: path.trim() });
  const active = initial.activeProject;
  return <dialog ref={dialog} className="project-hub" aria-labelledby="hub-heading"
    onCancel={event => { event.preventDefault(); if (active && !busy) onCancel(); }}>
    <div className="hub-shell">
      <header className="flex items-center gap-3">
        <img src="/GMAssistant_icon.svg" alt="" width="34" height="34" />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-[#ababab]">GMAssistant</p>
          <h1 id="hub-heading" className="text-xl font-semibold">{active ? "프로젝트 전환" : "프로젝트 허브"}</h1>
        </div>
        {studio ? <a className="hub-library" href="?library" target="_blank" rel="noreferrer">브라우저 보관함</a> : <AvoidanceLink />}
        {active && <button disabled={!!busy} onClick={onCancel} title={active.rootPath}>
          <span className="max-w-[30vw] truncate">{active.name}</span> 돌아가기 <X size={14} />
        </button>}
      </header>
      <div aria-live="polite" className="my-4 text-sm">
        {error ? <p role="alert" className="break-all text-[#ffa5a5]">{error}</p> : busy ?
          <p className="text-[#5cd68d]">{busy}</p> :
          <p title={state.gmPath || ""} className="flex items-center gap-1.5 text-xs text-[#bcbcbc]">
            {state.gmInstalled ? <><Check size={14} color="#5CD68D"/>GameMaker 설치 확인</> : "GameMaker를 찾지 못했습니다. 프로젝트 편집은 가능합니다."}
          </p>}
      </div>
      <fieldset disabled={!!busy} className="hub-grid">
        <div className="grid content-start gap-4">
          <form onSubmit={e => { e.preventDefault(); open(projectPath); }}>
            <h2><FolderOpen/>기존 프로젝트 열기</h2>
            <FolderField label="프로젝트 경로" value={projectPath} onChange={setPath} browse={browse} placeholder="폴더 또는 .yyp 파일 경로" />
            <button className="hub-action" disabled={!projectPath.trim()}>열기 <ArrowRight size={15}/></button>
          </form>
          <form onSubmit={e => { e.preventDefault(); activate("create", { projectName: projectName.trim(), parentDir: parentDir.trim(), include3dRuntime, upAxis }); }}>
            <h2><FolderPlus/>새 프로젝트 만들기</h2>
            <label className="hub-field">프로젝트 이름
              <input required value={projectName} onChange={e => setName(e.target.value)} placeholder="영문, 숫자, 밑줄" spellCheck={false} />
            </label>
            <FolderField label="생성 위치" value={parentDir} onChange={setParent} browse={browse} placeholder="상위 폴더 경로" />
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={include3dRuntime} onChange={e => setRuntime(e.target.checked)} />
              <Box size={15}/>GMA 3D 런타임 포함
            </label>
            {include3dRuntime && <label>높이 축
              <select className="field" value={upAxis} onChange={e=>setUpAxis(e.target.value)}>
                <option value="+Z">+Z 위 · XY 바닥 (기본)</option>
                <option value="-Y">−Y 위 · XZ 바닥 (기존)</option>
              </select>
            </label>}
            <button className="hub-action" disabled={!projectName.trim() || !parentDir.trim()}>생성 후 열기 <ArrowRight size={15}/></button>
          </form>
        </div>
        <section>
          <h2><Clock3/>최근 프로젝트</h2>
          {!state.recentProjects.length && <div className="hub-empty">
            <FolderOpen size={34} strokeWidth={1.3} />
            <p>아직 열어 본 프로젝트가 없습니다.</p>
          </div>}
          <ul>{state.recentProjects.map(item => <li key={item.yypPath}>
            <button className="hub-recent" title={item.yypPath} onClick={() => open(item.yypPath)}>
              <span className="flex items-center gap-2">
                <strong className="truncate text-sm">{item.name}</strong>
                {!item.exists ? <span className="shrink-0 text-[#ffb686]">경로 없음</span> :
                  active?.yypPath === item.yypPath && <span className="shrink-0 text-[#5cd68d]">열림</span>}
              </span>
              <span className="break-all text-[#bababa]">{item.rootPath}</span>
              <time className="text-[#999]" dateTime={item.lastOpenedAt}>
                {Number.isFinite(Date.parse(item.lastOpenedAt)) && timeFormat.format(new Date(item.lastOpenedAt))}
              </time>
            </button>
            <button type="button" className="hub-remove" title={item.name + " 최근 목록에서 제거"}
              onClick={() => run("목록 갱신 중…", async () => setState(await workspaceRequest("recent", { rootPath: item.rootPath }, "DELETE")))}>
              <X size={16}/>
            </button>
          </li>)}</ul>
        </section>
      </fieldset>
    </div>
  </dialog>;
}

export default function Workspace({ children }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    workspaceRequest("status").then(data => {
      if (!live) return;
      if (!data.workspaceId) throw new Error("새 GMA 클라이언트로 로컬 브리지를 다시 실행하세요.");
      bindWorkspace(data);
      setState(data);
    }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, []);
  if (!state) return <div className="grid h-screen place-content-center gap-4 bg-[#1b1b1b] text-sm text-[#ccc]">
    {error || "프로젝트 확인 중…"}
    {error && <button onClick={() => window.location.reload()}>다시 연결</button>}
  </div>;
  return <ResourceEditorProvider workspaceId={state.workspaceId}>
    <BoundWorkspace state={state}>{children}</BoundWorkspace>
  </ResourceEditorProvider>;
}

function BoundWorkspace({ state, children }) {
  const [show, setShow] = useState(false);
  const editors = useResourceEditor();
  const flush = async () => await editors.flushTabs() && await saveEditors();
  useEffect(() => watchWorkspace(state, {
    flush, dirty: () => editors.hasUnsavedTabs() || workspaceDirty(), studioSaved: publishAgentChange,
    stale: () => window.alert("다른 창에서 프로젝트를 바꿨습니다. 이 창의 초안을 복사한 뒤 새로고침하세요.")
  }), [state, editors]);
  return <>
    {state.activeProject && children(state, () => setShow(true))}
    {(!state.activeProject || show) && <ProjectHub initial={state} flush={flush} onCancel={() => setShow(false)}/>}
  </>;
}
