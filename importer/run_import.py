"""Daily job (GitHub Actions).

9 AM Cairo:  build today's schedule from the booking workbook - all white.
~2:45 PM:    read today's tab again so the schedule is current when Submit opens at 3 PM.
9 PM Cairo:  read today's tab again; the latest version is the final schedule.
12 midnight: a day stays open through the next day ("yesterday") so doctors have a full
             day to finish; when it stops being yesterday it is closed (doctors who did
             not submit keep what they marked).

The sheet link comes from private/source.shareUrl (the admin can change it on the site);
SHARE_URL is only the fallback. Each run records success/failure there for the admin.

Env: SHARE_URL, FIREBASE_API_KEY, FIREBASE_PROJECT, IMPORTER_EMAIL, IMPORTER_PASSWORD
     MODE=open|refresh|final|close to run outside the time windows, DAY=YYYY-MM-DD for another day.
"""
import json
import datetime as dt
import http.cookiejar
import os
import re
import sys
import tempfile
import time
import urllib.request
from zoneinfo import ZoneInfo

from firestore_rest import Firestore, sign_in
from codes import treatments_of
from parse_day import parse_day

CAIRO = ZoneInfo("Africa/Cairo")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36"


def _try_download(share_url):
    """One attempt, three ways (SharePoint sometimes leaves the download link out of the page)."""
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    opener.addheaders = [("User-Agent", UA)]
    token = share_url.split("?")[0].rstrip("/").rsplit("/", 1)[-1]
    tried = []
    resp = opener.open(share_url, timeout=120)
    final, page = resp.geturl(), resp.read().decode("utf-8", "replace")
    urls = []
    m = re.search(r'"FileGetUrl":"([^"]+)"', page)
    if m:
        urls.append(m.group(1).replace(r"\u0026", "&"))
    site = re.match(r"(https://[^/]+/personal/[^/]+)/", final)
    if site:
        g = re.search(r"sourcedoc=(?:%7B|\{)([0-9a-fA-F-]{36})", final)
        if g:
            urls.append("%s/_layouts/15/download.aspx?UniqueId=%s" % (site.group(1), g.group(1)))
        urls.append("%s/_layouts/15/download.aspx?share=%s" % (site.group(1), token))
    for url in urls:
        try:
            data = opener.open(url, timeout=300).read()
            if data[:2] == b"PK":
                return data
            tried.append("not xlsx")
        except Exception as e:
            tried.append(str(e)[:80])
    title = re.search(r"<title>([^<]*)", page)
    raise RuntimeError("could not download the sheet (page: %s, landed on %s, tried: %s)"
                       % (title.group(1).strip() if title else "?", final[:90], "; ".join(tried) or "no link found"))


def download_workbook(share_url, dest, attempts=3, wait=60):
    for i in range(attempts):
        try:
            data = _try_download(share_url)
            with open(dest, "wb") as f:
                f.write(data)
            return
        except Exception as e:
            print("download attempt %d failed: %s" % (i + 1, e))
            if i == attempts - 1:
                raise
            time.sleep(wait * (i + 1))


def _min(t):
    m = re.match(r"(\d{1,2}):(\d{2})", str(t or ""))
    return int(m[1]) * 60 + int(m[2]) if m else None


def span_of(ss):
    """minutes from the doctor's first session to the end of the last one (shifts = 6 hours each)"""
    a = [x for x in (_min(s.get("start")) for s in ss) if x is not None]
    b = [x for x in (_min(s.get("end") or s.get("start")) for s in ss) if x is not None]
    return max(0, max(b) - min(a)) if a and b else 0


def name_key(n):
    """a patient's name as one key - the same rule as nameKey in store.js"""
    n = re.sub("[أإآ]", "ا", str(n or "")).replace("ة", "ه").replace("ى", "ي")
    return re.sub(r"\s+", " ", re.sub(r"[\W\d_]+", " ", n)).strip().lower()


def _names(ss):
    return sorted({k for k in (name_key(s.get("patient")) for s in ss) if k})


