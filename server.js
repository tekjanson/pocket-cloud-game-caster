"use strict";

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const { loadShared } = require("./lib/shared-loader");
const { createRpcClient } = require("./lib/rpc");
const { createDiscoveryService } = require("./lib/discovery");
const { createLibraryService } = require("./lib/library");
const { createOrchestrator } = require("./lib/orchestrator");

const eventBus = loadShared("event-bus");
const appKit = loadShared("app-kit");

const PUBLIC_DIR = path.join(__dirname, "public");
const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version || "1.0.0";
  } catch {
    return "1.0.0";
  }
})();

const normalizeBasePath = appKit.normalizeBasePath;
const stripBasePath = appKit.stripBasePath;
const sendJson = (res, statusCode, payload) => appKit.sendJson(res, statusCode, payload);

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error("Body too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      if (!raw.length) return resolve({});
      try {
        resolve(JSON.parse(raw.toString("utf8")));
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function createGameCasterApp(opts = {}) {
  const port = opts.port !== undefined ? opts.port : parseInt(process.env.PORT || "3400", 10) || 3400;
  const basePath = normalizeBasePath(opts.basePath !== undefined ? opts.basePath : process.env.BASE_PATH || "/game-caster");
  const nodeId = opts.nodeId || process.env.NODE_ID || os.hostname().replace(/\.local$/i, "");
  const clusterAgentUrl = opts.clusterAgentUrl || process.env.CLUSTER_AGENT_URL || "http://127.0.0.1:8080";

  const mqttGamepad = {
    mode: "auto",
    route: null,
    nodesById: new Map(),
  };

  const disableMqtt = Boolean(opts.disableMqtt || process.env.DISABLE_MQTT === "1");
  const bus = disableMqtt
    ? null
    : opts.bus ||
      eventBus.createBusClient({
        app: "game-caster",
        instanceId: nodeId,
        nodeId,
        version: PKG_VERSION,
        url: `http://127.0.0.1:${port}${basePath}/`,
        capabilities: ["game-library", "sunshine-cast", "moonlight-cast", "gamepad-router"],
        primaryHost: process.env.MQTT_HOST || undefined,
        fallbackHost: process.env.MQTT_FALLBACK_HOST || undefined,
        port: parseInt(process.env.MQTT_PORT || "1883", 10) || 1883,
        clusterAgentUrl,
        clusterToken: process.env.CLUSTER_TOKEN || "",
        autoDiscover: opts.autoDiscover !== false,
      });

  if (bus && typeof bus.subscribe === "function") {
    bus.subscribe("pocketcloud/v1/gamepad/nodes/+", (msg) => {
      const gid = msg.topic.split("/").pop();
      if (!gid) return;
      if (!msg.payload) {
        mqttGamepad.nodesById.delete(gid);
      } else if (msg.json && typeof msg.json === "object") {
        mqttGamepad.nodesById.set(gid, msg.json);
      }
    });
    bus.subscribe("pocketcloud/v1/gamepad/route", (msg) => {
      if (msg.json && typeof msg.json === "object") {
        mqttGamepad.route = msg.json;
      }
    });
    bus.subscribe("pocketcloud/v1/gamepad/mode", (msg) => {
      if (msg.json && (msg.json.mode === "auto" || msg.json.mode === "manual")) {
        mqttGamepad.mode = msg.json.mode;
      }
    });
  }

  const rpc = opts.rpc || createRpcClient({ clusterAgentUrl });
  const discovery = createDiscoveryService({
    rpc,
    getMqttGamepadSnapshot: () => ({
      mode: mqttGamepad.mode,
      route: mqttGamepad.route,
      nodes: Array.from(mqttGamepad.nodesById.values()),
    }),
    cacheTtlMs: opts.cacheTtlMs !== undefined ? opts.cacheTtlMs : 45000,
  });
  const library = createLibraryService({ rpc, discovery });
  const orchestrator = createOrchestrator({
    rpc,
    discovery,
    bus,
    historyPath: opts.historyPath || null,
  });

  function serveStatic(relPath, res, req) {
    if (String(relPath || "").startsWith("/shared-ui/")) {
      return appKit.serveSharedUiAsset(__dirname, relPath.slice("/shared-ui/".length), res, req);
    }
    return appKit.serveStaticFile(PUBLIC_DIR, relPath === "/" || !relPath ? "index.html" : relPath, res, {
      req,
      cacheControl: "no-cache",
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      const rawPath = urlObj.pathname;

      if (basePath && (rawPath === "/" || rawPath === basePath)) {
        res.writeHead(302, { Location: `${basePath}/` });
        return res.end();
      }

      const p = stripBasePath(rawPath, basePath);

      if (p === "/api/health" && req.method === "GET") {
        const cached = discovery.getCached();
        return sendJson(res, 200, {
          ok: true,
          app: "game-caster",
          version: PKG_VERSION,
          nodeId,
          mqttConnected: Boolean(bus && bus.getSnapshot && bus.getSnapshot().connected),
          gameHostsCount: cached ? cached.gameHosts.length : null,
          displaysCount: cached ? cached.displays.length : null,
        });
      }

      if (p === "/api/overview" && req.method === "GET") {
        const force = urlObj.searchParams.get("refresh") === "1";
        const disc = await discovery.discover({ force });
        return sendJson(res, 200, {
          ok: true,
          version: PKG_VERSION,
          nodeId,
          activeSession: orchestrator.getActiveSession(),
          history: orchestrator.getHistory(),
          discovery: disc,
        });
      }

      if (p === "/api/discover" && req.method === "POST") {
        const disc = await discovery.discover({ force: true });
        return sendJson(res, 200, { ok: true, discovery: disc });
      }

      if (p === "/api/library/systems" && req.method === "GET") {
        const hostId = urlObj.searchParams.get("host") || null;
        const force = urlObj.searchParams.get("refresh") === "1";
        const out = await library.listSystems({ hostId, force });
        return sendJson(res, 200, out);
      }

      if (p === "/api/library/games" && req.method === "GET") {
        const hostId = urlObj.searchParams.get("host") || null;
        const system = urlObj.searchParams.get("system") || null;
        const q = urlObj.searchParams.get("q") || "";
        const sort = urlObj.searchParams.get("sort") || "saved";
        const limit = parseInt(urlObj.searchParams.get("limit") || "60", 10) || 60;
        const offset = parseInt(urlObj.searchParams.get("offset") || "0", 10) || 0;
        const force = urlObj.searchParams.get("refresh") === "1";
        const out = await library.queryGames({ hostId, system, q, sort, limit, offset, force });
        return sendJson(res, 200, out);
      }

      if (p === "/api/art" && req.method === "GET") {
        const hostId = urlObj.searchParams.get("host") || "";
        const relPath = urlObj.searchParams.get("path") || "";
        const art = await library.fetchBoxart({ hostId, relPath });
        res.writeHead(200, {
          "Content-Type": art.contentType,
          "Content-Length": String(art.buffer.length),
          "Cache-Control": "public, max-age=3600",
        });
        return res.end(art.buffer);
      }

      if (p === "/api/controllers" && req.method === "GET") {
        const disc = await discovery.discover({ force: true });
        return sendJson(res, 200, { ok: true, controllers: disc.controllers });
      }

      if (p === "/api/controllers/route" && req.method === "POST") {
        const body = await readJsonBody(req);
        const targetId = String(body.targetId || "").trim();
        if (!targetId) return sendJson(res, 400, { ok: false, error: "Missing targetId" });
        const results = await orchestrator.routeControllers(targetId, body.actor || "game-caster");
        discovery.invalidate();
        const disc = await discovery.discover({ force: true });
        return sendJson(res, 200, { ok: true, targetId, results, controllers: disc.controllers });
      }

      if (p === "/api/controllers/mode" && req.method === "POST") {
        const body = await readJsonBody(req);
        const mode = String(body.mode || "").trim().toLowerCase();
        if (mode !== "auto" && mode !== "manual") {
          return sendJson(res, 400, { ok: false, error: "mode must be 'auto' or 'manual'" });
        }
        const results = await orchestrator.setControllerMode(mode, body.actor || "game-caster");
        discovery.invalidate();
        const disc = await discovery.discover({ force: true });
        return sendJson(res, 200, { ok: true, mode, results, controllers: disc.controllers });
      }

      if (p === "/api/controllers/pair" && req.method === "POST") {
        const body = await readJsonBody(req);
        const receiverId = String(body.nodeId || "").trim();
        if (!receiverId) return sendJson(res, 400, { ok: false, error: "Missing nodeId" });
        const out = await orchestrator.pairController(receiverId, body.timeoutSec || 30);
        return sendJson(res, 202, { ok: true, ...out });
      }

      if (p === "/api/displays/pair" && req.method === "POST") {
        const body = await readJsonBody(req);
        const displayId = String(body.displayId || "").trim();
        const hostId = String(body.hostId || "").trim();
        if (!displayId || !hostId) {
          return sendJson(res, 400, { ok: false, error: "Missing displayId or hostId" });
        }
        const out = await orchestrator.pairDisplayToHost({ displayId, hostId });
        return sendJson(res, 200, out);
      }

      if (p === "/api/cast/recommend" && req.method === "POST") {
        const body = await readJsonBody(req);
        const disc = await discovery.discover();
        const recommendation = orchestrator.pickBestHost({
          game: body.game,
          displayId: body.displayId || null,
          discovery: disc,
        });
        return sendJson(res, 200, { ok: true, recommendation });
      }

      if (p === "/api/cast/launch" && req.method === "POST") {
        const body = await readJsonBody(req);
        const out = await orchestrator.launchCast({
          game: body.game,
          displayId: body.displayId,
          controllerTargetId: body.controllerTargetId || null,
          autoSelectHost: Boolean(body.autoSelectHost),
        });
        return sendJson(res, 200, out);
      }

      if (p === "/api/cast/stop" && req.method === "POST") {
        const body = await readJsonBody(req);
        const out = await orchestrator.stopCast({
          restoreKodi: body.restoreKodi !== false,
          restoreEmulationStation: Boolean(body.restoreEmulationStation),
        });
        return sendJson(res, 200, out);
      }

      if (req.method === "GET" || req.method === "HEAD") {
        return serveStatic(p, res, req);
      }

      return sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (err) {
      const code = err && err.statusCode ? err.statusCode : 500;
      return sendJson(res, code, { ok: false, error: err.message || "Internal error" });
    }
  });

  async function start() {
    if (bus && typeof bus.start === "function") bus.start();
    await new Promise((resolve) => server.listen(port, "0.0.0.0", resolve));
    const addr = server.address();
    console.log(`[game-caster] listening on http://0.0.0.0:${addr.port}${basePath || "/"} (node=${nodeId})`);
    return addr;
  }

  async function stop() {
    if (bus && typeof bus.stop === "function") bus.stop();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    start,
    stop,
    discovery,
    library,
    orchestrator,
  };
}

if (require.main === module) {
  const app = createGameCasterApp();
  app.start().catch((err) => {
    console.error("[game-caster] fatal:", err);
    process.exit(1);
  });
  const shutdown = () => {
    app.stop().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = {
  createGameCasterApp,
};
