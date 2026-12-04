"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { b64PythonCmd, b64NodeCmd } = require("./rpc");

function shellQuote(val) {
  return `'${String(val || "").replace(/'/g, `'\\''`)}'`;
}

function buildMoonlightStartCmd({ moonlightCmdPath, moonlightGlobalConf = null, streamApp, hostIp }) {
  const isQt = path.basename(String(moonlightCmdPath || "")) === "moonlight-qt" || String(moonlightCmdPath || "").includes("moonlight-qt");
  const streamLine = isQt
    ? `nohup ${shellQuote(moonlightCmdPath)} stream ${shellQuote(hostIp)} ${shellQuote(streamApp)} >/tmp/game-caster-moonlight.log 2>&1 </dev/null &`
    : `nohup ${shellQuote(moonlightCmdPath)} stream ${moonlightGlobalConf ? `-config ${shellQuote(moonlightGlobalConf)} ` : ""}-app ${shellQuote(streamApp)} ${shellQuote(hostIp)} >/tmp/game-caster-moonlight.log 2>&1 </dev/null &`;

  return [
    "pkill -TERM -f '[a]utostart\\.sh' 2>/dev/null || true",
    'for p in kodi-standalone kodi kodi.bin kodi.bin_v7 emulationstatio moonlight moonlight-qt; do pkill -TERM -x "$p" 2>/dev/null || true; done',
    "for i in 1 2 3 4 5; do pgrep -x '(kodi\\.bin_v7|kodi\\.bin|kodi|moonlight|moonlight-qt)' >/dev/null || break; sleep 1; done",
    'for p in kodi.bin_v7 kodi.bin moonlight moonlight-qt; do pkill -KILL -x "$p" 2>/dev/null || true; done',
    streamLine,
    "sleep 2",
  ].join("\n");
}

function buildMoonlightStopCmd({ restoreKodi = false } = {}) {
  const lines = [
    'for p in moonlight moonlight-qt; do pkill -TERM -x "$p" 2>/dev/null || true; done',
    "for i in 1 2 3 4; do pgrep -x '(moonlight|moonlight-qt)' >/dev/null || break; sleep 1; done",
    'for p in moonlight moonlight-qt; do pkill -KILL -x "$p" 2>/dev/null || true; done',
  ];
  if (restoreKodi) {
    lines.push("nohup kodi-standalone >/dev/null 2>&1 </dev/null &");
    lines.push("sleep 1");
  }
  return lines.join("\n");
}

const HEAVY_SYSTEMS = new Set(["steam", "pc", "ps2", "gc", "wii", "3ds", "switch", "xbox"]);
const MID_SYSTEMS = new Set(["psx", "n64", "dreamcast", "psp", "pspminis", "nds", "segacd", "saturn", "arcade", "mame-libretro", "daphne"]);
const DOCKER_LIBRETRO_CORES = {
  nes: "nestopia_libretro.so",
  snes: "bsnes_mercury_performance_libretro.so",
  psx: "pcsx_rearmed_libretro.so",
  n64: "mupen64plus_next_libretro.so",
  dreamcast: "flycast_libretro.so",
  psp: "ppsspp_libretro.so",
  pspminis: "ppsspp_libretro.so",
  gba: "mgba_libretro.so",
  gb: "gambatte_libretro.so",
  gbc: "gambatte_libretro.so",
  nds: "desmume2015_libretro.so",
  atari2600: "stella2014_libretro.so",
  atari7800: "prosystem_libretro.so",
  atarilynx: "handy_libretro.so",
  pcengine: "mednafen_pce_fast_libretro.so",
  ngp: "mednafen_ngp_libretro.so",
  ngpc: "mednafen_ngp_libretro.so",
  wswan: "mednafen_wswan_libretro.so",
  vb: "mednafen_vb_libretro.so",
};

function pickBestHost({ game, displayId = null, discovery = null } = {}) {
  const fallbackHostId = (game && game.hostId) || null;
  const hosts = (discovery && Array.isArray(discovery.gameHosts) ? discovery.gameHosts : []) || [];
  if (!game || !hosts.length) {
    return { hostId: fallbackHostId, tier: "sbc", reason: "fallback-no-hosts" };
  }

  const sysLower = String(game.system || "").toLowerCase();
  const srcType = String(game.sourceType || "retropie").toLowerCase();

  const candidates = hosts.filter((h) => {
    if (!h || !h.online) return false;
    if (srcType === "steam") {
      return Boolean((h.steam && h.steam.present) || h.nodeId === game.hostId);
    }
    if (srcType === "sunshine") {
      const appName = String(game.appName || game.title || "").toLowerCase();
      return Boolean(
        ((h.sunshine && Array.isArray(h.sunshine.apps)) || []).some((a) => String(a.name || "").toLowerCase() === appName) ||
        h.nodeId === game.hostId
      );
    }
    const hasSys = ((h.retropie && h.retropie.systems) || []).some((s) => String(s.id || "").toLowerCase() === sysLower);
    if (!hasSys) return false;
    if (h.platform === "android") {
      const hasEmu = Array.isArray(h.emulators) && h.emulators.length > 0;
      return hasEmu || h.nodeId === game.hostId;
    }
    return true;
  });

  if (!candidates.length) {
    return { hostId: fallbackHostId, tier: game.hostTier || "sbc", reason: "fallback-original-host" };
  }

  const isHeavy = srcType === "steam" || HEAVY_SYSTEMS.has(sysLower);
  const isMid = MID_SYSTEMS.has(sysLower);

  let best = null;
  let bestScore = -1;
  let bestReason = "scored";

  for (const h of candidates) {
    const tier = h.tier || "sbc";
    const hasEmu = Array.isArray(h.emulators) && h.emulators.length > 0;
    let score = 0;

    if (isHeavy) {
      if (tier === "pc-gpu") {
        score = 100 + (h.sunshine && h.sunshine.running ? 20 : 0);
      } else if (tier === "android-flagship" && hasEmu) {
        score = 60;
      } else if (tier === "sbc") {
        score = 30;
      } else {
        score = 20;
      }
    } else if (isMid) {
      if (tier === "pc-gpu") {
        score = 90 + (h.sunshine && h.sunshine.running ? 10 : 0);
      } else if (tier === "android-flagship" && hasEmu) {
        score = 75;
      } else if (tier === "sbc") {
        score = 60;
      } else {
        score = 30;
      }
    } else {
      if (displayId && h.nodeId === displayId) {
        score = 100;
      } else if (tier === "pc-gpu") {
        score = 80;
      } else if (tier === "sbc") {
        score = 75;
      } else if (tier === "android-flagship" && hasEmu) {
        score = 65;
      } else {
        score = 25;
      }
    }

    if (h.nodeId === game.hostId) {
      score += 5;
    }

    if (score > bestScore) {
      bestScore = score;
      best = h;
      bestReason = isHeavy
        ? `heavy-${tier}`
        : isMid
          ? `mid-${tier}`
          : displayId && h.nodeId === displayId
            ? "local-display"
            : `classic-${tier}`;
    }
  }

  return best
    ? { hostId: best.nodeId, tier: best.tier || "sbc", reason: bestReason, score: bestScore }
    : { hostId: fallbackHostId, tier: "sbc", reason: "fallback-unscored" };
}

function createOrchestrator({ rpc, discovery, bus = null, historyPath = null } = {}) {
  const histFile = historyPath || path.join(os.homedir(), ".cluster", "game-caster-history.json");
  let activeSession = null;

  function loadHistory() {
    try {
      if (fs.existsSync(histFile)) {
        const parsed = JSON.parse(fs.readFileSync(histFile, "utf8"));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  }

  function recordHistory(entry) {
    try {
      const list = loadHistory().filter((x) => x && x.id !== entry.id);
      list.unshift(entry);
      const trimmed = list.slice(0, 24);
      fs.mkdirSync(path.dirname(histFile), { recursive: true });
      fs.writeFileSync(histFile, JSON.stringify(trimmed, null, 2));
    } catch {}
  }

  async function findNode(nodeId) {
    const nodes = await rpc.getClusterNodes();
    return nodes.find((n) => n.nodeId === nodeId) || null;
  }

  async function routeControllers(targetId, actor = "game-caster") {
    const disc = await discovery.discover();
    const gpNodes = (disc.controllers && disc.controllers.nodes) || [];
    const clusterNodes = await rpc.getClusterNodes();
    const results = [];
    for (const gn of gpNodes) {
      const node = clusterNodes.find((n) => n.nodeId === gn.nodeId);
      if (!node) continue;
      try {
        const res = await rpc.gamepadRequest(node, "POST", "/route", { targetId, actor, propagate: true }, 3500);
        results.push({ nodeId: node.nodeId, ok: res.ok });
      } catch (err) {
        results.push({ nodeId: node.nodeId, ok: false, error: err.message });
      }
    }
    return results;
  }

  async function setControllerMode(mode, actor = "game-caster") {
    const disc = await discovery.discover();
    const gpNodes = (disc.controllers && disc.controllers.nodes) || [];
    const clusterNodes = await rpc.getClusterNodes();
    const results = [];
    for (const gn of gpNodes) {
      const node = clusterNodes.find((n) => n.nodeId === gn.nodeId);
      if (!node) continue;
      try {
        const res = await rpc.gamepadRequest(node, "POST", "/mode", { mode, actor, propagate: true }, 3500);
        results.push({ nodeId: node.nodeId, ok: res.ok });
      } catch (err) {
        results.push({ nodeId: node.nodeId, ok: false, error: err.message });
      }
    }
    return results;
  }

  async function pairController(nodeId, timeoutSec = 30) {
    const node = await findNode(nodeId);
    if (!node) throw Object.assign(new Error(`Unknown receiver node '${nodeId}'`), { statusCode: 404 });
    const res = await rpc.gamepadRequest(node, "POST", "/bt/pair", { timeoutSec }, 5000);
    if (!res.ok) {
      throw Object.assign(new Error((res.data && res.data.error) || "Pairing trigger failed"), { statusCode: 500 });
    }
    return res.data;
  }

  async function pairDisplayToHost({ displayId, hostId }) {
    const displayNode = await findNode(displayId);
    const hostNode = await findNode(hostId);
    if (!displayNode || !hostNode) {
      throw Object.assign(new Error(`Invalid display '${displayId}' or host '${hostId}'`), { statusCode: 404 });
    }
    const disc = await discovery.discover();
    const hostInfo = (disc.gameHosts || []).find((h) => h.nodeId === hostId);
    const isDockerSteam = Boolean(hostInfo && hostInfo.isDockerSteam);
    const statePath =
      (hostInfo && hostInfo.sunshineStatePath) ||
      (isDockerSteam ? "~/steam-headless/home/.config/sunshine/sunshine_state.json" : "~/.config/sunshine/sunshine_state.json");

    const certRes = await rpc.execOnNode(displayNode, "base64 -w0 /opt/retropie/configs/all/moonlight/client.pem", 6000);
    const m = String(certRes.stdout || "").match(/[A-Za-z0-9+/=]{200,}/);
    if (!m) {
      throw Object.assign(new Error(`Could not read Moonlight client.pem on '${displayId}'`), { statusCode: 500 });
    }
    const certB64 = m[0];
    const py = `
import base64, json, os, shutil, uuid
cert = base64.b64decode(${JSON.stringify(certB64)}).decode("utf-8")
raw_path = ${JSON.stringify(statePath)}
p = os.path.expanduser(raw_path)
if os.path.isfile(p) and not os.path.isfile(p + ".bak"):
    shutil.copy2(p, p + ".bak")
d = json.load(open(p, "r")) if os.path.isfile(p) else {}
root = d.setdefault("root", {})
root.setdefault("uniqueid", uuid.uuid4().hex[:16].upper())
devs = [x for x in root.setdefault("named_devices", []) if x.get("name") != ${JSON.stringify(displayId)}]
devs.append({"name": ${JSON.stringify(displayId)}, "cert": cert, "uuid": str(uuid.uuid4()).upper()})
root["named_devices"] = devs
os.makedirs(os.path.dirname(p), exist_ok=True)
with open(p, "w") as f:
    json.dump(d, f, indent=4)
print("PAIRED_OK")
`.trim();
    const restartCmd = isDockerSteam
      ? "docker restart steam-headless"
      : "XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart sunshine.service";
    await rpc.execOnNode(hostNode, `${b64PythonCmd(py)} && ${restartCmd}`, 15000);
    discovery.invalidate();
    return { ok: true, displayId, hostId, isDockerSteam };
  }

  async function launchCast({ game, displayId, controllerTargetId = null, autoSelectHost = false }) {
    if (!game || (!game.hostId && !autoSelectHost) || !game.sourceType) {
      throw Object.assign(new Error("Missing game descriptor (hostId, sourceType)"), { statusCode: 400 });
    }
    const disc = await discovery.discover();
    const steps = [];
    let effectiveHostId = game.hostId;
    let effectiveGame = game;

    if (autoSelectHost || game.hostId === "auto") {
      const rec = pickBestHost({ game, displayId, discovery: disc });
      if (rec && rec.hostId) {
        effectiveHostId = rec.hostId;
        effectiveGame = { ...game, hostId: rec.hostId };
        steps.push({ step: "pick_best_host", hostId: rec.hostId, tier: rec.tier, reason: rec.reason });
      }
    }

    const gameHost = (disc.gameHosts || []).find((h) => h.nodeId === effectiveHostId);
    if (!gameHost) {
      throw Object.assign(new Error(`Game host '${effectiveHostId}' is offline or not discovered`), { statusCode: 404 });
    }
    const targetDisplay = (disc.displays || []).find((d) => d.id === (displayId || gameHost.nodeId));
    if (!targetDisplay) {
      throw Object.assign(new Error(`Display target '${displayId}' is offline or not discovered`), { statusCode: 404 });
    }

    // Remap ROM path onto the selected host when auto-routed across hosts (e.g. game-host -> docker-host)
    if (effectiveGame.sourceType === "retropie" && effectiveGame.system && effectiveGame.romPath) {
      const hostRoots = Array.isArray(gameHost.romsRoots) ? gameHost.romsRoots : [];
      const sysLower = String(effectiveGame.system).toLowerCase();
      const sysEntry = ((gameHost.retropie && gameHost.retropie.systems) || []).find(
        (s) => String(s.id || "").toLowerCase() === sysLower
      );
      const pathOnHost = hostRoots.some((r) => String(effectiveGame.romPath).startsWith(String(r)));
      if ((effectiveHostId !== game.hostId || !pathOnHost) && sysEntry) {
        const rootDir = sysEntry.romsRoot || (gameHost.retropie && gameHost.retropie.romsRoot) || hostRoots[0];
        if (rootDir) {
          effectiveGame = {
            ...effectiveGame,
            romPath: path.posix.join(rootDir, sysEntry.id, path.posix.basename(effectiveGame.romPath)),
          };
          steps.push({ step: "remap_rom_path", hostId: gameHost.nodeId, romPath: effectiveGame.romPath });
        }
      }
    }

    const needsRemoteStream =
      gameHost.platform !== "android" &&
      ((targetDisplay.kind === "node" && targetDisplay.nodeId !== gameHost.nodeId && targetDisplay.canStreamMoonlight) ||
        targetDisplay.kind === "client-app");
    if (needsRemoteStream && gameHost.sunshine && gameHost.sunshine.needsSetup) {
      const hostStreamIp = gameHost.streamIp || gameHost.lanIp;
      const setupUrl = gameHost.webUiUrl || `https://${hostStreamIp}:8483`;
      throw Object.assign(
        new Error(`${gameHost.nodeId} Sunshine is waiting for one-time Steam Headless password setup at ${setupUrl}. Complete setup there, then retry Play.`),
        { statusCode: 409 }
      );
    }

    const hostNode = await findNode(gameHost.nodeId);
    // For Docker Steam + remote Moonlight, route Pocket Gamepad to the Moonlight Pi so Moonlight forwards Xbox 360 input into Sunshine
    const effectiveControllerTarget =
      controllerTargetId ||
      (gameHost.isDockerSteam && targetDisplay.kind === "node" && targetDisplay.nodeId !== gameHost.nodeId && targetDisplay.canStreamMoonlight
        ? targetDisplay.nodeId
        : gameHost.nodeId);

    // 1. Route controller directly to game host (or requested target)
    const gpResults = await routeControllers(effectiveControllerTarget, "game-caster");
    steps.push({ step: "route_controller", targetId: effectiveControllerTarget, results: gpResults });

    // 2. Ensure Moonlight <-> Sunshine pairing if streaming to another node
    if (
      targetDisplay.kind === "node" &&
      targetDisplay.nodeId !== gameHost.nodeId &&
      targetDisplay.canStreamMoonlight &&
      !(targetDisplay.pairedSunshineHosts || []).includes(gameHost.nodeId)
    ) {
      await pairDisplayToHost({ displayId: targetDisplay.nodeId, hostId: gameHost.nodeId });
      steps.push({ step: "pair_moonlight", displayId: targetDisplay.nodeId, hostId: gameHost.nodeId });
    }

    // 3. Launch game on gameHost
    let androidConnect = null;
    if (gameHost.platform === "android") {
      const installed = Array.isArray(gameHost.emulators) ? gameHost.emulators : [];
      const emuPkg =
        installed.find((p) => p === "com.retroarch.aarch64") ||
        installed.find((p) => p === "com.retroarch") ||
        installed.find((p) => p !== "com.limelight");
      if (!emuPkg) {
        throw Object.assign(
          new Error(`No emulator app installed on '${gameHost.nodeId}'. Install RetroArch or keep Auto (Best Host) enabled.`),
          { statusCode: 400 }
        );
      }
      const launchAndroidJs = `
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
let tok = "";
for (const fn of ["node.env", "cluster.env"]) {
  try {
    const txt = fs.readFileSync(path.join(os.homedir(), ".cluster", fn), "utf8");
    const m = txt.match(/^CLUSTER_TOKEN=(.*)$/m);
    if (m) { tok = m[1].trim().replace(/^["']|["']$/g, ""); break; }
  } catch {}
}
const payload = JSON.stringify({ package: ${JSON.stringify(emuPkg)} });
const req = http.request("http://127.0.0.1:8765/apps/launch", {
  method: "POST",
  headers: Object.assign({ "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }, tok ? { "X-Cluster-Token": tok } : {}),
  timeout: 4000,
}, (res) => {
  const chunks = [];
  res.on("data", (c) => chunks.push(c));
  res.on("end", () => { console.log("__GC_ANDROID_LAUNCH__" + Buffer.concat(chunks).toString("utf8")); });
});
req.on("error", (e) => { console.error(e.message); process.exit(1); });
req.write(payload);
req.end();
`.trim();
      await rpc.execOnNode(hostNode, b64NodeCmd(launchAndroidJs), 10000);
      steps.push({ step: "launch_android_emulator", hostId: gameHost.nodeId, packageName: emuPkg, romPath: effectiveGame.romPath || null });
      androidConnect = {
        hostIp: gameHost.lanIp,
        hostName: gameHost.label,
        appName: emuPkg,
        instructions: `Launched ${emuPkg} on ${gameHost.nodeId}. Load ROM from ${effectiveGame.romPath || "~/games-vault/roms"}.`,
      };
    } else if (effectiveGame.sourceType === "retropie") {
      if (!effectiveGame.system || !effectiveGame.romPath) {
        throw Object.assign(new Error("RetroPie game requires system and romPath"), { statusCode: 400 });
      }
      if (gameHost.isDockerSteam) {
        const mappedRom = String(effectiveGame.romPath).replace(/^.*\/steam-headless\/games\//, "/mnt/games/");
        const sysKey = String(effectiveGame.system || "").toLowerCase();
        const stopOldCmd = 'for p in dolphin-emu dolphin-emu-x11 dolphin-emu-nog retroarch; do pkill -TERM -x "$p" 2>/dev/null || true; done; pkill -TERM -f \'[m]edia-caster-chrome\' 2>/dev/null || true; sleep 0.5';
        let emuCmd;
        if (sysKey === "gc" || sysKey === "wii") {
          emuCmd = `XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 DISPLAY=:0 PULSE_SERVER=unix:/run/user/1000/pulse/native nohup dolphin-emu -b -C Dolphin.Display.Fullscreen=True -C Dolphin.Interface.SkipNKitWarning=True -e ${shellQuote(mappedRom)} >/tmp/game-caster-dolphin.log 2>&1 </dev/null &`;
        } else {
          const coreSo = DOCKER_LIBRETRO_CORES[sysKey];
          const resolveCore = coreSo
            ? `CORE_PATH=""; for d in /home/steamheadless/.config/retroarch/cores /usr/lib64/libretro; do [ -f "$d/${coreSo}" ] && CORE_PATH="$d/${coreSo}" && break; done; `
            : "CORE_PATH=\"\"; ";
          emuCmd = `${resolveCore}XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 DISPLAY=:0 PULSE_SERVER=unix:/run/user/1000/pulse/native nohup retroarch -f \${CORE_PATH:+-L "$CORE_PATH"} ${shellQuote(mappedRom)} >/tmp/game-caster-retroarch.log 2>&1 </dev/null &`;
        }
        const ensureMenuCmd =
          "pgrep -f '[p]ocket-game-menu.py' >/dev/null || (test -f /home/steamheadless/.local/bin/pocket-game-menu.py && XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 DISPLAY=:0 GDK_BACKEND=x11 nohup python3 /home/steamheadless/.local/bin/pocket-game-menu.py >/tmp/pocket-game-menu.log 2>&1 </dev/null &)";
        await rpc.execOnNode(
          hostNode,
          `docker exec steam-headless bash -lc ${shellQuote(stopOldCmd)} && docker exec -u steamheadless steam-headless bash -lc ${shellQuote(ensureMenuCmd)} && docker exec -u steamheadless steam-headless bash -lc ${shellQuote(emuCmd)}`,
          15000
        );
        steps.push({ step: "launch_retropie_docker", hostId: gameHost.nodeId, system: effectiveGame.system, romPath: mappedRom, emulator: sysKey === "gc" || sysKey === "wii" ? "dolphin-emu" : "retroarch" });
      } else {
        const launchPy = `
import os, re, shlex, shutil, subprocess, time

sys_id = ${JSON.stringify(effectiveGame.system)}
rom_path = ${JSON.stringify(effectiveGame.romPath)}
cfg_path = "/opt/retropie/configs/%s/emulators.cfg" % sys_id
cmd_tpl = None
if os.path.isfile(cfg_path):
    entries = {}
    default_key = None
    for line in open(cfg_path, "r"):
        line = line.strip()
        m = re.match(r'^([A-Za-z0-9_.-]+)\\s*=\\s*"(.*)"$', line)
        if m:
            k, v = m.group(1), m.group(2)
            if k == "default":
                default_key = v
            else:
                entries[k] = v
    if default_key and default_key in entries:
        cmd_tpl = entries[default_key]
    elif entries:
        cmd_tpl = list(entries.values())[0]

if not cmd_tpl:
    cmd_tpl = "/opt/retropie/emulators/retroarch/bin/retroarch -L /opt/retropie/libretrocores/lr-pcsx-rearmed/pcsx_rearmed_libretro.so --config /opt/retropie/configs/%s/retroarch.cfg %%ROM%%" % sys_id

rom_base = os.path.splitext(os.path.basename(rom_path))[0]
cmd_str = cmd_tpl.replace("%ROM%", shlex.quote(rom_path))
cmd_str = cmd_str.replace("%BASENAME%", shlex.quote(rom_base))
cmd_str = cmd_str.replace("%XRES%", "1920").replace("%YRES%", "1080")

for pname in ["retroarch", "dolphin-emu", "dolphin-emu-nog", "pcsx2", "ppsspp", "PPSSPPSDL", "mupen64plus", "flycast", "duckstation", "matchbox-window-manager", "xinit", "emulationstatio", "moonlight-qt"]:
    subprocess.call(["pkill", "-TERM", "-x", pname])
subprocess.call(["sudo", "-n", "pkill", "-TERM", "-x", "Xorg"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
for pname in ["retroarch", "dolphin-emu", "dolphin-emu-nog", "pcsx2", "ppsspp", "PPSSPPSDL", "mupen64plus", "flycast", "duckstation", "matchbox-window-manager", "xinit"]:
    subprocess.call(["pkill", "-KILL", "-x", pname])
subprocess.call(["sudo", "-n", "pkill", "-KILL", "-x", "Xorg"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

uid = os.getuid()
env = dict(os.environ)
env.setdefault("XDG_RUNTIME_DIR", "/run/user/%d" % uid)
env.setdefault("PULSE_SERVER", "unix:/run/user/%d/pulse/native" % uid)

xinit_mode = None
for prefix in ("XINIT-WM:", "XINIT-WMC:", "XINIT:"):
    if cmd_str.startswith(prefix):
        xinit_mode = prefix[:-1]
        cmd_str = cmd_str[len(prefix):].strip()
        break

if xinit_mode:
    xinitrc = "/tmp/game-caster-xinitrc"
    wm_lines = ""
    if xinit_mode in ("XINIT-WM", "XINIT-WMC"):
        cursor_opt = "yes" if xinit_mode == "XINIT-WMC" else "no"
        wm_lines = "matchbox-window-manager -use_cursor %s &\\nsleep 0.5\\nxset -dpms s off s noblank 2>/dev/null || true\\n" % cursor_opt
    xinitrc_body = (
        "#!/bin/bash\\n"
        "export XDG_RUNTIME_DIR=/run/user/%d\\n"
        "export PULSE_SERVER=unix:/run/user/%d/pulse/native\\n"
        "%s"
        "exec %s\\n"
    ) % (uid, uid, wm_lines, cmd_str)
    with open(xinitrc, "w") as xf:
        xf.write(xinitrc_body)
    os.chmod(xinitrc, 0o755)
    has_sudo = subprocess.call(["sudo", "-n", "true"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0
    if has_sudo:
        xorg_bin = "/usr/lib/xorg/Xorg" if os.path.exists("/usr/lib/xorg/Xorg") else (shutil.which("Xorg") or "/usr/bin/Xorg")
        xserver = "/tmp/game-caster-xserver"
        with open(xserver, "w") as xs:
            xs.write("#!/bin/bash\\nexec sudo -n %s \\"$@\\"\\n" % shlex.quote(xorg_bin))
        os.chmod(xserver, 0o755)
        launch_argv = ["xinit", xinitrc, "--", xserver, ":0", "vt1", "-keeptty"]
    else:
        launch_argv = ["xinit", xinitrc, "--", ":0", "vt1", "-keeptty"]
else:
    if "retroarch" in cmd_str and "--log-file" not in cmd_str:
        cmd_str = cmd_str.replace("retroarch ", "retroarch --verbose --log-file /tmp/game-caster-retroarch.log ", 1)
    launch_argv = ["bash", "-c", cmd_str]

with open("/tmp/game-caster-launch.log", "w") as logf:
    subprocess.Popen(
        launch_argv,
        stdin=subprocess.DEVNULL,
        stdout=logf,
        stderr=subprocess.STDOUT,
        env=env,
        start_new_session=True,
    )
print("GAME_LAUNCHED")
`.trim();
        await rpc.execOnNode(hostNode, b64PythonCmd(launchPy), 15000);
        steps.push({ step: "launch_retropie", hostId: gameHost.nodeId, system: effectiveGame.system, romPath: effectiveGame.romPath });
      }
    } else if (effectiveGame.sourceType === "sunshine") {
      const appName = effectiveGame.appName || effectiveGame.title || "RetroPie";
      if (appName.toLowerCase() === "retropie" && !gameHost.isDockerSteam) {
        await rpc.execOnNode(
          hostNode,
          "pgrep -f '[s]upplementary/emulationstation/emulationstation' >/dev/null || pgrep retroarch >/dev/null || (nohup emulationstation >/tmp/game-caster-es.log 2>&1 </dev/null &)",
          10000
        );
      }
      steps.push({ step: "prepare_sunshine_app", hostId: gameHost.nodeId, appName });
    } else if (effectiveGame.sourceType === "steam") {
      if (!effectiveGame.appId) throw Object.assign(new Error("Steam game requires appId"), { statusCode: 400 });
      if (gameHost.isDockerSteam) {
        const inner = `XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 nohup steam ${shellQuote(`steam://rungameid/${effectiveGame.appId}`)} >/tmp/game-caster-steam.log 2>&1 </dev/null &`;
        await rpc.execOnNode(hostNode, `docker exec -u steamheadless steam-headless bash -lc ${shellQuote(inner)}`, 10000);
      } else {
        await rpc.execOnNode(
          hostNode,
          `DISPLAY=:0 nohup steam ${shellQuote(`steam://rungameid/${effectiveGame.appId}`)} >/tmp/game-caster-steam.log 2>&1 </dev/null &`,
          10000
        );
      }
      steps.push({ step: "launch_steam", hostId: gameHost.nodeId, appId: effectiveGame.appId, isDockerSteam: Boolean(gameHost.isDockerSteam) });
    }

    // 4. Switch target display (Moonlight stream if remote node, or return client connection info)
    const sunshineApps = (gameHost.sunshine && gameHost.sunshine.apps) || [];
    const streamApp =
      effectiveGame.sourceType === "sunshine" && effectiveGame.appName
        ? effectiveGame.appName
        : gameHost.isDockerSteam && effectiveGame.sourceType === "retropie"
          ? (sunshineApps.find((a) => /^desktop$/i.test(a.name)) || sunshineApps[0] || { name: "Desktop" }).name
          : (sunshineApps.find((a) => /retropie|steam/i.test(a.name)) || sunshineApps[0] || { name: "Desktop" }).name;

    let clientConnect = androidConnect;
    const hostStreamIp = gameHost.streamIp || gameHost.lanIp;
    if (gameHost.platform !== "android" && targetDisplay.kind === "node" && targetDisplay.nodeId !== gameHost.nodeId) {
      if (!targetDisplay.canStreamMoonlight || !targetDisplay.moonlightCmdPath) {
        throw Object.assign(new Error(`Display '${targetDisplay.label}' does not have Moonlight installed`), { statusCode: 400 });
      }
      const dispNode = await findNode(targetDisplay.nodeId);
      const cmd = buildMoonlightStartCmd({
        moonlightCmdPath: targetDisplay.moonlightCmdPath,
        moonlightGlobalConf: targetDisplay.moonlightGlobalConf,
        streamApp,
        hostIp: hostStreamIp,
      });
      await rpc.execOnNode(dispNode, cmd, 15000);
      steps.push({ step: "start_moonlight", displayId: targetDisplay.nodeId, app: streamApp, hostIp: hostStreamIp });
    } else if (targetDisplay.kind === "client-app") {
      clientConnect = {
        hostIp: hostStreamIp,
        hostName: gameHost.label,
        appName: streamApp,
        instructions: `Open Moonlight on this device and select '${gameHost.label}' (${hostStreamIp}) -> '${streamApp}'.`,
      };
    }

    activeSession = {
      sessionId: `gc_${Date.now()}`,
      startedAt: new Date().toISOString(),
      game: {
        id: effectiveGame.id,
        title: effectiveGame.title || effectiveGame.appName || "Game",
        system: effectiveGame.system,
        systemLabel: effectiveGame.systemLabel || effectiveGame.system,
        sourceType: effectiveGame.sourceType,
        hostId: gameHost.nodeId,
        isDockerSteam: Boolean(gameHost.isDockerSteam),
        romPath: effectiveGame.romPath || null,
        appName: effectiveGame.appName || null,
        appId: effectiveGame.appId || null,
        artRelPath: effectiveGame.artRelPath || null,
      },
      displayId: targetDisplay.id,
      displayLabel: targetDisplay.label,
      controllerTargetId: effectiveControllerTarget,
      streamApp,
      clientConnect,
    };

    recordHistory({
      ...activeSession.game,
      lastDisplayId: targetDisplay.id,
      lastPlayedAt: activeSession.startedAt,
    });

    if (bus) {
      bus.setState("games/sessions/active", activeSession);
      bus.emitEvent("games", "launched", {
        targetId: targetDisplay.id,
        summary: `Launched ${activeSession.game.title} (${gameHost.nodeId} -> ${targetDisplay.id})`,
        data: activeSession,
      });
    }

    discovery.invalidate();
    return { ok: true, session: activeSession, steps, clientConnect };
  }

  async function stopCast({ restoreKodi = true, restoreEmulationStation = false } = {}) {
    const disc = await discovery.discover();
    const prev = activeSession;
    const steps = [];

    const hostId = (prev && prev.game && prev.game.hostId) || ((disc.gameHosts || []).find((h) => h.activeApp === "retroarch") || {}).nodeId;
    if (hostId) {
      const hostNode = await findNode(hostId);
      const hostInfo = (disc.gameHosts || []).find((h) => h.nodeId === hostId);
      const isDocker = Boolean((prev && prev.game && prev.game.isDockerSteam) || (hostInfo && hostInfo.isDockerSteam));
      if (hostNode && !(hostInfo && hostInfo.platform === "android")) {
        if (isDocker) {
          await rpc.execOnNode(
            hostNode,
            `docker exec steam-headless bash -lc 'for p in dolphin-emu dolphin-emu-x11 dolphin-emu-nog retroarch; do pkill -TERM -x "$p" 2>/dev/null || true; done'`,
            8000
          );
        } else {
          await rpc.execOnNode(
            hostNode,
            'for p in retroarch dolphin-emu dolphin-emu-nog pcsx2 ppsspp PPSSPPSDL mupen64plus flycast duckstation matchbox-window-manager xinit; do pkill -TERM -x "$p" 2>/dev/null || true; done; sudo -n pkill -TERM -x Xorg 2>/dev/null || true',
            8000
          );
          if (restoreEmulationStation) {
            await rpc.execOnNode(hostNode, "nohup emulationstation >/tmp/game-caster-es.log 2>&1 </dev/null &", 8000);
          }
        }
        steps.push({ step: "stop_emulator", hostId, isDockerSteam: isDocker });
      }
    }

    const dispId =
      (prev && prev.displayId && prev.displayId !== hostId && prev.displayId !== "client:this-device" && prev.displayId) ||
      ((disc.displays || []).find((d) => d.activeApp === "moonlight") || {}).id;

    if (dispId) {
      const dispObj = (disc.displays || []).find((d) => d.id === dispId);
      const dispNode = await findNode(dispId);
      if (dispNode) {
        const willRestoreKodi = Boolean(restoreKodi && dispObj && dispObj.canReturnToKodi);
        const restoreCmd = buildMoonlightStopCmd({ restoreKodi: willRestoreKodi });
        await rpc.execOnNode(dispNode, restoreCmd, 12000);
        steps.push({ step: "stop_display_stream", displayId: dispId, restoredKodi: willRestoreKodi });
      }
    }

    activeSession = null;
    if (bus) {
      bus.clearState("games/sessions/active");
      bus.emitEvent("games", "stopped", {
        targetId: dispId || hostId || null,
        summary: "Stopped Game Caster session",
        data: { steps },
      });
    }

    discovery.invalidate();
    return { ok: true, steps };
  }

  return {
    getActiveSession: () => activeSession,
    getHistory: loadHistory,
    routeControllers,
    setControllerMode,
    pairController,
    pairDisplayToHost,
    pickBestHost,
    launchCast,
    stopCast,
  };
}

module.exports = {
  shellQuote,
  buildMoonlightStartCmd,
  buildMoonlightStopCmd,
  pickBestHost,
  createOrchestrator,
};
