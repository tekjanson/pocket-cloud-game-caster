"use strict";

const path = require("path");
const { b64PythonCmd, b64NodeCmd } = require("./rpc");

const SYSTEM_LABELS = {
  psx: "PlayStation (PS1)",
  n64: "Nintendo 64",
  snes: "Super Nintendo (SNES)",
  nes: "Nintendo (NES)",
  gba: "Game Boy Advance",
  gbc: "Game Boy Color",
  gb: "Game Boy",
  nds: "Nintendo DS",
  gc: "GameCube",
  dreamcast: "Sega Dreamcast",
  megadrive: "Sega Genesis / Mega Drive",
  "megadrive-japan": "Mega Drive (Japan)",
  mastersystem: "Sega Master System",
  gamegear: "Sega Game Gear",
  "mame-libretro": "Arcade (MAME)",
  fba: "Arcade (FBNeo)",
  neogeo: "Neo Geo",
  pcengine: "PC Engine / TurboGrafx-16",
  atari2600: "Atari 2600",
  atari7800: "Atari 7800",
  atarilynx: "Atari Lynx",
  ports: "Ports",
  sunshine: "Sunshine Stream Apps",
  steam: "Steam Library",
};

const POPULAR_RANK = {
  psx: 1,
  n64: 2,
  snes: 3,
  nes: 4,
  gba: 5,
  gc: 6,
  dreamcast: 7,
  megadrive: 8,
  "mame-libretro": 9,
  neogeo: 10,
  gb: 11,
  gbc: 12,
  sunshine: 13,
  steam: 14,
};

function decodeXmlEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractXmlTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? decodeXmlEntities(m[1].trim()) : "";
}

function parseGamelistXml(xmlText) {
  const byFile = new Map();
  const blocks = String(xmlText || "").match(/<game\b[^>]*>[\s\S]*?<\/game>/gi) || [];
  for (const blk of blocks) {
    const rawPath = extractXmlTag(blk, "path");
    if (!rawPath) continue;
    const base = path.posix.basename(rawPath.replace(/\\/g, "/"));
    const name = extractXmlTag(blk, "name");
    const desc = extractXmlTag(blk, "desc");
    const image = extractXmlTag(blk, "image");
    const genre = extractXmlTag(blk, "genre");
    const developer = extractXmlTag(blk, "developer");
    const publisher = extractXmlTag(blk, "publisher");
    const rating = extractXmlTag(blk, "rating");
    const players = extractXmlTag(blk, "players");
    byFile.set(base, {
      name,
      desc,
      image,
      genre,
      developer,
      publisher,
      rating,
      players,
    });
  }
  return byFile;
}

function parseSteamAcf(acfText) {
  const text = String(acfText || "");
  const getVal = (key) => {
    const m = text.match(new RegExp(`"${key}"\\s+"([^"]*)"`, "i"));
    return m ? m[1] : "";
  };
  const appId = getVal("appid");
  const name = getVal("name");
  const installdir = getVal("installdir");
  if (!appId || !name) return null;
  return { appId, name, installdir };
}

function isSafeRelImagePath(relPath) {
  if (!relPath || typeof relPath !== "string") return false;
  if (relPath.includes("\0") || relPath.includes("\\")) return false;
  if (relPath.startsWith("/")) return false;
  const parts = relPath.split("/");
  if (parts.some((p) => p === ".." || p === ".")) return false;
  const ext = path.posix.extname(relPath).toLowerCase();
  return ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp";
}

