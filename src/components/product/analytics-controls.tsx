import { Download, SlidersHorizontal } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "./workspace-provider";
import { ActionButton } from "./ui";

export function AnalyticsControls({ onExport, showFilters = true }: { onExport?: () => void; showFilters?: boolean }) {
  const { workspaceId, days, setDays, ownerId, setOwnerId, channel, setChannel } = useWorkspace();
  const members = trpc.workspace.members.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null && showFilters });
  return (
    <div className="analytics-controls">
      <SlidersHorizontal className="size-4 text-[var(--text-muted)]" aria-hidden="true" />
      <label>Period<select value={days} onChange={(event) => setDays(Number(event.target.value))}><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option></select></label>
      {showFilters ? <>
        <label>Owner<select value={ownerId ?? ""} onChange={(event) => setOwnerId(event.target.value ? Number(event.target.value) : undefined)}><option value="">All owners</option>{members.data?.map((member) => <option key={member.id} value={member.id}>{member.name ?? member.email}</option>)}</select></label>
        <label>Channel<select value={channel ?? ""} onChange={(event) => setChannel((event.target.value || undefined) as typeof channel)}><option value="">All channels</option>{["meta", "google", "tiktok", "linkedin", "email", "organic"].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      </> : null}
      {onExport ? <ActionButton variant="secondary" onClick={onExport}><Download className="size-4" />Export CSV</ActionButton> : null}
    </div>
  );
}
