import { useState, useEffect, useRef, useCallback, useMemo, useId } from "react";
import { supabase } from "./supabase";

// ─── War Map ──────────────────────────────────────────────────────────────────
// The yearly planning spreadsheet, rebuilt as an app.
//   Year:  main mission + side missions, then a wall planner: each quarter's
//          goals beside its three months, one square per day, coloured by the
//          day's rating.
//   Month: a calendar with weekly goals, today's task count, a Big Picture
//          week view with lanes, and a planner drawer for any day or week.
//   Setup: routine, scoreboard numbers, ratings, areas, lanes, rules, data.
// The daily routine is seeded as tasks on each day. A day is won when it is
// claimed; unrated past days count as lost and break the green chain.
// Everything lives in localStorage under "yz-wm-*" and syncs through yz_data.

// ─── Storage keys ─────────────────────────────────────────────────────────────
const P        = "yz-wm-";
const K_CONFIG = P + "config";
const K_GOALS  = P + "goals";
const K_WEEKS  = P + "weeks";
const K_MONTHS = P + "months";
const daysKey  = (ym) => `${P}days-${ym}`;
// UI-only preferences, deliberately outside the synced yz- namespace
const VIEW_KEY = "wm-view";
const TAB_KEY  = "wm-month-tab";

// ─── Look ─────────────────────────────────────────────────────────────────────
const C = {
  ink: "#0B0B10", ink2: "#34373F", muted: "#5A5F69", faint: "#8A9099",
  line: "#E6E8EB", line2: "#D5D8DD", wash: "#F1F2F4", wash2: "#F7F8F9",
  green: "#00A862", greenText: "#00703F", mist: "#EAFAF2", mistLine: "#B7E6CD",
  danger: "#B4321A", white: "#FFFFFF",
};
const DISPLAY = "'Space Grotesk', Inter, system-ui, sans-serif";
const BODY    = "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif";

const RATINGS = [
  { id: "won",  name: "Won the day",           short: "Won",       bg: C.green,   fg: C.ink },
  { id: "ok",   name: "Showed up, not enough", short: "Showed up", bg: "#E9AE2C", fg: C.ink },
  { id: "lost", name: "Lost the day",          short: "Lost",      bg: "#CC4125", fg: C.white },
  { id: "rest", name: "Rest / off",            short: "Rest",      bg: "#8C82D2", fg: C.ink },
  { id: "away", name: "Away / travel",         short: "Away",      bg: "#5FA2DE", fg: C.ink },
];
const RATING      = Object.fromEntries(RATINGS.map(r => [r.id, r]));
const UNRATED_BG  = "#DADDE2";
const AUTO_LOST   = "repeating-linear-gradient(135deg, #CC4125 0 3px, #F2C9BF 3px 6px)";
const isOff       = (r) => r === "rest" || r === "away";

// Generic defaults, used only until Setup or the Goals tab defines areas
const DEFAULT_AREAS = [
  { id: "business", tag: "BIZ",  name: "Business", target: "Leave corporate · £15k/month" },
  { id: "fatLoss",  tag: "FAT",  name: "Fat Loss", target: "102 kg → 85 kg" },
  { id: "savings",  tag: "SAV",  name: "Savings",  target: "£15k → £100k" },
  { id: "social",   tag: "@X",   name: "Grow @X",  target: "0 → 5,000 followers" },
  { id: "life",     tag: "LIFE", name: "Life",     target: "" },
];
const AREA_TAGS = { business: "BIZ", fatLoss: "FAT", savings: "SAV", social: "@X", growX: "@X", life: "LIFE" };
const sameArea  = (a, b) => a === b || ((a === "social" || a === "growX") && (b === "social" || b === "growX"));

const DEFAULT_CONFIG = {
  mission: "",
  rules: [],
  quarterNotes: {},
  routine: [],
  ratingLabels: {},
  metrics: [
    { id: "m-hours",    label: "Hours worked",  unit: "h",  agg: "sum",  target: 20,   dir: "up" },
    { id: "m-outreach", label: "Outreach sent", unit: "",   agg: "sum",  target: 500,  dir: "up" },
    { id: "m-weight",   label: "Weight",        unit: "kg", agg: "last", target: null, dir: "down" },
  ],
};
const EMPTY_DAY   = { tasks: [], routine: {}, rating: null, metrics: {}, note: "" };
const EMPTY_WEEK  = { targets: [], review: {}, ai: null };
const EMPTY_MONTH = { objectives: [], notes: "" };

const AI_SYSTEM = `You review one week of a solo founder's planning log (their "War Map"). They want an advisor, not a cheerleader. Compare what they planned with what they did, and both with their quarterly goals.

Reply in plain text: at most 6 short lines, each starting with "- ". No preamble, no praise, no sign-off. Cover:
- the biggest gap between plan and output, with numbers
- activity that feels productive but does not move a quarterly goal (courses, research, tooling, planning), if any
- any task pushed to a later day repeatedly: say do it, shrink it, or drop it
- the single most important target for next week, as a measurable number
Only cite facts present in the data. If the week has too little data to judge, say exactly what was not logged.`;

// ─── Dates (local YYYY-MM-DD keys; never toISOString, which shifts days) ──────
const pad        = (n) => String(n).padStart(2, "0");
const toKey      = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey    = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const todayKey   = () => toKey(new Date());
const addDays    = (s, n) => { const d = fromKey(s); d.setDate(d.getDate() + n); return toKey(d); };
const weekdayIx  = (s) => (fromKey(s).getDay() + 6) % 7; // Monday = 0
const mondayOf   = (s) => addDays(s, -weekdayIx(s));
const monthOf    = (s) => s.slice(0, 7);
const quarterOf  = (s) => Math.floor((Number(s.slice(5, 7)) - 1) / 3) + 1;
const daysInMonth  = (y, m0) => new Date(y, m0 + 1, 0).getDate();
const quarterRange = (y, q) => [`${y}-${pad(q * 3 - 2)}-01`, toKey(new Date(y, q * 3, 0))];
const daysBetween  = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 86400000);
const dayOfYear    = (s) => daysBetween(`${s.slice(0, 4)}-01-01`, s) + 1;
const daysInYear   = (y) => daysBetween(`${y}-01-01`, `${y + 1}-01-01`);
const isoWeek = (s) => {
  const d = fromKey(s);
  const u = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  u.setUTCDate(u.getUTCDate() + 4 - (u.getUTCDay() || 7));
  return Math.ceil(((u - Date.UTC(u.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
};
const MONTHS   = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MON3     = MONTHS.map(m => m.slice(0, 3));
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const longDate  = (s) => `${WEEKDAYS[weekdayIx(s)]} ${fromKey(s).getDate()} ${MONTHS[fromKey(s).getMonth()]}`;
const shortDate = (s) => `${fromKey(s).getDate()} ${MON3[fromKey(s).getMonth()]}`;

// ─── Small helpers ────────────────────────────────────────────────────────────
const uid     = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num     = (v) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v));
const fmt     = (v) => (v == null ? "—" : (Math.round(v * 10) / 10).toLocaleString("en-GB"));
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const isLive  = (t) => !t.movedTo && !t.dropped;
const slug    = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "lane";
const title1  = (s) => s.toLowerCase().replace(/^./, c => c.toUpperCase());
const readLocal  = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const writeLocal = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

const ls = {
  get(k) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } },
  // Records yz-ts like App.jsx so focus and realtime pulls don't overwrite newer local edits
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
      const ts = JSON.parse(localStorage.getItem("yz-ts") || "{}");
      ts[k] = Date.now();
      localStorage.setItem("yz-ts", JSON.stringify(ts));
    } catch { /* storage full or blocked */ }
  },
};

// ─── Store: cached localStorage + debounced Supabase upserts ──────────────────
const sync = { pending: new Set(), failed: false, listeners: new Set(), emit() { this.listeners.forEach(fn => fn()); } };

function useSyncStatus(signedIn) {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force(n => n + 1);
    sync.listeners.add(fn);
    return () => sync.listeners.delete(fn);
  }, []);
  if (!signedIn) return { tone: "warn", text: "Saved on this device only" };
  if (sync.pending.size) return { tone: "dim", text: "Saving…" };
  if (sync.failed) return { tone: "warn", text: "Couldn't reach your account. Kept on this device" };
  return { tone: "ok", text: "Saved" };
}

function useStore(session) {
  const cache  = useRef({});
  const timers = useRef({});
  const [rev, setRev] = useState(0);
  const userId = session?.user?.id;

  const upload = useCallback(async (key) => {
    clearTimeout(timers.current[key]);
    delete timers.current[key];
    try {
      const { error } = await supabase.from("yz_data").upsert(
        { user_id: userId, key, value: ls.get(key), updated_at: new Date().toISOString() },
        { onConflict: "user_id,key" }
      );
      if (error) throw error;
      sync.failed = false;
    } catch (e) {
      console.error("[war-map] sync failed for", key, e);
      sync.failed = true;
    } finally {
      if (!timers.current[key]) sync.pending.delete(key);
      sync.emit();
    }
  }, [userId]);

  const get = useCallback((key, fallback) => {
    if (!(key in cache.current)) cache.current[key] = ls.get(key);
    return cache.current[key] ?? fallback;
  }, []);

  const set = useCallback((key, value) => {
    cache.current[key] = value;
    ls.set(key, value);
    if (userId) {
      clearTimeout(timers.current[key]);
      timers.current[key] = setTimeout(() => upload(key), 800);
      sync.pending.add(key);
      sync.emit();
    }
    setRev(r => r + 1);
  }, [userId, upload]);

  // App dispatches yz-reload after pulling newer data from another device
  useEffect(() => {
    const onReload = () => { cache.current = {}; setRev(r => r + 1); };
    window.addEventListener("yz-reload", onReload);
    return () => window.removeEventListener("yz-reload", onReload);
  }, []);

  // Send pending edits straight away when the app is hidden or closed
  useEffect(() => {
    const flush = () => { if (document.visibilityState === "hidden") Object.keys(timers.current).forEach(upload); };
    document.addEventListener("visibilitychange", flush);
    return () => document.removeEventListener("visibilitychange", flush);
  }, [upload]);

  return { get, set, rev };
}

// True once App.jsx has pulled this account's data on open. Until then the War
// Map writes nothing by itself, so a device that opens straight onto this tab
// can't replace data saved from another device with an empty copy.
function useInitialSync() {
  const [done, setDone] = useState(() => !!window.__yzInitialSync);
  useEffect(() => {
    if (done) return;
    const on = () => setDone(true);
    window.addEventListener("yz-synced", on);
    const id = setInterval(() => { if (window.__yzInitialSync) setDone(true); }, 500);
    return () => { window.removeEventListener("yz-synced", on); clearInterval(id); };
  }, [done]);
  return done;
}

// ─── Defaults derived from older data ─────────────────────────────────────────
function deepWorkFromRoutine(routine) {
  const hours = [0, 0, 0, 0, 0, 0, 0];
  let found = false;
  (routine || []).forEach(r => {
    const m = /deep work\D*(\d+(?:\.\d+)?)/i.exec(r.label || "");
    if (!m || r.end) return;
    found = true;
    (r.days || []).forEach((on, i) => { if (on) hours[i] = Math.max(hours[i], Number(m[1])); });
  });
  return found ? hours : [2, 2, 2, 2, 6, 6, 6];
}

function areasFromSections() {
  const sections = ls.get("yz-sections");
  if (!sections) return DEFAULT_AREAS.map(a => ({ ...a }));
  const areas = Object.entries(sections).map(([id, s]) => ({
    id, tag: AREA_TAGS[id] || id.slice(0, 4).toUpperCase(), name: s.label || id, target: s.goal || "",
  }));
  if (!areas.some(a => a.id === "life")) areas.push({ id: "life", tag: "LIFE", name: "Life", target: "" });
  return areas;
}

// ─── The War Map model ────────────────────────────────────────────────────────
function useWarMap(store, today, signedIn) {
  const config = { ...DEFAULT_CONFIG, ...store.get(K_CONFIG, {}) };
  if (!Array.isArray(config.deepWorkHours) || config.deepWorkHours.length !== 7) config.deepWorkHours = deepWorkFromRoutine(config.routine);
  if (!Array.isArray(config.areas) || !config.areas.length) config.areas = areasFromSections();
  const goals  = store.get(K_GOALS, []);
  const weeks  = store.get(K_WEEKS, {});
  const months = store.get(K_MONTHS, {});
  const areas  = config.areas;
  const routineMap = new Map(config.routine.map(r => [r.id, r]));

  const currentConfig = () => ({ ...config, ...store.get(K_CONFIG, {}) });
  const setConfig = (patch) => store.set(K_CONFIG, { ...currentConfig(), ...patch });
  const setGoals  = (fn) => store.set(K_GOALS, fn(store.get(K_GOALS, [])));
  const setWeek   = (monday, fn) => {
    const all = store.get(K_WEEKS, {});
    store.set(K_WEEKS, { ...all, [monday]: fn({ ...EMPTY_WEEK, ...(all[monday] || {}) }) });
  };
  const setMonth  = (ym, fn) => {
    const all = store.get(K_MONTHS, {});
    store.set(K_MONTHS, { ...all, [ym]: fn({ ...EMPTY_MONTH, ...(all[ym] || {}) }) });
  };

  const getDay    = (d) => ({ ...EMPTY_DAY, ...(store.get(daysKey(monthOf(d)), {})[d] || {}) });
  const updateDay = (d, fn) => {
    const key = daysKey(monthOf(d));
    const all = store.get(key, {});
    store.set(key, { ...all, [d]: fn({ ...EMPTY_DAY, ...(all[d] || {}) }) });
  };
  const patchTask = (d, id, patch) => updateDay(d, day => ({ ...day, tasks: day.tasks.map(t => (t.id === id ? { ...t, ...patch } : t)) }));
  // Pushes a task to a later day and keeps a record of the push on the original
  const moveTask = (task, from, to) => {
    if (from === to) return;
    patchTask(from, task.id, { movedTo: to });
    updateDay(to, day => ({ ...day, tasks: [...day.tasks, {
      id: uid(), text: task.text, area: task.area, done: false,
      rolled: (task.rolled || 0) + 1, origin: task.origin || from, ...(task.lane ? { lane: task.lane } : {}),
    }] }));
  };
  // Moves a task without counting it as pushed (Big Picture drag)
  const relocateTask = (task, from, to, lane) => {
    if (from === to) { patchTask(from, task.id, { lane }); return; }
    updateDay(from, day => ({ ...day, tasks: day.tasks.filter(t => t.id !== task.id) }));
    updateDay(to, day => ({ ...day, tasks: [...day.tasks, { ...task, lane }] }));
  };

  const monthLanes = (ym) => (config.lanesByMonth || {})[ym] || [];
  const weekLanes  = (monday, ym) => weeks[monday]?.lanes || monthLanes(ym || monthOf(addDays(monday, 3))).map(l => ({ id: l.id, name: l.name, target: "" }));
  const laneName   = (id, date) => {
    if (!id) return "";
    const lane = (weeks[mondayOf(date)]?.lanes || []).find(l => l.id === id)
      || monthLanes(monthOf(date)).find(l => l.id === id)
      || Object.values(config.lanesByMonth || {}).flat().find(l => l.id === id);
    return lane ? lane.name : id;
  };

  const routineFor = (d) => config.routine.filter(r => r.days?.[weekdayIx(d)] && (!r.start || r.start <= d) && (!r.end || d < r.end));
  // Adds routine items as tasks on today and later days, renames unfinished
  // ones after a Setup edit and removes unfinished ones that no longer apply.
  // On today, an item the user deleted stays deleted (routineSeeded).
  const syncRoutine = (dates) => {
    [...new Set(dates)].filter(d => d >= today).forEach(d => {
      const future = d > today;
      const day = getDay(d);
      const active = routineFor(d);
      const byId = new Map(active.map(r => [r.id, r]));
      const seeded = day.routineSeeded || [];
      const present = new Set(day.tasks.filter(t => t.routineId).map(t => t.routineId));
      const toAdd = active.filter(r => (future || !seeded.includes(r.id)) && !present.has(r.id));
      const stale = day.tasks.filter(t => t.routineId && !t.done && !byId.has(t.routineId));
      const renamed = day.tasks.filter(t => {
        const r = t.routineId && !t.done && byId.get(t.routineId);
        return r && (t.text !== r.label || t.area !== r.area);
      });
      const nextSeeded = [...new Set([...seeded.filter(id => byId.has(id)), ...toAdd.map(r => r.id)])];
      if (!toAdd.length && !stale.length && !renamed.length && nextSeeded.length === seeded.length) return;
      const staleIds = new Set(stale.map(t => t.id));
      updateDay(d, cur => ({
        ...cur,
        tasks: [
          ...cur.tasks.filter(t => !staleIds.has(t.id)).map(t => {
            const r = t.routineId && !t.done && byId.get(t.routineId);
            return r ? { ...t, text: r.label, area: r.area } : t;
          }),
          ...toAdd.map(r => ({ id: uid(), text: r.label, area: r.area, done: false, routineId: r.id })),
        ],
        routineSeeded: nextSeeded,
      }));
    });
  };

  // ── Ratings and the green chain ──
  const yesterday  = addDays(today, -1);
  const ratingOf   = (d) => getDay(d).rating || null;
  const isAutoLost = (d) => !ratingOf(d) && d < yesterday; // yesterday can still be rated
  const breaksChain = (d) => { const r = ratingOf(d); return r === "ok" || r === "lost" || (!r && isAutoLost(d)); };
  const dwHours    = (d) => Number(config.deepWorkHours[weekdayIx(d)]) || 0;
  const costOf     = (d) => {
    if (d >= today) return 0;
    const r = ratingOf(d);
    return r === "won" || isOff(r) ? 0 : dwHours(d);
  };

  const { streak, best } = useMemo(() => {
    let run = 0;
    for (let d = ratingOf(today) === "won" ? today : yesterday, i = 0; i < 3000; i++, d = addDays(d, -1)) {
      const r = ratingOf(d);
      if (isOff(r)) continue;
      if (r === "won") { run++; continue; }
      if (!r && d === yesterday) continue;
      break;
    }
    let first = today;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(P + "days-")) { const start = k.slice((P + "days-").length) + "-01"; if (start < first) first = start; }
      }
    } catch { /* storage blocked */ }
    let cur = 0, max = 0;
    for (let d = first; d <= today; d = addDays(d, 1)) {
      const r = ratingOf(d);
      if (r === "won") { cur++; max = Math.max(max, cur); continue; }
      if (isOff(r) || (!r && d >= yesterday)) continue;
      cur = 0;
    }
    return { streak: run, best: Math.max(max, run) };
  }, [store.rev, today]); // eslint-disable-line react-hooks/exhaustive-deps

  // "5 in a row" on the last won day of a run of two or more
  const chainBadge = (d) => {
    if (ratingOf(d) !== "won") return "";
    let next = addDays(d, 1);
    while (next <= today && isOff(ratingOf(next))) next = addDays(next, 1);
    if (next <= today && ratingOf(next) === "won") return "";
    let n = 0;
    for (let x = d, i = 0; i < 3000; i++, x = addDays(x, -1)) {
      const r = ratingOf(x);
      if (isOff(r)) continue;
      if (r !== "won") break;
      n++;
    }
    return n >= 2 ? `${n} in a row` : "";
  };
  // The first day that broke a running chain
  const chainBroken = (d) => {
    if (d >= today || !breaksChain(d)) return false;
    let prev = addDays(d, -1);
    for (let i = 0; i < 60 && isOff(ratingOf(prev)); i++) prev = addDays(prev, -1);
    return ratingOf(prev) === "won";
  };

  const areaOf = (id) => areas.find(a => sameArea(a.id, id))
    || { id, tag: AREA_TAGS[id] || String(id || "LIFE").slice(0, 4).toUpperCase(), name: id || "Life", target: "" };

  // ── Scoreboard numbers and goals ──
  const weekMetrics = (monday) => {
    const days = Array.from({ length: 7 }, (_, i) => getDay(addDays(monday, i)));
    return Object.fromEntries(config.metrics.map(m => {
      const values = days.map(day => num(day.metrics?.[m.id]));
      const logged = values.filter(v => v != null);
      return [m.id, { values, total: logged.reduce((a, b) => a + b, 0), latest: logged.length ? logged[logged.length - 1] : null }];
    }));
  };
  const metricForGoal = (goal, metric) => {
    const [start, end] = quarterRange(goal.year, goal.q);
    let sum = 0, last = null;
    const from = metric.agg === "sum" ? start : addDays(today, -120);
    const to   = metric.agg === "sum" ? end : today;
    for (let d = from; d <= to && d <= today; d = addDays(d, 1)) {
      const v = num(getDay(d).metrics?.[metric.id]);
      if (v != null) { sum += v; last = v; }
    }
    return metric.agg === "sum" ? sum : last;
  };
  const goalProgress = (goal) => {
    if (goal.target == null) return { pct: goal.status === "hit" ? 1 : null, text: null };
    const metric = config.metrics.find(m => m.id === goal.metricId);
    const current = metric ? metricForGoal(goal, metric) : goal.current;
    const start = goal.start ?? 0;
    return {
      pct: current == null || goal.target === start ? null : clamp01((current - start) / (goal.target - start)),
      current,
      text: `${fmt(current)} / ${fmt(goal.target)}${goal.unit ? ` ${goal.unit}` : ""}`,
    };
  };
  // A slipped goal lands in the quarter after its own, or the current one if that has passed
  const nextQuarterFor = (goal) => {
    const next = goal.q === 4 ? { year: goal.year + 1, q: 1 } : { year: goal.year, q: goal.q + 1 };
    return quarterRange(next.year, next.q)[1] < today ? { year: Number(today.slice(0, 4)), q: quarterOf(today) } : next;
  };
  const patchGoal  = (id, patch) => setGoals(gs => gs.map(g => (g.id === id ? { ...g, ...patch } : g)));
  const moveGoal   = (goal) => {
    const to = nextQuarterFor(goal);
    setGoals(gs => [...gs.map(g => (g.id === goal.id ? { ...g, status: "moved" } : g)), { ...goal, ...to, id: uid(), status: "open", slips: (goal.slips || 0) + 1 }]);
  };
  const deleteGoal = (id) => setGoals(gs => gs.filter(g => g.id !== id));

  // ── Missions: one main mission and any number of side missions per year ──
  // Until a year has its own, they come from the areas' year targets.
  const defaultMission = () => {
    const withTarget = areas.filter(a => a.target);
    const main = withTarget.find(a => a.id === "business") || withTarget[0];
    return {
      main: main ? main.target : "",
      mainDone: !!(main && main.hit),
      side: withTarget.filter(a => a !== main).map(a => ({ id: `area-${a.id}`, text: a.target, area: a.id, done: !!a.hit })),
    };
  };
  const missionFor = (year) => (config.missions || {})[year] || defaultMission();
  const setMission = (year, patch) => {
    const all = currentConfig().missions || {};
    setConfig({ missions: { ...all, [year]: { ...(all[year] || missionFor(year)), ...patch } } });
  };

  return {
    store, today, yesterday, signedIn, config, setConfig, areas, areaOf, routineMap,
    goals, setGoals, patchGoal, moveGoal, deleteGoal, goalProgress, nextQuarterFor,
    weeks, setWeek, months, setMonth, getDay, updateDay, patchTask, moveTask, relocateTask,
    monthLanes, weekLanes, laneName, syncRoutine,
    ratingOf, isAutoLost, dwHours, costOf, streak, best, chainBadge, chainBroken,
    weekMetrics, missionFor, setMission,
  };
}

