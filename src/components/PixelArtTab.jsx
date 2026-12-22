import { useEffect, useState } from "react";
import { Download, Image, Sparkles } from "lucide-react";

import { pixelRequest, submitPixelJob, fetchImageCredits } from "./pixelJobs";

export default function PixelArtTab({ baseUrl, apiKey, refreshJobs }) {
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState("128");
  const [style, setStyle] = useState("classic pixel art");
  const [frames, setFrames] = useState("1");
  const [message, setMessage] = useState("");
  const [result, setResult] = useState(null);
  const [imageCredits, setImageCredits] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchImageCredits(controller.signal).then(setImageCredits).catch(() => {});
    return () => controller.abort();
  }, []);

  const requestedCount = Number(frames);
  const hasEnoughImageCredits = !imageCredits
    || requestedCount <= imageCredits.remainingCount;

  async function generate() {
    if (!prompt.trim()) return setMessage("프롬프트를 입력해주세요.");
    setMessage("생성 요청 중...");
    try {
      const data = await submitPixelJob(baseUrl, apiKey, prompt, { size: Number(size), style, frames: Number(frames) });
      if (data.credits) setImageCredits(data.credits);
      setMessage(`작업 등록됨: ${data.jobId}`);
      const deadline = Date.now() + 10 * 60 * 1000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const job = await pixelRequest(baseUrl, apiKey, `/api/jobs/${encodeURIComponent(data.jobId)}`);
        if (job.credits) setImageCredits(job.credits);
        if (job.status === "done") {
          window.dispatchEvent(new Event("ai-credits-refresh"));
          setMessage(`${job.generatedCount || 1}개 이미지 생성 완료`);
          break;
        }
        if (job.status === "error") throw new Error(job.log || "이미지 생성에 실패했습니다.");
        setMessage(job.status === "queued" ? "생성 대기 중..." : "이미지 생성 중...");
      }
      refreshJobs();
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function useLatest() {
    let data;
    try { data = await pixelRequest(baseUrl, apiKey, "/api/jobs"); }
    catch (error) { setMessage(error.message); return; }
    const latest = data.jobs?.find((job) => job.type === "pixel" && job.status === "done");
    if (latest) setResult({ url: `${baseUrl}${latest.resultUrl}`, prompt: latest.prompt });
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-5">
        <p className="text-[10px] font-bold tracking-[0.18em] text-[#5CD68D]">ASSET CREATOR</p>
        <h2 className="mt-1 text-xl font-semibold">Pixel Art</h2>
      </div>
      <div className="grid grid-cols-[340px_minmax(0,1fr)] gap-4">
        <section className="panel">
          <label className="field-label">프롬프트
            <textarea className="field mt-2 h-32 resize-none" value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="예: 숲 속 슬라임 캐릭터" />
          </label>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <label className="field-label">크기
              <select className="field mt-2" value={size} onChange={(event) => setSize(event.target.value)}>
                <option value="64">64 px</option><option value="128">128 px</option><option value="256">256 px</option>
              </select>
            </label>
            <label className="field-label">프레임
              <select className="field mt-2" value={frames} onChange={(event) => setFrames(event.target.value)}>
                <option value="1">1 frame</option><option value="4">4 strip</option><option value="8">8 strip</option>
              </select>
            </label>
          </div>
          <label className="field-label mt-4">스타일
            <select className="field mt-2" value={style} onChange={(event) => setStyle(event.target.value)}>
              <option>classic pixel art</option><option>Game Boy</option><option>16-bit RPG</option><option>isometric</option>
            </select>
          </label>
          {imageCredits && (
            <div className={`mt-4 rounded-[3px] border px-2 py-1.5 text-[9px] ${hasEnoughImageCredits
              ? "border-[#366A4A] bg-[#24382B] text-[#A6E3B9]"
              : "border-[#774040] bg-[#4A2424] text-[#FFAAAA]"}`}>
              이번 주 잔여: {imageCredits.remainingCount} / {imageCredits.weeklyLimit}개
              {!hasEnoughImageCredits && <div className="mt-1">잔여 이미지 생성 한도가 부족합니다.</div>}
            </div>
          )}
          <button onClick={generate} disabled={!hasEnoughImageCredits} className="primary-button mt-5 w-full"><Sparkles size={16} /> Generate pixel art</button>
          <p className="mt-3 min-h-5 text-xs text-[#9E9E9E]">{message}</p>
        </section>

        <section className="panel min-h-[440px]">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold">Preview</h3>
            <button onClick={useLatest} className="secondary-button">Load latest</button>
          </div>
          {result ? (
            <div className="preview-grid h-[350px] grid place-items-center rounded-[4px] border border-[#424242]">
              <img src={result.url} alt={result.prompt} className="max-h-[280px] max-w-[280px]" style={{ imageRendering: "pixelated" }} />
            </div>
          ) : (
            <div className="preview-grid h-[350px] grid place-items-center rounded-[4px] border border-dashed border-[#424242] text-[#6E6E6E]">
              <div className="text-center"><Image size={28} className="mx-auto mb-2" /><p className="text-xs">Generated image preview</p></div>
            </div>
          )}
          {result && <a href={result.url} download className="secondary-button mt-3 inline-flex"><Download size={15} /> Download PNG</a>}
        </section>
      </div>
    </div>
  );
}
