import http from "node:http";
import { timingSafeEqual } from "node:crypto";

const PORT = Number(process.env.PORT || 8080);
const TOKEN = String(process.env.SHOPEE_EGRESS_PROXY_TOKEN || "");
const ALLOWED_HOST = "partner.shopeemobile.com";
const MAX_BODY = 10 * 1024 * 1024;

function authorized(value) {
  const supplied = String(value || "").replace(/^Bearer\s+/i, "");
  if (!TOKEN || supplied.length !== TOKEN.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(TOKEN));
}

const server = http.createServer(async (req, res) => {
  if (req.url === "/health" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ ok: true, service: "shopee-egress-gateway" }));
    return;
  }
  if (req.url !== "/proxy" || req.method !== "POST") {
    res.writeHead(404); res.end("Not found"); return;
  }
  if (!authorized(req.headers.authorization)) {
    res.writeHead(401); res.end("Unauthorized"); return;
  }

  let target;
  try { target = new URL(String(req.headers["x-target-url"] || "")); }
  catch { res.writeHead(400); res.end("Invalid target URL"); return; }

  const method = String(req.headers["x-target-method"] || "GET").toUpperCase();
  if (target.protocol !== "https:" || target.hostname !== ALLOWED_HOST || target.port && target.port !== "443" || !target.pathname.startsWith("/api/v2/") || !["GET", "POST"].includes(method)) {
    res.writeHead(403); res.end("Target is not allowed"); return;
  }

  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) { res.writeHead(413); res.end("Payload too large"); return; }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const upstream = await fetch(target, {
      method,
      headers: {
        "content-type": String(req.headers["content-type"] || "application/json"),
        "accept": "application/json, application/pdf, */*",
      },
      body: method === "GET" || body.length === 0 ? undefined : body,
      signal: AbortSignal.timeout(40000),
    });
    const responseHeaders = new Headers();
    for (const name of ["content-type", "content-disposition", "cache-control"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    responseHeaders.set("cache-control", "no-store");
    res.writeHead(upstream.status, Object.fromEntries(responseHeaders.entries()));
    if (upstream.body) {
      const data = Buffer.from(await upstream.arrayBuffer());
      res.end(data);
    } else res.end();
  } catch (error) {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ success: false, message: "Shopee egress gateway failed", error: String(error?.message || error) }));
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Shopee egress gateway listening on", PORT);
});
