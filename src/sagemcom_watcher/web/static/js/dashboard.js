/**
 * Overview dashboard: KPI tiles, time-series charts and status tables.
 */

import { state } from "./state.js";
import { buildModel, downsample } from "./metrics.js";
import {
  escapeHtml as esc,
  getFilteredHistoryAndIndices,
} from "./utils.js";

const COLORS = {
  blue: "#58a6ff",
  green: "#3fb950",
  amber: "#d29922",
  purple: "#bc8cff",
  cyan: "#39c5cf",
};
const GRID_COLOR = "rgba(139, 148, 158, 0.12)";
const MUTED = "#8b949e";
const MAX_CHART_POINTS = 480;
const MAX_SPARK_POINTS = 60;
const MAX_KPI_COLUMNS = 5;
const HOUR_MS = 3600 * 1000;

let openMetric = () => {};

export function initDashboard({ openMetric: open }) {
  openMetric = open;
  const grid = document.getElementById("kpi-grid");
  const trigger = (el) => {
    const key = el && el.getAttribute("data-key");
    if (key) openMetric(key);
  };
  grid.addEventListener("click", (e) => trigger(e.target.closest(".kpi[data-key]")));
  grid.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const tile = e.target.closest(".kpi[data-key]");
    if (tile) {
      e.preventDefault();
      trigger(tile);
    }
  });
}

// ─── Formatting ─────────────────────────────────────────────────────────

function formatRate(mbps) {
  if (mbps === null || mbps === undefined) return { value: "—", unit: "" };
  if (mbps >= 1000) return { value: (mbps / 1000).toFixed(2), unit: "Gb/s" };
  if (mbps >= 100) return { value: mbps.toFixed(0), unit: "Mb/s" };
  if (mbps >= 1) return { value: mbps.toFixed(1), unit: "Mb/s" };
  return { value: (mbps * 1000).toFixed(0), unit: "kb/s" };
}

function rateText(mbps) {
  const { value, unit } = formatRate(mbps);
  return `${value} ${unit}`.trim();
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "—";
  const units = ["B", "kB", "MB", "GB", "TB", "PB"];
  let value = bytes;
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000;
    i++;
  }
  return `${i === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`;
}

function formatMegabytes(kilobytes) {
  return `${(kilobytes / 1024).toFixed(0)} MB`;
}

