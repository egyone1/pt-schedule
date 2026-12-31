import { createStore, treatmentsOf } from "./store.js?v=74";
import { ADMIN_EMAIL, ADMIN2_EMAIL, VIEWERS } from "./config.js?v=74";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const ROW = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--row")) || 26;
const toMin = t => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const fmtTime = m => { const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, "0"); const h12 = ((h + 11) % 12) + 1; return `${h12}:${mm} ${h < 12 ? "AM" : "PM"}`; };
const arDate = (iso, opts = { weekday: "long", day: "numeric", month: "long" }) =>
  new Date(iso + "T12:00:00").toLocaleDateString("ar-EG-u-nu-latn", opts);
const shortDate = iso => new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const idName = n => String(n || "").toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, " ").trim();

const state = {
  store: null, admin: false, view: "today",
  openDays: [], day: null, viewDate: null, unsubDay: null,
  stats: [], section: ls.get("section", "all"), me: ls.get("meKey", ""), meName: ls.get("me", ""),
  me2: ls.get("meKey2", ""), meName2: ls.get("me2", ""),       // a second column (e.g. Monica works in two sections)
  settings: { depts: {}, assign: {} }, dept: "all",
  dayPick: "today", override: false,   // override = admin opened another date
  charts: [], metric: ls.get("metric", "sessions"), unsubStats: null,
  source: ls.get("source", "doctors"),   // reports from the doctors' marks or from the booking sheet
  rep: { preset: "month", from: "", to: "", dept: "all", sort: "sessions", dir: -1 },   // reports filters
  cmpA: { preset: "month", from: "", to: "" }, cmpB: { preset: "last", from: "", to: "" },
};

/* ---------------- ui helpers ---------------- */
let toastT;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2600);
}
function modal(title, html, { ok = "تمام", cancel = "إلغاء", danger = false } = {}) {
  return new Promise(res => {
    const d = $("#modal");
    $("#modalTitle").textContent = title;
    $("#modalBody").innerHTML = html;
    $("#modalOk").textContent = ok;
    $("#modalOk").className = danger ? "danger" : "primary";
    $("#modalCancel").textContent = cancel;
    $("#modalCancel").hidden = !cancel;
    d.returnValue = "";                     // Esc must never count as "ok"
    d.onclose = () => res(d.returnValue === "ok" ? d : null);
    d.showModal();
    d.querySelector("input")?.focus();
    if (!d.querySelector("input")) d.scrollTop = $("#modalBody").scrollTop = 0;   // a long one opens at its top, not at the button
  });
}

/* ---------------- tabs ---------------- */
document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => setView(b.dataset.view));
function setView(v) {
  state.view = v;
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("active", b.dataset.view === v));
  document.querySelectorAll(".view").forEach(s => s.hidden = s.id !== "view-" + v);
  render();
}
function render() {
  if (state.view === "today") renderToday();
  else if (state.view === "stats") renderStats();
  else if (state.view === "patients") renderPatients();
  else if (state.view === "renewals") renderRenewals();
  else if (state.view === "export") renderExport();
  else if (state.view === "manage") renderManage();
  else if (state.view === "absence") renderAbsence();
  else if (state.view === "charts") renderCharts();
  else renderAnalysis();
}

/* ---------------- admin ---------------- */
$("#adminBtn").onclick = async () => {
  if (state.admin || state.viewer) {
    if (await modal("تسجيل خروج", `عايز تخرج من حساب «${state.admin ? "الأدمن" : VIEWERS[state.viewer].label}»؟`, { ok: "خروج" })) await state.store.logout();
    return;
  }
  const d = await modal("دخول",
    `<label class="field" style="display:block;margin-bottom:8px">الحساب:
       <select id="acct" style="width:100%"><option value="admin">الأدمن</option><option value="admin2">الأدمن 2</option>
         ${Object.entries(VIEWERS).map(([k, v]) => `<option value="${k}">${v.label} (إحصائيات القسم)</option>`).join("")}
       </select></label>
     <input id="pw" type="password" placeholder="الباسورد" autocomplete="current-password">
     <div style="margin-top:6px;font-size:12px;color:var(--text-2)">حسابات الأقسام بتشوف الإحصائيات والمقارنة وتحمّل الداتا بتاعة قسمها بس.</div>
     ${state.store.demo ? '<div style="margin-top:6px;font-size:12px">نسخة التجربة: الباسورد <b>demo</b></div>' : ""}`,
    { ok: "دخول" });
  if (!d) return;
  const acct = d.querySelector("#acct").value;
  const email = acct === "admin" ? ADMIN_EMAIL : acct === "admin2" ? ADMIN2_EMAIL : VIEWERS[acct].email;
  try { await state.store.login(email, d.querySelector("#pw").value); toast(acct.startsWith("admin") ? "أهلاً يا أدمن ✓" : `أهلاً — حساب ${VIEWERS[acct].label} ✓`); }
  catch { toast("الباسورد غلط (أو الحساب لسه معمولش)"); }
};

/* ---------------- day subscription ---------------- */
function watchDay(date) {
  if (state.unsubDay) state.unsubDay();
  state.viewDate = date; state.day = null;
  if (!date) { state.unsubDay = null; render(); return; }
  state.unsubDay = state.store.onDay(date, d => { state.day = d; if (state.view === "today") renderToday(); });
}
function addDays(iso, n) {
  const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const pickedDate = () => state.dayPick === "yesterday" ? addDays(cairoNow().date, -1) : cairoNow().date;
let lastLock = null;
function followPick() {
  if (!state.override && state.viewDate !== pickedDate()) { watchDay(pickedDate()); return; }
  const lock = submitLocked();
  if (lastLock !== null && lock !== lastLock && state.view === "today") renderToday();
  lastLock = lock;
}
function onOpenDays(days) {
  state.openDays = days;
  if (!state.override && state.viewDate !== pickedDate()) watchDay(pickedDate());
  else if (state.view === "today") renderToday();
}
function dayTabs() {
  const t = cairoNow().date, y = addDays(t, -1);
  const tab = (k, label, d) => `<button class="${!state.override && state.dayPick === k ? "active" : ""}" data-pick="${k}">
    <b>${label}</b><span>${arDate(d, { weekday: "long", day: "numeric", month: "short" })}</span></button>`;
  return `<div class="daytabs">${tab("today", "النهارده", t)}${tab("yesterday", "امبارح", y)}</div>`;
}
function bindDayTabs(el) {
  el.querySelectorAll("[data-pick]").forEach(b => b.onclick = () => {
    state.dayPick = b.dataset.pick; state.override = false; watchDay(pickedDate());
  });
}

/* ---------------- departments (admin) ---------------- */
const PALETTE = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"];
// only the departments the admin chose; a doctor not put in one yet is "بدون قسم"
const NO_DEPT = "بدون قسم";
const NOT_OURS = "مش تبعنا";        // a doctor in the sheet who isn't in our department (assign value "-")
// Outpatient = the admin's department whose name has "out" in it (Outpatient / outpatient / Out patient)
const isOutDept = name => /out/i.test(name || "");
const outDept = () => Object.keys(state.settings.depts || {}).find(isOutDept) || "Outpatient";
// Neuro / Ortho: the official list (settings.subs, from the doctors file, admin can change it) comes first,
// then what the sheet layout showed. Same-name doctors in Inpatient / OT / LYM columns are left out.
const OTHER_SEC = /^(inpatient|ot|lym)$/i;
const subOf = d => (!OTHER_SEC.test(d.section || "") && (state.settings.subs || {})[idName(d.name)]) || d.sub || "";
// a doctor's department: "name@section" first (two doctors with one name in different sections), then the name
const secKey = d => idName(d.name) + "@" + String(d.section || "").toLowerCase();
const assignKey = d => (state.settings.assign || {})[secKey(d)] !== undefined ? secKey(d) : idName(d.name);
const deptOf = d => {
  const dep = (state.settings.assign || {})[assignKey(d)];
  if (dep === "-") return NOT_OURS;
  if (dep && (state.settings.depts || {})[dep]) return dep;
  return subOf(d) ? outDept() : NO_DEPT;   // a Neuro / Ortho doctor not put in a department yet still counts as Outpatient
};
const deptColor = name => (state.settings.depts || {})[name] || "";
const dcStyle = name => deptColor(name) ? `style="--dc:${deptColor(name)}"` : "";

const saveErr = e => e?.code === "moved"
  ? "الجدول اتحدّث من الشيت ومكانك اتغيّر — اختار اسمك تاني من «أنا» وجرّب"
  : "محصلش حفظ — جرّب تاني";
async function saveSettings(patch) {
  const next = { ...state.settings, depts: { ...(state.settings.depts || {}) }, assign: { ...(state.settings.assign || {}) }, subs: { ...(state.settings.subs || {}) }, ...patch };
  try { await state.store.saveSettings(next); }
  catch (e) { console.error(e); toast(saveErr(e)); }
}
async function assignDept(name, value, key = idName(name)) {
  const assign = { ...(state.settings.assign || {}) }, depts = { ...(state.settings.depts || {}) };
  if (value === "__new") {
    const d = await modal("قسم جديد", `اسم القسم:<input id="deptName" placeholder="مثلاً Ortho">`, { ok: "ضيف" });
    const nm = d?.querySelector("#deptName").value.trim();
    if (!nm) { renderToday(); return; }
    if (!depts[nm]) depts[nm] = PALETTE[Object.keys(depts).length % PALETTE.length];
    value = nm;
  }
  if (value) assign[key] = value; else delete assign[key];
  await saveSettings({ depts, assign });
  toast(value === "-" ? `${name}: ${NOT_OURS}` : value ? `${name} اتحط في ${value}` : `${name} اتشال من القسم`);
}
async function manageDepts() {
  const depts = { ...(state.settings.depts || {}) };
  const names = Object.keys(depts);
  const rows = names.map((n, i) => `<div style="display:flex;align-items:center;gap:8px;margin:6px 0">
      <span class="dot" style="background:${depts[n]}"></span><b style="flex:1;direction:ltr;text-align:right">${esc(n)}</b>
      <select data-color="${i}">${PALETTE.map((c, j) => `<option value="${c}" ${c === depts[n] ? "selected" : ""}>لون ${j + 1}</option>`).join("")}</select>
      <label style="font-size:12px"><input type="checkbox" data-del="${i}" style="width:auto;margin:0"> امسح</label></div>`).join("");
  const d = await modal("الأقسام وألوانها",
    `${names.length ? rows : "لسه مفيش أقسام. اختار القسم من فوق عمود أي دكتور في تاب اليوم."}
     <p style="font-size:12.5px;margin-top:10px">الألوان: ${PALETTE.map((c, j) => `<span class="dot" style="background:${c}"></span> ${j + 1}`).join(" &nbsp;")}</p>`,
    { ok: "احفظ" });
  if (!d || !names.length) return;
  const assign = { ...(state.settings.assign || {}) };
  names.forEach((n, i) => {
    if (d.querySelector(`[data-del="${i}"]`).checked) {
      delete depts[n];
      for (const k of Object.keys(assign)) if (assign[k] === n) delete assign[k];
    } else depts[n] = d.querySelector(`[data-color="${i}"]`).value;
  });
  await saveSettings({ depts, assign });
  toast("الأقسام اتحفظت ✓");
}

/* ---------------- sheet link (admin) ---------------- */
const fmtStamp = iso => iso ? new Date(iso).toLocaleString("ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—";
async function editSource() {
  let src = {};
  try { src = await state.store.getSource(); } catch (e) { console.error(e); }
  const failing = src.lastError && (!src.lastOkAt || src.lastErrorAt > src.lastOkAt);
  const d = await modal("لينك شيت السكرتارية",
    `<p>لو السكرتارية غيّروا الملف أو اللينك، الزق اللينك الجديد هنا. الموقع هيكمّل منه من التحديث الجاي (كل ساعة من 8 الصبح، وكل نص ساعة من 2 الضهر لحد 9 بالليل).</p>
     <p style="font-size:13px">اللينك لازم يكون <b>Anyone with the link can view</b>، والشيت بنفس الشكل: تاب لكل يوم واسمه فيه رقم اليوم والشهر.</p>
     <label style="font-size:13px">اللينك:</label>
     <input id="srcUrl" dir="ltr" value="${esc(src.shareUrl || "")}" placeholder="https://....sharepoint.com/:x:/...">
     <p style="font-size:12.5px;margin-top:10px">آخر سحب ناجح: <b>${fmtStamp(src.lastOkAt)}</b>
     ${failing ? `<br><span style="color:var(--bad)">⚠ آخر محاولة فشلت (${fmtStamp(src.lastErrorAt)}): ممكن اللينك اتقفل أو اتغير.</span>` : ""}</p>`,
    { ok: "احفظ اللينك" });
  if (!d) return;
  const url = d.querySelector("#srcUrl").value.trim();
  if (url === (src.shareUrl || "")) return;
  if (!/^https:\/\/[^\s]+\.(sharepoint\.com|onedrive\.live\.com|1drv\.ms)\//i.test(url)) {
    toast("ده مش لينك SharePoint / OneDrive — متحفظش"); return;
  }
  try { await state.store.saveSource(url); toast("اللينك الجديد اتحفظ ✓ — هيتسحب منه في التحديث الجاي"); }
  catch (e) { console.error(e); toast(saveErr(e)); }
}

/* ---------------- TODAY ---------------- */
const canEdit = doc => state.admin || (state.day?.status === "open" && (!doc.submitted || canView("fullday")));

function doctorsOf(day) {
  return Object.entries(day.doctors || {}).filter(([, d]) => d.name).map(([key, d]) => ({ key, ...d }))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}
function counts(doc) {
  const s = doc.sessions || [];
  return {
    att: s.filter(x => x.status === 1).reduce((a, x) => a + (x.units || 1), 0),
    ns: s.filter(x => x.status === 2).length,
    un: s.filter(x => !x.status).length,
  };
}
// a session over 1h15 that still counts as one: probably a big session -> "review"
const needsReview = s => (s.minutes || 0) > 75 && (s.units || 1) < 2 && !s.unitsManual;
function sessHTML(doc, s, top, height, ctl = state.admin, lane = null) {
  const style = top == null ? "" : `style="top:${top}px;height:${height}px${lane && lane.lns > 1 ? `;--ln:${lane.ln};--lns:${lane.lns}` : ""}"`;
  const locked = canEdit(doc) ? "" : " locked";
  const u = s.units || 1, review = needsReview(s);
  // the doctor (own page, before Submit) or the admin can change the count - always through a confirmation
  const can = ctl && (state.admin || canEdit(doc));
  const label = (u > 1 ? `×${u}` : review ? "مراجعة ×؟" : can ? "＋" : "") + (s.unitsManual && (u > 1 || !can) ? " ✎" : "");
  const tip = (review ? "الجلسة أطول من ساعة وربع ومتحسبة جلسة واحدة — راجعها" : `الخانة دي بتتحسب ${u} ${u > 1 ? "جلسات" : "جلسة"}`)
    + (s.unitsManual ? ` · اتعدّلت يدوي${s.unitsBy ? " (" + (s.unitsBy === "admin" ? "الأدمن" : "الدكتور") + ")" : ""}` : "");
  const two = label ? `<span class="x2 ${review ? "rev" : ""} ${u === 1 && !review ? "one" : ""} ${can ? "ux" : ""}" ${can ? `role="button" data-ux-key="${esc(doc.key)}" data-ux-id="${esc(s.id)}"` : ""} title="${tip}${can ? " · دوس للتغيير" : ""}">${label}</span>` : "";
  return `<button class="sess s${s.status || 0}${locked}${lane && lane.lns > 1 ? " lane" : ""}" data-key="${esc(doc.key)}" data-id="${esc(s.id)}" ${style}
    title="${esc(s.patient)} — ${esc(s.details)}">
    <span class="mark" aria-hidden="true"></span>${two}<span class="p">${regBadge(state.day?.date, s.id)}${esc(s.patient)}${partTag(s)}</span>${dxHTML(s)}
    <span class="t">${fmtTime(toMin(s.start))} – ${fmtTime(toMin(s.end))}</span>
    ${s.details ? `<span class="d">${esc(s.details)}</span>` : ""}</button>`;
}
// Cairo clock (the site may be opened on a phone set to another zone)
function cairoNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour % 24 };
}
const SUBMIT_FROM = 15;   // doctors can submit from 3 PM on the day itself
const submitLocked = () => !state.admin && state.day && state.day.date === cairoNow().date && cairoNow().hour < SUBMIT_FROM;
const changedNote = d => d.changedAt && !d.submitted
  ? `<div class="changed">⚠ جدولك اتغيّر في الشيت بعد الـ Submit — راجعه واعمل Submit تاني</div>` : "";

// after Submit: the patients in order, each with ✓ (came) or ✗ (didn't come), ready to copy as text
// "تقييم" / "جلسة": an assessment and a session of the same patient in the same hour (Aqua)
function partTag(s) { return s.part ? ` <small class="part">${esc(s.part)}</small>` : ""; }
const attendText = doc => doc.sessions.map((s, i) => `${i + 1}. ${String(s.patient || "").replace(/\s+/g, " ").trim()}${s.part ? " (" + s.part + ")" : ""} ${s.status === 1 ? "✓" : s.status === 2 ? "✗" : "؟"}${(s.units || 1) > 1 ? " x" + s.units : ""}`).join("\n");
const copyBox = (doc, big) => big
  ? `<div class="copybox"><textarea readonly rows="${Math.min(doc.sessions.length, 12)}" data-copytext="${esc(doc.key)}">${esc(attendText(doc))}</textarea>
      <button class="ghost" data-copy="${esc(doc.key)}">📋 انسخ الأسامي</button></div>`
  : `<button class="ghost copy-sm" data-copy="${esc(doc.key)}">📋 انسخ الأسامي</button>`;
async function copyAttend(key) {
  const doc = state.day.doctors[key];
  if (!doc) return;
  const txt = attendText(doc);
  try { await navigator.clipboard.writeText(txt); }
  catch {
    const t = document.createElement("textarea"); t.value = txt; document.body.append(t); t.select();
    document.execCommand("copy"); t.remove();
  }
  toast("الأسامي اتنسخت ✓");
}
function submitBtn(doc, big = false) {
  if (doc.submitted)
    return (state.admin
      ? `<button class="ghost" data-unsubmit="${esc(doc.key)}">✓ اتعمل Submit · إلغاء</button>`
      : `<button class="ghost" disabled>✓ Submit</button>${state.day.status === "open" ? `<button class="ghost" data-edit="${esc(doc.key)}" title="يلغي الـ Submit علشان تعدّل، وبعدين تعمل Submit تاني">✏️ تعديل</button>` : ""}`) + copyBox(doc, big);
  if (submitLocked()) return `<button class="primary" disabled title="الـ Submit بيفتح الساعة 3 العصر">Submit من الساعة 3</button>`;
  const dis = state.day.status !== "open" && !state.admin ? "disabled" : "";
  return `<button class="primary" data-submit="${esc(doc.key)}" ${dis}>Submit</button>`;
}

