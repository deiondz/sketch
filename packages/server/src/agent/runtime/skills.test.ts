import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelMessage, ToolSet } from "ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunAgentParams } from "../runner";
import { createAgentRuntimeWorkspaceToolScopePolicy } from "./path-guard";
import {
  DefaultAgentRuntimeSkillsProvider,
  discoverAgentRuntimeSkills,
  formatAgentRuntimeSkillPrompt,
  loadAgentRuntimeClaudeMdContext,
  parseAgentRuntimeSkillMarkdown,
  prependClaudeMdContext,
} from "./skills";
import { createAgentRuntimeWorkspaceTools } from "./workspace-tools";

async function writeSkill(root: string, id: string, content: string): Promise<string> {
  const dir = join(root, id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), content, "utf-8");
  return dir;
}

async function executeTool(tools: ToolSet, name: string, input: unknown): Promise<unknown> {
  const selectedTool = tools[name] as
    | {
        execute?: (
          input: unknown,
          options: { toolCallId: string; messages: ModelMessage[]; context: undefined },
        ) => unknown;
      }
    | undefined;
  if (!selectedTool?.execute) throw new Error(`Tool is not executable: ${name}`);
  return await selectedTool.execute(input, {
    toolCallId: "tool-call-test",
    messages: [],
    context: undefined,
  });
}

function runParams(params: {
  workspaceDir: string;
  claudeConfigDir?: string | null;
  agentAllowedTools?: string[] | null;
}): RunAgentParams {
  return {
    workspaceDir: params.workspaceDir,
    claudeConfigDir: params.claudeConfigDir ?? undefined,
    agentAllowedTools: params.agentAllowedTools,
  } as RunAgentParams;
}