def summarize(day):
    out = {}
    for key, d in (day.get("doctors") or {}).items():
        if not d.get("name"):
            continue                                   # leftover of a moved column, not a doctor
        ss = d.get("sessions", [])
        out[key] = {
            "name": d["name"],
            "section": d.get("section", ""),
            "sub": d.get("sub", ""),
            "submitted": bool(d.get("submitted")),
            "booked": sum(s.get("units", 1) for s in ss),
            "span": span_of(ss),
            "attended": sum(s.get("units", 1) for s in ss if s.get("status") == 1),
            "cases": sum(1 for s in ss if s.get("status") == 1),
            "noShow": sum(1 for s in ss if s.get("status") == 2),
            "noShowSessions": sum(s.get("units", 1) for s in ss if s.get("status") == 2),
            "noShowWho": _names(s for s in ss if s.get("status") == 2),
            "unmarked": sum(1 for s in ss if not s.get("status")),
            "treat": treat_totals(s for s in ss if s.get("status") == 1),
            # the same day as the booking sheet shows it: red = cancelled, anything else = came
            "sheet": {
                "sessions": sum(s.get("units", 1) for s in ss if s.get("sheet") != "red"),
                "cases": sum(1 for s in ss if s.get("sheet") != "red"),
                "cancelled": sum(1 for s in ss if s.get("sheet") == "red"),
                "cancelledSessions": sum(s.get("units", 1) for s in ss if s.get("sheet") == "red"),
                "cancelledWho": _names(s for s in ss if s.get("sheet") == "red"),
                "purple": sum(s.get("units", 1) for s in ss if s.get("sheet") == "purple"),   # sessions in purple cells
                "yellow": sum(s.get("units", 1) for s in ss if s.get("sheet") == "yellow"),   # inpatient patients
                "treat": treat_totals(s for s in ss if s.get("sheet") != "red"),
            },
        }
    return out


def treat_totals(sessions):
    out = {}
    for s in sessions:
        # what was understood when the session was read (same as the site), older sessions: read here
        for t, n in (s["treat"] if s.get("treat") is not None else treatments_of(s.get("details"))).items():
            out[t] = out.get(t, 0) + n
    return out


def _sig(sess):
    return (sess["start"], sess["end"], re.sub(r"\s+", " ", sess["patient"]).strip(), sess.get("part", ""))


def _who(sess):
    # an assessment and a session of one patient in the same hour are two bookings ("part")
    return (sess["start"], re.sub(r"\s+", " ", sess["patient"]).strip(), sess.get("part", ""))


def merge_final(live, parsed):
    """3 PM / 9 PM: bring the day up to date with the sheet (9 PM = final).

    Marks are kept for every session that is still there (same time + patient).
    A doctor whose list of sessions did not change keeps their Submit; a doctor
    whose schedule changed is un-submitted (with a note) so they review it again.
    Returns (new doctors map, names of doctors whose schedule changed).
    """
    # an entry without a name is a leftover write to a column that moved - it is not a doctor
    old_all = {k: d for k, d in (live.get("doctors") or {}).items() if d.get("name")}
    # same column first; else same name + section (one doctor can have two columns, e.g.
    # Monica in Aqua and Lym); else the name alone when it is unique (column moved)
    by_ns = {(d["name"], d.get("section")): d for d in old_all.values()}
    names = [d["name"] for d in old_all.values()]
    by_name = {d["name"]: d for d in old_all.values() if names.count(d["name"]) == 1}
    doctors, changed = {}, []
    for d in parsed["doctors"]:
        old = old_all.get(d["key"])
        if old is None or old["name"] != d["name"]:
            old = by_ns.get((d["name"], d.get("section"))) or by_name.get(d["name"])
        if old:
            marks = {_who(x): x.get("status", 0) for x in old.get("sessions", [])}
            manual = {_who(x): x for x in old.get("sessions", []) if x.get("unitsManual")}
            for x in d["sessions"]:
                # (a booking just split into assessment + session starts with the mark it had)
                x["status"] = marks.get(_who(x), marks.get(_who(x)[:2] + ("",), 0))
                if _who(x) in manual:                    # x1 / x2 set by hand on the site stays
                    m = manual[_who(x)]
                    x.update(units=m["units"], unitsManual=True, reviewed=True,
                             **{k: m[k] for k in ("unitsBy", "unitsAt") if k in m})
            same = sorted(map(_sig, old.get("sessions", []))) == sorted(map(_sig, d["sessions"]))
            if same:
                for k in ("submitted", "submittedAt"):
                    if k in old:
                        d[k] = old[k]
            else:
                changed.append(d["name"])
                d["submitted"] = False
                if old.get("submitted"):                 # only they need to look again
                    d["changedAt"] = dt.datetime.now(CAIRO).isoformat()
        else:
            changed.append(d["name"])
        doctors[d["key"]] = d
    return doctors, changed


