/* Read skill levels from a screenshot of the in-game Skills screen (the grid
   with "TOTAL LEVEL" at the top). Free and in the browser: Tesseract.js
   (OCR) is loaded from a CDN the first time it is used, no key, no account.

   The pure part (tokens -> levels) is separate from the browser part (image
   -> tokens) so it can be tested in node:  Scan.solve(passes) .

   How it stays honest: three differently-prepared copies of the picture are
   read, each level is voted on, and the game's own TOTAL LEVEL is used as a
   checksum. Anything uncertain is flagged for the review screen. */
(function (root) {
  "use strict";

  // The in-game grid reads left to right, then down. 3 columns.
  var GRID = ["Attack", "Ranged", "Magic", "Prayer", "Mining", "Woodcutting", "Artisan",
    "Construction", "Cooking", "Runecrafting", "Farming", "Fishing", "Agility"];
  var COLS = 3;
  var ROWS = Math.ceil(GRID.length / COLS);

  // ---------------------------------------------------------------- pure part
  // A token is {text, x0, y0, x1, y1} from OCR. A "pass" is a list of tokens.
  function numberOf(text) {
    var m = /^[^0-9A-Za-z]*([0-9]{1,4})[^0-9A-Za-z]*$/.exec(String(text).trim());
    return m ? parseInt(m[1], 10) : null;
  }
  function prep(pass) {
    var out = [];
    pass.forEach(function (t) {
      var v = numberOf(t.text);
      if (v === null) return;
      out.push({ v: v, x0: t.x0, y0: t.y0, w: Math.max(1, t.x1 - t.x0), h: Math.max(1, t.y1 - t.y0) });
    });
    return out;
  }
  // The small "99" printed under every level is the skill's maximum, not a
  // level. It always sits down and to the right of its level, so a "99" that
  // has another number up and to its left is a label and is dropped.
  function levelTokens(nums) {
    return nums.filter(function (t) {
      if (t.v < 1 || t.v > 99) return false;
      if (t.v === 99) {
        var isLabel = nums.some(function (u) {
          if (u === t || u.v > 99) return false;
          var dx = t.x0 - u.x0, dy = t.y0 - u.y0;
          return dx > 0.8 * t.w && dx < 3.2 * t.w && dy > 0.8 * t.h && dy < 3.2 * t.h;
        });
        if (isLabel) return false;
      }
      return true;
    });
  }
  // 1-D clustering: sorted values, a new cluster when the gap exceeds tol.
  function cluster(items, key, tol) {
    var s = items.slice().sort(function (a, b) { return a[key] - b[key]; });
    var out = [];
    s.forEach(function (it) {
      var c = out[out.length - 1];
      if (c && it[key] - c.last <= tol) { c.items.push(it); c.last = it[key]; c.sum += it[key]; }
      else out.push({ items: [it], last: it[key], sum: it[key] });
    });
    out.forEach(function (c) { c.mean = c.sum / c.items.length; });
    return out;
  }
  function pickTop(clusters, n, minSupport) {
    return clusters.filter(function (c) { return c.items.length >= minSupport; })
      .sort(function (a, b) { return b.items.length - a.items.length; })
      .slice(0, n)
      .sort(function (a, b) { return a.mean - b.mean; });
  }
  function nearest(clusters, val) {
    var best = -1, bd = Infinity;
    clusters.forEach(function (c, i) { var d = Math.abs(c.mean - val); if (d < bd) { bd = d; best = i; } });
    return { i: best, d: bd };
  }

  // passes: array of token lists. opts.extra = {cellIndex: [values]} are
  // targeted re-reads of one cell, counted double. Returns
  // { cells:[{name,value,status,note}], total, sum, matches, problem, geo }
  // where geo says where each cell's level number sits (for re-reading).
  function fail(msg) { return { cells: [], total: null, sum: 0, matches: false, problem: msg, geo: null }; }
  function solve(passes, opts) {
    opts = opts || {};
    var all = [], bigs = [], passCount = passes.length;
    passes.forEach(function (p, pi) {
      var nums = prep(p);
      levelTokens(nums).forEach(function (t) { t.pass = pi; all.push(t); });
      nums.forEach(function (t) { if (t.v >= 100 && t.v <= 1500) bigs.push(t); });
      // A level is 1 or 2 digits. A 3-digit read inside the grid is a level
      // with the edge of the "/" glued on (584 is 58), so keep its first two.
      nums.forEach(function (t) {
        if (t.v >= 100 && t.v <= 999) { var q = { v: Math.floor(t.v / 10), x0: t.x0, y0: t.y0, w: t.w, h: t.h, pass: pi, glued: true }; all.push(q); }
      });
    });
    if (!all.length) return fail("Could not find any numbers. Try a flatter, brighter screenshot of the Skills screen.");

    var solid = all.filter(function (t) { return !t.glued; });
    var avgW = solid.reduce(function (a, t) { return a + t.w; }, 0) / Math.max(1, solid.length) || 40;
    var avgH = solid.reduce(function (a, t) { return a + t.h; }, 0) / Math.max(1, solid.length) || 30;
    var support = Math.min(2, passCount);
    var colC = pickTop(cluster(solid, "x0", avgW * 0.9), COLS, support);
    if (colC.length < 2) return fail("Could not find the skill grid. Make sure the whole Skills screen is in the picture.");
    // Columns are evenly spaced: fill in any that were not found.
    var cstep = Math.min.apply(null, colC.slice(1).map(function (x, i) { return x.mean - colC[i].mean; }));
    var colX = [], k;
    for (k = 0; k < COLS; k++) colX.push(colC[0].mean + k * cstep);
    var inCols = all.filter(function (t) { return Math.abs(colX[Math.round((t.x0 - colX[0]) / cstep)] - t.x0 || 0) <= avgW * 0.9 && Math.round((t.x0 - colX[0]) / cstep) >= 0 && Math.round((t.x0 - colX[0]) / cstep) < COLS; });
    var rowC = pickTop(cluster(inCols.filter(function (t) { return !t.glued; }), "y0", avgH * 0.8), ROWS, support);
    if (!rowC.length) return fail("Could not find the skill grid.");
    var rstep = rowC.length > 1 ? Math.min.apply(null, rowC.slice(1).map(function (x, i) { return x.mean - rowC[i].mean; })) : avgH * 2.6;
    var rowY = [];
    for (k = 0; k < ROWS; k++) rowY.push(rowC[0].mean + k * rstep);

    var votes = {};
    function add(idx, v, wt) { if (idx < 0 || idx >= GRID.length) return; var t = (votes[idx] = votes[idx] || {}); t[v] = (t[v] || 0) + wt; }
    inCols.forEach(function (t) {
      var ci = Math.round((t.x0 - colX[0]) / cstep), ri = Math.round((t.y0 - rowY[0]) / rstep);
      if (ri < 0 || ri >= ROWS || Math.abs(rowY[ri] - t.y0) > avgH * 1.0) return;
      var wt = (t.v < 10 ? 0.4 : 1) * (t.glued ? 0.7 : 1);
      add(ri * COLS + ci, t.v, wt);
    });
    Object.keys(opts.extra || {}).forEach(function (i) { opts.extra[i].forEach(function (v) { add(+i, v, 1.5); }); });

    var cells = GRID.map(function (name, idx) {
      var tally = votes[idx] || {};
      var keys = Object.keys(tally).sort(function (a, b) { return tally[b] - tally[a]; });
      if (!keys.length) return { name: name, value: null, status: "missing", note: "Not read", alts: [] };
      var top = keys[0], lead = tally[top] - (keys[1] ? tally[keys[1]] : 0);
      var good = tally[top] >= 2 && lead >= 1;
      return { name: name, value: parseInt(top, 10), status: good ? "ok" : "check",
        note: good ? "" : (keys.length > 1 ? "Reads disagreed: " + keys.join(" / ") : "Only read once"),
        alts: keys.map(Number) };
    });

    // The game's TOTAL LEVEL sits above the grid: the 3-4 digit number seen most.
    var total = null, best = 0, tl = {};
    bigs.forEach(function (t) { if (t.y0 < rowY[0]) tl[t.v] = (tl[t.v] || 0) + 1; });
    Object.keys(tl).forEach(function (v) { if (tl[v] > best) { best = tl[v]; total = parseInt(v, 10); } });
    var sum = function () { return cells.reduce(function (a, c) { return a + (c.value || 0); }, 0); };

    // One doubtful or missing cell and a known total: the total decides.
    if (total !== null && sum() !== total) {
      var doubt = cells.filter(function (c) { return c.status !== "ok"; });
      if (doubt.length === 1) {
        var c = doubt[0], v = total - (sum() - (c.value || 0));
        if (v >= 1 && v <= 99) { c.value = v; c.status = "check"; c.note = "Set from the in-game total"; }
      }
    }
    var s = sum();
    return { cells: cells, total: total, sum: s, matches: total !== null && s === total, problem: "",
      geo: { colX: colX, rowY: rowY, w: avgW, h: avgH } };
  }

  // -------------------------------------------------------------- browser part
  var tessPromise = null;
  function loadTesseract() {
    if (tessPromise) return tessPromise;
    tessPromise = new Promise(function (resolve, reject) {
      if (root.Tesseract) return resolve(root.Tesseract);
      var s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
      s.onload = function () { resolve(root.Tesseract); };
      s.onerror = function () { tessPromise = null; reject(new Error("Could not load the reader. Check your connection and try again.")); };
      document.head.appendChild(s);
    });
    return tessPromise;
  }
  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("That file is not a picture I can open.")); };
      img.src = url;
    });
  }
  function toCanvas(img) {
    var w = img.naturalWidth, h = img.naturalHeight, max = 2400;
    var k = Math.min(1, max / Math.max(w, h));
    var c = document.createElement("canvas");
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c;
  }
  // mode: "plain" | "gray" | "invert" (white text becomes black on white)
  function variant(base, mode) {
    if (mode === "plain") return base;
    var c = document.createElement("canvas"); c.width = base.width; c.height = base.height;
    var g = c.getContext("2d"); g.drawImage(base, 0, 0);
    var d = g.getImageData(0, 0, c.width, c.height), p = d.data, i, lo = 255, hi = 0, L = new Uint8Array(c.width * c.height);
    for (i = 0; i < L.length; i++) {
      var y = (p[i * 4] * 0.299 + p[i * 4 + 1] * 0.587 + p[i * 4 + 2] * 0.114) | 0;
      L[i] = y; if (y < lo) lo = y; if (y > hi) hi = y;
    }
    var span = Math.max(1, hi - lo);
    for (i = 0; i < L.length; i++) {
      var v = ((L[i] - lo) * 255 / span) | 0;
      if (mode === "invert") v = v > 150 ? 0 : 255;
      p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v; p[i * 4 + 3] = 255;
    }
    g.putImageData(d, 0, 0);
    return c;
  }
  function wordsOf(data) {
    var out = [];
    (data.blocks || []).forEach(function (b) { (b.paragraphs || []).forEach(function (p) { (p.lines || []).forEach(function (l) {
      (l.words || []).forEach(function (w) { out.push({ text: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 }); });
    }); }); });
    if (!out.length && data.words) data.words.forEach(function (w) { out.push({ text: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 }); });
    return out;
  }

  // Cut one cell's level number out of the picture, scale it up and make it
  // black on white at a given brightness cut. Returns a canvas.
  function cropVariant(base, geo, idx, thr) {
    var c = idx % COLS, r = Math.floor(idx / COLS);
    var x = Math.max(0, Math.round(geo.colX[c] - 0.3 * geo.w)), y = Math.max(0, Math.round(geo.rowY[r] - 0.35 * geo.h));
    var w = Math.min(base.width - x, Math.round(1.75 * geo.w)), h = Math.min(base.height - y, Math.round(1.8 * geo.h));
    var k = 180 / Math.max(1, h), pad = 20;
    var out = document.createElement("canvas"); out.width = Math.round(w * k) + pad * 2; out.height = 180 + pad * 2;
    var g = out.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, out.width, out.height);
    g.drawImage(base, x, y, w, h, pad, pad, Math.round(w * k), 180);
    var d = g.getImageData(0, 0, out.width, out.height), p = d.data;
    for (var i = 0; i < p.length; i += 4) {
      var l = p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114;
      var v = l > thr ? 0 : 255; p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = 255;
    }
    // the padding stayed white before thresholding (l=255 -> black); repaint it
    g.putImageData(d, 0, 0);
    g.fillStyle = "#fff"; g.fillRect(0, 0, pad, out.height); g.fillRect(out.width - pad, 0, pad, out.height);
    g.fillRect(0, 0, out.width, pad); g.fillRect(0, out.height - pad, out.width, pad);
    return out;
  }
  function refine(worker, base, first, say) {
    if (!first.geo) return Promise.resolve(first);
    var extra = {}, jobs = [], thrs = [120, 150, 180];
    return worker.setParameters({ tessedit_pageseg_mode: "8", tessedit_char_whitelist: "0123456789" }).then(function () {
      var chain = Promise.resolve();
      GRID.forEach(function (name, idx) {
        chain = chain.then(function () {
          say("Double-checking each level (" + (idx + 1) + " of " + GRID.length + ")...");
          var inner = Promise.resolve();
          thrs.forEach(function (t) {
            inner = inner.then(function () {
              return worker.recognize(cropVariant(base, first.geo, idx, t)).then(function (res) {
                var m = /^[0-9]{1,3}/.exec(String(res.data.text || "").replace(/[^0-9]/g, ""));
                if (!m) return;
                var v = parseInt(m[0].slice(0, 2), 10);   // 3 digits = level + slash edge
                if (v >= 1 && v <= 99) (extra[idx] = extra[idx] || []).push(v);
              });
            });
          });
          return inner;
        });
      });
      return chain;
    }).then(function () { return { extra: extra }; });
  }

  // file -> Promise<solve() result>. onStatus(message) for progress.
  function readFile(file, onStatus) {
    var say = onStatus || function () {};
    say("Loading the reader (first time only)...");
    return Promise.all([loadTesseract(), loadImage(file)]).then(function (r) {
      var T = r[0], base = toCanvas(r[1]);
      return T.createWorker("eng").then(function (worker) {
        return worker.setParameters({ tessedit_pageseg_mode: "11" }).then(function () {
          var modes = ["plain", "gray", "invert"], passes = [];
          var chain = Promise.resolve();
          modes.forEach(function (m, i) {
            chain = chain.then(function () {
              say("Reading the screenshot (" + (i + 1) + " of " + modes.length + ")...");
              return worker.recognize(variant(base, m), {}, { blocks: true }).then(function (res) { passes.push(wordsOf(res.data)); });
            });
          });
          return chain.then(function () {
            var first = solve(passes);
            return refine(worker, base, first, say).then(function (o) { return solve(passes, o); });
          }).then(function (res) { return worker.terminate().then(function () { return res; }); },
                  function (err) { worker.terminate(); throw err; });
        });
      });
    });
  }

  root.Scan = { GRID: GRID, solve: solve, readFile: readFile };
  if (typeof module !== "undefined" && module.exports) module.exports = root.Scan;
})(typeof window !== "undefined" ? window : globalThis);
