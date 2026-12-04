"use strict";

const { b64PythonCmd, b64NodeCmd } = require("./rpc");

const REMOTE_PROBE_PY = `
import glob, json, os, shutil, subprocess

home = os.path.expanduser("~")

def which_any(names):
    for n in names:
        p = shutil.which(n)
        if p:
            return p
    return None

procs = []
try:
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open("/proc/%s/comm" % entry, "r") as f:
                nm = f.read().strip().lower()
            if nm:
                procs.append(nm)
        except Exception:
            pass
except Exception:
    pass

docker_containers = []
if shutil.which("docker"):
    try:
        out = subprocess.check_output(["docker", "ps", "--format", "{{.Names}}\\t{{.Status}}"], timeout=2, stderr=subprocess.DEVNULL).decode("utf-8", "replace")
        for ln in out.splitlines():
            ln = ln.strip()
            if ln:
                docker_containers.append(ln.split("\\t")[0].strip())
    except Exception:
        pass

docker_steam_running = "steam-headless" in docker_containers
steam_headless_dir = os.path.join(home, "steam-headless", "home")
has_steam_headless = docker_steam_running or os.path.isdir(steam_headless_dir)

DOCKER_CORE_MAP = {
    "nes": "nestopia_libretro.so",
    "snes": "bsnes_mercury_performance_libretro.so",
    "psx": "pcsx_rearmed_libretro.so",
    "n64": "mupen64plus_next_libretro.so",
    "dreamcast": "flycast_libretro.so",
    "psp": "ppsspp_libretro.so",
    "pspminis": "ppsspp_libretro.so",
    "gba": "mgba_libretro.so",
    "gb": "gambatte_libretro.so",
    "gbc": "gambatte_libretro.so",
    "nds": "desmume2015_libretro.so",
    "atari2600": "stella2014_libretro.so",
    "atari7800": "prosystem_libretro.so",
    "atarilynx": "handy_libretro.so",
    "pcengine": "mednafen_pce_fast_libretro.so",
    "ngp": "mednafen_ngp_libretro.so",
    "ngpc": "mednafen_ngp_libretro.so",
    "wswan": "mednafen_wswan_libretro.so",
    "vb": "mednafen_vb_libretro.so",
}

docker_info = {}
if docker_steam_running:
    try:
        inner_py = """import json, os, shutil, subprocess
comms = []
for e in os.listdir('/proc'):
    if e.isdigit():
        try:
            comms.append(open('/proc/' + e + '/comm').read().strip().lower())
        except Exception:
            pass
apps = []
aj = '/usr/share/sunshine/apps.json'
if os.path.isfile(aj):
    try:
        for a in (json.load(open(aj)).get('apps') or []):
            if isinstance(a, dict) and a.get('name'):
                apps.append({'name': a['name'], 'cmd': a.get('cmd') or ''})
    except Exception:
        pass
libretro = set()
for lr_dir in ('/home/steamheadless/.config/retroarch/cores', '/usr/lib64/libretro'):
    if os.path.isdir(lr_dir):
        for fn in os.listdir(lr_dir):
            if fn.endswith('.so'):
                libretro.add(fn)
print(json.dumps({
    'sunshineRunning': 'sunshine' in comms,
    'emuRunning': any(c in ('retroarch', 'dolphin-emu', 'dolphin-emu-x11', 'dolphin-emu-nog', 'pcsx2') for c in comms),
    'hasDolphin': bool(shutil.which('dolphin-emu-nogui') or shutil.which('dolphin-emu')),
    'libretro': sorted(libretro),
    'apps': apps,
}))"""
        d_out = subprocess.check_output(["docker", "exec", "steam-headless", "python3", "-c", inner_py], timeout=3, stderr=subprocess.DEVNULL).decode("utf-8", "replace").strip()
        if d_out:
            docker_info = json.loads(d_out.splitlines()[-1])
    except Exception:
        docker_info = {}

# 1. Sunshine (native + steam-headless Docker volume)
sunshine_bin = which_any(["sunshine"])
sunshine_apps = []
sunshine_clients = []
sunshine_state_path = None
sunshine_dirs = [
    os.path.join(home, "steam-headless", "home", ".config", "sunshine"),
    os.path.join(home, ".config", "sunshine"),
]
for sdir_cfg in sunshine_dirs:
    aj = os.path.join(sdir_cfg, "apps.json")
    sj = os.path.join(sdir_cfg, "sunshine_state.json")
    if os.path.isfile(aj) and not sunshine_apps:
        try:
            d = json.load(open(aj, "r"))
            for a in d.get("apps") or []:
                if isinstance(a, dict) and a.get("name"):
                    sunshine_apps.append({"name": a["name"], "cmd": a.get("cmd") or ""})
        except Exception:
            pass
    if os.path.isfile(sj) and not sunshine_state_path:
        sunshine_state_path = sj
        try:
            s = json.load(open(sj, "r"))
            for c in (s.get("root") or {}).get("named_devices") or []:
                if isinstance(c, dict) and c.get("name"):
                    sunshine_clients.append({"name": c.get("name"), "uuid": c.get("uuid") or ""})
        except Exception:
            pass
if not sunshine_apps and docker_steam_running and docker_info.get("apps"):
    sunshine_apps = docker_info.get("apps") or []
if not sunshine_state_path and has_steam_headless:
    sunshine_state_path = os.path.join(home, "steam-headless", "home", ".config", "sunshine", "sunshine_state.json")

# 2. ROM systems across RetroPie / Steam-Headless / Vault
rom_roots_candidates = [
    os.path.join(home, "RetroPie", "roms"),
    os.path.join(home, "steam-headless", "games", "roms"),
    os.path.join(home, "games-vault", "roms"),
]
skip_exts = set([".srm", ".xml", ".txt", ".bak", ".cfg", ".jpg", ".jpeg", ".png", ".mp4", ".webp", ".sav", ".oops"])
rp_systems_map = {}
roms_roots = []
for rroot in rom_roots_candidates:
    if not os.path.isdir(rroot):
        continue
    roms_roots.append(rroot)
    for dname in sorted(os.listdir(rroot)):
        sdir = os.path.join(rroot, dname)
        if not os.path.isdir(sdir) or dname.startswith("."):
            continue
        cnt = 0
        try:
            for fn in os.listdir(sdir):
                fp = os.path.join(sdir, fn)
                if not os.path.isfile(fp) or fn.startswith("."):
                    continue
                low = fn.lower()
                if ".state" in low:
                    continue
                _, ext = os.path.splitext(low)
                if ext in skip_exts:
                    continue
                cnt += 1
        except Exception:
            pass
        if cnt > 0 and dname not in rp_systems_map:
            if docker_steam_running:
                if dname in ("gc", "wii"):
                    has_emu = bool(docker_info.get("hasDolphin"))
                else:
                    core_name = DOCKER_CORE_MAP.get(dname)
                    has_emu = bool(core_name and core_name in (docker_info.get("libretro") or []))
            else:
                has_emu = os.path.isfile("/opt/retropie/configs/%s/emulators.cfg" % dname)
            rp_systems_map[dname] = {
                "id": dname,
                "count": cnt,
                "romsRoot": rroot,
                "hasGamelist": os.path.isfile(os.path.join(sdir, "gamelist.xml")),
                "hasBoxart": os.path.isdir(os.path.join(sdir, "boxart")) or os.path.isdir(os.path.join(sdir, "downloaded_images")),
                "hasEmulator": has_emu,
            }
rp_systems = [rp_systems_map[k] for k in sorted(rp_systems_map.keys())]
primary_roms_root = roms_roots[0] if roms_roots else None

# 3. Steam (native + steam-headless container volume)
steam_roots = [
    os.path.join(home, "steam-headless", "home", ".local", "share", "Steam", "steamapps"),
    os.path.join(home, ".steam", "steam", "steamapps"),
    os.path.join(home, ".local", "share", "Steam", "steamapps"),
    os.path.join(home, "Library", "Application Support", "Steam", "steamapps"),
]
steam_root = None
steam_app_ids = set()
for sr in steam_roots:
    if os.path.isdir(sr):
        if steam_root is None:
            steam_root = sr
        acfs = glob.glob(os.path.join(sr, "appmanifest_*.acf"))
        if acfs:
            steam_root = sr
            for p in acfs:
                steam_app_ids.add(os.path.basename(p))
steam_count = len(steam_app_ids)

# 4. Moonlight
ml_sh = "/opt/retropie/supplementary/moonlight/moonlight.sh"
ml_bin = ml_sh if os.path.isfile(ml_sh) else which_any(["moonlight-qt", "moonlight"])
ml_cert = os.path.isfile("/opt/retropie/configs/all/moonlight/client.pem")
ml_global = "/opt/retropie/configs/all/moonlight/global.conf"
if not os.path.isfile(ml_global):
    ml_global = None

# 5. Display / Kodi / Active App
has_hdmi = False
resolution = None
for st_path in sorted(glob.glob("/sys/class/drm/card*-HDMI*/status")):
    try:
        if open(st_path, "r").read().strip() == "connected":
            has_hdmi = True
            mp = os.path.join(os.path.dirname(st_path), "modes")
            if os.path.isfile(mp):
                first = open(mp, "r").read().splitlines()
                if first:
                    resolution = first[0].strip()
            break
    except Exception:
        pass
if not has_hdmi and shutil.which("tvservice"):
    try:
        out = subprocess.check_output(["tvservice", "-s"], timeout=2).decode("utf-8", "replace")
        if "HDMI" in out:
            has_hdmi = True
            resolution = out.strip()
    except Exception:
        pass

kodi_bin = which_any(["kodi-standalone", "kodi"])
kodi_running = any(p in ("kodi", "kodi.bin", "kodi.bin_v7") for p in procs)
active_app = "idle"
if any(p in ("retroarch", "pcsx2", "dolphin-emu", "ppsspp", "mupen64plus", "flycast", "duckstation") or p.startswith("lr-") or p.startswith("dolphin-emu") for p in procs) or (docker_steam_running and docker_info.get("emuRunning")):
    active_app = "retroarch"
elif any(p in ("moonlight", "moonlight-qt") for p in procs):
    active_app = "moonlight"
elif "emulationstation" in procs or "emulationstatio" in procs:
    active_app = "emulationstation"
elif kodi_running:
    active_app = "kodi"

# 6. Compute tier, arch, disk & hardware encode
arch = os.uname().machine if hasattr(os, "uname") else None
hw_encode = "software"
if shutil.which("nvidia-smi"):
    try:
        if subprocess.call(["nvidia-smi"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=1.5) == 0:
            hw_encode = "nvenc"
    except Exception:
        pass
if hw_encode == "software" and arch in ("x86_64", "amd64") and os.path.exists("/dev/dri/renderD128"):
    hw_encode = "vaapi"

free_gb = None
try:
    st_fs = os.statvfs(home)
    free_gb = round((st_fs.f_bavail * st_fs.f_frsize) / float(1024 ** 3), 1)
except Exception:
    pass

wired_ip = None
try:
    for ifname in sorted(os.listdir("/sys/class/net")):
        if not (ifname.startswith("en") or ifname.startswith("eth")):
            continue
        op_p = os.path.join("/sys/class/net", ifname, "operstate")
        if os.path.isfile(op_p) and open(op_p, "r").read().strip() != "up":
            continue
        out_ip = subprocess.check_output(["ip", "-4", "-o", "addr", "show", "dev", ifname], timeout=1.5, stderr=subprocess.DEVNULL).decode("utf-8", "replace")
        for tok in out_ip.split():
            if "/" in tok and not tok.startswith("127.") and not tok.startswith("169.254."):
                wired_ip = tok.split("/")[0].strip()
                break
        if wired_ip:
            break
except Exception:
    wired_ip = None

js_count = len(glob.glob("/dev/input/js*"))

print("__GC_PROBE__" + json.dumps({
    "compute": {
        "arch": arch,
        "freeGb": free_gb,
        "hardwareEncode": hw_encode,
        "dockerSteamRunning": docker_steam_running,
        "sunshineStatePath": sunshine_state_path,
        "wiredIp": wired_ip,
    },
    "sunshine": {
        "installed": bool(sunshine_bin) or docker_steam_running,
        "running": ("sunshine" in procs) or (bool(docker_info.get("sunshineRunning")) if docker_steam_running else False),
        "needsSetup": bool(docker_steam_running and not docker_info.get("sunshineRunning")) if docker_info else False,
        "statePath": sunshine_state_path,
        "apps": sunshine_apps,
        "pairedClients": sunshine_clients,
    },
    "retropie": {
        "present": bool(rp_systems),
        "romsRoot": primary_roms_root,
        "romsRoots": roms_roots,
        "systems": rp_systems,
    },
    "steam": {
        "present": bool(steam_root and steam_count > 0) or docker_steam_running,
        "steamRoot": steam_root,
        "gamesCount": steam_count,
    },
    "moonlight": {
        "installed": bool(ml_bin),
        "cmdPath": ml_bin,
        "hasCert": ml_cert,
        "globalConfPath": ml_global,
    },
    "display": {
        "hasHdmi": has_hdmi,
        "resolution": resolution,
        "hasKodi": bool(kodi_bin),
        "kodiRunning": kodi_running,
        "activeApp": active_app,
    },
    "localGamepads": js_count,
}))
`.trim();

