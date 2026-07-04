import { spawn } from "node:child_process";
import { mkdir, opendir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, matchesGlob, relative } from "node:path";
import { type ToolSet, tool } from "ai";
import { z } from "zod/v4";
import type { AgentRuntimeWorkspaceToolName, AgentRuntimeWorkspaceToolScopePolicy } from "./contracts";
import { absoluteGlobBase, guardRuntimeGlob, guardRuntimePath, scanRuntimeBashCommand } from "./path-guard";

export interface AgentRuntimeWorkspaceToolDeps {
  scope: AgentRuntimeWorkspaceToolScopePolicy;
  toolNames?: readonly AgentRuntimeWorkspaceToolName[];
  env?: NodeJS.ProcessEnv;
}

export interface AgentRuntimeBashResult {
  command: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

const DEFAULT_TOOL_NAMES: readonly AgentRuntimeWorkspaceToolName[] = ["Bash", "Read", "Write", "Edit", "Glob", "Grep"];
const DEFAULT_BASH_TIMEOUT_MS = 120_000;
const DEFAULT_BASH_OUTPUT_LIMIT_BYTES = 24_000;
export const AGENT_RUNTIME_BASH_TRUNCATION_MARKER = "\n[sketch runtime output truncated]\n";

function enabledToolNames(input?: readonly AgentRuntimeWorkspaceToolName[]): Set<AgentRuntimeWorkspaceToolName> {
  return new Set(input ?? DEFAULT_TOOL_NAMES);
}

function assertReadAllowed(path: string, scope: AgentRuntimeWorkspaceToolScopePolicy): void {
  if (scope.blockedReadPaths.includes(path)) {
    throw new Error(`Access denied: ${path} must be handled through visual analysis, not direct file reads`);
  }
}

function truncateOutput(value: string, limitBytes: number): string {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.byteLength <= limitBytes) return value;
  return `${bytes.subarray(0, limitBytes).toString("utf8")}${AGENT_RUNTIME_BASH_TRUNCATION_MARKER}`;
}

async function collectFiles(root: string, limit = 2_000): Promise<string[]> {
  const results: string[] = [];
  const pending = [root];

  while (pending.length > 0 && results.length < limit) {
    const current = pending.pop();
    if (!current) continue;

    let dir: Awaited<ReturnType<typeof opendir>>;
    try {
      dir = await opendir(current);
    } catch {
      results.push(current);
      continue;
    }

    for await (const entry of dir) {
      const entryPath = join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        results.push(entryPath);
      }
      if (results.length >= limit) break;
    }
  }

  return results.sort();
}

async function runBash(params: {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  outputLimitBytes: number;
  abortSignal?: AbortSignal;
}): Promise<AgentRuntimeBashResult> {
  const startedAt = Date.now();

  return await new Promise<AgentRuntimeBashResult>((resolvePromise, reject) => {
    const child = spawn("/bin/sh", ["-lc", params.command], {
      cwd: params.cwd,
      env: { ...process.env, ...params.env },
      signal: params.abortSignal,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, params.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        command: params.command,
        exitCode,
        signal,
        stdout: truncateOutput(Buffer.concat(stdout).toString("utf8"), params.outputLimitBytes),
        stderr: truncateOutput(Buffer.concat(stderr).toString("utf8"), params.outputLimitBytes),
        timedOut,
        durationMs: Date.now() - startedAt,
      });
    });
  });
}

async function executeGlob(params: {
  pattern: string;
  path?: string | null;
  scope: AgentRuntimeWorkspaceToolScopePolicy;
}): Promise<{ matches: string[] }> {
  await guardRuntimeGlob({ pattern: params.pattern, basePath: params.path, scope: params.scope });
  const basePath = params.path
    ? (await guardRuntimePath({ path: params.path, scope: params.scope })).realpath
    : isAbsolute(params.pattern)
      ? (await guardRuntimePath({ path: absoluteGlobBase(params.pattern), scope: params.scope })).realpath
      : params.scope.allowedRoots.workspaceRoot.realpath;
  const files = await collectFiles(basePath);
  const matches = files.filter((file) => {
    if (isAbsolute(params.pattern)) return matchesGlob(file, params.pattern);
    return matchesGlob(relative(basePath, file), params.pattern);
  });
  return { matches: matches.slice(0, 1_000) };
}

