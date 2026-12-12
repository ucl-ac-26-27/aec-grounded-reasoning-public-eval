/* The run dashboard: filters, headline numbers and Vega-Lite charts over the rows /api/runs returns (one per run, see
   dashboard_data.py). Everything is computed here from the rows, so a filter is instant, and the page re-reads the rows
   every few seconds and redraws when they changed. */
"use strict";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
const POLL_MS = 4000;
const SNAPSHOT = window.DASHBOARD_SNAPSHOT || null;

let ROWS = [];
let SLICES = [];
let version = null;
let BOX_PAIRS = [];  // for each question both models answered with boxes: how far the boxes overlap (see dashboard_data.py)
let activeTab = "correctness";
let mode = "count"; // "count" | "percent"

/* ---------- colours: one fixed colour per category, the same in every chart, light and dark ---------- */
const PALETTE = {
  light: {edge: "#1b64be", index: "#84b9f3", adjacent: "#f47230", search: "#6a4ce2", invalid: "#dc3c3d",
          narration: "#257de0", record_first: "#f47230", single_page: "#00b894", other: "#9c9c9c",
          correct: "#0aac23", wrong: "#dc3c3d", ungraded: "#b8b8b8", strict: "#1b64be", lenient: "#f47230", diary: "#257de0", diary_nothing: "#f47230", whole_page: "#00b894", zoom: "#f2a600", page_text: "#ee7fac", doc_info: "#008a17", refused: "#dc3c3d", view_other: "#6a4ce2", file_check: "#8d6e63", single: "#257de0", cached: "#84b9f3", fresh: "#1b64be", on_route: "#00b894", off_route: "#f2a600"},
  dark: {edge: "#338ced", index: "#1757ac", adjacent: "#e76624", search: "#9887ef", invalid: "#dc3c3d",
         narration: "#338ced", record_first: "#e76624", single_page: "#00a888", other: "#7a7a7a",
         correct: "#0aac23", wrong: "#dc3c3d", ungraded: "#5a5a5a", strict: "#338ced", lenient: "#e76624", diary: "#338ced", diary_nothing: "#e76624", whole_page: "#00a888", zoom: "#d28e05", page_text: "#e24d8b", doc_info: "#0aac23", refused: "#dc3c3d", view_other: "#9887ef", file_check: "#bcaaa4", single: "#338ced", cached: "#1757ac", fresh: "#338ced", on_route: "#00a888", off_route: "#d28e05"},
};
/* When the charts are grouped by model (or project and model) each model gets its own colour in the cost, time and token charts and the pies. */
const MODEL_COLORS = {light: ["#257de0", "#f47230", "#00b894", "#8a5cf6", "#f2a600"], dark: ["#338ced", "#e76624", "#00a888", "#9887ef", "#d28e05"]};
const byModel = () => ["model", "project_model"].includes($("fGroup").value);
const modelList = () => [...new Set(ROWS.map((r) => r.model))].sort();
const modelColor = (m) => { const i = Math.max(0, modelList().indexOf(m)); return MODEL_COLORS[dark() ? "dark" : "light"][i % 5]; };
const modelOfGroup = (name) => String(name).split(" · ").pop();
const tint = (hex, amount = 0.5) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return "#" + c.map((v) => Math.round(v + (255 - v) * amount).toString(16).padStart(2, "0")).join(""); };
const shortModelName = (m) => String(m).replace(/^claude-/, "");
// a group's colour: its model's when grouped by model, the chart's own otherwise ("All runs" keeps the plain colour)
const groupColor = (g, plain) => (byModel() && g.group !== "All runs" ? modelColor(modelOfGroup(g.group)) : plain);
if (new URLSearchParams(location.hash.slice(1)).get("scheme") === "dark") document.documentElement.dataset.scheme = "dark";  // light unless the link says dark
const dark = () => document.documentElement.dataset.scheme === "dark";
const pal = () => (dark() ? PALETTE.dark : PALETTE.light);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// What is counted is named in full wherever it appears. Internally "strict" is the moves allowed by the graph alone and
// "lenient" those plus the moves to an adjacent page (the page just before or after).
const TRAVERSAL = [["edge", "Graph edge"], ["index", "To or from the index sheet"], ["adjacent", "Adjacent page"], ["search", "Found by a text search"], ["invalid", "Not allowed, nothing explains it"]];
const HOOKS = [["narration", "No reason given before the call"], ["record_first", "Previous call not recorded"], ["single_page", "Read more than one page"], ["other", "Other"]];
const ANSWER_GRADES = [["correct", "Graded correct"], ["wrong", "Graded wrong"], ["ungraded", "Not graded yet"]];
const REASONING_GRADES = [["correct", "Graded as making sense"], ["wrong", "Graded as not making sense"], ["ungraded", "Not graded yet"]];

/* ---------- filters ---------- */
const filters = {project: "", model: "", question: ""};
function distinct(rows, key) { return [...new Set(rows.map((r) => r[key]))].sort(); }

function fillSelect(id, label, values, labelOf = (v) => v) {
  const el = $(id);
  const keep = filters[id.slice(1).toLowerCase()] || "";
  el.innerHTML = `<option value="">All ${label}</option>` + values.map((v) => `<option value="${esc(v)}">${esc(labelOf(v))}</option>`).join("");
  el.value = values.includes(keep) ? keep : "";
}
function fillFilters() {
  // each list offers what the other two filters still allow, so a choice never leads to an empty page
  const f = filters;
  const rowsFor = (skip) => ROWS.filter((r) => (skip === "project" || !f.project || r.project === f.project) && (skip === "model" || !f.model || r.model === f.model) && (skip === "question" || !f.question || r.question_slug === f.question));
  fillSelect("fProject", "projects", distinct(rowsFor("project"), "project"));
  fillSelect("fModel", "models", distinct(rowsFor("model"), "model"));
  const qs = {};
  rowsFor("question").forEach((r) => { qs[r.question_slug] = r.question; });
  fillSelect("fQuestion", "questions", Object.keys(qs).sort((a, b) => qs[a].localeCompare(qs[b])), (v) => qs[v]);
  f.project = $("fProject").value; f.model = $("fModel").value; f.question = $("fQuestion").value;
}
const filtered = () => ROWS.filter((r) => (!filters.project || r.project === filters.project) && (!filters.model || r.model === filters.model) && (!filters.question || r.question_slug === filters.question));

/* ---------- grouping and totals ---------- */
const GROUPERS = {
  project: (r) => r.project,
  model: (r) => r.model,
  question: (r) => r.question,
  project_model: (r) => `${r.project} · ${r.model}`,
  none: () => "All runs",
};
const SUMS = ["moves", "moves_edge", "moves_index", "moves_adjacent", "moves_search", "moves_invalid", "moves_strict", "moves_lenient", "tool_calls", "hook_rejections", "hook_narration", "hook_record_first", "hook_single_page", "hook_other", "cost_usd", "input_tokens", "cache_tokens", "output_tokens", "agent_seconds"];

function blank(name) {
  const g = {group: name, time_runs: 0, cats: {}, runs: 0, run_strict: 0, run_lenient: 0, runs_with_graph: 0, runs_pages: 0, runs_relevant_only: 0, pages_on: 0, pages_off: 0, answer: {correct: 0, wrong: 0, ungraded: 0}, reasoning: {correct: 0, wrong: 0, ungraded: 0}, pages_match: 0, pages_checked: 0};
  SUMS.forEach((k) => { g[k] = 0; });
  return g;
}
function add(g, r) {
  g.runs += 1;
  if (r.agent_seconds != null) g.time_runs += 1;
  for (const [k, n] of Object.entries(r.tool_categories || {})) g.cats[k] = (g.cats[k] || 0) + n;
  SUMS.forEach((k) => { g[k] += r[k] || 0; });
  if (r.has_graph_eval) { g.runs_with_graph += 1; g.run_strict += r.run_strict ? 1 : 0; g.run_lenient += r.run_lenient ? 1 : 0; }
  if (r.run_relevant_only != null) { g.pages_on += r.pages_opened.length - r.pages_off_route.length; g.pages_off += r.pages_off_route.length; }
  if (r.run_relevant_only != null) { g.runs_pages += 1; g.runs_relevant_only += r.run_relevant_only ? 1 : 0; }
  g.answer[r.answer_status] += 1;
  g.reasoning[r.reasoning_status] += 1;
  if (r.pages_match != null) { g.pages_checked += 1; g.pages_match += r.pages_match ? 1 : 0; }
}
function groups(rows, by) {
  const map = new Map();
  rows.forEach((r) => { const k = GROUPERS[by](r); if (!map.has(k)) map.set(k, blank(k)); add(map.get(k), r); });
  return [...map.values()].sort((a, b) => a.group.localeCompare(b.group));
}
function total(rows) { const g = blank("All runs"); rows.forEach((r) => add(g, r)); return g; }
const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : "–");

/* ---------- headline tiles ---------- */
const money = (n) => `$${(n || 0).toFixed(n >= 100 ? 0 : 2)}`;
const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));

