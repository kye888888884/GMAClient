import { placementCenter } from "../../../../avoidance/nativeProject.js";
import { useState } from 'react'
import { CodeXml, Copy, Plus, Trash2 } from 'lucide-react'
import { eventLabel, gmlEventLabels } from '../../types/gml'
import type { GmlObject, GmlPlacement } from '../../types/gml'
import type { TimelineMarker } from '../../types/timeline'
import { CommitNumberInput, CommitTextInput } from '../../ui/components/CommitInputs'
import { defaultLayer, objectDoc } from './editorModel'
import type { ResourceProps } from './Resources'

export function RoomPanel({ assets: a, project: p, doc, choose, commit, marker, setMarker, setSeed, seed }: ResourceProps & {
  marker?: TimelineMarker; setMarker: (name: string) => void; setSeed: (n: number) => void; seed: number
}) {
  const [object, setObject] = useState('')
  const [search, setSearch] = useState('')
  const room = a.rooms.find(r => r.name === p.room)
  const options = [...doc.objects].sort((a,b) => Number(p.objects.includes(b)) - Number(p.objects.includes(a)))
  const selected = options.find(o => o.name === object)?.name ?? doc.object?.name ?? options[0]?.name
  const instances = p.instances.map((item,index) => ({ item,index })).filter(i => i.item.room === p.room)
  const term = search.trim().toLowerCase()
  const shown = term ? instances.filter(({item}) =>
    [item.object,item.nativeId,item.layer].some(s => s?.toLowerCase().includes(term))) : instances
  function edit(index: number, changes: Partial<GmlPlacement>) {
    commit({ ...p, instances: p.instances.map((item,n) => index === n ? { ...item,...changes } : item) })
  }
  const append = (item: GmlPlacement) => commit({ ...p, instances: [...p.instances,item] }, { kind:'instance', index:p.instances.length })
  return <div className="gm-room-scroll">
    <div className="gm-line"><strong>룸 설정</strong><span>{room?.width} × {room?.height}</span></div>
    {marker && <label className="gm-inline-field">재생 길이 (초)<CommitNumberInput min={1} max={7200} value={p.durationSec}
      onCommit={durationSec => commit({ ...p, durationSec })}/></label>}
    <label className="gm-inline-field">난수 시드<CommitNumberInput min={0} max={4294967295} value={seed} onCommit={setSeed}/></label>
    {marker && <label className="gm-inline-field">선택 마커<CommitTextInput maxLength={96} value={marker.name}
      onCommit={name => { if (name.trim()) setMarker(name.trim()) }}/></label>}
    {a.native && <button className="gm-inline" onClick={() => choose({kind:'room',name:p.room})}>
      <CodeXml size={13}/>룸 생성 코드 {p.roomCodes?.[p.room] !== undefined ? '편집' : '추가'}</button>}
    <div className="gm-divider"/>
    <div className="gm-line"><strong>룸에 추가</strong><span>{instances.length}개 배치됨</span></div>
    <div className="gm-line">
      <select aria-label="배치할 오브젝트" value={selected} onChange={e => setObject(e.target.value)}>
        {options.map(o => <option key={o.name}>{o.name}</option>)}
      </select>
      <button className="gm-button primary" aria-label="룸에 배치" disabled={!room?.layers.length || !selected} onClick={() => append({
        room:p.room, object:selected, layer: defaultLayer(p,a), ...placementCenter(p,a),
      })}><Plus size={15}/></button>
    </div>
    {a.native && <input type="search" value={search} aria-label="배치 검색" placeholder="오브젝트 · 배치 ID · 레이어 검색"
      onChange={e => setSearch(e.target.value)} spellCheck={false}/>}
    {term && <small className="gm-help">검색 결과 {shown.length}개</small>}
    {shown.map(({ item,index }) => <div key={item.nativeId ?? index} className={'gm-placement ' + (doc.id.kind === 'instance' && doc.id.index === index ? 'selected':'')}>
      <div className="gm-line">
        <button className="gm-object-link" title="오브젝트 편집" onClick={() => {
          const object = doc.objects.find(o => o.name === item.object)
          if (object) choose(objectDoc(object))
        }}>{item.object}</button>
        <button className="gm-icon" title="배치 복제" onClick={() => append({ ...item,nativeId:undefined,x:item.x + 16 })}><Copy size={13}/></button>
        <button className="gm-icon" title="배치 삭제" onClick={() => {
          if (a.native && !confirm(item.object + '의 룸 배치와 생성 코드를 삭제할까요?')) return
          const updated = p.instances.filter((_,n) => n !== index)
          const next = doc.id.kind === 'instance' ? doc.id.index === index ? objectDoc(doc.objects.find(o => o.name === item.object)!)
            : { ...doc.id,index: doc.id.index > index ? doc.id.index - 1 : doc.id.index } : doc.id
          commit({ ...p, instances: updated }, next)
        }}><Trash2 size={13}/></button>
      </div>
      {a.native && <code className="gm-instance-id">{item.nativeId}</code>}
      <div className="gm-xy">
        <label>X<CommitNumberInput step="any" min={-100000} max={100000} value={item.x} onCommit={x => edit(index,{x})}/></label>
        <label>Y<CommitNumberInput step="any" min={-100000} max={100000} value={item.y} onCommit={y => edit(index,{y})}/></label>
      </div>
      <select value={item.layer} aria-label="인스턴스 레이어" onChange={e => edit(index,{layer:e.target.value})}>
        {room?.layers.map(l => <option key={l.name}>{l.name}</option>)}
      </select>
      <button className="gm-inline" onClick={() => choose({kind:'instance',index})}><CodeXml size={13}/>{item.code?'생성 코드 편집':'생성 코드 추가'}</button>
    </div>)}
    {a.native ? <small className="gm-help">저장하면 이 룸의 실제 배치와 생성 코드가 변경됩니다.</small>
      : <small className="gm-help">원본 룸의 인스턴스 {room?.instances.length ?? 0}개는 기본 배치로 유지됩니다. 추가한 인스턴스의 생성 코드는 Create 다음에 실행됩니다.</small>}
  </div>
}

