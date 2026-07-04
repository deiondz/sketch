import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { type Tool, type ToolSet, tool } from "ai";
import { z } from "zod/v4";
import type { RunAgentParams } from "../runner";
import type {
  AgentRuntimeClaudeMdLoaderInput,
  AgentRuntimeClaudeMdLoaderOutput,
  AgentRuntimeClaudeMemorySource,
  AgentRuntimeSkillDescriptor,
  AgentRuntimeSkillDiscoveryResult,
  AgentRuntimeSkillScope,
  AgentRuntimeSkillsProvider,
} from "./contracts";

const SKILL_FILE_NAMES = ["SKILL.md", "SKILL.MD"] as const;
const SKILL_TOOL_NAME = "Skill";
const SKILL_DESCRIPTION_LIMIT = 1536;

type ToolToModelOutput = NonNullable<Tool["toModelOutput"]>;

export interface AgentRuntimeParsedSkillMarkdown {
  frontMatter: Readonly<Record<string, string>>;
  body: string;
}

function parseFrontMatterScalar(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
    } catch {
      return value;
    }
  }

  return value;
}

export function parseAgentRuntimeSkillMarkdown(markdown: string): AgentRuntimeParsedSkillMarkdown {
  const normalized = markdown.replace(/^\uFEFF/, "");
  if (!normalized.startsWith("---")) return { frontMatter: {}, body: normalized.trim() };

  const end = normalized.indexOf("\n---", 3);
  if (end === -1) return { frontMatter: {}, body: normalized.trim() };

  const raw = normalized.slice(3, end).trim();
  const body = normalized.slice(end + 4).trim();
  const frontMatter: Record<string, string> = {};
  const lines = raw.split("\n");

  for (let index = 0; index < lines.length; index += 1) {
    const separator = lines[index].indexOf(":");
    if (separator === -1) continue;

    const key = lines[index].slice(0, separator).trim();
    if (!key) continue;

    let value = parseFrontMatterScalar(lines[index].slice(separator + 1).trim());
    if (value === ">" || value === "|") {
      const folded = value === ">";
      const parts: string[] = [];
      while (index + 1 < lines.length && /^\s+/.test(lines[index + 1])) {
        index += 1;
        parts.push(lines[index].trim());
      }
      value = folded ? parts.join(" ") : parts.join("\n");
    }

    frontMatter[key] = value;
  }

  return { frontMatter, body };
}

function inferDescription(body: string): string {
  const line = body
    .split("\n")
    .map((value) => value.trim())
    .find((value) => value.length > 0 && !value.startsWith("#"));
  return line ?? "";
}

async function readSkillMarkdown(skillDir: string): Promise<{ path: string; markdown: string } | null> {
  for (const fileName of SKILL_FILE_NAMES) {
    const skillFilePath = join(skillDir, fileName);
    try {
      return { path: skillFilePath, markdown: await readFile(skillFilePath, "utf-8") };
    } catch {}
  }

  return null;
}