function tiles(t) {
  const items = [
    ["Runs", t.runs, `${new Set(filtered().map((r) => r.question_slug + r.project)).size} questions · ${new Set(filtered().map((r) => r.project)).size} projects`],
    ["Moves allowed by the graph", `${t.moves_strict} of ${t.moves}`, `${pct(t.moves_strict, t.moves)} of moves made: a graph edge, or to or from the index sheet`],
    ["…or to an adjacent page", `${t.moves_lenient} of ${t.moves}`, `${pct(t.moves_lenient, t.moves)} of moves made: the above, plus moving to an adjacent page (the page just before or after)`],
    ["Runs where every move was allowed", `${t.run_strict} of ${t.runs_with_graph}`, `by the graph alone · ${t.run_lenient} of ${t.runs_with_graph} counting an adjacent page`],
    ["Runs that stayed on the relevant pages", `${t.runs_relevant_only} of ${t.runs_pages}`, `every page opened was one marked relevant when the question was written · the others also opened a page not marked`],
    ["Cost of the runs", money(t.cost_usd), `${t.runs ? money(t.cost_usd / t.runs) : "$0"} per run on average · as reported by the Claude CLI`],
    ["Tool calls refused by the hook", `${t.hook_rejections} of ${t.tool_calls}`, `${t.tool_calls ? (100 * t.hook_rejections / t.tool_calls).toFixed(1) : "0"} refused per 100 tool calls made`],
    ["Answers graded correct", `${t.answer.correct} of ${t.runs}`, `${t.answer.wrong} graded wrong · ${t.answer.ungraded} not graded yet`],
    ["Reasoning graded as making sense", `${t.reasoning.correct} of ${t.runs}`, `${t.reasoning.wrong} graded as not · ${t.reasoning.ungraded} not graded yet`],
  ];
  $("tiles").innerHTML = items.map(([l, v, s]) => `<div class="tile" title="${esc(l)}: ${esc(v)}. ${esc(s)}"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub">${esc(s)}</div></div>`).join("");
}

/* ---------- Vega-Lite ---------- */
function config() {
  const text = css("--text"), muted = css("--muted");
  return {
    background: null, font: "system-ui, -apple-system, 'Segoe UI', sans-serif",
    view: {stroke: null},
    axis: {labelColor: muted, titleColor: muted, gridColor: css("--grid"), domainColor: css("--base"), tickColor: css("--base"), labelFontSize: 11, titleFontSize: 11, titleFontWeight: "normal"},
    legend: {labelColor: text, titleColor: muted, labelFontSize: 11, symbolType: "square", orient: "top", direction: "horizontal", title: null},
  };
}
/* A chart fills its card. With many groups (grouping by question, say) the bars would be hairlines, so the chart takes a height
   of its own per bar and the card scrolls instead. */
/* the longest a group's name may be on the y axis: about a third of the card, then an ellipsis (the tooltip has the full name) */
const axisLimit = (el) => Math.max(60, Math.round(el.clientWidth * 0.36));
function sizing(el, bars, step) {
  const dense = bars > 20 || bars * step + 60 > el.clientHeight;  // a bar needs `step` pixels for its label, or the chart scrolls
  el.classList.toggle("fill", !dense);
  el.classList.toggle("scroll", dense);
  return dense ? {step} : "container";
}
/* The legend is plain HTML above the chart, not Vega's: Vega aligns a legend to the plot area, so in a narrow card it ran off
   the edge. This one wraps inside the card, and a colour means the same thing in every chart. */
function drawLegend(el, items) {
  let lg = el.previousElementSibling;
  if (!lg || !lg.classList.contains("legend")) {
    lg = document.createElement("div");
    lg.className = "legend";
    el.parentNode.insertBefore(lg, el);
  }
  lg.innerHTML = items.map(([color, label]) => `<span><i style="background:${color}"></i>${esc(label)}</span>`).join("");
}

/* One cluster of bars per group (a project, a model, ... or "All runs"), one bar per category inside it, the same colour for
   a category in every cluster. In "Shares" mode each bar is the category's share of that group's total, so a cluster's
   bars add up to 100% and groups of different sizes can be compared. */
function grouped(el, gs, allCats, valueOf, {xTitle, minStep = 17}) {
  const p = pal();
  // a category that no group has any of is left out of the bars and the legend, so every bar that is drawn has room
  const present = allCats.filter(([key]) => gs.some((g) => valueOf(g, key) > 0));
  const cats = present.length ? present : allCats;
  const share = mode === "percent";
  const values = [];
  gs.forEach((g) => {
    const sum = cats.reduce((n, [key]) => n + valueOf(g, key), 0);
    cats.forEach(([key, label], rank) => {
      const count = valueOf(g, key);
      values.push({group: g.group, category: key, label, count, share: sum ? count / sum : 0, total: sum, rank,
                   text: share ? (sum ? `${Math.round((100 * count) / sum)}%` : "") : String(count)});
    });
  });
  const x = {field: share ? "share" : "count", type: "quantitative", axis: {title: share ? `${xTitle}: share of the group's total` : xTitle, format: share ? "%" : "d", tickMinStep: share ? 0.05 : 1}};
  const longest = Math.max(1, ...values.map((v) => v.count));
  x.scale = share ? {domain: [0, 1.2]} : {domain: [0, Math.ceil(longest * 1.25)]};  // room for the label after the longest bar
  const y = {field: "group", type: "nominal", sort: gs.map((g) => g.group), axis: {title: null, labelLimit: axisLimit(el)}, scale: {paddingInner: 0.3}};
  const yOffset = {field: "category", type: "nominal", sort: cats.map(([k]) => k)};
  const color = {field: "category", type: "nominal", scale: {domain: cats.map(([k]) => k), range: cats.map(([k]) => p[k])}, legend: null};
  drawLegend(el, cats.map(([k, label]) => [p[k], label]));
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container", height: sizing(el, gs.length * cats.length, minStep), data: {values}, config: config(),
    layer: [
      {mark: {type: "bar", cornerRadiusEnd: 3, stroke: css("--surface"), strokeWidth: 1},
       encoding: {y, yOffset, x, color, tooltip: [{field: "group", title: "Group"}, {field: "label", title: "Outcome"}, {field: "count", title: "Count"}, {field: "total", title: "Group total"}, {field: "share", title: "Share", format: ".0%"}]}},
      {mark: {type: "text", align: "left", dx: 4, fontSize: minStep < 14 ? 9 : 10.5, color: css("--muted"), opacity: (el.clientHeight - 60) / (gs.length * cats.length) >= 9 || minStep >= 14 ? 1 : 0}, encoding: {y, yOffset, x, text: {field: "text"}}},
    ],
  }, {actions: false, renderer: "svg"});
}

/* One bar per group, split into the categories' shares of that group's total (the bar always adds up to 100%), the same colour for a
   category in every chart. Each part says its share and the tooltip gives the count. Used for how each move was judged (a share of the
   moves made) and for whether a run stayed on the pages marked relevant (a share of the runs). */
function stackedShares(el, gs, allCats, valueOf, {xTitle, unit}) {
  const p = pal();
  const present = allCats.filter(([key]) => gs.some((g) => valueOf(g, key) > 0));  // a category nobody has is left out of the bars and legend
  const cats = present.length ? present : allCats;
  const ink = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > 150 ? "#1a1a1a" : "#ffffff"; };
  const values = [];
  gs.forEach((g) => {
    const sum = cats.reduce((n, [key]) => n + valueOf(g, key), 0);
    let start = 0;
    cats.forEach(([key, label], rank) => {
      const count = valueOf(g, key);
      const share = sum ? count / sum : 0;
      values.push({group: g.group, category: key, label, rank, count, total: sum, share, start, end: start + share, mid: start + share / 2,
                   text: share >= 0.06 ? `${Math.round(100 * share)}%` : "", ink: ink(p[key])});
      start += share;
    });
  });
  drawLegend(el, cats.map(([k, label]) => [p[k], label]));
  const y = {field: "group", type: "nominal", sort: gs.map((g) => g.group), axis: {title: null, labelLimit: axisLimit(el)}, scale: {paddingInner: 0.3}};
  const scale = {domain: [0, 1]};
  const axis = {title: `${xTitle}: share of the group's total`, format: "%", values: [0, 0.25, 0.5, 0.75, 1]};
  const color = {field: "category", type: "nominal", scale: {domain: cats.map(([k]) => k), range: cats.map(([k]) => p[k])}, legend: null};
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container", height: sizing(el, gs.length, 26), data: {values}, config: config(),
    layer: [
      {mark: {type: "bar", stroke: css("--surface"), strokeWidth: 2, cornerRadius: 2, height: {band: 0.75}},
       encoding: {y, x: {field: "start", type: "quantitative", scale, axis}, x2: {field: "end"}, color,
         tooltip: [{field: "group", title: "Group"}, {field: "label", title: "Outcome"}, {field: "count", title: unit}, {field: "total", title: `${unit}, all outcomes`}, {field: "share", title: "Share", format: ".0%"}]}},
      {mark: {type: "text", fontSize: 10.5, fontWeight: 600}, encoding: {y, x: {field: "mid", type: "quantitative", scale, axis}, text: {field: "text"}, color: {field: "ink", type: "nominal", scale: null}}},
    ],
  }, {actions: false, renderer: "svg"});
}

/* The pages the runs opened on purpose (each page once per run), split by whether the person marked the page relevant when writing the
   question. Counted over the runs whose question has marked pages. The same counts or shares switch as the other charts. */
const RELEVANCE = [["on_route", "Pages marked relevant"], ["off_route", "Pages not marked relevant"]];
const relevanceOf = (g, k) => (k === "on_route" ? g.pages_on : g.pages_off);
function byMode(el, gs, cats, valueOf, o) {
  if (mode === "percent") stackedShares(el, gs, cats, valueOf, o);
  else grouped(el, gs, cats, valueOf, o);
}

