import type { Logger } from "pino";
import { emailToSyncedItem } from "./email";
import { type EmailAddr, type NormalizedEmail, normalizeHeaderMap } from "./email";
import { shouldSuppressEmail } from "./email";
import { updateReciprocitySet } from "./email";
import { ensureValidToken } from "./google-drive";
import type { Connector, ConnectorCredentials, OAuthCredentials, SuppressedEmailRecord } from "./types";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1";
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 1000;
const DEFAULT_INITIAL_DAYS = 90;
const DEFAULT_MAX_MESSAGES = 500;
const DEFAULT_RECIPROCITY_DAYS = 365;
const DEFAULT_MAX_RECIPROCITY_SENT = 500;

interface GmailMessageRef {
  id: string;
  threadId?: string;
}

export interface GmailHeader {
  name: string;
  value: string;
}

export interface GmailMessagePartBody {
  data?: string;
  attachmentId?: string;
}

export interface GmailMessagePart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: GmailMessagePartBody;
  parts?: GmailMessagePart[];
}

export interface GmailMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
}

interface GmailHistoryRecord {
  messagesAdded?: Array<{ message?: GmailMessageRef }>;
  messagesDeleted?: Array<{ message?: GmailMessageRef }>;
}

interface GmailCursor {
  historyId: string;
}

function assertOAuth(credentials: ConnectorCredentials): asserts credentials is OAuthCredentials {
  if (credentials.type !== "oauth") {
    throw new Error("Gmail connector requires OAuth credentials");
  }
}

function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(Math.floor(value), max));
}

function parseCursor(cursor: string | null): GmailCursor | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(cursor) as Partial<GmailCursor>;
    return parsed.historyId ? { historyId: parsed.historyId } : null;
  } catch {
    return null;
  }
}

async function gmailRequest(
  path: string,
  accessToken: string,
  opts?: { params?: Record<string, string> },
  attempt = 1,
): Promise<unknown> {
  const url = new URL(`${GMAIL_API}${path}`);
  for (const [key, value] of Object.entries(opts?.params ?? {})) {
    url.searchParams.set(key, value);
  }

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (attempt < MAX_RETRIES) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_BASE_MS * 2 ** (attempt - 1)));
      return gmailRequest(path, accessToken, opts, attempt + 1);
    }
    throw err;
  }

  if (response.status === 429 || response.status >= 500) {
    if (attempt < MAX_RETRIES) {
      const retryAfter = response.headers.get("Retry-After");
      const waitMs = retryAfter ? Number.parseInt(retryAfter, 10) * 1000 : RETRY_BASE_MS * 2 ** (attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return gmailRequest(path, accessToken, opts, attempt + 1);
    }
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Gmail API ${path} failed (${response.status}): ${body}`);
  }

  return response.json();
}

function decodeBase64Url(value: string): string {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return Buffer.from(padded, "base64").toString("utf8");
}

function headerMap(headers: GmailHeader[] | undefined): Map<string, string> {
  return normalizeHeaderMap((headers ?? []).map((header) => [header.name, header.value]));
}

function header(headers: ReadonlyMap<string, string>, key: string): string | null {
  return headers.get(key.toLowerCase()) ?? null;
}

function splitAddressList(value: string | null): EmailAddr[] {
  if (!value) return [];
  return value
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((part) => parseAddress(part))
    .filter((addr): addr is EmailAddr => Boolean(addr));
}

function parseAddress(value: string): EmailAddr | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const bracket = trimmed.match(/^(.*?)<([^>]+)>$/);
  if (bracket) {
    const name = bracket[1]?.trim().replace(/^"|"$/g, "");
    return name ? { name, email: bracket[2].trim() } : { email: bracket[2].trim() };
  }
  const email = trimmed.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
  if (!email) return null;
  const name = trimmed.replace(email, "").trim().replace(/^"|"$/g, "");
  return name ? { name, email } : { email };
}

function collectBodyText(part: GmailMessagePart | undefined, mimeType: "text/plain" | "text/html"): string | null {
  if (!part) return null;
  if (part.mimeType === mimeType && part.body?.data && !part.body.attachmentId) {
    return decodeBase64Url(part.body.data);
  }
  for (const child of part.parts ?? []) {
    const text = collectBodyText(child, mimeType);
    if (text) return text;
  }
  return null;
}

function sentAtFromMessage(message: GmailMessage, headers: ReadonlyMap<string, string>): string | null {
  if (message.internalDate) return new Date(Number(message.internalDate)).toISOString();
  const date = header(headers, "date");
  if (!date) return null;
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function toNormalizedEmail(message: GmailMessage, ownerEmail: string | null): NormalizedEmail | null {
  if (!message.id || !message.payload) return null;
  const headers = headerMap(message.payload.headers);
  const from = splitAddressList(header(headers, "from"))[0];
  if (!from) return null;
  const providerMessageId = header(headers, "message-id") ?? `gmail:${message.id}`;
  const bodyText = collectBodyText(message.payload, "text/plain");
  const bodyHtml = collectBodyText(message.payload, "text/html");
  const labels = new Set(message.labelIds ?? []);
  if (labels.has("DRAFT") || labels.has("SPAM") || labels.has("TRASH")) return null;

  return {
    providerMessageId,
    providerFileId: message.id,
    threadId: message.threadId ?? null,
    subject: header(headers, "subject"),
    sentAt: sentAtFromMessage(message, headers),
    from,
    to: splitAddressList(header(headers, "to")),
    cc: splitAddressList(header(headers, "cc")),
    bcc: splitAddressList(header(headers, "bcc")),
    headers,
    bodyHtml,
    bodyText: bodyText ?? message.snippet ?? null,
    providerUrl: `https://mail.google.com/mail/u/0/#inbox/${message.id}`,
    ownerEmail,
    folder: labels.has("SENT") ? "sent" : "inbox",
  };
}

