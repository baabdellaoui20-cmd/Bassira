// =====================================================================
// Bassira v3 - logique de l'application
// Profils : UTILISATEUR (personne non voyante, guidage vocal) et PROCHE (suivi)
// Dépend de : i18n.js (textes), backend.js (comptes et base de données)
// =====================================================================
'use strict';
{
const $ = id => document.getElementById(id);
const BLE_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';   // même UUID dans le code ESP32
const BLE_NOTIF   = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

// =====================================================================
// LANGUE
// =====================================================================
let langue = Store.get('langue', null) || (/^ar/i.test(navigator.language) ? 'ar' : /^en/i.test(navigator.language) ? 'en' : 'fr');
const T = () => TEXTES[langue];
function t(k, v) {
  let s = TEXTES[langue][k] ?? TEXTES.fr[k] ?? k;
  if (v) s = s.replace(/\{(\w+)\}/g, (m, x) => v[x] ?? '');
  return s;
}
const nombre = (x, dec) => dec ? x.toFixed(dec).replace('.', T().sep) : String(Math.round(x));
const metres = m => m < 1000 ? t('m', {n: Math.round(m / 10) * 10}) : t('km', {n: nombre(m / 1000, 1)});
const distObstacle = cm => cm < 100 ? t('cm', {n: cm}) : t('m', {n: nombre(cm / 100, 1)});
const direction = deg => T().dirs[Math.round(deg / 45) % 8];
const heure = ts => new Date(ts).toLocaleTimeString(T().locale, {hour: '2-digit', minute: '2-digit'});
const typeAlerte = ty => TEXTES[langue]['type_' + ty] || ty;

function appliquerLangue() {
  document.documentElement.lang = langue;
  document.documentElement.dir = langue === 'ar' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-t]').forEach(e => { e.textContent = t(e.dataset.t); });
  document.querySelectorAll('.langs').forEach(g => g.replaceChildren(...Object.keys(TEXTES).map(l => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = TEXTES[l].langue; b.lang = l;
    b.setAttribute('aria-pressed', String(l === langue));
    b.onclick = () => { langue = l; Store.set('langue', l); appliquerLangue(); };
    return b;
  })));
  majDynamique();
}
function majDynamique() {
  document.querySelectorAll('.demoBadge').forEach(b => b.hidden = !modeDemo());
  $('demoActif').hidden = !modeDemo();
  $('demoInactif').hidden = modeDemo();
  $('demoQuit').hidden = !(FIREBASE.apiKey && FIREBASE.dbUrl);
  const sel = $('immobile'), val = Store.get('immobileMin', 30);
  sel.replaceChildren(...[0, 15, 30, 60, 120].map(n => new Option(n ? t('min', {n}) : t('still_off'), n, false, n === val)));
  if (compte) { majEtatU(); majEntete(); }
  if (dernier) afficher(dernier);
  if ($('lieux').classList.contains('active')) afficherLieux();
  if ($('aide').classList.contains('active')) remplirAide();
  if ($('reglages').classList.contains('active')) remplirReglages();
  majZoneTexte();
}

// =====================================================================
// OUTILS
// =====================================================================
const rad = x => x * Math.PI / 180;
function distanceM(a, b) {
  const R = 6371000, dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function cap(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
let audio = null;
addEventListener('pointerdown', () => { if (!audio) try { audio = new AudioContext(); } catch (e) {} });
function bip(freq = 1000, duree = 0.2, fois = 1) {
  if (!audio) return;
  for (let i = 0; i < fois; i++) {
    const o = audio.createOscillator(), g = audio.createGain(), t0 = audio.currentTime + i * (duree + 0.2);
    o.frequency.value = freq; o.connect(g); g.connect(audio.destination);
    g.gain.setValueAtTime(0.3, t0); g.gain.setValueAtTime(0, t0 + duree); o.start(t0); o.stop(t0 + duree);
  }
}
const vibrer = motif => { try { navigator.vibrate && navigator.vibrate(motif); } catch (e) {} };
function alarme() { vibrer([400, 200, 400, 200, 800]); bip(1200, 0.3, 3); }
async function notifier(titre, corps) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    reg.showNotification(titre, {body: corps, icon: 'icon-192.png', badge: 'icon-192.png', tag: 'bassira-' + Date.now(), vibrate: [400, 200, 400]});
  } catch (e) {}
}
function messageErreur(e) {
  if (e instanceof ErreurBassira) {
    if (e.code === 'err_generic') return t('err_generic', {e: e.detail || ''});
    if (e.code === 'REFUS') return t('err_noaccess');
    return t(e.code);
  }
  return t('err_generic', {e: e.message});
}

// ---------- Stations de tram de Casablanca (OpenStreetMap, gardées 7 jours) ----------
let stations = [], erreurTram = '';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const BBOX = '(33.40,-7.80,33.70,-7.40)';
const REQ = '[out:json][timeout:25];(' +
  'nwr["railway"="tram_stop"]' + BBOX + ';nwr["public_transport"="stop_position"]["tram"="yes"]' + BBOX + ';' +
  'nwr["public_transport"="platform"]["tram"="yes"]' + BBOX + ';nwr["public_transport"="station"]["tram"="yes"]' + BBOX + ';' +
  'nwr["railway"="station"]["station"~"tram|light_rail"]' + BBOX + ';);out center tags;';
