import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import express from "express";
import { createOperationFastAndFuriousRouter } from "./operationFastAndFuriousRoutes.ts";

const CLIENT_ID = "test-installation-12345";

async function withApi(
  fetchPrice: (symbol: string) => Promise<number | null>,
  getExpectedPin: () => string | undefined,
  run: (baseUrl: string) => Promise<void>,
  now: () => number = () => Date.parse("2026-12-03T16:00:00.000Z"),
) {
  const app = express();
  app.use(express.json());
  app.use(createOperationFastAndFuriousRouter(fetchPrice, getExpectedPin, now));
  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.close();
    await once(server, "close");
  }
}

test("dashboard requires a configured PIN and never exposes market quotes without it", async () => {
  await withApi(async () => 500, () => undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
      body: JSON.stringify({ pin: "1234" }),
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      error: "PIN_UNAVAILABLE",
      message: "Operation Fast and Furious access is temporarily unavailable.",
    });
  });
});

test("dashboard rejects missing or malformed anonymous client IDs before checking PINs", async () => {
  await withApi(async () => 500, () => "7373", async (baseUrl) => {
    const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": "bad" },
      body: JSON.stringify({ pin: "7373" }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: "INVALID_CLIENT_ID",
      message: "The anonymous client ID is invalid.",
    });
  });
});

test("valid PIN returns only the current VOO and SPXL quotes without login", async () => {
  const fetched: string[] = [];
  await withApi(async (symbol) => {
    fetched.push(symbol);
    return symbol === "VOO" ? 601.23 : 172.45;
  }, () => "7373", async (baseUrl) => {
    const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
      body: JSON.stringify({ pin: "7373" }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      quotes: [
        { symbol: "VOO", currentPrice: 601.23, observedAt: "2026-12-03T16:00:00.000Z" },
        { symbol: "SPXL", currentPrice: 172.45, observedAt: "2026-12-03T16:00:00.000Z" },
      ],
    });
    assert.deepEqual(fetched.sort(), ["SPXL", "VOO"]);
  });
});

test("incorrect PIN is rejected and locks repeated attempts", async () => {
  let currentTime = Date.parse("2026-12-03T16:00:00.000Z");
  await withApi(async () => 500, () => "7373", async (baseUrl) => {
    const sendPin = (pin: string) => fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
      body: JSON.stringify({ pin }),
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal((await sendPin("0000")).status, 401);
    }
    assert.equal((await sendPin("7373")).status, 429);
    currentTime += 15 * 60_000 + 1;
    assert.equal((await sendPin("7373")).status, 200);
  }, () => currentTime);
});

test("one unavailable fund quote is reported without inventing a price", async () => {
  await withApi(async (symbol) => symbol === "VOO" ? 601.23 : null, () => "7373", async (baseUrl) => {
    const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
      body: JSON.stringify({ pin: "7373" }),
    });
    const body = await response.json() as any;
    assert.equal(body.quotes[0].currentPrice, 601.23);
    assert.equal(body.quotes[1].currentPrice, null);
    assert.equal(body.quotes[1].observedAt, null);
  });
});

test("anonymous clients are independently throttled without requiring accounts", async () => {
  await withApi(async () => 500, () => "7373", async (baseUrl) => {
    const sendPin = (pin: string, clientId: string) => fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": clientId },
      body: JSON.stringify({ pin }),
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal((await sendPin("0000", CLIENT_ID)).status, 401);
    }
    assert.equal((await sendPin("7373", "another-installation-67890")).status, 200);
  });
});
