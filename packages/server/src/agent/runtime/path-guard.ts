import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  AgentRuntimeAllowedRoot,
  AgentRuntimeContainmentAllowReason,
  AgentRuntimeRealpathContainmentDecision,
  AgentRuntimeWorkspaceToolScopePolicy,
} from "./contracts";

export interface AgentRuntimePathGuardInput {
  workspaceRoot: string;
  orgClaudeDir?: string | null;
  blockedReadPaths?: readonly string[];
}

export interface AgentRuntimeGuardedPath {
  inputPath: string;
  absolutePath: string;
  realpath: string;
  root: AgentRuntimeAllowedRoot;
}

export interface AgentRuntimeBashPathScanResult {
  behavior: "allow" | "deny";
  message?: string;
  blockedPath?: string;
}

const ABSOLUTE_PATH_PATTERN = /(?:^|[\s"'=:(])((?:\/[^\s"'`$|&;<>)]*)+)/g;
const SHELL_TOKEN_PATTERN = /'([^']*)'|"([^"]*)"|([^\s|&;<>]+)/g;
const GLOB_SYNTAX_PATTERN = /[*?[\]{}]/;

function isInsideDir(filePath: string, dir: string): boolean {
  const rel = relative(dir, filePath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function rawAbsolutePath(filePath: string, cwd: string): string {
  if (isAbsolute(filePath)) return filePath;
  return `${cwd}${sep}${filePath}`;
}

async function realpathIfExists(filePath: string): Promise<string | null> {
  try {
    await lstat(filePath);
    return await realpath(filePath);
  } catch {
    return null;
  }
}

export async function resolveRealpathWithExistingAncestor(filePath: string): Promise<string | null> {
  if (!isAbsolute(filePath)) return null;
  let currentPath: string = sep;
  const segments = filePath.split(/[\\/]+/).filter((segment) => segment.length > 0);

  for (const segment of segments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      currentPath = dirname(currentPath);
      continue;
    }

    const candidate = currentPath === sep ? `${sep}${segment}` : join(currentPath, segment);
    let stat: Awaited<ReturnType<typeof lstat>>;
    try {
      stat = await lstat(candidate);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error)) return null;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        currentPath = candidate;
        continue;
      }
      return null;
    }

    if (stat.isSymbolicLink()) {
      try {
        currentPath = await realpath(candidate);
      } catch {
        return null;
      }
      continue;
    }

    currentPath = candidate;
  }

  return currentPath;
}

async function createAllowedRoot(
  kind: AgentRuntimeAllowedRoot["kind"],
  rootPath: string,
): Promise<AgentRuntimeAllowedRoot> {
  const absolutePath = resolve(rootPath);
  const rootRealpath = await realpathIfExists(absolutePath);
  if (!rootRealpath) {
    throw new Error(`Runtime tool root does not exist or cannot be resolved: ${absolutePath}`);
  }
  return { kind, path: absolutePath, realpath: rootRealpath };
}

export async function createAgentRuntimeWorkspaceToolScopePolicy(
  input: AgentRuntimePathGuardInput,
): Promise<AgentRuntimeWorkspaceToolScopePolicy> {
  const workspaceRoot = await createAllowedRoot("workspace-root", input.workspaceRoot);
  const orgClaudeDir = input.orgClaudeDir ? await createAllowedRoot("org-claude-dir", input.orgClaudeDir) : null;
  const blockedReadPaths = await Promise.all(
    (input.blockedReadPaths ?? []).map(async (path) => {
      const resolved = await resolveRealpathWithExistingAncestor(rawAbsolutePath(path, workspaceRoot.path));
      return resolved ?? resolve(path);
    }),
  );

  return {
    allowedRoots: { workspaceRoot, orgClaudeDir },
    blockedReadPaths,
  };
}

function allowedRoots(scope: AgentRuntimeWorkspaceToolScopePolicy): AgentRuntimeAllowedRoot[] {
  return [scope.allowedRoots.workspaceRoot, scope.allowedRoots.orgClaudeDir].filter(
    (root): root is AgentRuntimeAllowedRoot => root !== null && root !== undefined,
  );
}

function allowReason(root: AgentRuntimeAllowedRoot): AgentRuntimeContainmentAllowReason {
  return root.kind === "workspace-root" ? "inside_workspace_root" : "inside_org_claude_dir";
}

export async function decideRuntimePathContainment(params: {
  path: string;
  cwd?: string;
  scope: AgentRuntimeWorkspaceToolScopePolicy;
}): Promise<AgentRuntimeRealpathContainmentDecision> {
  const cwd = params.cwd ?? params.scope.allowedRoots.workspaceRoot.path;
  const absolutePath = rawAbsolutePath(params.path, cwd);
  const targetRealpath = await resolveRealpathWithExistingAncestor(absolutePath);

  if (!targetRealpath) {
    return {
      behavior: "deny",
      reason: "invalid_path",
      message: `Access denied: ${params.path} could not be resolved safely`,
    };
  }

  for (const root of allowedRoots(params.scope)) {
    if (isInsideDir(targetRealpath, root.realpath)) {
      return { behavior: "allow", targetRealpath, root, reason: allowReason(root) };
    }
  }

  return {
    behavior: "deny",
    targetRealpath,
    reason: "outside_allowed_roots",
    message: `Access denied: ${params.path} is outside the allowed workspace roots`,
  };
}

