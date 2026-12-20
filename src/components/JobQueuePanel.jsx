import { memo } from "react";
import { CheckCircle2, Clock3, Download, RotateCcw } from "lucide-react";

function JobQueuePanel({ jobs, baseUrl, open }) {
  async function applyAsset(job) {
    const type = job.type === "pixel" ? "sprite" : job.type === "sfx" ? "sound" : null;
    if (!type) return;
    const name = `${type === "sprite" ? "spr" : "snd"}Generated_${job.jobId.slice(0, 8)}`;
    const response = await fetch("/api/local/gm-cli/add-resource", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type,
        name,
        sourceUrl: `${baseUrl}${job.resultUrl}`,
        folder: type === "sprite" ? "Sprites/Generated" : "Sounds/Generated"
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Project apply failed");
  }
  return (
    <aside className={`min-h-0 shrink-0 overflow-hidden border-l border-[#141414] bg-[#282828] transition-all duration-200 ${open ? "w-[300px] p-3" : "w-0 p-0"}`}>
      <div className="mb-3 flex items-center justify-between px-1">
        <div>
          <p className="text-[10px] font-bold tracking-[0.16em] text-[#6E6E6E]">ACTIVITY</p>
          <h2 className="mt-1 text-sm font-semibold">Job Queue</h2>
        </div>
        <RotateCcw size={14} className="text-[#6E6E6E]" />
      </div>
      <div className="max-h-[calc(100%-44px)] space-y-2 overflow-y-auto pr-1">
        {jobs.slice(0, 12).map((job) => (
          <article key={job.jobId} className="rounded-[4px] border border-[#424242] bg-[#282828] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#5CD68D]">{job.type}</span>
              {job.status === "done" ? <CheckCircle2 size={14} className="text-[#36A364]" /> : <Clock3 size={14} className={job.status === "error" ? "text-[#BE4141]" : "text-[#E2B97B]"} />}
            </div>
            <p className="mt-2 line-clamp-2 text-xs text-[#DCDCDC]">{job.prompt}</p>
            <div className="mt-2 h-1 overflow-hidden rounded-[2px] bg-[#141414]">
              <div className={`h-full transition-all ${job.status === "error" ? "bg-[#BE4141]" : "bg-[#36A364]"}`} style={{ width: `${job.progress || 0}%` }} />
            </div>
            <div className="mt-2 flex items-center justify-between text-[10px] text-[#9E9E9E]">
              <span className="truncate pr-2">{job.log}</span>
              <span>{job.progress || 0}%</span>
            </div>
            {job.status === "done" && job.resultUrl && (
              <div className="mt-3 flex gap-3">
                <a href={`${baseUrl}${job.resultUrl}`} target="_blank" rel="noreferrer" download className="flex items-center gap-1.5 text-xs font-bold text-[#5CD68D]">
                  <Download size={13} /> Download
                </a>
                {(job.type === "pixel" || job.type === "sfx") && (
                  <button onClick={() => applyAsset(job).catch((error) => alert(error.message))} className="text-xs font-bold text-[#5CD68D]">프로젝트에 적용</button>
                )}
              </div>
            )}
          </article>
        ))}
        {!jobs.length && <p className="rounded-[4px] border border-dashed border-[#424242] p-5 text-center text-xs text-[#6E6E6E]">No recent jobs</p>}
      </div>
    </aside>
  );
}

export default memo(JobQueuePanel);
