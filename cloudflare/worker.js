const MAX_DURATION_MINUTES = 1440;
const MAX_CYCLES_BEFORE_LONG_BREAK = 100;
const MAX_REMAINING_SECONDS = 86400;
const SUBSCRIPTION_ID_PATTERN = /^[a-f0-9-]{20,64}$/i;

function json_response(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status: status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    },
  });
}

function is_valid_durations(value) {
  return (
    value &&
    typeof value === "object" &&
    ["work", "short_break", "long_break"].every(function (key) {
      return (
        Number.isSafeInteger(value[key]) &&
        value[key] > 0 &&
        value[key] <= MAX_DURATION_MINUTES
      );
    }) &&
    Number.isSafeInteger(value.cycles_before_long_break) &&
    value.cycles_before_long_break > 0 &&
    value.cycles_before_long_break <= MAX_CYCLES_BEFORE_LONG_BREAK
  );
}

async function send_notification(env, subscription_id, completed_phase) {
  var work_finished = completed_phase === "work";
  var response = await fetch("https://api.onesignal.com/notifications?c=push", {
    method: "POST",
    headers: {
      "Authorization": "Key " + env.ONESIGNAL_REST_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      app_id: env.ONESIGNAL_APP_ID,
      include_subscription_ids: [subscription_id],
      headings: {
        en: work_finished ? "Time to take a break" : "Time to get back to work",
      },
      contents: {
        en: work_finished
          ? "Your work session is complete."
          : "Your break is over.",
      },
    }),
  });

  if (!response.ok) {
    throw new Error(
      "OneSignal returned HTTP " + response.status + ": " + await response.text()
    );
  }
}

async function handle_timer_request(request, env) {
  var origin = request.headers.get("Origin");
  if (origin !== env.ALLOWED_ORIGIN) {
    return json_response({ error: "Origin not allowed." }, 403, env.ALLOWED_ORIGIN);
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Vary": "Origin",
      },
    });
  }

  if (request.method !== "POST") {
    return json_response({ error: "Method not allowed." }, 405, env.ALLOWED_ORIGIN);
  }

  var body;
  try {
    body = await request.json();
  } catch {
    return json_response({ error: "Request body must be valid JSON." }, 400, env.ALLOWED_ORIGIN);
  }

  if (
    !body ||
    typeof body.subscriptionId !== "string" ||
    !SUBSCRIPTION_ID_PATTERN.test(body.subscriptionId)
  ) {
    return json_response({ error: "A valid subscriptionId is required." }, 400, env.ALLOWED_ORIGIN);
  }

  if (body.action === "stop") {
    await env.DB.prepare(
      "DELETE FROM timer_sessions WHERE subscription_id = ?"
    ).bind(body.subscriptionId).run();
    return json_response({ ok: true }, 200, env.ALLOWED_ORIGIN);
  }

  if (body.action !== "start") {
    return json_response({ error: "Action must be start or stop." }, 400, env.ALLOWED_ORIGIN);
  }

  if (
    !["work", "short_break", "long_break"].includes(body.phase) ||
    !Number.isSafeInteger(body.remainingSeconds) ||
    body.remainingSeconds < 1 ||
    body.remainingSeconds > MAX_REMAINING_SECONDS ||
    !Number.isSafeInteger(body.workCount) ||
    body.workCount < 1 ||
    !is_valid_durations(body.durations) ||
    typeof body.notifyWhenHidden !== "boolean"
  ) {
    return json_response({ error: "Timer data is invalid." }, 400, env.ALLOWED_ORIGIN);
  }

  var now = Date.now();
  await env.DB.prepare(
    `INSERT INTO timer_sessions (
      subscription_id, phase, work_count, durations, ends_at,
      notify_when_hidden, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(subscription_id) DO UPDATE SET
      phase = excluded.phase,
      work_count = excluded.work_count,
      durations = excluded.durations,
      ends_at = excluded.ends_at,
      notify_when_hidden = excluded.notify_when_hidden,
      updated_at = excluded.updated_at`
  ).bind(
    body.subscriptionId,
    body.phase,
    body.workCount,
    JSON.stringify(body.durations),
    now + body.remainingSeconds * 1000,
    body.notifyWhenHidden ? 1 : 0,
    now
  ).run();

  return json_response({ ok: true }, 200, env.ALLOWED_ORIGIN);
}

async function process_due_timers(env) {
  var now = Date.now();
  var result = await env.DB.prepare(
    `SELECT subscription_id, phase, work_count, durations, ends_at,
      notify_when_hidden
    FROM timer_sessions
    WHERE ends_at <= ?`
  ).bind(now).all();

  for (var session of result.results) {
    try {
      var durations = JSON.parse(session.durations);
      if (!is_valid_durations(durations)) {
        throw new Error("Stored timer durations are invalid.");
      }

      var phase = session.phase;
      var work_count = session.work_count;
      var ends_at = session.ends_at;
      var completed_phase;

      while (ends_at <= now) {
        completed_phase = phase;
        if (phase === "work") {
          phase =
            work_count % durations.cycles_before_long_break > 0
              ? "short_break"
              : "long_break";
        } else {
          phase = "work";
          work_count += 1;
        }
        ends_at += durations[phase] * 60 * 1000;
      }

      if (session.notify_when_hidden) {
        await send_notification(env, session.subscription_id, completed_phase);
      }

      await env.DB.prepare(
        `UPDATE timer_sessions
        SET phase = ?, work_count = ?, ends_at = ?, updated_at = ?
        WHERE subscription_id = ?`
      ).bind(
        phase,
        work_count,
        ends_at,
        now,
        session.subscription_id
      ).run();
    } catch (error) {
      console.error(
        "Could not process timer for subscription " + session.subscription_id,
        error
      );
    }
  }
}

export default {
  async fetch(request, env) {
    var url = new URL(request.url);
    if (url.pathname !== "/api/timer") {
      return json_response({ error: "Not found." }, 404, env.ALLOWED_ORIGIN);
    }

    try {
      return await handle_timer_request(request, env);
    } catch (error) {
      console.error("Could not update timer session.", error);
      return json_response(
        { error: "Could not update timer session." },
        500,
        env.ALLOWED_ORIGIN
      );
    }
  },

  async scheduled(_event, env) {
    await process_due_timers(env);
  },
};
