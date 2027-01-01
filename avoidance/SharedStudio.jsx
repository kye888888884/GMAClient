import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { FolderOpen, MoreHorizontal, Save, Check, LoaderCircle } from "lucide-react";
import StudioWorkspace from "./StudioWorkspace.jsx";
import "../studio/src/local/LocalStudio.css";
import { ProjectHub } from "../src/components/ProjectHub.jsx";
import { useResourceEditor } from "../src/editor-shell/ResourceEditorContext";
import { registry, gmaTabs } from "../src/editor-shell/registry";
import { publishAgentChange } from "../src/utils/agentChanges";
import { useStableHandlers } from "../src/utils/useStableHandlers";
import { same } from "../project/studioDocument.js";
import { StudioResourceContext } from "./StudioResources.jsx";
import { watchWorkspace } from "../src/utils/workspace.js";
import { StudioSession } from "./StudioSession.js";

function downloadDraft(session) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(session.current(),null,2)],{type:"application/json"}));
  const link = document.createElement("a");
  link.download = session.name+"-studio-draft.json";
  link.href = url;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function Toolbar({session,project,history,open}) {
  const dirty = useMemo(()=>session.dirty(project),[session,project,session.base]);
  const status = session.error ? "확인 필요" : session.saving ? "저장 중" : dirty ? "변경 있음" : "저장됨";
  return <div className="local-toolbar shared-toolbar">
    <button className="gm-icon project-select" title="프로젝트 전환" aria-label="프로젝트 전환" onClick={open}>
      <FolderOpen size={15}/><span>{session.name}</span>
    </button>
    <button className="gm-icon" aria-label="프로젝트 저장" title={status+" · Ctrl+S"} data-state={status}
      disabled={session.saving || !dirty} onClick={session.save}>
      {session.saving ? <LoaderCircle size={15}/> : dirty ? <Save size={15}/> : <Check size={15}/>}
    </button>
    <details onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false;}}>
      <summary className="gm-icon" title="프로젝트 메뉴"><MoreHorizontal size={16}/></summary>
      <div className="shared-menu" onClick={e=>{e.currentTarget.parentElement.open=false;}}>
        <span>{status}</span>
        {history}
        <button onClick={()=>downloadDraft(session)}>초안 내려받기</button>
        <button onClick={session.reload}>디스크 다시 읽기</button>
        <a href="/" target="_blank" rel="noreferrer">GMA 열기</a>
      </div>
    </details>
  </div>;
}

export default function SharedStudio({initial}) {
  const [,render] = useReducer(n=>n+1,0);
  const [session] = useState(()=>new StudioSession(initial,render));
  const [hub,showHub] = useState(false);
  const open = ()=>showHub(true);
  const editors = useResourceEditor();
  const flush = async () => await editors.flushTabs() && await session.flush();
  const navigation = useRef(0);
  const { openResource } = useStableHandlers({
    async openResource(ref) {
      if (!session.initial || !Object.hasOwn(registry, ref?.type) || typeof ref.name !== "string" || !ref.name) return;
      const request = ++navigation.current;
      // Keep external navigation synchronous with the user's click. An inline
      // code draft for this document must reach disk before a pane reads it.
      if (ref.type === "script" || ref.type === "shader" || ref.type === "object") {
        const item = project => project.gml[gmaTabs[ref.type]].find(entry => entry.name === ref.name);
        if (session.saving || !same(item(session.current()), item(session.base))) {
          if (!await session.flush() || request !== navigation.current || session.closed) return;
        }
      }
      return editors.openResource(ref);
    }
  });
  useEffect(() => {
    if (!initial.activeProject) return;
    const openEditor = ({ detail }) => void openResource(detail);
    window.addEventListener("gma:open-editor", openEditor);
    return () => window.removeEventListener("gma:open-editor", openEditor);
  }, [openResource, initial]);
  useEffect(()=>{
    const release = watchWorkspace(initial, {
      flush,dirty:()=>editors.hasUnsavedTabs() || session.dirty(),files:session.request,
      studioSaved: publishAgentChange,
      stale:()=>{ session.error="프로젝트가 바뀌었습니다. 초안을 내려받고 디스크에서 다시 읽어 주세요."; render(); }
    });
    const hotkey = event=>{
      if (!(event.ctrlKey || event.metaKey) || event.code!=="KeyS" || event.shiftKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest("dialog.studio-settings, .resource-quick-open, .resource-shell")) return;
      event.preventDefault();
      event.stopPropagation();
      // Commit a pending inspector input before the session takes its snapshot.
      if (event.target instanceof HTMLInputElement && event.target.closest(".studio-marker-inspector")) event.target.blur();
      if (!event.repeat) void session.save();
    };
    const warn = event=>{
      if (!session.discard && (session.dirty() || session.saving)) {
        event.preventDefault();
        event.returnValue=true;
      }
    };
    document.title = (session.name ? session.name+" · " : "")+"Avoidance Studio";
    window.addEventListener("keydown",hotkey,true);
    window.addEventListener("beforeunload",warn);
    session.start();
    return ()=>{
      release();
      session.close();
      window.removeEventListener("keydown",hotkey,true);
      window.removeEventListener("beforeunload",warn);
    };
  },[session,initial,editors]);

  return <>
    {session.initial ? <StudioResourceContext.Provider value={openResource}>
      <StudioWorkspace local={{
        initial:session.initial, rooms:session.order, attach:session.attach, save:session.save,
        roomInfo:session.snapshot.assets.rooms, provider:session.provider,
        toolbar:(project,history)=><Toolbar session={session} project={project} history={history} open={open}/>
      }}/>
    </StudioResourceContext.Provider> : <div className="shared-loading">
      {session.error || "GMA 프로젝트를 읽는 중…"}
      {session.error && <><button onClick={session.reload}>다시 읽기</button><button onClick={open}>프로젝트 전환</button></>}
    </div>}
    {session.error && session.initial && <div className="local-banner" role="alert">
      <span>{session.error}</span>
      <button onClick={()=>downloadDraft(session)}>초안 내려받기</button>
      <button onClick={session.reload}>디스크 다시 읽기</button>
    </div>}
    {(!initial.activeProject || hub) && <ProjectHub studio initial={initial} flush={flush} onCancel={()=>showHub(false)}/>}
  </>;
}
