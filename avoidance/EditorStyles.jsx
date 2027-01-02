import css from "../src/style.css?inline";

// Keep GMA's Tailwind reset, theme and utilities out of the Studio document.
const scoped = css.replaceAll(":root", ":scope");
export default function EditorStyles({ scope = ".resource-shell" }) {
  return <style>{"@scope (" + scope + ") {" + scoped + "}"}</style>;
}
