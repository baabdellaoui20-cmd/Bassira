// =====================================================================
// Bassira - comptes et base de données
// Mode réel : Firebase Authentication + Realtime Database (API REST).
// Mode démo : même fonctionnement, mais tout est gardé sur le téléphone.
// =====================================================================

// ---------- CONFIGURATION (à remplir après la création du projet Firebase) ----------
const FIREBASE = {
  apiKey: 'AIzaSyCmQaOj8QqateiguLJpXoNTft9GE2empPo',
  dbUrl: 'https://bassira-8650a-default-rtdb.europe-west1.firebasedatabase.app'
};
const SUPPORT = {
  tel: '+212600000000',      // numéro du service client (à remplacer)
  whatsapp: '212600000000'   // même numéro, sans + ni espaces
};
const APP_URL = 'https://baabdellaoui20-cmd.github.io/Bassira/';
const DOMAINE_COMPTES = '@bassira.app';   // l'identifiant devient identifiant@bassira.app pour Firebase

// Cartes d'essai du mode démo (numéro de série → code d'activation)
const CARTES_DEMO = {
  'BSR-DEMO-0001': 'K7M2QX9P', 'BSR-DEMO-0002': 'R4TW8NHC', 'BSR-DEMO-0003': 'M9PZ3KDV',
  'BSR-DEMO-0004': 'H6YB2QFE', 'BSR-DEMO-0005': 'T3XN7GJA'
};