async function executeGrep(params: {
  pattern: string;
  path?: string | null;
  include?: string | null;
  caseSensitive?: boolean;
  scope: AgentRuntimeWorkspaceToolScopePolicy;
}): Promise<{ matches: Array<{ path: string; line_number: number; line: string }> }> {
  const guardedRoot = await guardRuntimePath({
    path: params.path ?? params.scope.allowedRoots.workspaceRoot.path,
    scope: params.scope,
  });
  if (params.include) {
    await guardRuntimeGlob({ pattern: params.include, basePath: guardedRoot.realpath, scope: params.scope });
  }

  const regex = new RegExp(params.pattern, params.caseSensitive ? "" : "i");
  const files = await collectFiles(guardedRoot.realpath);
  const matches: Array<{ path: string; line_number: number; line: string }> = [];

  for (const file of files) {
    if (params.include && !matchesGlob(relative(guardedRoot.realpath, file), params.include)) continue;
    let content: string;
    try {
      content = await readFile(file, "utf8");
    } catch {
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (!regex.test(line)) continue;
      matches.push({ path: file, line_number: index + 1, line });
      if (matches.length >= 200) return { matches };
    }
  }

  return { matches };
}

export function createAgentRuntimeWorkspaceTools(deps: AgentRuntimeWorkspaceToolDeps): ToolSet {
  const enabled = enabledToolNames(deps.toolNames);
  const tools: ToolSet = {};

  if (enabled.has("Read")) {
    tools.Read = tool({
      description: "Read a UTF-8 text file inside the workspace or org Claude directory.",
      inputSchema: z.object({ file_path: z.string() }),
      execute: async ({ file_path }) => {
        const guarded = await guardRuntimePath({ path: file_path, scope: deps.scope });
        assertReadAllowed(guarded.realpath, deps.scope);
        return { path: guarded.realpath, content: await readFile(guarded.realpath, "utf8") };
      },
    });
  }

  if (enabled.has("Write")) {
    tools.Write = tool({
      description: "Write a UTF-8 text file inside the workspace or org Claude directory.",
      inputSchema: z.object({ file_path: z.string(), content: z.string() }),
      execute: async ({ file_path, content }) => {
        const guarded = await guardRuntimePath({ path: file_path, scope: deps.scope });
        await mkdir(dirname(guarded.realpath), { recursive: true });
        await writeFile(guarded.realpath, content, "utf8");
        return { path: guarded.realpath, bytes: Buffer.byteLength(content, "utf8") };
      },
    });
  }

  if (enabled.has("Edit")) {
    tools.Edit = tool({
      description: "Replace text in a UTF-8 file inside the workspace or org Claude directory.",
      inputSchema: z.object({
        file_path: z.string(),
        old_string: z.string(),
        new_string: z.string(),
        replace_all: z.boolean().optional(),
      }),
      execute: async ({ file_path, old_string, new_string, replace_all }) => {
        const guarded = await guardRuntimePath({ path: file_path, scope: deps.scope });
        const current = await readFile(guarded.realpath, "utf8");
        if (!current.includes(old_string)) throw new Error(`Edit failed: old_string not found in ${guarded.realpath}`);
        const next = replace_all ? current.split(old_string).join(new_string) : current.replace(old_string, new_string);
        await writeFile(guarded.realpath, next, "utf8");
        return { path: guarded.realpath, replacements: replace_all ? current.split(old_string).length - 1 : 1 };
      },
    });
  }

  if (enabled.has("Glob")) {
    tools.Glob = tool({
      description: "Find files by glob pattern inside the workspace or org Claude directory.",
      inputSchema: z.object({ pattern: z.string(), path: z.string().optional() }),
      execute: async ({ pattern, path }) => executeGlob({ pattern, path, scope: deps.scope }),
    });
  }

  if (enabled.has("Grep")) {
    tools.Grep = tool({
      description: "Search file contents inside the workspace or org Claude directory.",
      inputSchema: z.object({
        pattern: z.string(),
        path: z.string().optional(),
        include: z.string().optional(),
        case_sensitive: z.boolean().optional(),
      }),
      execute: async ({ pattern, path, include, case_sensitive }) =>
        executeGrep({ pattern, path, include, caseSensitive: case_sensitive, scope: deps.scope }),
    });
  }

  if (enabled.has("Bash")) {
    tools.Bash = tool({
      description: "Run a shell command scoped to the workspace.",
      inputSchema: z.object({
        command: z.string(),
        timeout_ms: z.number().int().positive().max(600_000).optional(),
        max_output_bytes: z.number().int().positive().max(200_000).optional(),
      }),
      execute: async ({ command, timeout_ms, max_output_bytes }, options) => {
        const scan = await scanRuntimeBashCommand({
          command,
          scope: deps.scope,
          canvasCliEnvVar: "CANVAS_CLI",
        });
        if (scan.behavior === "deny") throw new Error(scan.message);
        return await runBash({
          command,
          cwd: deps.scope.allowedRoots.workspaceRoot.realpath,
          env: deps.env ?? {},
          timeoutMs: timeout_ms ?? DEFAULT_BASH_TIMEOUT_MS,
          outputLimitBytes: max_output_bytes ?? DEFAULT_BASH_OUTPUT_LIMIT_BYTES,
          abortSignal: options.abortSignal,
        });
      },
    });
  }

  return tools;
}
