// Excel Towing — Minimalist HRM Live Dispatch Tracking Map
// Real OpenStreetMap Coastlines & NS 100-Series Highways — Zero Clutter, Live Unit Tracking
import { HRM_MAP_DATA } from "./hrm-map-data.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function polylineLength(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return total;
}

function samplePolyline(pts, u) {
  if (!pts || pts.length === 0) return { x: 0, y: 0, angle: 0 };
  if (pts.length === 1) return { x: pts[0][0], y: pts[0][1], angle: 0 };
  const total = polylineLength(pts);
  let target = Math.max(0, Math.min(1, u)) * total;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dy = pts[i][1] - pts[i - 1][1];
    const seg = Math.hypot(dx, dy);
    if (target <= seg || i === pts.length - 1) {
      const t = seg > 1e-6 ? target / seg : 0;
      return {
        x: pts[i - 1][0] + dx * t,
        y: pts[i - 1][1] + dy * t,
        angle: Math.atan2(dy, dx),
      };
    }
    target -= seg;
  }
  const last = pts[pts.length - 1];
  return { x: last[0], y: last[1], angle: 0 };
}

// Curated clean label positions so zero city names ever collide with each other or HQ!
const CLEAN_LABEL_OFFSETS = {
  hq:              { text: "BURNSIDE HQ", dx: 12,  dy: -10, anchor: "start" },
  halifax:         { text: "HALIFAX",     dx: -12, dy: 16,  anchor: "end" },
  dartmouth:       { text: "DARTMOUTH",   dx: 12,  dy: 12,  anchor: "start" },
  bedford:         { text: "BEDFORD",     dx: -12, dy: -8,  anchor: "end" },
  sackville:       { text: "SACKVILLE",   dx: -12, dy: -8,  anchor: "end" },
  hammonds_plains: { text: "HAMMONDS PLAINS", dx: 0, dy: -13, anchor: "middle" },
  cole_harbour:    { text: "COLE HARBOUR", dx: 12, dy: 14,  anchor: "start" },
  bayers_lake:     { text: "BAYERS LAKE", dx: -12, dy: 15,  anchor: "end" },
  airport:         { text: "AIRPORT · YHZ", dx: -14, dy: 4, anchor: "end" },
};

export class HRMDispatchMap {
  constructor(options) {
    this.mount = options.mount;
    this.onSelect = options.onSelect || null;
    this.data = HRM_MAP_DATA;
    this.hq = this.data.zones.find((z) => z.isHQ);
    this.zonesById = new Map(this.data.zones.map((z) => [z.id, z]));
    this.cycleOrder = [
      "halifax",
      "bayers_lake",
      "airport",
      "sackville",
      "cole_harbour",
      "hammonds_plains",
      "bedford",
      "dartmouth",
    ];
    this.activeZoneId = "halifax";
    this.activeHighway = null;
    this.autoCycle = true;
    this.autoTimer = 0;
    this.routeAnim = 0;
    this.elapsed = 0;
    this.lastTs = performance.now();

    this.hwyGroups = new Map();
    this.zoneNodes = new Map();

    this._buildSVG();
    this._buildCanvasOverlay();
    this.selectZone("halifax", { fromAuto: true });

    this._onResize = () => this._resizeCanvas();
    window.addEventListener("resize", this._onResize);
    if (typeof ResizeObserver !== "undefined") {
      this._ro = new ResizeObserver(() => this._resizeCanvas());
      this._ro.observe(this.mount);
    }
    this._resizeCanvas();
    requestAnimationFrame((ts) => this._tick(ts));
  }

