import { useLayoutEffect, useRef, useState } from "react";
import { Focus, Frame, Globe, Camera, Layers, Images, Box, Navigation } from "lucide-react";
import { createScene } from "./createScene";
import { isCamera } from "./instances";
import AxisGizmo from "./AxisGizmo";

export default function RoomViewport3D(props) {
  const [mode,setMode]=useState("translate");
  const [space,setSpace]=useState(()=>{
    try { return localStorage.getItem("gma_room3d_space")==="local"?"local":"world"; }
    catch { return "world"; }
  });
  const toggleSpace = () => setSpace(prev => {
    const next = prev === "local" ? "world" : "local";
    try { localStorage.setItem("gma_room3d_space", next); } catch {}
    return next;
  });
  const [reference,setReference]=useState(true);
  const [show2d,setShow2d]=useState(()=>{
    try { return localStorage.getItem("gma_room3d_show_2d")==="1"; }
    catch { return false; }
  });
  function toggle2d() {
    setShow2d(!show2d);
    try { localStorage.setItem("gma_room3d_show_2d",show2d?"0":"1"); } catch {}
  }
  const [wireframe,setWireframe]=useState(false);
  const [colliders,setColliders]=useState(false);
  const [easyMove,setEasyMove]=useState(()=>{
    try { return localStorage.getItem("gma_room3d_easy_move")==="1"; }
    catch { return false; }
  });
  const toggleEasyMove = () => setEasyMove(prev => {
    const next = !prev;
    try { localStorage.setItem("gma_room3d_easy_move", next ? "1" : "0"); } catch {}
    return next;
  });
  const plane=props.draft.floorPlane;
  const zUp=props.draft.upAxis==="+Z";
  const [showCamera,setShowCamera]=useState(false);
  const [error,setError]=useState("");
  const host=useRef(null), scene=useRef(null), current=useRef(null);
  const hud=useRef(null), marker=useRef(null), gizmo=useRef(null), marquee=useRef(null);
  const [projection,setProjection]=useState({ortho:false,axis:null});
  const available=props.draft.layers.some(layer=>layer.visible!==false && layer.instances?.some(isCamera));
  const preview=available && showCamera;
  const selIds=Array.isArray(props.selectedIds) && props.selectedIds.length
    ? props.selectedIds
    : (props.selected ? [props.selected] : []);
  const selectedIdSet=new Set(selIds);
  const selectedInstances=[];
  for (const l of props.draft.layers) {
    for (const i of l.instances ?? []) if (selectedIdSet.has(i.name)) selectedInstances.push(i);
  }
  const selectedCamera=selectedInstances.length>0 && selectedInstances.every(isCamera);
  const activeMode=selectedCamera && mode==="scale" ? "translate" : mode;
  current.current={...props,mode:activeMode,space,reference,show2d,colliders,wireframe,preview,easyMove};
  useLayoutEffect(()=>{
    setProjection({ortho:false,axis:null});
    try {
      const view=createScene(host.current,current,setMode,setError,hud.current,marker.current,gizmo,setProjection,marquee.current);
      scene.current=view;
      return ()=>{scene.current=null;view.dispose();};
    } catch (err) {setError("WebGL 2를 시작할 수 없습니다. "+err.message);}
  },[zUp]);
  useLayoutEffect(()=>{scene.current?.update(current.current);});
  useLayoutEffect(()=>{if (!available) setShowCamera(false);},[available]);
  const button="flex h-7 shrink-0 items-center gap-1 rounded border border-[#484e51] bg-[#303337] px-2 text-[10px] text-[#ddd] hover:bg-[#42464b] aria-pressed:border-[#479e71] aria-pressed:bg-[#254936] aria-pressed:text-[#9de6bb] disabled:opacity-40";
  return <section className="absolute inset-0 flex flex-col bg-[#191e23]">
    <header className="flex shrink-0 flex-wrap gap-1 border-b border-[#151515] bg-[#242627] p-1.5">
      <button type="button" className={button} aria-pressed={space==="local"} disabled={preview}
        title={space==="local"?"로컬 축 기준 (클릭 시 글로벌 전환 · 변환 중 축 키 두 번으로 전환)":"글로벌 축 기준 (클릭 시 로컬 전환 · 변환 중 축 키 두 번으로 전환)"}
        onClick={toggleSpace}>
        <Globe size={13}/>{space==="local"?"Local":"Global"}
      </button>
      <button type="button" className={button} title="선택 항목 맞추기 (F)" disabled={preview} onClick={()=>scene.current?.focus()}><Focus size={13}/>F</button>
      <button type="button" className={button} title="룸과 표시 중인 모델 및 에셋 전체 맞추기 (Shift+F)" disabled={preview} onClick={()=>scene.current?.focus(true)}>전체 맞춤</button>
      <div className="flex gap-0.5">
        <button type="button" className={button} aria-pressed={reference && !show2d} disabled={show2d}
          onClick={()=>setReference(!reference)} title={show2d?"2D 에셋 보기를 끄면 바닥 표시가 복원됩니다.":"배경과 타일 표시"}><Layers size={13}/>2D Floor</button>
        {(zUp?["XY","XZ"]:["XZ","XY"]).map(id=><button type="button" key={id} className={button+" !px-1.5"}
          title={id===(zUp?"XY":"XZ") ? "Floor ("+id+") · 수평 바닥" : "Backdrop ("+id+") · 수직 배경"}
          aria-pressed={plane===id} onClick={()=>{if (plane!==id) props.onPlane(id);}}>{id}</button>)}
      </div>
      <button type="button" className={button} aria-pressed={show2d} onClick={toggle2d}
        title="2D 오브젝트, 스프라이트와 타일을 레이어별 XY 평면에 표시합니다 (Z = Depth).">
        <Images size={13}/>2D 에셋 보기
      </button>
      <button type="button" className={button} aria-pressed={wireframe} onClick={()=>setWireframe(!wireframe)}
        title="와이어프레임으로 표시"><Frame size={13}/>Wireframe</button>
      <button type="button" className={button} aria-pressed={colliders} onClick={()=>setColliders(!colliders)}
        title="충돌 범위 표시 · 초록 AABB / 청록 Mesh"><Box size={13}/>Colliders</button>
      <button type="button" className={button} aria-pressed={easyMove} disabled={preview}
        title={easyMove ? "편한 이동 켜짐 · WASD/Space/Shift(Ctrl 10배) 이동 (클릭 시 기존 마우스 이동으로 전환)" : "편한 이동 꺼짐 · 기존 마우스 이동 (클릭 시 WASD/Space/Shift 이동 켜기)"}
        onClick={toggleEasyMove}>
        <Navigation size={13}/>편한 이동
      </button>
      <button type="button" className={button} aria-pressed={preview} disabled={!available} onClick={()=>setShowCamera(!preview)}
        title={available?"선택한 카메라 또는 첫 자동 적용 카메라":"3D 카메라를 먼저 배치하세요"}><Camera size={13}/>Camera Preview</button>
    </header>
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <div ref={host} className="absolute inset-0"/>
      {!preview && (
        <AxisGizmo
          ref={gizmo}
          zUp={zUp}
          projection={projection}
          onSelectAxis={(axis)=>scene.current?.alignAxis(axis)}
          onToggleOrtho={()=>scene.current?.toggleOrtho()}
        />
      )}
      <div ref={hud} hidden className="pointer-events-none absolute left-3 top-3 rounded bg-[#15191df0] px-3 py-2 text-[11px] text-[#ffdf85]">
        Vertex Snap (V): 기준 정점을 클릭해 대상 정점으로 드래그
      </div>
      <div ref={marker} hidden className="pointer-events-none absolute left-0 top-0 size-3 rounded-sm border-2 border-white shadow-[0_0_0_2px_#15191d]"/>
      <div ref={marquee} hidden className="pointer-events-none absolute z-20 box-border"/>
    </div>
    {!preview && <div className="pointer-events-none absolute bottom-10 left-3 flex gap-2 font-mono text-[11px]">
      <b className="text-[#ff7777]">+X</b><b className="text-[#6fdb95]">{zUp?"−Y Front":"−Y Up"}</b><b className="text-[#76abff]">{zUp?"+Z Up":"−Z Front"}</b>
    </div>}
    <div className="pointer-events-none absolute inset-x-2 bottom-2 flex justify-center text-[10px] text-[#c7d0d7]">
      <span className="rounded bg-[#15191dd9] px-2 py-1">{error || (preview?"Camera Preview":props.placement?
        (props.placement.model || props.placement.object || "3D Camera")+" · "+plane+" 클릭 배치 · Esc 해제":
        "드래그 선택(우하: 포함 / 좌상: 걸침) · Shift+클릭 다중 · G/R/S 변환 · V 정점 스냅 · "+(easyMove?"WASD/Space/Shift 이동(Ctrl 10배)":"휠클릭 회전 · 우클릭/Shift+휠 이동"))}</span>
    </div>
  </section>;
}
