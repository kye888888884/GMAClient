import { lazy, Suspense, useLayoutEffect, useRef } from "react";
import ColorThemePicker from "../src/components/ColorThemePicker";
import { studioThemes } from "./studioTheme";

const StudioEditorSettings = lazy(() => import("./StudioEditorSettings"));

export default function StudioSettings({ close }) {
  const dialog = useRef(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);

  function save(event) {
    event.preventDefault();
    studioThemes.saveTheme(new FormData(event.currentTarget).get("colorTheme"));
    close();
  }

  return <dialog ref={dialog} className="studio-appearance" aria-label="탄막 스튜디오 설정"
    onCancel={close} onClick={event => { if (event.target === dialog.current) close(); }}>
    <form onSubmit={save} onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
        event.preventDefault();
        event.currentTarget.requestSubmit();
      }
    }}>
      <ColorThemePicker settings={studioThemes} />
      <Suspense fallback={<p>코드 에디터 설정을 불러오는 중…</p>}>
        <StudioEditorSettings />
      </Suspense>
      <footer>
        <span>테마는 탄막 스튜디오 전용입니다. 코드 에디터 설정은 GMA와 공유하며 즉시 저장됩니다.</span>
        <button type="button" onClick={close}>취소</button>
        <button type="submit">저장</button>
      </footer>
    </form>
  </dialog>;
}