const nomStation = s => s.noms[langue] || s.noms.def;
async function chargerStations() {
  const cache = Store.get('trams3', null);
  if (cache && Date.now() - cache.t < 7 * 864e5 && cache.s.length) { stations = cache.s; return; }
  const erreurs = [];
  for (const url of OVERPASS) {
    const ctl = new AbortController(), minut = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(url, {method: 'POST', body: 'data=' + encodeURIComponent(REQ),
        headers: {'Content-Type': 'application/x-www-form-urlencoded'}, signal: ctl.signal});
      clearTimeout(minut);
      if (!r.ok) { erreurs.push(new URL(url).host + ' : ' + r.status); continue; }
      const j = await r.json(), groupes = {};
      for (const n of j.elements || []) {
        const tg = n.tags || {}, def = tg['name:fr'] || tg.name;
        const lat = n.lat ?? n.center?.lat, lon = n.lon ?? n.center?.lon;
        if (!def || lat == null) continue;
        const g = groupes[def] = groupes[def] || {pts: [], noms: {def}};
        g.pts.push([lat, lon]);
        for (const l of ['fr', 'en', 'ar']) if (tg['name:' + l]) g.noms[l] = tg['name:' + l];
      }
      stations = Object.values(groupes).map(g => ({noms: g.noms,
        lat: g.pts.reduce((s, p) => s + p[0], 0) / g.pts.length, lon: g.pts.reduce((s, p) => s + p[1], 0) / g.pts.length}));
      if (stations.length) { Store.set('trams3', {t: Date.now(), s: stations}); erreurTram = ''; return; }
      erreurs.push(new URL(url).host + ' : 0');
    } catch (e) { clearTimeout(minut); erreurs.push(new URL(url).host + ' : ' + (e.name === 'AbortError' ? 'timeout' : e.message)); }
  }
  erreurTram = erreurs.join(' · ');
}
function plusProche(p) {
  let best = null;
  for (const s of stations) { const d = distanceM(p, [s.lat, s.lon]); if (!best || d < best.d) best = {s, d}; }
  return best;
}
let stationsPretes = chargerStations();

// =====================================================================
// NAVIGATION ET SESSION
// =====================================================================
let compte = Store.get('compte', null);          // {serie, role, nom}
const S = () => compte.serie;
let vuePrincipale = 'auth';
function montrer(v) {
  document.querySelectorAll('.vue').forEach(s => s.classList.toggle('active', s.id === v));
  if (v === 'utilisateur' || v === 'proche' || v === 'auth') vuePrincipale = v;
  scrollTo(0, 0);
  if (v === 'proche') demarrerProche();
  if (v === 'reglages') remplirReglages();
  if (v === 'lieux') afficherLieux();
  if (v === 'aide') remplirAide();
}
document.querySelectorAll('.retour').forEach(b => b.onclick = () => montrer(vuePrincipale));
$('uAide').onclick = $('pAide').onclick = () => montrer('aide');
$('uReg').onclick = $('pReg').onclick = () => montrer('reglages');

function ouvrirSession(c) {
  compte = c; Store.set('compte', c);
  majDynamique();
  if (c.role === 'proche') montrer('proche');
  else { montrer('utilisateur'); initUtilisateur(); }
}

// =====================================================================
// CONNEXION, ACTIVATION, INVITATION
// =====================================================================
function choisirOnglet(id) {
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.onglet === id)));
  document.querySelectorAll('.onglet').forEach(f => f.classList.toggle('active', f.id === id));
  $('authMsg').textContent = '';
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => choisirOnglet(b.dataset.onglet));
choisirOnglet('oActiver');
// Carte d'activation scannée (QR code) : le numéro de série est déjà rempli
const serieQR = new URLSearchParams(location.search).get('serie');
if (serieQR) $('aSerie').value = normSerie(serieQR);

async function soumettre(form, action) {
  const btn = form.querySelector('button[type=submit]'), txt = btn.textContent;
  $('authMsg').className = 'err'; $('authMsg').textContent = '';
  btn.disabled = true; btn.textContent = t('working');
  try { ouvrirSession(await action()); }
  catch (e) { $('authMsg').textContent = messageErreur(e); }
  finally { btn.disabled = false; btn.textContent = txt; }
}
function verifierCompte(ident, mdp) {
  if (!identValide(ident)) throw new ErreurBassira('err_user_fmt');
  if (mdp.length < 6) throw new ErreurBassira('err_pass');
}
$('oActiver').onsubmit = e => {
  e.preventDefault();
  soumettre(e.target, async () => {
    const serie = normSerie($('aSerie').value), code = normCode($('aCode').value), ident = normIdent($('aIdent').value), mdp = $('aMdp').value;
    if (!serie || !code || !ident || !mdp) throw new ErreurBassira('err_fields');
    if (code.length !== 8) throw new ErreurBassira('err_code');
    verifierCompte(ident, mdp);
    return activerCanne(serie, code, ident, mdp, $('aNom').value.trim(), $('aTel').value.trim());
  });
};
$('oConnexion').onsubmit = e => {
  e.preventDefault();
  soumettre(e.target, async () => {
    const ident = normIdent($('cIdent').value), mdp = $('cMdp').value;
    if (!ident || !mdp) throw new ErreurBassira('err_fields');
    return connecterCompte(ident, mdp);
  });
};
$('oRejoindre').onsubmit = e => {
  e.preventDefault();
  soumettre(e.target, async () => {
    const inv = $('jInv').value, ident = normIdent($('jIdent').value), mdp = $('jMdp').value;
    if (!inv.trim() || !ident || !mdp) throw new ErreurBassira('err_fields');
    verifierCompte(ident, mdp);
    return rejoindreCanne(inv, ident, mdp, $('jNom').value.trim());
  });
};

// ---------- Mode démo ----------
$('demoOn').onclick = () => { Store.set('forceDemo', true); Auth.deconnecter(); compte = null; majDynamique(); };
$('demoQuit').onclick = () => { Store.set('forceDemo', false); Auth.deconnecter(); compte = null; majDynamique(); };
async function demoRapide(role) {
  const S0 = 'BSR-DEMO-0001', ident = role === 'proche' ? 'demo-proche' : 'demo-utilisateur';
  await Auth.inscrireOuConnecter(ident, 'demo123');
  const uid = Auth.session.uid, maj = {};
  if (!(await DB.get('cannes/' + S0 + '/profil'))) maj['cannes/' + S0 + '/profil'] = {nom: 'Ahmed', tel: '+212600000000'};
  if (role === 'proche') {
    Object.assign(maj, {['cannes/' + S0 + '/membres/' + uid]: 'demo', ['cannes/' + S0 + '/noms/' + uid]: 'Salma',
      ['utilisateurs/' + uid]: {serie: S0, role: 'proche', nom: 'Salma'}});
  } else {
    Object.assign(maj, {['cannes/' + S0 + '/proprietaire']: uid, ['cannes/' + S0 + '/cle']: CARTES_DEMO[S0],
      ['utilisateurs/' + uid]: {serie: S0, role: 'proprietaire', nom: 'Ahmed'}});
  }
  await DB.patch(maj);
  ouvrirSession({serie: S0, role, nom: role === 'proche' ? 'Salma' : 'Ahmed'});
}
$('demoU').onclick = () => demoRapide('proprietaire').catch(e => $('authMsg').textContent = messageErreur(e));
$('demoP').onclick = () => demoRapide('proche').catch(e => $('authMsg').textContent = messageErreur(e));

