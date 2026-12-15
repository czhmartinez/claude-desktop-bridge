import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findClaudeDesktopSessionId, listClaudeDesktopSessions } from "./claude-desktop-sessions.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("Claude Desktop session catalog", () => {
  it("labels SSH sessions with the connection name, falling back to the host", async () => {
    const profile = await mkdtemp(join(tmpdir(), "bridge-desktop-ssh-"));
    directories.push(profile);
    const root = join(profile, "claude-code-sessions");
    await mkdir(root, { recursive: true });
    await Promise.all([
      writeFile(join(profile, "ssh_configs.json"), JSON.stringify({
        configs: [{ id: "a", name: "build box", sshHost: "dev@10.0.0.5", sshPort: 2222 }],
      })),
      writeFile(join(root, "local_named.json"), JSON.stringify({
        sessionId: "local_named",
        cliSessionId: "named",
        cwd: "/srv/app",
        lastFocusedAt: 300,
        sshConfig: { sshHost: "dev@10.0.0.5", sshPort: 2222 },
      })),
      writeFile(join(root, "local_unnamed.json"), JSON.stringify({
        sessionId: "local_unnamed",
        cliSessionId: "unnamed",
        cwd: "/srv/app",
        lastFocusedAt: 200,
        sshConfig: { sshHost: "root@10.0.0.6" },
      })),
      writeFile(join(root, "local_here.json"), JSON.stringify({
        sessionId: "local_here",
        cliSessionId: "here",
        cwd: "/srv/app",
        lastFocusedAt: 100,
      })),
    ]);

    const sessions = await listClaudeDesktopSessions([root]);
    expect(sessions.map((session) => session.remoteHost)).toEqual([
      { label: "build box", key: "dev@10.0.0.5:2222" },
      { label: "10.0.0.6", key: "root@10.0.0.6:22" },
      undefined,
    ]);
  });

  it("reads session metadata without opening or controlling Claude", async () => {
    const root = await mkdtemp(join(tmpdir(), "bridge-desktop-session-"));
    directories.push(root);
    const nested = join(root, "profile", "project");
    await mkdir(nested, { recursive: true });
    await Promise.all([
      writeFile(join(nested, "local_old.json"), JSON.stringify({
        sessionId: "local_old",
        cliSessionId: "cli-session",
        cwd: "/work/project",
        lastFocusedAt: 100,
      })),
      writeFile(join(nested, "local_current.json"), JSON.stringify({
        sessionId: "local_current",
        cliSessionId: "cli-session",
        cwd: "/work/project",
        lastFocusedAt: 200,
        model: "claude-fable-5[1m]",
        effort: "high",
      })),
    ]);

    await expect(findClaudeDesktopSessionId([root], "cli-session")).resolves.toBe("local_current");
    const sessions = await listClaudeDesktopSessions([root]);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({
      sessionId: "local_current",
      model: "claude-fable-5[1m]",
      effort: "high",
    });
  });

  it("preserves profile provenance and ultracode without exposing a profile path", async () => {
    const root = await mkdtemp(join(tmpdir(), "bridge-desktop-profiles-"));
    directories.push(root);
    const official = join(root, "Application Support", "Claude", "claude-code-sessions");
    const thirdParty = join(root, "Application Support", "Claude-3p", "claude-code-sessions");
    await Promise.all([mkdir(official, { recursive: true }), mkdir(thirdParty, { recursive: true })]);
    await Promise.all([
      writeFile(join(official, "local_official.json"), JSON.stringify({
        sessionId: "local_official",
        cliSessionId: "official-session",
        cwd: "/work/official",
        lastFocusedAt: 200,
        model: "claude-opus-5",
        sessionSettings: { ultracode: true },
      })),
      writeFile(join(thirdParty, "local_3p.json"), JSON.stringify({
        sessionId: "local_3p",
        cliSessionId: "third-party-session",
        cwd: "/work/third-party",
        lastFocusedAt: 100,
        sessionSettings: { ultracode: false },
      })),
    ]);

    const sessions = await listClaudeDesktopSessions([official, thirdParty]);
    expect(sessions).toEqual([
      expect.objectContaining({
        sessionId: "local_official",
        profile: "claude",
        ultracode: true,
      }),
      expect.objectContaining({
        sessionId: "local_3p",
        profile: "claude-3p",
        ultracode: false,
      }),
    ]);
    expect(JSON.stringify(sessions)).not.toContain(root);
  });
});
