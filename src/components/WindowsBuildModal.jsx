import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FolderOpen,
  Hammer,
  Loader2,
  RefreshCw,
  Square,
  X
} from "lucide-react";

const STORAGE_PREFIX = "gm_win_build_";

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("ko-KR", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return "";
  }
}

export default function WindowsBuildModal({
  open,
  onClose,
  gameStatus,
  gmCliAvailable,
  onBuildStarted,
  onStatusChange,
  onOpenOutput
}) {
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [runtime, setRuntime] = useState(() => localStorage.getItem(`${STORAGE_PREFIX}runtime`) || "vm");
  const [packageType, setPackageType] = useState(() => localStorage.getItem(`${STORAGE_PREFIX}packageType`) || "zip");
  const [config, setConfig] = useState("Default");
  const [fileBase, setFileBase] = useState("");
  const [outputDir, setOutputDir] = useState("");
  const [visualStudioSdk, setVisualStudioSdk] = useState(() => localStorage.getItem(`${STORAGE_PREFIX}vsSdk`) || "");
  const [cleanFirst, setCleanFirst] = useState(false);

  const isPackageBuilding = gameStatus?.status === "building" && gameStatus?.mode === "package";
  const isOtherBusy = (gameStatus?.status === "building" && gameStatus?.mode !== "package")
    || gameStatus?.status === "running"
    || gameStatus?.status === "cleaning";
  const buildState = gameStatus?.windowsBuild || info?.buildState || null;
  const ext = packageType === "nsis" ? ".exe" : ".zip";

  const loadInfo = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/local/build/windows/info", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Windows 빌드 정보를 불러오지 못했습니다.");
      setInfo(data);
      setOutputDir((prev) => prev || data.defaultOutputDir || "");
      setFileBase((prev) => prev || data.projectName || "game");
      if (!visualStudioSdk && Array.isArray(data.visualStudioSdks) && data.visualStudioSdks.length > 0) {
        setVisualStudioSdk(data.visualStudioSdks[0].path);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Windows 빌드 정보를 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, [visualStudioSdk]);

  useEffect(() => {
    if (!open) return;
    void loadInfo();
  }, [open, loadInfo]);

  // Refresh artifacts list when a package build finishes
  const prevBuildingRef = useRef(false);
  useEffect(() => {
    if (prevBuildingRef.current && !isPackageBuilding && open) {
      void loadInfo();
    }
    prevBuildingRef.current = isPackageBuilding;
  }, [isPackageBuilding, open, loadInfo]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event) {
      if (event.key === "Escape") onClose?.();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    try {
      localStorage.setItem(`${STORAGE_PREFIX}runtime`, runtime);
      localStorage.setItem(`${STORAGE_PREFIX}packageType`, packageType);
      if (visualStudioSdk) localStorage.setItem(`${STORAGE_PREFIX}vsSdk`, visualStudioSdk);
    } catch {
      // Ignore storage errors
    }
  }, [runtime, packageType, visualStudioSdk]);

  async function startBuild() {
    setError("");
    if (runtime === "native" && !visualStudioSdk.trim()) {
      setError("YYC 빌드는 Visual Studio VsDevCmd.bat 경로가 필요합니다.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/local/build/windows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runtime,
          packageType,
          config,
          outputDir: outputDir.trim() || undefined,
          fileName: fileBase.trim() ? `${fileBase.trim()}${ext}` : undefined,
          visualStudioSdk: runtime === "native" ? visualStudioSdk.trim() : undefined,
          cleanFirst
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Windows 빌드 시작에 실패했습니다.");
      onStatusChange?.(data);
      onBuildStarted?.(data);
      onOpenOutput?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Windows 빌드 시작에 실패했습니다.");
    } finally {
      setSubmitting(false);
    }
  }

  async function cancelBuild() {
    setError("");
    try {
      const res = await fetch("/api/local/build/windows/cancel", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "빌드 취소에 실패했습니다.");
      onStatusChange?.(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "빌드 취소에 실패했습니다.");
    }
  }

  async function revealArtifact(artifactPath) {
    setError("");
    try {
      const res = await fetch("/api/local/build/windows/reveal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: artifactPath })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "폴더 열기에 실패했습니다.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "폴더 열기에 실패했습니다.");
    }
  }

  function downloadArtifact(artifactPath) {
    const url = `/api/local/build/windows/download?path=${encodeURIComponent(artifactPath)}`;
    const link = document.createElement("a");
    link.href = url;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  if (!open) return null;

  const isWindows = !info || info.platform === "win32";
  const configs = info?.configs?.length ? info.configs : ["Default"];
  const artifacts = Array.isArray(info?.artifacts) ? info.artifacts : [];
  const lastFinishedOk = !isPackageBuilding && buildState?.lastExitCode === 0 && buildState?.lastOutputFile;

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-[#101010]/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Windows 빌드"
      onClick={onClose}
    >
      <section
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-[4px] border border-[#424242] bg-[#282828] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-[#141414] bg-[#222222] px-4 py-3">
          <Hammer size={16} className="text-[#5CD68D]" />
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-bold text-[#E6E6E6]">Windows 빌드 (Create Executable)</h2>
            <p className="truncate text-[11px] text-[#9E9E9E]">
              {info?.projectName || "프로젝트"} · 로컬 gm-cli 패키징
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadInfo()}
            disabled={loading}
            className="grid h-7 w-7 place-items-center rounded-[3px] border border-[#424242] bg-[#333333] text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-[#DCDCDC] disabled:opacity-50"
            title="새로고침"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="grid h-7 w-7 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#383838] hover:text-white"
            title="닫기 (Esc)"
          >
            <X size={15} />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          <div className="rounded-[3px] border border-[#305A40] bg-[#1D2D23] px-3 py-2 text-[11px] leading-5 text-[#A7DFBD]">
            기본 빌드는 <strong>YoYoGames 계정 없이 게스트 라이선스</strong>로 진행됩니다.
            최초 빌드나 게스트 라이선스 갱신 시에는 인터넷 연결이 필요합니다.
          </div>

          {!isWindows && (
            <div className="flex items-start gap-2 rounded-[3px] border border-[#7A5B2A] bg-[#362A16] px-3 py-2 text-[11px] text-[#F5D393]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>현재 로컬 브리지가 Windows가 아닌 환경({info.platform})에서 실행 중이라 Windows 패키징이 제한될 수 있습니다.</span>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-[3px] border border-[#7A3535] bg-[#3A2222] px-3 py-2 text-[11px] text-[#F2B8B8]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-[#F28B82]" />
              <span className="whitespace-pre-wrap">{error}</span>
            </div>
          )}

          {isPackageBuilding && (
            <div className="flex items-center gap-3 rounded-[3px] border border-[#36A364] bg-[#20352A] px-3 py-2.5 text-[11px] text-[#B8E8CA]">
              <Loader2 size={16} className="shrink-0 animate-spin text-[#5CD68D]" />
              <div className="min-w-0 flex-1">
                <div className="font-bold text-[#E6F8ED]">
                  Windows {buildState?.runtime?.toUpperCase() || "VM"} 빌드 진행 중 ({buildState?.packageType?.toUpperCase() || "ZIP"})
                </div>
                <div className="truncate font-mono text-[10px] text-[#9ED8B5]">{buildState?.outputPath}</div>
              </div>
              <button
                type="button"
                onClick={onOpenOutput}
                className="rounded-[3px] border border-[#424242] bg-[#333333] px-2 py-1 text-[10px] text-[#DCDCDC] hover:bg-[#3D3D3D]"
              >
                로그 보기
              </button>
              <button
                type="button"
                onClick={cancelBuild}
                className="flex items-center gap-1 rounded-[3px] border border-[#763535] bg-[#A84343] px-2.5 py-1 text-[10px] font-bold text-white hover:bg-[#BE4141]"
              >
                <Square size={10} fill="currentColor" /> 중지
              </button>
            </div>
          )}

          {lastFinishedOk && (
            <div className="flex flex-wrap items-center gap-2 rounded-[3px] border border-[#36A364] bg-[#1F3126] px-3 py-2.5 text-[11px] text-[#B8E8CA]">
              <CheckCircle2 size={16} className="shrink-0 text-[#5CD68D]" />
              <div className="min-w-0 flex-1">
                <div className="font-bold text-[#E6F8ED]">최근 빌드 완료 ({formatBytes(buildState.lastOutputSize)})</div>
                <div className="truncate font-mono text-[10px] text-[#9ED8B5]">{buildState.lastOutputFile}</div>
              </div>
              <button
                type="button"
                onClick={() => revealArtifact(buildState.lastOutputFile)}
                className="flex items-center gap-1 rounded-[3px] border border-[#424242] bg-[#333333] px-2 py-1 text-[11px] text-[#DCDCDC] hover:bg-[#3D3D3D]"
              >
                <FolderOpen size={12} /> 폴더 열기
              </button>
              <button
                type="button"
                onClick={() => downloadArtifact(buildState.lastOutputFile)}
                className="flex items-center gap-1 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-2 py-1 text-[11px] font-bold text-white hover:bg-[#36A364]"
              >
                <Download size={12} /> 다운로드
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1.5 text-[11px] font-bold text-[#9E9E9E]">런타임</div>
              <div className="grid grid-cols-2 gap-1.5">
                {[
                  { id: "vm", label: "VM", desc: "기본 · 빠름" },
                  { id: "native", label: "YYC", desc: "네이티브 · VS 필요" }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isPackageBuilding}
                    onClick={() => setRuntime(opt.id)}
                    className={`rounded-[3px] border px-2.5 py-2 text-left transition ${
                      runtime === opt.id
                        ? "border-[#5CD68D] bg-[#23382B] text-[#E6F8ED]"
                        : "border-[#424242] bg-[#1E1E1E] text-[#BDBDBD] hover:border-[#5A5A5A]"
                    }`}
                  >
                    <div className="text-xs font-bold">{opt.label}</div>
                    <div className="text-[10px] text-[#9E9E9E]">{opt.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-[11px] font-bold text-[#9E9E9E]">출력 형식</div>
              <div className="grid grid-cols-2 gap-1.5">
                {[
                  { id: "zip", label: "ZIP (.zip)", desc: "압축 배포본" },
                  { id: "nsis", label: "NSIS (.exe)", desc: "설치 프로그램" }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isPackageBuilding}
                    onClick={() => setPackageType(opt.id)}
                    className={`rounded-[3px] border px-2.5 py-2 text-left transition ${
                      packageType === opt.id
                        ? "border-[#5CD68D] bg-[#23382B] text-[#E6F8ED]"
                        : "border-[#424242] bg-[#1E1E1E] text-[#BDBDBD] hover:border-[#5A5A5A]"
                    }`}
                  >
                    <div className="text-xs font-bold">{opt.label}</div>
                    <div className="text-[10px] text-[#9E9E9E]">{opt.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="sm:col-span-2 block">
              <span className="mb-1 block text-[11px] font-bold text-[#9E9E9E]">출력 파일명</span>
              <div className="flex items-center overflow-hidden rounded-[3px] border border-[#424242] bg-[#1E1E1E] focus-within:border-[#5CD68D]">
                <input
                  type="text"
                  value={fileBase}
                  onChange={(event) => setFileBase(event.target.value)}
                  disabled={isPackageBuilding}
                  placeholder={info?.projectName || "game"}
                  className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 font-mono text-xs text-[#E6E6E6] outline-none"
                />
                <span className="border-l border-[#383838] bg-[#262626] px-2.5 py-1.5 font-mono text-xs text-[#9E9E9E]">
                  {ext}
                </span>
              </div>
            </label>

            <label className="block">
              <span className="mb-1 block text-[11px] font-bold text-[#9E9E9E]">Configuration</span>
              <select
                value={config}
                onChange={(event) => setConfig(event.target.value)}
                disabled={isPackageBuilding}
                className="w-full rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 py-1.5 text-xs text-[#E6E6E6] outline-none focus:border-[#5CD68D]"
              >
                {configs.map((cfg) => (
                  <option key={cfg} value={cfg}>{cfg}</option>
                ))}
              </select>
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-[11px] font-bold text-[#9E9E9E]">출력 폴더</span>
            <input
              type="text"
              value={outputDir}
              onChange={(event) => setOutputDir(event.target.value)}
              disabled={isPackageBuilding}
              placeholder={info?.defaultOutputDir || "build/windows"}
              className="w-full rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2.5 py-1.5 font-mono text-xs text-[#E6E6E6] outline-none focus:border-[#5CD68D]"
            />
          </label>

          {runtime === "native" && (
            <div className="space-y-1.5 rounded-[3px] border border-[#424242] bg-[#222222] p-3">
              <label className="block">
                <span className="mb-1 block text-[11px] font-bold text-[#9E9E9E]">
                  Visual Studio SDK 경로 (<code className="text-[#BDBDBD]">VsDevCmd.bat</code>)
                </span>
                <input
                  type="text"
                  value={visualStudioSdk}
                  onChange={(event) => setVisualStudioSdk(event.target.value)}
                  disabled={isPackageBuilding}
                  placeholder="C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\Tools\VsDevCmd.bat"
                  className="w-full rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2.5 py-1.5 font-mono text-[11px] text-[#E6E6E6] outline-none focus:border-[#5CD68D]"
                />
              </label>
              {Array.isArray(info?.visualStudioSdks) && info.visualStudioSdks.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {info.visualStudioSdks.map((sdk) => (
                    <button
                      key={sdk.path}
                      type="button"
                      onClick={() => setVisualStudioSdk(sdk.path)}
                      className={`rounded-[3px] border px-2 py-0.5 text-[10px] ${
                        visualStudioSdk === sdk.path
                          ? "border-[#5CD68D] bg-[#23382B] text-[#83DFA7]"
                          : "border-[#424242] bg-[#2C2C2C] text-[#BDBDBD] hover:bg-[#363636]"
                      }`}
                    >
                      감지됨: {sdk.label}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-[10px] text-[#C9A66B]">
                  자동 감지된 Visual Studio 설치가 없습니다. YYC 빌드를 쓰려면 C++ 데스크톱 개발 도구를 설치하거나 VsDevCmd.bat 경로를 직접 입력하세요.
                </p>
              )}
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[#DCDCDC]">
            <input
              type="checkbox"
              checked={cleanFirst}
              onChange={(event) => setCleanFirst(event.target.checked)}
              disabled={isPackageBuilding}
              className="accent-[#36A364]"
            />
            <span>빌드 전 빌드 캐시 정리 (Clean 후 빌드)</span>
          </label>

          {artifacts.length > 0 && (
            <div className="border-t border-[#3A3A3A] pt-3">
              <div className="mb-2 text-[11px] font-bold text-[#9E9E9E]">기본 폴더 내 기존 빌드 산출물</div>
              <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                {artifacts.map((item) => (
                  <div
                    key={item.path}
                    className="flex items-center gap-2 rounded-[3px] border border-[#3A3A3A] bg-[#1E1E1E] px-2.5 py-1.5"
                  >
                    <span className="rounded-[2px] border border-[#424242] bg-[#2B2B2B] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-[#5CD68D]">
                      {item.packageType}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#DCDCDC]" title={item.path}>
                      {item.fileName}
                    </span>
                    <span className="shrink-0 text-[10px] text-[#8E8E8E]">{formatBytes(item.sizeBytes)}</span>
                    <span className="hidden shrink-0 text-[10px] text-[#6E6E6E] sm:inline">{formatTime(item.updatedAt)}</span>
                    <button
                      type="button"
                      onClick={() => revealArtifact(item.path)}
                      className="rounded-[2px] border border-[#424242] bg-[#2B2B2B] p-1 text-[#BDBDBD] hover:bg-[#3A3A3A] hover:text-white"
                      title="폴더 열기"
                    >
                      <FolderOpen size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadArtifact(item.path)}
                      className="rounded-[2px] border border-[#424242] bg-[#2B2B2B] p-1 text-[#5CD68D] hover:bg-[#3A3A3A]"
                      title="다운로드"
                    >
                      <Download size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[#141414] bg-[#222222] px-4 py-3">
          <div className="truncate text-[10px] text-[#8E8E8E]">
            {isOtherBusy
              ? "실행 중인 게임 또는 캐시 정리가 끝난 뒤 빌드할 수 있습니다."
              : gmCliAvailable === false
                ? "로컬 gm-cli를 찾을 수 없습니다."
                : "빌드 로그는 하단 Output 패널에 실시간으로 표시됩니다."}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={onClose} className="secondary-button">
              닫기
            </button>
            {isPackageBuilding ? (
              <button
                type="button"
                onClick={cancelBuild}
                className="flex h-8 items-center gap-1.5 rounded-[3px] border border-[#763535] bg-[#A84343] px-3 text-xs font-bold text-white hover:bg-[#BE4141]"
              >
                <Square size={12} fill="currentColor" /> 빌드 중지
              </button>
            ) : (
              <button
                type="button"
                onClick={startBuild}
                disabled={submitting || isOtherBusy || gmCliAvailable === false || info?.available === false}
                className="primary-button disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <Hammer size={14} />}
                <span>빌드 시작</span>
              </button>
            )}
          </div>
        </footer>
      </section>
    </div>
  );
}
