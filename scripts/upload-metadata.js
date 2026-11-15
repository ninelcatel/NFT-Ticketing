// Uploads an event metadata JSON file to IPFS and prints the ipfs:// URI to paste into
// the "Metadata URI" field of createEvent.
//
//   IPFS_API_URL=http://127.0.0.1:5001 node scripts/upload-metadata.js metadata/example-event.json   (local kubo node)
//   PINATA_JWT=eyJ...                  node scripts/upload-metadata.js metadata/example-event.json   (Pinata)
//
// Nothing is uploaded unless one of those variables is set.
const fs = require("fs");
const path = require("path");

async function uploadToKubo(apiUrl, name, content) {
  const form = new FormData();
  form.append("file", new Blob([content], { type: "application/json" }), name);
  const res = await fetch(`${apiUrl.replace(/\/$/, "")}/api/v0/add?pin=true&cid-version=1`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) throw new Error(`IPFS node answered ${res.status}: ${await res.text()}`);
  const body = await res.json();
  if (!body.Hash) throw new Error("IPFS node response has no Hash field");
  return body.Hash;
}

async function uploadToPinata(jwt, apiUrl, name, json) {
  const res = await fetch(`${apiUrl.replace(/\/$/, "")}/pinning/pinJSONToIPFS`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ pinataMetadata: { name }, pinataContent: json }),
  });
  if (!res.ok) throw new Error(`Pinata answered ${res.status}: ${await res.text()}`);
  const body = await res.json();
  if (!body.IpfsHash) throw new Error("Pinata response has no IpfsHash field");
  return body.IpfsHash;
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Usage: node scripts/upload-metadata.js <metadata.json>");

  const content = fs.readFileSync(file, "utf8");
  let json;
  try {
    json = JSON.parse(content);
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${err.message}`);
  }
  if (!json.name || typeof json.name !== "string") throw new Error('Metadata needs a string "name" field');
  if (typeof json.image === "string" && json.image.includes("REPLACE_WITH")) {
    throw new Error('Replace the placeholder in "image" with a real ipfs:// link or remove the field');
  }

  const name = path.basename(file);
  let cid;
  if (process.env.IPFS_API_URL) {
    cid = await uploadToKubo(process.env.IPFS_API_URL, name, content);
  } else if (process.env.PINATA_JWT) {
    cid = await uploadToPinata(
      process.env.PINATA_JWT,
      process.env.PINATA_API_URL || "https://api.pinata.cloud",
      name,
      json
    );
  } else {
    throw new Error("Set IPFS_API_URL (local node, e.g. http://127.0.0.1:5001) or PINATA_JWT");
  }

  console.log(`ipfs://${cid}`);
  console.log(`gateway: https://ipfs.io/ipfs/${cid}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