// ─── Style helpers ────────────────────────────────────────────────────────────
const btn = (kind = "outline", extra) => ({
  minHeight: 40, padding: "0 16px", borderRadius: 999, fontSize: 14, fontWeight: 600, fontFamily: "inherit",
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, whiteSpace: "nowrap", cursor: "pointer",
  ...(kind === "ink"   ? { background: C.ink, color: C.white, border: `1.5px solid ${C.ink}` }
    : kind === "ghost" ? { background: "transparent", color: C.ink, border: "1.5px solid transparent" }
    : kind === "white" ? { background: C.white, color: C.ink, border: `1.5px solid ${C.white}` }
    : { background: "transparent", color: C.ink, border: `1.5px solid ${C.ink}` }),
  ...extra,
});
const field = (extra) => ({
  minHeight: 44, padding: "0 12px", borderRadius: 10, border: `1px solid ${C.line2}`, background: C.white,
  color: C.ink, fontSize: 16, fontFamily: "inherit", minWidth: 0, ...extra,
});
const linkBtn = (extra) => ({
  padding: 0, border: 0, background: "none", color: C.greenText, fontSize: 13, fontWeight: 700,
  cursor: "pointer", fontFamily: "inherit", textAlign: "left", ...extra,
});
const eyebrow = { fontSize: 12, fontWeight: 700, letterSpacing: ".06em", textTransform: "uppercase", color: C.muted };
const h2      = { margin: 0, fontFamily: DISPLAY, fontSize: 24, fontWeight: 700, letterSpacing: "-.01em" };
const disabled = (off) => (off ? { opacity: 0.45, cursor: "not-allowed" } : {});

const CSS = `
.wm, .wm * { box-sizing: border-box; }
.wm button, .wm input, .wm select, .wm textarea { font-family: inherit; }
.wm :focus-visible { outline: 2px solid ${C.ink}; outline-offset: 2px; }
.wm-wrap { max-width: 1360px; margin: 0 auto; padding-inline: clamp(16px, 3vw, 40px); }
.wm-sr { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.wm-hover:hover { filter: brightness(0.97); }
.wm-sq:hover { box-shadow: inset 0 0 0 2px ${C.ink} !important; }
.wm input[type=checkbox] { accent-color: ${C.ink}; }
@media (prefers-reduced-motion: reduce) { .wm * { transition: none !important; } }
`;

// ─── Small UI pieces ──────────────────────────────────────────────────────────
const Tag = ({ children, tone }) => (
  <span style={{
    fontSize: 10, fontWeight: 700, letterSpacing: ".04em", padding: "1px 7px", borderRadius: 999, whiteSpace: "nowrap",
    lineHeight: "16px", flex: "0 0 auto", border: `1px solid ${tone === "green" ? C.mistLine : C.line2}`,
    background: tone === "green" ? C.mist : C.white, color: tone === "green" ? C.greenText : C.ink2,
  }}>{children}</span>
);

const XIcon = ({ size = 12, color = C.muted }) => (
  <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true">
    <path d="M3 3l8 8M11 3l-8 8" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

const Chevron = ({ left }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path d={left ? "M10 3L5 8l5 5" : "M6 3l5 5-5 5"} fill="none" stroke={C.ink} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const IconBtn = ({ label, onClick, size = 32, children }) => (
  <button type="button" aria-label={label} title={label} onClick={onClick}
    style={{ width: size, height: size, border: 0, background: "transparent", borderRadius: 999, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: 0, flex: "0 0 auto" }}>
    {children || <XIcon />}
  </button>
);

const StepBtn = ({ left, label, onClick }) => (
  <button type="button" aria-label={label} onClick={onClick} className="wm-hover"
    style={{ width: 40, height: 40, borderRadius: 999, border: `1px solid ${C.line2}`, background: C.white, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", padding: 0, flex: "0 0 auto" }}>
    <Chevron left={left} />
  </button>
);

const Swatch = ({ bg, size = 12 }) => (
  <span aria-hidden="true" style={{ width: size, height: size, borderRadius: 4, background: bg, flex: "0 0 auto", display: "inline-block" }} />
);

const Bar = ({ pct, label, height = 8, track = C.line, fill = C.green }) => (
  <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}
    style={{ flex: 1, height, borderRadius: height, background: track, overflow: "hidden" }}>
    <div style={{ height: "100%", width: `${Math.round(pct * 100)}%`, background: fill, transition: "width .3s" }} />
  </div>
);

function AddForm({ placeholder, onAdd, areas, defaultArea, label, lanes, compact }) {
  const id = useId();
  const [text, setText] = useState("");
  const [area, setArea] = useState(defaultArea || areas?.[0]?.id);
  const [lane, setLane] = useState("");
  const h = compact ? 40 : 44;
  return (
    <form onSubmit={(e) => { e.preventDefault(); const v = text.trim(); if (!v) return; onAdd(v, area, lane || null); setText(""); }}
      style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      {areas && (<>
        <label htmlFor={id + "a"} className="wm-sr">Area</label>
        <select id={id + "a"} value={area} onChange={(e) => setArea(e.target.value)} style={field({ minHeight: h, padding: "0 8px", fontSize: 13, fontWeight: 700 })}>
          {areas.map(a => <option key={a.id} value={a.id}>{a.tag}</option>)}
        </select>
      </>)}
      {lanes && lanes.length > 0 && (<>
        <label htmlFor={id + "l"} className="wm-sr">Lane</label>
        <select id={id + "l"} value={lane} onChange={(e) => setLane(e.target.value)} style={field({ minHeight: h, padding: "0 8px", fontSize: 13, fontWeight: 700, maxWidth: 150 })}>
          <option value="">No lane</option>
          {lanes.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </>)}
      <label htmlFor={id} className="wm-sr">{label || placeholder}</label>
      <input id={id} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} style={field({ flex: "1 1 160px", minHeight: h })} />
      <button type="submit" style={btn("ink", { minHeight: h })}>Add</button>
    </form>
  );
}

// Number input that saves on blur or Enter
function NumField({ value, onSave, style, placeholder, label, id }) {
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => { setDraft(value ?? ""); }, [value]);
  return (
    <input id={id} aria-label={label} inputMode="decimal" value={draft} placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value.replace(",", "."))}
      onBlur={() => { const v = num(draft); if (v !== (value ?? null)) onSave(v); }}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      style={style} />
  );
}

function useEscape(onClose) {
  useEffect(() => {
    const on = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, [onClose]);
}

// Phone-width layouts for the year grid and the month calendar
function useNarrow(query = "(max-width: 720px)") {
  const [narrow, setNarrow] = useState(() => !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return narrow;
}

function Dialog({ label, onClose, children, width = 480 }) {
  useEscape(onClose);
  return (
    <div onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position: "fixed", inset: 0, background: "rgba(11,11,16,.45)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div role="dialog" aria-modal="true" aria-label={label}
        style={{ width: `min(${width}px, 100%)`, maxHeight: "calc(100vh - 32px)", overflowY: "auto", background: C.white, borderRadius: 18, padding: 24, display: "flex", flexDirection: "column", gap: 16, boxShadow: "0 24px 60px rgba(11,11,16,.28)" }}>
        {children}
      </div>
    </div>
  );
}

function Drawer({ label, onClose, children }) {
  useEscape(onClose);
  const closeRef = useRef(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  return (
    <div onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position: "fixed", inset: 0, background: "rgba(11,11,16,.3)", zIndex: 1000, display: "flex", justifyContent: "flex-end" }}>
      <aside role="dialog" aria-modal="true" aria-label={label}
        style={{ position: "relative", width: "min(460px, 100%)", height: "100%", overflowY: "auto", background: C.white, boxShadow: "-16px 0 48px rgba(11,11,16,.2)", display: "flex", flexDirection: "column" }}>
        <button ref={closeRef} type="button" onClick={onClose} aria-label="Close planner"
          style={{ position: "absolute", top: 14, right: 14, width: 40, height: 40, borderRadius: 999, border: `1px solid ${C.line2}`, background: C.white, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: 0, zIndex: 1 }}>
          <XIcon size={14} color={C.ink} />
        </button>
        {children}
      </aside>
    </div>
  );
}

const section = (extra) => ({ padding: "16px 22px", display: "flex", flexDirection: "column", gap: 10, borderBottom: `1px solid ${C.line}`, ...extra });

// ─── Header ───────────────────────────────────────────────────────────────────
function Header({ wm, view, setView }) {
  const status = useSyncStatus(wm.signedIn);
  const { today } = wm;
  const year = Number(today.slice(0, 4));
  const main = wm.missionFor(year).main;
  const dot = status.tone === "ok" ? C.green : status.tone === "warn" ? C.danger : C.faint;
  return (
    <header style={{ borderBottom: `1px solid ${C.line}`, background: C.white }}>
      <div className="wm-wrap" style={{ paddingBlock: 12, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "10px 24px" }}>
        <span style={{ fontFamily: DISPLAY, fontSize: 22, fontWeight: 700, letterSpacing: "-.01em" }}>
          WAR MAP <span style={{ color: C.greenText }}>{year}</span>
        </span>
        <nav aria-label="War Map views" style={{ display: "flex", gap: 4, padding: 4, borderRadius: 999, background: C.wash }}>
          {[["year", "Year"], ["month", "Month"], ["setup", "Setup"]].map(([k, name]) => {
            const on = view === k;
            return (
              <button key={k} type="button" onClick={() => setView(k)} aria-current={on ? "page" : undefined}
                style={{ minHeight: 40, padding: "0 18px", borderRadius: 999, border: 0, background: on ? C.ink : "transparent", color: on ? C.white : C.ink, fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
                {name}
              </button>
            );
          })}
        </nav>
        <span style={{ display: "flex", alignItems: "center", gap: "6px 16px", flexWrap: "wrap", justifyContent: "flex-end" }}>
          <span role="status" aria-live="polite" style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: status.tone === "warn" ? C.danger : C.muted }}>
            <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: 7, background: dot }} />{status.text}
          </span>
          <span style={{ fontFamily: DISPLAY, fontSize: 15, fontWeight: 500 }}>
            {view === "month" && main ? `Main mission: ${main}` : `${longDate(today)} · Day ${dayOfYear(today)} / ${daysInYear(year)}`}
          </span>
        </span>
      </div>
    </header>
  );
}

// ─── Year ─────────────────────────────────────────────────────────────────────
function YearView({ wm, year, setYear, openDay, goSetup }) {
  const thisYear = Number(wm.today.slice(0, 4));
  const [reviewQ, setReviewQ] = useState(null);
  const [editing, setEditing] = useState(null);
  const goal = editing && wm.goals.find(g => g.id === editing);
  const go = (y) => { setYear(y); window.scrollTo(0, 0); };
  return (<>
    {year !== thisYear && (
      <div style={{ background: C.ink, color: C.white }}>
        <div className="wm-wrap" style={{ paddingBlock: 10, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>You're looking at {year}. Nothing here changes {thisYear}.</span>
          <button type="button" onClick={() => go(thisYear)} style={btn("white", { minHeight: 36 })}>Back to {thisYear}</button>
        </div>
      </div>
    )}
    <MissionsBand wm={wm} year={year} />
    <main className="wm-wrap" style={{ paddingBlock: "22px 64px", display: "flex", flexDirection: "column", gap: 44 }}>
      <WallPlanner wm={wm} year={year} setYear={setYear} openDay={openDay} onReview={setReviewQ} onEditGoal={setEditing} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(380px, 100%), 1fr))", gap: 40 }}>
        <Rules wm={wm} goSetup={goSetup} />
        <YearBefore wm={wm} year={year - 1} open={() => go(year - 1)} />
      </div>
    </main>
    {reviewQ && <QuarterReview wm={wm} year={year} q={reviewQ} onClose={() => setReviewQ(null)} />}
    {goal && <GoalDialog wm={wm} goal={goal} onClose={() => setEditing(null)} />}
  </>);
}

