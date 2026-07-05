import { spawn } from "node:child_process";
import { mkdir, opendir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, matchesGlob, relative } from "node:path";
import type {
  BashInput,
  BashOutput,
  FileEditInput,
  FileEditOutput,
  FileReadInput,
  FileReadOutput,
  FileWriteInput,
  FileWriteOutput,
  GlobInput,
  GlobOutput,
  GrepInput,
  GrepOutput,
} from "@anthropic-ai/claude-agent-sdk/sdk-tools.js";
import { VISUAL_ANALYSIS_AGENT_TOOL_NAME } from "@sketch/shared";
import { type ToolSet, tool } from "ai";
import { z } from "zod/v4";
import { isImageFilePath } from "../permissions";
import type { AgentRuntimeWorkspaceToolName, AgentRuntimeWorkspaceToolScopePolicy } from "./contracts";
import {
  type AgentRuntimeGuardedPath,
  absoluteGlobBase,
  guardRuntimeGlob,
  guardRuntimePath,
  scanRuntimeBashCommand,
} from "./path-guard";

export interface AgentRuntimeWorkspaceToolDeps {
  scope: AgentRuntimeWorkspaceToolScopePolicy;
  toolNames?: readonly AgentRuntimeWorkspaceToolName[];
  env?: NodeJS.ProcessEnv;
}

interface CollectedFile {
  path: string;
  mtimeMs: number;
}

const DEFAULT_TOOL_NAMES: readonly AgentRuntimeWorkspaceToolName[] = ["Bash", "Read", "Write", "Edit", "Glob", "Grep"];
const DEFAULT_BASH_TIMEOUT_MS = 120_000;
const DEFAULT_BASH_OUTPUT_LIMIT_BYTES = 24_000;
const DEFAULT_GREP_HEAD_LIMIT = 250;
export const AGENT_RUNTIME_BASH_TRUNCATION_MARKER = "\n[sketch runtime output truncated]\n";
export const AGENT_RUNTIME_WORKSPACE_TOOL_PARITY_DELTAS = {
  Bash: "Phase 3a runs foreground shell commands only; SDK background-task and dangerouslyDisableSandbox inputs/outputs are deferred.",
  Read: "Phase 3a reads UTF-8 text files with offset/limit; SDK pages plus image/PDF/notebook output variants are deferred.",
  Write:
    "Phase 3a returns the SDK-required write fields; gitDiff and permission-dialog userModified metadata are deferred.",
  Edit: "Phase 3a preserves SDK uniqueness/not-found semantics and required output fields; gitDiff metadata is deferred.",
  Glob: "Phase 3a matches SDK pattern/path and mtime sorting, with a bounded filesystem walk before the SDK's 100-result cap.",
  Grep: "Phase 3a supports the common SDK ripgrep fields with JavaScript regex scanning; multiline and full rg type registry parity are deferred.",
} satisfies Record<AgentRuntimeWorkspaceToolName, string>;

const TYPE_GLOBS: Record<string, string> = {
  js: "**/*.js",
  jsx: "**/*.jsx",
  ts: "**/*.ts",
  tsx: "**/*.tsx",
  py: "**/*.py",
  md: "**/*.md",
  json: "**/*.json",
  yaml: "**/*.{yaml,yml}",
  yml: "**/*.yml",
};

function enabledToolNames(input?: readonly AgentRuntimeWorkspaceToolName[]): Set<AgentRuntimeWorkspaceToolName> {
  return new Set(input ?? DEFAULT_TOOL_NAMES);
}

function assertReadAllowed(path: AgentRuntimeGuardedPath, scope: AgentRuntimeWorkspaceToolScopePolicy): void {
  if (
    scope.blockedReadPaths.includes(path.realpath) ||
    (scope.blockImageReads &&
      (isImageFilePath(path.inputPath) || isImageFilePath(path.absolutePath) || isImageFilePath(path.realpath)))
  ) {
    throw new Error(
      `Direct image reads are not supported for this model. Use ${VISUAL_ANALYSIS_AGENT_TOOL_NAME} with this exact path instead: ${path.absolutePath}. Do not use Read, Bash, cat, base64, or conversion workarounds for this image.`,
    );
  }
}

