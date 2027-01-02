import { remoteRequest } from "../auth/remote";
import { useAuth } from "../auth/AuthContext";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TabActivity } from "../utils/tabActivity";
import { Bot, Loader2, Play, Square, WandSparkles, X } from "lucide-react";
import { getCachedChannelData } from "../utils/gmSoundAudioEditor";

type Candidate = {
  id: string;
  mimeType: "audio/mpeg";
  base64: string;
  sizeBytes: number;
  loop?: boolean;
  durationSeconds?: number | null;
  promptInfluence?: number;
};

type Status = {
  elevenLabsConfigured: boolean;
  defaultModel: "eleven_text_to_sound_v3";
};

type Props = {
  open: boolean;
  onClose: () => void;
  soundName: string;
  width: number;
  onLoadBuffer: (buffer: AudioBuffer, loop?: boolean) => Promise<void>;
  onPlaybackStart?: () => void;
  showNotice?: (message: string) => void;
};

const PRESETS = [
  ["코인 획득", "밝고 짧은 코인 획득 효과음. 맑은 금속 반짝임과 빠른 상승 톤."],
  ["검 타격음", "무거운 검이 적중하는 타격음. 날카로운 금속 파열과 짧은 여운."],
  ["UI 버튼 클릭", "작고 깔끔한 유리 느낌의 UI 버튼 클릭음."],
  ["폭발", "강한 저음 충격과 공중 잔향이 있는 폭발음."],
  ["점프", "가볍고 빠르게 상승하는 만화풍 점프 효과음."]
] as const;

