import "server-only";
import { ProviderError, type SendContext, type SendResult, type SmsMessage, type SmsProvider } from "../types";
import { httpError, providerFetch, safeDetail } from "./http";

/**
 * Infobip SMS API v3 (POST /sms/3/messages, GET /sms/3/logs).
 * Docs: https://www.infobip.com/docs/api/channels/sms
 *
 * Duplicate protection: Infobip has no idempotency key for SMS. We set our own messageId
 * (= outbox row id). Before a *retry* we look the id up in the message logs (kept 48 h);
 * if Infobip already accepted it, the row is marked sent without sending again.
 */
export interface InfobipConfig {
  baseUrl: string; // https://xxxxx.api.infobip.com (account-specific)
  apiKey: string;
  sender: string; // alphanumeric sender (max 11 chars) or number registered with Infobip
}

const REJECTED_GROUPS = new Set(["REJECTED", "UNDELIVERABLE", "EXPIRED"]);

interface StatusObj { groupName?: string; name?: string }

export class InfobipSmsProvider implements SmsProvider {
  readonly name = "infobip";
  constructor(private readonly cfg: InfobipConfig) {}

  private headers() {
    return { Authorization: `App ${this.cfg.apiKey}`, "Content-Type": "application/json", Accept: "application/json" };
  }

  private url(path: string) {
    return `${this.cfg.baseUrl.replace(/\/+$/, "")}${path}`;
  }

  /** Was a message with this id already accepted (previous attempt whose result we lost)? */
  async findAccepted(messageId: string): Promise<string | null> {
    const res = await providerFetch(this.name, this.url(`/sms/3/logs?messageId=${encodeURIComponent(messageId)}`), { headers: this.headers() });
    if (!res.ok) throw httpError(this.name, res);
    const body = (await res.json()) as { results?: { messageId?: string; status?: StatusObj }[] };
    const hit = body.results?.find((r) => r.messageId === messageId);
    if (!hit) return null;
    if (hit.status?.groupName && REJECTED_GROUPS.has(hit.status.groupName)) return null;
    return hit.messageId ?? messageId;
  }

  async send(message: SmsMessage, ctx: SendContext): Promise<SendResult> {
    const messageId = ctx.idempotencyKey;
    if (ctx.attempt > 1) {
      try {
        const existing = await this.findAccepted(messageId);
        if (existing) return { providerMessageId: existing, alreadyAccepted: true };
      } catch {
        // lookup unavailable: fall through and send (a duplicate is possible – documented)
      }
    }

    const to = message.to.replace(/^\+/, "");
    if (!/^\d{8,15}$/.test(to)) throw new ProviderError("infobip: neveljavna telefonska številka", false);

    const res = await providerFetch(this.name, this.url("/sms/3/messages"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        messages: [{ sender: this.cfg.sender, destinations: [{ to, messageId }], content: { text: message.text } }],
      }),
    });
    if (!res.ok) throw httpError(this.name, res, await safeDetail(res));

    const body = (await res.json()) as { messages?: { messageId?: string; status?: StatusObj }[] };
    const msg = body.messages?.[0];
    if (!msg) throw new ProviderError("infobip: prazen odgovor (izid neznan)", true);
    if (msg.status?.groupName && REJECTED_GROUPS.has(msg.status.groupName)) {
      throw new ProviderError(`infobip: sporočilo zavrnjeno (${(msg.status.name ?? msg.status.groupName).slice(0, 60)})`, false);
    }
    return { providerMessageId: msg.messageId ?? messageId };
  }
}