// =====================================================================
// PROFIL UTILISATEUR (non-voyant)
// =====================================================================
let pos = null, gpsActif = false, cible = null, derniereAnnonce = 0, demarre = false;
let bleOk = false, bleDev = null, canneBatt = null, canneCharge = false, battAverti = 101;
let envoiOk = 's_none', dernierEnvoi = 0, dernierHisto = 0, utilInit = false;

function dire(texte, urgent) {
  $('annonce').textContent = texte;
  try {
    if (urgent) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(texte), lg = T().voixLangue;
    u.lang = lg; u.rate = Store.get('vitesse', 1);
    const voix = speechSynthesis.getVoices();
    u.voice = voix.find(v => v.lang.replace('_', '-') === lg) || voix.find(v => v.lang.slice(0, 2) === lg.slice(0, 2)) || null;
    speechSynthesis.speak(u);
  } catch (e) {}
}
function majEtatU() {
  if (!compte || compte.role === 'proche') return;
  const gps = pos ? t('st_gps_on', {m: Math.round(pos.acc)}) : gpsActif ? t('st_gps_search') : t('st_gps_off');
  let can = bleOk ? t('st_cane_on') : t('st_cane_off');
  if (bleOk && canneBatt != null) can += ', ' + t('st_batt', {b: canneBatt});
  if (bleOk && canneCharge) can += ', ' + t('st_charging');
  $('uEtat').textContent = gps + ' · ' + can + ' · ' + t('st_send', {s: t(envoiOk)});
}

function initUtilisateur() {
  majEtatU();
  $('uOverlay').style.display = demarre ? 'none' : 'flex';
  if (!demarre) $('annonce').textContent = t('u_touch');
  if (utilInit) return;
  utilInit = true;
  synchroniserLieux();
  // Nettoyage des alertes de plus de 7 jours
  DB.get('cannes/' + S() + '/alertes').then(j => {
    for (const [k, a] of Object.entries(j || {})) if (a.t < Date.now() - 7 * 864e5) DB.del('cannes/' + S() + '/alertes/' + k).catch(() => {});
  }).catch(() => {});
  // Nettoyage de l'historique de plus de 7 jours
  DB.get('historique/' + S(), true).then(j => {
    if (!j) return;
    for (const k of Object.keys(j)) if (k < jour(7)) DB.del('historique/' + S() + '/' + k).catch(() => {});
  }).catch(() => {});
}
$('uOverlay').onclick = () => {
  demarre = true; $('uOverlay').style.display = 'none';
  activerSecousse();
  demarrerGPS();
  setTimeout(annonceStatut, 300);
};
function annonceStatut() {
  const p = [t('v_ready'), bleOk ? t('v_cane_on') : t('v_cane_off')];
  if (bleOk && canneBatt != null) p.push(t('v_cane_batt', {b: canneBatt}));
  p.push(pos ? t('v_gps_on') : t('v_gps_wait'), t('v_menu'));
  dire(p.join(' '), true);
}

function demarrerGPS() {
  if (gpsActif || !navigator.geolocation) return;
  gpsActif = true; majEtatU();
  navigator.geolocation.watchPosition(g => {
    pos = {lat: g.coords.latitude, lon: g.coords.longitude, acc: g.coords.accuracy};
    majEtatU(); guidage();
    const now = Date.now();
    if (now - dernierEnvoi > 10000) {               // position envoyée aux proches toutes les 10 s
      dernierEnvoi = now;
      DB.put('cannes/' + S() + '/position', {lat: pos.lat, lon: pos.lon, t: now, src: 'telephone', batt: canneBatt, charge: canneCharge})
        .then(() => { envoiOk = modeDemo() ? 's_demo' : 's_ok'; }, () => { envoiOk = 's_fail'; })
        .finally(majEtatU);
    }
    if (now - dernierHisto > 60000) {               // un point d'historique par minute
      dernierHisto = now;
      DB.post('historique/' + S() + '/' + jour(), {lat: pos.lat, lon: pos.lon, t: now}).catch(() => {});
    }
  }, () => { dire(t('v_no_gps'), true); gpsActif = false; majEtatU(); },
  {enableHighAccuracy: true, maximumAge: 2000});
}
function attendrePos(ms) {
  demarrerGPS();
  return new Promise(res => {
    const t0 = Date.now(), iv = setInterval(() => { if (pos || Date.now() - t0 > ms) { clearInterval(iv); res(pos); } }, 300);
  });
}

// ---------- Guidage vers une destination (tram ou lieu enregistré) ----------
function guider(dest, cleMsg) {
  const p = [pos.lat, pos.lon], d = distanceM(p, [dest.lat, dest.lon]);
  cible = dest; derniereAnnonce = d;
  if (d < 25) { dire(t('v_arrived', {nom: dest.nom}), true); cible = null; return; }
  dire(t(cleMsg, {nom: dest.nom, d: metres(d), dir: direction(cap(p, [dest.lat, dest.lon]))}), true);
}
function guidage() {
  if (!cible || !pos) return;
  const p = [pos.lat, pos.lon], d = distanceM(p, [cible.lat, cible.lon]);
  if (d < 25) { dire(t('v_arrived', {nom: cible.nom}), true); vibrer([200, 100, 200]); cible = null; return; }
  if (Math.abs(derniereAnnonce - d) >= 50) {        // nouvelle annonce tous les 50 m
    derniereAnnonce = d;
    dire(t('v_go', {nom: cible.nom, d: metres(d), dir: direction(cap(p, [cible.lat, cible.lon]))}));
  }
}
async function annoncerTram() {
  if (!(await attendrePos(8000))) { dire(t('v_wait_gps'), true); return; }
  if (!stations.length) { dire(t('v_load_tram'), true); stationsPretes = chargerStations(); }
  await stationsPretes;
  if (!stations.length) { dire(t('v_no_tram'), true); return; }
  const pp = plusProche([pos.lat, pos.lon]);
  guider({nom: nomStation(pp.s), lat: pp.s.lat, lon: pp.s.lon}, 'v_tram_near');
}
$('uTram').onclick = annoncerTram;

