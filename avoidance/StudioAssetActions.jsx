import { useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import { gmaTabs, registry } from "../src/editor-shell/registry";
import { projectSetting } from "../src/utils/workspace";
import { readFolderContents } from "../src/components/resourceExplorerApi";
import { StudioResourceContext } from "./StudioResources";

const prefixes = {
  object: "objBulletPattern", script: "scrPattern", shader: "shdEffect", sprite: "sprSprite",
  timeline: "tlTimeline", animcurve: "acCurve", particle: "psParticle", font: "fntFont",
  path: "pthPath", sound: "sndSound", room: "rmRoom", tileset: "tsTileset",
  sequence: "seqSequence", extension: "extExtension", folder: "새 폴더"
};
const legacyRoutes = new Set(["sprite", "object", "sound", "script", "shader"]);
const join = (folder, name) => folder ? folder + "/" + name : name;
const skipKey = () => projectSetting("studio.skipResourceRemoval");
export const folderItem = ({ name, path }) => ({ kind: "folder", name, path, folder: path.substring(0, path.lastIndexOf("/")) });
export const matches = (a, b) => a?.kind === b.kind && a.name === b.name && a.path === b.path;

async function write(route, body, method = "POST") {
  const response = await fetch("/local/" + route, {
    method, headers: { "Content-Type": "application/json", "X-GMA-Studio-Explorer": "1" },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "리소스를 변경하지 못했습니다.");
  return result;
}

export function useAssetActions({ all, folders, reveal, notice, doc, choose, list }) {
  const { mutate } = useContext(StudioResourceContext);
  const [focused, focus] = useState(null);
  const [editing, edit] = useState(null);
  const [prompt, ask] = useState(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!restoreFocus.current || busy || editing) return;
    restoreFocus.current = false;
    if (document.activeElement === document.body) list.current?.querySelector("button.selected")?.focus();
  }, [busy, editing, list]);
  async function run(task) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { await task(); }
    catch (error) { notice(error.message); }
    finally { setBusy(false); lock.current = false; }
  }
  function create(kind, source) {
    return run(async () => {
      const target = focused?.path ?? focused?.folder;
      const folder = source?.folder ?? (folders.includes(target) ? target : "");
      const isFolder = kind === "folder";
      const used = new Set(Array.from(isFolder ? all().folders.keys() : all().entries.keys(), key => key.toLowerCase()));
      const base = source ? source.name.slice(0, 88) + "_copy" : prefixes[kind];
      let i = 1, name = base + i;
      while (used.has((isFolder ? join(folder, name) : name).toLowerCase())) name = base + (++i);
      const dir = gmaTabs[kind];
      await mutate(() => isFolder ? write("folders/create", { name, parentFolderPath: folder })
        : source ? write(dir + "/duplicate", { sourceName: source.name, newName: name })
        : write(dir + (legacyRoutes.has(kind) ? "/create" : ""), { name, folderPath: folder }));
      const item = isFolder ? folderItem({ name, path: join(folder, name) }) : { kind, name, folder };
      reveal(folder);
      focus(item);
      edit(item);
    });
  }
  function finish(value, keyboard) {
    const item = editing;
    restoreFocus.current = keyboard;
    edit(null);
    const name = value?.trim();
    if (name == null || name === item.name) return;
    const { kind, folder } = item;
    run(async () => {
      const isFolder = kind === "folder";
      await mutate(() => isFolder
        ? write("explorer/move", { itemType: "folder", sourcePath: item.path, targetFolderPath: folder, newName: name })
        : write(gmaTabs[kind] + "/" + encodeURIComponent(item.name) + "/rename", { newName: name }));
      reveal(folder, isFolder ? item.path : undefined, join(folder, name));
      focus(isFolder ? folderItem({ name, path: join(folder, name) }) : { kind, name, folder });
      if (!isFolder && matches(doc.id, item)) choose({ ...doc.id, name });
    });
  }
  async function remove({ item, count }, skip, contents) {
    const { kind, name } = item;
    const dir = gmaTabs[kind];
    await mutate(() => kind === "folder"
      ? write("folders/delete", { resourceType: "all", folderPath: item.path, expectedCount: count, deleteContainedResources: contents })
      : legacyRoutes.has(kind) ? write(dir + "/delete", { name })
      : write(dir + "/" + encodeURIComponent(name), {}, "DELETE"));
    focus(null);
    if (skip) localStorage.setItem(skipKey(), "1");
  }
  function requestRemoval(item) {
    run(async () => {
      if (item.kind === "folder") {
        const data = await readFolderContents("sprite", item.path);
        const count = data.resourceCount + data.otherResourceCount;
        if (count || data.subFolderCount) ask({ item, count, sub: data.subFolderCount });
        else await remove({ item, count }, false, false);
      } else if (localStorage.getItem(skipKey()) === "1") await remove({ item });
      else ask({ item });
    });
  }
  return {
    busy, focused, focus, create, requestRemoval,
    rename: item => { if (!lock.current) edit(item); },
    input: item => matches(editing, item) && <li key={"edit/" + (item.path ?? item.name)}><NameInput item={item} finish={finish}/></li>,
    dialog: prompt && <RemovalDialog {...prompt} cancel={() => ask(null)} confirm={(skip, contents) => {
      ask(null);
      run(() => remove(prompt, skip, contents));
    }}/>
  };
}

function NameInput({ item, finish }) {
  const done = useRef(false);
  function submit(value, keyboard = false) {
    if (done.current) return;
    done.current = true;
    finish(value, keyboard);
  }
  return <input className="gm-control studio-name-input" aria-label={item.kind === "folder" ? "폴더 이름" : "리소스 이름"}
    autoFocus defaultValue={item.name} onFocus={e => { e.target.select(); e.target.scrollIntoView({ block: "nearest" }); }}
    onBlur={e => submit(e.target.value)} onKeyDown={e => {
      e.stopPropagation();
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        submit(e.key === "Enter" ? e.currentTarget.value : undefined, true);
      }
    }}/>;
}

function RemovalDialog({ item, count, sub, cancel, confirm }) {
  const ref = useRef(null);
  const [checked, check] = useState(false);
  const folder = item.kind === "folder";
  const title = (folder ? "폴더" : registry[item.kind].label) + " 제거";
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} className="studio-removal" aria-label={title}
    onCancel={cancel} onKeyDown={e => e.stopPropagation()}>
    <h3><AlertTriangle size={18}/>{title}</h3>
    <strong>{item.path ?? item.name}</strong>
    <p>{folder ? "하위 폴더 " + sub + "개도 제거됩니다. 리소스 " + count + "개는 " +
      (checked ? "함께 삭제됩니다." : "상위 폴더로 이동합니다.")
      : "프로젝트에서 이 리소스와 관련 파일을 삭제합니다. 이 작업은 실행 취소할 수 없습니다."}</p>
    {(!folder || count > 0) && <label><input type="checkbox" checked={checked} onChange={e => check(e.target.checked)}/>
      {folder ? "내부 리소스도 모두 삭제" : "다시 표시 안 함"}</label>}
    <footer><button type="button" autoFocus onClick={cancel}>취소</button>
      <button type="button" onClick={() => confirm(!folder && checked, folder && checked)}>제거</button></footer>
  </dialog>, document.body);
}
