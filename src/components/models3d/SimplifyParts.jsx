import { useLayoutEffect, useRef, useState } from "react";
import { Pentagon } from "lucide-react";

export default function SimplifyParts({editor}) {
  const {model,selection,busy,change}=editor;
  const ids=selection.objects;
  const [open,setOpen]=useState(false);
  const [preserve,setPreserve]=useState(true);
  const [preview,setPreview]=useState(null);
  const dialog=useRef(null);
  const disabled=busy || !ids.length || ids.some(i=>!model.parts[i]?.visible);

  useLayoutEffect(()=>{
    if (!open) return;
    if (disabled) { setOpen(false); return; }
    const node=dialog.current;
    node.showModal();
    return ()=>node.close();
  },[open,disabled]);

  useLayoutEffect(()=>{
    if (!open || disabled) return;
    let worker;
    setPreview(null);
    try {
      worker=new Worker(new URL("./simplifyMesh.worker.js",import.meta.url),{type:"module"});
      worker.onmessage=({data})=>{
        if (data.changed) {
          const parts=model.parts.slice();
          ids.forEach((index,i)=>{ parts[index]=data.result[i]; });
          if (new Blob([JSON.stringify({...model,parts})]).size>20*1024*1024) {
            setPreview({error:"단순화 결과가 모델 저장 한도(20MB)를 초과합니다."});
            return;
          }
          data.parts=parts;
        }
        setPreview(data);
      };
      worker.onerror=()=>setPreview({error:"단순화 도구를 불러오지 못했습니다."});
      worker.postMessage({parts:ids.map(i=>model.parts[i]),materials:model.materials,preserve});
    } catch {
      setPreview({error:"단순화 도구를 시작하지 못했습니다."});
    }
    return ()=>{
      if (worker) {
        worker.onmessage=worker.onerror=null;
        worker.terminate();
      }
    };
  },[open,disabled,model,ids,preserve]);

  function close() {
    setOpen(false);
    setPreview(null);
  }
  function apply() {
    if (!preview?.parts || disabled) return;
    change({parts:preview.parts},{...selection,items:[]});
    close();
  }
  return <>
    <button type="button" disabled={disabled} title="선택한 파츠 전체에서 같은 평면의 면을 합치고 직선 위의 불필요한 정점을 정리합니다."
      onClick={()=>{setPreserve(true);setOpen(true);}}><Pentagon/>폴리곤 단순화</button>
    {open && <dialog ref={dialog} aria-labelledby="m3-simplify-title" onCancel={close}>
      <div className="m3-stack m3-simplify">
        <h3 id="m3-simplify-title">폴리곤 단순화</h3>
        <p>{ids.length===1 ? model.parts[ids[0]]?.name : "선택한 파츠 "+ids.length+"개"} 전체에서 같은 평면의 면을 합칩니다. 모서리와 재질 경계는 유지합니다.</p>
        <label className="m3-check"><input type="checkbox" checked={preserve} onChange={e=>setPreserve(e.target.checked)}/>UV 경계 유지</label>
        {!preserve && <small className="m3-warning">합친 면의 UV를 다시 계산하므로 텍스처 배치가 달라질 수 있습니다.</small>}
        <div role="status" aria-live="polite">
          {!preview ? "계산 중…" : preview.error ? <span className="m3-warning">{preview.error}</span> :
            <>
              <table>
                <thead><tr><th>항목</th><th>현재</th><th>적용 후</th></tr></thead>
                <tbody>{[["faces","편집 면"],["vertices","정점"],["triangles","삼각형"]].map(([key,label])=>
                  <tr key={key}><th>{label}</th><td>{preview.before[key].toLocaleString()}</td>
                    <td className={preview.before[key]!==preview.after[key] ? "m3-green" : ""}>{preview.after[key].toLocaleString()}</td></tr>)}</tbody>
              </table>
              <small>{preview.changed ? preview.changed+"개 파츠 변경 · Ctrl+Z로 실행 취소" : "현재 설정에서 더 정리할 면이나 정점이 없습니다."}</small>
            </>}
        </div>
        <div className="m3-line justify-end">
          <button type="button" onClick={close}>취소</button>
          <button type="button" className="m3-primary" disabled={!preview?.parts || disabled} onClick={apply}>적용</button>
        </div>
      </div>
    </dialog>}
  </>;
}