def _safe(fn):
    """The link/status record is a convenience - never let it stop an import."""
    try:
        return fn()
    except Exception as e:
        print("note: private/source not available (%s)" % str(e)[:120])
        return None


def remember_subs(db, doctors):
    """Some Saturday tabs don't show where Neuro ends and Ortho starts. Remember each doctor's usual
    group (private/subs) and use it for a doctor left without one."""
    memo = _safe(lambda: db.get("private/subs")) or {}
    counts = memo.get("counts", {})
    two_groups = any(d.get("sub") == "Ortho" for d in doctors) and any(d.get("sub") == "Neuro" for d in doctors)
    for d in doctors:
        if two_groups and d.get("sub"):         # learn only from days that clearly show both groups
            c = counts.setdefault(d["name"], {})
            c[d["sub"]] = c.get(d["sub"], 0) + 1
    # a day showing only one group (Fridays) can't tell Neuro from Ortho either: use the usual group
    one_group = not two_groups
    for d in doctors:
        known = counts.get(d["name"])
        if not known or d.get("section", "").lower() in ("inpatient", "ot", "lym"):
            continue
        if not d.get("sub") or one_group:
            d["sub"] = max(known, key=known.get)
    _safe(lambda: db.set("private/subs", {"counts": counts}))
    # the official list (settings/departments.subs, from the doctors file) wins over the sheet layout
    official = (_safe(lambda: db.get("settings/departments")) or {}).get("subs") or {}
    for d in doctors:
        if d.get("section", "").lower() in ("inpatient", "ot", "lym"):
            continue
        k = re.sub(r"[^a-z0-9؀-ۿ]+", " ", d["name"].lower()).strip()
        if official.get(k):
            d["sub"] = official[k]


def reg_name_key(n):
    """the patients register's name key (nameKey in app.js): alef / taa marbuta / yaa / tatweel, no digits"""
    n = re.sub("[أإآ]", "ا", str(n or "")).replace("ة", "ه").replace("ى", "ي").replace("ـ", "")
    n = re.sub(r"[^a-z0-9؀-ۿ]+", " ", n.lower()).strip()
    return re.sub(r"\s+", " ", re.sub(r"[0-9]+", " ", n)).strip()


_PKEYS = {}


def patient_keys(db):
    """private/pkeys: a random key per patient (by phone, or by name when there is no phone). The key goes on
    each session in days/ so the site can show the diagnosis to the doctors without the phone number."""
    if "doc" not in _PKEYS:
        _PKEYS["doc"] = db.get("private/pkeys") or {}
        for k in ("byPhone", "byName", "amb"):
            _PKEYS["doc"].setdefault(k, {})
    return _PKEYS["doc"]


def _new_pk():
    import secrets
    return secrets.token_urlsafe(6).replace("-", "x").replace("_", "y")


def assign_pkeys(m, sessions_with_phone):
    """sessions_with_phone: [(session, phone)] in time order -> sets session["pk"]; returns True if m changed"""
    changed = False
    for s, ph in sessions_with_phone:
        nk = reg_name_key(s.get("patient"))
        if ph:
            pk = m["byPhone"].get(ph)
            if not pk:
                pk = m["byPhone"][ph] = _new_pk(); changed = True
            if nk:
                cur = m["byName"].get(nk)
                if cur is None:
                    m["byName"][nk] = pk; changed = True
                elif cur and cur != pk:                 # the same name with another phone: no longer one patient
                    m["byName"][nk] = ""; changed = True
        elif nk:
            pk = m["byName"].get(nk) or m["amb"].get(nk)
            if not pk:
                pk = m["amb"][nk] = _new_pk(); changed = True
        else:
            continue
        s["pk"] = pk
    return changed


