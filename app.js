// Mes-Mots — notes vocales synthétisées
import { FIREBASE_CONFIG } from './config.js';

const VERSION = '1.9.0';
const SDK = 'https://www.gstatic.com/firebasejs/13.4.0';
const THEMES = ['Artistique', 'Pratique', 'Web app', 'Autre'];
// Essayés dans l'ordre si le modèle n'est pas disponible (le premier qui marche est retenu).
// Testé le 3/12/2026 sur ton projet : seul « flash-lite » répond vite en gratuit ; les autres sont saturés ou hors quota.
const MODEL_CANDIDATES = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.6-flash'];

const $ = (s) => document.querySelector(s);
const openedAt = Date.now();

// ---------- utilitaires ----------
const fmtDate = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fmtShort = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' });
const fmtTime = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const dateLabel = (ms) => `${fmtDate.format(ms)} · ${fmtTime.format(ms)}`;
const listDate = (ms) => {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtTime.format(ms);
  return fmtShort.format(ms);
};
const dur = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = (t) => norm(t || 'Autre').replace(/[^a-z]+/g, '');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const FILLERS = /(^|[\s,.;:!?(])(?:e+u+h+|h+e+u+h*|h+u+m+|e+u+m+|b+e+u+h+)(?=$|[\s,.;:!?)])[,]?/gi;
const cleanFillers = (t) => (t || '').replace(FILLERS, '$1').replace(/\s{2,}/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/,+([.;:!?,])/g, '$1').replace(/^[,\s]+/, '').trim().replace(/^./, (c) => c.toUpperCase());

let toastTimer;
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
}

// ---------- stockage local de l'audio (IndexedDB) ----------
const idb = (() => {
  let dbp;
  const open = () => dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('idees-audio', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('audio');
      r.result.createObjectStore('drafts');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req?.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    get: (store, k) => tx(store, 'readonly', (s) => s.get(k)),
    put: (store, k, v) => tx(store, 'readwrite', (s) => s.put(v, k)),
    del: (store, k) => tx(store, 'readwrite', (s) => s.delete(k)),
    keys: (store) => tx(store, 'readonly', (s) => s.getAllKeys()),
    all: (store) => tx(store, 'readonly', (s) => s.getAll()),
    clear: (store) => tx(store, 'readwrite', (s) => s.clear()),
  };
})();

// ---------- configuration ----------
function loadConfig() {
  if (FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey) return FIREBASE_CONFIG;
  try { return JSON.parse(localStorage.getItem('firebaseConfig')); } catch { return null; }
}