function MissionsBand({ wm, year }) {
  const narrow = useNarrow();
  const m = wm.missionFor(year);
  const side = m.side || [];
  const done = side.filter(s => s.done).length;
  const [editing, setEditing] = useState(false);
  const [draftMain, setDraftMain] = useState("");
  const [draftCreed, setDraftCreed] = useState("");
  const [adding, setAdding] = useState(false);
  const id = useId();
  const startEdit = () => { setDraftMain(m.main || ""); setDraftCreed(wm.config.mission || ""); setEditing(true); };
  const save = () => { wm.setMission(year, { main: draftMain.trim() }); wm.setConfig({ mission: draftCreed }); setEditing(false); };
  const setSide = (next) => wm.setMission(year, { side: next });
  return (
    <section aria-label={`${year} missions`} style={{ background: C.green, color: C.ink }}>
      <div className="wm-wrap" style={{ paddingBlock: "20px 26px", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: ".06em" }}>MAIN MISSION · {year}</span>
          <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {editing ? (<>
              <button type="button" onClick={save} style={btn("ink")}>Save</button>
              <button type="button" onClick={() => setEditing(false)} style={btn("outline")}>Cancel</button>
            </>) : (<>
              <button type="button" onClick={startEdit} style={btn("ink")}>{m.main ? "Edit" : "Set it"}</button>
              {m.main && (
                <button type="button" aria-pressed={!!m.mainDone} onClick={() => wm.setMission(year, { mainDone: !m.mainDone })}
                  style={btn(m.mainDone ? "white" : "outline")}>{m.mainDone ? "Hit ✓" : "Mark as hit"}</button>
              )}
            </>)}
          </span>
        </div>
        {editing ? (<>
          <label htmlFor={id + "m"} className="wm-sr">Main mission for {year}</label>
          <input id={id + "m"} autoFocus value={draftMain} onChange={(e) => setDraftMain(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }}
            placeholder={`The one thing that makes ${year} a win`}
            style={field({ minHeight: 56, fontFamily: DISPLAY, fontSize: "clamp(22px, 2.4vw, 30px)", fontWeight: 700, border: `2px solid ${C.ink}` })} />
          <label htmlFor={id + "c"} style={{ fontSize: 13, fontWeight: 700 }}>The line under it</label>
          <textarea id={id + "c"} rows={2} value={draftCreed} onChange={(e) => setDraftCreed(e.target.value)}
            placeholder="Why this year matters. Read it every morning."
            style={field({ padding: "10px 12px", lineHeight: 1.5, resize: "vertical", border: `2px solid ${C.ink}` })} />
        </>) : (<>
          <h1 style={{ margin: 0, fontFamily: DISPLAY, fontSize: "clamp(26px, 3vw, 40px)", lineHeight: 1.1, fontWeight: 700, letterSpacing: "-.02em", textWrap: "balance", overflowWrap: "anywhere", opacity: m.main ? 1 : 0.6 }}>
            {m.main || `The one thing that makes ${year} a win.`}
          </h1>
          {wm.config.mission && <p style={{ margin: 0, fontSize: 15, lineHeight: 1.45, maxWidth: 1120 }}>{wm.config.mission}</p>}
        </>)}

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginTop: 8 }}>
          <h2 style={h2}>Side missions</h2>
          {side.length > 0 && <span style={{ fontFamily: DISPLAY, fontSize: 16, fontWeight: 500 }}>{done} of {side.length} done</span>}
        </div>
        {/* The cards share the full width and get smaller as more are added. Past one
            row they wrap into equal columns (auto-fit), with a slim Add tile at the end. */}
        <div style={{ display: "flex", flexWrap: narrow ? "wrap" : "nowrap", alignItems: "stretch", gap: 14 }}>
          {(side.length > 0 || adding) && (
          <div style={{ flex: "1 1 0", minWidth: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(170px, 100%), 1fr))", gap: 14 }}>
          {side.map(s => (
            <SideMissionCard key={s.id} wm={wm} year={year} s={s} count={side.length}
              onToggle={() => setSide(side.map(x => (x.id === s.id ? { ...x, done: !x.done } : x)))}
              onRemove={() => setSide(side.filter(x => x.id !== s.id))} />
          ))}
          {adding && (
            <div style={{ gridColumn: "1 / -1", background: C.white, borderRadius: 16, padding: "16px 18px", display: "flex", flexDirection: "column", justifyContent: "center", gap: 10 }}>
              <AddForm placeholder="A side mission" label="New side mission" areas={[{ id: "", tag: "No area" }, ...wm.areas]} defaultArea=""
                onAdd={(text, area) => { setSide([...side, { id: uid(), text, done: false, ...(area ? { area } : {}) }]); setAdding(false); }} />
              <button type="button" onClick={() => setAdding(false)} style={linkBtn({ color: C.ink2, alignSelf: "flex-start" })}>Cancel</button>
            </div>
          )}
          </div>
          )}
          {!adding && (
            <button type="button" onClick={() => setAdding(true)} className="wm-hover" aria-label="Add a side mission"
              style={{ flex: side.length && !narrow ? "0 0 104px" : "1 1 100%", minHeight: side.length && !narrow ? 112 : 56, border: "2px dashed rgba(11,11,16,.45)", borderRadius: 16, background: "transparent", color: C.ink, cursor: "pointer", display: "flex", flexDirection: side.length && !narrow ? "column" : "row", alignItems: "center", justifyContent: "center", gap: 6, fontSize: 15, fontWeight: 700 }}>
              <span aria-hidden="true" style={{ fontFamily: DISPLAY, fontSize: side.length && !narrow ? 28 : 20, lineHeight: 1 }}>+</span>
              {side.length ? "Add" : "Add a side mission"}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function SideMissionCard({ wm, year, s, count, onToggle, onRemove }) {
  const area = s.area ? wm.areaOf(s.area) : null;
  const goals = area ? wm.goals.filter(g => g.year === year && sameArea(g.area, area.id) && g.status !== "moved") : [];
  const hit = goals.filter(g => g.status === "hit").length;
  const caption = area
    ? (goals.length ? `${hit} of ${goals.length} quarter ${goals.length === 1 ? "goal" : "goals"} hit` : "No quarter goal is working on this yet")
    : (s.done ? "Done" : "Tick it when it's done");
  const pct = s.done ? 1 : goals.length ? hit / goals.length : 0;
  return (
    <div style={{ minWidth: 0, background: C.white, borderRadius: 16, padding: "12px 16px 14px", display: "flex", flexDirection: "column", gap: 8, minHeight: 112 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".04em", textTransform: "uppercase", color: C.greenText, minWidth: 0, overflowWrap: "anywhere" }}>{area ? area.name : "Side mission"}</span>
        <span style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <input type="checkbox" aria-label={`Done: ${s.text}`} checked={!!s.done} onChange={onToggle} style={{ width: 22, height: 22, margin: 0 }} />
          <IconBtn label={`Remove side mission: ${s.text}`} onClick={onRemove} />
        </span>
      </div>
      <span style={{ fontFamily: DISPLAY, fontSize: `clamp(20px, 2.2vw, ${count <= 3 ? 30 : count === 4 ? 26 : count === 5 ? 23 : 20}px)`, lineHeight: 1.1, fontWeight: 700, letterSpacing: "-.02em", overflowWrap: "anywhere", color: s.done ? C.muted : C.ink, textDecoration: s.done ? "line-through" : "none" }}>{s.text}</span>
      <span style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
        {(area || s.done) && <span style={{ display: "flex" }}><Bar pct={pct} label={`${s.text} progress`} track={C.mist} /></span>}
        <span style={{ fontSize: 12, fontWeight: 600, color: C.ink2 }}>{caption}</span>
      </span>
    </div>
  );
}

const GoalMark = ({ g, past }) => {
  if (g.status === "hit") return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="8" fill={C.green} /><path d="M5.5 9.2l2.3 2.3 4.7-4.9" fill="none" stroke={C.ink} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
  if (g.status === "moved") return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7.5" fill="none" stroke={C.faint} strokeWidth="1.5" /><path d="M5.5 9h7M10 6.5L12.5 9 10 11.5" fill="none" stroke={C.muted} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
  if (g.status === "missed") return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7.5" fill="none" stroke={C.danger} strokeWidth="1.5" /><path d="M6.5 6.5l5 5M11.5 6.5l-5 5" stroke={C.danger} strokeWidth="1.5" strokeLinecap="round" /></svg>
  );
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7.5" fill="none" stroke={past ? C.muted : C.ink} strokeWidth="1.5" strokeDasharray={past ? "3 2.5" : undefined} /></svg>
  );
};

function WallPlanner({ wm, year, setYear, openDay, onReview, onEditGoal }) {
  const { today } = wm;
  const narrow = useNarrow();
  const counts = { won: 0, ok: 0, lost: 0, rest: 0, away: 0, unrated: 0 };
  for (let d = `${year}-01-01`; d < today && d <= `${year}-12-31`; d = addDays(d, 1)) counts[wm.ratingOf(d) || "unrated"]++;
  const key = [...RATINGS.map(r => ({ id: r.id, bg: r.bg, name: r.name })), { id: "unrated", bg: UNRATED_BG, name: "Not rated (counts as lost)" }];
  const anyRated = Object.values(counts).some(Boolean);
  return (
    <section aria-label={`${year}, quarter by quarter`} style={{ display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingBottom: 10 }}>
        <span style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h2 style={{ ...h2, fontSize: 26, letterSpacing: "-.02em" }}>The year, quarter by quarter</h2>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <StepBtn left label="Previous year" onClick={() => setYear(year - 1)} />
            <span style={{ fontFamily: DISPLAY, fontSize: 18, fontWeight: 700, minWidth: 48, textAlign: "center" }}>{year}</span>
            <StepBtn label="Next year" onClick={() => setYear(year + 1)} />
          </span>
        </span>
        <span style={{ fontSize: 13, color: C.muted }}>Weekends shaded. Each square fills with the day's rating. Tap one to open it.</span>
      </div>
      <div style={{ overflowX: narrow ? "visible" : "auto" }}>
        <div style={{ minWidth: narrow ? 0 : 1180, borderTop: `2px solid ${C.ink}` }}>
          {[1, 2, 3, 4].map(q => <QuarterRow key={`${year}-${q}`} wm={wm} year={year} q={q} narrow={narrow} openDay={openDay} onReview={onReview} onEditGoal={onEditGoal} />)}
        </div>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 22px", paddingTop: 14, fontSize: 13, color: C.ink2 }}>
        {key.map(k => (
          <span key={k.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Swatch bg={k.bg} size={14} />{k.name}
            {anyRated && <strong style={{ fontFamily: DISPLAY, fontVariantNumeric: "tabular-nums", color: C.ink }}>{counts[k.id]}</strong>}
          </span>
        ))}
      </div>
    </section>
  );
}

function QuarterRow({ wm, year, q, narrow, openDay, onReview, onEditGoal }) {
  const { today } = wm;
  const [start, end] = quarterRange(year, q);
  const isNow = start <= today && today <= end;
  const isPast = end < today;
  const goals = wm.goals.filter(g => g.year === year && g.q === q);
  const hit = goals.filter(g => g.status === "hit").length;
  const openPast = isPast ? goals.filter(g => g.status === "open").length : 0;
  const status = isNow ? `NOW · ${daysBetween(today, end)} days left` : isPast ? `${hit} / ${goals.length} hit` : "Ahead";
  const [adding, setAdding] = useState(null);
  const [thesisOpen, setThesisOpen] = useState(false);
  const noteKey = `${year}-Q${q}`;
  const thesis = wm.config.quarterNotes?.[noteKey] || "";
  const slots = Math.max(0, 3 - goals.length);
  const addGoal = (title, area) => {
    wm.setGoals(gs => [...gs, { id: uid(), year, q, area, title, status: "open", slips: 0, start: null, target: null, unit: "", current: null, metricId: null }]);
    setAdding(null);
  };
  return (
    <div style={{ display: "grid", gridTemplateColumns: narrow ? "minmax(0, 1fr)" : "300px minmax(0, 1fr)", borderBottom: `2px solid ${C.ink}`, background: isNow ? C.mist : C.white }}>
      <div style={{ padding: narrow ? "14px 0 10px" : "16px 18px 16px 0", borderRight: narrow ? 0 : `1px solid ${C.line2}`, display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <span style={{ fontFamily: DISPLAY, fontSize: 34, fontWeight: 700, letterSpacing: "-.03em", lineHeight: 1 }}>Q{q}</span>
          <span style={{ fontSize: 12, fontWeight: 700, color: isNow ? C.greenText : C.muted }}>{status}</span>
        </div>
        {goals.map(g => {
          const p = wm.goalProgress(g);
          const closed = g.status !== "open";
          return (
            <button key={g.id} type="button" onClick={() => onEditGoal(g.id)} className="wm-hover"
              style={{ display: "grid", gridTemplateColumns: "18px 1fr", gap: 8, alignItems: "start", padding: "6px 0", border: 0, borderBottom: `1px dotted ${C.faint}`, background: "transparent", textAlign: "left", cursor: "pointer", color: C.ink }}>
              <GoalMark g={g} past={isPast} />
              <span style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
                <span style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.3, color: closed ? C.muted : C.ink, overflowWrap: "anywhere" }}>{g.title || "Untitled goal"}</span>
                <span style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontSize: 11, color: C.muted }}>
                  <Tag>{wm.areaOf(g.area).tag}</Tag>
                  {g.status === "hit" && <span style={{ fontWeight: 700, color: C.greenText }}>HIT</span>}
                  {g.status === "missed" && <span style={{ fontWeight: 700, color: C.danger }}>MISSED</span>}
                  {g.status === "moved" && <span style={{ fontWeight: 700 }}>MOVED ON</span>}
                  {g.status === "open" && p.text && <span>{p.text}</span>}
                  {g.slips > 0 && <span style={{ fontWeight: 700, color: C.ink }}>slipped ×{g.slips}</span>}
                </span>
              </span>
            </button>
          );
        })}
        {Array.from({ length: slots }, (_, i) => goals.length + i + 1).map(n => (
          adding === n ? (
            <GoalQuickAdd key={n} wm={wm} q={q} onAdd={addGoal} onCancel={() => setAdding(null)} />
          ) : (
            <button key={n} type="button" onClick={() => setAdding(n)} aria-label={`Add a Q${q} goal`}
              style={{ minHeight: 30, padding: 0, border: 0, borderBottom: `1px dotted ${C.faint}`, background: "transparent", textAlign: "left", fontSize: 14, color: C.muted, cursor: "pointer", display: "flex", alignItems: "flex-end" }}>
              Goal {n}
            </button>
          )
        ))}
        {slots === 0 && (adding === "more"
          ? <GoalQuickAdd wm={wm} q={q} onAdd={addGoal} onCancel={() => setAdding(null)} />
          : <button type="button" onClick={() => setAdding("more")} style={linkBtn({ minHeight: 32 })}>+ Add a Q{q} goal</button>)}
        {openPast > 0 && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "8px 10px", marginTop: 4, background: C.wash, borderRadius: 10, fontSize: 13 }}>
            <span><strong>{openPast} open.</strong> Call each one.</span>
            <button type="button" onClick={() => onReview(q)} style={btn("ink", { minHeight: 32, padding: "0 12px", fontSize: 12 })}>Review</button>
          </div>
        )}
        <div style={{ marginTop: 6 }}>
          {thesisOpen ? (
            <textarea aria-label={`Why Q${q} matters`} autoFocus rows={2} value={thesis} onBlur={() => setThesisOpen(false)}
              onChange={(e) => wm.setConfig({ quarterNotes: { ...(wm.config.quarterNotes || {}), [noteKey]: e.target.value } })}
              style={field({ width: "100%", padding: "8px 10px", fontSize: 14, lineHeight: 1.45, resize: "vertical" })} />
          ) : (
            <button type="button" onClick={() => setThesisOpen(true)}
              style={linkBtn({ color: thesis ? C.ink2 : C.muted, fontWeight: thesis ? 500 : 600, fontSize: 13, lineHeight: 1.45, cursor: "text" })}>
              {thesis || "Why this quarter matters, in a line"}
            </button>
          )}
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", paddingBottom: narrow ? 12 : 0 }}>
        {[0, 1, 2].map(i => <MonthRow key={i} wm={wm} year={year} m0={q * 3 - 3 + i} compact={narrow} openDay={openDay} />)}
      </div>
    </div>
  );
}

function GoalQuickAdd({ wm, q, onAdd, onCancel }) {
  const id = useId();
  const [text, setText] = useState("");
  const [area, setArea] = useState(wm.areas[0]?.id);
  return (
    <form onSubmit={(e) => { e.preventDefault(); const v = text.trim(); if (v) onAdd(v, area); }} style={{ display: "flex", flexDirection: "column", gap: 6, padding: "4px 0" }}>
      <div style={{ display: "flex", gap: 6 }}>
        <label htmlFor={id + "a"} className="wm-sr">Area</label>
        <select id={id + "a"} value={area} onChange={(e) => setArea(e.target.value)} style={field({ minHeight: 40, padding: "0 6px", fontSize: 12, fontWeight: 700 })}>
          {wm.areas.map(a => <option key={a.id} value={a.id}>{a.tag}</option>)}
        </select>
        <label htmlFor={id} className="wm-sr">New Q{q} goal</label>
        <input id={id} autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}
          placeholder={`A Q${q} goal`} style={field({ flex: 1, minHeight: 40 })} />
      </div>
      <span style={{ display: "flex", gap: 6 }}>
        <button type="submit" style={btn("ink", { minHeight: 34, fontSize: 13 })}>Add</button>
        <button type="button" onClick={onCancel} style={btn("ghost", { minHeight: 34, fontSize: 13 })}>Cancel</button>
      </span>
    </form>
  );
}

function MonthRow({ wm, year, m0, compact, openDay }) {
  const { today, yesterday } = wm;
  const n = daysInMonth(year, m0);
  return (
    <div style={{ display: "grid", gridTemplateColumns: `${compact ? 40 : 54}px repeat(31, minmax(0, 1fr))`, alignItems: "center", borderBottom: compact ? 0 : `1px solid ${C.line}`, minHeight: compact ? 24 : 44, flex: 1 }}>
      <span style={{ paddingLeft: compact ? 0 : 12, fontSize: compact ? 11 : 12, fontWeight: 700, letterSpacing: ".06em" }}>{MON3[m0].toUpperCase()}</span>
      {Array.from({ length: 31 }, (_, i) => {
        if (i >= n) return <span key={i} />;
        const d = `${year}-${pad(m0 + 1)}-${pad(i + 1)}`;
        const weekend = weekdayIx(d) >= 5;
        const r = d <= today ? wm.ratingOf(d) : null;
        const isToday = d === today;
        const unrated = !r && d < yesterday;
        const bg = r ? RATING[r].bg : unrated ? UNRATED_BG : isToday ? C.white : weekend ? C.wash : "transparent";
        const state = isToday ? "Today" : r ? RATING[r].name : unrated ? "Not rated" : "";
        return (
          <button key={i} type="button" className="wm-sq" onClick={() => openDay(d)} title={`${shortDate(d)}${state ? ` · ${state}` : ""}`}
            aria-label={`Open ${longDate(d)}${state ? `, ${state.toLowerCase()}` : ""}`}
            style={{ height: compact ? 18 : 34, margin: compact ? "0 0.5px" : "0 1px", padding: 0, border: 0, borderRadius: compact ? 2 : 5, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: isToday ? 700 : 500, fontVariantNumeric: "tabular-nums", background: compact && bg === "transparent" ? C.wash2 : bg, color: r ? RATING[r].fg : C.ink2, boxShadow: isToday ? `inset 0 0 0 2px ${C.green}` : "none" }}>
            {compact ? "" : i + 1}
          </button>
        );
      })}
    </div>
  );
}