def take_phones(db, date, doctors):
    """Patients' phone numbers never go in days/ (anyone can read a day): they are taken off the sessions
    here and kept in phones/{date} (admin + importer only) for the patients register. Each session gets
    the patient's random key (pk) instead."""
    by_id, pairs = {}, []
    for d in (doctors.values() if isinstance(doctors, dict) else doctors):
        for s in d.get("sessions", []):
            ph = s.pop("phone", "")
            if ph:
                by_id[s["id"]] = ph
            pairs.append((s, ph))
    _safe(lambda: db.set("phones/" + date, {"date": date, "byId": by_id}))
    try:
        m = patient_keys(db)
        pairs.sort(key=lambda x: x[1] == "")             # phones first: a name-only booking can join its phone
        if assign_pkeys(m, pairs):
            db.set("private/pkeys", m)
    except Exception as e:                               # the day still imports without the keys
        print("patient keys failed:", e)
    return by_id


def close_day(db, date, doc):
    db.set("stats/" + date, {"date": date, "doctors": summarize(doc), "autoClosed": True})
    db.update("days/" + date, {"status": "closed", "autoClosed": True,
                               "closedAt": dt.datetime.now(CAIRO).isoformat()})
    print("auto-closed", date)


def resync_day(db, wb, date):
    """Bring a stored day up to date with the sheet at any time (also after 9 PM). Doctors are matched by
    their sheet column even if the name was corrected; marks, Submit and manual x2 are kept."""
    import copy
    import re as _re
    live = db.get("days/" + date)
    par = parse_day(wb, dt.date.fromisoformat(date))
    if not par or not par["doctors"]:
        return "no tab in the sheet"
    take_phones(db, date, par["doctors"])
    stamp = dt.datetime.now(CAIRO).isoformat()
    if live is None:
        par.update({"status": "open", "importedAt": stamp})
        par["doctors"] = {d["key"]: d for d in par["doctors"]}
        db.set("days/" + date, par)
        return "created (%d doctors)" % len(par["doctors"])
    col = lambda k: int(_re.search(r"_c(\d+)$", k).group(1))
    old_by_col = {col(k): v for k, v in live["doctors"].items()}
    prepared = {}
    for d in par["doctors"]:
        o = old_by_col.get(col(d["key"]))
        if o is not None:
            o = copy.deepcopy(o)
            o["name"], o["section"] = d["name"], d.get("section", o.get("section"))
            prepared[d["key"]] = o
    doctors, changed = merge_final(dict(live, doctors=prepared), par)
    for k, d in doctors.items():                       # patient text cleaned -> match by a unique start time
        o = prepared.get(k)
        if not o:
            continue
        old_at, new_at = {}, {}
        for x in o.get("sessions", []):
            old_at.setdefault(x["start"], []).append(x)
        for x in d["sessions"]:
            new_at.setdefault(x["start"], []).append(x)
        for t, xs in new_at.items():
            if len(xs) > 1 and len(old_at.get(t, [])) == 1 and not any(x.get("status") for x in xs):
                for x in xs:                           # one cell split into its patients (Aqua): same mark
                    x["status"] = old_at[t][0].get("status", 0)
            if len(xs) == 1 and len(old_at.get(t, [])) == 1:
                x, ox = xs[0], old_at[t][0]
                if not x.get("status") and ox.get("status"):
                    x["status"] = ox["status"]
                if ox.get("unitsManual") and not x.get("unitsManual"):
                    x.update(units=ox["units"], unitsManual=True, reviewed=True,
                             **{k: ox[k] for k in ("unitsBy", "unitsAt") if k in ox})
        if o.get("submitted") and not d.get("submitted") and \
                sorted({x["start"] for x in o["sessions"]}) == sorted({x["start"] for x in d["sessions"]}):
            d["submitted"], d["submittedAt"] = True, o.get("submittedAt")
            d.pop("changedAt", None)
            if d["name"] in changed:
                changed.remove(d["name"])
    live.update({"doctors": doctors, "sheet": par["sheet"], "manualAt": stamp})
    db.set("days/" + date, live)
    if live.get("finalAt") or live.get("status") == "closed":
        db.set("stats/" + date, {"date": date, "doctors": summarize(live)})
    return "updated (%d doctors%s)" % (len(doctors), "; changed: " + ", ".join(changed) if changed else "")