function truncateOutput(value: string, limitBytes: number): string {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.byteLength <= limitBytes) return value;
  return `${bytes.subarray(0, limitBytes).toString("utf8")}${AGENT_RUNTIME_BASH_TRUNCATION_MARKER}`;
}

async function collectFiles(root: string, limit = 2_000): Promise<CollectedFile[]> {
  const results: CollectedFile[] = [];
  const pending = [root];

  while (pending.length > 0 && results.length < limit) {
    const current = pending.pop();
    if (!current) continue;

    let dir: Awaited<ReturnType<typeof opendir>>;
    try {
      dir = await opendir(current);
    } catch {
      const info = await stat(current).catch(() => null);
      if (info?.isFile()) results.push({ path: current, mtimeMs: info.mtimeMs });
      continue;
    }

    for await (const entry of dir) {
      const entryPath = join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        const info = await stat(entryPath).catch(() => null);
        results.push({ path: entryPath, mtimeMs: info?.mtimeMs ?? 0 });
      }
      if (results.length >= limit) break;
    }
  }

  return results.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
}

async function runBash(params: {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  outputLimitBytes: number;
  abortSignal?: AbortSignal;
}): Promise<BashOutput> {
  return await new Promise<BashOutput>((resolvePromise, reject) => {
    const child = spawn("/bin/sh", ["-lc", params.command], {
      cwd: params.cwd,
      env: { ...process.env, ...params.env },
      signal: params.abortSignal,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;
    let interrupted = false;

    const timer = setTimeout(() => {
      interrupted = true;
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

    child.on("close", (_exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        stdout: truncateOutput(Buffer.concat(stdout).toString("utf8"), params.outputLimitBytes),
        stderr: truncateOutput(Buffer.concat(stderr).toString("utf8"), params.outputLimitBytes),
        interrupted: interrupted || signal !== null,
      });
    });
  });
}

function lineNumberedContent(lines: readonly string[], startLine: number): string {
  return lines.map((line, index) => `${String(startLine + index).padStart(6)}→${line}`).join("\n");
}

async function executeRead(params: {
  file_path: string;
  offset?: number;
  limit?: number;
  scope: AgentRuntimeWorkspaceToolScopePolicy;
}): Promise<FileReadOutput> {
  const guarded = await guardRuntimePath({ path: params.file_path, scope: params.scope });
  assertReadAllowed(guarded, params.scope);
  const content = await readFile(guarded.realpath, "utf8");
  const lines = content.split(/\r?\n/);
  const startLine = params.offset ?? 1;
  const startIndex = Math.max(startLine - 1, 0);
  const selected =
    params.limit === undefined ? lines.slice(startIndex) : lines.slice(startIndex, startIndex + params.limit);

  return {
    type: "text",
    file: {
      filePath: guarded.realpath,
      content: lineNumberedContent(selected, startLine),
      numLines: selected.length,
      startLine,
      totalLines: lines.length,
    },
  };
}

function structuredPatch(originalFile: string | null, nextFile: string): FileEditOutput["structuredPatch"] {
  const oldLines = (originalFile ?? "").split(/\r?\n/);
  const newLines = nextFile.split(/\r?\n/);
  return [
    {
      oldStart: 1,
      oldLines: originalFile === null ? 0 : oldLines.length,
      newStart: 1,
      newLines: newLines.length,
      lines: [...oldLines.map((line) => `-${line}`), ...newLines.map((line) => `+${line}`)],
    },
  ];
}

async function executeEdit(
  params: FileEditInput & { scope: AgentRuntimeWorkspaceToolScopePolicy },
): Promise<FileEditOutput> {
  if (params.old_string === params.new_string) {
    throw new Error("Edit failed: old_string and new_string must be different");
  }

  const guarded = await guardRuntimePath({ path: params.file_path, scope: params.scope });
  assertReadAllowed(guarded, params.scope);
  const current = await readFile(guarded.realpath, "utf8");
  const occurrences = current.split(params.old_string).length - 1;
  if (occurrences === 0) throw new Error(`Edit failed: old_string not found in ${guarded.realpath}`);
  if (!params.replace_all && occurrences > 1) {
    throw new Error(`Edit failed: old_string must uniquely identify one replacement in ${guarded.realpath}`);
  }

  const next = params.replace_all
    ? current.split(params.old_string).join(params.new_string)
    : current.replace(params.old_string, params.new_string);
  await writeFile(guarded.realpath, next, "utf8");

  return {
    filePath: guarded.realpath,
    oldString: params.old_string,
    newString: params.new_string,
    originalFile: current,
    structuredPatch: structuredPatch(current, next),
    userModified: false,
    replaceAll: params.replace_all === true,
  };
}

async function executeWrite(
  params: FileWriteInput & { scope: AgentRuntimeWorkspaceToolScopePolicy },
): Promise<FileWriteOutput> {
  const guarded = await guardRuntimePath({ path: params.file_path, scope: params.scope });
  assertReadAllowed(guarded, params.scope);
  const originalFile = await readFile(guarded.realpath, "utf8").catch((error: unknown) => {
    const code =
      error && typeof error === "object" && "code" in error ? (error as NodeJS.ErrnoException).code : undefined;
    if (code === "ENOENT") return null;
    throw error;
  });
  await mkdir(dirname(guarded.realpath), { recursive: true });
  await writeFile(guarded.realpath, params.content, "utf8");

  return {
    type: originalFile === null ? "create" : "update",
    filePath: guarded.realpath,
    content: params.content,
    structuredPatch: structuredPatch(originalFile, params.content),
    originalFile,
  };
}

async function executeGlob(params: GlobInput & { scope: AgentRuntimeWorkspaceToolScopePolicy }): Promise<GlobOutput> {
  const startedAt = Date.now();
  await guardRuntimeGlob({ pattern: params.pattern, basePath: params.path, scope: params.scope });
  const basePath = params.path
    ? (await guardRuntimePath({ path: params.path, scope: params.scope })).realpath
    : isAbsolute(params.pattern)
      ? (await guardRuntimePath({ path: absoluteGlobBase(params.pattern), scope: params.scope })).realpath
      : params.scope.allowedRoots.workspaceRoot.realpath;
  const files = await collectFiles(basePath);
  const filenames: string[] = [];
  for (const file of files) {
    const matches = isAbsolute(params.pattern)
      ? matchesGlob(file.path, params.pattern)
      : matchesGlob(relative(basePath, file.path), params.pattern);
    if (!matches) continue;
    let guarded: AgentRuntimeGuardedPath;
    try {
      guarded = await guardRuntimePath({ path: file.path, scope: params.scope });
    } catch {
      continue;
    }
    filenames.push(guarded.realpath);
  }
  const limited = filenames.slice(0, 100);

  return {
    durationMs: Date.now() - startedAt,
    numFiles: filenames.length,
    filenames: limited,
    truncated: filenames.length > limited.length,
  };
}

function grepTypeGlob(type?: string): string | null {
  if (!type) return null;
  return TYPE_GLOBS[type] ?? `**/*.${type}`;
}

function applyGrepWindow<T>(items: readonly T[], input: Pick<GrepInput, "head_limit" | "offset">): T[] {
  const offset = input.offset ?? 0;
  const headLimit = input.head_limit ?? DEFAULT_GREP_HEAD_LIMIT;
  const offsetItems = items.slice(offset);
  return headLimit === 0 ? [...offsetItems] : offsetItems.slice(0, headLimit);
}

function grepLinePrefix(filePath: string, lineNumber: number, showLineNumbers: boolean): string {
  return showLineNumbers ? `${filePath}:${lineNumber}:` : `${filePath}:`;
}

async function executeGrep(params: GrepInput & { scope: AgentRuntimeWorkspaceToolScopePolicy }): Promise<GrepOutput> {
  if (params.multiline) {
    throw new Error("Grep multiline mode is not supported by the Phase 3a workspace tool implementation");
  }

  const guardedRoot = await guardRuntimePath({
    path: params.path ?? params.scope.allowedRoots.workspaceRoot.path,
    scope: params.scope,
  });
  if (params.glob) {
    await guardRuntimeGlob({ pattern: params.glob, basePath: guardedRoot.realpath, scope: params.scope });
  }

  const typeGlob = grepTypeGlob(params.type);
  const regex = new RegExp(params.pattern, params["-i"] ? "i" : "");
  const files = await collectFiles(guardedRoot.realpath);
  const before = params["-B"] ?? params["-C"] ?? params.context ?? 0;
  const after = params["-A"] ?? params["-C"] ?? params.context ?? 0;
  const outputMode = params.output_mode ?? "files_with_matches";
  const matchingFiles = new Set<string>();
  const contentLines: string[] = [];
  const counts: Array<{ file: string; count: number }> = [];

  for (const file of files) {
    const pathFromRoot = relative(guardedRoot.realpath, file.path);
    if (params.glob && !matchesGlob(pathFromRoot, params.glob)) continue;
    if (typeGlob && !matchesGlob(pathFromRoot, typeGlob)) continue;

    let content: string;
    let guardedFile: Awaited<ReturnType<typeof guardRuntimePath>>;
    try {
      guardedFile = await guardRuntimePath({ path: file.path, scope: params.scope });
    } catch {
      continue;
    }
    assertReadAllowed(guardedFile, params.scope);
    try {
      content = await readFile(guardedFile.realpath, "utf8");
    } catch {
      continue;
    }

    const lines = content.split(/\r?\n/);
    const matchedIndexes: number[] = [];
    for (const [index, line] of lines.entries()) {
      regex.lastIndex = 0;
      if (regex.test(line)) matchedIndexes.push(index);
    }
    if (matchedIndexes.length === 0) continue;

    matchingFiles.add(guardedFile.realpath);
    counts.push({ file: guardedFile.realpath, count: matchedIndexes.length });

    if (outputMode === "content") {
      const included = new Set<number>();
      for (const index of matchedIndexes) {
        for (
          let lineIndex = Math.max(0, index - before);
          lineIndex <= Math.min(lines.length - 1, index + after);
          lineIndex += 1
        ) {
          included.add(lineIndex);
        }
      }
      for (const index of Array.from(included).sort((a, b) => a - b)) {
        contentLines.push(
          `${grepLinePrefix(guardedFile.realpath, index + 1, params["-n"] ?? true)}${lines[index] ?? ""}`,
        );
      }
    }
  }

  const filenames = Array.from(matchingFiles);
  const appliedOffset = params.offset ?? 0;
  const appliedLimit = params.head_limit ?? DEFAULT_GREP_HEAD_LIMIT;

  if (outputMode === "count") {
    const countLines = applyGrepWindow(
      counts.map((entry) => `${entry.file}:${entry.count}`),
      params,
    );
    return {
      mode: "count",
      numFiles: filenames.length,
      filenames: applyGrepWindow(filenames, params),
      content: countLines.join("\n"),
      numLines: countLines.length,
      numMatches: counts.reduce((sum, entry) => sum + entry.count, 0),
      appliedLimit,
      appliedOffset,
    };
  }

  if (outputMode === "content") {
    const limitedLines = applyGrepWindow(contentLines, params);
    return {
      mode: "content",
      numFiles: filenames.length,
      filenames,
      content: limitedLines.join("\n"),
      numLines: limitedLines.length,
      numMatches: contentLines.length,
      appliedLimit,
      appliedOffset,
    };
  }

  return {
    mode: "files_with_matches",
    numFiles: filenames.length,
    filenames: applyGrepWindow(filenames, params),
    appliedLimit,
    appliedOffset,
  };
}

export function createAgentRuntimeWorkspaceTools(deps: AgentRuntimeWorkspaceToolDeps): ToolSet {
  const enabled = enabledToolNames(deps.toolNames);
  const tools: ToolSet = {};

  if (enabled.has("Read")) {
    tools.Read = tool({
      description: `Read a file inside the workspace or org Claude directory using the Claude SDK Read schema. ${AGENT_RUNTIME_WORKSPACE_TOOL_PARITY_DELTAS.Read}`,
      inputSchema: z.object({
        file_path: z.string(),
        offset: z.number().int().positive().optional(),
        limit: z.number().int().positive().optional(),
      }),
      execute: async ({ file_path, offset, limit }: FileReadInput) =>
        executeRead({ file_path, offset, limit, scope: deps.scope }),
    });
  }

  if (enabled.has("Write")) {
    tools.Write = tool({
      description: `Write a UTF-8 file inside the workspace or org Claude directory using the Claude SDK Write schema. ${AGENT_RUNTIME_WORKSPACE_TOOL_PARITY_DELTAS.Write}`,
      inputSchema: z.object({ file_path: z.string(), content: z.string() }),
      execute: async ({ file_path, content }: FileWriteInput) =>
        executeWrite({ file_path, content, scope: deps.scope }),
    });
  }

  if (enabled.has("Edit")) {
    tools.Edit = tool({
      description: `Replace text in a UTF-8 file using the Claude SDK Edit schema and uniqueness semantics. ${AGENT_RUNTIME_WORKSPACE_TOOL_PARITY_DELTAS.Edit}`,
      inputSchema: z.object({
        file_path: z.string(),
        old_string: z.string(),
        new_string: z.string(),
        replace_all: z.boolean().optional(),
      }),
      execute: async ({ file_path, old_string, new_string, replace_all }: FileEditInput) =>
        executeEdit({ file_path, old_string, new_string, replace_all, scope: deps.scope }),
    });
  }

  if (enabled.has("Glob")) {
    tools.Glob = tool({
      description: `Find files by glob pattern inside the workspace or org Claude directory, sorted by modified time. ${AGENT_RUNTIME_WORKSPACE_TOOL_PARITY_DELTAS.Glob}`,
      inputSchema: z.object({ pattern: z.string(), path: z.string().optional() }),
      execute: async ({ pattern, path }: GlobInput) => executeGlob({ pattern, path, scope: deps.scope }),
    });
  }

  if (enabled.has("Grep")) {
    tools.Grep = tool({
      description: `Search file contents using the Claude SDK Grep schema. Phase 3a supports content/files_with_matches/count, -i, -n, glob, type, head_limit, offset, and line context. ${AGENT_RUNTIME_WORKSPACE_TOOL_PARITY_DELTAS.Grep}`,
      inputSchema: z.object({
        pattern: z.string(),
        path: z.string().optional(),
        glob: z.string().optional(),
        output_mode: z.enum(["content", "files_with_matches", "count"]).optional(),
        "-B": z.number().int().nonnegative().optional(),
        "-A": z.number().int().nonnegative().optional(),
        "-C": z.number().int().nonnegative().optional(),
        context: z.number().int().nonnegative().optional(),
        "-n": z.boolean().optional(),
        "-i": z.boolean().optional(),
        type: z.string().optional(),
        head_limit: z.number().int().nonnegative().optional(),
        offset: z.number().int().nonnegative().optional(),
        multiline: z.boolean().optional(),
      }),
      execute: async (input: GrepInput) => executeGrep({ ...input, scope: deps.scope }),
    });
  }

  if (enabled.has("Bash")) {
    tools.Bash = tool({
      description: `Run a foreground shell command scoped to the workspace using the Claude SDK Bash schema. ${AGENT_RUNTIME_WORKSPACE_TOOL_PARITY_DELTAS.Bash}`,
      inputSchema: z.object({
        command: z.string(),
        timeout: z.number().int().positive().max(600_000).optional(),
        description: z.string().optional(),
      }),
      execute: async ({ command, timeout }: BashInput, options) => {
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
          timeoutMs: timeout ?? DEFAULT_BASH_TIMEOUT_MS,
          outputLimitBytes: DEFAULT_BASH_OUTPUT_LIMIT_BYTES,
          abortSignal: options.abortSignal,
        });
      },
    });
  }

  return tools;
}