function buildRemoteSystemIndexPy(systemId) {
  return `
import json, os, xml.etree.ElementTree as ET

home = os.path.expanduser("~")
sys_id = ${JSON.stringify(systemId)}
rom_roots = [
    os.path.join(home, "RetroPie", "roms"),
    os.path.join(home, "steam-headless", "games", "roms"),
    os.path.join(home, "games-vault", "roms"),
]
skip_exts = set([".srm", ".xml", ".txt", ".bak", ".cfg", ".jpg", ".jpeg", ".png", ".mp4", ".webp", ".sav", ".oops"])

games = []
seen = set()
for rroot in rom_roots:
    sdir = os.path.join(rroot, sys_id)
    if not os.path.isdir(sdir):
        continue
    meta = {}
    gl = os.path.join(sdir, "gamelist.xml")
    if os.path.isfile(gl):
        try:
            tree = ET.parse(gl)
            root = tree.getroot()
            for g in root.findall("game"):
                gp = (g.findtext("path") or "").strip()
                if not gp:
                    continue
                bn = os.path.basename(gp.replace("\\\\", "/"))
                meta[bn] = {
                    "name": (g.findtext("name") or "").strip(),
                    "desc": (g.findtext("desc") or "").strip(),
                    "image": (g.findtext("image") or "").strip(),
                    "genre": (g.findtext("genre") or "").strip(),
                    "developer": (g.findtext("developer") or "").strip(),
                    "publisher": (g.findtext("publisher") or "").strip(),
                    "rating": (g.findtext("rating") or "").strip(),
                    "players": (g.findtext("players") or "").strip(),
                }
        except Exception:
            pass

    all_files = set()
    try:
        all_files = set(os.listdir(sdir))
    except Exception:
        pass

    for fn in sorted(all_files):
        if fn in seen:
            continue
        fp = os.path.join(sdir, fn)
        if not os.path.isfile(fp) or fn.startswith("."):
            continue
        low = fn.lower()
        if ".state" in low:
            continue
        stem, ext = os.path.splitext(fn)
        if ext.lower() in skip_exts:
            continue
        seen.add(fn)
        m = meta.get(fn) or {}
        title = m.get("name") or stem
        has_save = (stem + ".srm") in all_files or (stem + ".state") in all_files
        img = m.get("image") or ""
        art_rel = None
        if img:
            img_clean = img[2:] if img.startswith("./") else img
            cand = os.path.join(sdir, img_clean) if not img_clean.startswith("/") else img_clean
            if os.path.isfile(cand) and cand.startswith(home + "/"):
                art_rel = os.path.relpath(cand, home)
        if not art_rel:
            for sub in ("boxart", "downloaded_images", "images"):
                for iext in (".png", ".jpg"):
                    cand = os.path.join(sdir, sub, stem + iext)
                    if os.path.isfile(cand):
                        art_rel = os.path.relpath(cand, home)
                        break
                if art_rel:
                    break
        games.append({
            "system": sys_id,
            "filename": fn,
            "romPath": fp,
            "title": title,
            "description": (m.get("desc") or "")[:400],
            "genre": m.get("genre") or "",
            "developer": m.get("developer") or "",
            "publisher": m.get("publisher") or "",
            "rating": m.get("rating") or "",
            "players": m.get("players") or "",
            "hasSave": has_save,
            "artRelPath": art_rel,
        })

print("__GC_GAMES__" + json.dumps(games))
`.trim();
}

function buildRemoteSearchPy(query) {
  return `
import json, os, xml.etree.ElementTree as ET

home = os.path.expanduser("~")
rom_roots = [
    os.path.join(home, "RetroPie", "roms"),
    os.path.join(home, "steam-headless", "games", "roms"),
    os.path.join(home, "games-vault", "roms"),
]
q = ${JSON.stringify(String(query || "").toLowerCase())}
skip_exts = set([".srm", ".xml", ".txt", ".bak", ".cfg", ".jpg", ".jpeg", ".png", ".mp4", ".webp", ".sav", ".oops"])
matches = []
seen = set()

for roms_root in rom_roots:
    if not os.path.isdir(roms_root):
        continue
    for sys_id in sorted(os.listdir(roms_root)):
        sdir = os.path.join(roms_root, sys_id)
        if not os.path.isdir(sdir) or sys_id.startswith("."):
            continue
        try:
            all_files = set(os.listdir(sdir))
        except Exception:
            continue
        meta = {}
        gl = os.path.join(sdir, "gamelist.xml")
        if os.path.isfile(gl):
            try:
                tree = ET.parse(gl)
                for g in tree.getroot().findall("game"):
                    gp = (g.findtext("path") or "").strip()
                    if not gp:
                        continue
                    bn = os.path.basename(gp.replace("\\\\", "/"))
                    meta[bn] = {
                        "name": (g.findtext("name") or "").strip(),
                        "desc": (g.findtext("desc") or "").strip(),
                        "image": (g.findtext("image") or "").strip(),
                        "genre": (g.findtext("genre") or "").strip(),
                        "players": (g.findtext("players") or "").strip(),
                    }
            except Exception:
                pass
        for fn in sorted(all_files):
            if (sys_id, fn) in seen:
                continue
            fp = os.path.join(sdir, fn)
            if not os.path.isfile(fp) or fn.startswith("."):
                continue
            low = fn.lower()
            if ".state" in low:
                continue
            stem, ext = os.path.splitext(fn)
            if ext.lower() in skip_exts:
                continue
            m = meta.get(fn) or {}
            title = m.get("name") or stem
            if q and (q not in title.lower()) and (q not in fn.lower()) and (q not in sys_id.lower()):
                continue
            seen.add((sys_id, fn))
            has_save = (stem + ".srm") in all_files or (stem + ".state") in all_files
            art_rel = None
            img = m.get("image") or ""
            if img:
                img_clean = img[2:] if img.startswith("./") else img
                cand = os.path.join(sdir, img_clean) if not img_clean.startswith("/") else img_clean
                if os.path.isfile(cand) and cand.startswith(home + "/"):
                    art_rel = os.path.relpath(cand, home)
            if not art_rel:
                for sub in ("boxart", "downloaded_images", "images"):
                    for iext in (".png", ".jpg"):
                        cand = os.path.join(sdir, sub, stem + iext)
                        if os.path.isfile(cand):
                            art_rel = os.path.relpath(cand, home)
                            break
                    if art_rel:
                        break
            matches.append({
                "system": sys_id,
                "filename": fn,
                "romPath": fp,
                "title": title,
                "description": (m.get("desc") or "")[:400],
                "genre": m.get("genre") or "",
                "players": m.get("players") or "",
                "hasSave": has_save,
                "artRelPath": art_rel,
            })

matches.sort(key=lambda x: (0 if x.get("hasSave") else 1, x.get("title", "").lower()))
print("__GC_GAMES__" + json.dumps(matches[:150]))
`.trim();
}

