import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search, Settings2, X } from "lucide-react";
import { previewSettings } from "../project/studioSettings.js";

function Role({title,items,value,change}) {
  return <label className="studio-role">{title}
    <select aria-label={title} value={value} onChange={e=>change(e.target.value)}>
      <option value="">지정 안 함</option>
      {items.map(name=><option key={name}>{name}</option>)}
    </select>
  </label>;
}

export function PreviewSettings({project,rooms,width,height,apply,save,close}) {
  const dialog = useRef(null);
  const [draft,setDraft] = useState(project.preview);
  const [search,setSearch] = useState("");
  const [error,setError] = useState("");
  const {objects} = project.gml;
  const names = useMemo(()=>objects.map(o=>o.name).sort((a,b)=>a.localeCompare(b)),[objects]);
  const selected = new Set(draft.hazards);
  const filtered = names.filter(n=>n.toLowerCase().includes(search.trim().toLowerCase()));
  const update = values=>setDraft(previewSettings({...draft,...values},objects,rooms));
  useLayoutEffect(()=>{
    const node = dialog.current;
    node.showModal();
    return ()=>node.close();
  },[]);
  const submit = (e,persist=false)=>{
    e.preventDefault();
    try {
      apply(previewSettings(draft,objects,rooms));
      if (persist) void save();
      close();
    } catch (reason) { setError(reason.message); }
  };
  return <dialog className="studio-settings" ref={dialog} aria-modal="true" aria-labelledby="preview-settings-title"
    onCancel={close} onClick={e=>{if (e.target===dialog.current) close();}}
    onKeyDown={e=>{
      if ((e.ctrlKey || e.metaKey) && e.code==="KeyS" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (!e.repeat) submit(e,true);
      }
    }}>
    <form onSubmit={submit}>
      <header>
        <Settings2 size={17}/>
        <h2 id="preview-settings-title">프리뷰 설정</h2>
        <span>{project.fps} FPS · {width} × {height}</span>
        <button type="button" aria-label="설정 닫기" onClick={close}><X size={16}/></button>
      </header>
      <fieldset>
        <legend>프리뷰 시작</legend>
        <label className="studio-role">초기화 룸
          <select aria-label="초기화 룸" value={draft.initRoom ?? ""} onChange={e=>update({initRoom:e.target.value})}>
            <option value="">없음 · 미리보기 룸에서 바로 시작</option>
            {rooms.map(name=><option key={name}>{name}</option>)}
          </select>
        </label>
        {draft.initRoom && <p>초기화 룸의 생성·시작 이벤트까지 실행하고 첫 Step 전에 미리보기 룸으로 이동합니다.</p>}
      </fieldset>
      <fieldset>
        <legend>오브젝트 연결</legend>
        <div className="studio-roles">
          <Role title="플레이어" items={names} value={draft.player} change={player=>update({player})}/>
          <Role title="게임 오버" items={names.filter(n=>n!==draft.player)} value={draft.gameOver} change={gameOver=>update({gameOver})}/>
        </div>
        <p>플레이어가 없고 게임 오버 오브젝트가 나타나면 사망으로 표시합니다.</p>
        <label><input type="checkbox" checked={draft.teleport} disabled={!draft.player}
          onChange={e=>update({teleport:e.target.checked})}/>Tab으로 플레이어를 커서 위치로 이동</label>
        <label><input type="checkbox" checked={draft.revive} disabled={!draft.player || !draft.gameOver}
          onChange={e=>update({revive:e.target.checked})}/>T로 게임 오버 오브젝트를 없애고 사망 위치에 플레이어 다시 생성</label>
      </fieldset>
      <fieldset>
        <legend>탄막 집계 <b>{selected.size}</b></legend>
        <div className="studio-search">
          <Search size={14}/><input type="search" aria-label="탄막 오브젝트 검색" placeholder="오브젝트 검색"
            value={search} onChange={e=>setSearch(e.target.value)}/>
          <button type="button" disabled={!selected.size} onClick={()=>update({hazards:[]})}>선택 해제</button>
        </div>
        <div className="studio-hazards">
          {filtered.map(name=><label key={name} title={name}>
            <input type="checkbox" checked={selected.has(name)} onChange={e=>update({hazards:e.target.checked ?
              [...draft.hazards,name] : draft.hazards.filter(n=>n!==name)})}/><span>{name}</span>
          </label>)}
          {!filtered.length && <p>해당하는 오브젝트가 없습니다.</p>}
        </div>
        <p>자식 오브젝트를 포함하며, 같은 인스턴스는 한 번만 셉니다.</p>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer>
        <span>변경 시 프리뷰가 다시 시작됩니다.<br/>Ctrl+S로 프로젝트에 설정을 저장하세요.</span>
        <button type="button" onClick={close}>취소</button>
        <button type="submit">적용</button>
      </footer>
    </form>
  </dialog>;
}
