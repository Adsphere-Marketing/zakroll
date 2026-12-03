"use strict";
/*
 * Zak Roll — la porte de dépôt.
 *
 * Pour ajouter un script (ou des hooks à un script) sans passer par la page admin, on pousse un fichier JSON
 * dans le dossier `depot/` du dépôt GitHub. Le serveur le lit et l'ajoute UNE seule fois au contenu.
 * La porte ajoute seulement : elle ne modifie et ne supprime jamais rien. Une fois ajouté, le script
 * s'édite et se jette dans la page admin comme les autres.
 *
 * Un fichier par dépôt (voir depot/LISEZ-MOI.md) :
 *   { "code": "Noel1", "env": "", "info": "", "pour": "tous",
 *     "hooks": ["…", "…"], "bodies": ["…"], "ctas": ["…"] }
 *   { "type": "hooks", "script": "Noel1", "hooks": ["…"] }
 *
 * Ce qui est déjà déposé est noté dans DATA_DIR/depot.json. Si une écriture de la page admin efface par
 * accident un script déposé (la page écrit tout le contenu d'un coup, la plus récente gagne), la porte
 * le remet. Elle ne remet jamais ce qu'Édouard a mis à la corbeille ou supprimé pour de bon.
 */
const fs = require("fs");
const path = require("path");