def handle_refresh_request(db):
    """The admin pressed "refresh from the sheet" on the site -> private/refresh {requestedAt, dates}."""
    req = _safe(lambda: db.get("private/refresh")) or {}
    if not req.get("requestedAt") or req.get("requestedAt") <= (req.get("doneAt") or ""):
        return False
    dates = [d for d in (req.get("dates") or []) if d]
    db.update("private/refresh", {"startedAt": dt.datetime.now(CAIRO).isoformat()})
    results = {}
    try:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "book.xlsx")
            src = _safe(lambda: db.get("private/source")) or {}
            download_workbook(src.get("shareUrl") or os.environ.get("SHARE_URL"), path)
            _safe(lambda: db.update("private/source", {"lastOkAt": dt.datetime.now(CAIRO).isoformat(), "lastError": ""}))
            import openpyxl
            wb = openpyxl.load_workbook(path, rich_text=True)   # keeps the colour of each name
            for date in dates:
                try:
                    results[date] = resync_day(db, wb, date)
                except Exception as e:                      # one bad day must not stop the others
                    results[date] = "error: %s" % str(e)[:120]
    except Exception as e:
        results["error"] = str(e)[:200]
    db.update("private/refresh", {"doneAt": dt.datetime.now(CAIRO).isoformat(), "result": results})
    print("manual refresh:", results)
    return True