async function ouSuisJe() {
  if (!(await attendrePos(8000))) { dire(t('v_wait_gps'), true); return; }
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/reverse?format=json&zoom=18&accept-language=' + langue + '&lat=' + pos.lat + '&lon=' + pos.lon);
    const a = (await r.json()).address || {};
    const rue = a.road || a.pedestrian || a.footway || '', q = a.suburb || a.neighbourhood || a.quarter || '';
    const lieu = [rue, q ? t('v_district', {q}) : '', a.city || a.town || ''].filter(Boolean).join(', ');
    dire(lieu ? t('v_where', {lieu}) : t('v_no_addr'), true);
  } catch (e) { dire(t('v_no_addr'), true); }
}
$('uOu').onclick = ouSuisJe;

// ---------- Mes lieux ----------
const cleLieux = () => 'lieux_' + S();
const mesLieux = () => Store.get(cleLieux(), []);
const NOMS_MAISON = Object.values(TEXTES).map(x => x.p_home.toLowerCase());
function synchroniserLieux() { if (compte && compte.role !== 'proche') DB.put('cannes/' + S() + '/lieux', mesLieux()).catch(() => {}); }
function afficherLieux() {
  const box = $('listeLieux'), l = mesLieux();
  box.replaceChildren();
  if (!l.length) { const p = document.createElement('p'); p.className = 'muted'; p.textContent = t('places_empty'); box.append(p); return; }
  l.forEach((x, i) => {
    const row = document.createElement('div'), b = document.createElement('b'), go = document.createElement('button'), del = document.createElement('button');
    row.className = 'lieu'; b.textContent = x.nom;
    go.className = 'l'; go.textContent = t('go'); go.onclick = () => { montrer('utilisateur'); allerA(x); };
    del.className = 's mini'; del.textContent = t('del'); del.setAttribute('aria-label', t('del') + ' ' + x.nom);
    del.onclick = () => { const n = mesLieux(); n.splice(i, 1); Store.set(cleLieux(), n); synchroniserLieux(); afficherLieux(); };
    row.append(b, go, del); box.append(row);
  });
}
async function enregistrerLieu(nom) {
  nom = nom.trim(); if (!nom) return;
  if (!(await attendrePos(10000))) { dire(t('v_wait_gps'), true); return; }
  const l = mesLieux().filter(x => x.nom.toLowerCase() !== nom.toLowerCase());
  l.push({nom, lat: pos.lat, lon: pos.lon}); Store.set(cleLieux(), l); synchroniserLieux();
  afficherLieux(); dire(t('v_place_saved', {nom}), true);
}
document.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => enregistrerLieu(t(b.dataset.preset)));
$('lieuAutre').onclick = () => { enregistrerLieu($('nomLieu').value); $('nomLieu').value = ''; };
async function allerA(lieu) {
  if (!(await attendrePos(8000))) { dire(t('v_wait_gps'), true); return; }
  guider(lieu, 'v_place_go');
}
$('uLieux').onclick = () => {
  const l = mesLieux();
  montrer('lieux');
  dire(l.length ? t('places_title') + ' : ' + l.map(x => x.nom).join(', ') + '.' : t('v_no_places'), true);
};

// ---------- Alertes SOS ----------
async function envoyerAlerte(type) {
  vibrer([300, 100, 300, 100, 300]);
  try {
    await DB.post('cannes/' + S() + '/alertes', {type, t: Date.now(), lat: pos ? pos.lat : null, lon: pos ? pos.lon : null});
    dire(t('v_sos_sent') + (modeDemo() ? ' ' + t('v_sos_demo') : ''), true);
  } catch (e) { dire(t('v_sos_fail'), true); }
}
$('uSos').onclick = () => envoyerAlerte('SOS');

// Compte à rebours de 5 s avant l'envoi (secousse, commande vocale) : un toucher annule
let rebours = null;
function compteARebours(type) {
  if (rebours) return;
  let n = 5;
  $('sosN').textContent = n; $('sosTxt').textContent = t('v_sos_count', {n}); $('sosCompte').classList.add('active');
  dire(t('v_sos_count', {n}), true); vibrer(400); bip(900, 0.2);
  rebours = setInterval(() => {
    n--; $('sosN').textContent = n;
    if (n > 0) { vibrer(300); bip(900, 0.2); return; }
    clearInterval(rebours); rebours = null; $('sosCompte').classList.remove('active');
    envoyerAlerte(type);
  }, 1000);
}
$('sosCompte').addEventListener('pointerdown', () => {
  if (!rebours) return;
  clearInterval(rebours); rebours = null; $('sosCompte').classList.remove('active');
  dire(t('v_sos_cancel'), true);
});

// SOS en secouant fort le téléphone (3 secousses en 1,5 s)
let secousses = [];
function surMouvement(e) {
  const a = e.accelerationIncludingGravity || e.acceleration;
  if (!a || a.x == null || rebours || document.hidden) return;
  if (Math.hypot(a.x, a.y, a.z) > 20) {             // ≈ 2 g : une vraie secousse, pas la marche
    const now = Date.now();
    secousses = secousses.filter(x => now - x < 1500);
    if (!secousses.length || now - secousses.at(-1) > 200) secousses.push(now);
    if (secousses.length >= 3) { secousses = []; compteARebours('SOS_SECOUE'); }
  }
}
// À appeler depuis un toucher (iPhone : l'autorisation « Mouvements » ne se demande qu'ainsi)
async function activerSecousse(annoncer) {
  removeEventListener('devicemotion', surMouvement);
  if (!Store.get('secouer', false)) return;
  if (typeof DeviceMotionEvent === 'undefined') { if (annoncer) dire(t('v_shake_na'), true); return; }
  try {
    if (DeviceMotionEvent.requestPermission && (await DeviceMotionEvent.requestPermission()) === 'denied') {   // 'prompt' (Chrome récent) : on écoute quand même
      if (annoncer) dire(t('v_shake_denied'), true); return;
    }
  } catch (e) { if (annoncer) dire(t('v_shake_denied'), true); return; }
  addEventListener('devicemotion', surMouvement);
  if (annoncer) dire(t('v_shake_on'), true);
}

