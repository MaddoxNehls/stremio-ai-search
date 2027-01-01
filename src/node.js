import { handle } from "./http.js";

const MAX_BODY = 1_000_000; // a long film's dialogue comes with a question about it

async function readBody(req) {
  // Vercel may already have parsed the body; elsewhere it is still a stream.
  let parsed;
  try {
    parsed = req.body;
  } catch {
    return "invalid";
  }
  if (parsed !== undefined) return typeof parsed === "string" || Buffer.isBuffer(parsed) ? parsed : JSON.stringify(parsed);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return "too large";
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Adapts the add-on to Node's (req, res), which Vercel and the local server share. */
export async function nodeListener(req, res) {
  const first = (value) => String(value || "").split(",")[0].trim();
  const host = first(req.headers["x-forwarded-host"]) || req.headers.host || "localhost";
  const proto = first(req.headers["x-forwarded-proto"]) || (req.socket?.encrypted ? "https" : "http");
  let response;
  try {
    const hasBody = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    response = await handle(
      new Request(new URL(req.url, `${proto}://${host}`), { method: req.method, body: hasBody ? await readBody(req) : undefined })
    );
  } catch {
    response = new Response("Bad request", { status: 400 });
  }
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  if (response.headers.get("content-type")?.startsWith("application/x-ndjson")) {
    // An answer is shown while it is being written.
    const reader = response.body.getReader();
    res.on("close", () => reader.cancel().catch(() => {}));
    for (let part; !(part = await reader.read()).done; ) res.write(part.value);
    return res.end();
  }
  res.end(req.method === "HEAD" ? undefined : Buffer.from(await response.arrayBuffer()));
}
