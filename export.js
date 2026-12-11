/* Downloads for anyone looking at the dashboard: each chart as SVG or PNG (the picture) and CSV or JSON (the numbers drawn),
   the runs the filters leave as CSV or JSON, and each table as CSV. Loaded before dashboard.js: it wraps vegaEmbed so every
   chart the dashboard draws gets its own Export control, and nothing in the drawing code has to know. */
"use strict";

(function () {
  const plainEmbed = window.vegaEmbed;
  const surface = () => getComputedStyle(document.documentElement).getPropertyValue("--surface").trim() || "#ffffff";

  /* ---------- saving a file ---------- */
  function save(name, blobOrText, type) {
    const blob = blobOrText instanceof Blob ? blobOrText : new Blob([blobOrText], {type});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const slug = (s) => String(s || "chart").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "chart";

  /* ---------- rows to CSV / JSON ---------- */
  function flatten(obj, prefix = "", out = {}) {
    for (const [k, v] of Object.entries(obj || {})) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
      else out[key] = Array.isArray(v) ? JSON.stringify(v) : v;
    }
    return out;
  }
  const cell = (v) => {
    if (v == null) return "";
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  function toCsv(rows) {
    const flat = rows.map((r) => flatten(r));
    const cols = [...new Set(flat.flatMap((r) => Object.keys(r)))];
    return [cols.map(cell).join(","), ...flat.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
  }
  const toJson = (rows) => JSON.stringify(rows, null, 2) + "\n";
  const clean = (rows) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith("_"))));  // Vega adds its own bookkeeping fields

  /* the numbers a chart draws: the inline values of its spec (every chart here has them) */
  function chartRows(spec, res) {
    const inline = spec.data && Array.isArray(spec.data.values) ? spec.data.values
      : spec.datasets ? Object.values(spec.datasets)[0] : null;
    if (inline) return clean(inline);
    const name = ((res.vgSpec.data || []).find((d) => /^source_/.test(d.name)) || {}).name;
    return name ? clean(res.view.data(name)) : [];
  }

  /* ---------- the per-chart control ---------- */
  const menus = new WeakMap();  // card -> {name, embeds: [{el, spec, res}]}

  async function picture(res, kind) {
    if (kind === "svg") {
      const svg = await res.view.toSVG();
      return new Blob([svg.replace("<svg ", `<svg style="background:${surface()}" `)], {type: "image/svg+xml"});
    }
    const canvas = await res.view.toCanvas(2);
    const flat = document.createElement("canvas");
    flat.width = canvas.width;
    flat.height = canvas.height;
    const ctx = flat.getContext("2d");
    ctx.fillStyle = surface();
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(canvas, 0, 0);
    return new Promise((done) => flat.toBlob(done, "image/png"));
  }

  async function download(card, kind) {
    const entry = menus.get(card);
    const live = entry.embeds.filter((e) => e.el.isConnected);
    for (const [i, e] of live.entries()) {
      const name = entry.name + (live.length > 1 ? `-${i + 1}` : "");
      if (kind === "svg" || kind === "png") save(`${name}.${kind}`, await picture(e.res, kind));
      else {
        const rows = chartRows(e.spec, e.res);
        save(`${name}.${kind}`, kind === "csv" ? toCsv(rows) : toJson(rows), kind === "csv" ? "text/csv" : "application/json");
      }
    }
  }

  function control(card) {
    const box = document.createElement("span");
    box.className = "export";
    box.innerHTML = `<button type="button" class="exportbtn" aria-haspopup="true" title="Download this chart">Export ▾</button>` +
      `<span class="exportmenu" hidden>${["svg", "png", "csv", "json"].map((k) => `<button type="button" data-kind="${k}">${k.toUpperCase()}</button>`).join("")}</span>`;
    const menu = box.querySelector(".exportmenu");
    box.querySelector(".exportbtn").addEventListener("click", (ev) => { ev.stopPropagation(); closeMenus(menu); menu.hidden = !menu.hidden; });
    menu.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-kind]");
      if (b) { menu.hidden = true; download(card, b.dataset.kind); }
    });
    return box;
  }
  function closeMenus(except) { document.querySelectorAll(".exportmenu").forEach((m) => { if (m !== except) m.hidden = true; }); }
  document.addEventListener("click", () => closeMenus(null));
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closeMenus(null); });

  window.vegaEmbed = function (el, spec, opts) {
    return plainEmbed(el, spec, opts).then((res) => {
      const card = el.closest("figure.card");
      if (card) {
        let entry = menus.get(card);
        if (!entry) {
          const caption = card.querySelector("figcaption");
          entry = {name: slug(caption ? caption.textContent : card.id), embeds: []};
          menus.set(card, entry);
          card.classList.add("exportable");
          (caption || card).appendChild(control(card));
        }
        entry.embeds = entry.embeds.filter((e) => e.el !== el && e.el.isConnected).concat([{el, spec, res}]);
      }
      return res;
    });
  };

  /* ---------- the runs the filters leave, and the tables ---------- */
  function tableRows(table) {
    return [...table.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent.replace(/\s+/g, " ").trim()));
  }
  function addPageControls() {
    const top = document.getElementById("refresh");
    const wrap = document.createElement("span");
    wrap.className = "export pageexport";
    wrap.innerHTML = `<button type="button" class="exportbtn" aria-haspopup="true" title="Download the runs the filters leave, or a table">Download data ▾</button>` +
      `<span class="exportmenu" hidden>` +
      `<button type="button" data-do="runs-csv">Runs (CSV)</button><button type="button" data-do="runs-json">Runs (JSON)</button>` +
      `<button type="button" data-do="runs-table">Table of every run (CSV)</button><button type="button" data-do="groups-table">Summary table (CSV)</button>` +
      `<button type="button" data-do="page-svg">Whole dashboard, this tab (SVG)</button></span>`;
    top.parentNode.insertBefore(wrap, top);
    const menu = wrap.querySelector(".exportmenu");
    wrap.querySelector(".exportbtn").addEventListener("click", (ev) => { ev.stopPropagation(); closeMenus(menu); menu.hidden = !menu.hidden; });
    menu.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-do]");
      if (!b) return;
      menu.hidden = true;
      const rows = () => clean(filtered());  // the runs the filters leave (a function of dashboard.js)
      const csvOf = (table) => tableRows(table).map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
      ({
        "runs-csv": () => save("runs.csv", toCsv(rows()), "text/csv"),
        "runs-json": () => save("runs.json", toJson(rows()), "application/json"),
        "runs-table": () => save("every-run-table.csv", csvOf(document.getElementById("tRuns")), "text/csv"),
        "page-svg": () => save(`dashboard-${activeTab}.svg`, dashboardSvg(), "image/svg+xml"),
        "groups-table": () => save("summary-table.csv", csvOf(document.getElementById("tGroups")), "text/csv"),
      })[b.dataset.do]();
    });
  }
  document.addEventListener("DOMContentLoaded", addPageControls);
  if (document.readyState !== "loading") addPageControls();
})();
