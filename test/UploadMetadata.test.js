const { expect } = require("chai");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const SCRIPT = path.join(__dirname, "..", "scripts", "upload-metadata.js");

// runs the CLI against a mock IPFS / Pinata server, nothing leaves the machine
describe("scripts/upload-metadata.js", function () {
  let server, baseUrl, tmpDir, lastRequest, reply;

  before(async function () {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-metadata-"));
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        lastRequest = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() };
        res.writeHead(reply.status, { "Content-Type": "application/json" });
        res.end(reply.body);
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(function () {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(function () {
    lastRequest = null;
    reply = { status: 200, body: "{}" };
  });

  function writeFile(name, content) {
    const file = path.join(tmpDir, name);
    fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    return file;
  }

  function run(args, env = {}) {
    return new Promise((resolve) => {
      // a clean environment: only PATH plus the variables of the case under test
      execFile(
        process.execPath,
        [SCRIPT, ...args],
        { env: { PATH: process.env.PATH, ...env }, timeout: 20000 },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })
      );
    });
  }

  const metadata = { name: "Concert", description: "Demo", image: "ipfs://bafyexample/poster.png" };

  it("uploads to a kubo node and prints the ipfs:// uri", async function () {
    reply = { status: 200, body: JSON.stringify({ Name: "m.json", Hash: "bafkreiexamplecid", Size: "42" }) };
    const file = writeFile("m.json", metadata);

    const out = await run([file], { IPFS_API_URL: `${baseUrl}/` });

    expect(out.code).to.equal(0);
    expect(out.stdout).to.contain("ipfs://bafkreiexamplecid");
    expect(out.stdout).to.contain("https://ipfs.io/ipfs/bafkreiexamplecid");
    expect(lastRequest.method).to.equal("POST");
    expect(lastRequest.url).to.equal("/api/v0/add?pin=true&cid-version=1");
    expect(lastRequest.headers["content-type"]).to.match(/^multipart\/form-data/);
    expect(lastRequest.body).to.contain(JSON.stringify(metadata)); // the file is sent unchanged
  });

  it("uploads to Pinata with the bearer token", async function () {
    reply = { status: 200, body: JSON.stringify({ IpfsHash: "QmPinataCid" }) };
    const file = writeFile("pin.json", metadata);

    const out = await run([file], { PINATA_JWT: "test-jwt", PINATA_API_URL: baseUrl });

    expect(out.code).to.equal(0);
    expect(out.stdout).to.contain("ipfs://QmPinataCid");
    expect(lastRequest.url).to.equal("/pinning/pinJSONToIPFS");
    expect(lastRequest.headers.authorization).to.equal("Bearer test-jwt");
    const sent = JSON.parse(lastRequest.body);
    expect(sent.pinataContent).to.deep.equal(metadata);
    expect(sent.pinataMetadata.name).to.equal("pin.json");
  });

  it("prefers the local node when both are configured", async function () {
    reply = { status: 200, body: JSON.stringify({ Hash: "bafkreilocal" }) };
    const out = await run([writeFile("both.json", metadata)], { IPFS_API_URL: baseUrl, PINATA_JWT: "x" });
    expect(out.stdout).to.contain("ipfs://bafkreilocal");
    expect(lastRequest.url).to.contain("/api/v0/add");
  });

  describe("fails without uploading", function () {
    it("when no argument is given", async function () {
      const out = await run([], { IPFS_API_URL: baseUrl });
      expect(out.code).to.equal(1);
      expect(out.stderr).to.contain("Usage");
      expect(lastRequest).to.equal(null);
    });

    it("when neither IPFS_API_URL nor PINATA_JWT is set", async function () {
      const out = await run([writeFile("none.json", metadata)]);
      expect(out.code).to.equal(1);
      expect(out.stderr).to.contain("IPFS_API_URL");
      expect(lastRequest).to.equal(null);
    });

    it("on invalid JSON", async function () {
      const out = await run([writeFile("bad.json", "{ not json")], { IPFS_API_URL: baseUrl });
      expect(out.code).to.equal(1);
      expect(out.stderr).to.contain("not valid JSON");
      expect(lastRequest).to.equal(null);
    });

    it('when "name" is missing', async function () {
      const out = await run([writeFile("noname.json", { description: "x" })], { IPFS_API_URL: baseUrl });
      expect(out.code).to.equal(1);
      expect(out.stderr).to.contain('"name"');
      expect(lastRequest).to.equal(null);
    });

    it("when the image is still the template placeholder", async function () {
      const file = writeFile("placeholder.json", { name: "X", image: "ipfs://REPLACE_WITH_IMAGE_CID" });
      const out = await run([file], { IPFS_API_URL: baseUrl });
      expect(out.code).to.equal(1);
      expect(out.stderr).to.contain("placeholder");
      expect(lastRequest).to.equal(null);
    });

    it("when the example metadata shipped with the repo is uploaded unchanged", async function () {
      const out = await run([path.join(__dirname, "..", "metadata", "example-event.json")], { IPFS_API_URL: baseUrl });
      expect(out.code).to.equal(1);
      expect(lastRequest).to.equal(null);
    });
  });

  describe("reports server problems", function () {
    it("an HTTP error from the node", async function () {
      reply = { status: 500, body: "boom" };
      const out = await run([writeFile("e1.json", metadata)], { IPFS_API_URL: baseUrl });
      expect(out.code).to.equal(1);
      expect(out.stderr).to.contain("500");
      expect(out.stdout).to.equal("");
    });

    it("an answer without a Hash field", async function () {
      reply = { status: 200, body: "{}" };
      const out = await run([writeFile("e2.json", metadata)], { IPFS_API_URL: baseUrl });
      expect(out.code).to.equal(1);
      expect(out.stderr).to.contain("no Hash");
    });

    it("a Pinata rejection", async function () {
      reply = { status: 401, body: '{"error":"invalid"}' };
      const out = await run([writeFile("e3.json", metadata)], { PINATA_JWT: "bad", PINATA_API_URL: baseUrl });
      expect(out.code).to.equal(1);
      expect(out.stderr).to.contain("401");
    });

    it("a Pinata answer without IpfsHash", async function () {
      reply = { status: 200, body: "{}" };
      const out = await run([writeFile("e4.json", metadata)], { PINATA_JWT: "x", PINATA_API_URL: baseUrl });
      expect(out.code).to.equal(1);
      expect(out.stderr).to.contain("no IpfsHash");
    });
  });
});
