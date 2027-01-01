import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { replaceParts } from "./partBoolean.js";

const operations = [
  ["union","유니온","합집합","선택한 파츠를 하나로 합칩니다."],
  ["difference","빼기","차집합","처음 선택한 파츠에서 나머지 파츠를 모두 뺍니다."],
  ["intersection","교집합","공통 영역","모든 파츠가 겹치는 부분만 남깁니다."],
  ["xor","XOR","겹침 제거","짝수 개의 파츠가 겹치는 부분을 제거합니다."]
];

function BooleanIcon({op}) {
  // Two radius-8 circles with their shared chord at x=13.
  const left = "M13 3.07a8 8 0 1 0 0 13.86a8 8 0 0 1 0-13.86";
  const middle = "M13 3.07a8 8 0 0 0 0 13.86a8 8 0 0 0 0-13.86";
  return <svg viewBox="0 0 26 20" aria-hidden="true">
    <g fill="currentColor">
      {op!=="intersection" && <path d={left}/>}
      {(op==="union" || op==="xor") && <path transform="translate(26 0) scale(-1 1)" d={left}/>}
      {(op==="union" || op==="intersection") && <path d={middle}/>}
    </g>
    <g fill="none" stroke="currentColor" strokeOpacity=".65">
      <circle cx="9" cy="10" r="8"/><circle cx="17" cy="10" r="8"/>
    </g>
  </svg>;
}

export default function PartBooleanPanel({editor}) {
  const {model,selection,busy,change,objectSelection} = editor;
  const {objects,editing} = selection;
  const [keep,setKeep] = useState(false);
  const [collapsed,setCollapsed] = useState(false);
  const [pending,setPending] = useState(false);
  const [error,setError] = useState("");
  const job = useRef(null);
  const drag = useRef(null);

  // Never apply an asynchronous result to a different selection or revision.
  useLayoutEffect(()=>{
    setPending(false);
    setError("");
    return ()=>{ job.current?.terminate(); job.current=null; };
  },[model,selection,busy]);

  if (editing || objects.length<2) return null;
  const selected = objects.map(i=>model.parts[i]);
  const base = selected[0].name || selected[0].type;
  const warning = selected.some(p=>!p.visible) ? "숨긴 파츠를 표시하거나 선택에서 빼세요."
    : selected.some(p=>p.type==="Plane" && !p.editableMesh) ? "평면은 제외하고 입체 파츠를 선택하세요." : "";

  function run(op) {
    if (job.current || busy || warning) return;
    const preserve = op==="difference" && keep;
    if (preserve && model.parts.length>=5000) return setError("원본을 유지하면 파츠가 5,000개를 초과합니다.");
    let worker;
    function finish({result,error}) {
      if (worker!==job.current) return;
      worker.terminate();
      job.current = null;
      setPending(false);
      if (error) return setError(error);
      const {parts,index} = replaceParts(model.parts,objects,result,preserve);
      if (new Blob([JSON.stringify({...model,parts})]).size>20*1024*1024) {
        return setError("연산 결과가 모델 저장 한도(20MB)를 초과합니다.");
      }
      change({parts},objectSelection([index]));
    }
    try {
      worker = new Worker(new URL("./partBoolean.worker.js",import.meta.url),{type:"module"});
      job.current = worker;
      worker.onmessage = event=>finish(event.data);
      worker.onerror = ()=>finish({error:"파츠 연산 도구를 불러오지 못했습니다."});
      worker.postMessage({parts:selected,op});
      setPending(true);
      setError("");
    } catch {
      worker?.terminate();
      job.current = null;
      setError("파츠 연산을 시작하지 못했습니다.");
    }
  }

  function startDrag(e) {
    if (e.button!==0 || e.target.closest("button")) return;
    const rect = e.currentTarget.parentElement.getBoundingClientRect();
    drag.current = {x:e.clientX-rect.left,y:e.clientY-rect.top};
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const panel = e.currentTarget.parentElement;
    const stage = panel.parentElement.getBoundingClientRect();
    panel.style.setProperty("--x", (e.clientX-stage.left-drag.current.x)+"px");
    panel.style.setProperty("--y", (e.clientY-stage.top-drag.current.y)+"px");
  }

  return <section className="m3-boolean" aria-label="파츠 연산" aria-busy={pending} data-collapsed={collapsed}>
    <div className="m3-line" onPointerDown={startDrag} onPointerMove={move}>
      <GripVertical size={14}/><h3 className="m3-grow">파츠 연산</h3>
      <small>{pending ? "계산 중…" : objects.length+"개 선택"}</small>
      <button type="button" aria-expanded={!collapsed} title={collapsed ? "파츠 연산 펼치기" : "파츠 연산 접기"}
        onClick={()=>setCollapsed(!collapsed)}>{collapsed ? <ChevronDown/> : <ChevronUp/>}</button>
    </div>
    {!collapsed && <>
      {operations.map(([op,label,detail,title])=>
        <button key={op} type="button" title={title} disabled={busy || pending || !!warning} onClick={()=>run(op)}>
          <BooleanIcon op={op}/><span className="m3-grow">{label}</span><small>{detail}</small>
        </button>)}
      <div className="m3-line m3-base"><small>빼기 기준</small><strong className="m3-grow" title={base}>{base}</strong></div>
      <label className="m3-check" title="선택한 원본을 모두 숨겨 보관합니다. 오른쪽 목록에서 다시 표시할 수 있습니다.">
        <input type="checkbox" checked={keep} disabled={pending || busy} onChange={e=>setKeep(e.target.checked)}/>
        빼기 시 기존 파츠 유지
      </label>
      {keep && !warning && !error && <small>원본은 파츠 목록에 숨겨 둡니다.</small>}
      {(warning || error) && <small role="alert">{warning || error}</small>}
    </>}
  </section>;
}
