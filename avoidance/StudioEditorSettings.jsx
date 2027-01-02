import CodeEditorSettingsPanel from "../src/components/CodeEditorSettingsPanel";
import EditorStyles from "./EditorStyles";

export default function StudioEditorSettings() {
  return <div className="studio-editor-settings">
    <EditorStyles scope=".studio-editor-settings" />
    <CodeEditorSettingsPanel studio />
  </div>;
}