function renderToday() {
  const el = $("#view-today");
  const day = state.day;
  const adminBar = state.admin ? adminDayBar() : canView("fullday") ? viewerDayBar() : "";
  if (!day) {
    const early = state.dayPick === "today" && !state.override && cairoNow().hour < 11;   // the day opens after midnight once its tab is in the sheet
    el.innerHTML = noticesHTML() + adminBar + dayTabs() + `<div class="empty"><div class="big">🗓️</div>
      <h2>${early ? "جدول النهارده لسه مظهرش — بيتقري مرة الساعة 12 بالليل، ولو التاب مكانش جاهز بيظهر الساعة 8 الصبح" : "مفيش جدول لليوم ده"}</h2>
      <p>جدول اليوم بيظهر أوتوماتيك <b>الساعة 12 بالليل</b> من شيت السكرتارية (لو تاب اليوم موجود، وإلا الساعة 8 الصبح)، وأول تحديث بعده الساعة <b>8 الصبح</b>، والـ Submit بيفتح الساعة <b>3 العصر</b>.<br>
      الجدول بيتحدّث من الشيت <b>كل ساعة من 8 الصبح</b> (ومن 2 الضهر لـ 9 بالليل <b>كل نص ساعة</b>)، وتحديث الساعة <b>9 بالليل</b> هو النهائي، وكل يوم بيفضل مفتوح للدكاترة لحد <b>آخر الشهر</b> علشان اللي فاته يعمل Submit.</p></div>`;
    bindAdminBar(); bindDayTabs(el);
    return;
  }
  // a department account with the whole-schedule view sees its own department's columns only
  const docs = doctorsOf(day).filter(d => !(state.viewer && canView("fullday")) || viewerAllows(deptOf(d)));
  const sections = [...new Set(docs.map(deptOf))];
  const submitted = docs.filter(d => d.submitted).length;
  // pick by key (two doctors can share a name), fall back to the name on a new day
  const mine = docs.find(d => d.key === state.me) || (state.meName && docs.find(d => idName(d.name) === idName(state.meName)));
  const mine2 = mine && (docs.find(d => d.key === state.me2 && d.key !== mine.key) ||
    (state.meName2 && docs.find(d => d.key !== mine.key && idName(d.name) === idName(state.meName2))));
  const picked = [mine, mine2].filter(Boolean);
  // admin switch: whole schedule for everyone, or each doctor picks their own name(s) first
  const selfOnly = state.settings.showAll === false;
  const asDoctor = state.admin && selfOnly && state.asDoctor;      // admin previews what a doctor sees
  const showAll = (state.admin && !asDoctor) || !selfOnly || canView("fullday");   // fullday: an account that sees the whole schedule
  // the department picked last time stays picked (saved on this device); a day without it shows all
  const sec = state.section !== "all" && sections.includes(state.section) ? state.section : "all";
  const visible = docs.filter(d => sec === "all" || deptOf(d) === sec);
  // keep the scroll position across re-renders
  const oldBoard = el.querySelector(".board");
  const keep = { left: oldBoard?.scrollLeft, top: oldBoard?.scrollTop, y: window.scrollY };

  const statusLine = day.status === "open"
    ? `مفتوح للدكاترة لحد آخر الشهر · تاب «${esc(day.sheet)}» · ${day.finalAt ? "<b>الجدول النهائي</b> (اتحدّث الساعة 9 بالليل)" : day.refreshedAt ? `آخر تحديث من الشيت ${new Date(day.refreshedAt).toLocaleTimeString("ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", hour: "numeric", minute: "2-digit" })} · بيتحدّث كل ساعة، ومن 2 الضهر كل نص ساعة لحد 9 بالليل` : "بيتحدّث من الشيت كل ساعة، ومن 2 الضهر كل نص ساعة لحد 9 بالليل"}${submitLocked() ? " · الـ Submit من الساعة 3" : ""}`
    : `<b style="color:var(--brand)">مقفول ✓</b>${day.autoClosed ? " (اتقفل أوتوماتيك)" : ""}`;

  el.innerHTML = `${noticesHTML()}${adminBar}
    ${state.admin && selfOnly ? `<div class="banner">🙈 الدكاترة دلوقتي كل واحد بيختار اسمه ويشوف جدوله بس — ${asDoctor ? "إنت شايف الصفحة <b>زي الدكتور</b> بالظبط." : "إنت كأدمن شايف الجدول كله."}
      <button class="ghost" id="asDocBtn" style="margin-inline-start:8px">${asDoctor ? "↩ رجّعني للجدول كله" : "👁 شوف زي الدكتور"}</button></div>` : ""}
    ${day.status === "closed" && state.admin ? `<div class="banner">ده يوم مقفول — إنت بتعدّل كأدمن، والإحصائيات بتتحدّث لوحدها.</div>` : ""}
    <div class="toolbar">
      <div class="day-title">${dayTabs()}<h2>${arDate(day.date)}</h2><div class="sub">${statusLine}</div></div>
      <div class="progress">
        <div class="lbl"><span>عملوا Submit</span><b>${submitted} / ${docs.length}</b></div>
        <div class="bar"><i style="width:${docs.length ? submitted / docs.length * 100 : 0}%"></i></div>
      </div>
      <div class="spacer"></div>
      <button class="ghost" id="psBtn" title="ابحث عن مريض وشوف تشخيصه والنوت">🔍 بحث عن مريض</button>
      <label class="field">أنا:
        <select id="meSel"><option value="">${showAll ? "كل الدكاترة" : "اختار اسمك…"}</option>
          ${docs.map(d => `<option value="${esc(d.key)}" ${mine && mine.key === d.key ? "selected" : ""}>${esc(d.name)} · ${esc(deptOf(d))}</option>`).join("")}
        </select></label>
      ${mine ? `<label class="field">+ اسم تاني:
        <select id="meSel2"><option value="">—</option>
          ${docs.filter(d => d.key !== mine.key).map(d => `<option value="${esc(d.key)}" ${mine2 && mine2.key === d.key ? "selected" : ""}>${esc(d.name)} · ${esc(deptOf(d))}</option>`).join("")}
        </select></label>` : ""}
    </div>
    <div class="toolbar">
      ${mine || !showAll || sections.length < 2 ? "" : `<div class="chips">${["all", ...sections].map(s =>
        `<button class="chip ${sec === s ? "active" : ""}" data-sec="${esc(s)}">${s !== "all" && deptColor(s) ? `<span class="dot" style="background:${deptColor(s)}"></span>` : ""}${s === "all" ? "الكل" : esc(s)}</button>`).join("")}</div>`}
      <div class="spacer"></div>
      <div class="legend">
        <span><i class="sw"></i>لسه</span>
        <span><i class="sw g"></i>دوسة = حضر</span>
        <span><i class="sw r"></i>دوستين = محضرش</span>
        <span><b style="font-size:11px;background:var(--text);color:var(--surface);border-radius:6px;padding:0 5px">×2</b> بتتحسب أكتر من جلسة</span>
      </div>
    </div>
    ${pendingHTML(picked)}
    ${picked.length ? `<div class="mine-wrap">${picked.map(mineHTML).join("")}</div>`
      : showAll ? gridHTML(visible)
      : `<div class="empty"><div class="big">👆</div><h2>اختار اسمك من فوق علشان يظهر جدولك</h2>
          <p>لو بتشتغل في عمودين (زي قسمين مختلفين) اختار الاسم التاني من «+ اسم تاني».</p></div>`}`;

  const board = el.querySelector(".board");
  // a short box can't fit a two-line name + the diagnosis: keep the name on one line there
  // the diagnosis gets all the room the box has (up to 4 lines); time + details below it give way
  board?.querySelectorAll(".sess .dx").forEach(x => {
    const b = x.closest(".sess"), lh = parseFloat(getComputedStyle(x).lineHeight) || 14;
    const room = () => Math.floor((b.getBoundingClientRect().bottom - 3 - x.getBoundingClientRect().top) / lh);
    if (room() < 1) b.classList.add("tight");
    x.style.webkitLineClamp = x.style.lineClamp = String(Math.max(1, Math.min(4, room())));
  });
  if (board && keep.left != null) { board.scrollLeft = keep.left; board.scrollTop = keep.top; }
  if (keep.y) window.scrollTo(0, keep.y);

  bindAdminBar(); bindDayTabs(el);
  $("#meSel").onchange = e => {
    state.me = e.target.value;
    state.meName = docs.find(d => d.key === state.me)?.name || "";
    ls.set("meKey", state.me); ls.set("me", state.meName);
    if (!state.me) { state.me2 = ""; state.meName2 = ""; ls.set("meKey2", ""); ls.set("me2", ""); }
    renderToday();
  };
  const s2 = $("#meSel2");
  if (s2) s2.onchange = e => {
    state.me2 = e.target.value;
    state.meName2 = docs.find(d => d.key === state.me2)?.name || "";
    ls.set("meKey2", state.me2); ls.set("me2", state.meName2);
    renderToday();
  };
  el.querySelectorAll("[data-del-notice]").forEach(b => b.onclick = () => deleteNotice(b.dataset.delNotice));
  el.querySelectorAll("[data-dept]").forEach(s => s.onchange = () => assignDept(s.dataset.dept, s.value, s.dataset.akey));
  el.querySelectorAll("[data-subsel]").forEach(s => s.onchange = () => setSub(s.dataset.subsel, s.value));
  el.querySelectorAll("[data-sec]").forEach(b => b.onclick = () => { state.section = b.dataset.sec; ls.set("section", state.section); renderToday(); });
  el.querySelectorAll(".sess").forEach(b => bindPress(b, () => cycle(b.dataset.key, b.dataset.id), () => openPatient(b.dataset.key, b.dataset.id)));
  $("#psBtn")?.addEventListener("click", searchPatients);
  $("#asDocBtn")?.addEventListener("click", () => { state.asDoctor = !state.asDoctor; renderToday(); });
  el.querySelectorAll(".ux").forEach(b => b.onclick = e => { e.stopPropagation(); setUnits(b.dataset.uxKey, b.dataset.uxId); });
  el.querySelectorAll("[data-goday]").forEach(b => b.onclick = () => { state.override = true; watchDay(b.dataset.goday); });
  el.querySelectorAll("[data-submit]").forEach(b => b.onclick = () => submit(b.dataset.submit));
  el.querySelectorAll("[data-copy]").forEach(b => b.onclick = () => copyAttend(b.dataset.copy));
  el.querySelectorAll("[data-unsubmit]").forEach(b => b.onclick = () => unsubmit(b.dataset.unsubmit));
  el.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => editAgain(b.dataset.edit));
}

// sessions that overlap in one column (a group cell split into its patients, Aqua) -> lane number + lanes count
function lanesOf(ss) {
  const out = new Map();
  let cluster = [], end = -1, ends = [];
  const flush = () => { for (const s of cluster) out.get(s).lns = ends.length; cluster = []; ends = []; end = -1; };
  for (const s of [...ss].sort((a, b) => toMin(a.start) - toMin(b.start))) {
    const a = toMin(s.start), b = toMin(s.end);
    if (cluster.length && a >= end) flush();
    let i = ends.findIndex(e => e <= a);
    if (i < 0) { i = ends.length; ends.push(b); } else ends[i] = b;
    out.set(s, { ln: i, lns: 1 }); cluster.push(s); end = Math.max(end, b);
  }
  if (cluster.length) flush();
  return out;
}
function gridHTML(docs) {
  if (!docs.length) return `<div class="empty"><h2>مفيش دكاترة في القسم ده</h2></div>`;
  const all = docs.flatMap(d => d.sessions);
  const start = Math.floor(Math.min(...all.map(s => toMin(s.start))) / 60) * 60;
  const end = Math.ceil(Math.max(...all.map(s => toMin(s.end))) / 60) * 60;
  state.gridSlots = (end - start) / 15;
  const row = ROW(), h = (end - start) / 15 * row;
  const hours = []; for (let m = start; m < end; m += 60) hours.push(m);
  const cols = docs.map(d => {
    const c = counts(d), ln = lanesOf(d.sessions), wide = Math.max(1, ...[...ln.values()].map(x => x.lns));
    return `<div class="col ${wide > 1 ? "wide" : ""}" data-col="${esc(d.key)}">
      <div class="col-head ${d.submitted ? "done" : ""} ${deptColor(deptOf(d)) ? "dc" : ""}" ${dcStyle(deptOf(d))}>
        <div class="nm" title="${esc(d.name)}">${esc(d.name)}</div>
        ${state.admin ? deptSelect(d) : `<div class="sec">${esc(deptOf(d))}${isOutDept(deptOf(d)) && subOf(d) ? " · " + esc(subOf(d)) : ""} ${d.submitted ? '<span class="badge">· Submit ✓</span>' : ""}</div>`}
        <div class="cnt"><span style="color:var(--good)">✓ <b>${c.att}</b></span><span style="color:var(--bad)">✗ <b>${c.ns}</b></span><span>لسه <b>${c.un}</b></span></div>
        ${changedNote(d)}
      </div>
      <div class="slots slot-bg" style="height:${h}px">
        ${d.sessions.map(s => sessHTML(d, s, (toMin(s.start) - start) / 15 * row + 1, s.minutes / 15 * row - 3, state.admin, ln.get(s))).join("")}
      </div>
      <div class="col-foot">${submitBtn(d)}</div>
    </div>`;
  }).join("");
  return `<div class="board" style="--row:${row}px"><div class="grid">
    <div class="timecol"><div class="time-head"></div>
      <div class="slots slot-bg" style="height:${h}px">${hours.map(m => `<div class="tlabel">${fmtTime(m)}</div>`).join("")}</div>
      <div class="time-foot"></div></div>
    ${cols}</div></div>`;
}

function deptSelect(d) {
  const cur = (state.settings.assign || {})[assignKey(d)] || "";
  const opts = Object.keys(state.settings.depts || {}).map(n => `<option value="${esc(n)}" ${n === cur ? "selected" : ""}>${esc(n)}</option>`).join("");
  return `<select class="dept-sel" data-dept="${esc(d.name)}" data-akey="${esc(assignKey(d))}" title="القسم">
    <option value="">${NO_DEPT}</option>${opts}<option value="-" ${cur === "-" ? "selected" : ""}>${NOT_OURS}</option><option value="__new">+ قسم جديد…</option></select>${subSelect(d)}`;
}
function subSelect(d) {
  if (!isOutDept(deptOf(d)) || OTHER_SEC.test(d.section || "")) return "";
  const cur = (state.settings.subs || {})[idName(d.name)] || "";
  const o = (v, t) => `<option value="${v}" ${v === cur ? "selected" : ""}>${t}</option>`;
  return `<select class="dept-sel" data-subsel="${esc(d.name)}" title="Neuro / Ortho">
    ${o("", "تلقائي" + (d.sub ? ` (${d.sub})` : ""))}${o("Neuro", "Neuro")}${o("Ortho", "Ortho")}</select>`;
}
async function setSub(name, value) {
  const subs = { ...(state.settings.subs || {}) };
  if (value) subs[idName(name)] = value; else delete subs[idName(name)];
  await saveSettings({ subs });
  toast(value ? `${name} بقى ${value}` : `${name} هيتحدد من الجدول`);
}

// open days of this month (not today / yesterday, they have their own tabs) where the picked doctor hasn't submitted
function pendingHTML(picked) {
  if (!picked.length || (state.admin && !state.asDoctor)) return "";
  const t = cairoNow().date, y = addDays(t, -1), month = t.slice(0, 7);
  const names = picked.map(d => idName(d.name));
  const days = state.openDays.filter(d => d.date.startsWith(month) && d.date !== t && d.date !== y && d.date !== state.viewDate &&
    Object.values(d.doctors || {}).some(x => names.includes(idName(x.name)) && !x.submitted)).sort((a, b) => a.date.localeCompare(b.date));
  if (!days.length) return "";
  return `<div class="pending"><b>⚠️ أيام لسه معملتلهاش Submit:</b> ${days.map(d =>
    `<button class="chip" data-goday="${d.date}">${arDate(d.date, { weekday: "short", day: "numeric", month: "short" })}</button>`).join("")}</div>`;
}

function mineHTML(d) {
  const c = counts(d);
  return `<div class="mine"><div class="card">
    <div class="hdr"><h3>${esc(d.name)} <small style="font-size:13px;color:var(--text-3);font-weight:500">${esc(deptOf(d))}</small></h3>
      <span data-mc="${esc(d.key)}" style="font-size:13px;color:var(--text-2)">✓ ${c.att} · ✗ ${c.ns} · لسه ${c.un}</span></div>
    ${changedNote(d)}
    <div class="list">${d.sessions.map(s => sessHTML(d, s, null, null, true)).join("")}</div>
  </div><div class="foot">${submitBtn(d, true)}</div></div>`;
}

async function cycle(key, id) {
  const day = state.day, doc = { key, ...day.doctors[key] };
  if (!canEdit(doc)) {
    toast(doc.submitted ? "اتعمل Submit — الأدمن بس يقدر يعدّل" : "اليوم ده مقفول — الأدمن بس يقدر يعدّل");
    return;
  }
  const sessions = doc.sessions.map(s => s.id === id ? { ...s, status: ((s.status || 0) + 1) % 3 } : s);
  day.doctors[key].sessions = sessions;          // instant feedback, without re-drawing the page
  const btn = document.querySelector(`.sess[data-key="${CSS.escape(key)}"][data-id="${CSS.escape(id)}"]`);
  const st = sessions.find(s => s.id === id).status;
  if (btn) btn.className = btn.className.replace(/\bs[012]\b/, "s" + st);
  const c = counts(day.doctors[key]);
  const cnt = document.querySelector(`[data-col="${CSS.escape(key)}"] .cnt`);
  if (cnt) cnt.innerHTML = `<span style="color:var(--good)">✓ <b>${c.att}</b></span><span style="color:var(--bad)">✗ <b>${c.ns}</b></span><span>لسه <b>${c.un}</b></span>`;
  const mc = document.querySelector(`[data-mc="${CSS.escape(key)}"]`);
  if (mc) mc.textContent = `✓ ${c.att} · ✗ ${c.ns} · لسه ${c.un}`;
  try { await state.store.setSessions(day.date, key, sessions, day.status === "closed" || !!day.finalAt); }
  catch (e) { console.error(e); toast(saveErr(e)); }
}

// changing the count takes two steps: tap the badge, then confirm in the dialog (no change by a stray tap)
async function setUnits(key, id) {
  const day = state.day, doc = { key, ...day.doctors[key] };
  if (!state.admin && !canEdit(doc)) { toast("اتعمل Submit — الأدمن بس يقدر يعدّل"); return; }
  const cur = doc.sessions.find(s => s.id === id);
  if (!cur) return;
  const u0 = cur.units || 1;
  const d = await modal("تأكيد عدد الجلسات",
    `<p><b>${esc(cur.patient)}</b>${partTag(cur)} · ${fmtTime(toMin(cur.start))} – ${fmtTime(toMin(cur.end))} (${cur.minutes} دقيقة)<br>
       <span style="direction:ltr;display:inline-block;color:var(--text-2)">${esc(cur.details || "—")}</span></p>
     <p style="font-size:13px;color:var(--text-2)">غيّر العدد بس لو الحالة فعلاً بتتحسب أكتر من جلسة (مثلاً MT×2، أو الجلسة كلها اتعملت مرتين).
       التعديل بيتسجّل وبيبان للأدمن.</p>
     <div style="display:flex;gap:8px;margin-top:8px">${[1, 2, 3].map(n => `<label style="flex:1;border:1px solid var(--line-strong);border-radius:10px;padding:8px;text-align:center;cursor:pointer">
       <input type="radio" name="uu" value="${n}" ${n === u0 ? "checked" : ""} style="width:auto"> ${n === 1 ? "جلسة واحدة" : n === 2 ? "جلستين" : "3 جلسات"}</label>`).join("")}</div>`,
    { ok: "أكّد" });
  if (!d) return;
  const n = +(d.querySelector('input[name="uu"]:checked')?.value || u0);
  if (n === u0) return;
  const sessions = doc.sessions.map(s => s.id === id ? { ...s, units: n, unitsManual: true, reviewed: true,
    unitsBy: state.admin ? "admin" : "doctor", unitsAt: new Date().toISOString() } : s);
  day.doctors[key].sessions = sessions;
  renderToday();
  try { await state.store.setSessions(day.date, key, sessions, day.status === "closed" || !!day.finalAt); }
  catch (e) { console.error(e); toast(saveErr(e)); }
}

async function submit(key) {
  const doc = state.day.doctors[key], c = counts(doc);
  const warn = c.un ? `<p style="background:var(--warn-bg);padding:8px 10px;border-radius:10px">فيه <b>${c.un}</b> مريض لسه أبيض — مش هيتحسبوا.</p>` : "";
  const ok = await modal(`Submit — ${doc.name}`,
    `${warn}<p>حضر: <b>${c.att}</b> جلسة · محضرش: <b>${c.ns}</b></p><p>بعد الـ Submit مش هتقدر تعدّل (الأدمن بس).</p>`,
    { ok: "Submit" });
  if (!ok) return;
  try {
    const closed = await state.store.setSubmitted(state.day.date, key, true);
    toast(closed ? "كل الدكاترة خلّصوا — اليوم اتقفل والأرقام اتحفظت ✓" : "اتعمل Submit ✓");
  } catch (e) { console.error(e); toast(saveErr(e)); }
}
// a doctor changes their marks after Submit: the Submit is taken back, they edit, then Submit again
async function editAgain(key) {
  const doc = state.day.doctors[key];
  const ok = await modal(`تعديل — ${doc.name}`,
    "الـ Submit هيتلغي علشان تقدر تعدّل العلامات.<br>بعد ما تخلّص <b>اعمل Submit تاني</b> — من غيره الأرقام بتاعتك مش هتتحسب.",
    { ok: "عدّل" });
  if (!ok) return;
  try { await state.store.setSubmitted(state.day.date, key, false); toast("تقدر تعدّل دلوقتي — متنساش تعمل Submit تاني"); }
  catch (e) { console.error(e); toast(saveErr(e)); }
}
async function unsubmit(key) {
  await state.store.setSubmitted(state.day.date, key, false);
  toast("اتلغى الـ Submit");
}

function adminDayBar() {
  const dates = [...new Set([...state.openDays.map(d => d.date), ...state.stats.map(s => s.date)])].sort().reverse();
  if (state.viewDate && !dates.includes(state.viewDate)) dates.unshift(state.viewDate);
  const st = state.day?.status;
  return `<div class="banner" style="background:var(--brand-soft)">
    <b>وضع الأدمن</b> — تقدر تفتح أي يوم وتعدّل أي حاجة.
    <label class="field">اليوم:
      <select id="adminDate">${dates.map(d => `<option value="${d}" ${d === state.viewDate ? "selected" : ""}>${arDate(d, { weekday: "short", day: "numeric", month: "short" })}</option>`).join("")}</select></label>
    ${state.day ? (st === "open"
      ? `<button class="ghost" id="closeDay">اقفل اليوم واحفظ الأرقام</button>`
      : `<button class="ghost" id="reopenDay">افتح اليوم تاني للدكاترة</button>`) : ""}
    ${state.day ? `<button class="ghost" id="noDxBtn" title="حالات اليوم اللي ملهاش تشخيص — وتقدر تنسخ الأسامي">🩺 من غير تشخيص</button>` : ""}
    ${state.day ? `<button class="ghost" id="reviewBtn" title="خانات الكلام فيها مش مفهوم، جلسات طويلة، وتعديلات يدوية">📝 للمراجعة (${reviewItems().length})</button>` : ""}
    <button class="ghost" id="refreshBtn" title="يقرا الشيت تاني لليوم اللي تختاره (خلال 5–10 دقايق)">🔄 حدّث من الشيت</button>
    ${refreshStatus()}
    <button class="ghost" id="manageBtn" title="الأقسام، الحسابات، الإعلانات، لينك الشيت، عرض الجدول">⚙ الإدارة</button>
    ${state.store.demo ? `<button class="ghost" id="resetDemo">رجّع التجربة من الأول</button>` : ""}
  </div>`;
}
// a department account with the whole-schedule view: open any old day (marks on open days only)
function viewerDayBar() {
  const dates = [...new Set([...state.openDays.map(d => d.date), ...state.stats.map(s => s.date)])].sort().reverse();
  if (state.viewDate && !dates.includes(state.viewDate)) dates.unshift(state.viewDate);
  return `<div class="banner" style="background:var(--brand-soft)">
    <b>حساب ${esc(VIEWERS[state.viewer].label)}</b> — تقدر تفتح أي يوم وتعلّم حضر / محضرش لدكاترة القسم${state.day?.status === "closed" ? " · <b>اليوم ده مقفول</b> (الأدمن بس يعدّل فيه)" : ""}.
    <label class="field">اليوم:
      <select id="viewerDate">${dates.map(d => `<option value="${d}" ${d === state.viewDate ? "selected" : ""}>${arDate(d, { weekday: "short", day: "numeric", month: "short" })}</option>`).join("")}</select></label>
  </div>`;
}
function bindAdminBar() {
  $("#viewerDate")?.addEventListener("change", e => { state.override = true; watchDay(e.target.value); });
  if (!state.admin) return;
  if (!reg.loaded) loadReg();                    // session numbers + renewal alerts on the cards
  $("#adminDate")?.addEventListener("change", e => { state.override = true; watchDay(e.target.value); });
  $("#closeDay")?.addEventListener("click", async () => {
    if (await modal("قفل اليوم", "اللي متعلّمش هيفضل مش متحسوب. تقفل؟", { ok: "اقفل" })) {
      await state.store.setStatus(state.day.date, "closed"); toast("اليوم اتقفل ✓");
    }
  });
  $("#reopenDay")?.addEventListener("click", async () => {
    await state.store.setStatus(state.day.date, "open"); toast("اليوم اتفتح تاني");
  });
  $("#resetDemo")?.addEventListener("click", () => state.store.resetDemo());
  $("#manageBtn")?.addEventListener("click", () => setView("manage"));
  $("#refreshBtn")?.addEventListener("click", askRefresh);
  $("#reviewBtn")?.addEventListener("click", showReview);
  $("#noDxBtn")?.addEventListener("click", () => showNoDx());
  if (!state.unsubRefresh) {
    state.unsubRefresh = true;                // set before subscribing: the first answer can come right away
    state.unsubRefresh = state.store.onRefresh(r => {
      const was = state.refresh;
      if (JSON.stringify(was) === JSON.stringify(r)) return;
      state.refresh = r;
      if (was && was.doneAt !== r.doneAt && r.doneAt) toast("التحديث من الشيت خلص ✓");
      setTimeout(() => { if ((state.view === "today" || state.view === "manage") && state.admin) render(); }, 0);   // not inside this render
    });
  }
}

