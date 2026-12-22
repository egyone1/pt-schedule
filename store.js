// Data layer: Firebase (live) or localStorage (demo, when config.js has no apiKey).
import { firebaseConfig } from "./config.js?v=66";

// Treatment codes the secretaries write in a booking ("mt+es+us", "mt*2", "hot mgt") -> one name each.
// Keep in step with importer/codes.py (same list, same rules).
const TREATMENTS = {
  mt: "MT", es: "ES", us: "US", ex: "EX", laser: "Laser", "scanner laser": "Laser", shockwave: "Shockwave", shock: "Shockwave",
  "hot mgt": "Hot pack / Magnet", hotmgt: "Hot pack / Magnet", mgt: "Hot pack / Magnet", hotpak: "Hot pack / Magnet", "hot pack": "Hot pack / Magnet",
  balance: "Balance", gait: "Gait", pb: "PB", schroth: "Schroth", scroth: "Schroth", shroth: "Schroth",
  aq: "Aqua", ot: "OT", mld: "MLD", bandage: "Bandaging", bandaging: "Bandaging", comp: "Compression", pressure: "Compression",
  "lymph press": "Compression", pneumatic: "Compression", lmd: "MLD", chest: "Chest", tilt: "Tilt table", thera: "Thera", wb: "WB", standing: "Standing",
  biofeedback: "Biofeedback", "biofeed back": "Biofeedback", bladder: "Bladder rehab", speech: "Speech", release: "Release",
  bibatron: "Bibatron", tecar: "Tecar", traction: "Traction",
};
export function treatmentsOf(details) {
  const out = {};
  for (const part of String(details || "").toLowerCase().split(/[+·,/\n]/)) {
    const times = /[*x×]\s*2|2\s*[*x×]|^\s*2\s*[a-z]|[a-z]\s*2\s*$/.test(part) ? 2 : 1;   // mt*2, mtx2, 2mt, mt2
    const key = part.replace(/[*x×]?\s*\d+|\d+\s*[*x×]/g, "").replace(/^[\s*"']+|[\s*"']+$/g, "");
    const name = TREATMENTS[key];
    if (name) out[name] = (out[name] || 0) + times;
  }
  return out;
}
const addTreat = (into, sessions) => {
  // the importer saves what it understood on each session (typos, other spellings); older sessions: read here
  for (const s of sessions) for (const [t, n] of Object.entries(s.treat || treatmentsOf(s.details))) into[t] = (into[t] || 0) + n;
  return into;
};

// minutes from a doctor's first session to the end of the last one (cancelled ones too: the doctor was there)
const toMin = t => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || "")); return m ? +m[1] * 60 + +m[2] : null; };
export function spanOf(ss) {
  const a = ss.map(s => toMin(s.start)).filter(x => x != null), b = ss.map(s => toMin(s.end || s.start)).filter(x => x != null);
  return a.length && b.length ? Math.max(0, Math.max(...b) - Math.min(...a)) : 0;
}