async function listMessageRefs(
  accessToken: string,
  params: Record<string, string>,
  maxMessages: number,
): Promise<GmailMessageRef[]> {
  const refs: GmailMessageRef[] = [];
  let pageToken: string | undefined;
  do {
    const result = (await gmailRequest("/users/me/messages", accessToken, {
      params: { ...params, pageToken: pageToken ?? "", maxResults: String(Math.min(100, maxMessages - refs.length)) },
    })) as { messages?: GmailMessageRef[]; nextPageToken?: string };
    refs.push(...(result.messages ?? []));
    pageToken = result.nextPageToken;
  } while (pageToken && refs.length < maxMessages);
  return refs.slice(0, maxMessages);
}

async function getMessage(accessToken: string, id: string): Promise<GmailMessage> {
  return (await gmailRequest(`/users/me/messages/${id}`, accessToken, {
    params: { format: "full" },
  })) as GmailMessage;
}

async function getNormalizedMessages(
  accessToken: string,
  refs: GmailMessageRef[],
  ownerEmail: string | null,
  logger: Logger,
): Promise<NormalizedEmail[]> {
  const messages: NormalizedEmail[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (seen.has(ref.id)) continue;
    seen.add(ref.id);
    try {
      const normalized = toNormalizedEmail(await getMessage(accessToken, ref.id), ownerEmail);
      if (normalized) messages.push(normalized);
    } catch (err) {
      logger.warn({ err, messageId: ref.id }, "Failed to fetch Gmail message");
    }
  }
  return messages;
}

async function loadRecentSentMessages(
  accessToken: string,
  ownerEmail: string | null,
  scopeConfig: Record<string, unknown>,
  logger: Logger,
): Promise<NormalizedEmail[]> {
  const days = parsePositiveInt(scopeConfig.reciprocityDays, DEFAULT_RECIPROCITY_DAYS, 3650);
  const maxMessages = parsePositiveInt(scopeConfig.maxReciprocitySent, DEFAULT_MAX_RECIPROCITY_SENT, 2000);
  const refs = await listMessageRefs(accessToken, { q: `in:sent newer_than:${days}d` }, maxMessages);
  return getNormalizedMessages(accessToken, refs, ownerEmail, logger);
}

async function* emitFilteredEmails(
  connectorConfigId: string,
  emails: NormalizedEmail[],
  recentSent: NormalizedEmail[],
  onEmailSuppressed: ((record: SuppressedEmailRecord) => Promise<void>) | undefined,
): AsyncGenerator<ReturnType<typeof emailToSyncedItem>> {
  const reciprocity = updateReciprocitySet([...recentSent, ...emails], emails[0]?.ownerEmail ?? null);
  for (const email of emails) {
    const decision = shouldSuppressEmail(email, reciprocity);
    if (decision.suppressed) {
      await onEmailSuppressed?.({
        providerFileId: email.providerFileId,
        providerMessageId: email.providerMessageId,
        threadId: email.threadId,
        reason: decision.reason,
      });
      continue;
    }
    yield emailToSyncedItem(connectorConfigId, email, decision.gate);
  }
}

