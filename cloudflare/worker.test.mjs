import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workerSource = await readFile(new URL("./worker.js", import.meta.url), "utf8");
const { default: worker } = await import(
  "data:text/javascript;base64," + Buffer.from(workerSource).toString("base64")
);

function createDatabase() {
  const sessions = new Map();

  return {
    sessions,
    prepare(query) {
      return {
        values: [],
        bind(...values) {
          this.values = values;
          return this;
        },
        async run() {
          if (query.startsWith("DELETE")) {
            sessions.delete(this.values[0]);
          } else if (query.includes("INSERT INTO timer_sessions")) {
            const [
              subscriptionId,
              phase,
              workCount,
              durations,
              endsAt,
              notifyWhenHidden,
              updatedAt,
            ] = this.values;
            sessions.set(subscriptionId, {
              subscription_id: subscriptionId,
              phase,
              work_count: workCount,
              durations,
              ends_at: endsAt,
              notify_when_hidden: notifyWhenHidden,
              updated_at: updatedAt,
            });
          } else if (query.includes("UPDATE timer_sessions")) {
            const [phase, workCount, endsAt, updatedAt, subscriptionId] =
              this.values;
            Object.assign(sessions.get(subscriptionId), {
              phase,
              work_count: workCount,
              ends_at: endsAt,
              updated_at: updatedAt,
            });
          }
          return { success: true };
        },
        async all() {
          const now = this.values[0];
          return {
            results: [...sessions.values()].filter(
              (session) => session.ends_at <= now
            ),
          };
        },
      };
    },
  };
}

test("timer backend advances sessions and sends hidden work/break alerts", async () => {
  const db = createDatabase();
  const originalNow = Date.now;
  const originalFetch = globalThis.fetch;
  let now = 1_700_000_000_000;
  const sentMessages = [];
  Date.now = () => now;
  globalThis.fetch = async (_url, options) => {
    sentMessages.push(JSON.parse(options.body));
    return new Response(null, { status: 200 });
  };

  try {
    const env = {
      DB: db,
      ALLOWED_ORIGIN: "https://maripaf.github.io",
      ONESIGNAL_APP_ID: "test-app",
      ONESIGNAL_REST_API_KEY: "test-secret",
    };
    const subscriptionId = "12345678-1234-1234-1234-123456789abc";
    const startResponse = await worker.fetch(
      new Request("https://worker.example/api/timer", {
        method: "POST",
        headers: {
          Origin: env.ALLOWED_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "start",
          subscriptionId,
          phase: "work",
          remainingSeconds: 1,
          workCount: 1,
          durations: {
            work: 1,
            short_break: 1,
            long_break: 1,
            cycles_before_long_break: 2,
          },
          notifyWhenHidden: true,
        }),
      }),
      env
    );
    assert.equal(startResponse.status, 200);

    now += 2_000;
    await worker.scheduled({}, env);
    assert.equal(sentMessages.length, 1);
    assert.equal(
      sentMessages[0].headings.en,
      "Time to take a break"
    );
    assert.equal(db.sessions.get(subscriptionId).phase, "short_break");

    now += 60_000;
    await worker.scheduled({}, env);
    assert.equal(sentMessages.length, 2);
    assert.equal(
      sentMessages[1].headings.en,
      "Time to get back to work"
    );
    assert.equal(db.sessions.get(subscriptionId).phase, "work");
    assert.equal(db.sessions.get(subscriptionId).work_count, 2);

    const stopResponse = await worker.fetch(
      new Request("https://worker.example/api/timer", {
        method: "POST",
        headers: {
          Origin: env.ALLOWED_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "stop", subscriptionId }),
      }),
      env
    );
    assert.equal(stopResponse.status, 200);
    assert.equal(db.sessions.has(subscriptionId), false);
  } finally {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
  }
});

test("timer backend rejects requests from other origins", async () => {
  const response = await worker.fetch(
    new Request("https://worker.example/api/timer", {
      method: "POST",
      headers: {
        Origin: "https://not-the-site.example",
        "Content-Type": "application/json",
      },
      body: "{}",
    }),
    {
      ALLOWED_ORIGIN: "https://maripaf.github.io",
      DB: createDatabase(),
    }
  );
  assert.equal(response.status, 403);
});

test("timer backend advances visible sessions without sending push", async () => {
  const db = createDatabase();
  const originalNow = Date.now;
  const originalFetch = globalThis.fetch;
  let now = 1_700_000_000_000;
  Date.now = () => now;
  globalThis.fetch = async () => {
    throw new Error("Visible sessions must not send push notifications.");
  };

  try {
    const env = {
      DB: db,
      ALLOWED_ORIGIN: "https://maripaf.github.io",
      ONESIGNAL_APP_ID: "test-app",
      ONESIGNAL_REST_API_KEY: "test-secret",
    };
    const subscriptionId = "abcdefab-cdef-abcd-efab-cdefabcdefab";
    await worker.fetch(
      new Request("https://worker.example/api/timer", {
        method: "POST",
        headers: {
          Origin: env.ALLOWED_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "start",
          subscriptionId,
          phase: "work",
          remainingSeconds: 1,
          workCount: 1,
          durations: {
            work: 1,
            short_break: 1,
            long_break: 1,
            cycles_before_long_break: 2,
          },
          notifyWhenHidden: false,
        }),
      }),
      env
    );

    now += 2_000;
    await worker.scheduled({}, env);
    assert.equal(db.sessions.get(subscriptionId).phase, "short_break");
  } finally {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
  }
});
