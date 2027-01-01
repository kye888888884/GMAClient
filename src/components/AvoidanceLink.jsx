import { Orbit } from "lucide-react";

export default function AvoidanceLink() {
  if (!import.meta.env.GMA_AVOIDANCE || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return null;
  return (
    <a href="/avoidance/" target="_blank" rel="noopener noreferrer"
      aria-label="Avoidance Studio 새 탭에서 열기" title="Avoidance Studio 새 탭에서 열기"
      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[3px] border border-[#396059] bg-[#233936] px-2 text-[11px] text-[#9ae5d0] hover:bg-[#304d49]">
      <Orbit size={14} /><span className="hidden md:inline">Avoidance</span>
    </a>
  );
}