function hookRate(el, gs) {
  const p = pal();
  const old = el.previousElementSibling;
  if (old && old.classList.contains("legend")) old.remove();
  const values = gs.map((g) => {
    const rate = g.tool_calls ? (100 * g.hook_rejections) / g.tool_calls : 0;
    return {group: g.group, rate, n: g.hook_rejections, calls: g.tool_calls, text: `${rate.toFixed(1)} · ${g.hook_rejections}/${g.tool_calls}`};
  });
  const top = Math.max(1, ...values.map((v) => v.rate));
  const y = {field: "group", type: "nominal", sort: gs.map((g) => g.group), axis: {title: null, labelLimit: axisLimit(el)}};
  const x = {field: "rate", type: "quantitative", scale: {domain: [0, top * 2]}, axis: {title: "Refused per 100 tool calls made", format: ".0f", tickMinStep: 2}};
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container", height: sizing(el, gs.length, 22), data: {values}, config: config(),
    layer: [
      {mark: {type: "bar", cornerRadiusEnd: 3, color: p.single, height: {band: 0.75}},
       encoding: {y, x, tooltip: [{field: "group", title: "Group"}, {field: "n", title: "Tool calls refused"}, {field: "calls", title: "Tool calls made"}, {field: "rate", title: "Refused per 100 tool calls made", format: ".1f"}]}},
      {mark: {type: "text", align: "left", dx: 4, fontSize: 10.5, color: css("--muted")}, encoding: {y, x, text: {field: "text"}}},
    ],
  }, {actions: false, renderer: "svg"});
}

function costChart(el, gs) {
  const p = pal();
  const old = el.previousElementSibling;
  if (old && old.classList.contains("legend")) old.remove();
  const values = gs.map((g) => {
    const avg = g.runs ? g.cost_usd / g.runs : 0;
    return {group: g.group, avg, total: g.cost_usd, runs: g.runs, text: `${money(avg)} · ${money(g.cost_usd)} total`};
  });
  const top = Math.max(0.01, ...values.map((v) => v.avg));
  const y = {field: "group", type: "nominal", sort: gs.map((g) => g.group), axis: {title: null, labelLimit: axisLimit(el)}};
  const x = {field: "avg", type: "quantitative", scale: {domain: [0, top * 2.4]}, axis: {title: "Cost per run (US dollars)", format: "$.2f", tickCount: 4}};
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container", height: sizing(el, gs.length, 22), data: {values}, config: config(),
    layer: [
      {mark: {type: "bar", cornerRadiusEnd: 3, color: p.single, height: {band: 0.75}},
       encoding: {y, x, tooltip: [{field: "group", title: "Group"}, {field: "runs", title: "Runs"}, {field: "total", title: "Total cost ($)", format: ".2f"}, {field: "avg", title: "Average per run ($)", format: ".3f"}]}},
      {mark: {type: "text", align: "left", dx: 4, fontSize: 10.5, color: css("--muted")}, encoding: {y, x, text: {field: "text"}}},
    ],
  }, {actions: false, renderer: "svg"});
}

/* Tokens read per run, split into what came from the cache and the rest. Tokens written are about a hundred times fewer, so they
   go in the label rather than on a second axis. */
function tokenChart(el, gs) {
  const p = pal();
  const parts = [["cached", "Read from the cache"], ["fresh", "Read, not from the cache"]];
  const models = byModel() ? modelList().filter((m) => gs.some((g) => modelOfGroup(g.group) === m)) : [];
  drawLegend(el, models.length ? [...models.map((m) => [modelColor(m), shortModelName(m)]), [tint("#808080", 0.4), "lighter: read from the cache"]] : parts.map(([k, label]) => [p[k], label]));
  const partColor = (g, part) => (byModel() && g.group !== "All runs" ? (part === "cached" ? tint(modelColor(modelOfGroup(g.group)), 0.5) : modelColor(modelOfGroup(g.group))) : p[part]);
  const values = [];
  const ends = [];
  gs.forEach((g) => {
    const n = g.runs || 1;
    const cached = g.cache_tokens / n, fresh = Math.max(0, g.input_tokens - g.cache_tokens) / n, out = g.output_tokens / n;
    values.push({group: g.group, part: "cached", rank: 0, tokens: cached, runs: g.runs, color: partColor(g, "cached")});
    values.push({group: g.group, part: "fresh", rank: 1, tokens: fresh, runs: g.runs, color: partColor(g, "fresh")});
    ends.push({group: g.group, end: cached + fresh, text: `${compact(cached + fresh)} in · ${compact(out)} out`, written: out, total_read: g.input_tokens, runs: g.runs});
  });
  const top = Math.max(1, ...ends.map((e) => e.end));
  const y = {field: "group", type: "nominal", sort: gs.map((g) => g.group), axis: {title: null, labelLimit: axisLimit(el)}};
  const scale = {domain: [0, top * 2.1]};
  const axis = {title: "Tokens read per run", format: "~s", tickCount: 4};
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container", height: sizing(el, gs.length, 22), config: config(),
    layer: [
      {data: {values}, mark: {type: "bar", stroke: css("--surface"), strokeWidth: 2, cornerRadius: 2, height: {band: 0.75}},
       encoding: {y, x: {field: "tokens", type: "quantitative", stack: "zero", scale, axis},
         color: {field: "color", type: "nominal", scale: null},
         order: {field: "rank", type: "quantitative"},
         tooltip: [{field: "group", title: "Group"}, {field: "part", title: "Part"}, {field: "tokens", title: "Tokens per run (average)", format: ",.0f"}, {field: "runs", title: "Runs"}]}},
      {data: {values: ends}, mark: {type: "text", align: "left", dx: 5, fontSize: 10.5, color: css("--muted")},
       encoding: {y, x: {field: "end", type: "quantitative", scale, axis}, text: {field: "text"},
         tooltip: [{field: "group", title: "Group"}, {field: "written", title: "Tokens written per run", format: ",.0f"}, {field: "total_read", title: "Tokens read, all runs", format: ",.0f"}]}},
    ],
  }, {actions: false, renderer: "svg"});
}

/* Up to three projects get a colour each (more than three hues cannot be told apart in a scatterplot); with more they share one. */
const PROJECT_COLORS = {light: ["#257de0", "#f47230", "#00b894"], dark: ["#338ced", "#e76624", "#00a888"]};
const shortName = (name) => { const t = String(name).replace(/_/g, " "); return t.length > 26 ? `${t.slice(0, 25)}…` : t; };
/* a fixed sideways nudge from the run's name, so a redraw does not move the points */
function nudge(text) {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (h % 1000) / 1000 - 0.5;  // -0.5 .. 0.5
}

/* One point per run: cost against the number of pages in the run's drawing set. Dashed lines mark the average cost of the runs
   shown (grey: both models; one line each in the model's colour), and a diamond the average of each project. The pages axis is logarithmic (sets of 2, 6, 8 and 48 pages fit together). */
function costScatter(el, rows) {
  const p = pal();
  const runs = rows.filter((r) => r.cost_usd != null && r.pages_in_set);
  if (!runs.length) { el.innerHTML = '<div class="muted" style="padding:8px">no cost or page count recorded</div>'; return; }
  const models = byModel();
  const seriesOf = (r) => (models ? r.model : r.project);  // coloured by model when grouped by model, by project otherwise
  const projects = [...new Set(runs.map(seriesOf))].sort();
  const palette = PROJECT_COLORS[dark() ? "dark" : "light"];
  const colorOf = (key) => (models ? modelColor(key) : projects.length <= 3 ? palette[projects.indexOf(key)] : p.single);
  const values = runs.map((r) => ({project: seriesOf(r), question: r.question, cost: r.cost_usd, pages: r.pages_in_set, x: r.pages_in_set * 2 ** (nudge(r.run) * 0.3)}));
  const meanCost = (rs) => rs.reduce((n, r) => n + r.cost_usd, 0) / rs.length;
  /* three dashed average lines: every run shown, and one per model (the model's own colour, as in the cost, time and token charts); with one model, one line */
  const runModels = [...new Set(runs.map((r) => r.model))].sort();
  const avgLines = [{label: runModels.length > 1 ? "both models" : shortModelName(runModels[0]), cost: meanCost(runs), color: css("--muted")}]
    .concat(runModels.length > 1 ? runModels.map((m) => ({label: shortModelName(m), cost: meanCost(runs.filter((r) => r.model === m)), color: modelColor(m)})) : []);
  const gap = Math.max(...runs.map((r) => r.cost_usd)) * 1.12 * 0.07;  // labels closer than this are pushed apart so none covers another
  let lastLabel = -Infinity;
  [...avgLines].sort((a, b) => a.cost - b.cost).forEach((l) => { l.labelY = Math.max(l.cost, lastLabel + gap); lastLabel = l.labelY; l.text = `avg ${l.label} $${l.cost.toFixed(3)}`; });
  const means = [];
  projects.forEach((key) => {
    [...new Set(runs.filter((r) => seriesOf(r) === key).map((r) => r.pages_in_set))].forEach((pages) => {
      const rs = runs.filter((r) => seriesOf(r) === key && r.pages_in_set === pages);
      means.push({project: key, pages, cost: rs.reduce((n, r) => n + r.cost_usd, 0) / rs.length, runs: rs.length});
    });
  });
  if (models || projects.length <= 3) drawLegend(el, [...projects.map((key) => [colorOf(key), models ? shortModelName(key) : shortName(key)]), ["#9c9c9c", models ? "◆ model average per project" : "◆ project average"]]);
  else { const old = el.previousElementSibling; if (old && old.classList.contains("legend")) old.remove(); }
  const pageValues = [...new Set(runs.map((r) => r.pages_in_set))].sort((a, b) => a - b);
  const maxPages = pageValues[pageValues.length - 1], minPages = pageValues[0];
  const x = {type: "quantitative", scale: {type: "log", base: 2, domain: [minPages / 1.35, maxPages * 2.1]}, axis: {title: "Pages in the drawing set", values: pageValues, format: "d", labelOverlap: true}};
  const y = {type: "quantitative", scale: {domain: [0, Math.max(...runs.map((r) => r.cost_usd)) * 1.12]}, axis: {title: "Cost per run (US dollars)", format: "$.2f", tickCount: 4}};
  const colorScale = {domain: projects, range: projects.map(colorOf)};
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container", height: "container", config: config(),
    layer: [
      {data: {values: avgLines.map((l) => ({y: l.cost, color: l.color}))}, mark: {type: "rule", strokeDash: [5, 4], strokeWidth: 1.5}, encoding: {y: {field: "y", ...y}, color: {field: "color", type: "nominal", scale: null}}},
      {data: {values: avgLines.map((l) => ({y: l.labelY, text: l.text, color: l.color}))}, mark: {type: "text", align: "right", baseline: "bottom", dx: -2, dy: -3, fontSize: 10.5},
       encoding: {y: {field: "y", ...y}, x: {datum: maxPages * 2.1, ...x}, text: {field: "text"}, color: {field: "color", type: "nominal", scale: null}}},
      {data: {values}, mark: {type: "circle", size: 46, opacity: 0.78},
       encoding: {x: {field: "x", ...x}, y: {field: "cost", ...y}, color: {field: "project", type: "nominal", scale: colorScale, legend: null},
         tooltip: [{field: "question", title: "Question"}, {field: "project", title: "Project"}, {field: "pages", title: "Pages in the drawing set"}, {field: "cost", title: "Cost ($)", format: ".3f"}]}},
      {data: {values: means}, mark: {type: "point", shape: "diamond", size: 120, filled: true, stroke: css("--surface"), strokeWidth: 1.5},
       encoding: {x: {field: "pages", ...x}, y: {field: "cost", ...y}, color: {field: "project", type: "nominal", scale: colorScale, legend: null},
         tooltip: [{field: "project", title: "Project average"}, {field: "runs", title: "Runs"}, {field: "pages", title: "Pages in the drawing set"}, {field: "cost", title: "Average cost ($)", format: ".3f"}]}},
    ],
  }, {actions: false, renderer: "svg"});
}

