// Local server. On Vercel, api/index.js and the static files in public/ are used instead.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { nodeListener } from "../src/node.js";

if (!process.env.ENCRYPTION_KEY) {
  process.env.ENCRYPTION_KEY = randomBytes(32).toString("hex");
  console.log("ENCRYPTION_KEY is not set. Using a temporary one: install links stop working on restart.");
}

const FILES = { "/logo.png": "image/png", "/bg.jpg": "image/jpeg", "/favicon.ico": "image/x-icon", "/configure.html": "text/html; charset=utf-8",
  "/tv.html": "text/html; charset=utf-8", "/ask.html": "text/html; charset=utf-8", "/ask.webmanifest": "application/manifest+json", "/ask-icon.png": "image/png" };
const port = Number(process.env.PORT) || 7000;

createServer(async (req, res) => {
  const path = req.url.split("?")[0];
  const file = path === "/" || /^(\/[\w-]+)?\/configure$/.test(path) ? "/configure.html" : path === "/tv" ? "/tv.html" : /^\/[\w-]+\/ask$/.test(path) ? "/ask.html" : path;
  if (FILES[file]) {
    res.setHeader("Content-Type", FILES[file]);
    res.setHeader("Access-Control-Allow-Origin", "*");
    return res.end(await readFile(new URL(`../public${file}`, import.meta.url)));
  }
  return nodeListener(req, res);
}).listen(port, "127.0.0.1", () => console.log(`Configure: http://127.0.0.1:${port}/configure`));
