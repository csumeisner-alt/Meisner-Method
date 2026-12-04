import { createHmac, timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { performance } from "node:perf_hooks";

export const PIN_WINDOW_MS = 15 * 60_000;
export const NETWORK_FAILURE_LIMIT = 5;
export const GLOBAL_FAILURE_LIMIT = 100;
export type PinDecision = { status: "allowed" | "invalid" | "limited"; retryAfterSeconds?: number };
type Bucket = { failures: number; windowStartedAt: number; lockedUntil: number };
type Queryable = { query: (sql: string, values?: any[]) => Promise<{ rows: any[] }> };
type PoolLike = { connect: () => Promise<Queryable & { release: () => void }> };
export type PinAuthorizationTimings = {
  connectionMs?: number;
  transactionMs?: number;
  advisoryLockMs?: number;
  readBucketsMs?: number;
  writeBucketsMs?: number;
  cleanupMs?: number;
  commitMs?: number;
  totalMs: number;
};
export type PinAuthorizationTimingObserver = (timings: PinAuthorizationTimings) => void;

export function pinMatches(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== "string" || !/^\d{4}$/.test(candidate)) return false;
  return timingSafeEqual(Buffer.from(candidate), Buffer.from(expected));
}

function canonicalAddress(raw: string): string {
  const value = raw.startsWith("::ffff:") && isIP(raw.slice(7)) === 4 ? raw.slice(7) : raw;
  if (!isIP(value)) throw new Error("Invalid network address");
  return isIP(value) === 6 ? new URL(`http://[${value}]/`).hostname.slice(1, -1) : value;
}

function networkIdentity(address: string): string {
  const value = canonicalAddress(address);
  if (isIP(value) === 4) return value;
  // Group IPv6 privacy addresses in the same /64. URL canonicalizes spellings.
  const [left, right] = value.split("::");
  const head = left ? left.split(":") : [];
  const tail = right ? right.split(":") : [];
  const words = right !== undefined
    ? [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail]
    : head;
  return `${words.slice(0, 4).map((word) => Number.parseInt(word, 16).toString(16)).join(":")}::/64`;
}

export function resolvePinNetwork(
  req: { socket: { remoteAddress?: string }; get: (name: string) => string | undefined },
  trustedProxyCidrs = process.env.AFTERBURNER_TRUSTED_PROXY_CIDRS ?? "",
): string {
  const trusted = new BlockList();
  for (const entry of trustedProxyCidrs.split(",").map((part) => part.trim()).filter(Boolean)) {
    const [raw, bits] = entry.split("/");
    const address = canonicalAddress(raw!);
    const family = isIP(address) === 4 ? "ipv4" : "ipv6";
    if (bits === undefined) trusted.addAddress(address, family);
    else {
      if (!/^\d+$/.test(bits) || Number(bits) > (family === "ipv4" ? 32 : 128)) {
        throw new Error("Invalid trusted proxy range");
      }
      trusted.addSubnet(address, Number(bits), family);
    }
  }
  const peer = canonicalAddress(req.socket.remoteAddress ?? "");
  let address = peer;
  // Right-to-left: never trust the arbitrary leftmost X-Forwarded-For value.
  const forwarded = req.get("x-forwarded-for");
  const chain = forwarded ? forwarded.split(",").map((part) => part.trim()) : [];
  if (chain.length > 20) throw new Error("Invalid proxy chain");
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    if (!trusted.check(address, isIP(address) === 4 ? "ipv4" : "ipv6")) break;
    address = canonicalAddress(chain[index]!);
  }
  return networkIdentity(address);
}

export function advancePinBuckets(
  buckets: Bucket[],
  now: number,
  correct: () => boolean,
): { decision: PinDecision; buckets: Bucket[] } {
  const current = buckets.map((bucket) => now - bucket.windowStartedAt >= PIN_WINDOW_MS
    && bucket.lockedUntil <= now
    ? { failures: 0, windowStartedAt: now, lockedUntil: 0 }
    : { ...bucket });
  const lockedUntil = Math.max(...current.map((bucket) => bucket.lockedUntil));
  if (lockedUntil > now) {
    return { decision: { status: "limited", retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000) }, buckets: current };
  }
  if (correct()) return { decision: { status: "allowed" }, buckets: current };
  for (let index = 0; index < current.length; index += 1) {
    const bucket = current[index]!;
    bucket.failures += 1;
    if (bucket.failures >= (index === 0 ? GLOBAL_FAILURE_LIMIT : NETWORK_FAILURE_LIMIT)) {
      bucket.lockedUntil = now + PIN_WINDOW_MS;
    }
  }
  return { decision: { status: "invalid" }, buckets: current };
}

