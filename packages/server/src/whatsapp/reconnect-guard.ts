import type { createWhatsAppSessionLeaseRepository } from "../db/repositories/whatsapp-session-lease";
import type { WhatsAppReconnectGuard } from "./bot";

type LeaseRepository = ReturnType<typeof createWhatsAppSessionLeaseRepository>;

/**
 * Backs reconnect quarantine with the shared session-lease row.
 *
 * Deliberately persistent rather than in-memory: a gateway child that crashes respawns with fresh
 * counters and calls `start()` again, so in-memory-only enforcement is bypassed by any restart,
 * and a mode switchover between in-process and gateway would lose the pause entirely.
 */
export function createWhatsAppReconnectGuard(leases: LeaseRepository): WhatsAppReconnectGuard {
  return {
    read: () => leases.readQuarantine(),
    pause: (params) => leases.pauseReconnects(params),
    recordFailure: (params) => leases.recordFailure(params),
    clear: () => leases.clearQuarantine(),
    recordProbe: (at) => leases.recordProbe(at),
  };
}
