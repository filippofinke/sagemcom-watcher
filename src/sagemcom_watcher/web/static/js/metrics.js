/**
 * Derives dashboard metrics (KPIs, time series, tables) from the generic
 * flattened router history. Pure functions: no DOM and no global state, so the
 * model can be built and tested from plain data.
 *
 * Keys follow the Sagemcom TR-181 layout flattened by the watcher, e.g.
 * `device_device_info_up_time` or `device_hosts_hosts_3_host_name`. Every
 * section degrades gracefully when a router model does not expose a key.
 */

const INFO = "device_device_info_";

const INFO_FIELDS = [
  ["Model", "model_name"],
  ["Manufacturer", "manufacturer"],
  ["Product class", "product_class"],
  ["Hardware", "hardware_version"],
  ["Firmware", "software_version"],
  ["Bootloader", "bootloader_version"],
  ["Serial number", "serial_number"],
  ["MAC address", "mac_address"],
  ["Firmware built", "build_date", "date"],
  ["First use", "first_use_date", "date"],
  ["Country", "country"],
];

export function toNumber(value) {
  if (value === null || value === undefined || value === "" || value === "N/A") {
    return null;
  }
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

// Router timestamps look like "2026-06-25T20:57:31+0000"; not every browser parses the offset.
export function parseRouterDate(value) {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (!Number.isFinite(ms) || new Date(ms).getUTCFullYear() < 2000) return null;
  return ms;
}

function aliasOf(name) {
  const text = String(name ?? "");
  const match = /\[([^\]]+)\]/.exec(text);
  return match ? match[1] : text;
}

function firstFilled(...values) {
  return values.find((v) => v !== undefined && v !== null && v !== "");
}

export function statsOf(values) {
  const clean = values.filter((v) => v !== null && v !== undefined);
  if (clean.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const v of clean) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return { min, max, avg: sum / clean.length, last: clean[clean.length - 1] };
}

// Counter -> per-second rate in Mbit/s. Resets (reboots) and long gaps break the line.
export function counterToMbps(times, counters, maxGapMs) {
  const out = new Array(counters.length).fill(null);
  for (let i = 1; i < counters.length; i++) {
    const prev = toNumber(counters[i - 1]);
    const cur = toNumber(counters[i]);
    const dt = times[i] - times[i - 1];
    if (prev === null || cur === null || dt <= 0 || dt > maxGapMs) continue;
    const delta = cur - prev;
    if (delta < 0) continue;
    out[i] = (delta * 8) / (dt / 1000) / 1e6;
  }
  return out;
}

export function medianStep(times) {
  const steps = [];
  for (let i = 1; i < times.length; i++) steps.push(times[i] - times[i - 1]);
  if (steps.length === 0) return 60000;
  steps.sort((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)] || 60000;
}

export function toPoints(times, values) {
  return times.map((x, i) => ({ x, y: values[i] ?? null }));
}

// Bucket points so a week of data does not put thousands of points in every chart.
export function downsample(points, maxPoints, mode = "mean") {
  if (points.length <= maxPoints) return points;
  const size = Math.ceil(points.length / maxPoints);
  const out = [];
  for (let i = 0; i < points.length; i += size) {
    const chunk = points.slice(i, i + size);
    const ys = chunk.map((p) => p.y).filter((y) => y !== null);
    let y = null;
    if (ys.length > 0) {
      if (mode === "last") y = ys[ys.length - 1];
      else if (mode === "max") y = Math.max(...ys);
      else y = ys.reduce((a, b) => a + b, 0) / ys.length;
    }
    out.push({ x: chunk[Math.floor(chunk.length / 2)].x, y });
  }
  return out;
}

export function opticalQuality(dbm) {
  if (dbm > -8) return { label: "Too strong", status: "warn" };
  if (dbm >= -24) return { label: "Good", status: "ok" };
  if (dbm >= -27) return { label: "Weak", status: "warn" };
  return { label: "Critical", status: "bad" };
}

