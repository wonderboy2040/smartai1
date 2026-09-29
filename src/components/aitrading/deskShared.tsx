// ============================================================
// src/components/aitrading/deskShared.tsx — v14.1 (slimmed)
// ------------------------------------------------------------
// v14.1: the India Intraday + CoinDCX desks were retired from the
// UI. Of the old shared desk kit only SectionLabel survives — the
// Portfolio tab uses it for its numbered section headers. Every
// board-specific export (RegimeChips, BreadthStrip, DeskStatsStrip,
// filters, freshness badges, view-mode helpers) went down with the
// two desks and their tests.
// ============================================================

export function SectionLabel({ num, title, sub }: { num: string; title: string; sub?: string }) {
  return (
    <div className="flex items-baseline gap-2.5 pt-2">
      <span className="text-[10px] font-black font-mono text-cyan-500/70">{num}</span>
      <span className="text-sm font-black text-slate-100 tracking-wide uppercase">{title}</span>
      {sub && <span className="text-[10px] text-slate-500 hidden sm:inline">— {sub}</span>}
    </div>
  );
}