function buildRemoteAndroidSystemIndexJs(systemId) {
  return `
const fs = require("fs");
const os = require("os");
const path = require("path");
const home = os.homedir();
const sysId = ${JSON.stringify(systemId)};
const sdir = path.join(home, "games-vault", "roms", sysId);
const skipExts = new Set([".srm", ".xml", ".txt", ".bak", ".cfg", ".jpg", ".jpeg", ".png", ".mp4", ".webp", ".sav", ".oops"]);
const decode = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const tag = (b, t) => { const m = b.match(new RegExp("<" + t + ">([\\\\s\\\\S]*?)</" + t + ">", "i")); return m ? decode(m[1].trim()) : ""; };
const meta = new Map();
const gl = path.join(sdir, "gamelist.xml");
if (fs.existsSync(gl)) {
  try {
    const xml = fs.readFileSync(gl, "utf8");
    for (const blk of (xml.match(/<game\\b[^>]*>[\\s\\S]*?<\\/game>/gi) || [])) {
      const rp = tag(blk, "path");
      if (!rp) continue;
      meta.set(path.basename(rp.replace(/\\\\/g, "/")), {
        name: tag(blk, "name"), desc: tag(blk, "desc"), image: tag(blk, "image"),
        genre: tag(blk, "genre"), developer: tag(blk, "developer"), publisher: tag(blk, "publisher"),
        rating: tag(blk, "rating"), players: tag(blk, "players"),
      });
    }
  } catch {}
}
const allFiles = fs.existsSync(sdir) ? fs.readdirSync(sdir).sort() : [];
const fileSet = new Set(allFiles);
const games = [];
for (const fn of allFiles) {
  if (fn.startsWith(".")) continue;
  const fp = path.join(sdir, fn);
  try { if (!fs.statSync(fp).isFile()) continue; } catch { continue; }
  const low = fn.toLowerCase();
  if (low.includes(".state")) continue;
  const ext = path.extname(fn);
  const stem = fn.slice(0, ext ? -ext.length : fn.length);
  if (skipExts.has(ext.toLowerCase())) continue;
  const m = meta.get(fn) || {};
  let artRel = null;
  const img = m.image || "";
  if (img) {
    const imgClean = img.startsWith("./") ? img.slice(2) : img;
    const cand = imgClean.startsWith("/") ? imgClean : path.join(sdir, imgClean);
    if (fs.existsSync(cand) && cand.startsWith(home + "/")) artRel = path.relative(home, cand).replace(/\\\\/g, "/");
  }
  if (!artRel) {
    for (const sub of ["boxart", "downloaded_images", "images"]) {
      for (const iext of [".png", ".jpg"]) {
        const cand = path.join(sdir, sub, stem + iext);
        if (fs.existsSync(cand)) { artRel = path.relative(home, cand).replace(/\\\\/g, "/"); break; }
      }
      if (artRel) break;
    }
  }
  games.push({
    system: sysId, filename: fn, romPath: fp, title: m.name || stem,
    description: (m.desc || "").slice(0, 400), genre: m.genre || "", developer: m.developer || "",
    publisher: m.publisher || "", rating: m.rating || "", players: m.players || "",
    hasSave: fileSet.has(stem + ".srm") || fileSet.has(stem + ".state"),
    artRelPath: artRel,
  });
}
console.log("__GC_GAMES__" + JSON.stringify(games));
`.trim();
}

