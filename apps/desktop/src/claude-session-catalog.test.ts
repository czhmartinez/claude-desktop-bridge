import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseWindowsClaudeProcessSessions, projectIdForCwd, scanClaudeCatalog } from "./claude-session-catalog.js";

const directories: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGTERM");
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  delete process.env.BRIDGE_DISABLE_PROCESS_SCAN;
});

describe("Claude session process catalog", () => {
  it("treats Windows path casing as the same project", () => {
    expect(projectIdForCwd("C:\\Work\\Bridge", "win32"))
      .toBe(projectIdForCwd("c:\\work\\bridge", "win32"));
  });

  it("discovers Windows Claude Code writers and preserves their Desktop ancestry", () => {
    const sessionId = "33333333-3333-4333-8333-333333333333";
    const output = JSON.stringify([
      {
        ProcessId: 500,
        ParentProcessId: 400,
        Name: "claude.exe",
        CommandLine: `claude.exe --output-format stream-json --input-format stream-json --session-id ${sessionId}`,
      },
      {
        ProcessId: 400,
        ParentProcessId: 1,
        Name: "Claude.exe",
        CommandLine: "C:\\Users\\me\\AppData\\Local\\Programs\\Claude\\Claude.exe",
      },
    ]);

    expect(parseWindowsClaudeProcessSessions(output).get(sessionId)).toEqual([
      expect.objectContaining({
        pid: 500,
        entrypoint: "claude-desktop-3p",
        processAlive: true,
      }),
    ]);
  });

  it("accepts quoted Windows session arguments emitted by process inspection", () => {
    const sessionId = "44444444-4444-4444-8444-444444444444";
    const output = JSON.stringify([{
      ProcessId: 501,
      ParentProcessId: 1,
      Name: "claude.exe",
      CommandLine: `claude.exe --output-format=\"stream-json\" --input-format=\"stream-json\" --resume=\"${sessionId}\"`,
    }]);

    expect(parseWindowsClaudeProcessSessions(output).get(sessionId)).toEqual([
      expect.objectContaining({ pid: 501, entrypoint: "unknown" }),
    ]);
  });

  it("retains every live process registered for the same session without calling overlap a write conflict", async () => {
    const root = await mkdtemp(join(tmpdir(), "bridge-session-catalog-"));
    directories.push(root);
    const sessions = join(root, "sessions");
    const desktopSessions = join(root, "desktop-sessions");
    const project = join(root, "project");
    const sessionId = "11111111-1111-4111-8111-111111111111";
    await Promise.all([mkdir(sessions), mkdir(desktopSessions), mkdir(project)]);
    const desktopProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    const bridgeProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    children.push(desktopProcess, bridgeProcess);
    if (!desktopProcess.pid || !bridgeProcess.pid) throw new Error("Test process failed to start");
    await Promise.all([
      writeFile(join(sessions, "desktop.json"), JSON.stringify({
        pid: desktopProcess.pid,
        sessionId,
        cwd: project,
        startedAt: 1,
        entrypoint: "claude-desktop-3p",
        peerProtocol: "stream-json",
      })),
      writeFile(join(sessions, "bridge.json"), JSON.stringify({
        pid: bridgeProcess.pid,
        sessionId,
        cwd: project,
        startedAt: 2,
        entrypoint: "claude-bridge",
        peerProtocol: "agent-sdk",
      })),
      writeFile(join(desktopSessions, "desktop-session.json"), JSON.stringify({
        sessionId: "local-1",
        cliSessionId: sessionId,
        cwd: project,
        lastFocusedAt: 1,
      })),
    ]);
    process.env.BRIDGE_DISABLE_PROCESS_SCAN = "1";

    const catalog = await scanClaudeCatalog({
      sessions,
      tasks: join(root, "tasks"),
      projects: join(root, "projects"),
      desktopSessions: [desktopSessions],
    });
    expect(catalog.sessions[0]).toMatchObject({
      sessionId,
      processAlive: true,
      desktopProcessAlive: true,
      bridgeProcessAlive: true,
      processOverlap: true,
    });
    expect(catalog.sessions[0]?.activeProcesses).toEqual(expect.arrayContaining([
      expect.objectContaining({ pid: desktopProcess.pid, entrypoint: "claude-desktop-3p" }),
      expect.objectContaining({ pid: bridgeProcess.pid, entrypoint: "claude-bridge" }),
    ]));
    expect(catalog.sessions[0]?.activeProcesses).toHaveLength(2);
  });

  it("carries only sanitized Desktop profile provenance and ultracode into the internal catalog", async () => {
    const root = await mkdtemp(join(tmpdir(), "bridge-session-profile-catalog-"));
    directories.push(root);
    const desktopSessions = join(root, "Application Support", "Claude", "claude-code-sessions");
    const project = join(root, "project");
    const sessionId = "22222222-2222-4222-8222-222222222222";
    await Promise.all([mkdir(desktopSessions, { recursive: true }), mkdir(project)]);
    await writeFile(join(desktopSessions, "local_profile.json"), JSON.stringify({
      sessionId: "local-profile",
      cliSessionId: sessionId,
      cwd: project,
      lastFocusedAt: 10,
      model: "claude-opus-5",
      sessionSettings: { ultracode: true },
    }));
    process.env.BRIDGE_DISABLE_PROCESS_SCAN = "1";

    const catalog = await scanClaudeCatalog({
      sessions: join(root, "sessions"),
      tasks: join(root, "tasks"),
      projects: join(root, "projects"),
      desktopSessions: [desktopSessions],
    });
    expect(catalog.sessions[0]).toMatchObject({
      sessionId,
      sourceProfile: "claude",
      hostUltracode: true,
      hostModel: "claude-opus-5",
    });
    expect(JSON.stringify(catalog.sessions[0])).not.toContain(desktopSessions);
  });

  it("names SSH projects after their host and keeps the same path on two hosts apart", async () => {
    const root = await mkdtemp(join(tmpdir(), "bridge-session-ssh-catalog-"));
    directories.push(root);
    const desktopSessions = join(root, "Claude-3p", "claude-code-sessions");
    await mkdir(desktopSessions, { recursive: true });
    await Promise.all([
      writeFile(join(root, "Claude-3p", "ssh_configs.json"), JSON.stringify({
        configs: [{ id: "a", name: "build box", sshHost: "dev@10.0.0.5", sshPort: 2222 }],
      })),
      writeFile(join(desktopSessions, "local_a.json"), JSON.stringify({
        sessionId: "local-a",
        cliSessionId: "33333333-3333-4333-8333-333333333333",
        cwd: "/srv/app",
        lastFocusedAt: 30,
        sshConfig: { sshHost: "dev@10.0.0.5", sshPort: 2222 },
      })),
      writeFile(join(desktopSessions, "local_b.json"), JSON.stringify({
        sessionId: "local-b",
        cliSessionId: "44444444-4444-4444-8444-444444444444",
        cwd: "/srv/app",
        lastFocusedAt: 20,
        sshConfig: { sshHost: "root@10.0.0.6", sshPort: 22 },
      })),
    ]);
    process.env.BRIDGE_DISABLE_PROCESS_SCAN = "1";

    const catalog = await scanClaudeCatalog({
      sessions: join(root, "sessions"),
      tasks: join(root, "tasks"),
      projects: join(root, "projects"),
      desktopSessions: [desktopSessions],
    });
    expect(catalog.projects.map((project) => project.name)).toEqual(["build box · app", "10.0.0.6 · app"]);
    expect(new Set(catalog.projects.map((project) => project.projectId)).size).toBe(2);
    expect(catalog.projects.every((project) => project.projectId !== projectIdForCwd("/srv/app"))).toBe(true);
  });
});