def main():
    """Runs every hour; the Cairo hour decides what to do (or MODE=open|refresh|final|close):
       8 AM-8 PM: create today's schedule if it isn't there yet, else bring it up to date
                  with the sheet (once per hour; every half hour from 2 PM) - a failed run is redone next time.
       9 PM:      read of the sheet for the final schedule, read again at 10 PM (late edits).
       any time:  a refresh the admin asked for on the site (private/refresh), within ~10 minutes.
       midnight:  close every day older than yesterday, then open the new day once (if its tab is in the
                  sheet); if it isn't, the next try is at 8 AM."""
    now = dt.datetime.now(CAIRO)
    mode = os.environ.get("MODE")
    if not mode:
        # a refresh the admin asked for on the site comes first, at any hour
        db0 = Firestore(os.environ["FIREBASE_PROJECT"],
                        sign_in(os.environ["FIREBASE_API_KEY"], os.environ["IMPORTER_EMAIL"], os.environ["IMPORTER_PASSWORD"]))
        if handle_refresh_request(db0):
            return
        mode = ("close" if now.hour in (0, 1) else "early" if 2 <= now.hour <= 7 else "hourly" if 8 <= now.hour <= 20
                else "final" if now.hour in (21, 22) else None)
    if not mode:
        print("nothing to do at %s Cairo" % now.strftime("%H:%M"))
        return
    day = dt.date.fromisoformat(os.environ["DAY"]) if os.environ.get("DAY") else now.date()
    date = day.isoformat()

    token = sign_in(os.environ["FIREBASE_API_KEY"], os.environ["IMPORTER_EMAIL"], os.environ["IMPORTER_PASSWORD"])
    db = Firestore(os.environ["FIREBASE_PROJECT"], token)


    # anything older than yesterday is closed (also checked at 9 AM in case midnight was missed)
    if mode in ("close", "open", "hourly"):
        # days stay open for the doctors the whole month (to submit a day they missed); a new month starts
        # fresh: older days close - but yesterday always keeps its day
        keep_from = min(now.date().replace(day=1), now.date() - dt.timedelta(days=1)).isoformat()
        for d, doc in db.query_eq("days", "status", "open"):
            if d < keep_from:
                close_day(db, d, doc)
        if mode == "close":
            mode = "early"          # just after midnight: open the new day right away
    live = db.get("days/" + date)
    if mode == "early":
        # midnight - 8 AM: only create the day once its tab is in the sheet; the next update is at 8 AM
        if live is not None:
            print("days/%s already open - next update at 8 AM" % date)
            return
        # one try only after midnight: if the tab wasn't there, wait for the 8 AM run
        if (_safe(lambda: db.get("private/source")) or {}).get("noTab") == date:
            print("no tab for %s at midnight - next try at 8 AM" % date)
            return
        mode = "open"
    if mode == "hourly":
        mode = "open" if live is None else "refresh"
    if mode == "open" and live is not None:
        print("days/%s already exists - skipping" % date)
        return
    done_key = {"refresh": "refreshedAt", "final": "finalAt"}.get(mode)
    if done_key and live and live.get(done_key) and not os.environ.get("MODE"):
        # once an hour (GitHub may start two runs in one hour); "final" runs at 9 PM and again at 10 PM
        same = live[done_key][:13] == now.isoformat()[:13]
        if same and mode == "refresh" and 14 <= now.hour <= 20:     # 2-9 PM (busy hours): every half hour
            same = (int(live[done_key][14:16]) < 30) == (now.minute < 30)
        if same:
            print("%s for %s already done at %s - skipping" % (mode, date, live[done_key]))
            return

    src = _safe(lambda: db.get("private/source")) or {}
    if mode == "open" and not os.environ.get("MODE") and src.get("noTab") == date and src.get("noTabAt")             and (now - dt.datetime.fromisoformat(src["noTabAt"])).total_seconds() < 20 * 60:
        print("no tab for %s 20 minutes ago - trying again later" % date)    # the timer runs every 5 minutes
        return
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "book.xlsx")
        url = src.get("shareUrl") or os.environ.get("SHARE_URL")
        try:
            download_workbook(url, path)
        except Exception as e:
            _safe(lambda: db.update("private/source", {"lastError": str(e)[:300], "lastErrorAt": dt.datetime.now(CAIRO).isoformat()}))
            raise
        _safe(lambda: db.update("private/source", {"lastOkAt": dt.datetime.now(CAIRO).isoformat(), "lastError": ""}))
        parsed = parse_day(path, day)
    if parsed and parsed["doctors"]:
        take_phones(db, date, parsed["doctors"])
    if not parsed or not parsed["doctors"]:
        _safe(lambda: db.update("private/source", {"noTab": date, "noTabAt": dt.datetime.now(CAIRO).isoformat()}))
        print("no tab for %s in the workbook - nothing imported" % day)
        return
    remember_subs(db, parsed["doctors"])

    if mode != "open":
        # re-read right before writing: the download + parse above takes over a minute and
        # doctors keep tapping meanwhile - their marks must not be overwritten
        live = db.get("days/" + date)
    stamp = dt.datetime.now(CAIRO).isoformat()
    if mode == "open" or live is None:
        parsed.update({"status": "open", "importedAt": stamp})
        parsed["doctors"] = {d["key"]: d for d in parsed["doctors"]}
        db.set("days/" + date, parsed)
        print("imported %s: %d doctors, %d sessions" % (
            parsed["sheet"], len(parsed["doctors"]), sum(len(d["sessions"]) for d in parsed["doctors"].values())))
        return

    doctors, changed = merge_final(live, parsed)
    live.update({"doctors": doctors, done_key: stamp, "sheet": parsed["sheet"]})
    if changed and live.get("status") == "closed":
        live["status"] = "open"                      # someone has to re-check a changed schedule
    # a day where everyone submitted stays open too (doctors may take a Submit back to edit); the month closes it
    db.set("days/" + date, live)
    if live["status"] == "closed" or mode == "final":
        # 9 PM is the final schedule: the day counts in the statistics from now on (the user wants the
        # sheet numbers right away); doctors' marks after 9 PM keep updating it until the day closes
        db.set("stats/" + date, {"date": date, "doctors": summarize(live)})
    print("%s for %s: %d doctors, changed: %s" % (mode, date, len(doctors), ", ".join(changed) or "none"))
    if mode == "final":
        resync_stats(db, date)


def _counts(stats):
    """The numbers of a day's statistics (the name lists can come in another order from the site)."""
    who = ("noShowWho", "cancelledWho")
    return {k: ({f: v for f, v in d.items() if f not in who and f != "sheet"},
                {f: v for f, v in (d.get("sheet") or {}).items() if f not in who})
            for k, d in (stats or {}).items()}


def resync_stats(db, today):
    """Safety net, once a night: the earlier open days of the month whose statistics no longer match their
    marks (a mark saved after 9 PM whose totals didn't follow) get their totals again. ~1 read per day."""
    fixed = []
    for d, doc in db.query_eq("days", "status", "open"):
        if d >= today or not doc.get("finalAt"):
            continue
        fresh = summarize(doc)
        old = (db.get("stats/" + d) or {}).get("doctors")
        if _counts(old) != _counts(fresh):
            db.set("stats/" + d, {"date": d, "doctors": fresh})
            fixed.append(d)
    print("statistics re-checked: %s" % (", ".join(fixed) or "all match"))


if __name__ == "__main__":
    sys.exit(main())
