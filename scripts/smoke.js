// Checks a running deployment:
//   npm run smoke -- https://your-app.vercel.app
//   npm run smoke -- https://your-app.vercel.app/<token>/manifest.json   (also runs real searches)
const input = process.argv[2] || "http://127.0.0.1:7000";
const base = new URL(input).origin;
const manifestUrl = input.endsWith("/manifest.json") && new URL(input).pathname !== "/manifest.json" ? input : null;
let failed = 0;

async function check(name, fn) {
  try {
    console.log(`ok    ${name}${((note) => (note ? `  (${note})` : ""))(await fn())}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
}
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
const getJson = async (url) => {
  const res = await fetch(url);
  expect(res.ok, `HTTP ${res.status}`);
  return { res, data: await res.json() };
};

await check("health and ENCRYPTION_KEY", async () => {
  const { data } = await getJson(`${base}/health`);
  expect(data.encryptionKey, "ENCRYPTION_KEY is missing or shorter than 32 characters");
  return `version ${data.version}`;
});
await check("configure page", async () => {
  const res = await fetch(`${base}/configure`);
  expect(res.ok && (await res.text()).includes("AI Search for Stremio"), `HTTP ${res.status}`);
});
await check("logo", async () => expect((await fetch(`${base}/logo.png`)).ok, "missing"));
await check("setup manifest, with CORS", async () => {
  const { res, data } = await getJson(`${base}/manifest.json`);
  expect(data.behaviorHints.configurationRequired, "should require configuration");
  expect(res.headers.get("access-control-allow-origin") === "*", "no CORS header");
});

if (manifestUrl) {
  await check("installed manifest", async () => {
    const { data } = await getJson(manifestUrl);
    expect(data.catalogs.length >= 2, "this install link cannot be read by this deployment");
  });
  const year = new Date().getFullYear();
  for (const [type, query, verify] of [
    ["movie", "inception", (m) => expect(/^Inception$/i.test(m[0].name), `first result was ${m[0].name}`)],
    ["movie", "new horror movies", (m) => {
      const old = m.filter((x) => Number(x.releaseInfo) < year - 1);
      expect(!old.length, `too old: ${old.map((x) => x.name).join(", ")}`);
    }],
    ["movie", "christopher nolan", (m) => expect(m.length >= 8, `only ${m.length} results`)],
    ["series", "slow burn detective shows", (m) => expect(m.length >= 10, `only ${m.length} results`)],
  ]) {
    await check(`search ${type}: ${query}`, async () => {
      const { data } = await getJson(manifestUrl.replace("manifest.json", `catalog/${type}/ai.search/search=${encodeURIComponent(query)}.json?debug=${Date.now()}`));
      expect(data.metas.length && !data.message, data.message || "no results");
      expect(new Set(data.metas.map((m) => m.id)).size === data.metas.length, "duplicate results");
      verify(data.metas);
      return `${data.metas.length} results in ${(data.stats.ms / 1000).toFixed(1)} s, first word after ${data.stats.firstTokenMs} ms`;
    });
  }
}
console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exitCode = failed ? 1 : 0;