const PERIOD_MS = Math.max(200, Number(process.env.DEPOT_PERIOD_MS || 20000));
const MAX_FILE = 256 * 1024;
const MAX_FILES = 300;
const MAX_HOOKS = 80;
const MAX_READS = 10;
const MAX_TEXT = 4000;

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string" && v.length > 0;
const clone = (o) => JSON.parse(JSON.stringify(o));
function slug(s) {
  return String(s == null ? "" : s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}
const has = (x, b) => (Array.isArray(x.to) ? x.to.indexOf(b) >= 0 : !(Array.isArray(x.not) && x.not.indexOf(b) >= 0));

module.exports = function depot(opts) {
  const dir = opts.dir;
  const stateFile = opts.stateFile;
  const log = opts.log || console.log;
  let state = { v: 1, done: {} };
  const report = {};          // fichier -> { depot, type, etat, message }
  let lastPass = 0;

  /* ---------- état ---------- */
  function loadState() {
    try {
      if (!fs.existsSync(stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (isObj(raw) && isObj(raw.done)) state = { v: 1, done: raw.done };
    } catch (e) { log("Dépôt : état illisible, on repart à neuf (" + e.message + ")"); }
  }
  function saveState() {
    const tmp = stateFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, stateFile);
  }

  /* ---------- lecture d'un fichier ---------- */
  function texts(v, what, max) {
    if (v == null) return [];
    if (!Array.isArray(v)) throw new Error("« " + what + " » doit être une liste.");
    if (v.length > max) throw new Error("Trop d'éléments dans « " + what + " » (maximum " + max + ").");
    return v.map((x, i) => {
      const o = isObj(x) ? x : { text: x };
      const text = typeof o.text === "string" ? o.text.trim() : "";
      if (!text) throw new Error("« " + what + " » n° " + (i + 1) + " : texte vide.");
      if (text.length > MAX_TEXT) throw new Error("« " + what + " » n° " + (i + 1) + " : texte trop long.");
      const out = { text };
      if (isStr(o.label)) out.label = o.label.trim().slice(0, 24);
      const n = Number(o.num);
      if (Number.isFinite(n) && n > 0) out.num = Math.floor(n);
      return out;
    });
  }
  function readDeposit(file) {
    const full = path.join(dir, file);
    const st = fs.lstatSync(full);   // un vrai fichier seulement : jamais un lien vers autre chose
    if (!st.isFile()) return null;
    if (st.size > MAX_FILE) throw new Error("Fichier trop gros.");
    let raw;
    try { raw = JSON.parse(fs.readFileSync(full, "utf8")); } catch (_) { throw new Error("JSON illisible."); }
    if (!isObj(raw)) throw new Error("Le fichier doit contenir un objet.");
    const id = slug(raw.depot || file.replace(/\.json$/i, ""));
    if (!id) throw new Error("Nom de dépôt vide.");
    const type = raw.type === "hooks" ? "hooks" : "script";
    const d = { id, type, file };
    d.hooks = texts(raw.hooks, "hooks", MAX_HOOKS);
    if (!d.hooks.length) throw new Error("Aucun hook.");
    if (type === "script") {
      d.code = typeof raw.code === "string" ? raw.code.trim().slice(0, 40) : "";
      if (!d.code) throw new Error("Il manque le code du script.");
      d.env = typeof raw.env === "string" ? raw.env.trim().slice(0, 40) : "";
      d.info = typeof raw.info === "string" ? raw.info.trim().slice(0, 300) : "";
      d.pour = raw.pour == null ? "tous" : raw.pour;
      d.bodies = texts(raw.bodies, "bodies", MAX_READS);
      d.ctas = texts(raw.ctas, "ctas", MAX_READS);
    } else {
      d.script = typeof raw.script === "string" ? raw.script.trim() : "";
      if (!d.script) throw new Error("Il manque « script » : le code du script qui reçoit les hooks.");
    }
    return d;
  }

  /* ---------- construction ---------- */
  function audience(c, pour) {
    if (pour === "tous" || pour === "all") return "all";
    if (!Array.isArray(pour) || !pour.length) throw new Error("« pour » doit être \"tous\" ou une liste de courtiers.");
    const brokers = (c.brokers || []).filter((b) => isObj(b) && isStr(b.id));
    const unknown = [], ids = [];
    pour.forEach((p) => {
      const k = slug(p);
      const b = brokers.find((x) => slug(x.id) === k || slug(x.name) === k);
      if (!b) unknown.push(String(p)); else if (ids.indexOf(b.id) < 0) ids.push(b.id);
    });
    if (unknown.length) throw new Error("Courtier inconnu : " + unknown.join(", ") + ".");
    return ids;
  }
  const item = (id, kind, label, text, extra) =>
    Object.assign({ id, key: id, kind, label, text, rev: 0, ok: [], to: "all", not: [] }, extra || {});
  function buildScript(c, d) {
    const sid = "s-dep-" + d.id, pre = "i-dep-" + d.id + "-";
    const tag = (K, x, i) => x.label || (i ? K + " " + (i + 1) : K);
    const items = d.hooks.map((h, i) => item(pre + "h" + (i + 1), "hook", "", h.text, { num: h.num || i + 1 }))
      .concat(d.bodies.map((b, i) => item(pre + "b" + (i + 1), "body", tag("Body", b, i), b.text)))
      .concat(d.ctas.map((x, i) => item(pre + "c" + (i + 1), "cta", tag("CTA", x, i), x.text)));
    return { id: sid, key: sid, code: d.code, env: d.env, title: d.info, to: audience(c, d.pour), not: [], raw: {}, items };
  }
  function findScript(c, ref) {
    const k = String(ref || "").trim().toLowerCase();
    const list = (c.scripts || []).filter((s) => isObj(s) && isStr(s.id));
    return list.find((s) => s.id === ref) || list.find((s) => String(s.code || "").trim().toLowerCase() === k) || null;
  }
  function buildHooks(s, d) {
    let max = 0;
    (s.items || []).forEach((it) => { if (isObj(it) && it.kind === "hook" && Number(it.num) > max) max = Number(it.num); });
    return d.hooks.map((h, i) => item("i-dep-" + d.id + "-h" + (i + 1), "hook", "", h.text, { num: h.num || max + 1 + i }));
  }
  // Un hook de plus se place après le dernier hook du script, comme le « + » de la page.
  function insertHooks(s, list) {
    if (!Array.isArray(s.items)) s.items = [];
    let last = -1;
    s.items.forEach((x, i) => { if (isObj(x) && x.kind === "hook") last = i; });
    s.items.splice.apply(s.items, [last + 1, 0].concat(list));
  }

  /* ---------- corbeille ---------- */
  const trashDocs = () => { const t = opts.getTrash() || {}; return Object.keys(t).map((k) => (t[k] && t[k].data) || null).filter(isObj); };
  const scriptInTrash = (sid) => trashDocs().some((d) => d.kind === "script" && isObj(d.item) && d.item.id === sid);
  function keysOfTrashDoc(d) {
    const out = [];
    const add = (it) => { if (isObj(it)) { if (isStr(it.key)) out.push(it.key); if (isStr(it.id)) out.push(it.id); } };
    if (d.kind === "item" || d.kind === "clip") { add(d.item); (Array.isArray(d.versions) ? d.versions : []).forEach(add); }
    if (d.kind === "script" && isObj(d.item)) (Array.isArray(d.item.items) ? d.item.items : []).forEach(add);
    return out;
  }
  const itemInTrash = (key) => trashDocs().some((d) => keysOfTrashDoc(d).indexOf(key) >= 0);

  /* ---------- dépôt d'un fichier ---------- */
  function apply(d) {
    const c = opts.getContent();
    if (!isObj(c)) return { etat: "en attente", message: "Le contenu de l'app n'existe pas encore." };
    if (d.type === "script") {
      const script = buildScript(c, d);
      const there = (c.scripts || []).some((s) => isObj(s) && s.id === script.id);
      if (!there && !scriptInTrash(script.id)) {
        const twin = findScript(c, d.code);
        if (twin) throw new Error("Un script « " + twin.code + " » existe déjà.");
        const ok = opts.patchContent((n) => {
          if (!Array.isArray(n.scripts)) n.scripts = [];
          if (n.scripts.some((s) => isObj(s) && s.id === script.id)) return false;
          n.scripts.push(clone(script));
          n.updatedAt = Date.now();
          return true;
        });
        if (!ok) return { etat: "en attente", message: "Écriture refusée, nouvel essai au prochain passage." };
        log("Dépôt : script " + d.code + " ajouté (" + d.hooks.length + " hook" + (d.hooks.length > 1 ? "s" : "") + ")");
      }
      state.done[d.id] = { type: "script", file: d.file, at: Date.now(), sid: script.id, code: d.code, script, purged: false };
    } else {
      const s = findScript(c, d.script);
      if (!s) throw new Error("Script « " + d.script + " » introuvable.");
      const list = buildHooks(s, d);
      const missing = list.filter((it) => !(s.items || []).some((x) => isObj(x) && x.key === it.key) && !itemInTrash(it.key));
      if (missing.length) {
        const ok = opts.patchContent((n) => {
          const sc = findScript(n, s.id);
          if (!sc) return false;
          const add = missing.filter((it) => !(sc.items || []).some((x) => isObj(x) && x.key === it.key));
          if (!add.length) return false;
          insertHooks(sc, clone(add));
          n.updatedAt = Date.now();
          return true;
        });
        if (!ok) return { etat: "en attente", message: "Écriture refusée, nouvel essai au prochain passage." };
        log("Dépôt : " + missing.length + " hook" + (missing.length > 1 ? "s" : "") + " ajouté" + (missing.length > 1 ? "s" : "") + " à " + (s.code || s.id));
      }
      state.done[d.id] = { type: "hooks", file: d.file, at: Date.now(), sid: s.id, code: s.code || "", items: list, purged: [] };
    }
    saveState();
    try { if (opts.onApplied) opts.onApplied(); } catch (_) {}
    return { etat: "ajouté", message: "" };
  }

  /* ---------- remettre ce qu'une écriture a effacé par accident ---------- */
  function reconcile() {
    const c = opts.getContent();
    if (!isObj(c)) return;
    let changed = false;
    Object.keys(state.done).forEach((id) => {
      const e = state.done[id];
      if (!isObj(e)) return;
      try {
        if (e.type === "script" && isObj(e.script)) {
          if (e.purged || (c.scripts || []).some((s) => isObj(s) && s.id === e.sid) || scriptInTrash(e.sid)) return;
          const ok = opts.patchContent((n) => {
            if (!Array.isArray(n.scripts)) n.scripts = [];
            if (n.scripts.some((s) => isObj(s) && s.id === e.sid)) return false;
            n.scripts.push(clone(e.script));
            n.updatedAt = Date.now();
            return true;
          });
          if (ok) { changed = true; log("Dépôt : script " + (e.code || e.sid) + " remis (une écriture l'avait effacé)"); }
        } else if (e.type === "hooks" && Array.isArray(e.items)) {
          const s = findScript(c, e.sid);
          if (!s) return;
          const gone = Array.isArray(e.purged) ? e.purged : [];
          const missing = e.items.filter((it) => isObj(it) && gone.indexOf(it.key) < 0
            && !(s.items || []).some((x) => isObj(x) && x.key === it.key) && !itemInTrash(it.key));
          if (!missing.length) return;
          const ok = opts.patchContent((n) => {
            const sc = findScript(n, e.sid);
            if (!sc) return false;
            const add = missing.filter((it) => !(sc.items || []).some((x) => isObj(x) && x.key === it.key));
            if (!add.length) return false;
            insertHooks(sc, clone(add));
            n.updatedAt = Date.now();
            return true;
          });
          if (ok) { changed = true; log("Dépôt : " + missing.length + " hook(s) remis dans " + (e.code || e.sid)); }
        }
      } catch (err) { log("Dépôt : remise de " + id + " impossible (" + err.message + ")"); }
    });
    if (changed) { try { if (opts.onApplied) opts.onApplied(); } catch (_) {} }
  }

  /* ---------- un passage ---------- */
  function pass() {
    lastPass = Date.now();
    let files = [];
    try { files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.json$/i.test(f)).sort().slice(0, MAX_FILES) : []; }
    catch (e) { log("Dépôt : dossier illisible (" + e.message + ")"); return; }
    Object.keys(report).forEach((f) => { if (files.indexOf(f) < 0) delete report[f]; });
    files.forEach((file) => {
      let d = null;
      try {
        d = readDeposit(file);
        if (!d) return;
        const e = state.done[d.id];
        if (e) {
          report[file] = e.file === file
            ? { depot: d.id, type: e.type, etat: "ajouté", message: "", at: e.at }
            : { depot: d.id, type: d.type, etat: "erreur", message: "Ce nom de dépôt a déjà servi (" + e.file + ")." };
          return;
        }
        const r = apply(d);
        report[file] = { depot: d.id, type: d.type, etat: r.etat, message: r.message, at: r.etat === "ajouté" ? Date.now() : 0 };
      } catch (err) {
        const msg = String((err && err.message) || err);
        const prev = report[file];
        if (!prev || prev.message !== msg) log("Dépôt : " + file + " refusé (" + msg + ")");
        report[file] = { depot: d ? d.id : "", type: d ? d.type : "", etat: "erreur", message: msg };
      }
    });
    try { reconcile(); } catch (e) { log("Dépôt : " + e.message); }
  }
  const safePass = () => { try { pass(); } catch (e) { log("Dépôt : " + ((e && e.message) || e)); } };

  /* ---------- la page admin retire un élément de la corbeille ----------
     Absent du contenu à ce moment-là = supprimé pour de bon : la porte ne le remettra jamais.
     Présent = il vient d'être restauré : rien à noter. */
  function onTrashDelete(id, data) {
    if (!isObj(data)) return;
    const c = opts.getContent();
    const scripts = isObj(c) && Array.isArray(c.scripts) ? c.scripts.filter(isObj) : [];
    const keys = keysOfTrashDoc(data);
    let touched = false;
    Object.keys(state.done).forEach((k) => {
      const e = state.done[k];
      if (!isObj(e)) return;
      if (e.type === "script" && !e.purged && data.kind === "script" && isObj(data.item) && data.item.id === e.sid
        && !scripts.some((s) => s.id === e.sid)) { e.purged = true; touched = true; }
      if (e.type === "hooks" && Array.isArray(e.items)) {
        if (!Array.isArray(e.purged)) e.purged = [];
        const s = scripts.find((x) => x.id === e.sid);
        const live = s && Array.isArray(s.items) ? s.items.filter(isObj).map((x) => x.key) : [];
        e.items.forEach((it) => {
          if (isObj(it) && keys.indexOf(it.key) >= 0 && live.indexOf(it.key) < 0 && e.purged.indexOf(it.key) < 0) { e.purged.push(it.key); touched = true; }
        });
      }
    });
    if (touched) saveState();
  }

  loadState();
  setTimeout(safePass, Math.min(3000, PERIOD_MS)).unref();
  setInterval(safePass, PERIOD_MS).unref();
  log("Porte de dépôt : active (" + dir + ")");

  return {
    onTrashDelete: (id, data) => { try { onTrashDelete(id, data); } catch (e) { log("Dépôt : " + e.message); } },
    status: () => ({
      actif: true,
      dossier: fs.existsSync(dir),
      dernierPassage: lastPass,
      depots: Object.keys(report).sort().map((f) => Object.assign({ fichier: f }, report[f]))
    })
  };
};