function formatShortUptime(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function formatDateTime(ms) {
  return new Date(ms).toLocaleString([], {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function relativeTime(ms) {
  const seconds = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function prettyDeviceType(type) {
  if (!type || /^(MISCELLANEOUS|UNKNOWN)$/i.test(type)) return null;
  return type.charAt(0).toUpperCase() + type.slice(1).toLowerCase();
}

// Replacing the markup only when it changed keeps hover/scroll state across auto-refreshes.
function setHtml(el, html) {
  if (!el || el.dataset.html === html) return;
  const scrollTop = el.scrollTop;
  el.innerHTML = html;
  el.dataset.html = html;
  el.scrollTop = scrollTop;
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

// ─── KPI tiles ──────────────────────────────────────────────────────────

function sparkline(values, color) {
  const points = [];
  values.forEach((v, i) => {
    if (v !== null && v !== undefined) points.push([i, v]);
  });
  if (points.length < 2) return "";
  const width = 120;
  const height = 34;
  const pad = 2;
  let min = Math.min(...points.map((p) => p[1]));
  let max = Math.max(...points.map((p) => p[1]));
  if (max === min) {
    min -= 1;
    max += 1;
  }
  const xAt = (i) => ((i / (values.length - 1)) * width).toFixed(1);
  const yAt = (v) => (pad + (1 - (v - min) / (max - min)) * (height - pad * 2)).toFixed(1);
  const line = points.map(([i, v], n) => `${n === 0 ? "M" : "L"}${xAt(i)} ${yAt(v)}`).join(" ");
  const area = `${line} L${xAt(points[points.length - 1][0])} ${height} L${xAt(points[0][0])} ${height} Z`;
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
    <path d="${area}" fill="${color}" fill-opacity="0.14"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
  </svg>`;
}

const sparkValues = (points) =>
  points ? downsample(points, MAX_SPARK_POINTS, "mean").map((p) => p.y) : null;

function thresholdStatus(value, warn, bad) {
  if (value >= bad) return "bad";
  if (value >= warn) return "warn";
  return "ok";
}

function buildKpis(m) {
  const tiles = [];

  if (m.wan) {
    const online = String(m.wan.status).toUpperCase() === "UP";
    tiles.push({
      label: "Internet",
      value: online ? "Online" : "Offline",
      status: online ? "ok" : "bad",
      sub: m.wan.ip ? `WAN ${m.wan.ip}` : m.wan.alias,
    });
  }

  if (m.uptime) {
    const { seconds, reboots, bootedAt, key } = m.uptime;
    tiles.push({
      label: "Router uptime",
      value: formatShortUptime(seconds),
      status: reboots > 0 ? "warn" : "neutral",
      badge: reboots > 0 ? `${reboots} reboot${reboots > 1 ? "s" : ""}` : null,
      sub: `Since ${formatDateTime(bootedAt)}`,
      key,
    });
  }

  if (m.throughput) {
    const { downStats, upStats, downPoints, upPoints } = m.throughput;
    const rateTile = (label, stats, points, color) => ({
      label,
      value: formatRate(stats ? stats.last : null).value,
      unit: formatRate(stats ? stats.last : null).unit,
      sub: stats
        ? `Peak ${rateText(stats.max)} · Avg ${rateText(stats.avg)}`
        : "Needs at least two polls",
      spark: sparkValues(points),
      color,
    });
    tiles.push(rateTile("Download", downStats, downPoints, COLORS.blue));
    tiles.push(rateTile("Upload", upStats, upPoints, COLORS.green));
  }

  if (m.optical) {
    const { dbm, stats, quality, points, key } = m.optical;
    tiles.push({
      label: "Optical signal",
      value: dbm.toFixed(1),
      unit: "dBm",
      status: quality.status,
      badge: quality.label,
      sub: `Min ${stats.min.toFixed(1)} · Max ${stats.max.toFixed(1)}`,
      spark: sparkValues(points),
      color: COLORS.cyan,
      key,
    });
  }

  if (m.cpu && m.cpu.meaningful) {
    const loadText = m.load
      ? `Load ${m.load.stats.last.toFixed(2)}${m.load.load5 !== null ? ` · ${m.load.load5.toFixed(2)}` : ""}${m.load.load15 !== null ? ` · ${m.load.load15.toFixed(2)}` : ""}`
      : `Peak ${m.cpu.stats.max.toFixed(0)}%`;
    tiles.push({
      label: "CPU",
      value: m.cpu.stats.last.toFixed(0),
      unit: "%",
      status: thresholdStatus(m.cpu.stats.last, 75, 90),
      sub: loadText,
      spark: sparkValues(m.cpu.points),
      color: COLORS.amber,
      key: m.cpu.key,
    });
  } else if (m.load) {
    tiles.push({
      label: "Load average",
      value: m.load.stats.last.toFixed(2),
      unit: "1 min",
      sub: `5 min ${m.load.load5 !== null ? m.load.load5.toFixed(2) : "—"} · 15 min ${m.load.load15 !== null ? m.load.load15.toFixed(2) : "—"}`,
      spark: sparkValues(m.load.points),
      color: COLORS.amber,
      key: m.load.key,
    });
  }

  if (m.memory) {
    tiles.push({
      label: "Memory",
      value: m.memory.stats.last.toFixed(0),
      unit: "%",
      status: thresholdStatus(m.memory.stats.last, 80, 90),
      sub: `${formatMegabytes(m.memory.usedKb)} of ${formatMegabytes(m.memory.totalKb)}`,
      spark: sparkValues(m.memory.points),
      color: COLORS.purple,
      key: m.memory.key,
    });
  }

  if (m.hosts.known > 0) {
    tiles.push({
      label: "Devices online",
      value: String(m.hosts.active),
      unit: `of ${m.hosts.known}`,
      sub: "Known to the router",
      spark: sparkValues(m.hosts.points),
      color: COLORS.blue,
    });
  }

  if (m.wifi.length > 0) {
    const radiosUp = m.wifi.filter((r) => String(r.status).toUpperCase() === "UP").length;
    const networks = m.wifi.flatMap((r) => r.ssids);
    const networksUp = networks.filter((s) => String(s.status).toUpperCase() === "UP").length;
    tiles.push({
      label: "Wi-Fi",
      value: String(radiosUp),
      unit: `of ${m.wifi.length} radio${m.wifi.length > 1 ? "s" : ""} up`,
      status: radiosUp === 0 ? "bad" : radiosUp < m.wifi.length ? "warn" : "neutral",
      sub: `${networksUp} of ${networks.length} networks broadcasting`,
    });
  }

  if (m.temperature) {
    tiles.push({
      label: "Temperature",
      value: m.temperature.value.toFixed(0),
      unit: "°C",
      status: thresholdStatus(m.temperature.value, 75, 85),
      sub: m.temperature.name || "Sensor",
      spark: sparkValues(m.temperature.points),
      color: COLORS.amber,
      key: m.temperature.key,
    });
  }

  return tiles;
}

function tileHtml(tile) {
  const status = tile.status || "neutral";
  const clickable = tile.key
    ? ` data-key="${esc(tile.key)}" role="button" tabindex="0" title="Open ${esc(tile.key)}"`
    : "";
  return `<article class="kpi kpi-${status}${tile.key ? " clickable" : ""}"${clickable}>
    <div class="kpi-top">
      <span class="kpi-label">${esc(tile.label)}</span>
      ${tile.badge ? `<span class="badge badge-${status}">${esc(tile.badge)}</span>` : ""}
    </div>
    <div class="kpi-value">
      <span class="kpi-num">${esc(tile.value)}</span>${tile.unit ? `<span class="kpi-unit">${esc(tile.unit)}</span>` : ""}
    </div>
    <div class="kpi-sub">${esc(tile.sub || "")}</div>
    ${tile.spark ? `<div class="kpi-spark">${sparkline(tile.spark, tile.color || COLORS.blue)}</div>` : ""}
  </article>`;
}

// ─── Charts ─────────────────────────────────────────────────────────────

function timeBounds(m) {
  const first = m.times[0];
  const last = m.times[m.times.length - 1];
  if (state.timeRangeMode === "hours" && state.timeRangeHours !== null) {
    const now = Date.now();
    return { min: Math.max(now - state.timeRangeHours * HOUR_MS, first), max: now };
  }
  return { min: first, max: last > first ? last : first + 60 * 1000 };
}

const TIME_STEPS = [
  1, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080,
].map((minutes) => minutes * 60 * 1000);

function timeAxis(bounds) {
  const span = bounds.max - bounds.min;
  const spansDays = span > 24 * HOUR_MS;
  return {
    type: "linear",
    min: bounds.min,
    max: bounds.max,
    grid: { color: GRID_COLOR },
    border: { display: false },
    ticks: {
      color: MUTED,
      maxRotation: 0,
      autoSkip: false,
      font: { size: 11 },
      callback(value) {
        const date = new Date(value);
        if (this.chart.$tickStep >= 24 * HOUR_MS) {
          return date.toLocaleDateString([], { day: "numeric", month: "short" });
        }
        const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        return spansDays
          ? `${date.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`
          : time;
      },
    },
    // Place ticks on round local times instead of Chart.js' default "nice" millisecond values.
    afterBuildTicks(scale) {
      const target = Math.max(2, Math.floor(scale.width / (spansDays ? 120 : 80)));
      const step = TIME_STEPS.find((s) => span / s <= target) || TIME_STEPS[TIME_STEPS.length - 1];
      const offset = new Date(scale.min).getTimezoneOffset() * 60 * 1000;
      const ticks = [];
      for (let t = Math.ceil((scale.min - offset) / step) * step + offset; t <= scale.max; t += step) {
        ticks.push({ value: t });
      }
      scale.chart.$tickStep = step;
      scale.ticks = ticks;
    },
  };
}

function lineChartConfig({ datasets, bounds, yAxes, stepped = false }) {
  const styled = datasets.map((ds) => ({
    label: ds.label,
    data: ds.points,
    fmt: ds.fmt,
    yAxisID: ds.axis || "y",
    borderColor: ds.color,
    backgroundColor: `${ds.color}22`,
    borderWidth: 1.75,
    pointRadius: 0,
    pointHoverRadius: 4,
    pointHoverBackgroundColor: ds.color,
    fill: ds.fill === false ? false : "origin",
    tension: stepped ? 0 : 0.25,
    stepped: stepped ? "before" : false,
    spanGaps: false,
  }));

  const scales = { x: timeAxis(bounds) };
  Object.entries(yAxes).forEach(([id, axis]) => {
    scales[id] = {
      position: axis.position || "left",
      min: axis.min,
      max: axis.max,
      suggestedMin: axis.suggestedMin,
      suggestedMax: axis.suggestedMax,
      beginAtZero: axis.beginAtZero,
      grid: id === "y" ? { color: GRID_COLOR } : { drawOnChartArea: false },
      border: { display: false },
      ticks: {
        color: MUTED,
        font: { size: 11 },
        maxTicksLimit: 6,
        precision: axis.precision,
        callback: (value) => axis.format(value),
      },
    };
  });

  return {
    type: "line",
    data: { datasets: styled },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        syncedCrosshair: false,
        legend: {
          display: styled.length > 1,
          align: "end",
          labels: { color: MUTED, usePointStyle: true, boxWidth: 8, boxHeight: 8, font: { size: 11 } },
        },
        tooltip: {
          backgroundColor: "#161b22",
          titleColor: MUTED,
          bodyColor: "#f0f6fc",
          borderColor: "#30363d",
          borderWidth: 1,
          padding: 10,
          callbacks: {
            title: (items) => (items.length ? formatDateTime(items[0].parsed.x) : ""),
            label: (ctx) => ` ${ctx.dataset.label}: ${ctx.dataset.fmt(ctx.parsed.y)}`,
          },
        },
      },
      scales,
    },
  };
}

// A line needs two points to be drawn; say so instead of showing an empty grid.
function showEmptyNote(canvas, empty) {
  const box = canvas.parentElement;
  let note = box.querySelector(".chart-empty");
  if (!note) {
    note = document.createElement("div");
    note.className = "chart-empty";
    note.textContent = "Collecting data… at least two polls are needed to draw this chart.";
    box.appendChild(note);
  }
  note.hidden = !empty;
  canvas.style.visibility = empty ? "hidden" : "";
}

// Reuse a chart when its datasets are unchanged so the 10 s refresh does not flicker.
function upsertChart(id, config) {
  const canvas = document.getElementById(`chart-${id}`);
  if (!canvas) return;
  showEmptyNote(canvas, !config.data.datasets.some((d) => d.data.length >= 2));
  const signature = config.data.datasets.map((d) => `${d.label}@${d.yAxisID}`).join("|");
  let chart = state.dashboardCharts[id];
  if (chart && chart.$signature !== signature) {
    chart.destroy();
    chart = null;
  }
  if (!chart) {
    chart = new Chart(canvas.getContext("2d"), config);
    chart.$signature = signature;
    state.dashboardCharts[id] = chart;
    return;
  }
  chart.data = config.data;
  chart.options = config.options;
  chart.update("none");
}

function removeChart(id) {
  const chart = state.dashboardCharts[id];
  if (chart) {
    chart.destroy();
    delete state.dashboardCharts[id];
  }
}

function togglePanel(id, visible) {
  const panel = document.getElementById(`panel-${id}`);
  if (panel) panel.hidden = !visible;
  if (!visible) removeChart(id);
  return visible;
}

const chartPoints = (points, mode) => downsample(points, MAX_CHART_POINTS, mode);

function renderCharts(m) {
  const bounds = timeBounds(m);
  const percent = (v) => `${Number(v).toFixed(v % 1 === 0 ? 0 : 1)}%`;

  if (togglePanel("throughput", Boolean(m.throughput))) {
    const t = m.throughput;
    setText(
      "throughput-sub",
      `↓ ${rateText(t.downStats && t.downStats.last)}   ↑ ${rateText(t.upStats && t.upStats.last)}`
    );
    upsertChart(
      "throughput",
      lineChartConfig({
        bounds,
        datasets: [
          { label: "Download", points: chartPoints(t.downPoints), color: COLORS.blue, fmt: rateText },
          { label: "Upload", points: chartPoints(t.upPoints), color: COLORS.green, fmt: rateText },
        ],
        yAxes: { y: { beginAtZero: true, format: rateText } },
      })
    );
  }

  const resources = [];
  if (m.memory) {
    resources.push({ label: "Memory", points: chartPoints(m.memory.points), color: COLORS.purple, fmt: percent });
  }
  if (m.cpu && m.cpu.meaningful) {
    resources.push({ label: "CPU", points: chartPoints(m.cpu.points), color: COLORS.amber, fmt: percent, fill: false });
  }
  const showLoad = m.load && !(m.cpu && m.cpu.meaningful);
  if (showLoad) {
    resources.push({
      label: "Load (1 min)",
      points: chartPoints(m.load.points),
      color: COLORS.cyan,
      fmt: (v) => Number(v).toFixed(2),
      axis: "y1",
      fill: false,
    });
  }
  if (togglePanel("resources", resources.length > 0)) {
    setText(
      "resources-sub",
      [m.memory && `RAM ${m.memory.stats.last.toFixed(0)}%`, m.cpu && m.cpu.meaningful && `CPU ${m.cpu.stats.last.toFixed(0)}%`]
        .filter(Boolean)
        .join("   ")
    );
    const yAxes = { y: { min: 0, max: 100, format: (v) => `${v}%` } };
    if (showLoad) {
      yAxes.y1 = { position: "right", beginAtZero: true, format: (v) => Number(v).toFixed(1) };
    }
    upsertChart("resources", lineChartConfig({ bounds, datasets: resources, yAxes }));
  }

  if (togglePanel("optical", Boolean(m.optical))) {
    const { stats, quality, points } = m.optical;
    setText("optical-sub", `${stats.last.toFixed(1)} dBm · ${quality.label}`);
    const pad = Math.max(0.5, (stats.max - stats.min) * 0.2);
    upsertChart(
      "optical",
      lineChartConfig({
        bounds,
        datasets: [
          { label: "Rx power", points: chartPoints(points), color: COLORS.cyan, fmt: (v) => `${Number(v).toFixed(2)} dBm`, fill: false },
        ],
        yAxes: {
          y: {
            suggestedMin: stats.min - pad,
            suggestedMax: stats.max + pad,
            format: (v) => `${Number(v).toFixed(1)}`,
          },
        },
      })
    );
  }

  if (togglePanel("devices-chart", Boolean(m.hosts.points))) {
    setText("devices-chart-sub", `${m.hosts.active} online now`);
    upsertChart(
      "devices-chart",
      lineChartConfig({
        bounds,
        stepped: true,
        datasets: [
          { label: "Devices online", points: chartPoints(m.hosts.points, "last"), color: COLORS.blue, fmt: (v) => String(Math.round(v)) },
        ],
        yAxes: { y: { beginAtZero: true, precision: 0, suggestedMax: Math.max(2, m.hosts.known), format: (v) => String(v) } },
      })
    );
  }
}

// ─── Tables and lists ───────────────────────────────────────────────────

function renderDevices(m) {
  const { list, active, known } = m.hosts;
  togglePanel("devices", known > 0);
  setText("devices-sub", `${active} online · ${known} known`);
  const html = list
    .map((h) => {
      const meta = [h.link, h.source, prettyDeviceType(h.type)].filter(Boolean);
      if (!h.active && h.lastChange) meta.push(`seen ${relativeTime(h.lastChange)}`);
      return `<li class="device${h.active ? "" : " device-off"}">
        <span class="dot ${h.active ? "dot-ok" : "dot-off"}" title="${h.active ? "Online" : "Offline"}"></span>
        <div class="device-main">
          <div class="device-name">${esc(h.name)}</div>
          <div class="device-meta">${esc(meta.join(" · "))}</div>
        </div>
        <code class="device-ip">${esc(h.ip || "")}</code>
      </li>`;
    })
    .join("");
  setHtml(document.getElementById("devices-list"), html);
}

function interfaceRow(name, status, info, rx, tx) {
  const up = String(status).toUpperCase() === "UP";
  return `<tr class="${up ? "" : "row-dim"}">
    <td><span class="dot ${up ? "dot-ok" : "dot-off"}" title="${esc(status)}"></span>${esc(name)}</td>
    <td class="muted">${esc(info || "")}</td>
    <td class="num">${formatBytes(rx)}</td>
    <td class="num">${formatBytes(tx)}</td>
  </tr>`;
}

function renderInterfaces(m) {
  const { wan, ip, ethernet } = m.interfaces;
  const groups = [];
  if (wan.length) {
    groups.push(["WAN", wan.map((o) => interfaceRow(o.alias, o.status, o.level !== null ? `${(Math.abs(o.level) > 100 ? o.level / 1000 : o.level).toFixed(1)} dBm` : "", o.rx, o.tx))]);
  }
  if (ip.length) {
    groups.push(["IP interfaces", ip.map((i) => interfaceRow(i.alias, i.status, i.ip, i.rx, i.tx))]);
  }
  if (ethernet.length) {
    groups.push([
      "Ethernet ports",
      ethernet.map((e) =>
        interfaceRow(e.alias, e.status, e.mbps ? `${e.mbps >= 1000 ? e.mbps / 1000 : e.mbps} ${e.mbps >= 1000 ? "Gb/s" : "Mb/s"}` : "", e.rx, e.tx)
      ),
    ]);
  }
  togglePanel("interfaces", groups.length > 0);
  const html = groups
    .map(([title, rows]) => `<tr class="group"><th colspan="4">${esc(title)}</th></tr>${rows.join("")}`)
    .join("");
  setHtml(document.getElementById("interfaces-body"), html);
}

function renderWifi(m) {
  togglePanel("wifi", m.wifi.length > 0);
  const html = m.wifi
    .map((r) => {
      const up = String(r.status).toUpperCase() === "UP";
      const meta = [
        r.channel !== null ? `Channel ${r.channel}` : null,
        r.standards ? `802.11 ${String(r.standards).replace(/,/g, "/")}` : null,
        r.noise !== null ? `Noise ${r.noise} dBm` : null,
      ].filter(Boolean);
      const chips = r.ssids
        .map((s) => {
          const on = s.enabled && String(s.status).toUpperCase() === "UP";
          return `<span class="chip ${on ? "chip-ok" : "chip-off"}" title="${esc(s.status)}">${esc(s.alias)}</span>`;
        })
        .join("");
      return `<div class="radio">
        <div class="radio-head">
          <span class="radio-band">${esc(r.band)}</span>
          <span class="badge badge-${up ? "ok" : "bad"}">${esc(r.status || "—")}</span>
        </div>
        <div class="radio-meta">${esc(meta.join(" · "))}</div>
        <div class="radio-meta">↓ ${formatBytes(r.rx)} &nbsp; ↑ ${formatBytes(r.tx)}</div>
        ${chips ? `<div class="chips">${chips}</div>` : ""}
      </div>`;
    })
    .join("");
  setHtml(document.getElementById("wifi-list"), html);
}

function renderInfo(m) {
  togglePanel("info", m.info.length > 0);
  const html = m.info
    .map((row) => {
      const value =
        row.value instanceof Date
          ? row.value.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })
          : String(row.value);
      return `<div class="info-row"><dt>${esc(row.label)}</dt><dd>${esc(value)}</dd></div>`;
    })
    .join("");
  setHtml(document.getElementById("info-list"), html);
}

// ─── Entry points ───────────────────────────────────────────────────────

export function updateHeaderInfo() {
  const meta = state.keyMetadata;
  const value = (key) => (meta[key] && meta[key].latestValue !== "N/A" ? meta[key].latestValue : null);
  const parts = [value("device_device_info_model_name"), value("device_device_info_software_version")];
  const text = parts.filter(Boolean).join(" · ");
  setText("router-subtitle", text || "Router monitoring");
}

export function destroyDashboardCharts() {
  Object.keys(state.dashboardCharts).forEach(removeChart);
}

function emptyMessage() {
  if (state.apiError) return "The history API could not be reached. Retrying automatically…";
  if (!state.hasFetched) return "Loading data…";
  if (state.lastPollTime) {
    return "No data points were recorded in the selected period. Pick a longer period.";
  }
  return "No data has been recorded yet. The first poll will show up here shortly.";
}

export function renderDashboard() {
  const empty = document.getElementById("overview-empty");
  const content = document.getElementById("overview-content");
  const { indices } = getFilteredHistoryAndIndices();
  const model = buildModel(state.keyMetadata, state.rawHistory, indices);

  if (!model.hasData) {
    content.hidden = true;
    empty.hidden = false;
    destroyDashboardCharts();
    setText("overview-empty-text", emptyMessage());
    return;
  }

  empty.hidden = true;
  content.hidden = false;
  const tiles = buildKpis(model);
  const kpiGrid = document.getElementById("kpi-grid");
  // Balance the rows (e.g. 9 tiles → 5 + 4 instead of 7 + 2) instead of letting them wrap freely.
  const rows = Math.max(1, Math.ceil(tiles.length / MAX_KPI_COLUMNS));
  kpiGrid.style.setProperty("--kpi-cols", String(Math.max(1, Math.ceil(tiles.length / rows))));
  setHtml(kpiGrid, tiles.map(tileHtml).join(""));
  renderCharts(model);
  renderDevices(model);
  renderInterfaces(model);
  renderWifi(model);
  renderInfo(model);
}