describe("agent runtime skills", () => {
  let root: string;
  let workspaceDir: string;
  let orgClaudeDir: string;
  let orgSkillsDir: string;
  let workspaceSkillsDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "sketch-runtime-skills-"));
    workspaceDir = join(root, "workspace");
    orgClaudeDir = join(root, "claude");
    orgSkillsDir = join(orgClaudeDir, "skills");
    workspaceSkillsDir = join(workspaceDir, ".claude", "skills");
    await mkdir(orgSkillsDir, { recursive: true });
    await mkdir(workspaceSkillsDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("parses SKILL.md frontmatter and preserves SDK-relevant scalar fields", () => {
    const parsed = parseAgentRuntimeSkillMarkdown(
      [
        "---",
        "name: Research Helper",
        'description: "Line with : colon"',
        "allowed-tools: Read, Grep",
        "argument-hint: <topic>",
        "when_to_use: >",
        "  Use for research tasks.",
        "  Prefer sources.",
        "---",
        "# Instructions",
        "",
        "Use the research workflow.",
      ].join("\n"),
    );

    expect(parsed.frontMatter).toEqual({
      name: "Research Helper",
      description: "Line with : colon",
      "allowed-tools": "Read, Grep",
      "argument-hint": "<topic>",
      when_to_use: "Use for research tasks. Prefer sources.",
    });
    expect(parsed.body).toContain("Use the research workflow.");
  });

  it("treats malformed frontmatter as body without throwing", () => {
    const parsed = parseAgentRuntimeSkillMarkdown("---\nname: Broken\nBody without closing fence");

    expect(parsed.frontMatter).toEqual({});
    expect(parsed.body).toBe("---\nname: Broken\nBody without closing fence");
  });

  it("discovers org-only skills", async () => {
    await writeSkill(orgSkillsDir, "research", "---\ndescription: Org research\n---\nOrg body");

    const discovery = await discoverAgentRuntimeSkills({ orgClaudeDir, workspaceDir });

    expect(discovery.skills).toMatchObject([{ name: "research", description: "Org research", scope: "org" }]);
    expect(discovery.collisions).toEqual([]);
  });

  it("discovers workspace-only skills", async () => {
    await writeSkill(workspaceSkillsDir, "local", "---\ndescription: Local skill\n---\nLocal body");

    const discovery = await discoverAgentRuntimeSkills({ orgClaudeDir, workspaceDir });

    expect(discovery.skills).toMatchObject([{ name: "local", description: "Local skill", scope: "workspace" }]);
  });

  it("keeps org-first order while workspace skills shadow org collisions", async () => {
    await writeSkill(orgSkillsDir, "alpha", "---\ndescription: Alpha org\n---\nAlpha org body");
    await writeSkill(orgSkillsDir, "shared", "---\ndescription: Shared org\n---\nShared org body");
    await writeSkill(workspaceSkillsDir, "local", "---\ndescription: Local\n---\nLocal body");
    await writeSkill(workspaceSkillsDir, "shared", "---\ndescription: Shared workspace\n---\nWorkspace body");

    const discovery = await discoverAgentRuntimeSkills({ orgClaudeDir, workspaceDir });

    expect(discovery.skills.map((skill) => `${skill.scope}:${skill.name}:${skill.description}`)).toEqual([
      "org:alpha:Alpha org",
      "workspace:local:Local",
      "workspace:shared:Shared workspace",
    ]);
    expect(discovery.collisions).toHaveLength(1);
    expect(discovery.collisions[0]).toMatchObject({
      name: "shared",
      chosen: { scope: "workspace", description: "Shared workspace" },
      shadowed: { scope: "org", description: "Shared org" },
      rule: "workspace_shadows_org",
    });
  });

  it("creates a Skill tool with the SDK Skill input field", async () => {
    await writeSkill(orgSkillsDir, "research", "---\ndescription: Org research\n---\nOrg body");
    const provider = new DefaultAgentRuntimeSkillsProvider();

    const tools = await provider.createSkillTool(runParams({ workspaceDir, claudeConfigDir: orgClaudeDir }));
    const skillTool = tools.Skill as unknown as {
      description: string;
      inputSchema: { shape: Record<string, unknown> };
    };

    expect(Object.keys(skillTool.inputSchema.shape)).toEqual(["skill"]);
    expect(skillTool.description).toContain("Available skills:");
    expect(skillTool.description).toContain("- research: Org research");
  });

  it("returns the selected skill body and keeps the skill directory readable", async () => {
    const skillDir = await writeSkill(orgSkillsDir, "research", "---\ndescription: Org research\n---\nOrg body");
    await writeFile(join(skillDir, "reference.md"), "reference notes", "utf-8");
    const provider = new DefaultAgentRuntimeSkillsProvider();

    const tools = await provider.createSkillTool(runParams({ workspaceDir, claudeConfigDir: orgClaudeDir }));
    const result = await executeTool(tools, "Skill", { skill: "research" });

    expect(result).toBe(`Base directory for this skill: ${skillDir}\n\nOrg body`);

    const scope = await createAgentRuntimeWorkspaceToolScopePolicy({
      workspaceRoot: workspaceDir,
      orgClaudeDir,
    });
    const workspaceTools = createAgentRuntimeWorkspaceTools({ scope });
    const readResult = await executeTool(workspaceTools, "Read", { file_path: join(skillDir, "reference.md") });
    expect(readResult).toMatchObject({ type: "text", file: { content: "     1→reference notes" } });
  });

  it("omits the Skill tool when the persona allowlist excludes Skill", async () => {
    await writeSkill(orgSkillsDir, "research", "---\ndescription: Org research\n---\nOrg body");
    const provider = new DefaultAgentRuntimeSkillsProvider();

    const tools = await provider.createSkillTool(
      runParams({ workspaceDir, claudeConfigDir: orgClaudeDir, agentAllowedTools: ["Read"] }),
    );

    expect(tools).toEqual({});
  });

  it("loads workspace-only CLAUDE.md memory", async () => {
    await writeFile(join(workspaceDir, "CLAUDE.md"), "workspace memory", "utf-8");

    const loaded = await loadAgentRuntimeClaudeMdContext({ workspaceDir, order: ["org", "workspace"] });

    expect(loaded.sources).toMatchObject([{ scope: "workspace", exists: true, content: "workspace memory" }]);
    expect(loaded.appendedSystemContext).toContain("### Workspace CLAUDE.md");
    expect(loaded.appendedSystemContext).toContain("workspace memory");
  });

  it("loads org-only CLAUDE.md memory", async () => {
    await writeFile(join(orgClaudeDir, "CLAUDE.md"), "org memory", "utf-8");

    const loaded = await loadAgentRuntimeClaudeMdContext({ orgClaudeDir, workspaceDir, order: ["org", "workspace"] });

    expect(loaded.sources).toMatchObject([
      { scope: "org", exists: true, content: "org memory" },
      { scope: "workspace", exists: false, content: null },
    ]);
    expect(loaded.appendedSystemContext).toContain("### Org CLAUDE.md");
    expect(loaded.appendedSystemContext).toContain("org memory");
  });

  it("loads org memory before workspace memory and prepends it to the system context", async () => {
    await writeFile(join(orgClaudeDir, "CLAUDE.md"), "org memory", "utf-8");
    await writeFile(join(workspaceDir, "CLAUDE.md"), "workspace memory", "utf-8");

    const loaded = await loadAgentRuntimeClaudeMdContext({ orgClaudeDir, workspaceDir, order: ["org", "workspace"] });
    const systemContext = prependClaudeMdContext({
      claudeMdContext: loaded.appendedSystemContext,
      systemContext: "Sketch system context",
    });

    expect(loaded.sources.map((source) => source.scope)).toEqual(["org", "workspace"]);
    expect(systemContext.indexOf("org memory")).toBeLessThan(systemContext.indexOf("workspace memory"));
    expect(systemContext.indexOf("workspace memory")).toBeLessThan(systemContext.indexOf("Sketch system context"));
  });

  it("returns empty CLAUDE.md context when files are missing", async () => {
    const loaded = await loadAgentRuntimeClaudeMdContext({ orgClaudeDir, workspaceDir, order: ["org", "workspace"] });

    expect(loaded.sources).toMatchObject([
      { scope: "org", exists: false, content: null },
      { scope: "workspace", exists: false, content: null },
    ]);
    expect(loaded.appendedSystemContext).toBe("");
    expect(prependClaudeMdContext({ claudeMdContext: "", systemContext: "base" })).toBe("base");
  });

  it("formats the skill prompt with the base directory used for companion files", async () => {
    await writeSkill(workspaceSkillsDir, "local", "---\ndescription: Local\n---\nLocal body");
    const discovery = await discoverAgentRuntimeSkills({ orgClaudeDir, workspaceDir });

    expect(formatAgentRuntimeSkillPrompt(discovery.skills[0])).toBe(
      `Base directory for this skill: ${join(workspaceSkillsDir, "local")}\n\nLocal body`,
    );
    await expect(readFile(join(workspaceSkillsDir, "local", "SKILL.md"), "utf-8")).resolves.toContain("Local body");
  });
});
