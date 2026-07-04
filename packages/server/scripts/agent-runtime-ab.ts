import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { config as loadDotenv } from "dotenv";
import { Kysely, SqliteDialect } from "kysely";
import pino from "pino";
import { type RunAgentParams, type RunAgentResult, type ToolCallRecord, runAgent } from "../src/agent/runner";
import type { ProgressEvent } from "../src/agent/runner";
import type { AgentRuntimeKind, AgentRuntimeProviderFactoryConfig } from "../src/agent/runtime/contracts";
import { DEFAULT_AGENT_RUNTIME_COST_TABLE } from "../src/agent/runtime/pricing";
import { resolveAgentRuntimeProviderConfigFromSettings } from "../src/agent/runtime/provider";
import { runMigrations } from "../src/db/migrate";
import { type UserRepository, createUserRepository } from "../src/db/repositories/users";
import type { DB } from "../src/db/schema";

type RuntimeName = AgentRuntimeKind;
type Severity = "hard" | "info" | "none";
type Status = "equivalent" | "divergent" | "n-a";

interface RuntimeContext {
  runtime: RuntimeName;
  scenarioId: string;
  workspaceDir: string;
  workspaceKey: string;
  db: Kysely<DB>;
  providerConfig: AgentRuntimeProviderFactoryConfig;
  logger: ReturnType<typeof pino>;
  progressEvents: ProgressEvent[];
  sessionIds: string[];
  userId: string;
  userRepo: UserRepository;
}

interface ScenarioObservation {
  result?: RunAgentResult;
  setupResult?: RunAgentResult;
  sideEffects: Record<string, string | number | boolean>;
  error?: string;
}

interface ScenarioDefinition {
  id: string;
  label: string;
  marker?: string;
  expectedToolCalls?: ToolExpectation[];
  run(context: RuntimeContext): Promise<ScenarioObservation>;
}

interface ToolExpectation {
  name: string;
  success?: boolean;
}

interface TableRow {
  scenario: string;
  field: string;
  status: Status;
  severity: Severity;
  sdk: string;
  aisdk: string;
}

let sqliteTemplate: Buffer | null = null;

function findEnvPath(): string | undefined {
  let currentPath = process.cwd();
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = resolve(currentPath, ".env");
    if (existsSync(candidate)) return candidate;

    const parentPath = dirname(currentPath);
    if (parentPath === currentPath) return undefined;
    currentPath = parentPath;
  }

  return undefined;
}

function loadRepoEnv(): void {
  const envPath = findEnvPath();
  if (envPath) loadDotenv({ path: envPath, override: false, quiet: true });
}

function shouldKeepTemp(): boolean {
  return process.env.AGENT_RUNTIME_AB_KEEP_TEMP === "1";
}

async function sqliteTemplateBuffer(): Promise<Buffer> {
  if (sqliteTemplate) return sqliteTemplate;

  const raw = new Database(":memory:");
  const db = new Kysely<DB>({ dialect: new SqliteDialect({ database: raw }) });
  await runMigrations(db, { quiet: true });
  sqliteTemplate = raw.serialize();
  await db.destroy();
  return sqliteTemplate;
}

async function createHarnessDb(): Promise<Kysely<DB>> {
  const template = await sqliteTemplateBuffer();
  const db = new Kysely<DB>({
    dialect: new SqliteDialect({ database: new Database(template) }),
  });
  await db.selectFrom("users").select("id").limit(0).execute();
  return db;
}

async function seedHarnessUser(db: Kysely<DB>, scenarioId: string, runtime: RuntimeName) {
  const userRepo = createUserRepository(db);
  const user = await userRepo.create({
    name: "Phase 5 Harness",
    email: `phase5+${scenarioId}.${runtime}@example.com`,
    emailVerified: true,
    authRole: "member",
  });

  return { user, userRepo };
}

