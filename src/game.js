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
    hudTime: document.getElementById("hud-time"),
    btnMute: document.getElementById("btn-mute"),
    btnRestart: document.getElementById("btn-restart"),
    btnPause: document.getElementById("btn-pause"),
    overlayTitle: document.getElementById("overlay-title"),
    overlayPause: document.getElementById("overlay-pause"),
    overlayComplete: document.getElementById("overlay-level-complete"),
    overlayVictory: document.getElementById("overlay-victory"),
    completeTitle: document.getElementById("complete-title"),
    completeStats: document.getElementById("complete-stats"),
    victoryStats: document.getElementById("victory-stats"),
    btnStart: document.getElementById("btn-start"),
    btnStart2: document.getElementById("btn-start-2"),
    btnResume: document.getElementById("btn-resume"),
    btnPauseRestart: document.getElementById("btn-pause-restart"),
    btnNextLevel: document.getElementById("btn-next-level"),
    btnReplayLevel: document.getElementById("btn-replay-level"),
    btnPlayAgain: document.getElementById("btn-play-again"),
  };

  // --- Optional Web Audio synthesizer ---
  const audio = {
    ctx: null,
    enabled: true,
    unlock() {
      if (!this.ctx && (window.AudioContext || window.webkitAudioContext)) {
        this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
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
    chartDirty: true,
    beacons: [],
    shoals: [],
    particles: [],
    ripples: [],
    lastTickTime: 0,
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
    wakeTimer: 0,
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
      drift: b.drift,
      progress: 0,
      calibrated: false,
      pulse: Math.random() * Math.PI * 2,
    }));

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
  }

  function updateHUD() {
    const level = currentLevel();
    const calibratedCount = state.beacons.filter((b) => b.calibrated).length;
    dom.hudLevel.textContent = `${level.code} / 0${LEVELS.length}`;
    dom.hudBeacons.textContent = `${calibratedCount} / ${state.beacons.length}`;
    const deg = angleToCompassDegrees(player.turretAngle);
    dom.hudBearing.textContent = `${String(deg).padStart(3, "0")}°`;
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
    const bgGrad = chartCtx.createRadialGradient(w * 0.5, h * 0.48, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    bgGrad.addColorStop(0, t.shallow);
    bgGrad.addColorStop(0.55, t.mid);
    bgGrad.addColorStop(1, t.deep);
    chartCtx.fillStyle = bgGrad;
    chartCtx.fillRect(0, 0, w, h);

    // 2. Latitude / Longitude graticule
    const step = Math.max(72, Math.min(110, Math.floor(Math.min(w, h) / 7)));
    chartCtx.strokeStyle = "rgba(240, 230, 206, 0.055)";
    chartCtx.lineWidth = 1;
    chartCtx.beginPath();
    for (let x = step; x < w; x += step) {
      chartCtx.moveTo(x, 0);
      chartCtx.lineTo(x, h);
    }
    for (let y = step; y < h; y += step) {
      chartCtx.moveTo(0, y);
      chartCtx.lineTo(w, y);
    }
    chartCtx.stroke();

    // 3. Large background compass rose & rhumb lines
    const roseX = w * 0.5;
    const roseY = h * 0.5;
    const roseR = Math.min(w, h) * 0.36;

    chartCtx.save();
    chartCtx.translate(roseX, roseY);

    // Rhumb lines radiating outward
    chartCtx.strokeStyle = t.grid;
    chartCtx.lineWidth = 1;
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8;
      chartCtx.beginPath();
      chartCtx.moveTo(Math.cos(a) * 30, Math.sin(a) * 30);
      chartCtx.lineTo(Math.cos(a) * Math.max(w, h), Math.sin(a) * Math.max(w, h));
      chartCtx.stroke();
    }

    // Concentric calibration rings
    [0.45, 0.78, 1.0].forEach((scale, idx) => {
      chartCtx.beginPath();
      chartCtx.arc(0, 0, roseR * scale, 0, Math.PI * 2);
      chartCtx.strokeStyle = idx === 2 ? "rgba(212, 166, 87, 0.24)" : "rgba(212, 166, 87, 0.13)";
      chartCtx.lineWidth = idx === 2 ? 1.5 : 1;
      chartCtx.stroke();
    });

    // Degree tick marks around outer ring
    for (let deg = 0; deg < 360; deg += 5) {
      const a = ((deg - 90) * Math.PI) / 180;
      const major = deg % 30 === 0;
      const mid = deg % 15 === 0;
      const len = major ? 12 : mid ? 7 : 4;
      chartCtx.beginPath();
      chartCtx.moveTo(Math.cos(a) * (roseR - len), Math.sin(a) * (roseR - len));
      chartCtx.lineTo(Math.cos(a) * roseR, Math.sin(a) * roseR);
      chartCtx.strokeStyle = major ? "rgba(212, 166, 87, 0.35)" : "rgba(212, 166, 87, 0.16)";
      chartCtx.lineWidth = major ? 1.4 : 1;
      chartCtx.stroke();
    }

    // Cardinal labels
    chartCtx.fillStyle = "rgba(240, 230, 206, 0.28)";
    chartCtx.font = "700 13px 'Segoe UI', sans-serif";
    chartCtx.textAlign = "center";
    chartCtx.textBaseline = "middle";
    chartCtx.fillText("N", 0, -roseR - 16);
    chartCtx.fillText("S", 0, roseR + 16);
    chartCtx.fillText("E", roseR + 16, 0);
    chartCtx.fillText("W", -roseR - 16, 0);

    chartCtx.restore();

    // 4. Bathymetric shoal contours & islands
    for (const s of state.shoals) {
      chartCtx.save();
      chartCtx.translate(s.cx, s.cy);
      chartCtx.rotate(s.rot || 0);

      // Outer depth contour rings
      [1.45, 1.2].forEach((scale, idx) => {
        chartCtx.beginPath();
        chartCtx.ellipse(0, 0, s.arx * scale, s.ary * scale, 0, 0, Math.PI * 2);
        chartCtx.strokeStyle = idx === 0 ? t.contour : "rgba(212, 166, 87, 0.18)";
        chartCtx.setLineDash(idx === 0 ? [5, 7] : []);
        chartCtx.lineWidth = 1.2;
        chartCtx.stroke();
      });
      chartCtx.setLineDash([]);

      // Solid shoal/island fill
      chartCtx.beginPath();
      chartCtx.ellipse(0, 0, s.arx, s.ary, 0, 0, Math.PI * 2);
      chartCtx.fillStyle = t.land;
      chartCtx.fill();
      chartCtx.strokeStyle = t.landStroke;
      chartCtx.lineWidth = 2;
      chartCtx.stroke();

      // Inner hatch ring
      chartCtx.beginPath();
      chartCtx.ellipse(0, 0, s.arx * 0.72, s.ary * 0.72, 0, 0, Math.PI * 2);
      chartCtx.strokeStyle = "rgba(240, 230, 206, 0.12)";
      chartCtx.lineWidth = 1;
      chartCtx.stroke();

      // Shoal label
      if (s.label) {
        chartCtx.rotate(-(s.rot || 0));
        chartCtx.fillStyle = "rgba(240, 230, 206, 0.45)";
        chartCtx.font = "700 10px 'Segoe UI', sans-serif";
        chartCtx.textAlign = "center";
        chartCtx.textBaseline = "middle";
        chartCtx.fillText(s.label, 0, 0);
      }

      chartCtx.restore();
    }

    // 5. Outer brass border vignette
    const margin = 10;
    chartCtx.strokeStyle = "rgba(212, 166, 87, 0.25)";
    chartCtx.lineWidth = 1;
    chartCtx.strokeRect(margin, margin, w - margin * 2, h - margin * 2);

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

    if (mx !== 0 || my !== 0) {
      const len = Math.hypot(mx, my);
      mx /= len;
      my /= len;
      player.vx += mx * player.speed * 4.2 * dt;
      player.vy += my * player.speed * 4.2 * dt;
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

    // Soft collision slide against elliptical shoals
    for (const s of state.shoals) {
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

    player.beamActive = input.mouseDown || input.keys.has("Space");

    // 3. Update beacons & collimator beam lock
    let lockedAny = false;
    let calibratedCount = 0;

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

      if (player.beamActive) {
        const dx = b.x - player.x;
        const dy = b.y - player.y;
        const dist = Math.hypot(dx, dy);
        const angleToBeacon = Math.atan2(dy, dx);
        const diff = Math.abs(normalizeAngle(angleToBeacon - player.turretAngle));

        if (dist <= BEAM_RANGE && diff <= BEAM_HALF_ANGLE) {
          lockedAny = true;
          state.activeLockId = b.id;
          b.progress = Math.min(1, b.progress + dt / b.requiredTime);

          if (state.elapsed - state.lastTickTime > 0.14) {
            state.lastTickTime = state.elapsed;
            audio.playTick();
          }

          if (b.progress >= 1) {
            b.calibrated = true;
            calibratedCount++;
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

    // 5. Check level completion
    if (calibratedCount === state.beacons.length && state.beacons.length > 0) {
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

    // 2. Subtle animated current / wave shimmer
    const level = currentLevel();
    ctx.save();
    ctx.strokeStyle = "rgba(180, 232, 240, 0.06)";
    ctx.lineWidth = 1.2;
    const waveSpeed = level.current && level.current.x > 0 ? 48 : 16;
    const spacing = 120;
    const offset = (state.elapsed * waveSpeed) % spacing;
    for (let y = 80; y < h - 40; y += spacing) {
      for (let x = -spacing + offset; x < w + spacing; x += spacing * 1.4) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 22, y - 5, x + 44, y);
        ctx.stroke();
      }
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

    // 5. Collimator beam (behind turret)
    renderCollimatorBeam();

    // 6. Sea beacons
    for (const b of state.beacons) {
      renderBeacon(b);
    }

    // 7. PlayerRig (hull + brass optical collimator)
    renderPlayerRig();
  }

  function renderCollimatorBeam() {
    const angle = player.turretAngle;
    const range = BEAM_RANGE;

    ctx.save();
    ctx.translate(player.x, player.y);
    ctx.rotate(angle);

    if (player.beamActive) {
      const coneHalf = BEAM_HALF_ANGLE * 1.15;
      const grad = ctx.createLinearGradient(0, 0, range, 0);
      if (state.activeLockId) {
        grad.addColorStop(0, "rgba(91, 208, 179, 0.52)");
        grad.addColorStop(0.7, "rgba(91, 208, 179, 0.16)");
        grad.addColorStop(1, "rgba(91, 208, 179, 0)");
      } else {
        grad.addColorStop(0, "rgba(242, 207, 132, 0.42)");
        grad.addColorStop(0.7, "rgba(242, 207, 132, 0.12)");
        grad.addColorStop(1, "rgba(242, 207, 132, 0)");
      }

      ctx.beginPath();
      ctx.moveTo(12, 0);
      ctx.lineTo(range, -Math.tan(coneHalf) * range);
      ctx.lineTo(range, Math.tan(coneHalf) * range);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Center optical hairline
      ctx.beginPath();
      ctx.moveTo(12, 0);
      ctx.lineTo(range, 0);
      ctx.strokeStyle = state.activeLockId
        ? "rgba(160, 255, 232, 0.9)"
        : "rgba(242, 207, 132, 0.72)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    } else {
      // Passive dashed sightline for easy aiming
      ctx.beginPath();
      ctx.setLineDash([6, 8]);
      ctx.moveTo(22, 0);
      ctx.lineTo(210, 0);
      ctx.strokeStyle = "rgba(242, 207, 132, 0.28)";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  function renderBeacon(b) {
    const pulse = (Math.sin(b.pulse) + 1) * 0.5;
    const isCalibrated = b.calibrated;

    ctx.save();
    ctx.translate(b.x, b.y);

    // Outer ambient ring
    ctx.beginPath();
    ctx.arc(0, 0, b.radius + 8 + pulse * 6, 0, Math.PI * 2);
    ctx.strokeStyle = isCalibrated
      ? `rgba(91, 208, 179, ${0.18 + pulse * 0.16})`
      : `rgba(242, 207, 132, ${0.16 + pulse * 0.22})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Progress lock arc
    if (!isCalibrated && b.progress > 0) {
      ctx.beginPath();
      ctx.arc(0, 0, b.radius + 11, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * b.progress);
      ctx.strokeStyle = "#5bd0b3";
      ctx.lineWidth = 3.5;
      ctx.stroke();
    }

    // Buoy body
    ctx.beginPath();
    ctx.arc(0, 0, b.radius, 0, Math.PI * 2);
    ctx.fillStyle = isCalibrated ? "rgba(24, 68, 66, 0.9)" : "rgba(18, 42, 58, 0.9)";
    ctx.fill();
    ctx.strokeStyle = isCalibrated ? "#5bd0b3" : "#d4a657";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Crosshair ticks
    ctx.strokeStyle = isCalibrated ? "rgba(91, 208, 179, 0.7)" : "rgba(242, 207, 132, 0.6)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-b.radius + 5, 0);
    ctx.lineTo(b.radius - 5, 0);
    ctx.moveTo(0, -b.radius + 5);
    ctx.lineTo(0, b.radius - 5);
    ctx.stroke();

    // Center lamp
    ctx.beginPath();
    ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = isCalibrated ? "#8ef5d9" : "#ffd685";
    ctx.fill();

    // ID label
    ctx.fillStyle = "rgba(240, 230, 206, 0.85)";
    ctx.font = "700 10px 'Consolas', monospace";
    ctx.textAlign = "center";
    ctx.fillText(b.id, 0, b.radius + 20);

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

    // 2. Rotating brass compass ring around rig
    ctx.beginPath();
    ctx.arc(0, 0, player.radius + 8, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(212, 166, 87, 0.38)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // 3. Optical Collimator Turret (rotates toward aim)
    ctx.save();
    ctx.rotate(player.turretAngle);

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
      audio.enabled = !audio.enabled;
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
    audio.enabled = !audio.enabled;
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
    loadLevel(0, "playing");
  });

  // --- Boot ---
  resize();
  loadLevel(0, "title");
  requestAnimationFrame(loop);
})();