/* ---------- navigation, reasoning and answer: one square per run ----------
   Each run graded on both questions is a square. The squares are grouped by whether every move of the run was allowed (twice: by
   the graph alone, and also allowing an adjacent page), and coloured by what happened, with a glyph so colour is never the only cue:
   green tick = answer correct and reasoning makes sense; amber ! = answer correct but the reasoning does not make sense; red cross =
   answer wrong. Colours are the fixed status colours, the same in light and dark. */
const OUTCOMES = [
  ["good", "✓", "Answer correct, reasoning makes sense", "#0aac23", "#ffffff"],
  ["lucky", "!", "Answer correct, reasoning does not", "#fbb315", "#0b0b0b"],
  ["bad", "✗", "Answer wrong", "#dc3c3d", "#ffffff"],
];
const outcomeOf = (r) => (r.answer_status !== "correct" ? "bad" : r.reasoning_status === "correct" ? "good" : "lucky");
const UNIT_MEASURES = [["run_strict", "Strict: moves allowed by the graph alone"], ["run_lenient", "Lenient: moves allowed by the graph or an adjacent page"]];
const UNIT_COLS = 10;
let crossGraded = [];
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function crossRuns(rows) {  // runs graded on both questions and with a route evaluation
  return rows.filter((r) => r.has_graph_eval && r.answer_status !== "ungraded" && r.reasoning_status !== "ungraded");
}

function crossMatrix(el, rows) {
  const graded = crossRuns(rows);
  crossGraded = graded;
  $("crossNote").textContent = `${graded.length} of ${rows.length} runs are graded on both questions; the rest are left out.`;
  if (!graded.length) { el.innerHTML = '<div class="muted" style="padding:8px">no run is graded on both questions yet</div>'; $("crossRuns").innerHTML = ""; return; }
  const count = (o) => graded.filter((r) => outcomeOf(r) === o).length;
  el.innerHTML = '<div class="unitlegend">' + OUTCOMES.map(([o, glyph, label, fill, ink]) => `<span><i style="background:${fill};color:${ink}">${glyph}</i>${esc(label)} <b>${count(o)}</b></span>`).join("") + "</div>" +
    UNIT_MEASURES.map((_, k) => `<div class="unitchart" id="unit${k}"></div>`).join("");
  const maxGroup = Math.max(1, ...UNIT_MEASURES.flatMap(([key]) => [true, false].map((ok) => graded.filter((r) => Boolean(r[key]) === ok).length)));
  const rowsNeeded = Math.max(1, Math.ceil(maxGroup / UNIT_COLS));
  const cell = Math.max(16, Math.min(30, Math.floor((el.clientWidth - 90) / (2 * UNIT_COLS))));
  UNIT_MEASURES.forEach(([key, title], k) => {
    const okCount = graded.filter((r) => Boolean(r[key])).length;
    const groups = [[true, `Every move allowed · ${plural(okCount, "run")}`], [false, `A move not allowed · ${plural(graded.length - okCount, "run")}`]];
    const values = [];
    for (const [ok, label] of groups) {
      const group = graded.filter((r) => Boolean(r[key]) === ok)
        .sort((x, y) => OUTCOMES.findIndex(([o]) => o === outcomeOf(x)) - OUTCOMES.findIndex(([o]) => o === outcomeOf(y)) || x.question.localeCompare(y.question));
      group.forEach((r, i) => {
        const o = outcomeOf(r), glyph = OUTCOMES.find(([x]) => x === o)[1];
        values.push({run: r.run, label, col: i % UNIT_COLS, row: Math.floor(i / UNIT_COLS), outcome: o, glyph, question: r.question, project: r.project, model: r.model,
                     moves: `${r.moves_strict} of ${r.moves} allowed by the graph, ${r.moves_adjacent} to an adjacent page, ${r.moves_invalid} not allowed`,
                     answer: r.answer_status === "correct" ? "correct" : "wrong", reasoning: r.reasoning_status === "correct" ? "makes sense" : "does not make sense"});
      });
    }
    // a grid of fixed-size cells: column c is at x = (c + 0.5) * cell, row r at y = (r + 0.5) * cell (row 0 on top)
    const xy = {
      x: {field: "col", type: "quantitative", axis: null, scale: {domain: [-0.5, UNIT_COLS - 0.5], range: [0, UNIT_COLS * cell]}},
      y: {field: "row", type: "quantitative", axis: null, scale: {domain: [-0.5, rowsNeeded - 0.5], range: [0, rowsNeeded * cell]}},
    };
    const inks = {domain: OUTCOMES.map(([o]) => o), range: OUTCOMES.map(([, , , , ink]) => ink)};
    const fills = {domain: OUTCOMES.map(([o]) => o), range: OUTCOMES.map(([, , , fill]) => fill)};
    vegaEmbed($(`unit${k}`), {
      $schema: "https://vega.github.io/schema/vega-lite/v6.json",
      title: {text: title, anchor: "start", fontSize: 12, fontWeight: 600, color: css("--text"), offset: 6},
      data: {values}, config: {...config(), view: {stroke: null}},
      facet: {column: {field: "label", type: "nominal", sort: groups.map(([, l]) => l), title: null, header: {labelFontSize: 11.5, labelColor: css("--muted"), labelAlign: "left", labelAnchor: "start", labelPadding: 4}}},
      spec: {
        width: UNIT_COLS * cell, height: rowsNeeded * cell,
        layer: [
          {mark: {type: "square", cornerRadius: 3, size: (cell - 5) * (cell - 5)},
           encoding: {...xy, color: {field: "outcome", type: "nominal", scale: fills, legend: null},
             tooltip: [{field: "question", title: "Question"}, {field: "project", title: "Project"}, {field: "model", title: "Model"}, {field: "answer", title: "Answer"}, {field: "reasoning", title: "Reasoning"}, {field: "moves", title: "Moves"}]}},
          {mark: {type: "text", fontSize: Math.max(9, (cell - 5) * 0.55), fontWeight: 700},
           encoding: {...xy, text: {field: "glyph"}, color: {field: "outcome", type: "nominal", scale: inks, legend: null}}},
        ],
      },
    }, {actions: false, renderer: "svg"}).then((res) => {
      res.view.addEventListener("click", (_ev, item) => { if (item && item.datum && item.datum.run) crossShow(item.datum.run); });
    });
  });
  if (!$("crossRuns").innerHTML) $("crossTitle").textContent = "Click a square to see its run.";
}

function crossShow(runId) {
  const r = crossGraded.find((x) => x.run === runId);
  if (!r) return;
  const o = OUTCOMES.find(([x]) => x === outcomeOf(r));
  const nav = (ok) => (ok ? "every move allowed" : "a move not allowed");
  $("crossTitle").innerHTML = `<span class="unitchip" style="background:${o[3]};color:${o[4]}">${o[1]}</span>${esc(o[2])}`;
  $("crossRuns").innerHTML = `<li>${esc(r.question)}<span class="proj">${esc(r.project)} · ${esc(r.model)}</span></li>` +
    `<li><span class="proj">Key answer</span>${esc(r.key_answer || "(none saved)")}</li>` +
    `<li><span class="proj">Moves</span>${r.moves} made: ${r.moves_strict} allowed by the graph, ${r.moves_adjacent} to an adjacent page, ${r.moves_search} found by a search, ${r.moves_invalid} not allowed</li>` +
    `<li><span class="proj">Navigation</span>strict: ${nav(r.run_strict)}; lenient: ${nav(r.run_lenient)}</li>` +
    `<li><span class="proj">Human evaluation</span>answer ${r.answer_status === "correct" ? "correct" : "wrong"}; reasoning ${r.reasoning_status === "correct" ? "makes sense" : "does not make sense"}</li>`;
}