/* ---------------- what needs a look today (admin) ---------------- */
function reviewItems() {
  const out = [];
  for (const d of doctorsOf(state.day || { doctors: {} })) for (const s of d.sessions) {
    const why = [];
    if ((s.unknown || []).length) why.push(`كلام مش مفهوم: ${s.unknown.join(", ")}`);
    if (needsReview(s)) why.push(`${s.minutes} دقيقة ومتحسبة جلسة واحدة`);
    if (s.unitsManual) why.push(`اتعدّلت يدوي لـ ×${s.units || 1}${s.unitsBy === "doctor" ? " (الدكتور)" : s.unitsBy === "admin" ? " (الأدمن)" : ""}`);
    if (why.length) out.push({ d, s, why });
  }
  return out;
}
// today's patients with no diagnosis yet (one line per patient), for one department - Outpatient by default
// a patient whose diagnosis was written since that day stays in the list, in green
const cairoDate = iso => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
const hasDx = pk => !!(pk && state.dx?.[pk]?.d);
const dxIsNew = pk => hasDx(pk) && !!state.dx[pk].at && cairoDate(state.dx[pk].at) >= state.day.date;
function paintNoDx() {                                   // also while the list is open and a doctor writes one
  const box = document.querySelector("#modal[open] #ndList");
  if (!box) return;
  let left = 0;
  box.querySelectorAll("[data-nd]").forEach(b => {
    const ok = hasDx(b.dataset.pk);
    b.classList.toggle("has-dx", ok); b.querySelector(".mk").textContent = ok ? "✓" : "✏️";
    if (!ok) left++;
  });
  $("#ndLeft").textContent = left; $("#ndDone").textContent = box.children.length - left;
}
async function showNoDx(dep) {
  if (!state.unsubDx) await watchDx();
  const docs = doctorsOf(state.day);
  const deps = [...new Set(docs.map(deptOf))].sort();
  dep ||= deps.includes(ls.get("noDxDept", "")) ? ls.get("noDxDept") : deps.find(isOutDept) || "all";
  const seen = new Map();
  for (const d of docs) {
    if (dep !== "all" && deptOf(d) !== dep) continue;
    for (const s of d.sessions || []) {
      if (hasDx(s.pk) && !dxIsNew(s.pk)) continue;            // already had a diagnosis
      const k = s.pk || nameKey(s.patient);
      if (!k) continue;
      const prev = seen.get(k);                             // every case counts (cancelled / unmarked too), once,
      if (prev && (toMin(prev.start) ?? 9999) <= (toMin(s.start) ?? 9999)) continue;   // at its first session of the day
      seen.set(k, { name: String(s.patient || "").replace(/\s+/g, " ").trim(), doc: d.name, start: s.start, key: d.key, id: s.id, pk: s.pk || "" });
    }
  }
  const list = [...seen.values()].sort((a, b) => (toMin(a.start) ?? 9999) - (toMin(b.start) ?? 9999) || a.doc.localeCompare(b.doc));
  const shown = modal(`🩺 من غير تشخيص — ${arDate(state.day.date)}`, `
    <label class="field">القسم: <select id="ndDep">${["all", ...deps].map(x => `<option value="${esc(x)}" ${x === dep ? "selected" : ""}>${x === "all" ? "كل الأقسام" : esc(x)}</option>`).join("")}</select></label>
    <p style="margin:8px 0"><b id="ndLeft">0</b> اسم من غير تشخيص · <span style="color:var(--good)"><b id="ndDone">0</b> اتكتب تشخيصهم</span> <small class="muted">— دوس على الاسم تضيف تشخيصه</small></p>
    ${list.length ? `<div id="ndList" style="max-height:50vh;overflow:auto">${list.map((x, i) => `<button class="ghost nd" data-nd="${i}" data-pk="${esc(x.pk)}">${esc(x.name)} <span class="mk">✏️</span></button>`).join("")}</div>`
      : "<p>كل حالات القسم ده ليها تشخيص ✓</p>"}`, { ok: list.length ? "📋 انسخ الأسامي" : "تمام", cancel: "قفل" });
  paintNoDx();
  let next = null, pick = null;                        // another department picked / a name tapped
  $("#ndDep").onchange = e => { next = e.target.value; ls.set("noDxDept", next); $("#modal").close(); };
  document.querySelectorAll("#modal [data-nd]").forEach(b => b.onclick = () => { pick = list[+b.dataset.nd]; $("#modal").close(); });
  const d = await shown;
  if (next) return showNoDx(next);
  if (pick) { await openPatient(pick.key, pick.id); return showNoDx(dep); }   // add the diagnosis, then back to the list
  if (!d || !list.length) return;
  const names = list.filter(x => !hasDx(x.pk)).map(x => x.name), txt = names.join("\n");   // only those still without one
  if (!names.length) return toast("كل الأسامي اتكتبلها تشخيص ✓");
  try { await navigator.clipboard.writeText(txt); }
  catch { const t = document.createElement("textarea"); t.value = txt; document.body.append(t); t.select(); document.execCommand("copy"); t.remove(); }
  toast(`اتنسخ ${names.length} اسم ✓`);
}
async function showReview() {
  const items = reviewItems();
  const rows = items.map(({ d, s, why }) => `<div style="border-bottom:1px solid var(--line);padding:6px 0;font-size:13px">
      <b>${esc(d.name)}</b> · ${fmtTime(toMin(s.start))} · ${esc(s.patient)} · ×${s.units || 1}<br>
      <span style="direction:ltr;display:inline-block;color:var(--text-2)">${esc(s.details || "—")}</span><br>
      <span style="color:var(--warn)">${why.map(esc).join(" · ")}</span></div>`).join("");
  await modal(`📝 للمراجعة — ${arDate(state.day.date)}`,
    items.length ? `<div style="max-height:60vh;overflow:auto">${rows}</div>
      <p style="font-size:12px;color:var(--text-3);margin-top:8px">لتغيير عدد جلسات أي حالة: دوس على العلامة اللي عليها في الجدول وأكّد.</p>`
      : "<p>مفيش حاجة محتاجة مراجعة في اليوم ده ✓</p>", { ok: "تمام", cancel: "قفل" });
}

/* ---------------- refresh from the sheet on demand (admin) ---------------- */
function refreshStatus() {
  const r = state.refresh || {};
  if (!r.requestedAt) return "";
  const t = iso => new Date(iso).toLocaleTimeString("ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", hour: "numeric", minute: "2-digit" });
  if (!r.doneAt || r.doneAt < r.requestedAt)
    return `<span class="refresh-st">⏳ التحديث مطلوب من ${t(r.requestedAt)} (${(r.dates || []).map(d => shortDate(d)).join("، ")}) — بيخلص خلال 5–10 دقايق</span>`;
  const res = Object.values(r.result || {}).join(" · ");
  return `<span class="refresh-st" title="${esc(res)}">✓ آخر تحديث من الشيت ${t(r.doneAt)}${/error|no tab/i.test(res) ? " — فيه مشكلة: " + esc(res.slice(0, 80)) : ""}</span>`;
}
async function askRefresh() {
  const t = cairoNow().date, month = t.slice(0, 7);
  const dates = [...new Set([...state.openDays.map(d => d.date), t])].filter(d => d.startsWith(month) && d <= t).sort().reverse();
  const d = await modal("🔄 حدّث من الشيت",
    `<p style="font-size:13px;color:var(--text-2)">الموقع هيقرا الشيت تاني لليوم ده ويدخّل أي تعديل (أسامي، حالات اتضافت أو اتشالت). العلامات والـ Submit بيفضلوا زي ما هم. بياخد من 5 لـ 10 دقايق.</p>
     <label class="field" style="display:block">اليوم:
       <select id="refDay" style="width:100%">${dates.map(x => `<option value="${x}" ${x === (state.viewDate || t) ? "selected" : ""}>${arDate(x, { weekday: "long", day: "numeric", month: "short" })}</option>`).join("")}
       <option value="__all">كل أيام الشهر</option></select></label>`,
    { ok: "حدّث" });
  if (!d) return;
  const v = d.querySelector("#refDay").value;
  const pick = v === "__all" ? dates : [v];
  try { await state.store.requestRefresh(pick); toast("اتطلب التحديث — هيخلص خلال 5–10 دقايق"); }
  catch (e) { console.error(e); toast(saveErr(e)); }
}

/* ---------------- department accounts (statistics only) ---------------- */
const canStats = () => state.admin || !!state.viewer;
// extra tabs a department account may open (read only): its own department's data
const canView = v => state.admin || !!(state.viewer && VIEWERS[state.viewer].views?.includes(v));
// "others" = every department that is not Outpatient / Inpatient / Aqua
const viewerAllows = dep => {
  if (!state.viewer) return true;
  const v = VIEWERS[state.viewer], d = String(dep || "").toLowerCase();
  if (v.depts) return v.depts.includes(d);
  return !Object.values(VIEWERS).some(x => x.depts && x.depts.includes(d));
};
async function manageAccounts() {
  const made = state.settings.viewers || {};
  const rows = Object.entries(VIEWERS).map(([k, v]) => `<div style="border:1px solid var(--line);border-radius:10px;padding:8px 10px;margin:8px 0">
      <b>${v.label}</b> <small style="color:var(--text-3)">${made[k] ? "✓ معمول" : "لسه معمولش"}</small>
      ${made[k] ? `<input type="password" data-old="${k}" placeholder="الباسورد الحالي (فاضي لو ناسيه)" autocomplete="off" style="margin-top:6px">` : ""}
      <input type="password" data-new="${k}" placeholder="${made[k] ? "الباسورد الجديد" : "باسورد للحساب (6 حروف أو أكتر)"}" autocomplete="new-password" style="margin-top:6px"></div>`).join("");
  const d = await modal("👥 حسابات الأقسام",
    `<p style="font-size:13px;color:var(--text-2)">كل حساب بيشوف الإحصائيات والمقارنة ويحمّل الداتا بتاعة قسمه بس، ومش بيعدّل حاجة. Others = باقي الأقسام.</p>
     ${rows}<p style="font-size:12px;color:var(--text-3)">اللي هتسيبه فاضي مش هيتغير. لو حد نسي الباسورد: امسح الحساب من Firebase (Authentication)، وبعدين هنا سيب «الباسورد الحالي» فاضي واكتب باسورد جديد.</p>`,
    { ok: "احفظ" });
  if (!d) return;
  const viewers = { ...made };
  let done = 0;
  for (const [k, v] of Object.entries(VIEWERS)) {
    const pw = d.querySelector(`[data-new="${k}"]`).value;
    if (!pw) continue;
    if (pw.length < 6) { toast(`${v.label}: الباسورد لازم 6 حروف أو أكتر`); continue; }
    try {
      const old = made[k] ? d.querySelector(`[data-old="${k}"]`).value : "";
      // the current password left empty = a forgotten password: the account was removed in Firebase, make it again
      var fresh = !old;
      const uid = old ? await state.store.changePassword(v.email, old, pw) : await state.store.createUser(v.email, pw);
      viewers[k] = { uid, at: new Date().toISOString() };
      done++;
    } catch (e) {
      console.error(e);
      toast(made[k] && !fresh ? `${v.label}: الباسورد الحالي غلط` : `${v.label}: محصلش (${e.code === "auth/email-already-in-use" ? "الحساب موجود في Firebase — امسحه من هناك الأول" : "جرّب تاني"})`);
    }
  }
  if (done) {
    await saveSettings({ viewers, viewerUids: Object.values(viewers).map(x => x.uid),
      // accounts allowed to read the cases register (patients + phones) - checked by firestore.rules
      regUids: Object.entries(viewers).filter(([k]) => VIEWERS[k]?.views?.includes("patients")).map(([, x]) => x.uid) });
    toast("الحسابات اتحفظت ✓");
  }
}

/* ---------------- announcements (admin writes, everyone sees at the top) ---------------- */
function noticesHTML() {
  const list = state.settings.notices || [];
  if (!list.length) return "";
  return `<div class="notices">${list.map(n => `<div class="notice"><span class="ic">📢</span>
    <div class="tx">${esc(n.text).replace(/\n/g, "<br>")}</div>
    ${state.admin ? `<button class="x" data-del-notice="${esc(n.id)}" title="امسح الإعلان">✕</button>` : ""}</div>`).join("")}</div>`;
}
async function manageNotices() {
  const list = state.settings.notices || [];
  const rows = list.map((n, i) => `<label style="display:flex;gap:8px;align-items:flex-start;margin:6px 0;font-size:14px">
      <input type="checkbox" data-del="${i}" style="width:auto;margin-top:4px"> <span>امسح: ${esc(n.text)}</span></label>`).join("");
  const d = await modal("📢 الإعلانات",
    `${rows || '<p style="font-size:13px;color:var(--text-2)">مفيش إعلانات دلوقتي.</p>'}
     <p style="margin-top:10px;font-size:13px">إعلان جديد (بيظهر فوق للدكاترة كلهم):</p>
     <textarea id="noticeText" rows="3" style="width:100%;font:inherit" placeholder="مثلاً: اجتماع القسم الخميس الساعة 2"></textarea>`,
    { ok: "احفظ" });
  if (!d) return;
  const keep = list.filter((n, i) => !d.querySelector(`[data-del="${i}"]`)?.checked);
  const text = d.querySelector("#noticeText").value.trim();
  if (text) keep.push({ id: Date.now().toString(36), text, at: new Date().toISOString() });
  await saveSettings({ notices: keep });
  toast("الإعلانات اتحفظت ✓");
}
async function deleteNotice(id) {
  await saveSettings({ notices: (state.settings.notices || []).filter(n => n.id !== id) });
  toast("الإعلان اتمسح");
}

/* ---------------- reports (admin only) ---------------- */
// "sessions" = a session over 1h15 counts twice; "cases" = every attended patient counts once
// a shift = 6 hours: the doctor's day (first session -> end of the last) rounded to the nearest 6 hours, at least 1
const SHIFT_MIN = 360;
const shiftsOf = r => r.span ? Math.max(1, Math.round(r.span / SHIFT_MIN)) : (r.booked || r.sessions || r.noShow ? 1 : 0);
const METRICS = { sessions: { one: "Session", many: "Sessions" }, cases: { one: "حالة", many: "الحالات" } };
const valOf = r => state.metric === "cases" ? r.cases : r.sessions;
const fmtN = n => Math.round(n).toLocaleString("en-US");
const fmtP = x => (Math.round(x * 1000) / 10).toFixed(1) + "%";
const isoOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const monthStart = iso => iso.slice(0, 8) + "01";
const monthEnd = iso => { const d = new Date(iso.slice(0, 8) + "01T12:00:00"); d.setMonth(d.getMonth() + 1); d.setDate(0); return isoOf(d); };
const PRESETS = [["month", "الشهر ده"], ["last", "الشهر اللي فات"], ["d7", "آخر 7 أيام"], ["d30", "آخر 30 يوم"], ["all", "كل الفترة"], ["custom", "تواريخ معيّنة"]];

function rangeOf(preset, from, to) {
  const t = cairoNow().date;
  if (preset === "month") return { from: monthStart(t), to: t };
  if (preset === "last") { const p = addDays(monthStart(t), -1); return { from: monthStart(p), to: monthEnd(p) }; }
  if (preset === "d7") return { from: addDays(t, -6), to: t };
  if (preset === "d30") return { from: addDays(t, -29), to: t };
  if (preset === "all") { const ds = state.stats.map(s => s.date).sort(); return { from: ds[0] || t, to: ds[ds.length - 1] || t }; }
  return { from: from || monthStart(t), to: to || t };
}
const rangeLabel = r => r.from === r.to ? arDate(r.from) :
  `${arDate(r.from, { day: "numeric", month: "short", year: "numeric" })} ← ${arDate(r.to, { day: "numeric", month: "short", year: "numeric" })}`;

// one row per doctor per closed day
function rowsIn(range) {
  const rows = [];
  for (const s of state.stats) {
    if (s.date < range.from || s.date > range.to) continue;
    for (const d of Object.values(s.doctors || {})) {
      if (state.source !== "sheet" && !d.submitted) continue;   // by doctors: only those who pressed Submit count
      if (!viewerAllows(deptOf(d))) continue;                     // department account: its own department only
      const sh = d.sheet || {};
      rows.push(state.source === "sheet" ? {
        date: s.date, id: idName(d.name), name: d.name, dept: deptOf(d), sub: isOutDept(deptOf(d)) ? subOf(d) : "",
        sessions: sh.sessions || 0, cases: sh.cases || 0, noShow: sh.cancelled || 0,
        noShowSessions: sh.cancelledSessions ?? sh.cancelled ?? 0, noShowWho: sh.cancelledWho || null,
        booked: d.booked || 0, span: d.span || 0, unmarked: 0, treat: sh.treat || {}, purple: sh.purple || 0, yellow: sh.yellow || 0,
      } : {
        date: s.date, id: idName(d.name), name: d.name, dept: deptOf(d), sub: isOutDept(deptOf(d)) ? subOf(d) : "",
        sessions: d.attended || 0, cases: d.cases ?? d.attended ?? 0, noShow: d.noShow || 0,
        noShowSessions: d.noShowSessions ?? d.noShow ?? 0, noShowWho: d.noShowWho || null,
        booked: d.booked || 0, span: d.span || 0, unmarked: d.unmarked || 0, treat: d.treat || {}, purple: sh.purple || 0, yellow: sh.yellow || 0,
      });
    }
  }
  return rows;
}
function agg(rows) {
  const a = { sessions: 0, cases: 0, noShow: 0, booked: 0, unmarked: 0, purple: 0, yellow: 0, yellowOut: 0, shifts: 0, noShowSessions: 0, treat: {}, ids: new Set(), days: new Set(), who: new Set() };
  for (const r of rows) {
    a.sessions += r.sessions; a.cases += r.cases; a.noShow += r.noShow; a.booked += r.booked; a.unmarked += r.unmarked;
    a.purple += r.purple || 0; a.yellow += r.yellow || 0;
    if (isOutDept(r.dept)) a.yellowOut += r.yellow || 0;      // inpatient patients seen by Outpatient doctors
    a.ids.add(r.id); a.days.add(r.date); a.shifts += shiftsOf(r);
    a.noShowSessions += r.noShowSessions || 0;
    // one patient a day (with one doctor or several); older days without names: each cancel = one patient
    if (r.noShowWho) r.noShowWho.forEach(k => a.who.add(r.date + "|" + k)); else for (let i = 0; i < r.noShow; i++) a.who.add(r.date + "|" + r.id + "#" + i);
    for (const [t, n] of Object.entries(r.treat)) a.treat[t] = (a.treat[t] || 0) + n;
  }
  a.rate = a.cases + a.noShow ? a.noShow / (a.cases + a.noShow) : 0;
  a.treatTotal = Object.values(a.treat).reduce((x, y) => x + y, 0);
  a.treatTypes = Object.keys(a.treat).length;
  a.topTreat = Object.entries(a.treat).sort((x, y) => y[1] - x[1])[0]?.[0] || "—";
  a.doctors = a.ids.size; a.nDays = a.days.size; a.noShowPeople = a.who.size;
  a.perDay = a.nDays ? valOf(a) / a.nDays : 0;
  return a;
}
// the cancel cell: patients, then the count we compare with the sheet, then the sessions lost
const cancelCell = a => `<b>${fmtN(a.noShowPeople)}</b> مريض<br><small>${fmtN(a.noShow)} كنسل · ${fmtN(a.noShowSessions)} جلسة</small>`;
function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
}
const deptCell = n => `<span class="dept-name">${deptColor(n) ? `<span class="dot" style="background:${deptColor(n)}"></span>` : ""}${esc(n)}</span>`;
const delta = (a, b) => {
  if (!b) return a ? `<span class="up">جديد</span>` : "—";
  const p = (a - b) / b;
  const cls = Math.abs(p) < 0.005 ? "flat" : p > 0 ? "up" : "down";
  return `<span class="${cls}">${p > 0 ? "▲" : p < 0 ? "▼" : "•"} ${fmtP(Math.abs(p))}</span>`;
};
const deltaBad = (a, b) => delta(a, b).replace('class="up"', 'class="tmp"').replace('class="down"', 'class="up"').replace('class="tmp"', 'class="down"');

function periodPicker(prefix, sel) {
  const r = rangeOf(sel.preset, sel.from, sel.to);
  return `<div class="period">
    <div class="chips">${PRESETS.map(([k, l]) => `<button class="chip ${sel.preset === k ? "active" : ""}" data-${prefix}p="${k}">${l}</button>`).join("")}</div>
    <label class="field">من <input type="date" data-${prefix}from value="${r.from}"></label>
    <label class="field">لحد <input type="date" data-${prefix}to value="${r.to}"></label>
  </div>`;
}
function bindPeriod(el, prefix, sel, rerender) {
  el.querySelectorAll(`[data-${prefix}p]`).forEach(b => b.onclick = () => { sel.preset = b.getAttribute(`data-${prefix}p`); rerender(); });
  const f = el.querySelector(`[data-${prefix}from]`), t = el.querySelector(`[data-${prefix}to]`);
  const onDate = () => { sel.preset = "custom"; sel.from = f.value; sel.to = t.value; if (sel.from > sel.to) [sel.from, sel.to] = [sel.to, sel.from]; rerender(); };
  if (f) f.onchange = onDate;
  if (t) t.onchange = onDate;
}
const SUB_LABEL = { Neuro: "Neuro", Ortho: "Ortho" };
function deptSelectBar() {
  const opts = new Map();
  for (const st of state.stats) for (const d of Object.values(st.doctors || {})) {
    const dep = deptOf(d);
    if (!viewerAllows(dep)) continue;
    opts.set(dep, dep);
    const sb = subOf(d);
    if (sb && isOutDept(dep)) opts.set(dep + "::" + sb, `${dep} · ${SUB_LABEL[sb] || sb}`);
  }
  const keys = [...opts.keys()].sort();
  if (state.rep.dept !== "all" && !opts.has(state.rep.dept)) state.rep.dept = "all";
  return `<label class="field">القسم <select data-dept-filter>
    <option value="all">كل الأقسام</option>${keys.map(k => `<option value="${esc(k)}" ${state.rep.dept === k ? "selected" : ""}>${esc(opts.get(k))}</option>`).join("")}
  </select></label>`;
}
// department rows, each followed by its Neuro / Ortho rows when it has them
function deptRowsWithSubs(rows) {
  const out = [];
  for (const [k, v] of groupBy(rows, r => r.dept)) {
    out.push({ k, label: k, a: agg(v), rows: v, isSub: false });
    const subs = [...groupBy(v.filter(r => r.sub), r => r.sub)].sort((x, y) => x[0].localeCompare(y[0]));
    if (subs.length) out[out.length - 1].subs = subs.map(([sb, sv]) => ({ k: k + "::" + sb, label: SUB_LABEL[sb] || sb, a: agg(sv), rows: sv, isSub: true }));
  }
  out.sort((x, y) => valOf(y.a) - valOf(x.a));
  return out.flatMap(d => [d, ...(d.subs || [])]);
}
const subCell = (dept, sub) => deptCell(dept) + (sub ? ` <span class="subtag">${esc(SUB_LABEL[sub] || sub)}</span>` : "");
const SOURCES = { doctors: "حسب الدكاترة", sheet: "حسب الجدول" };
const sourceNote = () => state.source === "sheet"
  ? "الأرقام من ألوان شيت السكرتارية: الأحمر = كنسل، وأي لون تاني = حضر."
  : "الأرقام من علامات الدكاترة اللي عملوا Submit بس: الأخضر = حضر، الأحمر = كنسل، والأبيض مش متحسوب. اللي معملش Submit مش داخل في الأرقام.";
