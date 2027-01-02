import { PanelsTopLeft, PictureInPicture2 } from "lucide-react";

export default function OpenFloatingButton({
  title = "플로팅 창으로 열기", codeOnly = false, primary = false, className = "", disabled, onClick
}) {
  const Icon = codeOnly ? PictureInPicture2 : PanelsTopLeft;
  const style = primary ? "primary-button" : "secondary-button";
  return <button type="button" title={title} aria-label={title} disabled={disabled} onClick={onClick}
    className={style + " !h-7 !w-7 !min-h-7 !p-0 shrink-0 " + className}>
    <Icon size={15} aria-hidden="true"/>
  </button>;
}