/* ---------- do the records agree? Three heatmaps, above the table view of the correctness tab ----------
   Each has one thing on each axis, the question across (in a block for each project) and the model up, so a cell is one run, and the colour of
   the cell says whether two judgements about the run agree: green both are fine; yellow only the first named is; orange only the second is;
   red neither is; grey the run has not been judged on one of them. The three pairs are in AGREE_HEATMAPS: reasoning and answer, reasoning and
   graph traversal, and what the agent's diary says against what the log shows it did. To add one, add an entry: two functions from a run to
   true (fine), false (not) or null (not judged), and the words for the legend. */
const AGREE = {good: "#0aac23", first: "#fbb315", second: "#f47230", neither: "#dc3c3d"};
const grade = (s) => (s === "ungraded" ? null : s === "correct");
let agreeNav = "run_strict";  // the traversal heatmap: moves allowed by the graph alone, or also an adjacent page
const AGREE_HEATMAPS = [
  {id: "Answer", title: "Reasoning and answer",
   goal: "Is the answer right, and does the reasoning hold? The aim is to know not only that the answer is correct but that the reasoning makes sense.",
   first: (r) => grade(r.answer_status), second: (r) => grade(r.reasoning_status),
   legend: {good: "answer correct, reasoning makes sense", first: "answer correct, reasoning does not make sense", second: "reasoning makes sense, answer wrong", neither: "answer wrong, reasoning does not make sense", none: "not graded on both"},
   detail: (r) => `answer ${r.answer_status}; reasoning ${r.reasoning_status === "correct" ? "makes sense" : r.reasoning_status === "wrong" ? "does not make sense" : "not graded"}`},
  {id: "Traversal", title: "Reasoning and graph traversal", nav: true,
   goal: "Does the reasoning agree with the navigational markers? Each move between pages is checked against the sheet graph; the reasoning is a person's verdict.",
   first: (r) => (r.has_graph_eval ? Boolean(r[agreeNav]) : null), second: (r) => grade(r.reasoning_status),
   legend: {good: "every move allowed, reasoning makes sense", first: "every move allowed, reasoning does not make sense", second: "reasoning makes sense, a move not allowed", neither: "a move not allowed, reasoning does not make sense", none: "no route evaluation or not graded"},
   detail: (r) => `${r.moves} moves: ${r.moves_strict} allowed by the graph, ${r.moves_adjacent} to an adjacent page, ${r.moves_invalid} not allowed; reasoning ${r.reasoning_status === "correct" ? "makes sense" : r.reasoning_status === "wrong" ? "does not make sense" : "not graded"}`},
  {id: "Diary", title: "Diary and tool calls",
   goal: "Does the agent do what it says? The agent keeps a diary as it works; the log of its tool calls is the only record of what happened. The diary is never changed, only compared with the log.",
   first: (r) => (r.diary_checked ? r.diary_unmatched === 0 && r.diary_box_differs === 0 : null), second: (r) => (r.diary_checked ? r.diary_steps_corrected === 0 : null),
   legend: {good: "every record and box matches the log, step numbers right", first: "records and boxes match, step numbers had to be corrected", second: "step numbers right, a record or box does not match the log", neither: "step numbers corrected and a record or box does not match", none: "not postprocessed"},
   detail: (r) => `${r.diary_steps_corrected} step number(s) corrected, ${r.diary_unmatched} record(s) with no matching call, ${r.diary_box_differs} box(es) differing from the window the command rendered`},
];
const agreeStatus = (a, b) => (a === null || b === null ? "none" : a && b ? "good" : a ? "first" : b ? "second" : "neither");

function agreeHeatmap(el, legendEl, rows, h) {
  const p = pal();
  const colours = {...AGREE, none: p.ungraded};
  legendEl.innerHTML = Object.keys(colours).map((k) => `<span><i style="background:${colours[k]}"></i>${esc(h.legend[k])}</span>`).join("");
  const models = [...new Set(rows.map((r) => r.model))].sort();
  const seen = new Set();
  const values = [];
  rows.slice().sort((a, b) => a.project.localeCompare(b.project) || a.question.localeCompare(b.question)).forEach((r) => {
    const k = `${r.project}|${r.question_slug}|${r.model}`;
    if (seen.has(k)) return;  // a question asked twice on one model: the first run is drawn
    seen.add(k);
    values.push({project: r.project.split("_").slice(0, 3).join(" "), question: r.question, qkey: `${r.project}|${r.question_slug}`, model: shortModelName(r.model), status: agreeStatus(h.first(r), h.second(r)), detail: h.detail(r)});
  });
  const columns = new Set(values.map((v) => v.qkey)).size;
  const step = Math.max(12, Math.min(34, Math.floor((el.clientWidth - 150) / Math.max(1, columns + 4))));  // the width left, over the questions
  // blocks for the projects only when the charts are grouped by project (or project and model) and more than one project is shown
  const byProject = ["project", "project_model"].includes($("fGroup").value) && new Set(values.map((v) => v.project)).size > 1;
  const cell = {
    width: {step}, height: {step: Math.max(20, step * 1.1)},
    mark: {type: "rect", stroke: css("--surface"), strokeWidth: 1.5, cornerRadius: 2},
    encoding: {
      x: {field: "qkey", type: "ordinal", axis: {title: `Question (${columns} in all; hover a cell for its text)`, titleFontSize: 11, titleColor: css("--muted"), titleFontWeight: 500, titlePadding: 6, labels: false, ticks: false, domain: false}, scale: {paddingInner: 0}},
      y: {field: "model", type: "nominal", sort: models.map(shortModelName), axis: {title: "Model", titleFontSize: 11, titleColor: css("--muted"), titleFontWeight: 500, labelFontSize: 11, labelLimit: 120, labelColor: css("--text")}, scale: {paddingInner: 0}},
      color: {field: "status", type: "nominal", scale: {domain: Object.keys(colours), range: Object.values(colours)}, legend: null},
      tooltip: [{field: "question", title: "Question"}, {field: "project", title: "Project"}, {field: "model", title: "Model"}, {field: "detail", title: "Detail"}],
    },
  };
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    data: {values}, config: {...config(), view: {stroke: null}, axis: {...config().axis, domain: false, ticks: false}},
    ...(byProject
      ? {facet: {column: {field: "project", type: "nominal", sort: [...new Set(values.map((v) => v.project))], title: "Project", header: {titleFontSize: 11, titleColor: css("--muted"), titleFontWeight: 500, titlePadding: 4, labelFontSize: 11, labelColor: css("--text"), labelAlign: "left", labelAnchor: "start", labelPadding: 4}}},
         spec: cell, resolve: {scale: {x: "independent"}}}
      : cell),
  }, {actions: false, renderer: "svg"});
}

function agreeTab(rows) {
  if (!rows.length) return;
  AGREE_HEATMAPS.forEach((h) => agreeHeatmap($(`cAgree${h.id}`), $(`lgAgree${h.id}`), rows, h));
}
document.querySelectorAll("[data-nav]").forEach((b) => b.addEventListener("click", () => {
  agreeNav = b.dataset.nav;
  document.querySelectorAll("[data-nav]").forEach((o) => o.classList.toggle("on", o === b));
  render();
}));

const duration = (s) => (s < 90 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);

function timeChart(el, gs) {
  const p = pal();
  const old = el.previousElementSibling;
  if (old && old.classList.contains("legend")) old.remove();
  const values = gs.map((g) => {
    const avg = g.time_runs ? g.agent_seconds / g.time_runs : 0;
    return {group: g.group, avg: avg / 60, secs: avg, total: g.agent_seconds, runs: g.time_runs, color: groupColor(g, p.single), text: g.time_runs ? `${duration(avg)}` : "no time recorded"};
  });
  const top = Math.max(0.1, ...values.map((v) => v.avg));
  const y = {field: "group", type: "nominal", sort: gs.map((g) => g.group), axis: {title: null, labelLimit: axisLimit(el)}};
  const x = {field: "avg", type: "quantitative", scale: {domain: [0, top * 1.6]}, axis: {title: "Minutes the agent ran, per run", format: ".0f", tickMinStep: 1}};
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container", height: sizing(el, gs.length, 22), data: {values}, config: config(),
    layer: [
      {mark: {type: "bar", cornerRadiusEnd: 3, height: {band: 0.75}},
       encoding: {y, x, color: {field: "color", type: "nominal", scale: null}, tooltip: [{field: "group", title: "Group"}, {field: "runs", title: "Runs with a time"}, {field: "secs", title: "Average per run (seconds)", format: ".0f"}, {field: "total", title: "Total (seconds)", format: ".0f"}]}},
      {mark: {type: "text", align: "left", dx: 4, fontSize: 10.5, color: css("--muted")}, encoding: {y, x, text: {field: "text"}}},
    ],
  }, {actions: false, renderer: "svg"});
}

/* What the tool calls were for: one pie of the filtered runs, or, when the charts are grouped by model, one pie per model side by side
   in the same space (the legend and its counts are for all the filtered runs). The slices and their rules come from the server
   (tool_call_categories.py); a slice with no calls is not drawn. */
