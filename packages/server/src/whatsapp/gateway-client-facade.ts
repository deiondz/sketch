import type { ZodType } from "zod";
import type { Logger } from "../logger";
import {
  type WhatsAppFacadeHealth,
  type WhatsAppHistorySyncRequest,
  type WhatsAppMediaDownloadRef,
  type WhatsAppPairingEvent,
  type WhatsAppPairingStatus,
  type WhatsAppQuotedRef,
  type WhatsAppReactionResult,
  type WhatsAppSendContent,
  type WhatsAppSocketFacade,
  whatsAppFacadeHealthSchema,
  whatsAppGroupMetadataResponseSchema,
  whatsAppGroupSyncSummarySchema,
  whatsAppHistorySyncResponseSchema,
  whatsAppMediaDownloadResponseSchema,
  whatsAppOkResponseSchema,
  whatsAppPairingEventSchema,
  whatsAppPairingStatusSchema,
  whatsAppReactionResponseSchema,
  whatsAppResolveLidResponseSchema,
  whatsAppSendResponseSchema,
} from "./facade-contract";

export const WHATSAPP_GATEWAY_SEND_TIMEOUT_MS = 60_000;
export const WHATSAPP_GATEWAY_QUERY_TIMEOUT_MS = 30_000;
export const WHATSAPP_GATEWAY_HEALTH_TIMEOUT_MS = 5_000;

/**
 * The gateway answered with a non-2xx status.
 *
 * Distinct from a transport failure because it proves the child is alive — callers that only want
 * to act when the gateway is truly gone can tell the two apart.
 */
export class WhatsAppGatewayResponseError extends Error {
  constructor(readonly status: number) {
    super(`WhatsApp gateway request failed: ${status}`);
    this.name = "WhatsAppGatewayResponseError";
  }
}

interface GatewayClientFacadeOptions {
  baseUrl: string;
  token: string;
  logger: Logger;
  fetch?: typeof fetch;
  beforePairingStart?: () => Promise<void>;
  pairingStatus?: () => Promise<WhatsAppPairingStatus>;
  /**
   * Parent-side unpair used when the gateway child cannot be reached.
   *
   * Disconnect is the recovery path an admin reaches for precisely when the connection is
   * unhealthy, so it must not depend on a live child. Quarantine deliberately suppresses child
   * respawn, which would otherwise leave the button dead for exactly the tenants who need it.
   */
  logoutFallback?: () => Promise<void>;
  queryTimeoutMs?: number;
}

function usableRef(ref: WhatsAppQuotedRef | undefined): ref is WhatsAppQuotedRef {
  if (!ref) return false;
  return ref.kind === "eventKey"
    ? ref.value.trim().length > 0
    : ref.value.trim().length > 0 && ref.providerConversationId.trim().length > 0;
}

function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

export class GatewayClientFacade implements WhatsAppSocketFacade {
  private readonly fetchImpl: typeof fetch;
  private readonly queryTimeoutMs: number;
  private pairingAbortController: AbortController | null = null;
  private readonly cancelledPairingControllers = new WeakSet<AbortController>();

