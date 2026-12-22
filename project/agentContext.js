// The visible transcript keeps its rollback cards. Only the latest summary
// and subsequent turns are sent to Gemini, including on the next compaction.
export function activeTurns(turns) {
  const index = turns.findLastIndex(turn => turn?.data?.mode === "compact");
  return index < 0 ? turns : turns.slice(index);
}

export function chatWindow(turns, limit = 100) {
  if (turns.length <= limit) return turns;
  const summary = turns.findLastIndex(turn => turn?.data?.mode === "compact");
  return summary >= 0 && summary < turns.length - limit
    ? [turns[summary], ...turns.slice(1 - limit)] : turns.slice(-limit);
}

export function contextHistory(turns) {
  return activeTurns(chatWindow(turns)).map(turn => {
    if (turn.role === "user") {
      const files = turn.attachments?.length ? "\nAttached: " + turn.attachments.join(", ") : "";
      return { role: "user", content: (turn.content || "") + files };
    }
    const data = turn.data || {};
    let text = data.reply || data.question || turn.content || "";
    if (data.mode === "compact") text = "이전 대화 요약\n" + text;
    else if (data.rolledBack) text = "사용자가 이 요청의 변경 사항을 모두 복원했습니다.";
    else if (turn.applyState?.status === "applied") text = data.appliedSummary || text;
    else if (data.changedPaths?.length) text += "\n변경 파일: " + data.changedPaths.join(", ");
    return { role: "assistant", content: text };
  });
}

// Approximation only. No remote tokenizer call while the user is typing.
export function estimateTokens(text) {
  let quarters = 0;
  for (let i = 0; i < text.length; i++) quarters += text.charCodeAt(i) < 128 ? 1 : 4;
  return Math.ceil(quarters / 4);
}
