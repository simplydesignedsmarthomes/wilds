/* Read progress from pictures or a video of the game: skill levels from the
   Skills grid ("TOTAL LEVEL" at the top) and quests from the Map screen's
   Quests list (Active and Completed tabs). Free and in the browser:
   Tesseract.js (OCR) is loaded from a CDN the first time it is used, no key,
   no account, nothing is uploaded.

   The pure parts (tokens -> levels, words -> quests) are separate from the
   browser part (picture -> words) so they can be tested in node:
   Scan.solve(passes), Scan.questsIn(words, names), Scan.mergeQuests(frames).

   How it stays honest: levels are voted on across several reads and checked
   against the game's own TOTAL LEVEL. Quests are matched against the app's own
   quest names, so a misread can only ever land on a real quest, and anything
   shaky is flagged. Nothing is saved until the review screen is applied. */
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

  // -------------------------------------------------------- pure part: quests
  var LOOKALIKE = { "0": "O", "1": "I", "|": "I", "!": "", "5": "S", "8": "B", "$": "S" };
  function letters(s) {
    return String(s).toUpperCase().replace(/[01|!58$]/g, function (c) { return LOOKALIKE[c]; }).replace(/[^A-Z]/g, "");
  }
  // The game's small capitals get mistaken for each other (DOG reads "poG"), so
  // swapping a look-alike pair costs half as much as a plain wrong letter.
  var TWINS = {};
  "DP DO CG OQ IL IT UV MN EF HN BR VW CO KX".split(" ").forEach(function (t) { TWINS[t] = TWINS[t[1] + t[0]] = 1; });
  function swap(a, b) { return a === b ? 0 : TWINS[a + b] ? 0.5 : 1; }
  // Cheapest way to find `name` inside `line`: {cost, start, end}. Letters
  // before and after the match are free here and judged by the caller.
  function findIn(line, name) {
    var n = line.length, m = name.length, prev = [], from = [], i, j;
    for (j = 0; j <= n; j++) { prev[j] = 0; from[j] = j; }
    for (i = 1; i <= m; i++) {
      var cur = [i], cf = [0];
      for (j = 1; j <= n; j++) {
        var sub = prev[j - 1] + swap(name[i - 1], line[j - 1]), del = prev[j] + 1, ins = cur[j - 1] + 1;
        if (sub <= del && sub <= ins) { cur[j] = sub; cf[j] = from[j - 1]; }
        else if (del <= ins) { cur[j] = del; cf[j] = from[j]; }
        else { cur[j] = ins; cf[j] = cf[j - 1]; }
      }
      prev = cur; from = cf;
    }
    var best = { cost: Infinity, start: 0, end: 0 };
    for (j = 0; j <= n; j++) if (prev[j] < best.cost) best = { cost: prev[j], start: from[j], end: j };
    return best;
  }
  // The game slides long names sideways to fit, so the front can be cut off.
  function spellings(name) {
    var k = letters(name), out = [k];
    if (k.length >= 18) out.push(k.slice(3), k.slice(6));
    return out;
  }
  // Text line -> {name, cost, sure} or null.
  function questInLine(text, names) {
    var line = letters(text), best = null;
    if (line.length < 5) return null;
    names.forEach(function (name) {
      spellings(name).forEach(function (key) {
        var hit = findIn(line, key), ratio = hit.cost / key.length;
        var limit = key.length < 9 ? 1 : Math.floor(key.length * 0.24);
        if (hit.cost > limit) return;
        // The name starts the row; only the icon can leave junk before it.
        if (hit.start > 4) return;
        // A sentence that happens to open with a short quest name is not it.
        if (key.length < 9 && line.length - hit.end > 14) return;
        var score = key.length - 2.5 * hit.cost;
        if (!best || score > best.score) best = { name: name, cost: hit.cost, ratio: ratio, score: score, rest: line.slice(hit.end), sure: ratio <= 0.13 };
      });
    });
    return best;
  }
  // Words -> rows. Photos of a TV are tilted, so a word joins the row whose
  // last word it sits next to, not one fixed height across the picture.
  function rowsOf(words) {
    var rows = [];
    words.filter(function (w) { return /[A-Za-z0-9]/.test(w.text); }).sort(function (a, b) { return a.x0 - b.x0; }).forEach(function (w) {
      var h = w.y1 - w.y0, yc = (w.y0 + w.y1) / 2, best = null, bd = Infinity;
      rows.forEach(function (r) {
        var l = r.last, lh = l.y1 - l.y0, H = Math.max(h, lh), gap = w.x0 - l.x1, dy = Math.abs(yc - (l.y0 + l.y1) / 2);
        if (gap < -0.6 * H || gap > 2.2 * H || dy > 0.6 * H) return;
        var d = dy + Math.max(0, gap) * 0.3;
        if (d < bd) { bd = d; best = r; }
      });
      if (best) { best.words.push(w); best.last = w; } else rows.push({ words: [w], last: w });
    });
    return rows.map(function (r) {
      var ws = r.words, hs = ws.map(function (w) { return w.y1 - w.y0; }).sort(function (a, b) { return a - b; });
      return { text: ws.map(function (w) { return w.text; }).join(" "), h: hs[hs.length >> 1],
        x0: ws[0].x0, x1: Math.max.apply(null, ws.map(function (w) { return w.x1; })),
        y0: Math.min.apply(null, ws.map(function (w) { return w.y0; })), y1: Math.max.apply(null, ws.map(function (w) { return w.y1; })) };
    });
  }
  // ---- pure part: the Skills grid as a lattice
  // Every box prints its maximum, "99", in the same corner. Those labels are
  // the anchors: their rough spots are known from the title, a straight-line fit
  // through the ones that were read takes out tilt and scale, and each level is
  // then a fixed step up and to the left of its own label.
  // title: {x, y, e} = middle of the title text and the width of "LEVEL".
  // The title is only a rough guide, so several starting guesses are tried and
  // the one that puts the most labels on their own box wins. A grid read one row
  // off always loses labels, because the last row has a single box.
  function fitLattice(anchors, title) {
    var best = null;
    [0, -1, 1].forEach(function (shift) { [1, 0.94, 1.06, 0.88, 1.12, 0.82, 1.19, 0.76, 1.26, 0.7, 1.34, 0.64].forEach(function (z) {
      var f = fitFrom(anchors, title, title.e * z, shift); if (f && (!best || f.boxes > best.boxes || (f.boxes === best.boxes && f.err < best.err * 0.7))) best = f;
    }); });
    return best;
  }
  function fitFrom(anchors, title, e, shift) {
    var px = 2.32 * e, py = 0.83 * e, pts = [], round, boxes;
    var X = [title.x - 1.54 * e, px, 0], Y = [title.y + 1.17 * e + shift * py, 0, py];   // x = X0 + X1*col + X2*row
    for (round = 0; round < 4; round++) {
      pts = []; boxes = {};
      var det = X[1] * Y[2] - X[2] * Y[1], err = 0; if (!det) return null;
      anchors.forEach(function (a) {
        var dx = a.x - X[0], dy = a.y - Y[0], c = (dx * Y[2] - dy * X[2]) / det, r = (dy * X[1] - dx * Y[1]) / det, ci = Math.round(c), ri = Math.round(r);
        if (ci < 0 || ci >= COLS || ri < 0 || ri >= ROWS || ri * COLS + ci >= GRID.length) return;
        if (Math.abs(c - ci) > [0.14, 0.14, 0.09, 0.06][round] || Math.abs(r - ri) > [0.3, 0.16, 0.12, 0.1][round]) return;
        pts.push({ c: ci, r: ri, x: a.x, y: a.y }); boxes[ri * COLS + ci] = 1; err += Math.abs(r - ri);
      });
      var cs = {}, rs = {}; pts.forEach(function (p) { cs[p.c] = 1; rs[p.r] = 1; });
      if (pts.length < 5 || Object.keys(cs).length < 2 || Object.keys(rs).length < 3) return null;
      X = plane(pts, "x"); Y = plane(pts, "y"); if (!X || !Y) return null;
      var shape = X[1] / Y[2]; if (shape < 2.2 || shape > 3.4) return null;
    }
    return { X: X, Y: Y, boxes: Object.keys(boxes).length, err: err / pts.length };
  }
  // Least squares for v = a + b*col + c*row.
  function plane(pts, key) {
    var n = pts.length, sc = 0, sr = 0, scc = 0, srr = 0, scr = 0, sv = 0, scv = 0, srv = 0;
    pts.forEach(function (p) { var v = p[key]; sc += p.c; sr += p.r; scc += p.c * p.c; srr += p.r * p.r; scr += p.c * p.r; sv += v; scv += p.c * v; srv += p.r * v; });
    var a = scc - sc * sc / n, b = scr - sc * sr / n, d = srr - sr * sr / n, u = scv - sc * sv / n, w = srv - sr * sv / n, det = a * d - b * b;
    if (Math.abs(det) < 1e-6) return null;
    var B = (u * d - w * b) / det, C = (w * a - u * b) / det;
    return [(sv - B * sc - C * sr) / n, B, C];
  }
  // reads: one list of numbers per skill. totals: reads of the title number.
  function settle(reads, totals) {
    function tally(list) { var t = {}; list.forEach(function (v) { t[v] = (t[v] || 0) + 1; }); return Object.keys(t).map(Number).sort(function (a, b) { return t[b] - t[a]; }).map(function (v) { return { v: v, n: t[v] }; }); }
    var votes = reads.map(tally), tt = tally(totals.some(function (v) { return v >= 100; }) ? totals.filter(function (v) { return v >= 100; }) : totals), total = tt.length ? tt[0].v : null;
    var pick = votes.map(function (v) { return v.length ? v[0].v : null; });
    function add(p) { return p.reduce(function (a, v) { return a + (v || 0); }, 0); }
    var byTotal = {};
    // Any clean read of the title that equals the sum settles it.
    tt.forEach(function (o) { if (o.v === add(pick)) total = o.v; });
    if (total !== null && add(pick) !== total) {
      // Swap in second-choice reads. Only taken when exactly one way of doing it
      // (at most three swaps) lands on the game's total.
      var open = [], ways = [];
      votes.forEach(function (v, i) { if (v.length > 1) open.push(i); });
      (function go(k, p, used) {
        if (ways.length > 1) return;
        if (add(p) === total && used.length) { ways.push([p.slice(), used.slice()]); return; }
        if (k >= open.length || used.length >= 3) return;
        go(k + 1, p, used);
        votes[open[k]].slice(1).forEach(function (o) { var q = p.slice(); q[open[k]] = o.v; go(k + 1, q, used.concat(open[k])); });
      })(0, pick, []);
      if (ways.length === 1) { pick = ways[0][0]; ways[0][1].forEach(function (i) { byTotal[i] = 1; }); }
      else {
        var gone = []; pick.forEach(function (v, i) { if (v === null) gone.push(i); });
        var want = total - add(pick);
        if (gone.length === 1 && want >= 1 && want <= 99) { pick[gone[0]] = want; byTotal[gone[0]] = 1; }
      }
    }
    var sum = add(pick), matches = total !== null && sum === total && pick.every(function (v) { return v !== null; });
    return { total: total, sum: sum, matches: matches, problem: "", geo: null, cells: GRID.map(function (name, i) {
      var v = votes[i], strong = v.length && v[0].n >= 3 && v[0].n > 2 * (v[1] ? v[1].n : 0);
      var ok = pick[i] !== null && (matches || strong);
      return { name: name, value: pick[i], status: pick[i] === null ? "missing" : ok ? "ok" : "check", alts: v.map(function (o) { return o.v; }),
        note: pick[i] === null ? "Not read" : ok ? "" : v.length > 1 ? "Could be " + v.slice(0, 3).map(function (o) { return o.v; }).join(" or ") : "Check this one" };
    }) };
  }

  function near(text, word, slack) { return findIn(letters(text), word).cost <= slack; }
  // One read of one picture -> { found:[{name,sure,box}], tab, isQuests, tabWords }
  // tab: "done" | "active" | "" when the text alone does not say.
  function questsIn(words, names) {
    var rows = rowsOf(words), found = {}, tab = "", tabWords = {}, isQuests = false, sands = [];
    rows.forEach(function (r) {
      // The info card names the tab for us: finished quests get a summary,
      // running ones get objectives.
      if (near(r.text, "QUESTSUMMARY", 2)) { tab = "done"; isQuests = true; }
      else if (!tab && (near(r.text, "QUESTDETAILS", 2) || near(r.text, "OBJECTIVES", 2))) { tab = "active"; isQuests = true; }
      if (near(r.text, "PRIMARYQUESTS", 2) || near(r.text, "SECONDARYQUESTS", 3)) isQuests = true;
      var q = questInLine(r.text, names);
      if (!q) return;
      if (/^Mapping The Sands/i.test(q.name)) { q.row = r; sands.push(q); return; }
      if (!found[q.name] || q.cost < found[q.name].cost) found[q.name] = { name: q.name, sure: q.sure, cost: q.cost, box: r };
    });
    words.forEach(function (w) {
      var t = letters(w.text);
      if (t.length >= 5 && findIn(t, "ACTIVE").cost <= 1 && t.length <= 8) tabWords.active = w;
      if (t.length >= 7 && findIn(t, "COMPLETED").cost <= 2 && t.length <= 11) tabWords.done = w;
    });
    if (tabWords.active && tabWords.done) isQuests = true;
    // "Mapping The Sands I" and "II" differ by one thin stroke. Two different
    // rows are both quests; a single row is decided by its last letters.
    var one = names.filter(function (n) { return /^Mapping The Sands I$/i.test(n); })[0];
    var two = names.filter(function (n) { return /^Mapping The Sands II$/i.test(n); })[0];
    if (sands.length && one && two) {
      var ys = [];
      sands.sort(function (a, b) { return a.row.y0 - b.row.y0; }).forEach(function (q) {
        if (!ys.length || q.row.y0 - ys[ys.length - 1].row.y0 > q.row.h) ys.push(q);
      });
      if (ys.length >= 2) [one, two].forEach(function (n, i) { found[n] = { name: n, sure: true, cost: ys[i].cost, box: ys[i].row }; });
      else {
        var tail = (/SANDS?\W*(.*)$/i.exec(ys[0].row.text) || ["", ""])[1].replace(/[^A-Za-z0-9|!]/g, "");
        var isTwo = /^([Il1|!]{2}|[UNHu]$|n$|ll)/.test(tail), isOne = /^[Il1|!]$/.test(tail);
        var nm = isTwo ? two : one;
        found[nm] = { name: nm, sure: isTwo || isOne, cost: ys[0].cost, box: ys[0].row };
      }
    }
    var list = Object.keys(found).map(function (k) { return found[k]; });
    if (list.length >= 3) isQuests = true;
    return { found: list, tab: tab, isQuests: isQuests, tabWords: tabWords };
  }
  // frames: [{tab, found:[{name,sure}], label}] -> { name: {done, active, sure} }
  function mergeQuests(frames) {
    var out = {};
    frames.forEach(function (f) {
      if (f.tab !== "done" && f.tab !== "active") return;
      f.found.forEach(function (q) {
        var o = (out[q.name] = out[q.name] || { done: 0, active: 0, sure: false, reads: 0 });
        o[f.tab] += q.sure ? 1 : 0.4; o.reads++; if (q.sure || q.seen >= 2) o.sure = true;
      });
    });
    Object.keys(out).forEach(function (n) { var o = out[n]; o.state = o.done >= o.active ? "done" : "active"; if (o.done && o.active) o.sure = false; });
    return out;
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
    var size = sizeOf(img), w = size.w, h = size.h, max = 2400;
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

  // Black text on white with uneven light taken out: each pixel is compared to
  // the average around it. The quest list sits on a see-through map, so one
  // brightness cut for the whole picture loses half of it.
  function localContrast(base) {
    var W = base.width, H = base.height, c = document.createElement("canvas"); c.width = W; c.height = H;
    var g = c.getContext("2d"); g.drawImage(base, 0, 0);
    var d = g.getImageData(0, 0, W, H), p = d.data, n = W * H, L = new Uint8Array(n), i, x, y;
    for (i = 0; i < n; i++) L[i] = (p[i * 4] * 0.299 + p[i * 4 + 1] * 0.587 + p[i * 4 + 2] * 0.114) | 0;
    var R = Math.max(12, Math.round(H / 45)), I = new Float64Array((W + 1) * (H + 1));
    for (y = 0; y < H; y++) { var run = 0; for (x = 0; x < W; x++) { run += L[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + run; } }
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      var x0 = Math.max(0, x - R), x1 = Math.min(W, x + R + 1), y0 = Math.max(0, y - R), y1 = Math.min(H, y + R + 1);
      var m = (I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
      var v = 235 - (L[y * W + x] - m) * 3.2; v = v < 0 ? 0 : v > 255 ? 255 : v;
      i = (y * W + x) * 4; p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = 255;
    }
    g.putImageData(d, 0, 0);
    return c;
  }
  function free(c) { if (c && c.getContext) { c.width = 0; c.height = 0; } }
  function sizeOf(src) { return { w: src.naturalWidth || src.videoWidth || src.width, h: src.naturalHeight || src.videoHeight || src.height }; }
  // Copy a piece of the original picture at any scale.
  function cut(src, x, y, w, h, k) {
    var c = document.createElement("canvas"); c.width = Math.round(w * k); c.height = Math.round(h * k);
    var g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
    return c;
  }
  // Which tab is lit: the chosen one has a bright gold line right under it.
  function litTab(base, tw) {
    if (!tw.active || !tw.done) return "";
    var g = base.getContext("2d");
    function glow(w) {
      var h = w.y1 - w.y0, x = Math.max(0, Math.round(w.x0)), y = Math.max(0, Math.round(w.y1 + 0.15 * h));
      var ww = Math.min(base.width - x, Math.round(w.x1 - w.x0)), hh = Math.min(base.height - y, Math.max(3, Math.round(1.3 * h)));
      if (ww < 2 || hh < 2) return 0;
      var p = g.getImageData(x, y, ww, hh).data, best = 0;
      for (var r = 0; r < hh; r++) { var s = 0; for (var c = 0; c < ww; c++) { var i = (r * ww + c) * 4; s += p[i] + p[i + 1] - p[i + 2]; } if (s / ww > best) best = s / ww; }
      return best;
    }
    var a = glow(tw.active), d = glow(tw.done), top = Math.max(a, d), low = Math.max(1, Math.min(a, d));
    return top / low < 1.12 ? "" : (a > d ? "active" : "done");
  }

  // The slow cell-by-cell double check only runs when the quick reads do not
  // already add up to the game's own total.
  function readSkills(worker, base, say) {
    var passes = [], chain = worker.setParameters({ tessedit_pageseg_mode: "11", tessedit_char_whitelist: "" });
    ["plain", "gray", "invert"].forEach(function (m) {
      chain = chain.then(function () { return worker.recognize(variant(base, m), {}, { blocks: true }); })
        .then(function (res) { passes.push(wordsOf(res.data)); });
    });
    return chain.then(function () {
      var first = solve(passes);
      if (first.matches && first.cells.every(function (c) { return c.status === "ok"; })) return first;
      return refine(worker, base, first, say).then(function (o) { return solve(passes, o); });
    });
  }
  // Where the Skills grid is, worked out from its title: the grid always hangs
  // centred under "TOTAL LEVEL" and its size goes with the size of the words.
  function gridBox(words) {
    var b = null;
    words.forEach(function (w) {
      var t = letters(w.text), wide = w.x1 - w.x0;
      if (t.length < 4 || t.length > 6) return;
      if (findIn(t, "LEVEL").cost <= 1) b = { cx: w.x0 + 0.26 * wide, half: 3.9 * wide, y: (w.y0 + w.y1) / 2, up: 0.9 * wide, down: 5.2 * wide };
      else if (!b && findIn(t, "TOTAL").cost <= 1) b = { cx: w.x0 + 1.37 * wide, half: 3.6 * wide, y: (w.y0 + w.y1) / 2, up: 0.8 * wide, down: 4.8 * wide };
    });
    return b && { x: b.cx - b.half, y: b.y - b.up, w: 2 * b.half, h: b.up + b.down };
  }
  // How far the picture is tilted, from the "99" labels that share a row.
  function tiltOf(words) {
    var n = words.filter(function (w) { return numberOf(w.text) === 99; }), s = [];
    n.forEach(function (a) { n.forEach(function (b) {
      var dx = b.x0 - a.x0, dy = b.y1 - a.y1; if (dx > 3 * (a.x1 - a.x0) && Math.abs(dy) < 0.12 * dx) s.push(dy / dx);
    }); });
    s.sort(function (a, b) { return a - b; });
    return s.length < 3 ? 0 : Math.atan(s[s.length >> 1]);
  }
  function cutLevel(src, b, k, tilt) {
    var c = document.createElement("canvas"); c.width = Math.round(b.w * k); c.height = Math.round(b.h * k);
    var g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.fillStyle = "#111"; g.fillRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2); g.rotate(-tilt); g.scale(k, k); g.translate(-(b.x + b.w / 2), -(b.y + b.h / 2)); g.drawImage(src, 0, 0);
    return c;
  }
  // A small piece as black digits on white, cut at the brightness that best
  // separates the two (Otsu), nudged by `bias`.
  function digits(src, cx, cy, w, h, bias) {
    var k = 110 / h, pad = 24, c = document.createElement("canvas"); c.width = Math.round(w * k) + 2 * pad; c.height = 110 + 2 * pad;
    var g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.fillStyle = "#000"; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, cx - w / 2, cy - h / 2, w, h, pad, pad, Math.round(w * k), 110);
    var d = g.getImageData(0, 0, c.width, c.height), p = d.data, hist = new Uint32Array(256), n = 0, i, x, y, t;
    for (y = pad; y < pad + 110; y++) for (x = pad; x < c.width - pad; x++) { i = (y * c.width + x) * 4; hist[(p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114) | 0]++; n++; }
    var all = 0, wB = 0, sB = 0, best = -1, cutAt = 128; for (t = 0; t < 256; t++) all += t * hist[t];
    for (t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; var wF = n - wB; if (!wF) break; sB += t * hist[t]; var m = sB / wB - (all - sB) / wF, v = wB * wF * m * m; if (v > best) { best = v; cutAt = t; } }
    cutAt += bias;
    for (y = 0; y < c.height; y++) for (x = 0; x < c.width; x++) {
      i = (y * c.width + x) * 4; var inside = x >= pad && y >= pad && x < c.width - pad && y < pad + 110;
      var L = p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114, o = inside ? Math.max(0, Math.min(255, 128 - (L - cutAt) * 5)) : 255;
      p[i] = p[i + 1] = p[i + 2] = o; p[i + 3] = 255;
    }
    g.putImageData(d, 0, 0); return c;
  }
  function titleOf(words) {
    var t = null; words.forEach(function (w) { if (letters(w.text).length >= 4 && letters(w.text).length <= 6 && findIn(letters(w.text), "LEVEL").cost <= 1) t = w; });
    return t && { e: t.x1 - t.x0, x: t.x0 + 0.26 * (t.x1 - t.x0), y: (t.y0 + t.y1) / 2, right: t.x1, h: t.y1 - t.y0 };
  }
  // The grid read box by box, or null when its title or labels were not found.
  function readLattice(worker, crop, say) {
    var anchors = [], title = null, total = [];
    var chain = worker.setParameters({ tessedit_pageseg_mode: "11", tessedit_char_whitelist: "" });
    [localContrast, function (c) { return variant(c, "gray"); }, function (c) { return variant(c, "invert"); }].forEach(function (look) {
      chain = chain.then(function () { var v = look(crop); return worker.recognize(v, {}, { blocks: true }).then(function (r) { free(v); return wordsOf(r.data); }); }).then(function (ws) {
        title = titleOf(ws) || title;
        ws.forEach(function (w) { var v = numberOf(w.text.replace(/^[^0-9]+/, "")); if (v === 99) anchors.push({ x: w.x1 - 0.5 * 1.45 * (w.y1 - w.y0), y: (w.y0 + w.y1) / 2 }); });
        if (title) ws.forEach(function (w) { var v = numberOf(w.text); if (v >= 13 && v <= 1500 && w.x0 > title.right && Math.abs((w.y0 + w.y1) / 2 - title.y) < title.h) total.push(v); });
      });
    });
    return chain.then(function () {
      var L = title && fitLattice(anchors, title); if (!L) return null;
      var reads = GRID.map(function () { return []; }), jobs = [];
      var px = L.X[1], py = L.Y[2];
      GRID.forEach(function (name, i) {
        var c = i % COLS - 0.19, r = Math.floor(i / COLS) - 0.465;
        [[0, 1], [25, 1], [-25, 1], [0, 1.16], [10, 0.9]].forEach(function (z) {
          jobs.push({ to: reads[i], x: L.X[0] + L.X[1] * c + L.X[2] * r, y: L.Y[0] + L.Y[1] * c + L.Y[2] * r, w: 0.168 * px * (z[1] > 1 ? 1.08 : 1), h: 0.37 * py * z[1], bias: z[0], max: 99, min: 1 });
        });
      });
      [0, 25, -25].forEach(function (b) { jobs.push({ to: total, x: title.right + 0.56 * title.e, y: title.y, w: 0.78 * title.e, h: 1.5 * title.h, bias: b, max: 1500, min: 13 }); });
      say("Reading each level...");
      return jobs.reduce(function (ch, j) {
        return ch.then(function () {
          var c = digits(crop, j.x, j.y, j.w, j.h, j.bias);
          return worker.recognize(c).then(function (res) { free(c); var v = parseInt(String(res.data.text || "").replace(/[^0-9]/g, ""), 10); if (v >= j.min && v <= j.max) j.to.push(v); });
        });
      }, worker.setParameters({ tessedit_pageseg_mode: "8", tessedit_char_whitelist: "0123456789" })).then(function () { return settle(reads, total); });
    });
  }
  // Crop to the grid when its title was found, else read the picture as it is.
  function readGrid(worker, src, words, k, say) {
    var b = gridBox(words);
    function whole() { var flat = toCanvas(src); return readSkills(worker, flat, say).then(function (r) { free(flat); return r; }); }
    if (!b) return whole();
    ["x", "y", "w", "h"].forEach(function (f) { b[f] /= k; });
    var crop = cutLevel(src, b, Math.min(3, 2000 / Math.max(b.w, b.h)), tiltOf(words));
    return readLattice(worker, crop, say).then(function (r) {
      free(crop); if (r && r.matches) return r;
      return whole().then(function (r2) { return r2.matches || !r ? r2 : r; });
    });
  }
  // Not the Skills grid at all (the side list, a map...): better to say so than
  // to show a screen of confident-looking wrong numbers.
  // A grid that does not add up is only offered when it is close, and the review
  // screen then says so.
  function believable(r) {
    if (r.problem) return false; if (r.matches) return true;
    var ok = r.cells.filter(function (c) { return c.status === "ok"; }).length;
    return ok >= 9 && (r.total === null || Math.abs(r.total - r.sum) <= 99);
  }

  // One picture (img, or a canvas from a video) -> {kind, skills|quests}
  function readPicture(worker, src, names, say, quick, skillsDone) {
    var size = sizeOf(src), k = Math.min(quick ? 1.25 : 1.6, 2600 / Math.max(size.w, size.h));
    var base = cut(src, 0, 0, size.w, size.h, k), lc = localContrast(base);
    return worker.setParameters({ tessedit_pageseg_mode: "11", tessedit_char_whitelist: "" }).then(function () {
      return worker.recognize(lc, {}, { blocks: true });
    }).then(function (res) {
      free(lc);
      var words = wordsOf(res.data), all = letters(words.map(function (w) { return w.text; }).join(" "));
      var total = findIn(all, "TOTALLEVEL").cost <= 2;
      var q = questsIn(words, names);
      if (total && q.found.length < 3) {
        if (skillsDone) { free(base); return { kind: "none" }; }
        free(base);
        return readGrid(worker, src, words, k, say).then(function (r) { return { kind: believable(r) ? "skills" : "none", skills: r }; });
      }
      if (!q.isQuests && !q.found.length) {
        if (quick) { free(base); return { kind: "none" }; }
        // A photo where the words were lost can still be the grid.
        free(base);
        return readGrid(worker, src, words, k, say).then(function (r) { return believable(r) ? { kind: "skills", skills: r } : { kind: "none" }; });
      }
      var tab = q.tab || litTab(base, q.tabWords), seen = {};
      q.found.forEach(function (f) { seen[f.name] = { name: f.name, sure: f.sure, seen: 1 }; });
      free(base);
      // Second look: just the list, enlarged from the original picture.
      var boxes = q.found.map(function (f) { return f.box; });
      ["active", "done"].forEach(function (t) { if (q.tabWords[t]) boxes.push({ x0: q.tabWords[t].x0, y0: q.tabWords[t].y0, x1: q.tabWords[t].x1, y1: q.tabWords[t].y1, h: q.tabWords[t].y1 - q.tabWords[t].y0 }); });
      if (!boxes.length) return { kind: "quests", quests: { tab: tab, found: [] } };
      var hs = boxes.map(function (b) { return b.h; }).sort(function (a, b) { return a - b; }), h = hs[hs.length >> 1];
      var xs = boxes.map(function (b) { return b.x0; }).sort(function (a, b) { return a - b; });
      var x0 = Math.max(0, (xs[0] - 5 * h) / k), y0 = Math.max(0, (Math.min.apply(null, boxes.map(function (b) { return b.y0; })) - 9 * h) / k);
      var x1 = Math.min(size.w, (xs[xs.length >> 1] + 24 * h) / k), y1 = Math.min(size.h, (Math.max.apply(null, boxes.map(function (b) { return b.y1; })) + 12 * h) / k);
      var zoom = Math.max(0.5, Math.min(4, 56 / (h / k), 3400 / Math.max(x1 - x0, y1 - y0)));
      var list = cut(src, x0, y0, x1 - x0, y1 - y0, zoom);
      var looks = quick ? [localContrast] : [localContrast, function (c) { return variant(c, "gray"); }];
      var chain = Promise.resolve();
      looks.forEach(function (fn) {
        chain = chain.then(function () { var v = fn(list); return worker.recognize(v, {}, { blocks: true }).then(function (r) { free(v); return r; }); }).then(function (r2) {
          var q2 = questsIn(wordsOf(r2.data), names);
          if (!tab) tab = q2.tab || litTab(list, q2.tabWords);
          q2.found.forEach(function (f) { var o = seen[f.name]; if (o) { o.seen++; o.sure = o.sure || f.sure || o.seen >= 2; } else seen[f.name] = { name: f.name, sure: f.sure, seen: 1 }; });
        });
      });
      return chain.then(function () { free(list); return { kind: "quests", quests: { tab: tab, found: Object.keys(seen).map(function (n) { return seen[n]; }) } }; });
    });
  }

  // ---- video: jump through it, keep the sharpest moment of each stretch
  function once(el, ev, ms) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { off(); reject(new Error("timeout")); }, ms || 8000);
      function ok() { off(); resolve(); }
      function bad() { off(); reject(new Error("That video could not be opened.")); }
      function off() { clearTimeout(t); el.removeEventListener(ev, ok); el.removeEventListener("error", bad); }
      el.addEventListener(ev, ok); el.addEventListener("error", bad);
    });
  }
  // Jump to a moment and wait until its picture is really there. Safari says
  // "seeked" before the frame can be drawn, which reads back as solid black.
  function seek(v, t) {
    if (Math.abs(v.currentTime - t) < 0.004) t = t > 0.02 ? t - 0.01 : t + 0.01;
    return new Promise(function (resolve, reject) {
      var over = false, late = setTimeout(function () { end(reject, new Error("timeout")); }, 1500);
      function end(fn, x) { if (over) return; over = true; clearTimeout(late); v.removeEventListener("seeked", landed); fn(x); }
      function landed() { setTimeout(function () { end(resolve); }, v.requestVideoFrameCallback ? 400 : 80); }
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(function () { end(resolve); });
      v.addEventListener("seeked", landed);
      v.currentTime = t;
    });
  }
  function isBlack(v) {
    var c = cut(v, 0, 0, sizeOf(v).w, sizeOf(v).h, 64 / Math.max(1, sizeOf(v).w)), p = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, top = 0;
    for (var i = 0; i < p.length; i += 4) top = Math.max(top, p[i], p[i + 1], p[i + 2]);
    free(c); return top < 12;
  }
  function openVideo(file) {
    var v = document.createElement("video"), url = URL.createObjectURL(file), sorry = "That video could not be opened. Try photos instead.";
    v.muted = true; v.playsInline = true; v.setAttribute("playsinline", ""); v.setAttribute("muted", ""); v.preload = "auto";
    var meta = once(v, "loadedmetadata", 20000); v.src = url; v.load();
    return meta.then(function () {
      if (isFinite(v.duration)) return;
      var p = once(v, "durationchange", 5000).catch(function () {}); v.currentTime = 1e7; return p;
    }).then(function () {
      if (!isFinite(v.duration) || !sizeOf(v).w) throw new Error(sorry);
      var mid = v.duration / 2;
      return seek(v, mid).then(function () { return !isBlack(v); }, function () { return false; }).then(function (ok) {
        if (ok) return;
        // Some phones decode nothing until the video has played for a moment.
        var played = Promise.resolve(v.play()).catch(function () {});
        return Promise.race([played, new Promise(function (r) { setTimeout(r, 1500); })]).then(function () { v.pause(); return seek(v, mid + 0.2); }).catch(function () { throw new Error(sorry); });
      });
    }).then(function () { return { el: v, close: function () { URL.revokeObjectURL(url); v.removeAttribute("src"); v.load(); } }; },
      function () { URL.revokeObjectURL(url); throw new Error(sorry); });
  }
  function sharpness(v) {
    var s = sizeOf(v), k = Math.min(1, 640 / Math.max(s.w, s.h)), c = cut(v, 0, 0, s.w, s.h, k), W = c.width, H = c.height;
    var p = c.getContext("2d").getImageData(0, 0, W, H).data, sum = 0, n = 0;
    for (var y = 1; y < H - 1; y += 2) for (var x = 1; x < W - 1; x++) {
      var i = (y * W + x) * 4 + 1, e = 4 * p[i] - p[i - 4] - p[i + 4] - p[i - W * 4] - p[i + W * 4]; sum += e * e; n++;
    }
    free(c); return sum / Math.max(1, n);
  }
  function pickMoments(v, say) {
    var dur = v.duration, buckets = Math.max(1, Math.min(24, Math.ceil(dur / 0.9))), per = Math.max(2, Math.min(4, Math.floor(100 / buckets)));
    var best = [], misses = 0, chain = Promise.resolve();
    for (var i = 0; i < buckets * per; i++) (function (i) {
      chain = chain.then(function () {
        var t = Math.min(dur - 0.05, (i + 0.5) * dur / (buckets * per)), b = Math.floor(i / per);
        if (i % 6 === 0) say("Finding the clear moments in the video...");
        if (misses > 5) throw new Error("That video would not play back here. Try photos instead.");
        return seek(v, Math.max(0, t)).then(function () { misses = 0; var q = sharpness(v); if (!best[b] || q > best[b].q) best[b] = { t: t, q: q }; }, function () { misses++; });
      });
    })(i);
    return chain.then(function () { return best.filter(Boolean).map(function (b) { return b.t; }); });
  }

  // files (pictures and videos, any mix) -> Promise<{skills, frames, skipped}>
  // skills: best solve() result or null. frames: quest reads, see mergeQuests.
  function readFiles(files, names, onStatus, stopped) {
    var say = onStatus || function () {}, halt = stopped || function () { return false; };
    var out = { skills: null, frames: [], skipped: [] };
    function better(a, b) { if (!b) return a; if (a.matches !== b.matches) return a.matches ? a : b; var n = function (r) { return r.cells.filter(function (c) { return c.status === "ok"; }).length; }; return n(a) >= n(b) ? a : b; }
    function take(r, label) {
      if (r.kind === "skills") out.skills = better(r.skills, out.skills);
      else if (r.kind === "quests" && r.quests.found.length) out.frames.push({ tab: r.quests.tab, found: r.quests.found, label: label });
      else return false;
      return true;
    }
    say("Loading the reader (first time only)...");
    return loadTesseract().then(function (T) { return T.createWorker("eng"); }).then(function (worker) {
      var chain = Promise.resolve();
      files.forEach(function (file, i) {
        var label = files.length > 1 ? (i + 1) + " of " + files.length : "";
        chain = chain.then(function () {
          if (halt()) return;
          var isVideo = /^video\//.test(file.type) || /\.(mov|mp4|m4v|webm)$/i.test(file.name || "");
          if (!isVideo) {
            var note = "Reading picture" + (label ? " " + label : "") + "...";
            say(note);
            return loadImage(file).then(function (img) {
              return readPicture(worker, img, names, say, false).then(function (r) { if (!take(r, "Picture " + (i + 1))) out.skipped.push("Picture " + (i + 1)); });
            });
          }
          say("Opening the video...");
          return openVideo(file).then(function (vid) {
            var hits = 0, lost = 0;
            return pickMoments(vid.el, say).then(function (times) {
              var inner = Promise.resolve();
              times.forEach(function (t, n) {
                inner = inner.then(function () {
                  if (halt()) return;
                  say("Reading the video (" + (n + 1) + " of " + times.length + ")...");
                  return seek(vid.el, t).catch(function () { return seek(vid.el, t + 0.03); }).then(function () {
                    var s = sizeOf(vid.el), still = cut(vid.el, 0, 0, s.w, s.h, 1);
                    // The grid only needs one clean read that adds up.
                    var quiet = function () {};
                    return readPicture(worker, still, names, quiet, true, !!(out.skills && out.skills.matches)).then(function (r) { free(still); if (take(r, "Video " + Math.round(t) + "s")) hits++; });
                  }, function () { lost++; });
                });
              });
              return inner;
            }).then(function () { vid.close(); if (lost > 3 && !hits) throw new Error("That video would not play back here. Try photos instead."); if (!hits) out.skipped.push("The video"); }, function (e) { vid.close(); throw e; });
          });
        });
      });
      return chain.then(function () { return worker.terminate().then(function () { return out; }); }, function (err) { worker.terminate(); throw err; });
    });
  }

  root.Scan = { GRID: GRID, solve: solve, fitLattice: fitLattice, settle: settle, questsIn: questsIn, questInLine: questInLine, mergeQuests: mergeQuests, readFiles: readFiles };
  if (typeof module !== "undefined" && module.exports) module.exports = root.Scan;
})(typeof window !== "undefined" ? window : globalThis);
