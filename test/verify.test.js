"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
process.env.POCKET_CLOUD_SITE_CONFIG = "none";

const { createGameCasterApp } = require("../server");
const libMod = require("../lib/library");
const orchMod = require("../lib/orchestrator");

function runSyntaxChecks() {
  const root = path.resolve(__dirname, "..");
  const files = [
    path.join(root, "server.js"),
    path.join(root, "lib", "shared-loader.js"),
    path.join(root, "lib", "rpc.js"),
    path.join(root, "lib", "discovery.js"),
    path.join(root, "lib", "library.js"),
    path.join(root, "lib", "orchestrator.js"),
  ];
  for (const f of files) {
    execFileSync(process.execPath, ["-c", f]);
  }
  console.log(`[PASS] Syntax check passed for ${files.length} JS files`);
}

function runParserAndRoutingTests() {
  const xml = `<?xml version="1.0"?>
  <gameList>
    <game>
      <path>./DemoGame1.PBP</path>
      <name>Demo Game &amp; Friends</name>
      <desc>Classic platformer</desc>
      <image>./boxart/DemoGame1.png</image>
      <genre>Platform</genre>
      <players>1</players>
    </game>
  </gameList>`;
  const parsed = libMod.parseGamelistXml(xml);
  assert.strictEqual(parsed.get("DemoGame1.PBP").name, "Demo Game & Friends");
  assert.strictEqual(parsed.get("DemoGame1.PBP").genre, "Platform");

  const acf = `"AppState" { "appid" "620" "name" "Portal 2" "installdir" "Portal 2" }`;
  const steam = libMod.parseSteamAcf(acf);
  assert.strictEqual(steam.appId, "620");
  assert.strictEqual(steam.name, "Portal 2");

  assert.strictEqual(libMod.isSafeRelImagePath("RetroPie/roms/psx/boxart/Crash.png"), true);
  assert.strictEqual(libMod.isSafeRelImagePath("../etc/passwd.png"), false);
  assert.strictEqual(libMod.isSafeRelImagePath("/abs/path.png"), false);
  assert.strictEqual(libMod.isSafeRelImagePath("RetroPie/roms/psx/Crash.PBP"), false);

  const mockDisc = {
    gameHosts: [
      {
        nodeId: "server-1",
        online: true,
        tier: "pc-gpu",
        sunshine: { running: true, apps: [{ name: "Steam" }] },
        steam: { present: true, gamesCount: 1 },
        retropie: { systems: [{ id: "psx", count: 5 }] },
      },
      {
        nodeId: "game-host-1",
        online: true,
        tier: "sbc",
        sunshine: { running: true, apps: [{ name: "RetroPie" }] },
        retropie: { systems: [{ id: "psx", count: 5 }, { id: "n64", count: 3 }] },
      },
      {
        nodeId: "node-android-6",
        online: true,
        platform: "android",
        tier: "android-flagship",
        emulators: [],
        retropie: { systems: [{ id: "nes", count: 10 }, { id: "psx", count: 1 }] },
      },
    ],
  };
  assert.strictEqual(
    orchMod.pickBestHost({ game: { hostId: "game-host-1", sourceType: "retropie", system: "psx" }, displayId: "media-box-1", discovery: mockDisc }).hostId,
    "server-1"
  );
  assert.strictEqual(
    orchMod.pickBestHost({ game: { hostId: "game-host-1", sourceType: "retropie", system: "n64" }, displayId: "media-box-1", discovery: mockDisc }).hostId,
    "game-host-1"
  );
  assert.strictEqual(
    orchMod.pickBestHost({ game: { hostId: "server-1", sourceType: "steam", appId: "620" }, displayId: "media-box-1", discovery: mockDisc }).hostId,
    "server-1"
  );
  const mockDiscWithGc = {
    gameHosts: [
      {
        ...mockDisc.gameHosts[0],
        retropie: { systems: [{ id: "psx", count: 5 }, { id: "gc", count: 9 }] },
      },
      {
        ...mockDisc.gameHosts[1],
        retropie: { systems: [{ id: "psx", count: 5 }, { id: "n64", count: 3 }, { id: "gc", count: 9 }] },
      },
      mockDisc.gameHosts[2],
    ],
  };
  assert.strictEqual(
    orchMod.pickBestHost({ game: { hostId: "game-host-1", sourceType: "retropie", system: "gc" }, displayId: "media-box-1", discovery: mockDiscWithGc }).hostId,
    "server-1"
  );
  const mockDiscWithHeavy = {
    gameHosts: [
      {
        ...mockDisc.gameHosts[0],
        retropie: { systems: [{ id: "psx", count: 5 }, { id: "gc", count: 9 }, { id: "n64", count: 10 }, { id: "dreamcast", count: 14 }] },
      },
      {
        ...mockDisc.gameHosts[1],
        retropie: { systems: [{ id: "psx", count: 5 }, { id: "n64", count: 3 }, { id: "gc", count: 9 }, { id: "dreamcast", count: 14 }] },
      },
      mockDisc.gameHosts[2],
    ],
  };
  assert.strictEqual(
    orchMod.pickBestHost({ game: { hostId: "game-host-1", sourceType: "retropie", system: "dreamcast" }, displayId: "media-box-1", discovery: mockDiscWithHeavy }).hostId,
    "server-1"
  );
  assert.strictEqual(
    orchMod.pickBestHost({ game: { hostId: "game-host-1", sourceType: "retropie", system: "n64" }, displayId: "media-box-1", discovery: mockDiscWithHeavy }).hostId,
    "server-1"
  );

  const mlEmbeddedCmd = orchMod.buildMoonlightStartCmd({
    moonlightCmdPath: "/opt/retropie/supplementary/moonlight/moonlight.sh",
    moonlightGlobalConf: "/opt/retropie/configs/all/moonlight/global.conf",
    streamApp: "RetroPie",
    hostIp: "192.0.2.78",
  });
  assert(!mlEmbeddedCmd.includes("&;"), "Must not emit invalid bash '&;' sequence");
  assert(!mlEmbeddedCmd.includes("pgrep -E"), "pgrep must not use unsupported -E flag");
  assert(mlEmbeddedCmd.includes("-app 'RetroPie' '192.0.2.78'"));
  execFileSync("bash", ["-n", "-c", mlEmbeddedCmd]);

  const mlQtCmd = orchMod.buildMoonlightStartCmd({
    moonlightCmdPath: "/usr/bin/moonlight-qt",
    moonlightGlobalConf: null,
    streamApp: "Steam Big Picture",
    hostIp: "192.0.2.26",
  });
  assert(mlQtCmd.includes("stream '192.0.2.26' 'Steam Big Picture'"));
  execFileSync("bash", ["-n", "-c", mlQtCmd]);

  const mlStopCmd = orchMod.buildMoonlightStopCmd({ restoreKodi: true });
  assert(!mlStopCmd.includes("&;"));
  assert(!mlStopCmd.includes("pgrep -E"));
  assert(mlStopCmd.includes("kodi-standalone"));
  execFileSync("bash", ["-n", "-c", mlStopCmd]);

  console.log("[PASS] Parser & smart host routing tests passed");
}