export function buildModel(keyMetadata, rawHistory, indices) {
  const times = indices.map((i) => Date.parse(rawHistory[i].timestamp));
  const model = { hasData: indices.length > 0, times };
  if (!model.hasData) return model;

  const lastTime = times[times.length - 1];
  const step = medianStep(times);
  const maxGap = Math.max(step * 5, 5 * 60 * 1000);

  const latest = (key) => {
    const meta = keyMetadata[key];
    if (!meta || meta.latestValue === "N/A") return undefined;
    return meta.latestValue;
  };
  const series = (key) => {
    const meta = keyMetadata[key];
    if (!meta) return null;
    if (meta.isConstant) return indices.map(() => meta.latestValue);
    return indices.map((i) => meta.values[i]);
  };
  const numSeries = (key) => {
    const raw = series(key);
    return raw ? raw.map(toNumber) : null;
  };
  const allKeys = Object.keys(keyMetadata);
  const indexed = (prefix) => {
    const groups = {};
    for (const key of allKeys) {
      if (!key.startsWith(prefix)) continue;
      const match = /^(\d+)_(.+)$/.exec(key.slice(prefix.length));
      if (match) (groups[match[1]] ||= {})[match[2]] = key;
    }
    return Object.entries(groups)
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([index, fields]) => ({
        index: Number(index),
        fields,
        get: (name) => (fields[name] ? latest(fields[name]) : undefined),
      }));
  };

  // --- Device identity -------------------------------------------------
  model.info = INFO_FIELDS.map(([label, field, kind]) => {
    let value = latest(INFO + field);
    if (kind === "date") {
      const ms = parseRouterDate(value);
      value = ms === null ? undefined : new Date(ms);
    }
    return { label, value };
  }).filter((row) => row.value !== undefined && row.value !== "");
  model.modelName = latest(INFO + "model_name");
  model.firmware = latest(INFO + "software_version");

  // --- Uptime ----------------------------------------------------------
  const uptimeKey =
    (keyMetadata[INFO + "up_time"] && INFO + "up_time") ||
    allKeys.find((k) => k.endsWith("device_info_up_time"));
  if (uptimeKey) {
    const seconds = toNumber(latest(uptimeKey));
    const values = numSeries(uptimeKey);
    let reboots = 0;
    for (let i = 1; i < values.length; i++) {
      if (values[i] !== null && values[i - 1] !== null && values[i] < values[i - 1]) reboots++;
    }
    if (seconds !== null) {
      model.uptime = { key: uptimeKey, seconds, reboots, bootedAt: lastTime - seconds * 1000 };
    }
  }

  // --- Interfaces ------------------------------------------------------
  const ipInterfaces = indexed("device_IP_interfaces_").map((it) => ({
    alias: aliasOf(it.get("name")),
    status: it.get("status"),
    ip: it.get("i_pv4_addresses_0_ip_address"),
    rx: toNumber(it.get("stats_bytes_received")),
    tx: toNumber(it.get("stats_bytes_sent")),
    rxKey: it.fields["stats_bytes_received"],
    txKey: it.fields["stats_bytes_sent"],
  }));
  const optical = indexed("device_optical_interfaces_").map((it) => ({
    alias: aliasOf(it.get("name")),
    status: it.get("status"),
    level: toNumber(it.get("optical_signal_level")),
    levelKey: it.fields["optical_signal_level"],
    rx: toNumber(it.get("stats_bytes_received")),
    tx: toNumber(it.get("stats_bytes_sent")),
    rxKey: it.fields["stats_bytes_received"],
    txKey: it.fields["stats_bytes_sent"],
  }));
  const ethernet = indexed("device_ethernet_interfaces_")
    .map((it) => ({
      alias: it.get("alias") || aliasOf(it.get("name")),
      status: it.get("status"),
      mbps: toNumber(it.get("current_bit_rate")),
      rx: toNumber(it.get("stats_bytes_received")),
      tx: toNumber(it.get("stats_bytes_sent")),
    }))
    .filter((p) => p.alias);

  model.interfaces = {
    wan: optical.filter((o) => o.alias),
    ip: ipInterfaces.filter((i) => i.alias && i.status !== undefined),
    ethernet,
  };

  const wan = ipInterfaces.find((i) => /(^|_)(DATA|WAN)(_|$)/i.test(i.alias) && i.status);
  const opt = optical.find((o) => o.level !== null) || optical[0];
  model.wan = wan
    ? { alias: wan.alias, status: wan.status, ip: wan.ip }
    : opt && opt.status
      ? { alias: opt.alias, status: opt.status, ip: undefined }
      : null;

  // --- Throughput (derived from the WAN byte counters) -----------------
  const counters = wan && wan.rxKey && wan.txKey ? wan : opt && opt.rxKey && opt.txKey ? opt : null;
  if (counters) {
    const down = counterToMbps(times, series(counters.rxKey), maxGap);
    const up = counterToMbps(times, series(counters.txKey), maxGap);
    model.throughput = {
      source: counters.alias,
      down,
      up,
      downStats: statsOf(down),
      upStats: statsOf(up),
      downPoints: toPoints(times, down),
      upPoints: toPoints(times, up),
    };
  }

  // --- Optical signal --------------------------------------------------
  if (opt && opt.levelKey) {
    // TR-181 reports the level in 1/1000 dBm; accept plain dBm too.
    const scale = (v) => (v === null ? null : Math.abs(v) > 100 ? v / 1000 : v);
    const values = numSeries(opt.levelKey).map(scale);
    const stats = statsOf(values);
    if (stats) {
      model.optical = {
        key: opt.levelKey,
        dbm: stats.last,
        stats,
        quality: opticalQuality(stats.last),
        points: toPoints(times, values),
      };
    }
  }

  // --- CPU, load and memory --------------------------------------------
  const cpu = numSeries(INFO + "process_status_cpu_usage");
  const load1 = numSeries(INFO + "process_status_load_average_load1");
  const load5 = toNumber(latest(INFO + "process_status_load_average_load5"));
  const load15 = toNumber(latest(INFO + "process_status_load_average_load15"));
  const cpuStats = cpu && statsOf(cpu);
  model.cpu = cpu
    ? {
        key: INFO + "process_status_cpu_usage",
        stats: cpuStats,
        // Some firmwares always report 0 here; the load average is then the useful figure.
        meaningful: cpuStats !== null && cpuStats.max > 0,
        points: toPoints(times, cpu),
      }
    : null;
  model.load =
    load1 && statsOf(load1)
      ? {
          key: INFO + "process_status_load_average_load1",
          stats: statsOf(load1),
          load5,
          load15,
          points: toPoints(times, load1),
        }
      : null;

  const memTotal = numSeries(INFO + "memory_status_total");
  const memAvail = numSeries(INFO + "memory_status_available");
  const memFree = numSeries(INFO + "memory_status_free");
  if (memTotal) {
    const free = memAvail || memFree;
    const usedKb = free ? memTotal.map((t, i) => (t === null || free[i] === null ? null : t - free[i])) : null;
    if (usedKb) {
      const pct = memTotal.map((t, i) => (t && usedKb[i] !== null ? (usedKb[i] / t) * 100 : null));
      const stats = statsOf(pct);
      if (stats) {
        let lastIdx = pct.length - 1;
        while (lastIdx > 0 && pct[lastIdx] === null) lastIdx--;
        model.memory = {
          key: memAvail ? INFO + "memory_status_available" : INFO + "memory_status_free",
          stats,
          usedKb: usedKb[lastIdx],
          totalKb: memTotal[lastIdx],
          points: toPoints(times, pct),
        };
      }
    }
  }

  // --- Temperature -----------------------------------------------------
  const sensors = indexed(INFO + "temperature_status_temperature_sensors_")
    .map((it) => ({
      name: firstFilled(it.get("name"), it.get("alias")),
      key: it.fields["value"],
      value: toNumber(it.get("value")),
    }))
    .filter((s) => s.key && s.value !== null && s.value !== 0);
  if (sensors.length > 0) {
    const sensor = sensors[0];
    model.temperature = { ...sensor, points: toPoints(times, numSeries(sensor.key)) };
  }

  // --- Connected devices -----------------------------------------------
  const hostGroups = indexed("device_hosts_hosts_");
  const hosts = hostGroups
    .map((h) => {
      const mac = h.get("phys_address");
      const ip = firstFilled(h.get("ip_address"), h.get("i_pv4_addresses_0_ip_address"));
      const name = firstFilled(
        h.get("user_host_name"),
        h.get("host_name"),
        h.get("user_friendly_name"),
        mac,
        ip
      );
      const viaWifi = Boolean(h.get("associated_device"));
      const iface = h.get("interface_type");
      return {
        name,
        ip,
        mac,
        active: h.get("active") === true,
        link: viaWifi ? "Wi-Fi" : iface && iface !== "Unknown" ? iface : null,
        source: h.get("address_source") && h.get("address_source") !== "NONE" ? h.get("address_source") : null,
        type: firstFilled(h.get("user_device_type"), h.get("detected_device_type")),
        lastChange: parseRouterDate(h.get("active_last_change")),
      };
    })
    .filter((h) => h.name !== undefined);
  hosts.sort((a, b) => Number(b.active) - Number(a.active) || String(a.name).localeCompare(String(b.name)));
  model.hosts = { list: hosts, active: hosts.filter((h) => h.active).length, known: hosts.length };

  const activeSeries = hostGroups.map((h) => activeFlags(series(h.fields["active"])));
  if (activeSeries.some(Boolean)) {
    const counts = indices.map((_, i) =>
      activeSeries.reduce((sum, s) => sum + (s && s[i] === 1 ? 1 : 0), 0)
    );
    model.hosts.points = toPoints(times, counts);
  }

  // --- Wi-Fi -----------------------------------------------------------
  const ssids = indexed("device_wi_fi_ssi_ds_").map((s) => ({
    alias: s.get("alias") || aliasOf(s.get("name")),
    enabled: s.get("enable") === true,
    status: s.get("status"),
    radio: aliasOf(s.get("lower_layers")),
  }));
  model.wifi = indexed("device_wi_fi_radios_")
    .map((r) => {
      const alias = aliasOf(r.get("name"));
      const band = r.get("operating_frequency_band") || r.get("supported_frequency_bands") || alias;
      return {
        alias,
        band: String(band).replace("_", ".").replace(/GHZ/i, " GHz"),
        status: r.get("status"),
        enabled: r.get("enable") === true,
        channel: toNumber(r.get("channel")),
        standards: r.get("operating_standards"),
        noise: toNumber(r.get("stats_noise")),
        rx: toNumber(r.get("stats_bytes_received")),
        tx: toNumber(r.get("stats_bytes_sent")),
        ssids: ssids.filter((s) => s.radio === alias && s.alias),
      };
    })
    .filter((r) => r.alias);

  return model;
}

function activeFlags(raw) {
  if (!raw) return null;
  return raw.map((v) => (v === true || v === 1 ? 1 : 0));
}