  readonly pairing = {
    startQr: async (onEvent: (event: WhatsAppPairingEvent) => Promise<void>): Promise<void> => {
      await this.options.beforePairingStart?.();
      const controller = new AbortController();
      this.pairingAbortController?.abort();
      this.pairingAbortController = controller;
      try {
        const response = await this.requestRaw(
          "/pairing-sessions",
          { method: "POST", signal: controller.signal },
          this.queryTimeoutMs,
          controller,
        );
        if (!response.body) throw new Error("WhatsApp gateway pairing response had no body");
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let pending = "";
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          pending += next.value;
          const frames = pending.split("\n\n");
          pending = frames.pop() ?? "";
          for (const frame of frames) {
            const data = frame
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice("data:".length).trimStart())
              .join("\n");
            if (!data) continue;
            await onEvent(whatsAppPairingEventSchema.parse(JSON.parse(data)));
          }
        }
      } catch (error) {
        if (!this.cancelledPairingControllers.has(controller) || !isAbortError(error)) throw error;
      } finally {
        this.cancelledPairingControllers.delete(controller);
        if (this.pairingAbortController === controller) this.pairingAbortController = null;
      }
    },
    status: () =>
      this.options.pairingStatus?.() ?? this.request("/pairing-sessions/current", {}, whatsAppPairingStatusSchema),
    cancel: async (): Promise<void> => {
      const controller = this.pairingAbortController;
      if (controller) {
        this.cancelledPairingControllers.add(controller);
        controller.abort();
      }
      await this.request("/pairing-sessions/current", { method: "DELETE" }, whatsAppOkResponseSchema);
    },
    logout: async (): Promise<void> => {
      try {
        await this.request("/authentication", { method: "DELETE" }, whatsAppOkResponseSchema);
        return;
      } catch (error) {
        /**
         * The fallback exists for a gateway that is *gone*. A child that answered — even with a
         * 500 — is still running and still holds the credentials in memory, so unpairing from the
         * parent would be silently undone the next time it persists them, leaving an admin who
         * clicked Disconnect still connected. Surface that instead of papering over it.
         */
        if (!this.options.logoutFallback || error instanceof WhatsAppGatewayResponseError) throw error;
        this.options.logger.warn({ error }, "WhatsApp gateway unreachable for logout — unpairing from the parent");
      }
      await this.options.logoutFallback();
    },
  };

  constructor(private readonly options: GatewayClientFacadeOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.queryTimeoutMs = options.queryTimeoutMs ?? WHATSAPP_GATEWAY_QUERY_TIMEOUT_MS;
  }

  get gatewayToken(): string {
    return this.options.token;
  }

  async send(
    target: string,
    content: WhatsAppSendContent,
    opts: { quotedRef?: WhatsAppQuotedRef; idempotencyKey: string },
  ) {
    const response = await this.request(
      "/messages",
      {
        method: "POST",
        body: JSON.stringify({
          target,
          content,
          opts: { ...opts, quotedRef: usableRef(opts.quotedRef) ? opts.quotedRef : undefined },
        }),
      },
      whatsAppSendResponseSchema,
      WHATSAPP_GATEWAY_SEND_TIMEOUT_MS,
    );
    return response.result;
  }

  async sendComposing(target: string, on: boolean): Promise<void> {
    await this.request("/presence", { method: "PUT", body: JSON.stringify({ target, on }) }, whatsAppOkResponseSchema);
  }

  async react(target: string, quotedRef: WhatsAppQuotedRef, emoji: string): Promise<WhatsAppReactionResult> {
    if (!usableRef(quotedRef)) {
      this.options.logger.warn({ target }, "Skipped WhatsApp reaction for an empty message reference");
      return { error: "unknown-message" };
    }
    const response = await this.request(
      "/reactions",
      { method: "POST", body: JSON.stringify({ target, quotedRef, emoji }) },
      whatsAppReactionResponseSchema,
    );
    return response.result;
  }

  async downloadMedia(ref: WhatsAppMediaDownloadRef) {
    if (!usableRef(ref.messageRef)) {
      this.options.logger.warn("Skipped WhatsApp media download for an empty message reference");
      return null;
    }
    const response = await this.request(
      "/media-downloads",
      { method: "POST", body: JSON.stringify(ref) },
      whatsAppMediaDownloadResponseSchema,
    );
    return response.result;
  }

  async groupMetadata(jid: string, opts: { refresh: boolean }) {
    const response = await this.request(
      "/group-metadata-queries",
      { method: "POST", body: JSON.stringify({ jid, opts }) },
      whatsAppGroupMetadataResponseSchema,
    );
    return response.result;
  }

  syncAllGroups(opts: { force: boolean }) {
    return this.request("/group-syncs", { method: "POST", body: JSON.stringify(opts) }, whatsAppGroupSyncSummarySchema);
  }

  async resolveLid(jid: string): Promise<string | null> {
    const response = await this.request(
      "/lid-resolutions",
      { method: "POST", body: JSON.stringify({ jid }) },
      whatsAppResolveLidResponseSchema,
    );
    return response.phoneJid;
  }

  async fetchMessageHistory(request: WhatsAppHistorySyncRequest): Promise<string> {
    const response = await this.request(
      "/history-sync-requests",
      { method: "POST", body: JSON.stringify(request) },
      whatsAppHistorySyncResponseSchema,
    );
    return response.requestSessionId;
  }

  async shutdown(timeoutMs = WHATSAPP_GATEWAY_QUERY_TIMEOUT_MS): Promise<void> {
    await this.request("/process", { method: "DELETE" }, whatsAppOkResponseSchema, timeoutMs);
  }

  health(): Promise<WhatsAppFacadeHealth> {
    return this.request("/health", {}, whatsAppFacadeHealthSchema, WHATSAPP_GATEWAY_HEALTH_TIMEOUT_MS);
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    schema: ZodType<T>,
    timeoutMs = this.queryTimeoutMs,
  ): Promise<T> {
    const response = await this.requestRaw(path, init, timeoutMs);
    const body = await response.json();
    return schema.parse(body);
  }

  private async requestRaw(
    path: string,
    init: RequestInit,
    timeoutMs: number,
    connectionController?: AbortController,
  ): Promise<Response> {
    const timeout = connectionController
      ? setTimeout(() => connectionController.abort(new Error("WhatsApp gateway connection timed out")), timeoutMs)
      : null;
    timeout?.unref?.();
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.options.baseUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
        signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new WhatsAppGatewayResponseError(response.status);
    }
    return response;
  }
}
