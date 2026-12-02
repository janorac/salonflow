import "server-only";
import { InfobipSmsProvider } from "./providers/infobip";
import { ResendEmailProvider } from "./providers/resend";
import type { Providers } from "./types";

/**
 * Providers from server-only environment variables. A channel without complete
 * configuration is simply not processed: its messages stay in the outbox (nothing is lost)
 * until the provider is configured.
 */
export function providersFromEnv(env: NodeJS.ProcessEnv = process.env): Providers {
  const providers: Providers = {};
  const smsProvider = (env.NOTIFICATIONS_SMS_PROVIDER ?? "infobip").toLowerCase();
  if (smsProvider === "infobip" && env.INFOBIP_BASE_URL && env.INFOBIP_API_KEY && env.INFOBIP_SENDER) {
    providers.sms = new InfobipSmsProvider({ baseUrl: env.INFOBIP_BASE_URL, apiKey: env.INFOBIP_API_KEY, sender: env.INFOBIP_SENDER });
  }
  const emailProvider = (env.NOTIFICATIONS_EMAIL_PROVIDER ?? "resend").toLowerCase();
  if (emailProvider === "resend" && env.RESEND_API_KEY && env.EMAIL_FROM) {
    providers.email = new ResendEmailProvider({
      apiKey: env.RESEND_API_KEY,
      from: env.EMAIL_FROM,
      replyTo: env.EMAIL_REPLY_TO || undefined,
      baseUrl: env.RESEND_BASE_URL || undefined,
    });
  }
  return providers;
}

export function notificationSettings(env: NodeJS.ProcessEnv = process.env) {
  return {
    siteUrl: env.NEXT_PUBLIC_SITE_URL || undefined,
    smsUnicode: env.SMS_UNICODE === "true",
  };
}

/** Which channels can actually send right now (for the settings page; no secrets exposed). */
export function channelsConfigured(env: NodeJS.ProcessEnv = process.env): { email: boolean; sms: boolean } {
  const p = providersFromEnv(env);
  return { email: Boolean(p.email), sms: Boolean(p.sms) };
}