function base64ToArrayBuffer(base64: string) {
  const normalized = base64.replace(/^data:[^;]+;base64,/, "").replace(/\s/g, "");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

function validateDecodedSoundBuffer(buffer: AudioBuffer) {
  if (!buffer.length || buffer.numberOfChannels < 1) {
    throw new Error("생성된 후보의 오디오 데이터가 비어 있습니다.");
  }
  let peak = 0;
  const channels = getCachedChannelData(buffer);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = channels[channel];
    for (let index = 0; index < data.length; index += 1) {
      peak = Math.max(peak, Math.abs(data[index] || 0));
    }
  }
  if (!Number.isFinite(peak) || peak <= 0) {
    throw new Error("생성된 후보의 PCM 진폭이 모두 0입니다.");
  }
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function OptionTooltip({ text }: { text: string }) {
  return (
    <span className="group relative inline-flex">
      <span
        tabIndex={0}
        role="img"
        aria-label="설정 도움말"
        className="ml-1 inline-grid h-3.5 w-3.5 cursor-help place-items-center rounded-full border border-[#666] text-[8px] leading-none text-[#AFAFAF] outline-none group-hover:border-[#56B67B] group-hover:text-[#CFEBD9] group-focus:border-[#56B67B]"
      >
        ?
      </span>
      <span
        role="tooltip"
        className="pointer-events-none absolute left-0 top-[calc(100%+6px)] z-[80] hidden w-[220px] rounded-[4px] border border-[#555] bg-[#171717] px-2 py-1.5 text-[9px] font-normal leading-4 text-[#E3E3E3] shadow-[0_4px_14px_rgba(0,0,0,.55)] group-hover:block group-focus-within:block"
      >
        {text}
      </span>
    </span>
  );
}

function formatDuration(seconds: number) {
  return Number.isInteger(seconds) ? `${seconds}초` : `${seconds.toFixed(1)}초`;
}

export default function GmSoundAiPanel({
  open,
  onClose,
  soundName,
  width,
  onLoadBuffer,
  onPlaybackStart,
  showNotice
}: Props) {
  const { authenticated, loading, user } = useAuth();
  const [personal, setPersonal] = useState(() => sessionStorage.getItem("gm_sound_mode")==="personal");
  const [key, setKey] = useState(() => sessionStorage.getItem("gm_sound_byok") || "");
  const server = authenticated && !personal;
  const [serverConfigured, setServerConfigured] = useState<boolean | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [prompt, setPrompt] = useState("");
  const [generationMode] = useState<"sfx">("sfx");
  const [modelId, setModelId] = useState<"eleven_text_to_sound_v3" | "eleven_text_to_sound_v2">("eleven_text_to_sound_v3");
  const [durationSeconds, setDurationSeconds] = useState(3);
  const [loop, setLoop] = useState(false);
  const [promptInfluence, setPromptInfluence] = useState(0.3);
  const [variations, setVariations] = useState(2);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [usedPrompt, setUsedPrompt] = useState("");
  const [promptOptimized, setPromptOptimized] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [previewId, setPreviewId] = useState("");
  const [loadingCandidate, setLoadingCandidate] = useState("");
  const balanceRevision = useRef(0);
  const [soundCredits, setSoundCredits] = useState<{
    usedCredits: number;
    weeklyLimit: number;
    remainingCredits: number;
  } | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const generateControllerRef = useRef<AbortController | null>(null);
  const previewRef = useRef<HTMLAudioElement | null>(null);

  const stopPreview = () => {
    if (previewRef.current) {
      previewRef.current.volume = 0;
      previewRef.current.pause();
      previewRef.current.src = "";
      previewRef.current.load();
      previewRef.current = null;
    }
    setPreviewId("");
  };

  const active = useContext(TabActivity);
  useLayoutEffect(() => {
    if (!active || !open) return;
    window.addEventListener("gma:stop-sound-previews", stopPreview);
    return () => {
      window.removeEventListener("gma:stop-sound-previews", stopPreview);
      stopPreview();
    };
  }, [active, open]);

  useEffect(() => {
    if (!open || !active) return;
    setSoundCredits(null);
    setServerConfigured(null);
    setError("");
    const timer = window.setTimeout(() => promptRef.current?.focus(), 50);
    let cancelled = false;
    fetch("/local/sounds/ai/status", { cache: "no-store", credentials: "include" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "AI 상태를 확인하지 못했습니다.");
        if (!cancelled) setStatus(data);
      })
      .catch((caught) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "AI 상태를 확인하지 못했습니다.");
      });
    const revision = balanceRevision.current;
    if (server) remoteRequest("/ai/credits")
      .then(async (response) => {
        const data = await response.json();
        if (response.ok && data.ok && data.sound && !cancelled && revision === balanceRevision.current) {
          setServerConfigured(data.sound.configured !== false);
          setSoundCredits(data.quotaDisabled?.sound ? {...data.sound, remainingCredits:-1} : data.sound);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, open, server, user]);

  useEffect(() => {
    generateControllerRef.current?.abort();
    generateControllerRef.current = null;
    stopPreview();
    setGenerating(false);
    setError("");
    setUsedPrompt("");
    setPromptOptimized(false);
    setCandidates([]);
  }, [soundName]);

  useEffect(() => () => {
    generateControllerRef.current?.abort();
    if (previewRef.current) {
      previewRef.current.pause();
      previewRef.current.src = "";
      previewRef.current.load();
    }
  }, []);

  if (!open) return null;

  const clampedDuration = Number.isFinite(durationSeconds)
    ? Math.max(0.5, Math.min(10, durationSeconds))
    : 0.5;
  const estimatedPerCall = Math.ceil(clampedDuration * 14);
  const estimatedCredits = estimatedPerCall * variations;
  const remainingCredits = soundCredits?.remainingCredits ?? 0;
  const hasEnoughCredits = !server || !soundCredits || remainingCredits < 0 || estimatedCredits <= remainingCredits;
  const ready = !loading && (server ? serverConfigured !== false : !!key.trim() || !!status?.elevenLabsConfigured);

  const generate = async () => {
    if (generating || !ready || !hasEnoughCredits) return;
    if (!server && !["localhost", "127.0.0.1"].includes(location.hostname)) {
      setError("개인 키는 로컬 클라이언트에서 사용하세요.");
      return;
    }
    const requestPrompt = prompt.trim();
    if (!requestPrompt) {
      setError("생성할 효과음 설명을 입력해 주세요.");
      promptRef.current?.focus();
      return;
    }
    generateControllerRef.current?.abort();
    const controller = new AbortController();
    generateControllerRef.current = controller;
    stopPreview();
    setGenerating(true);
    setError("");
    setUsedPrompt("");
    setPromptOptimized(false);
    setCandidates([]);
    try {
      const options = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          prompt: requestPrompt,
          modelId,
          durationSeconds,
          promptInfluence,
          loop,
          variations
        })
      };
      const response = server ? await remoteRequest("/api/ai/sound/generate", options)
        : await fetch("/local/sounds/ai/elevenlabs/generate", {
          ...options, redirect:"error", headers:{...options.headers,...(key.trim() ? {"X-GMA-ElevenLabs-Key":key.trim()} : {})}
        });
      const data = await response.json();
      if (server && data.credits && generateControllerRef.current === controller) {
        balanceRevision.current++;
        setSoundCredits(data.credits);
      }
      if (!response.ok) throw new Error(data.error || "ElevenLabs 효과음 생성에 실패했습니다.");
      if (generateControllerRef.current !== controller) return;
      setUsedPrompt(typeof data.usedPrompt === "string" ? data.usedPrompt : requestPrompt);
      setPromptOptimized(data.optimized === true);
      setCandidates(Array.isArray(data.candidates) ? data.candidates : []);
      if (!Array.isArray(data.candidates) || data.candidates.length === 0) {
        setError("생성된 후보가 없습니다.");
      }
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(caught instanceof Error ? caught.message : "ElevenLabs 효과음 생성에 실패했습니다.");
    } finally {
      if (server) window.dispatchEvent(new Event("ai-credits-refresh"));
      if (generateControllerRef.current === controller) {
        generateControllerRef.current = null;
        setGenerating(false);
      }
    }
  };

  const togglePreview = (candidate: Candidate) => {
    if (previewId === candidate.id && previewRef.current) {
      stopPreview();
      return;
    }
    onPlaybackStart?.();
    stopPreview();
    const audio = new Audio(`data:${candidate.mimeType};base64,${candidate.base64}`);
    audio.volume = 1;
    audio.loop = candidate.loop === true || loop;
    previewRef.current = audio;
    setPreviewId(candidate.id);
    audio.onended = () => {
      previewRef.current = null;
      setPreviewId("");
    };
    audio.play().catch((caught) => {
      stopPreview();
      setError(caught instanceof Error ? caught.message : "후보 미리듣기를 재생하지 못했습니다.");
    });
  };

  const loadCandidate = async (candidate: Candidate) => {
    onPlaybackStart?.();
    setLoadingCandidate(candidate.id);
    setError("");
    let context: AudioContext | null = null;
    try {
      context = new AudioContext();
      await context.resume().catch(() => {});
      const mp3Copy = base64ToArrayBuffer(candidate.base64).slice(0);
      const buffer = await context.decodeAudioData(mp3Copy);
      validateDecodedSoundBuffer(buffer);
      await onLoadBuffer(buffer, candidate.loop === true || loop);
      showNotice?.("AI 후보를 파형 에디터에 적용하고 저장했습니다.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "후보를 적용하고 저장하지 못했습니다.");
    } finally {
      if (context) {
        await context.close().catch(() => {});
      }
      setLoadingCandidate("");
    }
  };

  return (
    <aside
      className="flex h-full min-h-0 shrink-0 flex-col overflow-y-auto rounded-[4px] border-l border-[#424242] bg-[#282828]"
      style={{ width, flexShrink: 0, overscrollBehavior: "contain" }}
      onKeyDown={(event) => event.stopPropagation()}
      aria-label="ElevenLabs AI 효과음 생성"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#171717] px-3">
        <Bot size={16} className="text-[#75D69C]" />
        <div>
          <div className="text-[12px] font-bold text-[#EFEFEF]">AI 효과음 생성</div>
          <div className="text-[9px] text-[#8E9A91]">
            ElevenLabs Sound Effects · {generationMode === "sfx" ? "효과음(SFX)" : "효과음"}
          </div>
        </div>
        <button type="button" onClick={onClose} className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]" aria-label="AI 패널 닫기">
          <X size={15} />
        </button>
      </header>

      <div className="border-b border-[#171717] p-3">
        <fieldset disabled={loading || generating} className="mb-3 space-y-2 text-[11px] text-[#ddd]">
          <legend className="mb-1 text-[#aaa]">ElevenLabs 연결</legend>
          <div className="flex flex-wrap gap-3 accent-[#399e62]">
            <label className="flex items-center gap-1 has-[:disabled]:opacity-50">
              <input type="radio" name="soundMode" disabled={!authenticated} checked={server} onChange={()=>{
                setPersonal(false); setKey(""); sessionStorage.removeItem("gm_sound_mode"); sessionStorage.removeItem("gm_sound_byok");
              }}/>서버 요청
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" name="soundMode" checked={!server} onChange={()=>{
                setPersonal(true); sessionStorage.setItem("gm_sound_mode","personal");
              }}/>개인 키
            </label>
          </div>
          {!server && <>
            <div className="flex gap-1">
              <input type="password" autoComplete="off" aria-label="개인 ElevenLabs API 키" placeholder={status?.elevenLabsConfigured ? "비우면 로컬 환경 키 사용" : "ElevenLabs API 키"}
                className="field min-w-0 flex-1" value={key} onChange={e=>{
                  setKey(e.target.value);sessionStorage.setItem("gm_sound_byok",e.target.value);
                  setPersonal(true);sessionStorage.setItem("gm_sound_mode","personal");
                }}/>
              <button type="button" onClick={()=>{setKey("");sessionStorage.removeItem("gm_sound_byok");}}>지우기</button>
            </div>
            <p className="text-[10px] leading-4 text-[#bbb]">{!authenticated && "로그인하면 서버 요청을 사용할 수 있습니다. "}키는 이 탭에만 보관합니다. 개인 계정에 비용이 청구되며 서버 크레딧은 차감되지 않습니다.</p>
          </>}
          {server && serverConfigured===false && <p role="alert" className="text-[#f3a3a3]">서버에 ElevenLabs 키가 없습니다.</p>}
        </fieldset>
        {server && soundCredits && (
          <div className={`mb-3 rounded-[3px] border px-2 py-1.5 text-[9px] ${hasEnoughCredits
            ? "border-[#366A4A] bg-[#24382B] text-[#A6E3B9]"
            : "border-[#774040] bg-[#4A2424] text-[#FFAAAA]"}`}>
            <div>이번 주 잔여 {remainingCredits < 0 ? "무제한" : remainingCredits+" / "+soundCredits.weeklyLimit} · 예상 소모 {estimatedCredits} 크레딧</div>
            {!hasEnoughCredits && <div className="mt-1">잔여 크레딧이 부족합니다.</div>}
          </div>
        )}

        <label className="field-label">프롬프트
          <textarea
            ref={promptRef}
            maxLength={200}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                void generate();
              }
            }}
            spellCheck="false"
            placeholder="예: 묵직한 금속 문이 닫히는 소리, 8비트 코인 획득음"
            className="mt-1.5 h-[96px] w-full resize-none rounded-[4px] border border-[#454545] bg-[#1D1D1D] p-2.5 text-[11px] leading-5 text-[#E4E4E4] outline-none focus:border-[#4FAE74]"
          />
        </label>

        <div className="mt-2 flex flex-wrap gap-1">
          {PRESETS.map(([label, example]) => (
            <button key={label} type="button" onClick={() => setPrompt(example)}
              className="rounded-full border border-[#454545] bg-[#303030] px-2 py-1 text-[9px] text-[#BDBDBD] hover:border-[#56B67B] hover:text-[#E3F7EA]">
              {label}
            </button>
          ))}
        </div>

        <div className="mt-3 space-y-3">
          <div className="field-label">
            <span className="inline-flex items-center">
              모델
              <OptionTooltip text="SFX v3는 최신 고품질 효과음 모델이며, v2는 기존 호환 모델입니다. 반복(Loop) 옵션 사용 시 안정적인 루프를 위해 자동으로 v2 모델이 적용됩니다." />
            </span>
            <select className="field mt-1 h-8 !py-1 text-[10px]" value={modelId} onChange={(event) => setModelId(event.target.value as typeof modelId)}>
              <option value="eleven_text_to_sound_v3">SFX v3 (추천)</option>
              <option value="eleven_text_to_sound_v2">SFX v2</option>
            </select>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="field-label inline-flex items-center">
              길이
              <OptionTooltip text="생성할 효과음의 재생 시간(0.5~10초)입니다. 길이가 길수록 크레딧을 더 사용합니다." />
            </span>
          </div>
          <div className="field-label">
            <div className="mt-1 flex items-center gap-2">
              <input type="range" min={0.5} max={10} step={0.5} value={durationSeconds}
                onChange={(event) => setDurationSeconds(Number(event.target.value))} className="min-w-0 flex-1" />
              <span className="w-12 text-right font-mono text-[10px] text-[#CFCFCF]">{formatDuration(durationSeconds)}</span>
            </div>
          </div>

          <label className="flex items-center gap-2 text-[10px] text-[#DCDCDC]">
            <input type="checkbox" checked={loop} onChange={(event) => setLoop(event.target.checked)} />
            <span>
              <span className="inline-flex items-center">
                반복
                <OptionTooltip text="시작과 끝이 자연스럽게 이어지는 이음매 없는(Seamless) 루프 사운드를 생성합니다. 배경 환경음이나 지속 효과음에 적합합니다." />
              </span>
            </span>
          </label>

          <div className="field-label">
            <span className="inline-flex items-center">
              프롬프트 충실도
              <OptionTooltip text="값이 높을수록 입력한 프롬프트를 엄격하게 따르고, 낮을수록 더 다양하고 창의적인 변주를 생성합니다. (권장: 0.30)" />
            </span>
            <div className="mt-1 flex items-center gap-2">
              <input type="range" min="0" max="1" step="0.05" value={promptInfluence}
                onChange={(event) => setPromptInfluence(Number(event.target.value))} className="min-w-0 flex-1" />
              <span className="w-9 text-right font-mono text-[10px] text-[#CFCFCF]">{promptInfluence.toFixed(2)}</span>
            </div>
          </div>

          <div className="field-label">
            <span className="inline-flex items-center">
              생성 후보 수
              <OptionTooltip text="한 번에 생성할 사운드 변주 개수(1~3개)입니다. 개수가 많을수록 크레딧이 비례해 소모됩니다." />
            </span>
            <div className="mt-1 flex gap-1">
              {[1, 2, 3].map((count) => (
                <button key={count} type="button" onClick={() => setVariations(count)}
                  className={`h-8 flex-1 rounded-[3px] border text-[10px] ${variations === count
                    ? "border-[#36A364] bg-[#303D36] text-[#A6E3B9]"
                    : "border-[#454545] bg-[#303030] text-[#BDBDBD]"}`}>
                  {count}개
                </button>
              ))}
            </div>
          </div>

        </div>

        {error && (
          <div role="alert" className="mt-3 rounded-[3px] border border-[#774040] bg-[#4A2424] px-2 py-1.5 text-[9px] text-[#FFAAAA]">
            {error}
          </div>
        )}

        <button type="button" disabled={generating || !ready || !prompt.trim() || !hasEnoughCredits} onClick={() => void generate()}
          className="primary-button mt-3 h-9 w-full !min-h-9 text-[11px]">
          {generating ? <Loader2 size={13} className="animate-spin" /> : <WandSparkles size={13} />}
          {generating ? "효과음 생성 중..." : "효과음 생성"}
        </button>
      </div>

      {candidates.length > 0 && (
        <div className="space-y-2 p-3">
          {usedPrompt && (
            <details className="rounded-[4px] border border-[#454545] bg-[#202020] px-2 py-1.5">
              <summary className="cursor-pointer text-[9px] text-[#AFAFAF]">
                전송 프롬프트{promptOptimized ? " · 최적화됨" : " · 원문"}
              </summary>
              <div className="mt-1 whitespace-pre-wrap break-words text-[9px] leading-4 text-[#D0D0D0]">{usedPrompt}</div>
            </details>
          )}
          {candidates.map((candidate, index) => (
            <section key={candidate.id} className="rounded-[4px] border border-[#454545] bg-[#202020] p-2">
              <div className="mb-2 flex items-center gap-2">
                <span className="text-[10px] font-bold text-[#DCDCDC]">후보 #{index + 1}</span>
                {(candidate.loop === true || loop) && (
                  <span className="rounded-full border border-[#366A4A] bg-[#24382B] px-1.5 py-0.5 text-[8px] text-[#A6E3B9]">Loop</span>
                )}
                <span className="ml-auto text-[9px] text-[#8E8E8E]">{formatBytes(candidate.sizeBytes)}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                <button type="button" onClick={() => togglePreview(candidate)}
                  className={`grid h-8 w-8 place-items-center rounded-[3px] border ${previewId === candidate.id
                    ? "border-[#36A364] bg-[#303D36] text-[#5CD68D]"
                    : "border-[#454545] bg-[#303030] text-[#CFCFCF]"}`}
                  title={previewId === candidate.id ? "미리듣기 정지" : "미리듣기"}>
                  {previewId === candidate.id ? <Square size={10} fill="currentColor" /> : <Play size={12} />}
                </button>
                <button type="button" disabled={loadingCandidate === candidate.id} onClick={() => void loadCandidate(candidate)}
                  className="secondary-button h-8 !min-h-8 !px-2 text-[9px]">
                  {loadingCandidate === candidate.id ? <Loader2 size={11} className="animate-spin" /> : <WandSparkles size={11} />}
                  적용 및 저장
                </button>
              </div>
            </section>
          ))}
        </div>
      )}
    </aside>
  );
}
