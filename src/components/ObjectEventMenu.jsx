import { ArrowLeftRight, Trash2 } from "lucide-react";
import { ActionMenu, menuTrigger } from "./ActionMenu";
import "./objectEventMenu.css";

export function eventMenuTrigger(setMenu, remove, change) {
  return menuTrigger(setMenu, [
    [Trash2, "이벤트 제거", remove],
    [ArrowLeftRight, "이벤트 변경", change]
  ]);
}

export default function ObjectEventMenu({ menu, setMenu }) {
  return <ActionMenu menu={menu} setMenu={setMenu} label="이벤트 작업" className="gm-object-event-menu"/>;
}