function buildRemoteAndroidSearchJs(query) {
  return `
const fs = require("fs");
const os = require("os");
const path = require("path");
const home = os.homedir();
const romsRoot = path.join(home, "games-vault", "roms");
const q = ${JSON.stringify(String(query || "").toLowerCase())};
const skipExts = new Set([".srm", ".xml", ".txt", ".bak", ".cfg", ".jpg", ".jpeg", ".png", ".mp4", ".webp", ".sav", ".oops"]);
const decode = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const tag = (b, t) => { const m = b.match(new RegExp("<" + t + ">([\\\\s\\\\S]*?)</" + t + ">", "i")); return m ? decode(m[1].trim()) : ""; };
const matches = [];
if (fs.existsSync(romsRoot)) {
  for (const sysId of fs.readdirSync(romsRoot).sort()) {
    const sdir = path.join(romsRoot, sysId);
    try { if (!fs.statSync(sdir).isDirectory() || sysId.startsWith(".")) continue; } catch { continue; }
    const allFiles = fs.readdirSync(sdir).sort();
    const fileSet = new Set(allFiles);
    const meta = new Map();
    const gl = path.join(sdir, "gamelist.xml");
    if (fs.existsSync(gl)) {
      try {
        const xml = fs.readFileSync(gl, "utf8");
        for (const blk of (xml.match(/<game\\b[^>]*>[\\s\\S]*?<\\/game>/gi) || [])) {
          const rp = tag(blk, "path");
          if (!rp) continue;
          meta.set(path.basename(rp.replace(/\\\\/g, "/")), {
            name: tag(blk, "name"), desc: tag(blk, "desc"), image: tag(blk, "image"),
            genre: tag(blk, "genre"), players: tag(blk, "players"),
          });
        }
      } catch {}
    }
    for (const fn of allFiles) {
      if (fn.startsWith(".")) continue;
      const fp = path.join(sdir, fn);
      try { if (!fs.statSync(fp).isFile()) continue; } catch { continue; }
      if (fn.toLowerCase().includes(".state")) continue;
      const ext = path.extname(fn);
      const stem = fn.slice(0, ext ? -ext.length : fn.length);
      if (skipExts.has(ext.toLowerCase())) continue;
      const m = meta.get(fn) || {};
      const title = m.name || stem;
      if (q && !title.toLowerCase().includes(q) && !fn.toLowerCase().includes(q) && !sysId.toLowerCase().includes(q)) continue;
      matches.push({
        system: sysId, filename: fn, romPath: fp, title,
        description: (m.desc || "").slice(0, 400), genre: m.genre || "", players: m.players || "",
        hasSave: fileSet.has(stem + ".srm") || fileSet.has(stem + ".state"), artRelPath: null,
      });
    }
  }
}
console.log("__GC_GAMES__" + JSON.stringify(matches.slice(0, 150)));
`.trim();
}

const REMOTE_STEAM_PY = `
import glob, json, os, re

home = os.path.expanduser("~")
roots = [
    os.path.join(home, "steam-headless", "home", ".local", "share", "Steam", "steamapps"),
    os.path.join(home, ".steam", "steam", "steamapps"),
    os.path.join(home, ".local", "share", "Steam", "steamapps"),
    os.path.join(home, "Library", "Application Support", "Steam", "steamapps"),
]
games = []
seen_ids = set()
for sr in roots:
    if not os.path.isdir(sr):
        continue
    for acf in sorted(glob.glob(os.path.join(sr, "appmanifest_*.acf"))):
        try:
            txt = open(acf, "r", errors="replace").read()
            aid = re.search(r'"appid"\\s+"([^"]+)"', txt)
            nm = re.search(r'"name"\\s+"([^"]+)"', txt)
            if aid and nm and aid.group(1) not in seen_ids:
                seen_ids.add(aid.group(1))
                games.append({"appId": aid.group(1), "title": nm.group(1)})
        except Exception:
            pass
print("__GC_STEAM__" + json.dumps(games))
`.trim();