// a patient's name as one key (spelling of alef / taa marbuta / yaa, numbers and signs ignored) - to count people once
export const nameKey = n => String(n || "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
  .replace(/[^\p{L}]+/gu, " ").trim().toLowerCase();
const whoOf = ss => [...new Set(ss.map(s => nameKey(s.patient)).filter(Boolean))];
const unitsOf = ss => ss.reduce((a, s) => a + (s.units || 1), 0);

// Two views of one day: what the doctors marked, and what the booking sheet shows (red = cancelled).
export function summarize(day) {
  const out = {};
  for (const [key, d] of Object.entries(day.doctors || {})) {
    if (!d.name) continue;                              // leftover of a moved column, not a doctor
    const ss = d.sessions || [];
    const came = ss.filter(s => s.status === 1), sheetCame = ss.filter(s => s.sheet !== "red");
    out[key] = {
      name: d.name,
      section: d.section || "",
      sub: d.sub || "",
      submitted: !!d.submitted,
      booked: ss.reduce((a, s) => a + (s.units || 1), 0),
      span: spanOf(ss),
      attended: came.reduce((a, s) => a + (s.units || 1), 0),
      cases: came.length,
      noShow: ss.filter(s => s.status === 2).length,
      noShowSessions: unitsOf(ss.filter(s => s.status === 2)),
      noShowWho: whoOf(ss.filter(s => s.status === 2)),
      unmarked: ss.filter(s => !s.status).length,
      treat: addTreat({}, came),
      sheet: {
        sessions: sheetCame.reduce((a, s) => a + (s.units || 1), 0),
        cases: sheetCame.length,
        cancelled: ss.filter(s => s.sheet === "red").length,
        cancelledSessions: unitsOf(ss.filter(s => s.sheet === "red")),
        cancelledWho: whoOf(ss.filter(s => s.sheet === "red")),
        purple: ss.filter(s => s.sheet === "purple").reduce((a, s) => a + (s.units || 1), 0),   // purple cells
        yellow: ss.filter(s => s.sheet === "yellow").reduce((a, s) => a + (s.units || 1), 0),   // inpatient patients
        treat: addTreat({}, sheetCame),
      },
    };
  }
  return out;
}

const allSubmitted = day => Object.values(day.doctors || {}).every(d => d.submitted);
const nowIso = () => new Date().toISOString();

/* ---------------- Firebase ---------------- */
async function firebaseStore() {
  const V = "10.14.1";
  const { initializeApp } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
  const fs = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`);
  const au = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`);
  const app = initializeApp(firebaseConfig);
  const db = fs.getFirestore(app);
  const auth = au.getAuth(app);
  const dayRef = date => fs.doc(db, "days", date);
  let accAuth = null;
  const accounts = () => accAuth || (accAuth = au.getAuth(initializeApp(firebaseConfig, "accounts")));

  return {
    demo: false,
    onAuth: cb => au.onAuthStateChanged(auth, u => cb(u ? { email: u.email, uid: u.uid, anon: u.isAnonymous } : null)),
    // doctors: the code (kept in private/doctorCode) opens the diagnoses on this device; a new code locks every device again
    async doctorUnlock(code) {
      if (!auth.currentUser) await au.signInAnonymously(auth);
      try { await fs.setDoc(fs.doc(db, "doctorAccess", auth.currentUser.uid), { code: String(code), at: nowIso() }); return true; }
      catch (e) { console.warn(e); return false; }
    },
    // diagnoses + notes: one document, a field per patient key (pk) - one read for the whole schedule
    onDx: (cb, err) => fs.onSnapshot(fs.doc(db, "dx", "all"), s => cb(s.exists() ? s.data() : {}), e => err && err(e)),
    async saveDx(pk, entry) {
      const ref = fs.doc(db, "dx", "all");
      try { await fs.updateDoc(ref, new fs.FieldPath(pk), entry); }
      catch (e) { if (e.code === "not-found") await fs.setDoc(ref, { [pk]: entry }); else throw e; }
      await fs.setDoc(fs.doc(db, "dxlog", pk), { items: fs.arrayUnion(entry) }, { merge: true });
    },
    getDxLog: async pk => { const x = await fs.getDoc(fs.doc(db, "dxlog", pk)); return x.exists() ? x.data().items || [] : []; },
    getDoctorCode: async () => { const x = await fs.getDoc(fs.doc(db, "private", "doctorCode")); return x.exists() ? x.data().code || "" : ""; },
    setDoctorCode: code => fs.setDoc(fs.doc(db, "private", "doctorCode"), { code: String(code), at: nowIso() }),
    login: (email, pw) => au.signInWithEmailAndPassword(auth, email, pw),
    logout: () => au.signOut(auth),
    // department accounts, made by the admin through a second app instance (the admin stays signed in)
    async createUser(email, pw) {
      const a = accounts();
      const c = await au.createUserWithEmailAndPassword(a, email, pw);
      const uid = c.user.uid; await au.signOut(a); return uid;
    },
    async changePassword(email, oldPw, newPw) {
      const a = accounts();
      const c = await au.signInWithEmailAndPassword(a, email, oldPw);
      await au.updatePassword(c.user, newPw);
      const uid = c.user.uid; await au.signOut(a); return uid;
    },

    onOpenDays(cb) {
      return fs.onSnapshot(fs.query(fs.collection(db, "days"), fs.where("status", "==", "open")),
        snap => cb(snap.docs.map(d => d.data()).sort((a, b) => b.date.localeCompare(a.date))));
    },
    onDay(date, cb) {
      return fs.onSnapshot(dayRef(date), s => cb(s.exists() ? s.data() : null));
    },
    onStats(cb) {
      return fs.onSnapshot(fs.collection(db, "stats"), snap => cb(snap.docs.map(d => d.data())));
    },
    onSettings(cb) {
      return fs.onSnapshot(fs.doc(db, "settings", "departments"), s => cb(s.exists() ? s.data() : {}));
    },
    saveSettings: data => fs.setDoc(fs.doc(db, "settings", "departments"), data),
    // sheet link + last import result (admin only - the sheet has patient phone numbers)
    getSource: async () => { const x = await fs.getDoc(fs.doc(db, "private", "source")); return x.exists() ? x.data() : {}; },
    saveSource: url => fs.setDoc(fs.doc(db, "private", "source"), { shareUrl: url, changedAt: nowIso() }, { merge: true }),
    // admin: ask the importer to re-read the sheet for these days (picked up within ~10 minutes)
    requestRefresh: dates => fs.setDoc(fs.doc(db, "private", "refresh"), { requestedAt: nowIso(), dates }, { merge: true }),
    onRefresh: cb => fs.onSnapshot(fs.doc(db, "private", "refresh"), s => cb(s.exists() ? s.data() : {}), () => cb({})),
    // patients register (admin): the days from the start date + the phone numbers kept apart by the importer
    async loadRegister(from) {
      const days = (await fs.getDocs(fs.query(fs.collection(db, "days"), fs.where("date", ">=", from)))).docs.map(d => d.data());
      const ph = (await fs.getDocs(fs.collection(db, "phones")).catch(() => ({ docs: [] }))).docs.map(d => d.data());
      return { days, phones: Object.fromEntries(ph.filter(x => x.date >= from).map(x => [x.date, x.byId || {}])) };
    },
    onPatients: cb => fs.onSnapshot(fs.collection(db, "patients"), snap => cb(Object.fromEntries(snap.docs.map(d => [d.id, d.data()]))), () => cb({})),
    // mergeFields: the fields written replace what was there (a map like "skip" must lose unticked visits)
    savePatient: (pid, data) => fs.setDoc(fs.doc(db, "patients", pid), { ...data, at: nowIso() }, { mergeFields: [...Object.keys(data), "at"] }),
    async setSessions(date, key, sessions, dayClosed) {
      // only into a column that is still there: after a sheet update a doctor can move to another column,
      // and a write to the old one would leave a doctor without a name (that broke the 9 PM read)
      await fs.runTransaction(db, async tx => {
        const snap = await tx.get(dayRef(date));
        const day = snap.data();
        if (!day?.doctors?.[key]?.name) throw Object.assign(new Error("column moved"), { code: "moved" });
        tx.update(dayRef(date), { [`doctors.${key}.sessions`]: sessions, updatedAt: nowIso() });
        // once the day is closed or after the 9 PM read the totals follow every mark - in the same
        // transaction, so two quick taps can't leave the totals one mark behind (seen 14, 15, 20 Dec)
        if (day.status === "closed" || day.finalAt) {
          day.doctors[key].sessions = sessions;
          tx.set(fs.doc(db, "stats", date), { date, doctors: summarize(day) });
        }
      });
    },
    async setSubmitted(date, key, value) {
      // returns true when this submit closed the day
      return fs.runTransaction(db, async tx => {
        const snap = await tx.get(dayRef(date));
        const day = snap.data();
        if (!day?.doctors?.[key]?.name) throw Object.assign(new Error("column moved"), { code: "moved" });
        day.doctors[key].submitted = value;
        const patch = { [`doctors.${key}.submitted`]: value, [`doctors.${key}.submittedAt`]: value ? nowIso() : null };
        if (value) patch[`doctors.${key}.changedAt`] = null;      // re-submitted -> warning done
        let closed = false;
        // the day is NOT closed when everyone submitted: it stays open to the end of the month (doctors can
        // take a Submit back to edit); the new month closes it
        if (closed || day.status === "closed" || day.finalAt)      // after the 9 PM read the day is in the statistics
          tx.set(fs.doc(db, "stats", date), { date, doctors: summarize(day) });
        tx.update(dayRef(date), patch);
        return closed;
      });
    },
    async setStatus(date, status) {
      const snap = await fs.getDoc(dayRef(date));
      const day = snap.data();
      const batch = fs.writeBatch(db);
      batch.update(dayRef(date), { status, closedAt: status === "closed" ? nowIso() : null });
      if (status === "closed") batch.set(fs.doc(db, "stats", date), { date, doctors: summarize(day) });
      await batch.commit();
    },
    async deleteDays(dates) {
      for (let i = 0; i < dates.length; i += 200) {
        const batch = fs.writeBatch(db);
        for (const d of dates.slice(i, i + 200)) { batch.delete(dayRef(d)); batch.delete(fs.doc(db, "stats", d)); }
        await batch.commit();
      }
    },
    async _restat(date) {
      const snap = await fs.getDoc(dayRef(date));
      const day = snap.data();
      if (day && (day.status === "closed" || day.finalAt))
        await fs.setDoc(fs.doc(db, "stats", date), { date, doctors: summarize(day) });
    },
  };
}

