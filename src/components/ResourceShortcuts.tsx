import { useState } from "react";
import { History, Star, X } from "lucide-react";
import { clearRecent, toggleFavorite, useResourceHistory } from "../editor-shell/resourceHistory";
import { useResourceEditor } from "../editor-shell/ResourceEditorContext";
import { registry } from "../editor-shell/registry";
import { resourceIcons } from "../editor-shell/resourceIcons";
import type { ResourceRef } from "../editor-shell/types";

export function useExplorerEditors() {
  return useResourceEditor() as { openGma(ref: ResourceRef): void; openResource(ref: ResourceRef): void } | null;
}

export function FavoriteAction({ target, close, className }: {
  target: ResourceRef; close: () => void; className: string;
}) {
  const { favorites } = useResourceHistory();
  const active = favorites.some(item => item.type === target.type && item.name === target.name);
  return <button type="button" className={className} onClick={() => { close(); toggleFavorite(target); }}>
    <Star size={14} fill={active ? "currentColor" : "none"}/>{active ? "즐겨찾기 해제" : "즐겨찾기에 추가"}
  </button>;
}

// Use the normal GMA route so the destination can load its own page and
// expand the right folder even when the item isn't in this tab's list.
export default function ResourceShortcuts() {
  const editors = useExplorerEditors();
  const history = useResourceHistory();
  const [view, setView] = useState<"favorites" | "recent" | null>(null);
  if (!editors) return null;
  const items = view ? history[view] : [];
  return <div className="shrink-0 border-b border-[#404040] py-1 text-[11px] text-[#BEBEBE]"
    onClick={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()}>
    <div className="flex flex-wrap gap-1" role="group" aria-label="프로젝트 바로가기">
      {(["favorites", "recent"] as const).map(key => {
        const Icon = key === "favorites" ? Star : History;
        return <button key={key} type="button" aria-pressed={view === key}
          className="flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded px-1 py-1 hover:bg-[#373737] aria-pressed:bg-[#304638] aria-pressed:text-[#98DDB3]"
          onClick={() => setView(view === key ? null : key)}>
          <Icon size={12}/>{key === "favorites" ? "즐겨찾기" : "최근 수정"}
        </button>;
      })}
    </div>
    {view && <div className="mt-1 max-h-44 overflow-y-auto" aria-label="프로젝트 바로가기 목록" role="group">
      {!items.length && <div className="p-2 text-[#AFAFAF]">{view === "favorites"
        ? "리소스를 우클릭해 즐겨찾기에 추가하세요." : "최근 수정한 리소스가 없습니다."}</div>}
      {items.map(item => {
        const Icon = resourceIcons[item.type];
        const label = registry[item.type].label + " " + item.name;
        return <div key={item.type + "/" + item.name} className="flex items-center hover:bg-[#363636]">
          <button type="button" title={label} aria-label={label}
            className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-[#DCDCDC]"
            onClick={() => editors.openGma(item)}>
            <Icon size={13} className="shrink-0 text-[#98DDB3]"/><span className="truncate">{item.name}</span>
          </button>
          {view === "favorites" && <button type="button" className="p-1.5 text-[#EFBE64]" title="즐겨찾기 해제"
            aria-label={item.name + " 즐겨찾기 해제"} onClick={() => toggleFavorite(item)}><Star size={12} fill="currentColor"/></button>}
        </div>;
      })}
      {view === "recent" && items.length > 0 && <button type="button" className="flex items-center gap-1 p-2 hover:text-white"
        onClick={clearRecent}><X size={12}/>최근 수정 목록 지우기</button>}
    </div>}
  </div>;
}