  _buildSVG() {
    const [vx, vy, vw, vh] = this.data.viewBox;
    const svg = svgEl("svg", {
      viewBox: `${vx} ${vy} ${vw} ${vh}`,
      preserveAspectRatio: "xMidYMid meet",
      class: "hrm-svg",
      role: "img",
      "aria-label": "Halifax Regional Municipality Excel Towing Live Dispatch Map",
    });

    const defs = svgEl("defs");
    defs.innerHTML = `
      <radialGradient id="cleanLand" cx="54%" cy="55%" r="72%">
        <stop offset="0%" stop-color="#14233d"/>
        <stop offset="100%" stop-color="#0b1528"/>
      </radialGradient>
      <radialGradient id="cleanWater" cx="55%" cy="68%" r="70%">
        <stop offset="0%" stop-color="#071122"/>
        <stop offset="100%" stop-color="#040912"/>
      </radialGradient>
      <filter id="softGoldGlow" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur stdDeviation="3.5" result="b"/>
        <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
    `;
    svg.appendChild(defs);

    // 1. Calm Architectural Landmass (no distracting gridlines!)
    svg.appendChild(svgEl("rect", { x: 0, y: 0, width: vw, height: vh, fill: "url(#cleanLand)" }));

    // 2. Real Halifax Harbour, Bedford Basin, Northwest Arm & Atlantic Water
    svg.appendChild(svgEl("path", { d: this.data.waterPolyD, fill: "url(#cleanWater)" }));
    if (this.data.westInletD) {
      svg.appendChild(svgEl("path", { d: this.data.westInletD, fill: "url(#cleanWater)" }));
    }

    // 3. Subtle Harbour Islands (no bright outlines!)
    const islGroup = svgEl("g");
    for (const d of this.data.islands) {
      islGroup.appendChild(svgEl("path", { d, fill: "#112038" }));
    }
    svg.appendChild(islGroup);

    // 4. Subtle Inland Water Tint (quiet, no noisy strokes)
    const lakeGroup = svgEl("g");
    for (const d of this.data.lakes) {
      lakeGroup.appendChild(svgEl("path", { d, fill: "#071122", opacity: "0.7" }));
    }
    svg.appendChild(lakeGroup);

    // 5. Crisp Understated Coastline Edge
    svg.appendChild(svgEl("path", {
      d: this.data.shorelineD,
      fill: "none",
      stroke: "#234e84",
      "stroke-width": "1.2",
      "stroke-opacity": "0.65",
      "stroke-linejoin": "round",
    }));

    // 6. Quiet, Minimal Water Watermark (just Halifax Harbour & Bedford Basin — ultra subtle!)
    const waterMarks = [
      { text: "BEDFORD BASIN", x: 463, y: 462, rot: 16 },
      { text: "HALIFAX HARBOUR", x: 642, y: 632, rot: 58 },
    ];
    for (const wm of waterMarks) {
      const t = svgEl("text", {
        x: wm.x, y: wm.y,
        fill: "#1d3a63",
        "font-family": "IBM Plex Mono, monospace",
        "font-size": "9",
        "font-weight": "600",
        "letter-spacing": "0.24em",
        "text-anchor": "middle",
        "pointer-events": "none",
        transform: `rotate(${wm.rot} ${wm.x} ${wm.y})`,
      });
      t.textContent = wm.text;
      svg.appendChild(t);
    }

    // 7. Clean Muted 100-Series Highway Ring (zero secondary arterial spaghetti!)
    const hwRoot = svgEl("g", { class: "layer-highways" });
    for (const [num, paths] of Object.entries(this.data.highways)) {
      const g = svgEl("g", { class: "hwy-corridor", "data-hwy": num });
      for (const d of paths) {
        g.appendChild(svgEl("path", {
          d,
          fill: "none",
          stroke: "#2b6cb0",
          "stroke-width": "2.0",
          "stroke-opacity": "0.46",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          class: "hwy-stroke",
        }));
      }
      hwRoot.appendChild(g);
      this.hwyGroups.set(num, g);
    }
    svg.appendChild(hwRoot);

    // 8. Clean Harbour Bridges (MacKay & Macdonald)
    const brGroup = svgEl("g");
    for (const br of this.data.bridges) {
      const [[x1, y1], [x2, y2]] = br.pts;
      brGroup.appendChild(svgEl("line", {
        x1, y1, x2, y2,
        stroke: "#5ab9f2",
        "stroke-width": "3.0",
        "stroke-linecap": "round",
        "stroke-opacity": "0.85",
      }));
    }
    svg.appendChild(brGroup);

    // 9. Active Live-Tracked Gold Dispatch Route (the visual hero!)
    const routeGroup = svgEl("g", { "pointer-events": "none" });
    this.routeHaloEl = svgEl("path", {
      d: "",
      fill: "none",
      stroke: "#ffde1b",
      "stroke-width": "8",
      "stroke-opacity": "0.18",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      filter: "url(#softGoldGlow)",
    });
    this.routeStrokeEl = svgEl("path", {
      d: "",
      fill: "none",
      stroke: "#ffde1b",
      "stroke-width": "3.2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    routeGroup.appendChild(this.routeHaloEl);
    routeGroup.appendChild(this.routeStrokeEl);
    svg.appendChild(routeGroup);

    // 10. Clean Minimalist Zone Pins + Burnside HQ Diamond (tappable with generous hit zones)
    const zonesGroup = svgEl("g", { class: "layer-zones" });
    for (const z of this.data.zones) {
      const [zx, zy] = z.xy;
      const cfg = CLEAN_LABEL_OFFSETS[z.id] || { text: z.short.toUpperCase(), dx: 12, dy: 4, anchor: "start" };
      const g = svgEl("g", {
        class: z.isHQ ? "zone-node is-hq" : "zone-node",
        "data-zone": z.id,
        transform: `translate(${zx}, ${zy})`,
        style: "cursor:pointer",
      });

      // Large invisible mobile touch target
      g.appendChild(svgEl("circle", { r: 24, fill: "transparent" }));

      if (z.isHQ) {
        g.appendChild(svgEl("circle", {
          r: 11, fill: "rgba(57, 160, 255, 0.22)", stroke: "#39a0ff", "stroke-width": "1.2",
        }));
        g.appendChild(svgEl("polygon", {
          points: "0,-6.5 6.5,0 0,6.5 -6.5,0",
          fill: "#ffde1b",
          stroke: "#070d19",
          "stroke-width": "1.6",
        }));
      } else {
        g.appendChild(svgEl("circle", {
          r: 4.5, fill: "#6a95cc", stroke: "#070d19", "stroke-width": "1.6", class: "zone-dot",
        }));
      }

      // Clean haloed typography (sized crisply for both 390px mobile & desktop!)
      const tBg = svgEl("text", {
        x: cfg.dx, y: cfg.dy,
        fill: "#07101f",
        stroke: "#07101f",
        "stroke-width": "5.5",
        "stroke-linejoin": "round",
        "font-family": "IBM Plex Mono, monospace",
        "font-size": z.isHQ ? "13.5" : "12.5",
        "font-weight": "700",
        "letter-spacing": "0.07em",
        "text-anchor": cfg.anchor,
      });
      tBg.textContent = cfg.text;

      const tFg = svgEl("text", {
        x: cfg.dx, y: cfg.dy,
        fill: z.isHQ ? "#66c2ff" : "#adc4e6",
        "font-family": "IBM Plex Mono, monospace",
        "font-size": z.isHQ ? "13.5" : "12.5",
        "font-weight": z.isHQ ? "700" : "600",
        "letter-spacing": "0.07em",
        "text-anchor": cfg.anchor,
        class: "zone-label",
      });
      tFg.textContent = cfg.text;

      g.appendChild(tBg);
      g.appendChild(tFg);

      g.addEventListener("click", () => {
        if (z.isHQ) {
          this.setAutoCycle(true);
        } else {
          this.selectZone(z.id, { fromAuto: false });
        }
      });
      zonesGroup.appendChild(g);
      this.zoneNodes.set(z.id, g);
    }
    svg.appendChild(zonesGroup);

    this.svg = svg;
    this.mount.appendChild(svg);
  }

  _buildCanvasOverlay() {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "hrm-canvas";
    this.ctx = this.canvas.getContext("2d");
    this.mount.appendChild(this.canvas);
  }

  _resizeCanvas() {
    const rect = this.mount.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cw = Math.max(1, rect.width);
    this.ch = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.cw * dpr);
    this.canvas.height = Math.round(this.ch * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const [, , vw, vh] = this.data.viewBox;
    const scale = Math.min(this.cw / vw, this.ch / vh);
    this.mapScale = scale;
    this.mapOffX = (this.cw - vw * scale) * 0.5;
    this.mapOffY = (this.ch - vh * scale) * 0.5;
  }

  _toScreen(x, y) {
    return [this.mapOffX + x * this.mapScale, this.mapOffY + y * this.mapScale];
  }

  setAutoCycle(flag) {
    this.autoCycle = !!flag;
    this.autoTimer = 0;
  }

  selectHighway(hwyNum) {
    this.autoCycle = false;
    this.activeHighway = String(hwyNum);
    const shield = this.data.shields.find((s) => s.hwy === this.activeHighway);
    const zoneId = shield ? shield.zone : "halifax";
    this.selectZone(zoneId, { fromAuto: false, keepHighway: this.activeHighway });
  }

  selectZone(zoneId, opts = {}) {
    const z = this.zonesById.get(zoneId);
    if (!z || z.isHQ) return;
    if (!opts.fromAuto) {
      this.autoCycle = false;
    }
    this.activeZoneId = zoneId;
    this.activeHighway = opts.keepHighway || null;
    this.routeAnim = 0;

    const d = z.routeD || "";
    this.routeHaloEl.setAttribute("d", d);
    this.routeStrokeEl.setAttribute("d", d);

    for (const [num, g] of this.hwyGroups.entries()) {
      g.classList.toggle("is-active", num === this.activeHighway);
    }
    for (const [id, g] of this.zoneNodes.entries()) {
      g.classList.toggle("is-active", id === zoneId);
    }

    if (this.onSelect) {
      this.onSelect({ zone: z, highway: this.activeHighway, autoCycle: this.autoCycle });
    }
  }

  _tick(ts) {
    requestAnimationFrame((t) => this._tick(t));
    const dt = Math.min((ts - this.lastTs) / 1000, 0.05);
    this.lastTs = ts;
    this.elapsed += dt;
    this.routeAnim = (this.routeAnim + dt * 0.28) % 1.0;

    if (this.autoCycle) {
      this.autoTimer += dt;
      if (this.autoTimer >= 6.0) {
        this.autoTimer = 0;
        const idx = (this.cycleOrder.indexOf(this.activeZoneId) + 1) % this.cycleOrder.length;
        this.selectZone(this.cycleOrder[idx], { fromAuto: true });
      }
    }

    this._renderCanvas();
  }

  _renderCanvas() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.cw, this.ch);

    // 1. Subtle Breathing Origin Ring at Burnside HQ
    const [hqx, hqy] = this._toScreen(this.hq.xy[0], this.hq.xy[1]);
    const hqPulse = (this.elapsed * 0.45) % 1.0;
    ctx.beginPath();
    ctx.arc(hqx, hqy, 7 + hqPulse * 18, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(57, 160, 255, ${(1 - hqPulse) * 0.55})`;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // 2. Quiet Ambient Staged Fleet Dots (ZERO floating text boxes — pure calm movement!)
    for (let i = 0; i < 2; i++) {
      const p = this.data.patrols[i];
      if (!p) continue;
      const u = ((this.elapsed / (p.speed * 1.15)) + i * 0.48) % 1.0;
      const sample = samplePolyline(p.pts, u);
      const [sx, sy] = this._toScreen(sample.x, sample.y);
      ctx.beginPath();
      ctx.arc(sx, sy, 3.0, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(86, 194, 255, 0.78)";
      ctx.fill();
    }

    // 3. Active Live-Tracked Tow Unit gliding smoothly along the selected Gold Dispatch Route!
    const activeZone = this.zonesById.get(this.activeZoneId);
    if (activeZone && activeZone.routePts) {
      const sample = samplePolyline(activeZone.routePts, this.routeAnim);
      const [rx, ry] = this._toScreen(sample.x, sample.y);

      // Soft warm glow around active tracked truck
      const glow = ctx.createRadialGradient(rx, ry, 1, rx, ry, 16);
      glow.addColorStop(0, "rgba(255, 245, 168, 0.95)");
      glow.addColorStop(0.42, "rgba(255, 222, 27, 0.45)");
      glow.addColorStop(1, "rgba(255, 222, 27, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(rx, ry, 16, 0, Math.PI * 2);
      ctx.fill();

      // Clean directional arrow/puck showing live heading along the highway
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(sample.angle);
      ctx.beginPath();
      ctx.moveTo(6.5, 0);
      ctx.lineTo(-4.5, -4.2);
      ctx.lineTo(-2.5, 0);
      ctx.lineTo(-4.5, 4.2);
      ctx.closePath();
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.restore();

      // Clean pulsing destination ring
      const [dx, dy] = this._toScreen(activeZone.xy[0], activeZone.xy[1]);
      const dp = (this.elapsed * 0.75) % 1.0;
      ctx.beginPath();
      ctx.arc(dx, dy, 6 + dp * 16, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 222, 27, ${(1 - dp) * 0.85})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }
}
