import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Maximize2, Minimize2, Minus, Pause, Play, RotateCcw, StepForward, Volume2, VolumeX, X } from "lucide-react";
import { WINDOW_RESIZE_HANDLES } from "../components/floatingCode/floatingCodeStore";
import ResourceTreePicker from "../components/ResourceTreePicker";
import { explorerRequest } from "../components/resourceExplorerApi";
import { resourceItems } from "../utils/resourceItems";
import { useLiveWindow } from "./useLiveWindow";
import { LiveScreen, useLiveSession } from "./LiveScreen";
import "./live.css";

function Control({ label, icon: Icon, ...props }) {
  return <button type="button" title={label} aria-label={label} {...props}><Icon size={14}/></button>;
}

const CurrentRoomPicker = memo(function CurrentRoomPicker({ session, order, room, disabled }) {
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState(null);
  // Live snapshots intentionally defer room files. Only look up their virtual
  // folders when browsing, and never add rooms outside the live room order.
  useEffect(() => {
    if (!open || catalog?.order === order) return;
    const controller = new AbortController();
    const { signal } = controller;
    explorerRequest("/local/rooms", undefined, signal).then(data => {
      const folders = new Map(resourceItems(data.items).map(room => [room.name, room.folderPath]));
      if (!signal.aborted) setCatalog({ order, folders });
    }).catch(() => {
      if (!signal.aborted) setCatalog({ order, folders: new Map() });
    });
    return () => controller.abort();
  }, [open, order, catalog]);
  const rooms = useMemo(() => order.map(name => ({ name, folderPath: catalog?.folders.get(name) })), [order, catalog]);
  return <ResourceTreePicker kind="room" ariaLabel="라이브 현재 룸" placeholder="룸 이름 또는 폴더 경로 검색"
    items={rooms} selectedName={room} disabled={disabled || !room} loading={!catalog} onOpenChange={setOpen}
    onChange={name => { if (name && name !== room) session.current?.goToRoom(name); }}/>;
});

function VolumeControl({ session, volume = 0 }) {
  const [open, setOpen] = useState(false);
  const timer = useRef(null);
  const percent = Math.round(volume * 100);
  useEffect(() => () => clearTimeout(timer.current), []);
  function show() {
    clearTimeout(timer.current);
    setOpen(true);
  }
  function leave() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), 350);
  }
  return <div className="gma-live-volume" onPointerEnter={show} onPointerLeave={leave}
    onFocus={show} onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(":hover")) leave();
    }}
    onKeyDown={e => {
      if (open && e.key === "Escape") {
        e.stopPropagation();
        e.currentTarget.querySelector("button").focus();
        setOpen(false);
      }
    }}>
    <Control label={volume ? "소리 끄기" : "소리 켜기"} icon={volume ? Volume2 : VolumeX}
      title={undefined} aria-pressed={!!volume} aria-expanded={open} onClick={()=>void session.current?.sound()}/>
    {open && <div className="gma-live-volume-area">
      <div className="gma-live-volume-panel">
        <span>{percent}%</span>
        <input type="range" aria-label="라이브 음량" aria-orientation="vertical" aria-valuetext={percent+"%"}
          min="0" max="100" value={percent} onChange={e=>void session.current?.sound(e.target.valueAsNumber / 100)}
          onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}/>
      </div>
    </div>}
  </div>;
}

const labels = { online: "실시간 연결", offline: "재연결 중", connecting: "연결 중",
  retrying: "파일 감시 복구 중", hidden: "대기 중", stale: "프로젝트 전환됨" };