// ---------- Commande vocale ----------
const MOTS = {
  fr: {sos: /secours|sos|urgence|aidez|aide-moi/, tram: /tram|station/, ou: /où|ou suis|position|rue|quartier/, batt: /batterie|charge/, maison: /maison/},
  en: {sos: /help me|sos|emergency/, tram: /tram|station/, ou: /where|location|street/, batt: /battery|charge/, maison: /home/},
  ar: {sos: /النجدة|نجدة|ساعدوني|عتقوني|سوس|اغيثوني/, tram: /ترام|طرام|محطة/, ou: /أين|اين|فين|موقعي|الشارع/, batt: /بطارية|البطارية|شحن/, maison: /المنزل|الدار|البيت|منزل/}
};
const Reco = window.SpeechRecognition || window.webkitSpeechRecognition;
$('uVoix').onclick = () => {
  if (!Reco) { dire(t('v_no_reco'), true); return; }
  const r = new Reco(); r.lang = T().voixLangue; r.interimResults = false; r.maxAlternatives = 1;
  dire(t('v_listen'), true);
  r.onresult = e => {
    const txt = e.results[0][0].transcript.toLowerCase(), m = MOTS[langue];
    const lieu = mesLieux().find(x => txt.includes(x.nom.toLowerCase())) ||
                 (m.maison.test(txt) ? mesLieux().find(x => NOMS_MAISON.includes(x.nom.toLowerCase())) : null);
    if (m.sos.test(txt)) compteARebours('SOS_VOIX');
    else if (lieu) allerA(lieu);
    else if (m.maison.test(txt)) dire(t('v_no_places'), true);
    else if (m.tram.test(txt)) annoncerTram();
    else if (m.ou.test(txt)) ouSuisJe();
    else if (m.batt.test(txt)) dire(canneBatt != null ? t('v_cane_batt', {b: canneBatt}) : t('v_batt_unknown'), true);
    else dire(t('v_not_understood', {t: txt}), true);
  };
  r.onerror = () => dire(t('v_heard_nothing'), true);
  setTimeout(() => { try { r.start(); } catch (e) {} }, 900);
};

// ---------- Bluetooth : liaison avec la canne (Chrome sur Android) ----------
// Messages de la canne : OBS:85:BAS  OBS:60:HAUT  SOS  CHUTE  BAT:80  CHG:1  CHG:0  FULL
let dernierObstacle = 0;
function messageCanne(msg) {
  if (msg === 'SOS') envoyerAlerte('SOS_CANNE');
  else if (msg === 'CHUTE') envoyerAlerte('CHUTE');
  else if (msg.startsWith('OBS:')) {
    if (Date.now() - dernierObstacle < 3000) return;
    dernierObstacle = Date.now();
    const [, cm, ou] = msg.split(':'), d = distObstacle(Number(cm));
    dire(ou === 'HAUT' ? t('v_obs_high', {d}) : t('v_obs', {d}));
  } else if (msg.startsWith('BAT:')) {
    canneBatt = Math.max(0, Math.min(100, Number(msg.slice(4)) || 0)); majEtatU();
    if (canneBatt > 30) battAverti = 101;
    for (const seuil of [20, 10]) if (canneBatt <= seuil && battAverti > seuil) { battAverti = seuil; dire(t('v_batt_low', {b: canneBatt}), true); break; }
  } else if (msg === 'CHG:1') { canneCharge = true; majEtatU(); dire(t('v_charging')); }
  else if (msg === 'CHG:0') { canneCharge = false; majEtatU(); dire(t('v_unplugged')); }
  else if (msg === 'FULL') { canneCharge = false; canneBatt = 100; majEtatU(); dire(t('v_charged')); }
}
$('uBle').onclick = async () => {
  if (!navigator.bluetooth) { dire(t('v_no_ble'), true); return; }
  try {
    const dev = await navigator.bluetooth.requestDevice({filters: [{namePrefix: 'BSR'}, {namePrefix: 'Canne'}], optionalServices: [BLE_SERVICE]});
    if (!modeDemo() && dev.name && !dev.name.includes(S())) { dire(t('v_ble_wrong'), true); return; }
    const srv = await dev.gatt.connect();
    const ch = await (await srv.getPrimaryService(BLE_SERVICE)).getCharacteristic(BLE_NOTIF);
    await ch.startNotifications();
    bleDev = dev; bleOk = true; majEtatU(); dire(t('v_cane_on'), true);
    dev.addEventListener('gattserverdisconnected', () => { bleOk = false; majEtatU(); dire(t('v_ble_lost'), true); });
    ch.addEventListener('characteristicvaluechanged', e => messageCanne(new TextDecoder().decode(e.target.value).trim()));
  } catch (e) { dire(t('v_ble_cancel'), true); }
};

// =====================================================================
// PROFIL PROCHE
// =====================================================================
let carte = null, point, trace, histo = null, cercle = null, coucheLieux = null, lieuxJson = '';
let dernier = null, suivre = true, minuteur = null, alertesConnues = null, horsZone = false;
let ancre = null, immobileSignale = false;
const alertesLocales = [];
const demo = {lat: 33.5950, lon: -7.6187, dir: 0.8, batt: 87, debut: 0, sos: false};

function majEntete() {
  const p = dernier && dernier.profil || {};
  $('pTitre').textContent = p.nom ? t('p_title', {nom: p.nom}) : t('p_title0');
  $('appeler').href = p.tel ? 'tel:' + p.tel.replace(/\s/g, '') : '#';
  $('appeler').style.display = p.tel ? '' : 'none';
  $('telTxt').textContent = p.tel ? t('p_tel', {t: p.tel}) : t('p_tel_none');
}
function etat(cle, classe) { $('etat').textContent = t(cle); $('etat').className = classe; $('etat').style.fontSize = cle === 'err_noaccess' ? '18px' : ''; }