function parseConfigSnippet(text) {
  const keys = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId', 'measurementId'];
  // nettoie guillemets typographiques et caractères invisibles (copier-coller iPhone)
  text = text.replace(/[\u201C\u201D\u201E\u00AB\u00BB]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ');
  const cfg = {};
  for (const k of keys) {
    const m = text.match(new RegExp(`["']?${k}["']?\\s*:\\s*["']([^"']+)["']`));
    if (m) cfg[k] = m[1];
  }
  if (!cfg.apiKey || !cfg.projectId || !cfg.appId) throw new Error('Il manque apiKey, projectId ou appId.');
  for (const k of Object.keys(cfg)) cfg[k] = cfg[k].trim();
  if (!/^AIza[0-9A-Za-z_-]{35}$/.test(cfg.apiKey)) throw new Error(`La clé apiKey semble incomplète (${cfg.apiKey.length} caractères au lieu de 39). Utilise le bouton Copier de Firebase.`);
  if (!cfg.authDomain) cfg.authDomain = `${cfg.projectId}.firebaseapp.com`;
  return cfg;
}

function setupScreen() {
  show('setup');
  $('#setup-save').onclick = () => {
    try {
      const cfg = parseConfigSnippet($('#setup-input').value);
      localStorage.setItem('firebaseConfig', JSON.stringify(cfg));
      location.reload();
    } catch (e) { $('#setup-error').textContent = e.message; }
  };
}

// ---------- Firebase ----------
let fb = {}; // modules
let app, auth, db, ai, user;
const notes = new Map(); // id -> note
const processing = new Set();

async function initFirebase(cfg) {
  const [appM, authM, fsM, aiM] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-auth.js`),
    import(`${SDK}/firebase-firestore.js`),
    import(`${SDK}/firebase-ai.js`),
  ]);
  fb = { ...appM, ...authM, ...fsM, ...aiM };
  app = fb.initializeApp(cfg);
  auth = fb.initializeAuth(app, { persistence: [fb.indexedDBLocalPersistence, fb.browserLocalPersistence] });
  try {
    db = fb.initializeFirestore(app, { ignoreUndefinedProperties: true, localCache: fb.persistentLocalCache({ tabManager: fb.persistentSingleTabManager() }) });
  } catch {
    db = fb.getFirestore(app);
  }
  ai = fb.getAI(app, { backend: new fb.GoogleAIBackend() });
}

function resetConfig() {
  if (!confirm('Oublier la configuration Firebase enregistrée et en coller une nouvelle ?')) return;
  localStorage.removeItem('firebaseConfig');
  localStorage.removeItem('workingModel');
  location.reload();
}

function loginScreen() {
  show('login');
  const cfg = loadConfig();
  $('#login-project').textContent = cfg ? `Projet Firebase : ${cfg.projectId}` : '';
  $('#login-reset').hidden = !!FIREBASE_CONFIG?.apiKey; // config intégrée : rien à changer
  const err = $('#login-error');
  const go = async (create) => {
    err.textContent = '';
    const email = $('#login-email').value.trim(), pw = $('#login-password').value;
    if (!email || pw.length < 6) { err.textContent = 'E-mail et mot de passe (6 caractères min.) requis.'; return; }
    try {
      if (create) await fb.createUserWithEmailAndPassword(auth, email, pw);
      else await fb.signInWithEmailAndPassword(auth, email, pw);
    } catch (e) {
      const c = e.code || '';
      err.textContent =
        c.includes('invalid-credential') || c.includes('wrong-password') ? 'E-mail ou mot de passe incorrect.' :
        c.includes('email-already-in-use') ? 'Ce compte existe déjà : connecte-toi.' :
        c.includes('operation-not-allowed') ? 'Active « E-mail/Mot de passe » dans Firebase → Authentication.' :
        c.includes('api-key-not-valid') ? 'Clé Firebase refusée : touche « Changer de projet Firebase » ci-dessous et colle de nouveau la config.' :
        c.includes('configuration-not-found') ? 'Authentication n’est pas encore activé dans ce projet Firebase (Authentication → Commencer).' :
        c.includes('network') ? 'Pas de connexion internet.' : (e.message || String(e));
    }
  };
  $('#login-form').onsubmit = (e) => { e.preventDefault(); go(false); };
  $('#login-create').onclick = () => go(true);
}

const notesCol = () => fb.collection(db, 'users', user.uid, 'notes');
const noteRef = (id) => fb.doc(db, 'users', user.uid, 'notes', id);

function saveNote(id, patch) {
  const cur = notes.get(id) || { id };
  const next = { ...cur, ...patch, updatedAt: Date.now() };
  notes.set(id, next);
  const { id: _omit, ...data } = next;
  fb.setDoc(noteRef(id), data).catch((e) => {
    console.error(e);
    toast('Erreur de sauvegarde en ligne : ' + (e.code || e.message));
  });
  render();
  return next;
}

// ---------- projets ----------
const NEW_PROJECT = '__new__', ALL = '__all__', NONE = '__none__';
let projectNames = [];
let projectFilter = localStorage.getItem('projectFilter') || ALL;
const metaRef = () => fb.doc(db, 'users', user.uid, 'meta', 'projects');
let unsubMeta;

function allProjects() {
  const set = new Set(projectNames);
  for (const n of notes.values()) if (n.project) set.add(n.project);
  return [...set].sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
}

async function createProject() {
  const name = (prompt('Nom du nouveau projet :') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!name) return null;
  const existing = allProjects().find((p) => norm(p) === norm(name));
  if (existing) return existing;
  projectNames = [...projectNames, name];
  fb.setDoc(metaRef(), { names: projectNames }).catch((e) => toast('Erreur : ' + (e.code || e.message)));
  return name;
}

function renderProjectSelects() {
  const names = allProjects();
  if (projectFilter !== ALL && projectFilter !== NONE && !names.includes(projectFilter)) projectFilter = ALL;
  const opt = (v, l, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(l)}</option>`;
  $('#project-filter').innerHTML = opt(ALL, '📁 Tous les projets', projectFilter === ALL) +
    names.map((p) => opt(p, '📁 ' + p, projectFilter === p)).join('') +
    opt(NONE, 'Sans projet', projectFilter === NONE) + opt(NEW_PROJECT, '＋ Nouveau projet…');
  const n = current && notes.get(current);
  if (n) {
    $('#d-project').innerHTML = opt('', 'Sans projet', !n.project) +
      names.map((p) => opt(p, '📁 ' + p, n.project === p)).join('') + opt(NEW_PROJECT, '＋ Nouveau projet…');
  }
}

let unsub;
function subscribeNotes() {
  unsub?.();
  unsubMeta?.();
  unsubMeta = fb.onSnapshot(metaRef(), (d) => { projectNames = d.data()?.names || []; render(); }, () => {});
  unsub = fb.onSnapshot(notesCol(), (snap) => {
    notes.clear();
    snap.forEach((d) => notes.set(d.id, { id: d.id, ...d.data() }));
    render();
    resumePending();
  }, (e) => {
    console.error(e);
    toast(e.code === 'permission-denied'
      ? 'Accès refusé par Firestore : vérifie les règles de sécurité.'
      : 'Erreur Firestore : ' + (e.code || e.message), 6000);
  });
}

// ---------- IA (Gemini via Firebase AI Logic) ----------
function buildSchema() {
  const S = fb.Schema;
  return S.object({
    properties: {
      transcript: S.string({ description: 'Transcription propre du NOUVEL enregistrement audio' }),
      spokenTitle: S.string({ description: "Titre énoncé explicitement à l'oral, sinon chaîne vide" }),
      title: S.string({ description: "Titre court (2 à 6 mots) synthétisant l'idée principale de toute la note" }),
      theme: S.enumString({ enum: THEMES }),
      summaryShort: S.string({ description: '2 à 4 phrases maximum' }),
      ideePrincipale: S.string(),
      pointsCles: S.array({ items: S.string() }),
      prochainesEtapes: S.array({ items: S.string() }),
      questionsOuvertes: S.array({ items: S.string() }),
    },
    optionalProperties: ['transcript', 'spokenTitle'],
  });
}

const PROMPT_BASE = `Tu aides une personne à capturer ses idées. Elle parle en français, en flux continu, souvent sans que l'idée soit déjà claire dans sa tête.

Synthèse (sur l'ENSEMBLE de la note, tous enregistrements confondus) :
- title : un titre court (2 à 6 mots) qui résume l'idée principale.
- theme : "Artistique" (projet créatif, design, art, musique, objet…), "Pratique" (vie de tous les jours, organisation, maison, santé, achats…), "Web app" (application, site, logiciel, outil numérique), sinon "Autre".
- summaryShort : 2 à 4 phrases, claires et directes, qui disent l'idée et pourquoi elle compte.
- ideePrincipale : l'idée formulée clairement en 1 à 3 phrases.
- pointsCles : les éléments importants évoqués (détails, contraintes, inspirations, chiffres).
- prochainesEtapes : actions concrètes qui découlent de la note (vide s'il n'y en a pas).
- questionsOuvertes : ce qui reste flou ou à décider (vide s'il n'y en a pas).
Reste fidèle à ce qui a été dit : n'invente pas de faits. Écris en français, simplement, sans jargon.`;

const PROMPT_AUDIO = `
Transcription (UNIQUEMENT pour le fichier audio joint) :
- transcript : transcris intégralement et fidèlement ce qui est dit, en français correct et ponctué, découpé en paragraphes.
- Supprime les hésitations et mots de remplissage (euh, heu, hum, bah, ben, bon ben…), les faux départs et les répétitions involontaires. Ne résume pas et ne reformule pas le fond.
- Si un mot est incertain ou mal entendu, écris ta meilleure hypothèse suivie de [?].
- Si rien d'intelligible n'est dit, renvoie une chaîne vide.
- spokenTitle : si la personne annonce explicitement un titre ou un nom pour l'idée, à n'importe quel moment (ex. « titre : lampe design africaine », « je l'appelle… », « nom de l'idée… »), renvoie ce titre tel quel (avec une majuscule). Sinon renvoie une chaîne vide.`;

async function callModel(parts, audioSec = 0) {
  const custom = localStorage.getItem('model');
  const remembered = localStorage.getItem('workingModel2');
  // délai max par modèle : 60 s + 0,5 s par seconde d'audio (plafond 170 s)
  const timeout = Math.min(170000, 60000 + audioSec * 500);
  const list = [...new Set([custom, remembered, ...MODEL_CANDIDATES].filter(Boolean))];
  let lastErr;
  for (const name of list) {
    try {
      const model = fb.getGenerativeModel(ai, {
        model: name,
        generationConfig: { responseMimeType: 'application/json', responseSchema: buildSchema(), temperature: 0.3 },
      });
      const res = await model.generateContent(parts, { timeout });
      const text = res.response.text();
      const data = JSON.parse(text);
      localStorage.setItem('workingModel2', name);
      return data;
    } catch (e) {
      lastErr = e;
      const msg = String(e?.message || e);
      console.warn('Modèle', name, 'échec :', msg);
      if (!navigator.onLine) break; // inutile d'essayer les autres
      // erreurs de projet (clé, App Check, API désactivée) : inutile d'essayer d'autres modèles
      if (/\[(400|401|403) |App Check|API has not been used|SERVICE_DISABLED|PERMISSION_DENIED|API_KEY/i.test(msg)) break;
    }
  }
  throw lastErr;
}

function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}

function previousTranscripts(note, uptoIndex) {
  return (note.segments || []).slice(0, uptoIndex)
    .filter((s) => s.transcript)
    .map((s, i) => `--- Enregistrement ${i + 1} (${dateLabel(s.startedAt)}) ---\n${s.transcript}`)
    .join('\n\n');
}

function applySummary(note, r) {
  const patch = {
    summaryShort: r.summaryShort || '',
    detailed: {
      ideePrincipale: r.ideePrincipale || '',
      pointsCles: r.pointsCles || [],
      prochainesEtapes: r.prochainesEtapes || [],
      questionsOuvertes: r.questionsOuvertes || [],
    },
  };
  const spoken = (r.spokenTitle || '').trim();
  if (note.titleSource !== 'user') {
    if (spoken) { patch.title = spoken; patch.titleSource = 'spoken'; }
    else if (note.titleSource !== 'spoken' && r.title) { patch.title = r.title; patch.titleSource = 'ai'; }
  }
  if (note.themeSource !== 'user' && THEMES.includes(r.theme)) patch.theme = r.theme;
  return patch;
}

// Une seule synthèse à la fois (quota Gemini gratuit) : les autres attendent leur tour.
let aiQueue = Promise.resolve();
function processNote(id) {
  if (processing.has(id)) return aiQueue;
  processing.add(id);
  aiQueue = aiQueue.then(() => processNoteNow(id));
  return aiQueue;
}

async function processNoteNow(id) {
  try {
    let note = notes.get(id);
    if (!note) return;
    for (let i = 0; i < note.segments.length; i++) {
      note = notes.get(id);
      const seg = note.segments[i];
      if (seg.transcript != null) continue;
      const rec = await idb.get('audio', seg.id);
      if (!rec) {
        saveNote(id, { status: 'error', error: "L'audio de cet enregistrement n'est pas sur cet appareil." });
        return;
      }
      if (rec.blob.size > 19e6) {
        saveNote(id, { status: 'error', error: 'Enregistrement trop long pour être analysé en une fois (plus de ~50 min).' });
        return;
      }
      saveNote(id, { status: 'processing', error: null });
      const prev = previousTranscripts(note, i);
      const parts = [
        { text: PROMPT_BASE + PROMPT_AUDIO + (prev ? `\n\nEnregistrements précédents de cette même note (déjà transcrits) :\n${prev}` : '') },
        { inlineData: { mimeType: rec.mime, data: await blobToBase64(rec.blob) } },
      ];
      const r = await callModel(parts, seg.durationSec || rec.blob.size / 6000);
      note = notes.get(id);
      const segments = note.segments.map((s, j) => j === i ? { ...s, transcript: cleanFillers(r.transcript || '') } : s);
      saveNote(id, { ...applySummary(note, r), segments });
    }
    saveNote(id, { status: 'ready', error: null });
  } catch (e) {
    console.error(e);
    saveNote(id, { status: 'error', error: aiErrorText(e) + ` (v${VERSION})` });
  } finally {
    processing.delete(id);
    render();
  }
}

async function regenerate(id) {
  const note = notes.get(id);
  const all = previousTranscripts(note, note.segments.length);
  if (!all) { toast('Pas encore de transcription.'); return; }
  saveNote(id, { status: 'processing', error: null });
  try {
    const r = await callModel([{ text: `${PROMPT_BASE}\n\nVoici la transcription de la note :\n${all}` }]);
    saveNote(id, { ...applySummary(notes.get(id), { ...r, spokenTitle: '' }), status: 'ready' });
  } catch (e) {
    saveNote(id, { status: 'error', error: aiErrorText(e) + ` (v${VERSION})` });
  }
}

function aiErrorText(e) {
  const m = String(e?.message || e);
  const raw = ` [Détail : ${m.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 220)}]`;
  if (!navigator.onLine) return 'Hors ligne : la synthèse se fera dès le retour du réseau.';
  if (/App Check/i.test(m)) return 'Google bloque l’IA car « App Check » est imposé sur ton projet. Console Firebase → App Check → onglet API → Firebase AI Logic → « Ne plus appliquer ».' + raw;
  if (/quota|\[429 |RESOURCE_EXHAUSTED/i.test(m)) return 'Quota gratuit de Gemini atteint pour le moment. Réessaie plus tard.' + raw;
  if (/API has not been used|SERVICE_DISABLED|api-not-enabled/i.test(m)) return 'Firebase AI Logic n’est pas activé sur ton projet (console Firebase → AI Logic → Commencer).' + raw;
  if (/Timeout|abort/i.test(m)) return 'Gemini n’a pas répondu à temps (serveurs saturés). Touche Réessayer dans un moment.' + raw;
  if (/\[50[03] |high demand|overloaded|UNAVAILABLE/i.test(m)) return 'Les serveurs Gemini sont saturés en ce moment. Touche Réessayer dans un moment.' + raw;
  if (/\[404 |not found/i.test(m)) return 'Modèle Gemini introuvable. Indique un autre modèle dans Réglages.' + raw;
  return 'La synthèse a échoué.' + raw;
}

async function resumePending() {
  if (!navigator.onLine) return;
  for (const n of [...notes.values()]) {
    const pending = (n.segments || []).filter((s) => s.transcript == null);
    if (!pending.length || n.status === 'error' || processing.has(n.id)) continue;
    // ne traite que si l'audio est sur CET appareil (sinon c'est l'autre appareil qui s'en charge)
    const local = await Promise.all(pending.map((s) => idb.get('audio', s.id).catch(() => null)));
    if (local.every(Boolean)) processNote(n.id);
  }
}
window.addEventListener('online', () => {
  for (const n of notes.values()) if (n.status === 'error' && /Hors ligne/.test(n.error || '')) saveNote(n.id, { status: 'processing' });
  resumePending();
});

// ---------- enregistrement ----------
const rec = { mr: null, stream: null, chunks: [], startedAt: 0, target: null, draftId: null, timer: null, ctx: null, wake: null, cancelled: false };

function pickMime() {
  const c = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  return c.find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || '';
}

async function startRecording(targetId = null) {
  if (!window.MediaRecorder) { toast("L'enregistrement audio n'est pas pris en charge ici."); return; }
  try {
    rec.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    toast('Micro refusé. Autorise le micro dans Réglages → Safari → Micro.', 5000);
    return;
  }
  const mime = pickMime();
  rec.mr = new MediaRecorder(rec.stream, { ...(mime && { mimeType: mime }), audioBitsPerSecond: 48000 });
  rec.chunks = []; rec.cancelled = false;
  rec.target = targetId;
  rec.startedAt = Date.now();
  rec.draftId = 'seg_' + uid();
  const draftMeta = { startedAt: rec.startedAt, target: targetId, openedAt };
  rec.mr.ondataavailable = (e) => {
    if (!e.data?.size) return;
    rec.chunks.push(e.data);
    // sauvegarde progressive : rien n'est perdu si l'app se ferme
    idb.put('drafts', rec.draftId, { ...draftMeta, mime: rec.mr.mimeType || mime, blob: new Blob(rec.chunks, { type: rec.mr.mimeType || mime }) }).catch(() => {});
  };
  rec.mr.onstop = onRecordingStopped;
  rec.mr.start(5000);

  // UI
  show('recorder');
  $('#rec-target').textContent = targetId ? `Complément de « ${notes.get(targetId)?.title || 'la note'} »` : 'Nouvelle idée';
  $('#rec-started').textContent = `Début : ${fmtTime.format(rec.startedAt)}`;
  $('#rec-timer').textContent = '0:00';
  $('#rec-timer').classList.add('rec-pulse');
  rec.timer = setInterval(() => ($('#rec-timer').textContent = dur((Date.now() - rec.startedAt) / 1000)), 500);
  try { rec.wake = await navigator.wakeLock?.request('screen'); } catch {}
  meter();
}

function meter() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    rec.ctx = new AC();
    const src = rec.ctx.createMediaStreamSource(rec.stream);
    const an = rec.ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    const tick = () => {
      if (!rec.mr || rec.mr.state === 'inactive') return;
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      $('#rec-level').style.width = Math.min(100, (peak / 128) * 160) + '%';
      requestAnimationFrame(tick);
    };
    tick();
  } catch {}
}

function stopRecording(cancel = false) {
  if (!rec.mr || rec.mr.state === 'inactive') return;
  rec.cancelled = cancel;
  rec.mr.stop();
}

async function onRecordingStopped() {
  clearInterval(rec.timer);
  $('#rec-timer').classList.remove('rec-pulse');
  rec.stream?.getTracks().forEach((t) => t.stop());
  rec.ctx?.close().catch(() => {});
  rec.wake?.release?.().catch(() => {});
  const mime = (rec.mr.mimeType || rec.chunks[0]?.type || 'audio/mp4');
  const blob = new Blob(rec.chunks, { type: mime });
  const draftId = rec.draftId, startedAt = rec.startedAt, target = rec.target;
  rec.mr = null;
  if (rec.cancelled) {
    await idb.del('drafts', draftId).catch(() => {});
    show(target ? 'detail' : 'home');
    return;
  }
  const durationSec = Math.round((Date.now() - startedAt) / 1000);
  if (durationSec < 2 || blob.size < 1000) {
    await idb.del('drafts', draftId).catch(() => {});
    toast('Enregistrement trop court.');
    show(target ? 'detail' : 'home');
    return;
  }
  const id = await commitSegment({ segId: draftId, blob, mime, startedAt, durationSec, target, openedAtMs: openedAt });
  openDetail(id);
}

async function commitSegment({ segId, blob, mime, startedAt, durationSec, target, openedAtMs }) {
  const cleanMime = mime.split(';')[0];
  await idb.put('audio', segId, { blob, mime: cleanMime });
  await idb.del('drafts', segId).catch(() => {});
  const seg = { id: segId, startedAt, durationSec, transcript: null, hasAudio: true };
  let id = target;
  if (target && notes.has(target)) {
    const n = notes.get(target);
    saveNote(target, { segments: [...(n.segments || []), seg], status: 'processing', error: null });
  } else {
    id = fb.doc(notesCol()).id;
    saveNote(id, {
      title: `Idée du ${fmtShort.format(startedAt)} à ${fmtTime.format(startedAt)}`,
      titleSource: 'none', theme: 'Autre', themeSource: 'none',
      project: projectFilter !== ALL && projectFilter !== NONE ? projectFilter : null,
      createdAt: startedAt, openedAt: openedAtMs || startedAt,
      segments: [seg], status: 'processing', summaryShort: '', detailed: null, error: null,
    });
  }
  processNote(id);
  return id;
}

async function checkDrafts() {
  const keys = await idb.keys('drafts').catch(() => []);
  const box = $('#recover');
  if (!keys.length) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = `<span>${keys.length > 1 ? keys.length + ' enregistrements interrompus retrouvés.' : 'Un enregistrement interrompu a été retrouvé.'}</span><button class="btn primary small">Récupérer</button>`;
  box.querySelector('button').onclick = async () => {
    box.hidden = true;
    for (const k of keys) {
      const d = await idb.get('drafts', k);
      if (!d?.blob) { await idb.del('drafts', k); continue; }
      await commitSegment({ segId: k, blob: d.blob, mime: d.mime || d.blob.type || 'audio/mp4', startedAt: d.startedAt, durationSec: 0, target: d.target, openedAtMs: d.openedAt });
    }
    toast('Récupéré : la synthèse est en cours.');
  };
}

// ---------- rendu accueil ----------
let sortMode = localStorage.getItem('sort') || 'alpha';
let current = null; // id de la note ouverte
let mode = 'short';

function noteText(n) {
  const d = n.detailed || {};
  return norm([n.title, n.project, n.summaryShort, d.ideePrincipale, ...(d.pointsCles || []), ...(d.prochainesEtapes || []), ...(d.questionsOuvertes || []),
    ...(n.segments || []).map((s) => s.transcript)].join(' '));
}

function render() {
  if (!user) return;
  renderList();
  if (current && !$('#detail').hidden) renderDetail();
}

function renderList() {
  const q = norm($('#search').value.trim());
  renderProjectSelects();
  const failed = [...notes.values()].filter((n) => n.status === 'error');
  const fb_ = $('#failed');
  fb_.hidden = !failed.length;
  if (failed.length) {
    fb_.innerHTML = `<span>⚠︎ ${failed.length} note${failed.length > 1 ? 's' : ''} sans synthèse</span><button class="btn primary small">Tout réessayer</button>`;
    fb_.querySelector('button').onclick = () => { for (const n of failed) { saveNote(n.id, { status: 'processing', error: null }); processNote(n.id); } };
  }
  let arr = [...notes.values()];
  if (projectFilter === NONE) arr = arr.filter((n) => !n.project);
  else if (projectFilter !== ALL) arr = arr.filter((n) => n.project === projectFilter);
  if (q) arr = arr.filter((n) => q.split(/\s+/).every((w) => noteText(n).includes(w)));
  const alpha = (a, b) => (a.title || '').localeCompare(b.title || '', 'fr', { sensitivity: 'base' });
  const recent = (a, b) => lastActivity(b) - lastActivity(a);
  if (sortMode === 'alpha') arr.sort(alpha);
  else if (sortMode === 'date') arr.sort(recent);
  else arr.sort((a, b) => THEMES.indexOf(a.theme) - THEMES.indexOf(b.theme) || alpha(a, b));

  const ul = $('#list');
  let html = '', lastGroup = null;
  for (const n of arr) {
    if (sortMode === 'theme' && n.theme !== lastGroup) {
      lastGroup = n.theme;
      html += `<li class="group">${esc(n.theme || 'Autre')}</li>`;
    }
    const busy = n.status === 'processing';
    const sub = busy ? '<span class="spinner"></span>Synthèse en cours…'
      : n.status === 'error' ? '⚠︎ ' + esc(n.error || 'Erreur')
      : esc(n.summaryShort || '');
    html += `<li class="note th-${slug(n.theme)}" data-id="${esc(n.id)}">
      <div class="row"><span class="t">${esc(n.title)}</span><span class="d">${listDate(n.createdAt)}</span></div>
      <div class="s">${sub}</div></li>`;
  }
  ul.innerHTML = html;
  $('#empty').hidden = notes.size > 0;
  if (!q && notes.size && !arr.length) ul.innerHTML = '<li class="muted center-text">Aucune note dans ce projet.<br>Appuie sur le bouton pour en créer une.</li>';
  if (q && !arr.length) ul.innerHTML = '<li class="muted center-text">Aucun résultat.</li>';
}

const lastActivity = (n) => Math.max(n.createdAt || 0, ...(n.segments || []).map((s) => s.startedAt || 0));

// ---------- rendu dossier ----------
function openDetail(id) {
  current = id;
  mode = localStorage.getItem('summaryMode') || 'short';
  $('#d-transcripts').open = false;
  show('detail');
  renderDetail();
  $('.detail-body').scrollTop = 0;
}

const audioUrls = new Map();
async function renderDetail() {
  const n = notes.get(current);
  if (!n) { show('home'); return; }
  const titleEl = $('#d-title');
  if (document.activeElement !== titleEl) { titleEl.value = n.title || ''; autoGrow(titleEl); }
  const segs = n.segments || [];
  $('#d-date').textContent = dateLabel(n.createdAt) + (segs.length > 1 ? ` · ${segs.length} enregistrements` : '');
  const th = $('#d-theme');
  th.value = n.theme || 'Autre';
  th.className = 'chip-select th-' + slug(th.value);
  renderProjectSelects();
  for (const b of document.querySelectorAll('.seg button')) b.classList.toggle('on', b.dataset.mode === mode);

  const st = $('#d-status');
  if (n.status === 'processing') {
    st.hidden = false; st.className = 'banner';
    const live = processing.has(current);
    st.innerHTML = `<span><span class="spinner"></span>${live ? 'Transcription et synthèse en cours…' : 'Synthèse interrompue.'}</span>` +
      (live ? '' : '<button class="btn primary small" id="d-retry">Réessayer</button>');
    if (!live) $('#d-retry').onclick = () => processNote(current);
  } else if (n.status === 'error') {
    st.hidden = false; st.className = 'banner err';
    st.innerHTML = `<span>${esc(n.error)}</span><button class="btn primary small" id="d-retry">Réessayer</button>`;
    $('#d-retry').onclick = () => { saveNote(current, { status: 'processing', error: null }); processNote(current); };
  } else st.hidden = true;

  $('#d-summary').innerHTML = summaryHtml(n);
  $('#d-summary').hidden = !$('#d-summary').innerHTML;

  // segments (re-rendus seulement s'ils changent, pour ne pas couper la lecture audio)
  const box = $('#d-segments');
  const sig = current + JSON.stringify(segs.map((s) => [s.id, s.transcript, s.hasAudio]));
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  const parts = [];
  for (const s of segs) {
    const txt = s.transcript == null ? '<span class="muted">En attente…</span>'
      : s.transcript ? esc(s.transcript).replace(/\[\?\]/g, '<span class="unsure">[?]</span>')
      : '<span class="muted">Rien d’intelligible.</span>';
    parts.push(`<div class="segment" data-seg="${esc(s.id)}">
      <div class="h"><span>${dateLabel(s.startedAt)}${s.durationSec ? ' · ' + dur(s.durationSec) : ''}</span>
      <span class="audio-actions"></span></div>
      <div class="audio-slot"></div>
      <div class="txt">${txt}</div></div>`);
  }
  box.innerHTML = parts.join('');
  for (const s of segs) {
    const el = box.querySelector(`[data-seg="${CSS.escape(s.id)}"]`);
    const r = await idb.get('audio', s.id).catch(() => null);
    if (!el.isConnected) return;
    const actions = el.querySelector('.audio-actions');
    if (r) {
      if (!audioUrls.has(s.id)) audioUrls.set(s.id, URL.createObjectURL(r.blob));
      el.querySelector('.audio-slot').innerHTML = `<audio controls preload="none" src="${audioUrls.get(s.id)}"></audio>`;
      actions.innerHTML = '<button class="linkbtn">Supprimer l’audio</button>';
      actions.querySelector('button').onclick = () => deleteAudio(current, s.id);
    } else {
      actions.textContent = s.hasAudio ? 'audio sur un autre appareil' : 'audio supprimé';
    }
  }
}

function summaryHtml(n) {
  const d = n.detailed;
  if (mode === 'short' || !d) return n.summaryShort ? n.summaryShort.split(/\n+/).map((p) => `<p>${esc(p)}</p>`).join('') : '';
  const list = (items) => `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
  let h = '';
  if (d.ideePrincipale) h += `<h3>Idée principale</h3><p>${esc(d.ideePrincipale)}</p>`;
  if (d.pointsCles?.length) h += `<h3>Points clés</h3>${list(d.pointsCles)}`;
  if (d.prochainesEtapes?.length) h += `<h3>Prochaines étapes</h3>${list(d.prochainesEtapes)}`;
  if (d.questionsOuvertes?.length) h += `<h3>Questions ouvertes</h3>${list(d.questionsOuvertes)}`;
  return h;
}

async function deleteAudio(id, segId) {
  if (!confirm('Supprimer cet audio ? La transcription est conservée.')) return;
  await idb.del('audio', segId);
  if (audioUrls.has(segId)) { URL.revokeObjectURL(audioUrls.get(segId)); audioUrls.delete(segId); }
  const n = notes.get(id);
  saveNote(id, { segments: n.segments.map((s) => s.id === segId ? { ...s, hasAudio: false } : s) });
}

function autoGrow(el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }

// ---------- événements ----------
function bindUi() {
  $('#opened-at').textContent = `Ouverte ${new Date(openedAt).toDateString() === new Date().toDateString() ? "aujourd'hui" : fmtShort.format(openedAt)} à ${fmtTime.format(openedAt)}`;
  $('#sort').value = sortMode;
  $('#sort').onchange = (e) => { sortMode = e.target.value; localStorage.setItem('sort', sortMode); renderList(); };
  $('#search').oninput = renderList;
  $('#list').onclick = (e) => { const li = e.target.closest('.note'); if (li) openDetail(li.dataset.id); };
  $('#record').onclick = () => startRecording(null);
  $('#stop').onclick = () => stopRecording(false);
  $('#rec-cancel').onclick = () => { if (confirm('Annuler cet enregistrement ?')) stopRecording(true); };
  $('#back').onclick = () => { current = null; show('home'); renderList(); };
  $('#d-append').onclick = () => startRecording(current);
  $('#d-regen').onclick = () => regenerate(current);
  $('#d-delete').onclick = async () => {
    const n = notes.get(current);
    if (!n || !confirm(`Supprimer « ${n.title} » et ses audios ?`)) return;
    for (const s of n.segments || []) await idb.del('audio', s.id).catch(() => {});
    notes.delete(current);
    fb.deleteDoc(noteRef(current)).catch((e) => toast('Erreur : ' + e.code));
    current = null; show('home'); renderList();
  };
  for (const b of document.querySelectorAll('.seg button')) {
    b.onclick = () => { mode = b.dataset.mode; localStorage.setItem('summaryMode', mode); renderDetail(); };
  }
  const t = $('#d-title');
  t.oninput = () => autoGrow(t);
  t.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); t.blur(); } };
  t.onblur = () => {
    const v = t.value.trim(), n = notes.get(current);
    if (n && v && v !== n.title) saveNote(current, { title: v, titleSource: 'user' });
  };
  $('#project-filter').onchange = async (e) => {
    let v = e.target.value;
    if (v === NEW_PROJECT) v = (await createProject()) || projectFilter;
    projectFilter = v; localStorage.setItem('projectFilter', v); renderList();
  };
  $('#d-project').onchange = async (e) => {
    let v = e.target.value;
    if (v === NEW_PROJECT) { v = await createProject(); if (!v) { renderProjectSelects(); return; } }
    saveNote(current, { project: v || null });
  };
  $('#s-reader-create').onclick = createReader;
  $('#s-import').onclick = () => $('#import-input').click();
  $('#import-input').onchange = async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    try { await importFiles(files); } catch (err) { console.error(err); toast('Import impossible : ' + (err.message || err)); }
  };
  $('#s-reader-copy').onclick = async () => { if (await copyText($('#s-reader-key').value)) toast('Clé copiée : colle-la dans Claude.'); };
  $('#s-reader-revoke').onclick = revokeReaders;
  $('#d-theme').onchange = (e) => saveNote(current, { theme: e.target.value, themeSource: 'user' });

  $('#open-settings').onclick = openSettings;
  $('#d-copy').onclick = copyCurrent;
  $('#d-share').onclick = shareCurrent;
  $('#s-export-notes').onclick = shareAllNotes;
  for (const b of document.querySelectorAll('.export-link')) b.onclick = openExport;
  $('#export-back').onclick = () => show(exportReturn);
  $('#settings-back').onclick = () => {
    const v = $('#s-model').value.trim();
    if (v) localStorage.setItem('model', v); else localStorage.removeItem('model');
    show('home');
  };
  $('#s-logout').onclick = async () => { if (confirm('Se déconnecter ?')) { unsub?.(); await fb.signOut(auth); } };
  $('#s-delete-audio').onclick = async () => {
    if (!confirm('Supprimer tous les audios de cet appareil ? Les transcriptions restent.')) return;
    await idb.clear('audio');
    for (const n of notes.values()) if ((n.segments || []).some((s) => s.hasAudio)) saveNote(n.id, { segments: n.segments.map((s) => ({ ...s, hasAudio: false })) });
    toast('Audios supprimés.');
    openSettings();
  };
  $('#s-reset-config').onclick = resetConfig;
  $('#login-reset').onclick = resetConfig;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && rec.mr && rec.mr.state === 'recording' && rec.wake?.released) {
      navigator.wakeLock?.request('screen').then((w) => (rec.wake = w)).catch(() => {});
    }
  });
}

async function openSettings() {
  show('settings');
  showReader();
  $('#s-model').value = localStorage.getItem('model') || '';
  $('#s-model').placeholder = localStorage.getItem('workingModel2') || 'automatique';
  $('#s-account').textContent = (user ? `Connecté : ${user.email}` : '') + (loadConfig() ? ` · projet ${loadConfig().projectId}` : '');
  $('#s-version').textContent = VERSION;
  try {
    const est = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    if (est) $('#s-storage').textContent = `Stockage local utilisé : ${(est.usage / 1e6).toFixed(1)} Mo${persisted ? ' (protégé)' : ''}`;
  } catch {}
}




// ---------- accès lecture seule pour Claude ----------
const readersCol = () => fb.collection(db, 'users', user.uid, 'readers');

function readerKeyText(k) {
  return 'CLÉ MES-MOTS (lecture seule) — à coller dans Claude\n' + JSON.stringify(k, null, 2);
}

async function createReader() {
  const btn = $('#s-reader-create');
  btn.disabled = true; btn.textContent = 'Création…';
  try {
    const cfg = loadConfig();
    const rnd = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, n);
    const email = `claude-lecteur-${rnd(8)}@mes-mots.app`;
    const password = rnd(28);
    const app2 = fb.initializeApp(cfg, 'lecteur-' + Date.now());
    const auth2 = fb.initializeAuth(app2, { persistence: fb.inMemoryPersistence });
    const cred = await fb.createUserWithEmailAndPassword(auth2, email, password);
    const readerUid = cred.user.uid;
    await fb.signOut(auth2).catch(() => {});
    await fb.setDoc(fb.doc(readersCol(), readerUid), { label: 'Claude', email, createdAt: Date.now() });
    const key = { apiKey: cfg.apiKey, projectId: cfg.projectId, ownerUid: user.uid, email, password };
    localStorage.setItem('readerKey', JSON.stringify(key));
    showReader();
    toast('Clé créée. Copie-la et colle-la dans Claude.', 4000);
  } catch (e) {
    console.error(e);
    toast('Création impossible : ' + (e.code || e.message), 6000);
  } finally {
    btn.disabled = false; btn.textContent = 'Autoriser Claude à lire mes notes';
  }
}

function showReader() {
  let key = null;
  try { key = JSON.parse(localStorage.getItem('readerKey')); } catch {}
  if (key && key.ownerUid !== user?.uid) key = null;
  $('#s-reader-box').hidden = !key;
  $('#s-reader-revoke').hidden = !key;
  $('#s-reader-create').textContent = key ? 'Créer une nouvelle clé' : 'Autoriser Claude à lire mes notes';
  if (key) $('#s-reader-key').value = readerKeyText(key);
}

async function revokeReaders() {
  if (!confirm('Retirer l’accès de Claude à tes notes ? Toutes les clés créées deviendront inutilisables.')) return;
  try {
    const snap = await fb.getDocs(readersCol());
    await Promise.all(snap.docs.map((d) => fb.deleteDoc(d.ref)));
    localStorage.removeItem('readerKey');
    showReader();
    toast('Accès retiré.');
  } catch (e) { toast('Erreur : ' + (e.code || e.message)); }
}


// ---------- import d'audios (ex. exportés de l'ancienne app) ----------
// Nom attendu : mes-mots_2026-11-30_19h45 Sono-Pool.m4a → date/heure + projet « Sono-Pool »
function parseImportName(name) {
  const base = name.replace(/\.[a-z0-9]+$/i, '');
  const m = base.match(/(\d{4})-(\d{2})-(\d{2})[_ T](\d{2})[h:](\d{2})(?:[ _-]+(.*))?$/i);
  if (!m) return { startedAt: null, project: null };
  const [, y, mo, d, h, mi, rest] = m;
  const startedAt = new Date(+y, +mo - 1, +d, +h, +mi).getTime();
  const project = (rest || '').replace(/\(interrompu\)/i, '').replace(/[_]+/g, ' ').trim() || null;
  return { startedAt, project };
}

async function fileHash(file) {
  const head = await file.slice(0, 65536).arrayBuffer();
  const buf = await crypto.subtle.digest('SHA-256', new Uint8Array([...new TextEncoder().encode(file.size + ':'), ...new Uint8Array(head)]));
  return Array.from(new Uint8Array(buf).slice(0, 10), (b) => b.toString(16).padStart(2, '0')).join('');
}

function audioDuration(blob) {
  return new Promise((res) => {
    const a = new Audio(); const url = URL.createObjectURL(blob);
    const done = (v) => { URL.revokeObjectURL(url); res(v); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(isFinite(a.duration) ? Math.round(a.duration) : Math.round(blob.size / 6000));
    a.onerror = () => done(Math.round(blob.size / 6000));
    setTimeout(() => done(Math.round(blob.size / 6000)), 1500);
    a.src = url;
  });
}

async function importFiles(files) {
  files = [...files].sort((a, b) => a.name.localeCompare(b.name));
  if (!files.length) return;
  const existingSegs = new Set([...notes.values()].flatMap((n) => (n.segments || []).map((s) => s.id)));
  let added = 0, skipped = 0;
  const ids = [];
  for (const f of files) {
    const segId = 'imp_' + await fileHash(f);
    if (existingSegs.has(segId)) { skipped++; continue; }
    existingSegs.add(segId);
    const { startedAt, project } = parseImportName(f.name);
    const t = startedAt || f.lastModified || Date.now();
    let proj = null;
    if (project) {
      proj = allProjects().find((p) => norm(p) === norm(project)) || project;
      if (!projectNames.some((p) => norm(p) === norm(proj))) {
        projectNames = [...projectNames, proj];
        fb.setDoc(metaRef(), { names: projectNames }).catch(() => {});
      }
    }
    const mime = (f.type || (/\.webm$/i.test(f.name) ? 'audio/webm' : /\.mp3$/i.test(f.name) ? 'audio/mpeg' : /\.wav$/i.test(f.name) ? 'audio/wav' : 'audio/mp4')).split(';')[0];
    const blob = new Blob([await f.arrayBuffer()], { type: mime });
    await idb.put('audio', segId, { blob, mime });
    const id = fb.doc(notesCol()).id;
    saveNote(id, {
      title: `Idée du ${fmtShort.format(t)} à ${fmtTime.format(t)}`,
      titleSource: 'none', theme: 'Autre', themeSource: 'none', project: proj,
      createdAt: t, openedAt: t, importedFrom: f.name,
      segments: [{ id: segId, startedAt: t, durationSec: await audioDuration(blob), transcript: null, hasAudio: true }],
      status: 'processing', summaryShort: '', detailed: null, error: null,
    });
    ids.push(id); added++;
  }
  toast(added
    ? `${added} audio${added > 1 ? 's' : ''} importé${added > 1 ? 's' : ''}${skipped ? `, ${skipped} déjà présent${skipped > 1 ? 's' : ''}` : ''}. Synthèses une par une…`
    : 'Ces audios sont déjà importés.', 5000);
  show('home');
  for (const id of ids) processNote(id);
}

// ---------- copier / partager le texte d'une note ----------
function noteMarkdown(n, m = mode, withTranscript = false) {
  const d = n.detailed || {};
  const lines = [`# ${n.title}`, `${dateLabel(n.createdAt)} · ${n.project ? 'Projet ' + n.project + ' · ' : ''}${n.theme || 'Autre'}`, ''];
  const list = (h, arr) => { if (arr?.length) lines.push(`## ${h}`, ...arr.map((x) => `- ${x}`), ''); };
  if (m === 'long' && n.detailed) {
    if (d.ideePrincipale) lines.push('## Idée principale', d.ideePrincipale, '');
    list('Points clés', d.pointsCles);
    list('Prochaines étapes', d.prochainesEtapes);
    list('Questions ouvertes', d.questionsOuvertes);
  } else if (n.summaryShort) lines.push(n.summaryShort, '');
  if (withTranscript) {
    const t = (n.segments || []).filter((x) => x.transcript).map((x) => x.transcript).join('\n\n');
    if (t) lines.push('## Transcription', t, '');
  }
  return lines.join('\n').trim() + '\n';
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  }
}

async function copyCurrent() {
  const n = notes.get(current); if (!n) return;
  if (await copyText(noteMarkdown(n))) {
    toast(`Copié (${mode === 'long' ? 'version détaillée' : 'version courte'}). Colle-le dans Claude.`);
    const b = $('#d-copy'); b.classList.add('done'); setTimeout(() => b.classList.remove('done'), 1500);
  } else toast('Copie impossible : utilise Partager.');
}

async function shareCurrent() {
  const n = notes.get(current); if (!n) return;
  const text = noteMarkdown(n);
  if (navigator.share) {
    try { await navigator.share({ title: n.title, text }); } catch (e) { if (e.name !== 'AbortError') toast('Partage impossible.'); }
  } else if (await copyText(text)) toast('Partage indisponible ici : texte copié à la place.');
}

async function shareAllNotes() {
  const arr = [...notes.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (!arr.length) { toast('Aucune note.'); return; }
  const md = `# Mes-Mots — ${arr.length} notes (export du ${fmtDate.format(Date.now())})\n\n` +
    arr.map((n) => noteMarkdown(n, 'long', true).replace(/^# /, '## ').replace(/\n## /g, '\n### ')).join('\n---\n\n');
  const d = new Date(), name = `mes-mots_${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.md`;
  const file = new File([md], name, { type: 'text/markdown' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); a.remove();
}

// ---------- export des audios (sans Firebase) ----------
let exportReturn = 'home';
const extFor = (mime) => /webm/.test(mime) ? 'webm' : /ogg/.test(mime) ? 'ogg' : /mpeg|mp3/.test(mime) ? 'mp3' : /wav/.test(mime) ? 'wav' : 'm4a';
const timeFromSegId = (id) => { const t = parseInt(String(id).replace(/^seg_/, '').slice(0, -6), 36); return t > 1e12 && t < 4e12 ? t : null; };
const pad = (n) => String(n).padStart(2, '0');
const fileStamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}h${pad(d.getMinutes())}`; };

async function collectAudios() {
  const out = [];
  for (const store of ['audio', 'drafts']) {
    const keys = await idb.keys(store).catch(() => []);
    for (const k of keys) {
      const r = await idb.get(store, k).catch(() => null);
      if (!r?.blob) continue;
      const mime = (r.mime || r.blob.type || 'audio/mp4').split(';')[0];
      const t = r.startedAt || timeFromSegId(k) || Date.now();
      const seg = [...notes.values()].flatMap((n) => (n.segments || []).map((s) => ({ s, n }))).find((x) => x.s.id === k);
      const title = seg?.n?.title ? ' ' + seg.n.title.replace(/[\\/:*?"<>|]+/g, '').slice(0, 40) : '';
      out.push({ key: k, store, t, size: r.blob.size, file: new File([r.blob], `mes-mots_${fileStamp(t)}${title}${store === 'drafts' ? ' (interrompu)' : ''}.${extFor(mime)}`, { type: mime }) });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

async function shareFiles(files) {
  if (navigator.canShare?.({ files })) {
    try { await navigator.share({ files }); return true; }
    catch (e) { if (e.name === 'AbortError') return true; console.warn(e); }
  }
  // repli : téléchargement classique
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    await new Promise((r) => setTimeout(r, 400));
  }
  return true;
}

async function openExport() {
  exportReturn = [...document.querySelectorAll('.screen')].find((s) => !s.hidden)?.id || 'home';
  show('export');
  const list = $('#export-list');
  list.innerHTML = '<p class="muted small"><span class="spinner"></span>Recherche des audios…</p>';
  const items = await collectAudios();
  $('#export-all').hidden = items.length < 2;
  if (!items.length) { list.innerHTML = '<p class="muted">Aucun audio sur cet appareil.</p>'; return; }
  list.innerHTML = items.map((it, i) => `<div class="segment"><div class="h"><span>${dateLabel(it.t)} · ${it.size > 1e6 ? (it.size / 1e6).toFixed(1) + " Mo" : Math.max(1, Math.round(it.size / 1e3)) + " Ko"}</span>
    <button class="btn ghost small" data-i="${i}">Partager</button></div><div class="muted small">${esc(it.file.name)}</div></div>`).join('');
  list.onclick = (e) => { const b = e.target.closest('button[data-i]'); if (b) shareFiles([items[+b.dataset.i].file]); };
  $('#export-all').onclick = () => shareFiles(items.map((it) => it.file));
}

// ---------- démarrage ----------
async function main() {
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
    // une nouvelle version prend la main : on recharge une fois (jamais pendant un enregistrement)
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded || rec.mr) return;
      reloaded = true; location.reload();
    });
  }
  navigator.storage?.persist?.().catch(() => {});
  bindUi();
  for (const el of document.querySelectorAll('.app-version')) el.textContent = VERSION;
  const cfg = loadConfig();
  if (!cfg) { setupScreen(); return; }
  try {
    await initFirebase(cfg);
  } catch (e) {
    console.error(e);
    document.body.innerHTML = `<p style="padding:40px;text-align:center">Impossible de charger Firebase.<br><small>${esc(e.message)}</small></p>`;
    return;
  }
  fb.onAuthStateChanged(auth, (u) => {
    user = u;
    if (!u) { notes.clear(); loginScreen(); return; }
    if ($('#recorder').hidden) show('home');
    subscribeNotes();
    checkDrafts();
  });
}

main();
