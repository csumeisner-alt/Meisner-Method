import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { fetchYahooChartPrice } from "../lib/marketPrice.ts";

const SYMBOLS = ["VOO", "SPXL"] as const;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60_000;
const MAX_TRACKED_CLIENTS = 2_000;

type FailedAttempt = { count: number; lockedUntil: number; expiresAt: number };

function safePinEqual(candidate: string, expected: string) {
  const candidateBytes = Buffer.from(candidate, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return candidateBytes.length === expectedBytes.length
    && timingSafeEqual(candidateBytes, expectedBytes);
}

export function createOperationFastAndFuriousRouter(
  fetchPrice: (symbol: string) => Promise<number | null> = fetchYahooChartPrice,
  getExpectedPin: () => string | undefined = () => process.env.OPERATION_FAST_AND_FURIOUS_PIN,
  now: () => number = Date.now,
) {
  const router = Router();
  const failedAttempts = new Map<string, FailedAttempt>();

  router.post("/operation-fast-and-furious/dashboard", async (req: any, res: any): Promise<void> => {
    res.set("Cache-Control", "no-store");
    const clientKey = req.get("x-operation-client-id");
    if (
      typeof clientKey !== "string"
      || clientKey.length < 12
      || clientKey.length > 128
      || !/^[A-Za-z0-9._-]+$/.test(clientKey)
    ) {
      res.status(400).json({ error: "INVALID_CLIENT_ID", message: "The anonymous client ID is invalid." });
      return;
    }
    const currentTime = now();
    for (const [key, attempt] of failedAttempts) {
      if (attempt.expiresAt <= currentTime) failedAttempts.delete(key);
    }
    const currentAttempt = failedAttempts.get(clientKey);
    if (currentAttempt && currentAttempt.lockedUntil > currentTime) {
      res.status(429).json({ error: "TOO_MANY_PIN_ATTEMPTS", message: "Too many incorrect PIN attempts. Try again later." });
      return;
    }

    const expectedPin = getExpectedPin();
    if (typeof expectedPin !== "string" || !/^\d{4}$/.test(expectedPin)) {
      res.status(503).json({ error: "PIN_UNAVAILABLE", message: "Operation Fast and Furious access is temporarily unavailable." });
      return;
    }

    const candidate = req.body?.pin;
    if (typeof candidate !== "string" || !/^\d{4}$/.test(candidate) || !safePinEqual(candidate, expectedPin)) {
      const nextCount = (currentAttempt?.count ?? 0) + 1;
      if (failedAttempts.size >= MAX_TRACKED_CLIENTS && !failedAttempts.has(clientKey)) {
        const firstClient = failedAttempts.keys().next().value;
        if (firstClient !== undefined) failedAttempts.delete(firstClient);
      }
      failedAttempts.set(clientKey, {
        count: nextCount,
        lockedUntil: nextCount >= MAX_FAILED_ATTEMPTS ? currentTime + LOCKOUT_MS : 0,
        expiresAt: currentTime + LOCKOUT_MS,
      });
      res.status(401).json({ error: "INVALID_PIN", message: "The access PIN is incorrect." });
      return;
    }
    failedAttempts.delete(clientKey);

    const observedAt = new Date(now()).toISOString();
    const quotes = await Promise.all(SYMBOLS.map(async (symbol) => {
      try {
        const currentPrice = await fetchPrice(symbol);
        return {
          symbol,
          currentPrice: Number.isFinite(currentPrice) && (currentPrice ?? 0) > 0 ? currentPrice : null,
          observedAt: currentPrice != null && Number.isFinite(currentPrice) && currentPrice > 0
            ? observedAt
            : null,
        };
      } catch {
        return { symbol, currentPrice: null, observedAt: null };
      }
    }));
    res.json({ quotes });
  });

  return router;
}