export async function guardRuntimePath(params: {
  path: string;
  cwd?: string;
  scope: AgentRuntimeWorkspaceToolScopePolicy;
}): Promise<AgentRuntimeGuardedPath> {
  const cwd = params.cwd ?? params.scope.allowedRoots.workspaceRoot.path;
  const absolutePath = rawAbsolutePath(params.path, cwd);
  const decision = await decideRuntimePathContainment({ ...params, cwd });

  if (decision.behavior === "deny") {
    throw new Error(decision.message);
  }

  return {
    inputPath: params.path,
    absolutePath,
    realpath: decision.targetRealpath,
    root: decision.root,
  };
}

function hasParentSegment(value: string): boolean {
  return value.split(/[\\/]+/).includes("..");
}

function hasGlobSyntax(value: string): boolean {
  return GLOB_SYNTAX_PATTERN.test(value);
}

export function absoluteGlobBase(pattern: string): string {
  const segments = pattern.split("/");
  const baseSegments = [""];

  for (const segment of segments.slice(1)) {
    if (hasGlobSyntax(segment)) break;
    baseSegments.push(segment);
  }

  return baseSegments.length === 1 ? "/" : baseSegments.join("/");
}

export async function guardRuntimeGlob(params: {
  pattern: string;
  basePath?: string | null;
  scope: AgentRuntimeWorkspaceToolScopePolicy;
}): Promise<void> {
  if (hasParentSegment(params.pattern)) {
    throw new Error("Access denied: Glob patterns must not contain parent directory segments");
  }

  if (params.basePath) {
    await guardRuntimePath({ path: params.basePath, scope: params.scope });
  }

  if (isAbsolute(params.pattern)) {
    await guardRuntimePath({ path: absoluteGlobBase(params.pattern), scope: params.scope });
  }
}

function extractAbsolutePaths(command: string): string[] {
  const paths = new Set<string>();
  for (const match of command.matchAll(ABSOLUTE_PATH_PATTERN)) {
    const candidate = match[1]?.replace(/[),.]+$/, "");
    if (candidate && !candidate.startsWith("//")) paths.add(candidate);
  }
  return Array.from(paths);
}

/**
 * Extracts simple shell path tokens for defense-in-depth relative traversal checks.
 * This intentionally is not a complete shell parser: it does not expand variables,
 * command substitutions, eval-generated strings, aliases, functions, or structured
 * data embedded inside another token. It covers bare and simply quoted argv-style
 * tokens plus redirection targets, which catches common file commands such as cat,
 * ls, cp, mv, rm, head, tail, grep, and shell redirects before the workspace shell
 * can resolve `..` outside the runtime cwd.
 */
function extractRelativePathTokens(command: string): string[] {
  const paths = new Set<string>();

  for (const match of command.matchAll(SHELL_TOKEN_PATTERN)) {
    const rawToken = match[1] ?? match[2] ?? match[3];
    if (!rawToken) continue;

    const assignmentValueIndex = rawToken.indexOf("=");
    const token = (assignmentValueIndex > 0 ? rawToken.slice(assignmentValueIndex + 1) : rawToken).replace(
      /[),.]+$/,
      "",
    );
    if (!token || token.startsWith("-") || token.startsWith("$") || token.includes("$(") || token.includes("`")) {
      continue;
    }
    if (isAbsolute(token)) continue;
    if (token === "." || token === ".." || token.startsWith("./") || token.startsWith("../") || token.includes("/")) {
      paths.add(token);
    }
  }

  return Array.from(paths);
}

export async function scanRuntimeBashCommand(params: {
  command: string;
  scope: AgentRuntimeWorkspaceToolScopePolicy;
  canvasCliEnvVar?: string;
}): Promise<AgentRuntimeBashPathScanResult> {
  const blockedPath = params.scope.blockedReadPaths.find((path) => params.command.includes(path));
  if (blockedPath) {
    return {
      behavior: "deny",
      blockedPath,
      message: `Use visual analysis with this path instead of Bash: ${blockedPath}`,
    };
  }

  if (params.canvasCliEnvVar && params.command.includes(params.canvasCliEnvVar)) {
    return { behavior: "allow" };
  }

  for (const absolutePath of extractAbsolutePaths(params.command)) {
    const scanPath = hasGlobSyntax(absolutePath) ? absoluteGlobBase(absolutePath) : absolutePath;
    const decision = await decideRuntimePathContainment({ path: scanPath, scope: params.scope });
    if (decision.behavior === "deny") {
      return {
        behavior: "deny",
        blockedPath: absolutePath,
        message: `Access denied: Bash commands must operate within the allowed workspace roots: ${absolutePath}`,
      };
    }
    if (params.scope.blockedReadPaths.includes(decision.targetRealpath)) {
      return {
        behavior: "deny",
        blockedPath: absolutePath,
        message: `Use visual analysis with this path instead of Bash: ${absolutePath}`,
      };
    }
  }

  for (const relativePath of extractRelativePathTokens(params.command)) {
    const decision = await decideRuntimePathContainment({
      path: relativePath,
      cwd: params.scope.allowedRoots.workspaceRoot.realpath,
      scope: params.scope,
    });
    if (decision.behavior === "deny") {
      return {
        behavior: "deny",
        blockedPath: relativePath,
        message: `Access denied: Bash commands must operate within the allowed workspace roots: ${relativePath}`,
      };
    }
    if (params.scope.blockedReadPaths.includes(decision.targetRealpath)) {
      return {
        behavior: "deny",
        blockedPath: relativePath,
        message: `Use visual analysis with this path instead of Bash: ${relativePath}`,
      };
    }
  }

  return { behavior: "allow" };
}
