import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 8080);
const BROKER_HOST = process.env.BROKER_HOST || "session-broker";
const BROKER_PORT = Number(process.env.BROKER_PORT || 8788);
const GUACAMOLE_HOST = process.env.GUACAMOLE_HOST || "guacamole";
const GUACAMOLE_PORT = Number(process.env.GUACAMOLE_PORT || 8080);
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
    "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/guac") {
    res.writeHead(308, { location: "/guac/" });
    res.end();
    return;
  }
  if (url.pathname.startsWith("/guac/")) {
    const proxy = http.request({
      hostname: GUACAMOLE_HOST,
      port: GUACAMOLE_PORT,
      path: url.pathname + url.search,
      method: req.method,
      headers: { ...req.headers, host: GUACAMOLE_HOST + ":" + GUACAMOLE_PORT }
    }, (upstream) => {
      res.writeHead(upstream.statusCode || 502, upstream.headers);
      upstream.pipe(res);
    });
    proxy.on("error", () => send(res, 502, "Remote desktop gateway unavailable"));
    req.pipe(proxy);
    return;
  }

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

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  if (!url.pathname.startsWith("/guac/")) {
    socket.destroy();
    return;
  }
  const upstream = http.request({
    hostname: GUACAMOLE_HOST,
    port: GUACAMOLE_PORT,
    path: url.pathname + url.search,
    method: req.method,
    headers: { ...req.headers, host: GUACAMOLE_HOST + ":" + GUACAMOLE_PORT }
  });
  upstream.on("upgrade", (response, upstreamSocket, upstreamHead) => {
    const headers = response.rawHeaders.reduce((lines, value, index, all) => {
      if (index % 2 === 0) lines.push(value + ": " + all[index + 1]);
      return lines;
    }, []);
    socket.write("HTTP/1.1 101 Switching Protocols\r\n" + headers.join("\r\n") + "\r\n\r\n");
    if (upstreamHead.length) socket.write(upstreamHead);
    if (head.length) upstreamSocket.write(head);
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
    socket.on("error", () => upstreamSocket.destroy());
    upstreamSocket.on("error", () => socket.destroy());
  });
  upstream.on("response", (response) => {
    socket.write("HTTP/1.1 " + response.statusCode + " " + (response.statusMessage || "") + "\r\n\r\n");
    response.pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  upstream.end();
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Apex Cloud dashboard listening on port " + PORT);
});