function GoalDialog({ wm, goal: g, onClose }) {
  const id = useId();
  const next = wm.nextQuarterFor(g);
  const small = { minHeight: 36, padding: "0 12px", fontSize: 13 };
  return (
    <Dialog label="Edit goal" onClose={onClose}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={eyebrow}>Q{g.q} {g.year} goal</span>
        <IconBtn label="Close" size={40} onClick={onClose}><XIcon size={14} color={C.ink} /></IconBtn>
      </div>
      <label htmlFor={id + "t"} className="wm-sr">Goal title</label>
      <input id={id + "t"} value={g.title} onChange={(e) => wm.patchGoal(g.id, { title: e.target.value })} style={field({ fontFamily: DISPLAY, fontSize: 20, fontWeight: 700 })} />
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {[["open", "Open"], ["hit", "Hit"], ["missed", "Missed"]].map(([s, name]) => (
          <button key={s} type="button" aria-pressed={g.status === s} onClick={() => wm.patchGoal(g.id, { status: s })} style={btn(g.status === s ? "ink" : "outline", small)}>{name}</button>
        ))}
        {g.status !== "moved" && (
          <button type="button" onClick={() => { wm.moveGoal(g); onClose(); }} style={btn("outline", small)}>
            Move to Q{next.q}{next.year !== g.year ? ` ${next.year}` : ""}
          </button>
        )}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 14, color: C.ink2 }}>
        <label htmlFor={id + "a"}>Area</label>
        <select id={id + "a"} value={wm.areaOf(g.area).id} onChange={(e) => wm.patchGoal(g.id, { area: e.target.value })} style={field({ minHeight: 40, padding: "0 8px", fontSize: 14 })}>
          {wm.areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 14, color: C.ink2 }}>
        <span>From</span>
        <NumField label="Start value" value={g.start} placeholder="0" onSave={(v) => wm.patchGoal(g.id, { start: v })} style={field({ width: 80, minHeight: 40 })} />
        <span>to</span>
        <NumField label="Target value" value={g.target} placeholder="target" onSave={(v) => wm.patchGoal(g.id, { target: v })} style={field({ width: 90, minHeight: 40 })} />
        <input aria-label="Unit" value={g.unit || ""} placeholder="unit" onChange={(e) => wm.patchGoal(g.id, { unit: e.target.value })} style={field({ width: 80, minHeight: 40 })} />
      </div>
      {g.target != null && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 14, color: C.ink2 }}>
          <select aria-label="Progress source" value={g.metricId || ""} onChange={(e) => wm.patchGoal(g.id, { metricId: e.target.value || null })} style={field({ minHeight: 40, padding: "0 8px", fontSize: 14 })}>
            <option value="">Update by hand</option>
            {wm.config.metrics.map(m => <option key={m.id} value={m.id}>Auto from {m.label}</option>)}
          </select>
          {!g.metricId && (<>
            <span>now</span>
            <NumField label="Current value" value={g.current} onSave={(v) => wm.patchGoal(g.id, { current: v })} style={field({ width: 90, minHeight: 40 })} />
          </>)}
          {wm.goalProgress(g).text && <span style={{ fontWeight: 600, color: C.ink }}>{wm.goalProgress(g).text}</span>}
        </div>
      )}
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, borderTop: `1px solid ${C.line}`, paddingTop: 14 }}>
        <button type="button" onClick={() => { wm.deleteGoal(g.id); onClose(); }} style={btn("outline", { ...small, color: C.danger, borderColor: C.line2 })}>Delete goal</button>
        <button type="button" onClick={onClose} style={btn("ink", small)}>Done</button>
      </div>
    </Dialog>
  );
}

function QuarterReview({ wm, year, q, onClose }) {
  const open = wm.goals.filter(g => g.year === year && g.q === q && g.status === "open");
  const [total] = useState(open.length);
  const firstRef = useRef(null);
  const cur = open[0];
  useEffect(() => { firstRef.current?.focus(); }, [cur?.id]);
  const next = cur ? wm.nextQuarterFor(cur) : null;
  return (
    <Dialog label={`Review Q${q} goals`} onClose={onClose} width={460}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={eyebrow}>Q{q} review{cur ? ` · ${total - open.length + 1} of ${total}` : ""}</span>
        <IconBtn label="Close review" size={40} onClick={onClose}><XIcon size={14} color={C.ink} /></IconBtn>
      </div>
      {cur ? (<>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
          <Tag>{wm.areaOf(cur.area).tag}</Tag>
          <h2 style={{ ...h2, fontSize: 28, lineHeight: 1.1, textWrap: "balance" }}>{cur.title || "Untitled goal"}</h2>
          {wm.goalProgress(cur).text && <span style={{ fontSize: 13, color: C.muted }}>{wm.goalProgress(cur).text}</span>}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
          <button ref={firstRef} type="button" onClick={() => wm.patchGoal(cur.id, { status: "hit" })} style={btn("ink", { minHeight: 48 })}>Hit</button>
          <button type="button" onClick={() => wm.patchGoal(cur.id, { status: "missed" })} style={btn("outline", { minHeight: 48 })}>Missed</button>
          <button type="button" onClick={() => wm.moveGoal(cur)} style={btn("outline", { minHeight: 48 })}>Move to Q{next.q}</button>
        </div>
      </>) : (<>
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>Every Q{q} goal has a verdict.</p>
        <button ref={firstRef} type="button" onClick={onClose} style={btn("ink", { minHeight: 44 })}>Done</button>
      </>)}
    </Dialog>
  );
}

function Rules({ wm, goSetup }) {
  const rules = wm.config.rules;
  return (
    <section>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
        <h2 style={h2}>Rules</h2>
        <button type="button" onClick={() => goSetup("rules")} style={linkBtn({ minHeight: 32 })}>Edit</button>
      </div>
      {rules.length === 0 && <span style={{ fontSize: 14, color: C.muted }}>Non-negotiables. Add them in Setup.</span>}
      <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {rules.map((r, i) => (
          <li key={i} style={{ display: "grid", gridTemplateColumns: "34px 1fr", padding: "10px 0", borderTop: `1px solid ${C.line}`, fontSize: 16 }}>
            <span style={{ fontFamily: DISPLAY, fontSize: 17, fontWeight: 700, color: C.greenText }}>{i + 1}</span>
            <span style={{ overflowWrap: "anywhere" }}>{r}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// A short look back at the year before the one on screen, if it was tracked
function YearBefore({ wm, year, open }) {
  const perMonth = Array(12).fill(0);
  let won = 0, rated = 0;
  for (let d = `${year}-01-01`; d <= `${year}-12-31` && d < wm.today; d = addDays(d, 1)) {
    const r = wm.ratingOf(d);
    if (!r) continue;
    rated++;
    if (r === "won") { won++; perMonth[Number(d.slice(5, 7)) - 1]++; }
  }
  if (!rated) return <span />;
  const bestM = perMonth.indexOf(Math.max(...perMonth));
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <h2 style={h2}>Last year</h2>
      <p style={{ margin: 0, fontSize: 16, lineHeight: 1.55, color: C.ink2 }}>
        {year} had {won} won {won === 1 ? "day" : "days"} out of {rated} rated.
        {won > 0 && ` The best month was ${MONTHS[bestM]}, with ${perMonth[bestM]}.`}
      </p>
      <div aria-hidden="true" style={{ display: "grid", gridTemplateColumns: "repeat(12, 1fr)", gap: 4, alignItems: "end", height: 64 }}>
        {perMonth.map((n, i) => (
          <span key={i} title={`${MONTHS[i]}: ${n} won`} style={{ height: `${Math.max(4, (n / Math.max(1, ...perMonth)) * 100)}%`, background: n ? C.green : C.line, borderRadius: 3 }} />
        ))}
      </div>
      <button type="button" onClick={open} style={linkBtn({ fontSize: 15, minHeight: 32 })}>Open the {year} planner</button>
    </section>
  );
}

// ─── Month ────────────────────────────────────────────────────────────────────
function MonthView({ wm, date, setDate, sel, setSel, synced }) {
  const { today } = wm;
  const y = Number(date.slice(0, 4));
  const m0 = Number(date.slice(5, 7)) - 1;
  const ym = monthOf(date);
  const n = daysInMonth(y, m0);
  const last = `${ym}-${pad(n)}`;
  const monthDays = Array.from({ length: n }, (_, i) => `${ym}-${pad(i + 1)}`);
  const weeks = [];
  for (let mon = mondayOf(`${ym}-01`); mon <= last; mon = addDays(mon, 7)) weeks.push(Array.from({ length: 7 }, (_, i) => addDays(mon, i)));

  useEffect(() => {
    if (synced) wm.syncRoutine([...weeks.flat(), today]);
  }, [ym, wm.store.rev, today, synced]); // eslint-disable-line react-hooks/exhaustive-deps

  const [tab, setTabState] = useState(() => (readLocal(TAB_KEY) === "bigpicture" ? "bigpicture" : "calendar"));
  const setTab = (t) => { setTabState(t); writeLocal(TAB_KEY, t); };
  useEffect(() => { if (sel && tab === "bigpicture") setTab("calendar"); }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  const mondays = weeks.map(w => w[0]);
  const [pickedMonday, setPickedMonday] = useState(null);
  const monday = pickedMonday && mondays.includes(pickedMonday) ? pickedMonday : mondays.includes(mondayOf(today)) ? mondayOf(today) : mondays[0];
  const stepWeek = (dir) => {
    const next = addDays(monday, 7 * dir);
    if (!mondays.includes(next)) setDate(addDays(next, 3));
    setPickedMonday(next);
  };

  const won = monthDays.filter(d => wm.ratingOf(d) === "won");
  const hoursPlanned = monthDays.reduce((s, d) => s + wm.dwHours(d), 0);
  const hoursBanked  = won.reduce((s, d) => s + wm.dwHours(d), 0);
  const month = { ...EMPTY_MONTH, ...(wm.months[ym] || {}) };
  const isThisMonth = monthOf(today) === ym;

  const Stat = ({ big, small }) => (
    <span style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
      <strong style={{ fontFamily: DISPLAY, fontSize: 26, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{big}</strong>
      <span style={{ fontSize: 13, color: C.ink2 }}>{small}</span>
    </span>
  );

  return (
    <main className="wm-wrap" style={{ paddingBlock: "28px 64px", display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: "12px 24px", borderBottom: `2px solid ${C.ink}`, paddingBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <StepBtn left label="Previous month" onClick={() => setDate(toKey(new Date(y, m0 - 1, 1)))} />
          <h1 style={{ margin: 0, fontFamily: DISPLAY, fontSize: "clamp(40px, 6vw, 72px)", lineHeight: 0.95, fontWeight: 700, letterSpacing: "-.04em" }}>
            {MONTHS[m0]} <span style={{ color: C.faint }}>{y}</span>
          </h1>
          <StepBtn label="Next month" onClick={() => setDate(toKey(new Date(y, m0 + 1, 1)))} />
          {!isThisMonth && <button type="button" onClick={() => setDate(today)} style={btn("outline")}>This month</button>}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 24px" }}>
          <Stat big={won.length} small={`of ${n} days won`} />
          <Stat big={fmt(hoursBanked)} small={`of ${fmt(hoursPlanned)} business hours`} />
          <Stat big={wm.streak} small={`day chain · best ${wm.best}`} />
        </div>
      </div>

      <TodayBar wm={wm} onOpen={() => { setDate(today); setSel({ k: "d", v: today }); }} />

      <div role="tablist" aria-label="Month pages" style={{ alignSelf: "flex-start", display: "flex", gap: 4, padding: 4, borderRadius: 999, background: C.wash }}>
        {[["calendar", "Calendar"], ["bigpicture", "Big picture"]].map(([k, name]) => {
          const on = tab === k;
          return (
            <button key={k} type="button" role="tab" aria-selected={on} onClick={() => { setTab(k); setSel(null); }}
              style={{ minHeight: 40, padding: "0 18px", borderRadius: 999, border: 0, background: on ? C.ink : "transparent", color: on ? C.white : C.ink, fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
              {name}
            </button>
          );
        })}
      </div>

      {tab === "bigpicture" ? (
        <BigPicture wm={wm} ym={ym} monday={monday} mondays={mondays} pickMonday={setPickedMonday} stepWeek={stepWeek} />
      ) : (<>
        <Calendar wm={wm} ym={ym} weeks={weeks} sel={sel} setSel={setSel} />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(380px, 100%), 1fr))", gap: 40, marginTop: 18 }}>
          <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
              <h2 style={h2}>Main objectives</h2>
              {month.objectives.length > 0 && <span style={{ fontSize: 13, color: C.muted }}>{month.objectives.filter(o => o.done).length} / {month.objectives.length}</span>}
            </div>
            <span style={{ fontSize: 13, color: C.ink2 }}>What must be true by {n} {MONTHS[m0]}?</span>
            <div>
              {month.objectives.map(o => (
                <div key={o.id} style={{ display: "grid", gridTemplateColumns: "22px 1fr 32px", gap: 8, alignItems: "center", minHeight: 44, borderBottom: `1px solid ${C.line}` }}>
                  <input type="checkbox" aria-label={`Done: ${o.text}`} checked={!!o.done} style={{ width: 18, height: 18, margin: 0 }}
                    onChange={() => wm.setMonth(ym, mo => ({ ...mo, objectives: mo.objectives.map(x => (x.id === o.id ? { ...x, done: !x.done } : x)) }))} />
                  <span style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.35, color: o.done ? C.muted : C.ink, textDecoration: o.done ? "line-through" : "none", overflowWrap: "anywhere" }}>{o.text}</span>
                  <IconBtn label={`Remove objective: ${o.text}`} onClick={() => wm.setMonth(ym, mo => ({ ...mo, objectives: mo.objectives.filter(x => x.id !== o.id) }))} />
                </div>
              ))}
            </div>
            <AddForm placeholder="Add an objective" label="New objective"
              onAdd={(text) => wm.setMonth(ym, mo => ({ ...mo, objectives: [...mo.objectives, { id: uid(), text, done: false }] }))} />
          </section>
          <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label htmlFor="wm-lessons" style={h2}>Notes</label>
            <span style={{ fontSize: 13, color: C.ink2 }}>What did this month teach you?</span>
            <textarea id="wm-lessons" rows={6} value={month.notes || ""} onChange={(e) => wm.setMonth(ym, mo => ({ ...mo, notes: e.target.value }))}
              style={field({ padding: "10px 14px", lineHeight: 1.5, resize: "vertical" })} />
          </section>
        </div>
      </>)}

      {sel && (
        <Drawer key={`${sel.k}-${sel.v}`} label={sel.k === "d" ? `Plan ${longDate(sel.v)}` : `Plan week ${isoWeek(sel.v)}`} onClose={() => setSel(null)}>
          {sel.k === "d" ? <DayPanel wm={wm} d={sel.v} /> : <WeekPanel wm={wm} monday={sel.v} />}
        </Drawer>
      )}
    </main>
  );
}

function TodayBar({ wm, onOpen }) {
  const day = wm.getDay(wm.today);
  const live = day.tasks.filter(isLive);
  const done = live.filter(t => t.done).length;
  const won = day.rating === "won";
  return (
    <section aria-label="Today" style={{ background: C.green, color: C.ink, borderRadius: 16, padding: "12px 12px 12px 22px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px 20px" }}>
      <span style={{ fontFamily: DISPLAY, fontSize: 22, fontWeight: 700, letterSpacing: "-.01em" }}>
        Today · {live.length ? `${won ? "won · " : ""}${done} of ${live.length} done` : "nothing planned yet"}
      </span>
      {live.length > 0 && (
        <span style={{ flex: "1 1 200px", display: "flex" }}>
          <Bar pct={done / live.length} label="Today's tasks done" height={10} track="rgba(255,255,255,.45)" fill={C.ink} />
        </span>
      )}
      <button type="button" onClick={onOpen} style={btn("ink", { marginLeft: "auto" })}>Open today</button>
    </section>
  );
}

function Calendar({ wm, ym, weeks, sel, setSel }) {
  const { today } = wm;
  const narrow = useNarrow();
  const [multi, setMulti] = useState(false);
  const [picked, setPicked] = useState({});
  const pickedDays = Object.keys(picked);
  const anyFuture = pickedDays.some(d => d > today);
  const applyRating = (r) => { pickedDays.forEach(d => wm.updateDay(d, day => ({ ...day, rating: r }))); setMulti(false); setPicked({}); };
  const onDay = (d) => {
    if (!multi) { setSel({ k: "d", v: d }); return; }
    setPicked(p => { const next = { ...p }; if (next[d]) delete next[d]; else next[d] = true; return next; });
  };
  const cols = "repeat(7, minmax(0, 1fr)) 200px";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {multi ? (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "10px 12px", borderRadius: 14, background: C.ink, color: C.white }}>
          <span role="status" style={{ fontSize: 14, fontWeight: 700, padding: "0 4px", minWidth: 130 }}>
            {pickedDays.length === 0 ? "Tap the days to mark" : `${pickedDays.length} ${pickedDays.length === 1 ? "day" : "days"} selected`}
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, flex: 1 }}>
            {["away", "rest", "won", "ok", "lost"].map(r => {
              const off = pickedDays.length === 0 || (!isOff(r) && anyFuture);
              return (
                <button key={r} type="button" disabled={off} onClick={() => applyRating(r)} style={btn("white", { minHeight: 36, fontSize: 13, ...disabled(off) })}>
                  <Swatch bg={RATING[r].bg} />{RATING[r].short}
                </button>
              );
            })}
            <button type="button" disabled={!pickedDays.length} onClick={() => applyRating(null)}
              style={btn("outline", { minHeight: 36, fontSize: 13, color: C.white, borderColor: "rgba(255,255,255,.5)", ...disabled(!pickedDays.length) })}>Clear rating</button>
          </div>
          <button type="button" onClick={() => { setMulti(false); setPicked({}); }} style={btn("white", { minHeight: 36 })}>Done</button>
        </div>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ fontSize: 13, color: C.ink2 }}>Tap a day to plan it, or a week to set its goals.</span>
          <button type="button" onClick={() => { setMulti(true); setPicked({}); setSel(null); }} style={btn("outline", { minHeight: 36, fontSize: 13 })}>Rate several days</button>
        </div>
      )}
      {narrow ? (
        <div style={{ borderTop: `1px solid ${C.ink}` }}>
          {weeks.map(days => {
            const mon = days[0];
            const week = { ...EMPTY_WEEK, ...(wm.weeks[mon] || {}) };
            const own = week.targets.filter(t => !t.carried);
            return (
              <div key={mon}>
                <button type="button" onClick={() => { if (!multi) setSel({ k: "w", v: mon }); }} aria-label={`Plan week ${isoWeek(mon)}`}
                  style={{ width: "100%", minHeight: 48, padding: "10px 4px", border: 0, borderBottom: `1px solid ${C.line}`, background: C.wash, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, cursor: "pointer", color: C.ink, textAlign: "left" }}>
                  <span style={{ fontFamily: DISPLAY, fontSize: 16, fontWeight: 700 }}>Week {isoWeek(mon)}{mondayOf(today) === mon ? " · now" : ""}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: C.greenText }}>{own.length ? `${own.filter(t => t.done).length} / ${own.length} week goals` : "+ Week goal"}</span>
                </button>
                {days.filter(d => monthOf(d) === ym).map(d => (
                  <DayRow key={d} wm={wm} d={d} selected={!multi && sel?.k === "d" && sel.v === d} picked={multi && !!picked[d]} onClick={() => onDay(d)} />
                ))}
              </div>
            );
          })}
        </div>
      ) : (
      <div style={{ overflowX: "auto" }}>
        <div style={{ minWidth: 980 }}>
          <div style={{ display: "grid", gridTemplateColumns: cols, borderBottom: `1px solid ${C.ink}` }}>
            {WEEKDAYS.map(w => <span key={w} style={{ padding: "8px 6px", fontSize: 12, fontWeight: 600 }}>{w}</span>)}
            <span style={{ padding: "8px 6px", fontSize: 12, fontWeight: 700, color: C.greenText }}>Weekly goals</span>
          </div>
          {weeks.map(days => {
            const mon = days[0];
            return (
              <div key={mon} style={{ display: "grid", gridTemplateColumns: cols, borderBottom: `1px solid ${C.line}` }}>
                {days.map(d => (
                  <DayCell key={d} wm={wm} d={d} out={monthOf(d) !== ym}
                    selected={!multi && sel?.k === "d" && sel.v === d} picked={multi && !!picked[d]} onClick={() => onDay(d)} />
                ))}
                <WeekCell wm={wm} monday={mon} selected={!multi && sel?.k === "w" && sel.v === mon} onClick={() => { if (!multi) setSel({ k: "w", v: mon }); }} />
              </div>
            );
          })}
        </div>
      </div>
      )}
    </div>
  );
}

