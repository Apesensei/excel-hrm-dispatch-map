// Excel Towing — Halifax Regional Municipality (HRM) Tactical Live Dispatch Map Engine
// Real OpenStreetMap Coastlines, Bedford Basin, Harbour Bridges & NS 100-Series Highways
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
    this.radarAngle = -Math.PI * 0.4;
    this.elapsed = 0;
    this.lastTs = performance.now();

    this.hwyGroups = new Map();
    this.zoneNodes = new Map();
    this.shieldNodes = new Map();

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
      "aria-label": "Halifax Regional Municipality Excel Towing Dispatch Map",
    });

    // Defs: gradients, subtle bathymetry, tactical glow filters, land dot pattern
    const defs = svgEl("defs");
    defs.innerHTML = `
      <radialGradient id="landGrad" cx="54%" cy="54%" r="65%">
        <stop offset="0%" stop-color="#142646"/>
        <stop offset="62%" stop-color="#0d1b33"/>
        <stop offset="100%" stop-color="#081224"/>
      </radialGradient>
      <radialGradient id="waterGrad" cx="55%" cy="68%" r="65%">
        <stop offset="0%" stop-color="#081427"/>
        <stop offset="55%" stop-color="#050b16"/>
        <stop offset="100%" stop-color="#030710"/>
      </radialGradient>
      <pattern id="topoGrid" width="36" height="36" patternUnits="userSpaceOnUse">
        <path d="M 36 0 L 0 0 0 36" fill="none" stroke="#1e3a66" stroke-opacity="0.16" stroke-width="0.7"/>
        <circle cx="0" cy="0" r="0.9" fill="#3a6ab0" fill-opacity="0.22"/>
      </pattern>
      <filter id="glowBlue" x="-25%" y="-25%" width="150%" height="150%">
        <feGaussianBlur stdDeviation="2.2" result="b"/>
        <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
      <filter id="glowGold" x="-35%" y="-35%" width="170%" height="170%">
        <feGaussianBlur stdDeviation="3.2" result="b"/>
        <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
    `;
    svg.appendChild(defs);

    // 1. Landmass base + subtle tactical grid
    svg.appendChild(svgEl("rect", { x: 0, y: 0, width: vw, height: vh, fill: "url(#landGrad)" }));
    svg.appendChild(svgEl("rect", { x: 0, y: 0, width: vw, height: vh, fill: "url(#topoGrid)" }));

    // 2. Real Halifax Harbour, Bedford Basin, Northwest Arm & Atlantic Water Polygon
    svg.appendChild(svgEl("path", { d: this.data.waterPolyD, fill: "url(#waterGrad)" }));
    if (this.data.westInletD) {
      svg.appendChild(svgEl("path", { d: this.data.westInletD, fill: "url(#waterGrad)" }));
    }

    // 3. Harbour Islands (McNabs Island, Georges Island, Lawlor Island) back in land fill
    const islGroup = svgEl("g", { class: "layer-islands" });
    for (const d of this.data.islands) {
      islGroup.appendChild(svgEl("path", {
        d,
        fill: "#11223d",
        stroke: "#235a9c",
        "stroke-width": "1.1",
        "stroke-opacity": "0.85",
      }));
    }
    svg.appendChild(islGroup);

    // 4. Real Inland Lakes (Banook, Micmac, Charles, William, Kearney, Rocky, Morris, Grand)
    const lakeGroup = svgEl("g", { class: "layer-lakes" });
    for (const d of this.data.lakes) {
      lakeGroup.appendChild(svgEl("path", {
        d,
        fill: "#060d1a",
        stroke: "#1c487d",
        "stroke-width": "0.9",
        "stroke-opacity": "0.75",
      }));
    }
    svg.appendChild(lakeGroup);

    // 5. Luminous Coastal Shoreline Stroke
    svg.appendChild(svgEl("path", {
      d: this.data.shorelineD,
      fill: "none",
      stroke: "#276db8",
      "stroke-width": "1.55",
      "stroke-opacity": "0.82",
      "stroke-linejoin": "round",
    }));

    // 6. Subtle Water Body Typography (Bedford Basin, Halifax Harbour, Northwest Arm)
    const wlGroup = svgEl("g", { class: "layer-water-labels", "pointer-events": "none" });
    for (const wl of this.data.waterLabels) {
      const t = svgEl("text", {
        x: wl.xy[0],
        y: wl.xy[1],
        fill: "#274a7a",
        "font-family": "IBM Plex Mono, monospace",
        "font-size": "9.5",
        "font-weight": "600",
        "letter-spacing": "0.22em",
        "text-anchor": "middle",
        transform: `rotate(${wl.rot} ${wl.xy[0]} ${wl.xy[1]})`,
      });
      t.textContent = wl.text;
      wlGroup.appendChild(t);
    }
    svg.appendChild(wlGroup);

    // 7. Concentric ETA Isochrone Rings centered on Excel HQ (15 Borden Ave, Burnside)
    const [hqx, hqy] = this.hq.xy;
    const ringsGroup = svgEl("g", { class: "layer-eta-rings", "pointer-events": "none" });
    const ringSpecs = [
      { km: 7.5, label: "10 MIN" },
      { km: 14.0, label: "15 MIN" },
      { km: 22.0, label: "20 MIN" },
    ];
    for (const rs of ringSpecs) {
      const r = rs.km * this.data.kmToPx;
      ringsGroup.appendChild(svgEl("circle", {
        cx: hqx,
        cy: hqy,
        r: r.toFixed(1),
        fill: "none",
        stroke: "#2c5f9e",
        "stroke-opacity": "0.30",
        "stroke-width": "1",
        "stroke-dasharray": "4 5",
      }));
      const lbl = svgEl("text", {
        x: (hqx + r * 0.72).toFixed(1),
        y: (hqy - r * 0.69).toFixed(1),
        fill: "#4a79b5",
        "font-family": "IBM Plex Mono, monospace",
        "font-size": "8.5",
        "letter-spacing": "0.12em",
      });
      lbl.textContent = rs.label;
      ringsGroup.appendChild(lbl);
    }
    svg.appendChild(ringsGroup);

    // 8. Secondary HRM Arterials (Bedford Hwy, Hammonds Plains Rd, Cole Harbour Rd, Portland St)
    const artGroup = svgEl("g", { class: "layer-arterials" });
    for (const d of this.data.arterials) {
      artGroup.appendChild(svgEl("path", {
        d,
        fill: "none",
        stroke: "#1c3d6b",
        "stroke-width": "1.35",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "stroke-opacity": "0.85",
      }));
    }
    svg.appendChild(artGroup);

    // 9. Real Nova Scotia 100-Series Provincial Highways (101, 102, 103, 107, 111, 118)
    const hwRoot = svgEl("g", { class: "layer-highways" });
    for (const [num, paths] of Object.entries(this.data.highways)) {
      const g = svgEl("g", { class: "hwy-corridor", "data-hwy": num });
      for (const d of paths) {
        // Subtle under-glow
        g.appendChild(svgEl("path", {
          d,
          fill: "none",
          stroke: "#1f75b9",
          "stroke-width": "5.2",
          "stroke-opacity": "0.16",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          class: "hwy-halo",
        }));
        // Primary crisp road stroke
        g.appendChild(svgEl("path", {
          d,
          fill: "none",
          stroke: "#2d84d6",
          "stroke-width": "2.35",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          class: "hwy-stroke",
        }));
      }
      hwRoot.appendChild(g);
      this.hwyGroups.set(num, g);
    }
    svg.appendChild(hwRoot);

    // 10. Both Halifax Harbour Bridges (A. Murray MacKay North + Angus L. Macdonald South)
    const brGroup = svgEl("g", { class: "layer-bridges" });
    for (const br of this.data.bridges) {
      const [[x1, y1], [x2, y2]] = br.pts;
      brGroup.appendChild(svgEl("line", {
        x1, y1, x2, y2,
        stroke: "#6bd6ff",
        "stroke-width": "4.2",
        "stroke-linecap": "round",
        filter: "url(#glowBlue)",
      }));
      brGroup.appendChild(svgEl("line", {
        x1, y1, x2, y2,
        stroke: "#e2f7ff",
        "stroke-width": "1.4",
        "stroke-linecap": "round",
      }));
    }
    svg.appendChild(brGroup);

    // 11. Active Dispatch Route SVG Path (highlighted in Excel Safety Gold)
    const routeGroup = svgEl("g", { class: "layer-active-route", "pointer-events": "none" });
    this.routeHaloEl = svgEl("path", {
      d: "",
      fill: "none",
      stroke: "#ffde1b",
      "stroke-width": "7.5",
      "stroke-opacity": "0.22",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      filter: "url(#glowGold)",
    });
    this.routeStrokeEl = svgEl("path", {
      d: "",
      fill: "none",
      stroke: "#ffde1b",
      "stroke-width": "3.0",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    this.routeDashEl = svgEl("path", {
      d: "",
      fill: "none",
      stroke: "#fff7bf",
      "stroke-width": "1.6",
      "stroke-dasharray": "6 12",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    routeGroup.appendChild(this.routeHaloEl);
    routeGroup.appendChild(this.routeStrokeEl);
    routeGroup.appendChild(this.routeDashEl);
    svg.appendChild(routeGroup);

    // 12. Clickable Provincial Highway Shields (101, 102, 103, 107, 111, 118)
    const shieldsGroup = svgEl("g", { class: "layer-shields" });
    for (const sh of this.data.shields) {
      const [sx, sy] = sh.xy;
      const g = svgEl("g", {
        class: "map-shield",
        "data-hwy": sh.hwy,
        transform: `translate(${sx}, ${sy})`,
        style: "cursor:pointer",
      });
      g.appendChild(svgEl("rect", {
        x: -20, y: -11, width: 40, height: 22, rx: 5,
        fill: "#0a172d",
        stroke: "#2f78c4",
        "stroke-width": "1.3",
        class: "shield-box",
      }));
      const txt = svgEl("text", {
        x: 0, y: 3.8,
        fill: "#cfe4ff",
        "font-family": "IBM Plex Mono, monospace",
        "font-size": "10",
        "font-weight": "600",
        "text-anchor": "middle",
        class: "shield-txt",
      });
      txt.textContent = sh.hwy;
      g.appendChild(txt);
      g.addEventListener("click", () => this.selectHighway(sh.hwy));
      shieldsGroup.appendChild(g);
      this.shieldNodes.set(sh.hwy, g);
    }
    svg.appendChild(shieldsGroup);

    // 13. Clickable HRM Zone Markers + Prominent Excel HQ Burnside Beacon
    const zonesGroup = svgEl("g", { class: "layer-zones" });
    for (const z of this.data.zones) {
      const [zx, zy] = z.xy;
      const g = svgEl("g", {
        class: z.isHQ ? "zone-node is-hq" : "zone-node",
        "data-zone": z.id,
        transform: `translate(${zx}, ${zy})`,
        style: "cursor:pointer",
      });

      // Invisible generous 22px hit target for effortless mobile thumbs!
      g.appendChild(svgEl("circle", { r: 22, fill: "transparent" }));

      if (z.isHQ) {
        g.appendChild(svgEl("circle", {
          r: 14, fill: "rgba(31, 117, 185, 0.24)", stroke: "#39a0ff", "stroke-width": "1.2",
        }));
        g.appendChild(svgEl("polygon", {
          points: "0,-8.5 8.5,0 0,8.5 -8.5,0",
          fill: "#ffde1b",
          stroke: "#070d19",
          "stroke-width": "2",
          filter: "url(#glowGold)",
        }));
        // Crisp dark pill label for EXCEL HQ · BURNSIDE
        g.appendChild(svgEl("rect", {
          x: 13, y: -23, width: 132, height: 22, rx: 4,
          fill: "rgba(6, 13, 25, 0.90)",
          stroke: "rgba(255, 222, 27, 0.6)",
          "stroke-width": "1.1",
        }));
        const t = svgEl("text", {
          x: 20, y: -9,
          fill: "#ffde1b",
          "font-family": "IBM Plex Mono, monospace",
          "font-size": "9.5",
          "font-weight": "700",
          "letter-spacing": "0.08em",
        });
        t.textContent = "EXCEL HQ · BURNSIDE";
        g.appendChild(t);
      } else {
        g.appendChild(svgEl("circle", {
          r: 10, fill: "rgba(255, 222, 27, 0.14)", class: "zone-ring",
        }));
        g.appendChild(svgEl("circle", {
          r: 5.2, fill: "#ffde1b", stroke: "#070d19", "stroke-width": "1.8", class: "zone-dot",
        }));
        const dx = z.labelDx ?? 12;
        const dy = z.labelDy ?? 4;
        const anchor = z.align || "start";
        // Dark crisp text shadow backing + sharp readable label
        const tBg = svgEl("text", {
          x: dx, y: dy,
          fill: "#060c18",
          stroke: "#060c18",
          "stroke-width": "4.5",
          "stroke-linejoin": "round",
          "font-family": "IBM Plex Mono, monospace",
          "font-size": "10.5",
          "font-weight": "600",
          "letter-spacing": "0.08em",
          "text-anchor": anchor,
        });
        tBg.textContent = z.name;
        const tFg = svgEl("text", {
          x: dx, y: dy,
          fill: "#dce8fa",
          "font-family": "IBM Plex Mono, monospace",
          "font-size": "10.5",
          "font-weight": "600",
          "letter-spacing": "0.08em",
          "text-anchor": anchor,
          class: "zone-label",
        });
        tFg.textContent = z.name;
        g.appendChild(tBg);
        g.appendChild(tFg);
      }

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

    // Match SVG preserveAspectRatio="xMidYMid meet" transform exactly (zero mobile/desktop cropping!)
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

    // Update SVG active route path
    const d = z.routeD || "";
    this.routeHaloEl.setAttribute("d", d);
    this.routeStrokeEl.setAttribute("d", d);
    this.routeDashEl.setAttribute("d", d);

    // Highlight active highway corridor if selected
    for (const [num, g] of this.hwyGroups.entries()) {
      const active = num === this.activeHighway;
      g.classList.toggle("is-active", active);
    }
    for (const [num, g] of this.shieldNodes.entries()) {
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
    this.radarAngle = (this.radarAngle + dt * 0.42) % (Math.PI * 2);
    this.routeAnim = (this.routeAnim + dt * 0.34) % 1.0;

    if (this.autoCycle) {
      this.autoTimer += dt;
      if (this.autoTimer >= 6.5) {
        this.autoTimer = 0;
        const idx = (this.cycleOrder.indexOf(this.activeZoneId) + 1) % this.cycleOrder.length;
        this.selectZone(this.cycleOrder[idx], { fromAuto: true });
      }
    }

    // Animate SVG flowing dash offset along active gold route
    this.routeDashEl.setAttribute("stroke-dashoffset", String((-this.elapsed * 42).toFixed(1)));

    this._renderCanvas();
  }

  _renderCanvas() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.cw, this.ch);

    // 1. Subtle Radar Sonar Sweep centered on Excel HQ (15 Borden Ave, Burnside)
    const [hqx, hqy] = this._toScreen(this.hq.xy[0], this.hq.xy[1]);
    const maxR = 22.0 * this.data.kmToPx * this.mapScale;
    ctx.save();
    ctx.translate(hqx, hqy);
    ctx.rotate(this.radarAngle);
    const sweepGrad = ctx.createRadialGradient(0, 0, 8, 0, 0, maxR);
    sweepGrad.addColorStop(0, "rgba(57, 160, 255, 0.14)");
    sweepGrad.addColorStop(0.55, "rgba(31, 117, 185, 0.06)");
    sweepGrad.addColorStop(1, "rgba(31, 117, 185, 0.0)");
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, maxR, -0.42, 0.0);
    ctx.closePath();
    ctx.fillStyle = sweepGrad;
    ctx.fill();
    // Crisp leading radar arm
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(maxR, 0);
    ctx.strokeStyle = "rgba(88, 184, 255, 0.24)";
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.restore();

    // 2. Pulsing Origin Ping at Burnside HQ
    const hqPulse = (this.elapsed * 0.55) % 1.0;
    ctx.beginPath();
    ctx.arc(hqx, hqy, 8 + hqPulse * 26, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255, 222, 27, ${(1 - hqPulse) * 0.52})`;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // 3. Live Roaming Fleet Units patrolling real HRM highways
    for (let i = 0; i < this.data.patrols.length; i++) {
      const p = this.data.patrols[i];
      const u = ((this.elapsed / p.speed) + i * 0.31) % 1.0;
      const sample = samplePolyline(p.pts, u);
      const [sx, sy] = this._toScreen(sample.x, sample.y);

      // Soft fleet beacon halo
      const glow = ctx.createRadialGradient(sx, sy, 1, sx, sy, 11);
      glow.addColorStop(0, p.color === "#ffde1b" ? "rgba(255, 222, 27, 0.55)" : "rgba(57, 160, 255, 0.55)");
      glow.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, 11, 0, Math.PI * 2);
      ctx.fill();

      // Directional fleet chevron pointing along highway heading
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(sample.angle);
      ctx.beginPath();
      ctx.moveTo(5.5, 0);
      ctx.lineTo(-4, -3.5);
      ctx.lineTo(-2.2, 0);
      ctx.lineTo(-4, 3.5);
      ctx.closePath();
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.restore();

      // Compact numeric callsign badge (clean & non-cluttered, never swallows city names!)
      ctx.font = "600 8px 'IBM Plex Mono', monospace";
      const lbl = p.unit.replace("UNIT ", "#");
      const tw = ctx.measureText(lbl).width + 6;
      ctx.fillStyle = "rgba(6, 12, 24, 0.82)";
      ctx.fillRect(sx + 6, sy - 9, tw, 11);
      ctx.strokeStyle = p.color === "#ffde1b" ? "rgba(255,222,27,0.5)" : "rgba(57,160,255,0.5)";
      ctx.lineWidth = 0.75;
      ctx.strokeRect(sx + 6, sy - 9, tw, 11);
      ctx.fillStyle = p.color === "#ffde1b" ? "#ffde1b" : "#7cc6ff";
      ctx.fillText(lbl, sx + 9, sy - 1.2);
    }

    // 4. Active Dispatch Route Travelling Beacon + Destination Target Reticle
    const activeZone = this.zonesById.get(this.activeZoneId);
    if (activeZone && activeZone.routePts) {
      const sample = samplePolyline(activeZone.routePts, this.routeAnim);
      const [rx, ry] = this._toScreen(sample.x, sample.y);

      // Bright dispatched unit pulse travelling along gold route
      const g = ctx.createRadialGradient(rx, ry, 1, rx, ry, 15);
      g.addColorStop(0, "rgba(255, 246, 176, 0.95)");
      g.addColorStop(0.4, "rgba(255, 222, 27, 0.55)");
      g.addColorStop(1, "rgba(255, 222, 27, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(rx, ry, 15, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(rx, ry, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();

      // Destination expanding target lock reticle
      const [dx, dy] = this._toScreen(activeZone.xy[0], activeZone.xy[1]);
      const dp = (this.elapsed * 0.85) % 1.0;
      ctx.beginPath();
      ctx.arc(dx, dy, 6 + dp * 20, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 222, 27, ${(1 - dp) * 0.85})`;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
  }
}
