"""Read one day's tab from the clinic booking workbook and turn it into JSON.

Layout of each day tab (as used by customer service):
  row 1  section labels (ot / Inpatient / Aqua / Outpatient / Lym ...)
  row 2  sub-labels or counts
  row 3  therapist names (one column each)
  row 4+ 15-minute slots; time columns hold the clock time,
         a booking is a (usually merged) block of cells in a therapist column.

Phone numbers are dropped on purpose - the website never stores them.
"""
import datetime as dt
import re
import openpyxl
from openpyxl.cell.rich_text import CellRichText, TextBlock

from codes import RED, other_color, sheet_mark, units_of, treatments_of, unknown_words

SLOT_MIN = 15

MONTHS = {m: i for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}

PHONE_RE = re.compile(r"^[\s+()\-⁦⁩\d]{7,}$")
NOTE_WORDS = ("عدم", "ممنوع", "الموافق", "من بعد", "كاش", "دكتور")
JUNK = "\"'$*`⁦⁩"
# blocks that reserve a therapist's time but are not a patient
NOT_PATIENT = {"sports", "sport", "inpatient", "outpatient", "orientation", "meeting", "break", "lunch",
               "off", "training", "lecture", "icu", "ot", "aqua", "lym", "vacation", "اجازة", "اجازه",
               "بريك", "اجتماع", "محاضرة", "محاضره"}


def find_sheet(wb, day):
    """Find the tab whose title is e.g. 'Mon 19 Oct', 'Tues  20 Oct ', 'wed 14 oct'."""
    for ws in wb.worksheets:
        title = ws.title.lower()
        nums = re.findall(r"\d+", title)                          # also "Sat 7Nov" (no space)
        mons = [MONTHS[w[:3]] for w in re.findall(r"[a-z]+", title) if w[:3] in MONTHS]
        if nums and mons and int(nums[0]) == day.day and mons[0] == day.month:
            return ws
    # a typo in the month ("Fri 11 Nov" for Friday 11 Dec): same weekday + day number, and the month
    # written can't be right because that date isn't that weekday
    want = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"][day.weekday()]
    for ws in wb.worksheets:
        title = ws.title.lower()
        nums = re.findall(r"\d+", title)
        words = re.findall(r"[a-z]+", title)
        mons = [MONTHS[w[:3]] for w in words if w[:3] in MONTHS]
        if not (nums and mons and int(nums[0]) == day.day and words and words[0][:3] == want):
            continue
        try:
            written = dt.date(day.year, mons[0], day.day)
        except ValueError:
            written = None
        if written is None or written.weekday() != day.weekday():
            print("tab %r taken for %s (month typo in the tab name)" % (ws.title, day))
            return ws
    return None


