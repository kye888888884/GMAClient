import { useState } from "react";
import { messageKey } from "../utils/sequenceTracks";
import { frameX, seekFrame } from "../utils/sequenceTimeline";

export function MarkerLanes({draft, zoom, seek, open}) {
  return ["events","moments"].map(kind=><div key={kind} className="relative h-5 shrink-0 border-b border-[#343434] bg-[#212427]"
    onDoubleClick={e=>{
      if(kind!=="events")return;
      const frame=seekFrame(e.clientX-e.currentTarget.getBoundingClientRect().left, zoom, draft.length);
      seek(frame);open({kind,frame});
    }}>
    {draft[kind]?.Keyframes?.map((key,i)=><button key={key.id || i}
      className="absolute top-0 h-5 max-w-28 truncate text-left text-[10px] hover:text-white"
      style={{left:frameX(key.Key,zoom),color:kind==="events"?"#e7c06a":"#ba9dff"}}
      title={JSON.stringify(key.Channels)} onDoubleClick={e=>e.stopPropagation()}
      onClick={()=>{seek(key.Key);open({kind,key,frame:key.Key});}}>
      {kind==="events"?"◆":"⚑"} {key.Channels?.[0]?.Events?.join(" · ") || key.Key}
    </button>)}
  </div>);
}

export function MarkerInspector({ marker, changeDraft, close }) {
  const {kind,key,frame}=marker;
  const event=kind==="events";
  const [messages,setMessages]=useState(key?.Channels?.[0]?.Events?.join("\n") ?? "");
  function apply(remove) {
    changeDraft(draft=>{
      const store=draft[kind];
      if(!store)return draft;
      const keys=store.Keyframes.slice();
      const index=keys.indexOf(key);
      if(key && index<0)return draft;
      const values=messages.split(/\r?\n/);
      if(remove)keys.splice(index,1);
      else if(key) keys[index]={...key,Channels:{...key.Channels,0:{...key.Channels[0],Events:values}}};
      else {
        const at=keys.findIndex(k=>k.Key>frame);
        keys.splice(at<0?keys.length:at,0,messageKey(frame,values));
      }
      return {...draft,[kind]:{...store,Keyframes:keys}};
    });
    close();
  }
  return <div className="space-y-3 p-3 text-[11px] text-[#ddd]" onKeyDown={e=>{if(e.key==="Escape")close();}}>
    <div className="flex justify-between font-bold">{event?"Broadcast message":"Moment"} · {frame}f<button onClick={close}>✕</button></div>
    {event ? <><label>메시지 한 줄에 하나씩
      <textarea autoFocus rows={6} className="field mt-2 w-full" value={messages} onChange={e=>setMessages(e.target.value)}/></label>
      <button className="secondary-button" disabled={!messages.trim()} onClick={()=>apply(false)}>적용</button></>
      : <><div>{key?.Channels?.[0]?.Events?.join(" · ")}</div>
        <pre className="whitespace-pre-wrap break-all text-[10px]">{JSON.stringify(key,null,2)}</pre></>}
    {key && <button className="secondary-button ml-1 text-[#ff9898]" onClick={()=>apply(true)}>삭제</button>}
  </div>;
}
