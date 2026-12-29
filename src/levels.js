/**
 * Compass Collimator — Declarative Level Definitions
 * Coordinates are normalized (0..1) so charts scale cleanly to any viewport.
 */
window.COMPASS_LEVELS = [
  {
    id: 1,
    code: "01",
    name: "Harbor Calibration",
    description: "Calm coastal waters. Align all three harbor beacons.",
    theme: {
      deep: "#0f2d3d",
      mid: "#174154",
      shallow: "#1f5568",
      grid: "rgba(212, 166, 87, 0.16)",
      contour: "rgba(180, 224, 232, 0.12)",
      land: "#2e4644",
      landStroke: "#d4a657",
    },
    playerStart: { x: 0.22, y: 0.56, angle: -0.25 },
    current: { x: 0, y: 0 },
    beacons: [
      {
        id: "N-01",
        x: 0.42,
        y: 0.24,
        radius: 22,
        requiredTime: 1.0,
        drift: null,
      },
      {
        id: "E-02",
        x: 0.78,
        y: 0.46,
        radius: 22,
        requiredTime: 1.0,
        drift: null,
      },
      {
        id: "S-03",
        x: 0.52,
        y: 0.80,
        radius: 22,
        requiredTime: 1.0,
        drift: null,
      },
    ],
    shoals: [
      { x: 0.52, y: 0.48, rx: 0.068, ry: 0.088, rot: 0.35, label: "SHOAL A" },
      { x: 0.20, y: 0.20, rx: 0.055, ry: 0.048, rot: -0.2, label: "NORTH REEF" },
    ],
  },
  {
    id: 2,
    code: "02",
    name: "Outer Reef Crossing",
    description: "Cross-current and drifting marker buoys. Steady your aim.",
    theme: {
      deep: "#0a2130",
      mid: "#113448",
      shallow: "#1a485e",
      grid: "rgba(212, 166, 87, 0.14)",
      contour: "rgba(160, 214, 226, 0.11)",
      land: "#2b3d40",
      landStroke: "#e2b869",
    },
    playerStart: { x: 0.14, y: 0.78, angle: -0.6 },
    current: { x: 18, y: -6 },
    beacons: [
      {
        id: "W-01",
        x: 0.24,
        y: 0.26,
        radius: 20,
        requiredTime: 1.15,
        drift: { ampX: 0.03, ampY: 0.015, speed: 0.7, phase: 0.2 },
      },
      {
        id: "C-02",
        x: 0.54,
        y: 0.34,
        radius: 20,
        requiredTime: 1.2,
        drift: { ampX: 0.015, ampY: 0.035, speed: 0.85, phase: 1.8 },
      },
      {
        id: "E-03",
        x: 0.84,
        y: 0.26,
        radius: 20,
        requiredTime: 1.2,
        drift: null,
      },
      {
        id: "S-04",
        x: 0.78,
        y: 0.78,
        radius: 20,
        requiredTime: 1.25,
        drift: { ampX: 0.035, ampY: 0.015, speed: 0.65, phase: 3.1 },
      },
    ],
    shoals: [
      { x: 0.38, y: 0.56, rx: 0.072, ry: 0.062, rot: -0.4, label: "BASALT I." },
      { x: 0.66, y: 0.56, rx: 0.06, ry: 0.095, rot: 0.28, label: "IRON REEF" },
      { x: 0.50, y: 0.14, rx: 0.052, ry: 0.042, rot: 0.1, label: "OUTCROP" },
    ],
  },
];
