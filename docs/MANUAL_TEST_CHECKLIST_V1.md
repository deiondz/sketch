# Manual Test Checklist V1

Pre-release checklist for validating `AGENT_RUNTIME=aisdk` through real Sketch product surfaces before cutting the runtime migration release.

## Setup

| Check | What to do | Pass |
| --- | --- | --- |
| Runtime flag | Set `AGENT_RUNTIME=aisdk` in repo-root `.env`. | Startup logs identify the AI SDK runtime path for agent runs; no fallback to `sdk` unless explicitly requested. |
| Local server | Run `pnpm dev` from the repo root. | Server and web app start cleanly with no runtime, migration, or provider errors. |
| Slack app isolation | Confirm the local Socket Mode app is not the same Slack app used by any deployed instance. | Only one bot process receives events for the test Slack workspace. |
| Test workspace | Use a test Slack workspace/channel and a disposable Sketch workspace. | No production tenant/user data is touched during manual testing. |

## Slack

| Check | What to do | Pass |
| --- | --- | --- |
| DM plain question | DM the bot: `Reply with exactly: ok`. | Bot replies `ok`; logs show one successful `aisdk` run with nonzero input/output tokens and cost. |
| DM file attachment | Upload a small text file in DM and ask the bot to summarize or quote a marker string. | Bot reads the attachment context correctly without leaking local paths or file contents into logs. |
| DM image attachment | Upload a small image and ask one concrete question about it. | Bot handles multimodal/image flow without direct forbidden image reads; response matches visible image content. |
| Channel mention | Mention the bot in a channel with a simple question. | Bot replies in channel; no duplicate response from a deployed Socket Mode process. |
| Threaded follow-up | Reply in thread with a fact, then ask for that fact in the same thread. | Bot remembers the thread-local fact; a different thread does not inherit it. |
| Skill invocation | Invoke a known installed skill by name or intent. | Skill tool is discovered and used; final answer reflects the skill instructions. |
| Integration MCP flow | If an integration MCP tool is connected, ask for a small read-only action. | Tool runs or returns the expected connection card; no credential material is shown. |
| Long conversation | Continue a DM until compaction should trigger, or paste a long context and ask a follow-up. | Conversation remains coherent after compaction; logs have no compaction failure or dropped tool-result pair. |
| Interrupt behavior | Start a long generation and use the available stop/interrupt control; if Slack has no stop affordance, run the same check in web chat and mark Slack N/A. | Generation stops cleanly, partial transcript is marked interrupted, and the next message still works. |
| Formatting sanity | Ask for bullets, a code block, and a short table. | Slack mrkdwn renders cleanly; no raw adapter markup or malformed code fences. |

## Providers

| Check | What to do | Pass |
| --- | --- | --- |
| Bedrock | With `CLAUDE_CODE_USE_BEDROCK=1` and AWS creds in `.env`, run a DM and one tool-use turn. | Both turns complete; usage and cost are nonzero. |
| Anthropic direct | Roopak-only: switch to direct Anthropic credentials and run a DM plus one file-read turn. | Same behavior as Bedrock; no Bedrock env dependency remains. |
| Vertex | Roopak-only: switch to Vertex credentials and run a DM plus one file-read turn. | Same behavior as Bedrock; provider config resolves without local credential assumptions. |
| OpenRouter | Switch to OpenRouter with a known working model and run a plain DM plus one workspace tool turn. | Response is correct; provider-aware cost is sane and not zero. |

## Ops

| Check | What to do | Pass |
| --- | --- | --- |
| Transcript API: sdk | Flip `AGENT_RUNTIME=sdk`, run one message, then call `GET /api/agent-sessions/:sessionId/messages`. | API returns `runtime: "sdk"` and SDK transcript shape without 500s. |
| Transcript API: aisdk | Flip `AGENT_RUNTIME=aisdk`, run one message, then call `GET /api/agent-sessions/:sessionId/messages`. | API returns `runtime: "aisdk"` and persisted `agent_messages` rows. |
| Usage: member | After test runs, call `GET /api/usage/me`. | Spend includes agent cost plus aux cost where applicable; totals are nonzero and not obviously inflated by tool count. |
| Usage: admin | As admin, call `GET /api/usage/summary`. | Org totals and per-user totals look consistent with the manual runs. |
| Startup logs | Restart with `AGENT_RUNTIME=aisdk`. | No provider resolution errors, migration errors, missing tool registration errors, or unhandled promise rejections. |
| Rollback drill | Flip `AGENT_RUNTIME=sdk`, restart, run a DM and threaded follow-up, then flip back to `aisdk` and repeat. | Both directions work; old SDK sessions remain readable, and new AI SDK sessions resume after flipping forward again. |

## WhatsApp

| Check | What to do | Pass |
| --- | --- | --- |
| DM text | If WhatsApp is enabled locally, send a DM question through the configured provider. | Reply is delivered once and logs show a successful `aisdk` run. |
| Group mention | If group handling is enabled, ask in a test group. | Bot responds only when authorized and uses the expected group/thread context. |
| Provider template/window | If Wati or managed WhatsApp is enabled, send one text reply and one template/window-dependent flow. | Provider send succeeds; no template mapping or provider-event regression appears. |
