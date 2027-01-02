import { useLayoutEffect, useState } from "react";
import { Check, Palette } from "lucide-react";
import { defaultTheme, gmaThemes, themes } from "../utils/colorThemes";
import "./colorThemePicker.css";

export default function ColorThemePicker({ settings = gmaThemes }) {
  const { savedTheme, previewTheme } = settings;
  const [selected, setSelected] = useState(savedTheme);
  useLayoutEffect(() => previewTheme(selected), [previewTheme, selected]);
  useLayoutEffect(() => () => previewTheme(savedTheme()), [previewTheme, savedTheme]);

  function option(theme) {
    return <label key={theme.id} className="theme-option">
      <input className="theme-visually-hidden" type="radio" name="colorTheme" value={theme.id}
        checked={selected === theme} onChange={() => setSelected(theme)} />
      <span className="theme-sample" aria-hidden="true" style={{ background: theme.workspace, borderLeftColor: theme.panel }}>
        <i style={{ background: theme.accent }} />
        <i style={{ background: theme.text }} />
        <i style={{ background: theme.accent }} />
      </span>
      <span>{theme.name}</span>
      {selected === theme && <Check size={14} strokeWidth={3} aria-hidden="true" />}
    </label>;
  }

  return <fieldset className="theme-picker">
    <legend className="theme-visually-hidden">색상 테마</legend>
    <div className="theme-heading">
      <h2><Palette size={17} /> 색상 테마</h2>
      {option(defaultTheme)}
    </div>
    {["light", "dark"].map(mode =>
      <div className="theme-row" key={mode}>
        <strong>{mode === "light" ? "라이트" : "다크"}</strong>
        {themes.filter(theme => theme !== defaultTheme && theme.mode === mode).map(option)}
      </div>
    )}
  </fieldset>;
}