export default function LivePreview({ workspace, minimized, setWindow, modalOpen }) {
  const stage = useRef(null);
  const { normal, expanded, begin, toggleSize, windowProps } = useLiveWindow(minimized, modalOpen);
  const [view, setView] = useState({ connection:"connecting", playing:true, order:[], warnings:[], loading:true });
  const session = useLiveSession(stage, workspace.workspaceId, delta => {
    setView(current => ({ ...current, ...delta }));
  }, undefined, workspace.activeProject.yypPath);
  useEffect(() => {
    session.current?.setSuspended(minimized || modalOpen);
  }, [minimized, modalOpen, workspace.workspaceId]);
  const { config, status, error, connection, loading, playing } = view;
  const output = status?.output ?? config;
  const disabled = !status || loading || !!error || connection === "stale";
  const focused = status?.fields?.filter(([key]) => !key.startsWith("__")).slice(0, 40) ?? [];
  return <aside {...windowProps} role="dialog" aria-label="라이브 미리보기"
    data-state={error ? "error" : loading ? "loading" : "ready"} data-revision={view.applied}>
    <header onPointerDown={e => begin(e)} onDoubleClick={e => {
      if (!e.target.closest("button") && !minimized) toggleSize();
    }} onClick={e => {
      if (minimized && !e.target.closest("button")) setWindow("open");
    }}>
      <Activity size={15} color="#77dba6"/><strong>라이브 미리보기</strong><small className="gma-live-beta">BETA</small>
      <span className="gma-live-connection" data-link={connection}>{labels[connection]}</span>
      {minimized ? <Control label="라이브 복원" icon={Maximize2} onClick={() => setWindow("open")}/> : <>
        <Control label="라이브 최소화" icon={Minus} onClick={() => setWindow("minimized")}/>
        <Control label={expanded ? "작게 보기" : "크게 보기"} icon={expanded ? Minimize2 : Maximize2} onClick={toggleSize}/>
      </>}
      <Control label="라이브 닫기" icon={X} onClick={() => setWindow("closed")}/>
    </header>
    <div className="gma-live-tools">
      <span className="gma-live-room-label">현재 룸</span>
      <CurrentRoomPicker key={workspace.workspaceId} session={session} order={view.order}
        room={status?.room} disabled={disabled || status?.ended}/>
      <Control label={playing ? "라이브 일시정지" : "라이브 재생"} icon={playing ? Pause : Play}
        onClick={()=>session.current?.toggle()} disabled={disabled}/>
      <Control label="라이브 한 프레임" icon={StepForward} onClick={()=>session.current?.step()} disabled={disabled || status?.ended}/>
      <Control label="최신 파일로 다시 실행" icon={RotateCcw} onClick={()=>session.current?.reset()}/>
      <VolumeControl key={minimized || modalOpen ? "inactive" : "active"} session={session} volume={view.volume}/>
    </div>
      <LiveScreen stage={stage} />
    <div className="gma-live-information">
      <div className="gma-live-status">
        <strong title="현재 룸">{status?.room || workspace.activeProject.name}</strong>
        <span>{status ? status.frame+" f" : ""}</span>
        <span>{status?.backend}</span>
        <span>{config && output.width+"×"+output.height+" · "+config.fps+" Hz"}</span>
      </div>
      <div className="gma-live-line" aria-live="polite">
        {error ? (status ? "마지막 정상 화면을 유지합니다" : "미리보기를 시작하지 못했습니다") :
          loading ? "변경 사항을 불러오는 중…" :
          view.restartRequired ? <>{view.restartRequired} · <button type="button" className="gma-live-restart"
            onClick={()=>session.current?.reset()}>최신 파일로 다시 실행 필요</button></> :
          status?.ended ? "실행 종료" :
          view.action+" 반영 · "+view.elapsed+" ms · v"+view.applied}
      </div>
      {error && <div className="gma-live-error" role="alert">{error}</div>}
      {view.audioError && <div className="gma-live-error">{view.audioError}</div>}
      {view.saveError && <div className="gma-live-error" role="alert">{view.saveError}</div>}
      <p>게임 화면을 클릭하면 Tab과 단축키도 게임에 전달됩니다. 화면 밖을 클릭하면 해제됩니다.</p>
      <details>
        <summary>실행 상태 · 인스턴스 {status?.instances ?? 0} · 입자 {status?.particles ?? 0}</summary>
        <dl>{focused.map(([key,value])=><div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
        {status?.logs?.length>0 && <pre>{status.logs.join("\n")}</pre>}
      </details>
      {view.warnings.length>0 && <details>
        <summary>호환성 안내 {view.warnings.length}건</summary>
        {view.warnings.map((text,i)=><p key={i}>{text}</p>)}
      </details>}
    </div>
    {normal && WINDOW_RESIZE_HANDLES.map(([edge, className]) => (
      <div key={edge} data-resize={edge} aria-hidden="true" className={"absolute z-20 touch-none " + className}
        onPointerDown={e => begin(e, edge)}>
        {edge === "se" && <span className="h-2.5 w-2.5 border-b-2 border-r-2 border-[#7A7A7A]/70" />}
      </div>
    ))}
  </aside>;
}
