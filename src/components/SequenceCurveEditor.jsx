import { hasEditingFocus } from "../utils/editorKeys";
import { memo, useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Eye, EyeOff, ScanLine } from "lucide-react";
import { SequenceNumberInput as DeferredNumberInput, PropertyIcon } from "./SequencePropertyFields";
import { evaluateCurve } from "../utils/sequenceEval";
import { clamp, curveProperty, easePoints, embedded, moveHandle, movePoint, presets, storeCurve, toCurve, toKeys, withPoints } from "../utils/sequenceCurves";
import { replaceTrack, trackTree } from "../utils/sequenceTracks";
import { frameX, FRAME_INSET } from "../utils/sequenceTimeline";

const palette = ["#6caaff", "#ff797c"];
const types = ["Linear", "Smooth", "Bezier"];
const button = (selected) => "shrink-0 rounded px-1.5 py-1 text-[10px] font-medium disabled:opacity-35 " +
  (selected ? "bg-[#355a46] text-[#b5f1cd]" : "bg-[#303030] text-[#ddd] hover:bg-[#494949]");

export function useSequenceCurve({ active, sequence, index, track, length, changeDraft, showNotice }) {
  const [property, setProperty] = useState("position");
  const [channel, setChannel] = useState(0);
  const [point, select] = useState(null);
  const [hidden, setHidden] = useState([]);
  const [direction, setDirection] = useState("Out");
  const [fit, setFit] = useState(0);
  const params = useMemo(() => track?.tracks?.filter(curveProperty) || [], [track]);
  const param = params.find(t => t.name === property) || params[0];
  const curve = embedded(param);
  const axis = curve?.channels[channel] ? channel : 0;
  const points = curve?.channels[axis]?.points || [];
  const selected = points[point] ? point : null;
  const source = param?.keyframes?.Keyframes?.[0];
  const start = curve ? source.Key : 0;
  const span = curve ? source.Length : length;
  useLayoutEffect(() => {
    setChannel(0); select(null); setHidden([]); setFit(v=>v+1);
  }, [sequence, index, param?.name, !!curve]);
  const commit = (transform) => {
    if (!param) return;
    try {
      changeDraft(draft => {
        const parent = trackTree(draft).tracks[index];
        if (parent !== track) return draft;
        const tracks = parent.tracks.slice();
        tracks[tracks.indexOf(param)] = transform(param);
        return replaceTrack(draft,index,{ ...parent, tracks });
      });
    } catch (error) { showNotice(error.message); }
  };
  const save = next => commit(t => storeCurve(t,next,length));
  const edit = (next, target = axis) => save(withPoints(curve,target,next));
  const remove = () => {
    if (selected == null || !selected || selected === points.length-1) return;
    edit(points.filter((_,i) => i !== selected)); select(null);
  };
  useEffect(() => {
    if (!active) return;
    const onKey = e => {
      if (hasEditingFocus(e)) return;
      if (e.target?.closest?.("input,textarea,select,[contenteditable=true],[role=dialog]")) return;
      if (selected != null && ["Delete","Backspace"].includes(e.key)) { e.preventDefault(); remove(); }
      if (e.key === "Escape") select(null);
    };
    window.addEventListener("keydown",onKey);
    return () => window.removeEventListener("keydown",onKey);
  }, [active, selected, param, axis]);
  const preset = name => {
    try {
      const next = easePoints(points,selected,name,direction);
      save({ ...withPoints(curve,axis,next), function: 2 });
      setFit(v=>v+1);
      if (selected === points.length-1) select(next.length-1);
    } catch (e) { showNotice(e.message); }
  };
  const choose = i => { setChannel(i); select(null); };
  return useMemo(() => ({params,param,property,setProperty,curve,axis,points,selected,select,source,start,span,hidden,setHidden,
    direction,setDirection,fit,setFit,edit,remove,choose,preset,
    setFunction: value => { if (value !== curve.function) save({...curve,function:value}); },
    convert: () => commit(t=>curve ? toKeys(t) : toCurve(t,length))}),
  [params, property, channel, point, hidden, direction, fit, track, index, length, changeDraft, showNotice]);
}

