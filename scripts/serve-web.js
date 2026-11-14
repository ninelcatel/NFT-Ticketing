const fs = require("fs");
const http = require("http");
const path = require("path");

const root = path.join(__dirname, "..", "web");
const vendorDir = path.join(root, "vendor");
const vendorFile = path.join(vendorDir, "ethers.umd.min.js");
const ethersFile = path.join(__dirname, "..", "node_modules", "ethers", "dist", "ethers.umd.min.js");

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function copyVendor() {
  if (!fs.existsSync(ethersFile)) {
    throw new Error("ethers is not installed. Run npm install first.");
  }
  fs.mkdirSync(vendorDir, { recursive: true });
  const source = fs.statSync(ethersFile);
  if (fs.existsSync(vendorFile) && fs.statSync(vendorFile).size === source.size) return false;
  fs.copyFileSync(ethersFile, vendorFile);
  return true;
}

function send(res, status, body, type) {
  res.writeHead(status, {
    "content-type": type || "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

const port = Number(process.env.WEB_PORT || 8080);
const host = process.env.WEB_HOST || "127.0.0.1";

try {
  if (copyVendor()) console.log("copied ethers vendor bundle to web/vendor/");
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const server = http.createServer((req, res) => {
  let raw;
  try {
    raw = decodeURIComponent((req.url || "/").split("?")[0]);
  } catch {
    send(res, 400, "bad request");
    return;
  }
  const relative = raw === "/" ? "index.html" : raw.replace(/^\/+/, "");
  const file = path.resolve(root, relative);

  if (file !== root && !file.startsWith(root + path.sep)) {
    send(res, 403, "forbidden");
    return;
  }

  fs.readFile(file, (error, data) => {
    if (error) {
      send(res, 404, `not found: ${relative}`);
      return;
    }
    send(res, 200, data, types[path.extname(file).toLowerCase()]);
  });
});

server.listen(port, host, () => {
  console.log(`web app: http://${host}:${port}`);
  console.log("deployments: web/deployments.json");
  console.log("rpc: anvil on http://127.0.0.1:8545 (or deployments.json rpcUrl)");
});