// ---------- Mémoire du téléphone ----------
const Store = {
  get(k, d) { try { const v = localStorage.getItem('bsr_' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('bsr_' + k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem('bsr_' + k); } catch (e) {} }
};
const modeDemo = () => !FIREBASE.apiKey || !FIREBASE.dbUrl || Store.get('forceDemo', false);

// ---------- Formats ----------
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // sans 0/O ni 1/I/L, pour éviter les confusions
function hasard(n) {
  const t = new Uint32Array(n); crypto.getRandomValues(t);
  return Array.from(t, x => ALPHABET[x % ALPHABET.length]).join('');
}
const normSerie = s => s.toUpperCase().replace(/\s/g, '').replace(/[^A-Z0-9-]/g, '');
const normCode = s => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const joliCode = c => c.length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : c;
const normIdent = s => s.trim().toLowerCase();
const identValide = s => /^[a-z0-9._-]{3,30}$/.test(s);
const serieDeInvitation = inv => inv.split('-').slice(0, -1).join('-');
const jour = (decalage = 0) => { const d = new Date(Date.now() - decalage * 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

class ErreurBassira extends Error { constructor(code, detail) { super(code); this.code = code; this.detail = detail; } }

// ---------- Comptes ----------
const CLE_SESSION = window.BASSIRA_ADMIN ? 'session_admin' : 'session';   // la console admin a sa propre session
const Auth = {
  session: Store.get(CLE_SESSION, null),        // {uid, ident, refresh, jeton, exp}
  sauver() { Store.set(CLE_SESSION, this.session); },

  async _google(chemin, corps) {
    let r;
    try {
      r = await fetch('https://identitytoolkit.googleapis.com/v1/' + chemin + '?key=' + FIREBASE.apiKey,
        {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(corps)});
    } catch (e) { throw new ErreurBassira('err_net'); }
    const j = await r.json();
    if (!r.ok) {
      const m = (j.error && j.error.message) || '';
      if (m.startsWith('EMAIL_EXISTS')) throw new ErreurBassira('EXISTE');
      if (/INVALID_LOGIN|EMAIL_NOT_FOUND|INVALID_PASSWORD|INVALID_EMAIL/.test(m)) throw new ErreurBassira('err_login');
      if (m.startsWith('WEAK_PASSWORD')) throw new ErreurBassira('err_pass');
      if (m.startsWith('TOO_MANY')) throw new ErreurBassira('err_many');
      throw new ErreurBassira('err_generic', m);
    }
    return j;
  },

  async inscrire(ident, mdp) {
    if (modeDemo()) {
      const comptes = Store.get('demo_comptes', {});
      if (comptes[ident]) throw new ErreurBassira('EXISTE');
      comptes[ident] = {mdp, uid: 'demo-' + hasard(10)}; Store.set('demo_comptes', comptes);
      this.session = {uid: comptes[ident].uid, ident}; this.sauver(); return;
    }
    const j = await this._google('accounts:signUp', {email: ident + DOMAINE_COMPTES, password: mdp, returnSecureToken: true});
    this.session = {uid: j.localId, ident, refresh: j.refreshToken, jeton: j.idToken, exp: Date.now() + j.expiresIn * 1000}; this.sauver();
  },

  async connecter(ident, mdp) {
    if (modeDemo()) {
      const c = Store.get('demo_comptes', {})[ident];
      if (!c || c.mdp !== mdp) throw new ErreurBassira('err_login');
      this.session = {uid: c.uid, ident}; this.sauver(); return;
    }
    const j = await this._google('accounts:signInWithPassword', {email: ident + DOMAINE_COMPTES, password: mdp, returnSecureToken: true});
    this.session = {uid: j.localId, ident, refresh: j.refreshToken, jeton: j.idToken, exp: Date.now() + j.expiresIn * 1000}; this.sauver();
  },

  // Crée le compte, ou se connecte s'il existe déjà avec ce mot de passe
  async inscrireOuConnecter(ident, mdp) {
    try { await this.inscrire(ident, mdp); }
    catch (e) {
      if (e.code !== 'EXISTE') throw e;
      try { await this.connecter(ident, mdp); } catch (e2) { throw new ErreurBassira(e2.code === 'err_login' ? 'err_exists' : e2.code); }
    }
  },

  // Jeton d'accès valable 1 heure, renouvelé automatiquement
  async jeton() {
    if (modeDemo() || !this.session) return '';
    if (this.session.jeton && this.session.exp - 60000 > Date.now()) return this.session.jeton;
    let r;
    try {
      r = await fetch('https://securetoken.googleapis.com/v1/token?key=' + FIREBASE.apiKey, {method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(this.session.refresh)});
    } catch (e) { throw new ErreurBassira('err_net'); }
    const j = await r.json();
    if (!r.ok) { this.deconnecter(); throw new ErreurBassira('err_login'); }
    Object.assign(this.session, {jeton: j.id_token, refresh: j.refresh_token, exp: Date.now() + j.expires_in * 1000}); this.sauver();
    return j.id_token;
  },

  deconnecter() { this.session = null; Store.del(CLE_SESSION); if (!window.BASSIRA_ADMIN) Store.del('compte'); }
};

// ---------- Base de données ----------
const DB = {
  // --- mode démo : un arbre JSON dans la mémoire du téléphone ---
  _arbre() {
    let a = Store.get('demo_db', null);
    if (!a) { a = {activation: {}, cannes: {}}; for (const [s, c] of Object.entries(CARTES_DEMO)) a.activation[s] = {[c]: true}; Store.set('demo_db', a); }
    return a;
  },
  _lire(a, chemin) { return chemin.split('/').filter(Boolean).reduce((o, k) => (o == null ? null : o[k] ?? null), a); },
  _ecrire(a, chemin, val) {
    const ks = chemin.split('/').filter(Boolean); let o = a;
    for (const k of ks.slice(0, -1)) { if (typeof o[k] !== 'object' || o[k] === null) o[k] = {}; o = o[k]; }
    if (val === null) delete o[ks.at(-1)]; else o[ks.at(-1)] = JSON.parse(JSON.stringify(val));
  },

  // --- mode réel : API REST Firebase ---
  async _req(chemin, methode, corps, extra) {
    const url = FIREBASE.dbUrl.replace(/\/$/, '') + '/' + chemin + '.json?auth=' + encodeURIComponent(await Auth.jeton()) + (extra || '');
    let r;
    try { r = await fetch(url, {method: methode, body: corps === undefined ? undefined : JSON.stringify(corps)}); }
    catch (e) { throw new ErreurBassira('err_net'); }
    if (r.status === 401 || r.status === 403) throw new ErreurBassira('REFUS');
    if (!r.ok) throw new ErreurBassira('err_generic', 'HTTP ' + r.status);
    return r.json();
  },

  async get(chemin, superficiel) {
    if (modeDemo()) { const v = this._lire(this._arbre(), chemin); if (superficiel && v && typeof v === 'object') return Object.fromEntries(Object.keys(v).map(k => [k, true])); return v; }
    return this._req(chemin, 'GET', undefined, superficiel ? '&shallow=true' : '');
  },
  async put(chemin, val) {
    if (modeDemo()) { const a = this._arbre(); this._ecrire(a, chemin, val); Store.set('demo_db', a); return; }
    await this._req(chemin, 'PUT', val);
  },
  async post(chemin, val) {
    if (modeDemo()) { const k = '-' + Date.now().toString(36) + hasard(4); await this.put(chemin + '/' + k, val); return k; }
    return (await this._req(chemin, 'POST', val)).name;
  },
  // Plusieurs écritures en une fois : {"cannes/X/a": 1, "invitations/Y": null}
  async patch(maj) {
    if (modeDemo()) { const a = this._arbre(); for (const [k, v] of Object.entries(maj)) this._ecrire(a, k, v); Store.set('demo_db', a); return; }
    await this._req('', 'PATCH', maj);
  },
  async del(chemin) { return this.put(chemin, null); }
};

// ---------- Actions du compte ----------
// Activation : le numéro de série et le code de la carte lient la canne au compte (une seule fois)
async function activerCanne(serie, code, ident, mdp, nom, tel) {
  await Auth.inscrireOuConnecter(ident, mdp);
  const uid = Auth.session.uid;
  if (modeDemo()) {
    const ok = DB._lire(DB._arbre(), 'activation/' + serie + '/' + code) === true;
    const deja = DB._lire(DB._arbre(), 'cannes/' + serie + '/proprietaire');
    if (!ok || (deja && deja !== uid)) throw new ErreurBassira('err_code');
  }
  try {
    await DB.patch({
      ['cannes/' + serie + '/proprietaire']: uid,
      ['cannes/' + serie + '/cle']: code,
      ['cannes/' + serie + '/profil']: {nom: nom || '', tel: tel || ''},
      ['utilisateurs/' + uid]: {serie, role: 'proprietaire', nom: nom || ''}
    });
  } catch (e) { throw new ErreurBassira(e.code === 'REFUS' ? 'err_code' : e.code, e.detail); }
  const compte = {serie, role: 'proprietaire', nom: nom || ''}; Store.set('compte', compte); return compte;
}

// Un proche rejoint la canne avec un code d'invitation à usage unique
async function rejoindreCanne(inv, ident, mdp, nom) {
  inv = normSerie(inv);
  const serie = serieDeInvitation(inv);
  if (!serie) throw new ErreurBassira('err_inv');
  await Auth.inscrireOuConnecter(ident, mdp);
  const uid = Auth.session.uid;
  if (modeDemo()) {
    const i = DB._lire(DB._arbre(), 'invitations/' + inv);
    if (!i || i.serie !== serie || Date.now() - i.t > 48 * 3600e3) throw new ErreurBassira('err_inv');
  }
  try {
    await DB.patch({
      ['cannes/' + serie + '/membres/' + uid]: inv,
      ['cannes/' + serie + '/noms/' + uid]: nom || ident,
      ['invitations/' + inv]: null,
      ['utilisateurs/' + uid]: {serie, role: 'proche', nom: nom || ident}
    });
  } catch (e) { throw new ErreurBassira(e.code === 'REFUS' ? 'err_inv' : e.code, e.detail); }
  const compte = {serie, role: 'proche', nom: nom || ident}; Store.set('compte', compte); return compte;
}

// Connexion simple : retrouve la canne liée au compte
async function connecterCompte(ident, mdp) {
  await Auth.connecter(ident, mdp);
  const u = await DB.get('utilisateurs/' + Auth.session.uid);
  if (!u || !u.serie) { Auth.deconnecter(); throw new ErreurBassira('err_nocane'); }
  Store.set('compte', u); return u;
}

async function creerInvitation(serie) {
  const inv = serie + '-' + hasard(6);
  await DB.put('invitations/' + inv, {serie, t: Date.now()});
  return inv;
}