function extractTagJson(stdout, marker) {
  const raw = String(stdout || "");
  const idx = raw.lastIndexOf(marker);
  if (idx < 0) return [];
  const line = raw.slice(idx + marker.length).trim().split(/\r?\n/)[0].trim();
  return JSON.parse(line || "[]");
}

function createLibraryService({ rpc, discovery, cacheTtlMs = 10 * 60 * 1000 } = {}) {
  const systemCache = new Map();
  const steamCache = new Map();
  const artCache = new Map();
  const MAX_ART_CACHE = 64;

  async function findNode(hostId) {
    const nodes = await rpc.getClusterNodes();
    return nodes.find((n) => n.nodeId === hostId) || null;
  }

  async function listSystems({ hostId = null, force = false } = {}) {
    const disc = await discovery.discover({ force });
    const bySystem = new Map();

    for (const gh of disc.gameHosts || []) {
      if (hostId && gh.nodeId !== hostId) continue;

      for (const s of (gh.retropie && gh.retropie.systems) || []) {
        const prev = bySystem.get(s.id) || {
          id: s.id,
          label: SYSTEM_LABELS[s.id] || s.id.toUpperCase(),
          sourceType: "retropie",
          count: 0,
          hosts: [],
        };
        prev.count += s.count || 0;
        if (!prev.hosts.includes(gh.nodeId)) prev.hosts.push(gh.nodeId);
        bySystem.set(s.id, prev);
      }

      if (gh.sunshine && Array.isArray(gh.sunshine.apps) && gh.sunshine.apps.length) {
        const prev = bySystem.get("sunshine") || {
          id: "sunshine",
          label: SYSTEM_LABELS.sunshine,
          sourceType: "sunshine",
          count: 0,
          hosts: [],
        };
        prev.count += gh.sunshine.apps.length;
        if (!prev.hosts.includes(gh.nodeId)) prev.hosts.push(gh.nodeId);
        bySystem.set("sunshine", prev);
      }

      if (gh.steam && gh.steam.present && gh.steam.gamesCount > 0) {
        const prev = bySystem.get("steam") || {
          id: "steam",
          label: SYSTEM_LABELS.steam,
          sourceType: "steam",
          count: 0,
          hosts: [],
        };
        prev.count += gh.steam.gamesCount;
        if (!prev.hosts.includes(gh.nodeId)) prev.hosts.push(gh.nodeId);
        bySystem.set("steam", prev);
      }
    }

    const list = Array.from(bySystem.values()).sort((a, b) => {
      const ra = POPULAR_RANK[a.id] || 999;
      const rb = POPULAR_RANK[b.id] || 999;
      if (ra !== rb) return ra - rb;
      if (b.count !== a.count) return b.count - a.count;
      return a.label.localeCompare(b.label);
    });

    return { ok: true, systems: list, scannedAt: disc.scannedAt };
  }

  async function fetchHostSystemGames(host, systemId, force = false) {
    const cacheKey = `${host.nodeId}:${systemId}`;
    const hit = systemCache.get(cacheKey);
    if (!force && hit && Date.now() - hit.at < cacheTtlMs) {
      return hit.games;
    }
    const node = await findNode(host.nodeId);
    if (!node) return [];
    const cmd =
      node.platform === "android" || host.platform === "android"
        ? b64NodeCmd(buildRemoteAndroidSystemIndexJs(systemId))
        : b64PythonCmd(buildRemoteSystemIndexPy(systemId));
    const res = await rpc.execOnNode(node, cmd, 15000);
    const rawList = extractTagJson(res.stdout, "__GC_GAMES__");
    const games = rawList.map((g) => ({
      id: `${host.nodeId}:retropie:${systemId}:${g.filename}`,
      hostId: host.nodeId,
      hostLabel: host.label,
      hostTier: host.tier || "sbc",
      sourceType: "retropie",
      system: systemId,
      systemLabel: SYSTEM_LABELS[systemId] || systemId.toUpperCase(),
      title: g.title || g.filename,
      filename: g.filename,
      romPath: g.romPath,
      description: g.description || "",
      genre: g.genre || "",
      developer: g.developer || "",
      publisher: g.publisher || "",
      rating: g.rating || "",
      players: g.players || "",
      hasSave: Boolean(g.hasSave),
      artRelPath: g.artRelPath || null,
    }));
    systemCache.set(cacheKey, { at: Date.now(), games });
    return games;
  }

  async function fetchHostSteamGames(host, force = false) {
    const hit = steamCache.get(host.nodeId);
    if (!force && hit && Date.now() - hit.at < cacheTtlMs) {
      return hit.games;
    }
    const node = await findNode(host.nodeId);
    if (!node) return [];
    const cmd = b64PythonCmd(REMOTE_STEAM_PY);
    const res = await rpc.execOnNode(node, cmd, 10000);
    const rawList = extractTagJson(res.stdout, "__GC_STEAM__");
    const games = rawList.map((g) => ({
      id: `${host.nodeId}:steam:${g.appId}`,
      hostId: host.nodeId,
      hostLabel: host.label,
      hostTier: host.tier || "pc-gpu",
      sourceType: "steam",
      system: "steam",
      systemLabel: SYSTEM_LABELS.steam,
      title: g.title,
      appId: g.appId,
      description: "Steam PC/Linux game",
      hasSave: false,
      artRelPath: null,
    }));
    steamCache.set(host.nodeId, { at: Date.now(), games });
    return games;
  }

  async function queryGames({
    hostId = null,
    system = null,
    q = "",
    sort = "saved",
    limit = 60,
    offset = 0,
    force = false,
  } = {}) {
    const disc = await discovery.discover({ force });
    const hosts = (disc.gameHosts || []).filter((h) => !hostId || h.nodeId === hostId);
    const queryLower = String(q || "").trim().toLowerCase();
    const sysFilter = system && system !== "all" ? String(system).trim() : null;

    let collected = [];

    if (sysFilter === "sunshine") {
      for (const h of hosts) {
        for (const app of (h.sunshine && h.sunshine.apps) || []) {
          collected.push({
            id: `${h.nodeId}:sunshine:${app.name}`,
            hostId: h.nodeId,
            hostLabel: h.label,
            hostTier: h.tier || "sbc",
            sourceType: "sunshine",
            system: "sunshine",
            systemLabel: SYSTEM_LABELS.sunshine,
            title: app.name,
            appName: app.name,
            description: `Stream '${app.name}' directly from ${h.label}`,
            hasSave: false,
            artRelPath: null,
          });
        }
      }
    } else if (sysFilter === "steam") {
      const lists = await Promise.all(
        hosts.filter((h) => h.steam && h.steam.present).map((h) => fetchHostSteamGames(h, force).catch(() => []))
      );
      collected = lists.flat();
    } else if (sysFilter) {
      const lists = await Promise.all(
        hosts
          .filter((h) => ((h.retropie && h.retropie.systems) || []).some((s) => s.id === sysFilter))
          .map((h) => fetchHostSystemGames(h, sysFilter, force).catch(() => []))
      );
      collected = lists.flat();
    } else if (queryLower) {
      for (const h of hosts) {
        for (const app of (h.sunshine && h.sunshine.apps) || []) {
          collected.push({
            id: `${h.nodeId}:sunshine:${app.name}`,
            hostId: h.nodeId,
            hostLabel: h.label,
            hostTier: h.tier || "sbc",
            sourceType: "sunshine",
            system: "sunshine",
            systemLabel: SYSTEM_LABELS.sunshine,
            title: app.name,
            appName: app.name,
            description: `Stream '${app.name}' directly from ${h.label}`,
            hasSave: false,
            artRelPath: null,
          });
        }
      }
      const rpSearchLists = await Promise.all(
        hosts
          .filter((h) => h.retropie && h.retropie.present)
          .map(async (h) => {
            try {
              const node = await findNode(h.nodeId);
              if (!node) return [];
              const cmd =
                node.platform === "android" || h.platform === "android"
                  ? b64NodeCmd(buildRemoteAndroidSearchJs(queryLower))
                  : b64PythonCmd(buildRemoteSearchPy(queryLower));
              const res = await rpc.execOnNode(node, cmd, 15000);
              const rawList = extractTagJson(res.stdout, "__GC_GAMES__");
              return rawList.map((g) => ({
                id: `${h.nodeId}:retropie:${g.system}:${g.filename}`,
                hostId: h.nodeId,
                hostLabel: h.label,
                hostTier: h.tier || "sbc",
                sourceType: "retropie",
                system: g.system,
                systemLabel: SYSTEM_LABELS[g.system] || g.system.toUpperCase(),
                title: g.title || g.filename,
                filename: g.filename,
                romPath: g.romPath,
                description: g.description || "",
                genre: g.genre || "",
                players: g.players || "",
                hasSave: Boolean(g.hasSave),
                artRelPath: g.artRelPath || null,
              }));
            } catch {
              return [];
            }
          })
      );
      collected = collected.concat(rpSearchLists.flat());
      const steamLists = await Promise.all(
        hosts.filter((h) => h.steam && h.steam.present).map((h) => fetchHostSteamGames(h, force).catch(() => []))
      );
      collected = collected.concat(steamLists.flat());
    } else {
      const sysRes = await listSystems({ hostId, force });
      const firstRp = (sysRes.systems || []).find((s) => s.sourceType === "retropie");
      if (firstRp) {
        const lists = await Promise.all(
          hosts
            .filter((h) => ((h.retropie && h.retropie.systems) || []).some((s) => s.id === firstRp.id))
            .map((h) => fetchHostSystemGames(h, firstRp.id, force).catch(() => []))
        );
        collected = lists.flat();
      }
      for (const h of hosts) {
        for (const app of (h.sunshine && h.sunshine.apps) || []) {
          collected.push({
            id: `${h.nodeId}:sunshine:${app.name}`,
            hostId: h.nodeId,
            hostLabel: h.label,
            hostTier: h.tier || "sbc",
            sourceType: "sunshine",
            system: "sunshine",
            systemLabel: SYSTEM_LABELS.sunshine,
            title: app.name,
            appName: app.name,
            description: `Stream '${app.name}' directly from ${h.label}`,
            hasSave: false,
            artRelPath: null,
          });
        }
      }
    }

    if (queryLower) {
      collected = collected.filter(
        (g) =>
          String(g.title || "").toLowerCase().includes(queryLower) ||
          String(g.filename || "").toLowerCase().includes(queryLower) ||
          String(g.system || "").toLowerCase().includes(queryLower) ||
          String(g.systemLabel || "").toLowerCase().includes(queryLower)
      );
    }

    if (sort === "az") {
      collected.sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
    } else {
      collected.sort((a, b) => {
        if (a.hasSave !== b.hasSave) return a.hasSave ? -1 : 1;
        if (Boolean(a.artRelPath) !== Boolean(b.artRelPath)) return a.artRelPath ? -1 : 1;
        return String(a.title || "").localeCompare(String(b.title || ""));
      });
    }

    const total = collected.length;
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 60));
    return {
      ok: true,
      total,
      offset: safeOffset,
      limit: safeLimit,
      games: collected.slice(safeOffset, safeOffset + safeLimit),
    };
  }

  async function fetchBoxart({ hostId, relPath }) {
    if (!hostId || !isSafeRelImagePath(relPath)) {
      throw Object.assign(new Error("Invalid boxart host or path"), { statusCode: 400 });
    }
    const key = `${hostId}:${relPath}`;
    const hit = artCache.get(key);
    if (hit) {
      artCache.delete(key);
      artCache.set(key, hit);
      return hit;
    }
    const node = await findNode(hostId);
    if (!node) {
      throw Object.assign(new Error(`Unknown host '${hostId}'`), { statusCode: 404 });
    }
    const buf = await rpc.readNodeFileBase64(node, relPath, 10000);
    const ext = path.posix.extname(relPath).toLowerCase();
    const contentType =
      ext === ".jpg" || ext === ".jpeg"
        ? "image/jpeg"
        : ext === ".webp"
          ? "image/webp"
          : "image/png";
    const entry = { buffer: buf, contentType };
    if (buf.length <= 2 * 1024 * 1024) {
      if (artCache.size >= MAX_ART_CACHE) {
        const oldest = artCache.keys().next().value;
        artCache.delete(oldest);
      }
      artCache.set(key, entry);
    }
    return entry;
  }

  return {
    SYSTEM_LABELS,
    listSystems,
    queryGames,
    fetchBoxart,
  };
}

module.exports = {
  SYSTEM_LABELS,
  parseGamelistXml,
  parseSteamAcf,
  isSafeRelImagePath,
  createLibraryService,
};
