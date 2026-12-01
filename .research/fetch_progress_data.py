"""Pull Steam achievements into achievements.js for the Progress tab.

This used to write a second file, skill-tables.js - every skill's full
per-level unlock table - but the app never used it and it was dropped on
purpose (level-unlocks.js's hand-curated milestones are what the Progress
tab shows). That half is gone from here too, so running this as part of the
update pipeline can't quietly bring the file back.

Steam achievements are one page each, all carrying {{Infobox Steam
achievement}}, listed in display order by the Steam Achievements hub page.
Each is tagged with a group and tier derived from its own internal
achievementname id (MiningNovice -> Mining/Novice, DefeatVelgar -> Bosses,
Ghornfell_QuestAchievement -> Region quests), so the app can group them
however it likes without re-deriving that.

Writes achievements.js (window.WILDS_ACHIEVEMENTS). Re-run any time; always
reflects the wiki as it currently stands.
"""
import json, os, re, sys, time, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from normalize_detail import clean, templates

API = "https://dragonwilds.runescape.wiki/api.php"
UA = "wilds-companion-data-refresh/1.0 (personal fan companion app)"

# Same order skills.js uses, so the two line up without the app re-sorting.
SKILLS = ["Attack", "Magic", "Ranged", "Mining", "Woodcutting", "Artisan",
          "Construction", "Cooking", "Runecrafting", "Farming", "Fishing", "Agility"]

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

def fetch_pages(titles):
    """title -> wikitext, batched at MediaWiki's own 50-title limit."""
    out, titles = {}, list(titles)
    for i in range(0, len(titles), 50):
        d = get({"action": "query", "titles": "|".join(titles[i:i + 50]), "prop": "revisions",
                 "rvprop": "content", "rvslots": "main", "format": "json", "formatversion": "2"})
        for p in d["query"]["pages"]:
            if "revisions" in p:
                out[p["title"]] = p["revisions"][0]["slots"]["main"]["content"]
        time.sleep(0.4)
    return out

def fetch_image_urls(filenames):
    urls, names = {}, sorted(set(n for n in filenames if n))
    for i in range(0, len(names), 50):
        d = get({"action": "query", "prop": "imageinfo", "iiprop": "url", "format": "json",
                 "formatversion": "2", "titles": "|".join("File:" + n for n in names[i:i + 50])})
        for p in d.get("query", {}).get("pages", []):
            if p.get("imageinfo"):
                urls[p["title"][len("File:"):]] = p["imageinfo"][0]["url"]
        time.sleep(0.4)
    return urls

# ---------- steam achievements ----------

TIERS = ("Novice", "Veteran", "Mastery")

def achievement_group(ach_id, skills):
    """Group/tier straight off the internal id the infobox carries."""
    if not ach_id:
        return "Other", ""
    if ach_id.startswith("Defeat"):
        return "Bosses", ""
    if ach_id.endswith("_QuestAchievement"):
        return "Region quests", ""
    for t in TIERS:
        if ach_id.endswith(t):
            stem = ach_id[:-len(t)]
            if stem in skills:
                return stem, t
            return "Hidden", t     # Hidden1Novice and friends
    return "Other", ""

HUB_ROW_RE = re.compile(r'data-rowid="([^"]+)"')

def build_achievements():
    d = get({"action": "query", "list": "categorymembers", "cmtitle": "Category:Steam achievements",
             "cmlimit": "500", "format": "json", "formatversion": "2"})
    titles = [m["title"] for m in d["query"]["categorymembers"] if m["title"] != "Steam Achievements"]
    pages = fetch_pages(titles)

    hub = fetch_pages(["Steam Achievements"]).get("Steam Achievements", "")
    hub_order = {rid: i for i, rid in enumerate(HUB_ROW_RE.findall(hub))}

    skills = set(SKILLS)
    rows, files = [], []
    for title in titles:
        wt = pages.get(title)
        if not wt:
            continue
        params = {}
        for _, p, _, _ in templates(wt, r"Infobox Steam achievement"):
            params = p
            break
        if not params:
            continue
        name = clean(params.get("name")) or title
        img_file = (params.get("image") or "").strip()
        ach_id = (params.get("achievementname") or "").strip()
        group, tier = achievement_group(ach_id, skills)
        if img_file:
            files.append(img_file)
        rows.append({
            "name": name, "_file": img_file, "desc": clean(params.get("description")),
            "id": ach_id, "group": group, "tier": tier,
            "release": clean(params.get("release")), "update": clean(params.get("update")),
            "wikiUrl": "https://dragonwilds.runescape.wiki/w/" + urllib.parse.quote(title.replace(" ", "_")),
        })

    urls = fetch_image_urls(files)
    for r in rows:
        r["img"] = urls.get(r.pop("_file"), "")

    # The hub page's own table order (every Novice, then Veteran, ...) is the
    # order players see on Steam; anything not in it trails alphabetically.
    rows.sort(key=lambda r: (hub_order.get(r["id"], len(hub_order)), r["name"]))

    # Groups in a sensible reading order: the twelve skills as skills.js has
    # them, then the cross-cutting ones.
    seen = {r["group"] for r in rows}
    order = [s for s in SKILLS if s in seen] + [g for g in ("Bosses", "Region quests", "Hidden", "Other") if g in seen]
    groups = [{"key": g, "count": sum(1 for r in rows if r["group"] == g)} for g in order]

    header = ("/* Generated by .research/fetch_progress_data.py from the RuneScape: Dragonwilds\n"
              "   Wiki's Steam achievement pages. Do not edit by hand. */\n")
    payload = {"groups": groups, "achievements": rows}
    js = header + "window.WILDS_ACHIEVEMENTS = " + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n"
    open(os.path.join(ROOT, "achievements.js"), "w", encoding="utf-8").write(js.replace("—", " - "))
    print("  achievements: %d, with icon: %d, groups: %d" % (
        len(rows), sum(1 for r in rows if r["img"]), len(groups)), file=sys.stderr)
    missing = [r["name"] for r in rows if not r["id"]]
    if missing:
        print("  no achievementname on the wiki (grouped Other): %s" % ", ".join(missing), file=sys.stderr)
    return payload

def main():
    print("steam achievements:", file=sys.stderr)
    build_achievements()

if __name__ == "__main__":
    main()
