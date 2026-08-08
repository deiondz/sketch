/**
 * Git worktree helper for isolated feature development.
 *
 * Create: pnpm worktree:create <branch>
 *   - Creates a collision-safe ../sketch-<label>-<encoded branch> worktree on a new branch tracking origin/main
 *   - Copies .env from main repo with worktree-local data paths, inits .planning submodule (skips if no access)
 *   - Installs dependencies
 *
 * Remove: pnpm worktree:remove <branch> [--force]
 *   - Removes the worktree and deletes the local branch
 *
 * List: pnpm worktree:list
 *   - Lists all active worktrees
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAIN_REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const {
  GIT_COMMON_DIR: _gitCommonDir,
  GIT_DIR: _gitDir,
  GIT_INDEX_FILE: _gitIndexFile,
  GIT_WORK_TREE: _gitWorkTree,
  ...cleanGitEnv
} = process.env;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function run(command: string, args: string[], cwd?: string) {
  console.log(`$ ${[command, ...args].map(shellQuote).join(" ")}`);
  execFileSync(command, args, { env: cleanGitEnv, stdio: "inherit", cwd });
}

export function worktreePath(branch: string, mainRepo = MAIN_REPO): string {
  const safeBranch = branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "worktree";
  const encodedBranch = Buffer.from(branch, "utf8").toString("hex");
  return resolve(mainRepo, "..", `sketch-${safeBranch}-${encodedBranch}`);
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function registeredBranchForPath(worktreeDir: string, mainRepo = MAIN_REPO): string | undefined {
  const output = execFileSync("git", ["worktree", "list", "--porcelain"], {
    cwd: mainRepo,
    encoding: "utf8",
    env: cleanGitEnv,
  });

  for (const record of output.split(/\n\n+/)) {
    const pathLine = record.match(/^worktree (.+)$/m);
    if (!pathLine || canonicalPath(pathLine[1]) !== canonicalPath(worktreeDir)) {
      continue;
    }

    const branchLine = record.match(/^branch refs\/heads\/(.+)$/m);
    return branchLine?.[1];
  }

  return undefined;
}

function envValue(value: string): string {
  return /[\s#"'\\]/.test(value) ? JSON.stringify(value) : value;
}

function setEnvValue(env: string, key: string, value: string): string {
  const line = `${key}=${envValue(value)}`;
  const pattern = new RegExp(`^${key}=.*$`, "m");
  return pattern.test(env) ? env.replace(pattern, line) : `${env.trimEnd()}\n${line}\n`;
}

function createWorktreeEnv(worktreeDir: string) {
  const sourceEnv = resolve(MAIN_REPO, ".env");
  const targetEnv = resolve(worktreeDir, ".env");
  const dataDir = resolve(worktreeDir, "data");

  if (!existsSync(sourceEnv)) {
    console.log("No .env found in main repo; create one from .env.example before running dev.");
    return;
  }

  let env = readFileSync(sourceEnv, "utf8");
  env = setEnvValue(env, "DATA_DIR", dataDir);
  env = setEnvValue(env, "SQLITE_PATH", resolve(dataDir, "sketch.db"));
  writeFileSync(targetEnv, env);
}

function create(branch: string) {
  const worktreeDir = worktreePath(branch);

  if (existsSync(worktreeDir)) {
    console.error(`Error: ${worktreeDir} already exists`);
    process.exit(1);
  }

  console.log(`Creating worktree at ${worktreeDir} on branch '${branch}'...\n`);
  run("git", ["worktree", "add", "-b", branch, worktreeDir, "origin/main"]);

  console.log("\nCreating worktree-local .env...");
  createWorktreeEnv(worktreeDir);

  console.log("Initializing .planning submodule...");
  try {
    run("git", ["submodule", "update", "--init", ".planning"], worktreeDir);
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n", 1)[0] : "unknown git error";
    console.log(`Skipping .planning (${reason}). Worktree will work without it.`);
  }

  console.log("\nInstalling dependencies...");
  run("bash", ["scripts/install.sh", "--frozen-lockfile"], worktreeDir);

  console.log(`\nDone! Worktree ready at ${worktreeDir}`);
  console.log(`  cd ${worktreeDir}`);
}

function remove(branch: string, force: boolean) {
  const worktreeDir = worktreePath(branch);

  if (!existsSync(worktreeDir)) {
    console.error(`Error: ${worktreeDir} does not exist`);
    process.exit(1);
  }

  const registeredBranch = registeredBranchForPath(worktreeDir);
  if (registeredBranch !== branch) {
    console.error(
      `Refusing to remove ${worktreeDir}: expected registered branch '${branch}', found '${registeredBranch ?? "none"}'.`,
    );
    process.exit(1);
  }

  const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"], {
    cwd: worktreeDir,
    encoding: "utf8",
    env: cleanGitEnv,
  }).trim();
  if (dirty && !force) {
    console.error(`Refusing to remove dirty worktree ${worktreeDir}. Re-run with --force to discard it.`);
    process.exit(1);
  }

  console.log(`Removing worktree at ${worktreeDir}...\n`);

  console.log("Cleaning up submodule...");
  try {
    run("git", ["submodule", "deinit", ...(force ? ["--force"] : []), ".planning"], worktreeDir);
  } catch {
    // Submodule was never initialized, nothing to clean up
  }

  run("git", ["worktree", "remove", ...(force ? ["--force"] : []), worktreeDir]);
  run("git", ["branch", "-d", branch]);

  console.log("\nDone!");
}

function list() {
  run("git", ["worktree", "list"]);
}

function main() {
  const action = process.argv[2];
  const branch = process.argv[3];
  const force = process.argv[4] === "--force";

  if (process.argv[4] && !(action === "remove" && force)) {
    console.error("Usage: pnpm worktree:remove <branch> [--force]");
    process.exit(1);
  }

  if (action === "list") {
    list();
  } else if (action === "create" || action === "remove") {
    if (!branch) {
      console.error(`Usage: pnpm worktree:${action} <branch>${action === "remove" ? " [--force]" : ""}`);
      process.exit(1);
    }
    action === "create" ? create(branch) : remove(branch, force);
  } else {
    console.error(
      "Usage: pnpm worktree:create <branch> | pnpm worktree:remove <branch> [--force] | pnpm worktree:list",
    );
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
