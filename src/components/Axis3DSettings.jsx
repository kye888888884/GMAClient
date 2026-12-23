import { useEffect, useState } from "react";

export default function Axis3DSettings() {
  const [upAxis, setUpAxis] = useState("+Z");
  const [source, setSource] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/local/models3d/settings", { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "3D 좌표계 설정을 불러오지 못했습니다.");
        setUpAxis(data.upAxis === "-Y" ? "-Y" : "+Z");
        setSource(data.source || "");
      })
      .catch(err => {
        if (err?.name !== "AbortError") setError(err instanceof Error ? err.message : "설정을 불러오지 못했습니다.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  const sourceLabel = source === "override"
    ? "에디터 설정 적용 중"
    : source === "auto"
      ? "프로젝트 자동 감지"
      : "";

  return (
    <fieldset disabled={loading} className="my-4 grid min-w-0 gap-2 border-t border-[#424242] pt-4 text-xs text-[#ccc]">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-[#eee]">3D 좌표계 (Up 축)</h3>
        {sourceLabel && <span className="rounded bg-[#343434] px-1.5 py-0.5 text-[10px] text-[#a5dfcd]">{sourceLabel}</span>}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {[
          ["+Z", "+Z Up (XY 바닥)"],
          ["-Y", "-Y Up (XZ 바닥)"]
        ].map(([value, label]) => (
          <label key={value} className="flex items-center gap-2 has-disabled:opacity-50">
            <input
              type="radio"
              name="upAxis3d"
              value={value}
              checked={upAxis === value}
              onChange={() => setUpAxis(value)}
            />
            {label}
          </label>
        ))}
      </div>
      {loading ? (
        <p className="text-[#9E9E9E]">3D 좌표계 설정 확인 중…</p>
      ) : error ? (
        <p className="text-amber-300">{error}</p>
      ) : (
        <p className="text-[#9E9E9E]">
          프로젝트별 에디터 설정(.gm_cache/3d_models/settings.json)에 저장되며 .yy/.yyp 원본은 변경하지 않습니다. 저장 시 룸 3D 뷰에 즉시 반영됩니다.
        </p>
      )}
    </fieldset>
  );
}
