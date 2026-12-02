import { describe, expect, it } from "vitest";
import { notificationState, STATE_LABELS } from "@/lib/admin/notifications";

describe("notification state shown to the hairdresser", () => {
  it("distinguishes queued, sent, delivered, failed, cancelled", () => {
    expect(notificationState({ status: "pending", delivery_status: null })).toBe("queued");
    expect(notificationState({ status: "processing", delivery_status: null })).toBe("queued");
    expect(notificationState({ status: "sent", delivery_status: null })).toBe("sent");
    expect(notificationState({ status: "sent", delivery_status: "delayed" })).toBe("sent");
    expect(notificationState({ status: "sent", delivery_status: "delivered" })).toBe("delivered");
    expect(notificationState({ status: "sent", delivery_status: "bounced" })).toBe("failed");
    expect(notificationState({ status: "sent", delivery_status: "complained" })).toBe("failed");
    expect(notificationState({ status: "failed", delivery_status: null })).toBe("failed");
    expect(notificationState({ status: "cancelled", delivery_status: null })).toBe("cancelled");
    expect(STATE_LABELS.delivered).toBe("Dostavljeno");
  });
});