async function loadSkillsFromDir(params: {
  skillsDir: string;
  scope: AgentRuntimeSkillScope;
}): Promise<AgentRuntimeSkillDescriptor[]> {
  let entries: Array<{ name: string; isDirectory(): boolean }>;
  try {
    entries = await readdir(params.skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const skills: AgentRuntimeSkillDescriptor[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory()) continue;

    const dir = join(params.skillsDir, entry.name);
    const dirStat = await stat(dir).catch(() => null);
    if (!dirStat?.isDirectory()) continue;

    const skillMarkdown = await readSkillMarkdown(dir);
    if (!skillMarkdown) continue;

    const { frontMatter, body } = parseAgentRuntimeSkillMarkdown(skillMarkdown.markdown);
    const description = frontMatter.description ?? inferDescription(body);
    const displayName = frontMatter.name?.trim();

    skills.push({
      id: entry.name,
      name: entry.name,
      ...(displayName ? { displayName } : {}),
      description,
      dir,
      skillFilePath: skillMarkdown.path,
      scope: params.scope,
      frontMatter,
      body,
    });
  }

  return skills;
}

export async function discoverAgentRuntimeSkills(params: {
  orgClaudeDir?: string | null;
  workspaceDir: string;
}): Promise<AgentRuntimeSkillDiscoveryResult> {
  const orgSkillsDir = params.orgClaudeDir ? join(params.orgClaudeDir, "skills") : null;
  const workspaceSkillsDir = join(params.workspaceDir, ".claude", "skills");
  const orgSkills = orgSkillsDir ? await loadSkillsFromDir({ skillsDir: orgSkillsDir, scope: "org" }) : [];
  const workspaceSkills = await loadSkillsFromDir({ skillsDir: workspaceSkillsDir, scope: "workspace" });
  const byName = new Map<string, AgentRuntimeSkillDescriptor>();
  const collisions: Array<AgentRuntimeSkillDiscoveryResult["collisions"][number]> = [];

  for (const skill of orgSkills) {
    byName.set(skill.name, skill);
  }

  for (const skill of workspaceSkills) {
    const shadowed = byName.get(skill.name);
    if (shadowed?.scope === "org") {
      byName.delete(skill.name);
      collisions.push({
        name: skill.name,
        chosen: skill as AgentRuntimeSkillDescriptor & { scope: "workspace" },
        shadowed: shadowed as AgentRuntimeSkillDescriptor & { scope: "org" },
        rule: "workspace_shadows_org",
      });
    }
    byName.set(skill.name, skill);
  }

  return {
    orgSkillsDir,
    workspaceSkillsDir,
    order: ["org", "workspace"],
    collisionRule: "workspace_shadows_org",
    skills: Array.from(byName.values()),
    collisions,
  };
}

function agentAllowsSkill(agentAllowedTools: string[] | null | undefined): boolean {
  return agentAllowedTools == null || agentAllowedTools.includes(SKILL_TOOL_NAME);
}

function truncateDescription(description: string): string {
  if (description.length <= SKILL_DESCRIPTION_LIMIT) return description;
  return `${description.slice(0, SKILL_DESCRIPTION_LIMIT - 3)}...`;
}

export function formatAgentRuntimeSkillToolDescription(
  skills: readonly Pick<AgentRuntimeSkillDescriptor, "name" | "description">[],
): string {
  const listing = skills.map((skill) => `- ${skill.name}: ${truncateDescription(skill.description)}`).join("\n");
  return ["Load a skill's instructions into the conversation before using it.", "", "Available skills:", listing].join(
    "\n",
  );
}

export function formatAgentRuntimeSkillPrompt(skill: AgentRuntimeSkillDescriptor): string {
  return `Base directory for this skill: ${skill.dir}\n\n${skill.body}`;
}

function skillToModelOutput({ output }: Parameters<ToolToModelOutput>[0]): ReturnType<ToolToModelOutput> {
  return { type: "content", value: [{ type: "text", text: String(output) }] };
}

export class DefaultAgentRuntimeSkillsProvider implements AgentRuntimeSkillsProvider {
  async createSkillTool(params: RunAgentParams): Promise<ToolSet> {
    if (!agentAllowsSkill(params.agentAllowedTools)) return {};

    const discovery = await discoverAgentRuntimeSkills({
      orgClaudeDir: params.claudeConfigDir,
      workspaceDir: params.workspaceDir,
    });
    if (discovery.skills.length === 0) return {};

    const byName = new Map(discovery.skills.map((skill) => [skill.name, skill]));

    return {
      [SKILL_TOOL_NAME]: tool({
        description: formatAgentRuntimeSkillToolDescription(discovery.skills),
        inputSchema: z.object({
          skill: z.string(),
        }),
        execute: async ({ skill }: { skill: string }) => {
          const selected = byName.get(skill);
          if (!selected) throw new Error(`Skill not found: ${skill}`);
          return formatAgentRuntimeSkillPrompt(selected);
        },
        toModelOutput: skillToModelOutput,
      }),
    };
  }
}

export function createDefaultAgentRuntimeSkillsProvider(): AgentRuntimeSkillsProvider {
  return new DefaultAgentRuntimeSkillsProvider();
}

async function loadClaudeMemorySource(
  scope: "org" | "workspace",
  path: string,
): Promise<AgentRuntimeClaudeMemorySource> {
  try {
    return { scope, path, exists: true, content: await readFile(path, "utf-8") };
  } catch {
    return { scope, path, exists: false, content: null };
  }
}

function formatClaudeMemoryContext(sources: readonly AgentRuntimeClaudeMemorySource[]): string {
  const loaded = sources.filter((source) => source.exists && source.content?.trim());
  if (loaded.length === 0) return "";

  const sections = loaded.flatMap((source) => [
    `### ${source.scope === "org" ? "Org" : "Workspace"} CLAUDE.md`,
    "",
    source.content?.trim() ?? "",
  ]);

  return ["## Loaded CLAUDE.md Memory", "", ...sections].join("\n");
}

export async function loadAgentRuntimeClaudeMdContext(
  input: AgentRuntimeClaudeMdLoaderInput,
): Promise<AgentRuntimeClaudeMdLoaderOutput> {
  const sources = await Promise.all([
    ...(input.orgClaudeDir ? [loadClaudeMemorySource("org", join(input.orgClaudeDir, "CLAUDE.md"))] : []),
    loadClaudeMemorySource("workspace", join(input.workspaceDir, "CLAUDE.md")),
  ]);

  return {
    order: input.order,
    sources,
    appendedSystemContext: formatClaudeMemoryContext(sources),
  };
}

export function prependClaudeMdContext(params: { claudeMdContext: string; systemContext: string }): string {
  if (!params.claudeMdContext.trim()) return params.systemContext;
  return `${params.claudeMdContext}\n\n${params.systemContext}`;
}