const ANDROID_PROBE_NODE = `
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");

function safeExec(cmd) {
  try { return execSync(cmd, { timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).toString("utf8").trim(); } catch { return ""; }
}

const home = os.homedir();
const vaultRoot = path.join(home, "games-vault", "roms");
const biosDir = path.join(home, "games-vault", "BIOS");
const skipExts = new Set([".srm", ".xml", ".txt", ".bak", ".cfg", ".jpg", ".jpeg", ".png", ".mp4", ".webp", ".sav", ".oops"]);
const systems = [];
if (fs.existsSync(vaultRoot)) {
  for (const dname of fs.readdirSync(vaultRoot).sort()) {
    const sdir = path.join(vaultRoot, dname);
    try { if (!fs.statSync(sdir).isDirectory() || dname.startsWith(".")) continue; } catch { continue; }
    let count = 0;
    try {
      for (const fn of fs.readdirSync(sdir)) {
        if (fn.startsWith(".")) continue;
        const low = fn.toLowerCase();
        if (low.includes(".state")) continue;
        if (skipExts.has(path.extname(low))) continue;
        try { if (fs.statSync(path.join(sdir, fn)).isFile()) count++; } catch {}
      }
    } catch {}
    if (count > 0) {
      systems.push({
        id: dname,
        count,
        romsRoot: vaultRoot,
        hasGamelist: fs.existsSync(path.join(sdir, "gamelist.xml")),
        hasBoxart: fs.existsSync(path.join(sdir, "boxart")) || fs.existsSync(path.join(sdir, "downloaded_images")),
        hasEmulator: false,
      });
    }
  }
}

let freeGb = null;
const dfOut = safeExec("df -k " + JSON.stringify(home) + " | tail -n 1");
if (dfOut) {
  const cols = dfOut.trim().split(/\\s+/);
  const availKb = Number(cols[3]);
  if (Number.isFinite(availKb)) freeGb = Math.round((availKb / 1048576) * 10) / 10;
}
const socModel = safeExec("getprop ro.soc.model") || safeExec("getprop ro.board.platform") || safeExec("getprop ro.product.model") || os.arch();
const productModel = safeExec("getprop ro.product.model");
const ramGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
let syncManifest = null;
try {
  const mf = path.join(home, ".cluster", "rom-vault-sync.json");
  if (fs.existsSync(mf)) syncManifest = JSON.parse(fs.readFileSync(mf, "utf8"));
} catch {}

const emuPkgs = [
  "com.retroarch",
  "com.retroarch.aarch64",
  "org.dolphinemu",
  "org.ppsspp",
  "com.github.stenzek.duckstation",
  "com.flyinghead.flycast",
  "xyz.aethersx2",
  "me.magnum.melonds",
  "com.limelight",
];

function readClusterToken() {
  for (const fn of ["node.env", "cluster.env"]) {
    const fp = path.join(home, ".cluster", fn);
    if (!fs.existsSync(fp)) continue;
    try {
      for (const ln of fs.readFileSync(fp, "utf8").split(/\\r?\\n/)) {
        const m = ln.trim().match(/^CLUSTER_TOKEN=(.*)$/);
        if (m) return m[1].trim().replace(/^["']|["']$/g, "");
      }
    } catch {}
  }
  return "";
}

function checkBridgeApps(token) {
  return new Promise((resolve) => {
    const headers = token ? { "X-Cluster-Token": token } : {};
    const req = http.get("http://127.0.0.1:8765/apps", { headers, timeout: 1500 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("timeout", () => { req.destroy(); resolve(""); });
    req.on("error", () => resolve(""));
  });
}

(async () => {
  const token = readClusterToken();
  const bridgeRaw = await checkBridgeApps(token);
  const pkgSet = new Set();
  if (bridgeRaw) {
    try {
      const parsed = JSON.parse(bridgeRaw);
      if (parsed && Array.isArray(parsed.apps)) {
        for (const a of parsed.apps) {
          if (a && a.packageName) pkgSet.add(a.packageName);
        }
      }
    } catch {}
  }
  const pmText = safeExec("pm list packages 2>/dev/null || cmd package list packages 2>/dev/null");
  const combinedText = bridgeRaw + "\\n" + pmText;
  const emulators = [];
  for (const p of emuPkgs) {
    if (pkgSet.has(p) || combinedText.includes(p)) emulators.push(p);
  }
  console.log("__GC_ANDROID__" + JSON.stringify({
    platform: "android",
    socModel,
    productModel,
    ramGb,
    freeGb,
    hasVault: fs.existsSync(vaultRoot),
    hasBios: fs.existsSync(biosDir),
    vaultRoot: fs.existsSync(vaultRoot) ? vaultRoot : null,
    syncManifest,
    vaultSystems: systems,
    emulators,
  }));
})();
`.trim();