// One day as a row, for phone widths
function DayRow({ wm, d, selected, picked, onClick }) {
  const day = wm.getDay(d);
  const r = day.rating;
  const autoLost = wm.isAutoLost(d);
  const isToday = d === wm.today;
  const live = day.tasks.filter(isLive);
  const doneN = live.filter(t => t.done).length;
  const rank = (t) => (!t.routineId ? 0 : (wm.routineMap.get(t.routineId)?.days || []).every(Boolean) ? 2 : 1);
  const shown = [...live].sort((a, b) => rank(a) - rank(b)).slice(0, 2);
  const state = r ? RATING[r].name : autoLost ? "not rated, counts as lost" : "";
  return (
    <button type="button" onClick={onClick} aria-pressed={picked || undefined}
      aria-label={`Plan ${longDate(d)}${isToday ? ", today" : ""}${state ? `, ${state.toLowerCase()}` : ""}${live.length ? `, ${doneN} of ${live.length} done` : ""}`}
      style={{ position: "relative", width: "100%", display: "grid", gridTemplateColumns: "48px minmax(0, 1fr) auto", gap: 10, alignItems: "center", padding: "10px 4px 10px 12px", border: 0, borderBottom: `1px solid ${C.line}`, textAlign: "left", cursor: "pointer", color: C.ink,
        background: picked ? "#DCEFE4" : selected || isToday ? C.mist : C.white, boxShadow: picked || selected ? `inset 0 0 0 2px ${C.ink}` : isToday ? `inset 0 0 0 2px ${C.green}` : "none" }}>
      {(r || autoLost) && <span aria-hidden="true" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 5, background: r ? RATING[r].bg : AUTO_LOST }} />}
      <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
        <span style={{ fontFamily: DISPLAY, fontSize: 22, fontWeight: 700, lineHeight: 1 }}>{fromKey(d).getDate()}</span>
        <span style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>{WEEKDAYS[weekdayIx(d)].slice(0, 3)}</span>
      </span>
      <span style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
        {shown.length === 0 && <span style={{ fontSize: 13, color: C.muted }}>Nothing planned</span>}
        {shown.map(t => (
          <span key={t.id} style={{ borderLeft: `3px solid ${t.done ? C.mistLine : C.green}`, paddingLeft: 6, fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: t.done ? C.muted : C.ink, textDecoration: t.done ? "line-through" : "none" }}>{t.text}</span>
        ))}
        {live.length > shown.length && <span style={{ fontSize: 11, color: C.muted, paddingLeft: 9 }}>+{live.length - shown.length} more</span>}
      </span>
      <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
        {isToday && <span style={{ fontSize: 11, fontWeight: 700, color: C.greenText }}>Today</span>}
        {r && <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 999, background: RATING[r].bg, color: RATING[r].fg }}>{RATING[r].short}</span>}
        {autoLost && <span style={{ fontSize: 10, fontWeight: 700, color: C.danger }}>Not rated</span>}
        {live.length > 0 && <span style={{ fontSize: 12, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{doneN} / {live.length}</span>}
      </span>
    </button>
  );
}

function DayCell({ wm, d, out, selected, picked, onClick }) {
  const { today, yesterday } = wm;
  const date = fromKey(d).getDate();
  const base = { minHeight: 132, padding: "8px 8px 8px", border: 0, borderRight: `1px solid ${C.line}`, margin: 0, textAlign: "left", display: "flex", flexDirection: "column", alignItems: "stretch", gap: 5, position: "relative", minWidth: 0 };
  if (out) return (
    <div aria-hidden="true" style={{ ...base, background: C.white }}>
      <span style={{ fontFamily: DISPLAY, fontSize: 24, fontWeight: 500, color: C.faint, lineHeight: 1 }}>{date}</span>
    </div>
  );
  const day = wm.getDay(d);
  const r = day.rating;
  const autoLost = wm.isAutoLost(d);
  const isToday = d === today;
  const weekend = weekdayIx(d) >= 5;
  const live = day.tasks.filter(isLive);
  const doneN = live.filter(t => t.done).length;
  // Planned tasks first, then routine that only runs on some days, then daily routine
  const rank = (t) => (!t.routineId ? 0 : (wm.routineMap.get(t.routineId)?.days || []).every(Boolean) ? 2 : 1);
  const shown = [...live].sort((a, b) => rank(a) - rank(b)).slice(0, 3);
  const more = live.length - shown.length;
  const cost = wm.costOf(d);
  const badge = wm.chainBadge(d);
  const broken = wm.chainBroken(d);
  const state = r ? RATING[r].name : autoLost ? "not rated, counts as lost" : "";
  return (
    <button type="button" onClick={onClick} aria-pressed={picked || undefined} className="wm-hover"
      aria-label={`Plan ${longDate(d)}${isToday ? ", today" : ""}${state ? `, ${state.toLowerCase()}` : ""}${live.length ? `, ${doneN} of ${live.length} done` : ""}`}
      style={{ ...base, cursor: "pointer", color: C.ink, background: picked ? "#DCEFE4" : selected || isToday ? C.mist : weekend ? C.wash2 : C.white, boxShadow: picked || selected ? `inset 0 0 0 2px ${C.ink}` : isToday ? `inset 0 0 0 2px ${C.green}` : "none" }}>
      {(r || autoLost) && <span aria-hidden="true" style={{ position: "absolute", left: 0, right: 0, top: 0, height: 5, background: r ? RATING[r].bg : AUTO_LOST }} />}
      <span style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4, flexWrap: "wrap", paddingTop: 2 }}>
        <span style={{ fontFamily: DISPLAY, fontSize: 24, fontWeight: 700, lineHeight: 1, letterSpacing: "-.02em" }}>{date}</span>
        {picked && <span aria-hidden="true" style={{ width: 20, height: 20, borderRadius: 999, background: C.ink, color: C.white, fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>✓</span>}
        {isToday && !picked && <span style={{ fontSize: 11, fontWeight: 700, color: C.greenText }}>Today</span>}
        {r && <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 999, background: RATING[r].bg, color: RATING[r].fg }}>{RATING[r].short}</span>}
        {autoLost && <span style={{ fontSize: 10, fontWeight: 700, color: C.danger }}>Not rated</span>}
        {!r && d === yesterday && <span style={{ fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 999, border: `1px dashed ${C.muted}`, color: C.ink2 }}>Rate</span>}
      </span>
      {broken && <span style={{ fontSize: 10, fontWeight: 700, color: C.danger }}>✕ Chain broken</span>}
      {shown.map(t => (
        <span key={t.id} style={{ borderLeft: `3px solid ${t.done ? C.mistLine : C.green}`, paddingLeft: 6, fontSize: 11, fontWeight: 600, lineHeight: 1.3, color: t.done ? C.muted : C.ink, textDecoration: t.done ? "line-through" : "none", overflowWrap: "anywhere" }}>
          {t.text}{t.rolled ? ` ↻${t.rolled}` : ""}
        </span>
      ))}
      {more > 0 && <span style={{ fontSize: 11, color: C.muted, paddingLeft: 9 }}>+{more} more</span>}
      <span style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
        {(cost > 0 || badge) && (
          <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: C.danger }}>{cost > 0 ? `−${fmt(cost)}h` : ""}</span>
            {badge && <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 6px", borderRadius: 999, background: C.green, color: C.ink }}>{badge}</span>}
          </span>
        )}
        {live.length > 0 && (
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Bar pct={doneN / live.length} label="Tasks done" height={4} />
            <span style={{ fontSize: 10, fontWeight: 600, color: C.muted, fontVariantNumeric: "tabular-nums" }}>{doneN} / {live.length}</span>
          </span>
        )}
      </span>
    </button>
  );
}

function WeekCell({ wm, monday, selected, onClick }) {
  const week = { ...EMPTY_WEEK, ...(wm.weeks[monday] || {}) };
  const own = week.targets.filter(t => !t.carried);
  const now = mondayOf(wm.today) === monday;
  return (
    <button type="button" onClick={onClick} aria-label={`Plan week ${isoWeek(monday)}`} className="wm-hover"
      style={{ minHeight: 132, padding: "8px 10px", border: 0, margin: 0, textAlign: "left", display: "flex", flexDirection: "column", alignItems: "stretch", gap: 5, cursor: "pointer", color: C.ink, background: selected ? C.mist : C.white, boxShadow: selected ? `inset 0 0 0 2px ${C.ink}` : now ? `inset 3px 0 0 ${C.green}` : "none" }}>
      <span style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 6 }}>
        <span style={{ fontFamily: DISPLAY, fontSize: 16, fontWeight: 700 }}>Week {isoWeek(monday)}</span>
        {own.length > 0 && <span style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>{own.filter(t => t.done).length} / {own.length}</span>}
      </span>
      {week.targets.slice(0, 4).map(t => (
        <span key={t.id} style={{ display: "grid", gridTemplateColumns: "12px 1fr", gap: 5, fontSize: 11, lineHeight: 1.3, fontWeight: 600 }}>
          <span aria-hidden="true" style={{ color: t.done ? C.greenText : C.muted }}>{t.done ? "✓" : t.carried ? "→" : "○"}</span>
          <span style={{ color: t.done || t.carried ? C.muted : C.ink, textDecoration: t.done ? "line-through" : "none", overflowWrap: "anywhere" }}>{t.text}</span>
        </span>
      ))}
      {week.targets.length > 4 && <span style={{ fontSize: 11, color: C.muted }}>+{week.targets.length - 4} more</span>}
      <span style={{ marginTop: "auto", fontSize: 12, fontWeight: 700, color: C.greenText }}>{week.targets.length ? "Open week" : "+ Week goal"}</span>
    </button>
  );
}

// ─── Day planner ──────────────────────────────────────────────────────────────
function DayPanel({ wm, d }) {
  const { today } = wm;
  const day = wm.getDay(d);
  const offset = daysBetween(today, d);
  const when = offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : offset > 1 ? `In ${offset} days` : offset === -1 ? "Yesterday" : `${-offset} days ago`;
  const live = day.tasks.filter(isLive);
  const done = live.filter(t => t.done).length;
  const left = live.length - done;
  const won = day.rating === "won";
  const canClaim = live.length > 0 && left === 0 && !won && d <= today;
  const message = won ? "Won."
    : live.length === 0 ? "Nothing planned yet. Add what would make this day a win."
    : d > today ? "Set the bar for the day before it starts."
    : left ? `${left} left.` : "Everything is done. Claim the win.";
  const rate = (r) => wm.updateDay(d, x => ({ ...x, rating: r }));
  const unfinished = [];
  if (d >= today) {
    for (let i = 60; i >= 1; i--) {
      const from = addDays(today, -i);
      wm.getDay(from).tasks.forEach(t => { if (!t.done && !t.routineId && isLive(t)) unfinished.push({ t, from }); });
    }
  }
  const metrics = wm.config.metrics;
  const small = { minHeight: 34, padding: "0 12px", fontSize: 12 };
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={section({ padding: "20px 70px 16px 22px", gap: 4 })}>
        <span style={eyebrow}>{when} · Week {isoWeek(d)}</span>
        <h2 style={{ ...h2, fontSize: 30, lineHeight: 1.05 }}>{longDate(d)}</h2>
      </div>
      <div style={section({ background: C.mist })}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <span style={{ ...eyebrow, color: C.ink }}>To win this day</span>
          <span style={{ fontFamily: DISPLAY, fontSize: 16, fontWeight: 700 }}>{done} of {live.length} done</span>
        </div>
        <Bar pct={live.length ? done / live.length : 0} label="Win tasks done" height={10} track={C.white} fill={live.length && !left ? C.green : C.ink} />
        <span style={{ fontSize: 14, lineHeight: 1.45, color: C.ink2 }}>{message}</span>
        <button type="button" disabled={!canClaim} onClick={() => rate("won")}
          style={btn(canClaim || won ? "ink" : "outline", { minHeight: 48, fontSize: 15, fontWeight: 700, ...(won ? { background: C.green, borderColor: C.green, color: C.ink } : {}), ...(!canClaim && !won ? { opacity: 0.5, cursor: "not-allowed" } : {}) })}>
          {won ? "Won ✓" : d > today ? "You can claim it on the day" : "Claim the win"}
        </button>
      </div>
      <div style={section()}>
        <span style={eyebrow}>Rate the day</span>
        <div role="radiogroup" aria-label="Day rating" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 6 }}>
          {RATINGS.map(r => {
            const on = day.rating === r.id;
            const effect = r.id === "won" ? "Chain +1" : isOff(r.id) ? "Planned · no cost" : `−${fmt(wm.dwHours(d))}h business time · breaks the chain`;
            return (
              <button key={r.id} type="button" role="radio" aria-checked={on} onClick={() => rate(on ? null : r.id)}
                style={{ minHeight: 54, padding: "6px 10px", borderRadius: 12, border: on ? `2px solid ${C.ink}` : `1px solid ${C.line2}`, background: on ? C.wash : C.white, display: "flex", alignItems: "center", gap: 8, textAlign: "left", cursor: "pointer", color: C.ink }}>
                <Swatch bg={r.bg} />
                <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>{r.name}</span>
                  <span style={{ fontSize: 11, fontWeight: 600, color: r.id === "won" ? C.greenText : isOff(r.id) ? C.muted : C.danger }}>{effect}</span>
                </span>
              </button>
            );
          })}
        </div>
        {wm.config.ratingLabels?.[day.rating] && <span style={{ fontSize: 12, color: C.muted }}>{wm.config.ratingLabels[day.rating]}</span>}
      </div>
      <div style={section({ gap: 6 })}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <span style={eyebrow}>Tasks</span>
          <span style={{ fontSize: 12, color: C.ink2 }}>{done} / {live.length}</span>
        </div>
        {day.tasks.length === 0 && <span style={{ fontSize: 14, color: C.ink2 }}>Nothing planned yet. What has to happen this day for Q{quarterOf(d)} to move?</span>}
        {day.tasks.map(t => {
          const gone = !isLive(t);
          return (
            <div key={t.id} style={{ display: "grid", gridTemplateColumns: "22px 1fr auto 32px", gap: 8, alignItems: "center", minHeight: 42 }}>
              <input type="checkbox" aria-label={`Done: ${t.text}`} checked={!!t.done} disabled={gone} onChange={() => wm.patchTask(d, t.id, { done: !t.done })} style={{ width: 18, height: 18, margin: 0 }} />
              <span style={{ fontSize: 14, lineHeight: 1.35, fontWeight: 600, color: t.done || gone ? C.muted : C.ink, textDecoration: t.done ? "line-through" : "none", overflowWrap: "anywhere", minWidth: 0 }}>
                {t.text}
                {t.movedTo && <span style={{ fontSize: 12, fontWeight: 500 }}>  → {shortDate(t.movedTo)}</span>}
                {t.dropped && <span style={{ fontSize: 12, fontWeight: 500 }}>  · dropped</span>}
                {t.rolled ? <span style={{ fontSize: 12, fontWeight: 500, color: C.muted }}>  ↻{t.rolled}</span> : null}
              </span>
              <span style={{ display: "flex", gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>
                {t.lane && <Tag>{wm.laneName(t.lane, d)}</Tag>}
                {t.routineId && <Tag tone="green">Routine</Tag>}
                <Tag>{wm.areaOf(t.area).tag}</Tag>
              </span>
              <IconBtn label={`Remove task: ${t.text}`} onClick={() => wm.updateDay(d, x => ({ ...x, tasks: x.tasks.filter(y => y.id !== t.id) }))} />
            </div>
          );
        })}
        <AddForm placeholder="Add a task" label="New task" areas={wm.areas} lanes={wm.weekLanes(mondayOf(d), monthOf(d))}
          onAdd={(text, area, lane) => wm.updateDay(d, x => ({ ...x, tasks: [...x.tasks, { id: uid(), text, area, done: false, ...(lane ? { lane } : {}) }] }))} />
      </div>
      {unfinished.length > 0 && (
        <div style={section({ gap: 8, background: C.wash2 })}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span style={eyebrow}>Unfinished · {unfinished.length}</span>
            <button type="button" onClick={() => unfinished.forEach(u => wm.moveTask(u.t, u.from, d))} style={btn("outline", small)}>Bring all here</button>
          </div>
          <span style={{ fontSize: 13, color: C.ink2 }}>Left open on earlier days. Bring it forward or drop it on purpose.</span>
          {unfinished.map(u => (
            <div key={u.t.id} style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8, alignItems: "center", padding: "6px 0", borderTop: `1px solid ${C.line}` }}>
              <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                <span style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.3, overflowWrap: "anywhere" }}>{u.t.text}</span>
                <span style={{ fontSize: 11, color: C.ink2 }}>From {shortDate(u.from)} · {daysBetween(u.from, today)} {daysBetween(u.from, today) === 1 ? "day" : "days"} old{u.t.rolled ? ` · pushed ${u.t.rolled}×` : ""}</span>
              </span>
              <span style={{ display: "flex", gap: 4 }}>
                <button type="button" onClick={() => wm.moveTask(u.t, u.from, d)} style={btn("ink", small)}>Here</button>
                <button type="button" onClick={() => wm.patchTask(u.from, u.t.id, { dropped: true })} style={btn("outline", { ...small, borderColor: C.line2 })}>Drop</button>
              </span>
            </div>
          ))}
        </div>
      )}
      {metrics.length > 0 && (
        <div style={section({ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 })}>
          {metrics.map(m => (
            <label key={m.id} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600, color: C.ink2, minWidth: 0 }}>
              {m.label}
              <NumField value={day.metrics?.[m.id]} placeholder={m.unit || "0"} onSave={(v) => wm.updateDay(d, x => ({ ...x, metrics: { ...x.metrics, [m.id]: v } }))}
                style={field({ minHeight: 42, width: "100%" })} />
            </label>
          ))}
        </div>
      )}
      <div style={section({ gap: 8, borderBottom: 0, paddingBottom: 24 })}>
        <label htmlFor="wm-dnote" style={eyebrow}>Note</label>
        <textarea id="wm-dnote" value={day.note || ""} onChange={(e) => wm.updateDay(d, x => ({ ...x, note: e.target.value }))} placeholder="What happened? What got in the way?"
          style={field({ minHeight: 72, padding: "10px 12px", lineHeight: 1.5, resize: "vertical" })} />
      </div>
    </div>
  );
}

