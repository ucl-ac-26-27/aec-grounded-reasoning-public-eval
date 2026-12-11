/* The dashboard as one SVG: what is on screen (the filters, the numbers, the tabs and the charts of the open tab), drawn as
   vector shapes and text, so it can be embedded in a page or a README and stays sharp at any size. The charts are Vega's own SVG,
   copied in at their place; everything else (boxes, borders, text) is read from the page: its position and its computed style.
   Used by the "Whole dashboard (SVG)" item of the Download data menu and by make_dashboard_svgs.py (the README pictures).
   Not drawn: shadows, the Export and Download menus, scroll bars. */
"use strict";

function dashboardSvg(only) {  // only: the id of one block to draw on its own (the heatmaps: agreeAnswer, agreeTraversal, agreeDiary)
  const NS = "http://www.w3.org/2000/svg";
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const regions = only ? [document.getElementById(only)] : [document.getElementById("screen")];
  if (!only && document.getElementById("below").dataset.tab === "inspect") regions.push(document.querySelector(".belowright"));  // the squares live below the first screen
  if (!only && document.getElementById("below").dataset.tab === "correctness") regions.push(document.getElementById("agreeBox"));  // the heatmap above the table view
  const boxes = regions.map((r) => r.getBoundingClientRect());
  const left = 0, width = document.documentElement.clientWidth;
  const top = only ? Math.floor(Math.min(...boxes.map((b) => b.top + window.scrollY))) - 8 : 0;  // a block on its own starts at its own top
  const height = Math.ceil(Math.max(...boxes.map((b) => b.bottom + window.scrollY))) + 8 - top;
  const page = getComputedStyle(document.body).backgroundColor;
  const out = [];

  /* colours: "rgba(r, g, b, a)" to a fill and an opacity */
  function paint(c) {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (!m) return c && c !== "transparent" ? {fill: c, op: 1} : null;
    const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    if (a === 0) return null;
    return {fill: `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`, op: a};
  }
  const attrs = (p, prefix = "fill") => (p ? ` ${prefix}="${p.fill}"${p.op < 1 ? ` ${prefix}-opacity="${p.op.toFixed(3)}"` : ""}` : ` ${prefix}="none"`);
  const num = (v) => Math.round(v * 100) / 100;

  function boxOf(el, r, cs) {
    const x = r.left - left, y = r.top + window.scrollY - top, w = r.width, h = r.height;
    if (w < 0.5 || h < 0.5) return;
    const rad = (v, side) => (String(v).endsWith("%") ? (parseFloat(v) / 100) * side : parseFloat(v) || 0);
    const rx = Math.min(rad(cs.borderTopLeftRadius, w), w / 2, h / 2);
    const bg = paint(cs.backgroundColor);
    const sides = ["Top", "Right", "Bottom", "Left"].map((s) => ({s, w: parseFloat(cs[`border${s}Width`]) || 0, style: cs[`border${s}Style`], c: paint(cs[`border${s}Color`])}));
    const drawn = sides.filter((b) => b.w > 0 && b.style !== "none" && b.c);
    const uniform = drawn.length === 4 && sides.every((b) => b.w === sides[0].w && b.style === sides[0].style && b.c.fill === sides[0].c.fill && b.c.op === sides[0].c.op);
    if (bg || uniform) {
      const inset = uniform ? sides[0].w / 2 : 0;
      out.push(`<rect x="${num(x + inset)}" y="${num(y + inset)}" width="${num(w - 2 * inset)}" height="${num(h - 2 * inset)}" rx="${num(Math.max(0, rx - inset))}"${attrs(bg)}` +
        (uniform ? `${attrs(sides[0].c, "stroke")} stroke-width="${sides[0].w}"${sides[0].style === "dashed" ? ' stroke-dasharray="4 3"' : ""}` : "") + "/>");
    }
    if (!uniform) {
      drawn.forEach((b) => {
        const line = {Top: [x, y + b.w / 2, x + w, y + b.w / 2], Bottom: [x, y + h - b.w / 2, x + w, y + h - b.w / 2], Left: [x + b.w / 2, y, x + b.w / 2, y + h], Right: [x + w - b.w / 2, y, x + w - b.w / 2, y + h]}[b.s];
        out.push(`<line x1="${num(line[0])}" y1="${num(line[1])}" x2="${num(line[2])}" y2="${num(line[3])}"${attrs(b.c, "stroke")} stroke-width="${b.w}"/>`);
      });
    }
  }

  /* text: one <text> per line of each text node, found word by word from the browser's own layout */
  function textOf(node, cs) {
    const raw = node.nodeValue;
    if (!raw.trim()) return;
    const words = [];
    const re = /\S+/g;
    let m;
    while ((m = re.exec(raw))) {
      const rg = document.createRange();
      rg.setStart(node, m.index);
      rg.setEnd(node, m.index + m[0].length);
      const rects = [...rg.getClientRects()].filter((q) => q.width > 0);
      if (rects.length) words.push({t: m[0], r: rects[0]});
    }
    const lines = [];
    words.forEach((w) => {
      const line = lines.find((l) => Math.abs(l.top - w.r.top) < 3);
      if (line) line.words.push(w); else lines.push({top: w.r.top, words: [w]});
    });
    const fill = paint(cs.color);
    const size = parseFloat(cs.fontSize);
    lines.forEach((l) => {
      const first = l.words[0].r;
      let t = l.words.map((w) => w.t).join(" ");
      if (cs.textTransform === "uppercase") t = t.toUpperCase();
      const last = l.words[l.words.length - 1].r;
      const style = `font-family:${esc(cs.fontFamily)};font-size:${size}px;font-weight:${cs.fontWeight};` + (cs.fontStyle !== "normal" ? `font-style:${cs.fontStyle};` : "") + (cs.letterSpacing !== "normal" ? `letter-spacing:${cs.letterSpacing};` : "");
      out.push(`<text x="${num(first.left - left)}" y="${num(first.top + window.scrollY - top + first.height / 2)}" dominant-baseline="central" textLength="${num(last.right - first.left)}" lengthAdjust="spacing"${attrs(fill)} style="${style}">${esc(t)}</text>`);
    });
  }

  function walk(el) {
    if (el.nodeType !== 1) return;
    const cs = getComputedStyle(el);
    if (el.hidden || cs.display === "none" || cs.visibility === "hidden" || /^(SCRIPT|STYLE)$/.test(el.tagName) || el.classList.contains("export")) return;
    const r = el.getBoundingClientRect();
    if (el.tagName.toLowerCase() === "svg") {  // a chart: Vega's own SVG, put at its place
      if (r.width < 1 || r.height < 1) return;
      const copy = el.cloneNode(true);
      copy.setAttribute("xmlns", NS);
      copy.setAttribute("x", num(r.left - left));
      copy.setAttribute("y", num(r.top + window.scrollY - top));
      copy.setAttribute("width", num(r.width));
      copy.setAttribute("height", num(r.height));
      if (!copy.getAttribute("viewBox")) copy.setAttribute("viewBox", `0 0 ${el.getAttribute("width") || r.width} ${el.getAttribute("height") || r.height}`);
      copy.removeAttribute("class");
      copy.removeAttribute("style");
      out.push(new XMLSerializer().serializeToString(copy));
      return;
    }
    boxOf(el, r, cs);
    const tag = el.tagName;
    if (tag === "SELECT") {  // the chosen option, in the control's own box
      const rg = el.options[el.selectedIndex];
      out.push(`<text x="${num(r.left - left + 8)}" y="${num(r.top + window.scrollY - top + r.height / 2)}" dominant-baseline="central"${attrs(paint(cs.color))} style="font-family:${esc(cs.fontFamily)};font-size:${cs.fontSize}">${esc(rg ? rg.text : "")}</text>`);
      out.push(`<path d="M${num(r.right - left - 17)} ${num(r.top + window.scrollY - top + r.height / 2 - 2)} l4 4 l4 -4" fill="none" stroke="${paint(cs.color).fill}" stroke-width="1.5"/>`);
      return;
    }
    if (tag === "INPUT" && el.type === "checkbox") {
      const x = r.left - left, y = r.top + window.scrollY - top;
      out.push(`<rect x="${num(x)}" y="${num(y)}" width="${num(r.width)}" height="${num(r.height)}" rx="3"${attrs(el.checked ? {fill: "#257de0", op: 1} : null)}${attrs({fill: el.checked ? "#257de0" : "#888888", op: 1}, "stroke")} stroke-width="1"/>`);
      if (el.checked) out.push(`<path d="M${num(x + r.width * 0.25)} ${num(y + r.height * 0.52)} l${num(r.width * 0.2)} ${num(r.height * 0.2)} l${num(r.width * 0.32)} ${num(-r.height * 0.4)}" fill="none" stroke="#ffffff" stroke-width="1.8"/>`);
      return;
    }
    el.childNodes.forEach((c) => (c.nodeType === 3 ? textOf(c, cs) : walk(c)));
  }
  regions.forEach(walk);
  return `<svg xmlns="${NS}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img">\n<rect width="${width}" height="${height}" fill="${paint(page).fill}"/>\n${out.join("\n")}\n</svg>\n`;
}

/* make_dashboard_svgs.py opens the page with #svg=1 in a headless browser: once the charts are drawn the SVG is put in a
   <textarea id="svgout"> that the script reads back. */
if (/(^|[#&])svg=1/.test(location.hash)) {
  const wait = setInterval(() => {
    const live = document.getElementById("statusText").textContent.startsWith("live");
    const charts = [...document.querySelectorAll(".chart svg")].filter((s) => s.getBoundingClientRect().width > 50);
    if (!live || !charts.length) return;
    clearInterval(wait);
    setTimeout(() => {
      const box = document.createElement("textarea");
      box.id = "svgout";
      const only = (/[#&]only=(\w+)/.exec(location.hash) || [])[1];
      box.textContent = dashboardSvg(only);  // text content, not .value: the page's DOM is what the script reads back
      document.body.appendChild(box);
    }, 2500);
  }, 500);
}
