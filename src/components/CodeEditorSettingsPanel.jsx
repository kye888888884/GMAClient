import { DeferredInput } from "./DeferredInput";
import { useEffect, useMemo, useState } from "react";
import { RefreshCw, RotateCcw, Search } from "lucide-react";
import {
  buildCodeFontFamily,
  DEFAULT_CODE_EDITOR_SETTINGS,
  resetCodeEditorSettings,
  saveCodeEditorSettings,
  useCodeEditorSettings
} from "../utils/codeEditorSettings";

const RECOMMENDED_FONTS = [
  "JetBrains Mono",
  "Fira Code",
  "Cascadia Code",
  "Cascadia Mono",
  "D2Coding",
  "Consolas",
  "Hack",
  "Source Code Pro",
  "IBM Plex Mono",
  "Victor Mono",
  "Iosevka",
  "Maple Mono",
  "Meslo",
  "Menlo",
  "Monaco",
  "NanumGothicCoding"
];

function fontSort(a, b) {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

export default function CodeEditorSettingsPanel() {
  const settings = useCodeEditorSettings();
  const [fonts, setFonts] = useState([]);
  const [fontError, setFontError] = useState("");
  const [fontLoading, setFontLoading] = useState(false);
  const [search, setSearch] = useState("");

  async function loadFonts(refresh = false) {
    setFontLoading(true);
    setFontError("");
    try {
      const response = await fetch(`/local/system-fonts${refresh ? "?refresh=1" : ""}`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "폰트 목록을 불러오지 못했습니다.");
      setFonts(Array.isArray(payload.fonts) ? [...new Set(payload.fonts)].sort(fontSort) : []);
      if (payload.error) setFontError(payload.error);
    } catch (error) {
      setFontError(error instanceof Error ? error.message : "폰트 목록을 불러오지 못했습니다.");
    } finally {
      setFontLoading(false);
    }
  }

  useEffect(() => {
    loadFonts(false);
  }, []);

  const groupedFonts = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const filtered = fonts.filter((font) => !query || font.toLocaleLowerCase().includes(query));
    const recommendedSet = new Set(
      RECOMMENDED_FONTS.filter((recommended) =>
        filtered.some((font) => font.toLocaleLowerCase() === recommended.toLocaleLowerCase())
      )
    );
    const recommended = RECOMMENDED_FONTS
      .map((name) => filtered.find((font) => font.toLocaleLowerCase() === name.toLocaleLowerCase()))
      .filter(Boolean)
      .sort(fontSort);
    const others = filtered.filter((font) => !recommendedSet.has(font)).sort(fontSort);
    return { recommended, others };
  }, [fonts, search]);

  function selectFont(fontFamily) {
    saveCodeEditorSettings({ ...settings, fontFamily });
  }

  function updateSetting(patch) {
    saveCodeEditorSettings({ ...settings, ...patch });
  }

  const previewFontFamily = buildCodeFontFamily(settings.fontFamily);
  const previewStyle = {
    fontFamily: previewFontFamily,
    fontSize: `${settings.fontSize}px`,
    fontWeight: settings.fontWeight,
    fontVariantLigatures: settings.ligatures ? "normal" : "none",
    fontFeatureSettings: settings.ligatures ? '"liga" 1, "calt" 1' : '"liga" 0, "calt" 0'
  };

  return (
    <section className="border-t border-[#424242] pt-4">
      <h3 className="mb-3 text-sm font-semibold text-[#EFEFEF]">코드 에디터</h3>
      <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
        <div className="min-w-0">
          <div className="mb-2 flex gap-2">
            <label className="relative min-w-0 flex-1">
              <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[#777]" />
              <input
                className="field h-8 !pl-7 !pr-2 text-xs"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="폰트 검색"
              />
            </label>
            <button type="button" onClick={() => loadFonts(true)} disabled={fontLoading} className="secondary-button h-8 !min-h-8 !px-2" title="폰트 목록 새로고침">
              <RefreshCw size={13} className={fontLoading ? "animate-spin" : ""} />
            </button>
          </div>
          <div className="max-h-[220px] overflow-y-auto rounded-[4px] border border-[#424242] bg-[#1F1F1F] p-1">
            <button
              type="button"
              onClick={() => selectFont("")}
              className={`mb-1 flex h-8 w-full items-center rounded-[3px] px-2 text-left text-xs ${settings.fontFamily === "" ? "bg-[#244D39] text-[#A6E3B9]" : "text-[#DCDCDC] hover:bg-[#333]"}`}
            >
              기본 모노스페이스
            </button>
            {groupedFonts.recommended.length > 0 && (
              <div>
                <div className="px-2 py-1 text-[9px] font-bold uppercase text-[#8B949E]">추천 코딩 폰트</div>
                {groupedFonts.recommended.map((font) => (
                  <button
                    key={`recommended-${font}`}
                    type="button"
                    onClick={() => selectFont(font)}
                    style={{ fontFamily: buildCodeFontFamily(font), fontWeight: settings.fontWeight }}
                    className={`flex h-8 w-full items-center rounded-[3px] px-2 text-left text-xs ${settings.fontFamily === font ? "bg-[#244D39] text-[#A6E3B9]" : "text-[#E6EDF3] hover:bg-[#333]"}`}
                  >
                    {font}
                  </button>
                ))}
              </div>
            )}
            {groupedFonts.others.length > 0 && (
              <div>
                <div className="px-2 py-1 text-[9px] font-bold uppercase text-[#8B949E]">전체 설치된 폰트</div>
                {groupedFonts.others.map((font) => (
                  <button
                    key={`font-${font}`}
                    type="button"
                    onClick={() => selectFont(font)}
                    style={{ fontFamily: buildCodeFontFamily(font), fontWeight: settings.fontWeight }}
                    className={`flex h-8 w-full items-center rounded-[3px] px-2 text-left text-xs ${settings.fontFamily === font ? "bg-[#244D39] text-[#A6E3B9]" : "text-[#E6EDF3] hover:bg-[#333]"}`}
                  >
                    {font}
                  </button>
                ))}
              </div>
            )}
          </div>
          {fontError && <p className="mt-2 text-[10px] text-[#F0B267]">{fontError}</p>}
        </div>

        <div className="min-w-0 space-y-3">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold text-[#9E9E9E]">폰트 크기</span>
              <span className="font-mono text-xs text-[#75D69C]">{settings.fontSize}px</span>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => updateSetting({ fontSize: Math.max(10, settings.fontSize - 1) })} className="secondary-button h-8 w-8 !min-h-8 !px-0">-</button>
              <input
                type="range"
                min="10"
                max="24"
                step="1"
                value={settings.fontSize}
                onChange={(event) => updateSetting({ fontSize: Number(event.target.value) })}
                className="min-w-0 flex-1"
              />
              <button type="button" onClick={() => updateSetting({ fontSize: Math.min(24, settings.fontSize + 1) })} className="secondary-button h-8 w-8 !min-h-8 !px-0">+</button>
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold text-[#9E9E9E]">굵기 (Weight)</span>
              <span className="font-mono text-xs text-[#75D69C]">{settings.fontWeight}</span>
            </div>
            <select
              className="field h-8 text-xs"
              value={settings.fontWeight}
              onChange={(event) => updateSetting({ fontWeight: Number(event.target.value) })}
            >
              {![200, 300, 350, 400, 500, 600, 700, 800].includes(settings.fontWeight) && (
                <option value={settings.fontWeight}>{settings.fontWeight}</option>
              )}
              <option value="200">200 (ExtraLight)</option>
              <option value="300">300 (Light)</option>
              <option value="350">350 (SemiLight)</option>
              <option value="400">400 (Regular)</option>
              <option value="500">500 (Medium)</option>
              <option value="600">600 (SemiBold)</option>
              <option value="700">700 (Bold)</option>
              <option value="800">800 (ExtraBold)</option>
            </select>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold text-[#9E9E9E]">들여쓰기 (Tab)</span>
              <span className="font-mono text-xs text-[#75D69C]">{settings.indentSize}칸</span>
            </div>
            <div className="flex gap-1.5" role="group" aria-label="탭 들여쓰기 칸 수">
              {[2, 4].map((size) => (
                <button
                  key={size}
                  type="button"
                  aria-pressed={settings.indentSize === size}
                  onClick={() => updateSetting({ indentSize: size })}
                  className={`h-8 flex-1 rounded-[3px] border text-xs ${
                    settings.indentSize === size
                      ? "border-[#36A364] bg-[#244D39] text-[#A6E3B9]"
                      : "border-[#454545] bg-[#303030] text-[#BDBDBD] hover:border-[#56B67B]"
                  }`}
                >
                  {size}칸
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-start gap-2 text-xs text-[#DCDCDC]">
            <input
              type="checkbox"
              checked={settings.ligatures}
              onChange={(event) => updateSetting({ ligatures: event.target.checked })}
              className="mt-0.5"
            />
            <span>
              폰트 합자 (Ligature) 사용
              <span className="mt-1 block text-[10px] leading-4 text-[#8B949E]">
                Fira Code, JetBrains Mono, Cascadia Code 등 합자 지원 폰트에서 !=, &lt;=, &gt;= 등을 결합 기호로 표시합니다.
              </span>
            </span>
          </label>

          <div className="rounded-[4px] border border-[#424242] bg-[#232323] p-3">
            <label className="flex items-start gap-2 text-xs text-[#DCDCDC]">
              <input
                type="checkbox"
                checked={settings.autoSave}
                onChange={(event) => updateSetting({ autoSave: event.target.checked })}
                className="mt-0.5"
              />
              <span>
                자동 저장 사용
                <span className="mt-1 block text-[10px] leading-4 text-[#8B949E]">
                  마지막 편집 후 설정한 시간이 지나면 자동으로 저장합니다. 다른 리소스나 탭으로 이동할 때는 먼저 저장합니다.
                </span>
              </span>
            </label>

            {settings.autoSave && (
              <div className="mt-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[10px] font-bold text-[#9E9E9E]">저장 대기 시간</span>
                  <span className="font-mono text-[10px] text-[#75D69C]">{settings.autoSaveIntervalSec}초</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {[0.7, 1, 2, 5, 10].map((seconds) => (
                    <button
                      key={seconds}
                      type="button"
                      onClick={() => updateSetting({ autoSaveIntervalSec: seconds })}
                      className={`h-7 rounded-[3px] border px-2 text-[9px] ${settings.autoSaveIntervalSec === seconds ? "border-[#36A364] bg-[#244D39] text-[#A6E3B9]" : "border-[#454545] bg-[#303030] text-[#BDBDBD] hover:border-[#56B67B]"}`}
                    >
                      {seconds}초
                    </button>
                  ))}
                  <DeferredInput
                    numeric
                    min="0.7" step="0.1"
                    max="60"
                    value={settings.autoSaveIntervalSec}
                    onCommit={(rawValue) => updateSetting({ autoSaveIntervalSec: Number(rawValue) })}
                    className="field h-7 w-[64px] text-center text-[10px]"
                    aria-label="자동 저장 대기 시간(초)"
                  />
                </div>
              </div>
            )}
          </div>

          <div>
            <div className="mb-1 text-[10px] font-bold text-[#8B949E]">실시간 코드 미리보기</div>
            <pre
              className="min-h-[72px] overflow-auto whitespace-pre-wrap rounded-[4px] border border-[#424242] bg-[#1D1D1D] p-3 leading-5 text-[#DCDCDC]"
              style={previewStyle}
            >{`if (a != b && x <= 1.0 && y >= 0.0) { // -> => ===\n${" ".repeat(settings.indentSize)}vec4 col = texture2D(gm_BaseTexture, v_vTexcoord);\n}`}
            </pre>
          </div>

          <button
            type="button"
            onClick={() => resetCodeEditorSettings()}
            className="secondary-button h-8 !min-h-8 px-3 text-xs"
          >
            <RotateCcw size={13} /> 기본값으로 초기화
          </button>
        </div>
      </div>
    </section>
  );
}
