import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";

type WorkspaceContextValue = {
  workspaceId: number | null;
  workspace: ReturnType<typeof useWorkspaceRecord>["workspace"];
  workspaces: Array<{ id: number; name: string; slug: string; isDemo: boolean }>;
  selectWorkspace: (id: number) => void;
  isLoading: boolean;
  error: unknown;
  canWrite: boolean;
  isAdmin: boolean;
  readOnlyDemo: boolean;
  start: string;
  end: string;
  days: number;
  setDays: (days: number) => void;
  ownerId?: number;
  setOwnerId: (id?: number) => void;
  channel?: "meta" | "google" | "tiktok" | "linkedin" | "email" | "organic";
  setChannel: (channel?: "meta" | "google" | "tiktok" | "linkedin" | "email" | "organic") => void;
  user: ReturnType<typeof useAuth>["user"];
  isAuthenticated: boolean;
  logout: () => void;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function useWorkspaceRecord(workspaceId: number | null) {
  const query = trpc.workspace.get.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: workspaceId !== null, retry: false },
  );
  return { workspace: query.data, query };
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const bootstrap = trpc.workspace.bootstrap.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<number | null>(null);
  const workspaceId = selectedWorkspaceId ?? bootstrap.data?.activeWorkspaceId ?? null;
  const [days, setDays] = useState(30);
  const [ownerId, setOwnerId] = useState<number>();
  const [channel, setChannel] = useState<WorkspaceContextValue["channel"]>();
  const { workspace, query: workspaceQuery } = useWorkspaceRecord(workspaceId);
  const range = useMemo(() => {
    const end = addUtcDays(toDateString(new Date()), -1);
    return { start: addUtcDays(end, -(days - 1)), end };
  }, [days]);
  const workspaces = useMemo(() => (bootstrap.data?.workspaces ?? []).map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    isDemo: workspace.isDemo,
  })), [bootstrap.data]);
  const role = workspace?.role ?? "viewer";
  const value: WorkspaceContextValue = {
    workspaceId,
    workspace,
    workspaces,
    selectWorkspace: (id) => {
      setSelectedWorkspaceId(id);
      setOwnerId(undefined);
      setChannel(undefined);
    },
    isLoading: bootstrap.isLoading || (workspaceId !== null && workspaceQuery.isLoading),
    error: bootstrap.error ?? workspaceQuery.error,
    canWrite: !!workspace && !workspace.readOnlyDemo && !["viewer", "analyst"].includes(role),
    isAdmin: !!workspace && !workspace.readOnlyDemo && ["owner", "admin"].includes(role),
    readOnlyDemo: workspace?.readOnlyDemo ?? true,
    start: range.start,
    end: range.end,
    days,
    setDays,
    ownerId,
    setOwnerId,
    channel,
    setChannel,
    user: auth.user,
    isAuthenticated: auth.isAuthenticated,
    logout: auth.logout,
  };
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace must be used within WorkspaceProvider");
  return value;
}