/* ---------------- Demo (localStorage) ---------------- */
async function demoStore() {
  const KEY = "pt-schedule-demo";
  let data;
  try { data = JSON.parse(localStorage.getItem(KEY)); } catch { data = null; }
  if (!data) {
    try { data = await (await fetch("demo/seed.json")).json(); } catch { data = { days: {}, stats: {} }; }
  }
  const subs = new Set();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {} subs.forEach(f => f()); };
  const sub = f => { subs.add(f); f(); return () => subs.delete(f); };
  const clone = o => JSON.parse(JSON.stringify(o));
  // demo only: ?demo&admin starts as admin; any account signs in with the password "demo" (or the one set)
  let user = new URLSearchParams(location.search).has("admin") ? { email: "admin@cleo-pt-schedule.app", uid: "demo-admin" } : null;
  const authSubs = new Set(), pws = data.demoPws || (data.demoPws = {});

  return {
    demo: true,
    onAuth: cb => { authSubs.add(cb); cb(user); return () => authSubs.delete(cb); },
    async doctorUnlock(code) { const ok = String(code) === String(data.doctorCode || "demo"); if (ok) { data.doctorOk = true; save(); } return ok; },
    onDx: cb => sub(() => cb(clone(data.dx || {}))),
    async saveDx(pk, entry) { (data.dx ||= {})[pk] = entry; ((data.dxlog ||= {})[pk] ||= []).push(entry); save(); },
    getDxLog: async pk => clone((data.dxlog || {})[pk] || []),
    getDoctorCode: async () => data.doctorCode || "demo",
    async setDoctorCode(code) { data.doctorCode = String(code); data.doctorOk = false; save(); },
    login: async (email, pw) => {
      if (pw !== (pws[email] || "demo")) throw new Error("wrong");
      user = { email, uid: "demo-" + email }; authSubs.forEach(f => f(user));
    },
    logout: async () => { user = null; authSubs.forEach(f => f(null)); },
    async createUser(email, pw) { pws[email] = pw; save(); return "demo-" + email; },
    async changePassword(email, oldPw, newPw) {
      if (oldPw !== (pws[email] || "demo")) throw new Error("wrong"); pws[email] = newPw; save(); return "demo-" + email;
    },
    onOpenDays: cb => sub(() => cb(Object.values(data.days).filter(d => d.status === "open").map(clone)
      .sort((a, b) => b.date.localeCompare(a.date)))),
    onDay: (date, cb) => sub(() => cb(data.days[date] ? clone(data.days[date]) : null)),
    onStats: cb => sub(() => cb(Object.values(data.stats).map(clone))),
    onSettings: cb => sub(() => cb(clone(data.settings || {}))),
    async saveSettings(s) { data.settings = s; save(); },
    getSource: async () => ({ ...(data.source || {}) }),
    async requestRefresh(dates) { data.refresh = { requestedAt: nowIso(), dates }; save(); },
    onRefresh: cb => sub(() => cb({ ...(data.refresh || {}) })),
    async loadRegister(from) {
      return { days: Object.values(data.days).filter(d => d.date >= from).map(clone), phones: clone(data.phones || {}) };
    },
    onPatients: cb => sub(() => cb(clone(data.patients || {}))),
    async savePatient(pid, p) { data.patients = data.patients || {}; data.patients[pid] = { ...(data.patients[pid] || {}), ...p, at: nowIso() }; save(); },
    async saveSource(url) { data.source = { ...(data.source || {}), shareUrl: url, changedAt: nowIso() }; save(); },
    async setSessions(date, key, sessions) {
      const day = data.days[date];
      day.doctors[key].sessions = sessions;
      if (day.status === "closed") data.stats[date] = { date, doctors: summarize(day) };
      save();
    },
    async setSubmitted(date, key, value) {
      const day = data.days[date];
      day.doctors[key].submitted = value;
      let closed = false;
      // stays open to the end of the month (see the Firebase store)
      if (day.status === "closed") data.stats[date] = { date, doctors: summarize(day) };
      save();
      return closed;
    },
    async setStatus(date, status) {
      const day = data.days[date];
      day.status = status;
      if (status === "closed") data.stats[date] = { date, doctors: summarize(day) };
      save();
    },
    async deleteDays(dates) {
      for (const d of dates) { delete data.days[d]; delete data.stats[d]; }
      save();
    },
    resetDemo() { localStorage.removeItem(KEY); location.reload(); },
  };
}

export async function createStore() {
  const forceDemo = new URLSearchParams(location.search).has("demo");   // ?demo = local sandbox
  return firebaseConfig.apiKey && !forceDemo ? firebaseStore() : demoStore();
}