function metricChips() {
  return `<div class="chips source">${Object.entries(SOURCES).map(([k, l]) =>
      `<button class="chip ${state.source === k ? "active" : ""}" data-source="${k}">${l}</button>`).join("")}</div>
    <div class="chips">${Object.entries(METRICS).map(([k, m]) =>
      `<button class="chip ${state.metric === k ? "active" : ""}" data-metric="${k}">${m.many}</button>`).join("")}</div>`;
}
function bindCommon(el, rerender) {
  el.querySelectorAll("[data-metric]").forEach(b => b.onclick = () => { state.metric = b.dataset.metric; ls.set("metric", state.metric); rerender(); });
  el.querySelectorAll("[data-source]").forEach(b => b.onclick = () => { state.source = b.dataset.source; ls.set("source", state.source); rerender(); });
  const ds = el.querySelector("[data-dept-filter]");
  if (ds) ds.onchange = () => { state.rep.dept = ds.value; rerender(); };
}
const inDept = r => {
  if (state.rep.dept === "all") return true;
  const [dep, sub] = state.rep.dept.split("::");
  return r.dept === dep && (!sub || r.sub === sub);
};
const adminOnly = el => { el.innerHTML = `<div class="empty"><div class="big">🔒</div><h2>الصفحة دي للأدمن بس</h2></div>`; };
const noData = msg => `<div class="empty"><div class="big">📊</div><h2>${msg}</h2><p>الأرقام بتيجي من الأيام المقفولة (بعد ما الدكاترة يعملوا Submit أو اليوم يتقفل الساعة 12 بالليل).</p></div>`;

/* ---------------- STATS ---------------- */
function renderStats() {
  const el = $("#view-stats");
  if (!canStats()) return adminOnly(el);
  const M = METRICS[state.metric];
  const range = rangeOf(state.rep.preset, state.rep.from, state.rep.to);
  const all = rowsIn(range);
  const rows = all.filter(inDept);
  const A = agg(rows);
  const head = `<div class="toolbar"><div class="day-title"><h2>الإحصائيات</h2><div class="sub">${rangeLabel(range)}${state.rep.dept !== "all" ? " · " + esc(state.rep.dept.replace("::", " · ")) : ""} · <b>${SOURCES[state.source]}</b></div></div>
      <div class="spacer"></div><button class="ghost" id="csvBtn">⬇ Excel</button>${state.admin ? '<button class="danger" id="delBtn">🗑 مسح داتا</button>' : ""}</div>
    <div class="card filters">${periodPicker("s", state.rep)}<div class="filter-row">${deptSelectBar()}${metricChips()}</div><p class="hint">${sourceNote()}</p></div>`;
  if (!rows.length) {
    el.innerHTML = head + noData("مفيش أرقام في الفترة دي");
    bindPeriod(el, "s", state.rep, renderStats); bindCommon(el, renderStats);
    if ($("#delBtn")) $("#delBtn").onclick = deleteData;
    return;
  }

  // departments (all of them, so the selected one can be compared with the rest)
  const byDept = [...groupBy(all, r => r.dept)].map(([k, v]) => ({ k, a: agg(v) })).sort((x, y) => valOf(y.a) - valOf(x.a));
  const deptTable = deptRowsWithSubs(all);
  const allA = agg(all);
  // doctors
  const docs = [...groupBy(rows, r => r.id)].map(([id, v]) => ({ id, name: v[v.length - 1].name, dept: v[v.length - 1].dept, sub: v[v.length - 1].sub, a: agg(v) }));
  const sortKey = { purple: d => d.a.purple, yellow: d => d.a.yellow, name: d => d.name.toLowerCase(), dept: d => d.dept, days: d => d.a.nDays, sessions: d => d.a.sessions, cases: d => d.a.cases, shifts: d => d.a.shifts,
    noShow: d => d.a.noShow, rate: d => d.a.rate, treat: d => d.a.treatTotal, perDay: d => d.a.perDay }[state.rep.sort] || (d => d.a.sessions);
  docs.sort((x, y) => { const a = sortKey(x), b = sortKey(y); return (a > b ? 1 : a < b ? -1 : 0) * state.rep.dir; });
  // treatments by department
  const treatNames = Object.entries(A.treat).sort((x, y) => y[1] - x[1]).map(x => x[0]);
  const tDepts = state.rep.dept === "all" ? byDept.map(d => d.k) : [state.rep.dept.split("::")[0]];
  // one department picked (maybe a sub-section like Outpatient · Neuro): its column is the picked rows only
  const tAgg = k => state.rep.dept === "all" ? (byDept.find(x => x.k === k)?.a || { treat: {}, treatTotal: 0 }) : A;
  // day by day
  const dates = [...A.days].sort();

  const th = (key, label) => `<th class="sortable ${state.rep.sort === key ? "sorted" : ""}" data-sort="${key}">${label}${state.rep.sort === key ? (state.rep.dir < 0 ? " ▾" : " ▴") : ""}</th>`;
  el.innerHTML = head + `
    <div class="kpis">
      <div class="card kpi"><div class="k">Sessions</div><div class="v">${fmtN(A.sessions)}</div><div class="s">${fmtN(A.sessions / Math.max(1, A.nDays))} في اليوم · ${A.nDays} يوم</div></div>
      <div class="card kpi"><div class="k">الحالات (المرضى اللي حضروا)</div><div class="v">${fmtN(A.cases)}</div><div class="s">${fmtN(A.sessions - A.cases)} جلسة زيادة (ex/balance/pb/wb/gait أو mt2)</div></div>
      <div class="card kpi bad"><div class="k">${state.source === "sheet" ? "كنسل (أحمر في الجدول)" : "محضرش (كنسل)"}</div><div class="v">${fmtN(A.noShowPeople)} <small style="font-size:14px">مريض</small></div>
        <div class="s"><b>${fmtN(A.noShow)}</b> ${state.source === "sheet" ? "كنسل" : "محضرش"} (اللي بنقارن بيه) · ${fmtP(A.rate)}<br><b>${fmtN(A.noShowSessions)}</b> جلسة اتلغت</div></div>
      <div class="card kpi"><div class="k">Service</div><div class="v">${fmtN(A.treatTotal)}</div><div class="s">${A.treatTypes} نوع · أكتر واحد ${esc(A.topTreat)}</div></div>
      <div class="card kpi purple"><div class="k">جلسات بنفسجي (في الجدول)</div><div class="v">${fmtN(A.purple)}</div><div class="s">${fmtP(A.purple / Math.max(1, A.sessions))} من الجلسات</div></div>
      <div class="card kpi yellow"><div class="k">Inpatient (أصفر + أزرق) جوه Outpatient</div><div class="v">${fmtN(A.yellowOut)}</div><div class="s">جلسات مرضى Inpatient مع دكاترة Outpatient · الأصفر كله ${fmtN(A.yellow)}</div></div>
      <div class="card kpi"><div class="k">عدد الشيفتات</div><div class="v">${fmtN(A.shifts)}</div><div class="s">الشيفت = 6 ساعات · ${(Math.round(valOf(A) / Math.max(1, A.shifts) * 10) / 10).toFixed(1)} ${M.one} للشيفت · ${A.doctors} دكتور</div></div>
    </div>

    ${diffBlock(range)}

    <section class="card block">
      <h3>الأقسام</h3><p class="hint">دوس على قسم عشان تشوف دكاترته وعلاجاته بس.</p>
      <div class="table-wrap"><table class="stats rep">
        <thead><tr><th class="nm">القسم</th><th>الشيفتات</th><th>Sessions</th><th>الحالات</th><th>محضرش</th><th>نسبة الكنسل</th><th>بنفسجي</th><th>Inpatient (أصفر + أزرق)</th><th>Service</th><th>أنواع الـ Service</th><th>أكتر Service</th><th>${M.many} / يوم</th></tr></thead>
        <tbody>${deptTable.map(({ k, label, a, isSub }) => `<tr class="click ${isSub ? "subrow" : ""} ${state.rep.dept === k ? "picked" : ""}" data-pick-dept="${esc(k)}">
          <td class="nm">${isSub ? `<span class="subtag">${esc(label)}</span>` : deptCell(k)}</td><td>${fmtN(a.shifts)}</td><td><b>${fmtN(a.sessions)}</b></td><td>${fmtN(a.cases)}</td><td class="ns">${cancelCell(a)}</td>
          <td>${fmtP(a.rate)}</td><td>${fmtN(a.purple)}</td><td>${fmtN(a.yellow)}</td><td>${fmtN(a.treatTotal)}</td><td>${a.treatTypes}</td><td>${esc(a.topTreat)}</td><td>${fmtN(a.perDay)}</td></tr>`).join("")}</tbody>
        <tfoot><tr><td class="nm">كل الأقسام</td><td>${fmtN(allA.shifts)}</td><td>${fmtN(allA.sessions)}</td><td>${fmtN(allA.cases)}</td><td class="ns">${cancelCell(allA)}</td>
          <td>${fmtP(allA.rate)}</td><td>${fmtN(allA.purple)}</td><td>${fmtN(allA.yellow)}</td><td>${fmtN(allA.treatTotal)}</td><td>${allA.treatTypes}</td><td>${esc(allA.topTreat)}</td><td>${fmtN(allA.perDay)}</td></tr></tfoot>
      </table></div>
    </section>

    <section class="card block">
      <h3>الدكاترة</h3><p class="hint">دوس على عنوان أي عمود عشان ترتّب بيه، ودوس على اسم الدكتور عشان تشوف تفاصيله.</p>
      <div class="table-wrap"><table class="stats rep">
        <thead><tr>${th("name", "الدكتور")}${th("dept", "القسم")}${th("days", "أيام")}${th("shifts", "شيفتات")}${th("sessions", "Sessions")}${th("cases", "الحالات")}${th("noShow", "محضرش")}${th("rate", "نسبة الكنسل")}${th("purple", "بنفسجي")}${th("yellow", "أصفر")}${th("treat", "Service")}${th("perDay", M.many + " / يوم")}</tr></thead>
        <tbody>${docs.map(d => `<tr><td class="nm"><button class="link" data-doc="${esc(d.id)}">${esc(d.name)}</button></td><td>${subCell(d.dept, d.sub)}</td>
          <td>${d.a.nDays}</td><td>${fmtN(d.a.shifts)}</td><td><b>${fmtN(d.a.sessions)}</b></td><td>${fmtN(d.a.cases)}</td><td class="ns">${cancelCell(d.a)}</td>
          <td class="${d.a.rate > A.rate ? "hi" : ""}">${fmtP(d.a.rate)}</td><td>${fmtN(d.a.purple)}</td><td>${fmtN(d.a.yellow)}</td><td>${fmtN(d.a.treatTotal)}</td><td>${(Math.round(d.a.perDay * 10) / 10).toFixed(1)}</td></tr>`).join("")}</tbody>
      </table></div>
    </section>

    <section class="card block">
      <h3>أنواع الـ Service</h3><p class="hint">عدد مرات كل Service (mt*2 بيتحسب مرتين) — ${state.source === "sheet" ? "من الشيت: كل الحالات ما عدا الأحمر" : "من الدكاترة: الحالات اللي عليها ✓ عند الدكاترة اللي عملوا Submit بس"}.</p>
      <div class="table-wrap"><table class="stats rep">
        <thead><tr><th class="nm">Service</th>${tDepts.map(k => `<th>${deptCell(k)}${state.rep.dept.includes("::") ? " · " + esc(state.rep.dept.split("::")[1]) : ""}</th>`).join("")}${tDepts.length > 1 ? "<th>الإجمالي</th>" : ""}<th>من كل الـ Service</th></tr></thead>
        <tbody>${treatNames.map(t => { const tot = A.treat[t]; return `<tr><td class="nm">${esc(t)}</td>
          ${tDepts.map(k => { const v = tAgg(k).treat[t] || 0; return `<td class="${v ? "" : "zero"}">${v ? fmtN(v) : "·"}</td>`; }).join("")}
          ${tDepts.length > 1 ? `<td class="tot">${fmtN(tot)}</td>` : ""}<td><span class="bar-cell"><i style="width:${Math.round(tot / A.treatTotal * 100)}%"></i>${fmtP(tot / A.treatTotal)}</span></td></tr>`; }).join("")}</tbody>
        <tfoot><tr><td class="nm">المجموع (${treatNames.length} نوع)</td>${tDepts.map(k => `<td>${fmtN(tAgg(k).treatTotal || 0)}</td>`).join("")}${tDepts.length > 1 ? `<td class="tot">${fmtN(A.treatTotal)}</td>` : ""}<td>100%</td></tr></tfoot>
      </table></div>
    </section>

    <details class="card block">
      <summary><h3>يوم بيوم لكل دكتور</h3></summary>
      <div class="table-wrap"><table class="stats">
        <thead><tr><th class="nm">الدكتور</th>${dates.map(d => `<th class="day" title="${arDate(d)}">${shortDate(d)}</th>`).join("")}<th>الإجمالي</th></tr></thead>
        <tbody>${docs.map(d => { const per = {}; rows.filter(r => r.id === d.id).forEach(r => per[r.date] = (per[r.date] || 0) + valOf(r));
          return `<tr><td class="nm">${esc(d.name)}</td>${dates.map(dt => per[dt] == null ? `<td class="zero">·</td>` : `<td>${per[dt]}</td>`).join("")}<td class="tot">${fmtN(valOf(d.a))}</td></tr>`; }).join("")}</tbody>
      </table></div>
    </details>`;

  bindPeriod(el, "s", state.rep, renderStats);
  bindCommon(el, renderStats);
  if ($("#delBtn")) $("#delBtn").onclick = deleteData;
  el.querySelectorAll("[data-pick-dept]").forEach(tr => tr.onclick = () => {
    state.rep.dept = state.rep.dept === tr.dataset.pickDept ? "all" : tr.dataset.pickDept; renderStats();
  });
  el.querySelectorAll("[data-sort]").forEach(h => h.onclick = () => {
    if (state.rep.sort === h.dataset.sort) state.rep.dir *= -1; else { state.rep.sort = h.dataset.sort; state.rep.dir = h.dataset.sort === "name" || h.dataset.sort === "dept" ? 1 : -1; }
    renderStats();
  });
  el.querySelectorAll("[data-doc]").forEach(b => b.onclick = () => doctorDetail(b.dataset.doc, range, rows));
  el.querySelectorAll("[data-diff]").forEach(tr => tr.onclick = () => diffDetail(tr.dataset.diff));
  $("#csvBtn").onclick = () => downloadCsv(`doctors-${range.from}-${range.to}.csv`,
    [["Doctor", "Department", "Days", "Shifts", "Sessions", "Cases", "Cancelled patients", "No-show", "Cancelled sessions", "Cancel rate", "Purple sessions", "Yellow (inpatient) sessions", "Service", ...treatNames],
     ...docs.map(d => [d.name, d.dept, d.a.nDays, d.a.shifts, d.a.sessions, d.a.cases, d.a.noShowPeople, d.a.noShow, d.a.noShowSessions, fmtP(d.a.rate), d.a.purple, d.a.yellow, d.a.treatTotal, ...treatNames.map(t => d.a.treat[t] || 0)])]);
}

