import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { call, type InboxResult, type StatusResult } from "./api.ts";

// What the views read and do. Work the worker does after a command (reading X, judging) shows up a
// moment later, so a query keeps asking every two seconds while any job is still running.

const busy = (s: StatusResult | undefined) =>
  s?.recentJobs.some((j) => j.finishedAt === null) ?? false;

export function useStatus() {
  return useQuery({
    queryKey: ["status"],
    queryFn: () => call<StatusResult>("status"),
    refetchInterval: (q) => (busy(q.state.data) ? 2000 : false),
  });
}

export function useInbox() {
  const status = useStatus();
  return useQuery({
    queryKey: ["inbox"],
    queryFn: () => call<InboxResult>("inbox"),
    refetchInterval: (q) =>
      (q.state.data?.judging ?? 0) > 0 || busy(status.data) ? 2000 : false,
  });
}

/** A command that changes something; afterwards every view reads again. */
export function useCommand<P extends object>(command: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (props: P) => call<Record<string, unknown>>(command, props),
    onSettled: () => client.invalidateQueries(),
  });
}

/** "3 min ago", "2 h ago", "4 d ago". */
export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}
