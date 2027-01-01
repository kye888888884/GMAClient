import { AlertTriangle, Check, Loader2, Save } from "lucide-react";

export type CodeSaveStatus = "idle" | "saved" | "dirty" | "saving" | "error";

type CodeSaveControlProps = {
  autoSave: boolean;
  autoSaveIntervalSec?: number;
  dirty: boolean;
  saving: boolean;
  status?: CodeSaveStatus;
  errorMessage?: string;
  blocked?: string;
  loading?: boolean;
  onSave: () => void;
  saveLabel?: string;
  compact?: boolean;
  className?: string;
};

export default function CodeSaveControl({
  autoSave,
  autoSaveIntervalSec,
  dirty,
  saving,
  status,
  errorMessage,
  blocked,
  loading = false,
  onSave,
  saveLabel = "저장 (Ctrl+S)",
  compact = false,
  className = ""
}: CodeSaveControlProps) {
  const isSaving = saving || status === "saving";
  const isError = !isSaving && status === "error";
  const sizeClass = compact ? "h-7 min-h-7 px-2 text-[10px]" : "h-8 min-h-8 px-2.5 text-[10px]";
  const iconSize = compact ? 11 : 12;

  if (autoSave) {
    const intervalHint = Number.isFinite(autoSaveIntervalSec) ? `${autoSaveIntervalSec}초` : "";
    if (blocked && dirty && !isSaving && !isError) {
      return <button type="button" onClick={onSave} disabled={loading} aria-live="polite"
        className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[#8E5937] bg-[#402C21] font-semibold text-[#FFC693] ${sizeClass} ${className}`}
        title={`${blocked}\n수정하면 자동 저장됩니다. 그대로 저장하려면 클릭하거나 Ctrl+S를 누르세요.`}>
        <AlertTriangle size={iconSize}/>자동 저장 보류
      </button>;
    }
    if (isError) {
      return (
        <button
          type="button"
          onClick={onSave}
          disabled={loading}
          className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[#8E4343] bg-[#442424] font-semibold text-[#FFB5B5] hover:bg-[#572D2D] disabled:cursor-not-allowed disabled:opacity-50 ${sizeClass} ${className}`}
          title={errorMessage ? `자동 저장 실패: ${errorMessage} · 클릭하여 재시도` : "자동 저장에 실패했습니다. 클릭하여 다시 저장"}
          aria-live="polite"
        >
          <AlertTriangle size={iconSize} />
          <span>{compact ? "재시도" : "저장 실패 · 재시도"}</span>
        </button>
      );
    }

    if (isSaving) {
      return (
        <span
          role="status"
          aria-live="polite"
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-[3px] border border-[#3E6378] bg-[#213642] font-semibold text-[#92CEF2] ${sizeClass} ${className}`}
        >
          <Loader2 size={iconSize} className="animate-spin" />
          <span>자동 저장 중...</span>
        </span>
      );
    }

    if (dirty) {
      return (
        <button
          type="button"
          onClick={onSave}
          disabled={loading}
          className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[#7E612C] bg-[#3A301D] font-semibold text-[#F0C872] hover:bg-[#493C24] disabled:cursor-not-allowed disabled:opacity-50 ${sizeClass} ${className}`}
          title={intervalHint ? `${intervalHint} 후 자동 저장 · 클릭하거나 Ctrl+S로 즉시 저장` : "클릭하거나 Ctrl+S로 즉시 저장"}
          aria-live="polite"
        >
          <span>{compact ? "저장 대기" : "자동 저장 대기"}</span>
        </button>
      );
    }

    return (
      <span
        role="status"
        aria-live="polite"
        className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[#3A634C] bg-[#21382B] font-semibold text-[#95DDB2] ${sizeClass} ${className}`}
        title={intervalHint ? `자동 저장 켜짐 (${intervalHint}) · Ctrl+S로 즉시 저장` : "자동 저장 켜짐 · Ctrl+S로 즉시 저장"}
      >
        <Check size={iconSize} />
        <span>자동 저장됨</span>
      </span>
    );
  }

  const disabled = loading || isSaving || (!dirty && !isError);
  const buttonSizeClass = compact ? "!h-7 !min-h-7 !px-2 text-[10px]" : "!h-8 !min-h-8 !px-3 text-[10px]";

  if (isError) {
    return (
      <button
        type="button"
        onClick={onSave}
        disabled={loading}
        className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[#8E4343] bg-[#442424] font-semibold text-[#FFB5B5] hover:bg-[#572D2D] disabled:cursor-not-allowed disabled:opacity-50 ${sizeClass} ${className}`}
        title={errorMessage ? `저장 실패: ${errorMessage} · 클릭하여 재시도 (Ctrl+S)` : "저장 재시도 (Ctrl+S)"}
      >
        <AlertTriangle size={iconSize} />
        <span>{compact ? "재시도" : "저장 실패 · 재시도"}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onSave}
      disabled={disabled}
      className={`primary-button shrink-0 ${buttonSizeClass} ${className}`}
      title={dirty ? "저장 (Ctrl+S)" : "이미 최신 버전이 저장되었습니다"}
    >
      {isSaving ? (
        <>
          <Loader2 size={iconSize} className="animate-spin" />
          <span>저장 중...</span>
        </>
      ) : dirty ? (
        <>
          <Save size={compact ? 12 : 13} />
          <span>{saveLabel}</span>
        </>
      ) : (
        <>
          <Check size={compact ? 12 : 13} />
          <span>저장됨</span>
        </>
      )}
    </button>
  );
}
