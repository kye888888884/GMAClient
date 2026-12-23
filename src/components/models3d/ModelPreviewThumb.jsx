import { useEffect, useState } from "react";
import { Box } from "lucide-react";
import { getModelPreviewUrl, requestModelPreview, subscribeModelPreview } from "./modelPreview";

export default function ModelPreviewThumb({ name, model, upAxis = "+Z", size = 24, className = "" }) {
  const [url, setUrl] = useState(() => getModelPreviewUrl(name, model, upAxis));
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
    const cached = getModelPreviewUrl(name, model, upAxis);
    setUrl(cached);
    if (!cached && model?.build) {
      requestModelPreview(name, model, upAxis);
    }
    return subscribeModelPreview(name, nextUrl => {
      if (nextUrl) {
        setBroken(false);
        setUrl(nextUrl);
      }
    });
  }, [name, model?.build?.mtimeMs, model?.preview?.mtimeMs, upAxis]);

  const boxStyle = { width: size, height: size };
  if (url && !broken) {
    return (
      <span
        style={boxStyle}
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[3px] border border-[#454a4f] bg-[#1f2327] ${className}`}
      >
        <img
          src={url}
          alt=""
          style={boxStyle}
          className="h-full w-full object-contain"
          onError={() => {
            setBroken(true);
            if (model?.build) requestModelPreview(name, model, upAxis, true);
          }}
        />
      </span>
    );
  }

  return (
    <span
      style={boxStyle}
      className={`inline-flex shrink-0 items-center justify-center rounded-[3px] border border-[#404448] bg-[#23272b] text-[#9fb2ab] ${className}`}
    >
      <Box size={Math.max(12, Math.round(size * 0.6))} strokeWidth={1.7} aria-hidden="true" />
    </span>
  );
}
