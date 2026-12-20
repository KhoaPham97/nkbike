/**
 * Nhật Khang Bike - native Cloudflare Workers backend (migration target).
 *
 * This entrypoint is intentionally isolated from the current gateway worker.
 * It does not proxy to Render and does not become production until routes,
 * database access, integrations, and scheduled jobs have been migrated.
 */
const ALLOWED_ORIGINS = new Set([
  "https://nk-admin.onrender.com",
  "https://zalo-app.onrender.com",
  "http://localhost:3000",
  "http://localhost:2999",
  "http://localhost:5173",
]);

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function corsHeaders(origin) {
  const headers = new Headers({
    "access-control-allow-methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "Content-Type,Authorization,Accept,Origin,X-Requested-With,X-ZEvent-Signature",
    "access-control-allow-credentials": "true",
    "access-control-max-age": "86400",
    "vary": "Origin",
  });
  if (origin && ALLOWED_ORIGINS.has(origin)) headers.set("access-control-allow-origin", origin);
  return headers;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const headers = corsHeaders(origin);

    if (request.method === "OPTIONS") {
      if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ error: "CORS origin not allowed" }, 403);
      return new Response(null, { status: 204, headers });
    }

    if (url.pathname === "/" || url.pathname === "/api/health") {
      return json({
        status: "ok",
        service: "nkbike-native-worker",
        runtime: "cloudflare-workers",
        mode: "migration",
        productionReady: false,
        timestamp: new Date().toISOString(),
      }, 200, headers);
    }

    // Fail closed during migration: never silently forward requests to Render.
    return json({
      error: "API route is not migrated to the native Worker yet",
      code: "ROUTE_NOT_MIGRATED",
      path: url.pathname,
    }, 501, headers);
  },

  async scheduled(controller, env, ctx) {
    // Scheduled jobs are added only after each job has an idempotency and
    // concurrency strategy. Never run the old Render cron jobs in parallel.
    console.log("Native Worker scheduled event received", {
      cron: controller.cron,
      scheduledTime: controller.scheduledTime,
    });
  },
};
