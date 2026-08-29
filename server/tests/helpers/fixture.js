const http = require("http");

/**
 * Tiny local fixture HTTP server used by integration tests. Serves a fixed
 * byte payload and counts every request it receives, so tests can positively
 * prove whether the app attempted a fetch.
 */
function startFixtureServer() {
  const requests = [];
  const payload = Buffer.from("hello-from-fixture\n");
  const srv = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url.startsWith("/file.txt")) {
      res.writeHead(200, {
        "Content-Type": "text/plain",
        "Content-Length": payload.length,
      });
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port, requests }));
  });
}

module.exports = { startFixtureServer };