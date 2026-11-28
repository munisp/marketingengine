import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";

export function useOverview() {
  const { workspaceId, start, end, ownerId, channel } = useWorkspace();
  return trpc.data.overview.useQuery(
    { workspaceId: workspaceId ?? 0, start, end, ownerId, channel },
    { enabled: workspaceId !== null, retry: false, refetchOnWindowFocus: false },
  );
}
