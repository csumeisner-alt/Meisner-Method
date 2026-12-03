import {
  classifyAfterburnerPushReceipt,
  classifyAfterburnerPushTicket,
  PostgresAfterburnerOutboxRepository,
  runAfterburnerNotificationDeliveryCycle,
  type AfterburnerNotificationDelivery,
  type AfterburnerPushOutcome,
  type AfterburnerReceiptOutcome,
} from "./afterburnerNotificationStore.ts";
import { sendExpoPushReceiptRequest, sendExpoPushRequest } from "./expoPushRequest.ts";

async function sendPush(delivery: AfterburnerNotificationDelivery): Promise<AfterburnerPushOutcome> {
  const response = await sendExpoPushRequest({
    to: delivery.pushToken,
    title: delivery.title,
    body: delivery.body,
    sound: "default",
    priority: "high",
    channelId: "afterburner-alerts",
    collapseId: delivery.notificationId,
    data: {
      type: "afterburner-1",
      notificationId: delivery.notificationId,
      eventType: delivery.eventType,
    },
  });
  const body = await response.json().catch(() => null);
  return classifyAfterburnerPushTicket(response.ok, body, response.status);
}

async function checkReceipt(ticketId: string): Promise<AfterburnerReceiptOutcome> {
  const response = await sendExpoPushReceiptRequest([ticketId]);
  if (!response.ok) return { kind: "pending" };
  const body = await response.json().catch(() => null) as any;
  return classifyAfterburnerPushReceipt(body?.data?.[ticketId]);
}

/**
 * Drain the shared outbox. The worker and the independent liveness monitor can
 * safely call this concurrently because the repository uses atomic claims.
 */
export function deliverAfterburnerNotifications(db: ConstructorParameters<typeof PostgresAfterburnerOutboxRepository>[0]) {
  return runAfterburnerNotificationDeliveryCycle(
    new PostgresAfterburnerOutboxRepository(db),
    sendPush,
    checkReceipt,
  );
}