function extractMarkedJson(stdout, marker = "__GC_PROBE__") {
  const raw = String(stdout || "");
  const idx = raw.lastIndexOf(marker);
  if (idx < 0) return null;
  const line = raw.slice(idx + marker.length).trim().split(/\r?\n/)[0].trim();
  return JSON.parse(line);
}

function createDiscoveryService({ rpc, getMqttGamepadSnapshot = null, cacheTtlMs = 45000 } = {}) {
  let cached = null;
  let cachedAt = 0;
  let inFlight = null;

  async function probeAndroidNode(node) {
    const out = {
      node,
      probe: null,
      androidProbe: null,
      gamepadStatus: null,
      probeError: null,
    };
    try {
      const res = await rpc.execOnNode(node, b64NodeCmd(ANDROID_PROBE_NODE), 7000);
      const parsed = extractMarkedJson(res && res.stdout, "__GC_ANDROID__");
      if (parsed) out.androidProbe = parsed;
    } catch (err) {
      out.probeError = err && err.message;
    }
    return out;
  }

  async function probeSingleNode(node) {
    if (node.platform === "android") {
      return probeAndroidNode(node);
    }
    const out = {
      node,
      probe: null,
      androidProbe: null,
      gamepadStatus: null,
      probeError: null,
    };

    const cmd = b64PythonCmd(REMOTE_PROBE_PY);
    const [probeRes, gpRes] = await Promise.allSettled([
      rpc.execOnNode(node, cmd, 8000),
      rpc.gamepadRequest(node, "GET", "/status", null, 2500),
    ]);

    if (probeRes.status === "fulfilled" && probeRes.value) {
      try {
        const parsed = extractMarkedJson(probeRes.value.stdout, "__GC_PROBE__");
        if (parsed) out.probe = parsed;
      } catch (err) {
        out.probeError = err.message;
      }
    } else if (probeRes.status === "rejected") {
      out.probeError = probeRes.reason && probeRes.reason.message;
    }

    if (gpRes.status === "fulfilled" && gpRes.value && gpRes.value.ok && gpRes.value.data) {
      out.gamepadStatus = gpRes.value.data;
    }

    return out;
  }

  function buildDiscoveryResult(nodeResults) {
    const mqttGp = typeof getMqttGamepadSnapshot === "function" ? getMqttGamepadSnapshot() : null;
    const gameHosts = [];
    const displayCandidates = [];
    const gamepadNodes = [];
    const androidNodes = [];
    const sunshineClientsByHost = new Map();

    for (const item of nodeResults) {
      const { node, probe, androidProbe, gamepadStatus } = item;
      if (gamepadStatus) {
        gamepadNodes.push(gamepadStatus);
      }

      if (androidProbe) {
        const systems = Array.isArray(androidProbe.vaultSystems) ? androidProbe.vaultSystems : [];
        const totalGames = systems.reduce((acc, s) => acc + (s.count || 0), 0);
        const socModel = androidProbe.socModel || "";
        const emulators = Array.isArray(androidProbe.emulators) ? androidProbe.emulators : [];
        const tier = /SM8|sdm8|8150|8450|8550|8650/i.test(socModel) ? "android-flagship" : "android-mid";
        const aEntry = {
          nodeId: node.nodeId,
          label: node.alias || node.nodeId,
          lanIp: node.lanIp,
          tailscaleIp: node.tailscaleIp || null,
          socModel: socModel || null,
          productModel: androidProbe.productModel || null,
          ramGb: androidProbe.ramGb != null ? androidProbe.ramGb : null,
          freeGb: androidProbe.freeGb != null ? androidProbe.freeGb : null,
          tier,
          hasVault: Boolean(androidProbe.hasVault),
          hasBios: Boolean(androidProbe.hasBios),
          vaultRoot: androidProbe.vaultRoot || null,
          vaultSystems: systems,
          vaultGamesCount: totalGames,
          emulators,
          canStreamMoonlight: emulators.includes("com.limelight"),
        };
        androidNodes.push(aEntry);

        if (systems.length > 0 || emulators.length > 0) {
          gameHosts.push({
            nodeId: node.nodeId,
            label: `${node.alias || node.nodeId} (Android)`,
            platform: "android",
            tier,
            hardwareEncode: "mediacodec",
            isDockerSteam: false,
            isAndroidVault: true,
            webUiUrl: null,
            sunshineStatePath: null,
            romsRoots: aEntry.vaultRoot ? [aEntry.vaultRoot] : [],
            freeGb: aEntry.freeGb,
            socModel: aEntry.socModel,
            emulators,
            osName: node.osName || "Android",
            lanIp: node.lanIp,
            tailscaleIp: node.tailscaleIp,
            online: true,
            sunshine: { installed: false, running: false, apps: [], pairedClients: [] },
            retropie: {
              present: systems.length > 0,
              romsRoot: aEntry.vaultRoot,
              romsRoots: aEntry.vaultRoot ? [aEntry.vaultRoot] : [],
              systemsCount: systems.length,
              totalGames,
              systems,
            },
            steam: { present: false, steamRoot: null, gamesCount: 0 },
            activeApp: "idle",
          });
        }
        continue;
      }

      if (!probe) continue;

      const comp = probe.compute || {};
      const sun = probe.sunshine || {};
      const rp = probe.retropie || {};
      const st = probe.steam || {};
      const ml = probe.moonlight || {};
      const disp = probe.display || {};

      if (sun.installed && Array.isArray(sun.pairedClients)) {
        sunshineClientsByHost.set(
          node.nodeId,
          new Set(sun.pairedClients.map((c) => String(c.name || "").toLowerCase()).filter(Boolean))
        );
      }

      const dockerSteamRunning = Boolean(comp.dockerSteamRunning);
      const hwEncode = comp.hardwareEncode || "software";
      const tier =
        dockerSteamRunning || hwEncode !== "software" || comp.arch === "x86_64"
          ? "pc-gpu"
          : "sbc";

      const isGameHost =
        Boolean(rp.systems && rp.systems.length) ||
        Boolean(sun.apps && sun.apps.length) ||
        Boolean(st.present && st.gamesCount > 0) ||
        dockerSteamRunning;

      if (isGameHost) {
        const totalRoms = (rp.systems || []).reduce((acc, s) => acc + (s.count || 0), 0);
        const wiredIp = comp.wiredIp || null;
        const streamIp = wiredIp || node.lanIp;
        gameHosts.push({
          nodeId: node.nodeId,
          label: node.alias || node.nodeId,
          platform: "linux",
          tier,
          hardwareEncode: hwEncode,
          isDockerSteam: dockerSteamRunning,
          isAndroidVault: false,
          webUiUrl: dockerSteamRunning && streamIp ? `https://${streamIp}:8483` : null,
          wiredIp,
          streamIp,
          sunshineStatePath: comp.sunshineStatePath || sun.statePath || null,
          romsRoots: Array.isArray(rp.romsRoots) ? rp.romsRoots : rp.romsRoot ? [rp.romsRoot] : [],
          freeGb: comp.freeGb != null ? comp.freeGb : null,
          osName: node.osName,
          lanIp: node.lanIp,
          tailscaleIp: node.tailscaleIp,
          online: true,
          sunshine: {
            installed: Boolean(sun.installed),
            running: Boolean(sun.running),
            needsSetup: Boolean(sun.needsSetup),
            apps: Array.isArray(sun.apps) ? sun.apps : [],
            pairedClients: Array.isArray(sun.pairedClients) ? sun.pairedClients : [],
          },
          retropie: {
            present: Boolean(rp.present),
            romsRoot: rp.romsRoot || null,
            romsRoots: Array.isArray(rp.romsRoots) ? rp.romsRoots : rp.romsRoot ? [rp.romsRoot] : [],
            systemsCount: (rp.systems || []).length,
            totalGames: totalRoms,
            systems: Array.isArray(rp.systems) ? rp.systems : [],
          },
          steam: {
            present: Boolean(st.present),
            steamRoot: st.steamRoot || null,
            gamesCount: st.gamesCount || 0,
          },
          activeApp: disp.activeApp || "idle",
        });
      }

      if (disp.hasHdmi || ml.installed || disp.hasKodi || (isGameHost && !dockerSteamRunning)) {
        displayCandidates.push({
          node,
          isGameHost,
          sun,
          ml,
          disp,
          gamepadStatus,
        });
      }
    }

    const displays = displayCandidates.map(({ node, isGameHost, ml, disp, gamepadStatus }) => {
      const pairedHosts = [];
      for (const [hostId, clientSet] of sunshineClientsByHost.entries()) {
        if (hostId === node.nodeId || clientSet.has(node.nodeId.toLowerCase())) {
          pairedHosts.push(hostId);
        }
      }
      const label = (gamepadStatus && gamepadStatus.label) || node.alias || node.nodeId;
      const roomId = (gamepadStatus && gamepadStatus.roomId) || null;
      return {
        id: node.nodeId,
        nodeId: node.nodeId,
        kind: "node",
        label,
        roomId,
        lanIp: node.lanIp,
        online: true,
        isGameHost,
        canPlayLocal: isGameHost,
        canStreamMoonlight: Boolean(ml.installed),
        moonlightCmdPath: ml.cmdPath || null,
        moonlightGlobalConf: ml.globalConfPath || null,
        hasMoonlightCert: Boolean(ml.hasCert),
        pairedSunshineHosts: pairedHosts,
        canReturnToKodi: Boolean(disp.hasKodi),
        kodiRunning: Boolean(disp.kodiRunning),
        hasHdmi: Boolean(disp.hasHdmi),
        resolution: disp.resolution || null,
        activeApp: disp.activeApp || "idle",
      };
    });

    if (gameHosts.some((h) => h.sunshine && h.sunshine.installed)) {
      displays.push({
        id: "client:this-device",
        nodeId: null,
        kind: "client-app",
        label: "This Device (Moonlight App)",
        subtitle: "Open Moonlight on your phone, tablet, or laptop and connect to the host IP",
        roomId: null,
        online: true,
        isGameHost: false,
        canPlayLocal: false,
        canStreamMoonlight: true,
        pairedSunshineHosts: gameHosts.filter((h) => h.sunshine && h.sunshine.installed).map((h) => h.nodeId),
        canReturnToKodi: false,
        activeApp: "client",
      });
    }

    // Merge live HTTP gamepad nodes with MQTT gamepad state if available
    const mergedGpById = new Map();
    if (mqttGp && Array.isArray(mqttGp.nodes)) {
      for (const gn of mqttGp.nodes) {
        if (gn && gn.nodeId) mergedGpById.set(gn.nodeId, gn);
      }
    }
    for (const gn of gamepadNodes) {
      if (gn && gn.nodeId) mergedGpById.set(gn.nodeId, gn);
    }

    const gpList = Array.from(mergedGpById.values());
    const connectedReceivers = gpList
      .filter((n) => n.receiver && n.receiver.connected)
      .map((n) => ({
        nodeId: n.nodeId,
        deviceName: n.receiver.deviceName,
        devicePath: n.receiver.devicePath,
        vendor: n.receiver.vendor,
        product: n.receiver.product,
      }));
    const pairedControllers = gpList
      .filter((n) => n.receiver && Array.isArray(n.receiver.btPairedStadia) && n.receiver.btPairedStadia.length)
      .map((n) => ({
        nodeId: n.nodeId,
        devices: n.receiver.btPairedStadia,
      }));

    const firstGp = gpList.find((n) => n.receiver && n.receiver.connected) || gpList[0] || null;
    const activeTargetId =
      (firstGp && firstGp.activeTargetId) ||
      (mqttGp && mqttGp.route && mqttGp.route.activeTargetId) ||
      (gameHosts[0] && gameHosts[0].nodeId) ||
      null;
    const routingMode =
      (firstGp && firstGp.routingMode) ||
      (mqttGp && mqttGp.mode) ||
      "auto";

    androidNodes.sort((a, b) => (b.freeGb || 0) - (a.freeGb || 0));

    return {
      scannedAt: new Date().toISOString(),
      gameHosts,
      androidNodes,
      displays,
      controllers: {
        routingMode,
        activeTargetId,
        connectedReceivers,
        pairedControllers,
        nodes: gpList,
      },
    };
  }

  async function discover({ force = false } = {}) {
    if (!force && cached && Date.now() - cachedAt < cacheTtlMs) {
      return cached;
    }
    if (inFlight && !force) {
      return inFlight;
    }
    inFlight = (async () => {
      try {
        const allNodes = await rpc.getClusterNodes();
        const onlineNodes = allNodes.filter((n) => n.online);
        const results = await Promise.all(onlineNodes.map((n) => probeSingleNode(n)));
        const built = buildDiscoveryResult(results);
        cached = built;
        cachedAt = Date.now();
        return built;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function invalidate() {
    cached = null;
    cachedAt = 0;
  }

  return {
    discover,
    invalidate,
    getCached: () => cached,
  };
}

module.exports = {
  REMOTE_PROBE_PY,
  ANDROID_PROBE_NODE,
  extractMarkedJson,
  createDiscoveryService,
};