async function runIntegrationTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-test-"));
  const historyPath = path.join(tmpDir, "history.json");
  const execCalls = [];
  const gamepadCalls = [];
  let simulateServerGcReady = false;
  let simulateServerNeedsSetup = false;

  const fakeNodes = [
    { nodeId: "server-1", alias: "server-1", online: true, platform: "linux", lanIp: "192.0.2.26", port: 8088, osName: "Ubuntu 24.04" },
    { nodeId: "game-host-1", alias: "game-host-1", online: true, platform: "linux", lanIp: "192.0.2.78", port: 8080, osName: "Debian 12" },
    { nodeId: "media-box-1", alias: "media-box-1", online: true, platform: "linux", lanIp: "192.0.2.35", port: 8080, osName: "Raspbian 10" },
    { nodeId: "node-android-6", alias: "node-android-6", online: true, platform: "android", lanIp: "192.0.2.250", port: 8080 },
    { nodeId: "node-android-1", alias: "node-android-1", online: true, platform: "android", lanIp: "192.0.2.38", port: 8080 },
  ];

  const fakePng = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

  const fakeRpc = {
    selfNodeId: "node-android-1",
    getClusterNodes: async () => fakeNodes,
    execOnNode: async (node, cmd) => {
      execCalls.push({ nodeId: node.nodeId, cmd });
      let decoded = cmd;
      const pyB64 = String(cmd).match(/b64decode\("([A-Za-z0-9+/=]+)"\)/);
      const nodeB64 = String(cmd).match(/Buffer\.from\("([A-Za-z0-9+/=]+)"/);
      if (pyB64) {
        decoded = Buffer.from(pyB64[1], "base64").toString("utf8");
      } else if (nodeB64) {
        decoded = Buffer.from(nodeB64[1], "base64").toString("utf8");
      }

      if (decoded.includes("__GC_ANDROID__")) {
        if (node.nodeId === "node-android-6") {
          return {
            stdout: "__GC_ANDROID__" + JSON.stringify({
              platform: "android",
              socModel: "SM8150",
              productModel: "GM1917",
              ramGb: 8.0,
              freeGb: 211.0,
              hasVault: true,
              hasBios: true,
              vaultRoot: "/data/data/com.termux/files/home/games-vault/roms",
              vaultSystems: [{ id: "nes", count: 3, hasGamelist: false, hasBoxart: false, hasEmulator: false }],
              emulators: ["com.retroarch.aarch64"],
            }),
          };
        }
        return {
          stdout: "__GC_ANDROID__" + JSON.stringify({
            platform: "android",
            socModel: "SM4450",
            productModel: "Phone",
            ramGb: 6.0,
            freeGb: 91.0,
            hasVault: false,
            hasBios: false,
            vaultRoot: null,
            vaultSystems: [],
            emulators: [],
          }),
        };
      }

      if (decoded.includes("__GC_PROBE__")) {
        if (node.nodeId === "server-1") {
          return {
            stdout: "__GC_PROBE__" + JSON.stringify({
              compute: {
                arch: "x86_64",
                freeGb: 203.0,
                hardwareEncode: "vaapi",
                dockerSteamRunning: true,
                wiredIp: simulateServerGcReady ? "192.0.2.187" : null,
                sunshineStatePath: "/home/user/steam-headless/home/.config/sunshine/sunshine_state.json",
              },
              sunshine: {
                installed: true,
                running: !simulateServerNeedsSetup,
                needsSetup: simulateServerNeedsSetup,
                statePath: "/home/user/steam-headless/home/.config/sunshine/sunshine_state.json",
                apps: [{ name: "Desktop" }, { name: "Steam Big Picture" }],
                pairedClients: [],
              },
              retropie: simulateServerGcReady
                ? {
                    present: true,
                    romsRoot: "/home/user/steam-headless/games/roms",
                    romsRoots: ["/home/user/steam-headless/games/roms"],
                    systems: [
                      { id: "gc", count: 9, romsRoot: "/home/user/steam-headless/games/roms", hasEmulator: true },
                      { id: "dreamcast", count: 14, romsRoot: "/home/user/steam-headless/games/roms", hasEmulator: true },
                      { id: "n64", count: 5, romsRoot: "/home/user/steam-headless/games/roms", hasEmulator: true },
                    ],
                  }
                : { present: false, romsRoot: null, romsRoots: [], systems: [] },
              steam: { present: true, steamRoot: "/home/user/steam-headless/home/.local/share/Steam/steamapps", gamesCount: 1 },
              moonlight: { installed: false },
              display: { hasHdmi: false, hasKodi: false, kodiRunning: false, activeApp: "idle" },
              localGamepads: 0,
            }),
          };
        }
        if (node.nodeId === "game-host-1") {
          return {
            stdout: "__GC_PROBE__" + JSON.stringify({
              compute: { arch: "aarch64", freeGb: 90.0, hardwareEncode: "software", dockerSteamRunning: false },
              sunshine: { installed: true, running: true, apps: [{ name: "RetroPie" }, { name: "Desktop" }], pairedClients: [{ name: "media-box-1", uuid: "U1" }] },
              retropie: { present: true, romsRoot: "/home/user/RetroPie/roms", romsRoots: ["/home/user/RetroPie/roms"], systems: [{ id: "psx", count: 2, hasGamelist: true, hasBoxart: true, hasEmulator: true }] },
              steam: { present: false, gamesCount: 0 },
              moonlight: { installed: false },
              display: { hasHdmi: true, resolution: "1920x1080", hasKodi: true, kodiRunning: false, activeApp: "emulationstation" },
              localGamepads: 0,
            }),
          };
        }
        return {
          stdout: "__GC_PROBE__" + JSON.stringify({
            compute: { arch: "armv7l", freeGb: 12.0, hardwareEncode: "software", dockerSteamRunning: false },
            sunshine: { installed: false, running: false, apps: [], pairedClients: [] },
            retropie: { present: false, systems: [] },
            steam: { present: false, gamesCount: 0 },
            moonlight: { installed: true, cmdPath: "/opt/retropie/supplementary/moonlight/moonlight.sh", hasCert: true, globalConfPath: "/opt/retropie/configs/all/moonlight/global.conf" },
            display: { hasHdmi: true, resolution: "1920x1080", hasKodi: true, kodiRunning: true, activeApp: "kodi" },
            localGamepads: 1,
          }),
        };
      }

      if (decoded.includes("__GC_STEAM__")) {
        return {
          stdout: "__GC_STEAM__" + JSON.stringify([{ appId: "620", title: "Portal 2" }]),
        };
      }

      if (decoded.includes("__GC_GAMES__")) {
        if (node.nodeId === "node-android-6") {
          return {
            stdout: "__GC_GAMES__" + JSON.stringify([
              {
                system: "nes",
                filename: "Super Mario Bros.nes",
                romPath: "/data/data/com.termux/files/home/games-vault/roms/nes/Super Mario Bros.nes",
                title: "Super Mario Bros",
                description: "8-bit classic",
                hasSave: false,
                artRelPath: null,
              },
            ]),
          };
        }
        return {
          stdout: "__GC_GAMES__" + JSON.stringify([
            {
              system: "psx",
              filename: "DemoGame1.PBP",
              romPath: "/home/user/RetroPie/roms/psx/DemoGame1.PBP",
              title: "Demo Game 1",
              description: "Spin and jump!",
              genre: "Platform",
              players: "1",
              hasSave: true,
              artRelPath: "RetroPie/roms/psx/boxart/DemoGame1.png",
            },
          ]),
        };
      }
      if (String(cmd).includes("client.pem")) {
        return { stdout: "A".repeat(220) };
      }
      return { stdout: "OK" };
    },
    readNodeFileBase64: async (node, relPath) => {
      assert.strictEqual(node.nodeId, "game-host-1");
      assert.strictEqual(relPath, "RetroPie/roms/psx/boxart/DemoGame1.png");
      return fakePng;
    },
    gamepadRequest: async (node, method, subPath, body) => {
      gamepadCalls.push({ nodeId: node.nodeId, method, subPath, body });
      if (method === "GET" && subPath === "/status") {
        return {
          ok: true,
          status: 200,
          data: {
            nodeId: node.nodeId,
            label: node.nodeId === "game-host-1" ? "GameHost (Media Room)" : node.nodeId === "server-1" ? "Server-1" : "Sitting Room TV",
            activeTargetId: "game-host-1",
            routingMode: "auto",
            receiver: nOrConnected(node.nodeId),
          },
        };
      }
      return { ok: true, status: 200, data: { ok: true } };
    },
  };

  function nOrConnected(id) {
    return id === "media-box-1" ? { connected: true, deviceName: "Stadia-0001", btPairedStadia: [{ name: "Stadia-0001" }] } : { connected: false, btPairedStadia: [] };
  }

  const app = createGameCasterApp({
    port: 0,
    basePath: "/game-caster",
    disableMqtt: true,
    rpc: fakeRpc,
    historyPath,
  });

  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}/game-caster`;

  try {
    const hRes = await fetch(`${base}/api/health`);
    assert.strictEqual(hRes.status, 200);
    const hJson = await hRes.json();
    assert.strictEqual(hJson.ok, true);

    const ovRes = await fetch(`${base}/api/overview`);
    assert.strictEqual(ovRes.status, 200);
    const ovJson = await ovRes.json();
    const hostMap = Object.fromEntries(ovJson.discovery.gameHosts.map((h) => [h.nodeId, h]));
    assert(hostMap["server-1"] && hostMap["server-1"].tier === "pc-gpu" && hostMap["server-1"].isDockerSteam === true);
    assert.strictEqual(hostMap["server-1"].webUiUrl, "https://192.0.2.26:8483");
    assert(hostMap["node-android-6"] && hostMap["node-android-6"].tier === "android-flagship");
    assert.strictEqual(ovJson.discovery.androidNodes.length, 2);
    // game-host-1 + media-box-1 + virtual client:this-device (server-1 is headless Docker host)
    assert.strictEqual(ovJson.discovery.displays.length, 3);
    assert.strictEqual(ovJson.discovery.controllers.connectedReceivers[0].nodeId, "media-box-1");

    const sysRes = await fetch(`${base}/api/library/systems`);
    const sysJson = await sysRes.json();
    assert(sysJson.systems.some((s) => s.id === "psx" && s.count === 2));
    assert(sysJson.systems.some((s) => s.id === "nes" && s.count === 3));
    assert(sysJson.systems.some((s) => s.id === "steam" && s.count === 1));
    assert(sysJson.systems.some((s) => s.id === "sunshine"));

    // Verify Android NES ROMs are indexed via b64NodeCmd
    const nesRes = await fetch(`${base}/api/library/games?host=node-android-6&system=nes`);
    const nesJson = await nesRes.json();
    const marioGame = nesJson.games.find((g) => g.title === "Super Mario Bros");
    assert(marioGame);

    // Launch an Android vault game directly on node-android-6 -> invokes /apps/launch with com.retroarch.aarch64
    const androidLaunchRes = await fetch(`${base}/api/cast/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game: marioGame, displayId: "client:this-device", autoSelectHost: false }),
    });
    assert.strictEqual(androidLaunchRes.status, 200);
    const androidLaunchJson = await androidLaunchRes.json();
    assert.strictEqual(androidLaunchJson.ok, true);
    assert(androidLaunchJson.steps.some((s) => s.step === "launch_android_emulator" && s.packageName === "com.retroarch.aarch64"));
    assert(execCalls.some((c) => c.nodeId === "node-android-6" && Buffer.from((String(c.cmd).match(/Buffer\.from\("([^"]+)"/) || [])[1] || "", "base64").toString("utf8").includes("http://127.0.0.1:8765/apps/launch")));

    const gRes = await fetch(`${base}/api/library/games?q=demo`);
    const gJson = await gRes.json();
    assert(gJson.games.some((g) => g.title === "Demo Game 1" && g.hasSave));
    const demoGame = gJson.games.find((g) => g.title === "Demo Game 1");

    const artRes = await fetch(`${base}/api/art?host=game-host-1&path=${encodeURIComponent(demoGame.artRelPath)}`);
    assert.strictEqual(artRes.status, 200);
    assert.strictEqual(artRes.headers.get("content-type"), "image/png");

    const badArtRes = await fetch(`${base}/api/art?host=game-host-1&path=${encodeURIComponent("../secret.png")}`);
    assert.strictEqual(badArtRes.status, 400);

    // Pair display to Server-1 Docker Sunshine -> must run docker restart steam-headless
    const pairRes = await fetch(`${base}/api/displays/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayId: "media-box-1", hostId: "server-1" }),
    });
    assert.strictEqual(pairRes.status, 200);
    assert(execCalls.some((c) => c.nodeId === "server-1" && c.cmd.includes("docker restart steam-headless")));

    const launchRes = await fetch(`${base}/api/cast/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game: demoGame, displayId: "media-box-1", autoSelectHost: true }),
    });
    assert.strictEqual(launchRes.status, 200);
    const launchJson = await launchRes.json();
    assert.strictEqual(launchJson.ok, true);
    assert.strictEqual(launchJson.session.displayId, "media-box-1");
    assert.strictEqual(launchJson.session.controllerTargetId, "game-host-1");
    assert(gamepadCalls.some((c) => c.method === "POST" && c.subPath === "/route" && c.body.targetId === "game-host-1"));
    assert(execCalls.some((c) => c.nodeId === "media-box-1" && c.cmd.includes("moonlight.sh")));

    const stopRes = await fetch(`${base}/api/cast/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restoreKodi: true }),
    });
    assert.strictEqual(stopRes.status, 200);
    assert(execCalls.some((c) => c.nodeId === "media-box-1" && c.cmd.includes("kodi-standalone")));

    // Verify GameCube XINIT-WM / Dolphin launch generation
    const gcLaunchRes = await fetch(`${base}/api/cast/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        game: {
          id: "game-host-1:retropie:gc:DemoGame2.iso",
          title: "Demo Game 2",
          system: "gc",
          sourceType: "retropie",
          hostId: "game-host-1",
          romPath: "/home/user/RetroPie/roms/gc/DemoGame2.iso",
        },
        displayId: "media-box-1",
        autoSelectHost: false,
      }),
    });
    assert.strictEqual(gcLaunchRes.status, 200);
    const gcExec = execCalls.filter((c) => c.nodeId === "game-host-1" && c.cmd.includes("b64decode")).pop();
    assert(gcExec, "Expected python3 launch command on game-host-1");
    const decodedLaunchPy = Buffer.from(gcExec.cmd.match(/b64decode\("([A-Za-z0-9+/=]+)"\)/)[1], "base64").toString("utf8");
    assert(decodedLaunchPy.includes("XINIT-WM:"));
    assert(decodedLaunchPy.includes("xinit"));
    assert(decodedLaunchPy.includes("/tmp/game-caster-xserver"));
    assert(decodedLaunchPy.includes("dolphin-emu-nog"));

    // Verify GameCube auto-route to Server-1 Docker + cross-host ROM remap + wiredIp + Desktop stream + Pi controller routing
    simulateServerGcReady = true;
    const disc2Res = await fetch(`${base}/api/discover`, { method: "POST" });
    const disc2Json = await disc2Res.json();
    const srv2 = disc2Json.discovery.gameHosts.find((h) => h.nodeId === "server-1");
    assert.strictEqual(srv2.wiredIp, "192.0.2.187");
    assert.strictEqual(srv2.streamIp, "192.0.2.187");
    assert.strictEqual(srv2.webUiUrl, "https://192.0.2.187:8483");
    const srvGcRes = await fetch(`${base}/api/cast/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        game: {
          id: "game-host-1:retropie:gc:DemoGame2.iso",
          title: "Demo Game 2",
          system: "gc",
          sourceType: "retropie",
          hostId: "game-host-1",
          romPath: "/home/user/RetroPie/roms/gc/DemoGame2.iso",
        },
        displayId: "media-box-1",
        autoSelectHost: true,
      }),
    });
    assert.strictEqual(srvGcRes.status, 200);
    const srvGcJson = await srvGcRes.json();
    assert.strictEqual(srvGcJson.session.game.hostId, "server-1");
    assert.strictEqual(srvGcJson.session.game.romPath, "/home/user/steam-headless/games/roms/gc/DemoGame2.iso");
    assert.strictEqual(srvGcJson.session.streamApp, "Desktop");
    assert.strictEqual(srvGcJson.session.controllerTargetId, "media-box-1");
    assert(execCalls.some((c) => c.nodeId === "server-1" && c.cmd.includes("[m]edia-caster-chrome")));
    assert(execCalls.some((c) => c.nodeId === "server-1" && c.cmd.includes("pocket-game-menu.py")));
    assert(execCalls.some((c) => c.nodeId === "server-1" && c.cmd.includes("dolphin-emu -b -C Dolphin.Display.Fullscreen=True -C Dolphin.Interface.SkipNKitWarning=True -e") && c.cmd.includes("/mnt/games/roms/gc/DemoGame2.iso")));
    assert(execCalls.some((c) => c.nodeId === "media-box-1" && c.cmd.includes("'192.0.2.187'")));

    const stopDockerRes = await fetch(`${base}/api/cast/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restoreKodi: true }),
    });
    assert.strictEqual(stopDockerRes.status, 200);
    assert(execCalls.some((c) => c.nodeId === "server-1" && c.cmd.includes("dolphin-emu-nog")));
    assert(execCalls.some((c) => c.nodeId === "server-1" && c.cmd.includes("dolphin-emu-x11")));

    // Verify Dreamcast & N64 cross-host remap + custom RetroArch core resolution on Server-1
    const dcRes = await fetch(`${base}/api/cast/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        game: {
          id: "game-host-1:retropie:dreamcast:DemoGame3.chd",
          title: "Demo Game 3",
          system: "dreamcast",
          sourceType: "retropie",
          hostId: "game-host-1",
          romPath: "/home/user/RetroPie/roms/dreamcast/DemoGame3.chd",
        },
        displayId: "media-box-1",
        autoSelectHost: true,
      }),
    });
    assert.strictEqual(dcRes.status, 200);
    const dcJson = await dcRes.json();
    assert.strictEqual(dcJson.session.game.hostId, "server-1");
    assert.strictEqual(dcJson.session.game.romPath, "/home/user/steam-headless/games/roms/dreamcast/DemoGame3.chd");
    assert(execCalls.some((c) => c.nodeId === "server-1" && c.cmd.includes("flycast_libretro.so") && c.cmd.includes("/home/steamheadless/.config/retroarch/cores")));

    const n64Res = await fetch(`${base}/api/cast/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        game: {
          id: "game-host-1:retropie:n64:DemoGame4.z64",
          title: "Demo Game 4",
          system: "n64",
          sourceType: "retropie",
          hostId: "game-host-1",
          romPath: "/home/user/RetroPie/roms/n64/DemoGame4.z64",
        },
        displayId: "media-box-1",
        autoSelectHost: true,
      }),
    });
    assert.strictEqual(n64Res.status, 200);
    const n64Json = await n64Res.json();
    assert.strictEqual(n64Json.session.game.hostId, "server-1");
    assert(execCalls.some((c) => c.nodeId === "server-1" && c.cmd.includes("mupen64plus_next_libretro.so") && c.cmd.includes("/mnt/games/roms/n64/DemoGame4.z64")));

    // Verify clear 409 guard when Server-1 Sunshine needs one-time Steam Headless setup
    simulateServerNeedsSetup = true;
    await fetch(`${base}/api/discover`, { method: "POST" });
    const needSetupRes = await fetch(`${base}/api/cast/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        game: {
          id: "game-host-1:retropie:gc:DemoGame2.iso",
          title: "Demo Game 2",
          system: "gc",
          sourceType: "retropie",
          hostId: "game-host-1",
          romPath: "/home/user/RetroPie/roms/gc/DemoGame2.iso",
        },
        displayId: "media-box-1",
        autoSelectHost: true,
      }),
    });
    assert.strictEqual(needSetupRes.status, 409);
    const needSetupJson = await needSetupRes.json();
    assert(needSetupJson.error.includes("https://192.0.2.187:8483"));

    console.log("[PASS] Game Caster HTTP discovery, library, art, pairing & cast orchestration tests passed");
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  runSyntaxChecks();
  runParserAndRoutingTests();
  await runIntegrationTests();
  console.log("ALL GAME CASTER TESTS PASSED");
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