export function ObjectOptions({ doc, assets, project, commit, notice }: ResourceProps) {
  const obj = doc.object!
  const set = (change: Partial<GmlObject>) => {
    let parent = change.parent
    for (let n = 0; parent && n < 64; n++) {
      if (parent === obj.name) { notice('상위 오브젝트로 자신이나 자식을 지정할 수 없습니다.'); return }
      parent = doc.objects.find(o => o.name === parent)?.parent
    }
    commit(doc.updateObject({ ...obj,...change }))
  }
  const instances = project.instances.filter(i => i.object === obj.name && i.room === project.room)
  return <div className="gm-properties">
    <div className="gm-property-grid">
      <label>스프라이트<select value={obj.sprite ?? ''} onChange={e => set({sprite:e.target.value || undefined})}>
        <option value="">없음</option>{assets.sprites.map(s => <option key={s.name}>{s.name}</option>)}
      </select></label>
      <label>충돌 마스크<select value={obj.mask ?? ''} onChange={e => set({mask:e.target.value || undefined})}>
        <option value="">스프라이트와 동일</option>{assets.sprites.map(s => <option key={s.name}>{s.name}</option>)}
      </select></label>
      <label>부모 오브젝트<select value={obj.parent ?? ''} onChange={e => set({parent:e.target.value || undefined})}>
        <option value="">없음</option>{doc.objects.filter(o => o.name !== obj.name).map(o => <option key={o.name}>{o.name}</option>)}
      </select></label>
    </div>
    <div className="gm-line">
      <label><input type="checkbox" checked={obj.visible !== false} onChange={e => set({visible:e.target.checked})}/>표시</label>
      <label><input type="checkbox" checked={!!obj.solid} onChange={e => set({solid:e.target.checked})}/>Solid</label>
      <label><input type="checkbox" checked={!!obj.persistent} onChange={e => set({persistent:e.target.checked})}/>Persistent</label>
      <button className="gm-button" disabled={!defaultLayer(project,assets)} title="미리보기 중앙에 인스턴스 추가" onClick={() => {
        if (commit({ ...project,instances:[...project.instances,{object:obj.name,room:project.room,layer: defaultLayer(project,assets), ...placementCenter(project,assets)}] })) {
          notice(obj.name + '을(를) 현재 룸에 배치했습니다.')
        }
      }}>+ 배치 ({instances.length})</button>
    </div>
  </div>
}

export function EventBar({doc,choose,commit}: ResourceProps) {
  const [adding, setAdding] = useState(false)
  const id = doc.id
  if (id.kind === 'shader') return <div className="gm-events">
    {(['vertex','fragment'] as const).map(stage => <button key={stage} className={stage === id.stage ? 'active':''}
      onClick={() => choose({...id,stage})}>{stage === 'vertex' ? 'Vertex  ·  .vsh' : 'Fragment  ·  .fsh'}</button>)}
  </div>
  if (!doc.object || id.kind !== 'object') return null
  const obj = doc.object, events = obj.events
  const keys = [...new Set(['Create_0','Step_0','Draw_0',...Object.keys(events),id.event])]
  function selectEvent(key:string) {
    if (!key) return
    const next = {kind:'object' as const, name:obj.name,event:key}
    if (!Object.hasOwn(events,key) && adding) commit(doc.updateObject({ ...obj,events:{ ...events,[key]:'' } }),next)
    else choose(next)
    setAdding(false)
  }
  return <>
    <div className="gm-event-row">
      <div className="gm-events">
        {keys.map(key => <button key={key} title={key+'.gml'} className={(key === id.event ? 'active ' : '')+(Object.hasOwn(events,key)?'':'absent')}
          onClick={() => selectEvent(key)}>{eventLabel(key)}</button>)}
      </div>
      <button className="gm-icon" aria-label="이벤트 추가" title="이벤트 추가" onClick={() => setAdding(!adding)}><Plus size={16}/></button>
    </div>
    {adding && <div className="gm-add-event">
      <select aria-label="이벤트 종류" value="" onChange={e => selectEvent(e.target.value)}>
        <option value="">이벤트 선택</option>
        {Object.entries(gmlEventLabels).filter(([k]) => !Object.hasOwn(events,k)).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
        <optgroup label="Collision">
          {doc.objects.map(o => <option key={o.name} value={'Collision_'+o.name}>Collision · {o.name}</option>)}
        </optgroup>
        {['Keyboard','KeyPress','KeyRelease'].map(type => <optgroup key={type} label={type}>
          {[...Array.from({length:26},(_,i) => [i+65,String.fromCharCode(i+65)]),[16,'Shift'],[13,'Enter'],[32,'Space'],[37,'←'],[38,'↑'],[39,'→'],[40,'↓']].map(([n,label]) =>
            <option key={n} value={type+'_'+n}>{type} · {label}</option>)}
        </optgroup>)}
      </select>
      {Object.hasOwn(events,id.event) && <button className="gm-button danger" onClick={() => {
        if (events[id.event].trim() && !confirm(eventLabel(id.event)+' 이벤트와 코드를 삭제할까요?')) return
        const next = {...obj,events:{...events}}
        delete next.events[id.event]
        commit(doc.updateObject(next),objectDoc(next))
        setAdding(false)
      }}>현재 이벤트 삭제</button>}
    </div>}
  </>
}