async function* syncFullMailbox(
  connectorConfigId: string,
  accessToken: string,
  scopeConfig: Record<string, unknown>,
  ownerEmail: string | null,
  logger: Logger,
  onEmailSuppressed: ((record: SuppressedEmailRecord) => Promise<void>) | undefined,
) {
  const initialDays = parsePositiveInt(scopeConfig.initialDays, DEFAULT_INITIAL_DAYS, 3650);
  const maxMessages = parsePositiveInt(scopeConfig.maxMessages, DEFAULT_MAX_MESSAGES, 5000);
  const query =
    typeof scopeConfig.query === "string" && scopeConfig.query.trim()
      ? scopeConfig.query.trim()
      : `newer_than:${initialDays}d (in:inbox OR in:sent)`;
  const refs = await listMessageRefs(accessToken, { q: query }, maxMessages);
  const emails = await getNormalizedMessages(accessToken, refs, ownerEmail, logger);
  const recentSent = await loadRecentSentMessages(accessToken, ownerEmail, scopeConfig, logger);
  yield* emitFilteredEmails(connectorConfigId, emails, recentSent, onEmailSuppressed);
}

async function listHistoryMessageRefs(accessToken: string, historyId: string): Promise<GmailMessageRef[]> {
  const refs: GmailMessageRef[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    const result = (await gmailRequest("/users/me/history", accessToken, {
      params: {
        startHistoryId: historyId,
        historyTypes: "messageAdded",
        pageToken: pageToken ?? "",
      },
    })) as { history?: GmailHistoryRecord[]; nextPageToken?: string };
    for (const history of result.history ?? []) {
      for (const added of history.messagesAdded ?? []) {
        if (!added.message?.id || seen.has(added.message.id)) continue;
        seen.add(added.message.id);
        refs.push(added.message);
      }
    }
    pageToken = result.nextPageToken;
  } while (pageToken);
  return refs;
}

async function* syncIncrementalMailbox(
  connectorConfigId: string,
  accessToken: string,
  cursor: GmailCursor,
  scopeConfig: Record<string, unknown>,
  ownerEmail: string | null,
  logger: Logger,
  onEmailSuppressed: ((record: SuppressedEmailRecord) => Promise<void>) | undefined,
) {
  let refs: GmailMessageRef[];
  try {
    refs = await listHistoryMessageRefs(accessToken, cursor.historyId);
  } catch (err) {
    logger.warn({ err }, "Gmail history cursor expired; falling back to bounded full sync");
    yield* syncFullMailbox(connectorConfigId, accessToken, scopeConfig, ownerEmail, logger, onEmailSuppressed);
    return;
  }
  const emails = await getNormalizedMessages(accessToken, refs, ownerEmail, logger);
  const recentSent = await loadRecentSentMessages(accessToken, ownerEmail, scopeConfig, logger);
  yield* emitFilteredEmails(connectorConfigId, emails, recentSent, onEmailSuppressed);
}

export function createGmailConnector(): Connector {
  return {
    type: "gmail",
    perUserAuth: true,
    requiresOAuthClientSetup: true,
    emitsCorrespondentFacts: true,

    async validateCredentials(credentials) {
      assertOAuth(credentials);
      const valid = await ensureValidToken(credentials);
      await gmailRequest("/users/me/profile", valid.access_token);
    },

    async *sync({
      connectorConfigId = "gmail",
      credentials,
      scopeConfig,
      cursor,
      logger,
      ownerEmail,
      onEmailSuppressed,
    }) {
      assertOAuth(credentials);
      const valid = await ensureValidToken(credentials);
      const parsedCursor = parseCursor(cursor);
      if (parsedCursor) {
        yield* syncIncrementalMailbox(
          connectorConfigId,
          valid.access_token,
          parsedCursor,
          scopeConfig,
          ownerEmail ?? null,
          logger,
          onEmailSuppressed,
        );
      } else {
        yield* syncFullMailbox(
          connectorConfigId,
          valid.access_token,
          scopeConfig,
          ownerEmail ?? null,
          logger,
          onEmailSuppressed,
        );
      }
    },

    async getCursor({ credentials }) {
      assertOAuth(credentials);
      const valid = await ensureValidToken(credentials);
      const profile = (await gmailRequest("/users/me/profile", valid.access_token)) as { historyId?: string };
      return profile.historyId ? JSON.stringify({ historyId: profile.historyId } satisfies GmailCursor) : null;
    },

    async refreshTokens(credentials) {
      const valid = await ensureValidToken(credentials);
      return valid.access_token !== credentials.access_token ? valid : null;
    },
  };
}
