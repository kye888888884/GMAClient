import { useState } from "react";
import { geminiMode, personalKey } from "../auth/gemini";

export default function GeminiSettings({ authenticated, loading }) {
  const [choice, setChoice] = useState(() => geminiMode(true));
  const mode = authenticated ? choice : "byok";
  const [key, setKey] = useState(personalKey);
  return <fieldset disabled={loading} className="my-4 grid min-w-0 gap-2 border-t border-[#424242] pt-4 text-xs text-[#ccc]">
    <h3 className="font-semibold text-[#eee]">Gemini · Project Agent 및 코드 편집기</h3>
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {[[ "server", "서버 요청" ], [ "byok", "개인 API 키 (BYOK)" ]].map(([value, label]) =>
        <label key={value} className="flex items-center gap-2 has-disabled:opacity-50">
          <input type="radio" name="geminiMode" value={value} checked={mode === value}
            disabled={value === "server" && !authenticated} onChange={() => setChoice(value)} />
          {label}
        </label>)}
    </div>
    {loading ? <p>로그인 상태 확인 중…</p> : mode === "server"
      ? <p>로그인한 계정의 AI 크레딧을 사용합니다. 저장하면 이 탭의 개인 키를 지웁니다.</p>
      : <>
        {!authenticated && <p>비로그인 상태에서는 개인 키만 사용할 수 있습니다. 로그인하면 서버 요청을 선택할 수 있습니다.</p>}
        <div className="flex items-center gap-2">
          <input className="field min-w-0 flex-1" type="password" name="geminiKey" aria-label="Gemini API 키"
            placeholder="Gemini API 키" autoComplete="new-password" spellCheck={false} value={key}
            onChange={event => setKey(event.target.value)} />
          <button type="button" className="secondary-button" disabled={!key} onClick={() => setKey("")}>지우기</button>
        </div>
        <p>키는 이 탭의 세션에만 저장합니다. 로컬 브리지가 Google에 직접 요청하며 개인 키의 할당량을 사용합니다.</p>
      </>}
  </fieldset>;
}
