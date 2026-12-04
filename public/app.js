(function () {
  const state = {
    overview: null,
    systems: [],
    games: [],
    totalGames: 0,
    offset: 0,
    limit: 48,
    selectedDisplayId: localStorage.getItem("gc.displayId") || "",
    selectedHostId: "",
    selectedSystem: "",
    query: "",
    sort: "saved",
    autoSelectHost: localStorage.getItem("gc.autoHost") !== "0",
    loadingGames: false,
    casting: false,
  };

  const $ = (id) => document.getElementById(id);

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toast(msg, kind = "ok") {
    const wrap = $("toastWrap");
    wrap.innerHTML = `<div class="toast ${kind}">${esc(msg)}</div>`;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { wrap.innerHTML = ""; }, 4200);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function pickDefaultDisplay(displays) {
    if (!displays || !displays.length) return "";
    if (state.selectedDisplayId && displays.some((d) => d.id === state.selectedDisplayId)) {
      return state.selectedDisplayId;
    }
    const nonHostTv = displays.find((d) => d.kind === "node" && d.canStreamMoonlight && !d.isGameHost);
    return (nonHostTv || displays[0]).id;
  }

  function renderHeaderAndSession() {
    const ov = state.overview;
    if (!ov) return;
    const disc = ov.discovery || {};
    const hosts = disc.gameHosts || [];
    const displays = disc.displays || [];
    const ctrl = disc.controllers || {};
    const totalGames = hosts.reduce((a, h) => a + ((h.retropie && h.retropie.totalGames) || 0) + ((h.sunshine && h.sunshine.apps && h.sunshine.apps.length) || 0) + ((h.steam && h.steam.gamesCount) || 0), 0);

    $("subStatus").textContent = `${hosts.length} game host(s) · ${displays.length} screen(s) · ${totalGames.toLocaleString()} games discovered`;
    $("pillHosts").textContent = `Hosts: ${hosts.length} (${totalGames.toLocaleString()} games)`;
    $("pillHosts").className = `pill ${hosts.length ? "live" : "warn"}`;

    const rx = (ctrl.connectedReceivers || [])[0];
    $("pillCtrl").textContent = rx ? `🎮 ${rx.deviceName} (${rx.nodeId})` : "🎮 Controller Standby";
    $("pillCtrl").className = `pill ${rx ? "live" : "warn"}`;

    // Active session (explicit or detected live emulator/moonlight)
    const activeHostRunning = hosts.find((h) => h.activeApp === "retroarch");
    const activeDisplayStream = displays.find((d) => d.activeApp === "moonlight");
    const sess = ov.activeSession;
    const card = $("activeSessionCard");
    if (sess || activeHostRunning || activeDisplayStream) {
      const title = sess ? sess.game.title : (activeHostRunning ? `Live Game on ${activeHostRunning.label}` : "Live Moonlight Stream");
      const routeTxt = sess
        ? `${sess.game.hostId} → ${sess.displayLabel}`
        : `${activeHostRunning ? activeHostRunning.nodeId : "Host"} → ${activeDisplayStream ? activeDisplayStream.label : "Local TV"}`;
      card.style.display = "block";
      card.innerHTML = `
        <div class="between">
          <div>
            <div class="row">
              <span class="pill live">● LIVE</span>
              <strong>${esc(title)}</strong>
            </div>
            <div class="xs" style="margin-top:4px">Screen: ${esc(routeTxt)} · Controller target: <strong>${esc(ctrl.activeTargetId || "—")}</strong></div>
          </div>
          <button class="btn btn-danger" id="btnStopCast">⏹ Stop Game &amp; Back to TV</button>
        </div>
      `;
      $("btnStopCast").onclick = handleStopCast;
    } else {
      card.style.display = "none";
    }
  }

  function renderDisplays() {
    const disc = (state.overview && state.overview.discovery) || {};
    const displays = disc.displays || [];
    state.selectedDisplayId = pickDefaultDisplay(displays);
    const sel = displays.find((d) => d.id === state.selectedDisplayId);
    $("selectedDisplayHint").textContent = sel ? `Selected: ${sel.label}` : "No screens found";

    $("displayGrid").innerHTML = displays.map((d) => {
      const selected = d.id === state.selectedDisplayId;
      const badge = d.kind === "client-app"
        ? '<span class="pill sky">Client App</span>'
        : `<span class="pill ${d.activeApp !== "idle" ? "live" : ""}">${esc(d.activeApp || "idle")}</span>`;
      const sunshineHosts = (disc.gameHosts || []).filter((h) => h.sunshine && h.sunshine.installed && h.nodeId !== d.nodeId);
      const pairedList = Array.isArray(d.pairedSunshineHosts) ? d.pairedSunshineHosts : [];
      const unpairedHosts = sunshineHosts.filter((h) => !pairedList.includes(h.nodeId));
      const pairHtml = d.kind === "node" && d.canStreamMoonlight
        ? [
            pairedList.length ? `<span class="pill live">Paired: ${esc(pairedList.join(", "))} ✓</span>` : "",
            ...unpairedHosts.map((uh) => `<button class="btn btn-sm" data-pair-display="${esc(d.id)}" data-pair-host="${esc(uh.nodeId)}">Pair ${esc(uh.nodeId)}</button>`),
          ].filter(Boolean).join(" ")
        : "";
      return `
        <div class="target-card ${selected ? "selected" : ""}" data-select-display="${esc(d.id)}">
          <div class="between">
            <strong style="font-size:13.5px">${esc(d.label)}</strong>
            ${badge}
          </div>
          <div class="xs">${esc(d.subtitle || (d.resolution ? `HDMI ${d.resolution}` : d.lanIp || ""))}</div>
          <div class="row" style="margin-top:2px">
            ${d.isGameHost ? '<span class="pill sky">Direct Host</span>' : ""}
            ${pairHtml}
          </div>
        </div>
      `;
    }).join("") || '<div class="xs">No display targets found on the network.</div>';

    document.querySelectorAll("[data-select-display]").forEach((el) => {
      el.onclick = (e) => {
        if (e.target.closest("[data-pair-display]")) return;
        state.selectedDisplayId = el.getAttribute("data-select-display");
        localStorage.setItem("gc.displayId", state.selectedDisplayId);
        renderDisplays();
        renderGames();
      };
    });
    document.querySelectorAll("[data-pair-display]").forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const displayId = btn.getAttribute("data-pair-display");
        const hostId = btn.getAttribute("data-pair-host");
        const hosts = (disc.gameHosts || []).filter((h) => h.sunshine && h.sunshine.installed);
        const targetHostId = hostId || (hosts[0] && hosts[0].nodeId);
        if (!targetHostId) return toast("No Sunshine host discovered to pair with", "err");
        try {
          btn.disabled = true;
          await api("api/displays/pair", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ displayId, hostId: targetHostId }),
          });
          toast(`Paired ${displayId} with ${targetHostId}`);
          await loadOverview(true);
        } catch (err) {
          btn.disabled = false;
          toast(err.message, "err");
        }
      };
    });
  }

  function renderComputeHosts() {
    const disc = (state.overview && state.overview.discovery) || {};
    const hosts = disc.gameHosts || [];
    const androidNodes = disc.androidNodes || [];
    const totalAndroidFree = androidNodes.reduce((a, n) => a + (n.freeGb || 0), 0);
    const totalAndroidGames = androidNodes.reduce((a, n) => a + (n.vaultGamesCount || 0), 0);
    $("androidVaultSummary").textContent = androidNodes.length
      ? `${androidNodes.length} Android phone(s) online · ${totalAndroidFree.toFixed(1)} GB free · ${totalAndroidGames} vault ROMs`
      : "No Android vault nodes probed";

    const tierLabel = (t) =>
      t === "pc-gpu" ? "PC + HW Encode" : t === "android-flagship" ? "Android Flagship" : t === "android-mid" ? "Android Mid" : "SBC";
    const encLabel = (e) =>
      e === "nvenc" ? "NVENC" : e === "vaapi" ? "VA-API" : e === "mediacodec" ? "MediaCodec" : "SW";

    const hostCards = hosts.map((h) => {
      const steamCnt = (h.steam && h.steam.gamesCount) || 0;
      const romCnt = (h.retropie && h.retropie.totalGames) || 0;
      const metaParts = [];
      if (steamCnt) metaParts.push(`${steamCnt} Steam`);
      if (romCnt) metaParts.push(`${romCnt} ROMs`);
      if (h.freeGb != null) metaParts.push(`${h.freeGb} GB free`);
      return `
        <div class="target-card">
          <div class="between">
            <strong style="font-size:13px">${esc(h.label)}</strong>
            <span class="pill ${h.tier === "pc-gpu" ? "live" : "sky"}">${esc(tierLabel(h.tier))}</span>
          </div>
          <div class="row">
            <span class="pill">${esc(encLabel(h.hardwareEncode))}</span>
            ${h.isDockerSteam ? '<span class="pill live">Steam Docker</span>' : ""}
            ${h.sunshine && h.sunshine.needsSetup ? '<span class="pill warn">Sunshine Setup Needed</span>' : ""}
            ${h.isAndroidVault ? '<span class="pill sky">ROM Vault</span>' : ""}
          </div>
          <div class="xs">${esc(metaParts.join(" · ") || h.lanIp || "Ready")}</div>
          ${h.webUiUrl ? `<div><a class="btn btn-sm btn-teal" href="${esc(h.webUiUrl)}" target="_blank" rel="noopener">Open Steam UI (:8483) ↗</a></div>` : ""}
        </div>
      `;
    });

    const storagePhones = androidNodes.filter((a) => !hosts.some((h) => h.nodeId === a.nodeId));
    if (storagePhones.length) {
      hostCards.push(`
        <div class="target-card">
          <div class="between">
            <strong style="font-size:13px">Android Fleet Storage</strong>
            <span class="pill">${storagePhones.length} nodes</span>
          </div>
          <div class="xs">${storagePhones.map((a) => `${a.nodeId} (${a.socModel || "ARM"}, ${a.freeGb != null ? a.freeGb + "GB" : "?"})`).join(" · ")}</div>
        </div>
      `);
    }

    $("computeGrid").innerHTML = hostCards.join("") || '<div class="xs">No compute hosts discovered yet.</div>';
  }

  function renderControllers() {
    const ctrl = ((state.overview && state.overview.discovery) || {}).controllers || {};
    const nodes = ctrl.nodes || [];
    const rx = (ctrl.connectedReceivers || [])[0];
    const paired = ctrl.pairedControllers || [];
    const mode = ctrl.routingMode || "auto";

    const btnMode = $("btnAutoFollow");
    btnMode.textContent = `Auto-Follow: ${mode === "auto" ? "ON" : "OFF"}`;
    btnMode.className = `btn btn-sm ${mode === "auto" ? "btn-teal" : ""}`;
    btnMode.onclick = async () => {
      try {
        const next = mode === "auto" ? "manual" : "auto";
        await api("api/controllers/mode", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: next }),
        });
        toast(`Auto-Follow ${next === "auto" ? "enabled" : "paused"}`);
        await loadOverview(true);
      } catch (err) {
        toast(err.message, "err");
      }
    };

    const pairedSummary = paired.length
      ? paired.map((p) => `${p.devices.map((d) => d.name).join(", ")} on ${p.nodeId}`).join(" · ")
      : "No Bluetooth Stadia controller paired yet";

    const routeBtns = nodes.map((n) => {
      const isActive = n.nodeId === ctrl.activeTargetId;
      return `<button class="btn btn-sm ${isActive ? "btn-teal" : ""}" data-route-ctrl="${esc(n.nodeId)}">${isActive ? "✓ " : ""}${esc(n.nodeId)}</button>`;
    }).join("");

    const pairBtns = nodes.slice(0, 3).map((n) => `<option value="${esc(n.nodeId)}">${esc(n.nodeId)}</option>`).join("");

    $("controllerPanel").innerHTML = `
      <div style="margin-bottom:8px">
        ${rx
          ? `<span class="pill live">Connected: ${esc(rx.deviceName)} via ${esc(rx.nodeId)}</span>`
          : `<span class="pill warn">Controller Off / Standby</span>`}
        <div class="xs" style="margin-top:6px">Paired: ${esc(pairedSummary)}</div>
      </div>
      <div class="xs" style="margin-bottom:5px">Active Target:</div>
      <div class="row" style="margin-bottom:10px">${routeBtns || '<span class="xs">No pocket-gamepad nodes online</span>'}</div>
      ${nodes.length ? `
        <div class="row">
          <select id="pairNodeSelect" style="padding:5px 8px;font-size:12px">${pairBtns}</select>
          <button class="btn btn-sm" id="btnPairBt">Pair New BT Controller</button>
        </div>
      ` : ""}
    `;

    document.querySelectorAll("[data-route-ctrl]").forEach((btn) => {
      btn.onclick = async () => {
        const targetId = btn.getAttribute("data-route-ctrl");
        try {
          await api("api/controllers/route", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetId }),
          });
          toast(`Controller routed to ${targetId}`);
          await loadOverview(true);
        } catch (err) {
          toast(err.message, "err");
        }
      };
    });

    const pairBtn = $("btnPairBt");
    if (pairBtn) {
      pairBtn.onclick = async () => {
        const nodeId = $("pairNodeSelect").value;
        try {
          await api("api/controllers/pair", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ nodeId, timeoutSec: 30 }),
          });
          toast(`Scanning on ${nodeId} — hold Y + Stadia button for 2s until orange flash!`);
        } catch (err) {
          toast(err.message, "err");
        }
      };
    }
  }

  function renderRecent() {
    const hist = (state.overview && state.overview.history) || [];
    const card = $("recentCard");
    if (!hist.length) {
      card.style.display = "none";
      return;
    }
    card.style.display = "block";
    $("recentStrip").innerHTML = hist.slice(0, 8).map((g, i) => `
      <div class="recent-pill" data-recent-idx="${i}">
        <div>
          <div style="font-size:12.5px;font-weight:700">${esc(g.title)}</div>
          <div class="xs">${esc(g.systemLabel || g.system)} · ${esc(g.hostId)}</div>
        </div>
        <span class="pill sky">▶ Play</span>
      </div>
    `).join("");
    document.querySelectorAll("[data-recent-idx]").forEach((el) => {
      el.onclick = () => {
        const g = hist[Number(el.getAttribute("data-recent-idx"))];
        if (g) launchGame(g);
      };
    });
  }

  function renderFilters() {
    const hosts = ((state.overview && state.overview.discovery) || {}).gameHosts || [];
    $("hostChips").innerHTML = [
      `<button class="chip ${!state.selectedHostId ? "active" : ""}" data-host="">All Hosts (${hosts.length})</button>`,
      ...hosts.map((h) => `<button class="chip ${state.selectedHostId === h.nodeId ? "active" : ""}" data-host="${esc(h.nodeId)}">${esc(h.label)}</button>`),
    ].join("");
    document.querySelectorAll("[data-host]").forEach((btn) => {
      btn.onclick = () => {
        state.selectedHostId = btn.getAttribute("data-host");
        state.offset = 0;
        loadSystems().then(loadGames);
      };
    });

    const sysList = state.systems || [];
    if (!state.selectedSystem && !state.query && sysList.length) {
      state.selectedSystem = sysList[0].id;
    }
    $("systemChips").innerHTML = [
      `<button class="chip ${state.selectedSystem === "all" ? "active" : ""}" data-sys="all">All Systems</button>`,
      ...sysList.map((s) => `<button class="chip ${state.selectedSystem === s.id ? "active" : ""}" data-sys="${esc(s.id)}">${esc(s.label)} (${s.count})</button>`),
    ].join("");
    document.querySelectorAll("[data-sys]").forEach((btn) => {
      btn.onclick = () => {
        state.selectedSystem = btn.getAttribute("data-sys");
        state.offset = 0;
        renderFilters();
        loadGames();
      };
    });
  }

  function renderGames() {
    const displays = ((state.overview && state.overview.discovery) || {}).displays || [];
    const selDisp = displays.find((d) => d.id === state.selectedDisplayId);
    const dispName = selDisp ? (selDisp.nodeId || "This Device") : "Screen";

    if (state.loadingGames) {
      $("gamesGrid").innerHTML = '<div class="xs">Loading games from host...</div>';
      return;
    }
    if (!state.games.length) {
      $("gamesGrid").innerHTML = '<div class="xs">No matching games found. Try another system or search query.</div>';
      $("pagerBar").innerHTML = "";
      return;
    }

    $("gamesGrid").innerHTML = state.games.map((g, idx) => {
      const artUrl = g.artRelPath ? `api/art?host=${encodeURIComponent(g.hostId)}&path=${encodeURIComponent(g.artRelPath)}` : "";
      return `
        <div class="game-card">
          <div class="art-wrap">
            ${artUrl
              ? `<img loading="lazy" src="${artUrl}" alt="${esc(g.title)}" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" /><div class="art-fallback" style="display:none">${esc(g.title)}</div>`
              : `<div class="art-fallback">${esc(g.title)}</div>`}
            <span class="art-badge">${esc((g.system || "").toUpperCase())}</span>
            ${g.hasSave ? '<span class="save-badge">Save ✓</span>' : ""}
          </div>
          <div class="game-body">
            <div class="game-title">${esc(g.title)}</div>
            <div class="xs">${esc(g.hostId)}${g.genre ? ` · ${esc(g.genre)}` : ""}</div>
            ${g.description ? `<div class="game-desc">${esc(g.description)}</div>` : ""}
            <div class="game-foot">
              <button class="btn btn-primary btn-sm" style="width:100%;justify-content:center" data-play-idx="${idx}" ${state.casting ? "disabled" : ""}>
                ▶ Play on ${esc(dispName)}
              </button>
            </div>
          </div>
        </div>
      `;
    }).join("");

    document.querySelectorAll("[data-play-idx]").forEach((btn) => {
      btn.onclick = () => {
        const g = state.games[Number(btn.getAttribute("data-play-idx"))];
        if (g) launchGame(g);
      };
    });

    const start = state.offset + 1;
    const end = Math.min(state.totalGames, state.offset + state.games.length);
    $("libMeta").textContent = `Showing ${start}–${end} of ${state.totalGames}`;
    $("pagerBar").innerHTML = `
      <button class="btn btn-sm" id="btnPrev" ${state.offset <= 0 ? "disabled" : ""}>← Previous</button>
      <span class="xs">Page ${Math.floor(state.offset / state.limit) + 1} of ${Math.max(1, Math.ceil(state.totalGames / state.limit))}</span>
      <button class="btn btn-sm" id="btnNext" ${end >= state.totalGames ? "disabled" : ""}>Next →</button>
    `;
    $("btnPrev").onclick = () => { state.offset = Math.max(0, state.offset - state.limit); loadGames(); };
    $("btnNext").onclick = () => { state.offset += state.limit; loadGames(); };
  }

  function renderAutoHostBtn() {
    const btn = $("btnAutoHost");
    if (!btn) return;
    btn.textContent = `Auto (Best Host): ${state.autoSelectHost ? "ON" : "OFF"}`;
    btn.className = `btn btn-sm ${state.autoSelectHost ? "btn-teal" : ""}`;
  }

  async function launchGame(game) {
    if (state.casting) return;
    const displayId = state.selectedDisplayId || game.hostId;
    state.casting = true;
    renderGames();
    toast(`Casting ${game.title} to ${displayId}...`);
    try {
      const res = await api("api/cast/launch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ game, displayId, autoSelectHost: state.autoSelectHost }),
      });
      if (res.clientConnect) {
        toast(res.clientConnect.instructions);
      } else {
        const actualHost = (res.session && res.session.game && res.session.game.hostId) || game.hostId;
        toast(`Playing ${game.title} via ${actualHost} → ${displayId} (controller → ${res.session.controllerTargetId})`);
      }
      await loadOverview(false);
    } catch (err) {
      toast(`Launch failed: ${err.message}`, "err");
    } finally {
      state.casting = false;
      renderGames();
    }
  }

  async function handleStopCast() {
    try {
      await api("api/cast/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restoreKodi: true }),
      });
      toast("Game stopped and TV restored to Kodi");
      await loadOverview(true);
    } catch (err) {
      toast(err.message, "err");
    }
  }

  async function loadOverview(force = false) {
    state.overview = await api(`api/overview${force ? "?refresh=1" : ""}`);
    renderHeaderAndSession();
    renderDisplays();
    renderControllers();
    renderRecent();
    renderComputeHosts();
    renderAutoHostBtn();
  }

  async function loadSystems() {
    const params = new URLSearchParams();
    if (state.selectedHostId) params.set("host", state.selectedHostId);
    const res = await api(`api/library/systems?${params.toString()}`);
    state.systems = res.systems || [];
    renderFilters();
  }

  async function loadGames() {
    state.loadingGames = true;
    renderGames();
    try {
      const params = new URLSearchParams({
        limit: String(state.limit),
        offset: String(state.offset),
        sort: state.sort,
      });
      if (state.selectedHostId) params.set("host", state.selectedHostId);
      if (state.query) {
        params.set("q", state.query);
        if (state.selectedSystem && state.selectedSystem !== "all") params.set("system", state.selectedSystem);
      } else if (state.selectedSystem) {
        params.set("system", state.selectedSystem);
      }
      const res = await api(`api/library/games?${params.toString()}`);
      state.games = res.games || [];
      state.totalGames = res.total || 0;
    } catch (err) {
      toast(err.message, "err");
      state.games = [];
      state.totalGames = 0;
    } finally {
      state.loadingGames = false;
      renderGames();
    }
  }

  $("btnAutoHost").onclick = () => {
    state.autoSelectHost = !state.autoSelectHost;
    localStorage.setItem("gc.autoHost", state.autoSelectHost ? "1" : "0");
    renderAutoHostBtn();
    toast(`Auto Best-Host routing ${state.autoSelectHost ? "enabled" : "disabled"}`);
  };

  $("btnRefresh").onclick = async () => {
    try {
      await api("api/discover", { method: "POST" });
      await loadOverview(false);
      await loadSystems();
      await loadGames();
      toast("Network scan updated");
    } catch (err) {
      toast(err.message, "err");
    }
  };

  let searchTimer = null;
  $("searchInput").oninput = (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = e.target.value.trim();
      state.offset = 0;
      if (state.query && state.selectedSystem !== "all") {
        state.selectedSystem = "all";
        renderFilters();
      }
      loadGames();
    }, 280);
  };

  $("sortSelect").onchange = (e) => {
    state.sort = e.target.value;
    state.offset = 0;
    loadGames();
  };

  (async function init() {
    try {
      await loadOverview(false);
      await loadSystems();
      await loadGames();
    } catch (err) {
      toast(`Failed to load Game Caster: ${err.message}`, "err");
    }
  })();
})();
