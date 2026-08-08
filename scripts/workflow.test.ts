import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { registeredBranchForPath, worktreePath } from "./worktree.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { GIT_DIR: _gitDir, GIT_INDEX_FILE: _gitIndexFile, GIT_WORK_TREE: _gitWorkTree, ...cleanGitEnv } = process.env;

test("worktree paths remain distinct when branch labels normalize identically", () => {
  const nestedBranchPath = worktreePath("feat/a/b", repoRoot);
  const flatBranchPath = worktreePath("feat/a-b", repoRoot);

  assert.notEqual(nestedBranchPath, flatBranchPath);
  assert.match(basename(nestedBranchPath), /^sketch-feat-a-b-/);
  assert.match(basename(flatBranchPath), /^sketch-feat-a-b-/);
});

test("worktree registry lookup returns only the branch registered at a path", async () => {
  const temporaryRepo = await mkdtemp(join(tmpdir(), "sketch-worktree-test-"));
  const temporaryWorktree = join(temporaryRepo, "feature");

  try {
    execFileSync("git", ["init", "--initial-branch=main", temporaryRepo], { env: cleanGitEnv, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: temporaryRepo, env: cleanGitEnv });
    execFileSync("git", ["config", "user.name", "Sketch Test"], { cwd: temporaryRepo, env: cleanGitEnv });
    await writeFile(join(temporaryRepo, "README.md"), "test\n");
    execFileSync("git", ["add", "README.md"], { cwd: temporaryRepo, env: cleanGitEnv });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: temporaryRepo, env: cleanGitEnv, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "-b", "feat/a-b", temporaryWorktree], {
      cwd: temporaryRepo,
      env: cleanGitEnv,
      stdio: "ignore",
    });

    assert.equal(registeredBranchForPath(temporaryWorktree, temporaryRepo), "feat/a-b");
    assert.equal(registeredBranchForPath(join(temporaryRepo, "not-registered"), temporaryRepo), undefined);
  } finally {
    try {
      execFileSync("git", ["worktree", "remove", "--force", temporaryWorktree], {
        cwd: temporaryRepo,
        env: cleanGitEnv,
        stdio: "ignore",
      });
    } catch {}
    await rm(temporaryRepo, { recursive: true, force: true });
  }
});

test("a broken fnm command falls through to the Homebrew Node candidate", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "sketch-node-version-test-"));
  const commandBin = join(temporaryRoot, "bin");
  const homebrewPrefix = join(temporaryRoot, "node@24");
  const homebrewBin = join(homebrewPrefix, "bin");

  try {
    await mkdir(commandBin);
    await mkdir(homebrewBin, { recursive: true });
    await writeFile(join(commandBin, "fnm"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await writeFile(
      join(commandBin, "brew"),
      '#!/bin/sh\nif [ "$1" = "--prefix" ]; then printf "%s\\n" "$FAKE_BREW_PREFIX"; exit 0; fi\nexit 1\n',
      { mode: 0o755 },
    );
    await writeFile(join(commandBin, "node"), "#!/bin/sh\nprintf '22.0.0\\n'\n", { mode: 0o755 });
    await writeFile(join(homebrewBin, "node"), "#!/bin/sh\nprintf '24.18.0\\n'\n", { mode: 0o755 });

    const output = execFileSync(
      "bash",
      [join(repoRoot, "scripts", "with-node-version.sh"), "node", "-p", "process.versions.node"],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: temporaryRoot,
          PATH: [commandBin, "/usr/bin", "/bin"].join(delimiter),
          FAKE_BREW_PREFIX: homebrewPrefix,
        },
      },
    );

    assert.equal(output.trim(), "24.18.0");
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
