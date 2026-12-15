/* HAB · Рыбалка Приморья — приложение
   Погода/море: Open-Meteo. Клёв, лёд, людность, луна и сезон — расчёт в браузере. */
(() => {
  "use strict";

  /* ─────────────────────────── константы ─────────────────────────── */
  const TZ = "Asia/Vladivostok";
  const TZ_OFFSET = 10 * 3600e3;          // Владивосток: UTC+10, без перехода на летнее время
  const REFRESH_MS = 10 * 60e3;           // автообновление
  const CACHE_KEY = "hab-fishing-cache-v2";
  const SPOT_KEY = "hab-fishing-spot-v2";
  const REPORTS_KEY = "hab-fishing-reports-v1";
  const MMHG = 0.750061683;               // гПа → мм рт. ст.
  const SYNODIC = 29.530588853;           // синодический месяц, суток
  const NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
  const VVO = { lat: 43.1155, lon: 131.8855 };
  const DEPTH_KEY = "hab-depth-labels-v1";

  // Глубины лежат отдельным справочником в js/spots.js — подмешиваем к точкам.
  for (const s of SPOTS) {
    if (typeof DEPTHS !== "undefined" && DEPTHS[s.id]) s.depth = DEPTHS[s.id];
  }

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const round = (v, d = 0) => {
    const k = 10 ** d;
    return Math.round(v * k) / k;
  };
  const num = (v, d = 0) => {
    if (v == null || !Number.isFinite(v)) return "—";
    return v.toLocaleString("ru-RU", { minimumFractionDigits: d, maximumFractionDigits: d });
  };
  const numOrNull = (v) => (Number.isFinite(v) ? v : null);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  /* ─────────────────────────── время ─────────────────────────── */
  const FMT_CACHE = new Map();
  function fmt(ts, opts) {
    const key = JSON.stringify(opts);
    let f = FMT_CACHE.get(key);
    if (!f) {
      f = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, ...opts });
      FMT_CACHE.set(key, f);
    }
    return f.format(new Date(ts));
  }
  const hm = (ts) => fmt(ts, { hour: "2-digit", minute: "2-digit" });
  const hmSec = (ts) => fmt(ts, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const wdShort = (ts) => fmt(ts, { weekday: "short" });
  const dayNum = (ts) => fmt(ts, { day: "numeric" });
  const monthShort = (ts) => fmt(ts, { month: "short" });
  const fullDate = (ts) => fmt(ts, { weekday: "long", day: "numeric", month: "long" });

  const PARTS_FMT = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false
  });
  function partsOf(ts) {
    const o = {};
    for (const p of PARTS_FMT.formatToParts(new Date(ts))) o[p.type] = p.value;
    return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, min: +o.minute };
  }
  const pad2 = (n) => String(n).padStart(2, "0");
  function dayKey(ts) {
    const p = partsOf(ts);
    return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
  }
  function midnight(ts) {
    const p = partsOf(ts);
    return Date.UTC(p.y, p.m - 1, p.d) - TZ_OFFSET;
  }
  function dowOf(ts) {
    const p = partsOf(ts);
    return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  }
  // Время из API приходит «наивным» местным временем Владивостока.
  function apiTs(s) {
    if (!s) return NaN;
    const iso = s.length === 16 ? s + ":00" : s;
    return Date.parse(iso + "Z") - TZ_OFFSET;
  }
  function nearestIdx(times, ts) {
    if (!times || !times.length) return 0;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < times.length; i++) {
      const d = Math.abs(times[i] - ts);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
  function distanceKm(a, b) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLon = (b.lon - a.lon) * rad;
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  /* ─────────────────────────── погода ─────────────────────────── */
  const WX = {
    0: ["Ясно", "☀️"], 1: ["Преимущественно ясно", "🌤️"], 2: ["Переменная облачность", "⛅"], 3: ["Пасмурно", "☁️"],
    45: ["Туман", "🌫️"], 48: ["Изморозь и туман", "🌫️"],
    51: ["Слабая морось", "🌦️"], 53: ["Морось", "🌦️"], 55: ["Сильная морось", "🌧️"],
    56: ["Ледяная морось", "🌧️"], 57: ["Ледяная морось", "🌧️"],
    61: ["Слабый дождь", "🌦️"], 63: ["Дождь", "🌧️"], 65: ["Сильный дождь", "🌧️"],
    66: ["Ледяной дождь", "🌧️"], 67: ["Ледяной дождь", "🌧️"],
    71: ["Слабый снег", "🌨️"], 73: ["Снег", "🌨️"], 75: ["Сильный снег", "❄️"], 77: ["Снежная крупа", "🌨️"],
    80: ["Ливни", "🌦️"], 81: ["Ливни", "🌧️"], 82: ["Сильные ливни", "⛈️"],
    85: ["Снежные заряды", "🌨️"], 86: ["Сильные снегопады", "❄️"],
    95: ["Гроза", "⛈️"], 96: ["Гроза с градом", "⛈️"], 99: ["Сильная гроза с градом", "⛈️"]
  };
  const wx = (code) => WX[code] || ["—", "•"];

  const DIRS = ["С", "ССВ", "СВ", "ВСВ", "В", "ВЮВ", "ЮВ", "ЮЮВ", "Ю", "ЮЮЗ", "ЮЗ", "ЗЮЗ", "З", "ЗСЗ", "СЗ", "ССЗ"];
  const compass = (deg) => {
    if (!Number.isFinite(deg)) return "—";
    const d = ((deg % 360) + 360) % 360;
    return DIRS[Math.round(d / 22.5) % 16];
  };

  /* ─────────────────────────── луна ─────────────────────────── */
  function moonInfo(ts) {
    let age = ((ts - NEW_MOON) / 86400e3) % SYNODIC;
    if (age < 0) age += SYNODIC;
    const phase = age / SYNODIC;
    return {
      age,
      phase,
      illum: (1 - Math.cos(2 * Math.PI * phase)) / 2,
      transitHour: (12 + age * 0.8412) % 24,
      name: phaseName(phase),
      emoji: ["🌑", "🌒", "🌓", "🌔", "🌕", "🌖", "🌗", "🌘"][Math.round(phase * 8) % 8]
    };
  }
  function phaseName(p) {
    if (p < 0.03 || p > 0.97) return "новолуние";
    if (p < 0.22) return "молодая луна";
    if (p < 0.28) return "первая четверть";
    if (p < 0.47) return "растущая луна";
    if (p < 0.53) return "полнолуние";
    if (p < 0.72) return "убывающая луна";
    if (p < 0.78) return "последняя четверть";
    return "старая луна";
  }
  // Приближённые солунарные периоды: кульминации Луны ±1 ч и восход/заход ±0,5 ч.
  function solunarWindows(fromTs, toTs) {
    const out = [];
    let day = midnight(fromTs) - 86400e3;
    const last = midnight(toTs) + 86400e3;
    while (day <= last) {
      const m = moonInfo(day + 12 * 3600e3);
      const transit = day + m.transitHour * 3600e3;
      const anti = transit + 12.4206 * 3600e3;
      const rise = transit - 6 * 3600e3;
      const set = transit + 6 * 3600e3;
      out.push({ start: transit - 3600e3, end: transit + 3600e3, type: "major" });
      out.push({ start: anti - 3600e3, end: anti + 3600e3, type: "major" });
      out.push({ start: rise - 1800e3, end: rise + 1800e3, type: "minor" });
      out.push({ start: set - 1800e3, end: set + 1800e3, type: "minor" });
      day += 86400e3;
    }
    return out;
  }
  function solunarAt(ts, wins) {
    for (const w of wins) if (ts >= w.start && ts < w.end) return w.type;
    return null;
  }

  /* ─────────────────────────── оценка клёва ─────────────────────────── */
  const RATINGS = [
    { min: 78, label: "отличный клёв", color: "#52e0a4" },
    { min: 62, label: "хороший клёв", color: "#34d3c0" },
    { min: 45, label: "средний клёв", color: "#ffc857" },
    { min: 30, label: "слабый клёв", color: "#ff9f43" },
    { min: 0, label: "плохой клёв", color: "#ff7b72" }
  ];
  const rate = (i) => RATINGS.find((r) => i >= r.min) || RATINGS[RATINGS.length - 1];

  const MONTHS_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  function monthsLabel(months) {
    if (!months || !months.length) return "—";
    const first = months[0];
    const last = months[months.length - 1];
    if (months.length === 1 || first === last) return MONTHS_SHORT[first - 1];
    return `${MONTHS_SHORT[first - 1]}–${MONTHS_SHORT[last - 1]}`;
  }

  function activeSpecies(spot, month, sst) {
    const out = [];
    for (const sp of SPECIES) {
      if (!sp.water.includes(spot.water)) continue;
      let status = null;
      if (sp.months.includes(month)) status = "on";
      else if (sp.months.includes((month % 12) + 1)) status = "soon";
      if (!status) continue;

      let match = 1;
      if (spot.water === "sea" && sst != null && sp.temp) {
        if (sst >= sp.temp[0] && sst <= sp.temp[1]) match = 1;
        else if (sst < sp.temp[0]) match = clamp(1 - (sp.temp[0] - sst) / 6, 0.35, 1);
        else match = clamp(1 - (sst - sp.temp[1]) / 8, 0.35, 1);
      }
      if (status === "soon") match *= 0.75;
      out.push({ ...sp, status, match });
    }
    return out.sort((a, b) => (b.status === "on") - (a.status === "on") || b.match - a.match);
  }

  function scoreHour(h, season, isSea) {
    // Давление: стабильность и тренд за 6 часов (гПа)
    let p = 1;
    if (h.dp6 != null) {
      const a = Math.abs(h.dp6);
      p = clamp(1 - Math.max(0, a - 1.5) / 7, 0.05, 1);
      if (h.dp6 <= -5) p *= 0.72;
      if (h.dp6 >= 6) p *= 0.8;
      if (a <= 1.2) p = Math.min(1, p + 0.1);
    }

    // Ветер: оптимум 2–6 м/с, порывы — штраф
    let w = clamp(1 - Math.abs(h.wind - 4) / 9, 0, 1);
    if (h.wind >= 10) w *= 0.6;
    if (h.wind >= 14) w *= 0.55;
    w = clamp(w - Math.max(0, (h.gust ?? 0) - 10) / 22, 0, 1);

    // Осадки и явления
    let r = clamp(1 - (h.precip ?? 0) / 4, 0.05, 1);
    if ([65, 67, 75, 82, 86, 95, 96, 99].includes(h.code)) r *= 0.5;

    // Облачность: лучше переменная
    const c = clamp(1 - Math.abs((h.cloud ?? 0) - 60) / 130, 0.1, 1);

    // Море: волна и подвижность воды
    let sea = null;
    if (isSea) {
      const waveS = clamp(1 - Math.max(0, (h.wave ?? 0) - 0.4) / 1.5, 0, 1) * ((h.wave ?? 0) > 1.5 ? 0.45 : 1);
      const flowS = h.tideDelta == null ? 0.5 : clamp(0.3 + Math.abs(h.tideDelta) / 0.32, 0, 1);
      sea = 0.62 * waveS + 0.38 * flowS;
    }

    // Время суток и солунарные периоды
    let t = 0.45;
    const rise = h.sun?.rise, set = h.sun?.set;
    const near = Math.min(
      rise ? Math.abs(h.t - rise) / 60000 : Infinity,
      set ? Math.abs(h.t - set) / 60000 : Infinity
    );
    if (near <= 75) t = 1;
    else if (near <= 150) t = 0.8;
    if (h.solunar === "major") t = Math.min(1, t + 0.35);
    else if (h.solunar === "minor") t = Math.min(1, t + 0.18);

    const f = isSea
      ? { p, w, r, c, sea, t, s: season }
      : { p, w, r, c, t, s: season };

    const value = isSea
      ? p * 0.20 + w * 0.20 + r * 0.07 + c * 0.05 + sea * 0.16 + t * 0.20 + season * 0.12
      : p * 0.24 + w * 0.22 + r * 0.08 + c * 0.06 + t * 0.25 + season * 0.15;

    // Логистическая кривая: типичные условия дают середину шкалы, а не «отлично».
    const index = Math.round(clamp(3 + 96 / (1 + Math.exp(-6 * (value - 0.58))), 3, 95));
    return { value, index, f };
  }

  /* ─────────────────────────── лёд ─────────────────────────── */
  function iceStatus(cm) {
    if (cm < 1) return { label: "Открытая вода", cls: "water", color: "#7cc4ff", note: "устойчивого ледостава нет" };
    if (cm < 4) return { label: "Забереги и шуга", cls: "bad", color: "#ff7b72", note: "выходить нельзя" };
    if (cm < 7) return { label: "Тонкий лёд", cls: "bad", color: "#ff7b72", note: "человека не держит" };
    if (cm < 12) return { label: "Ненадёжный лёд", cls: "warn", color: "#ffc857", note: "нужна местная проверка" };
    if (cm < 18) return { label: "Умеренный лёд", cls: "ok", color: "#34d3c0", note: "течение и родники опасны" };
    return { label: "Толстый лёд", cls: "good", color: "#52e0a4", note: "по расчёту, не гарантия" };
  }

  function computeIce(spot, daily, sst) {
    if (!spot.ice) return { available: false, reason: "open-coast" };
    if (!daily?.time?.length) return { available: false, reason: "no-data" };

    const means = daily.temperature_2m_mean || [];
    const snows = daily.snowfall_sum || [];
    let h = 0, fdd = 0, snow = 0, start = null;

    for (let i = 0; i < daily.time.length; i++) {
      const m = means[i];
      if (m == null) continue;
      snow = snow * 0.85 + (snows[i] ?? 0);

      if (m < 0) {
        if (h < 0.5 && !start) start = daily.time[i];
        const snowFactor = snow > 2 ? 0.6 : snow > 0.6 ? 0.8 : 1;
        const k = (spot.water === "sea" ? 1.9 : 2.25) * snowFactor;
        h = Math.sqrt(h * h + k * k * (-m));
        fdd += -m;
      } else if (h > 0) {
        h = Math.max(0, h - 0.35 * m);
        if (h === 0) { start = null; fdd = 0; snow = 0; }
      }
    }

    // Тёплая морская вода — льда нет даже при морозах
    if (spot.water === "sea" && sst != null && sst > 3.2) h = 0;

    const snow7 = snows.slice(-7).reduce((a, v) => a + (v ?? 0), 0);
    const cm = round(h, 1);
    return {
      available: true,
      cm,
      lo: Math.max(0, Math.round(h * 0.55)),
      hi: Math.round(h * 1.3),
      start,
      fdd: Math.round(fdd),
      snow7: round(snow7, 1),
      status: iceStatus(cm)
    };
  }

  /* ─────────────────────────── людность ─────────────────────────── */
  function crowdInfo(spot, ice) {
    const dist = distanceKm(spot, VVO);
    let score = 20 + (spot.crowd - 1) * 15;
    const reasons = [];
    const now = Date.now();
    const dow = dowOf(now);
    const hour = partsOf(now).h;

    if (dow === 0 || dow === 6) { score += 15; reasons.push("выходной"); }
    if (hour >= 6 && hour <= 14) { score += 8; reasons.push("утро"); }
    else if (hour >= 15 && hour <= 20) score += 3;

    if (ice?.available && ice.cm >= 12) { score += 18; reasons.push(`лёд ≈ ${Math.round(ice.cm)} см`); }
    else if (ice?.available && ice.cm >= 6) reasons.push("лёд ненадёжный");
    if (spot.crowd === 3) reasons.push("популярная точка");

    if (dist < 30) { score += clamp(18 - dist / 2, 0, 18); reasons.push("рядом с городом"); }
    else if (dist > 150) score -= 8;

    const cur = state.series.length ? nowHour() : null;
    if (cur) {
      if ((cur.wind ?? 0) < 6 && (cur.precip ?? 0) < 0.3) { score += 7; reasons.push("спокойная погода"); }
      if ((cur.wind ?? 0) > 10) { score -= 10; reasons.push("сильный ветер"); }
      if ((cur.temp ?? 0) < -18) score -= 6;
    }

    score = Math.round(clamp(score, 5, 96));
    let label, color;
    if (score >= 75) { label = "очень высокая"; color = "#ff7b72"; }
    else if (score >= 58) { label = "высокая"; color = "#ff9f43"; }
    else if (score >= 40) { label = "умеренная"; color = "#ffc857"; }
    else { label = "низкая"; color = "#7cc4ff"; }

    return { score, label, color, reasons };
  }

  /* ─────────────────────────── состояние ─────────────────────────── */
  const state = {
    spot: SPOTS[0],
    fc: null,
    mr: null,
    iceDaily: null,
    ice: null,
    fetchedAt: 0,
    stale: false,
    loading: false,
    range: 48,
    series: [],
    windows: [],
    season: 0.5,
    active: []
  };

  /* ─────────────────────────── глубины ─────────────────────────── */
  function depthRange(s) {
    if (!s || !s.depth) return "";
    const [min, max] = s.depth;
    return min === max ? `${min} м` : `${min}–${max} м`;
  }

  function depthMid(s) {
    if (!s || !s.depth) return null;
    return Math.round((s.depth[0] + s.depth[1]) / 2);
  }

  function readDepthPref() {
    try { return localStorage.getItem(DEPTH_KEY) !== "0"; } catch (e) { return true; }
  }

  function saveDepthPref(on) {
    try { localStorage.setItem(DEPTH_KEY, on ? "1" : "0"); } catch (e) {}
  }

  /* ─────────────────────────── сеть ─────────────────────────── */
  const fcUrl = (s) =>
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${s.lat}&longitude=${s.lon}` +
    "&hourly=temperature_2m,apparent_temperature,pressure_msl,wind_speed_10m,wind_gusts_10m,wind_direction_10m,cloud_cover,precipitation,weather_code,relative_humidity_2m" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,sunrise,sunset" +
    "&current=temperature_2m,apparent_temperature,pressure_msl,wind_speed_10m,wind_gusts_10m,wind_direction_10m,cloud_cover,weather_code,relative_humidity_2m" +
    "&wind_speed_unit=ms&timezone=Asia%2FVladivostok&forecast_days=7";

  const mrUrl = (s) =>
    "https://marine-api.open-meteo.com/v1/marine" +
    `?latitude=${s.lat}&longitude=${s.lon}` +
    "&hourly=wave_height,wave_direction,wave_period,sea_surface_temperature,ocean_current_velocity,ocean_current_direction,sea_level_height_msl" +
    "&timezone=Asia%2FVladivostok&forecast_days=3";

  const iceUrl = (s) =>
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${s.lat}&longitude=${s.lon}` +
    "&daily=temperature_2m_mean,snowfall_sum&past_days=92&forecast_days=1" +
    "&timezone=Asia%2FVladivostok";

  async function fetchJson(url, timeout = 15000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  /* ─────────────────────────── загрузка ─────────────────────────── */
  let loadSeq = 0;

  async function load() {
    const mySeq = ++loadSeq;
    state.loading = true;
    setBusy(true);
    const spot = state.spot;

    const results = await Promise.allSettled([
      fetchJson(fcUrl(spot)),
      spot.water === "sea" ? fetchJson(mrUrl(spot)) : Promise.resolve(null),
      spot.ice ? fetchJson(iceUrl(spot)) : Promise.resolve(null)
    ]);

    // Пока грузили — пользователь мог выбрать другую точку или нажать «Обновить».
    if (mySeq !== loadSeq) return;

    const [fcRes, mrRes, iceRes] = results;
    state.loading = false;
    setBusy(false);

    if (fcRes.status !== "fulfilled") {
      onLoadError(fcRes.reason);
      return;
    }

    state.fc = fcRes.value;
    state.mr = mrRes.status === "fulfilled" && mrRes.value ? mrRes.value : null;
    state.iceDaily = iceRes.status === "fulfilled" && iceRes.value ? iceRes.value : null;
    state.fetchedAt = Date.now();
    state.stale = false;
    saveCache();
    prepare();
    renderAll();
    markStale(false);
  }

  function onLoadError(err) {
    const why = err?.name === "AbortError"
      ? "сервер не ответил вовремя"
      : "проверьте подключение к интернету";
    if (state.fc) {
      state.stale = true;
      prepare();
      renderAll();
      markStale(true);
      showAlert("warn", "Не удалось обновить данные",
        `Показан прошлый прогноз от ${hm(state.fetchedAt)}. ${why}.`);
    } else {
      showAlert("danger", "Нет данных",
        `Не удалось загрузить прогноз: ${why}. Нажмите «Обновить» или проверьте сеть.`);
      $("#verdict").innerHTML = `<p class="muted">Прогноз пока не загружен.</p>`;
    }
    console.warn("HAB load error:", err);
  }

  /* ─────────────────────────── кэш ─────────────────────────── */
  function saveCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        spotId: state.spot.id,
        fetchedAt: state.fetchedAt,
        fc: state.fc,
        mr: state.mr,
        iceDaily: state.iceDaily
      }));
    } catch (e) { /* приватный режим или переполнение — не критично */ }
  }
  function readCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const c = JSON.parse(raw);
      return c && c.spotId && c.fc ? c : null;
    } catch (e) { return null; }
  }

  /* ─────────────────────────── подготовка ─────────────────────────── */
  function prepare() {
    const fc = state.fc;
    if (!fc || !fc.hourly) return;

    const h = fc.hourly;
    const times = h.time.map(apiTs);

    const marTimes = state.mr ? state.mr.hourly.time.map(apiTs) : [];
    const marMap = new Map(marTimes.map((t, i) => [t, i]));

    const sunByDay = {};
    (fc.daily?.time || []).forEach((d, i) => {
      sunByDay[d] = { rise: apiTs(fc.daily.sunrise?.[i]), set: apiTs(fc.daily.sunset?.[i]) };
    });

    state.windows = solunarWindows(times[0], times[times.length - 1]);

    // Температура воды сейчас — для сезонного подбора видов и льда
    let sstNow = null;
    if (state.mr) {
      const mi = nearestIdx(marTimes, Date.now());
      sstNow = numOrNull(state.mr.hourly.sea_surface_temperature?.[mi]);
    }

    state.ice = computeIce(state.spot, state.iceDaily?.daily, sstNow);

    const month = partsOf(Date.now()).m;
    state.active = activeSpecies(state.spot, month, sstNow);
    state.season = state.active.length
      ? clamp(0.45 + 0.55 * (state.active.reduce((a, s) => a + s.match, 0) / state.active.length), 0, 1)
      : 0.3;

    const isSea = state.spot.water === "sea";
    const marine = state.mr?.hourly;

    state.series = times.map((t, i) => {
      const mi = marMap.has(t) ? marMap.get(t) : nearestIdx(marTimes, t);
      const m = marine ? {
        wave: numOrNull(marine.wave_height?.[mi]),
        waveDir: numOrNull(marine.wave_direction?.[mi]),
        period: numOrNull(marine.wave_period?.[mi]),
        sst: numOrNull(marine.sea_surface_temperature?.[mi]),
        cur: numOrNull(marine.ocean_current_velocity?.[mi]),
        curDir: numOrNull(marine.ocean_current_direction?.[mi]),
        tide: numOrNull(marine.sea_level_height_msl?.[mi])
      } : null;

      if (m) {
        const prev = numOrNull(marine.sea_level_height_msl?.[mi - 1]);
        const next = numOrNull(marine.sea_level_height_msl?.[mi + 1]);
        m.tideDelta = prev != null && next != null ? (next - prev) / 2 : null;
      }

      const sun = sunByDay[dayKey(t)] || null;
      const dp6 = i >= 6 ? h.pressure_msl[i] - h.pressure_msl[i - 6] : null;

      const hour = {
        t,
        temp: h.temperature_2m[i],
        feels: h.apparent_temperature[i],
        press: h.pressure_msl[i],
        wind: h.wind_speed_10m[i],
        gust: h.wind_gusts_10m[i],
        dir: h.wind_direction_10m[i],
        cloud: h.cloud_cover[i],
        precip: h.precipitation[i],
        code: h.weather_code[i],
        hum: h.relative_humidity_2m[i],
        dp6,
        sun,
        sea: m,
        wave: m?.wave ?? null,
        sst: m?.sst ?? null,
        tide: m?.tide ?? null,
        tideDelta: m?.tideDelta ?? null,
        solunar: solunarAt(t, state.windows)
      };
      const scored = scoreHour(hour, state.season, isSea);
      hour.f = scored.f;
      hour.score = scored.value;
      hour.index = scored.index;
      return hour;
    });

    state.marineOk = !!state.mr;
  }

  /* ─────────────────────────── безопасность ─────────────────────────── */
  function checkSafety() {
    if (!state.series.length) return;
    const cur = nowHour();
    const wind = cur.wind ?? 0;
    const gust = cur.gust ?? 0;
    const wave = cur.wave ?? 0;
    const sea = state.spot.water === "sea";

    const iceCm = state.ice?.available ? state.ice.cm : null;
    if (iceCm != null && iceCm >= 1 && iceCm < 7) {
      showAlert("danger", "Тонкий лёд",
        `По расчёту около ${num(iceCm, 1)} см — человека не держит. Выход на лёд опасен для жизни.`,
        "https://25.mchs.gov.ru/");
      return;
    }
    if (iceCm != null && iceCm >= 7 && iceCm < 12) {
      showAlert("warn", "Лёд ненадёжный",
        `По расчёту около ${num(iceCm, 1)} см. Для одного человека МЧС считает минимумом 10 см, для группы — 15 см. ` +
        "Проверяйте лёд пешней и спрашивайте местных.",
        "https://25.mchs.gov.ru/");
      return;
    }

    if ((sea && wave >= 1.3) || wind >= 12 || gust >= 17) {
      showAlert("danger", "Опасные условия на воде",
        `${sea ? `волна ${num(wave, 1)} м, ` : ""}ветер ${num(wind, 0)} м/с, порывы до ${num(gust, 0)} м/с. ` +
        "Лучше перенести выход на воду и следить за предупреждениями МЧС.",
        "https://25.mchs.gov.ru/");
    } else if ((sea && wave >= 0.9) || wind >= 9 || gust >= 13) {
      showAlert("warn", "Свежий ветер",
        `${sea ? `волна ${num(wave, 1)} м, ` : ""}ветер ${num(wind, 0)} м/с, порывы до ${num(gust, 0)} м/с. ` +
        "На маломерном судне будьте осторожны, у берега выбирайте закрытые бухты.");
    }
  }

  /* ─────────────────────────── рендер ─────────────────────────── */
  function renderAll() {
    if (!state.fc) return;
    renderVerdict();
    renderMetrics();
    renderChart();
    renderHourly();
    renderDays();
    renderTide();
    renderSpecies();
    renderIce();
    renderCrowd();
    updateMapSelection();
    refreshPopup();
    renderFallbackMap();
    clearAlert();
    checkSafety();
    tickStatus();
  }

  function nowHour() {
    const now = Date.now();
    return state.series.find((x) => x.t <= now && now < x.t + 3600e3)
      || state.series.reduce((a, b) => (Math.abs(b.t - now) < Math.abs(a.t - now) ? b : a), state.series[0]);
  }

  function bestWindows(from, count = 3) {
    const end = from + 30 * 3600e3;
    const list = state.series.filter((x) => x.t >= from - 1800e3 && x.t <= end);
    const runs = [];
    let cur = null;
    for (const x of list) {
      if (x.index >= 55) {
        if (cur && x.t - cur.end <= 1.5 * 3600e3) {
          cur.end = x.t + 3600e3;
          cur.sum += x.index;
          cur.n++;
        } else {
          if (cur) runs.push(cur);
          cur = { start: x.t, end: x.t + 3600e3, sum: x.index, n: 1 };
        }
      } else if (cur) {
        runs.push(cur);
        cur = null;
      }
    }
    if (cur) runs.push(cur);
    return runs
      .map((r) => ({ ...r, avg: Math.round(r.sum / r.n) }))
      .sort((a, b) => b.avg - a.avg)
      .slice(0, count);
  }

  function renderVerdict() {
    const cur = nowHour();
    const rateInfo = rate(cur.index);
    const R = 70;
    const C = 2 * Math.PI * R;
    const best = bestWindows(Date.now());

    const winHtml = best.length
      ? best.slice(0, 2).map((w, i) =>
        `<div class="verdict-window">${i === 0 ? "Лучшее окно" : "Ещё окно"}: <b>${hm(w.start)}–${hm(w.end)}</b> · ${w.avg}/100</div>`
      ).join("")
      : `<div class="verdict-window">Явных окон активности нет — короткие выходы на рассвете и закате.</div>`;

    const isSea = state.spot.water === "sea";
    const factors = [
      ["Давление", cur.f.p],
      ["Ветер", cur.f.w],
      isSea ? ["Вода", cur.f.sea ?? 0] : ["Сезон", cur.f.s],
      ["Время", cur.f.t]
    ];
    const factorHtml = `<div class="factor-mini">${factors.map(([name, v]) => {
      const cls = v >= 0.7 ? "hi" : v >= 0.45 ? "mid" : "lo";
      return `<div><span>${name}</span><i class="${cls}" style="--v:${Math.round(v * 100)}%"></i></div>`;
    }).join("")}</div>`;

    $("#verdict").innerHTML = `
      <div class="gauge" style="--rate:${rateInfo.color}">
        <svg viewBox="0 0 168 168" aria-hidden="true">
          <circle class="ring-bg" cx="84" cy="84" r="${R}"></circle>
          <circle class="ring-val" cx="84" cy="84" r="${R}"
            stroke-dasharray="${C.toFixed(1)}"
            stroke-dashoffset="${(C * (1 - cur.index / 100)).toFixed(1)}"
            transform="rotate(-90 84 84)"></circle>
        </svg>
        <div class="gauge-center">
          <span class="gauge-num">${cur.index}</span>
          <span class="gauge-unit">ИНДЕКС КЛЁВА</span>
          <span class="gauge-rate">${rateInfo.label}</span>
        </div>
      </div>
      <div class="verdict-main">
        <p class="verdict-kicker">${state.spot.name}</p>
        <h2 class="verdict-title">${verdictTitle(cur.index)}</h2>
        <p class="verdict-sub">${buildSummary(cur)}</p>
        ${winHtml}
        ${factorHtml}
        ${verdictTip()}
      </div>`;
  }

  function verdictTitle(i) {
    if (i >= 78) return "Можно ехать — клёв отличный";
    if (i >= 62) return "Хороший день для рыбалки";
    if (i >= 45) return "Средние условия";
    if (i >= 30) return "Клёв слабый";
    return "Лучше переждать";
  }

  function verdictTip() {
    if (state.ice?.available && state.ice.cm >= 1 && state.ice.cm < 12) {
      return `<div class="verdict-tip ice"><b>Лёд:</b> по расчёту ${num(state.ice.cm, 1)} см — выходить рано. ` +
        `Ориентир МЧС: от 10 см для человека, от 15 см для группы.</div>`;
    }
    const top = state.active?.[0];
    if (!top) return "";
    return `<div class="verdict-tip"><b>${top.name}:</b> ${top.tip}</div>`;
  }

  function buildSummary(cur) {
    const parts = [];
    if (cur.dp6 != null) {
      const a = Math.abs(cur.dp6);
      parts.push(a <= 1.2 ? "давление стабильное" : cur.dp6 < 0 ? "давление падает" : "давление растёт");
    }
    parts.push(`ветер ${num(cur.wind, 0)} м/с`);
    if (state.spot.water === "sea" && cur.sst != null) parts.push(`вода ${num(cur.sst, 1)} °C`);
    return `Сейчас: ${parts.join(", ")}. ${limitingFactor(cur)}`;
  }

  function limitingFactor(cur) {
    const labels = {
      p: "скачки давления", w: "ветер", r: "осадки", c: "облачность",
      sea: "волна и течение", t: "время суток", s: "сезон"
    };
    const entries = Object.entries(cur.f).filter(([, v]) => v != null);
    entries.sort((a, b) => a[1] - b[1]);
    const [key, val] = entries[0];
    if (val < 0.55) return `Главное ограничение — ${labels[key]}.`;
    return "Условия ровные, без явных ограничений.";
  }

  function renderMetrics() {
    const cur = nowHour();
    const isSea = state.spot.water === "sea";
    const dp6 = cur.dp6;
    const dpMm = dp6 == null ? null : Math.abs(dp6) * MMHG;
    const arrow = dp6 == null ? "→" : dp6 > 1.2 ? "↑" : dp6 < -1.2 ? "↓" : "→";
    const trendCls = dp6 == null ? "flat" : dp6 > 1.2 ? "up" : dp6 < -1.2 ? "down" : "flat";
    const trendTxt = dp6 == null ? "нет данных" : `${arrow} ${num(dpMm, 1)} мм за 6 ч`;
    const moon = moonInfo(Date.now());
    const sun = cur.sun;
    const daylight = sun?.rise && sun?.set ? (sun.set - sun.rise) : null;

    const cards = [];

    cards.push(card("Давление",
      `${num(cur.press * MMHG, 0)}<small>мм рт. ст.</small>`,
      `<span class="${trendCls}">${trendTxt}</span> · ${num(cur.press, 0)} гПа`));

    cards.push(card("Ветер",
      `${num(cur.wind, 1)}<small>м/с</small>`,
      `<span class="wind-row"><span class="wind-arrow" style="transform:rotate(${(cur.dir ?? 0) + 180}deg)">↑</span>
        ${compass(cur.dir)} · порывы ${num(cur.gust, 0)} м/с</span>`));

    if (isSea) {
      const sstTxt = cur.sst != null ? `${num(cur.sst, 1)}<small>°C</small>` : `—`;
      let sub = "морская модель недоступна";
      if (cur.sea) {
        const bits = [];
        if (cur.wave != null) bits.push(`волна ${num(cur.wave, 1)} м`);
        if (cur.sea.period != null) bits.push(`период ${num(cur.sea.period, 0)} с`);
        if (cur.tideDelta != null) {
          const dirTxt = cur.tideDelta > 0.01 ? "прилив" : cur.tideDelta < -0.01 ? "отлив" : "стоячая вода";
          bits.push(`${dirTxt} ${num(Math.abs(cur.tideDelta), 2)} м/ч`);
        }
        sub = bits.join(" · ");
      }
      cards.push(card("Вода", sstTxt, sub));

      const tideTxt = cur.tide != null
        ? `${cur.tide > 0 ? "+" : ""}${num(cur.tide, 2)}<small>м</small>`
        : "—";
      const curMs = cur.sea?.cur != null ? cur.sea.cur / 3.6 : null;
      cards.push(card("Уровень и течение",
        tideTxt,
        `${curMs != null ? `течение ${num(curMs, 2)} м/с` : "течение н/д"}${cur.sea?.curDir != null ? ` · на ${compass(cur.sea.curDir)}` : ""}`));
    } else {
      cards.push(card("Осадки",
        `${num(cur.precip, 1)}<small>мм/ч</small>`,
        wx(cur.code)[1] + " " + wx(cur.code)[0]));
      cards.push(card("Влажность",
        `${num(cur.hum, 0)}<small>%</small>`,
        `ощущается как ${num(cur.feels, 0)} °C`));
    }

    cards.push(card("Луна",
      `${moon.emoji} ${Math.round(moon.illum * 100)}<small>%</small>`,
      `${moon.name} · в зените ${hm(midnight(Date.now()) + moon.transitHour * 3600e3)}`));

    cards.push(card("Солнце",
      sun?.rise ? `${hm(sun.rise)}<small>восход</small>` : "—",
      sun?.set ? `закат ${hm(sun.set)} · день ${daylight ? (Math.floor(daylight / 3600e3) + " ч " + Math.round((daylight % 3600e3) / 60000) + " мин") : "—"}` : ""));

    $("#metrics").innerHTML = cards.join("");
  }

  function card(label, value, sub) {
    return `<div class="metric">
      <div class="metric-label">${label}</div>
      <div class="metric-value">${value}</div>
      <div class="metric-sub">${sub}</div>
    </div>`;
  }

  function renderChart() {
    const box = $("#biteChart");
    if (!state.series.length) { box.innerHTML = `<p class="muted">Нет данных.</p>`; return; }

    const now = Date.now();
    const from = now - 3600e3;
    const to = now + state.range * 3600e3;
    const pts = state.series.filter((x) => x.t >= from && x.t <= to);
    if (pts.length < 2) { box.innerHTML = `<p class="muted">Нет данных для графика.</p>`; return; }

    const W = 1000, H = 260, L = 34, R = 14, T = 20, B = 30;
    const x = (t) => L + ((t - from) / (to - from)) * (W - L - R);
    const y = (v) => T + (1 - v / 100) * (H - T - B);

    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Индекс клёва по часам">
      <defs>
        <linearGradient id="biteFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#34d3c0" stop-opacity=".36"/>
          <stop offset="100%" stop-color="#34d3c0" stop-opacity="0"/>
        </linearGradient>
      </defs>`;

    for (const v of [0, 25, 50, 75, 100]) {
      s += `<line class="grid" x1="${L}" y1="${y(v)}" x2="${W - R}" y2="${y(v)}"/>`;
      s += `<text class="grid-label" x="${L - 8}" y="${y(v) + 3}" text-anchor="end">${v}</text>`;
    }
    s += `<rect x="${L}" y="${y(100)}" width="${W - L - R}" height="${y(50) - y(100)}" fill="rgba(52,211,192,.05)"/>`;

    for (let d = midnight(from); d <= to; d += 86400e3) {
      if (d < from + 1800e3 || d > to) continue;
      s += `<line class="day-sep" x1="${x(d)}" y1="${T}" x2="${x(d)}" y2="${H - B}"/>`;
      s += `<text class="day-label" x="${x(d) + 6}" y="${H - 8}">${wdShort(d)}, ${dayNum(d)} ${monthShort(d)}</text>`;
    }

    const suns = new Set();
    for (const p of pts) {
      if (p.sun?.rise) suns.add(p.sun.rise);
      if (p.sun?.set) suns.add(p.sun.set);
    }
    for (const ts of suns) {
      if (ts < from || ts > to) continue;
      s += `<line class="sunline" x1="${x(ts)}" y1="${T}" x2="${x(ts)}" y2="${H - B}"/>`;
    }

    const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.index).toFixed(1)}`).join(" ");
    const area = `${line} L${x(pts[pts.length - 1].t).toFixed(1)},${y(0)} L${x(pts[0].t).toFixed(1)},${y(0)} Z`;
    s += `<path class="area" d="${area}"/>`;
    s += `<path class="line" d="${line}"/>`;

    const cur = pts.find((p) => p.t >= now) || pts[0];
    s += `<line class="nowline" x1="${x(now)}" y1="${T}" x2="${x(now)}" y2="${H - B}"/>`;
    s += `<circle class="nowdot" cx="${x(cur.t)}" cy="${y(cur.index)}" r="5"/>`;

    for (const p of pts) {
      if (partsOf(p.t).h % 3 !== 0) continue;
      const title = `${hm(p.t)} · клёв ${p.index}/100 · ${num(p.press * MMHG, 0)} мм рт. ст. · ${compass(p.dir)} ${num(p.wind, 0)} м/с` +
        (p.sst != null ? ` · вода ${num(p.sst, 1)} °C` : "");
      s += `<circle class="hover-dot" cx="${x(p.t)}" cy="${y(p.index)}" r="9"><title>${title}</title></circle>`;
    }

    s += `</svg>`;
    box.innerHTML = s;
  }

  function renderHourly() {
    const now = Date.now();
    const list = state.series.filter((x) => x.t + 3600e3 > now).slice(0, 24);
    const isSea = state.spot.water === "sea";
    $("#thWave").textContent = isSea ? "Волна, м" : "Осадки, мм";

    $("#hourlyBody").innerHTML = list.map((h) => {
      const isNow = h.t <= now && now < h.t + 3600e3;
      const dp = h.dp6;
      const tcls = dp == null ? "dp-flat" : dp > 1.2 ? "dp-up" : dp < -1.2 ? "dp-down" : "dp-flat";
      const tarrow = dp == null ? "→" : dp > 1.2 ? "↑" : dp < -1.2 ? "↓" : "→";
      const wxInfo = wx(h.code);
      const last = isSea
        ? (h.wave != null ? `${num(h.wave, 1)}` : "—")
        : `${num(h.precip, 1)}`;
      return `<tr class="${isNow ? "is-now" : ""}">
        <td><span class="${isNow ? "t-now" : ""}">${hm(h.t)}</span></td>
        <td><span class="wx"><i aria-hidden="true">${wxInfo[1]}</i>${wxInfo[0]}</span></td>
        <td>${num(h.temp, 0)}°</td>
        <td>${num(h.press * MMHG, 0)} <span class="${tcls}">${tarrow}</span></td>
        <td>${num(h.wind, 0)} <span style="color:var(--dim)">${compass(h.dir)}</span></td>
        <td>${last}</td>
        <td>
          <span class="bar">
            <span class="bar-track"><span class="bar-fill ${barCls(h.index)}" style="width:${h.index}%"></span></span>
            <b>${h.index}</b>
          </span>
        </td>
      </tr>`;
    }).join("");
  }

  const barCls = (i) => (i >= 62 ? "good" : i >= 45 ? "mid" : "low");

  function renderDays() {
    const daily = state.fc?.daily;
    if (!daily) return;
    const today = dayKey(Date.now());

    $("#days").innerHTML = daily.time.map((ds, i) => {
      const dayTs = apiTs(ds + "T00:00");
      const dead = dayKey(dayTs);
      const isToday = dead === today;
      const hours = state.series.filter((x) => dayKey(x.t) === dead);
      const dayHours = hours.filter((x) => {
        const hh = partsOf(x.t).h;
        return hh >= 6 && hh <= 20;
      });
      const pool = dayHours.length ? dayHours : hours;
      const avg = pool.length ? Math.round(pool.reduce((a, x) => a + x.index, 0) / pool.length) : null;
      const best = hours.length ? hours.reduce((a, b) => (b.index > a.index ? b : a), hours[0]) : null;
      const wi = wx(daily.weather_code?.[i]);
      return `<article class="day ${isToday ? "today" : ""}">
        <div class="day-wd">${isToday ? "сегодня" : wdShort(dayTs)}</div>
        <div class="day-date">${dayNum(dayTs)} ${monthShort(dayTs)}</div>
        <div class="day-ico" aria-hidden="true">${wi[1]}</div>
        <div class="day-temp">${num(daily.temperature_2m_max?.[i], 0)}° <span>${num(daily.temperature_2m_min?.[i], 0)}°</span></div>
        <div class="day-bite">Клёв <b>${avg ?? "—"}</b></div>
        <div class="day-win">${best ? "лучше в " + hm(best.t) : "нет данных"}</div>
        <div class="day-wind">ветер до ${num(daily.wind_speed_10m_max?.[i], 0)} м/с</div>
      </article>`;
    }).join("");
  }

  function renderTide() {
    const box = $("#tide");
    if (state.spot.water !== "sea") {
      box.innerHTML = `<p class="muted">Для рек и озёр прилив не рассчитывается. После дождей следите за уровнем и прозрачностью воды — подъём воды обычно ухудшает клёв.</p>`;
      return;
    }
    if (!state.mr) {
      box.innerHTML = `<p class="muted">Морская модель недоступна. Волны, прилив и течение сейчас не показаны.</p>`;
      return;
    }

    const h = state.mr.hourly;
    const times = h.time.map(apiTs);
    const levels = h.sea_level_height_msl || [];
    const now = Date.now();
    const iNow = nearestIdx(times, now);
    const level = numOrNull(levels[iNow]);
    const prev = numOrNull(levels[iNow - 1]);
    const next = numOrNull(levels[iNow + 1]);
    const delta = prev != null && next != null ? (next - prev) / 2 : null;
    const dirTxt = delta == null ? "нет данных" : delta > 0.015 ? "Прилив" : delta < -0.015 ? "Отлив" : "Стоячая вода";

    // Ближайшие экстремумы: сглаживаем ряд, отбрасываем мелкую рябь модели
    const smooth = levels.map((_, i) => {
      const vals = [];
      for (let k = -2; k <= 2; k++) {
        const v = numOrNull(levels[i + k]);
        if (v != null) vals.push(v);
      }
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    });

    const findExtremes = (minRise, minGap) => {
      const out = [];
      const stop = Math.min(levels.length - 3, iNow + 30);
      for (let i = Math.max(2, iNow); i <= stop; i++) {
        const a = smooth[i - 1], b = smooth[i], c = smooth[i + 1];
        if (a == null || b == null || c == null) continue;
        const type = b >= a && b > c ? "high" : b <= a && b < c ? "low" : null;
        if (!type) continue;
        const last = out[out.length - 1];
        if (last && last.type === type) {
          if (type === "high" ? b > last.v : b < last.v) {
            last.t = times[i];
            last.v = b;
            last.raw = levels[i];
          }
          continue;
        }
        if (last && (i - last.i < minGap || Math.abs(b - last.v) < minRise)) continue;
        out.push({ t: times[i], v: b, raw: levels[i], type, i });
      }
      return out;
    };

    let ext = findExtremes(0.05, 4);
    if (!ext.length) ext = findExtremes(0.02, 2);

    const cur = numOrNull(h.ocean_current_velocity?.[iNow]);
    const curDir = numOrNull(h.ocean_current_direction?.[iNow]);

    // Спарклайн уровня
    let spark = "";
    const pts = times.map((t, i) => ({ t, v: numOrNull(levels[i]) }))
      .filter((p) => p.v != null && p.t >= now - 3 * 3600e3 && p.t <= now + 30 * 3600e3);
    if (pts.length > 2) {
      const W = 600, Hh = 92, P = 8;
      const lo = Math.min(...pts.map((p) => p.v));
      const hi = Math.max(...pts.map((p) => p.v));
      const span = Math.max(0.05, hi - lo);
      const x = (t) => P + ((t - pts[0].t) / (pts[pts.length - 1].t - pts[0].t)) * (W - 2 * P);
      const y = (v) => P + (1 - (v - lo) / span) * (Hh - 2 * P);
      const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
      const area = `${line} L${x(pts[pts.length - 1].t).toFixed(1)},${Hh - P} L${x(pts[0].t).toFixed(1)},${Hh - P} Z`;
      spark = `<div class="tide-spark"><svg viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Уровень воды на 30 часов">
        <defs><linearGradient id="tideFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#7cc4ff" stop-opacity=".3"/>
          <stop offset="100%" stop-color="#7cc4ff" stop-opacity="0"/>
        </linearGradient></defs>
        <path d="${area}" fill="url(#tideFill)"/>
        <path d="${line}" fill="none" stroke="#7cc4ff" stroke-width="1.8"/>
        <line x1="${x(now)}" y1="${P}" x2="${x(now)}" y2="${Hh - P}" stroke="rgba(255,255,255,.35)" stroke-dasharray="3 3"/>
      </svg></div>`;
    }

    const todayKey = dayKey(now);
    const extHtml = ext.slice(0, 4).map((e) => {
      const hgt = e.raw ?? e.v;
      const when = dayKey(e.t) === todayKey ? hm(e.t) : `${dayNum(e.t)} ${monthShort(e.t)}, ${hm(e.t)}`;
      return `<li>
        <span class="t-name">${e.type === "high" ? "Полная вода" : "Малая вода"}</span>
        <b>${when}</b>
        <span class="t-h">${hgt > 0 ? "+" : ""}${num(hgt, 2)} м</span>
      </li>`;
    }).join("");

    box.innerHTML = `
      <div class="tide-head">
        <div class="tide-state">${dirTxt}${delta != null ? `<small>${delta > 0 ? "+" : ""}${num(delta, 2)} м/ч</small>` : ""}</div>
        <div class="muted">уровень ${level != null ? (level > 0 ? "+" : "") + num(level, 2) + " м" : "—"}</div>
      </div>
      ${spark}
      <ul class="tide-list">${extHtml || `<li><span class="t-name">Экстремумы не найдены</span></li>`}</ul>
      <div class="current-line">
        Течение: <b>${cur != null ? num(cur / 3.6, 2) + " м/с" : "н/д"}</b>
        ${curDir != null ? ` · на ${compass(curDir)}` : ""}
        ${state.mr.hourly.wave_height ? ` · волна <b>${num(state.mr.hourly.wave_height[iNow] ?? 0, 1)} м</b>` : ""}
      </div>
      <p class="hint">Уровень — относительно среднего уровня моря, модельные данные. Для точного прогноза прилива сверяйтесь с таблицами порта.</p>`;
  }

  function renderIce() {
    const box = $("#ice");
    const spot = state.spot;
    const ice = state.ice;
    const cur = state.series.length ? nowHour() : null;
    const sst = cur?.sst ?? null;

    if (!spot.ice) {
      box.innerHTML = `
        <div class="ice-head">
          <div class="ice-num">—</div>
          <div><span class="pill water">Открытая вода</span>
            <div class="ice-range">открытое побережье</div>
          </div>
        </div>
        <p class="hint" style="margin-top:14px">На открытом побережье устойчивый припай обычно не образуется. Для льда выбирайте закрытые бухты, устья рек и озёра.</p>
        <ul class="ice-meta">
          <li><span>Температура воды</span><b>${sst != null ? num(sst, 1) + " °C" : "н/д"}</b></li>
          <li><span>Волна сейчас</span><b>${cur?.wave != null ? num(cur.wave, 1) + " м" : "н/д"}</b></li>
        </ul>`;
      return;
    }

    if (!ice || !ice.available) {
      const text = ice?.reason === "no-data"
        ? "Не удалось получить температуру за прошлые месяцы — расчёт льда недоступен."
        : "Для этой точки ледовая модель не настроена.";
      box.innerHTML = `<p class="muted">${text}</p>
        <p class="hint">Проверьте сеть и нажмите «Обновить». В любом случае ориентируйтесь на местных и МЧС.</p>`;
      return;
    }

    const st = ice.status;
    const width = clamp((ice.cm / 40) * 100, 2, 100);
    let startTxt = "—";
    if (ice.start) {
      const d = apiTs(ice.start + "T00:00");
      startTxt = `${dayNum(d)} ${monthShort(d)}`;
    }
    const openWater = ice.cm < 1;

    box.innerHTML = `
      <div class="ice-head">
        <div class="ice-num">${openWater ? "0" : num(ice.cm, 0)}<small>см</small></div>
        <div>
          <span class="pill ${st.cls}">${st.label}</span>
          <div class="ice-range">${openWater ? "ледостава по расчёту нет" : `вероятно ${ice.lo}–${ice.hi} см`}</div>
        </div>
      </div>
      <div class="ice-bar"><span style="width:${openWater ? 2 : width}%;background:${st.color}"></span></div>
      <ul class="ice-meta">
        <li><span>Ледостав</span><b>${startTxt}</b></li>
        <li><span>Сумма мороза</span><b>${num(ice.fdd, 0)} °C·дн</b></li>
        <li><span>Снег за 7 дней</span><b>${num(ice.snow7, 1)} см</b></li>
        <li><span>Состояние</span><b>${st.note}</b></li>
      </ul>
      <p class="hint">Оценка по температуре воздуха за 3 месяца, снегу и типу водоёма. Течение, родники и солёность не учтены — <b>не для проверки безопасности</b>.</p>`;
  }

  function renderCrowd() {
    const c = crowdInfo(state.spot, state.ice);
    $("#crowd").innerHTML = `
      <div class="crowd-head">
        <div class="crowd-level" style="color:${c.color}">${c.label}</div>
        <div class="crowd-pct">${c.score}/100</div>
      </div>
      <div class="crowd-bar"><span style="width:${c.score}%;background:${c.color}"></span></div>
      <div class="crowd-tags">${c.reasons.map((r) => `<span>${r}</span>`).join("") || "<span>будни, спокойно</span>"}</div>
      <p class="hint">Оценка по дню недели, времени, погоде, льду и популярности точки. Это не live-счётчик: живые отчёты — в
        <a href="https://t.me/ulov25r" target="_blank" rel="noopener">Telegram «Улов25»</a>.</p>`;
  }

  function renderSpecies() {
    const box = $("#species");
    const month = partsOf(Date.now()).m;
    const sst = state.series.length ? nowHour().sst : null;
    const list = activeSpecies(state.spot, month, sst);

    if (!list.length) {
      box.innerHTML = `<p class="muted">Для этой точки в текущем месяце выраженного сезона нет. Проверьте соседние точки или пресные водоёмы.</p>`;
      return;
    }

    box.innerHTML = list.slice(0, 6).map((sp) => {
      const status = sp.protected
        ? `<span class="sp-status prot">отпускать</span>`
        : sp.status === "on"
          ? `<span class="sp-status on">сейчас</span>`
          : `<span class="sp-status soon">на подходе</span>`;
      const temp = sp.temp && state.spot.water === "sea"
        ? `вода ${sp.temp[0]}…${sp.temp[1]} °C`
        : `месяцы ${monthsLabel(sp.months)}`;
      return `<article class="sp-card">
        <div class="sp-top"><b>${sp.name}</b>${status}</div>
        <div class="sp-meta">${temp}</div>
        <p>${sp.tip}</p>
      </article>`;
    }).join("") + `<p class="hint">Сезоны ориентировочные: сроки хода и запреты уточняйте в правилах рыболовства.</p>`;
  }

  function renderNearby() {
    const list = SPOTS
      .filter((s) => s.id !== state.spot.id)
      .map((s) => ({ s, d: distanceKm(state.spot, s) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 7);
    $("#nearby").innerHTML = `<span>Рядом:</span>` + list.map(({ s, d }) =>
      `<button type="button" class="chip" data-spot="${s.id}">${s.short}<small>${Math.round(d)} км</small></button>`
    ).join("");
  }

  /* ─────────────────────────── карта ─────────────────────────── */
  let map = null;
  const markers = new Map();

  let depthLayer = null;
  let depthPoints = [];          // { spot, marker }
  let depthShown = readDepthPref();
  let depthTimer = 0;

  // 2ГИС принимает точки в формате «долгота,широта», а маршрут — в виде
  // /directions/points/<откуда>|<куда>. Пустой «откуда» = определить на месте.
  function route2gis(s, from) {
    const to = `${s.lon},${s.lat}`;
    const points = from ? `${from}|${to}` : `|${to}`;
    return `https://2gis.ru/directions/points/${encodeURIComponent(points)}`;
  }

  function open2gisRoute(link) {
    const lon = Number(link.dataset.routeLon);
    const lat = Number(link.dataset.routeLat);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;

    const spot = { lon, lat };
    const destUrl = route2gis(spot);

    // Окно открываем сразу по клику: после асинхронной геолокации
    // браузер может заблокировать всплывающее окно.
    const win = window.open("about:blank", "_blank");
    if (!win) {
      window.location.href = destUrl;
      return;
    }
    try { win.opener = null; } catch (e) { /* не критично */ }

    const show = (text) => {
      try {
        win.document.title = "Маршрут в 2ГИС";
        win.document.body.innerHTML =
          `<p style="font:16px/1.5 system-ui,sans-serif;padding:28px;color:#123">${text}</p>`;
      } catch (e) { /* окно уже перешло на другой адрес */ }
    };
    const go = (url) => {
      try { win.location.replace(url); }
      catch (e) { try { win.location.href = url; } catch (e2) {} }
    };

    show("Строим маршрут в 2ГИС…");

    let done = false;
    let timer = 0;
    const finish = (url) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      go(url);
    };

    if (!navigator.geolocation) {
      finish(destUrl);
      return;
    }

    // Если геолокация недоступна или пользователь не разрешил — 2ГИС
    // откроется с точкой назначения и предложит выбрать «Откуда».
    timer = setTimeout(() => finish(destUrl), 8000);
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const from = `${pos.coords.longitude.toFixed(6)},${pos.coords.latitude.toFixed(6)}`;
          finish(route2gis(spot, from));
        },
        () => finish(destUrl),
        { enableHighAccuracy: false, timeout: 7000, maximumAge: 600000 }
      );
    } catch (e) {
      finish(destUrl);
    }
  }

  function popupHtml(s) {
    const isSel = s.id === state.spot.id && !!state.fc;
    const rows = [];
    if (s.depth) rows.push(["Глубина", `≈ ${depthRange(s)}`]);
    if (isSel) {
      const cur = nowHour();
      rows.push(["Клёв", `${cur.index}/100`]);
      rows.push(["Давление", `${num(cur.press * MMHG, 0)} мм`]);
      rows.push(["Ветер", `${num(cur.wind, 0)} м/с ${compass(cur.dir)}`]);
      if (s.water === "sea" && cur.sst != null) rows.push(["Вода", `${num(cur.sst, 1)} °C`]);
      if (s.water === "sea" && cur.wave != null) rows.push(["Волна", `${num(cur.wave, 1)} м`]);
      if (state.ice?.available) rows.push(["Лёд", state.ice.cm < 1 ? "открытая вода" : `≈ ${num(state.ice.cm, 0)} см`]);
      if (state.ice?.available) rows.push(["Людность", crowdInfo(s, state.ice).label]);
    } else {
      rows.push(["Тип", s.water === "sea" ? "море" : "пресная вода"]);
      rows.push(["Ледостав", s.ice ? "возможен" : "обычно нет"]);
    }
    return `<div class="map-pop">
      <b>${s.name}</b>
      <div class="pop-sub">${s.kind} · ${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}</div>
      ${rows.map(([k, v]) => `<div class="pop-row"><span>${k}</span><b>${v}</b></div>`).join("")}
      <div class="pop-actions">
        <button type="button" class="btn small" data-spot="${s.id}">${isSel ? "К прогнозу →" : "Открыть прогноз →"}</button>
        <a class="route-btn" href="${route2gis(s)}" data-route-lon="${s.lon}" data-route-lat="${s.lat}" target="_blank" rel="noopener" title="Маршрут от текущего местоположения в 2ГИС">Маршрут в 2ГИС ↗</a>
      </div>
    </div>`;
  }

  function buildDepthLabels() {
    depthLayer = L.layerGroup();
    depthPoints = [];
    for (const s of SPOTS) {
      if (!s.depth) continue;
      const marker = L.marker([s.lat, s.lon], {
        icon: L.divIcon({
          className: "depth-marker",
          html: `<span class="depth-badge" title="Глубина ориентировочно ${depthRange(s)} — не для навигации">≈${depthMid(s)} м</span>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0]
        }),
        pane: "depthLabels",
        interactive: false,
        keyboard: false
      });
      depthLayer.addLayer(marker);
      depthPoints.push({ spot: s, marker });
    }
  }

  function applyDepthVisibility() {
    if (!map || !depthLayer) return;
    if (depthShown) {
      if (!map.hasLayer(depthLayer)) map.addLayer(depthLayer);
      layoutDepthLabels();
    } else if (map.hasLayer(depthLayer)) {
      map.removeLayer(depthLayer);
    }
  }

  function scheduleDepthLayout() {
    if (!map || !depthShown) return;
    clearTimeout(depthTimer);
    depthTimer = setTimeout(layoutDepthLabels, 60);
  }

  // Подписи глубин не должны наезжать друг на друга: оставляем выбранную точку,
  // затем более популярные и близкие к центру экрана. Остальные скрываем.
  function layoutDepthLabels() {
    if (!map || !depthShown || !depthLayer) return;
    const bounds = map.getBounds();
    const mapSize = map.getSize();
    const center = map.latLngToContainerPoint(map.getCenter());
    const selected = state.spot.id;
    const items = [];

    for (const { spot, marker } of depthPoints) {
      const el = marker.getElement();
      if (!el) continue;
      const badge = el.querySelector(".depth-badge");
      if (!badge) continue;
      if (!bounds.contains([spot.lat, spot.lon])) {
        el.style.display = "none";
        continue;
      }
      const p = map.latLngToContainerPoint([spot.lat, spot.lon]);
      const text = `≈${depthMid(spot)} м`;
      const w = badge.offsetWidth || (text.length * 6.4 + 14);
      const h = badge.offsetHeight || 20;
      const rect = {
        x1: p.x - w / 2 - 2,
        x2: p.x + w / 2 + 2,
        y1: p.y - 11 - h - 2,
        y2: p.y - 11 + 2
      };
      // Не показываем обрезанные у края подписи.
      if (rect.x1 < 0 || rect.x2 > mapSize.x || rect.y1 < 0) {
        el.style.display = "none";
        continue;
      }
      const prio = spot.id === selected
        ? 1e9
        : (spot.crowd || 1) * 10000 - Math.hypot(p.x - center.x, p.y - center.y);
      el.classList.toggle("is-selected", spot.id === selected);
      items.push({ spot, marker, el, rect, prio });
    }

    items.sort((a, b) => b.prio - a.prio);
    const kept = [];
    for (const item of items) {
      const overlap = kept.some((k) => !(
        item.rect.x2 < k.rect.x1 || item.rect.x1 > k.rect.x2 ||
        item.rect.y2 < k.rect.y1 || item.rect.y1 > k.rect.y2
      ));
      item.el.style.display = overlap ? "none" : "";
      if (!overlap) kept.push(item);
    }
  }

  function initMap() {
    const el = $("#map");
    if (!window.L) {
      el.classList.remove("leaflet-map");
      el.classList.add("map-frame");
      el.innerHTML = `<iframe id="mapFrame" title="Карта точки ловли" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>
        <p class="hint">Интерактивная карта не загрузилась (нет Leaflet). Точки можно выбирать в списке сверху.</p>`;
      renderFallbackMap();
      return;
    }

    map = L.map(el, { zoomControl: true, scrollWheelZoom: true, wheelDebounceTime: 40 }).setView([44.1, 133.3], 6);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 18,
      maxNativeZoom: 16,
      attribution: 'Карта &copy; <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>, DeLorme, NAVTEQ'
    }).addTo(map);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 18,
      maxNativeZoom: 16,
      pane: "overlayPane",
      attribution: ""
    }).addTo(map);

    map.createPane("depthLabels");
    const depthPane = map.getPane("depthLabels");
    depthPane.style.zIndex = 430;
    depthPane.style.pointerEvents = "none";
    buildDepthLabels();
    applyDepthVisibility();
    map.on("zoomend moveend resize", scheduleDepthLayout);

    // На мелком масштабе метки мельче, иначе плотные районы Владивостока сливаются.
    const markerRadius = (s, z) => {
      const base = 6 + (s.crowd || 1);
      const k = z >= 11 ? 1 : z <= 9 ? 0.6 : 0.8;
      return base * k;
    };

    for (const s of SPOTS) {
      const color = s.water === "sea" ? "#62b2ff" : "#8fe08a";
      const marker = L.circleMarker([s.lat, s.lon], {
        radius: markerRadius(s, map.getZoom()),
        color, weight: 2, opacity: 0.95,
        fillColor: color, fillOpacity: 0.5
      }).addTo(map);
      marker.bindTooltip(`${s.short} · ${s.kind}${s.depth ? ` · ≈${depthRange(s)}` : ""}`, { direction: "top", offset: [0, -6], opacity: 0.95 });
      marker.bindPopup(popupHtml(s), { maxWidth: 280, className: "hab-popup" });
      marker.on("click", () => selectSpot(s, { scroll: false }));
      markers.set(s.id, marker);
    }

    map.on("zoomend", () => {
      const z = map.getZoom();
      for (const s of SPOTS) markers.get(s.id)?.setRadius(markerRadius(s, z));
    });

    // На широком экране — привычный центр Приморья; на телефоне — юг края,
    // где больше всего точек; на планшете — вписать все точки.
    const startSize = map.getSize();
    if (startSize.x >= 900) {
      map.setView([43.92, 133.65], 7);
    } else if (startSize.x < 560) {
      // На телефоне — Владивосток, Русский остров и Суйфун: там плотность точек выше всего.
      map.setView([43.25, 131.95], 9);
    } else {
      map.fitBounds(L.latLngBounds(SPOTS.map((s) => [s.lat, s.lon])), { padding: [10, 10], maxZoom: 8 });
    }
    updateMapSelection();

    el.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-spot]");
      if (!btn) return;
      e.preventDefault();
      const s = SPOTS.find((x) => x.id === btn.dataset.spot);
      if (s) selectSpot(s, { scroll: true });
      map.closePopup();
    });
  }

  function updateMapSelection() {
    if (!map) return;
    for (const [id, marker] of markers) {
      const s = SPOTS.find((x) => x.id === id);
      if (!s) continue;
      const on = id === state.spot.id;
      const base = s.water === "sea" ? "#62b2ff" : "#8fe08a";
      marker.setStyle({
        radius: 6 + (s.crowd || 1) + (on ? 3 : 0),
        weight: on ? 3 : 2,
        color: on ? "#ffffff" : base,
        fillColor: base,
        fillOpacity: on ? 0.8 : 0.5
      });
      if (on) marker.bringToFront();
      const dp = depthPoints.find((d) => d.spot.id === id);
      if (dp) dp.marker.setZIndexOffset(on ? 1000 : 0);
    }
    scheduleDepthLayout();
  }

  function refreshPopup() {
    if (!map) return;
    const m = markers.get(state.spot.id);
    if (!m) return;
    m.setPopupContent(popupHtml(state.spot));
  }

  function renderFallbackMap() {
    const frame = $("#mapFrame");
    if (!frame) return;
    const { lat, lon } = state.spot;
    const dx = 0.09, dy = 0.05;
    const bbox = [lon - dx, lat - dy, lon + dx, lat + dy].map((v) => v.toFixed(4)).join("%2C");
    frame.src = `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat}%2C${lon}`;
  }

  /* ─────────────────────────── отчёты ─────────────────────────── */
  let reports = [];
  let reportFilter = "spot";

  const REPORT_SOURCES = [
    { name: "Telegram «Улов25»", desc: "живые фото и отчёты сообщества", url: "https://t.me/s/ulov25r" },
    { name: "Русфишинг · Приморье", desc: "отчёты, снасти, вопросы", url: "https://www.rusfishing.ru/forum/forums/primorskii-krai.292/" },
    { name: "Руссрыбалка · Приморье", desc: "вести и отчёты с водоёмов", url: "https://russrybalka.ru/forum/forum119/" },
    { name: "Fishing-VL", desc: "места, рыба, сезоны", url: "https://fishing-vl.ru/" },
    { name: "Рыбаки Приморья", desc: "фото- и видеоотчёты", url: "https://www.vladivostok125.ru/" },
    { name: "Rybolovu", desc: "форум и барахолка", url: "https://rybolovu.com/vladivostok" }
  ];

  function loadReports() {
    try {
      const raw = JSON.parse(localStorage.getItem(REPORTS_KEY) || "[]");
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((r) => r && r.id && r.spotId && r.fish)
        .map((r) => ({
          id: String(r.id),
          spotId: String(r.spotId),
          date: String(r.date || ""),
          fish: String(r.fish).slice(0, 60),
          bait: String(r.bait || "").slice(0, 80),
          note: String(r.note || "").slice(0, 280),
          createdAt: Number(r.createdAt) || 0
        }))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 300);
    } catch (e) {
      return [];
    }
  }

  function persistReports() {
    try {
      localStorage.setItem(REPORTS_KEY, JSON.stringify(reports.slice(0, 300)));
    } catch (e) { /* нет места или приватный режим — не критично */ }
  }

  function todayISO() {
    const p = partsOf(Date.now());
    return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
  }

  function reportDateLabel(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return "—";
    const ts = apiTs(s + "T00:00");
    const y = partsOf(ts).y;
    return `${dayNum(ts)} ${monthShort(ts)}${y !== partsOf(Date.now()).y ? " " + y : ""}`;
  }

  function reportSpotName(id) {
    return SPOTS.find((s) => s.id === id)?.name || "точка";
  }

  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }

  function renderReports() {
    const box = $("#reportList");
    if (!box) return;
    const list = reports.filter((r) => reportFilter === "all" || r.spotId === state.spot.id);
    $("#reportCount").textContent = list.length
      ? `${list.length} ${plural(list.length, "отчёт", "отчёта", "отчётов")}`
      : "";

    if (!list.length) {
      const where = reportFilter === "spot" ? " по этой точке" : "";
      box.innerHTML = `<div class="report-empty">Пока нет отчётов${where}. ` +
        `Добавьте первый — укажите рыбу, приманку и пару слов о клёве.</div>`;
      return;
    }

    box.innerHTML = list.map((r) => `
      <article class="report-card">
        <button type="button" class="rc-del" data-report-del="${esc(r.id)}" title="Удалить отчёт" aria-label="Удалить отчёт">✕</button>
        <div class="rc-top">
          <b>${esc(r.fish)}</b>
          <time datetime="${esc(r.date)}">${reportDateLabel(r.date)}</time>
        </div>
        <div class="rc-meta">
          <span>${esc(reportSpotName(r.spotId))}</span>
          ${r.bait ? `<span>на ${esc(r.bait)}</span>` : ""}
        </div>
        ${r.note ? `<p>${esc(r.note)}</p>` : ""}
      </article>`).join("");
  }

  function renderReportLinks() {
    const box = $("#reportLinks");
    if (!box) return;
    const s = state.spot;
    $("#reportSpotName").textContent = s.name;

    const q = encodeURIComponent(s.short);
    const qq = encodeURIComponent(s.short + " Приморье");
    const perSpot = [
      {
        name: "Telegram · поиск по каналу",
        desc: `свежие отчёты рядом с «${s.short}»`,
        url: `https://t.me/s/ulov25r?q=${q}`
      },
      {
        name: "Русфишинг · поиск",
        desc: `что писали про «${s.short}»`,
        url: `https://www.rusfishing.ru/forum/search/?q=${q}`
      },
      {
        name: "YouTube · видеоотчёты",
        desc: `рыбалка: ${s.short}`,
        url: `https://www.youtube.com/results?search_query=${encodeURIComponent("рыбалка " + s.short)}`
      },
      {
        name: "Дзен · статьи и отчёты",
        desc: `рыбалка: ${s.short}`,
        url: `https://dzen.ru/search?query=${encodeURIComponent("рыбалка " + s.short)}`
      }
    ];

    const all = [...perSpot, ...REPORT_SOURCES];
    box.innerHTML = all.map((it) => `
      <a class="source-card" href="${it.url}" target="_blank" rel="noopener">
        <b>${esc(it.name)}</b>
        <span>${esc(it.desc)}</span>
        <i>открыть →</i>
      </a>`).join("");
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) { /* попробуем старый способ */ }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  function reportStatus(text, ok = true) {
    const el = $("#rfStatus");
    if (!el) return;
    el.textContent = text;
    el.style.color = ok ? "var(--good)" : "var(--bad)";
    clearTimeout(reportStatus.timer);
    reportStatus.timer = setTimeout(() => { el.textContent = ""; }, 3500);
  }

  function fillReportSpots() {
    const groups = {};
    for (const s of SPOTS) (groups[s.group] ||= []).push(s);
    $("#rfSpot").innerHTML = Object.entries(groups).map(([g, items]) =>
      `<optgroup label="${esc(g)}">${items.map((s) =>
        `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</optgroup>`
    ).join("");
  }

  function syncReportSpot() {
    const sel = $("#rfSpot");
    if (sel) sel.value = state.spot.id;
    renderReports();
    renderReportLinks();
  }

  function bindReports() {
    fillReportSpots();
    reports = loadReports();
    $("#rfSpot").value = state.spot.id;
    $("#rfDate").value = todayISO();

    $("#reportTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-rtab]");
      if (!btn) return;
      $$("#reportTabs button").forEach((b) => b.classList.toggle("on", b === btn));
      const feed = btn.dataset.rtab === "feed";
      $("#reportFeed").hidden = !feed;
      $("#reportSources").hidden = feed;
      if (!feed) renderReportLinks();
    });

    $("#reportFilter").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-rfilter]");
      if (!btn) return;
      reportFilter = btn.dataset.rfilter;
      $$("#reportFilter button").forEach((b) => b.classList.toggle("on", b === btn));
      renderReports();
    });

    $("#reportForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const fish = $("#rfFish").value.trim();
      if (!fish) {
        reportStatus("Укажите рыбу", false);
        $("#rfFish").focus();
        return;
      }
      const spotId = $("#rfSpot").value;
      const rec = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        spotId,
        date: $("#rfDate").value || todayISO(),
        fish: fish.slice(0, 60),
        bait: $("#rfBait").value.trim().slice(0, 80),
        note: $("#rfNote").value.trim().slice(0, 280),
        createdAt: Date.now()
      };
      reports.unshift(rec);
      reports = reports.slice(0, 300);
      persistReports();
      $("#rfFish").value = "";
      $("#rfBait").value = "";
      $("#rfNote").value = "";
      $("#rfDate").value = todayISO();
      reportFilter = spotId === state.spot.id ? "spot" : "all";
      $$("#reportFilter button").forEach((b) => b.classList.toggle("on", b.dataset.rfilter === reportFilter));
      renderReports();
      reportStatus("Отчёт сохранён");
    });

    $("#reportList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-report-del]");
      if (!btn) return;
      if (!confirm("Удалить этот отчёт?")) return;
      reports = reports.filter((r) => r.id !== btn.dataset.reportDel);
      persistReports();
      renderReports();
      reportStatus("Отчёт удалён");
    });

    $("#reportShare").addEventListener("click", async () => {
      const fish = $("#rfFish").value.trim();
      const spotId = $("#rfSpot").value;
      const date = $("#rfDate").value || todayISO();
      const lines = [
        "Отчёт о рыбалке",
        reportSpotName(spotId),
        reportDateLabel(date),
        `Рыба: ${fish || "—"}`,
        $("#rfBait").value.trim() ? `На что: ${$("#rfBait").value.trim()}` : "",
        $("#rfNote").value.trim()
      ].filter(Boolean);
      const ok = await copyText(lines.join("\n"));
      reportStatus(ok ? "Шаблон скопирован" : "Не удалось скопировать", ok);
    });
  }

  /* ─────────────────────────── интерфейс ─────────────────────────── */
  function showAlert(type, title, text, link) {
    $("#alertSlot").innerHTML = `<div class="alert ${type}">
      <div><b>${title}.</b> ${text}${link ? ` <a href="${link}" target="_blank" rel="noopener">Подробнее</a>` : ""}</div>
    </div>`;
  }
  function clearAlert() { $("#alertSlot").innerHTML = ""; }

  function setBusy(busy) {
    const btn = $("#refreshBtn");
    btn.classList.toggle("is-loading", busy);
    btn.disabled = busy;
    $("#live").classList.toggle("is-stale", busy || state.stale);
    document.body.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function markStale(stale) {
    state.stale = stale;
    const live = $("#live");
    live.classList.toggle("is-stale", stale);
    live.querySelector("span").textContent = stale ? "КЭШ" : "LIVE";
    live.title = stale ? "Показаны сохранённые данные" : "Данные обновляются автоматически";
  }

  function tickClock() {
    const now = Date.now();
    $("#clock").textContent = hmSec(now);
    $("#dateLabel").textContent = fullDate(now);
  }

  function tickStatus() {
    const el = $("#updated");
    if (!state.fetchedAt) { el.textContent = "Загрузка данных…"; return; }
    const ageSec = Math.max(0, Math.round((Date.now() - state.fetchedAt) / 1000));
    const nextSec = Math.max(0, Math.round((REFRESH_MS - (Date.now() - state.fetchedAt)) / 1000));
    const age = ageSec < 60 ? `${ageSec} с` : `${Math.floor(ageSec / 60)} мин`;
    const next = `${Math.floor(nextSec / 60)}:${pad2(nextSec % 60)}`;
    el.innerHTML = `<span class="dot-live"></span>Обновлено ${age} назад · авто через ${next}`;
  }

  function updateSpotMeta() {
    const s = state.spot;
    const badge = s.water === "sea"
      ? `<span class="badge sea">Море · ${s.kind}</span>`
      : `<span class="badge fresh">Пресная вода · ${s.kind}</span>`;
    const depth = s.depth
      ? `<span class="badge depth" title="Ориентировочная глубина, не для навигации">Глубина ≈ ${depthRange(s)}</span>`
      : "";
    $("#spotInfo").innerHTML =
      `${badge}${depth}<span class="coords">${s.lat.toFixed(3)}° N, ${s.lon.toFixed(3)}° E</span>` +
      `<span class="note">${s.note}</span>` +
      `<a class="route-btn" href="${route2gis(s)}" data-route-lon="${s.lon}" data-route-lat="${s.lat}" target="_blank" rel="noopener" title="Маршрут от текущего местоположения в 2ГИС">Маршрут в 2ГИС ↗</a>`;
  }

  function fillSpots() {
    const groups = {};
    for (const s of SPOTS) (groups[s.group] ||= []).push(s);
    $("#spot").innerHTML = Object.entries(groups).map(([g, items]) =>
      `<optgroup label="${g}">${items.map((s) => `<option value="${s.id}">${s.name}</option>`).join("")}</optgroup>`
    ).join("");
  }

  function renderLinks() {
    $("#links").innerHTML = LINK_GROUPS.map((g) => `
      <div class="link-group">
        <h3>${g.title}</h3>
        <ul>${g.items.map((it) => `<li><a href="${it.url}" target="_blank" rel="noopener">
          ${it.name}<small>${it.desc}</small>
        </a></li>`).join("")}</ul>
      </div>`).join("");
  }

  function renderLoading() {
    $("#verdict").innerHTML = `<p class="muted">Загружаю свежий прогноз…</p>`;
    $("#metrics").innerHTML = "";
    $("#biteChart").innerHTML = `<p class="muted">Строю график…</p>`;
    $("#hourlyBody").innerHTML = "";
    $("#days").innerHTML = "";
    $("#tide").innerHTML = `<p class="muted">Загрузка…</p>`;
    $("#species").innerHTML = `<p class="muted">Загрузка…</p>`;
    $("#ice").innerHTML = `<p class="muted">Считаю лёд…</p>`;
    $("#crowd").innerHTML = `<p class="muted">Оцениваю людность…</p>`;
  }

  function scrollToHero() {
    document.querySelector(".hero")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function selectSpot(spot, { scroll = false } = {}) {
    if (!spot) return;
    const changed = spot.id !== state.spot.id;
    state.spot = spot;
    try { localStorage.setItem(SPOT_KEY, spot.id); } catch (err) {}
    $("#spot").value = spot.id;
    updateSpotMeta();
    renderNearby();
    updateMapSelection();
    renderFallbackMap();
    syncReportSpot();

    if (!changed) {
      if (map) {
        const m = markers.get(spot.id);
        if (m) m.openPopup();
      }
      if (scroll) scrollToHero();
      return;
    }

    if (map) map.panTo([spot.lat, spot.lon], { animate: true, duration: 0.6 });

    state.fc = null;
    state.mr = null;
    state.iceDaily = null;
    state.ice = null;
    state.fetchedAt = 0;
    state.series = [];
    clearAlert();
    renderLoading();
    markStale(false);
    tickStatus();
    load();
    if (scroll) scrollToHero();
  }

  /* ─────────────────────────── события ─────────────────────────── */
  function bind() {
    $("#refreshBtn").addEventListener("click", () => load());

    $("#depthToggle")?.addEventListener("click", () => {
      depthShown = !depthShown;
      saveDepthPref(depthShown);
      const btn = $("#depthToggle");
      btn.classList.toggle("on", depthShown);
      btn.setAttribute("aria-pressed", String(depthShown));
      applyDepthVisibility();
    });

    // capture: попап Leaflet останавливает всплытие кликов, поэтому ловим раньше.
    document.addEventListener("click", (e) => {
      const link = e.target.closest("a.route-btn");
      if (!link) return;
      // Средний клик и Ctrl/Cmd-клик оставляем браузеру: откроется ссылка без геолокации.
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      open2gisRoute(link);
    }, true);

    $("#spot").addEventListener("change", (e) => {
      const spot = SPOTS.find((s) => s.id === e.target.value);
      if (spot) selectSpot(spot, { scroll: false });
    });

    $("#nearby").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-spot]");
      if (!btn) return;
      const s = SPOTS.find((x) => x.id === btn.dataset.spot);
      if (s) selectSpot(s, { scroll: true });
    });

    $("#chartRange").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-range]");
      if (!btn) return;
      state.range = +btn.dataset.range;
      $$("#chartRange button").forEach((b) => b.classList.toggle("on", b === btn));
      renderChart();
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.fetchedAt && Date.now() - state.fetchedAt > REFRESH_MS) load();
    });
  }

  /* ─────────────────────────── старт ─────────────────────────── */
  function init() {
    fillSpots();
    renderLinks();
    bind();

    const depthBtn = $("#depthToggle");
    if (depthBtn) {
      depthBtn.classList.toggle("on", depthShown);
      depthBtn.setAttribute("aria-pressed", String(depthShown));
    }

    initMap();

    let saved = null;
    try { saved = localStorage.getItem(SPOT_KEY); } catch (e) {}
    if (saved) {
      const s = SPOTS.find((x) => x.id === saved);
      if (s) state.spot = s;
    }
    $("#spot").value = state.spot.id;
    updateSpotMeta();
    renderNearby();
    updateMapSelection();
    bindReports();
    syncReportSpot();

    tickClock();
    setInterval(tickClock, 1000);
    setInterval(tickStatus, 1000);
    setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);

    const cached = readCache();
    if (cached && cached.spotId === state.spot.id) {
      state.fc = cached.fc;
      state.mr = cached.mr;
      state.iceDaily = cached.iceDaily || null;
      state.fetchedAt = cached.fetchedAt;
      prepare();
      renderAll();
      markStale(true);
    } else {
      renderLoading();
    }

    load();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