/* ---- the doctors' marks against the sheet colours, day by day ---- */
function diffDays(range) {
  const out = [];
  for (const s of state.stats) {
    if (s.date < range.from || s.date > range.to) continue;
    const x = { date: s.date, shP: 0, drP: 0, shS: 0, shC: 0, drS: 0, drX: 0, noSub: 0, blank: 0 };
    for (const d of Object.values(s.doctors || {})) {
      const dept = deptOf(d);
      if (!viewerAllows(dept) || !inDept({ dept, sub: isOutDept(dept) ? subOf(d) : "" })) continue;
      const sh = d.sheet || {};
      x.shP += sh.cases || 0; x.shS += sh.sessions || 0; x.shC += sh.cancelled || 0;
      if (d.submitted) { x.drP += d.cases ?? d.attended ?? 0; x.drS += d.attended || 0; x.drX += d.noShow || 0; x.blank += d.unmarked || 0; }
      else if (d.booked) x.noSub++;
    }
    if (x.shS + x.shC + x.drS + x.drX) out.push(x);
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}
const signed = n => n > 0 ? "+" + fmtN(n) : n < 0 ? "−" + fmtN(-n) : "0";
function diffBlock(range) {
  const days = diffDays(range);
  if (!days.length) return "";
  return `<section class="card block">
    <h3>الفرق بين الدكاترة والجدول</h3>
    <p class="hint">«الجدول» = ألوان جدول السكرتارية (الأحمر = كنسل). «الدكاترة» = علامات الدكاترة اللي عملوا Submit. دوس على أي يوم عشان تشوف الاختلاف بالأسامي.${state.rep.dept !== "all" ? " · " + esc(state.rep.dept.replace("::", " · ")) + " بس" : ""}</p>
    <div class="table-wrap"><table class="stats rep">
      <thead><tr><th class="nm">اليوم</th><th>الجدول: مرضى حضروا / كنسل</th><th>الدكاترة: مرضى حضروا / محضرش</th><th>الفرق</th><th>معملوش Submit</th><th>من غير علامة</th><th></th></tr></thead>
      <tbody>${days.map(x => { const same = x.shP === x.drP && x.shS === x.drS && x.shC === x.drX && !x.noSub && !x.blank;
        return `<tr class="click" data-diff="${x.date}"><td class="nm">${arDate(x.date, { weekday: "short", day: "numeric", month: "short" })}</td>
          <td><b>${fmtN(x.shP)}</b> / ${fmtN(x.shC)}<br><small class="muted">${fmtN(x.shS)} Sessions</small></td><td><b>${fmtN(x.drP)}</b> / ${fmtN(x.drX)}<br><small class="muted">${fmtN(x.drS)} Sessions</small></td>
          <td>${same ? `<span class="up">✓ متطابق</span>` : `مرضى ${signed(x.drP - x.shP)} · كنسل ${signed(x.drX - x.shC)}<br><small class="muted">Sessions ${signed(x.drS - x.shS)}</small>`}</td>
          <td class="${x.noSub ? "ns" : ""}">${x.noSub ? x.noSub + " دكتور" : "—"}</td><td class="${x.blank ? "ns" : ""}">${x.blank || "—"}</td>
          <td><button class="ghost sm">التفاصيل</button></td></tr>`; }).join("")}</tbody>
    </table></div></section>`;
}
const dayOnce = date => new Promise(res => {
  let un = null, done = false;
  un = state.store.onDay(date, d => { if (done) return; done = true; res(d); setTimeout(() => un && un(), 0); });
});
// the cell's colour when it isn't green ("" = green, or yellow: inpatient, not a difference)
const COLOR_AR = { red: "أحمر", purple: "بنفسجي", orange: "برتقالي", pink: "بمبي", white: "أبيض", blue: "أزرق", gray: "رمادي", other: "لون تاني" };
const offGreen = s => { const c = s.sheet || s.color || ""; return c === "yellow" ? "" : c; };
async function diffDetail(date) {
  toast("بيحمّل اليوم…");
  const day = await dayOnce(date);
  if (!day) return toast("اليوم ده مش موجود");
  const L = { nosub: [], notGreen: [], xNotRed: [], blank: [] }, T = { shP: 0, shS: 0, shC: 0, drP: 0, drS: 0, drX: 0 };   // P = patients (one booking = one), S = sessions
  const U = s => s.units || 1;
  for (const d of doctorsOf(day)) {
    const dept = deptOf(d);
    if (!viewerAllows(dept) || !inDept({ dept, sub: isOutDept(dept) ? subOf(d) : "" })) continue;
    const ss = d.sessions || [];
    for (const s of ss) { if (s.sheet === "red") T.shC++; else { T.shP++; T.shS += U(s); } }
    if (!d.submitted) {
      if (ss.length) L.nosub.push({ d, n: ss.filter(s => s.sheet !== "red").length, red: ss.filter(s => s.sheet === "red").length });
      continue;
    }
    for (const s of ss) {
      const red = s.sheet === "red", m = s.status || 0;
      if (m === 1) { T.drP++; T.drS += U(s); } if (m === 2) T.drX++;
      if (m === 1 && offGreen(s)) L.notGreen.push({ d, s, color: offGreen(s) });
      else if (!red && m === 2) L.xNotRed.push({ d, s });
      else if (!m) L.blank.push({ d, s, red });
    }
  }
  for (const l of [L.notGreen, L.xNotRed, L.blank]) l.sort((a, b) => toMin(a.s.start) - toMin(b.s.start));     // first of the day first
  const rows = (list, extra) => `<table class="mini"><thead><tr><th>الدكتور</th><th>الساعة</th><th>المريض</th><th></th>${extra ? "<th>في الجدول</th>" : ""}</tr></thead><tbody>
    ${list.map(({ d, s, red, color }) => `<tr><td>${esc(d.name)}</td><td><span dir="ltr">${esc(s.start)}</span></td><td>${esc(s.patient)}${partTag(s)}</td><td>${U(s) > 1 ? "x" + U(s) : ""}</td>${extra ? `<td>${color ? `<span class="shc ${color}">${COLOR_AR[color] || COLOR_AR.other}</span>` : red ? "أحمر (كنسل)" : "جه"}</td>` : ""}</tr>`).join("")}</tbody></table>`;
  const sec = (title, hint, list, html) => `<h4>${title} <small class="muted">(${list.length})</small></h4><p class="hint">${hint}</p>${list.length ? html : `<p class="muted">مفيش</p>`}`;
  modal(`الفرق بين الدكاترة والجدول · ${arDate(date, { weekday: "long", day: "numeric", month: "long" })}`, `
    ${sec("الدكتور محضّر الحالة وفي الجدول مش لونها أخضر", "أي لون غير الأخضر (الأصفر مش محسوب هنا).", L.notGreen, rows(L.notGreen, true))}
    <details class="more"><summary>More</summary>
    <table class="mini"><thead><tr><th></th><th>حضر (مريض)</th><th>كنسل (مريض)</th><th>Session done</th></tr></thead><tbody>
      <tr><td>الجدول</td><td><b>${fmtN(T.shP)}</b></td><td><b>${fmtN(T.shC)}</b></td><td class="muted">${fmtN(T.shS)}</td></tr>
      <tr><td>الدكاترة</td><td><b>${fmtN(T.drP)}</b></td><td><b>${fmtN(T.drX)}</b></td><td class="muted">${fmtN(T.drS)}</td></tr></tbody></table>
    ${sec("❌ الأدمن محضّر الحالة والدكتور كنسل الحالة ✗", "الدكتور بيقول محضرش والجدول بيقول جه.", L.xNotRed, rows(L.xNotRed))}
    ${sec("⚪ من غير علامة (عند دكاترة عملوا Submit)", "الجدول بيحسبها على حسب اللون، والدكاترة مش بيحسبوها لا جت ولا كنسل.", L.blank, rows(L.blank, true))}
    ${sec("⏳ معملوش Submit", "مرضاهم بيتحسبوا في الجدول بس، ومش داخلة في حساب الدكاترة خالص.", L.nosub,
      `<table class="mini"><thead><tr><th>الدكتور</th><th>حضر في الجدول</th><th>كنسل في الجدول</th></tr></thead><tbody>${L.nosub.map(x => `<tr><td>${esc(x.d.name)}</td><td>${fmtN(x.n)}</td><td>${x.red}</td></tr>`).join("")}</tbody></table>`)}
    </details>
  `, { ok: "تمام", cancel: "" });
}

function doctorDetail(id, range, rows) {
  const mine = rows.filter(r => r.id === id);
  if (!mine.length) return;
  const a = agg(mine), dept = mine[mine.length - 1].dept;
  const peers = [...groupBy(rows.filter(r => r.dept === dept), r => r.id)].map(([, v]) => agg(v));
  const avg = k => peers.reduce((x, p) => x + p[k], 0) / Math.max(1, peers.length);
  const days = [...groupBy(mine, r => r.date)].sort((x, y) => x[0].localeCompare(y[0]));
  const treat = Object.entries(a.treat).sort((x, y) => y[1] - x[1]);
  modal(`${mine[mine.length - 1].name} · ${dept}`, `
    <p class="hint">${rangeLabel(range)}</p>
    <table class="mini"><thead><tr><th></th><th>الدكتور</th><th>متوسط دكاترة القسم</th></tr></thead><tbody>
      <tr><td>المرضى اللي حضروا</td><td><b>${fmtN(a.cases)}</b></td><td>${fmtN(avg("cases"))}</td></tr>
      <tr><td>Sessions</td><td><b>${fmtN(a.sessions)}</b></td><td>${fmtN(avg("sessions"))}</td></tr>
      <tr><td>كنسل: مرضى</td><td><b>${fmtN(a.noShowPeople)}</b></td><td>${fmtN(avg("noShowPeople"))}</td></tr>
      <tr><td>كنسل (اللي بنقارن بيه)</td><td><b>${fmtN(a.noShow)}</b> (${fmtP(a.rate)})</td><td>${fmtN(avg("noShow"))}</td></tr>
      <tr><td>جلسات اتلغت</td><td><b>${fmtN(a.noShowSessions)}</b></td><td>${fmtN(avg("noShowSessions"))}</td></tr>
      <tr><td>Service</td><td><b>${fmtN(a.treatTotal)}</b></td><td>${fmtN(avg("treatTotal"))}</td></tr>
      <tr><td>أيام الشغل</td><td><b>${a.nDays}</b></td><td>${fmtN(avg("nDays"))}</td></tr>
      <tr><td>الشيفتات</td><td><b>${a.shifts}</b></td><td>${fmtN(avg("shifts"))}</td></tr>
    </tbody></table>
    <h4>Service</h4>
    <div class="treat-chips">${treat.map(([t, n]) => `<span>${esc(t)} <b>${n}</b></span>`).join("") || "—"}</div>
    <h4>يوم بيوم</h4>
    <table class="mini"><thead><tr><th>اليوم</th><th>شيفتات</th><th>مرضى</th><th>Sessions</th><th>محضرش</th></tr></thead><tbody>
      ${days.map(([d, v]) => { const x = agg(v); return `<tr><td>${arDate(d, { weekday: "short", day: "numeric", month: "short" })}</td><td>${x.shifts}</td><td><b>${x.cases}</b></td><td>${x.sessions}</td><td class="ns">${x.noShow || ""}</td></tr>`; }).join("")}
    </tbody></table>`, { ok: "تمام", cancel: "" });
}

function downloadCsv(name, lines) {
  const csv = "﻿" + lines.map(l => l.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = name; a.click();
}

async function deleteData() {
  const all = [...new Set([...state.stats.map(s => s.date), ...state.openDays.map(d => d.date)])].sort();
  if (!all.length) { toast("مفيش داتا"); return; }
  const opt = d => `<option value="${d}">${arDate(d, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</option>`;
  const d = await modal("مسح داتا",
    `اختار الأيام اللي هتتمسح (الجدول + الأرقام بتوعها). <b>المسح مش بيرجع.</b>
     <div style="display:grid;gap:8px;margin-top:10px">
       <label class="field">من: <select id="delFrom" style="flex:1">${all.map(opt).join("")}</select></label>
       <label class="field">لحد: <select id="delTo" style="flex:1">${all.map(opt).join("")}</select></label>
     </div>`, { ok: "كمّل", danger: true });
  if (!d) return;
  let from = d.querySelector("#delFrom").value, to = d.querySelector("#delTo").value;
  if (from > to) [from, to] = [to, from];
  const dates = all.filter(x => x >= from && x <= to);
  const sure = await modal("متأكد؟",
    `هيتمسح <b>${dates.length}</b> يوم: من ${arDate(from)} لحد ${arDate(to)}.<br>اكتب <b>مسح</b> للتأكيد:<input id="confirmTxt">`,
    { ok: "امسح", danger: true });
  if (!sure || sure.querySelector("#confirmTxt").value.trim() !== "مسح") { toast("متمسحش حاجة"); return; }
  try { await state.store.deleteDays(dates); toast(`اتمسح ${dates.length} يوم ✓`); }
  catch (e) { console.error(e); toast("المسح فشل — جرّب تاني"); }
}

/* ---------------- COMPARE + CHARTS ---------------- */
function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }
const WEEK = ["السبت", "الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة"];
const weekdayOf = iso => WEEK[(new Date(iso + "T12:00:00").getDay() + 1) % 7];

function renderAnalysis() {
  state.charts.forEach(c => c.destroy()); state.charts = [];
  const el = $("#view-analysis");
  if (!canStats() || (state.viewer && VIEWERS[state.viewer].noCompare)) return adminOnly(el);
  const M = METRICS[state.metric];
  const rA = rangeOf(state.cmpA.preset, state.cmpA.from, state.cmpA.to);
  const rB = rangeOf(state.cmpB.preset, state.cmpB.from, state.cmpB.to);
  const rowsA = rowsIn(rA).filter(inDept), rowsB = rowsIn(rB).filter(inDept);
  const A = agg(rowsA), B = agg(rowsB);
  const perDay = (a, k) => a.nDays ? a[k] / a.nDays : 0;

  const metricsRows = [
    ["Sessions", A.sessions, B.sessions, false], ["الحالات", A.cases, B.cases, false], ["محضرش (كنسل)", A.noShow, B.noShow, true],
    ["Service", A.treatTotal, B.treatTotal, false], ["الشيفتات", A.shifts, B.shifts, false], ["أيام الشغل", A.nDays, B.nDays, false],
  ];
  const keyOf = r => [r.dept, r.sub ? r.dept + "::" + r.sub : null];
  const deptsA = new Map(), deptsB = new Map();
  for (const [m, rows] of [[deptsA, rowsA], [deptsB, rowsB]])
    for (const r of rows) for (const k of keyOf(r)) if (k) { if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  const deptNames = [...new Set([...deptsA.keys(), ...deptsB.keys()])];
  const dAll = deptNames.map(k => ({ k, a: agg(deptsA.get(k) || []), b: agg(deptsB.get(k) || []) }));
  const dRows = dAll.filter(d => !d.k.includes("::")).sort((x, y) => valOf(y.a) - valOf(x.a))
    .flatMap(d => [d, ...dAll.filter(x => x.k.startsWith(d.k + "::")).sort((x, y) => x.k.localeCompare(y.k))]);
  const docsA = groupBy(rowsA, r => r.id), docsB = groupBy(rowsB, r => r.id);
  const docIds = [...new Set([...docsA.keys(), ...docsB.keys()])];
  const docRows = docIds.map(id => {
    const va = docsA.get(id) || [], vb = docsB.get(id) || [];
    const last = (va[va.length - 1] || vb[vb.length - 1]);
    return { id, name: last.name, dept: last.dept, sub: last.sub, a: agg(va), b: agg(vb) };
  }).sort((x, y) => (valOf(y.a) - valOf(y.b)) - (valOf(x.a) - valOf(x.b)));

  el.innerHTML = `<div class="toolbar"><div class="day-title"><h2>المقارنة والرسوم</h2><div class="sub">قارن أي فترتين: شهر بشهر، أسبوع بأسبوع، أو تواريخ تختارها</div></div></div>
    <div class="card filters">
      <div class="cmp-head"><span class="tag a">الفترة الأولى</span>${periodPicker("a", state.cmpA)}</div>
      <div class="cmp-head"><span class="tag b">الفترة التانية</span>${periodPicker("b", state.cmpB)}</div>
      <div class="filter-row">${deptSelectBar()}${metricChips()}</div><p class="hint">${sourceNote()}</p>
    </div>
    ${!rowsA.length && !rowsB.length ? noData("مفيش أرقام في الفترتين دول") : `
    <section class="card block">
      <h3>الأرقام جنب بعض</h3>
      <p class="hint">الفترة الأولى: ${rangeLabel(rA)} · التانية: ${rangeLabel(rB)}. لو الفترتين مش نفس عدد الأيام، قارن «في اليوم».</p>
      <div class="table-wrap"><table class="stats rep">
        <thead><tr><th class="nm"></th><th>الفترة الأولى</th><th>الفترة التانية</th><th>الفرق</th><th>الأولى / يوم</th><th>التانية / يوم</th><th>الفرق في اليوم</th></tr></thead>
        <tbody>${metricsRows.map(([l, a, b, bad]) => {
          const key = { "Sessions": "sessions", "الحالات": "cases", "محضرش (كنسل)": "noShow", "Service": "treatTotal" }[l];
          const d = bad ? deltaBad : delta;
          return `<tr><td class="nm">${l}</td><td><b>${fmtN(a)}</b></td><td>${fmtN(b)}</td><td>${d(a, b)}</td>
            ${key ? `<td>${fmtN(perDay(A, key))}</td><td>${fmtN(perDay(B, key))}</td><td>${d(perDay(A, key), perDay(B, key))}</td>` : "<td></td><td></td><td></td>"}</tr>`; }).join("")}
          <tr><td class="nm">نسبة الكنسل</td><td><b>${fmtP(A.rate)}</b></td><td>${fmtP(B.rate)}</td><td>${deltaBad(A.rate, B.rate)}</td><td></td><td></td><td></td></tr>
        </tbody>
      </table></div>
    </section>

    <section class="card block">
      <h3>الأقسام</h3>
      <div class="table-wrap"><table class="stats rep">
        <thead><tr><th class="nm">القسم</th><th>${M.many} الأولى</th><th>${M.many} التانية</th><th>الفرق</th><th>كنسل الأولى</th><th>كنسل التانية</th><th>Service الأولى</th><th>Service التانية</th></tr></thead>
        <tbody>${dRows.map(({ k, a, b }) => `<tr class="${k.includes("::") ? "subrow" : ""}"><td class="nm">${k.includes("::") ? `<span class="subtag">${esc(SUB_LABEL[k.split("::")[1]] || k.split("::")[1])}</span>` : deptCell(k)}</td><td><b>${fmtN(valOf(a))}</b></td><td>${fmtN(valOf(b))}</td><td>${delta(valOf(a), valOf(b))}</td>
          <td>${fmtP(a.rate)}</td><td>${fmtP(b.rate)}</td><td>${fmtN(a.treatTotal)}</td><td>${fmtN(b.treatTotal)}</td></tr>`).join("")}</tbody>
      </table></div>
    </section>

    <section class="card block">
      <h3>الدكاترة: مين زاد ومين قلّ</h3>
      <div class="table-wrap"><table class="stats rep">
        <thead><tr><th class="nm">الدكتور</th><th>القسم</th><th>${M.many} الأولى</th><th>${M.many} التانية</th><th>الفرق</th><th>نسبة الكنسل الأولى</th><th>التانية</th></tr></thead>
        <tbody>${docRows.map(d => `<tr><td class="nm">${esc(d.name)}</td><td>${subCell(d.dept, d.sub)}</td><td><b>${fmtN(valOf(d.a))}</b></td><td>${fmtN(valOf(d.b))}</td>
          <td>${valOf(d.a) - valOf(d.b) > 0 ? "+" : ""}${fmtN(valOf(d.a) - valOf(d.b))} ${delta(valOf(d.a), valOf(d.b))}</td><td>${fmtP(d.a.rate)}</td><td>${fmtP(d.b.rate)}</td></tr>`).join("")}</tbody>
      </table></div>
    </section>

    <div class="charts">
      <div class="card chart-card"><h3>${M.many} كل يوم · الفترة الأولى</h3><p>حضر ومحضرش</p><div class="chart-box"><canvas id="cDay"></canvas></div></div>
      <div class="card chart-card"><h3>متوسط ${M.many} حسب يوم الأسبوع</h3><p>الفترة الأولى مقابل التانية</p><div class="chart-box"><canvas id="cWeek"></canvas></div></div>
      <div class="card chart-card"><h3>${M.many} حسب القسم</h3><p>الفترة الأولى مقابل التانية</p><div class="chart-box"><canvas id="cSec"></canvas></div></div>
      <div class="card chart-card"><h3>أكتر Service</h3><p>الفترة الأولى مقابل التانية</p><div class="chart-box"><canvas id="cTreat"></canvas></div></div>
    </div>`}`;

  bindPeriod(el, "a", state.cmpA, renderAnalysis);
  bindPeriod(el, "b", state.cmpB, renderAnalysis);
  bindCommon(el, renderAnalysis);
  if (!window.Chart || (!rowsA.length && !rowsB.length)) return;

  const C = window.Chart;
  const ink = cssVar("--text-2"), grid = cssVar("--line"), good = cssVar("--good"), bad = cssVar("--bad"), navy = cssVar("--brand"), sky = cssVar("--series-1");
  C.defaults.font.family = "IBM Plex Sans Arabic, system-ui, sans-serif";
  C.defaults.color = ink;
  const base = { maintainAspectRatio: false, animation: { duration: 250 },
    plugins: { legend: { labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { rtl: true, intersect: false, mode: "index" } } };
  const bar = { borderRadius: 4, borderSkipped: "start", maxBarThickness: 22 };
  const axes = (stacked = false) => ({ x: { stacked, grid: { display: false } }, y: { stacked, grid: { color: grid }, ticks: { precision: 0 } } });

  const days = [...groupBy(rowsA, r => r.date)].sort((x, y) => x[0].localeCompare(y[0])).map(([d, v]) => ({ d, a: agg(v) }));
  state.charts.push(new C($("#cDay"), { type: "bar",
    data: { labels: days.map(x => shortDate(x.d)), datasets: [
      { label: "حضر", data: days.map(x => valOf(x.a)), backgroundColor: good, ...bar, stack: "s" },
      { label: "محضرش", data: days.map(x => x.a.noShow), backgroundColor: bad, ...bar, stack: "s" }] },
    options: { ...base, scales: axes(true) } }));

  const wk = rows => WEEK.map(w => { const v = rows.filter(r => weekdayOf(r.date) === w); const n = new Set(v.map(r => r.date)).size; return n ? Math.round(v.reduce((x, r) => x + valOf(r), 0) / n) : 0; });
  state.charts.push(new C($("#cWeek"), { type: "bar",
    data: { labels: WEEK, datasets: [{ label: "الأولى", data: wk(rowsA), backgroundColor: navy, ...bar }, { label: "التانية", data: wk(rowsB), backgroundColor: sky, ...bar }] },
    options: { ...base, scales: axes() } }));

  state.charts.push(new C($("#cSec"), { type: "bar",
    data: { labels: dRows.map(x => x.k), datasets: [{ label: "الأولى", data: dRows.map(x => valOf(x.a)), backgroundColor: navy, ...bar }, { label: "التانية", data: dRows.map(x => valOf(x.b)), backgroundColor: sky, ...bar }] },
    options: { ...base, scales: axes() } }));

  const tn = Object.entries(A.treat).sort((x, y) => y[1] - x[1]).slice(0, 10).map(x => x[0]);
  state.charts.push(new C($("#cTreat"), { type: "bar",
    data: { labels: tn, datasets: [{ label: "الأولى", data: tn.map(t => A.treat[t] || 0), backgroundColor: navy, ...bar }, { label: "التانية", data: tn.map(t => B.treat[t] || 0), backgroundColor: sky, ...bar }] },
    options: { ...base, indexAxis: "y", scales: { x: { grid: { color: grid }, ticks: { precision: 0 } }, y: { grid: { display: false } } } } }));
}

/* ---------------- PATIENTS REGISTER (admin only · Outpatient · counted from 1 Nov 2026) ---------------- */
// Every Outpatient booking from REG_FROM is a visit. A patient is their phone number (kept apart from the public
// days by the importer); a booking without a phone joins the patient who has the same name with a phone, else
// it is the name alone. Every visit that took place counts 1 (red in the sheet or marked ✗ = didn't count).
// The admin can rename, add the phone / diagnosis, add sessions done before the site, merge two records,
// leave a visit out, and tick a renewal done. Visit 12, 24, 36... = the approval is used up -> Renewals.
const REG_FROM = "2026-11-01";   // user: count from 1 Nov 2026 (Dec 5)
const RENEW_EVERY = 12;
const ADMIN_VIEWS = ["patients", "renewals", "absence", "charts", "export", "manage"];
const reg = { loaded: false, loading: false, days: [], phones: {}, patients: {}, q: "", sort: "last", rFilter: "todo", rFrom: "", unsub: null, data: null };

const arNorm = s => String(s || "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/ـ/g, "");
const nameKey = n => idName(arNorm(n)).replace(/\d+/g, " ").replace(/\s+/g, " ").trim();
const regFrom = () => state.store.demo ? "2026-10-01" : REG_FROM;
const visitStatus = s => s.sheet === "red" ? "cancel" : s.status === 2 ? "noshow" : s.status === 1 ? "came" : "booked";
const STATUS_AR = { came: "حضر", noshow: "محضرش", cancel: "كنسل (أحمر)", booked: "لسه" };

async function loadReg(force) {
  if (reg.loading || (reg.loaded && !force) || (reg.failed && !force)) return;   // a failed load waits for the reload button
  reg.loading = true;
  if (!reg.unsub) reg.unsub = state.store.onPatients(p => { reg.patients = p; reg.data = null; if (ADMIN_VIEWS.includes(state.view)) render(); });
  try {
    const r = await state.store.loadRegister(regFrom());
    reg.days = r.days; reg.phones = r.phones; reg.loaded = true; reg.failed = false; reg.data = null; reg.at = new Date();
  } catch (e) { console.error(e); reg.failed = true; toast("محصلش تحميل سجل الحالات — دوس «حمّل من جديد»"); }
  reg.loading = false;
  render();
}

function buildReg() {
  if (reg.data) return reg.data;
  const P = reg.patients || {};
  const alias = {};                                   // a phone the admin wrote on a record -> that record
  for (const [pid, p] of Object.entries(P)) if (p.phone && pid !== "p" + p.phone) alias["p" + p.phone] = pid;
  const resolve = pid => { for (let i = 0; i < 10; i++) { const nx = alias[pid] && alias[pid] !== pid ? alias[pid] : P[pid]?.merge; if (!nx || nx === pid) break; pid = nx; } return pid; };
  const raw = [];
  for (const day of reg.days) {
    const ph = reg.phones[day.date] || {};
    for (const d of Object.values(day.doctors || {})) {
      if (!(state.viewer ? viewerAllows(deptOf(d)) : isOutDept(deptOf(d)))) continue;   // admin: Outpatient; account: its department
      for (const s of d.sessions || []) {
        const nk = nameKey(s.patient), phone = ph[s.id] || "";
        if (!nk && !phone) continue;
        raw.push({ date: day.date, start: s.start, doctor: d.name, sub: subOf(d), s, phone, nk, vk: day.date + "_" + s.id });
      }
    }
  }
  raw.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.vk.localeCompare(b.vk));
  const phonesOf = {};
  for (const v of raw) if (v.phone) (phonesOf[v.nk] ||= new Set()).add(v.phone);
  const pats = {};
  for (const v of raw) {
    const one = phonesOf[v.nk]?.size === 1 ? [...phonesOf[v.nk]][0] : "";
    const pid = resolve(v.phone ? "p" + v.phone : one ? "p" + one : "n_" + v.nk);
    const p = pats[pid] ||= { pid, names: {}, phone: "", visits: [] };
    p.names[v.s.patient] = (p.names[v.s.patient] || 0) + 1;
    if (v.phone && !p.phone) p.phone = v.phone;
    p.visits.push(v);
  }
  for (const [pid, x] of Object.entries(P)) if (!x.merge && !pats[pid] && (x.name || x.diagnosis)) pats[pid] = { pid, names: {}, phone: "", visits: [] };
  const list = Object.values(pats).map(p => {
    const e = P[p.pid] || {};
    const before = Math.min(RENEW_EVERY - 1, Math.max(0, +e.before || 0)), skip = e.skip || {}, starts = e.starts || {};
    const days = [];                                  // one visit a day (2 sessions that day = the same visit)
    for (const v of p.visits) {
      v.status = visitStatus(v.s);
      v.skipped = !!skip[v.vk];
      v.counted = !v.skipped && v.status !== "cancel" && v.status !== "noshow";
      v.pid = p.pid; v.n = null; v.cyc = ""; v.firstOfDay = false;
      if (!v.counted) continue;
      let d = days[days.length - 1];
      if (!d || d.date !== v.date) { d = { date: v.date, vs: [], t: new Set() }; days.push(d); v.firstOfDay = true; }
      d.vs.push(v);
      for (const t of Object.keys(v.s.treat || treatmentsOf(v.s.details))) d.t.add(t);
    }
    // a CLEAR change of treatment = a new approval: 3 visits on one treatment, then 2 on another, and the old one
    // never comes back. Anything messier is left alone (the admin can set it by hand).
    const tk = d => [...d.t].sort().join("+"), ne = days.filter(d => d.t.size), auto = new Set();
    for (let i = 3; i < ne.length - 1; i++) {
      const a = tk(ne[i - 1]), b = tk(ne[i]);
      if (a === b || tk(ne[i - 2]) !== a || tk(ne[i - 3]) !== a || tk(ne[i + 1]) !== b) continue;
      if (ne.slice(i).some(d => tk(d) === a)) continue;
      auto.add(ne[i].date);
    }
    let n = before, cyc = days[0]?.date || "";
    const cycles = [];
    days.forEach((d, i) => {
      const man = starts[d.date];
      d.auto = auto.has(d.date);
      d.why = i === 0 ? "" : man === true ? "manual" : man !== false && d.auto ? "treat" : n >= RENEW_EVERY ? "after" : "";
      if (d.why) { n = 0; cyc = d.date; }
      n++; d.n = n; d.cyc = cyc;
      for (const v of d.vs) { v.n = n; v.cyc = cyc; }
      if (i === 0 || d.why) cycles.push({ start: d.date, why: d.why, max: n });
      cycles[cycles.length - 1].max = n;
    });
    const name = e.name || Object.entries(p.names).sort((a, b) => b[1] - a[1])[0]?.[0] || p.pid.replace(/^[pn]_?/, "");
    const pks = [...new Set(p.visits.map(v => v.s.pk).filter(Boolean))];
    const dx = pks.map(k => state.dx?.[k]).filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
    const last = p.visits[p.visits.length - 1];
    return Object.assign(p, { name: String(name).replace(/\s+/g, " ").trim(), phone: e.phone || p.phone, diagnosis: dx ? dx.d || "" : e.diagnosis || "", note: dx ? dx.n || "" : e.note || "", pks,
      before, total: n, cyc, days, cycles, starts, renewed: e.renewed || {}, last, first: p.visits[0], merged: Object.keys(P).filter(k => P[k].merge === p.pid) });
  });
  const byPid = Object.fromEntries(list.map(p => [p.pid, p]));
  const visits = list.flatMap(p => p.visits);
  reg.data = { list, byPid, visits };
  return reg.data;
}

const regLoading = el => {
  el.innerHTML = reg.failed && !reg.loading
    ? `<div class="empty"><div class="big">⚠</div><h2>محصلش تحميل سجل الحالات</h2><button class="primary" id="regRetry">حمّل من جديد</button></div>`
    : `<div class="empty"><div class="big">⏳</div><h2>بيحمّل سجل الحالات…</h2><p>كل أيام Outpatient من ${arDate(regFrom(), { day: "numeric", month: "long", year: "numeric" })}.</p></div>`;
  el.querySelector("#regRetry")?.addEventListener("click", () => loadReg(true));
  loadReg();
};
const regBar = extra => `<div class="card filters reg-bar">
  <div class="filter-row">${extra}
    <span class="reg-meta">${state.viewer ? esc(VIEWERS[state.viewer].label) : "Outpatient"} بس · العدّ من ${arDate(regFrom(), { day: "numeric", month: "long" })} · كل زيارة حضرها = جلسة
      ${reg.at ? ` · اتحمّل ${reg.at.toLocaleTimeString("ar-EG-u-nu-latn", { hour: "numeric", minute: "2-digit" })}` : ""}</span>
    <button class="ghost" id="regReload">🔄 حمّل من جديد</button></div></div>`;
const bindRegBar = el => { el.querySelector("#regReload")?.addEventListener("click", () => loadReg(true)); };
const isRenewN = n => n === RENEW_EVERY;
const LEFT_ALERT = 2;                                    // red when 2 or 1 visits are left
const isNearN = n => n >= RENEW_EVERY - LEFT_ALERT && n < RENEW_EVERY;
const leftOf = n => Math.max(0, RENEW_EVERY - n);
const WHY_AR = { treat: "العلاج اتغير", after: `بعد ${RENEW_EVERY} زيارة`, manual: "انت حددتها" };
// the session number + alert colour on a card of the schedule (admin, Outpatient, once the register is loaded)
function regBadge(date, id) {
  if (!state.admin || !reg.loaded) return "";
  const R = buildReg();
  R.byVk ||= Object.fromEntries(R.visits.map(v => [v.vk, v]));
  const v = R.byVk[date + "_" + id];
  if (!v || !v.n) return "";
  const done = R.byPid[v.pid]?.renewed[v.cyc];
  const cls = (isRenewN(v.n) || isNearN(v.n)) && !done ? "red" : "";
  return `<span class="rn ${cls}" title="${isRenewN(v.n) ? "آخر زيارة في الموافقة — محتاج تجديد" : isNearN(v.n) ? `فاضل ${leftOf(v.n)} زيارة على التجديد` : "رقم الزيارة"}">#${v.n}</span>`;
}

function renderPatients() {
  const el = $("#view-patients");
  if (!canView("patients")) return adminOnly(el);
  if (!reg.loaded) return regLoading(el);
  const { list } = buildReg();
  const q = arNorm(reg.q.trim().toLowerCase());
  let rows = list.filter(p => !q || arNorm(p.name.toLowerCase()).includes(q) || (p.phone || "").includes(q) || arNorm(p.diagnosis.toLowerCase()).includes(q));
  const sorts = { last: (a, b) => (b.last?.date || "").localeCompare(a.last?.date || "") || b.total - a.total,
    most: (a, b) => b.days.length - a.days.length, name: (a, b) => a.name.localeCompare(b.name, "ar"), renew: (a, b) => leftOf(a.total) - leftOf(b.total) };
  rows.sort(sorts[reg.sort] || sorts.last);
  const shown = rows.slice(0, 400);
  const noPhone = list.filter(p => !p.phone).length;
  el.innerHTML = `
    ${regBar(`<input id="regQ" class="search" placeholder="🔎 دوّر بالاسم أو التليفون أو التشخيص" value="${esc(reg.q)}">
      <label class="field">ترتيب:<select id="regSort">
        ${[["last", "آخر زيارة"], ["most", "أكتر جلسات"], ["renew", "الأقرب للتجديد"], ["name", "الاسم"]].map(([k, l]) => `<option value="${k}" ${reg.sort === k ? "selected" : ""}>${l}</option>`).join("")}
      </select></label>`)}
    <div class="kpis reg-kpis">
      <div class="card kpi"><div class="k">الحالات</div><div class="v">${fmtN(list.length)}</div><div class="s">${fmtN(noPhone)} من غير تليفون (متعرّفين بالاسم)</div></div>
      <div class="card kpi"><div class="k">الزيارات المتحسوبة</div><div class="v">${fmtN(list.reduce((a, p) => a + p.days.length, 0))}</div><div class="s">من ${fmtN(buildReg().visits.length)} حجز · كذا جلسة في نفس اليوم = زيارة واحدة</div></div>
      <div class="card kpi"><div class="k">محتاجين تجديد</div><div class="v">${fmtN(regRenewals().filter(r => !r.done).length)}</div><div class="s">فاضلهم زيارتين أو أقل على آخر الموافقة (${RENEW_EVERY} زيارة) ولسه متعلّمش إنهم اتجددوا</div></div>
    </div>
    <div class="card table-card"><table class="tbl reg-tbl">
      <thead><tr><th class="nm">المريض</th><th>التليفون</th><th>التشخيص</th><th>الزيارة في الموافقة</th><th>التجديد</th><th>آخر زيارة</th><th>الدكتور</th><th></th></tr></thead>
      <tbody>${shown.map(p => `<tr data-pid="${esc(p.pid)}">
        <td class="nm"><b>${esc(p.name)}</b>${p.merged.length ? ` <small class="subtag">مدموج ${p.merged.length + 1}</small>` : ""}</td>
        <td dir="ltr">${esc(p.phone) || '<span class="muted">—</span>'}</td>
        <td>${esc(p.diagnosis) || '<span class="muted">—</span>'}</td>
        <td><b>${p.total}</b> <small class="muted">/ ${RENEW_EVERY}${p.cycles.length > 1 ? ` · موافقة ${p.cycles.length}` : ""}</small></td>
        <td>${isRenewN(p.total) && !p.renewed[p.cyc] ? `<span class="pill bad">آخر زيارة — محتاج تجديد</span>`
          : isNearN(p.total) && !p.renewed[p.cyc] ? `<span class="pill bad">فاضل ${leftOf(p.total)}</span>` : p.renewed[p.cyc] ? "اتجدد ✓" : `فاضل ${leftOf(p.total)}`}</td>
        <td>${p.last ? shortDate(p.last.date) : "—"}</td><td>${esc(p.last?.doctor || "")}</td>
        <td><button class="ghost sm" data-open="${esc(p.pid)}">${state.admin ? "تفاصيل / تعديل" : "تفاصيل"}</button></td></tr>`).join("")}</tbody></table>
      ${rows.length > shown.length ? `<p class="muted" style="padding:8px 12px">باين أول ${shown.length} من ${rows.length} — دوّر عشان تلاقي الباقي.</p>` : ""}
      ${!rows.length ? `<div class="empty"><h2>${list.length ? "مفيش حالة بالبحث ده" : "لسه مفيش حالات"}</h2></div>` : ""}</div>`;
  bindRegBar(el);
  const qi = el.querySelector("#regQ");
  qi.oninput = () => { reg.q = qi.value; clearTimeout(reg.qt); reg.qt = setTimeout(() => { renderPatients(); const n = $("#regQ"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  el.querySelector("#regSort").onchange = e => { reg.sort = e.target.value; renderPatients(); };
  el.querySelectorAll("[data-open]").forEach(b => b.onclick = () => editPatient(b.dataset.open));
}

async function editPatient(pid) {
  const { byPid, list } = buildReg();
  const p = byPid[pid];
  if (!p) return;
  const e = reg.patients[pid] || {};
  // one row per day: the visit number once, and everything done that day side by side inside it
  const dayOf = Object.fromEntries(p.days.map(x => [x.date, x]));
  const byDay = [...groupBy(p.visits, v => v.date)];
  const vrows = byDay.map(([date, vs], idx) => {
    const dd = dayOf[date], n = dd?.n, near = isNearN(n), last = isRenewN(n), done = dd && p.renewed[dd.cyc];
    const first = p.days[0]?.date === date, isStart = dd && dd.why;
    const startCell = !dd || first ? (first ? `<small class="muted">أول زيارة</small>` : "")
      : dd.why === "after" ? `<small class="muted">🔄 موافقة جديدة (${WHY_AR.after})</small>`
      : `<label class="chk ${isStart ? "start" : ""}"><input type="checkbox" data-start="${date}" data-auto="${dd.auto ? 1 : 0}" ${isStart ? "checked" : ""}> 🔄 موافقة جديدة من هنا${isStart ? ` <small>(${WHY_AR[dd.why]})</small>` : ""}</label>`;
    return `<tr class="${n ? "" : "off"} ${isStart ? "cyc-start" : ""}">
      <td><b>${arDate(date, { weekday: "short", day: "numeric", month: "short" })}</b></td>
      <td>${n ? `<span class="pill ${(near || last) && !done ? "bad" : ""}">${n}</span>` : "—"}${last ? " 🔁" : near ? ` <small class="muted">فاضل ${leftOf(n)}</small>` : ""}</td>
      <td><div class="day-sess">${vs.map(v => `<div class="ds ${v.counted ? "" : "off"}">
        <span dir="ltr">${fmtTime(toMin(v.start))}</span> · <b>${esc(v.doctor)}</b> · <span dir="ltr" class="det">${esc(v.s.details || "—")}</span>
        · <span class="st ${v.status}">${STATUS_AR[v.status]}</span></div>`).join("")}</div></td>
      <td>${startCell}</td></tr>`;
  }).join("");
  const renewRows = p.cycles.map((c, i) => `<label class="chk" style="margin-inline-end:14px"><input type="checkbox" data-renew="${c.start}" ${p.renewed[c.start] ? "checked" : ""}>
      اتجددت الموافقة ${i + 1} (من ${shortDate(c.start)} · ${c.max} زيارة)</label>`);
  const d = await modal(`🧑‍⚕️ ${p.name}`,
    `<div class="reg-form">
       <label>الاسم<input id="pName" value="${esc(e.name || p.name)}"></label>
       <label>التليفون<input id="pPhone" dir="ltr" inputmode="tel" value="${esc(e.phone || p.phone)}"></label>
       <label class="wide">التشخيص<input id="pDiag" value="${esc(p.diagnosis || "")}" placeholder="مثلاً: Lt knee OA / CVA Rt hemiplegia"></label>
       <label>زيارات من الموافقة الحالية قبل ${shortDate(regFrom())}<input id="pBefore" type="number" min="0" max="${RENEW_EVERY - 1}" value="${p.before || 0}"></label>
       <label>ادمجه مع (تليفون أو اسم المريض التاني)<input id="pMerge" placeholder="لو نفس المريض متسجّل مرتين"></label>
       <label class="wide">ملاحظة (نوت الدكاترة)<input id="pNote" value="${esc(p.note || "")}"></label>
     </div>
     <p style="margin:8px 0 4px"><b>الزيارة دلوقتي: ${p.total} من ${RENEW_EVERY}</b>${p.cyc ? ` · الموافقة بدأت ${shortDate(p.cyc)}` : ""} · فاضل ${leftOf(p.total)} <small class="muted">(كذا جلسة في نفس اليوم = زيارة واحدة · العلاج لو اتغير بوضوح بتبدأ موافقة جديدة لوحدها، ولو مش مظبوط علّم أو شيل «موافقة جديدة من هنا»)</small></p>
     <div style="margin:4px 0 8px">${renewRows.join("")}</div>
     <div class="reg-visits"><table class="tbl"><thead><tr><th>اليوم</th><th>الزيارة</th><th>اللي اتعمل في اليوم ده</th><th></th></tr></thead><tbody>${vrows || '<tr><td colspan="4">مفيش زيارات</td></tr>'}</tbody></table></div>`,
    state.admin ? { ok: "احفظ" } : { ok: "تمام", cancel: "قفل" });
  if (!d || !state.admin) return;                    // department accounts only look
  const name = d.querySelector("#pName").value.trim(), phone = normPhone(d.querySelector("#pPhone").value);
  const renewed = {}, starts = { ...p.starts };
  d.querySelectorAll("[data-start]").forEach(c => {            // only what differs from the automatic choice is kept
    const auto = c.dataset.auto === "1";
    if (c.checked === auto) delete starts[c.dataset.start]; else starts[c.dataset.start] = c.checked;
  });
  d.querySelectorAll("[data-renew]").forEach(c => { if (c.checked) renewed[c.dataset.renew] = p.renewed[c.dataset.renew] || cairoNow().date; });
  const patch = { name: name === p.name && !e.name ? "" : name, phone: phone === p.phone && !e.phone ? "" : phone,
    diagnosis: d.querySelector("#pDiag").value.trim(), note: d.querySelector("#pNote").value.trim(),
    before: Math.min(RENEW_EVERY - 1, Math.max(0, parseInt(d.querySelector("#pBefore").value, 10) || 0)), renewed, starts };
  const mq = d.querySelector("#pMerge").value.trim();
  if (mq) {
    const mp = normPhone(mq), mk = nameKey(mq);
    const hits = list.filter(x => x.pid !== pid && ((mp && x.phone === mp) || (!mp && nameKey(x.name) === mk)));
    if (hits.length !== 1) { toast(hits.length ? `فيه ${hits.length} مرضى بالاسم ده — اكتب التليفون` : "ملقتش المريض التاني — اكتب تليفونه أو اسمه زي ما هو"); return; }
    patch.merge = hits[0].pid;                       // this record's visits go to the other one
  }
  if ((patch.diagnosis !== (p.diagnosis || "") || patch.note !== (p.note || "")) && p.pks?.length) {   // the doctors see the same diagnosis
    const entry = { d: patch.diagnosis, n: patch.note, nm: p.name, at: new Date().toISOString(), by: "الأدمن" };
    try { for (const k of p.pks) await state.store.saveDx(k, entry); } catch (err) { console.error(err); toast("التشخيص ماتحفظش عند الدكاترة — جرّب تاني"); }
  }
  try { await state.store.savePatient(pid, patch); toast(patch.merge ? `اتدمج مع ${hits0name(patch.merge)} ✓` : "اتحفظ ✓"); }
  catch (err) { console.error(err); toast("محصلش حفظ — جرّب تاني"); }
}
const hits0name = pid => buildReg().byPid[pid]?.name || pid;
function normPhone(raw) {
  let d = String(raw || "").replace(/[٠-٩]/g, c => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\D/g, "");
  if (d.startsWith("0020")) d = d.slice(4); else if (d.startsWith("20") && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith("1")) d = "0" + d;
  return d.length >= 9 ? d : "";
}

/* ---- renewals: the visit that uses up the approval (12, 24, 36...) ---- */
function regRenewals() {
  const { visits, byPid } = buildReg();
  const best = new Map();
  for (const v of visits) {
    if (!v.counted || !v.firstOfDay || !(isRenewN(v.n) || isNearN(v.n))) continue;
    const k = v.pid + "|" + v.cyc;
    if (!best.has(k) || best.get(k).n < v.n) best.set(k, v);                    // only the latest stage stays
  }
  return [...best.values()].map(v => {
    const p = byPid[v.pid], key = v.cyc;
    return { v, p, key, near: !isRenewN(v.n), done: !!p.renewed[key] };
  }).sort((a, b) => b.v.date.localeCompare(a.v.date) || a.v.start.localeCompare(b.v.start));
}
function renderRenewals() {
  const el = $("#view-renewals");
  if (!state.admin) return adminOnly(el);
  if (!reg.loaded) return regLoading(el);
  const all = regRenewals(), t = cairoNow().date;
  const rows = all.filter(r => reg.rFilter === "all" || (reg.rFilter === "done") === r.done);
  el.innerHTML = `
    ${regBar(`<div class="chips">${[["todo", "محتاجين تجديد"], ["done", "اتجددوا"], ["all", "الكل"]].map(([k, l]) =>
      `<button class="chip ${reg.rFilter === k ? "on" : ""}" data-rf="${k}">${l} (${all.filter(r => k === "all" || (k === "done") === r.done).length})</button>`).join("")}</div>`)}
    <p class="muted" style="margin:0 4px 10px">الموافقة = ${RENEW_EVERY} زيارة، وكذا جلسة في نفس اليوم = زيارة واحدة. <span class="pill bad">10 · 11</span> فاضل زيارتين أو واحدة (جهّز التجديد) · <span class="pill bad">12</span> آخر زيارة. العلاج لو اتغير بوضوح بتبدأ موافقة جديدة من 1 لوحدها. علّم «اتجدد» لما الموافقة الجديدة تيجي.</p>
    <div class="card table-card"><table class="tbl reg-tbl">
      <thead><tr><th>اليوم</th><th>الساعة</th><th class="nm">المريض</th><th>التليفون</th><th>التشخيص</th><th>الجلسة</th><th>الدكتور</th><th></th></tr></thead>
      <tbody>${rows.map(({ v, p, done, near, key }) => `<tr class="${v.date === t ? "today" : ""} ${done ? "off" : ""}">
        <td>${v.date === t ? "<b>النهارده</b>" : arDate(v.date, { weekday: "short", day: "numeric", month: "short" })}</td>
        <td dir="ltr">${fmtTime(toMin(v.start))}</td><td class="nm"><b>${esc(p.name)}</b></td><td dir="ltr">${esc(p.phone) || "—"}</td>
        <td>${esc(p.diagnosis) || "—"}</td><td><span class="pill ${done ? "" : "bad"}">${v.n}</span> <small class="muted">${near ? `فاضل ${leftOf(v.n)}` : "آخر زيارة"}</small></td><td>${esc(v.doctor)}</td>
        <td><button class="ghost sm" data-renew-pid="${esc(p.pid)}" data-n="${key}">${done ? "↩ لسه متجددش" : "✓ اتجدد"}</button>
            <button class="ghost sm" data-open="${esc(p.pid)}">تفاصيل</button></td></tr>`).join("")}</tbody></table>
      ${!rows.length ? `<div class="empty"><h2>${reg.rFilter === "todo" ? "مفيش حالات محتاجة تجديد دلوقتي ✓" : "مفيش"}</h2></div>` : ""}</div>`;
  bindRegBar(el);
  el.querySelectorAll("[data-rf]").forEach(b => b.onclick = () => { reg.rFilter = b.dataset.rf; renderRenewals(); });
  el.querySelectorAll("[data-open]").forEach(b => b.onclick = () => editPatient(b.dataset.open));
  el.querySelectorAll("[data-renew-pid]").forEach(b => b.onclick = async () => {
    const pid = b.dataset.renewPid, n = b.dataset.n, p = buildReg().byPid[pid];
    const renewed = { ...(reg.patients[pid]?.renewed || {}) };
    if (renewed[n]) delete renewed[n]; else renewed[n] = cairoNow().date;
    try { await state.store.savePatient(pid, { renewed }); toast(renewed[n] ? `${p.name}: اتجدد ✓` : `${p.name}: رجع لـ «محتاج تجديد»`); }
    catch (e) { console.error(e); toast(saveErr(e)); }
  });
}

/* ---- absences: who missed sessions, in a period, how many times, in a row ---- */
const abs = { from: "", to: "", min: 2, mode: "times", red: true, ns: true };
const ABS_MODES = { times: "مرات الغياب", streak: "ورا بعض" };
// a day the patient came for some of the sessions is NOT an absence: only a visit where nothing took place counts
function absenceRows() {
  const { list } = buildReg();
  const t = cairoNow().date;
  const isAbs = v => (abs.red && v.status === "cancel") || (abs.ns && v.status === "noshow");
  const out = [];
  for (const p of list) {
    const days = [...groupBy(p.visits.filter(v => !v.skipped && v.date >= abs.from && v.date <= abs.to), v => v.date)];
    if (!days.length) continue;
    let streak = 0, best = 0, came = 0, lastCame = "";
    const missed = [];
    for (const [date, vs] of days) {
      const cameDay = vs.some(v => v.status === "came" || (v.status === "booked" && date < t));   // not marked = came, as the sheet
      if (cameDay) { came++; streak = 0; lastCame = date; continue; }
      if (vs.every(isAbs)) { missed.push({ date, doctor: vs[0].doctor }); streak++; best = Math.max(best, streak); }
    }
    if (!missed.length) continue;
    const val = abs.mode === "streak" ? best : missed.length;
    if (val < abs.min) continue;
    out.push({ val, p, missed, times: missed.length, best, came, booked: days.length, last: missed[missed.length - 1], lastCame });
  }
  return out.sort((a, b) => b.val - a.val || b.times - a.times || b.last.date.localeCompare(a.last.date));
}
function renderAbsence() {
  const el = $("#view-absence");
  if (!state.admin) return adminOnly(el);
  if (!reg.loaded) return regLoading(el);
  const t = cairoNow().date;
  abs.from ||= regFrom() > monthStart(t) ? regFrom() : monthStart(t); abs.to ||= t;
  const rows = absenceRows();
  el.innerHTML = `
    <div class="card filters"><div class="filter-row">
      <label class="field">من <input type="date" id="absFrom" value="${abs.from}"></label>
      <label class="field">لحد <input type="date" id="absTo" value="${abs.to}"></label>
      <div class="chips">${[["m", "الشهر ده"], ["w", "آخر أسبوعين"], ["r", "من أول السجل"]].map(([k, l]) => `<button class="chip" data-ap="${k}">${l}</button>`).join("")}</div>
    </div><div class="filter-row">
      <label class="field">اعرض اللي غاب <select id="absMin">${[1, 2, 3, 4, 5, 6].map(n => `<option ${abs.min === n ? "selected" : ""}>${n}</option>`).join("")}</select> أو أكتر</label>
      <div class="chips">${Object.entries(ABS_MODES).map(([k, l]) => `<button class="chip ${abs.mode === k ? "on" : ""}" data-am="${k}">${l}</button>`).join("")}</div>
      <label class="chk"><input type="checkbox" id="absRed" ${abs.red ? "checked" : ""}> كنسل (أحمر في الشيت)</label>
      <label class="chk"><input type="checkbox" id="absNs" ${abs.ns ? "checked" : ""}> ✗ محضرش (من الدكتور)</label>
      <button class="ghost" id="absXlsx" style="margin-inline-start:auto">⬇ Excel</button>
    </div><p class="hint">Outpatient بس. الغياب = زيارة (يوم) محصلش فيها ولا جلسة؛ لو جه وعمل جزء من الجلسات مش غياب. «ورا بعض» = غاب كذا زيارة متتالية. الجلسة اللي متعلّمش عليها ومش حمرا بتتحسب إنه جه (زي الشيت).</p></div>
    <div class="kpis reg-kpis">
      <div class="card kpi bad"><div class="k">مرضى غابوا ${abs.min}+ زيارة (${ABS_MODES[abs.mode]})</div><div class="v">${fmtN(rows.length)}</div></div>
      <div class="card kpi"><div class="k">غابوا ${abs.min}+ ورا بعض</div><div class="v">${fmtN(rows.filter(r => r.best >= Math.max(2, abs.min)).length)}</div></div>
      <div class="card kpi"><div class="k">إجمالي الزيارات اللي غابوها</div><div class="v">${fmtN(rows.reduce((a, r) => a + r.times, 0))}</div></div>
    </div>
    <div class="card table-card"><table class="tbl reg-tbl">
      <thead><tr><th class="nm">المريض</th><th>التليفون</th><th>التشخيص</th><th>غاب (زيارة)</th><th>ورا بعض</th><th>جه</th><th>نسبة الحضور</th><th>آخر غياب</th><th>آخر مرة جه</th><th>الدكتور</th><th></th></tr></thead>
      <tbody>${rows.slice(0, 400).map(r => `<tr>
        <td class="nm"><b>${esc(r.p.name)}</b></td><td dir="ltr">${esc(r.p.phone) || "—"}</td><td>${esc(r.p.diagnosis) || "—"}</td>
        <td><span class="pill ${r.times >= 3 ? "bad" : "warn"}">${r.times}</span></td><td>${r.best >= 2 ? `<b style="color:var(--bad)">${r.best}</b>` : r.best}</td>
        <td>${r.came} / ${r.booked}</td><td>${fmtP(r.came / Math.max(1, r.booked))}</td>
        <td title="${r.missed.map(v => shortDate(v.date)).join("، ")}">${shortDate(r.last.date)}</td><td>${r.lastCame ? shortDate(r.lastCame) : "—"}</td>
        <td>${esc(r.last.doctor)}</td><td><button class="ghost sm" data-open="${esc(r.p.pid)}">تفاصيل</button></td></tr>`).join("")}</tbody></table>
      ${!rows.length ? `<div class="empty"><h2>مفيش حد غاب ${abs.min} أو أكتر في الفترة دي ✓</h2></div>` : ""}</div>`;
  const re = () => renderAbsence();
  el.querySelector("#absFrom").onchange = e => { abs.from = e.target.value; re(); };
  el.querySelector("#absTo").onchange = e => { abs.to = e.target.value; re(); };
  el.querySelector("#absMin").onchange = e => { abs.min = +e.target.value; re(); };
  el.querySelector("#absRed").onchange = e => { abs.red = e.target.checked; re(); };
  el.querySelector("#absNs").onchange = e => { abs.ns = e.target.checked; re(); };
  el.querySelectorAll("[data-am]").forEach(b => b.onclick = () => { abs.mode = b.dataset.am; re(); });
  el.querySelectorAll("[data-ap]").forEach(b => b.onclick = () => {
    const k = b.dataset.ap;
    abs.to = t; abs.from = k === "m" ? monthStart(t) : k === "w" ? addDays(t, -13) : regFrom();
    if (abs.from < regFrom()) abs.from = regFrom();
    re();
  });
  el.querySelectorAll("[data-open]").forEach(b => b.onclick = () => editPatient(b.dataset.open));
  el.querySelector("#absXlsx").onclick = () => saveXlsx(`absences_${abs.from}_${abs.to}.xlsx`, { Absences: [
    ["Patient", "Phone", "Diagnosis", "Missed visits", "Most in a row", "Visits attended", "Visits booked", "Attendance rate", "Missed on", "Last attended", "Doctor"],
    ...rows.map(r => [r.p.name, r.p.phone, r.p.diagnosis, r.times, r.best, r.came, r.booked, fmtP(r.came / Math.max(1, r.booked)),
      r.missed.map(v => v.date).join(", "), r.lastCame || "", r.last.doctor])] }).catch(() => toast("محصلش تحميل الملف"));
}

/* ---- charts: the week day by day, new patients a month, top diagnoses ---- */
const wkc = { weeks: 4, metric: "sessions", dept: "", charts: [] };
const WK_METRICS = { sessions: "Sessions", cases: "الحالات", noShow: "الكنسل / محضرش", doctors: "عدد الشيفتات" };
const weekOf = iso => addDays(iso, -((new Date(iso + "T12:00:00").getDay() + 1) % 7));   // the week starts on Saturday
function renderCharts() {
  wkc.charts.forEach(c => c.destroy()); wkc.charts = [];
  const el = $("#view-charts");
  if (!canView("charts")) return adminOnly(el);
  const t = cairoNow().date, w0 = weekOf(t);
  const weeks = Array.from({ length: wkc.weeks }, (_, i) => addDays(w0, -7 * (wkc.weeks - 1 - i)));
  const keep = state.source; state.source = "sheet";
  let rows = rowsIn({ from: weeks[0], to: t }); state.source = keep;
  const depts = [...new Set(rows.map(r => r.dept))].sort();
  if (!wkc.dept) wkc.dept = depts.find(isOutDept) || "all";
  if (wkc.dept !== "all") rows = rows.filter(r => r.dept === wkc.dept);
  const byDay = new Map();
  for (const r of rows) {
    const x = byDay.get(r.date) || { sessions: 0, cases: 0, noShow: 0, shifts: 0 };
    x.sessions += r.sessions; x.cases += r.cases; x.noShow += r.noShow;
    x.shifts += shiftsOf(r);
    byDay.set(r.date, x);
  }
  const val = (d, m = wkc.metric) => { const x = byDay.get(d); return !x ? null : m === "doctors" ? x.shifts : x[m]; };
  const dayOf = (w, i) => addDays(w, i);
  // averages per weekday over the weeks shown
  const avg = WEEK.map((_, i) => { const v = weeks.map(w => val(dayOf(w, i))).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; });
  const top = avg.indexOf(Math.max(...avg)), low = avg.indexOf(Math.min(...avg.filter(x => x > 0)));
  // new patients a month (first visit, not counted before the site) and diagnoses, from the register
  const R = reg.loaded ? buildReg() : null;
  const months = {}, diag = {};
  if (R) for (const p of R.list) {
    if (p.first && !p.before) months[p.first.date.slice(0, 7)] = (months[p.first.date.slice(0, 7)] || 0) + 1;
    const dg = p.diagnosis.trim(); if (dg) { const k = dg.toLowerCase(); diag[k] = diag[k] || { n: 0, label: dg }; diag[k].n++; }
  }
  const mKeys = Object.keys(months).sort(), dTop = Object.values(diag).sort((a, b) => b.n - a.n).slice(0, 12);
  el.innerHTML = `
    <div class="card filters"><div class="filter-row">
      <label class="field">القسم <select id="wkDept"><option value="all">كل الأقسام</option>${depts.map(d => `<option ${wkc.dept === d ? "selected" : ""}>${esc(d)}</option>`).join("")}</select></label>
      <label class="field">آخر <select id="wkN">${[2, 4, 6, 8, 12].map(n => `<option ${wkc.weeks === n ? "selected" : ""}>${n}</option>`).join("")}</select> أسابيع</label>
      <div class="chips">${Object.entries(WK_METRICS).map(([k, l]) => `<button class="chip ${wkc.metric === k ? "on" : ""}" data-wm="${k}">${l}</button>`).join("")}</div>
    </div><p class="hint">حسب الجدول (الأحمر = كنسل). اليوم بيدخل هنا بعد قراية 9 بالليل.</p></div>
    <div class="kpis reg-kpis">
      <div class="card kpi"><div class="k">أكتر يوم (${WK_METRICS[wkc.metric]})</div><div class="v">${avg[top] ? WEEK[top] : "—"}</div><div class="s">متوسط ${fmtN(avg[top] || 0)} في اليوم</div></div>
      <div class="card kpi"><div class="k">أقل يوم</div><div class="v">${low >= 0 && avg[low] ? WEEK[low] : "—"}</div><div class="s">متوسط ${fmtN(avg[low] || 0)} في اليوم</div></div>
      <div class="card kpi"><div class="k">مرضى جداد الشهر ده</div><div class="v">${R ? fmtN(months[t.slice(0, 7)] || 0) : "…"}</div><div class="s">أول زيارة ليهم في السجل (Outpatient)</div></div>
    </div>
    <section class="card block"><h3>كل يوم في الأسبوع — ${WK_METRICS[wkc.metric]}</h3><p class="hint">كل لون أسبوع. الأسبوع بيبدأ السبت.</p><div class="chart-box"><canvas id="wkDays"></canvas></div></section>
    <section class="card block"><h3>الأسابيع جنب بعض</h3><div class="chart-box"><canvas id="wkTot"></canvas></div>
      <table class="tbl reg-tbl" style="margin-top:10px"><thead><tr><th>الأسبوع</th>${Object.values(WK_METRICS).map(l => `<th>${l}</th>`).join("")}<th>نسبة الكنسل</th></tr></thead><tbody>
      ${weeks.map(w => { const s = m => Array.from({ length: 7 }, (_, i) => val(dayOf(w, i), m) || 0); const sum = m => s(m).reduce((a, b) => a + b, 0);
        return `<tr><td><span dir="ltr">${shortDate(w)} – ${shortDate(addDays(w, 6))}</span></td><td>${fmtN(sum("sessions"))}</td><td>${fmtN(sum("cases"))}</td><td>${fmtN(sum("noShow"))}</td><td>${fmtN(sum("doctors"))}</td><td>${fmtP(sum("noShow") / Math.max(1, sum("cases") + sum("noShow")))}</td></tr>`; }).join("")}
      </tbody></table></section>
    <div class="two-col">
      <section class="card block"><h3>المرضى الجداد كل شهر</h3><p class="hint">Outpatient · ${shortDate(regFrom())} أول شهر في السجل فأغلب مرضاه هيبانوا جداد.</p>
        ${R ? (mKeys.length ? `<div class="chart-box sm"><canvas id="wkNew"></canvas></div>` : "<p>لسه مفيش</p>") : `<p class="muted">بيحمّل السجل…</p>`}</section>
      <section class="card block"><h3>أكتر التشخيصات</h3>
        ${R ? (dTop.length ? `<div class="chart-box sm"><canvas id="wkDiag"></canvas></div>` : `<p class="muted">لسه مفيش تشخيصات مكتوبة. اكتب التشخيص من تاب الحالات («تفاصيل / تعديل») وهيظهر هنا.</p>`) : `<p class="muted">بيحمّل السجل…</p>`}</section>
    </div>`;
  el.querySelector("#wkDept").onchange = e => { wkc.dept = e.target.value; renderCharts(); };
  el.querySelector("#wkN").onchange = e => { wkc.weeks = +e.target.value; renderCharts(); };
  el.querySelectorAll("[data-wm]").forEach(b => b.onclick = () => { wkc.metric = b.dataset.wm; renderCharts(); });
  if (!reg.loaded) loadReg();
  if (!window.Chart) return;
  const C = window.Chart, grid = cssVar("--line");
  C.defaults.font.family = "IBM Plex Sans Arabic, system-ui, sans-serif"; C.defaults.color = cssVar("--text-2");
  const pal = ["#c9d6ea", "#9db5d9", "#6e93c6", "#3d6fb0", "#1d4f91", "#163c6e", "#2f9e44", "#eda100", "#e87ba4", "#6250d6", "#e34948", "#008300"];
  const base = { maintainAspectRatio: false, animation: { duration: 250 }, plugins: { legend: { labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { rtl: true, intersect: false, mode: "index" } } };
  const bar = { borderRadius: 4, borderSkipped: "start", maxBarThickness: 26 };
  const axes = { x: { grid: { display: false } }, y: { grid: { color: grid }, ticks: { precision: 0 }, beginAtZero: true } };
  const wl = w => `أسبوع ${shortDate(w)}`;
  const shade = i => pal[Math.max(0, 5 - (weeks.length - 1 - i))] || pal[0];          // older weeks lighter, this week navy
  wkc.charts.push(new C($("#wkDays"), { type: "bar", data: { labels: WEEK,
    datasets: weeks.map((w, i) => ({ label: wl(w), data: WEEK.map((_, j) => val(dayOf(w, j)) ?? 0), backgroundColor: shade(i), ...bar })) },
    options: { ...base, scales: axes } }));
  const tot = m => weeks.map(w => Array.from({ length: 7 }, (_, i) => val(dayOf(w, i), m) || 0).reduce((a, b) => a + b, 0));
  wkc.charts.push(new C($("#wkTot"), { type: "bar", data: { labels: weeks.map(wl), datasets: [
    { label: "الحالات", data: tot("cases"), backgroundColor: cssVar("--good"), ...bar, stack: "s" },
    { label: "كنسل / محضرش", data: tot("noShow"), backgroundColor: cssVar("--bad"), ...bar, stack: "s" }] },
    options: { ...base, scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, grid: { color: grid }, ticks: { precision: 0 } } } } }));
  if ($("#wkNew")) wkc.charts.push(new C($("#wkNew"), { type: "bar", data: { labels: mKeys.map(m => arDate(m + "-01", { month: "long", year: "numeric" })),
    datasets: [{ label: "مرضى جداد", data: mKeys.map(m => months[m]), backgroundColor: cssVar("--brand"), ...bar }] }, options: { ...base, scales: axes } }));
  if ($("#wkDiag")) wkc.charts.push(new C($("#wkDiag"), { type: "bar", data: { labels: dTop.map(d => d.label),
    datasets: [{ label: "مرضى", data: dTop.map(d => d.n), backgroundColor: "#6e93c6", ...bar }] },
    options: { ...base, indexAxis: "y", scales: { x: { grid: { color: grid }, ticks: { precision: 0 } }, y: { grid: { display: false } } } } }));
}

/* ---- extract data: one Excel file per subject ---- */
let xlsxP;
const loadXlsx = () => xlsxP ||= new Promise((res, rej) => {
  const sc = document.createElement("script");
  sc.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
  sc.onload = () => res(window.XLSX); sc.onerror = () => { xlsxP = null; rej(new Error("xlsx")); };
  document.head.appendChild(sc);
});
async function saveXlsx(file, sheets) {
  const X = await loadXlsx(), wb = X.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = X.utils.aoa_to_sheet(rows);
    ws["!cols"] = (rows[0] || []).map((_, i) => ({ wch: Math.min(45, Math.max(8, ...rows.slice(0, 300).map(r => String(r[i] ?? "").length + 2))) }));
    ws["!views"] = [{ RTL: false }];
    X.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  }
  X.writeFile(wb, file);
}
const exp = { from: "", to: "" };
const inRange = d => d >= exp.from && d <= exp.to;
const EXPORTS = {
  patients: { label: "سجل الحالات", icon: "🧑‍⚕️", desc: "كل مريض: الاسم، التليفون، التشخيص، رقم الزيارة، أول وآخر زيارة، فاضل كام على التجديد.", reg: true,
    run() {
      const { list } = buildReg();
      const rows = list.filter(p => p.visits.some(v => inRange(v.date)) || !p.visits.length).sort((a, b) => a.name.localeCompare(b.name, "ar"));
      return { Patients: [["Patient", "Phone", "Diagnosis", "Visits before the site (this approval)", "Visits counted", "Visit in current approval", "Visits booked", "Cancelled / no-show", "First visit", "Last visit", "Last doctor", "Group", "Visits left", "Approval started", "Approvals", "Renewed approvals (start dates)", "Note"],
        ...rows.map(p => [p.name, p.phone, p.diagnosis, p.before, p.days.length, p.total, p.visits.length, p.visits.filter(v => v.status === "cancel" || v.status === "noshow").length,
          p.first?.date || "", p.last?.date || "", p.last?.doctor || "", p.last?.sub || "", leftOf(p.total), p.cyc, p.cycles.length, Object.keys(p.renewed).filter(k => k.includes("-")).sort().join(", "), p.note])] };
    } },
  sessions: { label: "كل الجلسات بالأرقام", icon: "📋", desc: "كل حجز Outpatient: اليوم، الساعة، الدكتور، المريض، العلاج، حضر ولا لأ، ورقم الزيارة.", reg: true,
    run() {
      const { visits, byPid } = buildReg();
      const rows = visits.filter(v => inRange(v.date)).sort((a, b) => a.date.localeCompare(b.date) || a.doctor.localeCompare(b.doctor) || a.start.localeCompare(b.start));
      return { Sessions: [["Date", "Time", "Doctor", "Group", "Patient", "Phone", "Diagnosis", "Treatment", "Minutes", "Units", "Status", "Sheet colour", "Visit in approval", "Approval started"],
        ...rows.map(v => { const p = byPid[v.pid]; return [v.date, v.start, v.doctor, v.sub, p.name, p.phone, p.diagnosis, v.s.details || "", v.s.minutes || "", v.s.units || 1,
          v.skipped ? "left out" : { came: "Attended", noshow: "No-show", cancel: "Cancelled", booked: "Not marked" }[v.status], v.s.sheet || "", v.n ?? "", v.cyc]; })] };
    } },
  renewals: { label: "التجديدات", icon: "🔁", desc: "الحالات اللي قربت أو وصلت آخر الموافقة (12 زيارة): اتجددت ولا لسه.", reg: true,
    run() {
      return { Renewals: [["Date", "Time", "Patient", "Phone", "Diagnosis", "Visit in approval", "Approval started", "Doctor", "Renewed", "Renewed on"],
        ...regRenewals().filter(r => inRange(r.v.date)).reverse().map(({ v, p, done, key }) => [v.date, v.start, p.name, p.phone, p.diagnosis, v.n, key, v.doctor, done ? "Yes" : "No", p.renewed[key] || ""])] };
    } },
  doctors: { label: "إحصائيات الدكاترة", icon: "👩‍⚕️", desc: "لكل دكتور: الأيام، الجلسات، الحالات، الكنسل، البنفسجي والأصفر — حسب الجدول وحسب الدكاترة.",
    run() {
      const out = {};
      for (const [src, title] of [["sheet", "By sheet"], ["doctors", "By doctors"]]) {
        const keep = state.source; state.source = src;
        const rows = rowsIn({ from: exp.from, to: exp.to }); state.source = keep;
        const by = [...groupBy(rows, r => r.id + "|" + r.dept).values()].map(rs => ({ r: rs[0], a: agg(rs) }))
          .sort((x, y) => x.r.dept.localeCompare(y.r.dept) || y.a.sessions - x.a.sessions);
        out[title] = [["Doctor", "Department", "Group", "Days", "Shifts", "Sessions", "Cases", "Cancelled patients", "No-show / cancelled", "Cancelled sessions", "Cancel rate", "Purple sessions", "Yellow (inpatient) sessions", "Service"],
          ...by.map(({ r, a }) => [r.name, r.dept, r.sub, a.nDays, a.shifts, a.sessions, a.cases, a.noShowPeople, a.noShow, a.noShowSessions, fmtP(a.rate), a.purple, a.yellow, a.treatTotal])];
      }
      return out;
    } },
  depts: { label: "الأقسام بالأيام", icon: "🏥", desc: "لكل قسم: إجمالي الفترة، وكل يوم لوحده، وأنواع العلاج.",
    run() {
      const keep = state.source; state.source = "sheet";
      const rows = rowsIn({ from: exp.from, to: exp.to }); state.source = keep;
      const deps = [...groupBy(rows, r => r.dept).entries()].map(([k, rs]) => [k, agg(rs)]).sort((a, b) => b[1].sessions - a[1].sessions);
      const days = [...groupBy(rows, r => r.date + "|" + r.dept).entries()].map(([k, rs]) => [...k.split("|"), agg(rs)]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
      const tAll = agg(rows).treat;
      return {
        Departments: [["Department", "Shifts", "Days", "Sessions", "Cases", "Cancelled patients", "Cancelled", "Cancelled sessions", "Cancel rate", "Purple", "Yellow (inpatient)", "Service"],
          ...deps.map(([k, a]) => [k, a.shifts, a.nDays, a.sessions, a.cases, a.noShowPeople, a.noShow, a.noShowSessions, fmtP(a.rate), a.purple, a.yellow, a.treatTotal])],
        "By day": [["Date", "Department", "Shifts", "Sessions", "Cases", "Cancelled"], ...days.map(([d, k, a]) => [d, k, a.shifts, a.sessions, a.cases, a.noShow])],
        Service: [["Service", "Count"], ...Object.entries(tAll).sort((a, b) => b[1] - a[1])],
      };
    } },
};
async function runExport(k) {
  const x = EXPORTS[k];
  if (x.reg && !reg.loaded) { await loadReg(); if (!reg.loaded) return; }
  try { await saveXlsx(`${k}_${exp.from}_${exp.to}.xlsx`, x.run()); }
  catch (e) { console.error(e); toast("محصلش تحميل الملف — اتأكد من النت وجرّب تاني"); }
}
function renderExport() {
  const el = $("#view-export");
  if (!canView("export")) return adminOnly(el);
  const t = cairoNow().date;
  exp.from ||= regFrom() > monthStart(t) ? regFrom() : monthStart(t); exp.to ||= t;
  el.innerHTML = `<div class="card filters"><div class="filter-row">
      <b>الفترة:</b>
      <label class="field">من <input type="date" id="expFrom" value="${exp.from}"></label>
      <label class="field">لحد <input type="date" id="expTo" value="${exp.to}"></label>
      <div class="chips">${[["m", "الشهر ده"], ["l", "الشهر اللي فات"], ["r", "من أول السجل"]].map(([k, l]) => `<button class="chip" data-ep="${k}">${l}</button>`).join("")}</div>
      <button class="primary" id="expAll" style="margin-inline-start:auto">⬇ نزّل الملفات كلها</button></div></div>
    <div class="export-grid">${Object.entries(EXPORTS).map(([k, x]) => `<div class="card export-card">
      <div class="ic">${x.icon}</div><h3>${x.label}</h3><p>${x.desc}</p>
      ${x.reg ? `<small class="muted">${state.viewer ? esc(VIEWERS[state.viewer].label) : "Outpatient"} · من ${shortDate(regFrom())}</small>` : `<small class="muted">من الأيام اللي دخلت الإحصائيات</small>`}
      <button class="ghost" data-exp="${k}">⬇ Excel</button></div>`).join("")}</div>`;
  const set = (f, to) => { exp.from = f; exp.to = to; renderExport(); };
  el.querySelector("#expFrom").onchange = e => { exp.from = e.target.value; };
  el.querySelector("#expTo").onchange = e => { exp.to = e.target.value; };
  el.querySelectorAll("[data-ep]").forEach(b => b.onclick = () => {
    const k = b.dataset.ep;
    if (k === "m") set(monthStart(t), t);
    else if (k === "l") { const l = addDays(monthStart(t), -1); set(monthStart(l), l); }
    else set(regFrom(), t);
  });
  el.querySelectorAll("[data-exp]").forEach(b => b.onclick = () => runExport(b.dataset.exp));
  el.querySelector("#expAll").onclick = async () => { for (const k of Object.keys(EXPORTS)) { await runExport(k); await new Promise(r => setTimeout(r, 700)); } };
}

/* ---- management: every admin setting in one place ---- */
function renderManage() {
  const el = $("#view-manage");
  if (!state.admin) return adminOnly(el);
  const s = state.settings, nDept = Object.keys(s.depts || {}).length, made = Object.keys(s.viewers || {}).length;
  const card = (id, icon, title, desc, btn) => `<div class="card manage-card"><div class="ic">${icon}</div><div class="tx"><h3>${title}</h3><p>${desc}</p></div><button class="ghost" id="${id}">${btn}</button></div>`;
  el.innerHTML = `<div class="manage-grid">
    ${card("mDepts", "🎨", "الأقسام وألوانها", `${nDept} قسم. الدكتور بيتحط في قسمه من فوق عموده في تاب اليوم.`, "عدّل الأقسام")}
    ${card("mAcct", "👥", "حسابات الأقسام", `${made} حساب معمول. كل حساب بيشوف إحصائيات قسمه بس.`, "الحسابات والباسوردات")}
    ${card("mAdminPw", "🔒", "باسورد الأدمن", `غيّر باسورد الحساب اللي إنت داخل بيه (${state.adminEmail === ADMIN2_EMAIL ? "الأدمن 2" : "الأدمن"}). محتاج الباسورد الحالي.`, "غيّر الباسورد")}
    ${card("mAdmin2", "👤", "الأدمن 2", s.admin2Uid ? "حساب أدمن تاني بباسورد لوحده، نفس الصلاحيات. ✓ معمول" : "اعمل دخول أدمن تاني بباسورد مختلف (نفس الصلاحيات).", s.admin2Uid ? "غيّر باسورده" : "اعمله")}
    ${card("mDcode", "🔑", "كود الدكاترة", `التشخيص باين للكل، والكود للكتابة والتعديل بس. الكود دلوقتي: <b>${esc(doctorCode())}</b>`, "غيّر الكود")}
    ${card("mNotices", "📢", "الإعلانات", `${(s.notices || []).length} إعلان باين للدكاترة فوق الجدول.`, "اكتب / امسح إعلان")}
    ${card("mShowAll", s.showAll !== false ? "👁" : "🙈", "عرض الجدول للدكاترة", s.showAll !== false ? "دلوقتي: الجدول كله باين للكل." : "دلوقتي: كل دكتور بيختار اسمه ويشوف جدوله بس. (إنت كأدمن بتشوف الكل، وفي «اليوم» زرار «شوف زي الدكتور».)", s.showAll !== false ? "خلّي كل دكتور يشوف جدوله بس" : "اعرض الجدول كله")}
    ${card("mSrc", "🔗", "لينك شيت السكرتارية", "لو الملف أو اللينك اتغير، حط الجديد هنا.", "عدّل اللينك")}
    ${card("mRefresh", "🔄", "حدّث من الشيت", `يقرا الشيت تاني لأي يوم في الشهر (خلال 5–10 دقايق). ${refreshStatus()}`, "حدّث")}
    ${card("mDelete", "🗑", "مسح داتا", "يمسح أيام من الجدول والإحصائيات. المسح مش بيرجع.", "مسح أيام")}
  </div>`;
  el.querySelector("#mDepts").onclick = manageDepts;
  el.querySelector("#mAcct").onclick = manageAccounts;
  el.querySelector("#mAdminPw").onclick = changeAdminPassword;
  el.querySelector("#mAdmin2").onclick = manageAdmin2;
  el.querySelector("#mNotices").onclick = manageNotices;
  el.querySelector("#mDcode").onclick = manageDoctorCode;
  el.querySelector("#mSrc").onclick = editSource;
  el.querySelector("#mRefresh").onclick = askRefresh;
  el.querySelector("#mDelete").onclick = deleteData;
  el.querySelector("#mShowAll").onclick = async () => {
    const on = state.settings.showAll === false;
    await saveSettings({ showAll: on });
    state.asDoctor = !on;
    toast(on ? "الجدول كله بقى باين للكل" : "كل دكتور هيختار اسمه ويشوف جدوله بس — افتح «اليوم» وهتلاقي زرار «شوف زي الدكتور»");
  };
}

/* ---- a 2nd sideways scrollbar on top of wide tables and the schedule (no need to scroll down to the end) ---- */
function addTopBars() {
  document.querySelectorAll(".hbar").forEach(b => { if (!b.nextElementSibling?.matches(".board, .table-wrap")) b.remove(); });
  document.querySelectorAll("main .board, main .table-wrap").forEach(el => {
    if (el.previousElementSibling?.classList.contains("hbar")) return;
    const bar = document.createElement("div"); bar.className = "hbar"; bar.innerHTML = "<div></div>";
    el.before(bar);
    const fit = () => { bar.firstChild.style.width = el.scrollWidth + "px"; bar.classList.toggle("off", el.scrollWidth <= el.clientWidth + 2); };
    bar.addEventListener("scroll", () => { if (el.scrollLeft !== bar.scrollLeft) el.scrollLeft = bar.scrollLeft; });
    el.addEventListener("scroll", () => { if (bar.scrollLeft !== el.scrollLeft) bar.scrollLeft = el.scrollLeft; });
    const ro = new ResizeObserver(fit); ro.observe(el); if (el.firstElementChild) ro.observe(el.firstElementChild);
    fit();
  });
}
{
  let queued = false;
  new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; addTopBars(); }); } })
    .observe(document.querySelector("main"), { childList: true, subtree: true });
  const hdr = () => document.documentElement.style.setProperty("--hdr", (document.querySelector(".top")?.offsetHeight || 0) + "px");
  addEventListener("resize", hdr); hdr();
}

/* ---------------- diagnoses + notes (doctors with the code, and the admin) ---------------- */
// the patient's key (pk) comes from the importer on each session; the phone never reaches this page
function watchDx() {
  if (state.unsubDx) { state.unsubDx(); state.unsubDx = null; }
  return new Promise(res => {
    let first = true;
    const done = () => { if (first) { first = false; res(); } };
    state.unsubDx = state.store.onDx(d => {
      state.dx = d; reg.data = null; done(); paintNoDx();
      if (state.view === "today") renderToday(); else if (["patients", "renewals", "absence", "charts"].includes(state.view)) render();
    }, () => { state.dx = null; done(); });
  });
}
const dxHTML = s => {
  const x = s.pk && state.dx?.[s.pk];
  if (!x || (!x.d && !x.n)) return "";
  return `<span class="dx" dir="auto" title="${esc(x.d || "")}">${esc(x.d || "")}${x.n ? " 📝" : ""}</span>`;
};
const dxSuggestions = () => [...new Map(Object.values(state.dx || {}).filter(x => x.d).map(x => [x.d.trim().toLowerCase(), x.d.trim()])).values()].sort();
// a simple doctors' code (the admin can change it): typed once on each phone, then the diagnoses show there
const doctorCode = () => String(state.settings.doctorCode || "2027");
const dxOk = () => state.admin || ls.get("dcode", "") === doctorCode();
async function ensureDoctor() {
  if (!state.unsubDx) await watchDx();
  if (dxOk()) return true;
  const d = await modal("🔑 كود الدكاترة", `<p style="font-size:13px;color:var(--text-2)">كتابة وتعديل التشخيص والنوت للدكاترة بس. اكتب الكود مرة واحدة على الموبايل ده.</p>
    <input id="dcode" type="password" inputmode="numeric" autocomplete="off" placeholder="الكود">`, { ok: "دخول" });
  if (!d) return false;
  if (d.querySelector("#dcode").value.trim() !== doctorCode()) { toast("الكود غلط"); return false; }
  ls.set("dcode", doctorCode()); toast("أهلاً ✓ تقدر تكتب وتعدّل من الموبايل ده");
  if (state.view === "today") renderToday();
  return true;
}
async function changeAdminPassword() {
  const d = await modal("🔒 باسورد الأدمن", `
    <input type="password" id="apOld" placeholder="الباسورد الحالي" autocomplete="current-password">
    <input type="password" id="apNew" placeholder="الباسورد الجديد (6 حروف أو أكتر)" autocomplete="new-password" style="margin-top:6px">
    <input type="password" id="apNew2" placeholder="اكتب الجديد تاني" autocomplete="new-password" style="margin-top:6px">`, { ok: "غيّر" });
  if (!d) return;
  const oldPw = d.querySelector("#apOld").value, pw = d.querySelector("#apNew").value;
  if (pw.length < 6) return toast("الباسورد الجديد لازم 6 حروف أو أكتر");
  if (pw !== d.querySelector("#apNew2").value) return toast("الباسورد الجديد مش زي بعضه في الخانتين");
  try { await state.store.changePassword(state.adminEmail || ADMIN_EMAIL, oldPw, pw); toast("اتغيّر ✓ — المرة الجاية ادخل بالباسورد الجديد"); }
  catch (e) { console.error(e); toast(/wrong|invalid|credential/i.test(String(e.code || e.message)) ? "الباسورد الحالي غلط" : "محصلش — جرّب تاني"); }
}
async function manageAdmin2() {
  const made = !!state.settings.admin2Uid;
  const d = await modal("👤 الأدمن 2", `
    <p style="font-size:13px;color:var(--text-2)">بيدخل من «دخول» ← «الأدمن 2»، وبيعمل كل حاجة الأدمن بيعملها.</p>
    ${made ? `<input type="password" id="a2Old" placeholder="باسورده الحالي (فاضي لو ناسيه)" autocomplete="off">` : ""}
    <input type="password" id="a2New" placeholder="الباسورد (6 حروف أو أكتر)" autocomplete="new-password" style="margin-top:6px">
    <input type="password" id="a2New2" placeholder="اكتبه تاني" autocomplete="new-password" style="margin-top:6px">
    ${made ? `<p style="font-size:12px;color:var(--text-3)">لو ناسي باسورده: امسح admin2 من Firebase (Authentication) وسيب «الحالي» فاضي.</p>` : ""}`, { ok: "احفظ" });
  if (!d) return;
  const old = made ? d.querySelector("#a2Old").value : "", pw = d.querySelector("#a2New").value;
  if (pw.length < 6) return toast("الباسورد لازم 6 حروف أو أكتر");
  if (pw !== d.querySelector("#a2New2").value) return toast("الباسورد مش زي بعضه في الخانتين");
  try {
    const uid = old ? await state.store.changePassword(ADMIN2_EMAIL, old, pw) : await state.store.createUser(ADMIN2_EMAIL, pw);
    await saveSettings({ admin2Uid: uid });
    toast(made && old ? "باسورد الأدمن 2 اتغيّر ✓" : "الأدمن 2 اتعمل ✓");
  } catch (e) {
    console.error(e);
    toast(old ? "الباسورد الحالي غلط" : e.code === "auth/email-already-in-use" ? "الحساب موجود في Firebase — امسحه من هناك الأول" : "محصلش — جرّب تاني");
  }
}
async function manageDoctorCode() {
  const d = await modal("🔑 كود الدكاترة", `<p style="font-size:13px;color:var(--text-2)">الدكاترة بيكتبوه مرة واحدة على الموبايل عشان يكتبوا ويعدّلوا التشخيص والنوت (القراية للكل). لو غيّرته، كل الموبايلات هتطلب الكود الجديد.</p>
    <p>الكود دلوقتي: <b>${esc(doctorCode())}</b></p>
    <input id="newCode" inputmode="numeric" autocomplete="off" placeholder="الكود الجديد (4 حروف أو أرقام أو أكتر)">`, { ok: "احفظ" });
  if (!d) return;
  const code = d.querySelector("#newCode").value.trim();
  if (code.length < 4) return toast("الكود لازم 4 حروف أو أرقام أو أكتر");
  await saveSettings({ doctorCode: code }); toast("الكود اتغير ✓"); render();
}
const dxWhen = x => x?.at ? `${esc(x.by || "")} · ${arDate(x.at.slice(0, 10), { day: "numeric", month: "short", year: "numeric" })}` : "";
async function openPatient(key, id) {
  const doc = state.day?.doctors?.[key], s = doc?.sessions?.find(x => x.id === id);
  if (!s) return;
  if (!state.unsubDx) await watchDx();
  if (!s.pk) return toast("المريض ده لسه ملوش رقم في السيستم — هيتظبط مع تحديث الشيت الجاي");
  const cur = state.dx?.[s.pk] || {};
  const log = await state.store.getDxLog(s.pk).catch(() => []);
  const old = log.filter(x => x.d).reverse();
  const history = old.length > 1 ? `<details style="margin-top:6px"><summary>التشخيصات اللي فاتت (${old.length})</summary>
      <table class="mini"><tbody>${old.map(x => `<tr><td>${esc(x.d)}</td><td class="muted">${dxWhen(x)}</td></tr>`).join("")}</tbody></table></details>` : "";
  if (!dxOk()) {                                   // reading is for everyone; writing needs the doctors' code
    const r = await modal(`🩺 ${s.patient}`, `
      <p class="hint">${esc(doc.name)} · <span dir="ltr">${fmtTime(toMin(s.start))} – ${fmtTime(toMin(s.end))}</span>${s.details ? " · " + esc(s.details) : ""}</p>
      <p><b>التشخيص:</b> ${cur.d ? esc(cur.d) : '<span class="muted">مفيش</span>'}</p>
      ${cur.n ? `<p class="ps-note"><b>نوت:</b> ${esc(cur.n)}</p>` : ""}
      ${cur.at ? `<p class="hint">آخر تعديل: ${dxWhen(cur)}</p>` : ""}${history}`, { ok: "✏️ اكتب / عدّل", cancel: "تمام" });
    if (!r || !(await ensureDoctor())) return;
    return openPatient(key, id);
  }
  const d = await modal(`🩺 ${s.patient}`, `
    <p class="hint">${esc(doc.name)} · <span dir="ltr">${fmtTime(toMin(s.start))} – ${fmtTime(toMin(s.end))}</span>${s.details ? " · " + esc(s.details) : ""}</p>
    <label class="field" style="display:block">التشخيص<input id="dxIn" list="dxList" value="${esc(cur.d || "")}" placeholder="اكتب التشخيص…" autocomplete="off" style="width:100%"></label>
    <datalist id="dxList">${dxSuggestions().map(x => `<option value="${esc(x)}">`).join("")}</datalist>
    <label class="field" style="display:block;margin-top:8px">نوت عن الحالة<textarea id="dxNote" rows="3" style="width:100%">${esc(cur.n || "")}</textarea></label>
    ${cur.at ? `<p class="hint">آخر تعديل: ${dxWhen(cur)}</p>` : ""}${history}`,
    { ok: "احفظ" });
  if (!d) return;
  const dx = d.querySelector("#dxIn").value.trim(), note = d.querySelector("#dxNote").value.trim();
  if (dx === (cur.d || "") && note === (cur.n || "")) return;
  const entry = { d: dx, n: note, nm: s.patient, at: new Date().toISOString(), by: state.admin ? "الأدمن" : (state.meName || doc.name) };
  try { await state.store.saveDx(s.pk, entry); toast("اتحفظ ✓"); }
  catch (e) { console.error(e); toast("محصلش الحفظ — جرّب تاني"); }
}
// search a patient by name: diagnosis + note, read only
async function searchPatients() {
  if (!state.unsubDx) await watchDx();
  const today = new Map();
  for (const d of doctorsOf(state.day || { doctors: {} })) for (const s of d.sessions || []) if (s.pk && !today.has(s.pk)) today.set(s.pk, s.patient);
  const shown = modal("🔍 بحث عن مريض", `<input id="psq" placeholder="اكتب اسم المريض…" autocomplete="off"><div id="psr" class="ps-res"></div>`, { ok: "تمام", cancel: "" });
  const dlg = $("#modal"), q = dlg.querySelector("#psq"), out = dlg.querySelector("#psr");
  const run = () => {
    const k = nameKey(q.value);
    if (k.length < 2) { out.innerHTML = `<p class="muted">اكتب حرفين أو أكتر من الاسم.</p>`; return; }
    const hits = new Map();
    for (const [pk, x] of Object.entries(state.dx || {})) if (x.nm && nameKey(x.nm).includes(k)) hits.set(pk, { nm: x.nm, x });
    for (const [pk, nm] of today) if (!hits.has(pk) && nameKey(nm).includes(k)) hits.set(pk, { nm, x: null });
    const list = [...hits.values()].sort((a, b) => a.nm.localeCompare(b.nm, "ar")).slice(0, 40);
    out.innerHTML = list.length ? list.map(({ nm, x }) => `<div class="ps-item"><b>${esc(nm)}</b>
        <div>${x?.d ? `🩺 ${esc(x.d)}` : `<span class="muted">مفيش تشخيص</span>`}</div>
        ${x?.n ? `<div class="ps-note">📝 ${esc(x.n)}</div>` : ""}${x?.at ? `<small class="muted">${dxWhen(x)}</small>` : ""}</div>`).join("")
      : `<p class="muted">ملقتش مريض بالاسم ده.</p>`;
  };
  q.oninput = run; run(); setTimeout(() => q.focus(), 50);
  await shown;
}
// tap = mark (as before); long press or right click = the patient's details
function bindPress(b, tap, long) {
  let t = null, fired = false, sx = 0, sy = 0;
  const cancel = () => clearTimeout(t);
  b.addEventListener("pointerdown", e => { fired = false; sx = e.clientX; sy = e.clientY; cancel(); t = setTimeout(() => { fired = true; long(); }, 550); });
  b.addEventListener("pointerup", cancel); b.addEventListener("pointerleave", cancel); b.addEventListener("pointercancel", cancel);
  b.addEventListener("pointermove", e => { if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 10) cancel(); });
  b.addEventListener("contextmenu", e => { e.preventDefault(); cancel(); if (!fired) { fired = true; long(); } });
  b.onclick = () => { if (fired) { fired = false; return; } tap(); };
}
/* ---------------- boot ---------------- */
(async function boot() {
  state.store = await createStore();
  $("#demoTag").hidden = !state.store.demo;
  state.store.onAuth(user => {
    state.admin = !!user && (user.email === ADMIN_EMAIL || user.email === ADMIN2_EMAIL);
    state.adminEmail = state.admin ? user.email : "";
    state.viewer = (user && Object.keys(VIEWERS).find(k => VIEWERS[k].email === user.email)) || null;
    reg.loaded = false; reg.data = null; reg.failed = false;          // the cases register depends on who is signed in
    const can = canStats();
    $("#adminBtn").classList.toggle("on", can);
    $("#adminBtn").textContent = state.admin ? "🔓 أدمن" : state.viewer ? `🔓 ${VIEWERS[state.viewer].label}` : "🔒 دخول";
    document.querySelectorAll('.tabs [data-view="stats"], .tabs [data-view="analysis"]').forEach(b => b.hidden = !can);
    const noCmp = !!(state.viewer && VIEWERS[state.viewer].noCompare);
    document.querySelectorAll('.tabs [data-view="analysis"]').forEach(b => b.hidden = !can || noCmp);
    if (noCmp && state.view === "analysis") { setView("stats"); return; }
    document.querySelectorAll(".tabs [data-admin]").forEach(b => b.hidden = !canView(b.dataset.view));   // patients, renewals, export, management
    if (ADMIN_VIEWS.includes(state.view) && !canView(state.view)) { setView(can ? "stats" : "today"); return; }
    document.querySelector(".tabs").classList.toggle("solo", !can);
    if (state.viewer) state.rep.dept = "all";
    if (!state.unsubDx) watchDx();
    if (can && !state.unsubStats) {
      state.unsubStats = state.store.onStats(st => { state.stats = st; if (state.view !== "today") render(); else renderToday(); });
    }
    if (!can) {
      if (state.unsubStats) { state.unsubStats(); state.unsubStats = null; }
      state.stats = [];
      state.override = false; followPick();
      if (state.view !== "today") { setView("today"); return; }
    }
    render();
  });
  state.store.onSettings(s => { state.settings = { depts: {}, assign: {}, subs: {}, ...s }; render(); });
  const askedView = new URLSearchParams(location.search).get("view");  // ?view=stats|analysis (admin)
  if (canStats() && ["stats", "analysis"].includes(askedView)) setView(askedView);
  if (ADMIN_VIEWS.includes(askedView) && (state.admin || !state.store.demo)) setView(askedView);   // sign-in check comes later live
  const askedDay = new URLSearchParams(location.search).get("day");   // ?day=YYYY-MM-DD opens that day
  if (/^\d{4}-\d{2}-\d{2}$/.test(askedDay || "")) { state.override = true; watchDay(askedDay); }
  state.store.onOpenDays(onOpenDays);
  setInterval(followPick, 30000);          // midnight / 9 AM roll-over while the page stays open
  render();
})();