function requireBedrockProviderConfig(): AgentRuntimeProviderFactoryConfig {
  if (process.env.CLAUDE_CODE_USE_BEDROCK !== "1") {
    throw new Error("Phase 5 A/B harness requires CLAUDE_CODE_USE_BEDROCK=1 in the repo .env or environment");
  }

  const providerConfig = resolveAgentRuntimeProviderConfigFromSettings(
    null,
    process.env,
    DEFAULT_AGENT_RUNTIME_COST_TABLE,
  );
  if (!providerConfig || providerConfig.provider !== "bedrock") {
    throw new Error(
      "Phase 5 A/B harness requires Bedrock AWS credentials and region resolvable from the repo .env or environment",
    );
  }

  return providerConfig;
}

async function createRuntimeContext(params: {
  scenarioId: string;
  runtime: RuntimeName;
  providerConfig: AgentRuntimeProviderFactoryConfig;
}): Promise<RuntimeContext> {
  const tempParent = resolve(process.cwd(), "data");
  await mkdir(tempParent, { recursive: true });
  const workspaceDir = await mkdtemp(
    join(tempParent, `sketch-agent-runtime-ab-${params.scenarioId}-${params.runtime}-`),
  );
  await mkdir(workspaceDir, { recursive: true });
  const db = await createHarnessDb();
  const { user, userRepo } = await seedHarnessUser(db, params.scenarioId, params.runtime);

  return {
    runtime: params.runtime,
    scenarioId: params.scenarioId,
    workspaceDir,
    workspaceKey: `phase5-ab-${params.scenarioId}-${params.runtime}`,
    db,
    providerConfig: params.providerConfig,
    logger: pino({ level: process.env.AGENT_RUNTIME_AB_LOG_LEVEL ?? "silent" }),
    progressEvents: [],
    sessionIds: [],
    userId: user.id,
    userRepo,
  };
}

async function destroyRuntimeContext(context: RuntimeContext): Promise<void> {
  await context.db.destroy();
  if (!shouldKeepTemp()) {
    await rm(context.workspaceDir, { recursive: true, force: true });
  }
}