function demarrerProche() {
  if (!compte) return;
  if (!carte && typeof L !== 'undefined') {
    carte = L.map('map').setView([33.5731, -7.5898], 15);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '© OpenStreetMap'}).addTo(carte);
    trace = L.polyline([], {color: '#0b6e8a', weight: 4, opacity: .6}).addTo(carte);
    coucheLieux = L.layerGroup().addTo(carte);
    const trams = L.layerGroup().addTo(carte);
    point = L.circleMarker([33.5731, -7.5898], {radius: 10, color: '#fff', weight: 3, fillColor: '#0b6e8a', fillOpacity: 1}).addTo(carte);
    carte.on('dragstart', () => suivre = false);
    stationsPretes.then(() => stations.forEach(s =>
      L.circleMarker([s.lat, s.lon], {radius: 5, color: '#fff', weight: 2, fillColor: '#f28c00', fillOpacity: 1})
        .bindTooltip(() => 'Tram : ' + nomStation(s)).addTo(trams)));
  }
  if (carte) setTimeout(() => carte.invalidateSize(), 60);
  if (minuteur) return;
  etat('p_connecting', 'off');
  demo.debut = Date.now();
  tick(); minuteur = setInterval(tick, modeDemo() ? 2000 : 5000);
}
async function tick() {
  try {
    if (modeDemo()) await pasDemo();
    const d = await DB.get('cannes/' + S());
    if (!d) { etat('p_wait', 'off'); return; }
    if (!d.position) { dernier = d; majEntete(); etat('p_wait', 'off'); return; }
    afficher(d);
  } catch (e) {
    if (e.code === 'REFUS') etat('err_noaccess', 'sos');
    else etat('p_err', 'off');
  }
}
// Démo : si personne n'utilise la canne sur ce téléphone, on simule une marche en centre-ville
async function pasDemo() {
  const p = await DB.get('cannes/' + S() + '/position');
  if (p && p.src === 'telephone' && Date.now() - p.t < 30000) return;
  demo.dir += (Math.random() - 0.5) * 0.5;
  demo.lat += Math.cos(demo.dir) * 0.00004; demo.lon += Math.sin(demo.dir) * 0.00005;
  if (Math.random() < 0.05) demo.batt = Math.max(5, demo.batt - 1);
  await DB.put('cannes/' + S() + '/position', {lat: demo.lat, lon: demo.lon, t: Date.now(), batt: demo.batt, src: 'demo'});
  if (!demo.sos && Date.now() - demo.debut > 40000) {
    demo.sos = true;
    await DB.post('cannes/' + S() + '/alertes', {type: 'SOS_CANNE', t: Date.now(), lat: demo.lat, lon: demo.lon});
  }
}