// ─── Week planner ─────────────────────────────────────────────────────────────
function WeekPanel({ wm, monday }) {
  const { today, config } = wm;
  const week = { ...EMPTY_WEEK, ...(wm.weeks[monday] || {}) };
  const sunday = addDays(monday, 6);
  const prev = addDays(monday, -7);
  const carry = ((wm.weeks[prev] || {}).targets || []).filter(t => !t.done && !t.carried);
  const own = week.targets.filter(t => !t.carried);
  const metrics = wm.weekMetrics(monday);
  const [ai, setAi] = useState({ loading: false, error: null });
  const setWeek = (fn) => wm.setWeek(monday, fn);
  const setReview = (patch) => setWeek(w => ({ ...w, review: { ...w.review, ...patch } }));
  const carryOver = () => {
    wm.setWeek(prev, w => ({ ...w, targets: w.targets.map(t => (!t.done && !t.carried ? { ...t, carried: true } : t)) }));
    setWeek(w => ({ ...w, targets: [...w.targets, ...carry.map(t => ({ id: uid(), text: t.text, done: false }))] }));
  };
  const review = async () => {
    setAi({ loading: true, error: null });
    const year = Number(monday.slice(0, 4));
    const q = quarterOf(monday);
    const payload = {
      week: `${shortDate(monday)} – ${shortDate(sunday)} ${year} (ISO week ${isoWeek(monday)})`,
      quarterGoals: wm.goals.filter(g => g.year === year && g.q === q).map(g => ({ goal: g.title, area: wm.areaOf(g.area).name, status: g.status, progress: wm.goalProgress(g).text })),
      weeklyTargets: week.targets.map(t => ({ target: t.text, done: !!t.done })),
      scoreboard: config.metrics.map(m => ({ metric: m.label, unit: m.unit, target: m.target, actual: m.agg === "sum" ? metrics[m.id].total : metrics[m.id].latest, aggregation: m.agg })),
      days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map(d => {
        const day = wm.getDay(d);
        const live = day.tasks.filter(isLive);
        return {
          date: longDate(d), rating: day.rating ? RATING[day.rating].name : null,
          completion: live.length ? `${live.filter(t => t.done).length}/${live.length}` : null,
          tasks: day.tasks.map(t => ({ task: t.text, done: !!t.done, pushedTimes: t.rolled || 0, pushedToLaterDay: !!t.movedTo, dropped: !!t.dropped })),
          note: day.note || undefined,
        };
      }),
      selfReview: week.review,
    };
    try {
      const res = await fetch("/api/claude", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          max_tokens: 16000,
          output_config: { effort: "low" },
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          system: AI_SYSTEM,
          messages: [{ role: "user", content: JSON.stringify(payload, null, 1) }],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.stop_reason === "refusal") throw new Error("The model declined to review this week.");
      const text = (data.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim();
      if (!text) throw new Error("Empty response");
      setWeek(w => ({ ...w, ai: { text, at: Date.now() } }));
      setAi({ loading: false, error: null });
    } catch (e) {
      setAi({ loading: false, error: e.message });
    }
  };
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={section({ padding: "20px 70px 16px 22px", gap: 4 })}>
        <span style={eyebrow}>{shortDate(monday)} – {shortDate(sunday)}{mondayOf(today) === monday ? " · This week" : ""}</span>
        <h2 style={{ ...h2, fontSize: 30, lineHeight: 1.05 }}>Week {isoWeek(monday)}</h2>
      </div>
      <div style={section({ gap: 6 })}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <span style={eyebrow}>Week goals</span>
          <span style={{ fontSize: 12, color: C.ink2 }}>{own.filter(t => t.done).length} / {own.length}</span>
        </div>
        {week.targets.length === 0 && <span style={{ fontSize: 14, color: C.ink2 }}>No goals yet. What would make this week a win?</span>}
        {week.targets.map(t => (
          <div key={t.id} style={{ display: "grid", gridTemplateColumns: "22px 1fr 32px", gap: 8, alignItems: "center", minHeight: 42 }}>
            <input type="checkbox" aria-label={`Done: ${t.text}`} checked={!!t.done} disabled={!!t.carried} style={{ width: 18, height: 18, margin: 0 }}
              onChange={() => setWeek(w => ({ ...w, targets: w.targets.map(x => (x.id === t.id ? { ...x, done: !x.done } : x)) }))} />
            <span style={{ fontSize: 14, lineHeight: 1.35, fontWeight: 600, color: t.done || t.carried ? C.muted : C.ink, textDecoration: t.done ? "line-through" : "none", overflowWrap: "anywhere" }}>
              {t.text}{t.carried && <span style={{ fontSize: 12, fontWeight: 500 }}>  → week {isoWeek(addDays(monday, 7))}</span>}
            </span>
            <IconBtn label={`Remove goal: ${t.text}`} onClick={() => setWeek(w => ({ ...w, targets: w.targets.filter(x => x.id !== t.id) }))} />
          </div>
        ))}
        {carry.length > 0 && (
          <button type="button" onClick={carryOver} style={btn("outline", { borderStyle: "dashed", borderColor: C.faint })}>
            Carry {carry.length} unfinished {carry.length === 1 ? "goal" : "goals"} from week {isoWeek(prev)}
          </button>
        )}
        <AddForm placeholder="Add a goal for this week" label="New week goal" onAdd={(text) => setWeek(w => ({ ...w, targets: [...w.targets, { id: uid(), text, done: false }] }))} />
      </div>
      {config.metrics.length > 0 && (
        <div style={section({ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 })}>
          {config.metrics.map(m => {
            const v = m.agg === "sum" ? metrics[m.id].total : metrics[m.id].latest;
            return (
              <div key={m.id} style={{ display: "flex", flexDirection: "column", gap: 4, padding: 10, borderRadius: 12, background: C.wash2, minWidth: 0 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: C.ink2 }}>{m.label}</span>
                <span style={{ fontFamily: DISPLAY, fontSize: 20, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
                  {m.agg === "sum" || v != null ? fmt(v) : "—"}{m.target != null && <span style={{ fontSize: 12, fontWeight: 500, color: C.ink2 }}> / {fmt(m.target)}</span>}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <div style={section()}>
        <span style={eyebrow}>Score the week, honestly</span>
        <div role="radiogroup" aria-label="Week score" style={{ display: "grid", gridTemplateColumns: "repeat(10, minmax(0, 1fr))", gap: 3 }}>
          {Array.from({ length: 10 }, (_, i) => i + 1).map(s => {
            const on = week.review?.score === s;
            return (
              <button key={s} type="button" role="radio" aria-checked={on} onClick={() => setReview({ score: on ? null : s })}
                style={{ minHeight: 40, padding: 0, borderRadius: 8, border: on ? 0 : `1px solid ${C.line2}`, background: on ? C.ink : C.white, color: on ? C.white : C.ink, fontFamily: DISPLAY, fontSize: 14, fontWeight: 700, cursor: "pointer" }}>{s}</button>
            );
          })}
        </div>
        {[["worked", "What worked", true], ["didnt", "What didn't, and why", true], ["next", "One change for next week", false]].map(([k, name, multi]) => (
          <div key={k} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor={`wm-w-${k}`} style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>{name}</label>
            {multi
              ? <textarea id={`wm-w-${k}`} value={week.review?.[k] || ""} onChange={(e) => setReview({ [k]: e.target.value })} style={field({ minHeight: 56, padding: "8px 10px", resize: "vertical" })} />
              : <input id={`wm-w-${k}`} value={week.review?.[k] || ""} onChange={(e) => setReview({ [k]: e.target.value })} style={field()} />}
          </div>
        ))}
      </div>
      <div style={section({ gap: 8, borderBottom: 0, paddingBottom: 24 })}>
        <button type="button" disabled={ai.loading} onClick={review} style={btn("ink", { minHeight: 46, ...disabled(ai.loading) })}>
          {ai.loading ? "Reading your week…" : week.ai ? "Review my week again" : "Review my week with Claude"}
        </button>
        {!week.ai && !ai.error && <span style={{ fontSize: 12, lineHeight: 1.45, color: C.ink2 }}>Sends this week's goals, tasks, scoreboard and review for a blunt read on where plan and output diverged.</span>}
        {ai.error && <span role="alert" style={{ fontSize: 13, color: C.danger }}>Couldn't get a review: {ai.error}</span>}
        {week.ai && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: 12, background: C.wash2, borderRadius: 12 }}>
            <span style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{week.ai.text}</span>
            <span style={{ fontSize: 11, color: C.muted }}>{new Date(week.ai.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Big picture: one week, lanes down the side, days across ──────────────────
function BigPicture({ wm, ym, monday, mondays, pickMonday, stepWeek }) {
  const { today } = wm;
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const week = { ...EMPTY_WEEK, ...(wm.weeks[monday] || {}) };
  const baseLanes = wm.weekLanes(monday, ym);
  const unscheduled = week.unscheduled || [];
  const dayData = days.map(d => wm.getDay(d));
  const [moving, setMoving] = useState(null);         // { kind: "d" | "u", date?, id, text }
  const [addingCell, setAddingCell] = useState(null); // "laneId|date"
  const [editingTarget, setEditingTarget] = useState(null);
  const [draft, setDraft] = useState("");
  const [addingLane, setAddingLane] = useState(false);
  const [copied, setCopied] = useState(null);

  useEffect(() => { setMoving(null); setAddingCell(null); setEditingTarget(null); setCopied(null); setAddingLane(false); }, [monday]);
  // A new week starts with the month's default lanes
  useEffect(() => {
    if (!wm.weeks[monday]?.lanes && wm.monthLanes(ym).length) {
      wm.setWeek(monday, w => ({ ...w, lanes: w.lanes || wm.monthLanes(ym).map(l => ({ id: l.id, name: l.name, target: "" })) }));
    }
  }, [monday, ym, wm.store.rev]); // eslint-disable-line react-hooks/exhaustive-deps

  const lanes = [...baseLanes];
  const laneIds = new Set(lanes.map(l => l.id));
  const ensure = (id, date) => { if (id && !laneIds.has(id)) { laneIds.add(id); lanes.push({ id, name: wm.laneName(id, date), target: "" }); } };
  dayData.forEach((day, i) => day.tasks.forEach(t => { if (isLive(t)) ensure(t.lane, days[i]); }));
  unscheduled.forEach(u => ensure(u.lane, monday));

  const tasksIn = (laneId, i) => dayData[i].tasks.filter(t => isLive(t) && t.lane === laneId);
  const perDay = days.map((_, i) => dayData[i].tasks.filter(t => isLive(t) && t.lane && laneIds.has(t.lane)).length);
  const setThisWeek = (fn) => wm.setWeek(monday, fn);
  const withLane = (list, lane) => (list.some(l => l.id === lane.id) ? list : [...list, { id: lane.id, name: lane.name, target: "" }]);

  const placeAt = (lane, date) => {
    const m = moving;
    setMoving(null);
    if (m.kind === "d") {
      const task = wm.getDay(m.date).tasks.find(t => t.id === m.id);
      if (!task) return;
      if (date) wm.relocateTask(task, m.date, date, lane.id);
      else {
        wm.updateDay(m.date, x => ({ ...x, tasks: x.tasks.filter(t => t.id !== task.id) }));
        setThisWeek(w => ({ ...w, unscheduled: [...(w.unscheduled || []), { id: task.id, text: task.text, lane: lane.id, done: !!task.done, area: task.area, ...(task.importKey ? { importKey: task.importKey } : {}) }] }));
      }
    } else {
      const item = unscheduled.find(u => u.id === m.id);
      if (!item) return;
      if (date) {
        setThisWeek(w => ({ ...w, unscheduled: (w.unscheduled || []).filter(u => u.id !== item.id) }));
        wm.updateDay(date, x => ({ ...x, tasks: [...x.tasks, { id: item.id, text: item.text, area: item.area || "business", done: !!item.done, lane: lane.id, ...(item.importKey ? { importKey: item.importKey } : {}) }] }));
      } else {
        setThisWeek(w => ({ ...w, unscheduled: (w.unscheduled || []).map(u => (u.id === item.id ? { ...u, lane: lane.id } : u)) }));
      }
    }
  };
  const deleteMoving = () => {
    const m = moving;
    setMoving(null);
    if (m.kind === "d") wm.updateDay(m.date, x => ({ ...x, tasks: x.tasks.filter(t => t.id !== m.id) }));
    else setThisWeek(w => ({ ...w, unscheduled: (w.unscheduled || []).filter(u => u.id !== m.id) }));
  };
  const pushMoving = () => {
    const m = moving;
    setMoving(null);
    const task = wm.getDay(m.date).tasks.find(t => t.id === m.id);
    if (task) wm.relocateTask(task, m.date, addDays(m.date, 1), task.lane);
  };

  // Unfinished lane work from last week
  const prevMonday = addDays(monday, -7);
  const prevWeek = wm.weeks[prevMonday] || {};
  const leftovers = [];
  Array.from({ length: 7 }, (_, i) => addDays(prevMonday, i)).forEach(d => wm.getDay(d).tasks.forEach(t => { if (t.lane && !t.done && isLive(t)) leftovers.push({ t, d }); }));
  (prevWeek.unscheduled || []).forEach(u => { if (!u.done) leftovers.push({ u }); });
  const copyLeftovers = () => {
    const prevLanes = prevWeek.lanes || [];
    setThisWeek(w => {
      let list = w.lanes || baseLanes;
      leftovers.forEach(x => {
        const id = x.t ? x.t.lane : x.u.lane;
        list = withLane(list, prevLanes.find(l => l.id === id) || { id, name: wm.laneName(id, prevMonday) });
      });
      return { ...w, lanes: list };
    });
    leftovers.forEach(x => {
      if (x.t) wm.moveTask(x.t, x.d, monday);
      else {
        wm.setWeek(prevMonday, w => ({ ...w, unscheduled: (w.unscheduled || []).filter(u => u.id !== x.u.id) }));
        wm.updateDay(monday, day => ({ ...day, tasks: [...day.tasks, { id: x.u.id, text: x.u.text, area: x.u.area || "business", done: false, lane: x.u.lane, ...(x.u.importKey ? { importKey: x.u.importKey } : {}) }] }));
      }
    });
    setCopied(leftovers.length);
  };

  const hints = [];
  const idle = lanes.filter(l => l.target && !days.some((_, i) => tasksIn(l.id, i).length));
  if (idle.length) idle.forEach(l => hints.push({ t: `${title1(l.name)} has a target but isn't on any day`, bad: true }));
  else hints.push({ t: "Every lane with a target is on at least one day", bad: false });
  const heavy = days.filter((d, i) => perDay[i] >= 4 && wm.dwHours(d) <= 2);
  hints.push(heavy.length
    ? { t: `${heavy.length} ${heavy.length === 1 ? "day carries" : "days carry"} 4+ tasks on 2h of business time: ${heavy.map(d => WEEKDAYS[weekdayIx(d)].slice(0, 3)).join(", ")}`, bad: true }
    : { t: "No weekday is overloaded", bad: false });
  hints.push(perDay[6] <= 1 ? { t: "Sunday stays light", bad: false } : { t: `Sunday has ${perDay[6]} tasks`, bad: true });

  const chip = (task, where) => {
    const isMoving = moving && moving.id === task.id;
    const toggle = () => (where.kind === "d"
      ? wm.patchTask(where.date, task.id, { done: !task.done })
      : setThisWeek(w => ({ ...w, unscheduled: (w.unscheduled || []).map(u => (u.id === task.id ? { ...u, done: !u.done } : u)) })));
    return (
      <div key={task.id} style={{ display: "grid", gridTemplateColumns: "16px 1fr", gap: 6, alignItems: "start", padding: 7, borderRadius: 8, background: task.done ? C.mist : C.wash2, border: isMoving ? `2px solid ${C.ink}` : `1px ${where.kind === "u" ? "dashed" : "solid"} ${task.done ? C.mistLine : C.line2}` }}>
        <input type="checkbox" aria-label={`Done: ${task.text}`} checked={!!task.done} onChange={toggle} style={{ width: 14, height: 14, margin: "2px 0 0" }} />
        <button type="button" aria-pressed={isMoving} aria-label={`Move ${task.text}`}
          onClick={() => { setMoving(isMoving ? null : { ...where, id: task.id, text: task.text }); setAddingCell(null); setEditingTarget(null); }}
          style={{ padding: 0, border: 0, background: "transparent", textAlign: "left", fontSize: 12, fontWeight: 600, lineHeight: 1.3, cursor: "pointer", color: task.done ? C.muted : C.ink, textDecoration: task.done ? "line-through" : "none", overflowWrap: "anywhere", minWidth: 0 }}>
          {task.text}{task.rolled ? `  ↻${task.rolled}` : ""}
        </button>
      </div>
    );
  };
  const dropHere = (lane, date, isSource) => (moving && !isSource ? (
    <button type="button" onClick={() => placeAt(lane, date)} style={{ minHeight: 32, borderRadius: 8, border: `2px dashed ${C.ink}`, background: C.mist, fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
      {date ? "Move here" : "Not on a day"}
    </button>
  ) : null);
  const addTask = (lane, date) => {
    const v = draft.trim();
    if (v) wm.updateDay(date, x => ({ ...x, tasks: [...x.tasks, { id: uid(), text: v, area: "business", done: false, lane: lane.id }] }));
    setAddingCell(null);
    setDraft("");
  };
  const saveTarget = (lane) => {
    const v = draft.trim();
    setThisWeek(w => {
      const list = w.lanes || baseLanes;
      return { ...w, lanes: list.some(l => l.id === lane.id) ? list.map(l => (l.id === lane.id ? { ...l, target: v } : l)) : [...list, { id: lane.id, name: lane.name, target: v }] };
    });
    setEditingTarget(null);
    setDraft("");
  };

  const cols = "220px repeat(7, minmax(0, 1fr))";
  const mini = { minWidth: 0, minHeight: 34, padding: "0 8px", borderRadius: 8, border: `1px solid ${C.ink}`, fontSize: 13 };
  return (<>
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: "10px 16px" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={eyebrow}>{MONTHS[Number(ym.slice(5)) - 1]} big picture</span>
        <h2 style={{ ...h2, fontSize: 32, lineHeight: 1 }}>Week {isoWeek(monday)} · {shortDate(monday)} – {shortDate(days[6])}</h2>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <div role="group" aria-label="Week" style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {mondays.map(mon => {
            const on = mon === monday;
            return (
              <button key={mon} type="button" aria-pressed={on} onClick={() => pickMonday(mon)}
                style={{ minHeight: 36, padding: "0 12px", borderRadius: 999, border: on ? `1.5px solid ${C.ink}` : `1px solid ${C.line2}`, background: on ? C.ink : C.white, color: on ? C.white : C.ink, fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
                Wk {isoWeek(mon)}{mondayOf(today) === mon ? " · now" : ""}
              </button>
            );
          })}
        </div>
        <StepBtn left label="Previous week" onClick={() => stepWeek(-1)} />
        <StepBtn label="Next week" onClick={() => stepWeek(1)} />
        <button type="button" disabled={!leftovers.length || copied != null} onClick={copyLeftovers} style={btn("outline", { minHeight: 36, fontSize: 13, ...disabled(!leftovers.length && copied == null) })}>
          {copied != null ? `Copied ${copied} unfinished from week ${isoWeek(prevMonday)}` : leftovers.length ? `Copy ${leftovers.length} unfinished from week ${isoWeek(prevMonday)}` : `Nothing unfinished in week ${isoWeek(prevMonday)}`}
        </button>
      </div>
    </div>
    <span style={{ fontSize: 14, lineHeight: 1.5, color: C.ink2, maxWidth: 920 }}>
      Nothing is locked: tap a task to move it to another day or lane, tap a target to rewrite it, and add or tick things off whenever the week changes. Every task here shows up on that day in Calendar.
    </span>
    {moving && (
      <div role="status" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, padding: "10px 14px", borderRadius: 14, background: C.ink, color: C.white }}>
        <span style={{ fontSize: 14, fontWeight: 700, flex: "1 1 260px" }}>Moving "{moving.text}". Tap any cell to put it there.</span>
        {moving.kind === "d" && <button type="button" onClick={pushMoving} style={btn("white", { minHeight: 36 })}>Push to next day</button>}
        <button type="button" onClick={deleteMoving} style={btn("outline", { minHeight: 36, color: C.white, borderColor: "rgba(255,255,255,.5)" })}>Delete</button>
        <button type="button" onClick={() => setMoving(null)} style={btn("outline", { minHeight: 36, color: C.white, borderColor: "rgba(255,255,255,.5)" })}>Cancel</button>
      </div>
    )}
    <div style={{ overflowX: "auto" }}>
      <div style={{ minWidth: 1080, borderTop: `2px solid ${C.ink}` }}>
        <div style={{ display: "grid", gridTemplateColumns: cols, borderBottom: `1px solid ${C.ink}` }}>
          <span style={{ padding: 10, fontSize: 12, fontWeight: 700 }}>Lane · week target</span>
          {days.map((d, i) => (
            <span key={d} style={{ padding: 10, display: "flex", flexDirection: "column", gap: 2, background: d === today ? C.mist : "transparent" }}>
              <span style={{ fontSize: 12, fontWeight: 700 }}>{WEEKDAYS[i].slice(0, 3)} {fromKey(d).getDate()}{monthOf(d) !== ym ? ` ${MON3[fromKey(d).getMonth()]}` : ""}{d === today ? " · today" : ""}</span>
              <span style={{ fontSize: 11, color: perDay[i] >= 4 ? C.danger : C.muted }}>{perDay[i]} {perDay[i] === 1 ? "task" : "tasks"} · {fmt(wm.dwHours(d))}h</span>
            </span>
          ))}
        </div>
        {lanes.length === 0 && <div style={{ padding: 16, fontSize: 14, color: C.ink2, borderBottom: `1px solid ${C.line}` }}>No lanes for {MONTHS[Number(ym.slice(5)) - 1]} yet. Add one below, or set the month's lanes in Setup.</div>}
        {lanes.map(lane => {
          const onDays = days.filter((_, i) => tasksIn(lane.id, i).length).length;
          let laneDone = 0, laneTotal = 0;
          days.forEach((_, i) => tasksIn(lane.id, i).forEach(t => { laneTotal++; if (t.done) laneDone++; }));
          const waiting = unscheduled.filter(u => u.lane === lane.id);
          const editing = editingTarget === lane.id;
          return (
            <div key={lane.id} style={{ display: "grid", gridTemplateColumns: cols, borderBottom: `1px solid ${C.line}` }}>
              <div style={{ background: C.wash2, padding: 12, display: "flex", flexDirection: "column", gap: 4, minWidth: 0, borderRight: `1px solid ${C.line}` }}>
                <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".06em", textTransform: "uppercase", color: C.ink2 }}>{lane.name}{lane.weekOnly ? " · this week" : ""}</span>
                {editing ? (
                  <form onSubmit={(e) => { e.preventDefault(); saveTarget(lane); }} style={{ display: "flex", gap: 4 }}>
                    <input aria-label={`Week target for ${lane.name}`} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setEditingTarget(null); }} style={{ ...mini, flex: 1, fontWeight: 700 }} />
                    <button type="submit" style={btn("ink", { minHeight: 34, padding: "0 10px", fontSize: 12 })}>OK</button>
                  </form>
                ) : (
                  <button type="button" onClick={() => { setEditingTarget(lane.id); setDraft(lane.target || ""); setMoving(null); setAddingCell(null); }}
                    style={{ padding: 0, border: 0, background: "transparent", textAlign: "left", fontFamily: DISPLAY, fontSize: 15, fontWeight: 700, lineHeight: 1.3, cursor: "text", color: lane.target ? C.ink : C.muted, overflowWrap: "anywhere" }}>
                    {lane.target || "Tap to set a target"}
                  </button>
                )}
                <span style={{ fontSize: 11, fontWeight: 600, color: onDays === 0 ? C.danger : C.ink2 }}>
                  {onDays === 0 ? "Not on any day yet" : `On ${onDays} ${onDays === 1 ? "day" : "days"} · ${laneDone}/${laneTotal} done`}
                </span>
                {(waiting.length > 0 || moving?.kind === "d") && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                    {waiting.length > 0 && <span style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>Not on a day yet · {waiting.length}</span>}
                    {waiting.map(u => chip(u, { kind: "u" }))}
                    {dropHere(lane, null, false)}
                  </div>
                )}
              </div>
              {days.map((d, i) => {
                const cellKey = `${lane.id}|${d}`;
                const adding = addingCell === cellKey;
                const isSource = moving?.kind === "d" && moving.date === d && tasksIn(lane.id, i).some(t => t.id === moving.id);
                return (
                  <div key={d} style={{ padding: 8, minHeight: 88, display: "flex", flexDirection: "column", gap: 6, minWidth: 0, borderRight: `1px solid ${C.line}`, background: i >= 5 ? C.wash2 : C.white }}>
                    {tasksIn(lane.id, i).map(t => chip(t, { kind: "d", date: d }))}
                    {dropHere(lane, d, isSource)}
                    {adding && (
                      <form onSubmit={(e) => { e.preventDefault(); addTask(lane, d); }} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <input aria-label={`New task for ${lane.name} on ${longDate(d)}`} autoFocus placeholder="Task" value={draft} onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Escape") setAddingCell(null); }} style={{ ...mini, fontSize: 12 }} />
                        <button type="submit" style={btn("ink", { minHeight: 30, fontSize: 12 })}>Add</button>
                      </form>
                    )}
                    {!moving && !adding && (
                      <button type="button" aria-label={`Add a task for ${lane.name} on ${longDate(d)}`} onClick={() => { setAddingCell(cellKey); setDraft(""); setEditingTarget(null); }}
                        style={{ alignSelf: "center", marginTop: "auto", width: 30, height: 30, borderRadius: 999, border: `1px dashed ${C.line2}`, background: "transparent", color: C.muted, fontSize: 16, cursor: "pointer", padding: 0 }}>+</button>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
        {dayData.some(day => day.tasks.some(t => t.routineId && isLive(t))) && (
          <div style={{ display: "grid", gridTemplateColumns: cols, borderBottom: `1px solid ${C.line}`, background: C.wash2 }}>
            <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 4, borderRight: `1px solid ${C.line}` }}>
              <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".06em", color: C.ink2 }}>ROUTINE</span>
              <span style={{ fontSize: 12, lineHeight: 1.4, color: C.ink2 }}>From Setup. Change it there and every day ahead updates.</span>
            </div>
            {days.map((d, i) => (
              <div key={d} style={{ padding: 8, display: "flex", flexDirection: "column", gap: 4, minWidth: 0, borderRight: `1px solid ${C.line}` }}>
                {dayData[i].tasks.filter(t => t.routineId && isLive(t)).map(t => (
                  <label key={t.id} style={{ display: "grid", gridTemplateColumns: "16px 1fr", gap: 6, alignItems: "start", fontSize: 11, lineHeight: 1.3, fontWeight: 600, color: t.done ? C.muted : C.ink2, textDecoration: t.done ? "line-through" : "none", cursor: "pointer" }}>
                    <input type="checkbox" checked={!!t.done} onChange={() => wm.patchTask(d, t.id, { done: !t.done })} style={{ width: 14, height: 14, margin: "1px 0 0" }} />
                    <span style={{ overflowWrap: "anywhere" }}>{t.text}</span>
                  </label>
                ))}
              </div>
            ))}
          </div>
        )}
        <div style={{ padding: "10px 12px" }}>
          {addingLane ? (
            <form onSubmit={(e) => { e.preventDefault(); const v = draft.trim(); if (v) setThisWeek(w => ({ ...w, lanes: [...(w.lanes || baseLanes), { id: uid(), name: v, target: "", weekOnly: true }] })); setAddingLane(false); setDraft(""); }}
              style={{ display: "flex", gap: 6, maxWidth: 440 }}>
              <input aria-label="New lane name" autoFocus placeholder="Lane name, e.g. Content" value={draft} onChange={(e) => setDraft(e.target.value)} style={{ ...mini, flex: 1, minHeight: 38 }} />
              <button type="submit" style={btn("ink", { minHeight: 38, fontSize: 13 })}>Add lane</button>
              <button type="button" onClick={() => setAddingLane(false)} style={btn("ghost", { minHeight: 38, fontSize: 13 })}>Cancel</button>
            </form>
          ) : (
            <button type="button" onClick={() => { setAddingLane(true); setDraft(""); setMoving(null); }}
              style={{ minHeight: 34, padding: "0 12px", borderRadius: 999, border: `1px dashed ${C.faint}`, background: "transparent", fontSize: 13, fontWeight: 600, color: C.ink2, cursor: "pointer" }}>
              + Add a lane for this week
            </button>
          )}
        </div>
      </div>
    </div>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(420px, 100%), 1fr))", gap: 32 }}>
      <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h2 style={{ ...h2, fontSize: 20 }}>How the week looks right now</h2>
        <span style={{ fontSize: 12, color: C.ink2 }}>Hints, not rules. They update as you move things.</span>
        {hints.map(h => (
          <span key={h.t} style={{ display: "flex", gap: 8, fontSize: 14, fontWeight: 600, color: h.bad ? C.danger : C.ink }}>
            <span aria-hidden="true">{h.bad ? "!" : "✓"}</span>{h.t}
          </span>
        ))}
      </section>
      <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <label htmlFor="wm-thoughts" style={{ ...h2, fontSize: 20 }}>Thoughts</label>
        <textarea id="wm-thoughts" value={week.thoughts || ""} onChange={(e) => setThisWeek(w => ({ ...w, thoughts: e.target.value }))}
          placeholder="What changed this week, and was it in your control?" style={field({ minHeight: 92, padding: "10px 12px", lineHeight: 1.5, resize: "vertical" })} />
      </section>
    </div>
  </>);
}

// ─── Big Picture CSV import ───────────────────────────────────────────────────
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// Row 1 holds month names, row 2 up to five lane names under each month, then
// "Week N" rows with one task per lane cell. "Thoughts: …" cells become the
// week's thoughts. Items land under "Not on a day yet" in their week.
function importBigPicture(wm, text, year) {
  const rows = parseCsv(text);
  if (rows.length < 3) throw new Error("This file doesn't look like the Big Picture sheet.");
  const monthCols = {};
  rows[0].forEach((cell, col) => {
    const m = MONTHS.findIndex(name => name.toUpperCase() === cell.trim().toUpperCase());
    if (m >= 0 && monthCols[m] == null) monthCols[m] = col;
  });
  if (!Object.keys(monthCols).length) throw new Error("No month names found in the first row.");

  const lanesByMonth = { ...(wm.config.lanesByMonth || {}) };
  const laneCols = {};
  let lanesSet = 0;
  Object.entries(monthCols).forEach(([m, col]) => {
    const ym = `${year}-${pad(Number(m) + 1)}`;
    const existing = lanesByMonth[ym] || [];
    const used = new Set();
    const lanes = [0, 1, 2, 3, 4].map(k => {
      const name = (rows[1][col + k] || "").trim();
      if (!name) return null;
      let id = slug(name);
      const match = existing.find(l => l.id === id || slug(l.name) === id);
      if (match) return match;
      while (used.has(id)) id += "-2";
      used.add(id);
      return { id, name: name.replace(/\s+/g, " ") };
    });
    laneCols[m] = lanes;
    if (!existing.length && lanes.some(Boolean)) { lanesByMonth[ym] = lanes.filter(Boolean); lanesSet++; }
  });

  const weeks = { ...wm.store.get(K_WEEKS, {}) };
  const weekOf = (mon) => (weeks[mon] = { ...EMPTY_WEEK, ...(weeks[mon] || {}) });
  let added = 0, skipped = 0, weekNo = null;
  const seen = {};
  for (let r = 2; r < rows.length; r++) {
    const row = rows[r];
    if (row.some(c => /^\s*teammate/i.test(c || ""))) break;
    const wk = /^\s*week\s*(\d+)/i.exec(row[0] || "");
    if (wk) weekNo = Number(wk[1]);
    if (!weekNo) continue;
    Object.entries(monthCols).forEach(([m, col]) => {
      const ym = `${year}-${pad(Number(m) + 1)}`;
      const mon = addDays(mondayOf(`${ym}-01`), 7 * (weekNo - 1));
      for (let k = 0; k < 5; k++) {
        const cell = (row[col + k] || "").trim();
        const lane = laneCols[m][k];
        if (!cell) continue;
        const w = weekOf(mon);
        if (/^thoughts:/i.test(cell)) {
          const thought = cell.replace(/^thoughts:\s*/i, "");
          if ((w.thoughts || "").includes(thought)) skipped++;
          else { w.thoughts = w.thoughts ? `${w.thoughts}\n${thought}` : thought; added++; }
          continue;
        }
        if (!lane) continue;
        const base = `csv:${ym}:w${weekNo}:${lane.id}:${cell}`;
        seen[base] = (seen[base] || 0) + 1;
        const importKey = seen[base] > 1 ? `${base}#${seen[base]}` : base;
        const already = Array.from({ length: 7 }, (_, i) => wm.getDay(addDays(mon, i))).some(day => day.tasks.some(t => t.importKey === importKey))
          || (w.unscheduled || []).some(u => u.importKey === importKey);
        if (already) { skipped++; continue; }
        if (!w.lanes) w.lanes = (lanesByMonth[ym] || []).map(l => ({ id: l.id, name: l.name, target: "" }));
        if (!w.lanes.some(l => l.id === lane.id)) w.lanes = [...w.lanes, { id: lane.id, name: lane.name, target: "" }];
        w.unscheduled = [...(w.unscheduled || []), { id: uid(), text: cell, lane: lane.id, done: false, area: "business", importKey }];
        added++;
      }
    });
  }
  wm.setConfig({ lanesByMonth });
  wm.store.set(K_WEEKS, weeks);
  return { added, skipped, lanesSet };
}

// ─── Setup ────────────────────────────────────────────────────────────────────
function LanesEditor({ wm }) {
  const year = Number(wm.today.slice(0, 4));
  const [ym, setYm] = useState(monthOf(wm.today));
  const lanes = wm.monthLanes(ym);
  const save = (next) => wm.setConfig({ lanesByMonth: { ...(wm.config.lanesByMonth || {}), [ym]: next } });
  const options = [];
  for (let y = year - 1; y <= year + 1; y++) for (let m = 1; m <= 12; m++) options.push(`${y}-${pad(m)}`);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, color: C.ink2 }}>
        Month
        <select value={ym} onChange={(e) => setYm(e.target.value)} style={field({ minHeight: 40, padding: "0 8px", fontSize: 14 })}>
          {options.map(o => <option key={o} value={o}>{MONTHS[Number(o.slice(5)) - 1]} {o.slice(0, 4)}</option>)}
        </select>
      </label>
      {lanes.length === 0 && <span style={{ fontSize: 14, color: C.muted }}>No lanes for this month yet.</span>}
      {lanes.map((l, i) => (
        <div key={l.id} style={{ display: "grid", gridTemplateColumns: "24px minmax(0, 1fr) 40px", gap: 8, alignItems: "center" }}>
          <span style={{ fontFamily: DISPLAY, fontWeight: 700, color: C.greenText }}>{i + 1}</span>
          <input aria-label={`Lane ${i + 1} name`} value={l.name} onChange={(e) => save(lanes.map(x => (x.id === l.id ? { ...x, name: e.target.value } : x)))} style={field({ minHeight: 40, fontWeight: 600 })} />
          <IconBtn size={40} label={`Remove lane ${l.name}`} onClick={() => save(lanes.filter(x => x.id !== l.id))} />
        </div>
      ))}
      {lanes.length < 5
        ? <AddForm compact placeholder="Add a lane, e.g. Sales" label="New lane" onAdd={(name) => { let id = slug(name); while (lanes.some(l => l.id === id)) id += "-2"; save([...lanes, { id, name }]); }} />
        : <span style={{ fontSize: 13, color: C.muted }}>Five lanes is the limit for a month. Add extra ones per week in Big picture.</span>}
    </div>
  );
}

function SetupView({ wm, focus }) {
  const { config, today, areas } = wm;
  const fileRef = useRef(null);
  const csvRef = useRef(null);
  const [note, setNote] = useState(null);
  const [active, setActive] = useState(focus || "routine");
  useEffect(() => { if (focus) document.getElementById(`wm-s-${focus}`)?.scrollIntoView({ block: "start" }); }, [focus]);
  const jump = (k) => (e) => { e.preventDefault(); setActive(k); document.getElementById(`wm-s-${k}`)?.scrollIntoView({ behavior: "smooth", block: "start" }); };

  const activeRoutine = config.routine.filter(r => !r.end || r.end > today);
  const setRoutine = (next) => wm.setConfig({ routine: next });
  const patchRoutine = (id, patch) => setRoutine(config.routine.map(r => (r.id === id ? { ...r, ...patch } : r)));
  // Items already in use are ended today so past days keep their record
  const removeRoutine = (item) => setRoutine(item.start && item.start < today
    ? config.routine.map(r => (r.id === item.id ? { ...r, end: today } : r))
    : config.routine.filter(r => r.id !== item.id));
  const groups = [];
  areas.forEach(a => { const items = activeRoutine.filter(r => sameArea(r.area, a.id)); if (items.length) groups.push({ a, items }); });
  const other = activeRoutine.filter(r => !areas.some(a => sameArea(a.id, r.area)));
  if (other.length) groups.push({ a: { id: "other", tag: "OTHER", name: "Other" }, items: other });

  const patchMetric = (id, patch) => wm.setConfig({ metrics: config.metrics.map(m => (m.id === id ? { ...m, ...patch } : m)) });
  const patchArea = (id, patch) => wm.setConfig({ areas: areas.map(a => (a.id === id ? { ...a, ...patch } : a)) });

  const exportBackup = () => {
    const data = {};
    try {
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(P)) data[k] = ls.get(k); }
    } catch { /* storage blocked */ }
    const blob = new Blob([JSON.stringify({ app: "war-map", version: 1, exportedAt: new Date().toISOString(), data }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `war-map-${today}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setNote({ ok: true, text: "Backup exported." });
  };
  // Days and settings merge into what's here (routine items match by id);
  // goals, weeks and months are replaced by the file's copy.
  const importBackup = async (file) => {
    try {
      const parsed = JSON.parse(await file.text());
      const data = parsed?.data;
      const keys = data && typeof data === "object" ? Object.keys(data).filter(k => k.startsWith(P)) : [];
      if (!keys.length) throw new Error("No War Map data in this file.");
      keys.forEach(k => {
        let value = data[k];
        if (k.startsWith(P + "days-")) value = { ...wm.store.get(k, {}), ...value };
        else if (k === K_CONFIG && value && typeof value === "object") {
          const current = wm.store.get(K_CONFIG, {});
          const incoming = value;
          value = { ...current, ...incoming };
          if (Array.isArray(incoming.routine)) {
            const byId = new Map(incoming.routine.map(r => [r.id, r]));
            const kept = (current.routine || []).map(r => byId.get(r.id) || r);
            const added = incoming.routine.filter(r => !(current.routine || []).some(c => c.id === r.id));
            value.routine = [...kept, ...added];
          }
        }
        wm.store.set(k, value);
      });
      setNote({ ok: true, text: `Imported ${keys.length} records. Days and settings were merged; goals, weeks and months were replaced.` });
    } catch (e) {
      setNote({ ok: false, text: e.message });
    }
  };
  const importCsv = async (file) => {
    try {
      const year = /(20\d\d)/.exec(file.name)?.[1];
      const r = importBigPicture(wm, await file.text(), Number(year || today.slice(0, 4)));
      setNote({ ok: true, text: `Big Picture imported: ${r.added} new ${r.added === 1 ? "item" : "items"}, ${r.skipped} already there. Lanes set for ${r.lanesSet} ${r.lanesSet === 1 ? "month" : "months"}. Items wait under "Not on a day yet" in each week.` });
    } catch (e) {
      setNote({ ok: false, text: e.message });
    }
  };

  const sections = [["routine", "Routine"], ["scoreboard", "Scoreboard"], ["ratings", "Day ratings"], ["areas", "Areas"], ["lanes", "Lanes"], ["rules", "Rules"], ["data", "Data"]];
  const card = (k, extra) => ({ id: `wm-s-${k}`, style: { border: `1px solid ${C.line}`, borderRadius: 16, padding: "clamp(18px, 3vw, 26px)", display: "flex", flexDirection: "column", gap: 14, scrollMarginTop: 16, minWidth: 0, ...extra } });
  const intro = { margin: 0, fontSize: 14, lineHeight: 1.5, color: C.ink2 };
  const th = { padding: 8, fontSize: 12, fontWeight: 700, textAlign: "left", color: C.muted };
  return (
    <main className="wm-wrap" style={{ paddingBlock: "32px 64px", display: "flex", flexWrap: "wrap", gap: 28, alignItems: "flex-start" }}>
      <nav aria-label="Setup sections" style={{ flex: "1 1 200px", display: "flex", flexDirection: "column", gap: 14 }}>
        <h1 style={{ margin: 0, fontFamily: DISPLAY, fontSize: 44, lineHeight: 1, fontWeight: 700, letterSpacing: "-.03em" }}>Setup</h1>
        <div style={{ display: "flex", flexWrap: "wrap", flexDirection: "column", gap: 2 }}>
          {sections.map(([k, name]) => (
            <a key={k} href={`#wm-s-${k}`} onClick={jump(k)} aria-current={active === k ? "true" : undefined}
              style={{ display: "flex", alignItems: "center", minHeight: 40, padding: "0 14px", borderRadius: 999, fontSize: 14, fontWeight: 600, textDecoration: "none", color: active === k ? C.white : C.ink, background: active === k ? C.ink : "transparent" }}>{name}</a>
          ))}
        </div>
      </nav>
      <div style={{ flex: "999 1 640px", minWidth: 0, display: "flex", flexDirection: "column", gap: 18 }}>
        <section {...card("routine", { gap: 16 })}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <h2 style={h2}>Daily routine</h2>
            <span style={{ fontSize: 13, color: C.ink2 }}>Added as tasks to today and every matching day ahead. They count toward the win.</span>
          </div>
          <div style={{ overflowX: "auto" }}>
            <div style={{ minWidth: 640, display: "flex", flexDirection: "column" }}>
              <div aria-hidden="true" style={{ display: "grid", gridTemplateColumns: "minmax(200px, 1fr) repeat(7, 40px) 40px", gap: 6, paddingBottom: 8, fontSize: 12, fontWeight: 700, color: C.muted }}>
                <span>Item</span>{["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i} style={{ textAlign: "center" }}>{d}</span>)}<span />
              </div>
              {groups.length === 0 && <span style={{ fontSize: 14, color: C.muted, padding: "12px 0", borderTop: `1px solid ${C.line}` }}>Nothing yet. Add the things you'd otherwise retype every day.</span>}
              {groups.map(({ a, items }) => (
                <div key={a.id} style={{ display: "flex", flexDirection: "column" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 0 6px", borderTop: `1px solid ${C.line}` }}>
                    <Tag>{a.tag}</Tag><span style={{ fontSize: 14, fontWeight: 700 }}>{a.name}</span>
                    <span style={{ fontSize: 12, color: C.muted }}>{items.length} {items.length === 1 ? "item" : "items"}</span>
                  </div>
                  {items.map(item => (
                    <div key={item.id} style={{ display: "grid", gridTemplateColumns: "minmax(200px, 1fr) repeat(7, 40px) 40px", gap: 6, alignItems: "center", padding: "3px 0" }}>
                      <input aria-label="Routine item" value={item.label} onChange={(e) => patchRoutine(item.id, { label: e.target.value })} style={field({ minHeight: 40, fontWeight: 600 })} />
                      {WEEKDAYS.map((w, i) => {
                        const on = !!item.days?.[i];
                        return (
                          <button key={w} type="button" aria-label={`${item.label} on ${w}`} aria-pressed={on}
                            onClick={() => patchRoutine(item.id, { days: WEEKDAYS.map((_, j) => (j === i ? !on : !!item.days?.[j])) })}
                            style={{ width: 40, height: 40, borderRadius: 10, cursor: "pointer", border: on ? 0 : `1px solid ${C.line2}`, background: on ? C.ink : C.white, color: C.white, fontSize: 14, fontWeight: 700, padding: 0 }}>
                            {on ? "✓" : ""}
                          </button>
                        );
                      })}
                      <IconBtn size={40} label={`Remove ${item.label}`} onClick={() => removeRoutine(item)} />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
          <div style={{ borderTop: `1px solid ${C.line}`, paddingTop: 16 }}>
            <AddForm placeholder="Add a routine item" label="New routine item" areas={areas} defaultArea="life"
              onAdd={(label, area) => setRoutine([...config.routine, { id: uid(), label, area, days: WEEKDAYS.map(() => true), start: today }])} />
          </div>
        </section>

        <section {...card("scoreboard")}>
          <h2 style={h2}>Scoreboard numbers</h2>
          <p style={intro}>Logged daily. Sum adds up across the week (hours, DMs). Latest keeps the last value (weight). Goals can update themselves from these.</p>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", minWidth: 640, borderCollapse: "collapse", fontSize: 14 }}>
              <thead><tr>
                <th style={{ ...th, paddingLeft: 0 }}>Name</th><th style={th}>Unit</th><th style={th}>Counts as</th><th style={th}>Weekly target</th><th style={th}>Better when</th>
                <th style={{ width: 40 }}><span className="wm-sr">Remove</span></th>
              </tr></thead>
              <tbody>
                {config.metrics.map(m => (
                  <tr key={m.id} style={{ borderTop: `1px solid ${C.line}` }}>
                    <td style={{ padding: "8px 8px 8px 0" }}><input aria-label="Name" value={m.label} onChange={(e) => patchMetric(m.id, { label: e.target.value })} style={field({ width: "100%", minHeight: 40, fontWeight: 600 })} /></td>
                    <td style={{ padding: 8 }}><input aria-label={`Unit for ${m.label}`} value={m.unit} placeholder="unit" onChange={(e) => patchMetric(m.id, { unit: e.target.value })} style={field({ width: 72, minHeight: 40 })} /></td>
                    <td style={{ padding: 8 }}>
                      <select aria-label={`Counts as for ${m.label}`} value={m.agg} onChange={(e) => patchMetric(m.id, { agg: e.target.value })} style={field({ minHeight: 40, padding: "0 8px", fontSize: 14 })}>
                        <option value="sum">Sum per week</option><option value="last">Latest value</option>
                      </select>
                    </td>
                    <td style={{ padding: 8 }}><NumField label={`Weekly target for ${m.label}`} value={m.target} placeholder="none" onSave={(v) => patchMetric(m.id, { target: v })} style={field({ width: 90, minHeight: 40, textAlign: "right" })} /></td>
                    <td style={{ padding: 8 }}>
                      <select aria-label={`Better when for ${m.label}`} value={m.dir} onChange={(e) => patchMetric(m.id, { dir: e.target.value })} style={field({ minHeight: 40, padding: "0 8px", fontSize: 14 })}>
                        <option value="up">Higher</option><option value="down">Lower</option>
                      </select>
                    </td>
                    <td><IconBtn size={40} label={`Remove ${m.label}`} onClick={() => wm.setConfig({ metrics: config.metrics.filter(x => x.id !== m.id) })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <AddForm placeholder="Add a number to track" label="New number" onAdd={(label) => wm.setConfig({ metrics: [...config.metrics, { id: uid(), label, unit: "", agg: "sum", target: null, dir: "up" }] })} />
          <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: `1px solid ${C.line}`, paddingTop: 16 }}>
            <span style={{ fontSize: 15, fontWeight: 700 }}>Business hours per weekday</span>
            <p style={intro}>What a day that isn't won costs you. Shown as "−4h" on the calendar, and counted as banked on the Month page when the day is won.</p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(40px, 64px))", gap: 6 }}>
              {WEEKDAYS.map((w, i) => (
                <label key={w} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 700, color: C.muted, textAlign: "center" }}>
                  {w.slice(0, 3)}<span className="wm-sr"> business hours</span>
                  <NumField value={config.deepWorkHours[i]} onSave={(v) => wm.setConfig({ deepWorkHours: config.deepWorkHours.map((h, j) => (j === i ? v ?? 0 : h)) })}
                    style={field({ minHeight: 40, padding: "0 4px", textAlign: "center", width: "100%" })} />
                </label>
              ))}
            </div>
          </div>
        </section>

        <section {...card("ratings")}>
          <h2 style={h2}>Day ratings</h2>
          <p style={intro}>Write down what earns each rating, so it's a standard and not a mood.</p>
          {RATINGS.map(r => (
            <div key={r.id} style={{ display: "grid", gridTemplateColumns: "14px minmax(120px, 200px) minmax(0, 1fr)", gap: 14, alignItems: "center", padding: "8px 0", borderTop: `1px solid ${C.line}` }}>
              <Swatch bg={r.bg} size={14} />
              <label htmlFor={`wm-r-${r.id}`} style={{ fontSize: 14, fontWeight: 700 }}>{r.name}</label>
              <input id={`wm-r-${r.id}`} value={config.ratingLabels?.[r.id] || ""} placeholder="What has to be true to earn this?"
                onChange={(e) => wm.setConfig({ ratingLabels: { ...(config.ratingLabels || {}), [r.id]: e.target.value } })} style={field({ minHeight: 40 })} />
            </div>
          ))}
        </section>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(340px, 100%), 1fr))", gap: 18, alignItems: "start" }}>
          <section {...card("areas", { gap: 12 })}>
            <h2 style={h2}>Areas</h2>
            <p style={intro}>Tagged with text, not colour, so they never clash with day ratings. The target is the year goal, and the default for side missions.</p>
            {areas.map(a => (
              <div key={a.id} style={{ display: "grid", gridTemplateColumns: "68px minmax(0, 1fr)", gap: "6px 8px", paddingTop: 10, borderTop: `1px solid ${C.line}` }}>
                <input aria-label={`${a.name} tag`} value={a.tag} onChange={(e) => patchArea(a.id, { tag: e.target.value.toUpperCase().slice(0, 5) })} style={field({ minHeight: 40, padding: "0 8px", fontSize: 13, fontWeight: 700, width: 68 })} />
                <input aria-label={`${a.name} name`} value={a.name} onChange={(e) => patchArea(a.id, { name: e.target.value })} style={field({ minHeight: 40, fontWeight: 600 })} />
                <span />
                <input aria-label={`${a.name} year target`} value={a.target || ""} placeholder="Year target" onChange={(e) => patchArea(a.id, { target: e.target.value })} style={field({ minHeight: 40 })} />
              </div>
            ))}
          </section>
          <section {...card("lanes", { gap: 12 })}>
            <h2 style={h2}>Lanes</h2>
            <p style={intro}>Up to five default lanes per month for Big picture. Each new week starts with them and empty targets.</p>
            <LanesEditor wm={wm} />
          </section>
          <section {...card("rules", { gap: 10 })}>
            <h2 style={h2}>Rules</h2>
            <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {config.rules.map((r, i) => (
                <li key={i} style={{ display: "grid", gridTemplateColumns: "28px 1fr 40px", gap: 8, alignItems: "center", minHeight: 44, borderTop: `1px solid ${C.line}`, fontSize: 15, fontWeight: 600 }}>
                  <span style={{ fontFamily: DISPLAY, color: C.greenText }}>{i + 1}</span>
                  <span style={{ overflowWrap: "anywhere" }}>{r}</span>
                  <IconBtn size={40} label={`Remove rule ${i + 1}`} onClick={() => wm.setConfig({ rules: config.rules.filter((_, j) => j !== i) })} />
                </li>
              ))}
            </ol>
            <AddForm compact placeholder="Add a rule" label="New rule" onAdd={(r) => wm.setConfig({ rules: [...config.rules, r] })} />
          </section>
        </div>

        <section {...card("data", { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 16 })}>
          <div style={{ flex: "1 1 320px", display: "flex", flexDirection: "column", gap: 6 }}>
            <h2 style={h2}>Data</h2>
            <p style={intro}>{wm.signedIn
              ? "Every change saves to your Year Zero account and shows up on your other devices. This browser keeps a copy too. Export makes an extra backup file."
              : "You're not signed in, so changes stay in this browser. Export makes a backup file."}</p>
            {note && <span role="status" style={{ fontSize: 14, fontWeight: 600, color: note.ok ? C.greenText : C.danger }}>{note.text}</span>}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" onClick={exportBackup} style={btn("ink", { minHeight: 44 })}>Export backup</button>
            <button type="button" onClick={() => fileRef.current?.click()} style={btn("outline", { minHeight: 44 })}>Import file</button>
            <input ref={fileRef} type="file" accept="application/json,.json" aria-label="Backup file" style={{ display: "none" }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) importBackup(f); e.target.value = ""; }} />
            <button type="button" onClick={() => csvRef.current?.click()} style={btn("outline", { minHeight: 44 })}>Import Big Picture CSV</button>
            <input ref={csvRef} type="file" accept=".csv,text/csv" aria-label="Big Picture CSV file" style={{ display: "none" }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) importCsv(f); e.target.value = ""; }} />
          </div>
        </section>
      </div>
    </main>
  );
}

// ─── Root ─────────────────────────────────────────────────────────────────────
export default function WarMap({ session }) {
  const store = useStore(session);
  const synced = useInitialSync();
  const [view, setViewState] = useState(() => {
    const v = readLocal(VIEW_KEY);
    return v === "year" || v === "month" || v === "setup" ? v : "year";
  });
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick(n => n + 1), 60000); return () => clearInterval(id); }, []);
  const today = todayKey();
  const [date, setDate] = useState(today);
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const [sel, setSel] = useState(null);
  const [setupFocus, setSetupFocus] = useState(null);
  const wm = useWarMap(store, today, !!session?.user?.id);

  const setView = (v) => { setViewState(v); writeLocal(VIEW_KEY, v); window.scrollTo(0, 0); };
  const openDay = (d) => { setDate(d); setSel({ k: "d", v: d }); setView("month"); };
  const goSetup = (focus) => { setSetupFocus(focus || null); setView("setup"); };

  return (
    <div className="wm" style={{ minHeight: "calc(100vh - 52px)", background: C.white, color: C.ink, fontFamily: BODY }}>
      <style>{CSS}</style>
      <Header wm={wm} view={view} setView={(v) => { setSetupFocus(null); setView(v); }} />
      {view === "year" && <YearView wm={wm} year={year} setYear={setYear} openDay={openDay} goSetup={goSetup} />}
      {view === "month" && <MonthView wm={wm} date={date} setDate={setDate} sel={sel} setSel={setSel} synced={synced} />}
      {view === "setup" && <SetupView key={setupFocus || "setup"} wm={wm} focus={setupFocus} />}
    </div>
  );
}
