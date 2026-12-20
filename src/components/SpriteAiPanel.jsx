import { DeferredInput } from "./DeferredInput";
import { useEffect, useRef, useState } from "react";
import { Loader2, Play, Pause, Sparkles } from "lucide-react";
import { pixelRequest, submitPixelJob, sliceGeneratedFrames, fetchImageCredits } from "./pixelJobs";

export default function SpriteAiPanel({ open, baseUrl, apiKey, width, height, getReferenceImage, onInsert, blocked, fps }) {
  const [prompt, setPrompt] = useState("");
  const [count, setCount] = useState("1");
  const [useReference, setUseReference] = useState(false);
  const [busy, setBusy] = useState(false);
  const [enhancedPrompt, setEnhancedPrompt] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [frames, setFrames] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [playing, setPlaying] = useState(false);
  const [playIndex, setPlayIndex] = useState(0);
  const [imageCredits, setImageCredits] = useState(null);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetchImageCredits(controller.signal)
      .then(setImageCredits)
      .catch(() => {});
    return () => controller.abort();
  }, [open]);
  useEffect(() => {
    if (!open || !playing || frames.length < 2) return;
    const timer = window.setInterval(() => setPlayIndex((i) => (i + 1) % frames.length), 1000 / Math.max(1, Math.min(30, fps || 8)));
    return () => window.clearInterval(timer);
  }, [open, playing, fps, frames.length]);
  const frameCount = Number(count);
  const valid = Number.isInteger(frameCount) && frameCount >= 1 && frameCount <= 16;
  const remainingImageCount = imageCredits?.remainingCount ?? 0;
  const hasEnoughImageCredits = !imageCredits || frameCount <= remainingImageCount;

  async function run() {
    if (request.current || !prompt.trim() || !valid) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      setPlaying(false);
      const options = { frameCount, frames: frameCount, width, height };
      if (frameCount > 1 && useReference) {
        const referenceImageBase64 = getReferenceImage();
        if (!referenceImageBase64) throw new Error("현재 프레임에 보이는 픽셀이 없습니다.");
        options.referenceImageBase64 = referenceImageBase64;
      }
      const submitted = await submitPixelJob(baseUrl, apiKey, prompt, options, signal);
      if (submitted.credits) setImageCredits(submitted.credits);
      const { jobId } = submitted;
      const deadline = Date.now() + 10 * 60 * 1000;
      while (!signal.aborted) {
        if (Date.now() >= deadline) throw new Error("생성이 지연되고 있습니다.");
        const job = await pixelRequest(baseUrl, apiKey, `/api/jobs/${encodeURIComponent(jobId)}`, { signal });
        if (job.credits) setImageCredits(job.credits);
        if (job.status === "error") throw new Error(job.log || "생성에 실패했습니다.");
        if (job.status === "done") {
          const images = await sliceGeneratedFrames(job, { baseUrl, apiKey, frameCount, width, height, signal });
          if (signal.aborted) return;
          window.dispatchEvent(new Event("ai-credits-refresh"));
          setEnhancedPrompt(job.enhancedPrompt || "");
          setFrames(images);
          setSelected(new Set(images.map((_, index) => index)));
          setPlayIndex(0);
          setStatus(`${images.length}프레임 생성 완료`);
          break;
        }
        setStatus(job.status === "queued" ? "생성 대기 중" : "프롬프트 최적화 및 스프라이트 생성 중...");
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch (failure) {
      if (!signal.aborted) setError(failure.message);
    } finally {
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  function toggle(index) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index); else next.add(index);
      return next;
    });
  }

  return <aside hidden={!open} data-sprite-ai-panel aria-label="AI 에이전트"
    className="w-[340px] max-w-[42%] shrink-0 overflow-y-auto overscroll-contain border-l border-[#454545] bg-[#252525] p-3 text-xs">
    {imageCredits && (
      <div className={`mb-3 rounded-[3px] border px-2 py-1.5 text-[9px] ${hasEnoughImageCredits
        ? "border-[#366A4A] bg-[#24382B] text-[#A6E3B9]"
        : "border-[#774040] bg-[#4A2424] text-[#FFAAAA]"}`}>
        이번 주 잔여: {imageCredits.remainingCount} / {imageCredits.weeklyLimit}개
        {!hasEnoughImageCredits && <div className="mt-1">잔여 이미지 생성 한도가 부족합니다.</div>}
      </div>
    )}
    <label className="field-label">프롬프트
      <textarea className="field mt-1 h-24 resize-y" value={prompt} onChange={(event) => setPrompt(event.target.value)} />
    </label>
    <label className="mt-2 flex items-center gap-2">프레임 수
      <DeferredInput numeric className="field w-16" min="1" max="16" step="1" value={count} onCommit={(rawValue) => setCount(rawValue)} />
    </label>
    <div className="my-2 flex flex-wrap gap-1">{[1, 2, 4, 6, 8].map((n) =>
      <button key={n} type="button" aria-pressed={frameCount === n} className="secondary-button !min-h-7 !px-2" onClick={() => setCount(String(n))}>{n}</button>)}</div>
    <label className="mb-2 flex items-center gap-2">
      <input type="checkbox" checked={valid && frameCount > 1 && useReference}
        disabled={busy || !valid || frameCount <= 1} onChange={(event) => setUseReference(event.target.checked)} />
      현재 프레임을 기준으로 애니메이션 생성
    </label>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={Boolean(busy) || !prompt.trim() || !valid || !hasEnoughImageCredits} className="primary-button inline-flex items-center gap-1.5" onClick={run}>
        <Sparkles size={16} aria-hidden="true" />
        생성
      </button>
    </div>
    {(busy || status) && <p role="status" className="mt-2 flex items-center gap-1">{busy && <Loader2 size={14} className="animate-spin" />}{status || "프롬프트 최적화 및 스프라이트 생성 중..."}</p>}
    {error && <p role="alert" className="mt-2 break-words text-[#FFA0A0]">{error}</p>}
    {frames.length > 0 && <section className="mt-3 space-y-2 border-t border-[#444] pt-2">
      {enhancedPrompt && <details className="text-[#BEBEBE]">
        <summary className="cursor-pointer">생성에 사용한 프롬프트</summary>
        <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{enhancedPrompt}</p>
      </details>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="secondary-button !min-h-7" onClick={() => setSelected(selected.size === frames.length ? new Set() : new Set(frames.map((_, i) => i)))}>
          {selected.size === frames.length ? "전체 해제" : "전체 선택"}
        </button>
        <span>{selected.size} / {frames.length} 선택됨</span>
        {frames.length > 1 && <button type="button" title={playing ? "미리보기 정지" : "루프 미리보기"} aria-label={playing ? "미리보기 정지" : "루프 미리보기"}
          className="secondary-button !min-h-7 !px-2" onClick={() => setPlaying(!playing)}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>}
      </div>
      {playing && <div className="preview-grid grid h-20 place-items-center"><img className="max-h-20 max-w-full [image-rendering:pixelated]" src={frames[playIndex]?.preview} alt="재생 미리보기" /></div>}
      <div className="grid grid-cols-3 gap-1">{frames.map(({ preview }, index) =>
        <button key={index} type="button" role="checkbox" aria-checked={selected.has(index)} aria-label={`프레임 ${index + 1}`}
          onClick={() => toggle(index)} className={`preview-grid relative grid aspect-square min-w-0 place-items-center overflow-hidden rounded border ${selected.has(index) ? "border-[#5CD68D]" : "border-[#555]"}`}>
          <img src={preview} alt="" className="max-h-full max-w-full [image-rendering:pixelated]" />
          <span className="absolute left-0 top-0 bg-[#181818] px-1">#{index + 1}</span>
          {selected.has(index) && <span aria-hidden="true" className="absolute right-0 top-0 bg-[#234631] px-1">✓</span>}
        </button>)}</div>
      <div className="flex flex-wrap gap-1">
        <button type="button" className="secondary-button" disabled={blocked || !selected.size} onClick={() => onInsert(frames.filter((_, i) => selected.has(i)))}>선택한 이미지 추가</button>
        <button type="button" className="primary-button" disabled={blocked} onClick={() => onInsert(frames)}>모두 추가</button>
      </div>
    </section>}
  </aside>;
}
