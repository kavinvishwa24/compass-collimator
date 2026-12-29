/**
 * Compass Collimator — Core Engine
 * Pure HTML5 Canvas 2D loop, procedural ocean chart cache, PlayerRig,
 * keyboard & mouse controls, and two-level state machine.
 */
(function () {
  "use strict";

  const LEVELS = window.COMPASS_LEVELS || [];
  const MAX_DT = 0.05;
  const BEAM_RANGE = 680;
  const BEAM_HALF_ANGLE = 0.052; // ~3 degrees collimator tolerance

  const canvas = document.getElementById("game-canvas");
  const ctx = canvas.getContext("2d");

  // Offscreen cache for the static ocean chart background
  const chartCache = document.createElement("canvas");
  const chartCtx = chartCache.getContext("2d");

  // DOM References
  const dom = {
    hudLevel: document.getElementById("hud-level"),
    hudBeacons: document.getElementById("hud-beacons"),
    hudBearing: document.getElementById("hud-bearing"),
    hudBeam: document.getElementById("hud-beam"),
    hudScore: document.getElementById("hud-score"),
    batDashFill: document.getElementById("bat-dash-fill"),
    batBeamFill: document.getElementById("bat-beam-fill"),
    hudStorm: document.getElementById("hud-storm"),
    hudTime: document.getElementById("hud-time"),
    btnMute: document.getElementById("btn-mute"),
    btnRestart: document.getElementById("btn-restart"),
    btnPause: document.getElementById("btn-pause"),
    overlayTitle: document.getElementById("overlay-title"),
    overlayPause: document.getElementById("overlay-pause"),
    overlayComplete: document.getElementById("overlay-level-complete"),
    overlayVictory: document.getElementById("overlay-victory"),
    overlayGameOver: document.getElementById("overlay-gameover"),
    completeTitle: document.getElementById("complete-title"),
    completeStats: document.getElementById("complete-stats"),
    victoryStats: document.getElementById("victory-stats"),
    gameoverStats: document.getElementById("gameover-stats"),
    btnStart: document.getElementById("btn-start"),
    btnStart2: document.getElementById("btn-start-2"),
    btnResume: document.getElementById("btn-resume"),
    btnPauseRestart: document.getElementById("btn-pause-restart"),
    btnNextLevel: document.getElementById("btn-next-level"),
    btnReplayLevel: document.getElementById("btn-replay-level"),
    btnPlayAgain: document.getElementById("btn-play-again"),
    btnRetryLevel: document.getElementById("btn-retry-level"),
    btnGameoverHome: document.getElementById("btn-gameover-home"),
  };

  // --- Optional Web Audio synthesizer & ocean ambience ---
  const audio = {
    ctx: null,
    enabled: true,
    ambienceGain: null,
    unlock() {
      if (!this.ctx && (window.AudioContext || window.webkitAudioContext)) {
        this.ctx = new (window.AudioContext || window.webkitAudioContext)();
        this.startOceanAmbience();
      }
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
    },
    startOceanAmbience() {
      if (!this.ctx || this.ambienceGain) return;
      const sampleRate = this.ctx.sampleRate;
      const length = sampleRate * 2;
      const buffer = this.ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        // Soft brownian/oceanic low-frequency wash
        data[i] = (last + 0.02 * white) / 1.02;
        last = data[i];
        data[i] *= 2.4;
      }
      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;
      noise.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 340;

      const gain = this.ctx.createGain();
      gain.gain.value = this.enabled ? 0.04 : 0;
      this.ambienceGain = gain;

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      noise.start();
    },
    setEnabled(val) {
      this.enabled = val;
      if (this.ambienceGain && this.ctx) {
        this.ambienceGain.gain.setTargetAtTime(val ? 0.04 : 0, this.ctx.currentTime, 0.12);
      }
    },
    tone(freq, duration = 0.16, type = "sine", gainVal = 0.06) {
      if (!this.enabled || !this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration);
    },
    playLock() {
      this.tone(523.25, 0.22, "triangle", 0.07);
      setTimeout(() => this.tone(659.25, 0.28, "sine", 0.06), 75);
      setTimeout(() => this.tone(783.99, 0.36, "sine", 0.05), 150);
    },
    playLevelComplete() {
      this.tone(440, 0.2, "triangle", 0.07);
      setTimeout(() => this.tone(554.37, 0.22, "triangle", 0.07), 110);
      setTimeout(() => this.tone(659.25, 0.32, "sine", 0.07), 220);
      setTimeout(() => this.tone(880, 0.5, "sine", 0.06), 340);
    },
    playTick() {
      this.tone(920, 0.04, "sine", 0.015);
    },
    playBump() {
      this.tone(110, 0.12, "triangle", 0.05);
    },
    playStormBlock() {
      this.tone(165, 0.09, "sawtooth", 0.025);
    },
    playLowBattery() {
      this.tone(520, 0.07, "square", 0.022);
    },
  };

  // --- Viewport / Sizing ---
  const view = {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
  };

  // --- Input State ---
  const input = {
    keys: new Set(),
    mouseX: window.innerWidth * 0.6,
    mouseY: window.innerHeight * 0.5,
    mouseDown: false,
    mouseMoved: false,
  };

  // --- Game State ---
  const state = {
    mode: "title", // 'title' | 'playing' | 'paused' | 'level_complete' | 'victory'
    levelIndex: 0,
    elapsed: 0,
    levelTime: 0,
    totalTime: 0,
    score: 0,
    chartDirty: true,
    beacons: [],
    shoals: [],
    storms: [],
    particles: [],
    ripples: [],
    lastTickTime: 0,
    lastBumpTime: 0,
    lastStormBlockTime: 0,
    activeLockId: null,
  };

  // --- Player Rig ---
  const player = {
    x: 200,
    y: 300,
    vx: 0,
    vy: 0,
    hullAngle: 0,
    turretAngle: 0,
    radius: 20,
    speed: 235,
    drag: 3.4,
    beamActive: false,
    beamWidth: 1.0, // 0.5 (narrow/fast) .. 2.0 (wide)
    batDash: 100,   // Battery A: high-speed dash propulsion
    batBeam: 100,   // Battery B: collimator particle beam
    dashing: false,
    dashTimer: 0,
    dashCooldown: 0,
    wakeTimer: 0,
    beamEmitTimer: 0,
  };

  // --- Helpers ---
  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function normalizeAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function angleToCompassDegrees(rad) {
    // North (up, -PI/2) is 000°, clockwise increases
    const deg = ((rad * 180) / Math.PI + 90 + 360) % 360;
    return Math.round(deg) % 360;
  }

  function degreesToCardinal(deg) {
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    return dirs[Math.round(deg / 45) % 8];
  }

  function formatTime(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function currentLevel() {
    return LEVELS[state.levelIndex] || LEVELS[0];
  }

  // --- Resize & DPR Scaling ---
  function resize() {
    const prevW = view.width || window.innerWidth;
    const prevH = view.height || window.innerHeight;
    view.width = window.innerWidth;
    view.height = window.innerHeight;
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.floor(view.width * view.dpr);
    canvas.height = Math.floor(view.height * view.dpr);
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

    chartCache.width = Math.floor(view.width * view.dpr);
    chartCache.height = Math.floor(view.height * view.dpr);
    chartCtx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

    // Rescale player & world objects proportionally on resize
    if (prevW > 0 && prevH > 0) {
      player.x = (player.x / prevW) * view.width;
      player.y = (player.y / prevH) * view.height;
    }

    syncLevelGeometry();
    state.chartDirty = true;
  }

  function syncLevelGeometry() {
    const level = currentLevel();
    state.shoals = level.shoals.map((s) => ({
      ...s,
      cx: s.x * view.width,
      cy: s.y * view.height,
      arx: s.rx * view.width,
      ary: s.ry * view.height,
    }));

    for (const b of state.beacons) {
      b.baseX = b.normX * view.width;
      b.baseY = b.normY * view.height;
    }
  }

  // --- Load Level ---
  function loadLevel(index, startMode = "playing") {
    state.levelIndex = clamp(index, 0, LEVELS.length - 1);
    const level = currentLevel();

    state.mode = startMode;
    state.levelTime = 0;
    state.particles = [];
    state.ripples = [];
    state.activeLockId = null;

    player.x = level.playerStart.x * view.width;
    player.y = level.playerStart.y * view.height;
    player.vx = 0;
    player.vy = 0;
    player.hullAngle = level.playerStart.angle;
    player.turretAngle = level.playerStart.angle;
    player.beamActive = false;
    player.batDash = 100;
    player.batBeam = 100;
    player.dashing = false;

    state.beacons = level.beacons.map((b) => ({
      id: b.id,
      normX: b.x,
      normY: b.y,
      baseX: b.x * view.width,
      baseY: b.y * view.height,
      x: b.x * view.width,
      y: b.y * view.height,
      radius: b.radius,
      requiredTime: b.requiredTime,
      maxBeamWidth: level.id === 1 ? 1.2 : 0.9,
      drift: b.drift,
      progress: 0,
      calibrated: false,
      tooWide: false,
      pulse: Math.random() * Math.PI * 2,
    }));

    // Level 1 is a calm guided beginner training stage with NO storms
    const stormCount = level.id === 1 ? 0 : 2;
    state.storms = [];
    for (let i = 0; i < stormCount; i++) {
      const sx = (0.34 + i * 0.32) * view.width;
      const sy = (0.38 + (i % 2) * 0.24) * view.height;
      state.storms.push({
        x: sx,
        y: sy,
        startX: sx,
        startY: sy,
        nextX: sx,
        nextY: sy,
        radius: level.id === 1 ? 56 : 52,
        phase: "hold", // 'hold' | 'warn' | 'move'
        timer: 4.5 + i * 1.8,
        angle: Math.random() * Math.PI * 2,
      });
    }

    syncLevelGeometry();
    state.chartDirty = true;
    updateOverlays();
    updateHUD();
  }

  // --- UI Overlays & HUD ---
  function updateOverlays() {
    dom.overlayTitle.classList.toggle("hidden", state.mode !== "title");
    dom.overlayPause.classList.toggle("hidden", state.mode !== "paused");
    dom.overlayComplete.classList.toggle("hidden", state.mode !== "level_complete");
    dom.overlayVictory.classList.toggle("hidden", state.mode !== "victory");
    if (dom.overlayGameOver) {
      dom.overlayGameOver.classList.toggle("hidden", state.mode !== "gameover");
    }
  }

  function updateHUD() {
    const level = currentLevel();
    const calibratedCount = state.beacons.filter((b) => b.calibrated).length;
    dom.hudLevel.textContent = `${level.code} / 0${LEVELS.length}`;
    dom.hudBeacons.textContent = `${calibratedCount} / ${state.beacons.length}`;
    const deg = angleToCompassDegrees(player.turretAngle);
    dom.hudBearing.textContent = `${String(deg).padStart(3, "0")}° ${degreesToCardinal(deg)}`;
    if (dom.hudBeam) {
      dom.hudBeam.textContent = `${player.beamWidth.toFixed(1)}×`;
    }
    if (dom.hudScore) {
      dom.hudScore.textContent = String(state.score).padStart(4, "0");
    }
    if (dom.batDashFill) {
      dom.batDashFill.style.width = `${Math.round(player.batDash)}%`;
      dom.batDashFill.classList.toggle("low", player.batDash < 25);
    }
    if (dom.batBeamFill) {
      dom.batBeamFill.style.width = `${Math.round(player.batBeam)}%`;
      dom.batBeamFill.classList.toggle("low", player.batBeam < 25);
    }
    if (dom.hudStorm) {
      const hasWarn = state.storms.some((st) => st.phase === "warn");
      const hasStorm = state.storms.length > 0;
      dom.hudStorm.textContent = hasWarn ? "SHIFT!" : hasStorm ? "ACTIVE" : "CLEAR";
      dom.hudStorm.style.color = hasWarn ? "#f2a85c" : hasStorm ? "#c9a6f0" : "#5bd0b3";
    }
    dom.hudTime.textContent = formatTime(state.levelTime);
    dom.btnMute.textContent = audio.enabled ? "SFX ON" : "SFX OFF";
  }

  // --- Procedural Ocean Chart Cache ---
  function rebuildChartCache() {
    const level = currentLevel();
    const t = level.theme;
    const w = view.width;
    const h = view.height;

    chartCtx.clearRect(0, 0, w, h);

    // 1. Bathymetric radial ocean gradient
    const bgGrad = chartCtx.createRadialGradient(
      w * 0.5,
      h * 0.48,
      40,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.74
    );
    bgGrad.addColorStop(0, t.shallow);
    bgGrad.addColorStop(0.55, t.mid);
    bgGrad.addColorStop(1, t.deep);
    chartCtx.fillStyle = bgGrad;
    chartCtx.fillRect(0, 0, w, h);

    // 2. Latitude / Longitude navigation grid with subtle degree labels
    const margin = 16;
    const step = Math.max(80, Math.min(115, Math.floor(Math.min(w, h) / 6.8)));
    chartCtx.strokeStyle = "rgba(240, 230, 206, 0.065)";
    chartCtx.lineWidth = 1;
    chartCtx.beginPath();
    for (let x = margin + step; x < w - margin; x += step) {
      chartCtx.moveTo(x, margin);
      chartCtx.lineTo(x, h - margin);
    }
    for (let y = margin + step; y < h - margin; y += step) {
      chartCtx.moveTo(margin, y);
      chartCtx.lineTo(w - margin, y);
    }
    chartCtx.stroke();

    // Subtle lat/lon tick labels along the inner neatline
    chartCtx.fillStyle = "rgba(212, 166, 87, 0.42)";
    chartCtx.font = "600 9px 'Consolas', monospace";
    chartCtx.textAlign = "center";
    chartCtx.textBaseline = "middle";
    let lonIdx = 0;
    for (let x = margin + step; x < w - margin - 20; x += step) {
      const lon = 72 - lonIdx * 1;
      chartCtx.fillText(`${lon}°W`, x, h - margin - 9);
      lonIdx++;
    }
    let latIdx = 0;
    chartCtx.textAlign = "left";
    for (let y = margin + step; y < h - margin - 20; y += step) {
      const lat = 44 - latIdx * 1;
      chartCtx.fillText(`${lat}°N`, margin + 8, y);
      latIdx++;
    }

    // 3. Ornate cartographer compass rose & rhumb lines
    const roseX = w * 0.5;
    const roseY = h * 0.5;
    const roseR = Math.min(w, h) * 0.35;

    chartCtx.save();
    chartCtx.translate(roseX, roseY);

    // Rhumb lines radiating outward across the chart
    chartCtx.strokeStyle = t.grid;
    chartCtx.lineWidth = 1;
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8;
      chartCtx.beginPath();
      chartCtx.moveTo(Math.cos(a) * 28, Math.sin(a) * 28);
      chartCtx.lineTo(Math.cos(a) * Math.max(w, h), Math.sin(a) * Math.max(w, h));
      chartCtx.stroke();
    }

    // Concentric calibration rings
    [0.42, 0.72, 0.96, 1.0].forEach((scale, idx) => {
      chartCtx.beginPath();
      chartCtx.arc(0, 0, roseR * scale, 0, Math.PI * 2);
      chartCtx.strokeStyle =
        idx >= 2 ? "rgba(212, 166, 87, 0.28)" : "rgba(212, 166, 87, 0.13)";
      chartCtx.lineWidth = idx === 3 ? 1.5 : 1;
      chartCtx.stroke();
    });

    // Degree tick marks around outer ring
    for (let deg = 0; deg < 360; deg += 5) {
      const a = ((deg - 90) * Math.PI) / 180;
      const major = deg % 30 === 0;
      const mid = deg % 15 === 0;
      const len = major ? 13 : mid ? 8 : 4;
      chartCtx.beginPath();
      chartCtx.moveTo(Math.cos(a) * (roseR - len), Math.sin(a) * (roseR - len));
      chartCtx.lineTo(Math.cos(a) * roseR, Math.sin(a) * roseR);
      chartCtx.strokeStyle = major
        ? "rgba(212, 166, 87, 0.4)"
        : "rgba(212, 166, 87, 0.16)";
      chartCtx.lineWidth = major ? 1.4 : 1;
      chartCtx.stroke();

      if (deg % 30 === 0 && deg % 90 !== 0) {
        const lr = roseR + 15;
        chartCtx.fillStyle = "rgba(240, 230, 206, 0.22)";
        chartCtx.font = "600 9px 'Consolas', monospace";
        chartCtx.textAlign = "center";
        chartCtx.textBaseline = "middle";
        chartCtx.fillText(`${String(deg).padStart(3, "0")}`, Math.cos(a) * lr, Math.sin(a) * lr);
      }
    }

    // 8-point decorative compass star in center
    const starOuter = roseR * 0.28;
    const starInner = roseR * 0.08;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 - Math.PI / 2;
      const isCardinal = i % 2 === 0;
      const tip = isCardinal ? starOuter : starOuter * 0.68;

      // Light half
      chartCtx.beginPath();
      chartCtx.moveTo(0, 0);
      chartCtx.lineTo(Math.cos(a) * tip, Math.sin(a) * tip);
      chartCtx.lineTo(Math.cos(a + Math.PI / 8) * starInner, Math.sin(a + Math.PI / 8) * starInner);
      chartCtx.closePath();
      chartCtx.fillStyle = isCardinal ? "rgba(212, 166, 87, 0.24)" : "rgba(212, 166, 87, 0.14)";
      chartCtx.fill();

      // Dark half
      chartCtx.beginPath();
      chartCtx.moveTo(0, 0);
      chartCtx.lineTo(Math.cos(a) * tip, Math.sin(a) * tip);
      chartCtx.lineTo(Math.cos(a - Math.PI / 8) * starInner, Math.sin(a - Math.PI / 8) * starInner);
      chartCtx.closePath();
      chartCtx.fillStyle = isCardinal ? "rgba(240, 230, 206, 0.16)" : "rgba(240, 230, 206, 0.08)";
      chartCtx.fill();
    }

    // Cardinal labels
    chartCtx.fillStyle = "rgba(242, 207, 132, 0.42)";
    chartCtx.font = "700 13px 'Segoe UI', sans-serif";
    chartCtx.textAlign = "center";
    chartCtx.textBaseline = "middle";
    chartCtx.fillText("N", 0, -roseR - 18);
    chartCtx.fillText("S", 0, roseR + 18);
    chartCtx.fillText("E", roseR + 18, 0);
    chartCtx.fillText("W", -roseR - 18, 0);

    chartCtx.restore();

    // 4. Organic top-down cartographic islands & bathymetric shoal contours
    for (let sIdx = 0; sIdx < state.shoals.length; sIdx++) {
      const s = state.shoals[sIdx];
      chartCtx.save();
      chartCtx.translate(s.cx, s.cy);
      chartCtx.rotate(s.rot || 0);

      // Helper for organic island contour path
      const traceOrganic = (scale, wobbleSeed) => {
        const pts = 28;
        chartCtx.beginPath();
        for (let i = 0; i <= pts; i++) {
          const theta = (i / pts) * Math.PI * 2;
          const wob =
            1 +
            0.09 * Math.sin(theta * 3 + wobbleSeed) +
            0.05 * Math.cos(theta * 5 - wobbleSeed * 1.4);
          const x = Math.cos(theta) * s.arx * scale * wob;
          const y = Math.sin(theta) * s.ary * scale * wob;
          if (i === 0) chartCtx.moveTo(x, y);
          else chartCtx.lineTo(x, y);
        }
        chartCtx.closePath();
      };

      // Deep & mid bathymetry contours
      traceOrganic(1.52, sIdx * 1.7 + 0.3);
      chartCtx.strokeStyle = t.contour;
      chartCtx.setLineDash([5, 7]);
      chartCtx.lineWidth = 1.2;
      chartCtx.stroke();

      traceOrganic(1.25, sIdx * 1.7 + 0.2);
      chartCtx.setLineDash([]);
      chartCtx.fillStyle = "rgba(92, 168, 178, 0.12)";
      chartCtx.fill();
      chartCtx.strokeStyle = "rgba(212, 166, 87, 0.24)";
      chartCtx.lineWidth = 1.2;
      chartCtx.stroke();

      // Coastal sand / parchment rim
      traceOrganic(1.03, sIdx * 1.7);
      chartCtx.fillStyle = "rgba(214, 192, 142, 0.32)";
      chartCtx.fill();

      // Solid island terrain fill
      traceOrganic(0.95, sIdx * 1.7);
      chartCtx.fillStyle = t.land;
      chartCtx.fill();
      chartCtx.strokeStyle = t.landStroke;
      chartCtx.lineWidth = 1.8;
      chartCtx.stroke();

      // Inner elevation contour
      traceOrganic(0.66, sIdx * 1.7 + 0.5);
      chartCtx.fillStyle = "rgba(56, 86, 78, 0.55)";
      chartCtx.fill();
      chartCtx.strokeStyle = "rgba(240, 230, 206, 0.16)";
      chartCtx.lineWidth = 1;
      chartCtx.stroke();

      // Highest ridge contour
      traceOrganic(0.36, sIdx * 1.7 + 0.9);
      chartCtx.strokeStyle = "rgba(212, 166, 87, 0.22)";
      chartCtx.lineWidth = 1;
      chartCtx.stroke();

      // Island label
      if (s.label) {
        chartCtx.rotate(-(s.rot || 0));
        chartCtx.fillStyle = "rgba(240, 230, 206, 0.72)";
        chartCtx.font = "700 10px 'Segoe UI', sans-serif";
        chartCtx.textAlign = "center";
        chartCtx.textBaseline = "middle";
        chartCtx.fillText(s.label, 0, 0);
      }

      chartCtx.restore();
    }

    // 5. Ornate double-line neatline border
    chartCtx.strokeStyle = "rgba(212, 166, 87, 0.36)";
    chartCtx.lineWidth = 1.5;
    chartCtx.strokeRect(margin, margin, w - margin * 2, h - margin * 2);
    chartCtx.strokeStyle = "rgba(212, 166, 87, 0.18)";
    chartCtx.lineWidth = 1;
    chartCtx.strokeRect(margin + 4, margin + 4, w - (margin + 4) * 2, h - (margin + 4) * 2);

    // Scale bar in bottom-left corner
    const sbX = margin + 18;
    const sbY = h - margin - 26;
    const sbW = 96;
    chartCtx.strokeStyle = "rgba(240, 230, 206, 0.45)";
    chartCtx.lineWidth = 1.2;
    chartCtx.beginPath();
    chartCtx.moveTo(sbX, sbY);
    chartCtx.lineTo(sbX + sbW, sbY);
    chartCtx.stroke();
    for (let i = 0; i <= 4; i++) {
      const tx = sbX + (sbW / 4) * i;
      chartCtx.beginPath();
      chartCtx.moveTo(tx, sbY - 4);
      chartCtx.lineTo(tx, sbY + 4);
      chartCtx.stroke();
    }
    chartCtx.fillStyle = "rgba(240, 230, 206, 0.48)";
    chartCtx.font = "600 9px 'Consolas', monospace";
    chartCtx.textAlign = "left";
    chartCtx.fillText("0", sbX - 2, sbY - 9);
    chartCtx.textAlign = "center";
    chartCtx.fillText("5", sbX + sbW / 2, sbY - 9);
    chartCtx.textAlign = "right";
    chartCtx.fillText("10 NM", sbX + sbW + 6, sbY - 9);

    state.chartDirty = false;
  }

  // --- Update Simulation ---
  function update(dt) {
    state.elapsed += dt;

    if (state.mode !== "playing") {
      // Gentle ambient animation on title/pause/complete overlays
      updateParticles(dt);
      return;
    }

    state.levelTime += dt;
    const level = currentLevel();

    // 1. Player movement input
    let mx = 0;
    let my = 0;
    if (input.keys.has("KeyW") || input.keys.has("ArrowUp")) my -= 1;
    if (input.keys.has("KeyS") || input.keys.has("ArrowDown")) my += 1;
    if (input.keys.has("KeyA") || input.keys.has("ArrowLeft")) mx -= 1;
    if (input.keys.has("KeyD") || input.keys.has("ArrowRight")) mx += 1;

    // Cooldown-gated impulse dash (Shift key) with energy cost & visual burst
    player.dashCooldown = Math.max(0, player.dashCooldown - dt);
    if (player.dashTimer > 0) {
      player.dashTimer = Math.max(0, player.dashTimer - dt);
      player.dashing = true;
    } else {
      player.dashing = false;
    }

    const wantDash = input.keys.has("ShiftLeft") || input.keys.has("ShiftRight");
    const isMoving = mx !== 0 || my !== 0;

    if (wantDash && isMoving && player.dashCooldown <= 0 && player.batDash >= 22) {
      const dLen = Math.hypot(mx, my);
      const dx = mx / dLen;
      const dy = my / dLen;
      player.batDash = Math.max(0, player.batDash - 24);
      player.dashTimer = 0.22;
      player.dashCooldown = 0.75;
      player.dashing = true;
      player.vx = dx * player.speed * 2.75;
      player.vy = dy * player.speed * 2.75;
      state.ripples.push({ x: player.x, y: player.y, r: 10, maxR: 48, life: 0.35, maxLife: 0.35 });
      audio.tone(240, 0.14, "sawtooth", 0.03);
    } else if (!player.dashing) {
      // Recover dash battery faster during calm, controlled sailing
      player.batDash = Math.min(100, player.batDash + (isMoving ? 14 : 22) * dt);
    }

    if (isMoving) {
      const len = Math.hypot(mx, my);
      mx /= len;
      my /= len;
      const moveSpeed = player.dashing ? player.speed * 1.9 : player.speed;
      player.vx += mx * moveSpeed * 4.2 * dt;
      player.vy += my * moveSpeed * 4.2 * dt;
      const targetHull = Math.atan2(my, mx);
      player.hullAngle += normalizeAngle(targetHull - player.hullAngle) * Math.min(1, dt * 8);
    }

    // Gentle ocean cross-current (active in Level 2)
    if (level.current) {
      player.vx += level.current.x * dt * 1.1;
      player.vy += level.current.y * dt * 1.1;
    }

    // Water drag
    const damping = Math.exp(-player.drag * dt);
    player.vx *= damping;
    player.vy *= damping;

    player.x += player.vx * dt;
    player.y += player.vy * dt;

    // Keep within chart bounds
    const pad = player.radius + 16;
    if (player.x < pad) {
      player.x = pad;
      player.vx = Math.max(0, player.vx);
    } else if (player.x > view.width - pad) {
      player.x = view.width - pad;
      player.vx = Math.min(0, player.vx);
    }
    if (player.y < pad + 42) {
      player.y = pad + 42;
      player.vy = Math.max(0, player.vy);
    } else if (player.y > view.height - pad - 24) {
      player.y = view.height - pad - 24;
      player.vy = Math.min(0, player.vy);
    }

    // Soft collision slide against elliptical shoals (shoal #1 gently patrols in Level 2)
    for (let sIdx = 0; sIdx < state.shoals.length; sIdx++) {
      const s = state.shoals[sIdx];
      if (level.id === 2 && sIdx === 0) {
        s.cx = s.x * view.width + Math.sin(state.elapsed * 0.55) * (view.width * 0.05);
        s.cy = s.y * view.height + Math.cos(state.elapsed * 0.45) * (view.height * 0.04);
      }
      const dx = player.x - s.cx;
      const dy = player.y - s.cy;
      const cos = Math.cos(-(s.rot || 0));
      const sin = Math.sin(-(s.rot || 0));
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;

      const rx = s.arx + player.radius;
      const ry = s.ary + player.radius;
      const normDist = Math.hypot(lx / rx, ly / ry);

      if (normDist < 1 && normDist > 0.0001) {
        const pushScale = 1 / normDist;
        const plx = lx * pushScale;
        const ply = ly * pushScale;
        const rcos = Math.cos(s.rot || 0);
        const rsin = Math.sin(s.rot || 0);
        player.x = s.cx + plx * rcos - ply * rsin;
        player.y = s.cy + plx * rsin + ply * rcos;
        player.vx *= 0.85;
        player.vy *= 0.85;

        // Visual & audio feedback on shoal collision (cooldown-throttled)
        if (state.elapsed - state.lastBumpTime > 0.28) {
          state.lastBumpTime = state.elapsed;
          audio.playBump();
          state.ripples.push({ x: player.x, y: player.y, r: 8, maxR: 34, life: 0.3, maxLife: 0.3 });
        }
      }
    }

    // Wake trail particles
    const speedMag = Math.hypot(player.vx, player.vy);
    player.wakeTimer -= dt;
    if (speedMag > 24 && player.wakeTimer <= 0) {
      player.wakeTimer = 0.055;
      const backX = player.x - Math.cos(player.hullAngle) * 18;
      const backY = player.y - Math.sin(player.hullAngle) * 18;
      state.particles.push({
        x: backX + (Math.random() - 0.5) * 6,
        y: backY + (Math.random() - 0.5) * 6,
        vx: -player.vx * 0.12,
        vy: -player.vy * 0.12,
        life: 0.7,
        maxLife: 0.7,
        size: 3 + Math.random() * 2,
        color: "rgba(215, 240, 246, 0.35)",
      });
    }

    // 2. Turret / Collimator aiming (Mouse or Q/E fine tune)
    if (input.keys.has("KeyQ")) {
      player.turretAngle -= 1.8 * dt;
      input.mouseMoved = false;
    } else if (input.keys.has("KeyE")) {
      player.turretAngle += 1.8 * dt;
      input.mouseMoved = false;
    } else if (input.mouseMoved) {
      const targetAngle = Math.atan2(input.mouseY - player.y, input.mouseX - player.x);
      player.turretAngle += normalizeAngle(targetAngle - player.turretAngle) * Math.min(1, dt * 16);
    }

    const wantBeam = input.mouseDown || input.keys.has("Space");
    player.beamActive = wantBeam && player.batBeam > 1;
    if (player.beamActive) {
      const drainRate = 12 + player.beamWidth * 6;
      player.batBeam = Math.max(0, player.batBeam - drainRate * dt);
    } else {
      player.batBeam = Math.min(100, player.batBeam + 26 * dt);
    }

    // Emit traveling parallel beam particles when collimator is firing
    player.beamEmitTimer -= dt;
    if (player.beamActive && player.beamEmitTimer <= 0) {
      player.beamEmitTimer = 0.025;
      const halfPx = 10 * player.beamWidth;
      const dirX = Math.cos(player.turretAngle);
      const dirY = Math.sin(player.turretAngle);
      const perpX = -dirY;
      const perpY = dirX;
      const rayCount = 3;
      for (let i = 0; i < rayCount; i++) {
        const lane = ((i / (rayCount - 1)) * 2 - 1) * halfPx;
        const speed = 520 + Math.random() * 140;
        const startX = player.x + dirX * 22 + perpX * lane;
        const startY = player.y + dirY * 22 + perpY * lane;
        state.particles.push({
          x: startX,
          y: startY,
          vx: dirX * speed,
          vy: dirY * speed,
          life: 0.72,
          maxLife: 0.72,
          size: 2.0 + Math.random() * 1.4,
          color: state.activeLockId ? "rgba(130, 255, 228, 0.9)" : "rgba(255, 224, 148, 0.88)",
        });
      }
    }

    // 3. Update shifting declination storms
    for (const st of state.storms) {
      st.angle += dt * 1.2;
      st.timer -= dt;
      if (st.phase === "hold" && st.timer <= 0) {
        st.phase = "warn";
        st.timer = 2.0; // 2-second warning indicator before shift
        st.nextX = clamp(0.18 + Math.random() * 0.64, 0.18, 0.82) * view.width;
        st.nextY = clamp(0.22 + Math.random() * 0.56, 0.22, 0.78) * view.height;
      } else if (st.phase === "warn" && st.timer <= 0) {
        st.phase = "move";
        st.timer = 1.6;
        st.startX = st.x;
        st.startY = st.y;
      } else if (st.phase === "move") {
        const t = 1 - Math.max(0, st.timer) / 1.6;
        const ease = t * t * (3 - 2 * t);
        st.x = st.startX + (st.nextX - st.startX) * ease;
        st.y = st.startY + (st.nextY - st.startY) * ease;
        if (st.timer <= 0) {
          st.phase = "hold";
          st.timer = 5.0;
        }
      }
    }

    // 4. Update beacons & collimator beam lock
    let lockedAny = false;
    let calibratedCount = 0;
    const effectiveHalfAngle = BEAM_HALF_ANGLE * player.beamWidth;
    const lockSpeedMult = 1.15 - (player.beamWidth - 0.5) * 0.25; // narrower beam locks slightly faster

    const isSegmentBlockedByStorm = (x1, y1, x2, y2) => {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1) return false;
      for (const st of state.storms) {
        const t = clamp(((st.x - x1) * dx + (st.y - y1) * dy) / lenSq, 0, 1);
        const cx = x1 + t * dx;
        const cy = y1 + t * dy;
        if (Math.hypot(st.x - cx, st.y - cy) < st.radius * 0.88) {
          return true;
        }
      }
      return false;
    };

    for (const b of state.beacons) {
      b.pulse += dt * 2.4;

      if (b.drift) {
        b.x = b.baseX + Math.sin(state.elapsed * b.drift.speed + b.drift.phase) * (b.drift.ampX * view.width);
        b.y = b.baseY + Math.cos(state.elapsed * b.drift.speed * 0.9 + b.drift.phase) * (b.drift.ampY * view.height);
      } else {
        b.x = b.baseX;
        b.y = b.baseY;
      }

      if (b.calibrated) {
        calibratedCount++;
        continue;
      }

      b.tooWide = false;

      if (player.beamActive) {
        const dx = b.x - player.x;
        const dy = b.y - player.y;
        const dist = Math.hypot(dx, dy);
        const angleToBeacon = Math.atan2(dy, dx);
        const diff = Math.abs(normalizeAngle(angleToBeacon - player.turretAngle));

        if (dist <= BEAM_RANGE && diff <= effectiveHalfAngle) {
          if (isSegmentBlockedByStorm(player.x, player.y, b.x, b.y)) {
            b.progress = Math.max(0, b.progress - dt * 0.45);
            if (state.elapsed - state.lastStormBlockTime > 0.22) {
              state.lastStormBlockTime = state.elapsed;
              audio.playStormBlock();
            }
            continue;
          }
          if (player.beamWidth > b.maxBeamWidth) {
            // Angle matches but beam is too wide for this aperture
            b.tooWide = true;
            b.progress = Math.max(0, b.progress - dt * 0.35);
            continue;
          }

          lockedAny = true;
          state.activeLockId = b.id;
          b.progress = Math.min(1, b.progress + (dt / b.requiredTime) * lockSpeedMult);

          if (state.elapsed - state.lastTickTime > 0.14) {
            state.lastTickTime = state.elapsed;
            audio.playTick();
          }

          if (b.progress >= 1) {
            b.calibrated = true;
            calibratedCount++;
            // Award points: base 200 + precision bonus for narrower beam & tighter aim
            const precisionBonus = Math.round((2.0 - player.beamWidth) * 100);
            const aimBonus = Math.round((1 - diff / effectiveHalfAngle) * 50);
            state.score += 200 + precisionBonus + Math.max(0, aimBonus);
            // Controlled calibration restores both batteries
            player.batDash = Math.min(100, player.batDash + 35);
            player.batBeam = Math.min(100, player.batBeam + 40);
            audio.playLock();
            spawnCalibrationBurst(b.x, b.y);
          }
          continue;
        }
      }

      // Gentle decay when beam leaves beacon
      b.progress = Math.max(0, b.progress - dt * 0.55);
    }

    if (!lockedAny) state.activeLockId = null;

    // 4. Particles & ripples
    updateParticles(dt);

    // 5. Check defeat (time limit expired) & victory (all targets activated)
    const timeLimit = level.id === 1 ? 90 : 120;
    if (state.levelTime >= timeLimit && calibratedCount < state.beacons.length) {
      state.mode = "gameover";
      if (dom.gameoverStats) {
        dom.gameoverStats.textContent = `Chart ${level.code} failed (${calibratedCount}/${state.beacons.length} targets activated) before time expired.`;
      }
      audio.tone(180, 0.35, "sawtooth", 0.05);
      updateOverlays();
    } else if (calibratedCount === state.beacons.length && state.beacons.length > 0) {
      state.totalTime += state.levelTime;
      audio.playLevelComplete();
      if (state.levelIndex < LEVELS.length - 1) {
        state.mode = "level_complete";
        dom.completeTitle.textContent = `Chart ${level.code} Calibrated`;
        dom.completeStats.textContent = `${level.name} completed in ${formatTime(state.levelTime)}.`;
      } else {
        state.mode = "victory";
        dom.victoryStats.textContent = `All ${LEVELS.length} charts verified in ${formatTime(state.totalTime)} total time.`;
      }
      updateOverlays();
    }

    updateHUD();
  }

  function spawnCalibrationBurst(x, y) {
    state.ripples.push({ x, y, r: 10, maxR: 88, life: 0.75, maxLife: 0.75 });
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2 + Math.random() * 0.2;
      const spd = 60 + Math.random() * 90;
      state.particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: 0.65 + Math.random() * 0.25,
        maxLife: 0.9,
        size: 2.5 + Math.random() * 2,
        color: i % 2 === 0 ? "#5bd0b3" : "#f2cf84",
      });
    }
  }

  function updateParticles(dt) {
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const p = state.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        state.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }

    for (let i = state.ripples.length - 1; i >= 0; i--) {
      const r = state.ripples[i];
      r.life -= dt;
      if (r.life <= 0) {
        state.ripples.splice(i, 1);
        continue;
      }
      const t = 1 - r.life / r.maxLife;
      r.r = 10 + (r.maxR - 10) * t;
    }
  }

  // --- Render Frame ---
  function render() {
    if (state.chartDirty) {
      rebuildChartCache();
    }

    const w = view.width;
    const h = view.height;

    // 1. Static cached ocean chart
    ctx.drawImage(chartCache, 0, 0, w, h);

    // 2. Smooth animated ocean wave crests & coastal surf ripples
    const level = currentLevel();
    ctx.save();
    const waveSpeed = level.current && level.current.x > 0 ? 44 : 18;
    const rowSpacing = 96;
    const colSpacing = 148;
    const driftX = (state.elapsed * waveSpeed) % colSpacing;

    ctx.lineWidth = 1.25;
    for (let row = 0; row * rowSpacing < h + rowSpacing; row++) {
      const baseY = 64 + row * rowSpacing;
      const rowOffset = (row % 2) * (colSpacing * 0.5);
      for (let x = -colSpacing + driftX + rowOffset; x < w + colSpacing; x += colSpacing) {
        const bob = Math.sin(state.elapsed * 1.4 + row * 1.1 + x * 0.01) * 3;
        const y = baseY + bob;
        ctx.strokeStyle = "rgba(190, 236, 245, 0.085)";
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 20, y - 5.5, x + 40, y);
        ctx.quadraticCurveTo(x + 56, y + 4, x + 70, y - 1);
        ctx.stroke();
      }
    }

    // Gentle expanding coastal surf ring around each island
    for (let i = 0; i < state.shoals.length; i++) {
      const s = state.shoals[i];
      const phase = (state.elapsed * 0.45 + i * 0.37) % 1;
      const surfScale = 1.04 + phase * 0.36;
      const surfAlpha = (1 - phase) * 0.18;
      ctx.save();
      ctx.translate(s.cx, s.cy);
      ctx.rotate(s.rot || 0);
      ctx.beginPath();
      ctx.ellipse(0, 0, s.arx * surfScale, s.ary * surfScale, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(218, 246, 248, ${surfAlpha})`;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();

    // 3. Expanding calibration ripples
    for (const r of state.ripples) {
      const alpha = (r.life / r.maxLife) * 0.75;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(91, 208, 179, ${alpha})`;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // 4. Particles (wake & calibration sparks)
    for (const p of state.particles) {
      const alpha = p.life / p.maxLife;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 5. Shifting declination storms
    renderStorms();

    // 6. Collimator beam (behind turret)
    renderCollimatorBeam();

    // 6b. Multi-node navigation network lines connecting calibrated nodes
    if (state.beacons.length > 1) {
      ctx.save();
      ctx.lineWidth = 1.6;
      for (let i = 0; i < state.beacons.length - 1; i++) {
        const a = state.beacons[i];
        const b = state.beacons[i + 1];
        const activeLink = a.calibrated && b.calibrated;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.setLineDash(activeLink ? [] : [6, 8]);
        ctx.strokeStyle = activeLink
          ? "rgba(91, 208, 179, 0.55)"
          : "rgba(212, 166, 87, 0.16)";
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 6. Sea beacons
    for (const b of state.beacons) {
      renderBeacon(b);
    }

    // 7. PlayerRig (hull + brass optical collimator)
    renderPlayerRig();

    // 8. Interactive step-by-step tutorial banner on Level 1
    if (state.mode === "playing" && currentLevel().id === 1) {
      const done = state.beacons.filter((b) => b.calibrated).length;
      const rotated = Math.abs(player.turretAngle - currentLevel().playerStart.angle) > 0.12;
      const narrowed = player.beamWidth <= 1.2;

      let hint;
      if (done === 0) {
        if (!rotated) {
          hint = "STEP 1/3 · Rotate Compass Needle: Move Mouse or press Q / E";
        } else if (!narrowed) {
          hint = "STEP 2/3 · Narrow Particle Beam ≤1.2×: Scroll Wheel or press [ ]";
        } else {
          hint = "STEP 3/3 · Align Target N-01: Hold Left Click or Space to lock beam";
        }
      } else if (done === 1) {
        hint = "TARGET N-01 ✓ · Now align E-02 (Use WASD to sail, Shift to dash)";
      } else {
        hint = "FINAL TARGET · Align S-03 to complete Harbor Calibration training!";
      }

      ctx.save();
      ctx.font = "600 12px 'Segoe UI', sans-serif";
      const tw = ctx.measureText(hint).width + 32;
      const bx = (w - tw) / 2;
      const by = 74;
      ctx.fillStyle = "rgba(9, 25, 34, 0.84)";
      ctx.strokeStyle = "rgba(242, 207, 132, 0.55)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, 30, 7);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#f2cf84";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(hint, w / 2, by + 15);
      ctx.restore();
    }
  }

  function renderStorms() {
    for (const st of state.storms) {
      // Warning indicator arrow & ghost ring before storm shifts
      if (st.phase === "warn") {
        const pulse = (Math.sin(state.elapsed * 10) + 1) * 0.5;
        ctx.save();
        ctx.setLineDash([7, 7]);
        ctx.strokeStyle = `rgba(242, 168, 92, ${0.45 + pulse * 0.4})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(st.x, st.y);
        ctx.lineTo(st.nextX, st.nextY);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(st.nextX, st.nextY, st.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // Active declination storm vortex
      ctx.save();
      ctx.translate(st.x, st.y);

      const grad = ctx.createRadialGradient(0, 0, 8, 0, 0, st.radius);
      grad.addColorStop(0, "rgba(18, 28, 46, 0.85)");
      grad.addColorStop(0.65, "rgba(92, 62, 128, 0.45)");
      grad.addColorStop(1, "rgba(92, 62, 128, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, st.radius, 0, Math.PI * 2);
      ctx.fill();

      // Rotating magnetic interference rings
      ctx.rotate(st.angle);
      ctx.strokeStyle = st.phase === "warn" ? "rgba(242, 168, 92, 0.72)" : "rgba(188, 148, 240, 0.5)";
      ctx.lineWidth = 1.6;
      ctx.setLineDash([14, 10]);
      ctx.beginPath();
      ctx.arc(0, 0, st.radius * 0.78, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.rotate(-st.angle);
      ctx.fillStyle = "rgba(240, 230, 206, 0.65)";
      ctx.font = "700 9px 'Consolas', monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(st.phase === "warn" ? "SHIFTING" : "STORM", 0, 0);

      ctx.restore();
    }
  }

  function renderCollimatorBeam() {
    const angle = player.turretAngle;
    const range = BEAM_RANGE;
    const halfPx = 10 * player.beamWidth;

    ctx.save();
    ctx.translate(player.x, player.y);
    ctx.rotate(angle);

    if (player.beamActive) {
      const isLocked = Boolean(state.activeLockId);
      const glowRGB = isLocked ? "91, 208, 179" : "242, 207, 132";
      const coreRGB = isLocked ? "175, 255, 236" : "255, 238, 185";

      ctx.globalCompositeOperation = "lighter";

      // Soft outer atmospheric bloom
      const bloomGrad = ctx.createLinearGradient(0, 0, range, 0);
      bloomGrad.addColorStop(0, `rgba(${glowRGB}, 0.28)`);
      bloomGrad.addColorStop(0.65, `rgba(${glowRGB}, 0.1)`);
      bloomGrad.addColorStop(1, `rgba(${glowRGB}, 0)`);
      ctx.fillStyle = bloomGrad;
      ctx.fillRect(16, -halfPx * 2.2, range - 16, halfPx * 4.4);

      // Parallel collimated core ribbon
      const coreGrad = ctx.createLinearGradient(0, 0, range, 0);
      coreGrad.addColorStop(0, `rgba(${glowRGB}, 0.34)`);
      coreGrad.addColorStop(0.8, `rgba(${glowRGB}, 0.12)`);
      coreGrad.addColorStop(1, `rgba(${glowRGB}, 0)`);
      ctx.fillStyle = coreGrad;
      ctx.fillRect(18, -halfPx, range - 18, halfPx * 2);

      // Crisp parallel rays traveling outward
      const rayOffsets = [-halfPx, -halfPx * 0.5, 0, halfPx * 0.5, halfPx];
      const dashOffset = -(state.elapsed * 320);
      for (let i = 0; i < rayOffsets.length; i++) {
        const y = rayOffsets[i];
        const isCenter = i === 2;
        ctx.beginPath();
        ctx.moveTo(20, y);
        ctx.lineTo(range, y);
        ctx.strokeStyle = isCenter
          ? `rgba(${coreRGB}, 0.92)`
          : `rgba(${glowRGB}, 0.55)`;
        ctx.lineWidth = isCenter ? 2.1 : 1.15;
        if (!isCenter) {
          ctx.setLineDash([28, 18]);
          ctx.lineDashOffset = dashOffset + i * 11;
        } else {
          ctx.setLineDash([]);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Emitter aperture glow
      const muzzleGrad = ctx.createRadialGradient(22, 0, 1, 22, 0, 18 * Math.min(1.4, player.beamWidth));
      muzzleGrad.addColorStop(0, `rgba(${coreRGB}, 0.95)`);
      muzzleGrad.addColorStop(0.45, `rgba(${glowRGB}, 0.45)`);
      muzzleGrad.addColorStop(1, `rgba(${glowRGB}, 0)`);
      ctx.fillStyle = muzzleGrad;
      ctx.beginPath();
      ctx.arc(22, 0, 18 * Math.min(1.4, player.beamWidth), 0, Math.PI * 2);
      ctx.fill();

      ctx.globalCompositeOperation = "source-over";
    } else {
      // Passive parallel dashed sightlines reflecting current beam width
      ctx.setLineDash([6, 8]);
      ctx.strokeStyle = "rgba(242, 207, 132, 0.25)";
      ctx.lineWidth = 1.1;
      for (const y of [-halfPx, halfPx]) {
        ctx.beginPath();
        ctx.moveTo(22, y);
        ctx.lineTo(190, y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  function renderBeacon(b) {
    const pulse = (Math.sin(b.pulse) + 1) * 0.5;
    const isCalibrated = b.calibrated;
    const isCharging = !isCalibrated && b.progress > 0;
    const aimAngle = Math.atan2(player.y - b.y, player.x - b.x);

    ctx.save();
    ctx.translate(b.x, b.y);

    // Outer ambient glow ring
    ctx.beginPath();
    ctx.arc(0, 0, b.radius + 9 + pulse * 6, 0, Math.PI * 2);
    ctx.strokeStyle = isCalibrated
      ? `rgba(91, 208, 179, ${0.24 + pulse * 0.2})`
      : isCharging
        ? `rgba(130, 255, 228, ${0.35 + pulse * 0.25})`
        : `rgba(242, 207, 132, ${0.18 + pulse * 0.22})`;
    ctx.lineWidth = isCharging ? 2.2 : 1.5;
    ctx.stroke();

    // Progress lock arc
    if (isCharging) {
      ctx.beginPath();
      ctx.arc(0, 0, b.radius + 12, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * b.progress);
      ctx.strokeStyle = "#5bd0b3";
      ctx.lineWidth = 3.5;
      ctx.stroke();
    }

    // Target Aperture Gate housing oriented toward incoming collimator rays
    ctx.save();
    ctx.rotate(aimAngle);

    // Backstop chamber
    ctx.beginPath();
    ctx.arc(0, 0, b.radius, 0, Math.PI * 2);
    ctx.fillStyle = isCalibrated ? "rgba(20, 74, 68, 0.92)" : "rgba(14, 34, 48, 0.92)";
    ctx.fill();
    ctx.strokeStyle = isCalibrated ? "#5bd0b3" : "#d4a657";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Dark recessed aperture opening slit on the facing side
    const slitH = 11;
    ctx.fillStyle = isCalibrated ? "rgba(142, 245, 217, 0.35)" : "rgba(6, 16, 24, 0.92)";
    ctx.fillRect(0, -slitH, b.radius + 3, slitH * 2);

    // Upper & lower brass aperture jaw posts
    ctx.fillStyle = isCalibrated ? "#5bd0b3" : "#f2cf84";
    ctx.fillRect(b.radius - 4, -slitH - 4, 7, 4.5);
    ctx.fillRect(b.radius - 4, slitH - 0.5, 7, 4.5);

    ctx.restore();

    // Center activation core
    ctx.beginPath();
    ctx.arc(0, 0, isCalibrated ? 7 : 5.5, 0, Math.PI * 2);
    ctx.fillStyle = isCalibrated ? "#8ef5d9" : isCharging ? "#b5fff0" : "#ffd685";
    ctx.fill();

    // Status label beneath aperture
    ctx.fillStyle = isCalibrated
      ? "#8ef5d9"
      : b.tooWide
        ? "#e06d53"
        : "rgba(240, 230, 206, 0.85)";
    ctx.font = "700 10px 'Consolas', monospace";
    ctx.textAlign = "center";
    ctx.fillText(
      isCalibrated ? `${b.id} ✓` : b.tooWide ? `NARROW ≤${b.maxBeamWidth.toFixed(1)}×` : b.id,
      0,
      b.radius + 22
    );

    ctx.restore();
  }

  function renderPlayerRig() {
    ctx.save();
    ctx.translate(player.x, player.y);

    // 1. Hull (rotates along sailing direction)
    ctx.save();
    ctx.rotate(player.hullAngle);

    // Shadow
    ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
    ctx.beginPath();
    ctx.ellipse(2, 4, 24, 14, 0, 0, Math.PI * 2);
    ctx.fill();

    // Vessel hull shape
    ctx.beginPath();
    ctx.moveTo(24, 0);
    ctx.quadraticCurveTo(10, 14, -18, 12);
    ctx.lineTo(-22, 0);
    ctx.lineTo(-18, -12);
    ctx.quadraticCurveTo(10, -14, 24, 0);
    ctx.closePath();
    ctx.fillStyle = "#4d3524";
    ctx.fill();
    ctx.strokeStyle = "#d4a657";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Deck inlay
    ctx.beginPath();
    ctx.moveTo(15, 0);
    ctx.quadraticCurveTo(6, 8, -14, 7);
    ctx.lineTo(-14, -7);
    ctx.quadraticCurveTo(6, -8, 15, 0);
    ctx.closePath();
    ctx.fillStyle = "#6e4c32";
    ctx.fill();

    ctx.restore();

    // 2. Rotating brass compass ring with degree ticks & azimuth needle
    const ringR = player.radius + 9;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(212, 166, 87, 0.48)";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      const major = i % 3 === 0;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (ringR - (major ? 4.5 : 2.5)), Math.sin(a) * (ringR - (major ? 4.5 : 2.5)));
      ctx.lineTo(Math.cos(a) * ringR, Math.sin(a) * ringR);
      ctx.strokeStyle = major ? "rgba(242, 207, 132, 0.72)" : "rgba(212, 166, 87, 0.35)";
      ctx.lineWidth = major ? 1.4 : 1;
      ctx.stroke();
    }

    // 3. Azimuth Needle & Optical Collimator Turret (rotates toward aim)
    ctx.save();
    ctx.rotate(player.turretAngle);

    // Forward red/brass azimuth pointer needle
    ctx.beginPath();
    ctx.moveTo(ringR + 10, 0);
    ctx.lineTo(6, -3.6);
    ctx.lineTo(6, 3.6);
    ctx.closePath();
    ctx.fillStyle = player.beamActive ? "#5bd0b3" : "#e06d53";
    ctx.fill();

    // Rear ivory counterweight tail
    ctx.beginPath();
    ctx.moveTo(-(ringR + 5), 0);
    ctx.lineTo(-6, -2.8);
    ctx.lineTo(-6, 2.8);
    ctx.closePath();
    ctx.fillStyle = "rgba(240, 230, 206, 0.78)";
    ctx.fill();

    // Turret base
    ctx.beginPath();
    ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
    ctx.fillStyle = "#122a38";
    ctx.fill();
    ctx.strokeStyle = "#f2cf84";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Collimator barrel
    ctx.fillStyle = "#d4a657";
    ctx.fillRect(4, -3, 18, 6);
    ctx.fillStyle = player.beamActive ? "#8ef5d9" : "#f2cf84";
    ctx.fillRect(20, -2.5, 3.5, 5);

    ctx.restore();
    ctx.restore();
  }

  // --- Main Loop ---
  let lastFrame = performance.now();
  function loop(now) {
    const dt = Math.min(MAX_DT, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;

    update(dt);
    render();
    requestAnimationFrame(loop);
  }

  // --- Event Listeners ---
  window.addEventListener("resize", resize);

  window.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
      e.preventDefault();
    }
    audio.unlock();
    input.keys.add(e.code);

    if (e.code === "KeyR" && (state.mode === "playing" || state.mode === "paused")) {
      loadLevel(state.levelIndex, "playing");
    } else if ((e.code === "KeyP" || e.code === "Escape") && (state.mode === "playing" || state.mode === "paused")) {
      state.mode = state.mode === "playing" ? "paused" : "playing";
      updateOverlays();
    } else if (e.code === "KeyM") {
      audio.setEnabled(!audio.enabled);
      updateHUD();
    } else if (e.code === "BracketLeft") {
      player.beamWidth = clamp(+(player.beamWidth - 0.1).toFixed(1), 0.5, 2.0);
      updateHUD();
    } else if (e.code === "BracketRight") {
      player.beamWidth = clamp(+(player.beamWidth + 0.1).toFixed(1), 0.5, 2.0);
      updateHUD();
    } else if (e.code === "Digit1") {
      state.totalTime = 0;
      loadLevel(0, "playing");
    } else if (e.code === "Digit2" && LEVELS.length > 1) {
      loadLevel(1, "playing");
    }
  });

  window.addEventListener("keyup", (e) => {
    input.keys.delete(e.code);
  });

  canvas.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();
    input.mouseX = e.clientX - rect.left;
    input.mouseY = e.clientY - rect.top;
    input.mouseMoved = true;
  });

  canvas.addEventListener("mousedown", (e) => {
    if (e.button === 0) {
      audio.unlock();
      input.mouseDown = true;
    }
  });

  window.addEventListener("mouseup", (e) => {
    if (e.button === 0) input.mouseDown = false;
  });

  window.addEventListener(
    "wheel",
    (e) => {
      if (state.mode !== "playing") return;
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      player.beamWidth = clamp(+(player.beamWidth + delta).toFixed(1), 0.5, 2.0);
      updateHUD();
    },
    { passive: true }
  );

  // Button bindings
  dom.btnStart.addEventListener("click", () => {
    audio.unlock();
    state.totalTime = 0;
    loadLevel(0, "playing");
  });
  dom.btnStart2.addEventListener("click", () => {
    audio.unlock();
    state.totalTime = 0;
    loadLevel(1, "playing");
  });
  dom.btnMute.addEventListener("click", () => {
    audio.unlock();
    audio.setEnabled(!audio.enabled);
    updateHUD();
  });
  dom.btnRestart.addEventListener("click", () => {
    audio.unlock();
    loadLevel(state.levelIndex, "playing");
  });
  dom.btnPause.addEventListener("click", () => {
    if (state.mode === "playing" || state.mode === "paused") {
      state.mode = state.mode === "playing" ? "paused" : "playing";
      updateOverlays();
    }
  });
  dom.btnResume.addEventListener("click", () => {
    state.mode = "playing";
    updateOverlays();
  });
  dom.btnPauseRestart.addEventListener("click", () => loadLevel(state.levelIndex, "playing"));
  dom.btnNextLevel.addEventListener("click", () => loadLevel(state.levelIndex + 1, "playing"));
  dom.btnReplayLevel.addEventListener("click", () => loadLevel(state.levelIndex, "playing"));
  dom.btnPlayAgain.addEventListener("click", () => {
    state.totalTime = 0;
    state.score = 0;
    loadLevel(0, "playing");
  });
  if (dom.btnRetryLevel) {
    dom.btnRetryLevel.addEventListener("click", () => loadLevel(state.levelIndex, "playing"));
  }
  if (dom.btnGameoverHome) {
    dom.btnGameoverHome.addEventListener("click", () => {
      state.totalTime = 0;
      state.score = 0;
      loadLevel(0, "playing");
    });
  }

  // --- Boot ---
  resize();
  loadLevel(0, "title");
  requestAnimationFrame(loop);
})();