function callsPies(el, rows) {
  const p = pal();
  const all = total(rows);
  const sliceCounts = (cats) => SLICES.map((s) => ({key: s.key, label: s.label, short: s.short, count: s.categories.reduce((n, c) => n + (cats[c] || 0), 0)})).filter((s) => s.count > 0);
  const slices = sliceCounts(all.cats);
  const sum = slices.reduce((n, s) => n + s.count, 0);
  if (!sum) { el.innerHTML = '<div class="muted" style="padding:8px">no tool calls</div>'; return; }
  const unplaced = slices.filter((s) => s.key === "other" || s.key === "view_other").reduce((n, s) => n + s.count, 0);
  const sets = byModel() ? groups(rows, "model").map((g) => ({title: shortModelName(g.group), cats: g.cats})) : [{title: "", cats: all.cats}];
  el.innerHTML = '<div class="piewrap"><div class="pies">' + sets.map((s) => `<div class="piebox">${s.title ? `<div class="pietitle">${esc(s.title)}</div>` : ""}<div class="pie"></div></div>`).join("") + '</div><div class="pielegend"></div></div>';
  el.querySelector(".pielegend").innerHTML = slices.map((s) => `<span title="${esc(s.label)}"><i style="background:${p[s.key] || "#9c9c9c"}"></i>${esc(s.short)} ${s.count} (${Math.round((100 * s.count) / sum)}%)</span>`).join("") +
    (unplaced ? `<span class="bad">${unplaced} calls fit no category</span>` : "");
  // a label on each slice big enough to hold one (under 4% the legend has it), in dark or white ink, whichever reads on the slice's colour
  const ink = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? "#0b0b0b" : "#ffffff"; };
  const boxes = [...el.querySelectorAll(".pie")];
  sets.forEach((set, k) => {
    const mine = sliceCounts(set.cats);
    const mineTotal = mine.reduce((n, s) => n + s.count, 0);
    if (!mineTotal) { boxes[k].innerHTML = '<div class="muted" style="padding:8px">no tool calls</div>'; return; }
    const box = boxes[k].getBoundingClientRect();
    const small = mine.filter((s) => s.count / mineTotal < SMALL_SLICE);
    const radius = Math.max(24, Math.min(box.width, box.height) / 2 - (small.length ? 30 : 6));
    const values = mine.map((s, rank) => ({...s, rank, share: s.count / mineTotal, pct: s.count / mineTotal >= SMALL_SLICE ? `${Math.round((100 * s.count) / mineTotal)}%` : "", ink: ink(p[s.key] || "#9c9c9c")}));
    const theta = {field: "count", type: "quantitative", stack: true};
    const order = {field: "rank", type: "quantitative"};
    vegaEmbed(boxes[k], {
      $schema: "https://vega.github.io/schema/vega-lite/v6.json",
      width: "container", height: "container", data: {values}, config: {...config(), legend: {disable: true}},
      layer: [
        {mark: {type: "arc", outerRadius: radius, stroke: css("--surface"), strokeWidth: 2, padAngle: 0.005},
         encoding: {theta, order, color: {field: "key", type: "nominal", scale: {domain: mine.map((s) => s.key), range: mine.map((s) => p[s.key] || "#9c9c9c")}, legend: null},
           tooltip: [{field: "label", title: "What the calls were for"}, {field: "count", title: "Tool calls"}, {field: "share", title: "Share", format: ".1%"}]}},
        {mark: {type: "text", radius: radius * 0.66, fontSize: Math.max(9, Math.min(14, radius * 0.16)), fontWeight: 700},
         encoding: {theta, order, text: {field: "pct"}, color: {field: "ink", type: "nominal", scale: null}}},
      ],
      view: {stroke: null},
    }, {actions: false, renderer: "svg"}).then(() => leaderLabels(boxes[k], mine, mineTotal, radius, p));
  });
}

/* A slice too small to hold its percentage gets it outside the pie, on a short line from the slice (a leader). Labels that would
   land on top of each other are pushed apart along the circle. */
const SMALL_SLICE = 0.07;
function leaderLabels(box, slices, sum, radius, p) {
  const svg = box.querySelector("svg");
  if (!svg) return;
  const w = parseFloat(svg.getAttribute("width")) || box.clientWidth, h = parseFloat(svg.getAttribute("height")) || box.clientHeight;
  const cx = w / 2, cy = h / 2;
  let from = 0;
  const marks = [];
  slices.forEach((s) => {
    const mid = ((from + s.count / 2) / sum) * 2 * Math.PI;  // 0 is 12 o'clock, going clockwise
    from += s.count;
    if (s.count / sum < SMALL_SLICE) marks.push({key: s.key, share: s.count / sum, angle: mid, at: mid});
  });
  const gap = 0.3;  // radians between neighbouring labels
  for (let i = 1; i < marks.length; i++) if (marks[i].at - marks[i - 1].at < gap) marks[i].at = marks[i - 1].at + gap;
  const NS = "http://www.w3.org/2000/svg";
  const g = document.createElementNS(NS, "g");
  marks.forEach((m) => {
    const pt = (a, r) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
    const [x0, y0] = pt(m.angle, radius * 0.96), [x1, y1] = pt(m.angle, radius + 8), [x2, y2] = pt(m.at, radius + 13);
    const line = document.createElementNS(NS, "polyline");
    line.setAttribute("points", `${x0},${y0} ${x1},${y1} ${x2},${y2}`);
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", css("--muted"));
    line.setAttribute("stroke-width", "1");
    const label = document.createElementNS(NS, "text");
    const right = Math.sin(m.at) >= 0;
    label.setAttribute("x", x2 + (right ? 3 : -3));
    label.setAttribute("y", y2 + 3.5);
    label.setAttribute("text-anchor", right ? "start" : "end");
    label.setAttribute("font-size", "10");
    label.setAttribute("font-weight", "700");
    label.setAttribute("fill", css("--text"));
    label.textContent = `${m.share < 0.005 ? "<1" : Math.round(m.share * 100)}%`;
    g.appendChild(line);
    g.appendChild(label);
  });
  svg.appendChild(g);
  // a label that would run off the edge of the chart is moved back inside it
  g.querySelectorAll("text").forEach((label) => {
    const bb = label.getBBox();
    if (bb.x < 2) label.setAttribute("x", parseFloat(label.getAttribute("x")) + (2 - bb.x));
    else if (bb.x + bb.width > w - 2) label.setAttribute("x", parseFloat(label.getAttribute("x")) - (bb.x + bb.width - (w - 2)));
  });
}

