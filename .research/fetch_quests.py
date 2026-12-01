"""Add any quest the wiki has that quests.js doesn't, so a new quest shows up
in the Progress tab without anyone editing the file by hand.

Source is the wiki's own "List of quests" page - two tables, primary then
secondary, one row per quest with a data-rowid that is the quest's display
name, and (secondary) a rowspan'd region cell heading each region's block.

quests.js stays the hand-written file it has always been. This only ever
APPENDS: a quest already there keeps its place and its wording, nothing is
reordered or removed (a quest that vanished from the wiki list is reported,
not deleted - that is a call for a person). New entries land at the end of
their list, which is release order, since the wiki lists by release date and
a new quest is by definition the latest.

  - New primary quest: [name, how-to-start], the start text taken from the
    quest page's own {{Quest details |start=...}}, the same kind of line the
    hand-written entries carry.
  - New secondary quest: its name, appended to its region; a region the app
    has never seen (a future map expansion) gets its own new key, and the
    Progress tab picks that up by itself since it iterates the keys.

Only the two data assignments are rewritten; every comment in the file is
left exactly as it was.

Prints one "+ quest" line per addition for run_pipeline.py to report.

  python3 .research/fetch_quests.py
"""
import json, os, re, sys, time, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from normalize_detail import clean, templates

API = "https://dragonwilds.runescape.wiki/api.php"
UA = "wilds-companion-data-refresh/1.0 (personal fan companion app)"
QUESTS_JS = os.path.join(ROOT, "quests.js")

PRIMARY_RE = re.compile(r"(window\.WILDS_QUESTS_PRIMARY\s*=\s*)(\[.*?\])(\s*;)", re.S)
SECONDARY_RE = re.compile(r"(window\.WILDS_QUESTS_SECONDARY\s*=\s*)(\{.*?\})(\s*;)", re.S)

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
    out = {}
    titles = list(titles)
    for i in range(0, len(titles), 50):
        d = get({"action": "query", "prop": "revisions", "rvprop": "content", "rvslots": "main",
                 "format": "json", "formatversion": "2", "redirects": "1",
                 "titles": "|".join(titles[i:i + 50])})
        q = d.get("query", {})
        back = {r["to"]: r["from"] for r in q.get("redirects", [])}
        for p in q.get("pages", []):
            if "revisions" in p:
                text = p["revisions"][0]["slots"]["main"]["content"]
                out[p["title"]] = text
                if p["title"] in back:
                    out[back[p["title"]]] = text
        time.sleep(0.4)
    return out

def parse_list(wt):
    """-> (primary names in order, [(region, name)] in order)."""
    split = re.search(r"Secondary quests", wt)
    primary_wt, secondary_wt = (wt[:split.start()], wt[split.start():]) if split else (wt, "")
    primary = re.findall(r'data-rowid="([^"]+)"', primary_wt)
    secondary, region = [], None
    # Each row is the text between one "|-" row marker and the next.
    for row in re.split(r"\n\|-", secondary_wt)[1:]:
        m = re.match(r'\s*data-rowid="([^"]+)"', row)
        if not m:
            continue
        rs = re.search(r'rowspan\s*=\s*"?\d+"?\s*\|\s*(.+)', row)
        if rs:
            region = clean(rs.group(1)).strip()
        if region:
            secondary.append((region, m.group(1)))
    return primary, secondary

def start_hint(page_wt):
    for _, p, _, _ in templates(page_wt or "", r"Quest details"):
        s = clean(p.get("start", "")).strip()
        if s:
            return s
    return ""

def main():
    src = open(QUESTS_JS, encoding="utf-8").read()
    pm, sm = PRIMARY_RE.search(src), SECONDARY_RE.search(src)
    if not pm or not sm:
        sys.exit("quests.js: couldn't find the primary/secondary assignments - leaving it alone")
    primary = json.loads(pm.group(2))
    secondary = json.loads(sm.group(2))
    have = {q[0] for q in primary} | {n for lst in secondary.values() for n in lst}

    wt = fetch_pages(["List of quests"]).get("List of quests", "")
    wiki_primary, wiki_secondary = parse_list(wt)
    # Guard against a vandalised or half-edited list page: if it is missing
    # most of what we already know, trust nothing in it this run.
    wiki_all = set(wiki_primary) | {n for _, n in wiki_secondary}
    if len(wiki_all & have) < 0.8 * len(have):
        sys.exit("List of quests only matched %d of our %d quests - not trusting it this run"
                 % (len(wiki_all & have), len(have)))

    new_primary = [n for n in wiki_primary if n not in have]
    new_secondary = [(r, n) for r, n in wiki_secondary if n not in have]
    gone = sorted(have - wiki_all)

    hints = fetch_pages(new_primary) if new_primary else {}
    for name in new_primary:
        primary.append([name, start_hint(hints.get(name)) or "See the quest's wiki page for where it starts."])
        print("+ quest (primary): %s" % name)
    for region, name in new_secondary:
        secondary.setdefault(region, []).append(name)
        print("+ quest (%s): %s" % (region, name))
    for name in gone:
        print("  note: %s is in quests.js but no longer on the wiki's list - left in place" % name,
              file=sys.stderr)

    if not (new_primary or new_secondary):
        print("quests: nothing new (%d on the wiki list)" % len(wiki_all), file=sys.stderr)
        return

    # Same layout the hand-written file uses: one entry per line for the
    # primary list, one region per line for the secondary map.
    prim_js = "[\n" + ",\n".join("  " + json.dumps(q, ensure_ascii=False) for q in primary) + "\n]"
    sec_js = "{\n" + ",\n".join("  %s: %s" % (json.dumps(r, ensure_ascii=False), json.dumps(lst, ensure_ascii=False))
                                for r, lst in secondary.items()) + "\n}"
    src = src[:pm.start(2)] + prim_js + src[pm.end(2):]
    sm = SECONDARY_RE.search(src)
    src = src[:sm.start(2)] + sec_js + src[sm.end(2):]
    open(QUESTS_JS, "w", encoding="utf-8").write(src)

if __name__ == "__main__":
    main()
