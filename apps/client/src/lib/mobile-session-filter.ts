import type { BridgePermissionInfo, BridgeSessionInfo } from "@bridge/protocol";

export type MobileSessionFilter = "all" | "approval" | "active";

export function summarizeMobileSessions<T extends Pick<BridgeSessionInfo, "sessionId" | "turnState" | "archivedAt">>(
  sessions: readonly T[],
  permissions: readonly Pick<BridgePermissionInfo, "sessionId">[],
): Record<MobileSessionFilter, T[]> {
  const pending = new Set(permissions.map(({ sessionId }) => sessionId));
  const result: Record<MobileSessionFilter, T[]> = { all: [], approval: [], active: [] };
  for (const session of sessions) {
    if (session.archivedAt != null) continue;
    result.all.push(session);
    if (pending.has(session.sessionId)) result.approval.push(session);
    else if (session.turnState === "running" || session.turnState === "queued") result.active.push(session);
  }
  return result;
}