function afficher(d) {
  dernier = d; majEntete();
  const pos0 = d.position, p = [pos0.lat, pos0.lon], nom = (d.profil && d.profil.nom) || t('someone');
  const age = (Date.now() - pos0.t) / 1000;
  if (carte) {
    point.setLatLng(p);
    const pts = trace.getLatLngs();
    if (!pts.length || distanceM([pts.at(-1).lat, pts.at(-1).lng], p) > 2) trace.addLatLng(p);
    if (suivre) carte.panTo(p);
    const lj = JSON.stringify(d.lieux || []);
    if (lj !== lieuxJson) {
      lieuxJson = lj; coucheLieux.clearLayers();
      (d.lieux || []).forEach(x => L.circleMarker([x.lat, x.lon], {radius: 7, color: '#fff', weight: 2, fillColor: '#7b4fc9', fillOpacity: 1}).bindTooltip(x.nom).addTo(coucheLieux));
    }
    if (cercle) { cercle.remove(); cercle = null; }
    if (d.zone && d.zone.active) cercle = L.circle([d.zone.lat, d.zone.lon], {radius: d.zone.r, color: '#1d8a4e', weight: 2, fillOpacity: .06, dashArray: '6 6'}).addTo(carte);
  }
  controleZone(d, p, nom);
  controleImmobile(d, p, nom, age);
  majZoneTexte();

  // Alertes : celles de la base + celles détectées par ce téléphone (zone, immobilité)
  const alertes = Object.values(d.alertes || {}).concat(alertesLocales).sort((a, b) => a.t - b.t);
  if (alertesConnues === null) alertesConnues = alertes.length;          // pas d'alarme pour les anciennes alertes
  if (alertes.length > alertesConnues) {
    const nv = alertes.at(-1); alertesConnues = alertes.length; alarme();
    notifier(t('p_banner', {nom}), typeAlerte(nv.type) + ' — ' + heure(nv.t));
  }
  // Alerte « non vue » = plus récente que le dernier « J'ai vu » de ce téléphone.
  // Première ouverture : seules les alertes des 30 dernières minutes comptent (pas les anciens essais).
  let vuJusqua = Store.get('vuJusqua_' + S(), null);
  if (vuJusqua === null) { vuJusqua = Date.now() - 30 * 60000; Store.set('vuJusqua_' + S(), vuJusqua); }
  const nouvelles = alertes.filter(a => a.t > vuJusqua).length;
  if (nouvelles > 0) etat('p_sos', 'sos'); else if (age > 90) etat('p_off', 'off'); else etat('p_ok', 'ok');
  ($('banTxt') || $('banniere')).textContent = t('p_banner', {nom}); $('banniere').style.display = nouvelles > 0 ? 'block' : 'none';
  if (carte) point.setStyle({fillColor: nouvelles > 0 ? '#d62828' : '#0b6e8a'});
  $('maj').textContent = t('p_received', {h: new Date(pos0.t).toLocaleTimeString(T().locale), s: Math.max(0, Math.round(age))});
  $('lienMaps').href = 'https://maps.google.com/?q=' + p[0] + ',' + p[1];
  $('source').textContent = t('src_' + (pos0.src || 'demo'));
  let total = 0;
  if (carte) { const l = trace.getLatLngs(); for (let i = 1; i < l.length; i++) total += distanceM([l[i - 1].lat, l[i - 1].lng], [l[i].lat, l[i].lng]); }
  $('dist').textContent = total < 1000 ? Math.round(total) + ' m' : nombre(total / 1000, 2) + ' km';
  const b = Math.max(0, Math.min(100, pos0.batt ?? 0));
  $('batt').textContent = pos0.batt == null ? '—' : b + ' %' + (pos0.charge ? ' · ' + t('st_charging') : '');
  $('battBarre').style.width = (pos0.batt == null ? 0 : b) + '%';
  $('battBarre').style.background = b < 20 ? '#d62828' : b < 50 ? '#e08e0b' : '#1d8a4e';
  const pp = plusProche(p);
  $('pTram').textContent = pp ? t('p_tram_line', {nom: nomStation(pp.s), d: metres(pp.d), dir: direction(cap(p, [pp.s.lat, pp.s.lon]))})
                              : (stations.length ? '—' : t('p_tram_err') + ' ' + erreurTram);
  const ul = $('alertes'); ul.replaceChildren();
  if (!alertes.length) { const li = document.createElement('li'); li.className = 'muted'; li.textContent = t('p_noalert'); ul.append(li); }
  [...alertes].reverse().forEach(a => {
    const li = document.createElement('li'), bb = document.createElement('b');
    bb.textContent = typeAlerte(a.type);
    li.append(bb, ' — ' + heure(a.t));
    if (a.lat != null) {
      const ln = document.createElement('a');
      ln.href = 'https://maps.google.com/?q=' + a.lat + ',' + a.lon; ln.target = '_blank'; ln.rel = 'noopener'; ln.textContent = t('see');
      li.append(' — ', ln);
    }
    ul.append(li);
  });
}
function controleZone(d, p, nom) {
  const z = d.zone;
  if (!z || !z.active) { horsZone = false; return; }
  const dehors = distanceM(p, [z.lat, z.lon]) > z.r;
  if (dehors && !horsZone) alertesLocales.push({type: 'ZONE', t: Date.now(), lat: p[0], lon: p[1]});
  horsZone = dehors;
}
function controleImmobile(d, p, nom, age) {
  const seuil = Number(Store.get('immobileMin', 30));
  if (!ancre || distanceM(p, [ancre.lat, ancre.lon]) > 40) { ancre = {lat: p[0], lon: p[1], t: Date.now()}; immobileSignale = false; return; }
  if (!seuil || immobileSignale || age > 90 || Date.now() - ancre.t < seuil * 60000) return;
  const maison = (d.lieux || []).find(x => NOMS_MAISON.includes(x.nom.toLowerCase()));
  if (maison && distanceM(p, [maison.lat, maison.lon]) < 150) return;
  immobileSignale = true;
  alertesLocales.push({type: 'IMMOBILE', t: Date.now(), lat: p[0], lon: p[1]});
}
function majZoneTexte() {
  const z = dernier && dernier.zone;
  $('zoneEtat').textContent = z && z.active ? t('zone_on', {r: metres(z.r)}) : t('zone_off');
}
$('zoneSet').onclick = async () => {
  if (!dernier || !dernier.position) return;
  try { await DB.put('cannes/' + S() + '/zone', {lat: dernier.position.lat, lon: dernier.position.lon, r: Number($('zoneRayon').value), active: true}); horsZone = false; tick(); }
  catch (e) { $('zoneEtat').textContent = messageErreur(e); }
};
$('zoneOff').onclick = async () => {
  try { await DB.del('cannes/' + S() + '/zone'); tick(); } catch (e) { $('zoneEtat').textContent = messageErreur(e); }
};
$('immobile').onchange = e => { Store.set('immobileMin', Number(e.target.value)); immobileSignale = false; };
$('centrer').onclick = () => { suivre = true; if (carte && dernier && dernier.position) carte.setView([dernier.position.lat, dernier.position.lon], 17); };
// « J'ai vu » : la bannière et l'état SOS s'arrêtent jusqu'à la prochaine alerte
function alerteVue() {
  if (!dernier) return;
  const ts = Object.values(dernier.alertes || {}).concat(alertesLocales).map(a => a.t);
  Store.set('vuJusqua_' + S(), Math.max(Date.now(), ...ts));
  afficher(dernier);
}
$('vu').onclick = alerteVue;
if ($('banVu')) $('banVu').onclick = alerteVue;   // absent si index.html n'est pas encore à jour
$('notifOn').onclick = async () => {
  if (!('Notification' in window)) { $('notifMsg').textContent = t('notif_unsupported'); return; }
  const r = await Notification.requestPermission();
  $('notifMsg').textContent = r === 'granted' ? t('notif_on') : t('notif_denied');
};

// ---------- Historique des trajets ----------
async function voirHistorique(decalage) {
  try {
    const j = await DB.get('historique/' + S() + '/' + jour(decalage));
    const pts = Object.values(j || {}).sort((a, b) => a.t - b.t).map(x => [x.lat, x.lon]);
    if (histo) { histo.remove(); histo = null; }
    if (!pts.length) { $('hInfo').textContent = t('h_none'); return; }
    let total = 0; for (let i = 1; i < pts.length; i++) total += distanceM(pts[i - 1], pts[i]);
    $('hInfo').textContent = t('h_info', {n: pts.length, d: metres(total)});
    if (carte) { histo = L.polyline(pts, {color: '#7b4fc9', weight: 4, dashArray: '8 6'}).addTo(carte); suivre = false; carte.fitBounds(histo.getBounds(), {padding: [30, 30]}); }
  } catch (e) { $('hInfo').textContent = messageErreur(e); }
}
$('hAuj').onclick = () => voirHistorique(0);
$('hHier').onclick = () => voirHistorique(1);
$('hMasquer').onclick = () => { if (histo) { histo.remove(); histo = null; } $('hInfo').textContent = ''; suivre = true; };

