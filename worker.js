/**
 * Nhật Khang Bike - Cloudflare Worker API gateway.
 *
 * Keeps the existing Express/MongoDB/Shopee backend as the origin during
 * the safe migration. All HTTP paths and WebSocket upgrades are forwarded
 * to the Render origin without rewriting request bodies or response payloads.
 */
export default {
  async fetch(request, env) {
    const configuredOrigin = env.ORIGIN_API_BASE;
    if (!configuredOrigin) {
      return new Response(
        JSON.stringify({ error: "Worker is missing ORIGIN_API_BASE configuration" }),
        { status: 500, headers: { "content-type": "application/json; charset=utf-8" } },
      );
    }

    let origin;
    try {
      origin = new URL(configuredOrigin);
    } catch {
      return new Response(
        JSON.stringify({ error: "ORIGIN_API_BASE must be a valid absolute URL" }),
        { status: 500, headers: { "content-type": "application/json; charset=utf-8" } },
      );
    }

    if (origin.protocol !== "https:") {
      return new Response(
        JSON.stringify({ error: "ORIGIN_API_BASE must use HTTPS" }),
        { status: 500, headers: { "content-type": "application/json; charset=utf-8" } },
      );
    }

    const incoming = new URL(request.url);
    if (incoming.hostname === origin.hostname) {
      return new Response(
        JSON.stringify({ error: "Worker origin points back to itself; refusing proxy loop" }),
        { status: 508, headers: { "content-type": "application/json; charset=utf-8" } },
      );
    }

    // Preserve the complete path (/api/...), query string, method, headers,
    // cookies, authorization and streaming request body.
    origin.pathname = `${(origin.pathname.endsWith("/") ? origin.pathname.slice(0, -1) : origin.pathname)}${incoming.pathname}`;
    origin.search = incoming.search;

    try {
      const upstreamRequest = new Request(origin.toString(), request);
      // Returning the upstream Response directly also preserves successful
      // WebSocket upgrade responses supported by Cloudflare Workers.
      return await fetch(upstreamRequest);
    } catch (error) {
      return new Response(
        JSON.stringify({
          error: "API origin is temporarily unavailable",
          detail: error instanceof Error ? error.message : "Upstream fetch failed",
        }),
        {
          status: 502,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          },
        },
      );
    }
  },
};
