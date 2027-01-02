import { lazy } from "react";
import { ResourceEditorProvider } from "../src/editor-shell/ResourceEditorContext";
import { createRoot } from "react-dom/client";
import "../studio/src/index.css";
import "../studio/src/App.css";
import { ObjectEventBarContext } from "../studio/src/gml/ui/objectEventBar";
import SharedStudio from "./SharedStudio.jsx";
import { bindWorkspace } from "../src/utils/workspace.js";
import { studioThemes } from "./studioTheme.js";
import "./studio.css";

const EditorStyles = lazy(() => import("./EditorStyles"));
const StudioEventBar = lazy(() => import("./StudioEventBar"));
const root = createRoot(document.getElementById("root"));
function renderStudio(app) {
  root.render(<ObjectEventBarContext.Provider value={StudioEventBar}>{app}</ObjectEventBarContext.Provider>);
}
async function start() {
  const res = await fetch("/local/workspace/status", {cache:"no-store"});
  if (!res.ok) throw new Error("GMA 프로젝트에 연결할 수 없습니다.");
  const status = await res.json();
  if (!status.workspaceId) throw new Error("GMA 로컬 브리지를 업데이트하세요.");
  bindWorkspace(status);
  studioThemes.previewTheme(studioThemes.savedTheme());
  renderStudio(<ResourceEditorProvider workspaceId={status.workspaceId} ShellStyles={EditorStyles}>
    <SharedStudio initial={status}/>
  </ResourceEditorProvider>);
}
start().catch(error=>root.render(<div className="shared-loading">{error.message}
  <button onClick={()=>location.reload()}>다시 연결</button>
</div>));
