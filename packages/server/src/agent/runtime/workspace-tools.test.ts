import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelMessage, ToolSet } from "ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentRuntimeWorkspaceToolScopePolicy } from "./contracts";
import { createAgentRuntimeWorkspaceToolScopePolicy } from "./path-guard";
import { createAgentRuntimeWorkspaceTools } from "./workspace-tools";

async function executeTool(tools: ToolSet, name: string, input: unknown): Promise<unknown> {
  const selectedTool = tools[name];
  const executable = selectedTool as
    | {
        execute?: (
          input: unknown,
          options: { toolCallId: string; messages: ModelMessage[]; context: undefined },
        ) => unknown;
      }
    | undefined;
  if (!executable?.execute) throw new Error(`Tool is not executable: ${name}`);
  return await executable.execute(input, {
    toolCallId: "tool-call-test",
    messages: [],
    context: undefined,
  });
}

describe("agent runtime workspace tools", () => {
  let root: string;
  let workspace: string;
  let orgClaudeDir: string;
  let scope: AgentRuntimeWorkspaceToolScopePolicy;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "sketch-runtime-tools-"));
    workspace = join(root, "workspace");
    orgClaudeDir = join(root, "claude");
    await mkdir(workspace);
    await mkdir(orgClaudeDir);
    scope = await createAgentRuntimeWorkspaceToolScopePolicy({ workspaceRoot: workspace, orgClaudeDir });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads, writes, and edits files through resolved in-root paths", async () => {
    const tools = createAgentRuntimeWorkspaceTools({ scope });

    await expect(
      executeTool(tools, "Write", { file_path: "notes/today.txt", content: "hello world" }),
    ).resolves.toMatchObject({
      type: "create",
      content: "hello world",
    });
    await expect(readFile(join(workspace, "notes", "today.txt"), "utf8")).resolves.toBe("hello world");

    const readResult = await executeTool(tools, "Read", { file_path: join(workspace, "notes", "today.txt") });
    expect(readResult).toMatchObject({
      type: "text",
      file: { content: "     1→hello world", numLines: 1, startLine: 1, totalLines: 1 },
    });

    await expect(
      executeTool(tools, "Edit", {
        file_path: "notes/today.txt",
        old_string: "world",
        new_string: "Sketch",
      }),
    ).resolves.toMatchObject({
      oldString: "world",
      newString: "Sketch",
      originalFile: "hello world",
      replaceAll: false,
    });
    await expect(readFile(join(workspace, "notes", "today.txt"), "utf8")).resolves.toBe("hello Sketch");
  });

  it("supports SDK Read offset and limit fields", async () => {
    await mkdir(join(workspace, "notes"));
    await writeFile(join(workspace, "notes", "lines.txt"), "one\ntwo\nthree\nfour");
    const tools = createAgentRuntimeWorkspaceTools({ scope });

    await expect(
      executeTool(tools, "Read", { file_path: "notes/lines.txt", offset: 2, limit: 2 }),
    ).resolves.toMatchObject({
      file: {
        content: "     2→two\n     3→three",
        numLines: 2,
        startLine: 2,
        totalLines: 4,
      },
    });
  });

  it("matches SDK Edit not-found and uniqueness failures", async () => {
    await writeFile(join(workspace, "duplicate.txt"), "same\nsame\n");
    const tools = createAgentRuntimeWorkspaceTools({ scope });

    await expect(
      executeTool(tools, "Edit", { file_path: "duplicate.txt", old_string: "missing", new_string: "next" }),
    ).rejects.toThrow("old_string not found");
    await expect(
      executeTool(tools, "Edit", { file_path: "duplicate.txt", old_string: "same", new_string: "next" }),
    ).rejects.toThrow("old_string must uniquely identify");
    await expect(
      executeTool(tools, "Edit", {
        file_path: "duplicate.txt",
        old_string: "same",
        new_string: "next",
        replace_all: true,
      }),
    ).resolves.toMatchObject({ replaceAll: true });
  });

  it("blocks direct Read through a symlink to a blocked visual path", async () => {
    const attachmentsDir = join(workspace, "attachments");
    const blockedPath = join(attachmentsDir, "image.png");
    await mkdir(attachmentsDir);
    await writeFile(blockedPath, "image");
    await symlink(blockedPath, join(workspace, "image-link"));
    const blockedScope = await createAgentRuntimeWorkspaceToolScopePolicy({
      workspaceRoot: workspace,
      orgClaudeDir,
      blockedReadPaths: [blockedPath],
    });
    const tools = createAgentRuntimeWorkspaceTools({ scope: blockedScope });

    await expect(executeTool(tools, "Read", { file_path: join(workspace, "image-link") })).rejects.toThrow(
      "VisualAnalysis",
    );
  });

  it("blocks content-reading tools through a symlink to a blocked visual path", async () => {
    const attachmentsDir = join(workspace, "attachments");
    const blockedPath = join(attachmentsDir, "image.png");
    await mkdir(attachmentsDir);
    await writeFile(blockedPath, "image needle");
    await symlink(blockedPath, join(workspace, "image-link"));
    const blockedScope = await createAgentRuntimeWorkspaceToolScopePolicy({
      workspaceRoot: workspace,
      orgClaudeDir,
      blockedReadPaths: [blockedPath],
    });
    const tools = createAgentRuntimeWorkspaceTools({ scope: blockedScope });
    const readBlockedMessage = "Direct image reads are not supported";

    await expect(executeTool(tools, "Read", { file_path: join(workspace, "image-link") })).rejects.toThrow(
      readBlockedMessage,
    );
    await expect(
      executeTool(tools, "Edit", { file_path: join(workspace, "image-link"), old_string: "image", new_string: "x" }),
    ).rejects.toThrow(readBlockedMessage);
    await expect(
      executeTool(tools, "Write", { file_path: join(workspace, "image-link"), content: "replacement" }),
    ).rejects.toThrow(readBlockedMessage);
    await expect(
      executeTool(tools, "Grep", { pattern: "needle", path: attachmentsDir, output_mode: "content" }),
    ).rejects.toThrow(readBlockedMessage);
  });

  it("blocks image-extension content reads when visual analysis should handle images", async () => {
    const imagePath = join(workspace, "foo.png");
    await writeFile(imagePath, "image needle");
    const imageBlockingScope = await createAgentRuntimeWorkspaceToolScopePolicy({
      workspaceRoot: workspace,
      orgClaudeDir,
      blockImageReads: true,
    });
    const tools = createAgentRuntimeWorkspaceTools({ scope: imageBlockingScope });

    await expect(executeTool(tools, "Read", { file_path: imagePath })).rejects.toThrow("VisualAnalysis");
    await expect(
      executeTool(tools, "Edit", { file_path: imagePath, old_string: "image", new_string: "x" }),
    ).rejects.toThrow("VisualAnalysis");
    await expect(
      executeTool(tools, "Grep", { pattern: "needle", path: workspace, output_mode: "content" }),
    ).rejects.toThrow("VisualAnalysis");
  });

  it("allows image-extension reads when visual analysis is not routing images", async () => {
    const imagePath = join(workspace, "foo.png");
    await writeFile(imagePath, "image-as-text");
    const imageAllowedScope = await createAgentRuntimeWorkspaceToolScopePolicy({
      workspaceRoot: workspace,
      orgClaudeDir,
      blockImageReads: false,
    });
    const tools = createAgentRuntimeWorkspaceTools({ scope: imageAllowedScope });

    await expect(executeTool(tools, "Read", { file_path: imagePath })).resolves.toMatchObject({
      file: { content: "     1→image-as-text" },
    });
  });

  it("does not block non-image content reads when image blocking is enabled", async () => {
    const textPath = join(workspace, "notes.txt");
    await writeFile(textPath, "plain text");
    const imageBlockingScope = await createAgentRuntimeWorkspaceToolScopePolicy({
      workspaceRoot: workspace,
      orgClaudeDir,
      blockImageReads: true,
    });
    const tools = createAgentRuntimeWorkspaceTools({ scope: imageBlockingScope });

    await expect(executeTool(tools, "Read", { file_path: textPath })).resolves.toMatchObject({
      file: { content: "     1→plain text" },
    });
  });

  it("denies file tools through symlink escapes", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(outside, join(workspace, "escape"), "dir");
    const tools = createAgentRuntimeWorkspaceTools({ scope });

    await expect(executeTool(tools, "Read", { file_path: join(workspace, "escape", "secret.txt") })).rejects.toThrow(
      "outside the allowed workspace roots",
    );
    await expect(
      executeTool(tools, "Write", { file_path: join(workspace, "escape", "new.txt"), content: "x" }),
    ).rejects.toThrow("outside the allowed workspace roots");
  });

  it("denies Write through missing-segment traversal before a symlink escape", async () => {
    const outside = join(root, "outside-missing");
    const escapedFile = join(outside, "new.txt");
    await mkdir(outside);
    await symlink(outside, join(workspace, "link"), "dir");
    const tools = createAgentRuntimeWorkspaceTools({ scope });

    await expect(
      executeTool(tools, "Write", { file_path: `${workspace}/missing/../link/new.txt`, content: "escaped" }),
    ).rejects.toThrow("outside the allowed workspace roots");
    await expect(readFile(escapedFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("globs and greps only within validated roots", async () => {
    await mkdir(join(workspace, "src"));
    const tsFile = join(workspace, "src", "a.ts");
    const markdownFile = join(workspace, "src", "b.md");
    await writeFile(tsFile, "export const label = 'Sketch';\n");
    await writeFile(markdownFile, "Sketch notes\n");
    const tsFileRealpath = await realpath(tsFile);
    const markdownFileRealpath = await realpath(markdownFile);
    const tools = createAgentRuntimeWorkspaceTools({ scope });

    await expect(executeTool(tools, "Glob", { pattern: "src/**/*.ts" })).resolves.toMatchObject({
      filenames: [tsFileRealpath],
      numFiles: 1,
      truncated: false,
    });
    await expect(
      executeTool(tools, "Grep", { pattern: "sketch", glob: "**/*.md", output_mode: "content", "-i": true }),
    ).resolves.toMatchObject({
      mode: "content",
      filenames: [markdownFileRealpath],
      content: `${markdownFileRealpath}:1:Sketch notes`,
    });
    await expect(executeTool(tools, "Glob", { pattern: "../*.ts" })).rejects.toThrow("parent directory segments");
  });

  it("Glob skips a symlink resolving outside the workspace instead of failing the whole match", async () => {
    await mkdir(join(workspace, "src"));
    const tsFile = join(workspace, "src", "a.ts");
    await writeFile(tsFile, "export const a = 1;\n");
    const outside = join(root, "outside-glob");
    await mkdir(outside);
    await writeFile(join(outside, "leaked.ts"), "export const leaked = 1;\n");
    await symlink(join(outside, "leaked.ts"), join(workspace, "src", "escape.ts"));
    const tsFileRealpath = await realpath(tsFile);
    const tools = createAgentRuntimeWorkspaceTools({ scope });

    await expect(executeTool(tools, "Glob", { pattern: "src/**/*.ts" })).resolves.toMatchObject({
      filenames: [tsFileRealpath],
      numFiles: 1,
      truncated: false,
    });
  });

  it("uses SDK workspace tool schema field names", () => {
    const tools = createAgentRuntimeWorkspaceTools({ scope });
    const shapes = Object.fromEntries(
      Object.entries(tools).map(([name, selectedTool]) => [
        name,
        Object.keys((selectedTool.inputSchema as unknown as { shape: Record<string, unknown> }).shape).sort(),
      ]),
    );

    expect(shapes).toMatchObject({
      Bash: ["command", "description", "timeout"],
      Edit: ["file_path", "new_string", "old_string", "replace_all"],
      Glob: ["path", "pattern"],
      Grep: [
        "-A",
        "-B",
        "-C",
        "-i",
        "-n",
        "context",
        "glob",
        "head_limit",
        "multiline",
        "offset",
        "output_mode",
        "path",
        "pattern",
        "type",
      ],
      Read: ["file_path", "limit", "offset"],
      Write: ["content", "file_path"],
    });
  });

  it("builds only the requested subset of workspace tools", () => {
    const tools = createAgentRuntimeWorkspaceTools({ scope, toolNames: ["Read", "Grep"] });

    expect(Object.keys(tools).sort()).toEqual(["Grep", "Read"]);
  });
});
