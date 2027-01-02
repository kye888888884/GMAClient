import { Suspense } from "react";
import OpenFloatingButton from "./OpenFloatingButton";
import { lazyPanel } from "../components/lazyPanel";
import { beforeChange } from "../utils/useAutoSaveResource";
import { registry } from "./registry";

const panes = Object.fromEntries(["animcurve", "path", "font", "sound", "particle"].map(type =>
  [type, lazyPanel(registry[type].loadPane, registry[type].label)]));

export default function EmbeddedResourcePane({ type, pane, name, player, ...props }) {
  const Pane = panes[type];
  if (!name) return <div className="grid flex-1 place-items-center text-xs text-[#999]">
    왼쪽에서 편집할 {registry[type].label} 리소스를 선택하세요.
  </div>;

  async function open() {
    if (!await beforeChange()) return;
    props.stopPreview?.();
    player?.current?.stopPlayback();
    await pane.onRequestOpenResource({ type, name });
  }
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <header className="flex shrink-0 items-center gap-3 border-b border-[#151515] bg-[#252525] px-3 py-1">
      <span className="truncate text-xs text-[#ccc]">{name}</span>
      <OpenFloatingButton className="ml-auto" onClick={open}/>
    </header>
    <Suspense fallback={<p className="m-auto text-xs">편집기를 불러오는 중…</p>}>
      <Pane key={name} {...pane} {...props} hostMode="embedded" resourceName={name} player={player}/>
    </Suspense>
  </div>;
}
