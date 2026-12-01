"""Orchestrates one full data-refresh cycle for the update-check workflow.

  1. Is there a newer Update: page on the wiki than last_update_seen.json?
     If not, exit 0 immediately (nothing else runs - cheap and polite).
  2. fetch_quests.py - append any quest the wiki lists that quests.js lacks.
     First, so step 3 can recognise a brand-new quest's own items.
  3. discover_new_items.py - file any brand-new item the wiki added.
  4. build_storage.py (pass 1) - so new names exist for step 5 to fetch.
  5. fetch_wiki_data.py - refresh buckets/wikitext/images, including new items.
  6. fetch_map_data.py, fetch_updates_data.py, fetch_construction_data.py,
     fetch_progress_data.py (achievements) - refresh the rest of the data.
  7. build_storage.py (pass 2) - now fully hydrated.
  8. fetch_bestiary_data.py - after pass 2, because it reads the finished
     catalogue to spell drop names the way the app links them.
  9. audit_items.py --json, diffed against audit_baseline.json.
 10. Sanity check, then write .research/_ci_result.json for the workflow.

Every update ships on its own. That is the point of the whole thing, and it
used to be the part that didn't work: this script would refuse to publish if
even one new item couldn't be placed in a chest, open a pull request instead,
and - because nothing reached main - see the same update as new on the next
run and open another. The 1.0.2 patch sat behind 93 identical pull requests
for four weeks that way. Now an item with no clear home ships to
Miscellaneous (see discover_new_items.py), a new audit flag is reported
rather than blocking, and both are listed in the commit message.

What does still stop a publish is something that looks like BREAKAGE rather
than novelty: a catalogue, quest list, bestiary or achievement list that
comes back much smaller than the one already live. A patch adds things; it
does not delete a fifth of the bestiary. That pattern means a wiki outage or
a half-saved page mid-edit, and shipping it would blank sections of the app.
In that case this exits non-zero, so the run fails - which GitHub emails the
repo owner about, unlike a pull request quietly joining a pile - and nothing
is written, so the next run simply tries again.

Prints a summary and writes {"changed", "needsReview", "summary"} to _ci_result.json.
"""
import json, os, re, subprocess, sys, time, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
API = "https://dragonwilds.runescape.wiki/api.php"
UA = "wilds-companion-data-refresh/1.0 (personal fan companion app)"

# A section may shrink by at most this much in one refresh before it's
# treated as breakage. Real patches don't remove 10% of anything; the drops
# this exists to catch (a failed fetch, an emptied page) are far bigger.
MAX_SHRINK = 0.10

def get(params):
    url = API + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"user-agent": UA})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2 + attempt * 3)

def run(*args):
    """Run a step; its stdout is returned (fetch_quests reports through it)
    and echoed to stderr too, so the Actions log still shows every step."""
    print("+ " + " ".join(args), file=sys.stderr)
    out = subprocess.check_output([sys.executable] + list(args), cwd=ROOT).decode("utf-8")
    sys.stderr.write(out)
    return out

def newest_update_pages():
    d = get({"action": "query", "list": "recentchanges", "rcnamespace": "100", "rctype": "new",
             "rclimit": "20", "rcprop": "title|timestamp|ids", "format": "json"})
    return d["query"]["recentchanges"]

def write_result(changed, summary):
    # needsReview is always false now - nothing waits on a person - but the
    # workflow still reads the key, and its "false" branch is the one that
    # publishes straight to main.
    json.dump({"changed": changed, "needsReview": False, "summary": summary},
              open(os.path.join(HERE, "_ci_result.json"), "w"), indent=1)
    print(summary, file=sys.stderr)

# ---------- reading the generated data files back ----------

def js_value(path, var):
    """The JSON value assigned to window.<var> in a generated data file."""
    try:
        src = open(os.path.join(ROOT, path), encoding="utf-8").read()
    except OSError:
        return None
    m = re.search(r"window\.%s\s*=\s*" % re.escape(var), src)
    if not m:
        return None
    try:
        return json.JSONDecoder().raw_decode(src, m.end())[0]
    except ValueError:
        return None

def snapshot():
    """name sets per section, for the shrink check and the "what's new" list."""
    storage = js_value("storage.js", "WILDS_STORAGE") or []
    items = {it["name"]: row["key"] for row in storage for it in row["items"]}
    bestiary = js_value("bestiary.js", "WILDS_BESTIARY") or {}
    creatures = {e["name"] for lst in bestiary.values() for e in lst}
    ach = js_value("achievements.js", "WILDS_ACHIEVEMENTS") or {}
    achievements = {a["name"] for a in ach.get("achievements", [])}
    primary = js_value("quests.js", "WILDS_QUESTS_PRIMARY") or []
    secondary = js_value("quests.js", "WILDS_QUESTS_SECONDARY") or {}
    quests = {q[0] for q in primary} | {n for lst in secondary.values() for n in lst}
    construction = js_value("construction.js", "WILDS_CONSTRUCTION") or []
    pieces = {p["name"] for cat in construction for sc in cat.get("subcats", [])
              for g in sc.get("groups", []) for p in g.get("items", [])}
    return {"items": items, "quests": quests, "bestiary": creatures,
            "achievements": achievements, "buildables": pieces}

