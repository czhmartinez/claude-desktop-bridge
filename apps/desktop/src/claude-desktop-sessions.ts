import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BridgeEffort } from "@bridge/protocol";

interface DesktopSessionFile {
  sessionId?: unknown;
  cliSessionId?: unknown;
  cwd?: unknown;
  lastFocusedAt?: unknown;
  createdAt?: unknown;
  lastActivityAt?: unknown;
  isArchived?: unknown;
  title?: unknown;
  model?: unknown;
  effort?: unknown;
  sessionSettings?: unknown;
  sshConfig?: unknown;
}

export type ClaudeSessionEffort = BridgeEffort;
export type ClaudeDesktopProfile = "claude" | "claude-3p" | "unknown";

/** The SSH machine a Desktop session runs on, when it is not this computer. */
export interface ClaudeDesktopRemoteHost {
  /** Display name: the SSH connection's name in Claude Desktop, else the host without the user. */
  label: string;
  /** Stable identity (`user@host:port`); internal only, used to keep projects on different hosts apart. */
  key: string;
}

export interface ClaudeDesktopSession {
  sessionId: string;
  cliSessionId: string;
  cwd: string;
  lastFocusedAt: number;
  createdAt: number;
  lastActivityAt: number;
  title?: string;
  model?: string;
  effort?: ClaudeSessionEffort;
  profile: ClaudeDesktopProfile;
  ultracode?: boolean;
  remoteHost?: ClaudeDesktopRemoteHost;
}

function parseEffort(value: unknown): ClaudeSessionEffort | undefined {
  return value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
    ? value
    : undefined;
}

export function claudeDesktopProfileForPath(path: string): ClaudeDesktopProfile {
  const normalized = path.replaceAll("\\", "/");
  if (/(?:^|\/)Claude-3p(?:\/|$)/iu.test(normalized)) return "claude-3p";
  if (/(?:^|\/)Claude(?:\/|$)/iu.test(normalized)) return "claude";
  return "unknown";
}

function parseUltracode(value: unknown): boolean | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const ultracode = (value as Record<string, unknown>).ultracode;
  return typeof ultracode === "boolean" ? ultracode : undefined;
}

function sshAddress(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { sshHost, sshPort } = value as Record<string, unknown>;
  if (typeof sshHost !== "string" || !sshHost.trim()) return undefined;
  return `${sshHost.trim()}:${typeof sshPort === "number" ? sshPort : 22}`;
}

/** Names the user gave their SSH connections, from `ssh_configs.json` beside the sessions folder. */
async function readSshConnectionNames(sessionsRoot: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  let value: unknown;
  try {
    value = JSON.parse(await readFile(join(dirname(sessionsRoot), "ssh_configs.json"), "utf8"));
  } catch {
    return names;
  }
  const record = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const configs = Array.isArray(value) ? value : Array.isArray(record.configs) ? record.configs : [];
  for (const config of configs) {
    if (typeof config !== "object" || config === null) continue;
    const name = (config as Record<string, unknown>).name;
    const address = sshAddress(config);
    if (address && typeof name === "string" && name.trim() && !names.has(address)) {
      names.set(address, name.trim());
    }
  }
  return names;
}

function remoteHostFor(
  sshConfig: unknown,
  names: Map<string, string>,
): ClaudeDesktopRemoteHost | undefined {
  const key = sshAddress(sshConfig);
  if (!key) return undefined;
  const host = (sshConfig as { sshHost: string }).sshHost.trim().replace(/^[^@]*@/u, "");
  return { key, label: names.get(key) ?? host };
}

async function collectJsonFiles(root: string, depth = 3): Promise<string[]> {
  if (depth < 0) return [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name.startsWith("local_") && entry.name.endsWith(".json")) {
      files.push(path);
    } else if (entry.isDirectory() && depth > 0) {
      files.push(...await collectJsonFiles(path, depth - 1));
    }
  }
  return files;
}

export async function listClaudeDesktopSessions(roots: string[]): Promise<ClaudeDesktopSession[]> {
  const files = (await Promise.all(roots.map(async (root) => (
    (await collectJsonFiles(root)).map((file) => ({ file, root }))
  )))).flat();
  const sessions: ClaudeDesktopSession[] = [];
  const connectionNames = new Map<string, Promise<Map<string, string>>>();
  const namesFor = (root: string) => {
    let names = connectionNames.get(root);
    if (!names) {
      names = readSshConnectionNames(root);
      connectionNames.set(root, names);
    }
    return names;
  };
  for (const { file, root } of files) {
    let value: DesktopSessionFile;
    try {
      value = JSON.parse(await readFile(file, "utf8")) as DesktopSessionFile;
    } catch {
      continue;
    }
    if (
      value.isArchived === true ||
      typeof value.sessionId !== "string" ||
      typeof value.cliSessionId !== "string" ||
      typeof value.cwd !== "string"
    ) continue;
    const lastFocusedAt = typeof value.lastFocusedAt === "number" ? value.lastFocusedAt : 0;
    const createdAt = typeof value.createdAt === "number" ? value.createdAt : lastFocusedAt;
    const lastActivityAt = typeof value.lastActivityAt === "number" ? value.lastActivityAt : lastFocusedAt;
    const effort = parseEffort(value.effort);
    const ultracode = parseUltracode(value.sessionSettings);
    const remoteHost = value.sshConfig === undefined
      ? undefined
      : remoteHostFor(value.sshConfig, await namesFor(root));
    sessions.push({
      sessionId: value.sessionId,
      cliSessionId: value.cliSessionId,
      cwd: value.cwd,
      lastFocusedAt,
      createdAt,
      lastActivityAt,
      profile: claudeDesktopProfileForPath(root),
      ...(typeof value.title === "string" && value.title.trim() ? { title: value.title.trim() } : {}),
      ...(typeof value.model === "string" && value.model.trim() ? { model: value.model.trim() } : {}),
      ...(effort ? { effort } : {}),
      ...(ultracode !== undefined ? { ultracode } : {}),
      ...(remoteHost ? { remoteHost } : {}),
    });
  }
  return sessions.sort((left, right) => (
    Math.max(right.lastFocusedAt, right.lastActivityAt)
    - Math.max(left.lastFocusedAt, left.lastActivityAt)
  ));
}

export async function findClaudeDesktopSessionId(
  roots: string[],
  cliSessionId: string,
): Promise<string | undefined> {
  const sessions = await listClaudeDesktopSessions(roots);
  return sessions.find((session) => session.cliSessionId === cliSessionId)?.sessionId;
}