function table(el, head, rows, tips = []) {
  el.innerHTML = `<thead><tr>${head.map((h, i) => `<th${tips[i] ? ` title="${esc(tips[i])}"` : ""}>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody>`;
}
const mark = (status) => (status === "correct" ? '<span class="good">✓ yes</span>' : status === "wrong" ? '<span class="bad">✗ no</span>' : '<span class="muted">– not yet</span>');

/* The table view has the groups across the top and one row per measure, so it is as wide as the number of groups and never needs a
   sideways scroll (with the groups as rows it had fourteen columns). Every row's name says what is counted; hover it for more. */
function tables(gs, rows) {
  const per100 = (g) => (g.tool_calls ? (100 * g.hook_rejections / g.tool_calls).toFixed(1) : "–");
  const share = (n, d) => `${n} (${pct(n, d)})`;
  const by = $("fGroup").value;
  const rowsOf = (g) => (g.group === "All runs" ? rows : rows.filter((r) => GROUPERS[by](r) === g.group));
  const boxVals = (g) => rowsOf(g).filter((r) => r.answer_box_pct != null).map((r) => r.answer_box_pct).sort((a, b) => a - b);
  const pairsOf = (g) => BOX_PAIRS.filter((x) => (!filters.project || x.project === filters.project) && (!filters.question || x.question_slug === filters.question) &&
    (g.group === "All runs" || (by === "question" ? x.question === g.group : by === "project" ? x.project === g.group : false)));
  const runs = ["Runs", (g) => g.runs, "Number of runs in the group"];
  const sets = {
    correctness: [
      runs,
      ["Moves made", (g) => g.moves, "Moves between two pages the agent opened"],
      ["Moves allowed by the graph", (g) => share(g.moves_strict, g.moves), "A graph edge, or a move to or from the index sheet; and its share of the moves made"],
      ["Moves allowed by the graph or to an adjacent page", (g) => share(g.moves_lenient, g.moves), "The above, plus a move to an adjacent page (the page just before or after the current one in the PDF); and its share of the moves made"],
      ["Answers graded correct", (g) => g.answer.correct, "Human evaluation: the answer is correct"],
      ["Answers graded wrong", (g) => g.answer.wrong, "Human evaluation: the answer is wrong"],
      ["Answers not graded yet", (g) => g.answer.ungraded, "Runs whose answer has not been evaluated yet"],
      ["Reasoning graded as making sense", (g) => g.reasoning.correct, "Human evaluation: the reasoning makes sense"],
      ["Reasoning graded as not making sense", (g) => g.reasoning.wrong, "Human evaluation: the reasoning does not make sense"],
      ["Reasoning not graded yet", (g) => g.reasoning.ungraded, "Runs whose reasoning has not been evaluated yet"],
      ["Runs with an answer box", (g) => boxVals(g).length, "Runs whose answer saved at least one box"],
      ["Average answer box, % of the page", (g) => (boxVals(g).length ? mean(boxVals(g)).toFixed(1) + "%" : "–"), "Per run: the boxes on a page are averaged and then the pages are averaged; this is the average over the group's runs"],
      ["Median answer box, % of the page", (g) => { const v = boxVals(g); return v.length ? v[Math.floor((v.length - 1) / 2)].toFixed(1) + "%" : "–"; }, "The middle run's number: less pulled up than the average by a few whole-page boxes"],
      ["Smallest answer box, % of the page", (g) => (boxVals(g).length ? boxVals(g)[0].toFixed(1) + "%" : "–"), "The smallest run number in the group"],
      ["Largest answer box, % of the page", (g) => (boxVals(g).length ? boxVals(g)[boxVals(g).length - 1].toFixed(1) + "%" : "–"), "The largest run number in the group"],
      ["Questions with boxes from both models", (g) => { const p = pairsOf(g); return p.length ? p.length : "–"; }, "Questions both models answered with a box (the model filter does not apply)"],
      ["Average overlap (IoU) of the two models' boxes", (g) => { const p = pairsOf(g); return p.length ? mean(p.map((x) => x.iou)).toFixed(2) : "–"; }, "Intersection over union of the two models' boxes, averaged over the questions in the group; grouped by model it is shown for all runs only"],
    ],
    cost: [
      runs,
      ["Total cost", (g) => money(g.cost_usd), "The cost the Claude CLI reported, added up over the group's runs (the agent's own calls, not the forensic reconstruction)"],
      ["Average cost per run", (g) => (g.runs ? money(g.cost_usd / g.runs) : "–"), "The total cost divided by the number of runs"],
      ["Average agent time per run", (g) => (g.time_runs ? duration(g.agent_seconds / g.time_runs) : "–"), "The average over the group's runs of how long the agent ran, not counting setting up the container"],
      ["Average tool calls per run", (g) => (g.runs ? (g.tool_calls / g.runs).toFixed(1) : "–"), "All the tool calls the agent made, divided by the number of runs"],
      ["Average tokens read per run", (g) => (g.runs ? compact(g.input_tokens / g.runs) : "–"), "Everything the model read, including the part read from the cache, per run"],
      ["Share of tokens read from the cache", (g) => pct(g.cache_tokens, g.input_tokens), "The part of the tokens read that came from the cache"],
      ["Average tokens written per run", (g) => (g.runs ? compact(g.output_tokens / g.runs) : "–"), "The tokens the model wrote, per run"],
    ],
    hook: [
      runs,
      ["Tool calls made", (g) => g.tool_calls, "Every tool call the agent made"],
      ["Average tool calls per run", (g) => (g.runs ? (g.tool_calls / g.runs).toFixed(1) : "–"), "All the tool calls the agent made, divided by the number of runs"],
      ["Tool calls refused by the hook", (g) => share(g.hook_rejections, g.tool_calls), "Tool calls the PreToolUse hook refused (the call did nothing); and their share of all the tool calls made"],
      ["Refused per 100 tool calls made", per100, "A rate, not a per-run average: tool calls refused divided by all tool calls made, times 100"],
    ],
  };
  const metrics = sets[activeTab] || sets.correctness;
  const wrapName = (name) => esc(name).replace(/_/g, "_<wbr>");  // long project names may break after an underscore
  $("tableTitle").textContent = {correctness: "Table view: correctness", hook: "Table view: hook refusals and tool calls", cost: "Table view: resource use"}[activeTab] || "Table view";
  $("tGroups").innerHTML = `<thead><tr><th></th>${gs.map((g) => `<th>${wrapName(g.group)}</th>`).join("")}</tr></thead><tbody>` +
    metrics.map(([label, fn, tip]) => `<tr><th scope="row" title="${esc(tip)}">${esc(label)}</th>${gs.map((g) => `<td>${esc(fn(g))}</td>`).join("")}</tr>`).join("") + "</tbody>";

  // every run: the model's name without its prefix, the project by its number, so the table fits the column
  $("runCount").textContent = rows.length;
  const shortModel = (m) => String(m).replace(/^claude-/, "");
  const shortProject = (pr) => String(pr).split("_")[0];
  const sorted = [...rows].sort((a, b) => a.project.localeCompare(b.project) || a.question.localeCompare(b.question));
  const lead = (r) => [esc(r.question), `<span title="${esc(r.project)}">${esc(shortProject(r.project))}</span>`, esc(shortModel(r.model))];
  const leadTips = ["", "The project's number (hover for its full name)", ""];
  table($("tRuns"), ["Question", "Project", "Model", "Moves made", "Allowed by the graph", "…or an adjacent page", "Tool calls", "Refused by the hook", "Answer correct?", "Reasoning makes sense?", "Answer box, % of page", "Agent time", "Cost"],
    sorted.map((r) => [...lead(r), r.moves, r.moves_strict, r.moves_lenient, r.tool_calls, r.hook_rejections, mark(r.answer_status), mark(r.reasoning_status),
      r.answer_box_pct != null ? r.answer_box_pct.toFixed(1) + "%" : "–", r.agent_seconds != null ? duration(r.agent_seconds) : "–", r.cost_usd != null ? money(r.cost_usd) : "–"]),
    [...leadTips, "Moves between two pages the agent opened", "A graph edge, or to or from the index sheet", "The same, plus an adjacent page", "Every tool call the agent made", "Tool calls the hook refused in this run",
     "✓ correct, ✗ wrong, – not graded yet", "✓ makes sense, ✗ does not, – not graded yet", "Boxes on a page averaged, then the pages averaged", "How long the agent ran", "As the Claude CLI reported it"]);
}

/* ---------- answer boxes ----------
   The size of a run's answer boxes is worked out in dashboard_data.py (answer_box_pct): the boxes on a page are averaged, then the
   pages are averaged. A group's bar is the average of its runs' numbers; a tick on the bar is one run. */
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;

const BOX_PALETTE = {light: ["#257de0", "#f47230", "#00b894", "#9b59b6"], dark: ["#338ced", "#e76624", "#00a888", "#b57edc"]};
const projectColors = (projects) => { const pal4 = BOX_PALETTE[dark() ? "dark" : "light"]; return Object.fromEntries(projects.map((pr, i) => [pr, pal4[i % pal4.length]])); };
/* A dot in the two answer box charts compares both models on one question, so it has no colour of a model. Projects get a colour each only
   when the charts are grouped by project (or project and model); in every other grouping all the dots share one colour. */
const colourByProject = () => ["project", "project_model"].includes($("fGroup").value);
const boxColors = (projects) => colourByProject() ? projectColors(projects) : Object.fromEntries(projects.map((pr) => [pr, BOX_PALETTE[dark() ? "dark" : "light"][0]]));
/* Grouped by model, a dot takes the colour of the model that drew the larger answer box on that question (the same colours as the cost, time and
   token charts), so a quick look shows which model boxes more of the page; a tie is grey. */
const groupedByModel = () => $("fGroup").value === "model";
const largerBoxModel = (a, b, m0, m1) => (Math.abs(a - b) < 1e-9 ? null : a > b ? m0 : m1);
const largerColor = (m) => (m ? modelColor(m) : css("--muted"));
function boxMeans(project, slug, m0, m1) {
  const of = (m) => { const v = ROWS.filter((r) => r.project === project && r.question_slug === slug && r.model === m && r.answer_box_pct != null).map((r) => r.answer_box_pct); return v.length ? mean(v) : null; };
  return [of(m0), of(m1)];
}
function modelLegend(el, m0, m1) { drawLegend(el, [[largerColor(m0), `${shortModelName(m0)} drew the larger box`], [largerColor(m1), `${shortModelName(m1)} drew the larger box`]]); }

/* One dot per question: how much of the page the two models' answer boxes cover, the first model across and the second up. A dot on
   the diagonal is a question where both drew boxes of the same size; below it the first model's box is larger. The size of a run's boxes is
   worked out in dashboard_data.py (answer_box_pct); where a model has several runs of a question their numbers are averaged. The scale
   is a square root so that boxes of 0.1% and of 20% of a page can both be read. */
function boxArea(el, gs, rows) {
  const p = pal();
  const models = [...new Set(rows.filter((r) => r.answer_box_pct != null).map((r) => r.model))].sort();
  const projects = [...new Set(rows.map((r) => r.project))].sort();
  const colors = boxColors(projects);
  const old = el.previousElementSibling;
  if (old && old.classList.contains("legend")) old.remove();
  if (models.length < 2) { el.innerHTML = '<div class="muted" style="padding:8px">needs answer boxes from two models</div>'; return; }
  const [m0, m1] = models.slice(0, 2);
  const per = new Map();
  rows.filter((r) => r.answer_box_pct != null && (r.model === m0 || r.model === m1)).forEach((r) => {
    const k = `${r.project}|${r.question_slug}`;
    if (!per.has(k)) per.set(k, {project: r.project, question: r.question, [m0]: [], [m1]: []});
    per.get(k)[r.model].push(r.answer_box_pct);
  });
  const pts = [...per.values()].filter((q) => q[m0].length && q[m1].length).map((q) => ({project: q.project, question: q.question, a: mean(q[m0]), b: mean(q[m1]), color: groupedByModel() ? largerColor(largerBoxModel(mean(q[m0]), mean(q[m1]), m0, m1)) : colors[q.project]}));
  if (!pts.length) { el.innerHTML = '<div class="muted" style="padding:8px">no question has boxes from both models in the runs shown</div>'; return; }
  const [n0, n1] = [m0, m1].map(shortModelName);
  const smaller = pts.filter((q) => q.b < q.a).length;
  $("boxAreaTitle").textContent = `Answer box size per question: ${n0} across, ${n1} up`;
  if (colourByProject()) drawLegend(el, projects.map((pr) => [colors[pr], shortName(pr)]));
  else if (groupedByModel()) modelLegend(el, m0, m1);
  const top = Math.max(10, ...pts.map((q) => Math.max(q.a, q.b)));
  const dom = [0, Math.min(100, Math.ceil(top / 10) * 10)];
  const ticks = [0, 1, 2, 5, 10, 20, 50, 100].filter((v) => v <= dom[1]);
  const ax = (title) => ({type: "quantitative", scale: {type: "sqrt", domain: dom, nice: false}, axis: {title, values: ticks, format: ".0f", labelExpr: "datum.value + '%'"}});
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container", height: "container", config: config(),
    layer: [
      {data: {values: [{v: 0}, {v: dom[1]}]}, mark: {type: "line", color: css("--base"), strokeDash: [4, 4]}, encoding: {x: {field: "v", ...ax(`${n0}: answer box, % of the page`)}, y: {field: "v", ...ax(`${n1}: answer box, % of the page`)}}},
      {data: {values: pts}, mark: {type: "point", filled: true, size: 70, opacity: 0.85, stroke: css("--surface"), strokeWidth: 1},
       encoding: {x: {field: "a", ...ax(`${n0}: answer box, % of the page`)}, y: {field: "b", ...ax(`${n1}: answer box, % of the page`)}, color: {field: "color", type: "nominal", scale: null},
         tooltip: [{field: "question", title: "Question"}, {field: "project", title: "Project"}, {field: "a", title: `${n0}, % of the page`, format: ".2f"}, {field: "b", title: `${n1}, % of the page`, format: ".2f"}]}},
    ],
  }, {actions: false, renderer: "svg"});
  $("boxAreaNote").innerHTML = `One dot per question. A dot below the dashed line is a question where ${esc(n1)} drew the smaller box: <b>${smaller} of ${pts.length}</b>. The scale is a square root, so small boxes are readable.`;
}

/* How far the two models' answer boxes agree, for each question both answered (IoU, from the server: dashboard_data.box_pairs). One dot per
   question on a 0 to 1 line, a row per project (or one per question, or one for all). A question where the models boxed different pages, or
   where only one boxed the page, scores 0 and is drawn at 0 with a count at the end of its row, so it is not averaged into the others. The
   project and question filters apply; the model filter cannot (a pair is both models). */
function boxIou(el) {
  const p = pal();
  const by = $("fGroup").value;
  const pairs = BOX_PAIRS.filter((x) => (!filters.project || x.project === filters.project) && (!filters.question || x.question_slug === filters.question));
  if (!pairs.length) { el.innerHTML = '<div class="muted" style="padding:8px">no question has boxes from both models in the runs shown</div>'; return; }
  const [m0, m1] = pairs[0].models.map(shortModelName);
  $("iouTitle").textContent = `Overlap of the ${m0} and ${m1} boxes (IoU), per question`;
  const key = by === "question" ? (x) => x.question : by === "none" ? () => "All questions" : (x) => x.project;
  const projects = [...new Set(pairs.map((x) => x.project))].sort();
  const colors = boxColors(projects);
  const dots = pairs.map((x, i) => ({group: key(x), question: x.question, project: x.project, iou: x.iou, color: groupedByModel() ? largerColor(largerBoxModel(...boxMeans(x.project, x.question_slug, x.models[0], x.models[1]), x.models[0], x.models[1])) : colors[x.project], j: ((i * 37) % 11) / 11 - 0.5}));
  const groups = [...new Set(dots.map((d) => d.group))].sort();
  const ends = groups.map((g) => {
    const v = dots.filter((d) => d.group === g).map((d) => d.iou).sort((a, b) => a - b);
    const zero = v.filter((i) => i === 0).length;
    return {group: g, text: `${plural(v.length, "question")} · median ${v[Math.floor((v.length - 1) / 2)].toFixed(2)}${zero ? ` · ${zero} at 0` : ""}`};
  });
  const old = el.previousElementSibling;
  if (old && old.classList.contains("legend")) old.remove();
  if (by === "project" || by === "project_model") drawLegend(el, projects.map((pr) => [colors[pr], shortName(pr)]));
  else if (groupedByModel()) modelLegend(el, pairs[0].models[0], pairs[0].models[1]);
  const y = {field: "group", type: "nominal", sort: groups, axis: {title: null, labelLimit: axisLimit(el)}};
  const x = {type: "quantitative", scale: {domain: [-0.04, 1.75]}, axis: {title: "IoU of the two models' boxes (1 is the same region)", values: [0, 0.25, 0.5, 0.75, 1], format: ".2f"}};
  vegaEmbed(el, {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container", height: sizing(el, groups.length, 34), config: config(),
    layer: [
      {data: {values: [{v: 0}]}, mark: {type: "rule", color: css("--base")}, encoding: {x: {field: "v", ...x}}},
      {data: {values: dots}, mark: {type: "point", filled: true, size: 80, opacity: 0.8, stroke: css("--surface"), strokeWidth: 1},
       encoding: {y, yOffset: {field: "j", type: "quantitative", scale: {domain: [-0.5, 0.5], range: [-12, 12]}}, x: {field: "iou", ...x}, color: {field: "color", type: "nominal", scale: null},
         tooltip: [{field: "question", title: "Question"}, {field: "project", title: "Project"}, {field: "iou", title: "IoU", format: ".2f"}]}},
      {data: {values: ends}, mark: {type: "text", align: "right", dx: -2, fontSize: 10.5, color: css("--muted")}, encoding: {y, x: {datum: 1.75, type: "quantitative", scale: x.scale}, text: {field: "text"}}},
    ],
  }, {actions: false, renderer: "svg"});
}

/* ---------- drawing ---------- */
function render() {
  const rows = filtered();
  $("empty").hidden = rows.length > 0;
  $("filterNote").textContent = `${rows.length} of ${ROWS.length} runs`;
  const by = $("fGroup").value;
  const t = total(rows);
  let gs = groups(rows, by);
  if (by !== "none" && $("fAll").checked && gs.length > 0) gs = [t, ...gs];  // "All runs" first, then each project (or model, ...)
  tiles(t);
  if (activeTab === "inspect") crossMatrix($("cMatrix"), rows);
  if (!rows.length) return;
  const draw = {
    inspect: () => {},
    correctness: () => {
      grouped($("cAnswer"), gs, ANSWER_GRADES, (g, k) => g.answer[k], {xTitle: "Runs"});
      grouped($("cReasoning"), gs, REASONING_GRADES, (g, k) => g.reasoning[k], {xTitle: "Runs"});
      byMode($("cTraversal"), gs, TRAVERSAL, (g, k) => g[`moves_${k}`], {xTitle: "Moves made", unit: "Moves", minStep: 3});
      byMode($("cRight"), gs, RELEVANCE, relevanceOf, {xTitle: "Pages opened", unit: "Pages", minStep: 3});
      boxArea($("cBoxArea"), gs, rows);
      boxIou($("cIou"));
      agreeTab(rows);
    },
    hook: () => {
      grouped($("cHook"), gs, HOOKS, (g, k) => g[`hook_${k}`], {xTitle: "Tool calls refused by the hook"});
      hookRate($("cHookRate"), gs);
      callsPies($("cCalls"), rows);
    },
    cost: () => {
      costScatter($("cCost"), rows);
      timeChart($("cTime"), gs);
      tokenChart($("cTokens"), gs);
    },
  };
  draw[activeTab]();
  tables(gs, rows);
}

/* ---------- live data ---------- */
function setStatus(text, ok) { $("statusText").textContent = text; $("status").classList.toggle("stale", !ok); }
async function load(force) {
  try {
    const res = await fetch(SNAPSHOT, {cache: "no-store"});
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    setStatus(`snapshot of ${data.snapshot && data.snapshot.taken ? data.snapshot.taken : 'an earlier day'}`, true);
    if (force || data.version !== version) {
      version = data.version;
      ROWS = data.rows;
      SLICES = data.slices || [];
      BOX_PAIRS = data.box_pairs || [];
      fillFilters();
      render();
    }
  } catch (err) {
    setStatus(`not reaching the server: ${err.message}`, false);
  }
}

function syncTabs() {
  $("charts").dataset.tab = activeTab;
  $("below").dataset.tab = activeTab;
  document.querySelectorAll("#tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === activeTab ? "true" : "false"));
}
document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => { activeTab = b.dataset.tab; syncTabs(); render(); }));
syncTabs();
{ /* a link can open a tab and a grouping: dashboard.html#tab=cost&group=model (used for the README screenshots) */
  const hp = new URLSearchParams(location.hash.slice(1));
  if (["correctness", "hook", "cost", "inspect"].includes(hp.get("tab")) && hp.get("tab") !== "inspect") { activeTab = hp.get("tab"); syncTabs(); }
  if (hp.get("mode") === "percent") { mode = "percent"; document.querySelectorAll(".seg:not(.mini) button").forEach((o) => o.classList.toggle("on", o.dataset.mode === "percent")); }
  if (hp.get("group") && [...$("fGroup").options].some((o) => o.value === hp.get("group"))) $("fGroup").value = hp.get("group");
}

["fProject", "fModel", "fQuestion"].forEach((id) => $(id).addEventListener("change", () => {
  filters.project = $("fProject").value; filters.model = $("fModel").value; filters.question = $("fQuestion").value;
  fillFilters(); render();
}));
$("fGroup").addEventListener("change", render);
$("fAll").addEventListener("change", render);
document.querySelectorAll(".seg:not(.mini) button").forEach((b) => b.addEventListener("click", () => {
  mode = b.dataset.mode;
  document.querySelectorAll(".seg:not(.mini) button").forEach((o) => o.classList.toggle("on", o === b));
  render();
}));
$("refresh").addEventListener("click", () => load(true));
window.addEventListener("resize", () => { clearTimeout(window._rz); window._rz = setTimeout(render, 150); });

load(true);
/* snapshot: read once, no polling */
