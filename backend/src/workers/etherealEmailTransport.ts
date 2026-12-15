import type {
  EtherealSenderConfig,
  SendEtherealEmailInput,
} from "../integrations/ethereal/types";
import { createEtherealService } from "../integrations/ethereal/transport";
import { EtherealTransportError } from "../integrations/ethereal/errors";
import type { EmailTransport, SendEmailJobData } from "../queue/types";

/**
 * User-scoped lookup keeps a queued job from sending through another user's sender.
 * The database implementation belongs to Codex's db layer.
 */
export interface DeliverySenderRepository {
  getSenderForDelivery(
    senderId: string,
    userId: string,
  ): Promise<EtherealSenderConfig | null>;
}

type EtherealSenderService = Pick<ReturnType<typeof createEtherealService>, "sendEmail">;

/** Bridges the scheduler's stable job payload to Antigravity's Ethereal adapter. */
export function createEtherealEmailTransport(deps: {
  senders: DeliverySenderRepository;
  ethereal: EtherealSenderService;
}): EmailTransport {
  return {
    async send(message: SendEmailJobData) {
      const sender = await deps.senders.getSenderForDelivery(message.senderId, message.userId);
      if (!sender) {
        throw new EtherealTransportError("Sender account is unavailable.", {
          code: "SENDER_NOT_FOUND",
          permanent: true,
        });
      }

      const input: SendEtherealEmailInput = {
        emailId: message.emailId,
        campaignId: message.campaignId,
        to: message.recipient,
        subject: message.subject,
        body: message.body,
        messageId: message.messageId,
      };
      const result = await deps.ethereal.sendEmail(sender, input);
      return { providerMessageId: result.providerMessageId };
    },
  };
}
