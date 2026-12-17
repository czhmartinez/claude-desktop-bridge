import { describe, expect, it } from "vitest";
import { summarizeMobileSessions } from "./mobile-session-filter.js";

describe("mobile session status", () => {
  it("uses actual approval requests, counts a session once, and excludes archived sessions", () => {
    const review = { sessionId: "review", turnState: "waiting" } as const;
    const waiting = { sessionId: "waiting", turnState: "waiting" } as const;
    const running = { sessionId: "running", turnState: "running" } as const;
    const queued = { sessionId: "queued", turnState: "queued" } as const;
    const archived = { sessionId: "archived", turnState: "running", archivedAt: 1 } as const;
    const result = summarizeMobileSessions([review, waiting, running, queued, archived],
      [{ sessionId: "review" }, { sessionId: "review" }, { sessionId: "archived" }]);
    expect(result.all).toEqual([review, waiting, running, queued]);
    expect(result.approval).toEqual([review]);
    expect(result.active).toEqual([running, queued]);
  });

  it("uses pending approvals in preference to a stale running state", () => {
    const session = { sessionId: "s", turnState: "running" } as const;
    const result = summarizeMobileSessions([session], [{ sessionId: "s" }, { sessionId: "other" }]);
    expect(result.active).toEqual([]);
    expect(result.approval).toEqual([session]);
  });
});