export function createAfterburnerPinAuthorizer(
  pool: PoolLike,
  getSecret: () => string | undefined = () => process.env.SESSION_SECRET,
) {
  return async (
    network: string,
    correct: () => boolean,
    onTiming?: PinAuthorizationTimingObserver,
  ): Promise<PinDecision> => {
    const totalStartedAt = performance.now();
    const timings: PinAuthorizationTimings = { totalMs: 0 };
    const secret = getSecret();
    if (!secret || secret.length < 16) throw new Error("PIN protection secret is unavailable");
    const digest = createHmac("sha256", secret).update(`afterburner-pin:${network}`).digest("hex");
    const keys = ["global:V5", `network:${digest}`];
    const connectionStartedAt = performance.now();
    const client = await pool.connect();
    timings.connectionMs = performance.now() - connectionStartedAt;
    try {
      let stageStartedAt = performance.now();
      await client.query("BEGIN");
      timings.transactionMs = performance.now() - stageStartedAt;
      await client.query("SET LOCAL lock_timeout = '3s'");
      await client.query("SET LOCAL statement_timeout = '5s'");
      // One shared transaction lock serializes decisions across all API instances.
      // This prevents concurrent requests from all observing an available attempt.
      stageStartedAt = performance.now();
      await client.query("SELECT pg_advisory_xact_lock(470051, 1)");
      timings.advisoryLockMs = performance.now() - stageStartedAt;
      stageStartedAt = performance.now();
      const { rows: clock } = await client.query("SELECT clock_timestamp() AS now");
      const now = new Date(clock[0].now).getTime();
      const { rows } = await client.query(
        "SELECT bucket_key, failures, window_started_at, locked_until FROM afterburner_pin_rate_limits WHERE bucket_key = ANY($1::text[]) FOR UPDATE",
        [keys],
      );
      timings.readBucketsMs = performance.now() - stageStartedAt;
      const buckets = keys.map((key) => {
        const row = rows.find((entry) => entry.bucket_key === key);
        return row ? {
          failures: Number(row.failures),
          windowStartedAt: new Date(row.window_started_at).getTime(),
          lockedUntil: row.locked_until ? new Date(row.locked_until).getTime() : 0,
        } : { failures: 0, windowStartedAt: now, lockedUntil: 0 };
      });
      const outcome = advancePinBuckets(buckets, now, correct);
      if (outcome.decision.status === "invalid") {
        stageStartedAt = performance.now();
        for (let index = 0; index < keys.length; index += 1) {
          const bucket = outcome.buckets[index]!;
          await client.query(
            `INSERT INTO afterburner_pin_rate_limits (bucket_key, failures, window_started_at, locked_until)
             VALUES ($1, $2, $3, $4) ON CONFLICT (bucket_key) DO UPDATE
             SET failures = EXCLUDED.failures, window_started_at = EXCLUDED.window_started_at,
                 locked_until = EXCLUDED.locked_until`,
            [keys[index], bucket.failures, new Date(bucket.windowStartedAt), bucket.lockedUntil ? new Date(bucket.lockedUntil) : null],
          );
        }
        timings.writeBucketsMs = performance.now() - stageStartedAt;
        // Bounded retention, not authentication state eviction: only expired buckets.
        stageStartedAt = performance.now();
        await client.query(
          `DELETE FROM afterburner_pin_rate_limits WHERE bucket_key <> ALL($1::text[])
           AND window_started_at < $2 AND (locked_until IS NULL OR locked_until <= $3)`,
          [keys, new Date(now - PIN_WINDOW_MS * 2), new Date(now)],
        );
        timings.cleanupMs = performance.now() - stageStartedAt;
      }
      stageStartedAt = performance.now();
      await client.query("COMMIT");
      timings.commitMs = performance.now() - stageStartedAt;
      return outcome.decision;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      timings.totalMs = performance.now() - totalStartedAt;
      client.release();
      onTiming?.(timings);
    }
  };
}
