const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const frontendRoot = path.resolve(__dirname);
const port = Number(process.env.FRONTEND_PORT || 5173);
const catalogServicePort = Number(process.env.CATALOG_SERVICE_PORT || 8081);
const orderServicePort = Number(process.env.ORDER_SERVICE_PORT || 8082);
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

function proxyRequest(request, response, upstreamPort, upstreamPath) {
  const upstreamRequest = http.request(
    {
      hostname: "127.0.0.1",
      port: upstreamPort,
      method: request.method,
      path: upstreamPath,
      headers: {
        ...request.headers,
        "x-forwarded-for": request.socket.remoteAddress || "unknown",
        host: `127.0.0.1:${upstreamPort}`
      }
    },
    (upstreamResponse) => {
      const headers = {};
      for (const name of ["content-type", "content-length", "cache-control", "set-cookie"]) {
        if (upstreamResponse.headers[name]) {
          headers[name] = upstreamResponse.headers[name];
        }
      }
      response.writeHead(upstreamResponse.statusCode || 502, headers);
      upstreamResponse.pipe(response);
    }
  );

  upstreamRequest.on("error", () => {
    if (!response.headersSent) {
      response.writeHead(502, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8"
      });
    }
    response.end(JSON.stringify({
      error: "Сервис временно недоступен. Убедитесь, что запущены оба backend-сервиса.",
      code: "UPSTREAM_UNAVAILABLE"
    }));
  });

  request.pipe(upstreamRequest);
}

function sendStaticFile(request, response, rootDirectory, pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400);
    response.end("Некорректный путь.");
    return;
  }

  const relativePath = decodedPath === "/" && rootDirectory === frontendRoot
    ? "/web/"
    : decodedPath;
  let absolutePath = path.resolve(rootDirectory, `.${relativePath}`);
  if (absolutePath !== rootDirectory && !absolutePath.startsWith(`${rootDirectory}${path.sep}`)) {
    response.writeHead(403);
    response.end("Доступ запрещён.");
    return;
  }

  try {
    if (fs.statSync(absolutePath).isDirectory()) {
      absolutePath = path.join(absolutePath, "index.html");
    }
  } catch {
    response.writeHead(404);
    response.end("Файл не найден.");
    return;
  }

  const extension = path.extname(absolutePath).toLowerCase();
  const contentType = mimeTypes[extension] || "application/octet-stream";
  response.writeHead(200, {
    "Cache-Control": extension === ".html" ? "no-cache" : "public, max-age=300",
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff"
  });
  fs.createReadStream(absolutePath).pipe(response);
}

const server = http.createServer((request, response) => {
  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const pathname = requestUrl.pathname;

  if (pathname.startsWith("/api/catalog")) {
    const suffix = pathname.slice("/api/catalog".length) || "/health";
    const upstreamPath = suffix === "/health" ? "/health" : `/api${suffix}`;
    proxyRequest(request, response, catalogServicePort, `${upstreamPath}${requestUrl.search}`);
    return;
  }

  if (pathname === "/api/orders-health") {
    proxyRequest(request, response, orderServicePort, `/health${requestUrl.search}`);
    return;
  }

  if (pathname.startsWith("/api/auth/")) {
    proxyRequest(request, response, orderServicePort, `${pathname}${requestUrl.search}`);
    return;
  }

  if (pathname.startsWith("/api/admin/")) {
    proxyRequest(request, response, orderServicePort, `${pathname}${requestUrl.search}`);
    return;
  }

  if (pathname === "/api/orders" || pathname.startsWith("/api/orders/")) {
    proxyRequest(request, response, orderServicePort, `${pathname}${requestUrl.search}`);
    return;
  }

  if (pathname === "/api/support-requests") {
    proxyRequest(request, response, orderServicePort, `${pathname}${requestUrl.search}`);
    return;
  }

  if (pathname === "/web") {
    response.writeHead(302, { Location: "/web/" });
    response.end();
    return;
  }

  if (/^\/web\/(catalog|how-to-order|about|support|cart|account|admin|product\/\d+)$/.test(pathname)) {
    sendStaticFile(request, response, frontendRoot, "/web/index.html");
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { "Allow": "GET, HEAD" });
    response.end("Метод не поддерживается.");
    return;
  }

  if (pathname === "/") {
    response.writeHead(302, { Location: "/web/" });
    response.end();
    return;
  }

  sendStaticFile(request, response, frontendRoot, pathname);
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Веб-клиент: http://localhost:${port}/web/`);
});
