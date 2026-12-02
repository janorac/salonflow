import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deliveryStatusFor, verifySvixSignature } from "@/lib/notifications/webhooks/svix";

const key = Buffer.from("test-secret-key-32-bytes-long!!!");
const secret = `whsec_${key.toString("base64")}`;
const sign = (id: string, ts: number, body: string, k = key) => createHmac("sha256", k).update(`${id}.${ts}.${body}`).digest("base64");
const now = 1_800_000_000;
const body = JSON.stringify({ type: "email.delivered", data: { email_id: "e1" } });

describe("Svix signature (Resend webhooks)", () => {
  it("accepts a valid signature, also among several (secret rotation)", () => {
    const sig = sign("msg_1", now, body);
    expect(verifySvixSignature(secret, { id: "msg_1", timestamp: String(now), signature: `v1,${sig}` }, body, now)).toBe(true);
    expect(verifySvixSignature(secret, { id: "msg_1", timestamp: String(now), signature: `v1,AAAA v1,${sig}` }, body, now)).toBe(true);
  });
  it("rejects tampered body, wrong id, wrong secret, missing headers, unknown version", () => {
    const sig = sign("msg_1", now, body);
    const h = { id: "msg_1", timestamp: String(now), signature: `v1,${sig}` };
    expect(verifySvixSignature(secret, h, body.replace("e1", "e2"), now)).toBe(false);
    expect(verifySvixSignature(secret, { ...h, id: "msg_2" }, body, now)).toBe(false);
    expect(verifySvixSignature(`whsec_${Buffer.from("other").toString("base64")}`, h, body, now)).toBe(false);
    expect(verifySvixSignature(secret, { ...h, signature: null }, body, now)).toBe(false);
    expect(verifySvixSignature(secret, { ...h, signature: `v2,${sig}` }, body, now)).toBe(false);
    expect(verifySvixSignature("", h, body, now)).toBe(false);
  });
  it("rejects replays outside the 5-minute window", () => {
    const old = now - 301;
    expect(verifySvixSignature(secret, { id: "m", timestamp: String(old), signature: `v1,${sign("m", old, body)}` }, body, now)).toBe(false);
    const ok = now - 299;
    expect(verifySvixSignature(secret, { id: "m", timestamp: String(ok), signature: `v1,${sign("m", ok, body)}` }, body, now)).toBe(true);
    expect(verifySvixSignature(secret, { id: "m", timestamp: "abc", signature: `v1,${sign("m", now, body)}` }, body, now)).toBe(false);
  });
  it("maps event types to delivery states; ignores non-delivery events", () => {
    expect(deliveryStatusFor("email.delivered")).toBe("delivered");
    expect(deliveryStatusFor("email.delivery_delayed")).toBe("delayed");
    expect(deliveryStatusFor("email.bounced")).toBe("bounced");
    expect(deliveryStatusFor("email.complained")).toBe("complained");
    expect(deliveryStatusFor("email.failed")).toBe("failed");
    expect(deliveryStatusFor("email.sent")).toBeNull();
    expect(deliveryStatusFor("email.opened")).toBeNull();
    expect(deliveryStatusFor(undefined)).toBeNull();
  });
});
