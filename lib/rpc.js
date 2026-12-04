"use strict";

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const HOME = process.env.HOME || os.homedir();

function parseEnvFile(filePath) {
  const out = {};
  try {
    if (!fs.existsSync(filePath)) return out;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      const k = trimmed.slice(0, eq).trim();
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      out[k] = v;
    }
  } catch {}
  return out;
}

function loadConfigEnv() {
  const nodeEnv = parseEnvFile(path.join(HOME, ".cluster", "node.env"));
  const homeClusterEnv = parseEnvFile(path.join(HOME, ".cluster", "cluster.env"));
  return {
    agentPort: parseInt(process.env.AGENT_PORT || nodeEnv.AGENT_PORT || nodeEnv.PORT || "8080", 10) || 8080,
    clusterToken: (
      process.env.CLUSTER_TOKEN ||
      nodeEnv.CLUSTER_TOKEN ||
      homeClusterEnv.CLUSTER_TOKEN ||
      ""
    ).trim(),
    selfNodeId: (process.env.NODE_ID || nodeEnv.NODE_ID || os.hostname().replace(/\.local$/i, "")).trim(),
  };
}

function httpRequestJson(urlStr, { method = "GET", headers = {}, body = null, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch (err) {
      return reject(err);
    }
    const reqHeaders = { Accept: "application/json", ...headers };
    let payload = null;
    if (body !== null && body !== undefined && method !== "GET" && method !== "HEAD") {
      payload = typeof body === "string" ? body : JSON.stringify(body);
      if (!reqHeaders["Content-Type"]) reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = String(Buffer.byteLength(payload));
    }
    const req = http.request(
      u,
      { method, headers: reqHeaders, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data = text;
          try {
            data = text ? JSON.parse(text) : {};
          } catch {}
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            data,
          });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error(`Request timed out after ${timeoutMs}ms (${urlStr})`)));
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function b64PythonCmd(pySrc) {
  const b64 = Buffer.from(String(pySrc || ""), "utf8").toString("base64");
  return `python3 -c 'import base64; exec(base64.b64decode("${b64}").decode("utf-8"))'`;
}

function b64NodeCmd(jsSource) {
  const b64 = Buffer.from(String(jsSource || ""), "utf8").toString("base64");
  return `node -e 'eval(Buffer.from("${b64}","base64").toString("utf8"))'`;
}

function createRpcClient(opts = {}) {
  const cfg = loadConfigEnv();
  const clusterAgentUrl = (opts.clusterAgentUrl || process.env.CLUSTER_AGENT_URL || `http://127.0.0.1:${cfg.agentPort}`).replace(/\/+$/, "");
  const peersFile = opts.peersFile || path.join(HOME, ".cluster", "peers.json");
  const clusterToken = opts.clusterToken !== undefined ? opts.clusterToken : cfg.clusterToken;
  const selfNodeId = opts.selfNodeId || cfg.selfNodeId;
  const gamepadPort = opts.gamepadPort || 47822;

  function authHeaders() {
    return clusterToken ? { "X-Cluster-Token": clusterToken } : {};
  }

  function resolveNodeHost(node) {
    if (!node) return null;
    if (node.nodeId === selfNodeId) return "127.0.0.1";
    if (node.lanIp && node.lanIp !== "unknown") return node.lanIp;
    if (node.hostname) return node.hostname;
    if (node.tailscaleIp) return node.tailscaleIp;
    return null;
  }

  async function getClusterNodes() {
    try {
      const res = await httpRequestJson(`${clusterAgentUrl}/api/cluster/overview`, {
        headers: authHeaders(),
        timeoutMs: 4500,
      });
      if (res.ok && res.data && Array.isArray(res.data.nodes)) {
        return res.data.nodes.map((n) => {
          const st = n.status || {};
          return {
            nodeId: n.nodeId,
            alias: n.alias || n.nodeId,
            online: Boolean(n.online),
            platform: st.platform || n.platform || (String(n.nodeId || "").startsWith("android-") ? "android" : "linux"),
            osName: st.osName || st.model || n.model || null,
            lanIp: st.lanIp || n.lanIp || null,
            tailscaleIp: st.tailscaleIp || n.tailscaleIp || null,
            hostname: st.hostname || n.hostname || null,
            port: st.port || n.port || 8080,
            roles: Array.isArray(st.roles) ? st.roles : Array.isArray(n.roles) ? n.roles : [],
            capabilities: Array.isArray(st.capabilities) ? st.capabilities : Array.isArray(n.capabilities) ? n.capabilities : [],
          };
        });
      }
    } catch {}

    try {
      if (fs.existsSync(peersFile)) {
        const parsed = JSON.parse(fs.readFileSync(peersFile, "utf8"));
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.peers) ? parsed.peers : Array.isArray(parsed.nodes) ? parsed.nodes : [];
        return list.map((p) => ({
          nodeId: p.nodeId || p.id,
          alias: p.alias || p.nodeId || p.id,
          online: p.online !== false,
          platform: p.platform || (String(p.nodeId || p.id || "").startsWith("android-") ? "android" : "linux"),
          osName: p.osName || p.model || null,
          lanIp: p.lanIp || null,
          tailscaleIp: p.tailscaleIp || null,
          hostname: p.hostname || p.mdnsHost || null,
          port: p.port || p.agentPort || 8080,
          roles: Array.isArray(p.roles) ? p.roles : [],
          capabilities: Array.isArray(p.capabilities) ? p.capabilities : [],
        }));
      }
    } catch {}

    return [];
  }

  async function execOnNode(node, command, timeoutMs = 15000) {
    const host = resolveNodeHost(node);
    if (!host) throw new Error(`No reachable host for node '${node && node.nodeId}'`);
    const port = node.port || 8080;
    const res = await httpRequestJson(`http://${host}:${port}/api/exec`, {
      method: "POST",
      headers: authHeaders(),
      body: { command, timeoutMs },
      timeoutMs: timeoutMs + 3000,
    });
    if (!res.ok) {
      throw new Error(`Node ${node.nodeId} /api/exec HTTP ${res.status}: ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async function readNodeFileBase64(node, relPath, timeoutMs = 10000) {
    const host = resolveNodeHost(node);
    if (!host) throw new Error(`No reachable host for node '${node && node.nodeId}'`);
    const port = node.port || 8080;
    const url = `http://${host}:${port}/api/files?path=${encodeURIComponent(relPath)}&encoding=base64`;
    const res = await httpRequestJson(url, {
      method: "GET",
      headers: authHeaders(),
      timeoutMs,
    });
    if (!res.ok || !res.data || typeof res.data.content !== "string") {
      throw new Error(`File read failed on ${node.nodeId} (${res.status}): ${relPath}`);
    }
    return Buffer.from(res.data.content, "base64");
  }

  async function gamepadRequest(node, method, subPath, body = null, timeoutMs = 3500) {
    const host = resolveNodeHost(node);
    if (!host) throw new Error(`No reachable host for node '${node && node.nodeId}'`);
    const url = `http://${host}:${gamepadPort}${subPath.startsWith("/") ? subPath : "/" + subPath}`;
    return await httpRequestJson(url, {
      method,
      headers: authHeaders(),
      body,
      timeoutMs,
    });
  }

  return {
    selfNodeId,
    clusterAgentUrl,
    gamepadPort,
    resolveNodeHost,
    getClusterNodes,
    execOnNode,
    readNodeFileBase64,
    gamepadRequest,
  };
}

module.exports = {
  loadConfigEnv,
  httpRequestJson,
  b64PythonCmd,
  b64NodeCmd,
  createRpcClient,
};
