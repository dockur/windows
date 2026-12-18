import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 8080);
const BROKER_HOST = process.env.BROKER_HOST || "session-broker";
const BROKER_PORT = Number(process.env.BROKER_PORT || 8788);
const ROOT = path.resolve(process.env.STATIC_ROOT || "/app");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/broker/") || url.pathname === "/billing/webhook") {
    const brokerPath = url.pathname === "/billing/webhook" ? url.pathname : (url.pathname.slice("/broker".length) || "/");
    const proxy = http.request({
      hostname: BROKER_HOST,
      port: BROKER_PORT,
      path: brokerPath + url.search,
      method: req.method,
      headers: { ...req.headers, host: BROKER_HOST }
    }, (upstream) => {
      res.writeHead(upstream.statusCode || 502, upstream.headers);
      upstream.pipe(res);
    });
    proxy.on("error", () => send(res, 502, "Session broker unavailable"));
    req.pipe(proxy);
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    send(res, 404, "Legacy single-machine admin API is not available through the public dashboard");
    return;
  }

  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const file = path.resolve(ROOT, "." + requested);
  if (!file.startsWith(ROOT + path.sep) && file !== ROOT) {
    send(res, 403, "Forbidden");
    return;
  }
  fs.readFile(file, (error, data) => {
    if (error) {
      send(res, error.code === "ENOENT" ? 404 : 500, "Not found");
      return;
    }
    send(res, 200, data, TYPES[path.extname(file)] || "application/octet-stream");
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Apex Cloud dashboard listening on port " + PORT);
});