async function runTurn(
  context: RuntimeContext,
  userMessage: string,
  options: Partial<RunAgentParams> = {},
): Promise<RunAgentResult> {
  return runAgent({
    db: context.db,
    workspaceKey: context.workspaceKey,
    userMessage,
    workspaceDir: context.workspaceDir,
    userName: "Phase 5 Harness",
    userEmail: "phase5@example.com",
    logger: context.logger,
    platform: "slack",
    contextType: "dm",
    onProgressEvent: async (event) => {
      context.progressEvents.push(event);
    },
    onSessionId: async (sessionId) => {
      context.sessionIds.push(sessionId);
    },
    agentRuntime: context.runtime,
    model: context.providerConfig.modelId,
    maxTurns: 4,
    currentUserId: context.userId,
    userRepo: context.userRepo as unknown as RunAgentParams["userRepo"],
    loadAgentRuntimeProviderConfig: async () => context.providerConfig,
    ...options,
  });
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function countAiSdkMessages(db: Kysely<DB>, sessionId: string): Promise<number> {
  const row = await db
    .selectFrom("agent_messages")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("session_id", "=", sessionId)
    .executeTakeFirst();
  return Number(row?.count ?? 0);
}

async function loadChatSessionRuntime(
  db: Kysely<DB>,
  workspaceKey: string,
  threadKey: string | undefined,
): Promise<string | null> {
  const row = await db
    .selectFrom("chat_sessions")
    .select("runtime")
    .where("workspace_key", "=", workspaceKey)
    .where("thread_key", "=", threadKey ?? "")
    .executeTakeFirst();
  return row?.runtime ?? null;
}

const scenarios: ScenarioDefinition[] = [
  {
    id: "01-plain-text",
    label: "Plain text answer",
    marker: "ok",
    expectedToolCalls: [],
    async run(context) {
      const result = await runTurn(context, "Reply with exactly: ok", { agentAllowedTools: [] });
      return { result, sideEffects: {} };
    },
  },
  {
    id: "02-read-tool",
    label: "Workspace Read tool",
    marker: "phase5-read-marker",
    expectedToolCalls: [{ name: "Read", success: true }],
    async run(context) {
      const markerPath = join(context.workspaceDir, "marker.txt");
      await writeFile(markerPath, "phase5-read-marker\n", "utf8");
      const result = await runTurn(
        context,
        `Use the Read tool to read this exact file path: ${markerPath}. Then reply with exactly the file contents and no extra text.`,
        { agentAllowedTools: ["Read"] },
      );
      return { result, sideEffects: {} };
    },
  },
  {
    id: "03-write-tool",
    label: "Workspace Write tool",
    marker: "phase5-write-marker",
    expectedToolCalls: [{ name: "Write", success: true }],
    async run(context) {
      const outputPath = join(context.workspaceDir, "generated.txt");
      const result = await runTurn(
        context,
        `Call the Write tool exactly once with file_path ${outputPath} and content phase5-write-marker. After the tool succeeds, reply with exactly: phase5-write-marker`,
        { agentAllowedTools: ["Write"] },
      );
      const exists = await fileExists(outputPath);
      const content = exists ? await readFile(outputPath, "utf8") : "";
      return {
        result,
        sideEffects: {
          fileCreated: exists,
          fileContentExact: content === "phase5-write-marker",
        },
      };
    },
  },
  {
    id: "04-multi-turn-resume",
    label: "Multi-turn resume",
    marker: "phase5-resume-marker",
    expectedToolCalls: [],
    async run(context) {
      const setupResult = await runTurn(
        context,
        "Remember this exact fact for the next turn: phase5-resume-marker. Reply with exactly: stored.",
        { agentAllowedTools: [] },
      );
      const result = await runTurn(context, "What exact fact did I ask you to remember? Reply with only the fact.", {
        agentAllowedTools: [],
      });
      return {
        setupResult,
        result,
        sideEffects: {
          sameSessionId: setupResult.sessionId === result.sessionId,
          resumedFlag: result.rawUsage.isResumedSession,
        },
      };
    },
  },
  {
    id: "05-custom-tool",
    label: "SetUserTimezone custom tool",
    marker: "timezone set ok",
    expectedToolCalls: [{ name: "mcp__sketch__SetUserTimezone", success: true }],
    async run(context) {
      const result = await runTurn(
        context,
        "Use the SetUserTimezone tool to set my timezone to Europe/London, then reply with exactly: timezone set ok",
        { agentAllowedTools: ["mcp__sketch__SetUserTimezone"] },
      );
      const user = await context.userRepo.findById(context.userId);
      return {
        result,
        sideEffects: {
          timezoneUpdated: user?.timezone === "Europe/London",
        },
      };
    },
  },
  {
    id: "06-session-persistence",
    label: "Session persistence shape",
    marker: "phase5-session-marker",
    expectedToolCalls: [],
    async run(context) {
      const threadTs = "phase5-session-thread";
      const setupResult = await runTurn(
        context,
        "Store this session marker for later: phase5-session-marker. Reply with exactly: session stored.",
        { agentAllowedTools: [], threadTs },
      );
      const result = await runTurn(context, "Reply with the stored session marker exactly.", {
        agentAllowedTools: [],
        threadTs,
      });
      const chatRuntime = await loadChatSessionRuntime(context.db, context.workspaceKey, threadTs);
      const aiSdkMessageCount =
        context.runtime === "aisdk" ? await countAiSdkMessages(context.db, result.sessionId) : 0;
      return {
        setupResult,
        result,
        sideEffects: {
          sameSessionId: setupResult.sessionId === result.sessionId,
          resumedFlag: result.rawUsage.isResumedSession,
          chatRuntimeMatches: chatRuntime === context.runtime,
          aiSdkMessagesPersisted: context.runtime === "aisdk" ? aiSdkMessageCount > 0 : true,
        },
      };
    },
  },
  {
    id: "07-tool-error",
    label: "Tool error surface",
    marker: "missing handled",
    expectedToolCalls: [{ name: "Read", success: false }],
    async run(context) {
      const missingPath = join(context.workspaceDir, "missing-phase5.txt");
      const result = await runTurn(
        context,
        `Use the Read tool to read this exact file path: ${missingPath}. After the tool error, reply with exactly: missing handled`,
        { agentAllowedTools: ["Read"] },
      );
      return { result, sideEffects: {} };
    },
  },
];

function stringValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  return JSON.stringify(value);
}

