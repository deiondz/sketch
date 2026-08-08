import type { Kysely } from "kysely";
import { createConnectorRepository } from "../db/repositories/connectors";
import type { createUserRepository } from "../db/repositories/users";
import type { DB } from "../db/schema";
import type { Logger } from "../logger";

type UserRepository = ReturnType<typeof createUserRepository>;

export interface SlackAclEventService {
  handleMemberLeftChannel: (event: { channelId: string; slackUserId: string }) => Promise<void>;
}

export function createSlackAclEventService(deps: {
  db: Kysely<DB>;
  users: UserRepository;
  logger: Pick<Logger, "info">;
  enabled: boolean;
}): SlackAclEventService {
  return {
    async handleMemberLeftChannel({ channelId, slackUserId }) {
      if (!deps.enabled) return;
      const scope = await createConnectorRepository(deps.db).findAccessScopeByProvider(
        "slack",
        "slack_channel",
        channelId,
      );
      if (!scope) return;

      const user = await deps.users.findBySlackId(slackUserId);
      const emails = user ? await deps.users.getAllEmailsForUser(user.id) : [];
      const deleted = await deps.db
        .transaction()
        .execute(async (trx) =>
          createConnectorRepository(trx).deleteAccessScopeMembers(scope.id, [
            { type: "slack_user", value: slackUserId },
            ...emails,
          ]),
        );
      deps.logger.info({ channelId, slackUserId, deleted }, "Revoked Slack channel ACL membership");
    },
  };
}
