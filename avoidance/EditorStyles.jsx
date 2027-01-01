import css from "../src/style.css?inline";

// Keep GMA's Tailwind reset, theme and utilities out of the Studio document.
const scoped = "@scope (.resource-shell) {" + css.replaceAll(":root", ":scope") + "}";
export default function EditorStyles() {
  return <style>{scoped}</style>;
}