function display(value: unknown): string {
  const normalized = stringValue(value).replace(/\s+/g, " ").trim();
  if (normalized.length <= 120) return normalized;
  return `${normalized.slice(0, 117)}...`;
}

function costRatio(left: number, right: number): number {
  const higher = Math.max(left, right);
  const lower = Math.min(left, right);
  return lower === 0 ? Number.POSITIVE_INFINITY : higher / lower;
}

function toolCallSummary(result?: RunAgentResult): string {
  if (!result) return "n/a";
  if (result.rawUsage.toolCalls.length === 0) return "[]";
  return `[${result.rawUsage.toolCalls
    .map((toolCall) => {
      const success = toolCall.success === undefined ? "unknown" : toolCall.success ? "success" : "error";
      const error = toolCall.success === false && toolCall.errorMessage ? `:${display(toolCall.errorMessage)}` : "";
      return `${toolCall.toolName}:${success}${error}`;
    })
    .join(", ")}]`;
}

function toolCallsEquivalent(result: RunAgentResult | undefined, expectations: readonly ToolExpectation[]): boolean {
  if (!result) return false;
  const calls = result.rawUsage.toolCalls;
  if (expectations.length === 0) return calls.length === 0;
  if (calls.length !== expectations.length) return false;

  return expectations.every((expectation, index) => {
    const call = calls[index];
    return (
      call?.toolName === expectation.name && (expectation.success === undefined || call.success === expectation.success)
    );
  });
}

function hasPopulatedUsage(result?: RunAgentResult): boolean {
  return Boolean(result && result.rawUsage.inputTokens > 0 && result.rawUsage.outputTokens > 0);
}

function hasPopulatedDuration(result?: RunAgentResult): boolean {
  return Boolean(result && result.rawUsage.durationApiMs > 0);
}

function hasPopulatedSessionId(result?: RunAgentResult): boolean {
  return Boolean(result?.sessionId);
}

function addRow(
  rows: TableRow[],
  params: {
    scenario: ScenarioDefinition;
    field: string;
    status: Status;
    severity: Severity;
    sdk: unknown;
    aisdk: unknown;
  },
): void {
  rows.push({
    scenario: params.scenario.label,
    field: params.field,
    status: params.status,
    severity: params.severity,
    sdk: display(params.sdk),
    aisdk: display(params.aisdk),
  });
}

function compareErrors(
  rows: TableRow[],
  scenario: ScenarioDefinition,
  observations: Record<RuntimeName, ScenarioObservation>,
): boolean {
  const sdkError = observations.sdk.error;
  const aiSdkError = observations.aisdk.error;
  if (!sdkError && !aiSdkError) {
    addRow(rows, {
      scenario,
      field: "runtime error",
      status: "n-a",
      severity: "none",
      sdk: "none",
      aisdk: "none",
    });
    return false;
  }

  addRow(rows, {
    scenario,
    field: "runtime error",
    status: "divergent",
    severity: "hard",
    sdk: sdkError ?? "none",
    aisdk: aiSdkError ?? "none",
  });
  return true;
}

