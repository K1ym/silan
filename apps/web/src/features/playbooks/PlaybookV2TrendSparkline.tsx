import type { PlaybookRunV2 } from "@/lib/v05Contracts";
import { Badge } from "@/ui/Badge";

export interface PlaybookV2TrendSparklineProps {
  runs: readonly PlaybookRunV2[];
}

export function PlaybookV2TrendSparkline({ runs }: PlaybookV2TrendSparklineProps) {
  const ordered = [...runs].sort((a, b) => a.createdAtMs - b.createdAtMs);
  const n = ordered.length;
  const [w, h, padX, padY] = [360, 92, 14, 12];
  const [usableW, usableH] = [w - padX * 2, h - padY * 2];
  const secs = ordered.map((r) => Math.max(0, Math.round(r.humanActiveMs / 1000)));
  const cnts = ordered.map((r) => Math.max(0, r.interventionCount));
  const [maxS, maxC] = [Math.max(...secs, 10), Math.max(...cnts, 1)];
  const xAt = (i: number) => (n <= 1 ? w / 2 : +(padX + (usableW * i) / (n - 1)).toFixed(1));
  const secPts = secs.map((v, i) => ({ x: xAt(i), y: +(padY + usableH * (1 - v / maxS)).toFixed(1) }));
  const cntPts = cnts.map((v, i) => ({ x: xAt(i), y: +(padY + usableH * (1 - v / maxC)).toFixed(1) }));
  const toPoly = (pts: { x: number; y: number }[]) =>
    pts.length === 1 ? `${pts[0].x},${pts[0].y} ${pts[0].x},${pts[0].y}` : pts.map((p) => `${p.x},${p.y}`).join(" ");
  const [firstSec, lastSec] = [secs[0] ?? 0, secs[n - 1] ?? 0];
  const dropPct = n >= 2 && firstSec > 0 ? Math.round(((firstSec - lastSec) / firstSec) * 100) : 0;
  const ariaLabel = n === 0
    ? "暂无运行记录，运行流程后将展示人工介入耗时趋势图"
    : `近 ${n} 轮运行人工介入耗时与介入次数趋势图，最新耗时 ${lastSec} 秒，介入 ${cnts[n - 1] ?? 0} 次`;

  return (
    <figure className="rounded-card border border-line-soft bg-canvas p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-meta font-medium text-ink">人工介入耗时与次数趋势{n > 0 ? `（近 ${n} 轮）` : ""}</span>
        <Badge tone={dropPct > 0 ? "accent" : "neutral"}>
          {n === 0 ? "等待首轮运行" : dropPct > 0 ? `耗时下降 ${dropPct}%` : `共 ${n} 轮记录`}
        </Badge>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={ariaLabel} className="block h-[92px] w-full">
        <line x1={padX} y1={padY} x2={w - padX} y2={padY} stroke="var(--line-soft)" strokeWidth="1" />
        <line x1={padX} y1={h / 2} x2={w - padX} y2={h / 2} stroke="var(--line-soft)" strokeWidth="1" />
        <line x1={padX} y1={h - padY} x2={w - padX} y2={h - padY} stroke="var(--line)" strokeWidth="1" />
        {n >= 1 && <polyline fill="none" stroke="var(--ink-4)" strokeWidth="1.3" strokeDasharray="3 3" points={toPoly(cntPts)} />}
        {n >= 1 && <polyline fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={toPoly(secPts)} />}
        {secPts.map((p, i) => (
          <circle key={ordered[i]?.id ?? i} cx={p.x} cy={p.y} r={i === n - 1 ? 3.4 : 2.2} fill="var(--accent)" />
        ))}
      </svg>
      <figcaption className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-micro text-ink-3">
        {n === 0 ? (
          <span>运行流程后将自动统计人工耗时与介入次数变化。</span>
        ) : (
          <>
            <span>实线：人工介入耗时 {n === 1 ? `${lastSec}秒` : `${firstSec}秒 → ${lastSec}秒`}</span>
            <span>虚线：介入次数 {n === 1 ? `${cnts[0]}次` : `${cnts[0]}次 → ${cnts[n - 1]}次`}</span>
          </>
        )}
      </figcaption>
    </figure>
  );
}
