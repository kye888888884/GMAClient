import { Component, lazy } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

const moduleFailure = /dynamically imported module|loading (?:css )?chunk|module script|preload CSS|importing a module/i;

// Each mounted editor gets its own error boundary. A rejected lazy import is
// cached by React, so retry with a fresh lazy type, leaving sibling tabs alone.
export function lazyPanel(load, label, root = false) {
  // Suspense can discard an uncommitted boundary on first mount. Creating
  // this initial type in the instance would suspend again on every attempt.
  const InitialPanel = root ? null : lazy(load);
  return class PanelBoundary extends Component {
    state = { Panel: InitialPanel, error: null, outdated: false, attempt: 0 };

    static getDerivedStateFromError(error) {
      return { error: error instanceof Error ? error : new Error(String(error)) };
    }

    componentDidCatch(error, info) {
      console.error("[" + label + "]", error, info.componentStack);
      if (!moduleFailure.test(error?.message)) return;
      const entry = document.querySelector('script[type="module"][src]')?.src;
      if (!entry) return;
      this.check = new AbortController();
      fetch("/index.html", { cache: "no-store", signal: this.check.signal })
        .then(response => response.ok ? response.text() : "")
        .then(html => {
          const src = html.match(/<script\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1];
          if (src && new URL(src, document.baseURI).href !== entry) this.setState({ outdated: true });
        })
        .catch(() => {});
    }

    componentWillUnmount() {
      this.check?.abort();
    }

    retry = () => {
      this.check?.abort();
      // React may replay a functional updater while retrying a suspended tree.
      const Panel = root ? null : lazy(load);
      this.setState({ Panel, error: null, outdated: false, attempt: this.state.attempt + 1 });
    };

    reset = () => {
      // Clear only UI preferences belonging to this panel. Never clear auth,
      // model data, chat history, drafts or keys belonging to other tabs.
      const prefix = {
        "GM Studio": /^gm_studio_(activeTab|leftOpen|rightOpen|outputOpen|outputHeight)$/,
        "스프라이트": /^gm_sprite_.*width$/, Sprites: /^gm_sprite_.*width$/,
        "스크립트": /^gm_script_.*width$/, Scripts: /^gm_script_.*width$/,
        "오브젝트": /^gm_object_.*width$/,
        "셰이더": /^gm_shader_(.*width|preview_aspect)$/, "쉐이더": /^gm_shader_(.*width|preview_aspect)$/,
        "사운드": /^gm_sound_.*width$/,
        "폰트": /^gm_font_.*width$/, Fonts: /^gm_font_.*width$/,
        "포함된 파일": /^gm-included-files-(width|expanded)$/, "Included Files": /^gm-included-files-(width|expanded)$/,
        "패스": /^gm_paths?_.*width$/, Paths: /^gm_paths?_.*width$/,
        "애니메이션 커브": /^gm_animcurves_.*width$/, "Anim Curves": /^gm_animcurves_.*width$/,
        "타일셋": /^gm_tilesets?_.*width$/, Tilesets: /^gm_tilesets?_.*width$/,
        "타임라인": /^gm_timeline_.*width$/,
        "익스텐션": /^gm_extension_.*width$/,
        "파티클": /^gm_particle_(.*width|meta_.*)$/, "Particle Systems": /^gm_particle_(.*width|meta_.*)$/,
        "시퀀스": /^gm_sequence_(.*width|.*height|timeline_zoom|track_folded|hidden_tracks|meta_.*)$/, Sequences: /^gm_sequence_(.*width|.*height|timeline_zoom|track_folded|hidden_tracks|meta_.*)$/,
        "룸": /^gm_rooms?_(grid_settings|.*width|.*height|.*ratio|.*collapsed|resource_palette_expanded)$/, Rooms: /^gm_rooms?_(grid_settings|.*width|.*height|.*ratio|.*collapsed|resource_palette_expanded)$/,
        "3D 모델": /^gm3d\.(left|right|space)$/, "3D Models": /^gm3d\.(left|right|space)$/
      }[label];
      try {
        if (prefix) for (const key of Object.keys(localStorage)) {
          if (prefix.test(key)) localStorage.removeItem(key);
        }
      } catch { /* Storage may be disabled. Remount even then. */ }
      this.retry();
    };

    render() {
      const { Panel, error, outdated, attempt } = this.state;
      if (!error) return root ? this.props.children : <Panel {...this.props}/>;
      const close = this.props.onCloseRequest;
      const loading = moduleFailure.test(error.message);
      return (
        <div className={close
          ? "fixed inset-0 z-50 grid place-items-center bg-black/50 p-4"
          : "grid h-full min-h-0 w-full place-items-center overflow-auto p-4"}>
          <section role="alert" className="w-full max-w-md rounded border border-[#48494c] bg-[#27292c] p-4 text-xs leading-5 text-[#c4c6ca]">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-[#f2f3f4]">
              <AlertTriangle size={16} className="text-amber-300"/>
              {label} {loading ? "불러오기 실패" : "표시 오류"}
            </h2>
            <p>{outdated ? "새 빌드가 배포되어 이전 화면에서 필요한 파일을 찾을 수 없습니다."
              : loading ? "화면에 필요한 파일을 불러오지 못했습니다. 서버 연결을 확인한 후 다시 시도하세요."
              : root ? "앱을 표시할 수 없습니다. 보기 설정을 초기화하거나 다시 시도하세요." : "이 화면을 표시하는 중 오류가 발생했습니다. 다른 탭은 계속 사용할 수 있습니다."}</p>
            <p className="mt-2">전체 새로고침 전에 다른 탭의 작업을 저장하세요.</p>
            <details open className="my-3">
              <summary className="cursor-pointer text-[#adb4bd]">오류 세부 정보</summary>
              <code className="block break-all py-1">{error.message}</code>
            </details>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="secondary-button" onClick={this.retry}>
                <RefreshCw size={13}/>{root ? "앱 다시 불러오기" : "탭 다시 불러오기"}
              </button>
              <button type="button" className="secondary-button" onClick={this.reset}
                title="현재 화면의 보기 설정을 초기화하고 다시 엽니다. 프로젝트 파일은 유지합니다.">안전 초기화</button>
              <button type="button" className={outdated || attempt ? "primary-button" : "secondary-button"}
                onClick={()=>window.location.reload()}>전체 새로고침</button>
              {close && <button type="button" className="secondary-button" onClick={close}>닫기</button>}
            </div>
          </section>
        </div>
      );
    }
  };
}