function compareScenario(
  scenario: ScenarioDefinition,
  observations: Record<RuntimeName, ScenarioObservation>,
): TableRow[] {
  const rows: TableRow[] = [];
  const hasRuntimeError = compareErrors(rows, scenario, observations);
  const sdk = observations.sdk.result;
  const aisdk = observations.aisdk.result;
  const marker = scenario.marker;

  const sdkText = sdk?.trace.finalText ?? "";
  const aiSdkText = aisdk?.trace.finalText ?? "";
  const sdkTextOk = Boolean(sdkText.trim()) && (!marker || sdkText.includes(marker));
  const aiSdkTextOk = Boolean(aiSdkText.trim()) && (!marker || aiSdkText.includes(marker));
  addRow(rows, {
    scenario,
    field: "finalText semantic",
    status: sdkTextOk && aiSdkTextOk ? "equivalent" : "divergent",
    severity: sdkTextOk && aiSdkTextOk ? "none" : "hard",
    sdk: sdkText,
    aisdk: aiSdkText,
  });

  const sdkStop = sdk?.rawUsage.stopReason ?? null;
  const aiSdkStop = aisdk?.rawUsage.stopReason ?? null;
  addRow(rows, {
    scenario,
    field: "stopReason",
    status: sdkStop && aiSdkStop && sdkStop === aiSdkStop ? "equivalent" : "divergent",
    severity: sdkStop && aiSdkStop && sdkStop === aiSdkStop ? "none" : "hard",
    sdk: sdkStop,
    aisdk: aiSdkStop,
  });

  const sdkTurns = sdk?.rawUsage.numTurns ?? 0;
  const aiSdkTurns = aisdk?.rawUsage.numTurns ?? 0;
  addRow(rows, {
    scenario,
    field: "num_turns",
    status: sdkTurns > 0 && aiSdkTurns > 0 && sdkTurns === aiSdkTurns ? "equivalent" : "divergent",
    severity: sdkTurns > 0 && aiSdkTurns > 0 ? (sdkTurns === aiSdkTurns ? "none" : "info") : "hard",
    sdk: sdkTurns,
    aisdk: aiSdkTurns,
  });

  const sdkUsage = sdk ? `${sdk.rawUsage.inputTokens}/${sdk.rawUsage.outputTokens}` : "n/a";
  const aiSdkUsage = aisdk ? `${aisdk.rawUsage.inputTokens}/${aisdk.rawUsage.outputTokens}` : "n/a";
  addRow(rows, {
    scenario,
    field: "usage input/output",
    status: hasPopulatedUsage(sdk) && hasPopulatedUsage(aisdk) && sdkUsage === aiSdkUsage ? "equivalent" : "divergent",
    severity: hasPopulatedUsage(sdk) && hasPopulatedUsage(aisdk) ? (sdkUsage === aiSdkUsage ? "none" : "info") : "hard",
    sdk: sdkUsage,
    aisdk: aiSdkUsage,
  });

  const sdkCost = sdk?.costUsd ?? 0;
  const aiSdkCost = aisdk?.costUsd ?? 0;
  const ratio = costRatio(sdkCost, aiSdkCost);
  const costHard = sdkCost <= 0 || aiSdkCost <= 0 || ratio > 10;
  addRow(rows, {
    scenario,
    field: "costUsd",
    status: !costHard && sdkCost === aiSdkCost ? "equivalent" : "divergent",
    severity: costHard ? "hard" : sdkCost === aiSdkCost ? "none" : "info",
    sdk: sdkCost,
    aisdk: aiSdkCost,
  });

  const toolExpectation = scenario.expectedToolCalls ?? [];
  const sdkToolsOk = toolCallsEquivalent(sdk, toolExpectation);
  const aiSdkToolsOk = toolCallsEquivalent(aisdk, toolExpectation);
  const toolStatus =
    sdkToolsOk && aiSdkToolsOk && toolCallSummary(sdk) === toolCallSummary(aisdk) ? "equivalent" : "divergent";
  addRow(rows, {
    scenario,
    field: "toolCalls names/success",
    status: toolStatus,
    severity: toolStatus === "equivalent" ? "none" : sdkToolsOk && aiSdkToolsOk ? "info" : "hard",
    sdk: toolCallSummary(sdk),
    aisdk: toolCallSummary(aisdk),
  });

  const sdkDuration = sdk?.rawUsage.durationApiMs ?? 0;
  const aiSdkDuration = aisdk?.rawUsage.durationApiMs ?? 0;
  addRow(rows, {
    scenario,
    field: "durationApiMs",
    status:
      hasPopulatedDuration(sdk) && hasPopulatedDuration(aisdk) && sdkDuration === aiSdkDuration
        ? "equivalent"
        : "divergent",
    severity:
      hasPopulatedDuration(sdk) && hasPopulatedDuration(aisdk)
        ? sdkDuration === aiSdkDuration
          ? "none"
          : "info"
        : "hard",
    sdk: sdkDuration,
    aisdk: aiSdkDuration,
  });

  addRow(rows, {
    scenario,
    field: "sessionId",
    status: hasPopulatedSessionId(sdk) && hasPopulatedSessionId(aisdk) ? "equivalent" : "divergent",
    severity: hasPopulatedSessionId(sdk) && hasPopulatedSessionId(aisdk) ? "none" : "hard",
    sdk: sdk?.sessionId ?? "",
    aisdk: aisdk?.sessionId ?? "",
  });

  const sideEffectKeys = Array.from(
    new Set([...Object.keys(observations.sdk.sideEffects), ...Object.keys(observations.aisdk.sideEffects)]),
  ).sort();
  if (sideEffectKeys.length === 0) {
    addRow(rows, {
      scenario,
      field: "sideEffects",
      status: "n-a",
      severity: "none",
      sdk: "none",
      aisdk: "none",
    });
  } else {
    for (const key of sideEffectKeys) {
      const sdkValue = observations.sdk.sideEffects[key];
      const aiSdkValue = observations.aisdk.sideEffects[key];
      addRow(rows, {
        scenario,
        field: `sideEffects.${key}`,
        status: sdkValue === true && aiSdkValue === true ? "equivalent" : "divergent",
        severity: sdkValue === true && aiSdkValue === true ? "none" : "hard",
        sdk: sdkValue,
        aisdk: aiSdkValue,
      });
    }
  }

  if (hasRuntimeError) return rows;
  return rows;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return [error.name, error.message].filter(Boolean).join(": ");
  return String(error);
}

