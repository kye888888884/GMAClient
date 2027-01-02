import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import { eventKey } from "../live-engine/src/gml/resources";
import { eventLabel, validEventKey } from "../live-engine/src/types/gml";
import { validEventKey as validLibraryEvent } from "../studio/src/types/gml";
import { objectDoc } from "../studio/src/gml/ui/editorModel";
import { FloatingEditorRoot } from "../src/utils/useAutoSaveResource";
import ObjectEventMenu, { eventMenuTrigger } from "../src/components/ObjectEventMenu";
import ObjectEventPicker from "../src/components/ObjectEventPicker";
import EditorStyles from "./EditorStyles";
import { changeStudioEvent } from "./nativeProject";

const supported = option => validEventKey(eventKey(option.eventType, option.eventNum));
const librarySupported = option => validLibraryEvent(eventKey(option.eventType, option.eventNum));

export default function StudioEventBar({ assets, doc, choose, commit, notice }) {
  const [menu, setMenu] = useState(null);
  const [picker, setPicker] = useState(null);
  const portal = useRef(null);
  const { object, id } = doc;
  const { events } = object;
  const keys = [...new Set(["Create_0", "Step_0", "Draw_0", ...Object.keys(events), id.event])];

  function remove(key) {
    if (!confirm(eventLabel(key) + " 이벤트와 코드를 제거할까요?")) return;
    const next = { ...object, events: { ...events } };
    delete next.events[key];
    commit(doc.updateObject(next), id.event === key ? objectDoc(next) : id);
  }

  async function select(type, num, collision) {
    const key = eventKey(type, num, collision);
    const from = picker.from;
    if (Object.hasOwn(events, key)) return notice("이미 있는 이벤트입니다.");
    if (from && !Object.hasOwn(events, from)) return notice("변경할 이벤트를 찾을 수 없습니다.");
    // One Studio draft update keeps the code and selection together, including unsaved edits.
    const next = from ? changeStudioEvent(object, from, key) : { ...object, events: { ...events, [key]: "" } };
    commit(doc.updateObject(next), { ...id, event: key });
  }

  return <>
    <div className="gm-event-row">
      <div className="gm-events">
        {keys.map(key => {
          const exists = Object.hasOwn(events, key);
          return <button type="button" key={key} title={key + ".gml"}
            className={(key === id.event ? "active " : "") + (exists ? "" : "absent")}
            {...(exists && eventMenuTrigger(setMenu, () => remove(key), () => setPicker({ from: key })))}
            onClick={() => choose({ ...id, event: key })}>{eventLabel(key)}</button>;
        })}
      </div>
      <button type="button" className="gm-icon" aria-label="이벤트 추가" title="이벤트 추가"
        onClick={() => setPicker({})}><Plus size={16}/></button>
    </div>
    {menu && <ObjectEventMenu menu={menu} setMenu={setMenu}/>}
    {createPortal(<div className="studio-event-picker" ref={portal}/>, document.body)}
    {picker && <FloatingEditorRoot.Provider value={portal}>
      <EditorStyles scope=".studio-event-picker"/>
      <ObjectEventPicker objectName={object.name} objectItems={doc.objects} folders={[]}
        changeFrom={picker.from && eventLabel(picker.from)} supports={assets.native ? supported : librarySupported}
        hasEvent={fileName => Object.hasOwn(events, fileName.replace(/\.gml$/, ""))}
        onSelect={select} onClose={() => setPicker(null)}/>
    </FloatingEditorRoot.Provider>}
  </>;
}