// =====================================================================
// RÉGLAGES
// =====================================================================
async function remplirReglages() {
  if (!compte) return;
  const proprio = compte.role !== 'proche';
  document.querySelectorAll('.seulProprio').forEach(e => e.hidden = !proprio);
  $('vitesse').value = Store.get('vitesse', 1); $('vitVal').textContent = '×' + Number($('vitesse').value).toFixed(1);
  $('secouer').checked = Store.get('secouer', false);
  $('rIdent').textContent = Auth.session ? Auth.session.ident : '—';
  $('rSerie').textContent = compte.serie;
  $('rRole').textContent = t('role_' + compte.role);
  $('regErr').textContent = ''; $('rSaved').textContent = '';
  if (!proprio) return;
  try {
    const prof = await DB.get('cannes/' + S() + '/profil') || {};
    if (document.activeElement !== $('rNom')) $('rNom').value = prof.nom || '';
    if (document.activeElement !== $('rTel')) $('rTel').value = prof.tel || '';
    afficherProches(await DB.get('cannes/' + S() + '/noms') || {});
  } catch (e) { $('regErr').textContent = messageErreur(e); }
}
function afficherProches(noms) {
  const box = $('listeProches'); box.replaceChildren();
  const ids = Object.keys(noms);
  if (!ids.length) { const p = document.createElement('p'); p.className = 'muted'; p.textContent = t('r_proches_none'); box.append(p); return; }
  ids.forEach(uid => {
    const row = document.createElement('div'), sp = document.createElement('span'), b = document.createElement('button');
    row.className = 'row'; sp.textContent = noms[uid];
    b.className = 's mini'; b.textContent = t('r_remove'); b.setAttribute('aria-label', t('r_remove') + ' ' + noms[uid]);
    b.onclick = async () => {
      try { await DB.patch({['cannes/' + S() + '/membres/' + uid]: null, ['cannes/' + S() + '/noms/' + uid]: null}); remplirReglages(); }
      catch (e) { $('regErr').textContent = messageErreur(e); }
    };
    row.append(sp, b); box.append(row);
  });
}
$('vitesse').oninput = e => { Store.set('vitesse', Number(e.target.value)); $('vitVal').textContent = '×' + Number(e.target.value).toFixed(1); };
$('testVoix').onclick = () => dire(t('v_test'), true);
$('secouer').onchange = e => { Store.set('secouer', e.target.checked); activerSecousse(true); };
$('rSave').onclick = async () => {
  try { await DB.put('cannes/' + S() + '/profil', {nom: $('rNom').value.trim(), tel: $('rTel').value.trim()}); $('rSaved').textContent = t('r_saved'); }
  catch (e) { $('regErr').textContent = messageErreur(e); }
};
$('inviter').onclick = async () => {
  try {
    const inv = await creerInvitation(S());
    $('invCode').textContent = inv; $('invZone').hidden = false;
    $('invWa').href = 'https://wa.me/?text=' + encodeURIComponent(t('r_invite_msg', {c: inv, url: APP_URL}));
  } catch (e) { $('regErr').textContent = messageErreur(e); }
};
$('deco').onclick = () => { Auth.deconnecter(); location.reload(); };

// =====================================================================
// AIDE : FAQ vocale, test du téléphone, service client
// =====================================================================
let dernierDiag = '';
function remplirAide() {
  const box = $('faq'); box.replaceChildren();
  T().faq.forEach(([q, r]) => {
    const d = document.createElement('details'), s = document.createElement('summary'), p = document.createElement('p'), b = document.createElement('button');
    s.textContent = q; p.textContent = r;
    b.className = 's mini'; b.textContent = t('listen'); b.onclick = () => dire(q + ' ' + r, true);
    d.append(s, p, b); box.append(d);
  });
  $('supWa').href = 'https://wa.me/' + SUPPORT.whatsapp + '?text=' + encodeURIComponent(t('a_contact_msg', {s: compte ? compte.serie : '', d: dernierDiag || '—'}));
  $('supTel').href = 'tel:' + SUPPORT.tel;
}
const avecDelai = (promesse, ms) => Promise.race([promesse, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
async function diagnostic() {
  const ul = $('diagListe'); ul.replaceChildren(); $('diagRes').textContent = t('d_running');
  const res = [];
  const ligne = (cle, etatTest) => {
    const li = document.createElement('li'), a = document.createElement('span'), b = document.createElement('b');
    a.textContent = t(cle); b.textContent = t(etatTest); b.style.color = etatTest === 'd_ok' ? 'var(--ok)' : etatTest === 'd_bad' ? 'var(--sos)' : 'var(--muted)';
    li.append(a, b); ul.append(li); res.push([cle, etatTest]);
  };
  try { await avecDelai(fetch('https://tile.openstreetmap.org/0/0/0.png', {mode: 'no-cors', cache: 'no-store'}), 6000); ligne('d_internet', 'd_ok'); }
  catch (e) { ligne('d_internet', 'd_bad'); }
  if (!navigator.geolocation) ligne('d_gps', 'd_na');
  else try { await avecDelai(new Promise((ok, ko) => navigator.geolocation.getCurrentPosition(ok, ko, {timeout: 10000})), 11000); ligne('d_gps', 'd_ok'); }
  catch (e) { ligne('d_gps', 'd_bad'); }
  if (!navigator.bluetooth) ligne('d_ble', 'd_na');
  else try { ligne('d_ble', (await navigator.bluetooth.getAvailability()) ? 'd_ok' : 'd_bad'); } catch (e) { ligne('d_ble', 'd_bad'); }
  if (!('speechSynthesis' in window)) ligne('d_voice', 'd_na');
  else ligne('d_voice', speechSynthesis.getVoices().some(v => v.lang.slice(0, 2) === langue) || !speechSynthesis.getVoices().length ? 'd_ok' : 'd_bad');
  try { if (!modeDemo()) await DB.get('utilisateurs/' + Auth.session.uid); ligne('d_account', 'd_ok'); }
  catch (e) { ligne('d_account', 'd_bad'); }
  if (!('Notification' in window)) ligne('d_notif', 'd_na');
  else ligne('d_notif', Notification.permission === 'granted' ? 'd_ok' : 'd_bad');
  const nbOk = res.filter(r => r[1] === 'd_ok').length, resume = t('d_summary', {ok: nbOk, n: res.length});
  $('diagRes').textContent = resume; dire(resume, true);
  dernierDiag = res.map(([c, e]) => TEXTES.fr[c] + ' ' + TEXTES.fr[e]).join(', ');
  remplirAide();
}
$('diagGo').onclick = diagnostic;

// =====================================================================
// DÉMARRAGE
// =====================================================================
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if ('speechSynthesis' in window) speechSynthesis.getVoices();   // précharge les voix
appliquerLangue();
const sessionValide = Auth.session && compte && modeDemo() === Auth.session.uid.startsWith('demo-');
if (sessionValide) ouvrirSession(compte);
else { Auth.deconnecter(); compte = null; majDynamique(); montrer('auth'); }
}