async function runRuntimeScenario(params: {
  scenario: ScenarioDefinition;
  runtime: RuntimeName;
  providerConfig: AgentRuntimeProviderFactoryConfig;
}): Promise<ScenarioObservation> {
  const context = await createRuntimeContext({
    scenarioId: params.scenario.id,
    runtime: params.runtime,
    providerConfig: params.providerConfig,
  });

  try {
    return await params.scenario.run(context);
  } catch (error) {
    return { error: errorText(error), sideEffects: {} };
  } finally {
    await destroyRuntimeContext(context);
  }
}

function formatTable(rows: readonly TableRow[]): string {
  const headers = ["scenario", "field", "status", "severity", "sdk", "aisdk"];
  const body = rows.map((row) => [row.scenario, row.field, row.status, row.severity, row.sdk, row.aisdk]);
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...body.map((columns) => columns[index]?.length ?? 0)),
  );
  const line = (columns: readonly string[]) =>
    `| ${columns.map((column, index) => column.padEnd(widths[index] ?? column.length)).join(" | ")} |`;
  return [line(headers), line(widths.map((width) => "-".repeat(width))), ...body.map((columns) => line(columns))].join(
    "\n",
  );
}

async function main(): Promise<void> {
  loadRepoEnv();
  const providerConfig = requireBedrockProviderConfig();
  const region = "region" in providerConfig ? (providerConfig.region ?? "n/a") : "n/a";
  const rows: TableRow[] = [];

  console.log(`Agent runtime A/B: provider=bedrock model=${providerConfig.modelId} region=${region}`);
  console.log(`Scenarios=${scenarios.length} runtimes=sdk,aisdk`);

  for (const scenario of scenarios) {
    console.log(`Running ${scenario.id} ${scenario.label}`);
    const observations = {
      sdk: await runRuntimeScenario({ scenario, runtime: "sdk", providerConfig }),
      aisdk: await runRuntimeScenario({ scenario, runtime: "aisdk", providerConfig }),
    };
    rows.push(...compareScenario(scenario, observations));
  }

  console.log(formatTable(rows));

  const hardDivergences = rows.filter((row) => row.status === "divergent" && row.severity === "hard");
  console.log(`Hard divergences: ${hardDivergences.length}`);
  if (hardDivergences.length > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
