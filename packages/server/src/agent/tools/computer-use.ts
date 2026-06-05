import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod/v4";
import type { SketchMcpDeps, ToolResult } from "./types";

const CUA_DRIVER_TOOLS = [
  "list_apps",
  "list_windows",
  "get_window_state",
  "get_accessibility_tree",
  "get_screen_size",
  "get_cursor_position",
  "get_config",
  "get_recording_state",
  "get_agent_cursor_state",
  "launch_app",
  "kill_app",
  "bring_to_front",
  "click",
  "double_click",
  "right_click",
  "drag",
  "type_text",
  "press_key",
  "hotkey",
  "set_value",
  "scroll",
  "wait",
  "zoom",
  "set_recording",
  "set_agent_cursor",
  "check_for_update",
] as const;

const computerUseDescription = `Use Cua Driver through the user's paired Sketch Local Mac to inspect and operate native desktop apps.

This tool runs only through Sketch Local on the user's paired Mac. Use status, list_tools, and describe before action calls when setup is uncertain. The status action checks the Sketch Local one-shot command path; the Cua Driver daemon is not required for Sketch computer use. For element-indexed actions, call get_window_state for the exact pid/window_id first, then use the returned element_index values.`;

const computerUseSchema = {
  action: z
    .enum(["status", "doctor", "diagnose", "list_tools", "describe", "call"])
    .describe("Cua Driver operation to run."),
  tool: z.enum(CUA_DRIVER_TOOLS).optional().describe("Cua Driver MCP tool name for describe or call actions."),
  args: z.record(z.string(), z.unknown()).optional().describe("JSON arguments for the Cua Driver tool call."),
  deviceId: z.string().optional().describe("Specific local device ID. Omit to use the most recently connected Mac."),
  timeoutMs: z.number().int().min(1000).max(300000).optional().describe("Command timeout in milliseconds."),
  maxOutputBytes: z.number().int().min(1024).max(1000000).optional().describe("Maximum stdout/stderr bytes to return."),
};

type ComputerUseArgs = z.infer<z.ZodObject<typeof computerUseSchema>>;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function cuaDriverBootstrap(): string {
  return [
    'if [ -n "${CUA_DRIVER_BIN:-}" ]; then',
    '  cua_driver_bin="$CUA_DRIVER_BIN"',
    "elif command -v cua-driver >/dev/null 2>&1; then",
    '  cua_driver_bin="$(command -v cua-driver)"',
    'elif [ -x "$HOME/.local/bin/cua-driver" ]; then',
    '  cua_driver_bin="$HOME/.local/bin/cua-driver"',
    "else",
    '  echo "cua-driver was not found. Install Cua Driver or set CUA_DRIVER_BIN on the Sketch Local app." >&2',
    "  exit 127",
    "fi",
  ].join("\n");
}

function buildCuaDriverCommand(args: ComputerUseArgs): { command: string; auditCommand: string } {
  const lines = [cuaDriverBootstrap()];
  const auditParts = ["cua-driver", args.action];

  if (args.action === "status") {
    lines.push('driver_version="$("$cua_driver_bin" --version 2>/dev/null || true)"');
    lines.push('printf "cua-driver version: %s\\n" "${driver_version:-unknown}"');
    lines.push('permissions_output="$("$cua_driver_bin" check_permissions 2>&1)"');
    lines.push("permissions_rc=$?");
    lines.push('printf "%s\\n" "$permissions_output"');
    lines.push('tools_output="$("$cua_driver_bin" list-tools 2>&1)"');
    lines.push("tools_rc=$?");
    lines.push('if [ "$tools_rc" -eq 0 ]; then');
    lines.push('  echo "Cua Driver one-shot commands are available through Sketch Local."');
    lines.push('  echo "The Cua Driver daemon is not required for Sketch computer use."');
    lines.push("else");
    lines.push('  printf "%s\\n" "$tools_output" >&2');
    lines.push("fi");
    lines.push('if [ "$permissions_rc" -ne 0 ] || [ "$tools_rc" -ne 0 ]; then exit 1; fi');
    return { command: lines.join("\n"), auditCommand: auditParts.join(" ") };
  }

  if (args.action === "doctor" || args.action === "diagnose") {
    lines.push(`exec "$cua_driver_bin" ${args.action}`);
    return { command: lines.join("\n"), auditCommand: auditParts.join(" ") };
  }

  if (args.action === "list_tools") {
    lines.push('exec "$cua_driver_bin" list-tools');
    return { command: lines.join("\n"), auditCommand: "cua-driver list-tools" };
  }

  if (!args.tool) {
    throw new Error(`computer_use action "${args.action}" requires a tool name`);
  }

  if (args.action === "describe") {
    lines.push(`exec "$cua_driver_bin" describe ${shellQuote(args.tool)}`);
    return { command: lines.join("\n"), auditCommand: `cua-driver describe ${args.tool}` };
  }

  const jsonArgs = JSON.stringify(args.args ?? {});
  lines.push(`exec "$cua_driver_bin" call ${shellQuote(args.tool)} ${shellQuote(jsonArgs)}`);
  return { command: lines.join("\n"), auditCommand: `cua-driver call ${args.tool} <json>` };
}

export async function handleComputerUse(args: ComputerUseArgs, deps: SketchMcpDeps): Promise<ToolResult> {
  if (!deps.localDeviceInvoker || !deps.currentUserId) {
    return {
      content: [{ type: "text", text: "Computer use is not available because no local Mac bridge is configured." }],
    };
  }

  try {
    const { command, auditCommand } = buildCuaDriverCommand(args);
    const result = await deps.localDeviceInvoker.invoke(deps.currentUserId, {
      deviceId: args.deviceId,
      command,
      timeoutMs: args.timeoutMs ?? 120_000,
      maxOutputBytes: args.maxOutputBytes ?? 300_000,
      auditToolName: "computer_use",
      auditCommand,
    });

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              deviceId: result.deviceId,
              action: args.action,
              tool: args.tool ?? null,
              exitCode: result.exitCode,
              timedOut: result.timedOut,
              durationMs: result.durationMs,
              stdout: result.stdout,
              stderr: result.stderr,
              stdoutTruncated: result.stdoutTruncated,
              stderrTruncated: result.stderrTruncated,
              errorMessage: result.errorMessage ?? null,
            },
            null,
            2,
          ),
        },
      ],
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Computer use failed";
    return { content: [{ type: "text", text: `Computer use failed: ${message}` }] };
  }
}

export function createComputerUseTool(deps: SketchMcpDeps) {
  return tool("computer_use", computerUseDescription, computerUseSchema, (args) => handleComputerUse(args, deps));
}
