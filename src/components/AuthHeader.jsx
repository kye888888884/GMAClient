import { useEffect, useState } from "react";
import { useAuth } from "../auth/AuthContext";

function getGoogleLoginUrl() {
  const remoteApiUrl = String(import.meta.env.VITE_REMOTE_API_URL || "").trim().replace(/\/+$/, "");
  return remoteApiUrl ? `${remoteApiUrl}/auth/google` : "/auth/google";
}

function getCreditsApiUrl() {
  const remoteApiUrl = String(import.meta.env.VITE_REMOTE_API_URL || "").trim().replace(/\/+$/, "");
  return remoteApiUrl ? `${remoteApiUrl}/ai/credits` : "/ai/credits";
}

export default function AuthHeader() {
  const { authenticated, user, loading, logout } = useAuth();
  const [imageFailed, setImageFailed] = useState(false);
  const [credits, setCredits] = useState(null);

  useEffect(() => {
    setImageFailed(false);
  }, [user?.picture]);

  useEffect(() => {
    let cancelled = false;
    const refreshCredits = async () => {
      try {
        const response = await fetch(getCreditsApiUrl(), {
          cache: "no-store",
          credentials: "include"
        });
        const data = await response.json();
        if (!cancelled && data.ok) setCredits(data);
      } catch {
        if (!cancelled) setCredits(null);
      }
    };
    void refreshCredits();
    window.addEventListener("ai-credits-refresh", refreshCredits);
    return () => {
      cancelled = true;
      window.removeEventListener("ai-credits-refresh", refreshCredits);
    };
  }, [authenticated, loading]);

  const formatNumber = (value, fractionDigits = 0) => new Intl.NumberFormat("ko-KR", {
    maximumFractionDigits: fractionDigits
  }).format(Number(value) || 0);

  const getRemainingPercent = (remaining, limit) => {
    const remainingValue = Number(remaining);
    const limitValue = Number(limit);
    if (remainingValue < 0 || limitValue < 0) return 100;
    if (!Number.isFinite(remainingValue) || !Number.isFinite(limitValue) || limitValue <= 0) return 0;
    return Math.max(0, Math.min(100, (remainingValue / limitValue) * 100));
  };

  const getLowestRemainingPercent = () => {
    if (!credits) return 100;
    const percentages = [
      getRemainingPercent(credits.agent?.remainingCredits, credits.agent?.weeklyLimit),
      getRemainingPercent(credits.sound?.remainingCredits, credits.sound?.weeklyLimit),
      getRemainingPercent(credits.image?.remainingCount, credits.image?.weeklyLimit)
    ];
    if (credits.quotaDisabled?.agent) percentages[0] = 100;
    if (credits.quotaDisabled?.sound) percentages[1] = 100;
    if (credits.quotaDisabled?.image) percentages[2] = 100;
    return Math.min(...percentages);
  };

  const remainingPercent = getLowestRemainingPercent();
  const donutColor = remainingPercent > 30
    ? "#34D399"
    : remainingPercent >= 10
      ? "#F59E0B"
      : "#EF4444";
  const circumference = 2 * Math.PI * 6.5;
  const dashOffset = circumference * (1 - remainingPercent / 100);

  const isUnlimited = (item, quotaDisabled) => (
    quotaDisabled || Number(item?.weeklyLimit) < 0 || Number(item?.remainingCredits) < 0 || Number(item?.remainingCount) < 0
  );

  const agentUnlimited = isUnlimited(credits?.agent, credits?.quotaDisabled?.agent);
  const soundUnlimited = isUnlimited(credits?.sound, credits?.quotaDisabled?.sound);
  const imageUnlimited = isUnlimited(credits?.image, credits?.quotaDisabled?.image);

  const agentRemainingText = agentUnlimited
    ? "무제한"
    : `${formatNumber(credits?.agent?.remainingCredits, 1)} / ${formatNumber(credits?.agent?.weeklyLimit)}`;
  const soundRemainingText = soundUnlimited
    ? "무제한"
    : `${formatNumber(credits?.sound?.remainingCredits)} / ${formatNumber(credits?.sound?.weeklyLimit)} 크레딧`;
  const imageRemainingText = imageUnlimited
    ? "무제한"
    : `${formatNumber(credits?.image?.remainingCount)} / ${formatNumber(credits?.image?.weeklyLimit)}개`;

  const miniProgressPercent = (itemType) => {
    if (!credits) return 100;
    if (itemType === "agent") return getRemainingPercent(credits.agent?.remainingCredits, credits.agent?.weeklyLimit);
    if (itemType === "sound") return getRemainingPercent(credits.sound?.remainingCredits, credits.sound?.weeklyLimit);
    return getRemainingPercent(credits.image?.remainingCount, credits.image?.weeklyLimit);
  };

  const creditBadge = (
    <div className="relative z-[60] group">
      <button
        type="button"
        className="flex h-9 items-center gap-1.5 rounded-[3px] border border-[#424242] bg-[#2B2B2B] px-2.5 text-[10px] font-bold text-[#BFDAC8] hover:border-[#5A8A70]"
        aria-label="AI 크레딧 잔여 현황"
      >
        <span>AI</span>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
          <circle cx="9" cy="9" r="6.5" fill="none" stroke="#454545" strokeWidth="2.5" />
          <circle
            cx="9"
            cy="9"
            r="6.5"
            fill="none"
            stroke={donutColor}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 9 9)"
            className="transition-all duration-300"
          />
        </svg>
      </button>
      {credits && (
        <div className="invisible absolute right-0 top-full mt-2 w-[280px] rounded-[6px] border border-[#4A4A4A] bg-[#202020] p-3 text-xs text-[#E1E1E1] opacity-0 shadow-[0_12px_32px_rgba(0,0,0,0.45)] transition-opacity duration-150 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100">
          <div className="mb-2.5">
            <div className="font-bold text-[#F1F1F1]">이번 주 AI 잔여 크레딧</div>
            <div className="mt-0.5 text-[9px] text-[#999]">매주 월요일 초기화</div>
          </div>

          <div className="space-y-2.5">
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[#CFCFCF]">코드 에이전트</span>
                <span className="shrink-0 text-[10px] text-[#A7CDB6]">{agentRemainingText}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[#3A3A3A]">
                <div className="h-full rounded-full bg-[#34D399] transition-all duration-300" style={{ width: `${miniProgressPercent("agent")}%` }} />
              </div>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[#CFCFCF]">효과음 생성</span>
                <span className="shrink-0 text-[10px] text-[#A7CDB6]">{soundRemainingText}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[#3A3A3A]">
                <div className="h-full rounded-full bg-[#34D399] transition-all duration-300" style={{ width: `${miniProgressPercent("sound")}%` }} />
              </div>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[#CFCFCF]">이미지 생성</span>
                <span className="shrink-0 text-[10px] text-[#A7CDB6]">{imageRemainingText}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[#3A3A3A]">
                <div className="h-full rounded-full bg-[#34D399] transition-all duration-300" style={{ width: `${miniProgressPercent("image")}%` }} />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  if (loading) {
    return (
      <div className="flex items-center gap-2">
        {creditBadge}
        <div className="h-9 rounded-[3px] border border-[#424242] bg-[#2B2B2B] px-3 py-2 text-xs text-[#777]">
          로그인 확인 중
        </div>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="flex items-center gap-2">
        {creditBadge}
        <button
          type="button"
          onClick={() => { window.location.href = getGoogleLoginUrl(); }}
          className="h-9 rounded-[3px] border border-[#4A7D60] bg-[#2D6C4B] px-3 text-xs font-bold text-white hover:bg-[#348158]"
        >
          Google 로그인
        </button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      {creditBadge}
      <div className="flex h-9 items-center gap-2 rounded-[3px] border border-[#424242] bg-[#2B2B2B] px-2">
        {user?.picture && !imageFailed ? (
          <img
            src={user.picture}
            alt=""
            className="h-6 w-6 rounded-full object-cover"
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
          />
        ) : (
          <div className="grid h-6 w-6 place-items-center rounded-full bg-[#3C6F55] text-[10px] font-bold text-white">
            G
          </div>
        )}
        <button
          type="button"
          onClick={logout}
          className="ml-1 h-7 rounded-[3px] border border-[#5A3B3B] px-2 text-[10px] text-[#D5A7A7] hover:bg-[#4A2929]"
        >
          로그아웃
        </button>
      </div>
    </div>
  );
}