CHEST_LABEL = None

def chest_label(key):
    global CHEST_LABEL
    if CHEST_LABEL is None:
        sys.path.insert(0, HERE)
        from build_storage import CHEST_LABELS
        CHEST_LABEL = dict(CHEST_LABELS)
    return CHEST_LABEL.get(key, key)

def main():
    seen_path = os.path.join(HERE, "last_update_seen.json")
    seen = json.load(open(seen_path, encoding="utf-8")) if os.path.exists(seen_path) else {"pageid": 0}

    recent = newest_update_pages()
    fresh = [p for p in recent if p["pageid"] > seen.get("pageid", 0)]
    if not fresh:
        write_result(False, "No new Update: pages since \"%s\"." % seen.get("title", "(none)"))
        return

    fresh.sort(key=lambda p: p["timestamp"])
    titles = [p["title"] for p in fresh]
    print("new update pages: %s" % ", ".join(titles), file=sys.stderr)
    before = snapshot()

    new_quests = [l[2:] for l in run(".research/fetch_quests.py").splitlines() if l.startswith("+ ")]
    run(".research/discover_new_items.py")
    misc = json.load(open(os.path.join(HERE, "needs-review.json"), encoding="utf-8"))

    run(".research/build_storage.py")
    run(".research/fetch_wiki_data.py")
    run(".research/fetch_map_data.py")
    run(".research/fetch_updates_data.py")
    run(".research/fetch_construction_data.py")
    run(".research/fetch_progress_data.py")
    run(".research/build_storage.py")
    run(".research/fetch_bestiary_data.py")

    after = snapshot()
    broken = []
    for section, old in before.items():
        new = after[section]
        if old and len(new) < len(old) * (1 - MAX_SHRINK):
            broken.append("%s: %d -> %d" % (section, len(old), len(new)))
    if broken:
        # Leave last_update_seen alone so the next run retries from scratch.
        sys.exit("Refusing to publish - this looks like a failed fetch, not a patch:\n  "
                 + "\n  ".join(broken))

    audit_out = os.path.join(HERE, "_audit_run.json")
    run(".research/audit_items.py", "--json", audit_out)
    flagged = json.load(open(audit_out, encoding="utf-8"))
    baseline_path = os.path.join(HERE, "audit_baseline.json")
    baseline = json.load(open(baseline_path, encoding="utf-8")) if os.path.exists(baseline_path) else {}
    new_flags = {name: fl for name, fl in flagged.items()
                 if fl != baseline.get(name) and not set(fl) <= set(baseline.get(name, []))}
    os.remove(audit_out)
    json.dump(flagged, open(baseline_path, "w", encoding="utf-8"), sort_keys=True, indent=1)

    newest = max(fresh, key=lambda p: p["pageid"])
    json.dump({"pageid": newest["pageid"], "title": newest["title"], "timestamp": newest["timestamp"]},
              open(seen_path, "w"), indent=1)

    lines = ["Triggered by: " + ", ".join(titles)]
    if new_quests:
        lines.append("")
        lines.append("New quests:")
        lines += ["  - " + q for q in new_quests]
    added = sorted(set(after["items"]) - set(before["items"]))
    if added:
        by_chest = {}
        for n in added:
            by_chest.setdefault(after["items"][n], []).append(n)
        lines.append("")
        lines.append("New items (%d):" % len(added))
        for key, names in sorted(by_chest.items(), key=lambda kv: chest_label(kv[0])):
            lines.append("  %s: %s" % (chest_label(key), ", ".join(names)))
    for section in ("bestiary", "buildables", "achievements"):
        new = sorted(after[section] - before[section])
        if new:
            lines.append("")
            lines.append("New %s (%d): %s" % (section, len(new), ", ".join(new)))
    if misc:
        lines.append("")
        lines.append("Filed to Miscellaneous - the wiki gave no clear category, worth moving by hand:")
        lines += ["  - %s (%s) %s" % (r["name"], r["type"], r["wikiUrl"]) for r in misc]
    if new_flags:
        lines.append("")
        lines.append("New audit flags (published anyway):")
        lines += ["  - %s: %s" % (n, ",".join(f)) for n, f in sorted(new_flags.items())]
    write_result(True, "\n".join(lines))

if __name__ == "__main__":
    main()