export const EasingBar = memo(function EasingBar({ model:m }) {
  return <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[#151515] bg-[#242424] px-2 py-1">
    {types.map((name,i)=><button key={name} disabled={!m.curve} className={button(m.curve?.function===i)} onClick={()=>m.setFunction(i)}>{name}</button>)}
    <span className="mx-1 h-4 w-px bg-[#505050]"/>
    {["In","Out","In-Out"].map(name=><button key={name} className={button(m.direction===name)} onClick={()=>m.setDirection(name)}>Ease {name}</button>)}
    <span className="mx-1 h-4 w-px bg-[#505050]"/>
    {presets.map(name=><button key={name} className={button(false)} disabled={!m.points.length}
      title={name+" "+m.direction+" · "+(m.selected==null?"채널 전체":"선택 구간")} onClick={()=>m.preset(name)}>{name}</button>)}
  </div>;
});

export const CurveChannels = memo(function CurveChannels({ model:m }) {
  return <div className="min-h-0 flex-1 overflow-auto p-2 text-[11px] text-[#ccc]">
    {!m.param ? "스프라이트 트랙을 선택하세요." : <>
      <select aria-label="커브 속성" className="field h-7 w-full" value={m.param.name} onChange={e=>m.setProperty(e.target.value)}>
        {m.params.map(t=><option key={t.name}>{t.name}</option>)}
      </select>
      <div className="my-1 flex justify-between">
        <button className={button(true)} onClick={m.convert}>{m.curve?"Convert to Keys":"Convert to Curve"}</button>
        <button className={button(false)} disabled={!m.curve} onClick={()=>m.setFit(v=>v+1)}><ScanLine className="mr-1 inline" size={12}/>Fit Y</button>
      </div>
      {m.curve?.channels.map((ch,i)=><div key={i} style={{color:palette[i]}} className={"flex items-center gap-2 rounded px-2 py-1 "+(i===m.axis?"bg-[#393939]":"")}>
        <button title="채널 가시성" onClick={()=>m.setHidden(m.hidden.includes(i)?m.hidden.filter(v=>v!==i):[...m.hidden,i])}>
          {m.hidden.includes(i)?<EyeOff size={13}/>:<Eye size={13}/>}</button>
        <button className="flex-1 text-left" onClick={()=>m.choose(i)}>{ch.name} · {ch.points.length} pts</button>
      </div>)}
    </>}
  </div>;
});

export const CurveInspector = memo(function CurveInspector({model:m}) {
  const p = m.points[m.selected];
  const fixed = m.selected===0 || m.selected===m.points.length-1;
  return <div className="space-y-3 p-3 text-[11px] text-[#ccc]">
    <div className="flex items-center gap-1 font-semibold"><PropertyIcon name={m.param?.name}/>{m.param?.name} / {m.curve.channels[m.axis]?.name}</div>
    <div className="flex items-end gap-2">
      <label className="w-16">Function<DeferredNumberInput className="field mt-1 h-8 w-full" integer min={0} max={2}
        value={m.curve.function} onCommit={m.setFunction}/></label>
      <select aria-label="Curve type" className="field h-8 min-w-0 flex-1" value={m.curve.function} onChange={e=>m.setFunction(Number(e.target.value))}>
        {types.map((s,i)=><option value={i} key={s}>{s}</option>)}</select>
    </div>
    {p ? <>
      <label className="block">Frame (x)<DeferredNumberInput className="field mt-1 h-8 w-full" disabled={fixed} value={m.start+p.x*m.span}
        onCommit={v=>m.edit(movePoint(m.points,m.selected,(v-m.start)/m.span,p.y))}/></label>
      <label className="block">Value (y)<DeferredNumberInput className="field mt-1 h-8 w-full" value={p.y}
        onCommit={v=>m.edit(movePoint(m.points,m.selected,p.x,v))}/></label>
      <button disabled={fixed} className={button(false)} onClick={m.remove}>Delete point</button>
      <div>이징 적용 · {m.selected===m.points.length-1?"이전 구간":"다음 구간"}</div>
    </> : <div>이징 적용 · 활성 채널 전체</div>}
    <div className="leading-5 text-[#aaa]">곡선 더블클릭 · 포인트 추가<br/>Shift · 축 고정　 Alt · 핸들 분리<br/>휠 · Y 확대　 Ctrl + 휠 · 시간 확대<br/>휠 버튼 드래그 · 이동<br/>Space · 재생 / 일시정지</div>
  </div>;
});

function fitRange(curve) {
  let min=Infinity, max=-Infinity;
  for (const ch of curve.channels) for (const p of ch.points) {
    min=Math.min(min,p.y,p.y+p.tv0,p.y+p.tv1);
    max=Math.max(max,p.y,p.y+p.tv0,p.y+p.tv1);
  }
  const pad=Math.max(.5,(max-min)*.2);
  return { low:min-pad, high:max+pad };
}

export const CurveCanvas = memo(function CurveCanvas({ model, active, zoom, scrollRef, pause }) {
  const canvasRef=useRef(null), sizeRef=useRef({w:1,h:1});
  const range=useRef(null), drag=useRef(null), preview=useRef(null), invalidate=useRef(null);
  const latest=useRef(null);
  const coords=()=>{
    const {model:m,zoom:z}=latest.current;
    const {w,h}=sizeRef.current;
    const {low,high}=range.current;
    const offset=scrollRef.current.scrollLeft;
    const start=frameX(m.start,z)-offset, width=m.span*z;
    return {w,h,low,high, x:v=>start+v*width, y:v=>(high-v)*h/(high-low),
      time:x=>(x-start)/width, value:y=>high-y*(high-low)/h};
  };
  const draw=()=>{
    const canvas=canvasRef.current;
    if (!canvas || !range.current) return;
    const {model:m}=latest.current;
    const curve=preview.current || m.curve;
    const {w,h,low,high,x,y,time}=coords();
    const ratio=window.devicePixelRatio || 1;
    const width=Math.round(w*ratio),height=Math.round(h*ratio);
    if (canvas.width!==width) canvas.width=width;
    if (canvas.height!==height) canvas.height=height;
    const ctx=canvas.getContext("2d");
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.fillStyle="#191b1d";ctx.fillRect(0,0,w,h);
    ctx.font="10px monospace";
    const step=10**Math.floor(Math.log10((high-low)/4));
    const grid=step*[1,2,5,10].find(n=>n*step>=(high-low)/6);
    for(let k=0;k<8;k++){
      const v=(Math.ceil(low/grid)+k)*grid, py=y(v);
      if(py<0) break;
      ctx.fillStyle=Math.abs(v)<1e-10?"#535a5c":"#303437";ctx.fillRect(0,py,w,1);
      ctx.fillStyle="#939ca1";ctx.fillText(String(+v.toPrecision(5)),5,py-3);
    }
    const interval=Math.max(1,Math.ceil(40/latest.current.zoom))*latest.current.zoom;
    ctx.fillStyle="#ffffff0b";
    for(let px=(FRAME_INSET-scrollRef.current.scrollLeft)%interval;px<w;px+=interval) ctx.fillRect(px,0,1,h);
    for(let i=0;i<curve.channels.length;i++){
      if(m.hidden.includes(i))continue;
      const pts=curve.channels[i].points;
      ctx.strokeStyle=palette[i];ctx.globalAlpha=i===m.axis?1:.66;
      ctx.lineWidth=1.6;ctx.beginPath();
      const right=Math.min(w,x(1));
      for(let px=Math.max(0,x(0));px<=right+1;px++){
        const t=clamp(time(px),0,1);
        ctx.lineTo(x(t),y(evaluateCurve(curve,i,t)));
      }
      ctx.stroke();ctx.globalAlpha=1;
      pts.forEach((p,j)=>{
        const px=x(p.x),py=y(p.y), selected=i===m.axis&&m.selected===j;
        if(selected && curve.function===2){
          for(const side of [0,1]){
            if(side ? j===pts.length-1 : j===0)continue;
            const hx=x(p.x+p["th"+side]),hy=y(p.y+p["tv"+side]);
            ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(px,py);ctx.lineTo(hx,hy);ctx.stroke();
            ctx.save();ctx.translate(hx,hy);ctx.rotate(Math.PI/4);
            ctx.fillStyle="#f3cf80";ctx.fillRect(-3.5,-3.5,7,7);ctx.restore();
          }
        }
        ctx.beginPath();ctx.arc(px,py,selected?5:3.5,0,Math.PI*2);
        ctx.fillStyle=selected?"white":palette[i];ctx.fill();ctx.stroke();
      });
    }
  };
  useLayoutEffect(()=>{
    latest.current={model,zoom};
    invalidate.current?.();
  },[model.curve,model.axis,model.hidden,model.selected,model.start,model.span,zoom]);
  useLayoutEffect(()=>{
    range.current=fitRange(model.curve);
    invalidate.current?.();
  },[model.fit]);
  useLayoutEffect(()=>{
    drag.current=null;preview.current=null;
  },[model.curve,active]);
  useLayoutEffect(()=>{
    if(!active)return;
    const canvas=canvasRef.current, scroll=scrollRef.current;
    let req=0;
    const schedule=()=>{
      if(!req)req=requestAnimationFrame(()=>{req=0;draw();});
    };
    invalidate.current=schedule;
    const observer=new ResizeObserver(([entry])=>{
      sizeRef.current={w:Math.max(1,entry.contentRect.width),h:Math.max(1,entry.contentRect.height)};
      schedule();
    });
    observer.observe(canvas);
    const wheel=e=>{
      if(e.ctrlKey||e.metaKey)return;
      e.preventDefault();
      if(e.shiftKey || Math.abs(e.deltaX)>Math.abs(e.deltaY)) scroll.scrollLeft+=e.deltaX||e.deltaY;
      else{
        const {value,low,high}=coords(), pivot=value(e.clientY-canvas.getBoundingClientRect().top);
        const scale=e.deltaY>0?1.12:1/1.12;
        if((high-low)*scale<1e-7 || (high-low)*scale>1e12)return;
        range.current={low:pivot+(low-pivot)*scale, high:pivot+(high-pivot)*scale};
      }
      schedule();
    };
    canvas.addEventListener("wheel",wheel,{passive:false});
    scroll.addEventListener("scroll",schedule);
    schedule();
    return ()=>{cancelAnimationFrame(req);invalidate.current=null;observer.disconnect();
      canvas.removeEventListener("wheel",wheel);scroll.removeEventListener("scroll",schedule);};
  },[active]);
  const local=e=>{
    const rect=e.currentTarget.getBoundingClientRect();
    return {px:e.clientX-rect.left,py:e.clientY-rect.top};
  };
  const down=e=>{
    if(e.button!==0&&e.button!==1)return;
    const {px,py}=local(e),{x,y}=coords();
    const {axis,points,selected,curve}=model;
    const grab = target => {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      if (!target.pan) pause();
      drag.current={...target,px,py};
    };
    if(e.button===1){
      return grab({pan:true,range:range.current,left:scrollRef.current.scrollLeft});
    }
    const p=points[selected];
    if(p&&!model.hidden.includes(axis)&&curve.function===2){
      for(const side of [0,1]){
        if(side?selected===points.length-1:selected===0)continue;
        const hx=x(p.x+p["th"+side]),hy=y(p.y+p["tv"+side]);
        if(Math.hypot(px-hx,py-hy)<8 && Math.hypot(px-x(p.x),py-y(p.y))>4){
          return grab({axis,index:selected,side});
        }
      }
    }
    for(const i of [axis,...curve.channels.map((_,j)=>j).filter(j=>j!==axis)]){
      if(model.hidden.includes(i))continue;
      const index=curve.channels[i].points.findIndex(p=>Math.hypot(px-x(p.x),py-y(p.y))<8);
      if(index>=0){model.choose(i);model.select(index);return grab({axis:i,index});}
    }
    model.select(null);
  };
  const move=e=>{
    const d=drag.current;
    if(!d)return;
    const {px,py}=local(e),{time,value,h}=coords();
    if(d.pan){
      const dy=(py-d.py)*(d.range.high-d.range.low)/h;
      range.current={low:d.range.low+dy,high:d.range.high+dy};
      scrollRef.current.scrollLeft=d.left+d.px-px;
    }else{
      const pts=model.curve.channels[d.axis].points,p=pts[d.index];
      let tx=time(px),v=value(py);
      if(e.shiftKey&&d.side==null){
        if(Math.abs(px-d.px)>Math.abs(py-d.py))v=p.y;else tx=p.x;
      }
      const next=d.side==null ? movePoint(pts,d.index,tx,v) : moveHandle(pts,d.index,d.side,tx,v,e.altKey);
      preview.current=withPoints(model.curve,d.axis,next);
    }
    invalidate.current?.();
  };
  const finish=commit=>{
    const d=drag.current, next=preview.current;
    drag.current=null; preview.current=null;
    if(commit && d && next)model.edit(next.channels[d.axis].points,d.axis);
    invalidate.current?.();
  };
  const insert=e=>{
    const {px,py}=local(e),{time,y}=coords(), t=time(px);
    if(t<=0||t>=1)return;
    const hit=model.curve.channels.map((ch,i)=>({i,v:evaluateCurve(model.curve,i,t)}))
      .filter(o=>!model.hidden.includes(o.i)&&Math.abs(y(o.v)-py)<10)
      .sort((a,b)=>Math.abs(y(a.v)-py)-Math.abs(y(b.v)-py))[0];
    if(!hit)return;
    const pts=model.curve.channels[hit.i].points.slice();
    const index=pts.findIndex(p=>p.x>t);
    if(index<=0||pts.some(p=>Math.abs(p.x-t)<1e-6))return;
    pts.splice(index,0,{th0:(pts[index-1].x-t)/5,th1:(pts[index].x-t)/5,tv0:0,tv1:0,x:t,y:hit.v});
    model.edit(movePoint(pts,index,t,hit.v),hit.i);model.choose(hit.i);model.select(index);
  };
  return <canvas ref={canvasRef} aria-label="Animation curve editor" className="sticky left-0 block min-h-0 flex-1 touch-none cursor-crosshair"
    style={{width:"100cqw",height:0}} onPointerDown={down} onPointerMove={move} onPointerUp={()=>finish(true)}
    onLostPointerCapture={()=>finish(false)} onPointerCancel={()=>finish(false)} onDoubleClick={insert}/>;
});
