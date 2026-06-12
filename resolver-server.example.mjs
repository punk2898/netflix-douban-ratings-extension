import http from "node:http";

const PORT = Number(process.env.PORT || 8787);

const fixtureRatings = new Map([
  ["breaking bad", { score: 9.7, votes: 580000, matchedTitle: "绝命毒师" }],
  ["better call saul", { score: 9.6, votes: 310000, matchedTitle: "风骚律师" }],
  ["dark", { score: 9.0, votes: 270000, matchedTitle: "暗黑" }],
  ["stranger things", { score: 8.9, votes: 420000, matchedTitle: "怪奇物语" }],
  ["black mirror", { score: 9.4, votes: 640000, matchedTitle: "黑镜" }]
]);

const server = http.createServer(async (request, response) => {
  setCors(response);

  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.method !== "POST" || request.url !== "/resolve") {
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "Not found" }));
    return;
  }

  try {
    const payload = JSON.parse(await readBody(request));
    const items = Array.isArray(payload.items) ? payload.items : [];
    const results = items.map(resolveItem);

    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ items: results }));
  } catch (error) {
    response.writeHead(400, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: error.message }));
  }
});

server.listen(PORT, () => {
  console.log(`Resolver example listening on http://localhost:${PORT}/resolve`);
});

function resolveItem(item) {
  const normalized = normalizeTitle(item.title || "");
  const matched = [...fixtureRatings.entries()].find(([pattern]) => normalized.includes(pattern));

  if (!matched) {
    return {
      key: item.key,
      score: null,
      votes: null,
      matchedTitle: "",
      confidence: 0,
      source: "backend"
    };
  }

  return {
    key: item.key,
    ...matched[1],
    confidence: 0.92,
    source: "backend"
  };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => resolve(body || "{}"));
    request.on("error", reject);
  });
}

function setCors(response) {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
}

function normalizeTitle(title) {
  return String(title)
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, " ")
    .trim();
}