def clean_name(raw):
    s = re.sub(r"\d+", " ", str(raw))
    s = re.sub(r"[\"'.\n_]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s.title()


def clean_lines(text):
    out = []
    for line in str(text).splitlines():
        line = line.strip().strip(JUNK).strip()
        line = re.sub(r"[\"$`⁦⁩]+", "", line).strip()
        if not line or PHONE_RE.match(line):
            continue
        line = re.sub(r"(\+?\d[\d \-]{8,}\d)", "", line).strip()   # phone inside a line
        if line:
            out.append(line)
    return out


def split_booking(text):
    """-> (patient display name, details) without phone numbers."""
    lines = clean_lines(text)
    names = [l for l in lines if re.search(r"[؀-ۿ]", l) and not l.startswith(NOTE_WORDS)
             and len(l) > 2]
    if not names:                       # Latin-only names such as "Johnson"
        names = [l for l in lines if not l.startswith(NOTE_WORDS)][:1]
    name = names[0] if names else (lines[0] if lines else "")
    # group sessions (aqua) can hold two patients in one block
    extra = [n for n in names[1:] if len(n.split()) >= 2 and not re.search(r"[a-z0-9٠-٩]", n.lower())
             and not re.match(r"^د\s*[/\\.\s]", n)                   # "د/احمد", "د\ هاجر" = a doctor, not a patient
             and not n.startswith(("بعد", "قبل", "فقط", "عدم", "ممنوع", "مع د", "تبع"))]   # notes ("بعد 6")
    if extra:
        name = name + " + " + " + ".join(extra)
    details = [l for l in lines if l not in names]
    # treatment written on the same line as the name ("طارق لظفي mt*2+us*2"): move it to the details
    name, moved = split_name_codes(name)
    if moved:
        details.insert(0, moved)
    return name, " · ".join(details)


_PHONE_IN = re.compile(r"\+?\d[\d \-]{8,}\d")
_NOTE_START = ("بعد", "قبل", "فقط", "عدم", "ممنوع", "مع د", "تبع")


def norm_phone(raw):
    """'+20 100 649 1006' / '1006491006' / '01006491006' -> '01006491006' ('' if it isn't a phone)."""
    toks = [re.sub(r"\D", "", t) for t in re.split(r"[\s\-]+", raw or "")]
    long_toks = [t for t in toks if len(t) >= 9]
    d = long_toks[0] if long_toks else "".join(toks)   # "1000006663 1120" -> the phone, not the extra number
    if d.startswith("0020"):
        d = d[4:]
    elif d.startswith("20") and len(d) == 12:
        d = d[2:]
    if len(d) == 10 and d[0] == "1":
        d = "0" + d
    return d if 9 <= len(d) <= 13 else ""


ASSESS = re.compile(r"تق[يى]+م(?:\s+مائ[يى])?")          # "assessment", also "تقيم" / "تقييم مائى"
_ASSESS_LINE = re.compile(r"^\W*" + ASSESS.pattern)


def assess_and_session(details):
    """Aqua "تقييم + جلسه" (or "تقييم + aq") under a patient: an assessment and a session in the same hour, two
    bookings of the same patient (Jan 2027). -> [(part, details), (part, details)] or None."""
    if not ASSESS.search(details) or not re.search(r"جلس[ةه]|" + ASSESS.pattern + r"\s*\+\s*aq", details, re.I):
        return None
    rest = [re.sub(r"^\W+|\W+$", "", re.sub(r"جلس[ةه]", "", ASSESS.sub("", x))) for x in details.split(" · ")]
    return [("تقييم", "تقييم"), ("جلسة", " · ".join(["جلسة"] + [x for x in rest if x]))]


def _is_patient_line(l, first):
    if _ASSESS_LINE.match(l):                                # "تقييم + جلسه" is not a name
        return False
    if not re.search(r"[؀-ۿ]", l) or l.startswith(NOTE_WORDS) or len(l) <= 2:
        return False
    if first:
        return True
    head = re.split(r"\s+[a-zA-Z]", l)[0]                    # "حسن كمال aq" -> "حسن كمال"
    return (len(head.split()) >= 2 and not re.search(r"[0-9٠-٩]", head)
            and not re.match(r"^د\s*[/\.\s]", l) and not l.startswith(_NOTE_START))


def split_patients(text):
    """One booking cell -> [{name, details, phone}], one per patient. Aqua / group cells can hold two or
    more patients ("name phone aq" then "name phone"); each becomes its own session (Dec 2026)."""
    groups = []                      # [name, [detail lines], phone]
    pre_phone, pre_details = "", []
    pieces = []                      # a line with two patients ("name phone aq name phone") -> one piece each
    for raw in str(text or "").splitlines():
        line = re.sub(r"[\"$`⁦⁩]+", "", raw.strip().strip(JUNK)).strip()
        last = 0
        for m in _PHONE_IN.finditer(line):
            pieces.append(line[last:m.end()]); last = m.end()
        pieces.append(line[last:])
    for line in pieces:
        line = line.strip()
        if not line:
            continue
        lead = re.match(r"^([a-zA-Z][a-zA-Z0-9*+×\s.]*?)\s+(?=[؀-ۿ])", line)
        if lead and groups:          # "aq حسن كمال" -> "aq" belongs to the patient before
            groups[-1][1].append(lead.group(1).strip()); line = line[lead.end():]
        phones = [norm_phone(m) for m in _PHONE_IN.findall(line)]
        phones = [x for x in phones if x]
        rest = _PHONE_IN.sub("", line).strip()
        if PHONE_RE.match(line):
            rest = ""
        if rest and _is_patient_line(rest, first=not groups):
            name, codes = split_name_codes(rest)
            # "name1 Top Vip aq name2 phone": a second patient right after the first one's codes
            m2 = re.match(r"^([a-zA-Z0-9*+×\s.]+?)\s+([؀-ۿ].*)$", codes or "")
            if m2 and _is_patient_line(m2.group(2), first=False):
                groups.append([name, [m2.group(1).strip()], ""])
                n2, c2 = split_name_codes(m2.group(2))
                groups.append([n2, [c2] if c2 else [], phones[0] if phones else ""])
                continue
            groups.append([name, [codes] if codes else [], phones[0] if phones else ""])
            continue
        target = groups[-1] if groups else None
        if phones:
            if target is not None and not target[2]:
                target[2] = phones[0]
            elif target is None and not pre_phone:
                pre_phone = phones[0]
        if rest:
            (target[1] if target is not None else pre_details).append(rest)
    if not groups:                   # Latin-only names such as "Johnson"
        lines = clean_lines(text)
        names = [l for l in lines if not l.startswith(NOTE_WORDS)][:1]
        if not names:
            return []
        name, codes = split_name_codes(names[0])
        det = [codes] if codes else []
        det += [l for l in lines if l not in names]
        return [{"name": name, "details": " · ".join(det), "phone": pre_phone}]
    groups[0][1][:0] = pre_details
    if pre_phone and not groups[0][2]:
        groups[0][2] = pre_phone
    plain = lambda det: [x for x in det if not ASSESS.search(x)]   # an assessment is only its own patient's
    shared = next((plain(g[1]) for g in groups if plain(g[1])), [])       # a group cell often writes "aq" once for all
    out = []
    for name, det, phone in groups:
        out.append({"name": name, "details": " · ".join(det or shared), "phone": phone})
    return out


_NAME_CODES = re.compile(r"^([^a-zA-Z]*[؀-ۿ][^a-zA-Z]*?)\s+([a-zA-Z].*)$")


def split_name_codes(name):
    """'Arabic name  mt*2+us*2' -> ('Arabic name', 'mt*2+us*2'); a Latin-only name stays as it is."""
    m = _NAME_CODES.match(name or "")
    return (m.group(1).strip(), m.group(2).strip()) if m else (name, "")


def time_of(v):
    if isinstance(v, dt.time):
        return v
    if isinstance(v, dt.datetime):
        return v.time()
    return None


def outpatient_subs(ws, time_cols, max_col):
    """Outpatient is two groups of doctors with a time column between them: Neuro first, then Ortho
    (that column often says "Ortho" in row 2). Saturday tabs have no "Outpatient" label - then the
    area starts after the Aqua doctors. Returns {column: "Neuro" | "Ortho"}; unclear columns are left out."""
    labels = {}
    for c in range(1, max_col + 1):
        v = ws.cell(1, c).value
        if isinstance(v, str) and v.strip() and v.strip().lower() not in ("eman", "habiba"):
            labels[c] = v.strip().split("\t")[0].strip().lower()
    nxt = lambda after: min([c for c in labels if c > after], default=max_col + 1)
    is_doc = lambda c: c not in time_cols and isinstance(ws.cell(3, c).value, str) and bool(clean_name(ws.cell(3, c).value))
    op = next((c for c, l in labels.items() if l == "outpatient"), None)
    aqua = next((c for c, l in labels.items() if l == "aqua"), None)
    if op:
        start, end = op, nxt(op)
    elif aqua:
        end, start, seen = nxt(aqua), None, False
        for c in range(aqua + 1, end):          # skip the Aqua doctors up to the first gap
            if is_doc(c):
                seen = True
            elif seen:
                start = c
                break
        if start is None:
            return {}
    else:
        return {}
    subs, group, seen = {}, 1, False
    for c in range(start, end):
        row2 = str(ws.cell(2, c).value or "").strip().lower()
        if not is_doc(c):
            if seen or "ortho" in row2:
                group = 2
            continue
        seen = True
        subs[c] = "Neuro" if group == 1 else "Ortho"
    return subs


def _letters(text):
    return [ch for ch in str(text) if ch.isalpha()]


def take_red_names(ws):
    """Two patients in one hour and only one cancels: the secretaries write that name in red and leave the
    cell its colour (Dec 2026). Returns {(row, col): [red? for each letter of the cell]} for cells that mix
    colours, and turns every rich-text cell back into plain text for the rest of the reading."""
    is_red = lambda font: bool(font and font.color and font.color.type == "rgb" and font.color.rgb in RED)
    out = {}
    for row in ws.iter_rows():
        for cell in row:
            v = cell.value
            if not isinstance(v, CellRichText):
                continue
            flags = []
            for run in v:
                font, text = (run.font, run.text) if isinstance(run, TextBlock) else (cell.font, run)
                flags += [is_red(font)] * len(_letters(text))
            if any(flags):
                out[(cell.row, cell.column)] = flags
            cell.value = str(v)
    return out


def red_patients(text, flags, names):
    """For each patient of the cell: is (most of) the name written in red?"""
    letters, pos, out = "".join(_letters(text)), 0, []
    for n in names:
        key = "".join(_letters(n))
        at = letters.find(key, pos) if key else -1
        if at < 0:
            out.append(False)
            continue
        pos = at + len(key)
        out.append(sum(flags[at:pos]) * 2 > len(key))
    return out


def red_word(text, flags, name, word):
    """Is this word, written after the patient's name, in red?"""
    text = str(text)
    m = word.search(text, max(0, text.find(name)))
    if not m:
        return False
    a, n = len(_letters(text[:m.start()])), len(_letters(m.group()))
    return sum(flags[a:a + n]) * 2 > n


def parse_day(path_or_wb, day):
    wb = path_or_wb if hasattr(path_or_wb, "worksheets") else openpyxl.load_workbook(path_or_wb, rich_text=True)
    ws = find_sheet(wb, day)
    if ws is None:
        return None

    red_names = take_red_names(ws)
    max_row = ws.max_row
    max_col = ws.max_column

    # time columns: most of their cells are clock times
    time_cols = set()
    for c in range(1, max_col + 1):
        n = sum(1 for r in range(4, min(max_row, 60) + 1) if time_of(ws.cell(r, c).value))
        if n >= 8:
            time_cols.add(c)

    # row -> slot time (first time column that has a value on that row)
    row_time = {}
    for r in range(4, max_row + 1):
        for c in sorted(time_cols):
            t = time_of(ws.cell(r, c).value)
            if t:
                row_time[r] = t
                break
    if not row_time:
        return None
    last_row = max(row_time)

    # section label for each column, from row 1
    sections, cur = {}, ""
    for c in range(1, max_col + 1):
        v = ws.cell(1, c).value
        if isinstance(v, str) and v.strip() and v.strip().lower() not in ("eman", "habiba"):
            cur = v.strip()
            cur = cur.upper() if len(cur) <= 3 else cur[0].upper() + cur[1:]
        sections[c] = cur
    subs = outpatient_subs(ws, time_cols, max_col)

    merged = {}
    covered = set()
    for m in ws.merged_cells.ranges:
        if m.min_row >= 4:
            merged[(m.min_row, m.min_col)] = m
            for r in range(m.min_row, m.max_row + 1):
                for c in range(m.min_col, m.max_col + 1):
                    if (r, c) != (m.min_row, m.min_col):
                        covered.add((r, c))

    doctors = []
    for c in range(1, max_col + 1):
        head = ws.cell(3, c).value
        if c in time_cols or not isinstance(head, str) or not clean_name(head):
            continue
        sessions = []
        for r in range(4, last_row + 1):
            if (r, c) in covered:
                continue
            v = ws.cell(r, c).value
            if v is None or time_of(v) or not re.search(r"[A-Za-z؀-ۿ]", str(v)):
                continue
            m = merged.get((r, c))
            rows = (m.max_row - m.min_row + 1) if m else 1
            start = row_time.get(r)
            if start is None:
                continue
            pats = split_patients(v)
            flags = red_names.get((r, c))
            for pat, red in zip(pats, red_patients(v, flags, [x["name"] for x in pats]) if flags else []):
                pat["red"] = red
            # a 2nd name is a patient only with its own phone, or in Aqua (group sessions); otherwise it is a
            # note such as the doctor's name ("اسلام حمدي" in I Hamdi's column)
            # (Saturday tabs have no "Outpatient" header, so Outpatient columns read as Aqua: a Neuro / Ortho
            # doctor is never an Aqua group session)
            group = "aqua" in str(sections.get(c, "")).lower() and not subs.get(c)
            pats = pats[:1] + [x for x in pats[1:] if x["phone"] or group]
            if "aqua" in str(sections.get(c, "")).lower():
                split = []
                for pat in pats:
                    for part, det in assess_and_session(pat["details"]) or [("", pat["details"])]:
                        # one of the two can be cancelled alone: its word is written in red
                        word = ASSESS if part == "تقييم" else re.compile("جلس[ةه]")
                        red = pat.get("red") or bool(part and flags and red_word(v, flags, pat["name"], word))
                        split.append(dict(pat, details=det, part=part, red=red))
                pats = split
            for pi, pat in enumerate(pats):              # each patient of a group cell is its own session
              name, details = pat["name"], pat["details"]
              if not name or name.strip().lower() in NOT_PATIENT:
                continue
              dur = rows * SLOT_MIN
              end_dt = dt.datetime.combine(day, start) + dt.timedelta(minutes=dur)
              sessions.append({
                "id": "r%dc%d" % (r, c) + ("p%d" % pi if pi else ""),
                "phone": pat["phone"],                      # kept out of the public day (see run_import)
                "patient": name,
                "details": details,
                "start": start.strftime("%H:%M"),
                "end": end_dt.strftime("%H:%M"),
                "minutes": dur,
                "units": units_of(details, dur),
                "treat": treatments_of(details),            # read once here; the site counts from this
                "unknown": unknown_words(details),          # words not understood -> admin's review list
                # red = cancelled (the whole cell, or only this patient's name), yellow = inpatient
                "sheet": "red" if pat.get("red") else sheet_mark(ws.cell(r, c)),
                "color": "" if pat.get("red") else other_color(ws.cell(r, c)),   # neither green nor one of those
                "status": 0,
              })
              if pat.get("part"):                       # assessment / session of the same patient in the same hour
                  sessions[-1]["part"] = pat["part"]
        if sessions:
            doctors.append({
                "key": re.sub(r"[^a-z0-9]+", "_", clean_name(head).lower()).strip("_") + "_c%d" % c,
                "name": clean_name(head),
                "section": sections.get(c, ""),
                "sub": subs.get(c, ""),          # Outpatient: "Neuro" (first group) or "Ortho" (after the separator)
                "order": c,
                "submitted": False,
                "sessions": sessions,
            })
    # Two columns with the same name on one day: when their extension numbers differ
    # (Menna 182 / Menna 183) they are different people, so keep the number in the name.
    # Same number (Monica 88 / Monica 088) = the same doctor in two sections.
    def ext(c):
        m = re.search(r"\d+", str(ws.cell(3, c).value or ""))
        return str(int(m.group())) if m else ""
    by_name = {}
    for d in doctors:
        by_name.setdefault(d["name"], []).append(d)
    # No number to tell them apart (M.Gamal / M Gamal) but different sections in the sheet:
    # add the section, e.g. "M Gamal (Inpatient)" and "M Gamal (Aqua)".
    for same in by_name.values():
        if len(same) < 2:
            continue
        if len({ext(d["order"]) for d in same}) > 1:
            for d in same:
                if ext(d["order"]):
                    d["name"] = "%s %s" % (d["name"], ext(d["order"]))
        elif not ext(same[0]["order"]) and len({d["section"] for d in same}) > 1:
            for d in same:
                if d["section"]:
                    d["name"] = "%s (%s)" % (d["name"], d["section"])
    return {"date": day.isoformat(), "sheet": ws.title.strip(), "doctors": doctors}


if __name__ == "__main__":
    import json, sys
    d = dt.date.fromisoformat(sys.argv[2])
    res = parse_day(sys.argv[1], d)
    with open(sys.argv[3], "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    if res:
        print(res["sheet"], len(res["doctors"]), "doctors",
              sum(len(x["sessions"]) for x in res["doctors"]), "sessions")
    else:
        print("no sheet for", d)
