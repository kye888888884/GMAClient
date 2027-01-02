import { useRef, useState } from "react";
import RoomsTab from "../components/RoomsTab";
import PanelResizeHandle from "../components/PanelResizeHandle";
import { usePaneSave } from "./usePane";

// Each floating tab owns exactly one room. Its layer controls take the
// explorer's place, leaving room selection to Studio and the tab bar.
function RoomLayout({ pane, dirty, status, flush, listFooter, children }) {
  const root = useRef(null);
  const [width, setWidth] = useState(230);
  usePaneSave(pane, dirty, status, flush);
  return <div ref={root} className="flex h-full min-h-0 min-w-0 overflow-hidden">
    <aside aria-label="룸 레이어" className="flex min-h-0 shrink-0 flex-col bg-[#292929]" style={{width}}>
      <h3 className="shrink-0 px-3 py-2 text-xs font-semibold text-[#ccc]">레이어</h3>
      <div className="min-h-0 flex-1">{listFooter}</div>
    </aside>
    <PanelResizeHandle width={width} defaultWidth={230} minWidth={160}
      maxWidth={()=>Math.min(400,(root.current?.clientWidth ?? 0)-650)}
      direction="left" label="룸 레이어 너비 조절" onWidthChange={setWidth}/>
    {children}
  </div>;
}

export default function RoomEditorPane(props) {
  return <RoomsTab active={props.isActive} pane={props} Explorer={RoomLayout}/>;
}
