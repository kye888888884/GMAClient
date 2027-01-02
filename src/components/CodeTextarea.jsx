import { bindCodeFontZoom, codeFontStyle, useCodeEditorSettings } from "../utils/codeEditorSettings";

// Lightweight source fields without a CodeMirror instance.
export default function CodeTextarea(props) {
  const settings = useCodeEditorSettings();
  return <textarea spellCheck={false} {...props} ref={bindCodeFontZoom}
    style={{ ...codeFontStyle(settings), ...props.style }} />;
}
